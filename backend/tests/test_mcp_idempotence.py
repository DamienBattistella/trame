"""request_key : deux appels avec la même clé = un seul geste, même après un échec ou un envoi incertain."""
from __future__ import annotations
import json

import pytest

import mcp_requests as mr
from watcher import ActionError


def _ok(text="fait"):
    return {"content": [{"type": "text", "text": text}], "isError": False}


def _store(tmp_path, clock=None):
    return mr.RequestStore(lambda: tmp_path, **({"clock": clock} if clock else {}))


# --- magasin ---------------------------------------------------------------------------
def test_same_key_runs_once_and_replays_the_first_result(tmp_path):
    calls = []
    store = _store(tmp_path)
    first = store.run("a", "send_message", "k1", {"text": "x"}, lambda: calls.append(1) or _ok())
    again = store.run("a", "send_message", "k1", {"text": "x"}, lambda: calls.append(1) or _ok("autre"))
    assert calls == [1] and again["content"] == first["content"] and again["_meta"] == {"replayed": True}
    # Une autre clé, un autre assistant ou un autre outil : un autre geste.
    store.run("a", "send_message", "k2", {"text": "x"}, lambda: calls.append(2) or _ok())
    store.run("b", "send_message", "k1", {"text": "x"}, lambda: calls.append(3) or _ok())
    assert calls == [1, 2, 3]


def test_a_refusal_is_replayed_too(tmp_path):
    calls = []
    store = _store(tmp_path)
    refused = {"content": [{"type": "text", "text": "peut-être parti"}], "isError": True}
    store.run("a", "send_message", "k", {}, lambda: calls.append(1) or refused)
    assert store.run("a", "send_message", "k", {}, lambda: calls.append(1) or _ok())["isError"] and calls == [1]


def test_same_key_with_other_arguments_does_nothing(tmp_path):
    calls = []
    store = _store(tmp_path)
    store.run("a", "send_message", "k", {"text": "x"}, lambda: calls.append(1) or _ok())
    out = store.run("a", "send_message", "k", {"text": "y"}, lambda: calls.append(2) or _ok())
    assert out["isError"] and "autres arguments" in out["content"][0]["text"] and calls == [1]


def test_a_call_cut_by_a_stop_comes_back_uncertain_and_is_never_rerun(tmp_path):
    store = _store(tmp_path)
    seen = {}

    def crash():
        # Trame s'arrête pendant l'appel : un autre processus relit le fichier.
        seen["out"] = _store(tmp_path).run("a", "send_message", "k", {}, lambda: _ok("rejoué"))
        raise RuntimeError("arrêt")

    with pytest.raises(RuntimeError):
        store.run("a", "send_message", "k", {}, crash)
    assert seen["out"]["isError"] and "peut-être abouti" in seen["out"]["content"][0]["text"]
    out = _store(tmp_path).run("a", "send_message", "k", {}, lambda: _ok("rejoué"))
    assert out["isError"] and "peut-être abouti" in out["content"][0]["text"]


def test_keys_expire_and_the_store_stays_bounded(tmp_path, monkeypatch):
    now = [1000.0]
    store = _store(tmp_path, clock=lambda: now[0])
    calls = []
    store.run("a", "t", "k", {}, lambda: calls.append(1) or _ok())
    now[0] += mr.TTL + 1
    store.run("a", "t", "k", {}, lambda: calls.append(2) or _ok())
    assert calls == [1, 2]
    monkeypatch.setattr(mr, "MAX_ENTRIES", 3)
    for i in range(6):
        store.run("a", "t", f"n{i}", {}, _ok)
    assert len(json.loads((tmp_path / mr.FILE).read_text(encoding="utf-8"))["requests"]) == 3


@pytest.mark.parametrize("raw", ["", None, 12, "é" * 101])
def test_request_key_bounds(raw):
    with pytest.raises(mr.RequestKeyError):
        mr.check_key(raw)


# --- par MCP --------------------------------------------------------------------------
def _put(client, **mcp):
    return client.put("/api/settings", json={"mcp": mcp}).json()["settings"]["mcp"]


def _call(client, token, name, **args):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                     "params": {"name": name, "arguments": args}},
                       headers={"Authorization": f"Bearer {token}"}).json()["result"]


def test_propose_reply_with_the_same_key_lands_once(make_client):
    client, w, _d = make_client()
    token = _put(client, enabled=True, add_agent={"name": "A", "access": "prepare"})["agents"][-1]["token"]
    tid = w.state.watchlist[0].thread_id
    first = _call(client, token, "propose_reply", thread_id=tid, text="Je regarde.", request_key="r-1")
    w.state.drafts = [d for d in w.state.drafts if d.thread_id != tid or d.id == json.loads(first["content"][0]["text"])["draft_id"]]
    before = len(w.state.drafts)
    again = _call(client, token, "propose_reply", thread_id=tid, text="Je regarde.", request_key="r-1")
    assert again["content"] == first["content"] and again["_meta"]["replayed"] is True and len(w.state.drafts) == before
    bad = _call(client, token, "propose_reply", thread_id=tid, text="x", request_key="")
    assert bad["isError"] and "request_key invalide" in bad["content"][0]["text"]


def test_an_uncertain_send_is_never_redone_with_the_same_key(make_client, monkeypatch):
    client, w, driver = make_client()
    token = _put(client, enabled=True, add_agent={"name": "A", "access": "send"})["agents"][-1]["token"]
    tid = w.state.watchlist[0].thread_id
    sends = []

    def uncertain(*a, **k):
        sends.append(a)
        raise ActionError(409, "Envoi non confirmé : il est peut-être parti.", "maybe_sent")

    monkeypatch.setattr(w, "send_manual", uncertain)
    first = _call(client, token, "send_message", thread_id=tid, text="Bonjour", request_key="s-1")
    again = _call(client, token, "send_message", thread_id=tid, text="Bonjour", request_key="s-1")
    assert first["isError"] and again["isError"] and "peut-être parti" in again["content"][0]["text"]
    assert len(sends) == 1 and driver.typed == []
    # Une clé de lecture seule n'écrit rien, request_key ou pas.
    reader = _put(client, add_agent={"name": "L", "access": "read"})["agents"][-1]["token"]
    assert _call(client, reader, "send_message", thread_id=tid, text="x", request_key="s-2")["isError"] and len(sends) == 1


def test_write_tools_document_request_key_and_read_tools_do_not():
    import mcp_server
    for t in mcp_server.TOOLS:
        assert ("request_key" in t["inputSchema"]["properties"]) is (not t["annotations"].get("readOnlyHint")), t["name"]
