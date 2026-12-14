"""MCP server opened to the local network: other machines reach /mcp only."""
from __future__ import annotations
import json

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import lan

INIT = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}


def _from(app, ip: str) -> TestClient:
    """The same engine, called from another address."""
    return TestClient(app, client=(ip, 50000))


def _open(client, lan_on: bool = True) -> str:
    return client.put("/api/settings", json={"mcp": {"enabled": True, "lan": lan_on}}).json()["settings"]["mcp"]["token"]


def test_lan_is_off_by_default_and_keeps_saved_mcp_options(make_client, fresh_home):
    """Le nouveau réglage s'ajoute sans rien réécrire de ce qui est déjà enregistré."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["mcp"] = {"enabled": True, "token": "jeton-deja-la", "allow_send": True, "future_option": 1}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _w, _d = make_client()
    assert client.get("/api/settings").json()["settings"]["mcp"]["lan"] is False
    assert client.put("/api/settings", json={"mcp": {"lan": True}}).json()["settings"]["mcp"]["lan"] is True
    saved = json.loads(path.read_text(encoding="utf-8"))["mcp"]
    assert saved == {"enabled": True, "token": "jeton-deja-la", "allow_send": True, "future_option": 1, "lan": True, "remote_servers": []}
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["mcp"]["lan"] is True


def test_another_machine_is_refused_until_lan_is_on(make_client):
    client, _w, _d = make_client()
    token = _open(client, lan_on=False)
    remote = _from(client.app, "192.168.1.20")
    auth = {"Authorization": f"Bearer {token}"}
    assert remote.post("/mcp", json=INIT, headers=auth).status_code == 403
    client.put("/api/settings", json={"mcp": {"lan": True}})
    r = remote.post("/mcp", json=INIT, headers=auth)
    assert r.status_code == 200 and r.json()["result"]["tools"]
    # Switched off: refused at once, without waiting for the engine to restart.
    client.put("/api/settings", json={"mcp": {"lan": False}})
    assert remote.post("/mcp", json=INIT, headers=auth).status_code == 403
    client.put("/api/settings", json={"mcp": {"lan": True, "enabled": False}})
    assert remote.post("/mcp", json=INIT, headers=auth).status_code == 403


def test_another_machine_still_needs_the_token(make_client):
    client, _w, _d = make_client()
    _open(client)
    remote = _from(client.app, "192.168.1.20")
    assert remote.post("/mcp", json=INIT).status_code == 401
    assert remote.post("/mcp", json=INIT, headers={"Authorization": "Bearer mauvais"}).status_code == 401


def test_another_machine_reaches_nothing_but_mcp(make_client):
    client, watcher, _d = make_client()
    token = _open(client)
    remote = _from(client.app, "192.168.1.20")
    auth = {"Authorization": f"Bearer {token}"}
    assert remote.get("/api/state", headers=auth).status_code == 403
    assert remote.get("/api/settings", headers=auth).status_code == 403
    assert remote.get("/api/mcp/network", headers=auth).status_code == 403
    assert remote.post("/api/pause", json={"paused": True}, headers=auth).status_code == 403
    assert watcher.state.paused is False
    assert remote.put("/api/settings", json={"mcp": {"allow_send": True}}, headers=auth).status_code == 403
    # Pretending to be the UI (loopback Host, Tauri origin) does not help: the address decides.
    assert remote.get("/api/state", headers={"Host": "127.0.0.1:8731", "Origin": "tauri://localhost"}).status_code == 403
    with pytest.raises(WebSocketDisconnect):
        with remote.websocket_connect("/ws") as ws:
            ws.receive_text()


def test_web_pages_and_public_addresses_are_refused(make_client):
    client, _w, _d = make_client()
    token = _open(client)
    auth = {"Authorization": f"Bearer {token}"}
    remote = _from(client.app, "192.168.1.20")
    # A browser always sends Origin on a cross-site POST: an MCP client never does.
    assert remote.post("/mcp", json=INIT, headers={**auth, "Origin": "https://evil.example"}).status_code == 403
    assert remote.post("/mcp", json=INIT, headers={**auth, "Origin": "tauri://localhost"}).status_code == 403
    for ip in ("8.8.8.8", "203.0.113.7", "2001:4860:4860::8888"):
        assert _from(client.app, ip).post("/mcp", json=INIT, headers=auth).status_code == 403, ip
    for ip in ("10.0.0.5", "172.20.1.1", "100.101.102.103", "::ffff:192.168.1.20", "fd7a:115c:a1e0::1"):
        assert _from(client.app, ip).post("/mcp", json=INIT, headers=auth).status_code == 200, ip


def test_this_machine_keeps_everything_when_lan_is_on(make_client):
    client, _w, _d = make_client()
    token = _open(client)
    assert client.get("/api/state").status_code == 200
    assert client.post("/mcp", json=INIT, headers={"Authorization": f"Bearer {token}"}).status_code == 200
    local = _from(client.app, "127.0.0.1")
    assert local.get("/api/state", headers={"Host": "127.0.0.1:8731"}).status_code == 200
    assert local.get("/api/state", headers={"Host": "attacker.example:8731"}).status_code == 403
    assert local.post("/api/catchup", headers={"Host": "127.0.0.1:8731", "Origin": "https://evil.example"}).status_code == 403


def test_network_endpoint_says_what_the_engine_listens_on(make_client, monkeypatch):
    client, _w, _d = make_client()
    monkeypatch.setattr(lan, "addresses", lambda: ["192.168.1.10"])
    assert client.get("/api/mcp/network").json() == {"ok": True, "listening": False, "addresses": ["192.168.1.10"]}
    client.app.state.lan_listening = True
    assert client.get("/api/mcp/network").json()["listening"] is True


def test_engine_binds_every_interface_only_when_mcp_and_lan_are_on():
    assert lan.bind_host({}) == "127.0.0.1"
    assert lan.bind_host({"mcp": {"enabled": True}}) == "127.0.0.1"
    assert lan.bind_host({"mcp": {"enabled": False, "lan": True}}) == "127.0.0.1"
    assert lan.bind_host({"mcp": {"enabled": True, "lan": True}}) == "0.0.0.0"


def test_addresses_keep_private_ipv4_only(monkeypatch):
    class _Sock:
        def __init__(self, *a): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def connect(self, _addr): pass
        def getsockname(self): return ("192.168.1.10", 0)

    monkeypatch.setattr(lan.socket, "socket", _Sock)
    monkeypatch.setattr(lan.socket, "gethostbyname_ex", lambda _h: ("pc", [], ["127.0.0.1", "192.168.1.10", "100.80.1.2", "8.8.8.8"]))
    assert lan.addresses() == ["192.168.1.10", "100.80.1.2"]
