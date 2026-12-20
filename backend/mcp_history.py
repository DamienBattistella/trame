"""Historique des appels MCP : quel assistant a appelé quel outil, quand, et si l'appel a abouti.

Jamais d'argument ni de texte de message : seulement le nom de l'outil. Gardé dans
`mcp-history.jsonl`, sur ce poste, borné aux derniers appels."""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path

KEEP = 2000


class McpHistory:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self._items: list[dict] | None = None

    def _load(self) -> list[dict]:
        if self._items is None:
            items: list[dict] = []
            try:
                for line in self.path.read_text(encoding="utf-8").splitlines():
                    try:
                        item = json.loads(line)
                    except ValueError:
                        continue  # ligne coupée par un arrêt brutal
                    if isinstance(item, dict) and isinstance(item.get("tool"), str):
                        items.append(item)
            except (OSError, UnicodeDecodeError):
                pass
            self._items = items
        return self._items

    def record(self, agent: str, tool: str, ok: bool) -> None:
        """`agent` : identifiant de la clé, vide pour la clé commune. Un disque plein ne casse pas l'appel."""
        item = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "agent": agent, "tool": tool, "ok": ok}
        with self._lock:
            items = self._load()
            items.append(item)
            try:
                if len(items) > KEEP * 2:
                    del items[:-KEEP]
                    tmp = self.path.with_suffix(".tmp")
                    tmp.write_text("".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items), encoding="utf-8")
                    tmp.replace(self.path)
                else:
                    with self.path.open("a", encoding="utf-8") as f:
                        f.write(json.dumps(item, ensure_ascii=False) + "\n")
            except OSError:
                pass

    def last(self, agent: str, limit: int = 20) -> list[dict]:
        """Les derniers appels d'une clé, du plus récent au plus ancien."""
        with self._lock:
            return [i for i in reversed(self._load()) if i.get("agent", "") == agent][:limit]

    def clear(self) -> None:
        with self._lock:
            self._items = []
            self.path.unlink(missing_ok=True)
