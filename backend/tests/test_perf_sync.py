"""Tests ciblés des optimisations de performance et synchronisation (Teams / Outlook)."""
from __future__ import annotations

import threading
import time

from drivers.outlook_mail import OutlookMailBridge
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver
from tests.test_web_api_watch import FakePage, GROUP, row


def test_outlook_bridge_next_commands_batches_pending_ops():
    b = OutlookMailBridge()
    b._last_poll = time.monotonic()
    results = []

    def call(op):
        results.append(b._rpc(op, timeout=5.0))

    t1 = threading.Thread(target=call, args=("maillist",))
    t2 = threading.Thread(target=call, args=("mailfolders",))
    t1.start()
    t2.start()
    # Attendre que les deux commandes soient en file
    deadline = time.monotonic() + 2.0
    while b._commands.qsize() < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    batch = b.next_commands(wait=1.0, limit=8)
    assert len(batch) == 2
    assert {c["op"] for c in batch} == {"maillist", "mailfolders"}
    for c in batch:
        b.deliver(c["id"], True, {"ok": True, "op": c["op"]})
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)
    assert len(results) == 2


def test_web_bridge_next_commands_batches_pending_ops():
    b = WebBridgeDriver()
    b._last_poll = time.monotonic()
    results = []

    def call(op):
        results.append(b._rpc(op, timeout=5.0))

    t1 = threading.Thread(target=call, args=("chatlist",))
    t2 = threading.Thread(target=call, args=("chatread",))
    t1.start()
    t2.start()
    deadline = time.monotonic() + 2.0
    while b._commands.qsize() < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    batch = b.next_commands(wait=1.0, limit=8)
    assert len(batch) == 2
    assert {c["op"] for c in batch} == {"chatlist", "chatread"}
    for c in batch:
        b.deliver(c["id"], True, {"ok": True, "op": c["op"]})
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)
    assert len(results) == 2


def test_outlook_mail_thread_runs_concurrently_with_isolated_truncated_flag():
    b = OutlookMailBridge()
    b._last_poll = time.monotonic()
    in_flight = []
    release = threading.Event()

    def relay():
        seen = 0
        while seen < 2:
            batch = b.next_commands(wait=2.0, limit=8)
            for cmd in batch:
                in_flight.append(cmd)
                seen += 1
        release.wait(2.0)
        for cmd in in_flight:
            cid = cmd["args"]["conversationId"]
            b.deliver(cmd["id"], True, {"ok": True, "messages": [{"id": cid, "conversation_id": cid, "body": cid}],
                                        "truncated": cid == "CONV-TRUNC-0001"})

    rt = threading.Thread(target=relay)
    rt.start()
    out = {}

    def read(cid):
        msgs = b.mail_thread(cid)
        out[cid] = (msgs[0]["body"], b.mail_thread_truncated())

    t1 = threading.Thread(target=read, args=("CONV-TRUNC-0001",))
    t2 = threading.Thread(target=read, args=("CONV-FULL-0002",))
    t1.start()
    t2.start()
    deadline = time.monotonic() + 2.0
    while len(in_flight) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert len(in_flight) == 2, "les deux lectures mail_thread doivent partir en parallèle"
    release.set()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)
    rt.join(timeout=2.0)
    assert out["CONV-TRUNC-0001"] == ("CONV-TRUNC-0001", True)
    assert out["CONV-FULL-0002"] == ("CONV-FULL-0002", False)


def test_web_api_skips_redundant_dom_items_when_chat_is_primed():
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    page.POLL_SECONDS = 2.0
    calls = 0
    orig_items = page._items

    def counted_items(deep=False):
        nonlocal calls
        calls += 1
        return orig_items(deep)

    page._items = counted_items
    d = WebApiDriver(page)
    d.watch_tick(lambda _: None)
    d.watch_tick(lambda _: None)
    d.watch_tick(lambda _: None)
    assert calls == 1, f"le DOM ne doit être relu qu'une fois dans la fenêtre de cache (lu {calls} fois)"
