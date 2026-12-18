"""Le canal entre le moteur et une fenêtre cachée (Teams web, Outlook web), par l'interface.

Le moteur met ses ordres en file ; l'interface les relève, les fait exécuter dans la page et en
rend les réponses. Le relais passe par un WebSocket à lui (/ws/relay/…) : sur des requêtes HTTP
ordinaires, il se disputerait les 6 connexions que WebView2 ouvre vers un même hôte avec les
lectures de l'interface, qui attendent justement ses réponses.

Ce module sait aussi dire qu'une page ne répond plus (`should_restart`), pour que l'interface
rouvre sa fenêtre au lieu d'attendre un redémarrage de Trame."""
from __future__ import annotations

import itertools
import queue
import threading
import time
from typing import Any, Optional


class RelayChannel:
    # Ordres sans effet chez Microsoft : eux seuls peuvent être en cours quand on relance la
    # page. Tout autre ordre (un envoi, un geste) fait attendre la relance.
    _READ_OPS: frozenset = frozenset()

    # Silence avant relance : assez d'ordres perdus ET assez longtemps (une sortie de veille fait
    # bondir l'horloge d'un coup). Une page qui n'a encore jamais répondu se charge peut-être.
    RESTART_MISSES = 3
    RESTART_AFTER = 60.0
    RESTART_AFTER_FIRST_LOAD = 180.0
    # Entre deux relances restées sans effet : de plus en plus rarement.
    RESTART_BACKOFF = (0.0, 120.0, 300.0, 600.0)

    def _init_relay(self) -> None:
        self._commands: "queue.Queue[dict]" = queue.Queue()
        self._pending: dict[int, dict] = {}
        self._lock = threading.Lock()
        self._ids = itertools.count(1)
        self._last_poll = 0.0
        self._sockets = 0
        self._answered = False
        self._misses = 0
        self._silent_since: Optional[float] = None
        self._restarts = 0
        self._restart_at = 0.0
        self._restart_wanted = False

    # --- côté interface : relever les ordres, rendre les réponses ---
    def _is_live(self, cmd: dict) -> bool:
        with self._lock:
            live = cmd["id"] in self._pending
        return live and time.time() < cmd["deadline"]

    def _taken(self, cmd: dict) -> dict:
        with self._lock:
            slot = self._pending.get(cmd["id"])
            if slot is not None:
                slot["sent"] = True
        return cmd

    def next_command(self, wait: float = 20.0) -> Optional[dict]:
        self._last_poll = time.monotonic()
        end = time.monotonic() + wait
        while True:
            try:
                cmd = self._commands.get(timeout=max(0.0, end - time.monotonic()))
            except queue.Empty:
                return None
            # A command whose caller already gave up must never run late: a "type"
            # that timed out was reported as not sent and must stay unsent.
            if self._is_live(cmd):
                return self._taken(cmd)
            self._last_poll = time.monotonic()

    def next_commands(self, wait: float = 20.0, limit: int = 8) -> list[dict]:
        first = self.next_command(wait)
        if first is None:
            return []
        batch = [first]
        cap = max(1, min(16, int(limit)))
        while len(batch) < cap:
            try:
                cmd = self._commands.get_nowait()
            except queue.Empty:
                break
            if self._is_live(cmd):
                batch.append(self._taken(cmd))
        return batch

    def requeue(self, cmds: list[dict]) -> None:
        """Des ordres relevés par une connexion fermée avant qu'ils ne partent : au suivant."""
        for cmd in cmds:
            with self._lock:
                slot = self._pending.get(cmd["id"])
                if slot is not None:
                    slot["sent"] = False
            self._commands.put(cmd)

    def deliver(self, cid: int, ok: bool, result: Any = None, error: Optional[str] = None) -> None:
        with self._lock:
            slot = self._pending.get(cid)
            # Même en retard, même un refus : la fenêtre répond.
            self._answered = True
            self._forget_silence()
            self._restarts = 0
        if slot is not None:
            slot.update(ok=ok, result=result, error=error)
            slot["event"].set()

    def relay_connected(self) -> bool:
        return time.monotonic() - self._last_poll < 30.0

    def relay_attached(self) -> None:
        with self._lock:
            self._sockets += 1

    def relay_detached(self) -> None:
        with self._lock:
            self._sockets = max(0, self._sockets - 1)

    # --- la page répond-elle encore ? ---
    def _forget_silence(self) -> None:
        self._misses = 0
        self._silent_since = None
        self._restart_wanted = False

    def _no_answer(self, slot: dict) -> str:
        """Un ordre resté sans réponse : le compte, et dit où il s'est perdu."""
        if not slot.get("sent"):
            return "l'interface de Trame n'a pas relevé l'ordre"
        with self._lock:
            self._misses += 1
            if self._silent_since is None:
                self._silent_since = time.monotonic()
        return "la page n'a pas répondu"

    def silent_for(self) -> float:
        with self._lock:
            return 0.0 if self._silent_since is None else time.monotonic() - self._silent_since

    def should_restart(self) -> bool:
        """La page est-elle muette depuis assez longtemps pour rouvrir sa fenêtre, sans rien
        interrompre ? Jamais sans l'interface : elle seule peut la rouvrir."""
        now = time.monotonic()
        with self._lock:
            if not self._sockets or self._silent_since is None or self._misses < self.RESTART_MISSES:
                return False
            if now - self._silent_since < (self.RESTART_AFTER if self._answered else self.RESTART_AFTER_FIRST_LOAD):
                return False
            backoff = self.RESTART_BACKOFF[min(self._restarts, len(self.RESTART_BACKOFF) - 1)]
            if self._restarts and now - self._restart_at < backoff:
                return False
            return all(slot.get("op") in self._READ_OPS for slot in self._pending.values())

    def request_restart(self) -> None:
        with self._lock:
            # La nouvelle page a droit à son temps de chargement avant d'être jugée muette.
            self._forget_silence()
            self._answered = False
            self._restarts += 1
            self._restart_at = time.monotonic()
            self._restart_wanted = True

    def take_restart(self) -> bool:
        with self._lock:
            wanted, self._restart_wanted = self._restart_wanted, False
            return wanted
