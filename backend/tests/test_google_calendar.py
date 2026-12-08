from __future__ import annotations

import base64
import hashlib
import json
from datetime import date
from io import BytesIO
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen

from fastapi.testclient import TestClient
import pytest

from app import create_app
from conftest import FakeBrain
from drivers.mock import MockTeamsDriver
from google_calendar import EVENTS_URL, SCOPE, TOKEN_URL, GoogleCalendar

CLIENT_ID = "test.apps.googleusercontent.com"


class Vault:
    def __init__(self):
        self.values = {}

    def get_password(self, service, key):
        return self.values.get((service, key))

    def set_password(self, service, key, value):
        self.values[service, key] = value

    def delete_password(self, service, key):
        del self.values[service, key]


def test_google_calendar_routes_oauth_and_pagination(monkeypatch):
    vault = Vault()
    google = GoogleCalendar(vault=vault)
    queries = []
    authorization_params = {}

    def google_json(url, *, data=None, token=""):
        if url == TOKEN_URL:
            if data["grant_type"] == "refresh_token":
                assert data["refresh_token"] == "fake-refresh"
                return {"access_token": "fake-access", "expires_in": 3600}
            assert data["grant_type"] == "authorization_code" and data["code"] == "test-code"
            assert data["client_id"] == CLIENT_ID
            assert data["redirect_uri"] == authorization_params["redirect_uri"][0]
            challenge = base64.urlsafe_b64encode(hashlib.sha256(data["code_verifier"].encode()).digest()).decode().rstrip("=")
            assert challenge == authorization_params["code_challenge"][0]
            return {"access_token": "fake-access", "refresh_token": "fake-refresh", "expires_in": 3600}
        parsed = urlsplit(url)
        assert url.startswith(EVENTS_URL) and token == "fake-access"
        query = parse_qs(parsed.query)
        queries.append(query)
        if query.get("pageToken") == ["page-2"]:
            return {"items": [{"id": "cancelled", "status": "cancelled"}]}
        return {"items": [{"id": "multiday", "summary": "Congés", "recurringEventId": "series",
                           "start": {"date": "2026-12-07"}, "end": {"date": "2026-12-09"}}],
                "nextPageToken": "page-2"}

    monkeypatch.setattr("google_calendar._google_json", google_json)
    app = create_app(driver=MockTeamsDriver(interval=9999), brain=FakeBrain(), google_calendar=google)
    with TestClient(app) as client:
        assert client.get("/api/calendar/google/status").json()["state"] == "unconfigured"
        assert client.get("/api/calendar/google?start=2026-12-07&end=2026-12-09").status_code == 409
        data = {"client_id": CLIENT_ID, "client_secret": "fake-client-secret"}
        configured = client.put("/api/calendar/google/client", json=data)
        assert configured.json() == {"ok": True, "state": "disconnected", "error": None}
        result = client.post("/api/calendar/google/connect").json()
        assert result["state"] == "connecting"
        authorization_params.update(parse_qs(urlsplit(result["url"]).query))
        assert authorization_params["scope"] == [SCOPE]
        redirect = authorization_params["redirect_uri"][0]
        with pytest.raises(HTTPError, match="400"):
            urlopen(f"{redirect}?state=invalid&code=test-code", timeout=3)
        assert client.get("/api/calendar/google/status").json()["state"] == "connecting"
        query = urlencode({"state": authorization_params["state"][0], "code": "test-code"})
        with urlopen(f"{redirect}?{query}", timeout=3) as callback:
            assert callback.status == 200 and callback.headers.get("Cache-Control") == "no-store"
        deadline = monotonic() + 3
        while google.status()["state"] == "connecting" and monotonic() < deadline:
            sleep(0.01)
        assert client.get("/api/calendar/google/status").json() == {"ok": True, "state": "connected", "error": None}

        out = client.get("/api/calendar/google?start=2026-12-07&end=2026-12-09").json()["events"]
        assert [(e["id"], e["title"], e["recurring"], e["all_day"]) for e in out] == [
            ("google:multiday|2026-12-07", "Congés", True, True),
            ("google:multiday|2026-12-08", "Congés", True, True),
        ]
        assert queries[0]["singleEvents"] == ["true"] and queries[1]["pageToken"] == ["page-2"]
        assert client.get("/api/calendar/google?start=2026-12-09&end=2026-12-07").status_code == 422
        assert client.put("/api/calendar/google/client", json=data).status_code == 409

        restarted = GoogleCalendar(vault=vault)
        assert restarted.status()["state"] == "connected"
        assert len(restarted.events(date(2026, 12, 7), date(2026, 12, 9))) == 2
        assert client.delete("/api/calendar/google/connection").json() == {"ok": True}
        assert GoogleCalendar(vault=vault).status()["state"] == "disconnected"
        assert client.get("/api/calendar/google?start=2026-12-07&end=2026-12-09").status_code == 409


def test_calendar_source_setting_preserves_existing_options(make_client, fresh_home):
    path = fresh_home / "config.json"
    config = json.loads(path.read_text(encoding="utf-8"))
    config.setdefault("ui", {}).update({"calendar_view": "day", "calendar_personal": True, "future_option": 42})
    path.write_text(json.dumps(config), encoding="utf-8")
    client, _, _ = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["calendar_source"] == "outlook"
    assert client.put("/api/settings", json={"ui": {"calendar_source": "both"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["calendar_view"] == "day" and saved["calendar_personal"] and saved["future_option"] == 42
    restarted, _, _ = make_client()
    assert restarted.get("/api/settings").json()["settings"]["ui"]["calendar_source"] == "both"


def test_revoked_google_grant_requests_reconnection(monkeypatch):
    vault = Vault()
    GoogleCalendar(vault=vault).configure(CLIENT_ID, "fake-client-secret")
    vault.set_password("", f"refresh:{CLIENT_ID}", "fake-refresh")
    google = GoogleCalendar(vault=vault)

    def revoked(url, **_kwargs):
        raise HTTPError(url, 400, "Bad Request", {}, BytesIO(b'{"error":"invalid_grant"}'))

    monkeypatch.setattr("google_calendar._google_json", revoked)
    app = create_app(driver=MockTeamsDriver(interval=9999), brain=FakeBrain(), google_calendar=google)
    with TestClient(app) as client:
        result = client.get("/api/calendar/google?start=2026-12-07&end=2026-12-09")
        assert result.status_code == 409
        assert "Reconnecte" in result.json()["error"]
        assert client.get("/api/calendar/google/status").json()["state"] == "disconnected"
    assert GoogleCalendar(vault=vault).status()["state"] == "disconnected"
