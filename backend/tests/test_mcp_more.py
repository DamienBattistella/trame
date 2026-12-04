from __future__ import annotations
import json

import pytest

from watcher import ActionError


def _call(client, token, method, params=None, mid=1):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}},
                       headers={"Authorization": f"Bearer {token}"})


def _enable(client, send=False):
    s = client.put("/api/settings", json={"mcp": {"enabled": True, "allow_send": send}}).json()["settings"]["mcp"]
    return s["token"]


def _tool(client, token, tool_name, **args):
    r = _call(client, token, "tools/call", {"name": tool_name, "arguments": args}).json()["result"]
    return r["isError"], (r["content"][0]["text"] if r["isError"] else json.loads(r["content"][0]["text"]))


def _first(watcher):
    return watcher.state.watchlist[0]


def test_new_tools_listed_and_send_ones_hidden_without_permission(make_client):
    client, _w, _d = make_client()
    token = _enable(client)
    names = {t["name"] for t in _call(client, token, "tools/list").json()["result"]["tools"]}
    assert {"search_messages", "list_members", "list_pinned_messages", "list_follow_ups", "list_people",
            "get_calendar", "set_favorite", "set_archived", "set_muted", "handle_follow_up", "organize_mail"} <= names
    assert not names & {"react_to_message", "respond_to_invitation"}
    err, text = _tool(client, token, "react_to_message", name=_first(_w).display_name, message_id="m1")
    assert err and "Envoi refusé" in text


def test_search_uses_trame_archive_then_teams(make_client, monkeypatch):
    client, w, _d = make_client()
    token = _enable(client)
    calls = []
    monkeypatch.setattr(w, "search_messages", lambda q, limit: calls.append(("local", q, limit)) or {"results": [], "scope": "x"})
    monkeypatch.setattr(w, "search_teams", lambda q, limit, deep: calls.append(("teams", q, deep)) or {"results": [1], "scope": "recent"})
    err, out = _tool(client, token, "search_messages", query="  mise   en prod ")
    assert not err and out["scope"] == "x" and calls[-1] == ("local", "mise en prod", 50)
    err, out = _tool(client, token, "search_messages", query="prod", teams=True, deep=True)
    assert not err and calls[-1] == ("teams", "prod", True)
    err, text = _tool(client, token, "search_messages", query="a")
    assert err and "deux caractères" in text


def test_members_drop_photos(make_client, monkeypatch):
    client, w, _d = make_client()
    token = _enable(client)
    monkeypatch.setattr(w, "conversation_members", lambda tid, fresh: {
        "supported": True, "total": 1, "members": [{"name": "Alice", "photo": "data:image/png;base64,AAA", "me": False}]})
    err, out = _tool(client, token, "list_members", thread_id=_first(w).thread_id)
    assert not err and out["members"] == [{"name": "Alice", "me": False}] and out["total"] == 1


def test_calendar_defaults_to_today_and_filters_pending(make_client, monkeypatch):
    from datetime import date
    client, w, _d = make_client()
    token = _enable(client)
    seen = {}

    def cal(start, end):
        seen.update(start=start, end=end)
        return {"events": [{"event_id": "a", "response": "none", "cancelled": False},
                           {"event_id": "b", "response": "accepted", "cancelled": False},
                           {"event_id": "c", "response": "none", "cancelled": True}], "meetings": []}
    monkeypatch.setattr(w, "calendar", cal)
    err, out = _tool(client, token, "get_calendar")
    assert not err and seen == {"start": date.today().isoformat(), "end": date.today().isoformat()}
    assert len(out["events"]) == 3
    err, out = _tool(client, token, "get_calendar", start="2026-12-01", end="2026-12-07", pending_only=True)
    assert not err and [e["event_id"] for e in out["events"]] == ["a"]


def test_favorite_archive_and_mute(make_client, monkeypatch):
    client, w, _d = make_client()
    token = _enable(client)
    tid = _first(w).thread_id
    err, out = _tool(client, token, "set_favorite", thread_id=tid, favorite=True)
    assert not err and out["favorite"] and tid in w.state.favorites
    err, out = _tool(client, token, "set_favorite", thread_id=tid, favorite=False)
    assert not err and not out["favorite"] and tid not in w.state.favorites
    err, out = _tool(client, token, "set_archived", thread_id=tid, archived=True)
    assert not err and out["archived"] and tid in w.state.archived
    err, out = _tool(client, token, "set_archived", thread_id=tid, archived=False)
    assert not err and not out["archived"]
    monkeypatch.setattr(w, "set_muted", lambda t, m: m)
    err, out = _tool(client, token, "set_muted", thread_id=tid, muted=True)
    assert not err and out["muted"] is True


def test_follow_ups_list_and_handle(make_client, monkeypatch):
    from models import FollowUp
    client, w, _d = make_client()
    token = _enable(client)
    w.state.follow_ups = [FollowUp(id="f1", thread_id="t", conversation="Alice", question="Tu as vu ?",
                                   asked_at="2026-12-01T10:00:00", proposal="Petite relance")]
    err, out = _tool(client, token, "list_follow_ups")
    assert not err and out[0]["follow_up_id"] == "f1" and out[0]["proposal"] == "Petite relance"
    done = []
    monkeypatch.setattr(w, "snooze_follow_up", lambda i, h: done.append(("snooze", i, h)))
    monkeypatch.setattr(w, "ignore_follow_up", lambda i: done.append(("ignore", i)))
    assert not _tool(client, token, "handle_follow_up", follow_up_id="f1", action="snooze", hours=48)[0]
    assert not _tool(client, token, "handle_follow_up", follow_up_id="f1", action="ignore")[0]
    assert done == [("snooze", "f1", 48.0), ("ignore", "f1")]
    res = json.loads(_call(client, token, "resources/read", {"uri": "trame://follow-ups"}).json()["result"]["contents"][0]["text"])
    assert res[0]["follow_up_id"] == "f1"


def test_people_never_hand_out_addresses(make_client):
    import people as peoplemod
    client, w, _d = make_client()
    token = _enable(client)
    w.people.data = peoplemod.PeopleFile(people=[
        peoplemod.Person(name="Alice Martin", email="alice@example.com", team="Interop"),
        peoplemod.Person(name="Bob", email="bob@example.com", team="Infra")])
    err, out = _tool(client, token, "list_people", query="interop")
    assert not err and out["total"] == 1 and out["people"][0]["name"] == "Alice Martin"
    assert "email" not in out["people"][0] and "example.com" not in json.dumps(out)


def test_organize_mail_maps_to_gestures(make_client, monkeypatch):
    client, w, _d = make_client()
    token = _enable(client)
    seen = []
    monkeypatch.setattr(w, "mail_gesture", lambda action, mid, conv, **kw: seen.append((action, kw)) or {"done": True})
    for action in ("read", "unread", "flag", "unflag", "archive"):
        err, out = _tool(client, token, "organize_mail", message_id="AAAAAAAAAA", conversation_id="BBBBBBBBBB", action=action)
        assert not err and out["action"] == action
    assert seen == [("read", {"read": True}), ("read", {"read": False}), ("flag", {"flagged": True}),
                    ("flag", {"flagged": False}), ("archive", {})]
    err, _ = _tool(client, token, "organize_mail", message_id="AAAAAAAAAA", conversation_id="BBBBBBBBBB", action="delete")
    assert err


def test_react_and_respond_when_send_allowed(make_client, monkeypatch):
    client, w, _d = make_client()
    token = _enable(client, send=True)
    tid = _first(w).thread_id
    monkeypatch.setattr(w, "thread_history", lambda t, n, fresh=False: (
        [{"id": "m1", "sender": "Alice", "text": "On livre demain ?", "at": "2026-12-04T09:00:00"}], True))
    reacted = []
    monkeypatch.setattr(w, "react", lambda t, target, r, remove=False: reacted.append((t, target.id, target.sender, r, remove)))
    err, out = _tool(client, token, "react_to_message", thread_id=tid, message_id="m1", reaction="heart")
    assert not err and reacted == [(tid, "m1", "Alice", "heart", False)]
    err, text = _tool(client, token, "react_to_message", thread_id=tid, message_id="nope")
    assert err and "introuvable" in text
    answered = []
    monkeypatch.setattr(w, "calendar_respond", lambda e, r, s, t: answered.append((e, r, s, t)) or {"proved": True})
    err, out = _tool(client, token, "respond_to_invitation", event_id="AAMkAGI2EVENT", response="decline",
                     send_response=False)
    assert not err and out["response"] == "decline" and answered == [("AAMkAGI2EVENT", "decline", False, "")]

    def refused(*_a):
        raise ActionError(501, "Répondre à une invitation passe par Outlook web", "voie_b_only")
    monkeypatch.setattr(w, "calendar_respond", refused)
    err, text = _tool(client, token, "respond_to_invitation", event_id="AAMkAGI2EVENT", response="accept")
    assert err and "Outlook web" in text


def test_ma_journee_prompt(make_client):
    client, _w, _d = make_client()
    token = _enable(client)
    got = _call(client, token, "prompts/get", {"name": "ma_journee"}).json()["result"]
    text = got["messages"][-1]["content"]["text"]
    assert "get_calendar" in text and "list_follow_ups" in text and "N'envoie rien" in text
