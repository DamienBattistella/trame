from __future__ import annotations

import json
import os
import secrets
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

BACKEND_DIR = Path(__file__).resolve().parent
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import config as cfgmod
import lan as lanmod
import pairing as pairingmod
from brain.mock import MockBrain
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver
from google_calendar import GoogleCalendar
from mcp_server import make_router as make_mcp_router
from watcher import Watcher
from workplace import WorkplaceSession


class PairingCodeRequest(BaseModel):
    ttl_seconds: int = Field(default=600, ge=30, le=3600)


class PairingClaimRequest(BaseModel):
    code: str = Field(min_length=4, max_length=32)
    session: dict[str, Any]


def _ensure_mcp_enabled() -> str:
    """Active automatiquement le serveur MCP et génère un jeton si absent
    dans le répertoire TRAME_HOME dédié au serveur Linux."""
    cfg = cfgmod.load()
    mcp_cfg = cfg.setdefault("mcp", {})
    changed = False
    if not mcp_cfg.get("enabled"):
        mcp_cfg["enabled"] = True
        changed = True
    token = str(mcp_cfg.get("token") or "")
    if not token:
        token = secrets.token_urlsafe(32)
        mcp_cfg["token"] = token
        changed = True
    if changed:
        cfgmod.save(cfg)
    return token


class LinuxMcpGuard:
    """Garde-fou réseau du serveur Linux MCP allégé :
    - Loopback : accès complet (/mcp, /health, /api/pairing/*)
    - LAN privé (RFC 1918 / Tailscale) : uniquement /api/pairing/claim (et /mcp si TRAME_MCP_LAN=1).
    """

    def __init__(self, app: FastAPI, allow_lan_mcp: bool = False) -> None:
        self.app = app
        self.allow_lan_mcp = allow_lan_mcp

    def _allowed(self, scope: dict) -> bool:
        remote = lanmod.remote_ip(scope)
        if remote is None:
            return True
        if not lanmod.is_lan(remote):
            return False
        path = scope.get("path", "")
        if path in ("/api/pairing/claim", "/health"):
            return True
        if self.allow_lan_mcp and path == "/mcp":
            return True
        return False

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and not self._allowed(scope):
            body = json.dumps({"ok": False, "error": "Accès réservé à la machine locale."}).encode("utf-8")
            await send({
                "type": "http.response.start",
                "status": 403,
                "headers": [(b"content-type", b"application/json")],
            })
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send)


def build_linux_app(start_browser: bool = True) -> FastAPI:
    _ensure_mcp_enabled()
    cfg = cfgmod.load()
    driver = WebApiDriver(WebBridgeDriver())
    watcher = Watcher(driver=driver, brain=MockBrain())
    google = GoogleCalendar()
    state_dir = cfgmod.HOME / "linux-mcp"
    browser_bridge: Optional[Any] = None
    workplace = WorkplaceSession(session_file=state_dir / "session-bundle.json")

    def _on_session(bundle: dict[str, Any]) -> dict[str, Any]:
        workplace.set_cookies(bundle.get("cookies") or [])
        if browser_bridge is not None:
            return browser_bridge.apply_session_bundle(bundle)
        return {"reloaded": False, "reason": "browser_disabled"}

    pairing_mgr = pairingmod.PairingManager(state_dir=state_dir, on_session=_on_session)

    if start_browser:
        from linux_headless import LinuxHeadlessBridge

        browser_bridge = LinuxHeadlessBridge(
            watcher=watcher,
            profile_dir=state_dir / "chromium-profile",
            repo_root=REPO_ROOT,
            initial_session=pairing_mgr.load_session(),
        )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if browser_bridge is not None:
            browser_bridge.start()
            watcher.start_outbox()
        try:
            yield
        finally:
            if browser_bridge is not None:
                watcher.stop()
                browser_bridge.stop()

    app = FastAPI(title="Trame Linux MCP", lifespan=lifespan)
    app.state.watcher = watcher
    app.state.pairing = pairing_mgr
    app.state.browser = browser_bridge
    app.state.workplace = workplace

    mcp_router = make_mcp_router(watcher, google, workplace=workplace)
    app.include_router(mcp_router)

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {
            "ok": True,
            "mode": "linux-mcp",
            "pairing": pairing_mgr.status(),
            "browser": browser_bridge.status() if browser_bridge else {"running": False},
        }

    @app.get("/api/pairing/status")
    def pairing_status() -> dict[str, Any]:
        return {
            "ok": True,
            "pairing": pairing_mgr.status(),
            "browser": browser_bridge.status() if browser_bridge else {"running": False},
        }

    @app.post("/api/pairing/code")
    def pairing_code(body: PairingCodeRequest = PairingCodeRequest()) -> dict[str, Any]:
        created = pairing_mgr.create_code(ttl_seconds=body.ttl_seconds)
        return {"ok": True, **created}

    @app.post("/api/pairing/claim")
    def pairing_claim(body: PairingClaimRequest) -> JSONResponse:
        try:
            res = pairing_mgr.claim(body.code, body.session)
            return JSONResponse(res, status_code=200)
        except PermissionError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=422)

    allow_lan_mcp = os.environ.get("TRAME_MCP_LAN", "0") == "1"
    app.add_middleware(LinuxMcpGuard, allow_lan_mcp=allow_lan_mcp)
    return app


def main() -> None:
    import uvicorn

    port = int(os.environ.get("TRAME_PORT") or 8732)
    host = os.environ.get("TRAME_HOST") or "0.0.0.0"
    start_browser = os.environ.get("TRAME_LINUX_NO_BROWSER", "0") != "1"
    app = build_linux_app(start_browser=start_browser)
    uvicorn.run(app, host=host, port=port, reload=False, proxy_headers=False)


if __name__ == "__main__":
    main()
