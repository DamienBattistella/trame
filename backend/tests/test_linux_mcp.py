from __future__ import annotations

import shutil
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def test_linux_mcp_pairing_and_mcp_endpoint(fresh_home: Path):
    import config as cfgmod
    import run_linux_mcp

    shutil.rmtree(fresh_home / "linux-mcp", ignore_errors=True)
    app = run_linux_mcp.build_linux_app(start_browser=False)
    with TestClient(app) as client:
        r = client.get("/health")
        assert r.status_code == 200
        assert r.json()["ok"] is True
        assert r.json()["pairing"]["paired"] is False

        # Generate pairing code
        r = client.post("/api/pairing/code", json={"ttl_seconds": 300})
        assert r.status_code == 200
        code = r.json()["code"]

        # Claim with a session bundle
        bundle = {
            "source": "windows-test",
            "cookies": [
                {
                    "name": "ESTSAUTHPERSISTENT",
                    "value": "tok",
                    "domain": ".login.microsoftonline.com",
                    "path": "/",
                    "httpOnly": True,
                    "secure": True,
                }
            ],
            "origins": [],
        }
        r = client.post("/api/pairing/claim", json={"code": code, "session": bundle})
        assert r.status_code == 200
        assert r.json()["ok"] is True
        assert r.json()["cookies"] == 1

        # Status now shows paired
        r = client.get("/api/pairing/status")
        assert r.status_code == 200
        assert r.json()["pairing"]["paired"] is True
        assert app.state.workplace.has_session() is True

        # MCP endpoint requires bearer token and responds to initialize
        token = cfgmod.load()["mcp"]["token"]
        r_unauth = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        assert r_unauth.status_code == 401

        r_ok = client.post(
            "/mcp",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json, text/event-stream",
            },
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "1.0"},
                },
            },
        )
        assert r_ok.status_code == 200
        assert "result" in r_ok.json()

    # Reloading the app picks up the persisted session-bundle.json automatically
    reloaded = run_linux_mcp.build_linux_app(start_browser=False)
    assert reloaded.state.workplace.has_session() is True


def test_remote_pair_and_check_accept_json_body(fresh_home: Path):
    import app as appmod

    with TestClient(appmod.create_app()) as client:
        r_check = client.post("/api/mcp/remotes/check", json={"url": "invalid"})
        assert r_check.status_code == 422
        assert "http://" in r_check.json()["error"]

        r_pair = client.post(
            "/api/mcp/remotes/pair",
            json={
                "name": "LS002279",
                "url": "invalid",
                "transport": "lan",
                "code": "ABCD-EFGH",
                "session": {"cookies": []},
            },
        )
        assert r_pair.status_code == 422
        assert "http://" in r_pair.json()["error"]
