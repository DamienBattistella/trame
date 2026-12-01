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


SOURCES = ("document", "shared_worker", "service_worker")
PROBE_LABEL = re.compile(r"[a-z0-9/_.-]{1,40}", re.I)


FIELD = re.compile(r"[A-Za-z@][A-Za-z0-9@._-]{0,40}")


def _names(v: Any) -> list[str]:
    return [k for k in (v if isinstance(v, list) else [])[:60] if isinstance(k, str) and FIELD.fullmatch(k)]


def clean_selftest(result: Any) -> dict:
    """L'auto-test de lecture voie B : seulement des statuts, des nombres et des booléens (présence
    de champs, sensibilité) ; jamais une valeur de mail."""
    r = result if isinstance(result, dict) else {}

    def num(v):
        return v if type(v) is int and 0 <= v < 100000 else None

    def section(s):
        if not isinstance(s, dict):
            return None
        if s.get("ok") is not True:
            reason = str(s.get("reason") or "")
            return {"ok": False, "reason": reason if PROBE_LABEL.fullmatch(reason) else "error"}
        out = {"ok": True, "count": num(s.get("count"))}
        if "status" in s:
            out["status"] = num(s.get("status"))
        if "any_body" in s:
            out["any_body"] = s.get("any_body") is True
        if "truncated" in s:
            out["truncated"] = s.get("truncated") is True
        if "unknown_sensitivity" in s:
            out["unknown_sensitivity"] = num(s.get("unknown_sensitivity"))
        ff = s.get("first_fields")
        if isinstance(ff, dict):
            sens = str(ff.get("sensitivity") or "")
            out["first_fields"] = {k: ff.get(k) is True for k in ("id", "subject", "from_address", "received")}
            out["first_fields"]["sensitivity"] = sens if sens in ("normal", "personal", "private", "confidential", "unknown") else "?"
        return out

    variants = []
    for v in (r.get("variants") if isinstance(r.get("variants"), list) else [])[:12]:
        if isinstance(v, dict) and PROBE_LABEL.fullmatch(str(v.get("label") or "")) and type(v.get("status")) is int:
            row = {"label": v["label"], "status": v["status"]}
            if isinstance(v.get("item_keys"), list):
                row["item_keys"] = _names(v["item_keys"])
            variants.append(row)
    out_section = section(r.get("list"))
    if isinstance(out_section, dict) and r.get("list") and isinstance(r.get("list"), dict) and "status" in r["list"] and out_section.get("ok") is False:
        st = r["list"].get("status")
        out_section["status"] = st if type(st) is int and 0 <= st < 1000 else 0
    return {"me": r.get("me") is True, "list": out_section, "thread": section(r.get("thread")),
            "variants": variants, "error": str(r.get("error") or "")[:120] or None}


def clean_shape(shapes: Any) -> list[dict]:
    """La forme de l'API : par lecture, l'étiquette, le statut, et les NOMS des champs (enveloppe,
    premier élément, expéditeur). Jamais une valeur."""
    out = []
    for s in (shapes if isinstance(shapes, list) else [])[:10]:
        if not isinstance(s, dict):
            continue
        label, status = str(s.get("label") or ""), s.get("status")
        if not (PROBE_LABEL.fullmatch(label) and type(status) is int and 0 <= status < 1000):
            continue
        count = s.get("count")
        out.append({"label": label, "status": status, "signed": s.get("signed") is True,
                    "keys": _names(s.get("keys")), "item_keys": _names(s.get("item_keys")), "from_keys": _names(s.get("from_keys")),
                    "count": count if type(count) is int and 0 <= count < 1000 else None})
    return out


def clean_probe(results: Any) -> list[dict]:
    """Le résultat d'une sonde : par lecture tentée, une étiquette et un code de réponse HTTP,
    rien d'autre (jamais de corps, d'en-tête ni d'identifiant)."""
    out = []
    for r in (results if isinstance(results, list) else [])[:10]:
        if not isinstance(r, dict):
            continue
        label = str(r.get("label") or "")
        status = r.get("status")
        if PROBE_LABEL.fullmatch(label) and type(status) is int and 0 <= status < 1000:
            out.append({"label": label, "status": status, "signed": r.get("signed") is True})
    return out


def clean_net(payload: Any) -> list[dict]:
    """Le relevé natif (toutes les requêtes de la fenêtre, workers compris), nettoyé comme l'autre :
    méthode, hôte, chemin masqué, action, origine et compte, rien d'autre."""
    rows = payload.get("endpoints") if isinstance(payload, dict) else None
    out = []
    for e in (rows if isinstance(rows, list) else [])[:300]:
        clean = _endpoint({**e, "status": 0, "type": "", "auth": []}) if isinstance(e, dict) else None
        if clean:
            source = str(e.get("source") or "")
            out.append({"method": clean["method"], "host": clean["host"], "path": clean["path"], "action": clean["action"],
                        "source": source if source in SOURCES else "document", "count": clean["count"]})
    return out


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
