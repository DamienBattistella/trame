"""Lecture enrichie par le service de chat de Teams (docs/teams-web-api.md, § 23) : flux
d'activité marqué lu, accusés de lecture, « en train d'écrire » sortant, fenêtre de messages
autour d'un repère.

Tout se fait DANS la page (ops `chatfeedread`, `chatreceipts`, `chattyping`, `chatwindow` de
`ui/src-tauri/teams-bridge.js`). Ici : la revérification, champ par champ, de ce que la page
rend. Défense en profondeur : seuls passent des drapeaux, des nombres, des identifiants de
message faits de chiffres, des noms de personnes sur une ligne et des codes de raison d'une
liste fermée. Rien qui ressemble à un jeton, à une adresse ou à un lien.

Requêtes et lecture des réponses sont portées du projet rusty-teams (licence MIT, © 2026 Daniel
Däschle : crates/chatsvc/src/activity_feed.rs, receipts.rs, window.rs, messages.rs). NON
VÉRIFIÉ EN DIRECT.
"""
from __future__ import annotations

import re
from typing import Any, Optional

MESSAGE_ID = re.compile(r"\d{1,20}")
# Sens d'une fenêtre de messages : autour du repère, puis la suite plus ancienne ou plus récente.
WINDOW_DIRECTIONS = ("around", "older", "newer")
# Pourquoi aucun accusé de lecture n'est montré (jamais une erreur affichée).
RECEIPT_REASONS = frozenset({"own_setting", "disabled", "unsupported", "error"})
_FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,40}")
_OWN_SETTING = frozenset({"on", "off", "unknown"})


def _line(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _count(value: Any, limit: int = 10 ** 9) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= limit else 0


def _fields(value: Any) -> list[str]:
    """Noms de champs d'une réponse (structure seulement) : des identifiants courts, rien d'autre."""
    if not isinstance(value, list):
        return []
    return sorted({k for k in value[:60] if isinstance(k, str) and _FIELD.fullmatch(k)})[:40]


def message_id(value: Any) -> Optional[str]:
    """Identifiant de message de Teams (des chiffres), ou None."""
    s = str(value or "")
    return s if MESSAGE_ID.fullmatch(s) else None


def clean_feed_read(res: Any) -> dict:
    """Réponse de `chatfeedread` : {ok} prouvé ; {attempted: False} rien n'est parti ;
    {uncertain: True} parti sans preuve. Une réponse illisible vaut « incertain »."""
    if not isinstance(res, dict):
        return {"ok": False, "attempted": True, "uncertain": True, "error": "réponse illisible de la page"}
    if res.get("ok") is True:
        return {"ok": True, "already": res.get("already") is True}
    out: dict = {"ok": False, "attempted": res.get("attempted") is not False,
                 "error": _line(res.get("error"), 200) or "non confirmé par Teams"}
    if out["attempted"]:
        out["uncertain"] = res.get("uncertain") is True
        out["refused"] = res.get("refused") is True
        # Parti, ni refusé net ni prouvé : on ne sait pas.
        if not out["refused"]:
            out["uncertain"] = True
    return out


def clean_receipts(res: Any) -> dict:
    """Réponse de `chatreceipts` : {enabled, reason, others, messages: [{id, count, readers}]}.
    Lève ValueError quand la page signale un échec (l'interface ne montre alors rien)."""
    if not isinstance(res, dict) or res.get("ok") is not True:
        raise ValueError(_line(res.get("error") if isinstance(res, dict) else "", 200) or "réponse illisible de la page")
    if res.get("enabled") is not True:
        reason = str(res.get("reason") or "")
        return {"enabled": False, "reason": reason if reason in RECEIPT_REASONS else "disabled", "others": 0, "messages": []}
    messages, seen = [], set()
    for m in (res.get("messages") if isinstance(res.get("messages"), list) else [])[:20]:
        if not isinstance(m, dict):
            continue
        mid = message_id(m.get("id"))
        if not mid or mid in seen:
            continue
        seen.add(mid)
        readers = []
        for name in (m.get("readers") if isinstance(m.get("readers"), list) else [])[:50]:
            name = _line(name, 200) if isinstance(name, str) else ""
            if name and name not in readers:
                readers.append(name)
        messages.append({"id": mid, "count": max(_count(m.get("count"), 100000), len(readers)), "readers": readers})
    return {"enabled": True, "reason": "", "others": _count(res.get("others"), 100000), "messages": messages}


def clean_window(res: Any) -> dict:
    """Réponse de `chatwindow` : la liste brute des messages (convertie ensuite comme un fil),
    les repères pour continuer (des chiffres, sinon None) et si le repère demandé y est.
    Lève ValueError sur un échec."""
    if not isinstance(res, dict) or res.get("ok") is not True:
        raise ValueError(_line(res.get("error") if isinstance(res, dict) else "", 200) or "réponse illisible de la page")
    raw = res.get("messages")
    return {"messages": [m for m in raw if isinstance(m, dict)][:200] if isinstance(raw, list) else [],
            "older": message_id(res.get("older")), "newer": message_id(res.get("newer")),
            "anchored": res.get("anchored") is True}


def clean_readside_diag(res: Any) -> Optional[dict]:
    """`readside` dans `diagnose` : comptes, statuts HTTP et NOMS de champs des dernières
    réponses. Jamais une valeur, jamais un identifiant."""
    if not isinstance(res, dict):
        return None

    def part(name: str) -> dict:
        v = res.get(name)
        return v if isinstance(v, dict) else {}

    feed, receipts, typing, window = part("feed"), part("receipts"), part("typing"), part("window")
    own = str(receipts.get("own_setting") or "unknown")
    return {
        "feed": {"reads": _count(feed.get("reads")), "writes": _count(feed.get("writes")), "proven": _count(feed.get("proven")),
                 "uncertain": _count(feed.get("uncertain")), "status": _count(feed.get("status"), 999),
                 "keys": _fields(feed.get("keys")), "bookmark": feed.get("bookmark") is True, "seen": feed.get("seen") is True},
        "receipts": {"reads": _count(receipts.get("reads")), "status": _count(receipts.get("status"), 999),
                     "disabled": _count(receipts.get("disabled")), "members": _count(receipts.get("members"), 100000),
                     "parsed": _count(receipts.get("parsed"), 100000), "keys": _fields(receipts.get("keys")),
                     "entry_keys": _fields(receipts.get("entry_keys")),
                     "own_setting": own if own in _OWN_SETTING else "unknown"},
        "typing": {"sent": _count(typing.get("sent")), "cleared": _count(typing.get("cleared")),
                   "throttled": _count(typing.get("throttled")), "failed": _count(typing.get("failed")),
                   "status": _count(typing.get("status"), 999)},
        "window": {"reads": _count(window.get("reads")), "status": _count(window.get("status"), 999),
                   "messages": _count(window.get("messages"), 100000), "anchored": _count(window.get("anchored")),
                   "keys": _fields(window.get("keys")), "metadata_keys": _fields(window.get("metadata_keys")),
                   "older": window.get("older") is True, "newer": window.get("newer") is True},
    }
