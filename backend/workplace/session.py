"""Session Microsoft Entra (OAuth PKCE silencieux) et client HTTP borné.

Portage de Dedalus-ERP-PAS/dedalus-mcp (`src/session.ts` et `src/http.ts`),
branché sur le fichier de session appairé par Trame (`linux-mcp/session-bundle.json`).
Les cookies et jetons restent en mémoire / sur disque local (0600) et ne sont
jamais journalisés ni renvoyés aux clients MCP.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, urlparse

TEAMS_CLIENT_ID = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346"
TEAMS_REDIRECT_URI = "https://teams.cloud.microsoft/v2/authv2"
TEAMS_ORIGIN = "https://teams.cloud.microsoft"
DEFAULT_SHAREPOINT_HOST = os.environ.get("TRAME_SHAREPOINT_HOST") or os.environ.get(
    "M365_SHAREPOINT_HOST", "dedalusspa.sharepoint.com"
)
DEFAULT_OUTPUT_DIR = os.environ.get("TRAME_WORKPLACE_OUTPUT_DIR") or os.environ.get(
    "M365_OUTPUT_DIR", "/tmp/trame-workplace"
)
AUTH_TIMEOUT_S = 15.0
DEFAULT_TIMEOUT_S = 15.0
MAX_RETRY_AFTER_S = 10.0
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

ALLOWED_HOST_RE = re.compile(
    r"^(([a-z0-9-]+\.)*(login\.microsoftonline\.com|teams\.microsoft\.com|teams\.cloud\.microsoft|"
    r"msg\.teams\.microsoft\.com|graph\.microsoft\.com|sharepoint\.com|service-now\.com|"
    r"myworkday\.com|itdhosting\.de)|[a-z0-9-]+-mediap\.svc\.ms)$",
    re.IGNORECASE,
)
SHAREPOINT_HOST_RE = re.compile(r"^[a-z0-9-]+\.sharepoint\.com$", re.IGNORECASE)
ENTRA_DOMAIN_RE = re.compile(r"(^|\.)login\.microsoftonline\.com$", re.IGNORECASE)


class WorkplaceError(RuntimeError):
    """Erreur fonctionnelle ou d'authentification Workplace."""


def assert_allowed_url(raw_url: str) -> urllib.parse.ParseResult:
    parsed = urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not ALLOWED_HOST_RE.match(host):
        raise WorkplaceError(f"Hôte non autorisé : {host or raw_url}")
    return parsed


def sanitize_filename(name: str, fallback: str = "file") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", name or fallback).lstrip(".")
    return (cleaned or fallback)[:80]


def resolve_safe_output_path(
    requested_path: Optional[str],
    default_filename: str,
    base_dir: Optional[str] = None,
) -> Path:
    root = Path(base_dir or DEFAULT_OUTPUT_DIR).resolve()
    if requested_path:
        candidate = Path(requested_path)
        target = candidate.resolve() if candidate.is_absolute() else (root / candidate).resolve()
    else:
        target = (root / sanitize_filename(default_filename)).resolve()
    try:
        rel = target.relative_to(root)
    except ValueError:
        raise WorkplaceError(
            f"Chemin de sortie hors du répertoire autorisé ({root}). "
            f"Utilise un nom de fichier ou un sous-chemin sous {root}."
        ) from None
    if str(rel) in ("", "."):
        raise WorkplaceError(f"Chemin de sortie invalide sous {root}.")
    target.parent.mkdir(parents=True, exist_ok=True)
    return target


@dataclass
class HttpResponse:
    status: int
    headers: dict[str, str]
    set_cookies: list[str]
    body: bytes

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300

    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return json.loads(self.body.decode("utf-8"))


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirectHandler())
_FOLLOW_OPENER = urllib.request.build_opener()


def default_http_transport(
    url: str,
    *,
    method: str = "GET",
    headers: Optional[dict[str, str]] = None,
    body: Optional[bytes] = None,
    timeout: float = DEFAULT_TIMEOUT_S,
    follow_redirects: bool = True,
) -> HttpResponse:
    assert_allowed_url(url)
    req = urllib.request.Request(url, data=body, headers=dict(headers or {}), method=method)
    opener = _FOLLOW_OPENER if follow_redirects else _NO_REDIRECT_OPENER
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw_headers = resp.headers
            set_cookies = raw_headers.get_all("Set-Cookie") or []
            flat_headers = {k.lower(): v for k, v in raw_headers.items()}
            return HttpResponse(
                status=int(resp.status),
                headers=flat_headers,
                set_cookies=list(set_cookies),
                body=resp.read(),
            )
    except urllib.error.HTTPError as exc:
        raw_headers = exc.headers
        set_cookies = raw_headers.get_all("Set-Cookie") or [] if raw_headers else []
        flat_headers = {k.lower(): v for k, v in raw_headers.items()} if raw_headers else {}
        try:
            err_body = exc.read()
        except Exception:
            err_body = b""
        return HttpResponse(
            status=int(exc.code),
            headers=flat_headers,
            set_cookies=list(set_cookies),
            body=err_body,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise WorkplaceError(f"Erreur réseau ({exc})") from None


HttpTransport = Callable[..., HttpResponse]


def merge_cookie_list(
    existing: list[dict[str, Any]],
    set_cookies: list[str],
) -> tuple[list[dict[str, Any]], bool]:
    if not set_cookies:
        return list(existing), False
    critical_changed = False
    by_name: dict[str, dict[str, Any]] = {
        str(c["name"]): dict(c) for c in existing if c.get("name")
    }
    for line in set_cookies:
        first = (line.split(";", 1)[0] or "").strip()
        if "=" not in first:
            continue
        name, value = first.split("=", 1)
        name = name.strip()
        value = value.strip()
        if not name:
            continue
        prev = by_name.get(name)
        if not prev or prev.get("value") != value:
            by_name[name] = {
                "name": name,
                "value": value,
                "domain": (prev or {}).get("domain", ".login.microsoftonline.com"),
                "path": "/",
            }
            if name in ("ESTSAUTHPERSISTENT", "ESTSAUTH", "buid"):
                critical_changed = True
    return list(by_name.values()), critical_changed


def _parse_retry_after(header_val: Optional[str]) -> float:
    if not header_val:
        return 1.5
    try:
        sec = float(header_val)
        if sec > 0:
            return min(sec, MAX_RETRY_AFTER_S)
    except ValueError:
        pass
    return 1.5


@dataclass
class _CachedToken:
    token: str
    expires_at: float
    scope: str = ""


class WorkplaceSession:
    """Session Entra ID pour SharePoint, OneDrive/Word et Clarity PPM."""

    def __init__(
        self,
        *,
        session_file: Optional[Path] = None,
        sharepoint_host: Optional[str] = None,
        initial_cookies: Optional[list[dict[str, Any]]] = None,
        transport: Optional[HttpTransport] = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.session_file = Path(session_file) if session_file else None
        self.sharepoint_host = (sharepoint_host or DEFAULT_SHAREPOINT_HOST).strip().lower()
        self.transport: HttpTransport = transport or default_http_transport
        self._clock = clock
        self._lock = threading.RLock()
        self._cookies: list[dict[str, Any]] = []
        self._file_mtime: float = 0.0
        self._token_cache: dict[str, _CachedToken] = {}

        if initial_cookies is not None:
            self._cookies = self._filter_entra_cookies(initial_cookies)
        else:
            self._reload_from_disk(force=True)

    @staticmethod
    def _filter_entra_cookies(cookies: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for item in cookies:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            domain = str(item.get("domain") or "").strip()
            if name and domain and ENTRA_DOMAIN_RE.search(domain):
                out.append(
                    {
                        "name": name,
                        "value": str(item.get("value") or ""),
                        "domain": domain,
                        "path": str(item.get("path") or "/"),
                    }
                )
        return out

    def _reload_from_disk(self, *, force: bool = False) -> None:
        if not self.session_file or not self.session_file.exists():
            return
        try:
            mtime = self.session_file.stat().st_mtime
        except OSError:
            return
        if not force and mtime == self._file_mtime:
            return
        try:
            raw = json.loads(self.session_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        cookies = raw.get("cookies") if isinstance(raw, dict) else None
        if isinstance(cookies, list):
            self._cookies = self._filter_entra_cookies(cookies)
            self._file_mtime = mtime
            self._token_cache.clear()

    def set_cookies(self, cookies: list[dict[str, Any]]) -> None:
        with self._lock:
            self._cookies = self._filter_entra_cookies(cookies)
            self._token_cache.clear()

    def has_session(self) -> bool:
        with self._lock:
            self._reload_from_disk()
            return any(
                c.get("name") in ("ESTSAUTHPERSISTENT", "ESTSAUTH") and c.get("value")
                for c in self._cookies
            )

    def get_entra_cookie_header(self) -> str:
        with self._lock:
            self._reload_from_disk()
            if not self.has_session():
                raise WorkplaceError(
                    "SESSION_REQUIRED: aucune session Microsoft Entra disponible. "
                    "Appaire Trame avec la session Windows (ou connecte ton compte Microsoft 365)."
                )
            return "; ".join(f"{c['name']}={c['value']}" for c in self._cookies)

    def _merge_set_cookies(self, set_cookies: list[str]) -> None:
        if not set_cookies:
            return
        with self._lock:
            merged, _changed = merge_cookie_list(self._cookies, set_cookies)
            self._cookies = merged

    def invalidate_graph(self) -> None:
        with self._lock:
            self._token_cache.pop("https://graph.microsoft.com/.default openid profile", None)

    def invalidate_sharepoint(self, host: Optional[str] = None) -> None:
        target = (host or self.sharepoint_host).lower()
        with self._lock:
            self._token_cache.pop(f"https://{target}/.default openid profile", None)

    def _acquire_oauth_token(self, scope: str) -> _CachedToken:
        with self._lock:
            self._reload_from_disk()
            cached = self._token_cache.get(scope)
            if cached and cached.expires_at > self._clock() + 300:
                return cached
        cookie_header = self.get_entra_cookie_header()

        verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
            .decode("ascii")
            .rstrip("=")
        )
        params = urllib.parse.urlencode(
            {
                "client_id": TEAMS_CLIENT_ID,
                "response_type": "code",
                "redirect_uri": TEAMS_REDIRECT_URI,
                "response_mode": "fragment",
                "scope": scope,
                "prompt": "none",
                "nonce": secrets.token_hex(16),
                "state": secrets.token_hex(16),
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            }
        )
        auth_url = f"https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?{params}"
        r1 = self.transport(
            auth_url,
            method="GET",
            headers={"Cookie": cookie_header, "User-Agent": USER_AGENT},
            timeout=AUTH_TIMEOUT_S,
            follow_redirects=False,
        )
        self._merge_set_cookies(r1.set_cookies)

        loc = r1.headers.get("location", "")
        if not (300 <= r1.status < 400) or not loc:
            raise WorkplaceError(f"SESSION_EXPIRED: authorize HTTP {r1.status}")
        if "#" in loc:
            fragment = loc.split("#", 1)[1]
        elif "?" in loc:
            fragment = loc.split("?", 1)[1]
        else:
            fragment = ""
        parsed = parse_qs(fragment)
        if parsed.get("error"):
            err = parsed["error"][0]
            desc = (parsed.get("error_description") or [""])[0][:120]
            raise WorkplaceError(f"SESSION_EXPIRED: {err} ({desc})")
        code = (parsed.get("code") or [""])[0]
        if not code:
            raise WorkplaceError("SESSION_EXPIRED: aucun code OAuth retourné en mode silencieux")

        token_body = urllib.parse.urlencode(
            {
                "client_id": TEAMS_CLIENT_ID,
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": TEAMS_REDIRECT_URI,
                "code_verifier": verifier,
                "scope": scope,
            }
        ).encode("utf-8")
        r2 = self.transport(
            "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
            method="POST",
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "Origin": TEAMS_ORIGIN,
                "User-Agent": USER_AGENT,
            },
            body=token_body,
            timeout=AUTH_TIMEOUT_S,
            follow_redirects=True,
        )
        try:
            payload = r2.json() if r2.body else {}
        except ValueError:
            payload = {}
        access_token = payload.get("access_token") if isinstance(payload, dict) else None
        if not r2.ok or not access_token:
            err = payload.get("error", "") if isinstance(payload, dict) else ""
            desc = str(payload.get("error_description", "") if isinstance(payload, dict) else "")[:120]
            raise WorkplaceError(f"TOKEN_ERROR: HTTP {r2.status} {err} {desc}".strip())

        expires_in = payload.get("expires_in")
        ttl = float(expires_in) if isinstance(expires_in, (int, float)) and expires_in > 0 else 3600.0
        entry = _CachedToken(
            token=str(access_token),
            expires_at=self._clock() + ttl,
            scope=str(payload.get("scope") or scope),
        )
        with self._lock:
            self._token_cache[scope] = entry
        return entry

    def get_graph_token(self) -> str:
        return self._acquire_oauth_token("https://graph.microsoft.com/.default openid profile").token

    def get_sharepoint_token(self, host: Optional[str] = None) -> str:
        target = (host or self.sharepoint_host).strip().lower()
        if not SHAREPOINT_HOST_RE.match(target):
            raise WorkplaceError(f"Hôte SharePoint invalide : {target}")
        return self._acquire_oauth_token(f"https://{target}/.default openid profile").token

    def fetch_with_retry(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: Optional[dict[str, str]] = None,
        body: Optional[bytes] = None,
        timeout: float = DEFAULT_TIMEOUT_S,
        follow_redirects: bool = True,
    ) -> HttpResponse:
        res = self.transport(
            url,
            method=method,
            headers=headers,
            body=body,
            timeout=timeout,
            follow_redirects=follow_redirects,
        )
        if res.status in (429, 503) and method.upper() == "GET":
            time.sleep(_parse_retry_after(res.headers.get("retry-after")))
            res = self.transport(
                url,
                method=method,
                headers=headers,
                body=body,
                timeout=timeout,
                follow_redirects=follow_redirects,
            )
        return res

    def graph_get(
        self,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        allow_404: bool = False,
        timeout: float = DEFAULT_TIMEOUT_S,
    ) -> Optional[dict[str, Any]]:
        assert_allowed_url(url)

        def _call() -> HttpResponse:
            token = self.get_graph_token()
            req_headers = {
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
                **(headers or {}),
            }
            return self.fetch_with_retry(url, method="GET", headers=req_headers, timeout=timeout)

        res = _call()
        if res.status == 401:
            self.invalidate_graph()
            res = _call()
        if allow_404 and res.status == 404:
            return None
        if not res.ok:
            raise WorkplaceError(f"Microsoft Graph HTTP {res.status}")
        return res.json()

    def sp_fetch(
        self,
        host: str,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = DEFAULT_TIMEOUT_S,
    ) -> HttpResponse:
        assert_allowed_url(url)

        def _call() -> HttpResponse:
            token = self.get_sharepoint_token(host)
            req_headers = {
                "Authorization": f"Bearer {token}",
                "User-Agent": USER_AGENT,
                **(headers or {}),
            }
            return self.fetch_with_retry(url, method="GET", headers=req_headers, timeout=timeout)

        res = _call()
        if res.status == 401:
            self.invalidate_sharepoint(host)
            res = _call()
        return res
