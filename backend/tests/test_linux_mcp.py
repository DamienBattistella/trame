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


def test_linux_mcp_list_conversations_loads_watchlist_on_demand(fresh_home: Path):
    import json
    import config as cfgmod
    import run_linux_mcp
    from models import Surface, WatchEntity

    shutil.rmtree(fresh_home / "linux-mcp", ignore_errors=True)
    app = run_linux_mcp.build_linux_app(start_browser=False)
    sample = [
        WatchEntity(
            thread_id="title-19:abc@thread.v2",
            display_name="Foundation",
            surface=Surface.group,
            watch=True,
            mode="draft",
        )
    ]
    app.state.watcher.driver._inner.list_conversations = lambda deep=False: sample
    app.state.watcher.driver._service_entities = lambda page, n: []
    app.state.watcher.driver._with_muted = lambda items: items

    with TestClient(app) as client:
        token = cfgmod.load()["mcp"]["token"]
        r = client.post(
            "/mcp",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json, text/event-stream",
            },
            json={
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": "list_conversations", "arguments": {"limit": 10}},
            },
        )
        assert r.status_code == 200
        payload = json.loads(r.json()["result"]["content"][0]["text"])
        assert len(payload) == 1
        assert payload[0]["thread_id"] == "title-19:abc@thread.v2"
        assert payload[0]["name"] == "Foundation"


def test_linux_headless_refresh_page_status_notifies_teams_ready(tmp_path: Path):
    import asyncio
    from types import SimpleNamespace
    from linux_headless import LinuxHeadlessBridge

    ready_calls: list[bool] = []

    class FakeWatcher:
        def __init__(self) -> None:
            self.state = SimpleNamespace(selftest_ok=False, watchlist=[])
            self.driver = SimpleNamespace(list_conversations=lambda: [])

        def teams_ready(self, ready: bool) -> None:
            self.state.selftest_ok = ready
            ready_calls.append(ready)

        def _read_conversations(self, read) -> None:
            read()

    watcher = FakeWatcher()
    bridge = LinuxHeadlessBridge(watcher=watcher, profile_dir=tmp_path / "profile", repo_root=tmp_path)
    bridge._teams_page = SimpleNamespace(url="https://teams.cloud.microsoft/")
    bridge._outlook_page = SimpleNamespace(url="https://outlook.cloud.microsoft/mail/")

    async def run() -> None:
        await bridge._refresh_page_status()
        await asyncio.sleep(0.05)

    asyncio.run(run())
    assert ready_calls == [True]
    assert bridge.status()["teamsAuthenticated"] is True


def _crashing_bridge(tmp_path: Path, monkeypatch):
    from types import SimpleNamespace
    import linux_headless

    monkeypatch.setattr(linux_headless, "REVIVE_FIRST_S", 0.01)
    ready_calls: list[bool] = []

    class FakeWatcher:
        def __init__(self) -> None:
            self.state = SimpleNamespace(selftest_ok=True, watchlist=["x"])
            self.driver = SimpleNamespace(list_conversations=lambda: [])

        def teams_ready(self, ready: bool) -> None:
            if ready != self.state.selftest_ok:
                self.state.selftest_ok = ready
                ready_calls.append(ready)

    class FakePage:
        def __init__(self, url: str = "", fails: bool = False) -> None:
            self.url, self.fails, self.closed, self.handlers = url, fails, False, {}

        def on(self, event, handler) -> None:
            self.handlers[event] = handler

        async def expose_function(self, *_a) -> None: ...

        async def add_init_script(self, *_a) -> None: ...

        async def goto(self, url, **_k) -> None:
            if self.fails:
                raise RuntimeError("net::ERR_FAILED")
            self.url = url

        async def close(self) -> None:
            self.closed = True

    bridge = linux_headless.LinuxHeadlessBridge(watcher=FakeWatcher(), profile_dir=tmp_path / "p", repo_root=tmp_path)
    bridge._bridge_scripts = {"teams": ("", "fp"), "outlook": ("",)}
    bridge._teams_page = FakePage("https://teams.cloud.microsoft/")
    bridge._outlook_page = FakePage("https://outlook.cloud.microsoft/mail/")
    return bridge, FakePage, ready_calls


def test_linux_headless_replaces_a_crashed_teams_page(tmp_path: Path, monkeypatch):
    import asyncio
    from types import SimpleNamespace

    bridge, FakePage, ready_calls = _crashing_bridge(tmp_path, monkeypatch)
    dead = bridge._teams_page
    broken, fresh = FakePage(fails=True), FakePage()
    pages = [broken, fresh]

    async def new_page():
        return pages.pop(0)

    async def run() -> None:
        bridge._context = SimpleNamespace(new_page=new_page)
        await bridge._wire("teams", dead)
        dead.handlers["crash"](dead)
        # Une seule relance, même si l'évènement et une commande signalent le même plantage.
        bridge._page_crashed("teams", dead)
        assert bridge.status()["teamsCrashed"] is True
        # L'adresse de la page morte ne la fait pas passer pour connectée.
        await bridge._refresh_page_status()
        assert bridge.status()["teamsAuthenticated"] is False
        assert bridge.status()["outlookAuthenticated"] is True
        await asyncio.gather(*bridge._revivals)
        await asyncio.sleep(0.05)

    asyncio.run(run())
    assert bridge._teams_page is fresh
    assert dead.closed and broken.closed and not fresh.closed
    assert ready_calls == [False, True]
    status = bridge.status()
    assert status["teamsCrashed"] is False and status["teamsAuthenticated"] is True
    assert status["crashes"] == 1 and status["lastError"] is None


def test_linux_headless_command_on_a_dead_page_triggers_the_revival(tmp_path: Path, monkeypatch):
    import asyncio
    from types import SimpleNamespace

    bridge, FakePage, _ = _crashing_bridge(tmp_path, monkeypatch)
    fresh, delivered = FakePage(), []

    async def new_page():
        return fresh

    async def dead_evaluate(*_a) -> None:
        raise RuntimeError("Page.evaluate: Target crashed ")

    bridge._teams_page.evaluate = dead_evaluate
    commands = [[{"id": 7}]]
    bridge.watcher.driver = SimpleNamespace(
        next_commands=lambda *_a: commands.pop() if commands else [],
        deliver=lambda *a: delivered.append(a))

    async def run() -> None:
        bridge._context = SimpleNamespace(new_page=new_page)
        bridge._stop_event = asyncio.Event()
        pump = asyncio.create_task(bridge._pump_teams())
        for _ in range(100):
            await asyncio.sleep(0.02)
            if bridge._teams_page is fresh:
                break
        bridge._stop_event.set()
        await pump

    asyncio.run(run())
    assert delivered == [(7, False, None, "Page.evaluate: Target crashed ")]
    assert bridge._teams_page is fresh


def test_linux_mcp_runs_the_outbox(fresh_home: Path, monkeypatch):
    """Sans la boucle de la file, send_message répondait « queued » et rien ne partait jamais."""
    import linux_headless
    import run_linux_mcp
    from watcher import Watcher

    calls: list[str] = []
    monkeypatch.setattr(linux_headless.LinuxHeadlessBridge, "start", lambda self: calls.append("browser"))
    monkeypatch.setattr(Watcher, "start_outbox", lambda self: calls.append("outbox"))
    with TestClient(run_linux_mcp.build_linux_app(start_browser=True)):
        pass
    assert calls == ["browser", "outbox"]
