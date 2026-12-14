from __future__ import annotations

import hmac
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional

ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
DEFAULT_TTL_SECONDS = 600
MAX_COOKIES = 2000
MAX_ORIGINS = 100
MAX_STORAGE_ITEMS = 2000
MAX_PAYLOAD_BYTES = 10 * 1024 * 1024


def normalize_code(code: str) -> str:
    cleaned = "".join(ch for ch in (code or "").upper() if ch.isalnum())
    return cleaned


def format_code(raw: str) -> str:
    if len(raw) == 8:
        return f"{raw[:4]}-{raw[4:]}"
    return raw


def _random_code(length: int = 8) -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(length))


def validate_session_bundle(bundle: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(bundle, dict):
        raise ValueError("Le lot de session doit être un objet JSON.")
    raw_size = len(json.dumps(bundle, ensure_ascii=False).encode("utf-8"))
    if raw_size > MAX_PAYLOAD_BYTES:
        raise ValueError("Le lot de session dépasse la taille maximale autorisée.")

    cookies_in = bundle.get("cookies") or []
    origins_in = bundle.get("origins") or []
    if not isinstance(cookies_in, list) or not isinstance(origins_in, list):
        raise ValueError("Les champs cookies et origins doivent être des listes.")
    if len(cookies_in) > MAX_COOKIES:
        raise ValueError("Trop de cookies dans le lot de session.")
    if len(origins_in) > MAX_ORIGINS:
        raise ValueError("Trop d'origines dans le lot de session.")

    cookies: list[dict[str, Any]] = []
    for item in cookies_in:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        domain = str(item.get("domain") or "").strip()
        if not name or not domain:
            continue
        cookie: dict[str, Any] = {
            "name": name,
            "value": str(item.get("value") or ""),
            "domain": domain,
            "path": str(item.get("path") or "/"),
            "httpOnly": bool(item.get("httpOnly", False)),
            "secure": bool(item.get("secure", True)),
        }
        expires = item.get("expires")
        if isinstance(expires, (int, float)) and expires > 0:
            cookie["expires"] = float(expires)
        same_site = item.get("sameSite")
        if same_site in ("Strict", "Lax", "None"):
            cookie["sameSite"] = same_site
        cookies.append(cookie)

    origins: list[dict[str, Any]] = []
    for origin_item in origins_in:
        if not isinstance(origin_item, dict):
            continue
        origin = str(origin_item.get("origin") or "").strip()
        if not origin.startswith("https://"):
            continue
        ls_in = origin_item.get("localStorage") or []
        ss_in = origin_item.get("sessionStorage") or []
        ls: list[dict[str, str]] = []
        ss: list[dict[str, str]] = []
        if isinstance(ls_in, list):
            for entry in ls_in[:MAX_STORAGE_ITEMS]:
                if isinstance(entry, dict) and entry.get("name") is not None:
                    ls.append({"name": str(entry["name"]), "value": str(entry.get("value") or "")})
        if isinstance(ss_in, list):
            for entry in ss_in[:MAX_STORAGE_ITEMS]:
                if isinstance(entry, dict) and entry.get("name") is not None:
                    ss.append({"name": str(entry["name"]), "value": str(entry.get("value") or "")})
        origins.append({"origin": origin, "localStorage": ls, "sessionStorage": ss})

    if not cookies and not origins:
        raise ValueError("Le lot de session ne contient ni cookies ni stockage web exploitables.")

    result: dict[str, Any] = {
        "version": 1,
        "syncedAt": time.time(),
        "source": str(bundle.get("source") or "windows"),
        "cookies": cookies,
        "origins": origins,
    }
    if isinstance(bundle.get("userAgent"), str) and bundle["userAgent"].strip():
        result["userAgent"] = bundle["userAgent"].strip()[:400]
    return result


@dataclass
class PendingCode:
    code: str
    created_at: float
    expires_at: float
    consumed: bool = False


class PairingManager:
    """Gestion des codes de liaison à usage unique et persistance de la session importée."""

    def __init__(
        self,
        state_dir: Path,
        on_session: Optional[Callable[[dict[str, Any]], dict[str, Any] | None]] = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.state_dir = Path(state_dir)
        self.session_path = self.state_dir / "session-bundle.json"
        self.on_session = on_session
        self._clock = clock
        self._lock = threading.Lock()
        self._pending: Optional[PendingCode] = None
        self._last_sync: Optional[dict[str, Any]] = None
        self._load_existing_meta()

    def _load_existing_meta(self) -> None:
        if not self.session_path.exists():
            return
        try:
            data = json.loads(self.session_path.read_text(encoding="utf-8"))
            self._last_sync = {
                "syncedAt": data.get("syncedAt"),
                "source": data.get("source"),
                "cookies": len(data.get("cookies") or []),
                "origins": len(data.get("origins") or []),
            }
        except Exception:
            self._last_sync = None

    def create_code(self, ttl_seconds: int = DEFAULT_TTL_SECONDS) -> dict[str, Any]:
        ttl = max(30, min(3600, int(ttl_seconds)))
        now = self._clock()
        raw = _random_code(8)
        with self._lock:
            self._pending = PendingCode(code=raw, created_at=now, expires_at=now + ttl)
        return {
            "code": format_code(raw),
            "expiresAt": now + ttl,
            "ttlSeconds": ttl,
        }

    def status(self) -> dict[str, Any]:
        now = self._clock()
        with self._lock:
            pending = self._pending
            pending_active = bool(pending and not pending.consumed and now < pending.expires_at)
            expires_in = int(max(0, pending.expires_at - now)) if pending_active and pending else 0
            last_sync = dict(self._last_sync) if self._last_sync else None
        return {
            "paired": last_sync is not None,
            "pendingCode": pending_active,
            "pendingExpiresIn": expires_in,
            "lastSync": last_sync,
        }

    def load_session(self) -> Optional[dict[str, Any]]:
        if not self.session_path.exists():
            return None
        try:
            return json.loads(self.session_path.read_text(encoding="utf-8"))
        except Exception:
            return None

    def _save_session(self, bundle: dict[str, Any]) -> None:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.state_dir, 0o700)
        except OSError:
            pass
        tmp = self.session_path.with_suffix(".json.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(bundle, fh, ensure_ascii=False)
        os.replace(tmp, self.session_path)
        try:
            os.chmod(self.session_path, 0o600)
        except OSError:
            pass

    def claim(self, code: str, session_bundle: dict[str, Any]) -> dict[str, Any]:
        provided = normalize_code(code)
        now = self._clock()
        with self._lock:
            pending = self._pending
            if not pending or pending.consumed:
                raise PermissionError("Aucun code de liaison actif.")
            if now >= pending.expires_at:
                self._pending = None
                raise PermissionError("Code de liaison expiré.")
            if not hmac.compare_digest(provided, pending.code):
                raise PermissionError("Code de liaison invalide.")
            validated = validate_session_bundle(session_bundle)
            pending.consumed = True
            self._save_session(validated)
            self._last_sync = {
                "syncedAt": validated["syncedAt"],
                "source": validated["source"],
                "cookies": len(validated["cookies"]),
                "origins": len(validated["origins"]),
            }

        apply_result: dict[str, Any] = {}
        if self.on_session is not None:
            res = self.on_session(validated)
            if isinstance(res, dict):
                apply_result = res

        return {
            "ok": True,
            "cookies": len(validated["cookies"]),
            "origins": len(validated["origins"]),
            "applied": apply_result,
        }
