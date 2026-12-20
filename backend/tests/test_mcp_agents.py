"""Réglages › MCP : une clé, des droits et un historique par assistant."""
import json

import pytest

import config as cfgmod
from mcp_history import KEEP, McpHistory


def _put(client, **mcp):
    r = client.put("/api/settings", json={"mcp": mcp})
    assert r.status_code == 200, r.text
    return r.json()["settings"]["mcp"]


def _add(client, name, access):
    return _put(client, enabled=True, add_agent={"name": name, "access": access})["agents"][-1]


def _rpc(client, token, method, params=None, sid=None):
    headers = {"Authorization": f"Bearer {token}", **({"Mcp-Session-Id": sid} if sid else {})}
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}, headers=headers)


def _call(client, token, name, **args):
    return _rpc(client, token, "tools/call", {"name": name, "arguments": args}).json()["result"]


def _names(client, token):
    return {t["name"] for t in _rpc(client, token, "tools/list").json()["result"]["tools"]}


def test_each_agent_gets_its_own_rights(make_client):
    client, w, _d = make_client()
    reader, writer, sender = (_add(client, n, a) for n, a in (("Lecteur", "read"), ("Copilot", "prepare"), ("Jarvis", "send")))
    common = client.get("/api/settings").json()["settings"]["mcp"]["token"]
    assert len({reader["token"], writer["token"], sender["token"], common}) == 4
    assert "list_conversations" in _names(client, reader["token"])
    assert not {"propose_reply", "send_message", "set_paused"} & _names(client, reader["token"])
    assert "propose_reply" in _names(client, writer["token"]) and "send_message" not in _names(client, writer["token"])
    assert {"propose_reply", "send_message"} <= _names(client, sender["token"])
    # La clé commune garde son propre réglage.
    assert _names(client, common) == _names(client, writer["token"])
    # Le refus vaut aussi pour un outil appelé sans être listé.
    assert _call(client, reader["token"], "set_paused", paused=True)["isError"] and not w.state.paused
    tid = w.state.watchlist[0].thread_id
    assert _call(client, writer["token"], "send_message", thread_id=tid, text="x")["isError"]
    assert _call(client, writer["token"], "follow_conversation", thread_id=tid, mode="auto")["isError"]
    assert not _call(client, sender["token"], "follow_conversation", thread_id=tid, mode="auto")["isError"]


def test_rights_and_key_change_at_once_for_one_agent_only(make_client):
    client, _w, _d = make_client()
    a, b = _add(client, "A", "send"), _add(client, "B", "read")
    _put(client, update_agent={"id": a["id"], "access": "read"})
    assert "send_message" not in _names(client, a["token"])
    renewed = _put(client, update_agent={"id": a["id"], "regenerate_token": True})["agents"][0]
    assert renewed["access"] == "read" and renewed["token"] != a["token"]
    assert _rpc(client, a["token"], "ping").status_code == 401
    assert _rpc(client, renewed["token"], "ping").status_code == 200
    _put(client, remove_agent=a["id"])
    assert _rpc(client, renewed["token"], "ping").status_code == 401
    assert _rpc(client, b["token"], "ping").status_code == 200
    _put(client, enabled=False)
    assert _rpc(client, b["token"], "ping").status_code == 401


def test_bad_gestures_are_refused_without_change(make_client):
    client, _w, _d = make_client()
    _add(client, "Claude Code", "read")
    for gesture in ({"add_agent": {"name": "  claude   code "}}, {"add_agent": {"name": "   "}},
                    {"add_agent": {"name": "X", "access": "admin"}}, {"update_agent": {"id": "inconnu", "access": "send"}}):
        assert client.put("/api/settings", json={"mcp": gesture}).status_code == 422, gesture
    assert [a["name"] for a in client.get("/api/settings").json()["settings"]["mcp"]["agents"]] == ["Claude Code"]


def test_saving_settings_never_drops_an_agent_or_the_common_key(make_client):
    """Une mise à jour et tout autre réglage laissent les clés, même illisibles ou enrichies par une autre version."""
    path = cfgmod.CONFIG_PATH
    cfg = json.loads(path.read_text(encoding="utf-8"))
    agents = [{"id": "agent-1", "name": "Ancien", "token": "jeton-assez-long-1", "access": "prepare", "futur": 7},
              {"id": "agent-2", "access": "niveau-futur"}]
    cfg["mcp"] = {"enabled": True, "token": "jeton-deja-la", "allow_send": True, "agents": agents}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _w, _d = make_client()
    client.put("/api/settings", json={"mcp": {"lan": True}})
    client.put("/api/settings", json={"ui": {"notify_silent": True}})
    saved = json.loads(path.read_text(encoding="utf-8"))["mcp"]
    assert saved["agents"] == agents and saved["token"] == "jeton-deja-la" and saved["allow_send"] is True
    _put(client, update_agent={"id": "agent-1", "access": "read"})
    saved = json.loads(path.read_text(encoding="utf-8"))["mcp"]
    assert saved["agents"] == [{**agents[0], "access": "read"}, agents[1]]


def test_keys_are_never_shown_to_assistants(make_client):
    client, _w, _d = make_client()
    a, b = _add(client, "A", "read"), _add(client, "B", "send")
    for reply in (_call(client, a["token"], "get_settings"),
                  _rpc(client, a["token"], "resources/read", {"uri": "trame://settings"}).json()):
        text = json.dumps(reply)
        assert a["token"] not in text and b["token"] not in text


def test_a_session_belongs_to_the_key_that_opened_it(make_client):
    client, w, _d = make_client()
    a, b = _add(client, "A", "send"), _add(client, "B", "send")
    sid = _rpc(client, a["token"], "initialize", {"capabilities": {}}).headers["mcp-session-id"]
    tid = w.state.watchlist[0].thread_id
    stolen = _rpc(client, b["token"], "tools/call", {"name": "send_message", "arguments": {"thread_id": tid, "text": "x"}}, sid)
    assert stolen.json()["result"]["isError"] and "Session MCP inconnue" in stolen.json()["result"]["content"][0]["text"]
    client.delete("/mcp", headers={"Authorization": f"Bearer {b['token']}", "Mcp-Session-Id": sid})
    ok = _rpc(client, a["token"], "tools/call", {"name": "send_message", "arguments": {"thread_id": tid, "text": "x"}}, sid)
    assert "Session MCP inconnue" not in json.dumps(ok.json(), ensure_ascii=False)


def test_another_agent_cannot_answer_a_confirmation(make_client):
    import threading
    client, _w, _d = make_client()
    a, b = _add(client, "A", "send"), _add(client, "B", "read")
    slot = {"event": threading.Event(), "reply": None, "agent": a["id"]}
    client.app.state.mcp_pending["trame-q"] = slot
    reply = {"jsonrpc": "2.0", "id": "trame-q", "result": {"action": "accept"}}
    client.post("/mcp", json=reply, headers={"Authorization": f"Bearer {b['token']}"})
    assert slot["reply"] is None and not slot["event"].is_set()
    client.post("/mcp", json=reply, headers={"Authorization": f"Bearer {a['token']}"})
    assert slot["reply"] == reply


def test_history_is_per_agent_and_holds_no_content(make_client):
    client, w, _d = make_client()
    a, b = _add(client, "A", "read"), _add(client, "B", "read")
    tid = w.state.watchlist[0].thread_id
    _call(client, a["token"], "read_conversation", thread_id=tid)
    _call(client, a["token"], "send_message", thread_id=tid, text="texte-secret")
    _rpc(client, a["token"], "resources/read", {"uri": "trame://status"})
    calls = client.get("/api/mcp/history", params={"agent": a["id"]}).json()["calls"]
    assert [(c["tool"], c["ok"]) for c in calls] == [("trame://status", True), ("send_message", False), ("read_conversation", True)]
    assert client.get("/api/mcp/history", params={"agent": b["id"]}).json()["calls"] == []
    raw = (cfgmod.HOME / "mcp-history.jsonl").read_text(encoding="utf-8")
    assert "texte-secret" not in raw and tid not in raw


def test_history_survives_a_restart_and_stays_bounded(tmp_path):
    path = tmp_path / "h.jsonl"
    h = McpHistory(path)
    for i in range(KEEP * 2 + 1):
        h.record("a", f"t{i}", True)
    with path.open("a", encoding="utf-8") as f:
        f.write('{"coupé')
    again = McpHistory(path)
    assert again.last("a", 1)[0]["tool"] == f"t{KEEP * 2}"
    assert len(again.last("a", 10 ** 6)) == KEEP


@pytest.mark.parametrize("access,word", [("read", "lecture seule"), ("prepare", "Tu ne peux pas envoyer"), ("send", "L'envoi direct est autorisé")])
def test_instructions_say_what_this_agent_may_do(make_client, access, word):
    client, _w, _d = make_client()
    a = _add(client, "A", access)
    assert word in _rpc(client, a["token"], "initialize").json()["result"]["instructions"]
