"""Outlook intégré (voie B) : le relevé de la fenêtre Outlook web ne garde que la structure."""
from __future__ import annotations

from outlook_capture import clean_capture


def payload(**over):
    e = {"method": "post", "host": "outlook.office.com", "path": "/owa/service.svc", "action": "FindItem", "status": 200,
         "type": "application/json", "count": 4, "auth": ["authorization", "x-owa-canary"], "hasQuery": True}
    e.update(over)
    return {"kind": "capture", "summary": {"page": "outlook.office.com/mail", "signed_in": True, "endpoints": [e],
                                           "sockets": [{"host": "outlook.office.com", "path": "/owa/{id}", "count": 1}]}}


def test_capture_keeps_structure_only():
    got = clean_capture(payload())
    assert got["signed_in"] is True and got["page"] == "outlook.office.com/mail"
    assert got["endpoints"] == [{"method": "POST", "host": "outlook.office.com", "path": "/owa/service.svc", "action": "FindItem",
                                 "status": 200, "type": "application/json", "count": 4,
                                 "auth": ["authorization", "x-owa-canary"], "has_query": True}]
    assert got["sockets"] == [{"host": "outlook.office.com", "path": "/owa/{id}", "count": 1}]


def test_capture_drops_anything_that_could_carry_a_value():
    bad = [
        payload(path="/owa/service.svc?action=FindItem&token=SECRET"),
        payload(host="evil.test/x?y=1"),
        payload(method="TRACE"),
    ]
    for p in bad:
        assert clean_capture(p)["endpoints"] == []
    got = clean_capture(payload(action="Bearer eyJ0eXAi.SECRET", auth=["Bearer xyz", "authorization"], secret="x"))["endpoints"][0]
    assert got["action"] == "" and got["auth"] == ["authorization"] and "secret" not in got
    assert "SECRET" not in str(clean_capture(payload(type="text/html; token=SECRET")))
    assert clean_capture("n'importe quoi")["endpoints"] == []


def test_api_and_mcp_return_the_last_capture(make_client):
    from tests.test_mcp import _enable, _tool
    client, _w, _d = make_client()
    assert client.get("/api/outlook-web/capture").json()["endpoints"] == []
    assert client.post("/api/outlook-web/capture", json=payload()).json() == {"ok": True}
    assert client.get("/api/outlook-web/capture").json()["endpoints"][0]["action"] == "FindItem"
    token = _enable(client)
    err, out = _tool(client, token, "diagnose_outlook")
    assert not err and out["endpoints"][0]["path"] == "/owa/service.svc"


def test_mcp_asks_the_ui_to_open_then_close_outlook_web_once(make_client):
    from tests.test_mcp import _enable, _tool
    client, _w, _d = make_client()
    assert client.get("/api/outlook-web/wanted").json()["request"] is None
    token = _enable(client)
    err, out = _tool(client, token, "open_outlook_web")
    assert not err and out["requested"] == "open"
    assert client.get("/api/outlook-web/wanted").json()["request"] == {"open": True, "visible": False}
    assert client.get("/api/outlook-web/wanted").json()["request"] is None
    _tool(client, token, "close_outlook_web")
    assert client.get("/api/outlook-web/wanted").json()["request"] == {"open": False, "visible": False}
