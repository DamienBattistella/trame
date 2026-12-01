from __future__ import annotations

from models import IncomingMessage, Surface

DM_AUTO = "19:aa11@thread.v2"  # followed in auto mode in the sample config
DM = "19:bb22@thread.v2"


def _msg(thread_id: str, text: str = "Tu es dispo ?"):
    return IncomingMessage(thread_id=thread_id, sender="Sofia Marino", text=text, received_at="10:00",
                           surface=Surface.dm)


def test_auto_reply_updates_the_thread_and_shows_its_reflection(make_client):
    client, watcher, driver = make_client()
    watcher.cfg["reply"] = {**watcher.cfg.get("reply", {}), "auto_send_countdown_seconds": 0}
    before = watcher.state.thread_updates.get(DM_AUTO, 0)
    assert watcher._process(_msg(DM_AUTO)) == "sent"
    assert driver.typed and driver.typed[-1][0] == DM_AUTO
    # The open discussion sees its own reply without waiting for the next message.
    assert watcher.state.thread_updates[DM_AUTO] == before + 1
    run = watcher.reflections.snapshot()[0]
    assert run["action"] == "reply" and run["title"] == "Réponse à un message reçu"
    assert run["status"] == "done" and run["threadId"] == DM_AUTO and run["result"]
    assert any("Message reçu de Sofia Marino" in s["text"] for s in run["steps"])


def test_draft_reply_shows_its_reflection_without_touching_the_thread(make_client):
    _client, watcher, driver = make_client()
    before = watcher.state.thread_updates.get(DM, 0)
    assert watcher._process(_msg(DM), force_draft=True) == "draft"
    assert driver.typed == [] and watcher.state.thread_updates.get(DM, 0) == before
    assert watcher.reflections.snapshot()[0]["action"] == "reply"


def test_received_and_manual_sends_update_the_thread(make_client):
    client, watcher, _driver = make_client()
    watcher._on_message(_msg(DM, "Coucou"))
    after_received = watcher.state.thread_updates[DM]
    assert client.post("/api/threads/19%3Abb22%40thread.v2/send", json={"text": "Salut"}).json() == {"ok": True}
    assert watcher.state.thread_updates[DM] == after_received + 1
    assert client.get("/api/state").json()["thread_updates"][DM] == after_received + 1


def test_a_reread_without_the_message_just_sent_is_not_cached(make_client, monkeypatch):
    # Teams can list a sent message a moment after confirming it. A reread made in between
    # must not hide it for HISTORY_TTL: it is served, but the next request reads again.
    client, watcher, _driver = make_client()
    theirs = _msg(DM, "Tu as la capture ?")
    mine = IncomingMessage(thread_id=DM, sender="Moi", text="La voici", received_at="10:01", surface=Surface.dm,
                           from_me=True)
    reads = []

    def read(thread_id, name, last_n, purpose="Lecture"):
        reads.append(thread_id)
        return ([theirs] if len(reads) == 1 else [theirs, mine]), True

    monkeypatch.setattr(watcher, "_read_history_focused", read)
    assert client.post("/api/threads/19%3Abb22%40thread.v2/send", json={"text": "La voici"}).json() == {"ok": True}
    assert [m["text"] for m in watcher.thread_messages(DM)] == ["Tu as la capture ?"]
    assert DM not in watcher._thread_cache
    # Second read: the message is there, and this one is kept.
    assert [m["text"] for m in watcher.thread_messages(DM)] == ["Tu as la capture ?", "La voici"]
    assert DM in watcher._thread_cache and DM not in watcher._just_sent
    watcher.thread_messages(DM)
    assert len(reads) == 2


def test_a_reread_is_cached_again_once_the_wait_for_the_sent_message_is_over(make_client, monkeypatch):
    client, watcher, _driver = make_client()
    reads = []

    def read(thread_id, name, last_n, purpose="Lecture"):
        reads.append(thread_id)
        return [_msg(DM, "Tu as la capture ?")], True

    monkeypatch.setattr(watcher, "_read_history_focused", read)
    assert client.post("/api/threads/19%3Abb22%40thread.v2/send", json={"text": "La voici"}).json() == {"ok": True}
    watcher.thread_messages(DM)
    assert DM not in watcher._thread_cache
    at, text, names, known = watcher._just_sent[DM]
    watcher._just_sent[DM] = (at - watcher.JUST_SENT_TTL - 1, text, names, known)
    watcher.thread_messages(DM)
    watcher.thread_messages(DM)
    assert DM in watcher._thread_cache and len(reads) == 2


def test_an_older_message_with_the_same_words_does_not_stand_for_the_one_just_sent(make_client, monkeypatch):
    client, watcher, _driver = make_client()
    old = IncomingMessage(thread_id=DM, sender="Moi", text="ok je regarde", received_at="09:00", surface=Surface.dm,
                          from_me=True, id="m1")
    new = IncomingMessage(thread_id=DM, sender="Moi", text="ok", received_at="10:01", surface=Surface.dm,
                          from_me=True, id="m2")
    reads = []

    def read(thread_id, name, last_n, purpose="Lecture"):
        reads.append(thread_id)
        return ([old] if len(reads) < 3 else [old, new]), True

    monkeypatch.setattr(watcher, "_read_history_focused", read)
    watcher.thread_messages(DM)  # the conversation was open: "m1" is known before the send
    assert client.post("/api/threads/19%3Abb22%40thread.v2/send", json={"text": "ok"}).json() == {"ok": True}
    assert [m["id"] for m in watcher.thread_messages(DM)] == ["m1"]
    assert DM not in watcher._thread_cache
    assert [m["id"] for m in watcher.thread_messages(DM)] == ["m1", "m2"]
    assert DM in watcher._thread_cache
