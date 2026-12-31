from __future__ import annotations
import base64
import binascii
import re
import threading
import time
from datetime import datetime
from typing import Any, Callable, Iterable, Optional
from urllib.parse import quote

import presence as presencemod
from drivers import rail_label
from drivers.base import DeleteUncertain, EditUncertain, NeedsView, ReactUncertain, SendUncertain, TeamsDriver
from drivers.mail_ops import MailOps
from drivers.preview_watch import PreviewWatcher
from drivers.relay import RelayChannel
from drivers import readside as readsidemod
from models import (DELETED_TEXT, REACTION_KEY, CardRef, ReactionCount, reaction_emoji, FileRef, ImageRef, IncomingMessage, LinkRef, MessageRef, QuoteRef, ForwardRef, Surface,
                    WatchEntity)


class BridgeUnavailable(RuntimeError):
    # Vrai quand la commande est partie vers la page avant l'échec : elle a pu y être exécutée
    # (un envoi dont la réponse se perd n'est pas un envoi refusé).
    dispatched = False
    # Vrai quand personne n'a répondu (à distinguer d'une page qui répond « pas prête »).
    silent = False


# Received attachments: what the page reports is checked before it reaches the UI.
# A link is kept only on Microsoft's file hosts (it opens in the user's browser).
FILE_HOSTS = re.compile(r"^https://([a-z0-9-]+\.)*(sharepoint\.com|onedrive\.(live\.)?com|1drv\.ms|teams\.microsoft\.com|"
                        r"teams\.cloud\.microsoft)(/|$)", re.IGNORECASE)
IMAGE_DATA = re.compile(r"^data:image/(jpeg|png|gif);base64,[A-Za-z0-9+/]+=*$")
MAX_FILES, MAX_IMAGES, MAX_IMAGE_CHARS = 10, 8, 1_500_000

# Appel API authentifié depuis la page (webfetch) : les seuls hôtes autorisés, ceux que le
# client Teams interroge déjà. La page applique une liste au moins aussi large (elle y ajoute
# l'hôte de télémétrie de Teams, pour sa capture) ; celle-ci fait foi pour page_fetch et
# refuse tout de suite un hôte tiers (défense en profondeur).
API_HOSTS = re.compile(r"^([a-z0-9-]+\.)*(teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com|"
                       r"msg\.teams\.microsoft\.com|asyncgw\.teams\.microsoft\.com|presence\.teams\.microsoft\.com|"
                       r"substrate\.office\.com|graph\.microsoft\.com|outlook\.office365\.com)$", re.IGNORECASE)
# En-têtes d'authentification : le moteur ne les transmet jamais à la page (l'auth reste
# dans la page). On les retire des en-têtes métier avant l'envoi, en plus du filtre de la page.
AUTH_HEADER = re.compile(r"^(authorization|authentication|cookie|x-skypetoken|x-ms-\S*token|.*[-_]?token|.*bearer.*)$",
                         re.IGNORECASE)
# Service de chat (chatsvc) : chemins et paramètres permis, même liste que la page.
# Un id ne peut être ni « . » ni « .. », ni contenir un « / » ou « \ » encodé.
CHAT_PATHS = re.compile(r"/v1/users/ME/conversations(/(?!\.{1,2}(/|$))(?![^/]*%(2[fF]|5[cC]))[A-Za-z0-9%._~-]+"
                        r"(/messages(/\d{1,20})?)?)?")
CHAT_QUERY_KEYS = frozenset({"view", "pageSize", "startTime", "targetType", "syncState"})
# Id d'une conversation Teams (groupe, réunion, tête-à-tête) : « 19:…@thread.v2 », « 19:…@unq.gbl.spaces ».
CHAT_ID = re.compile(r"19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes")


def _files(raw: Any) -> list[FileRef]:
    out = []
    for f in (raw if isinstance(raw, list) else [])[:MAX_FILES]:
        name = " ".join(str((f or {}).get("name") or "").split())[:200] if isinstance(f, dict) else ""
        if not name:
            continue
        url, share = (u if FILE_HOSTS.match(u) else "" for u in (str(f.get("url") or ""), str(f.get("share") or "")))
        out.append(FileRef(name=name, url=url or share, share=share if url and share != url else "", kind="video" if f.get("kind") == "video" else ""))
    return out


# Téléchargement pré-signé d'un fichier joint (op `filelink`) : SharePoint / OneDrive seulement.
DOWNLOAD_HOSTS = re.compile(r"^https://([a-z0-9-]+\.)*(sharepoint\.com|onedrive\.(live\.)?com|1drv\.ms)/", re.IGNORECASE)


def _images(raw: Any) -> list[ImageRef]:
    out = []
    for i in (raw if isinstance(raw, list) else [])[:MAX_IMAGES * 2]:
        i = i if isinstance(i, dict) else {}
        data = i.get("data")
        ok = isinstance(data, str) and len(data) <= MAX_IMAGE_CHARS and IMAGE_DATA.match(data)
        size = [max(0, min(10_000, int(i.get(k) or 0))) if str(i.get(k) or 0).isdigit() else 0 for k in ("width", "height")]
        out.append(ImageRef(data=data if ok else None, width=size[0] if ok else 0, height=size[1] if ok else 0))
    return out


MAX_LINKS, MAX_CARDS = 20, 5
WEB_URL = re.compile(r"^https?://[^\s/?#@]+[^\s]*$", re.IGNORECASE)


# --- Sonde du cache MSAL de la page (op `msalprobe`, `diagnose.msal`) ---
# La page ne rend que des NOMS (audiences, droits) et des ÉTATS (valide, durée restante, comptes).
# Défense en profondeur : le moteur ne garde que cette forme, champ par champ. Une audience est
# une adresse https sans chemin, un droit un nom court, une erreur une ligne sans identifiant ni
# longue chaîne opaque. Rien qui ressemble à un jeton ne passe.
_MSAL_AUD = re.compile(r"https://[a-z0-9.-]{1,120}")
_MSAL_SCOPE = re.compile(r"[A-Za-z0-9._/-]{1,80}")
_MSAL_GUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_MSAL_OPAQUE = re.compile(r"[A-Za-z0-9_.~+/=-]{40,}")


def _msal_count(value: Any, top: int = 100000) -> int:
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= top
    return int(value) if ok else 0


def _msal_error(value: Any) -> str:
    line = (str(value or "").splitlines() or [""])[0]
    return _MSAL_OPAQUE.sub("{…}", _MSAL_GUID.sub("{guid}", line))[:200]


def _msal_scopes(value: Any) -> list[str]:
    names = [s for s in (value if isinstance(value, list) else []) if isinstance(s, str) and _MSAL_SCOPE.fullmatch(s)]
    return sorted(set(names))[:60]


def clean_msal_probe(res: Any) -> dict:
    """La sonde MSAL de la page, réduite à sa forme permise (noms, booléens, nombres)."""
    if not isinstance(res, dict):
        return {"ok": False, "error": "réponse illisible de la page"}
    if res.get("ok") is not True:
        return {"ok": False, "error": _msal_error(res.get("error")) or "sonde MSAL indisponible"}
    entries = res.get("entries") if isinstance(res.get("entries"), dict) else {}
    refresh = res.get("refresh") if isinstance(res.get("refresh"), dict) else {}
    out: dict = {
        "ok": True,
        "storage": res.get("storage") is True,
        "minted": res.get("minted") is True,
        "account": res.get("account") is True,
        "sign_in_required": res.get("sign_in_required") is True,
        "entries": {k: _msal_count(entries.get(k)) for k in ("plain", "sealed", "opened")},
        "refresh": {k: _msal_count(refresh.get(k)) for k in ("count", "valid")},
    }
    audiences = res.get("audiences")
    if isinstance(audiences, list):
        out["audiences"] = [
            {"aud": a["aud"], "scopes": _msal_scopes(a.get("scopes")), "valid": a.get("valid") is True,
             "expires_in_s": _msal_count(a.get("expires_in_s"), 10 ** 8)}
            for a in audiences[:30]
            if isinstance(a, dict) and isinstance(a.get("aud"), str) and _MSAL_AUD.fullmatch(a["aud"])]
    else:  # résumé de `diagnose` : un compte
        out["audiences"] = _msal_count(audiences)
    wanted = []
    for w in (res.get("wanted") if isinstance(res.get("wanted"), list) else [])[:12]:
        if not isinstance(w, dict) or not isinstance(w.get("aud"), str) or not _MSAL_AUD.fullmatch(w["aud"]):
            continue
        if w.get("ok") is True:
            row: dict = {"aud": w["aud"], "ok": True,
                         "source": w.get("source") if w.get("source") in ("cache", "memory", "refresh") else "",
                         "expires_in_s": _msal_count(w.get("expires_in_s"), 10 ** 8)}
            if "scopes" in w:
                row["scopes"] = _msal_scopes(w.get("scopes"))
        else:
            row = {"aud": w["aud"], "ok": False, "error": _msal_error(w.get("error")),
                   "refreshable": w.get("refreshable") is True}
        wanted.append(row)
    out["wanted"] = wanted
    return out


# --- Temps réel (Trouter) : indices rendus par l'op `chatevents` (docs/teams-web-api.md, § 18) ---
# Un indice ne porte jamais de contenu : une sorte prise dans une liste fermée, un id de
# conversation et un id de message vérifiés, le début ou la fin d'une saisie et qui écrit. Le
# moteur revérifie chaque champ ; tout le reste est écarté.
EVENT_KINDS = frozenset({"new_message", "message_update", "thread_update", "thread_activity", "typing",
                         "read_receipt", "pins_changed", "other"})
# Sortes comptées par la page (diagnostic), en plus de celles remises au moteur.
_TROUTER_KINDS = tuple(sorted(EVENT_KINDS | {"control", "presence"}))
_EVENT_MID = re.compile(r"\d{1,20}")
_EVENT_MRI = re.compile(r"8:orgid:[0-9a-f-]{1,64}")
_EVENT_SOURCES = ("own", "tap", "both")
_TROUTER_STATES = ("off", "waiting", "connecting", "authenticating", "registering", "ready")
_TROUTER_ERRORS = ("", "no_token", "no_host", "socket", "connect_timeout", "registrar", "surl", "silence", "closed")
EVENTS_MAX = 200


def _age_ms(value: Any) -> Optional[int]:
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 10 ** 10
    return int(value) if ok else None


def clean_chat_events(res: Any) -> dict:
    """La réponse de `chatevents`, réduite à sa forme permise : {events, lost, own, tap}.
    `own` / `tap` : la source est connectée (booléen) et l'âge de sa dernière trame (ms, ou None)."""
    if not isinstance(res, dict) or res.get("ok") is not True:
        raise ValueError("réponse illisible de la page")
    events: list[dict] = []
    for raw in (res.get("events") if isinstance(res.get("events"), list) else [])[:EVENTS_MAX]:
        if not isinstance(raw, dict) or raw.get("kind") not in EVENT_KINDS:
            continue
        conv = raw.get("conv")
        conv = conv if isinstance(conv, str) and CHAT_ID.fullmatch(conv) else ""
        if not conv and raw["kind"] != "other":
            continue
        row: dict = {"kind": raw["kind"], "conv": conv, "n": max(1, _msal_count(raw.get("n"), 10 ** 6)),
                     "at": _msal_count(raw.get("at"), 10 ** 14),
                     "source": raw.get("source") if raw.get("source") in _EVENT_SOURCES else ""}
        mid = raw.get("mid")
        if isinstance(mid, str) and _EVENT_MID.fullmatch(mid) and raw["kind"] in ("new_message", "message_update"):
            row["mid"] = mid
        if raw["kind"] == "typing":
            if raw.get("typing") not in ("start", "clear"):
                continue
            row["typing"] = raw["typing"]
            mri = raw.get("mri")
            if isinstance(mri, str) and _EVENT_MRI.fullmatch(mri):
                row["mri"] = mri
            if isinstance(raw.get("name"), str):
                row["name"] = _one_line(raw["name"], 80)
        events.append(row)
    state = res.get("state") if isinstance(res.get("state"), dict) else {}
    own = state.get("own") if isinstance(state.get("own"), dict) else {}
    tap = state.get("tap") if isinstance(state.get("tap"), dict) else {}
    return {"events": events, "lost": _msal_count(res.get("lost"), 10 ** 6),
            "own": {"ready": own.get("ready") is True, "age_ms": _age_ms(own.get("age_ms"))},
            "tap": {"ready": _msal_count(tap.get("open"), 1000) > 0, "age_ms": _age_ms(tap.get("age_ms"))}}


def clean_trouter_diag(res: Any) -> Optional[dict]:
    """`diagnose.page.trouter`, réduit à sa forme permise : des états pris dans des listes
    fermées, des comptes et des âges en secondes. Rien qui puisse porter un jeton, un identifiant
    de point de terminaison, un hôte ou un id de conversation."""
    if not isinstance(res, dict):
        return None

    def part(key: str) -> dict:
        return res[key] if isinstance(res.get(key), dict) else {}

    def age(value: Any) -> Optional[int]:
        ok = isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 10 ** 8
        return int(value) if ok else None

    def kinds(value: Any) -> dict:
        table = value if isinstance(value, dict) else {}
        return {k: n for k in _TROUTER_KINDS if (n := _msal_count(table.get(k), 10 ** 9))}

    own, tap, queue, poll = part("own"), part("tap"), part("queue"), part("poll")
    return {
        "own": {
            "enabled": own.get("enabled") is True,
            "state": own.get("state") if own.get("state") in _TROUTER_STATES else "",
            "ready": own.get("ready") is True,
            "error": own.get("error") if own.get("error") in _TROUTER_ERRORS else "other",
            "host_source": own.get("host_source") if own.get("host_source") in ("authz", "tap") else "",
            "connects": _msal_count(own.get("connects")), "reconnects": _msal_count(own.get("reconnects")),
            "registrar_status": _msal_count(own.get("registrar_status"), 999),
            "unregister_status": _msal_count(own.get("unregister_status"), 999),
            "registered_age_s": age(own.get("registered_age_s")),
            "frames": _msal_count(own.get("frames"), 10 ** 9),
            "last_frame_age_s": age(own.get("last_frame_age_s")),
            "last_event_age_s": age(own.get("last_event_age_s")),
            "events": kinds(own.get("events")), "losses": _msal_count(own.get("losses")),
        },
        "tap": {
            "sockets_seen": _msal_count(tap.get("sockets_seen")), "sockets_open": _msal_count(tap.get("sockets_open")),
            "frames": _msal_count(tap.get("frames"), 10 ** 9),
            "last_frame_age_s": age(tap.get("last_frame_age_s")),
            "last_event_age_s": age(tap.get("last_event_age_s")),
            "events": kinds(tap.get("events")), "losses": _msal_count(tap.get("losses")),
        },
        "queue": {"size": _msal_count(queue.get("size")), "dropped": _msal_count(queue.get("dropped"), 10 ** 9),
                  "delivered": _msal_count(queue.get("delivered"), 10 ** 9)},
        "poll": {"calls": _msal_count(poll.get("calls"), 10 ** 9), "last_age_s": age(poll.get("last_age_s")),
                 "waiting": poll.get("waiting") is True},
    }
# --- Sonde de forme de la recherche Substrate (op `substrateshape`, § 19) ---
# La page décrit la réponse par des noms de champs et des types ; le moteur ne garde que cela :
# un nom de champ court, un type connu (« str(34;date) », « number », « array(3) »…), un nombre
# d'éléments. Une chaîne qui n'est pas un type est écartée : aucune valeur ne passe.
_SHAPE_KEY = re.compile(r"[A-Za-z][A-Za-z0-9_.:-]{0,80}|<id>|<clé>")
_SHAPE_TYPE = re.compile(r"null|number|boolean|bigint|undefined|str\(\d{1,9}(;(conv|mri|guid|digits|date|marks))?\)"
                         r"|array\(\d{1,9}\)|object\(\d{1,9}\)")
_SHAPE_COUNTS = ("entity_sets", "results", "parsed", "with_message", "with_root", "with_sender", "with_time",
                 "with_marks", "mine", "total")
SEARCH_STAGES = frozenset({"token", "identity", "throttled", "http", "network", "shape", "query"})


def _clean_shape(value: Any, depth: int = 0, budget: Optional[list] = None) -> Any:
    budget = budget if budget is not None else [3000]
    budget[0] -= 1
    if budget[0] < 0 or depth > 30:
        return None
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if 0 <= value < 10 ** 9 else None
    if isinstance(value, str):
        return value if _SHAPE_TYPE.fullmatch(value) else None
    if isinstance(value, dict):
        out = {}
        for k, v in list(value.items())[:90]:
            if isinstance(k, str) and _SHAPE_KEY.fullmatch(k):
                out[k] = _clean_shape(v, depth + 1, budget)
        return out
    return None


def _count(value: Any, limit: int = 10 ** 9) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= limit else 0


def clean_substrate_shape(res: Any) -> dict:
    """La sonde `substrateshape` réduite à sa forme permise : statuts, comptes, noms de champs
    et types. Rien d'autre ne sort (ni texte, ni id, ni jeton)."""
    if not isinstance(res, dict):
        return {"ok": False, "error": "réponse illisible de la page"}
    out: dict = {"ok": res.get("ok") is True, "status": _count(res.get("status"), 999), "init": _count(res.get("init"), 999)}
    if not out["ok"]:
        stage = str(res.get("stage") or "")
        out["stage"] = stage if stage in SEARCH_STAGES else ""
        out["error"] = _one_line(res.get("error"), 200)
        return out
    counts = res.get("counts") if isinstance(res.get("counts"), dict) else {}
    out["counts"] = {**{k: _count(counts.get(k)) for k in _SHAPE_COUNTS}, "more": counts.get("more") is True}
    out["understood"] = res.get("understood") is True
    out["shape"] = _clean_shape(res.get("shape"))
    return out


def clean_substrate_state(res: Any) -> Optional[dict]:
    """État de la recherche Substrate dans `diagnose` : dernier essai (étape, statut, comptes) et
    pause en cours. Des nombres et des noms d'étape seulement."""
    if not isinstance(res, dict):
        return None
    last = res.get("last") if isinstance(res.get("last"), dict) else None
    out: dict = {"throttled_s": _count(res.get("throttled_s"), 600), "searches": _count(res.get("searches")),
                 "throttled": _count(res.get("throttled")), "refused": _count(res.get("refused")), "last": None}
    if last:
        stage = str(last.get("stage") or "")
        out["last"] = {"ok": last.get("ok") is True, "stage": stage if stage in SEARCH_STAGES or stage == "ok" else "",
                       "status": _count(last.get("status"), 999), "pages": _count(last.get("pages"), 100),
                       "results": _count(last.get("results"), 1000), "at": _count(last.get("at"), 10 ** 14)}
    return out


# --- Transcription lue sur SharePoint / Stream dans la page (ops `sptranscript`, `sptranscriptshape`) ---
# La page ne rend que des prises de parole ({speaker, time, text}), un nombre d'enregistrements ou
# un code de raison. Défense en profondeur : le moteur ne garde que cette forme, champ par champ ;
# aucun lien, aucun identifiant de lecteur ou de fichier, rien qui ressemble à un jeton ne passe.
SP_TRANSCRIPT_REASONS = frozenset({"no_recording", "no_transcript", "denied", "token", "shape", "throttled",
                                   "not_found", "empty", "error"})
_SP_TIME = re.compile(r"\d{1,3}:\d{2}:\d{2}")
_SP_JWT = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.|\bBearer\s+[A-Za-z0-9_.~+/=-]{20,}", re.I)
_SP_MAX_ENTRIES = 20_000
_SP_NAME = re.compile(r"[A-Za-z][A-Za-z0-9:_-]{0,40}")
_SP_KEY = re.compile(r"<clé>|[A-Za-z@_$][A-Za-z0-9@_.$#-]{0,59}")
_SP_LEAF = re.compile(r"null|string|number|boolean|object|undefined|bigint|array\(\d{1,9}\)|str\(\d{1,9}\)|str:[9:.+TZ -]{1,40}")


def _sp_error(value: Any) -> str:
    return _SP_JWT.sub("{…}", _msal_error(value))


def clean_sp_transcript(res: Any) -> dict:
    """La réponse de `sptranscript`, réduite à sa forme permise : {ok, entries, recordings} ou
    {ok: False, reason, error[, status, retry_in_s]}."""
    if not isinstance(res, dict):
        return {"ok": False, "reason": "error", "error": "réponse illisible de la page"}
    if res.get("ok") is not True:
        reason = res.get("reason")
        out: dict = {"ok": False, "reason": reason if isinstance(reason, str) and reason in SP_TRANSCRIPT_REASONS else "error",
                     "error": _sp_error(res.get("error"))}
        if _msal_count(res.get("status"), 599):
            out["status"] = _msal_count(res.get("status"), 599)
        if _msal_count(res.get("retry_in_s"), 3600):
            out["retry_in_s"] = _msal_count(res.get("retry_in_s"), 3600)
        return out
    entries = []
    raw = res.get("entries")
    for e in (raw if isinstance(raw, list) else [])[:_SP_MAX_ENTRIES]:
        if not isinstance(e, dict) or not isinstance(e.get("text"), str):
            continue
        text = _one_line(e.get("text"), 4000)
        speaker = _one_line(e.get("speaker"), 120) if isinstance(e.get("speaker"), str) else ""
        # Une transcription ne contient pas de jeton : une entrée qui en a la forme est écartée.
        if not text or not speaker or _SP_JWT.search(text) or _SP_JWT.search(speaker):
            continue
        when = e.get("time") if isinstance(e.get("time"), str) and _SP_TIME.fullmatch(e["time"]) else ""
        entries.append({"speaker": speaker, "time": when, "text": text})
    if not entries:
        return {"ok": False, "reason": "empty", "error": "transcription vide"}
    return {"ok": True, "entries": entries, "recordings": max(1, _msal_count(res.get("recordings"), 50))}


def _sp_shape(value: Any, depth: int = 0) -> Any:
    """Une structure rendue par la sonde : noms de champs, types, longueurs. Tout le reste tombe."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return _msal_count(value, 10 ** 9)
    if isinstance(value, str):
        return value if _SP_LEAF.fullmatch(value) else None
    if depth > 8:
        return None
    if isinstance(value, list):  # noms de champs facultatifs
        return [k for k in value[:60] if isinstance(k, str) and _SP_KEY.fullmatch(k)]
    if isinstance(value, dict):
        return {k: _sp_shape(v, depth + 1) for k, v in list(value.items())[:60] if isinstance(k, str) and _SP_KEY.fullmatch(k)}
    return None


def clean_sp_shapes(res: Any) -> dict:
    """La sonde `sptranscriptshape`, réduite à sa forme permise : statuts, compteurs, booléens,
    noms de balises et de champs, types. Jamais un texte, un nom de personne, un lien ni un id."""
    if not isinstance(res, dict):
        return {"ok": False, "error": "réponse illisible de la page"}
    names = lambda v, n: [s for s in (v if isinstance(v, list) else [])[:n] if isinstance(s, str) and _SP_NAME.fullmatch(s)]  # noqa: E731
    chat = res.get("chat") if isinstance(res.get("chat"), dict) else {}
    out: dict = {"ok": res.get("ok") is True,
                 "chat": {"status": _msal_count(chat.get("status"), 599), "messages": _msal_count(chat.get("messages"))}}
    if isinstance(chat.get("recordings"), list):
        out["chat"]["recordings"] = [
            {"tags": names(r.get("tags"), 30),
             "attrs": {k: names(v, 20) for k, v in list((r.get("attrs") if isinstance(r.get("attrs"), dict) else {}).items())[:30]
                       if isinstance(k, str) and _SP_NAME.fullmatch(k)},
             "status": r["status"] if isinstance(r.get("status"), str) and re.fullmatch(r"[a-z]{1,20}", r["status"]) else "",
             "link": r.get("link") if r.get("link") in ("href", "item") else "",
             "sharepoint": r.get("sharepoint") is True, "call_id": r.get("call_id") is True}
            for r in chat["recordings"][:10] if isinstance(r, dict)]
    occ = chat.get("occurrence")
    if isinstance(occ, dict):
        out["chat"]["occurrence"] = {**{k: occ.get(k) is True for k in ("end", "start", "call_id", "by_call")},
                                     "recordings": _msal_count(occ.get("recordings"), 1000),
                                     "refused": _msal_count(occ.get("refused"), 1000)}
    for step in ("item", "list", "content"):
        s = res.get(step)
        if not isinstance(s, dict):
            continue
        row: dict = {"status": _msal_count(s.get("status"), 599)}
        if "shape" in s:
            row["shape"] = _sp_shape(s.get("shape"))
        if isinstance(s.get("reason"), str):
            row["reason"] = s["reason"] if s["reason"] in SP_TRANSCRIPT_REASONS else "error"
            row["error"] = _sp_error(s.get("error"))
        for k in ("total", "visible", "entries", "turns", "timed"):
            if k in s:
                row[k] = _msal_count(s.get(k), 10 ** 7)
        out[step] = row
    if "turns" in res:
        out["turns"] = _msal_count(res.get("turns"), 10 ** 7)
    if isinstance(res.get("reason"), str):
        out["reason"] = res["reason"] if res["reason"] in SP_TRANSCRIPT_REASONS else "error"
        out["error"] = _sp_error(res.get("error"))
    elif not out["ok"]:
        out["error"] = _sp_error(res.get("error")) or "sonde indisponible"
    return out


# --- Message avec pièces jointes envoyé par les services dans la page (ops `chatattach`, `chatattachtest`) ---
# docs/teams-web-api.md, § 21. La page ne rend que {ok, id, images, files}, « rien n'est parti »
# ou « incertain », et pour l'auto-test des statuts et des structures. Défense en profondeur : le
# moteur ne garde que cette forme, champ par champ. Tout ce qui n'est ni un succès complet ni un
# « rien n'est parti » explicite devient « incertain » : jamais renvoyé sans l'utilisateur.
ATTACH_STAGES = frozenset({"check", "verify", "token", "upload", "share", "image", "send", "proof", "error", "ok"})
ATTACH_RESULTS = frozenset({"ok", "not_sent", "uncertain"})
_ATTACH_URL = re.compile(r"https?://\S+", re.I)
_ATTACH_PATH = re.compile(r"[A-Za-z@_$][A-Za-z0-9@_.$\[\]-]{0,119}")
_ATTACH_TYPE = re.compile(r"null|string|number|boolean|object|undefined|bigint")
_ATTACH_UNCERTAIN = "envoi non confirmé : vérifie dans Teams avant de renvoyer"


def _attach_error(value: Any) -> str:
    return _sp_error(_ATTACH_URL.sub("{lien}", (str(value or "").splitlines() or [""])[0]))


def _attach_stage(value: Any) -> str:
    return value if isinstance(value, str) and value in ATTACH_STAGES else ""


def clean_attach_result(res: Any, expected: Optional[int] = None) -> dict:
    """La réponse de `chatattach`, réduite à l'une de ses trois formes : {ok, id, images, files},
    {attempted: False} (aucun message n'est parti, la page peut envoyer) ou {uncertain: True}.
    `expected` : nombre de pièces jointes données ; un succès qui n'en compte pas autant est incertain."""
    def uncertain(error: str, **more: Any) -> dict:
        return {"ok": False, "attempted": True, "uncertain": True, "error": error, **more}

    if not isinstance(res, dict):
        return uncertain("réponse illisible de la page")
    mid = res.get("id") if isinstance(res.get("id"), str) and re.fullmatch(r"\d{1,20}", res["id"]) else None
    stage = _attach_stage(res.get("stage"))
    if res.get("ok") is True:
        images, files = _msal_count(res.get("images"), 10), _msal_count(res.get("files"), 10)
        if mid and res.get("uncertain") is not True and (expected is None or images + files == expected):
            return {"ok": True, "id": mid, "images": images, "files": files, "stage": "ok"}
        return uncertain("réponse inattendue de la page après l'envoi : vérifie dans Teams avant de renvoyer",
                         **({"id": mid} if mid else {}), stage=stage)
    error = _attach_error(res.get("error"))
    if res.get("attempted") is False and res.get("uncertain") is not True:
        out: dict = {"ok": False, "attempted": False, "error": error or "envoi par l'API non tenté", "stage": stage}
        for key in ("orphans", "images_left"):
            if _msal_count(res.get(key), 10):
                out[key] = _msal_count(res.get(key), 10)
        return out
    return uncertain(error or _ATTACH_UNCERTAIN, **({"id": mid} if mid else {}), stage=stage)


def _attach_shape(value: Any, depth: int = 0) -> Any:
    """Une structure rendue par l'auto-test : noms de champs et noms de types. Le reste tombe."""
    if isinstance(value, str):
        return value if _ATTACH_TYPE.fullmatch(value) else None
    if isinstance(value, bool) or value is None or depth > 8:
        return None
    if isinstance(value, (int, float)):
        return _msal_count(value, 1000)
    if isinstance(value, list):  # noms d'attributs
        return [k for k in value[:30] if isinstance(k, str) and _SP_NAME.fullmatch(k)]
    if isinstance(value, dict):
        return {k: _attach_shape(v, depth + 1) for k, v in list(value.items())[:60] if isinstance(k, str) and _SP_KEY.fullmatch(k)}
    return None


def _attach_message_shape(value: Any) -> Optional[dict]:
    if not isinstance(value, dict):
        return None
    encoding = value.get("files_encoding")
    return {"fields": _attach_shape(value.get("fields")) if isinstance(value.get("fields"), dict) else {},
            "properties": _attach_shape(value.get("properties")) if isinstance(value.get("properties"), dict) else {},
            "files_encoding": encoding if encoding in ("absent", "array", "json", "other", "unreadable") else "",
            "files": _attach_shape(value.get("files")),
            "img": _attach_shape(value.get("img")) if isinstance(value.get("img"), list) else []}


def clean_attach_selftest(res: Any) -> dict:
    """L'auto-test `chatattachtest`, réduit à sa forme permise : résultat, étape, statuts HTTP,
    booléens, comptes, noms de champs et de types. Jamais un texte, un nom de fichier, un lien,
    un identifiant ni rien qui ressemble à un jeton."""
    if not isinstance(res, dict):
        return {"ok": False, "error": "réponse illisible de la page"}
    flag = lambda v: v if isinstance(v, bool) else None  # noqa: E731
    out: dict = {"ok": res.get("ok") is True,
                 "parts": res.get("parts") if res.get("parts") in ("image", "file", "all") else "",
                 "conversation": "notes",
                 "result": res.get("result") if res.get("result") in ATTACH_RESULTS else "",
                 "stage": _attach_stage(res.get("stage"))}
    if res.get("error"):
        out["error"] = _attach_error(res.get("error"))
    upload = res.get("upload") if isinstance(res.get("upload"), dict) else {}
    out["upload"] = {
        kind: {k: _msal_count(upload[kind].get(k), 999) for k in keys if k in upload[kind]}
        for kind, keys in (("image", ("create", "content")), ("file", ("lookup", "session", "chunks", "resumed", "item", "share")))
        if isinstance(upload.get(kind), dict)}
    message = res.get("message") if isinstance(res.get("message"), dict) else {}
    out["message"] = {"status": _msal_count(message.get("status"), 999), "proven": message.get("proven") is True}
    for key in ("written", "stored"):
        shape = _attach_message_shape(res.get(key))
        if shape is not None:
            out[key] = shape
    diff = res.get("diff")
    if isinstance(diff, dict):
        out["diff"] = {k: [x for x in (diff.get(k) if isinstance(diff.get(k), list) else [])[:80]
                           if isinstance(x, str) and _ATTACH_PATH.fullmatch(x)] for k in ("missing", "added", "changed")}
    reader = res.get("reader")
    if isinstance(reader, dict):
        images = reader.get("images") if isinstance(reader.get("images"), dict) else {}
        files = reader.get("files") if isinstance(reader.get("files"), dict) else {}
        out["reader"] = {
            "images": {"written": _msal_count(images.get("written"), 10), "read": _msal_count(images.get("read"), 10),
                       "same": images.get("same") is True},
            "files": {"written": _msal_count(files.get("written"), 10), "read": _msal_count(files.get("read"), 10),
                      "same_name": files.get("same_name") is True, "same_url": files.get("same_url") is True},
            "text": reader.get("text") is True}
    cleanup = res.get("cleanup")
    if isinstance(cleanup, dict):
        out["cleanup"] = {k: flag(cleanup.get(k)) for k in ("message", "file", "image")}
    # Un succès se prouve : envoi prouvé, lecteur d'accord, sinon ce n'en est pas un.
    proven = out["result"] == "ok" and out["message"]["proven"] and "reader" in out
    out["ok"] = bool(out["ok"] and proven)
    return out


def clean_attach_diag(res: Any) -> Optional[dict]:
    """État des envois avec pièces jointes dans `diagnose` : comptes et dernier essai (résultat,
    étape). Des nombres et des noms d'étape seulement."""
    if not isinstance(res, dict):
        return None
    out: dict = {k: _msal_count(res.get(k)) for k in ("sent", "not_sent", "uncertain", "orphans")}
    last = res.get("last") if isinstance(res.get("last"), dict) else None
    out["last"] = None if last is None else {
        "result": last.get("result") if last.get("result") in ATTACH_RESULTS else "",
        "stage": _attach_stage(last.get("stage")),
        "images": _msal_count(last.get("images"), 10), "files": _msal_count(last.get("files"), 10),
        "at": _msal_count(last.get("at"), 10 ** 14)}
    return out


# --- Actions sur un message par les services de Teams (ops `msgaction`, `msgactionshape`, § 22) ---
# Défense en profondeur : ce que la page rend est repris champ par champ. Une écriture sans issue
# lisible est « incertaine » (jamais « rien n'est parti ») ; rien qui ressemble à un jeton ne passe.
MSG_ACTION_WRITES = frozenset({"save", "pin", "forward", "schedule", "unschedule"})
MSG_ACTION_READS = frozenset({"translate", "languages", "scheduled"})
MSG_ACTION_SHAPES = frozenset({"saved", "drafts", "pinbar"})
MSG_FORWARD_MAX = 5
MSG_COMMENT_MAX = 4000
MSG_TEXT_MAX = 28000
# Envoi programmé : au moins 2 minutes devant, au plus 7 jours (comme la page).
MSG_SCHEDULE_MIN_S = 120
MSG_SCHEDULE_MAX_S = 7 * 24 * 3600
MSG_LANG = re.compile(r"[a-z]{2,3}(-[a-z]{2,4})?")
MSG_DRAFT_ID = re.compile(r"(?!\.{1,2}$)[^\s/\\?#%]{1,200}")
_MSG_MID = re.compile(r"\d{1,20}")
_MSG_STATE = re.compile(r"[A-Za-z]{0,30}")
_MSG_SHAPE_LEAF = re.compile(r"null|string|number|boolean|undefined|bigint|array\(\d{1,9}\)|object\(\d{1,9}\)|str\(\d{1,9}\)|str\(time\)")
_MSG_SHAPE_KEY = re.compile(r"<id>|<clé>|[A-Za-z][A-Za-z0-9_.:-]{0,60}")


def _msg_status(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 599 else 0


def _msg_scheduled(raw: Any) -> list[dict]:
    out = []
    for d in raw if isinstance(raw, list) else []:
        if not isinstance(d, dict):
            continue
        did, thread, at = str(d.get("id") or ""), str(d.get("thread") or ""), d.get("at")
        if not MSG_DRAFT_ID.fullmatch(did) or not CHAT_ID.fullmatch(thread):
            continue
        if not isinstance(at, int) or isinstance(at, bool) or not 0 < at < 10 ** 14:
            continue
        state = str(d.get("state") or "")
        out.append({"id": did, "thread": thread, "at": at, "text": _SP_JWT.sub("{…}", str(d.get("text") or ""))[:4000],
                    "state": state if _MSG_STATE.fullmatch(state) else ""})
    return out[:200]


def clean_message_action(kind: str, res: Any) -> dict:
    """Réponse de l'op `msgaction` : {ok} prouvé ; {attempted: False} rien n'est parti ;
    {uncertain: True} parti sans preuve. Une réponse illisible d'une écriture est incertaine."""
    write = kind in MSG_ACTION_WRITES
    if not isinstance(res, dict):
        return ({"ok": False, "attempted": True, "uncertain": True, "error": "réponse illisible de la page"} if write
                else {"ok": False, "error": "réponse illisible de la page"})
    ok = res.get("ok") is True
    out: dict = {"ok": ok}
    status = _msg_status(res.get("status"))
    if status:
        out["status"] = status
    if res.get("unavailable") is True and not ok:
        out["unavailable"] = True
    if not ok:
        out["error"] = _sp_error(res.get("error")) or "refusé par Teams"
    if write:
        if ok:
            if res.get("already") is True:
                out["already"] = True
        else:
            # Seul un « attempted: false » explicite prouve que rien n'est parti.
            out["attempted"] = res.get("attempted") is not False
            if out["attempted"] and (res.get("uncertain") is True or res.get("attempted") is not True):
                out["uncertain"] = True
        if ok and kind == "forward" and _MSG_MID.fullmatch(str(res.get("id") or "")):
            out["id"] = str(res["id"])
        if ok and kind == "schedule":
            did, at = str(res.get("id") or ""), res.get("at")
            if MSG_DRAFT_ID.fullmatch(did):
                out["id"] = did
            if isinstance(at, int) and not isinstance(at, bool) and 0 < at < 10 ** 14:
                out["at"] = at
        return out
    if not ok:
        reason = str(res.get("reason") or "")
        if re.fullmatch(r"[a-z_]{1,20}", reason):
            out["reason"] = reason
        return out
    if kind == "translate":
        lang = str(res.get("language") or "")
        out.update(text=_SP_JWT.sub("{…}", str(res.get("text") or ""))[:8000], same=res.get("same") is True,
                   language=lang if MSG_LANG.fullmatch(lang) else "")
    elif kind == "languages":
        langs = []
        for l in res.get("languages") if isinstance(res.get("languages"), list) else []:
            code = str(l.get("code") or "") if isinstance(l, dict) else ""
            name = _one_line(l.get("name"), 80) if isinstance(l, dict) else ""
            if MSG_LANG.fullmatch(code) and name:
                langs.append({"code": code, "name": name})
        out["languages"] = langs[:300]
    elif kind == "scheduled":
        out["scheduled"] = _msg_scheduled(res.get("scheduled"))
    return out


def _msg_shape(value: Any, depth: int = 0) -> Any:
    """Structure rendue par la sonde : noms de champs et types seulement, bornée."""
    if isinstance(value, str):
        return value if _MSG_SHAPE_LEAF.fullmatch(value) else "?"
    if not isinstance(value, dict) or depth > 6:
        return "?"
    out: dict = {}
    for k, v in list(value.items())[:60]:
        key = str(k)
        if not _MSG_SHAPE_KEY.fullmatch(key):
            continue
        if key == "array" and isinstance(v, int) and not isinstance(v, bool):
            out[key] = max(0, min(v, 10 ** 9))
        elif key == "first" and v is None:
            out[key] = None
        else:
            out[key] = _msg_shape(v, depth + 1)
    return out


def clean_message_action_shape(what: str, res: Any) -> dict:
    """Réponse de l'op `msgactionshape` : statuts, comptes, noms de champs et types ; jamais une valeur."""
    if not isinstance(res, dict):
        return {"ok": False, "error": "réponse illisible de la page"}
    out: dict = {"ok": res.get("ok") is True}
    status = _msg_status(res.get("status"))
    if status:
        out["status"] = status
    if res.get("unavailable") is True:
        out["unavailable"] = True
    if not out["ok"]:
        out["error"] = _sp_error(res.get("error")) or "sonde indisponible"
    if what == "saved":
        lists = res.get("lists") if isinstance(res.get("lists"), dict) else {}
        out["lists"] = {}
        for name in ("starred", "saved"):
            l = lists.get(name) if isinstance(lists.get(name), dict) else {}
            out["lists"][name] = {"ok": l.get("ok") is True, "status": _msg_status(l.get("status")),
                                  "count": _count(l.get("count"), 10000), "linked": _count(l.get("linked"), 10000)}
        out["reader"] = res.get("reader") if res.get("reader") in ("starred", "saved") else ""
        return out
    if out["ok"]:
        if what == "drafts":
            out["count"] = _count(res.get("count"), 10000)
            out["scheduled"] = _count(res.get("scheduled"), 10000)
        out["shape"] = _msg_shape(res.get("shape"))
    return out


def _one_line(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _web_url(value: Any) -> str:
    """An http(s) address, else "" : nothing else is ever opened from a message."""
    url = str(value or "").strip()
    return url if len(url) <= 2000 and WEB_URL.match(url) else ""


def _links(raw: Any) -> list[LinkRef]:
    out = []
    for link in (raw if isinstance(raw, list) else [])[:MAX_LINKS]:
        link = link if isinstance(link, dict) else {}
        url = _web_url(link.get("url"))
        if url:
            out.append(LinkRef(text=_one_line(link.get("text"), 300) or url, url=url))
    return out


def _cards(raw: Any) -> list[CardRef]:
    out = []
    for card in (raw if isinstance(raw, list) else [])[:MAX_CARDS]:
        card = card if isinstance(card, dict) else {}
        fields = card.get("fields") if isinstance(card.get("fields"), list) else []
        ref = CardRef(source=_one_line(card.get("source"), 60), title=_one_line(card.get("title"), 200),
                      url=_web_url(card.get("url")), fields=[f for f in (_one_line(x, 120) for x in fields[:3]) if f])
        if ref.title or ref.url:
            out.append(ref)
    return out


def _message_id(value: Any) -> Optional[str]:
    text = str(value or "")
    return text if re.fullmatch(r"[0-9]{10,20}", text) else None


def _quote(raw: Any) -> Optional[QuoteRef]:
    """Le message cité par une réponse, lu par la page : auteur, heure, extrait (borné)."""
    if not isinstance(raw, dict):
        return None
    text = raw.get("text") if isinstance(raw.get("text"), str) else ""
    ref = QuoteRef(id=_message_id(raw.get("id")), sender=_one_line(raw.get("sender"), 200), at=_one_line(raw.get("at"), 40), text=text.strip()[:2000])
    return ref if ref.sender or ref.text else None


def _forward(raw: Any) -> Optional[ForwardRef]:
    """L'origine d'un message transféré, lue par la page : auteur et heure (bornés)."""
    if not isinstance(raw, dict):
        return None
    mid, chat = _message_id(raw.get("id")), str(raw.get("thread") or "")
    known = bool(mid and CHAT_ID.fullmatch(chat))
    return ForwardRef(sender=_one_line(raw.get("sender"), 200), at=_one_line(raw.get("at"), 40),
                      id=mid if known else None, chat=chat if known else None)


def _reaction_counts(raw: Any) -> list[ReactionCount]:
    """Toutes les réactions d'un message, telles que la page les lit : clé, nombre, et si l'une
    est la tienne. L'emoji est déduit ici de la clé (jamais pris tel quel de la page)."""
    out: list[ReactionCount] = []
    for r in (raw if isinstance(raw, list) else [])[:30]:
        key = r.get("key") if isinstance(r, dict) else None
        if not isinstance(key, str) or not REACTION_KEY.match(key):
            continue
        try:
            count = max(1, min(9999, int(r.get("count") or 1)))
        except (TypeError, ValueError):
            count = 1
        people = [_one_line(p, 120) for p in (r.get("people") if isinstance(r.get("people"), list) else [])[:50]]
        out.append(ReactionCount(key=key, emoji=reaction_emoji(key), count=count, mine=bool(r.get("mine")),
                                 people=list(dict.fromkeys(p for p in people if p))))
    return out


def _mentions(raw: Any) -> list[str]:
    """Personnes mentionnées dans le message (@nom), sans doublon."""
    out: list[str] = []
    for name in (raw if isinstance(raw, list) else [])[:20]:
        name = _one_line(name, 200)
        if name and name not in out:
            out.append(name)
    return out


# Ce que Teams web affiche à la place d'un message supprimé (français, anglais), suivi
# un moment du lien « Annuler » collé au point : « Ce message a été supprimé.Annuler ».
_DELETED = re.compile(r"^(ce message a été supprimé|this message has been deleted)\.?\s*(annuler|undo)?$", re.I)


def _importance(raw: Any) -> Optional[str]:
    """« Important » (high) ou « Urgent » posé par l'auteur dans Teams ; rien d'autre."""
    return raw if raw in ("high", "urgent") else None


def _seen(status: Any) -> Optional[bool]:
    """Read receipt of one of your messages: True « Vu », False « Envoyé », None unknown."""
    return {"seen": True, "sent": False}.get(status) if isinstance(status, str) else None


class WebBridgeDriver(RelayChannel, MailOps, TeamsDriver):
    waits_for_relay = True
    supports_reactions = True
    supports_reply = True
    supports_mentions = True
    supports_delete = True
    supports_edit = True
    supports_teams_favorites = True
    POLL_WAIT = 20.0

    """« Teams intégré » (expérimental) : Teams web (teams.microsoft.com) in a hidden
    WebView2 window of Trame. Commands go to that page through the Trame UI, which
    relays them and returns the answers over its own WebSocket (/ws/relay/teams, see
    drivers/relay.py ; /api/teams-web/poll and /reply remain as a fallback).
    The page is read and typed into through its DOM: no mouse, no foreground window,
    the user's own Teams window is never touched."""

    RPC_TIMEOUT = 12.0
    # Réagir ou citer un ancien message : la page remonte le fil jusqu'à lui (15 s au plus).
    GESTURE_TIMEOUT = 30.0
    # Ouvrir : retrouver la ligne dans la liste, cliquer, prouver que c'est le bon fil.
    OPEN_TIMEOUT = 20.0
    POLL_SECONDS = 2.0


    def __init__(self) -> None:
        # Conversation de Trame → id Teams, quand la liste de la page ne le montre pas (tête-à-tête
        # repéré par son nom) : tenu à jour par le pilote « API Teams web » depuis le service de chat.
        self.chat_aliases: dict[str, str] = {}
        self._init_relay()
        self._names: dict[str, str] = {}
        # Conversation -> titre de la fenêtre de Teams, quand il diffère du nom de la liste (groupe
        # sans sujet : « Anthony et Maxime » dans la liste, « Anthony MARTIN +2 » en titre).
        self._titles: dict[str, str] = {}
        # Thread id -> the id Teams gives its row in the chat list (photos already read).
        self._row_ids: dict[str, str] = {}
        self._kinds: dict[str, Surface] = {}
        self._title: Optional[str] = None
        self._previews = PreviewWatcher()
        self._favorites: Optional[list[str]] = None

    def _rpc(self, op: str, timeout: Optional[float] = None, **args: Any) -> Any:
        if not self.relay_connected():
            # Rien n'est parti vers la page : un échec net, que l'interface peut relancer seule.
            err = BridgeUnavailable("Teams intégré : la fenêtre Teams de Trame n'est pas prête.")
            err.reason = "not_ready"
            raise err
        cid = next(self._ids)
        slot = {"event": threading.Event(), "op": op}
        with self._lock:
            self._pending[cid] = slot
        wait = timeout or self.RPC_TIMEOUT
        # The deadline (epoch ms) travels with the command so the page refuses it once
        # the engine has stopped waiting, even if the relay was slow to fetch it.
        self._commands.put({"id": cid, "op": op, "args": args, "deadline": time.time() + wait,
                            "deadline_ms": int((time.time() + wait - 1.0) * 1000)})
        try:
            if not slot["event"].wait(wait):
                err = self._dispatched(f"Teams intégré : pas de réponse à « {op} » ({self._no_answer(slot)}).")
                err.silent = True
                raise err
            result = slot.get("result")
            # Teams a refusé (ou l'opération a planté dans la page) : un repère a peut-être
            # changé, le moteur recontrôle la page plutôt que d'attendre l'heure suivante.
            if op not in self._QUIET_OPS and (not slot.get("ok") or (isinstance(result, dict) and result.get("ok") is False)):
                self._page_failed()
            if not slot.get("ok"):
                raise self._dispatched(f"Teams intégré : {slot.get('error') or op + ' a échoué'}")
            return result
        finally:
            with self._lock:
                self._pending.pop(cid, None)

    @staticmethod
    def _dispatched(message: str) -> BridgeUnavailable:
        err = BridgeUnavailable(message)
        err.dispatched = True
        return err

    # Opérations sans geste dans Teams : leur échec ne dit rien des repères.
    _QUIET_OPS = frozenset({"ping", "title", "probe", "diagnose", "msalprobe", "webfetch", "filelink", "maillist", "mailfolders", "mailfiles", "mailcount", "mailthread", "mailsearch", "mailgesture", "maildraftattachment", "mailready", "mailattachment", "mailanalysisfiles", "calendarreminderprobe", "calendareventbody"})
    # Lecture sur SharePoint dans la page : « pas d'enregistrement » n'est pas une panne de la page.
    _QUIET_OPS = _QUIET_OPS | {"sptranscript", "sptranscriptshape"}

    # Indices temps réel : une attente longue, sans geste dans Teams.
    _QUIET_OPS = _QUIET_OPS | {"chatevents"}
    # Recherche Substrate et sa sonde (API seule) : sur leur propre ligne.
    _QUIET_OPS = _QUIET_OPS | {"substratesearch", "substrateshape"}
    # Pièces jointes par les services (API seule) : « rien n'est parti » ne dit rien des repères.
    _QUIET_OPS = _QUIET_OPS | {"chatattach", "chatattachtest"}

    # Actions sur un message par les services de Teams et leur sonde (API seule) : sur leur propre ligne.
    _QUIET_OPS = _QUIET_OPS | {"msgaction", "msgactionshape"}
    # Lecture enrichie (§ 23, API seule) : un refus du service ne dit rien des repères de la page.
    _QUIET_OPS = _QUIET_OPS | {"chatfeedread", "chatreceipts", "chattyping", "chatwindow"}
    # Équipes et canaux (§ 24, API seule) : un refus de l'agrégateur ne dit rien des repères.
    _QUIET_OPS = _QUIET_OPS | {"teamslist"}

    _READ_OPS = frozenset({
        "ping", "title", "probe", "diagnose", "msalprobe", "list", "read", "open", "recaps", "transcript",
        "photos", "myphoto", "mystatus", "search", "calltargets", "chatevents", "chatlist", "chatread",
        "chatmembers", "chatroster", "chatactivity", "chatprefs", "chatstarred", "chatsearch", "chatmeetings",
        "teamslist", "chatreceipts", "chatwindow", "chatsvc", "chatdm", "meetingshapes", "graphpins", "graphtranscript",
        "sptranscript", "sptranscriptshape", "substratesearch", "substrateshape", "msgactionshape",
        "calendarevents", "calendareventbody", "calendarreminderprobe", "maillist", "mailfolders", "mailfiles",
        "mailcount", "mailthread", "mailsearch", "mailready", "mailattachment", "mailanalysisfiles"})

    def _page_failed(self) -> None:
        hook = self.on_page_failure
        if hook is not None:
            try:
                hook()
            except Exception:
                pass

    def probe_page(self) -> Optional[dict]:
        # Lecture seule dans la page ; un survol du dernier message au plus (voir le pont).
        res = self._rpc("probe", timeout=8)
        return res if isinstance(res, dict) else None

    # --- TeamsDriver ---
    def status(self) -> dict:
        try:
            ping = self._rpc("ping", timeout=4)
        except Exception as e:
            return {"relay": self.relay_connected(), "ready": False, "error": str(e),
                    "silent": bool(getattr(e, "silent", False))}
        self._title = ping.get("title")
        return {"relay": True, "ready": bool(ping.get("ready")), "title": ping.get("title")}

    def selftest(self) -> bool:
        return bool(self.status().get("ready"))

    def _items(self, deep: bool = False) -> list[dict]:
        out = []
        seen: set[str] = set()
        raw = self._rpc("list", timeout=20, deep=True) if deep else self._rpc("list")
        # Section Favoris : son en-tête dit si elle est dépliée ; repliée, ses conversations
        # ne sont pas dessinées et la liste lue ne dit rien des favoris.
        folder = next((f for f in raw or [] if f.get("folder") == "favorites"), None)
        favorites: Optional[list[str]] = [] if folder and "expanded=true" in (folder.get("aria") or "") else None
        for it in raw or []:
            label = rail_label.parse(it.get("label") or "")
            if it.get("folder") or not label.name or rail_label.is_structural(label.name, it.get("aria") or ""):
                continue
            thread_id = rail_label.stable_id(it.get("id") or "") or f"name:{label.name}"
            if thread_id in seen:
                continue
            seen.add(thread_id)
            # The web label carries no kind: group and meeting chats are told by their id.
            if label.surface == Surface.dm and "@thread." in thread_id:
                label.surface = Surface.group
            # The web label is the visible text: presence is only on the avatar badge,
            # which the page reads apart (labels near the avatar, filtered here).
            if label.surface == Surface.dm and not label.is_self:
                label.presence = presencemod.first_of(it.get("presence")) or label.presence
                self._note_presence(thread_id, label.presence)
            self._note_activity(thread_id, typing=bool(it.get("typing") or it.get("typing_text")),
                                typing_text=it.get("typing_text") if it.get("open") else None,
                                seen=_seen(it.get("status")) if it.get("open") else None)
            out.append({**it, "thread_id": thread_id, "parsed": label})
            self._names[thread_id] = label.name
            self._kinds[thread_id] = label.surface
            if favorites is not None and it.get("fav"):
                favorites.append(thread_id)
        if favorites is not None:
            self._note_favorites(favorites)
        return out

    def _note_favorites(self, favorites: list[str]) -> None:
        changed = favorites != self._favorites
        self._favorites = favorites
        hook = self.on_favorites
        if changed and hook is not None:
            try:
                hook(list(favorites))
            except Exception:
                pass

    def teams_favorites(self) -> Optional[list[str]]:
        return list(self._favorites) if self._favorites is not None else None

    def set_teams_favorite(self, thread_id: str, favorite: bool) -> bool:
        try:
            res = self._rpc("favorite", name=self._name(thread_id), favorite=bool(favorite), timeout=12) or {}
        except Exception as e:
            self.last_error = str(e)
            return False
        if not res.get("ok"):
            self.last_error = f"Teams intégré : {res.get('error') or 'favori refusé'}"
            return False
        try:
            self._items()  # relit la section Favoris : le moteur s'aligne tout de suite
        except Exception:
            pass
        return True

    def list_all_conversations(self) -> list[WatchEntity]:
        """The whole chat list: Teams only draws its beginning until it is scrolled."""
        return self.list_conversations(deep=True)

    def list_conversations(self, deep: bool = False) -> list[WatchEntity]:
        return self._entities(self._items(deep))

    def _entities(self, items: list[dict]) -> list[WatchEntity]:
        out = []
        for rank, it in enumerate(items):
            label = it["parsed"]
            self._names[it["thread_id"]] = label.name
            self._kinds[it["thread_id"]] = label.surface
            own = label.preview if label.preview_sender == "You" else None
            out.append(WatchEntity(thread_id=it["thread_id"], display_name=label.name, surface=label.surface,
                                   rank=rank, last_activity=label.last_time, unread=label.unread,
                                   is_self=label.is_self, own_preview=own, presence=label.presence,
                                   last_preview=label.list_preview()))
        return out

    def is_screen_sharing(self) -> bool:
        return False

    def _name(self, thread_id: str) -> str:
        return self._names.get(thread_id) or (thread_id[5:] if thread_id.startswith("name:") else thread_id)

    def _shown_name(self, thread_id: str) -> str:
        """Le nom que la page doit afficher en titre pour agir dans cette conversation."""
        return self._titles.get(thread_id) or self._name(thread_id)

    def active_thread(self) -> Optional[str]:
        try:
            title = rail_label.title_conversation(self._rpc("title", timeout=4) or "")
        except Exception:
            return None
        if not title:
            return None
        # La dernière ouverte d'abord : deux groupes peuvent porter le même titre.
        for tid, name in [*reversed(list(self._titles.items())), *list(self._names.items())]:
            if rail_label.same_name(name, title):
                return tid
        return f"name:{title}"

    def open_thread(self, thread_id: str) -> bool:
        name = self._name(thread_id)
        chat = self.chat_id(thread_id)
        try:
            res = self._rpc("open", name=name, id=chat or "", timeout=self.OPEN_TIMEOUT)
        except Exception as e:
            self.last_error = str(e)
            return False
        shown = rail_label.title_conversation((res or {}).get("title") or "") or ""
        confirmed = res and (res.get("id") == chat if chat else rail_label.same_name(shown, name))
        if res and res.get("ok") and shown and confirmed:
            self._titles.pop(thread_id, None)
            if res.get("titled"):
                self._titles[thread_id] = shown
            else:
                self._names[thread_id] = shown
            return True
        self.last_error = (f"Teams intégré : « {name} » pas ouverte"
                           f" ({(res or {}).get('error') or 'titre affiché : ' + (shown or 'aucun')})")
        return False

    # Réunions terminées : cartes « récapitulatif » de la conversation de réunion, et
    # transcription relue dans l'iframe SharePoint de l'onglet « Transcript ».
    supports_transcripts = True
    TRANSCRIPT_TIMEOUT = 150.0

    def _meeting_recaps_active(self) -> list[dict]:
        res = self._rpc("recaps", timeout=10) or {}
        return [r for r in res.get("recaps") or [] if isinstance(r, dict)]

    def meeting_transcript(self, thread_id: str, mid: str, probe: bool = False) -> dict:
        # The chat is opened by its name: a restarted engine learns it from the list first.
        if thread_id not in self._names:
            try:
                self._items()
            except Exception as e:
                return {"ok": False, "reason": "not_found", "error": str(e)}
        return super().meeting_transcript(thread_id, mid, probe)

    def _meeting_transcript_active(self, mid: str, probe: bool = False) -> dict:
        res = self._rpc("transcript", timeout=self.TRANSCRIPT_TIMEOUT, mid=str(mid), probe=bool(probe))
        return res if isinstance(res, dict) else {"ok": False, "reason": "error", "error": "réponse illisible"}

    # Teams web: « Nouvelle conversation », the person picked in the « À » field. Teams'
    # people search is not offered on its own: only the name the user chose is resolved.
    can_start_chat = True

    def _clear_active(self, thread_id: str) -> bool:
        res = self._rpc("clearcompose", name=self._shown_name(thread_id), timeout=10) or {}
        if not res.get("ok"):
            self.last_error = f"Teams intégré : {res.get('error') or 'zone de saisie non vidée'}"
            return False
        return True

    def mark_read(self, thread_id: str) -> bool:
        try:
            res = self._rpc("markread", name=self._name(thread_id), timeout=8) or {}
        except Exception as e:
            self.last_error = str(e)
            return False
        if not res.get("ok"):
            self.last_error = f"Teams intégré : {res.get('error') or 'marquer comme lu refusé'}"
            return False
        return True

    def start_chat(self, name: str) -> Optional[WatchEntity]:
        name = " ".join((name or "").split())
        try:
            res = self._rpc("newchat", name=name, timeout=25) or {}
        except Exception as e:
            self.last_error = str(e)
            return None
        shown = rail_label.title_conversation(res.get("title") or "") or ""
        if not (res.get("ok") and rail_label.same_name(shown, name)):
            self.last_error = (f"Teams intégré : conversation avec « {name} » pas ouverte"
                               f" ({res.get('error') or 'titre affiché : ' + (shown or 'aucun')})")
            return None
        # A chat that already had messages is in the list with its stable id; a brand-new
        # one only appears there after its first message: it goes by its name until then.
        thread_id = next((t for t, n in self._names.items()
                          if rail_label.same_name(n, shown) and self._kinds.get(t) == Surface.dm), None)
        if thread_id is None:
            try:
                thread_id = next((it["thread_id"] for it in self._items()
                                  if rail_label.same_name(it["parsed"].name, shown) and it["parsed"].surface == Surface.dm), None)
            except Exception:
                thread_id = None
        thread_id = thread_id or f"name:{shown}"
        self._names[thread_id] = shown
        self._kinds[thread_id] = Surface.dm
        return WatchEntity(thread_id=thread_id, display_name=shown, surface=Surface.dm)

    # Teams web: the profile button (avatar, top right) says the status; its menu
    # « Modifier l'état » lists the choices, and holds the status message.
    can_set_status = True

    def my_status(self, with_message: bool = False) -> dict:
        res = self._rpc("mystatus", message=with_message, timeout=10 if with_message else 4) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'statut illisible'}")
        out: dict = {"presence": presencemod.own_from_labels(res.get("labels"))}
        if with_message:
            out["message"] = " ".join(str(res.get("message") or "").split())
        return out

    MAX_PHOTO_CHARS = 200_000

    can_link_files = True

    def file_link(self, url: str, thread_id: Optional[str] = None, show: bool = False, share: str = "") -> dict:
        if not FILE_HOSTS.match(url or "") or (share and not FILE_HOSTS.match(share)):
            raise ValueError("lien hors SharePoint / OneDrive")
        links = {"url": url, "share": share} if share else {"url": url}
        if not show:
            res = self._rpc("filelink", timeout=20, **links) or {}
        else:
            if not thread_id:
                raise NeedsView("conversation du fichier inconnue")
            # The chat is opened by its name: a restarted engine learns it from the list first.
            if thread_id not in self._names:
                self._items()
            with self.focused(thread_id, restore=True) as focus:
                if not focus.ok:
                    raise BridgeUnavailable(f"Teams intégré : {focus.reason}")
                res = self._rpc("filelink", timeout=25, show=True, **links) or {}
        if not isinstance(res, dict) or not res.get("ok"):
            error = (res or {}).get("error") if isinstance(res, dict) else None
            if isinstance(res, dict) and res.get("reason") == "no_auth" and not show:
                raise NeedsView(error or "Teams n'a pas encore ouvert ce fichier")
            raise BridgeUnavailable(f"Teams intégré : {error or 'lien de téléchargement illisible'}")
        link = str(res.get("url") or "")
        if not DOWNLOAD_HOSTS.match(link) or len(link) > 4000:
            raise BridgeUnavailable("Teams intégré : lien de téléchargement inattendu")
        size = res.get("size")
        return {"name": _one_line(res.get("name"), 200), "size": size if isinstance(size, int) and size >= 0 else 0,
                "mime": _one_line(res.get("mime"), 100), "url": link}

    def my_photo(self) -> Optional[str]:
        res = self._rpc("myphoto", timeout=6) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'photo illisible'}")
        photo = res.get("photo")
        ok = isinstance(photo, str) and photo.startswith(("data:image/png;base64,", "data:image/jpeg;base64,"))
        return photo if ok and len(photo) <= self.MAX_PHOTO_CHARS else None

    MAX_PERSON_PHOTO_CHARS = 40_000

    def people_photos(self, known: Iterable[str] = ()) -> dict[str, str]:
        ids = {self._row_ids.get(t, t) for t in known}
        res = self._rpc("photos", timeout=20, known=sorted(ids)) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'photos illisibles'}")
        out: dict[str, str] = {}
        for it in res.get("photos") or []:
            if not isinstance(it, dict):
                continue
            photo, row_id = it.get("photo"), str(it.get("id") or "")
            thread_id = rail_label.stable_id(row_id)
            label = rail_label.parse(str(it.get("label") or ""))
            # Only a person's own photo: a group or meeting chat has no single face.
            if not thread_id or "@thread." in thread_id or label.is_self or label.surface != Surface.dm:
                continue
            if not (isinstance(photo, str) and photo.startswith(("data:image/png;base64,", "data:image/jpeg;base64,"))
                    and len(photo) <= self.MAX_PERSON_PHOTO_CHARS):
                continue
            self._row_ids[thread_id] = row_id
            out[thread_id] = photo
        return out

    def set_my_status(self, choice: str, duration: Optional[str] = None,
                      until: Optional[datetime] = None) -> Optional[str]:
        if choice not in presencemod.CHOICES:
            raise ValueError(f"statut inconnu : {choice}")
        if until is not None:
            if duration is not None or choice == "reset":
                raise ValueError("heure de fin impossible pour ce statut")
            # « Personnalisé » : le jour et l'heure locale, saisis puis relus dans le panneau.
            res = self._rpc("setstatusfor", choice=choice, duration="custom", date=f"{until:%Y-%m-%d}",
                            time=f"{until:%H:%M}", timeout=30) or {}
        elif duration is not None:
            if duration not in presencemod.DURATIONS or choice == "reset":
                raise ValueError(f"durée impossible : {duration}")
            res = self._rpc("setstatusfor", choice=choice, duration=duration, timeout=20) or {}
        else:
            res = self._rpc("setstatus", choice=choice, timeout=15) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'changement de statut refusé'}")
        return presencemod.own_from_labels(res.get("labels"))

    def set_status_message(self, text: str) -> str:
        res = self._rpc("setnote", text=" ".join((text or "").split()), timeout=15) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'message de statut refusé'}")
        return " ".join(str(res.get("message") or "").split())

    # Teams web: its search field, the Messages tab, then back to the chat list.
    can_search_messages = True

    def search_messages(self, query: str, limit: int = 25) -> list[dict]:
        res = self._rpc("search", query=" ".join((query or "").split()), limit=limit, timeout=35) or {}
        if not res.get("ok"):
            raise BridgeUnavailable(f"Teams intégré : {res.get('error') or 'recherche impossible'}")
        out = []
        for r in res.get("results") or []:
            text = (r.get("text") or "").strip()
            if text:
                out.append({"conversation": (r.get("conversation") or "").strip(), "sender": (r.get("sender") or "").strip(),
                            "mine": bool(r.get("mine")), "at": (r.get("at") or "").strip(), "text": text})
        return out[:limit]

    GROUP_ID = re.compile(r"19:[A-Za-z0-9_.:=-]{1,200}@thread\.(v2|skype|tacv2)")

    def group_names_api(self, ids: Iterable[str]) -> tuple[dict[str, str], set[str]]:
        """Nom de groupes sans sujet d'après leurs membres (« Ana, Marc, Léa +2 »), lu DANS la
        page sur le service de chat, et les ids lus sans aucun nom (inutile de les redemander).
        Un refus (pause du service, réseau) n'est dans aucun des deux : à redemander."""
        want = [i for i in dict.fromkeys(ids) if self.GROUP_ID.fullmatch(i)][:60]
        if not want:
            return {}, set()
        res = self._rpc("chatmembers", ids=want, timeout=40)
        if not isinstance(res, dict) or not res.get("ok"):
            return {}, set()
        names = res.get("names") if isinstance(res.get("names"), dict) else {}
        out = {}
        for cid in want:
            v = names.get(cid)
            name = _one_line(v.get("name"), 200) if isinstance(v, dict) else ""
            if name:
                out[cid] = name
        empty = {str(c) for c in (res.get("empty") or []) if str(c) in want and str(c) not in out}
        return out, empty

    MRI = re.compile(r"8:[A-Za-z0-9:._-]{3,120}")

    def chat_roster_api(self, thread_id: str, fresh: bool = False) -> list[dict]:
        """Membres d'une conversation de groupe (mri, nom, « moi », administrateur), lus DANS la
        page sur le service de chat. Lève ApiError sur un refus ou hors d'un groupe."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat or not self.GROUP_ID.fullmatch(chat):
            raise self.ApiError("pas une conversation de groupe")
        res = self._rpc("chatroster", thread=chat, fresh=bool(fresh), timeout=30)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page",
                                status=res.get("status") if isinstance(res, dict) else None)
        out, seen = [], set()
        for m in res.get("members") or []:
            mri = str(m.get("mri") or "") if isinstance(m, dict) else ""
            if not self.MRI.fullmatch(mri) or mri in seen:
                continue
            seen.add(mri)
            out.append({"mri": mri, "name": _one_line(m.get("name"), 200), "me": m.get("me") is True,
                        "admin": m.get("admin") is True})
        return out[:500]

    UPN = re.compile(r"[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63}){1,8}")

    def call_people(self, thread_id: Optional[str] = None, mri: Optional[str] = None, name: Optional[str] = None) -> list[dict]:
        """Les personnes qu'un appel ferait sonner, sans moi : l'autre d'un tête-à-tête, les membres
        d'un groupe, ou la personne de ce mri. [{mri, name, upn}], lues DANS la page (service de chat,
        profils courts). Lève ApiError sur un refus, un canal ou une conversation de réunion."""
        args: dict[str, Any] = {}
        if name:
            raise self.ApiError("appel par nom : passe par la recherche de personnes")
        if mri:
            if not self.MRI.fullmatch(str(mri)):
                raise self.ApiError("identifiant Teams invalide")
            args["mris"] = [str(mri)]
        else:
            chat = self.chat_aliases.get(thread_id or "") or self.chat_id(thread_id or "")
            if not chat:
                raise self.ApiError("conversation inconnue de Teams")
            args["chat"] = chat
        res = self._rpc("calltargets", timeout=20, **args)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page",
                                status=res.get("status") if isinstance(res, dict) else None)
        out, seen = [], set()
        for p in res.get("people") or []:
            m = str(p.get("mri") or "") if isinstance(p, dict) else ""
            if not self.MRI.fullmatch(m) or m in seen:
                continue
            seen.add(m)
            upn = str(p.get("upn") or "")
            out.append({"mri": m, "name": _one_line(p.get("name"), 200), "upn": upn if self.UPN.fullmatch(upn) else ""})
        return out

    def starred_api(self, limit: int = 50) -> dict:
        """Messages enregistrés dans Teams (48:starred), lus DANS la page : auteur, texte, date,
        conversation et message d'origine quand la page les retrouve. Lève ApiError sur un refus."""
        res = self._rpc("chatstarred", limit=max(1, min(200, int(limit))), timeout=30)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
        out = []
        for m in res.get("saved") or []:
            if not isinstance(m, dict):
                continue
            try:
                ts = int(m.get("ts") or 0)
                at = datetime.fromtimestamp(ts / 1000).isoformat(timespec="seconds") if ts > 0 else None
            except (TypeError, ValueError, OverflowError, OSError):
                at = None
            thread = str(m.get("thread") or "")
            mid = str(m.get("message") or "")
            out.append({"sender": _one_line(m.get("sender"), 200), "text": str(m.get("text") or "")[:4000], "at": at,
                        "teams_id": thread if CHAT_ID.fullmatch(thread) else None,
                        "message_id": mid if re.fullmatch(r"\d{10,20}", mid) else None})
        return {"saved": out, "format": _one_line(res.get("format"), 120)}

    # Fil d'une équipe ou d'un canal (« @thread.skype » : équipes créées avant 2019).
    CHANNEL_ID = re.compile(r"19:[A-Za-z0-9_.:=-]{1,200}@thread\.(tacv2|skype)")
    CHANNEL_KINDS = frozenset({"standard", "private", "shared"})

    def teams_channels_api(self) -> list[dict]:
        """Équipes dont l'utilisateur est membre, dans l'ordre de Teams, chacune avec ses canaux, lues
        DANS la page (docs/teams-web-api.md, § 24). Lève ApiError sur un refus."""
        res = self._rpc("teamslist", timeout=45)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page",
                                status=res.get("status") if isinstance(res, dict) else None)

        def entry(raw: Any) -> Optional[dict]:
            tid = str(raw.get("id") or "") if isinstance(raw, dict) else ""
            name = _one_line(raw.get("name"), 200) if isinstance(raw, dict) else ""
            return {"id": tid, "name": name} if name and self.CHANNEL_ID.fullmatch(tid) else None

        out = []
        for t in res.get("teams") or []:
            team = entry(t)
            if team is None:
                continue
            channels = [{**c, "general": raw.get("general") is True,
                         "kind": raw.get("kind") if raw.get("kind") in self.CHANNEL_KINDS else "standard"}
                        for raw in (t.get("channels") or []) if (c := entry(raw)) is not None]
            out.append({**team, "archived": t.get("archived") is True, "hidden": t.get("hidden") is True, "channels": channels})
        return out

    def teams_pin_api(self, thread_id: str, pinned: bool) -> dict:
        """Épingle (ou désépingle) la conversation dans Teams par le service de chat, DANS la
        page, prouvé par relecture. {ok} ; {attempted: False} rien n'est parti ; {uncertain}."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat or chat == "48:notes":
            return {"ok": False, "attempted": False, "error": "conversation sans identifiant Teams"}
        try:
            res = self._rpc("chatpin", thread=chat, pinned=bool(pinned), timeout=25)
        except Exception as e:
            return {"ok": False, "attempted": True, "uncertain": True, "error": str(e)}
        return res if isinstance(res, dict) else {"ok": False, "attempted": True, "uncertain": True, "error": "réponse illisible"}

    def teams_prefs_api(self) -> dict:
        """Préférences Teams lues DANS la page (/v1/users/ME/properties) : conversations épinglées
        (ids Teams, dans l'ordre de Teams) et réactions récentes (clés). Lève ApiError sur un refus."""
        res = self._rpc("chatprefs", timeout=20)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
        pinned = [str(c) for c in (res.get("pinned") or []) if CHAT_ID.fullmatch(str(c))]
        recent = [str(k) for k in (res.get("recent") or []) if REACTION_KEY.fullmatch(str(k))]
        return {"pinned": list(dict.fromkeys(pinned))[:200], "recent_reactions": list(dict.fromkeys(recent))[:48]}

    ACTIVITY_KINDS = {"mention", "reply", "reaction", "other"}
    ACTIVITY_PLACES = {"channel", "meeting", "chat", "group", "app"}

    def activity_api(self, limit: int = 50, calls: bool = True) -> dict:
        """Flux d'activité de Teams (mentions, réponses, réactions) et derniers appels, lus DANS
        la page sur le service de chat (48:notifications, 48:calllogs). Lève ApiError si les deux
        lectures échouent. Les ids de conversation sont vérifiés (sinon vides)."""
        res = self._rpc("chatactivity", limit=max(1, min(200, int(limit))), calls=bool(calls), timeout=30)
        return self._activity_result(res)

    def call_history_api(self, limit: int, cursor: Optional[str]) -> dict:
        res = self._rpc("chatactivity", limit=limit, history=True, cursor=cursor, timeout=30)
        calls = self._activity_result(res)["calls"]
        if "next_cursor" not in res:
            raise self.ApiError("Pagination indisponible : recharge la fenêtre Teams de Trame.")
        next_cursor = res["next_cursor"]
        if next_cursor is not None and (not isinstance(next_cursor, str) or not re.fullmatch(r"[a-f0-9-]{36}", next_cursor)):
            raise self.ApiError("Curseur d’appels illisible.")
        return {"calls": calls, "next_cursor": next_cursor}

    def _activity_result(self, res: Any) -> dict:
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")

        def iso(ts: Any) -> Optional[str]:
            try:
                return datetime.fromtimestamp(int(ts) / 1000).isoformat(timespec="seconds") if int(ts) > 0 else None
            except (TypeError, ValueError, OverflowError, OSError):
                return None

        def tid(v: Any) -> Optional[str]:
            s = str(v or "")
            return s if CHAT_ID.fullmatch(s) else None

        def members(v: Any) -> int:
            try:
                return max(0, min(100000, int(v or 0)))
            except (TypeError, ValueError):
                return 0

        activity = []
        for a in res.get("activity") or []:
            if not isinstance(a, dict):
                continue
            kind = str(a.get("kind") or "other")
            reaction = str(a.get("reaction") or "").lower()
            reaction = reaction if REACTION_KEY.fullmatch(reaction) else ""
            activity.append({"kind": kind if kind in self.ACTIVITY_KINDS else "other", "type": _one_line(a.get("type"), 60),
                             "at": iso(a.get("ts")), "from": _one_line(a.get("from"), 200),
                             "conversation": _one_line(a.get("conversation"), 200), "teams_id": tid(a.get("thread")),
                             "message_id": str(a["message"]) if re.fullmatch(r"\d{1,20}", str(a.get("message") or "")) else None,
                             "preview": _one_line(a.get("preview"), 400),
                             "subtype": _one_line(a.get("subtype"), 60),
                             "place": a.get("place") if a.get("place") in self.ACTIVITY_PLACES else "",
                             "reaction": reaction, "emoji": reaction_emoji(reaction) if reaction else "",
                             "app": _one_line(a.get("app"), 80), "team": _one_line(a.get("team"), 200),
                             "members": members(a.get("members")), "private": a.get("private") is True,
                             "unread": a.get("unread") is True})
            # Id de la notification elle-même (§ 23) : de quoi la marquer lue dans Teams.
            activity[-1]["id"] = readsidemod.message_id(a.get("id"))
        call_list = []
        for c in res.get("calls") or []:
            if not isinstance(c, dict):
                continue
            direction = "outgoing" if c.get("direction") == "outgoing" else "incoming"
            state = _one_line(c.get("state"), 30).casefold()
            try:
                duration = max(0, int(c.get("duration_s") or 0))
            except (TypeError, ValueError):
                duration = 0
            call_id = str(c.get("id") or "")
            call_list.append({"id": call_id if re.fullmatch(r"\d{1,20}", call_id) else None,
                              "direction": direction, "state": state, "missed": direction == "incoming" and state in {"missed", "declined", "unanswered"},
                              "type": _one_line(c.get("type"), 30), "at": iso(c.get("ts")), "duration_s": duration,
                              "with": _one_line(c.get("with"), 200), "teams_id": tid(c.get("thread")),
                              "mri": str(c.get("mri")) if self.MRI.fullmatch(str(c.get("mri") or "")) else None})
        errors = res.get("errors") if isinstance(res.get("errors"), dict) else {}
        shape = res.get("shape") if isinstance(res.get("shape"), dict) else {}
        return {"activity": activity, "calls": call_list,
                "errors": {k: (_one_line(v, 200) if v else None) for k, v in errors.items() if k in ("activity", "calls")},
                "shape": {k: v for k, v in shape.items() if k in ("activity_messages", "activity_unread", "activity_keys", "context_keys", "call_messages", "call_keys", "property_names")}}

    # --- Lecture enrichie par le service de chat (docs/teams-web-api.md, § 23) ---------------
    def activity_read_api(self, item_id: Optional[str] = None, everything: bool = False) -> dict:
        """Marque lue UNE notification du flux d'activité (son id), ou toutes (`everything`), par
        le service de chat, DANS la page : vérifié avant, un seul essai, prouvé par relecture.
        {ok} ; {attempted: False} rien n'est parti ; {uncertain: True} parti sans preuve."""
        if not everything and not readsidemod.message_id(item_id):
            return {"ok": False, "attempted": False, "error": "notification sans identifiant Teams"}
        if not self.relay_connected():
            return {"ok": False, "attempted": False, "error": "la fenêtre Teams de Trame n'est pas prête"}
        args: dict[str, Any] = {"all": True} if everything else {"id": str(item_id)}
        try:
            res = self._rpc("chatfeedread", timeout=25, **args)
        except Exception as e:
            if isinstance(e, BridgeUnavailable) and any(s in str(e) for s in self._GESTURE_NOT_RUN):
                return {"ok": False, "attempted": False, "error": str(e)}
            return {"ok": False, "attempted": True, "uncertain": True, "error": str(e)}
        return readsidemod.clean_feed_read(res)

    def receipts_api(self, thread_id: str) -> dict:
        """Accusés de lecture d'une conversation (horizons de lecture de ses membres), lus DANS la
        page : {enabled, reason, others, messages: [{id, count, readers}]} pour les derniers
        messages de l'utilisateur. Lève ApiError sans id Teams ou sur un refus."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat:
            raise self.ApiError("conversation sans identifiant Teams")
        try:
            return readsidemod.clean_receipts(self._rpc("chatreceipts", thread=chat, timeout=20))
        except ValueError as e:
            raise self.ApiError(str(e))

    def typing_api(self, thread_id: str, active: bool) -> bool:
        """« En train d'écrire » (ou sa fin) signalé par le service de chat, DANS la page, au
        rythme de Teams. Sans preuve, jamais rejoué ; ne lève jamais (échec silencieux)."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat or chat == "48:notes" or not self.relay_connected():
            return False
        try:
            res = self._rpc("chattyping", thread=chat, active=bool(active), timeout=8)
        except Exception:
            return False
        return isinstance(res, dict) and res.get("ok") is True

    def message_window_api(self, thread_id: str, anchor: str, direction: str = "around", size: int = 40) -> dict:
        """Fenêtre de messages autour du message `anchor` (ou la suite, plus ancienne ou plus
        récente, à partir d'un repère rendu par un appel précédent), lue DANS la page sur le
        service de chat, sans ouvrir la conversation. {messages, older, newer, anchored} ; même
        forme de messages que read_history. Lève ApiError sans id Teams ou sur un refus."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat:
            raise self.ApiError("conversation sans identifiant Teams")
        if not readsidemod.message_id(anchor) or direction not in readsidemod.WINDOW_DIRECTIONS:
            raise self.ApiError("repère ou sens de la fenêtre invalide")
        res = self._rpc("chatwindow", thread=chat, anchor=str(anchor), direction=direction,
                        size=max(10, min(100, int(size))), timeout=40)
        try:
            out = readsidemod.clean_window(res)
        except ValueError as e:
            raise self.ApiError(str(e), status=res.get("status") if isinstance(res, dict) else None)
        return {**out, "messages": self._messages(thread_id, out["messages"])}

    def search_messages_api(self, query: str, limit: int = 25, chats: int = 40) -> list[dict]:
        """Recherche faite DANS la page sur le service de chat : les derniers messages des
        conversations les plus récentes, sans ouvrir la recherche de Teams. Même forme que
        search_messages. Lève ApiError si le service refuse."""
        res = self._rpc("chatsearch", query=" ".join((query or "").split()), limit=limit, chats=chats, timeout=40)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
        out = []
        for r in res.get("results") or []:
            text = (r.get("text") or "").strip() if isinstance(r, dict) else ""
            if text:
                thread = str(r.get("thread") or "")
                out.append({"conversation": _one_line(r.get("conversation"), 200), "sender": _one_line(r.get("sender"), 200),
                            "mine": bool(r.get("mine")), "at": _one_line(r.get("at"), 40), "text": text[:4000],
                            "teams_id": thread if CHAT_ID.fullmatch(thread) else None})
        return out[:limit]

    # --- Recherche dans tout l'historique par Substrate (docs/teams-web-api.md, § 19) ---
    MESSAGE_ID = re.compile(r"\d{1,20}")
    SEARCH_TYPE = re.compile(r"[a-z]{1,20}")
    SEARCH_SENDER = re.compile(r"8:orgid:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

    def search_messages_substrate(self, query: str, limit: int = 25, conversation: Optional[str] = None,
                                  sender: Optional[str] = None) -> list[dict]:
        """La recherche de Teams elle-même (tout l'historique), faite DANS la page sur Substrate
        avec un jeton qui n'en sort pas ; rien n'est ouvert ni affiché dans la page. Même forme
        que search_messages_api, avec en plus l'id du message (`message_id`), celui de la
        publication d'origine pour une réponse dans un canal (`root_id`) et les mots trouvés
        (`marks`, positions dans `text`). `conversation` (id Teams) et `sender` (id Teams d'une
        personne) restreignent la recherche. Lève ApiError si Substrate ne répond pas comme prévu."""
        args: dict[str, Any] = {"query": " ".join((query or "").split())[:200], "limit": max(1, min(100, int(limit or 25)))}
        if conversation:
            if not CHAT_ID.fullmatch(str(conversation)):
                raise self.ApiError("conversation invalide")
            args["conversation"] = str(conversation)
        if sender:
            if not self.SEARCH_SENDER.fullmatch(str(sender)):
                raise self.ApiError("auteur invalide")
            args["sender"] = str(sender)
        res = self._rpc("substratesearch", timeout=40, **args)
        if not isinstance(res, dict) or res.get("ok") is not True:
            raise self.ApiError(_one_line((res or {}).get("error"), 200) or "Substrate indisponible" if isinstance(res, dict)
                                else "réponse illisible de la page", status=res.get("status") if isinstance(res, dict) else None)
        results = res.get("results")
        if not isinstance(results, list):
            raise self.ApiError("réponse de Substrate de forme inattendue")
        out, seen = [], set()
        for r in results[:200]:
            if not isinstance(r, dict):
                continue
            # Le texte est déjà sur une ligne côté page ; on le refait ici, et les positions des
            # mots trouvés ne sont gardées que si le texte n'a pas bougé.
            raw = str(r.get("text") or "")[:8000]
            text = " ".join(raw.split())[:4000]
            thread = str(r.get("thread") or "")
            if not text or not CHAT_ID.fullmatch(thread):
                continue
            mid, root = str(r.get("message") or ""), str(r.get("root") or "")
            mid = mid if self.MESSAGE_ID.fullmatch(mid) else ""
            root = root if self.MESSAGE_ID.fullmatch(root) and root != mid else ""
            key = (thread, mid or text)
            if key in seen:
                continue
            seen.add(key)
            marks = []
            if text == raw:
                for m in (r.get("marks") if isinstance(r.get("marks"), list) else [])[:20]:
                    if (isinstance(m, (list, tuple)) and len(m) == 2 and all(isinstance(x, int) and not isinstance(x, bool) for x in m)
                            and 0 <= m[0] < m[1] <= len(text)):
                        marks.append([m[0], m[1]])
            kind = str(r.get("type") or "")
            out.append({"conversation": "", "sender": _one_line(r.get("sender"), 200), "mine": r.get("mine") is True,
                        "at": _one_line(r.get("at"), 40), "text": text, "teams_id": thread,
                        "message_id": mid or None, "root_id": root or None,
                        "kind": kind if self.SEARCH_TYPE.fullmatch(kind) else None, "marks": marks})
        return out[:args["limit"]]

    def substrate_shape(self, query: str) -> dict:
        """Sonde de forme de la recherche Substrate pour `query` : statuts, comptes, noms de
        champs et types de la réponse, jamais une valeur. Lecture seule. Diagnostic."""
        q = " ".join((query or "").split())[:200]
        if len(q.replace(" ", "")) < 2:
            return {"ok": False, "status": 0, "init": 0, "stage": "query", "error": "requête trop courte"}
        return clean_substrate_shape(self._rpc("substrateshape", query=q, timeout=40))

    def read_context(self, thread_id: str, last_n: int) -> list[IncomingMessage]:
        return self.read_history(thread_id, last_n)[0]

    def read_history(self, thread_id: str, last_n: int,
                     since: Optional[datetime] = None) -> tuple[list[IncomingMessage], bool]:
        # Going back in the history scrolls Teams up until enough messages were seen, or
        # until a message older than `since` (epoch ms, read from each message's date).
        args: dict[str, Any] = {"last": last_n}
        if since is not None:
            args["since"] = int(since.timestamp() * 1000)
        res = self._rpc("read", timeout=30, **args) or {}
        raw, top = res.get("messages") or [], bool(res.get("top"))
        # A meeting chat: the page gives the meeting's join link, checked before keeping it.
        self._note_meeting(thread_id, res.get("meeting"))
        return self._messages(thread_id, raw), top

    def read_history_api(self, thread_id: str, last_n: int,
                         since: Optional[datetime] = None) -> tuple[list[IncomingMessage], bool]:
        """Le fil lu sur le service de chat de Teams, DANS la page, sans ouvrir la conversation
        (donc sans la marquer comme lue). Même forme que read_history. Lève ApiError si la
        conversation n'a pas d'id Teams ou si le service refuse : l'appelant lit alors la page."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat:
            raise self.ApiError("conversation sans identifiant Teams")
        args: dict[str, Any] = {"thread": chat, "last": last_n}
        if since is not None:
            args["since"] = int(since.timestamp() * 1000)
        res = self._rpc("chatread", timeout=40, **args)
        if not isinstance(res, dict):
            raise self.ApiError("réponse illisible de la page")
        if not res.get("ok"):
            raise self.ApiError(res.get("error") or "lecture refusée par le service de chat", status=res.get("status"))
        return self._messages(thread_id, res.get("messages") or []), bool(res.get("top"))

    def chat_list(self, sync: str = "", timeout: float = 30.0, back: Optional[dict] = None, pages: int = 2) -> dict:
        """La liste des conversations sur le service de chat de Teams, lue DANS la page : complète
        sans `sync`, sinon seulement ce qui a changé depuis ; `back` : la suite, plus ancienne.
        {rows, sync, full, me, back}. Lève ApiError sur un refus : l'appelant garde alors la liste de la page."""
        args: dict[str, Any] = {"sync": str(sync or "")}
        if back:
            args.update(back={k: str(v) for k, v in back.items() if k in ("pageSize", "startTime", "syncState")}, pages=int(pages))
        res = self._rpc("chatlist", timeout=timeout, **args)
        if not isinstance(res, dict):
            raise self.ApiError("réponse illisible de la page")
        if not res.get("ok"):
            raise self.ApiError(res.get("error") or "liste refusée par le service de chat", status=res.get("status"))
        rows = [r for r in (res.get("rows") or []) if isinstance(r, dict) and self.chat_id(str(r.get("id") or ""))]
        cont = res.get("back")
        cont = {k: str(v)[:1200] for k, v in cont.items() if k in ("pageSize", "startTime", "syncState") and v} if isinstance(cont, dict) else None
        return {"rows": rows, "sync": str(res.get("sync") or ""), "full": bool(res.get("full")), "me": str(res.get("me") or ""),
                "back": cont or None}

    def chat_dm(self, mri: str, timeout: float = 20.0) -> dict:
        """Le tête-à-tête avec la personne `mri` sur le service de chat : trouvé par son id
        (calculé comme Teams), ou créé comme Teams le fait puis relu. {ok, id, created} ;
        {ok: False, attempted: False} : la page ouvre la conversation, comme avant."""
        try:
            res = self._rpc("chatdm", mri=str(mri or ""), timeout=timeout)
        except Exception as e:
            return {"ok": False, "attempted": False, "error": str(e)}
        if not isinstance(res, dict):
            return {"ok": False, "attempted": False, "error": "réponse illisible de la page"}
        if res.get("ok") and not CHAT_ID.fullmatch(str(res.get("id") or "")):
            return {"ok": False, "attempted": False, "error": "identifiant de tête-à-tête inattendu"}
        return res

    def meetings_api(self, threads: list[str], topics: Optional[dict] = None, timeout: float = 60.0) -> list[dict]:
        """Réunions terminées des conversations de réunion `threads` (ids Teams), lues DANS la page
        sur le service de chat : {thread, recaps: [{mid, when, transcript}]} par conversation. Lève
        ApiError si le service refuse."""
        res = self._rpc("chatmeetings", threads=list(threads), topics=dict(topics or {}), timeout=timeout)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
        out = []
        for c in res.get("chats") or []:
            if not isinstance(c, dict) or not c.get("ok") or not CHAT_ID.fullmatch(str(c.get("thread") or "")):
                continue
            recaps = []
            for r in c.get("recaps") or []:
                mid = str((r or {}).get("mid") or "")
                if mid.isdigit():
                    recap = {"mid": mid, "when": _one_line(r.get("when"), 80), "transcript": bool(r.get("transcript"))}
                    join = str(r.get("join_url") or "")[:2000]
                    if join.startswith("https://teams.microsoft.com/l/meetup-join/"):
                        recap["join_url"] = join
                    recaps.append(recap)
            out.append({"thread": str(c["thread"]), "recaps": recaps})
        return out

    def calendar_reminder_probe(self, date: str) -> dict:
        """Relève les champs de rappel de l'agenda Teams dans la page, avant normalisation."""
        try:
            result = self._rpc("calendarreminderprobe", date=date, timeout=30)
        except BridgeUnavailable as e:
            return {"ok": False, "error": str(e)}
        if not isinstance(result, dict):
            return {"ok": False, "error": "réponse illisible de la page Teams"}
        return result

    def calendar_event_body_api(self, event_id: str, day: str) -> dict:
        return self._rpc("calendareventbody", timeout=10, eventId=event_id, day=day)

    def calendar_api(self, start: str, end: str, timeout: float = 30.0) -> list[dict]:
        """L'agenda du jour `start` au jour `end` (AAAA-MM-JJ, inclus), lu DANS la page sur Graph
        avec le jeton que Teams a posé. Chaque événement ne garde que ce qu'affiche un agenda.
        Lève ApiError si Graph refuse (jeton pas encore vu, droit manquant)."""
        res = self._rpc("calendarevents", start=str(start), end=str(end), timeout=timeout)
        if not isinstance(res, dict) or not res.get("ok"):
            raise self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
        out = []
        for e in res.get("events") or []:
            if not isinstance(e, dict):
                continue
            thread = str(e.get("thread") or "")
            out.append({
                "id": _one_line(e.get("id"), 300),
                "subject": _one_line(e.get("subject"), 200),
                "start": _one_line(e.get("start"), 25),
                "end": _one_line(e.get("end"), 25),
                "all_day": e.get("all_day") is True,
                "start_day": _one_line(e.get("start_day"), 10),
                "end_day": _one_line(e.get("end_day"), 10),
                "show_as": _one_line(e.get("show_as"), 20),
                "private": e.get("private") is True,
                "categories": [c for c in categories[:50] if isinstance(c, str) and 0 < len(c) <= 255]
                if isinstance(categories := e.get("categories"), list) else None,
                "cancelled": e.get("cancelled") is True,
                "online": e.get("online") is True,
                "join_url": str(e.get("join_url") or "")[:2000],
                "thread": thread if CHAT_ID.fullmatch(thread) else "",
                "root": root if (root := str(e.get("root") or "")).isdigit() and len(root) <= 20 else "",
                "organizer": _one_line(e.get("organizer"), 120),
                "location": _one_line(e.get("location"), 160),
                "recurring": e.get("recurring") is True,
                "response": _one_line(e.get("response"), 30),
                "attendees": [
                    {"name": _one_line(a.get("name"), 120), "response": _one_line(a.get("response"), 30),
                     "optional": a.get("optional") is True}
                    for a in (e.get("attendees") if isinstance(e.get("attendees"), list) else [])[:80]
                    if isinstance(a, dict) and _one_line(a.get("name"), 120)
                ],
                "attendees_total": t if isinstance(t := e.get("attendees_total"), int) and 0 <= t <= 10000 else 0,
            })
        return out

    def transcript_graph(self, join_url: str, at: int = 0) -> dict:
        """La transcription d'une réunion lue sur Graph DANS la page (réunions de canal, dont le
        récapitulatif ne s'ouvre pas dans la liste de Chat) : {ok, vtt} ou {ok: False, reason, error}."""
        res = self._rpc("graphtranscript", joinUrl=str(join_url or ""), at=int(at or 0), timeout=self.TRANSCRIPT_TIMEOUT)
        if not isinstance(res, dict):
            return {"ok": False, "reason": "error", "error": "réponse illisible de la page"}
        if res.get("ok"):
            return {"ok": True, "vtt": str(res.get("vtt") or "")}
        return {"ok": False, "reason": str(res.get("reason") or "error"), "error": _one_line(res.get("error"), 300)}

    # Fil d'une réunion de canal sur le service de chat : le canal et la publication qui l'annonce.
    _CHANNEL_MEETING = re.compile(r"19:[A-Za-z0-9_.=-]{1,200}@thread\.tacv2;messageid=\d{1,20}")
    SP_TRANSCRIPT_TIMEOUT = 90.0

    def _meeting_chat(self, thread_id: str) -> str:
        """L'id Teams de la conversation d'une réunion de Trame : conversation de réunion, groupe
        ou tête-à-tête (« title-19:… »), ou fil d'une réunion de canal (« chan:19:…;messageid=… »)."""
        tid = str(thread_id or "")
        if tid.startswith("chan:"):
            return tid[5:] if self._CHANNEL_MEETING.fullmatch(tid[5:]) else ""
        chat = self.chat_aliases.get(tid) or self.chat_id(tid) or ""
        return chat if chat != "48:notes" and CHAT_ID.fullmatch(chat) else ""

    def transcript_sharepoint(self, thread_id: str, mid: str) -> dict:
        """La transcription de l'occurrence `mid` (message de fin d'appel) lue sur SharePoint /
        Stream DANS la page, depuis l'enregistrement de la réunion, sans rien y ouvrir :
        {ok, entries: [{speaker, time, text}], recordings} ou {ok: False, reason, error}."""
        chat, mid = self._meeting_chat(thread_id), str(mid or "")
        if not chat or not re.fullmatch(r"\d{10,20}", mid):
            return {"ok": False, "reason": "not_found", "error": "réunion sans conversation Teams ou sans fin d'appel connue"}
        return clean_sp_transcript(self._rpc("sptranscript", thread=chat, mid=mid, timeout=self.SP_TRANSCRIPT_TIMEOUT))

    def sharepoint_transcript_shapes(self, thread_id: str, mid: str) -> dict:
        """Structure (jamais le contenu) des messages d'enregistrement de la conversation et des
        trois réponses de SharePoint pour cette occurrence : la découverte qui permet d'ajuster
        la lecture après un essai en direct."""
        chat, mid = self._meeting_chat(thread_id), str(mid or "")
        if not chat or not re.fullmatch(r"\d{10,20}", mid):
            return {"ok": False, "error": "réunion sans conversation Teams ou sans fin d'appel connue"}
        return clean_sp_shapes(self._rpc("sptranscriptshape", thread=chat, mid=mid, timeout=self.SP_TRANSCRIPT_TIMEOUT))

    def pinned_graph(self, thread_id: str) -> dict:
        """Messages épinglés d'une conversation, lus sur Graph DANS la page : {ok, pinned} ou
        {ok: False, reason, error}. Une conversation sans id Teams connu : not_found."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat or chat == "48:notes" or not CHAT_ID.fullmatch(chat):
            return {"ok": False, "reason": "not_found", "error": "conversation sans id Teams"}
        res = self._rpc("graphpins", chat=chat, timeout=30)
        if not isinstance(res, dict):
            return {"ok": False, "reason": "error", "error": "réponse illisible de la page"}
        if not res.get("ok"):
            return {"ok": False, "reason": _one_line(res.get("reason"), 20) or "error", "error": _one_line(res.get("error"), 300)}
        out = []
        for p in res.get("pinned") or []:
            if not isinstance(p, dict):
                continue
            pid, text = str(p.get("id") or ""), _one_line(p.get("text"), 500)
            files = p.get("files") if isinstance(p.get("files"), int) and p.get("files") > 0 else 0
            if not re.fullmatch(r"\d{10,20}", pid) or not (text or files):
                continue
            out.append({"id": pid, "sender": _one_line(p.get("sender"), 200), "at": _one_line(p.get("at"), 40),
                        "text": text, "files": files})
        return {"ok": True, "pinned": out[:20]}

    def meeting_shapes(self, chats: int = 3, per: int = 60) -> dict:
        """Structure (jamais le contenu) des conversations de réunion récentes sur le service de
        chat, et ids des cartes de récapitulatif affichées : la découverte qui précède le câblage
        des réunions sur le service."""
        res = self._rpc("meetingshapes", chats=chats, per=per, timeout=30)
        return res if isinstance(res, dict) else {"ok": False, "error": "réponse illisible de la page"}

    # Réponses du relais ou de la page qui prouvent que l'opération n'a pas commencé.
    _GESTURE_NOT_RUN = ("n'est pas prête", "n'est pas affiché", "commande expirée",
                        "geste précédent encore en cours", "opération inconnue")

    def chat_gesture(self, kind: str, thread_id: str, timeout: float = 25.0, **args: Any) -> dict:
        """Un geste sur le service de chat (markread, react, delete, send), fait DANS la page :
        vérifié avant (bon message, le sien pour supprimer) puis prouvé par relecture.
        {ok} prouvé ; {attempted: False} rien n'est parti ; {uncertain: True} parti sans preuve."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat:
            return {"ok": False, "attempted": False, "error": "conversation sans identifiant Teams"}
        if not self.relay_connected():
            # Refusé avant d'être mis en file : rien n'est parti (la file d'envoi réessaiera).
            return {"ok": False, "attempted": False, "error": "la fenêtre Teams de Trame n'est pas prête"}
        try:
            res = self._rpc("chatgesture", kind=kind, thread=chat, timeout=timeout, **args)
        except Exception as e:
            # Refus rendu avant que le geste ne commence (Teams pas affiché, commande expirée…) :
            # rien n'est parti, la page prend le relais et son échec net peut être relancé.
            if isinstance(e, BridgeUnavailable) and any(s in str(e) for s in self._GESTURE_NOT_RUN):
                return {"ok": False, "attempted": False, "error": str(e)}
            # Sans réponse de la page, on ne sait pas si le geste est parti.
            return {"ok": False, "attempted": True, "uncertain": True, "error": str(e)}
        return res if isinstance(res, dict) else {"ok": False, "attempted": True, "uncertain": True,
                                                  "error": "réponse illisible de la page"}

    # Débit le plus lent prévu pour un téléversement (octets par seconde), et bornes de l'attente.
    ATTACH_API_SLOW_BYTES = 128 * 1024
    ATTACH_API_BUDGET = (60.0, 300.0)
    ATTACH_SELFTEST_TIMEOUT = 120.0
    _ATTACH_SELFTEST = threading.Lock()

    def chat_attach(self, thread_id: str, text: str, files: Iterable[Any], reply: Optional[dict] = None,
                    mentions: Iterable[str] = (), allow_files: bool = False) -> dict:
        """Un message avec pièces jointes envoyé par les services, DANS la page (§ 21) : images
        dans le stockage de Teams (AMS), fichiers sur OneDrive (seulement si `allow_files`),
        message par le service de chat, prouvé par relecture. Seuls les octets choisis par
        l'utilisateur voyagent, comme pour la page. {ok, id} prouvé ; {attempted: False} aucun
        message n'est parti (la page peut envoyer) ; {uncertain: True} peut-être parti."""
        chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
        if not chat:
            return {"ok": False, "attempted": False, "error": "conversation sans identifiant Teams"}
        if not self.relay_connected():
            return {"ok": False, "attempted": False, "error": "la fenêtre Teams de Trame n'est pas prête"}
        files = list(files)
        low, high = self.ATTACH_API_BUDGET
        budget = min(high, low + sum(f.size for f in files) / self.ATTACH_API_SLOW_BYTES)
        args: dict = {"thread": chat, "text": text, "files": [f.wire() for f in files],
                      "allow_files": bool(allow_files), "budget_s": int(budget)}
        if reply is not None:
            args["reply"] = reply
        if list(mentions):
            args["mentions"] = [str(m) for m in mentions]
        try:
            res = self._rpc("chatattach", timeout=budget + 15.0, **args)
        except Exception as e:
            # Refus rendu avant que l'opération ne commence : rien n'est parti.
            if isinstance(e, BridgeUnavailable) and any(s in str(e) for s in self._GESTURE_NOT_RUN):
                return {"ok": False, "attempted": False, "error": str(e)}
            # Sans réponse de la page, on ne sait pas si le message est parti.
            return {"ok": False, "attempted": True, "uncertain": True, "error": _attach_error(e)}
        return clean_attach_result(res, expected=len(files))

    def attach_selftest(self, parts: str = "all") -> dict:
        """Auto-test des pièces jointes par les services (§ 21), dans la conversation avec
        soi-même SEULEMENT : une petite image et un petit fichier suivent tout le chemin, puis le
        message et les fichiers sont supprimés. Statuts et structures seulement. Jamais lancé
        seul : un appel explicite (outil MCP, `POST /api/teams-web/attach-selftest`)."""
        parts = parts if parts in ("image", "file", "all") else "all"
        if not self._ATTACH_SELFTEST.acquire(blocking=False):
            return {"ok": False, "parts": parts, "error": "auto-test déjà en cours"}
        try:
            return clean_attach_selftest(self._rpc("chatattachtest", parts=parts, timeout=self.ATTACH_SELFTEST_TIMEOUT))
        finally:
            self._ATTACH_SELFTEST.release()

    def message_action(self, kind: str, thread_id: Optional[str], timeout: float = 30.0, **args: Any) -> dict:
        """Une action sur un message par les services de Teams, faite DANS la page (op `msgaction`,
        § 22) : enregistrer, épingler, transférer, programmer (écritures : vérifiées avant,
        un essai, prouvées par relecture) ; traduire, langues, messages programmés (lectures).
        {ok} prouvé ; {attempted: False} rien n'est parti ; {uncertain: True} parti sans preuve."""
        write = kind in MSG_ACTION_WRITES
        if not write and kind not in MSG_ACTION_READS:
            return {"ok": False, "attempted": False, "error": "action inconnue"}
        not_sent = (lambda error: {"ok": False, "attempted": False, "error": error}) if write else \
            (lambda error: {"ok": False, "error": error})
        chat = None
        if thread_id is not None:
            chat = self.chat_aliases.get(thread_id) or self.chat_id(thread_id)
            if not chat:
                return not_sent("conversation sans identifiant Teams")
        if not self.relay_connected():
            return not_sent("la fenêtre Teams de Trame n'est pas prête")
        try:
            res = self._rpc("msgaction", kind=kind, timeout=timeout, **({"thread": chat} if chat else {}), **args)
        except Exception as e:
            # Refus rendu avant que l'action ne commence : rien n'est parti.
            if not write or (isinstance(e, BridgeUnavailable) and any(s in str(e) for s in self._GESTURE_NOT_RUN)):
                return not_sent(_sp_error(e))
            # Sans réponse de la page, on ne sait pas si l'écriture est partie.
            return {"ok": False, "attempted": True, "uncertain": True, "error": _sp_error(e)}
        return clean_message_action(kind, res)

    def message_action_shape(self, what: str, thread_id: Optional[str] = None) -> dict:
        """Sonde de structure des actions sur un message (op `msgactionshape`) : quelle liste des
        enregistrés répond (48:starred ou 48:saved), forme des brouillons programmés et de la barre
        d'épinglés. Statuts, comptes, noms de champs et types ; jamais une valeur."""
        if what not in MSG_ACTION_SHAPES:
            return {"ok": False, "error": "sonde inconnue"}
        args: dict[str, Any] = {"what": what}
        if what == "pinbar":
            chat = self.chat_aliases.get(thread_id or "") or self.chat_id(thread_id or "")
            if not chat or chat == "48:notes":
                return {"ok": False, "error": "conversation sans identifiant Teams"}
            args["thread"] = chat
        return clean_message_action_shape(what, self._rpc("msgactionshape", timeout=30, **args))

    def teams_people(self, kind: str, timeout: float = 15.0, **args: Any) -> dict:
        """Présence (« me », « of »), note de statut (« note ») ou recherche de personnes
        (« search »), faites DANS la page sur le middletier et le service de présence de Teams.
        Lève ApiError sur un refus avant écriture ; une note partie sans preuve revient
        {uncertain: True}."""
        res = self._rpc("teamspeople", kind=kind, timeout=timeout, **args)
        if not isinstance(res, dict):
            raise self.ApiError("réponse illisible de la page")
        if not res.get("ok") and not res.get("attempted"):
            raise self.ApiError(res.get("error") or "refusé par Teams", status=res.get("status"))
        return res

    @staticmethod
    def chat_id(thread_id: str) -> Optional[str]:
        """L'id de la conversation pour le service de chat (« 19:…@thread.v2 »). Les lignes de
        la liste de Teams le préfixent (« title-19:… ») ; une conversation repérée seulement par
        son nom (« name:… », un tête-à-tête dont la page ne montre pas l'id) n'en a pas : None."""
        tid = str(thread_id or "")
        tid = tid[len("title-"):] if tid.startswith("title-") else tid
        return tid if CHAT_ID.fullmatch(tid) else None

    def _messages(self, thread_id: str, raw: list) -> list[IncomingMessage]:
        """Messages bruts de la page (lecture DOM ou service de chat) vers le modèle."""
        surface = self._kinds.get(thread_id, Surface.dm)
        msgs = []
        for m in raw:
            m = m if isinstance(m, dict) else {}
            text = (m.get("text") or "").strip()
            files, images = _files(m.get("files")), _images(m.get("images"))
            links, cards = _links(m.get("links")), _cards(m.get("cards"))
            if not (text or files or images or cards):
                continue
            deleted = bool(_DELETED.match(" ".join(text.split())))
            msgs.append(IncomingMessage(thread_id=thread_id, sender=(m.get("sender") or "").strip(),
                                        text=DELETED_TEXT if deleted else text,
                                        received_at=m.get("at") or "", surface=surface, id=(m.get("id") or None),
                                        reactions=[r for r in (m.get("reactions") or []) if isinstance(r, str) and REACTION_KEY.match(r)][:20],
                                        reaction_counts=_reaction_counts(m.get("reactionCounts")),
                                        files=files, images=images, seen=_seen(m.get("status")), deleted=deleted,
                                        links=[] if deleted else links, cards=[] if deleted else cards,
                                        quote=None if deleted else _quote(m.get("quote")),
                                        forward=None if deleted else _forward(m.get("forward")),
                                        mentions=[] if deleted else _mentions(m.get("mentions")),
                                        edited=not deleted and m.get("edited") is True,
                                        importance=None if deleted else _importance(m.get("importance")),
                                        thread_root=str(m["threadRoot"]) if re.fullmatch(r"\d{10,20}", str(m.get("threadRoot") or "")) else None,
                                        from_me=m.get("fromMe") if isinstance(m.get("fromMe"), bool) else None))
        return msgs

    @staticmethod
    def _ref(target: MessageRef) -> dict:
        return {"id": target.id or "", "sender": target.sender, "text": target.text}

    def react_to_last(self, thread_id: str, text: str = "") -> None:
        # Repli par la page (le service de chat n'a rien tenté) : le sélecteur d'emoji de Teams,
        # où la page ne clique qu'un bouton nommé « robot ».
        with self.focused(thread_id, restore=True) as focus:
            if not focus.ok:
                raise BridgeUnavailable(focus.reason or "conversation non confirmée dans Teams")
            res = self._rpc("reactlast", name=self._shown_name(thread_id), timeout=10)
        if not (res and res.get("ok")):
            raise BridgeUnavailable(f"Teams intégré : {(res or {}).get('error') or 'réaction 🤖 refusée'}")

    def _type_into_active(self, thread_id: str, text: str, send: bool) -> bool:
        return self._type(thread_id, text, send)

    def _reply_in_active(self, thread_id: str, target: MessageRef, text: str, send: bool) -> bool:
        # The page quotes the message (Teams « Répondre ») and checks the quote is in the
        # compose box before typing: on any doubt it clears the box and refuses.
        return self._type(thread_id, text, send, quote=self._ref(target))

    def _react_in_active(self, thread_id: str, target: MessageRef, reaction: str, remove: bool = False) -> bool:
        try:
            res = self._rpc("react", name=self._shown_name(thread_id), message=self._ref(target), reaction=reaction,
                            remove=remove, timeout=self.GESTURE_TIMEOUT)
        except BridgeUnavailable as e:
            # No answer: the click may have happened. Say so rather than « rien n'a été fait ».
            if "pas de réponse" in str(e):
                raise ReactUncertain(str(e)) from e
            raise
        if res and res.get("uncertain"):
            raise ReactUncertain(res.get("error") or "réaction non confirmée")
        if not (res and res.get("ok")):
            raise BridgeUnavailable(f"Teams intégré : {(res or {}).get('error') or 'réaction refusée'}")
        return True

    def _delete_in_active(self, thread_id: str, target: MessageRef) -> bool:
        # The page finds the message (by id, author and text), checks Teams offers to edit
        # it (own messages only), then « … » → « Supprimer » and Teams' confirmation.
        try:
            res = self._rpc("delete", name=self._shown_name(thread_id), message=self._ref(target), timeout=self.GESTURE_TIMEOUT)
        except BridgeUnavailable as e:
            if "pas de réponse" in str(e):
                raise DeleteUncertain(str(e)) from e
            raise
        if res and res.get("uncertain"):
            raise DeleteUncertain(res.get("error") or "suppression non confirmée")
        if not (res and res.get("ok")):
            raise BridgeUnavailable(f"Teams intégré : {(res or {}).get('error') or 'suppression refusée'}")
        return True

    def _edit_in_active(self, thread_id: str, target: MessageRef, text: str) -> bool:
        # Same checks as delete (Teams offers « Modifier » on own messages only), then the
        # text is replaced in the editor Teams opens and confirmed once shown in the thread.
        try:
            res = self._rpc("edit", name=self._shown_name(thread_id), message=self._ref(target), text=text,
                            timeout=self.GESTURE_TIMEOUT)
        except BridgeUnavailable as e:
            if "pas de réponse" in str(e):
                raise EditUncertain(str(e)) from e
            raise
        if res and res.get("uncertain"):
            raise EditUncertain(res.get("error") or "modification non confirmée")
        if not (res and res.get("ok")):
            raise BridgeUnavailable(f"Teams intégré : {(res or {}).get('error') or 'modification refusée'}")
        return True

    def _type_with_mentions(self, thread_id: str, text: str, send: bool, mentions: list[str],
                            reply_to: Optional[MessageRef] = None) -> bool:
        quote = self._ref(reply_to) if reply_to is not None else None
        return self._type(thread_id, text, send, quote=quote, mentions=mentions)

    # Teams web: the files go through its own « Joindre » file input (or a drop on the
    # editor), then the message is sent with them. Upload to OneDrive takes a while.
    can_attach = True
    ATTACH_TIMEOUT = 90.0

    def _send_files_into_active(self, thread_id, text, files, reply_to=None, mentions=()) -> bool:
        # Only the bytes the user chose travel to the page: never a path for it to read.
        return self._type(thread_id, text, True, quote=self._ref(reply_to) if reply_to else None,
                          mentions=list(mentions), files=[f.wire() for f in files])

    def _type(self, thread_id: str, text: str, send: bool, quote: Optional[dict] = None,
              mentions: Optional[list[str]] = None, files: Optional[list[dict]] = None) -> bool:
        args: dict = {"name": self._shown_name(thread_id), "text": text, "send": send}
        if quote is not None:
            args["quote"] = quote
        if mentions:
            args["mentions"] = mentions
        if files:
            args["files"] = files
        # Each mention waits for Teams' suggestions: a few more seconds per person.
        timeout = (self.ATTACH_TIMEOUT + 9 * len(mentions or []) if files
                   else (self.GESTURE_TIMEOUT + 6 if quote else 15) + 6 * len(mentions or []))
        try:
            res = self._rpc("type", timeout=timeout, **args)
        except BridgeUnavailable as e:
            if send and "pas de réponse" in str(e):
                raise SendUncertain(str(e)) from e
            raise
        if send and res and res.get("uncertain"):
            raise SendUncertain(res.get("error") or "envoi non confirmé")
        if not (res and res.get("ok")):
            raise BridgeUnavailable(f"Teams intégré : {(res or {}).get('error') or 'saisie refusée'}")
        return True

    def list_unread(self, thread_ids: Optional[Iterable[str]] = None) -> list[IncomingMessage]:
        wanted = set(thread_ids) if thread_ids is not None else None
        out = []
        for it in self._items():
            label = it["parsed"]
            if (wanted is not None and it["thread_id"] not in wanted) or not label.unread:
                continue
            if label.preview and label.preview_sender not in (None, "You"):
                out.append(IncomingMessage(thread_id=it["thread_id"], sender=label.preview_sender, text=label.preview,
                                           received_at=label.last_time or "", surface=label.surface))
        return out

    def watch_tick(self, on_message: Callable[[IncomingMessage], None]) -> None:
        """One look at the chat list: new previews become messages."""
        items = self._items()
        entities = self._entities(items)
        # Non-lu, heure et ordre de la liste : le moteur les suit à chaque coup d'œil,
        # pas seulement à la connexion.
        hook = self.on_conversations
        if hook is not None and entities:
            try:
                hook(entities)
            except Exception:
                pass
        convs = {e.thread_id: e for e in entities}
        for msg in self._previews.diff(((it["thread_id"], it.get("label") or "") for it in items), convs):
            on_message(msg)

    def watch(self, on_message: Callable[[IncomingMessage], None], should_stop: Callable[[], bool]) -> None:
        while not should_stop():
            try:
                self.watch_tick(on_message)
            except Exception:
                pass
            time.sleep(self.POLL_SECONDS)

    # --- Appels aux API internes de Teams, faits DANS la page ---------------
    # L'« appel API » n'est pas émis par le moteur : c'est une commande envoyée à la page,
    # qui exécute le fetch avec sa propre session authentifiée et ne renvoie que le corps
    # métier parsé. Le jeton ne quitte jamais la page : le moteur ne reçoit aucun en-tête
    # d'auth, n'en transmet aucun, et refuse tout hôte hors des services Teams.
    def page_fetch(self, url: str, method: str = "GET", body: Any = None,
                   headers: Optional[dict] = None, json: bool = True, sign: bool = True,
                   timeout: float = 20.0) -> dict:
        """Un appel authentifié exécuté dans la page. Renvoie {status, contentType, json|text}.
        `sign` (défaut vrai) : la PAGE rejoue l'auth que Teams a posée pour cet hôte ; le moteur
        ne fournit ni ne reçoit jamais de credential. Lève ApiError si l'hôte est refusé, si le
        réseau échoue, ou sur une réponse non 2xx : l'appelant peut alors retomber sur le DOM."""
        if not str(url or "").lower().startswith("https://"):
            raise self.ApiError("https requis")
        host = str(url)[len("https://"):].split("/")[0].split("?")[0]
        if not API_HOSTS.match(host):
            raise self.ApiError(f"hôte non autorisé : {host or '(vide)'}")
        clean = {k: v for k, v in (headers or {}).items() if not AUTH_HEADER.match(str(k))} or None
        res = self._rpc("webfetch", url=url, method=method, body=body, headers=clean, json=bool(json),
                        sign=bool(sign), timeout=timeout)
        if not isinstance(res, dict):
            raise self.ApiError("réponse illisible de la page")
        status = res.get("status")
        if not res.get("ok"):
            raise self.ApiError(res.get("error") or f"appel API refusé (HTTP {status})", status=status)
        # Jamais d'en-tête de réponse : seul le corps métier et son type remontent.
        return {"status": status, "contentType": res.get("contentType"),
                "json": res.get("json"), "text": res.get("text")}

    # Service de chat de Teams (chatsvc), appelé dans la page avec sa propre session : le moteur
    # ne donne qu'un chemin et des paramètres permis, et ne reçoit que le corps métier.
    def chat_get(self, path: str, query: Optional[dict] = None, timeout: float = 20.0) -> Any:
        """GET sur le service de chat de Teams, exécuté dans la page. Renvoie le JSON du corps.
        Lève ApiError si le chemin est refusé, si la session n'a pas pu s'ouvrir ou sur une
        réponse non 2xx : l'appelant retombe alors sur la page (DOM)."""
        p = str(path or "")
        if not CHAT_PATHS.fullmatch(p):
            raise self.ApiError("chemin du service de chat non autorisé")
        q = {k: v for k, v in (query or {}).items() if k in CHAT_QUERY_KEYS and v is not None} or None
        res = self._rpc("chatsvc", path=p, query=q, timeout=timeout)
        if not isinstance(res, dict):
            raise self.ApiError("réponse illisible de la page")
        if not res.get("ok"):
            raise self.ApiError(res.get("error") or f"service de chat refusé (HTTP {res.get('status')})",
                                status=res.get("status"))
        return res.get("json")

    @staticmethod
    def chat_conversation_path(thread_id: str, messages: bool = False) -> str:
        """Chemin chatsvc d'une conversation (id encodé comme le fait le client Teams)."""
        path = "/v1/users/ME/conversations/" + quote(str(thread_id), safe="")
        return path + "/messages" if messages else path

    def msal_probe(self, mint: bool = False) -> dict:
        """Sonde du cache MSAL de la page (docs/teams-web-api.md, § 17) : audiences et droits par
        leur nom, jeton valide ou non, durée restante, comptes d'entrées. Lecture seule ; `mint`
        demande en plus, DANS la page, un jeton pour chaque audience utile. Jamais un jeton, un
        identifiant de compte ou de locataire : la réponse est réduite à sa forme permise."""
        return clean_msal_probe(self._rpc("msalprobe", mint=bool(mint), timeout=30 if mint else 10))

    # Attente la plus longue d'un `chatevents` (la page borne à 25 s).
    EVENTS_WAIT = 20.0

    def chat_events(self, wait: float = EVENTS_WAIT, own: bool = True) -> dict:
        """Indices temps réel de Teams (Trouter, docs/teams-web-api.md § 18) : ceux que la page a
        en attente, sinon l'attente du prochain pendant `wait` secondes au plus. `own` : la page
        tient aussi son propre client Trouter (interrupteur `teams_web.realtime`). Jamais un
        contenu : {events: [{kind, conv, mid?, typing?, mri?, name?, n, at, source}], lost, own, tap}.
        Lève ApiError quand la page ne répond pas dans cette forme."""
        wait = max(0.0, min(25.0, float(wait)))
        res = self._rpc("chatevents", wait=wait, own=bool(own), timeout=wait + 6.0)
        try:
            return clean_chat_events(res)
        except ValueError as e:
            raise self.ApiError(str(e))

    def api_capture(self) -> dict:
        """Résumé en lecture seule des API internes repérées (structure uniquement : ni
        jeton, ni paramètre de requête, ni contenu de message). Sert à la découverte."""
        res = self._rpc("diagnose", timeout=6)
        cap = res.get("api_capture") if isinstance(res, dict) else None
        return cap if isinstance(cap, dict) else {"count": 0, "byService": {}, "endpoints": []}

    def diagnose(self, thread_id: Optional[str] = None) -> dict:
        report: dict = {"driver": "web_bridge", **self.status()}
        try:
            page = self._rpc("diagnose", timeout=6)
            if isinstance(page, dict) and page.get("msal") is not None:
                page = {**page, "msal": clean_msal_probe(page["msal"])}
            if isinstance(page, dict) and "trouter" in page:
                page = {**page, "trouter": clean_trouter_diag(page["trouter"])}
            if isinstance(page, dict) and page.get("substrate") is not None:
                page = {**page, "substrate": clean_substrate_state(page["substrate"])}
            if isinstance(page, dict) and "attach" in page:
                page = {**page, "attach": clean_attach_diag(page["attach"])}
            if isinstance(page, dict) and "readside" in page:
                page = {**page, "readside": readsidemod.clean_readside_diag(page["readside"])}
            report["diagnose"] = page
        except Exception as e:
            report["diagnose"] = repr(e)
        return report
