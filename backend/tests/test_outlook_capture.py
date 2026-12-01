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


def test_capture_keeps_a_masked_segment_and_still_drops_a_raw_one():
    assert clean_capture(payload(path="/v1.0/{x}"))["endpoints"][0]["path"] == "/v1.0/{x}"
    assert clean_capture(payload(path="/v1.0/$batch"))["endpoints"] == []
    assert clean_capture(payload(path="/api/v2.0/Users('a')/messages"))["endpoints"] == []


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


def test_capture_says_when_calls_may_be_made_outside_the_main_thread():
    p = payload()
    p["summary"].update({"workers": 2, "service_worker": True})
    got = clean_capture(p)
    assert got["workers"] == 2 and got["service_worker"] is True
    p["summary"].update({"workers": "beaucoup", "service_worker": "oui"})
    got = clean_capture(p)
    assert got["workers"] == 0 and got["service_worker"] is False


def test_the_ui_reports_what_it_did_with_an_open_request(make_client):
    client, _w, _d = make_client()
    assert client.get("/api/outlook-web/capture").json()["window"] is None
    assert client.post("/api/outlook-web/applied", json={"open": True, "error": "fenêtre\n refusée " + "x" * 400}).json() == {"ok": True}
    window = client.get("/api/outlook-web/capture").json()["window"]
    assert window["open"] is True and window["error"].startswith("fenêtre refusée") and len(window["error"]) <= 200


def test_native_capture_is_kept_apart_and_cleaned(make_client):
    from outlook_capture import clean_net
    rows = [{"method": "POST", "host": "outlook.cloud.microsoft", "path": "/owa/service.svc", "action": "FindConversation",
             "source": "document", "count": 7},
            {"method": "POST", "host": "outlook.cloud.microsoft", "path": "/owa/service.svc?token=SECRET", "action": "x", "count": 1},
            {"method": "GET", "host": "outlook.cloud.microsoft", "path": "/ows/api/{id}", "action": "Bearer SECRET",
             "source": "ailleurs", "count": 2, "secret": "SECRET"},
            "pas une ligne"]
    got = clean_net({"kind": "net", "endpoints": rows})
    assert got == [{"method": "POST", "host": "outlook.cloud.microsoft", "path": "/owa/service.svc", "action": "FindConversation",
                    "source": "document", "count": 7},
                   {"method": "GET", "host": "outlook.cloud.microsoft", "path": "/ows/api/{id}", "action": "",
                    "source": "document", "count": 2}]
    assert "SECRET" not in str(got)
    client, _w, _d = make_client()
    client.post("/api/outlook-web/capture", json=payload())
    client.post("/api/outlook-web/capture", json={"kind": "net", "endpoints": rows})
    out = client.get("/api/outlook-web/capture").json()
    assert out["endpoints"][0]["action"] == "FindItem" and out["native"][0]["action"] == "FindConversation"


def test_probe_keeps_label_and_status_only():
    from outlook_capture import clean_probe
    got = clean_probe([{"label": "rest/inbox", "status": 200, "signed": True, "body": "SECRET"},
                       {"label": "bad label!", "status": 200},
                       {"label": "rest/messages", "status": 403, "signed": False},
                       {"label": "rest/x", "status": "beaucoup"},
                       "pas un résultat"])
    assert got == [{"label": "rest/inbox", "status": 200, "signed": True},
                   {"label": "rest/messages", "status": 403, "signed": False}]
    assert "SECRET" not in str(got)


def test_mcp_asks_for_a_probe_and_reports_only_statuses(make_client):
    from tests.test_mcp import _enable, _tool
    client, w, _d = make_client()
    token = _enable(client)
    err, out = _tool(client, token, "probe_outlook")
    assert not err and out["requested"] == "probe"
    assert client.get("/api/outlook-web/wanted").json()["request"] == {"probe": True}
    client.post("/api/outlook-web/capture", json={"kind": "probe", "results": [{"label": "rest/inbox", "status": 200, "signed": True, "x": "SECRET"}]})
    probe = client.get("/api/outlook-web/capture").json()["probe"]
    assert probe == [{"label": "rest/inbox", "status": 200, "signed": True}] and "SECRET" not in str(probe)
