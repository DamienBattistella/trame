"""Outlook intégré (voie B) : le relevé que la fenêtre Outlook web envoie, nettoyé.

Seule la STRUCTURE des appels d'Outlook web est gardée (méthode, hôte, chemin masqué, nom de
l'action OWA, statut, type de réponse, NOMS des en-têtes d'authentification). Tout ce qui ne
rentre pas dans ce moule est jeté : jamais de valeur d'en-tête, de paramètre ni de contenu.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

HOST = re.compile(r"^[a-z0-9.-]{1,100}$", re.I)
PATH = re.compile(r"^/[A-Za-z0-9_{}./%+=-]{0,300}$")
ACTION = re.compile(r"^[A-Za-z][A-Za-z0-9.]{0,59}$")
METHOD = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
AUTH_NAME = re.compile(r"^[a-z0-9-]{1,40}$")
TYPE = re.compile(r"^[a-z0-9.+/-]{0,80}$", re.I)


def _endpoint(e: Any) -> dict | None:
    if not isinstance(e, dict):
        return None
    method, host, path = str(e.get("method") or "").upper(), str(e.get("host") or ""), str(e.get("path") or "")
    if method not in METHOD or not HOST.fullmatch(host) or not PATH.fullmatch(path):
        return None
    action = str(e.get("action") or "")
    status = e.get("status")
    count = e.get("count")
    return {
        "method": method,
        "host": host,
        "path": path,
        "action": action if ACTION.fullmatch(action) else "",
        "status": status if type(status) is int and 0 <= status < 1000 else 0,
        "type": t if TYPE.fullmatch(t := str(e.get("type") or "")) else "",
        "count": count if type(count) is int and count >= 0 else 0,
        "auth": [a for a in (e.get("auth") or [])[:8] if isinstance(a, str) and AUTH_NAME.fullmatch(a)],
        "has_query": e.get("hasQuery") is True,
    }


def clean_capture(payload: Any) -> dict:
    """Le relevé tel qu'on le garde : rien d'autre que la structure, borné."""
    s = payload.get("summary") if isinstance(payload, dict) else None
    s = s if isinstance(s, dict) else {}
    endpoints = [x for x in (_endpoint(e) for e in (s.get("endpoints") or [])[:150]) if x]
    sockets = []
    for w in (s.get("sockets") or [])[:30]:
        if isinstance(w, dict) and HOST.fullmatch(str(w.get("host") or "")) and PATH.fullmatch(str(w.get("path") or "")):
            sockets.append({"host": w["host"], "path": w["path"], "count": w.get("count") if type(w.get("count")) is int else 0})
    page = str(s.get("page") or "")
    return {
        "at": datetime.now().isoformat(timespec="seconds"),
        "page": page if re.fullmatch(r"[a-z0-9.-]{1,100}(/[A-Za-z0-9_{}.-]{0,60}){0,2}", page) else "",
        "signed_in": s.get("signed_in") is True,
        "endpoints": endpoints,
        "sockets": sockets,
        # Des appels peuvent partir hors du fil principal (workers), que le relevé ne voit pas.
        "workers": w if type(w := s.get("workers")) is int and 0 <= w < 1000 else 0,
        "service_worker": s.get("service_worker") is True,
    }
