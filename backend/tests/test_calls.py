"""Appels dans Trame : le lien que la fenêtre d'appel ouvre, et les réglages de la section Appels."""
from __future__ import annotations

import json
from urllib.parse import parse_qs, urlsplit

import pytest

import calls
from drivers.web_bridge import WebBridgeDriver

LUCAS = "19:bb22@thread.v2"
GROUP = "19:cc33@thread.v2"
CHANNEL = "19:dd44@thread.v2"
MEETING = "19:meeting_ff66@thread.v2"
MRI = "8:orgid:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"


def _query(url: str) -> dict:
    parts = urlsplit(url)
    assert (parts.scheme, parts.netloc, parts.path) == ("https", "teams.microsoft.com", "/l/call/0/0")
    return {k: v[0] for k, v in parse_qs(parts.query).items()}


def test_call_url_rings_checked_people_and_stays_in_the_web_page():
    q = _query(calls.call_url(["lucas.bernard@example.com", MRI, "LUCAS.bernard@example.com"], video=True))
    assert q["users"] == f"lucas.bernard@example.com,{MRI}"
    assert q["withVideo"] == "true"
    assert (q["msLaunch"], q["suppressPrompt"]) == ("false", "true")
    assert "withVideo" not in _query(calls.call_url(["a@example.com"]))


@pytest.mark.parametrize("people", [[], [""], ["pas une adresse"], ["a@example.com,b@example.com"], ["8:orgid:x"],
                                    ["a@example.com&withVideo=true"], [None, 3]])
def test_call_url_refuses_anything_that_is_not_one_person(people):
    assert calls.call_url(people) is None


def test_call_url_refuses_too_many_people():
    many = [f"p{i}@example.com" for i in range(calls.MAX_PEOPLE + 1)]
    assert calls.call_url(many) is None
    assert calls.call_url(many[:-1]) is not None


def test_call_link_for_a_one_to_one_chat(make_client):
    client, _watcher, _driver = make_client()
    r = client.post("/api/calls/link", json={"thread_id": LUCAS, "video": False})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["with"] == "Lucas Bernard" and body["people"] == 1 and body["video"] is False
    assert _query(body["url"])["users"] == "lucas.bernard@example.com"


def test_call_link_for_a_group_rings_every_member(make_client):
    client, _watcher, _driver = make_client()
    body = client.post("/api/calls/link", json={"thread_id": GROUP, "video": True}).json()
    assert body["people"] == 3 and body["with"] == "Sofia Marino, Lucas Bernard, Nora Haddad"
    assert _query(body["url"])["withVideo"] == "true"


def test_call_back_from_the_history_by_teams_id(make_client):
    client, _watcher, _driver = make_client()
    body = client.post("/api/calls/link", json={"mri": MRI}).json()
    assert _query(body["url"])["users"] == MRI


@pytest.mark.parametrize("payload, status", [({}, 422), ({"mri": "8:orgid:nope"}, 422), ({"thread_id": CHANNEL}, 503),
                                             ({"thread_id": MEETING}, 503), ({"thread_id": "19:inconnue@thread.v2"}, 503)])
def test_call_link_refusals_are_plain_french(make_client, payload, status):
    client, _watcher, _driver = make_client()
    r = client.post("/api/calls/link", json=payload)
    assert r.status_code == status
    assert r.json()["error"] and "Requête invalide" not in r.json()["error"]


def test_call_link_without_a_calling_driver_says_how_to_get_one(make_client, monkeypatch):
    client, _watcher, driver = make_client()
    monkeypatch.setattr(type(driver), "can_call", False)
    r = client.post("/api/calls/link", json={"thread_id": LUCAS})
    assert r.status_code == 501 and "Teams intégré" in r.json()["error"]


def test_bridge_call_people_checks_what_the_page_gives(monkeypatch):
    d = WebBridgeDriver()
    sent = {}

    def rpc(op, timeout=None, **args):
        sent.update(op=op, **args)
        return {"ok": True, "people": [
            {"mri": MRI, "name": "Lucas Bernard", "upn": "lucas.bernard@example.com"},
            {"mri": MRI, "name": "Lucas en double", "upn": "x@example.com"},
            {"mri": "8:orgid:2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", "name": "Sans adresse", "upn": "pas,une@adresse"},
            {"mri": "pas un mri", "name": "Intrus"},
        ]}

    monkeypatch.setattr(d, "_rpc", rpc)
    people = d.call_people(thread_id="title-19:abc@thread.v2")
    assert sent == {"op": "calltargets", "chat": "19:abc@thread.v2"}
    assert people == [{"mri": MRI, "name": "Lucas Bernard", "upn": "lucas.bernard@example.com"},
                      {"mri": "8:orgid:2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", "name": "Sans adresse", "upn": ""}]
    with pytest.raises(WebBridgeDriver.ApiError):
        d.call_people(mri="8:pas-valide le mri")
    with pytest.raises(WebBridgeDriver.ApiError):
        d.call_people(thread_id="name:Lucas Bernard")


def test_calls_history_keeps_the_teams_id_to_call_back(monkeypatch):
    d = WebBridgeDriver()
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **a: {"ok": True, "activity": [], "calls": [
        {"id": "1", "direction": "incoming", "state": "missed", "ts": 1765357200000, "with": "Lucas", "mri": MRI},
        {"id": "2", "direction": "outgoing", "state": "accepted", "ts": 1765357200000, "with": "X", "mri": "<script>"},
    ]})
    out = d.activity_api(10, True)
    assert [c["mri"] for c in out["calls"]] == [MRI, None]


def test_calls_preferences_are_saved_and_survive_other_saves(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"calls_filter": "missed", "calls_seen_at": "2026-12-10T09:30:00", "future_option": 7})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert (ui["calls_filter"], ui["calls_seen_at"]) == ("missed", "2026-12-10T09:30:00")
    # Un autre réglage enregistré ne touche ni aux choix de la section Appels ni à une clé inconnue.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["calls_filter"], saved["calls_seen_at"], saved["future_option"]) == ("missed", "2026-12-10T09:30:00", 7)
    assert client.put("/api/settings", json={"ui": {"calls_filter": "outgoing", "calls_seen_at": "2026-12-11T08:00:00"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["calls_filter"], saved["calls_seen_at"], saved["future_option"]) == ("outgoing", "2026-12-11T08:00:00", 7)


def test_call_view_is_saved_and_survives_other_saves(make_client, fresh_home):
    from settings import from_config

    assert from_config({}).ui.call_view == "full"
    assert from_config({"ui": {"call_view": "plafond"}}).ui.call_view == "full"
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {})["future_option"] = 7
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"ui": {"call_view": "side"}}).status_code == 200
    assert client.put("/api/settings", json={"ui": {"calls_filter": "missed"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["call_view"], saved["calls_filter"], saved["future_option"]) == ("side", "missed", 7)
    assert client.get("/api/settings").json()["settings"]["ui"]["call_view"] == "side"


def test_call_pane_width_is_saved_and_keeps_other_ui_choices(make_client, fresh_home):
    from settings import from_config

    assert from_config({"ui": {"call_pane_width": 100}}).ui.call_pane_width is None
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"call_view": "side", "mail_list_width": 480, "future_option": 7})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    # Plus large qu'une liste : l'appel a ses propres bornes.
    assert client.put("/api/settings", json={"ui": {"call_pane_width": 900}}).status_code == 200
    assert client.put("/api/settings", json={"ui": {"call_pane_width": 319}}).status_code == 422
    assert client.put("/api/settings", json={"ui": {"calls_filter": "missed"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["call_pane_width"], saved["call_view"], saved["mail_list_width"], saved["future_option"]) == (900, "side", 480, 7)
    assert client.get("/api/settings").json()["settings"]["ui"]["call_pane_width"] == 900


def test_calls_preferences_refuse_bad_values_and_default_when_absent(make_client):
    from settings import from_config

    ui = from_config({}).ui
    assert (ui.calls_filter, ui.calls_seen_at) == ("all", None)
    ui = from_config({"ui": {"calls_filter": "n'importe quoi", "calls_seen_at": "hier"}}).ui
    assert (ui.calls_filter, ui.calls_seen_at) == ("all", None)
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"ui": {"calls_filter": "tous"}}).status_code == 422
    assert client.put("/api/settings", json={"ui": {"calls_seen_at": "demain"}}).status_code == 422


def test_new_call_by_name_rings_the_one_person_teams_finds(make_client):
    client, _watcher, _driver = make_client()
    body = client.post("/api/calls/link", json={"name": "  Chiara   Rossi ", "video": True}).json()
    assert body["with"] == "Chiara Rossi"
    assert _query(body["url"])["users"] == "chiara.rossi@example.com"
    r = client.post("/api/calls/link", json={"name": "Personne Inconnue"})
    assert r.status_code == 503 and "introuvable" in r.json()["error"]


def test_web_api_call_by_name_needs_exactly_one_match(monkeypatch):
    from drivers.web_api import WebApiDriver

    found = {"people": []}

    class Inner:
        def call_people(self, thread_id=None, mri=None, name=None):
            return [{"mri": mri, "name": "Lucas Bernard", "upn": ""}]

    d = WebApiDriver(Inner())
    monkeypatch.setattr(WebApiDriver, "_people", lambda self, op, kind, **a: {"ok": True, "people": found["people"]})
    found["people"] = [{"name": "Lucas Bernard", "mri": MRI, "email": "lucas.bernard@example.com"},
                       {"name": "Lucas Bernardin", "mri": "8:orgid:x", "email": ""}]
    assert d.call_people(name="lucas bernard") == [{"mri": MRI, "name": "Lucas Bernard", "upn": "lucas.bernard@example.com"}]
    found["people"].append({"name": "Lucas Bernard", "mri": "8:orgid:autre", "email": ""})
    with pytest.raises(RuntimeError, match="plusieurs"):
        d.call_people(name="Lucas Bernard")
    found["people"] = []
    with pytest.raises(RuntimeError, match="introuvable"):
        d.call_people(name="Lucas Bernard")


def test_missed_call_notice_keeps_the_time_of_the_call(make_client):
    from datetime import datetime, timedelta

    _client, watcher, _driver = make_client()
    now = datetime.now()
    at = (now - timedelta(minutes=1)).isoformat(timespec="seconds")
    watcher._missed_calls_since = (now - timedelta(minutes=5)).isoformat(timespec="seconds")
    watcher.teams_activity = lambda limit=50, calls=True, kind=None: {
        "supported": True, "activity": [], "errors": {},
        "calls": [{"id": "9", "direction": "incoming", "missed": True, "at": at, "with": "Chiara Rossi"}]}
    watcher._check_missed_calls(now)
    notice = watcher.state.missed_call_notices[0]
    assert (notice.id, notice.caller, notice.at) == ("9", "Chiara Rossi", at)
