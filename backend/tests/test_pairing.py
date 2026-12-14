from __future__ import annotations

import os
import stat
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pairing


def _sample_bundle():
    return {
        "source": "windows-edge",
        "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "cookies": [
            {
                "name": "ESTSAUTHPERSISTENT",
                "value": "dummy-cookie-value",
                "domain": ".login.microsoftonline.com",
                "path": "/",
                "httpOnly": True,
                "secure": True,
                "sameSite": "None",
            }
        ],
        "origins": [
            {
                "origin": "https://teams.cloud.microsoft",
                "localStorage": [{"name": "msal.key", "value": "val"}],
                "sessionStorage": [],
            }
        ],
    }


def test_pairing_code_claim_and_single_use(tmp_path: Path):
    now = [1000.0]
    applied = []
    mgr = pairing.PairingManager(
        tmp_path,
        on_session=lambda b: (applied.append(len(b["cookies"])), {"reloaded": True})[1],
        clock=lambda: now[0],
    )

    assert mgr.status()["paired"] is False
    created = mgr.create_code(ttl_seconds=300)
    assert "-" in created["code"]
    assert mgr.status()["pendingCode"] is True

    with pytest.raises(PermissionError):
        mgr.claim("WRONG-CODE", _sample_bundle())

    res = mgr.claim(created["code"].lower().replace("-", " "), _sample_bundle())
    assert res["ok"] is True
    assert res["cookies"] == 1
    assert res["origins"] == 1
    assert res["applied"] == {"reloaded": True}
    assert applied == [1]

    # Single use: reusing the same code must fail.
    with pytest.raises(PermissionError):
        mgr.claim(created["code"], _sample_bundle())

    # File permissions must be owner-only on POSIX.
    if os.name == "posix":
        mode = stat.S_IMODE(mgr.session_path.stat().st_mode)
        assert mode == 0o600

    assert mgr.status()["paired"] is True
    loaded = mgr.load_session()
    assert loaded is not None
    assert loaded["cookies"][0]["name"] == "ESTSAUTHPERSISTENT"


def test_pairing_code_expires(tmp_path: Path):
    now = [2000.0]
    mgr = pairing.PairingManager(tmp_path, clock=lambda: now[0])
    created = mgr.create_code(ttl_seconds=60)
    now[0] += 61
    assert mgr.status()["pendingCode"] is False
    with pytest.raises(PermissionError):
        mgr.claim(created["code"], _sample_bundle())


def test_validate_session_rejects_empty_bundle(tmp_path: Path):
    mgr = pairing.PairingManager(tmp_path)
    created = mgr.create_code()
    with pytest.raises(ValueError):
        mgr.claim(created["code"], {"cookies": [], "origins": []})


def test_settings_preserve_remote_servers_and_view():
    import settings as settingsmod

    base = {
        "mcp": {
            "enabled": True,
            "token": "tok",
            "custom_future_key": "keep-me",
            "remote_servers": [
                {
                    "id": "srv-1",
                    "name": "LS002279",
                    "url": "http://127.0.0.1:8732",
                    "transport": "tunnel",
                    "last_synced_at": 1700000000.0,
                    "last_status": "online",
                    "teams_authenticated": True,
                    "outlook_authenticated": True,
                }
            ],
        },
        "ui": {"mcp_servers_view": "list", "unknown_ui_key": 42},
    }
    loaded = settingsmod.from_config(base)
    assert len(loaded.mcp.remote_servers) == 1
    assert loaded.mcp.remote_servers[0].name == "LS002279"
    assert loaded.ui.mcp_servers_view == "list"

    out_cfg, merged = settingsmod.apply(base, settingsmod.SettingsPatch.model_validate({"mcp": {"lan": True}}))
    assert out_cfg["mcp"]["custom_future_key"] == "keep-me"
    assert out_cfg["ui"]["unknown_ui_key"] == 42
    assert len(merged.mcp.remote_servers) == 1
    assert merged.ui.mcp_servers_view == "list"
