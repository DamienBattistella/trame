"""Read the primary Google Calendar, and delete its events, through desktop OAuth on the local engine."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import stat
import sys
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Lock, Thread
from urllib.error import HTTPError
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from pydantic import BaseModel, Field

from watcher import ActionError, Watcher, calendar_days

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
# Lire et supprimer. Une connexion d'avant n'a que « .readonly » : elle continue de lire, et la
# première suppression demande l'accord en plus (`connect(renew=True)`).
SCOPE = "https://www.googleapis.com/auth/calendar.events.owned"
EVENT_ID = re.compile(r"google:([A-Za-z0-9_@.=-]{1,1024})")
VAULT_ERROR = "Le Gestionnaire d’identification Windows est inaccessible."
CLIENT_FILE_MAX_BYTES = 64 * 1024
UNCERTAIN = "Google Agenda n’a pas confirmé la suppression. Vérifie l’agenda avant de recommencer."


class GoogleCalendarClient(BaseModel):
    client_id: str = Field(max_length=255, pattern=r"^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$")
    client_secret: str = Field(min_length=1, max_length=255, pattern=r"^[a-zA-Z0-9_-]+$")

    @classmethod
    def from_file(cls, filename: str) -> GoogleCalendarClient:
        try:
            path = Path(filename)
            if not path.is_absolute() or path.suffix.lower() != ".json" or path.drive.startswith("\\"):
                raise ValueError
            path = path.resolve(strict=True)
            if path.drive.startswith("\\") or not path.is_file():
                raise ValueError
            flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
            with os.fdopen(os.open(path, flags), "rb") as source:
                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                    raise ValueError
                data = source.read(CLIENT_FILE_MAX_BYTES + 1)
            if len(data) > CLIENT_FILE_MAX_BYTES:
                raise ValueError
            return cls.model_validate(json.loads(data.decode("utf-8-sig"))["installed"])
        except (OSError, KeyError, TypeError, ValueError, RecursionError):
            raise ActionError(422, "Indique le chemin absolu du fichier JSON OAuth d’application de bureau sur le poste Trame.") from None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_OPEN = build_opener(_NoRedirect()).open


def _google_json(url: str, *, data: dict | None = None, token: str = "") -> dict:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    request = Request(url, data=urlencode(data).encode() if data is not None else None, headers=headers)
    with _OPEN(request, timeout=10) as response:
        payload = json.load(response)
    if not isinstance(payload, dict):
        raise ValueError("Unexpected Google response")
    return payload


def _google_event(event_id: str, token: str, *, method: str = "GET", body: dict | None = None) -> dict:
    """Un appel sur un événement de l'agenda principal. Une écriture prévient les invités."""
    url = f"{EVENTS_URL}/{quote(event_id, safe='')}" + ("" if method == "GET" else "?sendUpdates=all")
    headers = {"Authorization": f"Bearer {token}", **({"Content-Type": "application/json"} if body else {})}
    request = Request(url, data=json.dumps(body).encode() if body else None, headers=headers, method=method)
    with _OPEN(request, timeout=15) as response:
        raw = response.read()
    payload = json.loads(raw) if raw else {}
    if not isinstance(payload, dict):
        raise ValueError("Unexpected Google response")
    return payload


def _missing_scope(exc: HTTPError) -> bool:
    try:
        error = json.load(exc)["error"]
        reasons = {str(e.get("reason")) for e in [*(error.get("errors") or []), *(error.get("details") or [])]}
        return bool(reasons & {"insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"})
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def _recurrence_before(recurrence: list[str], cut: dict) -> list[str]:
    """La récurrence d'une série arrêtée juste avant l'occurrence `cut` (son originalStartTime)."""
    if "date" in cut:
        until = (date.fromisoformat(cut["date"]) - timedelta(days=1)).strftime("%Y%m%d")
    else:
        at = datetime.fromisoformat(cut["dateTime"].replace("Z", "+00:00"))
        if at.tzinfo is None:
            raise ValueError("Google start without offset")
        until = (at.astimezone(timezone.utc) - timedelta(seconds=1)).strftime("%Y%m%dT%H%M%SZ")
    out, rules = [], 0
    for line in recurrence:
        name, _, value = line.partition(":")
        if name.upper().startswith("RDATE"):
            raise ValueError("Extra dates cannot be cut by a rule")
        if name.upper() == "RRULE":
            rules += 1
            kept = [part for part in value.split(";") if part and part.split("=")[0].upper() not in ("UNTIL", "COUNT")]
            line = f"RRULE:{';'.join([*kept, f'UNTIL={until}'])}"
        out.append(line)
    if not rules:
        raise ValueError("Series without a rule")
    return out


@dataclass
class _Login:
    url: str
    state: str
    verifier: str
    redirect_uri: str
    code: str | None = None
    denied: bool = False


def _callback_handler(login: _Login):
    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # The query string contains the authorization code.

        def do_GET(self):
            path = urlsplit(self.path)
            if path.path != "/oauth/google":
                self.send_error(404)
                return
            query = parse_qs(path.query)
            state = query.get("state", [""])[0]
            if not secrets.compare_digest(state.encode(), login.state.encode()):
                self.send_error(400)
                return
            login.code = query.get("code", [None])[0]
            login.denied = not login.code
            message = "Retourne dans Trame pour vérifier la connexion Google Agenda."
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.wfile.write(message.encode())

    return Callback


class _CallbackServer(HTTPServer):
    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(1)
        return connection, address


class GoogleCalendar:
    def __init__(self, *, vault=None, vault_name: str = ""):
        self._client: dict[str, str] = {}
        self._vault = vault
        self._vault_name = vault_name
        self._lock = Lock()
        self.revision = 0
        self._login: _Login | None = None
        self._error: str | None = None
        self._refresh = ""
        self._access = ""
        self._expires = 0.0
        if self._vault:
            try:
                installed = self._vault.get_password(self._vault_name, "client")
                if installed:
                    client = json.loads(installed)
                    self._client = {"client_id": client["client_id"], "client_secret": client["client_secret"]}
                if self._configured:
                    self._refresh = self._vault.get_password(self._vault_name, self._refresh_key()) or ""
            except Exception:
                self._error = VAULT_ERROR

    @property
    def _configured(self) -> bool:
        return bool(self._client.get("client_id") and self._client.get("client_secret"))

    def _refresh_key(self) -> str:
        return f"refresh:{self._client['client_id']}"

    @classmethod
    def for_home(cls, home: Path) -> GoogleCalendar:
        vault = None
        if sys.platform == "win32":
            try:
                from keyring.backends.Windows import WinVaultKeyring
                vault = WinVaultKeyring()
                vault.persist = "local machine"
            except (ImportError, NameError, RuntimeError):
                vault = None
        identity = hashlib.sha256(str(home.resolve()).encode()).hexdigest()
        google = cls(vault=vault, vault_name=f"Trame Google Agenda {identity}")
        if sys.platform == "win32" and vault is None:
            google._error = VAULT_ERROR
        return google

    def status(self, *, include_url: bool = True) -> dict:
        with self._lock:
            if not self._configured:
                return {"state": "unconfigured", "error": self._error}
            if self._login:
                # `renewing` : l'agenda déjà connecté reste lu pendant que Google redemande l'accord.
                return {"state": "connecting", **({"url": self._login.url} if include_url else {}),
                        **({"renewing": True} if self._refresh else {})}
            return {"state": "connected" if self._refresh else "disconnected", "error": self._error}

    def configure(self, client_id: str, client_secret: str) -> None:
        with self._lock:
            if self._login or self._refresh:
                raise ActionError(409, "Déconnecte d’abord le compte Google.")
            if sys.platform == "win32" and self._vault is None:
                raise ActionError(503, VAULT_ERROR)
            client = {"client_id": client_id, "client_secret": client_secret}
            if self._vault:
                try:
                    self._vault.set_password(self._vault_name, "client", json.dumps(client))
                except Exception:
                    raise ActionError(503, VAULT_ERROR) from None
            self._client, self._error = client, None
            self.revision += 1

    def connect(self, renew: bool = False) -> dict:
        """Ouvre le consentement Google. `renew` le redemande pour un compte déjà connecté, dont
        l'autorisation actuelle est gardée tant que la nouvelle n'est pas accordée."""
        with self._lock:
            if not self._configured:
                raise ActionError(503, "La connexion Google Agenda doit être configurée sur ce poste.")
            if self._login:
                return {"state": "connecting", "url": self._login.url, **({"renewing": True} if self._refresh else {})}
            if self._refresh and not renew:
                return {"state": "connected"}
            try:
                server = _CallbackServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
            except OSError:
                raise ActionError(503, "Trame ne peut pas ouvrir le port local pour la connexion Google.") from None
            state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
            redirect_uri = f"http://127.0.0.1:{server.server_port}/oauth/google"
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            params = {"client_id": self._client["client_id"], "redirect_uri": redirect_uri,
                      "response_type": "code", "scope": SCOPE, "access_type": "offline",
                      "prompt": "consent select_account", "state": state,
                      "code_challenge": challenge, "code_challenge_method": "S256"}
            login = _Login(f"{AUTH_URL}?{urlencode(params)}", state, verifier, redirect_uri)
            server.RequestHandlerClass = _callback_handler(login)
            server.timeout = 1
            self._login, self._error = login, None
            self.revision += 1
            Thread(target=self._complete_login, args=(server, login, self._client), daemon=True).start()
            return {"state": "connecting", "url": login.url, **({"renewing": True} if self._refresh else {})}

    def _complete_login(self, server: HTTPServer, login: _Login, client: dict[str, str]) -> None:
        deadline = time.monotonic() + 180
        with server:
            while not login.code and not login.denied and time.monotonic() < deadline:
                with self._lock:
                    if self._login is not login:
                        return
                server.handle_request()
        tokens = None
        error = "Connexion Google annulée." if login.denied else "Le délai de connexion à Google a expiré."
        if login.code:
            try:
                tokens = _google_json(TOKEN_URL, data={
                    **client, "grant_type": "authorization_code", "code": login.code,
                    "redirect_uri": login.redirect_uri, "code_verifier": login.verifier,
                })
                if not tokens.get("refresh_token") or not tokens.get("access_token"):
                    tokens = None
            except HTTPError as exc:
                exc.close()
            except (OSError, ValueError):
                pass
            error = "Google n’a pas autorisé la connexion à l’agenda."
        with self._lock:
            if self._login is not login:
                return
            self._login = None
            self.revision += 1
            if tokens:
                try:
                    if self._vault:
                        self._vault.set_password(self._vault_name, self._refresh_key(), tokens["refresh_token"])
                except Exception:
                    self._error = VAULT_ERROR
                    return
                self._refresh = tokens["refresh_token"]
                self._set_access(tokens)
            else:
                self._error = error

    def cancel(self) -> None:
        with self._lock:
            if self._login:
                self._login = None
                self.revision += 1

    def disconnect(self) -> None:
        with self._lock:
            if self._refresh and self._vault:
                try:
                    self._vault.delete_password(self._vault_name, self._refresh_key())
                except Exception:
                    raise ActionError(503, VAULT_ERROR) from None
            self._login, self._error = None, None
            self._refresh, self._access = "", ""
            self.revision += 1

    def _set_access(self, tokens: dict) -> None:
        self._access = tokens["access_token"]
        lifetime = tokens.get("expires_in")
        self._expires = time.monotonic() + (max(0, lifetime - 60) if isinstance(lifetime, int) else 0)

    def _access_token(self) -> str:
        with self._lock:
            if not self._refresh:
                raise ActionError(409, "Connecte ton compte Google pour afficher son agenda.")
            if self._access and time.monotonic() < self._expires:
                return self._access
            try:
                tokens = _google_json(TOKEN_URL, data={
                    **self._client, "grant_type": "refresh_token", "refresh_token": self._refresh,
                })
                self._set_access(tokens)
            except HTTPError as exc:
                try:
                    error = json.load(exc) if exc.code == 400 else None
                    revoked = isinstance(error, dict) and error.get("error") == "invalid_grant"
                except (OSError, ValueError):
                    revoked = False
                finally:
                    exc.close()
                if revoked:
                    if self._vault:
                        try:
                            self._vault.delete_password(self._vault_name, self._refresh_key())
                        except Exception:
                            pass  # Keep the application usable even if the vault became unavailable.
                    self._refresh = self._access = ""
                    self._error = "L’autorisation a expiré. Reconnecte ton compte Google."
                    self.revision += 1
                    raise ActionError(409, self._error) from None
                raise ActionError(502, "Impossible de renouveler la connexion Google Agenda.") from None
            except (OSError, ValueError, KeyError):
                raise ActionError(502, "Impossible de renouveler la connexion Google Agenda.") from None
            return self._access

    def agenda(self, first: date, last: date, *, refresh_ui: bool = False) -> list[dict]:
        if not (date.min < first <= last < date.max - timedelta(days=1)) or (last - first).days >= Watcher.CALENDAR_MAX_DAYS:
            raise ActionError(422, "Période Google Agenda invalide. Choisis au plus 42 jours.")
        events = calendar_days((event for event in self.events(first, last) if not event["cancelled"]), first, last)
        if refresh_ui:
            with self._lock:
                self.revision += 1
        return events

    def delete(self, event_id: str, scope: str = "this") -> dict:
        """Supprime un événement (`this`), lui et les suivants de sa série (`following`) ou toute la
        série (`all`). Une seule écriture, jamais rejouée ; Google prévient les invités."""
        found = EVENT_ID.fullmatch(event_id)
        if not found or scope not in ("this", "following", "all"):
            raise ActionError(422, "Événement Google illisible.")
        target, token = found[1], self._access_token()
        body = None
        try:
            if scope != "this":
                event = _google_event(target, token)
                series = event.get("recurringEventId")
                if not series:
                    raise ActionError(422, "Cet événement ne fait partie d’aucune série.")
                if scope == "following":
                    body = self._cut(_google_event(series, token), event)
                target = series
        except HTTPError as exc:
            self._refused(exc, token)
        except (OSError, ValueError, KeyError, TypeError):
            raise ActionError(502, "Google Agenda est temporairement inaccessible. Rien n’a été supprimé.") from None
        try:
            _google_event(target, token, method="PATCH" if body else "DELETE", body=body)
        except HTTPError as exc:
            if exc.code >= 500:
                exc.close()
                raise ActionError(409, UNCERTAIN, "uncertain") from None
            if exc.code != 410:  # 410 : déjà supprimé
                self._refused(exc, token)
            exc.close()
        except (OSError, ValueError):
            raise ActionError(409, UNCERTAIN, "uncertain") from None
        with self._lock:
            self.revision += 1
        return {"deleted": True}

    @staticmethod
    def _cut(series: dict, event: dict) -> dict | None:
        """Ce qu'il faut écrire sur la série pour l'arrêter avant `event` ; None si c'est sa
        première occurrence : toute la série part alors."""
        if not (series.get("organizer") or {}).get("self"):
            raise ActionError(422, "Seul l’organisateur peut arrêter cette série. Supprime cet événement seulement, ou toute la série.")
        cut, start = event["originalStartTime"], series["start"]
        if "date" in cut:
            first = cut["date"] <= start["date"]
        else:
            first = datetime.fromisoformat(cut["dateTime"].replace("Z", "+00:00")) <= datetime.fromisoformat(start["dateTime"].replace("Z", "+00:00"))
        if first:
            return None
        try:
            return {"recurrence": _recurrence_before(series.get("recurrence") or [], cut)}
        except ValueError:
            raise ActionError(422, "Trame ne sait pas couper cette série. Supprime les événements suivants dans Google Agenda.") from None

    def _refused(self, exc: HTTPError, token: str) -> None:
        with exc:
            if exc.code == 403 and _missing_scope(exc):
                raise ActionError(403, "Trame n’a que le droit de lire ton agenda Google. Autorise la suppression, puis recommence.",
                                  "google_read_only") from None
        if exc.code == 401:
            with self._lock:
                if self._access == token:
                    self._access = ""
        if exc.code in (404, 410):
            raise ActionError(404, "Google Agenda ne trouve plus cet événement. Actualise l’agenda.") from None
        raise ActionError(502, f"Google Agenda a refusé la suppression ({exc.code}). Rien n’a été supprimé.") from None

    def events(self, first: date, last: date) -> list[dict]:
        token = self._access_token()
        # La marge couvre les journées entières définies dans le fuseau du calendrier Google.
        def utc_midnight(day: date) -> str:
            return datetime.combine(day, datetime.min.time(), timezone.utc).isoformat()

        params = {"timeMin": utc_midnight(first - timedelta(days=1)),
                  "timeMax": utc_midnight(last + timedelta(days=2)), "singleEvents": "true",
                  "maxResults": 2500, "showDeleted": "false",
                  "fields": ("nextPageToken,items(id,summary,status,start,end,organizer,location,"
                             "visibility,transparency,recurringEventId,eventType)")}
        events = []
        try:
            for _ in range(20):
                page = _google_json(f"{EVENTS_URL}?{urlencode(params)}", token=token)
                events.extend(_event(item) for item in page.get("items", []) if item.get("id"))
                if not page.get("nextPageToken"):
                    return events
                params["pageToken"] = page["nextPageToken"]
        except HTTPError as exc:
            exc.close()
            if exc.code == 401:
                with self._lock:
                    if self._access == token:
                        self._access = ""
            raise ActionError(502, "Google Agenda a refusé la lecture. Réessaie d’actualiser l’agenda.") from None
        except (OSError, ValueError):
            raise ActionError(502, "Google Agenda est temporairement inaccessible.") from None
        raise ActionError(502, "Google Agenda a renvoyé trop d’événements pour cette période.")


def _event(item: dict) -> dict:
    start, end = item.get("start", {}), item.get("end", {})
    organizer = item.get("organizer", {})
    private = item.get("visibility") in ("private", "confidential")
    show_as = "oof" if item.get("eventType") == "outOfOffice" else "free" if item.get("transparency") == "transparent" else "busy"
    return {"id": f"google:{item['id']}", "subject": item.get("summary"), "all_day": "date" in start,
            "start_day": start.get("date"), "end_day": end.get("date"), "start": start.get("dateTime"),
            "end": end.get("dateTime"), "private": private, "show_as": show_as,
            "organizer": organizer.get("displayName") or organizer.get("email"), "location": item.get("location"),
            "recurring": bool(item.get("recurringEventId")), "cancelled": item.get("status") == "cancelled"}
