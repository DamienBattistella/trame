"""Idempotence des écritures MCP : un même `request_key` rend le résultat du premier appel.

Un assistant qui perd la réponse (coupure réseau, délai dépassé) peut renvoyer son appel
avec la même clé : rien n'est refait, il reçoit ce que le premier appel a rendu, succès,
refus ou envoi incertain compris. Un appel en cours au moment d'un arrêt de Trame est
rendu comme incertain : il a peut-être abouti, il n'est jamais rejoué.

Stockage borné (`MAX_ENTRIES`, `TTL`) dans le dossier de Trame (`mcp-requests.json`), à
côté de la file d'envoi (`outbox_store`). Sont gardés une empreinte des arguments (jamais
les arguments eux-mêmes) et le résultat rendu à l'assistant : un contenu privé, qui reste
sur ce poste et n'est jamais journalisé.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

FILE = "mcp-requests.json"
TTL = 24 * 3600.0
MAX_ENTRIES = 500
KEY_MAX_BYTES = 200

STOPPED = ("Trame s'est arrêté pendant cet appel : il a peut-être abouti. Vérifie (dans Teams ou Outlook) "
           "avant de recommencer, avec un autre request_key.")
RUNNING = "Un appel avec ce request_key est déjà en cours : attends son résultat. Rien n'a été refait."
OTHER_ARGS = "Ce request_key a déjà servi pour un autre appel (autres arguments) : prends une nouvelle clé. Rien n'a été fait."


class RequestKeyError(ValueError):
    pass


def check_key(raw: Any) -> str:
    key = raw if isinstance(raw, str) else ""
    if not key or len(key.encode("utf-8")) > KEY_MAX_BYTES:
        raise RequestKeyError(f"request_key invalide : de 1 à {KEY_MAX_BYTES} octets.")
    return key


def fingerprint(tool: str, args: dict) -> str:
    rest = {k: v for k, v in args.items() if k != "request_key"}
    raw = json.dumps([tool, rest], sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _error(text: str) -> dict:
    return {"content": [{"type": "text", "text": text}], "isError": True}


class RequestStore:
    def __init__(self, home: Callable[[], Path], clock: Callable[[], float] = time.time):
        self._home = home
        self._clock = clock
        self._lock = threading.Lock()
        self._entries: Optional[dict[str, dict]] = None

    # --- disque -------------------------------------------------------------------------
    def _path(self) -> Path:
        return self._home() / FILE

    def _load(self) -> dict[str, dict]:
        if self._entries is None:
            try:
                raw = json.loads(self._path().read_text(encoding="utf-8"))
                items = raw.get("requests") if isinstance(raw, dict) else None
                entries = {k: v for k, v in (items or {}).items()
                           if isinstance(k, str) and isinstance(v, dict) and isinstance(v.get("at"), (int, float))}
            except (OSError, ValueError):
                entries = {}
            # Un appel resté « en cours » sur le disque : Trame s'est arrêté pendant qu'il tournait.
            for e in entries.values():
                if e.get("state") == "running":
                    e.update(state="done", result=_error(STOPPED))
            self._entries = entries
        return self._entries

    def _save(self) -> None:
        entries = self._entries or {}
        try:
            path = self._path()
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(json.dumps({"version": 1, "requests": entries}, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
        except OSError:
            pass

    def _prune(self, entries: dict[str, dict]) -> None:
        now = self._clock()
        for k in [k for k, e in entries.items() if now - e["at"] > TTL and e.get("state") != "running"]:
            del entries[k]
        if len(entries) > MAX_ENTRIES:
            done = sorted((e["at"], k) for k, e in entries.items() if e.get("state") != "running")
            for _at, k in done[: len(entries) - MAX_ENTRIES]:
                del entries[k]

    # --- appels -------------------------------------------------------------------------
    def run(self, owner: str, tool: str, key: str, args: dict, call: Callable[[], dict]) -> dict:
        """Le résultat de `call()`, exécuté au plus une fois pour (owner, tool, key)."""
        slot = json.dumps([owner, tool, key], ensure_ascii=False)
        print_ = fingerprint(tool, args)
        with self._lock:
            entries = self._load()
            self._prune(entries)
            seen = entries.get(slot)
            if seen is not None:
                if seen.get("args") != print_:
                    return _error(OTHER_ARGS)
                if seen.get("state") == "running":
                    return _error(RUNNING)
                return {**seen["result"], "_meta": {"replayed": True}}
            entries[slot] = {"at": self._clock(), "args": print_, "state": "running"}
            self._save()
        result: Optional[dict] = None
        try:
            result = call()
            return result
        finally:
            with self._lock:
                entries = self._load()
                # Une exception imprévue : le geste a peut-être eu lieu, l'appel n'est pas rejoué.
                stored = result if result is not None else _error(STOPPED)
                entries[slot] = {"at": self._clock(), "args": print_, "state": "done", "result": stored}
                self._prune(entries)
                self._save()
