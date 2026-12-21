"""Une réponse à relire devient périmée quand de nouveaux messages arrivent après elle."""
from __future__ import annotations
import json

from models import IncomingMessage, Surface
from test_mcp_protocol import _call_and_wait_for_question, _enable, _events, _init, _post, _rpc


def _msg(thread_id, sender, text):
    return IncomingMessage(thread_id=thread_id, sender=sender, text=text, surface=Surface.dm, received_at="13:22")


def _propose(client, token, watcher, sid=None):
    target = watcher.state.watchlist[0]
    r = _rpc(client, token, "tools/call", {"name": "propose_reply",
                                           "arguments": {"thread_id": target.thread_id, "text": "Je regarde."}}, sid=sid)
    return target, json.loads(r["result"]["content"][0]["text"])["draft_id"]


def _draft(watcher, draft_id):
    return next(d for d in watcher.state.drafts if d.id == draft_id)


def test_a_message_after_the_reply_marks_it_stale_but_not_the_one_it_answers(make_client):
    client, watcher, _d = make_client()
    token = _enable(client)
    target, draft_id = _propose(client, token, watcher)
    d = _draft(watcher, draft_id)
    # Le message auquel elle répond, relu après coup : rien ne change.
    watcher._on_message(_msg(target.thread_id, d.from_, d.incoming))
    assert _draft(watcher, draft_id).stale is False
    # Un message de l'utilisateur lui-même, tapé dans Teams : aucune nouvelle proposition, la réponse est périmée.
    watcher._on_message(_msg(target.thread_id, "Damien Battistella", "C'est réglé, merci."))
    assert _draft(watcher, draft_id).stale is True
    listed = json.loads(_rpc(client, token, "tools/call", {"name": "list_drafts", "arguments": {}})["result"]["content"][0]["text"])
    assert next(x for x in listed if x["draft_id"] == draft_id)["stale"] is True
    assert next(x for x in client.get("/api/state").json()["drafts"] if x["id"] == draft_id)["stale"] is True
    # Une autre conversation n'est pas touchée.
    other = watcher.state.watchlist[1].thread_id
    other_id = json.loads(_rpc(client, token, "tools/call", {"name": "propose_reply", "arguments": {
        "thread_id": other, "text": "Ok."}})["result"]["content"][0]["text"])["draft_id"]
    watcher._on_message(_msg(target.thread_id, "Damien Battistella", "Encore un mot."))
    assert _draft(watcher, other_id).stale is False


def test_a_fresher_proposal_replaces_a_stale_one(make_client):
    client, watcher, _d = make_client()
    token = _enable(client)
    target, draft_id = _propose(client, token, watcher)
    watcher._on_message(_msg(target.thread_id, "Damien Battistella", "Je reviens vers toi."))
    assert _draft(watcher, draft_id).stale is True
    _propose(client, token, watcher)
    assert [d.stale for d in watcher.state.drafts if d.thread_id == target.thread_id] == [False]


def test_a_stale_reply_is_never_sent_by_mcp_without_the_users_yes(make_client):
    client, watcher, driver = make_client()
    token = _enable(client, allow_send=True)
    target, draft_id = _propose(client, token, watcher)
    watcher._on_message(_msg(target.thread_id, "Damien Battistella", "Finalement c'est bon."))
    r = _rpc(client, token, "tools/call", {"name": "send_draft", "arguments": {"draft_id": draft_id}})["result"]
    assert r["isError"] and "Rien n'a été envoyé" in r["content"][0]["text"] and "périmée" in r["content"][0]["text"]
    assert driver.typed == [] and any(d.id == draft_id for d in watcher.state.drafts)


def test_a_stale_reply_asks_and_says_why_when_the_client_can(make_client, monkeypatch):
    import mcp_server
    monkeypatch.setattr(mcp_server, "ELICIT_TIMEOUT", 5)
    client, watcher, driver = make_client()
    token = _enable(client, allow_send=True)
    sid, _ = _init(client, token, capabilities={"elicitation": {}})
    target, draft_id = _propose(client, token, watcher, sid)
    watcher._on_message(_msg(target.thread_id, "Damien Battistella", "Finalement c'est bon."))
    t, out, rid = _call_and_wait_for_question(client, token, sid, "send_draft", {"draft_id": draft_id})
    assert _post(client, token, {"jsonrpc": "2.0", "id": rid, "result": {"action": "accept", "content": {"confirm": True}}},
                 sid=sid).status_code == 202
    t.join(5)
    events = _events(out["r"].text)
    ask = next(e for e in events if e.get("method") == "elicitation/create")
    assert "nouveaux messages" in ask["params"]["message"]
    assert events[-1]["result"]["isError"] is False and driver.typed[-1][1] == "Je regarde."
