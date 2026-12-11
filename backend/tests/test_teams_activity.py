"""Flux « Activité » de Teams (mentions, réponses, réactions) et derniers appels, lus sur le
service de chat (48:notifications, 48:calllogs) sans ouvrir le volet Activité."""
from __future__ import annotations

import json
import time

import pytest

from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver
from tests.test_mcp import _call, _enable
from tests.test_web_api_list import FakePage, row
from tests.test_older_conversations import SHOWN

NOW = int(time.time() * 1000)
PAGE_RESULT = {
    "ok": True,
    "activity": [
        {"kind": "mention", "type": "mention", "ts": NOW, "from": "Ana\nMartin", "conversation": "Équipe Interop",
         "thread": "19:recent@thread.v2", "message": "1795777000000", "preview": "@toi tu regardes ?",
         "subtype": "person", "place": "group", "members": "7", "team": "Interop", "private": True, "unread": True},
        {"kind": "reaction", "type": "reactionInChat", "ts": NOW - 1000, "from": "Marc Petit", "conversation": "",
         "thread": "19:p_q@unq.gbl.spaces", "message": "12", "reaction": "Heart", "place": "chat"},
        {"kind": "weird", "type": "x", "ts": "nope", "thread": "javascript:alert(1)", "message": "1; drop", "reaction": "<img>", "place": "evil",
         "members": "x", "private": "yes", "app": "Work\nday"},
    ],
    "calls": [
        {"id": "123", "direction": "incoming", "state": "Missed", "type": "twoParty", "ts": NOW, "duration_s": 0,
         "with": "Marc Petit", "thread": "19:p_q@unq.gbl.spaces"},
        {"direction": "outgoing", "state": "accepted", "ts": NOW - 5000, "duration_s": "600", "with": "Ana Martin"},
    ],
    "errors": {"activity": None, "calls": None, "secret": "x"},
    "shape": {"activity_keys": ["activityType"], "token": "jamais"},
}


def _bridge(result=PAGE_RESULT):
    d = WebBridgeDriver()
    seen = []

    def rpc(op, timeout=None, **args):
        seen.append((op, args))
        return result
    d._rpc = rpc
    return d, seen


def test_bridge_checks_what_the_page_returns():
    d, seen = _bridge()
    out = d.activity_api(500)
    assert seen == [("chatactivity", {"limit": 200, "calls": True})]
    mention, reaction, weird = out["activity"]
    assert mention["from"] == "Ana Martin" and mention["teams_id"] == "19:recent@thread.v2"
    assert mention["message_id"] == "1795777000000" and mention["at"]
    assert weird["kind"] == "other" and weird["teams_id"] is None and weird["message_id"] is None and weird["at"] is None
    # Détails : sous-type, lieu, membres, réaction (et son emoji), application, revérifiés.
    assert mention["subtype"] == "person" and mention["place"] == "group" and mention["members"] == 7
    assert mention["team"] == "Interop" and mention["private"] is True and mention["reaction"] == ""
    assert reaction["reaction"] == "heart" and reaction["emoji"] == "❤️" and reaction["place"] == "chat"
    assert weird["reaction"] == "" and weird["emoji"] == "" and weird["place"] == "" and weird["members"] == 0
    assert weird["private"] is False and weird["app"] == "Work day"
    # Non lu : seulement quand la page le dit, par un vrai booléen.
    assert [a["unread"] for a in out["activity"]] == [True, False, False]
    missed, out_call = out["calls"]
    assert missed["missed"] is True and missed["state"] == "missed"
    assert missed["id"] == "123" and out_call["id"] is None
    assert out_call["missed"] is False and out_call["duration_s"] == 600
    assert "secret" not in out["errors"] and out["shape"] == {"activity_keys": ["activityType"]}


def test_bridge_raises_when_the_page_refuses():
    d, _ = _bridge({"ok": False, "error": "jeton Teams expiré"})
    with pytest.raises(WebBridgeDriver.ApiError, match="expiré"):
        d.activity_api()


class ActivityPage(FakePage):
    def __init__(self, *a, fail=False, **k):
        super().__init__(*a, **k)
        self.fail = fail

    def activity_api(self, limit=50, calls=True):
        if self.fail:
            raise RuntimeError("service de chat refusé (HTTP 503)")
        d, _ = _bridge()
        return d.activity_api(limit, calls)


def _driver(fail=False):
    rows = [row("19:recent@thread.v2", "group", NOW, topic="Équipe Interop"),
            row("19:p_q@unq.gbl.spaces", "dm", NOW, name="Marc Petit")]
    d = WebApiDriver(ActivityPage([SHOWN], rows, fail=fail))
    d.list_conversations()
    return d


def test_api_driver_maps_conversations_to_trame_ids():
    d = _driver()
    out = d.teams_activity()
    assert [a["thread_id"] for a in out["activity"]] == ["title-19:recent@thread.v2", "name:Marc Petit", None]
    assert [c["thread_id"] for c in out["calls"]] == ["name:Marc Petit", None]
    # Sans sujet dans la charge : le nom que la liste connaît (le tête-à-tête : l'autre personne).
    assert out["activity"][1]["conversation"] == "Marc Petit"
    assert out["activity"][0]["conversation"] == "Équipe Interop"
    assert d.routes()["activity"]["via"] == "api"


def test_conversations_nothing_can_open_have_no_thread_id(monkeypatch):
    # Un canal que la liste de Teams ne connaît pas : rien à ouvrir, donc pas de lien.
    item = {"kind": "mention", "ts": NOW, "from": "Ana Martin", "thread": "19:canal@thread.tacv2", "message": "5"}
    monkeypatch.setitem(PAGE_RESULT, "activity", [item])
    out = _driver().teams_activity()
    assert out["activity"][0]["thread_id"] is None


def test_api_driver_falls_back_and_says_why():
    d = _driver(fail=True)
    with pytest.raises(RuntimeError):
        d.teams_activity()
    assert d.routes()["activity"]["via"] == "page" and "503" in d.routes()["activity"]["reason"]


def test_endpoint_filters_and_unsupported_driver(make_client):
    client, watcher, _ = make_client()
    # Le pilote fictif (démo) a son flux d'exemple ; un pilote sans le service le dit.
    assert client.get("/api/teams/activity").json()["supported"] is True
    watcher.driver = FakePage([SHOWN], [])
    assert client.get("/api/teams/activity").json() == {"ok": True, "supported": False, "activity": [], "calls": [], "errors": {}}
    watcher.driver = _driver()
    r = client.get("/api/teams/activity?kind=mention").json()
    assert r["ok"] and r["supported"] and [a["kind"] for a in r["activity"]] == ["mention"]
    assert len(r["calls"]) == 2
    assert client.get("/api/teams/activity?kind=evil").status_code == 400
    watcher.driver = _driver(fail=True)
    assert client.get("/api/teams/activity").status_code == 503


def test_mcp_tool_lists_activity_and_missed_calls(make_client):
    client, watcher, _ = make_client()
    watcher.driver = _driver()
    token = _enable(client)
    res = _call(client, token, "tools/call", {"name": "list_activity", "arguments": {"missed_only": True}}).json()["result"]
    body = json.loads(res["content"][0]["text"])
    assert body["supported"] and len(body["activity"]) == 3
    assert [c["with"] for c in body["calls"]] == ["Marc Petit"]


def test_mcp_call_history_returns_calls_and_forwards_the_cursor(make_client, monkeypatch):
    client, watcher, _ = make_client()
    cursor = "0f4bef5e-e2e2-40c3-8dab-7fdcd65a5349"
    seen = []

    def page(_driver, limit, offset):
        entry = PAGE_RESULT["calls"][1 if offset else 0]
        result = {"ok": True, "calls": [entry],
                  "next_cursor": None if offset else cursor}
        bridge, _ = _bridge(result)
        seen.append((limit, offset))
        return bridge.call_history_api(limit, offset)

    monkeypatch.setattr(ActivityPage, "call_history_api", page, raising=False)
    token = _enable(client)

    def read(args):
        response = _call(client, token, "tools/call", {"name": "list_activity", "arguments": args}).json()["result"]
        assert not response.get("isError")
        return json.loads(response["content"][0]["text"])

    assert read({"call_history": True})["supported"] is False
    watcher.driver = _driver()
    first = read({"call_history": True, "limit": 1})
    assert first["supported"] and first["next_cursor"] == cursor
    assert first["calls"][0]["thread_id"] == "name:Marc Petit"
    assert first["calls"][0]["type"] == "twoParty"
    last = read({"cursor": first["next_cursor"]})
    assert last["calls"][0]["duration_s"] == 600
    assert last["next_cursor"] is None
    assert seen == [(1, None), (30, cursor)]



# --- Préférences Teams : épinglées et réactions récentes (lecture seule) ---------------
def test_bridge_prefs_are_checked():
    d, seen = _bridge({"ok": True, "pinned": ["19:recent@thread.v2", "evil", "19:recent@thread.v2"],
                       "recent": ["heart", "BAD KEY", "yes-tone2"]})
    assert d.teams_prefs_api() == {"pinned": ["19:recent@thread.v2"], "recent_reactions": ["heart", "yes-tone2"]}
    assert seen == [("chatprefs", {})]


class PrefsPage(ActivityPage):
    calls = 0

    def teams_prefs_api(self):
        PrefsPage.calls += 1
        return {"pinned": ["19:p_q@unq.gbl.spaces", "19:recent@thread.v2", "19:unknown@thread.v2"], "recent_reactions": ["heart"]}


def test_pinned_map_to_trame_ids_in_teams_order_and_are_cached(make_client):
    rows = [row("19:recent@thread.v2", "group", NOW, topic="Équipe Interop"),
            row("19:p_q@unq.gbl.spaces", "dm", NOW, name="Marc Petit")]
    d = WebApiDriver(PrefsPage([SHOWN], rows))
    d.list_conversations()
    PrefsPage.calls = 0
    out = d.teams_preferences()
    assert out == {"pinned": ["name:Marc Petit", "title-19:recent@thread.v2"], "pinned_total": 3,
                   "pinned_unlinked": {"inconnue": 1}, "recent_reactions": ["heart"]}
    d.teams_preferences()
    assert PrefsPage.calls == 1  # gardées PREFS_TTL secondes
    assert d.routes()["preferences"]["via"] == "api"
    client, watcher, _ = make_client()
    watcher.driver = d
    watcher.state.watchlist = d.list_conversations()
    r = client.get("/api/teams/preferences").json()
    assert r["ok"] and r["supported"] and r["recent_reactions"] == ["heart"]
    token = _enable(client)
    convs = json.loads(_call(client, token, "tools/call", {"name": "list_conversations", "arguments": {}}).json()["result"]["content"][0]["text"])
    pinned = {c["thread_id"]: c["pinned_in_teams"] for c in convs}
    assert pinned.get("name:Marc Petit") is True and pinned.get("name:Ana Martin") is False



def test_pinned_reaches_what_the_page_draws_and_untitled_groups():
    rows = [row("19:drawn@thread.v2", "group", NOW, topic="Projet"),
            row("19:untitled@thread.v2", "group", NOW, topic="")]

    class Page(PrefsPage):
        def teams_prefs_api(self):
            return {"pinned": ["19:drawn@thread.v2", "19:untitled@thread.v2"], "recent_reactions": []}
    page = Page([SHOWN], rows)
    d = WebApiDriver(page)
    d.list_conversations()
    d._chat.mapped = {k: v for k, v in d._chat.mapped.items() if v != "19:drawn@thread.v2"}  # lien non prouvé
    page._names = {"title-19:drawn@thread.v2": "Projet"}  # mais la page la montre
    d._chat.group_names["19:untitled@thread.v2"] = "Ana Martin, Marc Petit"
    out = d.teams_preferences(fresh=True)
    assert out["pinned"] == ["title-19:drawn@thread.v2", "19:untitled@thread.v2"] and out["pinned_unlinked"] == {}



def test_pinned_beyond_the_first_page_of_older_conversations_are_reachable():
    rows = [row(f"19:g{i}@thread.v2", "group", NOW - (200 + i) * 86400 * 1000, topic=f"Groupe {i}") for i in range(150)]

    class Page(PrefsPage):
        def teams_prefs_api(self):
            return {"pinned": ["19:g140@thread.v2"], "recent_reactions": []}
    d = WebApiDriver(Page([SHOWN], rows))
    d.list_conversations()
    assert d.teams_preferences(fresh=True)["pinned"] == ["title-19:g140@thread.v2"]



# --- Messages enregistrés (48:starred) -----------------------------------------------
def test_saved_messages_are_checked_mapped_and_served(make_client):
    d, seen = _bridge({"ok": True, "format": "{\"aaa\":\"99:aaa\"}", "saved": [
        {"sender": "Ana\nMartin", "text": "Le mapping final", "ts": NOW, "thread": "19:recent@thread.v2", "message": "1795777000000"},
        {"sender": "X", "text": "y", "ts": "nope", "thread": "javascript:x", "message": "1; drop"}]})
    out = d.starred_api(500)
    assert seen == [("chatstarred", {"limit": 200})]
    first, bad = out["saved"]
    assert first["sender"] == "Ana Martin" and first["teams_id"] == "19:recent@thread.v2" and first["at"]
    assert bad["teams_id"] is None and bad["message_id"] is None and bad["at"] is None

    class Page(ActivityPage):
        def starred_api(self, limit=50):
            b, _ = _bridge({"ok": True, "saved": [{"sender": "Ana", "text": "t", "ts": NOW, "thread": "19:recent@thread.v2", "message": "1795777000000"}]})
            return b.starred_api(limit)
    rows = [row("19:recent@thread.v2", "group", NOW, topic="Équipe Interop")]
    api = WebApiDriver(Page([SHOWN], rows))
    api.list_conversations()
    got = api.saved_messages()["saved"][0]
    assert got["thread_id"] == "title-19:recent@thread.v2" and got["conversation"] == "Équipe Interop"
    assert api.routes()["saved"]["via"] == "api"
    client, watcher, _ = make_client()
    watcher.driver = api
    r = client.get("/api/teams/saved").json()
    assert r["ok"] and r["supported"] and r["saved"][0]["text"] == "t"
    token = _enable(client)
    res = _call(client, token, "tools/call", {"name": "list_saved_messages", "arguments": {}}).json()["result"]
    assert json.loads(res["content"][0]["text"])["saved"][0]["conversation"] == "Équipe Interop"



def test_conversation_names_use_member_names_and_the_page():
    rows = [row("19:untitled@thread.v2", "group", NOW, topic=""), row("19:p_q@unq.gbl.spaces", "dm", NOW, name="")]
    page = ActivityPage([SHOWN], rows)
    d = WebApiDriver(page)
    d.list_conversations()
    d._chat.group_names["19:untitled@thread.v2"] = "Ana Martin, Marc Petit"
    page._names = {"name:Marc Petit": "Marc Petit"}
    assert d._conversation_name("19:untitled@thread.v2", "19:untitled@thread.v2") == "Ana Martin, Marc Petit"
    assert d._conversation_name("19:p_q@unq.gbl.spaces", "name:Marc Petit") == "Marc Petit"


# --- Sourdine dans Teams (« alerts ») ------------------------------------------------
def test_mute_goes_through_the_service_and_shows_in_the_list(make_client):
    rows = [{**row("19:recent@thread.v2", "group", NOW, topic="Équipe Interop"), "muted": True},
            row("19:p_q@unq.gbl.spaces", "dm", NOW, name="Marc Petit")]
    gestures = []

    class Page(ActivityPage):
        @staticmethod
        def chat_id(t):
            return t[len("title-"):] if t.startswith("title-") else None

        def chat_gesture(self, kind, thread_id, **args):
            gestures.append((kind, thread_id, args))
            return {"ok": True}
    d = WebApiDriver(Page([SHOWN], rows))
    listed = {e.thread_id: e.muted for e in d.list_conversations()}
    assert listed["title-19:recent@thread.v2"] is True and listed["name:Ana Martin"] is False
    client, watcher, _ = make_client()
    watcher.driver = d
    watcher.state.watchlist = d.list_conversations()
    r = client.post("/api/mute/" + "title-19:recent@thread.v2", json={"muted": False}).json()
    assert r == {"ok": True, "muted": False}
    assert gestures == [("mute", "title-19:recent@thread.v2", {"muted": False})]
    assert d.routes()["mute"]["via"] == "api"
    assert d.list_conversations()[[e.thread_id for e in d.list_conversations()].index("title-19:recent@thread.v2")].muted is False
