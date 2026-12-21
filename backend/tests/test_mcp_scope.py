"""Portée d'une clé MCP : une discussion ou une réunion, et rien d'autre, sans dire ce qui existe."""
from __future__ import annotations
import json

import config as cfgmod
import mcp_server
import transcripts as t
from settings import from_config


def _put(client, **mcp):
    r = client.put("/api/settings", json={"mcp": mcp})
    assert r.status_code == 200, r.text
    return r.json()["settings"]["mcp"]


def _add(client, name, access, scope=None):
    agent = _put(client, enabled=True, add_agent={"name": name, "access": access})["agents"][-1]
    if scope:
        agent = next(a for a in _put(client, update_agent={"id": agent["id"], "scope": scope})["agents"] if a["id"] == agent["id"])
    return agent


def _rpc(client, token, method, params=None):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
                       headers={"Authorization": f"Bearer {token}"}).json()


def _call(client, token, tool, **args):
    return _rpc(client, token, "tools/call", {"name": tool, "arguments": args})


def _text(reply):
    return reply["result"]["content"][0]["text"]


def _names(client, token):
    return {x["name"] for x in _rpc(client, token, "tools/list")["result"]["tools"]}


# --- réglages : la portée persiste, et rien d'autre ne bouge -----------------------------
def test_scope_is_saved_cleared_and_keeps_what_it_does_not_know(make_client):
    client, w, _d = make_client()
    a = _add(client, "A", "prepare")
    b = _add(client, "B", "send")
    cfg = json.loads(cfgmod.CONFIG_PATH.read_text(encoding="utf-8"))
    next(i for i in cfg["mcp"]["agents"] if i["id"] == a["id"])["futur"] = {"garde": True}
    cfgmod.CONFIG_PATH.write_text(json.dumps(cfg), encoding="utf-8")
    w.cfg = cfg
    scope = {"kind": "conversation", "id": "19:aa11@thread.v2", "label": "  Chiara   Rossi "}
    agents = _put(client, update_agent={"id": a["id"], "scope": scope})["agents"]
    assert next(x for x in agents if x["id"] == a["id"])["scope"] == {**scope, "label": "Chiara Rossi"}
    assert next(x for x in agents if x["id"] == b["id"])["scope"] is None
    # Un autre réglage enregistré ne touche ni à la portée, ni à la clé inconnue, ni aux droits.
    _put(client, lan=False)
    stored = next(i for i in json.loads(cfgmod.CONFIG_PATH.read_text(encoding="utf-8"))["mcp"]["agents"] if i["id"] == a["id"])
    assert stored["scope"]["id"] == "19:aa11@thread.v2" and stored["futur"] == {"garde": True}
    assert stored["access"] == "prepare" and stored["token"] == a["token"]
    agents = _put(client, update_agent={"id": a["id"], "clear_scope": True})["agents"]
    assert next(x for x in agents if x["id"] == a["id"])["scope"] is None
    stored = next(i for i in json.loads(cfgmod.CONFIG_PATH.read_text(encoding="utf-8"))["mcp"]["agents"] if i["id"] == a["id"])
    assert "scope" not in stored and stored["futur"] == {"garde": True}


def test_agents_saved_before_scopes_keep_everything_and_an_unreadable_scope_gives_no_access():
    old = {"mcp": {"enabled": True, "agents": [
        {"id": "agent-1", "name": "Copilot", "token": "x" * 24, "access": "send", "created_at": 1.0},
        {"id": "agent-2", "name": "Futur", "token": "y" * 24, "access": "send", "scope": {"kind": "projet", "id": "p"}},
    ]}}
    agents = from_config(old).mcp.agents
    assert [(a.id, a.access, a.scope) for a in agents] == [("agent-1", "send", None)]


# --- une discussion ---------------------------------------------------------------------
def test_a_conversation_key_sees_only_its_conversation(make_client):
    client, w, _d = make_client()
    mine, other = w.state.watchlist[0], w.state.watchlist[1]
    key = _add(client, "A", "prepare", {"kind": "conversation", "id": mine.thread_id, "label": mine.display_name})["token"]
    names = _names(client, key)
    assert names and names <= mcp_server.CONVERSATION_SCOPE_TOOLS and "list_mails" not in names
    listed = json.loads(_text(_call(client, key, "list_conversations")))
    assert [c["thread_id"] for c in listed] == [mine.thread_id]
    # Sans thread_id : la discussion de la portée.
    assert not _call(client, key, "read_conversation")["result"]["isError"]
    # Une autre discussion, qu'elle existe ou non : la même réponse.
    existing = _call(client, key, "read_conversation", thread_id=other.thread_id)["result"]
    unknown = _call(client, key, "read_conversation", thread_id="19:nexistepas@thread.v2")["result"]
    by_name = _call(client, key, "read_conversation", name=other.display_name)["result"]
    assert existing["isError"] and existing == unknown == by_name
    # Un outil hors portée répond comme un outil qui n'existe pas.
    hidden = _call(client, key, "list_mails")["error"]
    missing = _call(client, key, "outil_qui_nexiste_pas")["error"]
    assert hidden["code"] == missing["code"] == -32602 and hidden["message"].startswith("Outil inconnu")


def test_a_conversation_key_handles_only_its_drafts_and_resources(make_client):
    client, w, _d = make_client()
    mine, other = w.state.watchlist[0], w.state.watchlist[1]
    full = _add(client, "Tout", "prepare")["token"]
    elsewhere = json.loads(_text(_call(client, full, "propose_reply", thread_id=other.thread_id, text="Ailleurs.")))["draft_id"]
    key = _add(client, "A", "prepare", {"kind": "conversation", "id": mine.thread_id})["token"]
    here = json.loads(_text(_call(client, key, "propose_reply", text="Ici.")))["draft_id"]
    drafts = json.loads(_text(_call(client, key, "list_drafts")))
    assert [d["draft_id"] for d in drafts] == [here]
    foreign = _call(client, key, "dismiss_draft", draft_id=elsewhere)
    unknown = _call(client, key, "dismiss_draft", draft_id="zzzzzzzz")
    assert foreign["result"]["isError"] and _text(foreign) == _text(unknown)
    assert any(d.id == elsewhere for d in w.state.drafts)
    uris = {r["uri"] for r in _rpc(client, key, "resources/list")["result"]["resources"]}
    assert uris == {"trame://persona", "trame://drafts", mcp_server.conversation_uri(mine.thread_id)}
    assert _rpc(client, key, "resources/templates/list")["result"]["resourceTemplates"] == []
    assert _rpc(client, key, "prompts/list")["result"]["prompts"] == []
    other_uri, ghost = mcp_server.conversation_uri(other.thread_id), mcp_server.conversation_uri("19:rien@thread.v2")
    errors = [_rpc(client, key, "resources/read", {"uri": u})["error"] for u in (other_uri, ghost, "trame://settings")]
    assert {e["code"] for e in errors} == {-32002} and all(e["message"].startswith("Ressource introuvable") for e in errors)


def test_changing_the_scope_applies_to_the_next_call(make_client):
    client, w, _d = make_client()
    mine, other = w.state.watchlist[0], w.state.watchlist[1]
    a = _add(client, "A", "read", {"kind": "conversation", "id": mine.thread_id})
    assert _call(client, a["token"], "read_conversation", thread_id=other.thread_id)["result"]["isError"]
    _put(client, update_agent={"id": a["id"], "scope": {"kind": "conversation", "id": other.thread_id}})
    assert not _call(client, a["token"], "read_conversation", thread_id=other.thread_id)["result"]["isError"]
    _put(client, update_agent={"id": a["id"], "clear_scope": True})
    assert "list_mails" in _names(client, a["token"])


# --- une réunion ------------------------------------------------------------------------
SERIES = "19:meeting_serie@thread.v2"


def _m(thread, mid, title, day):
    return {"thread_id": thread, "mid": mid, "meeting_id": t.meeting_id(thread, mid), "title": title, "date": day,
            "start": "10:00", "end": "10:30", "transcript": True, "organizer": "", "when": day}


def test_a_meeting_key_sees_its_meeting_and_its_series_only(make_client):
    client, _w, _d = make_client()
    known = [_m(SERIES, "3", "Point Atlas", "2026-12-14"), _m(SERIES, "2", "Point Atlas", "2026-12-07"),
             _m("19:meeting_autre@thread.v2", "9", "Point Atlas", "2026-11-30")]
    t.store_meetings(cfgmod._home(), known, "2026-12-15T09:00:00+01:00")
    scoped = t.meeting_id(SERIES, "3")
    key = _add(client, "A", "prepare", {"kind": "meeting", "id": scoped, "label": "Point Atlas"})["token"]
    assert _names(client, key) == mcp_server.MEETING_SCOPE_TOOLS
    history = json.loads(_text(_call(client, key, "get_meeting_history", meeting_id=scoped)))
    assert [m["meeting_id"] for m in history["meetings"]] == [t.meeting_id(SERIES, "2")]
    assert not _call(client, key, "get_meeting", meeting_id=t.meeting_id(SERIES, "2"))["result"]["isError"]
    answers = [_text(_call(client, key, tool, meeting_id=mid))
               for tool, mid in (("get_meeting", "19:meeting_autre@thread.v2#9"), ("get_meeting", "19:meeting_x@thread.v2#1"),
                                 ("get_meeting_transcript", t.meeting_id(SERIES, "2")),
                                 ("get_meeting_transcript", "19:meeting_x@thread.v2#1"),
                                 ("get_meeting_history", "19:meeting_autre@thread.v2#9"),
                                 ("get_meeting_brief", t.meeting_id(SERIES, "2")),
                                 ("get_meeting_brief", "19:meeting_x@thread.v2#1"))]
    assert len(set(answers)) == 1 and "Réunion inconnue" in answers[0]
    # La fiche : celle de la réunion de la portée, jamais un événement de l'agenda.
    assert not _call(client, key, "get_meeting_brief", meeting_id=scoped)["result"]["isError"]
    assert _text(_call(client, key, "get_meeting_brief", meeting_id=scoped, event_id="e1", date="2026-12-14")) == answers[0]
    assert "list_conversations" not in _names(client, key)
    assert {r["uri"] for r in _rpc(client, key, "resources/list")["result"]["resources"]} == {"trame://persona"}
