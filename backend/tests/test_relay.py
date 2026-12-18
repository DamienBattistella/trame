"""Le relais des fenêtres cachées : WebSocket à part, silences tolérés, relance d'une page muette."""
from __future__ import annotations

import threading
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from drivers.outlook_mail import OutlookMailBridge
from drivers.web_bridge import BridgeUnavailable, WebBridgeDriver


def _ask(bridge, op, out, **kw):
    def run():
        try:
            out.append(bridge._rpc(op, **kw))
        except Exception as e:
            out.append(e)
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


def _silent(bridge, seconds, misses=5):
    bridge.relay_attached()
    bridge._answered = True
    bridge._misses = misses
    bridge._silent_since = time.monotonic() - seconds


@pytest.mark.parametrize("name", ["teams", "outlook"])
def test_socket_carries_commands_and_replies(make_client, name):
    driver = WebBridgeDriver()
    client, watcher, _ = make_client(driver=driver)
    bridge = driver if name == "teams" else watcher.outlook_mail
    with client.websocket_connect(f"/ws/relay/{name}") as ws:
        assert ws.receive_json() == {"hello": name}
        bridge._last_poll = time.monotonic()
        out: list = []
        t = _ask(bridge, "mailready", out, timeout=5)
        cmd = ws.receive_json()["commands"][0]
        assert cmd["op"] == "mailready"
        ws.send_text("pas du json")  # une trame illisible ne coupe pas le relais
        ws.send_json({"id": cmd["id"], "ok": True, "result": {"ready": True}})
        t.join(5)
        assert out == [{"ready": True}]


def test_socket_is_refused_when_nothing_to_relay(make_client):
    client, _w, _d = make_client()  # pilote de démonstration : pas de fenêtre Teams
    for name in ("teams", "autre"):
        with client.websocket_connect(f"/ws/relay/{name}") as ws:
            with pytest.raises(WebSocketDisconnect) as e:
                ws.receive_json()
            assert e.value.code == 4409


def test_command_taken_by_a_closed_socket_goes_to_the_next_one():
    b = WebBridgeDriver()
    b._last_poll = time.monotonic()
    out: list = []
    t = _ask(b, "ping", out, timeout=5)
    cmds = b.next_commands(2.0)
    b.requeue(cmds)
    again = b.next_commands(2.0)
    assert again == cmds
    b.deliver(again[0]["id"], True, {"ready": True})
    t.join(5)
    assert out == [{"ready": True}]


def test_timeout_says_where_the_command_was_lost():
    b = WebBridgeDriver()
    b._last_poll = time.monotonic()
    with pytest.raises(BridgeUnavailable, match="n'a pas relevé") as e:
        b._rpc("ping", timeout=0.05)
    assert e.value.silent and e.value.dispatched and b._misses == 0
    out: list = []
    t = _ask(b, "ping", out, timeout=0.3)
    cmd = b.next_commands(1.0)[0]
    t.join(3)
    assert "la page n'a pas répondu" in str(out[0]) and b._misses == 1
    b.deliver(cmd["id"], False, error="tard")  # même en retard, la page vit
    assert b._misses == 0 and b.silent_for() == 0


def test_one_silent_check_does_not_lose_teams(make_client):
    _c, w, _d = make_client()
    w.state.selftest_ok = True
    silent = {"ready": False, "silent": True, "error": "pas de réponse"}
    assert w.note_teams_status(silent) and w.note_teams_status(silent) and w.state.selftest_ok
    for _ in range(5):
        assert w.note_teams_status(silent, counts=False)  # les contrôles de l'interface ne comptent pas
    assert w.note_teams_status({"ready": True}) and w._ready_misses == 0
    assert [w.note_teams_status(silent) for _ in range(3)] == [True, True, False]
    assert w.state.selftest_ok is False
    assert any("connexion perdue" in l.text and "pas de réponse" in l.text for l in w.state.logs)
    w.note_teams_status({"ready": True})
    assert any("de coupure" in l.text for l in w.state.logs)


def test_page_that_answers_not_ready_counts_at_once(make_client):
    _c, w, _d = make_client()
    w.state.selftest_ok = True
    assert w.note_teams_status({"ready": False}) is False and w.state.selftest_ok is False


def test_restart_needs_a_long_silence_and_the_interface():
    b = WebBridgeDriver()
    _silent(b, 30)
    assert not b.should_restart()
    b._silent_since -= 60
    assert b.should_restart()
    b._answered = False  # jamais répondu : elle se charge peut-être encore
    assert not b.should_restart()
    b._answered = True
    b._misses = 1  # réveil du poste : l'horloge a bondi, un seul ordre perdu
    assert not b.should_restart()
    b._misses = 5
    b.relay_detached()
    assert not b.should_restart()


def test_restart_never_interrupts_a_write():
    b = WebBridgeDriver()
    _silent(b, 90)
    b._pending[1] = {"op": "chatevents"}
    assert b.should_restart()
    for op in ("type", "chatattach", "msgaction", "inconnue"):
        b._pending[2] = {"op": op}
        assert not b.should_restart()
    o = OutlookMailBridge()
    _silent(o, 90)
    o._pending[1] = {"op": "maildraft"}
    assert not o.should_restart()


def test_restart_is_asked_once_then_less_and_less():
    b = WebBridgeDriver()
    _silent(b, 90)
    b.request_restart()
    assert b.take_restart() and not b.take_restart()
    b._misses, b._silent_since = 9, time.monotonic() - 200
    assert not b.should_restart()  # la relance vient d'avoir lieu
    b._restart_at -= 121
    assert b.should_restart()


def test_slow_outlook_read_is_not_a_dead_page(monkeypatch):
    o = OutlookMailBridge()
    _silent(o, 90)
    monkeypatch.setattr(o, "_rpc", lambda op, timeout=None, **a: o.deliver(0, True, {"ready": True}))
    assert o.should_restart() and not o.page_is_silent()


def test_engine_asks_the_interface_to_restart_a_silent_window(make_client):
    driver = WebBridgeDriver()
    client, w, _ = make_client(driver=driver)
    with client.websocket_connect("/ws/relay/teams") as ws:
        assert ws.receive_json() == {"hello": "teams"}
        driver._answered, driver._misses, driver._silent_since = True, 5, time.monotonic() - 90
        w.restart_silent_pages()
        assert ws.receive_json() == {"control": "restart"}
        ws.send_json({"control": "restart", "done": False, "why": "un appel est en cours"})
        end = time.time() + 3
        while time.time() < end and not any("appel est en cours" in l.text for l in w.state.logs):
            time.sleep(0.02)
    texts = [l.text for l in w.state.logs]
    assert any("ne répond plus depuis" in t for t in texts) and any("non relancée (un appel est en cours)" in t for t in texts)
