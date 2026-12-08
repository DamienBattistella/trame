from __future__ import annotations

import json
from time import monotonic, sleep
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen

from fastapi.testclient import TestClient

from app import create_app
from conftest import FakeBrain
from drivers.mock import MockTeamsDriver
from google_calendar import CLIENT_FILE_MAX_BYTES, EVENTS_URL, TOKEN_URL, GoogleCalendar
from test_google_calendar import CLIENT_ID, Vault


def _rpc(method, params=None):
    return {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}


def _call(name, **args):
    return _rpc("tools/call", {"name": name, "arguments": args})


def _enable(client):
    options = client.put("/api/settings", json={"mcp": {"enabled": True, "lan": True}}).json()["settings"]["mcp"]
    return {"Authorization": f"Bearer {options['token']}"}


def _google_revision(socket):
    while (frame := socket.receive_json()).get("kind") != "google_calendar":
        pass
    return frame["revision"]


def test_agent_configures_connects_syncs_and_disconnects_google_calendar(tmp_path, monkeypatch):
    vault = Vault()
    google = GoogleCalendar(vault=vault)
    app = create_app(driver=MockTeamsDriver(interval=9999), brain=FakeBrain(), google_calendar=google)
    requests = []

    def google_json(url, *, data=None, token=""):
        if url == TOKEN_URL:
            assert data["client_secret"] == "file-secret" and data["code"] == "test-code"
            return {"access_token": "test-access", "refresh_token": "test-refresh", "expires_in": 3600}
        assert url.startswith(EVENTS_URL) and token == "test-access"
        requests.append(url)
        return {"items": [
            {"id": "cancelled", "status": "cancelled"},
            {"id": "event", "summary": "Congés", "start": {"date": "2026-12-07"}, "end": {"date": "2026-12-09"}},
        ]}

    monkeypatch.setattr("google_calendar._google_json", google_json)
    config = tmp_path / "oauth.json"
    range_args = {"start": "2026-12-07", "end": "2026-12-09"}
    with TestClient(app) as client:
        auth = _enable(client)

        def result(name, **args):
            payload = client.post("/mcp", headers=auth, json=_call(name, **args)).json()["result"]
            serialized = json.dumps(payload)
            assert all(secret not in serialized for secret in ("file-secret", "test-access", "test-refresh"))
            return payload

        def tool(name, **args):
            payload = result(name, **args)
            assert not payload["isError"], payload
            return payload["structuredContent"]

        assert tool("get_google_calendar_status")["state"] == "unconfigured"
        assert result("sync_google_calendar", **range_args)["isError"]
        config.write_bytes(b" " * (CLIENT_FILE_MAX_BYTES + 1))
        assert result("configure_google_calendar", client_file=str(config))["isError"]
        config.write_text(json.dumps({"installed": {"client_id": CLIENT_ID, "client_secret": "invalid file-secret"}}))
        assert result("configure_google_calendar", client_file=str(config))["isError"]
        config.write_text(json.dumps({"installed": {"client_id": CLIENT_ID, "client_secret": "file-secret"}}))
        assert result("configure_google_calendar", client_file=config.name)["isError"]
        assert tool("configure_google_calendar", client_file=str(config))["state"] == "disconnected"
        assert client.get("/api/calendar/google/status").json()["state"] == "disconnected"

        starting = tool("connect_google_calendar")
        assert starting["state"] == "connecting"
        assert tool("connect_google_calendar") == starting
        assert tool("get_google_calendar_status") == {"state": "connecting"}
        remote = TestClient(app, client=("192.168.1.20", 50000))
        remote_status = remote.post("/mcp", headers=auth, json=_call("get_google_calendar_status")).json()["result"]
        assert remote_status["structuredContent"] == {"state": "connecting"}
        parameters = parse_qs(urlsplit(starting["url"]).query)
        query = urlencode({"state": parameters["state"][0], "code": "test-code"})
        with urlopen(f"{parameters['redirect_uri'][0]}?{query}", timeout=3) as callback:
            assert callback.status == 200
        deadline = monotonic() + 3
        while google.status()["state"] == "connecting" and monotonic() < deadline:
            sleep(0.01)
        assert tool("get_google_calendar_status")["state"] == "connected"
        assert GoogleCalendar(vault=vault).status()["state"] == "connected"
        assert result("configure_google_calendar", client_file=str(config))["isError"]
        for invalid in (
            {"start": "2026-12-7"}, {"start": True}, {"start": "0001-01-01"},
            {"start": "2026-12-08", "end": "2026-12-07"}, {"start": "2026-01-01", "end": "2026-02-12"},
            {"limit": False}, {"offset": -1},
        ):
            assert result("sync_google_calendar", **invalid)["isError"]
        assert not requests

        with client.websocket_connect("/ws") as socket:
            initial = _google_revision(socket)
            assert initial == google.revision
            page = tool("sync_google_calendar", **range_args, limit=1)
            assert _google_revision(socket) == initial + 1
        assert page["source"] == "google" and page["next_offset"] == 1
        last = tool("sync_google_calendar", **range_args, limit=1, offset=page["next_offset"])
        assert last["next_offset"] is None
        rest = client.get("/api/calendar/google", params=range_args).json()["events"]
        assert google.revision == initial + 1  # Les lectures suivantes ne redéclenchent pas l'actualisation.
        assert page["events"] + last["events"] == rest
        assert [event["date"] for event in rest] == ["2026-12-07", "2026-12-08"]
        assert tool("disconnect_google_calendar")["state"] == "disconnected"
        assert GoogleCalendar(vault=vault).status()["state"] == "disconnected"
        assert client.get("/api/calendar/google", params=range_args).status_code == 409


def test_lan_cannot_configure_connect_or_disconnect_google_calendar(make_client):
    client, _, _ = make_client()
    auth = _enable(client)
    remote = TestClient(client.app, client=("192.168.1.20", 50000))
    local_names = {tool["name"] for tool in client.post("/mcp", headers=auth, json=_rpc("tools/list")).json()["result"]["tools"]}
    restricted = {"configure_google_calendar", "connect_google_calendar", "disconnect_google_calendar"}
    assert restricted <= local_names
    names = {tool["name"] for tool in remote.post("/mcp", headers=auth, json=_rpc("tools/list")).json()["result"]["tools"]}
    assert not names & restricted
    assert {"get_google_calendar_status", "sync_google_calendar"} <= names
    batch = [_call(name) for name in sorted(restricted)]
    for reply in remote.post("/mcp", headers=auth, json=batch).json():
        assert reply["result"]["isError"]
        assert "depuis le poste Trame" in reply["result"]["content"][0]["text"]
    call = _call("connect_google_calendar")
    call["params"]["_meta"] = {"progressToken": 1}
    stream = remote.post("/mcp", headers={**auth, "Accept": "text/event-stream"}, json=call)
    assert stream.headers["content-type"].startswith("text/event-stream")
    event = next(json.loads(line.removeprefix("data: ")) for line in stream.text.splitlines() if line.startswith("data: "))
    assert event["result"]["isError"] and "depuis le poste Trame" in event["result"]["content"][0]["text"]
