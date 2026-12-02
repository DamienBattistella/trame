"""Voie B : le pilote Outlook (canal op-poll/op-reply) et le choix de la source par le moteur."""
from __future__ import annotations

import threading
import time

import pytest

from drivers.outlook_mail import OutlookBridgeUnavailable, OutlookMailBridge


def _ready(bridge):
    """Le relais est « connecté » : sans ça, _rpc refuse aussitôt (pas de fenêtre)."""
    bridge._last_poll = time.monotonic()


def _serve(bridge, reply, wait=2.0):
    """Un faux relais : prend la prochaine commande et rend `reply(cmd)`."""
    cmd = bridge.next_command(wait)
    assert cmd is not None, "aucune commande reçue"
    bridge.deliver(cmd["id"], True, reply(cmd))
    return cmd


def test_rpc_round_trip_maps_outlook_items():
    b = OutlookMailBridge()
    _ready(b)
    msgs = [{"id": "AAMk1", "conversation_id": "CONV-abc-123", "subject": " Devis ", "from": {"name": "Ana", "address": "ana@ex.fr"},
             "received": "2026-12-01T08:00:00Z", "read": False, "sensitivity": "private", "importance": "high"}]
    served = {}
    t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: {"ok": True, "messages": msgs,
                                                                               "me": {"name": "Moi", "address": "moi@ex.fr"}, "can_send": False})))
    t.start()
    out = b.mail_list(50)
    t.join()
    assert served["cmd"]["op"] == "maillist" and served["cmd"]["args"] == {"top": 50}
    assert out[0]["subject"] == "Devis" and out[0]["sensitivity"] == "private" and out[0]["importance"] == "high"
    assert b.mail_me() == {"name": "Moi", "address": "moi@ex.fr"} and b.mail_can_send() is False


def test_thread_tracks_truncated_and_can_read_mail():
    b = OutlookMailBridge()
    _ready(b)
    assert b.can_read_mail is True
    t = threading.Thread(target=lambda: _serve(b, lambda c: {"ok": True, "messages": [{"id": "m", "conversation_id": "CONV-xyz-0001", "body": "Bonjour"}],
                                                              "truncated": True}))
    t.start()
    out = b.mail_thread("CONV-xyz-0001")
    t.join()
    assert out[0]["body"] == "Bonjour" and b.mail_thread_truncated() is True


def test_rpc_not_ready_when_relay_silent():
    b = OutlookMailBridge()
    with pytest.raises(OutlookBridgeUnavailable) as e:
        b.mail_list(50)
    assert e.value.reason == "not_ready"


def test_engine_picks_outlook_source_and_refuses_gestures(make_client):
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    # Par défaut : voie A (Teams).
    assert w._mail_source() == "teams" and w._mail_driver() is w.driver
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    assert w._mail_source() == "outlook" and w._mail_driver() is w.outlook_mail
    # La lecture passe maintenant par le canal Outlook : sans relais, « pas prête ».
    r = client.get("/api/mail")
    assert r.status_code == 503 and r.json()["code"] == "not_ready"
    # Déposer ou envoyer n'est pas encore écrit en voie B : refus clair, jamais un faux envoi.
    g = client.post("/api/mail/gesture", json={"action": "draft", "message_id": MID, "conversation_id": CONV, "text": "Bonjour"})
    assert g.status_code == 501 and g.json()["code"] == "voie_b_read_only" and driver.gestures == []
    assert "Déposer" in g.json()["error"]


def test_engine_archives_and_marks_read_through_outlook(make_client):
    """Voie B : archiver et marquer lu passent par la fenêtre Outlook web, pas par le pilote Teams."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    for action, extra, reply in (("archive", {}, {"ok": True, "moved_to": "AAMkMOVED1"}),
                                 ("read", {"read": True}, {"ok": True, "read": True})):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.post("/api/mail/gesture", json={"action": action, "message_id": MID, "conversation_id": CONV, **extra})
        t.join()
        assert r.status_code == 200, r.text
        cmd = served["cmd"]
        assert cmd["op"] == "mailgesture" and cmd["args"]["action"] == action
        assert cmd["args"]["id"] == MID and cmd["args"]["conversationId"] == CONV
    assert driver.gestures == []  # rien n'est passé par le pilote Teams


def test_op_poll_and_reply_routes_round_trip(make_client):
    """Les routes op-poll / op-reply servent bien le canal du pilote Outlook, de façon déterministe :
    on amorce le relais, l'op se met en file, op-poll la rend, op-reply délivre le résultat."""
    client, w, _d = make_client()
    b = w.outlook_mail
    b._last_poll = time.monotonic()  # relais « connecté » pour ce test
    got = {}

    def read():
        try:
            got["r"] = b.mail_list(50)
        except Exception as e:  # pragma: no cover
            got["r"] = e

    t = threading.Thread(target=read)
    t.start()
    time.sleep(0.2)  # laisser l'op se mettre en file avant le poll
    cmd = client.get("/api/outlook-web/op-poll").json().get("command")
    assert cmd and cmd["op"] == "maillist"
    client.post("/api/outlook-web/op-reply", json={"id": cmd["id"], "ok": True,
                "result": {"ok": True, "messages": [{"id": "m1", "conversation_id": "CONV-http-0001", "subject": "Hi"}],
                           "me": {"name": "", "address": "moi@ex.fr"}, "can_send": False}})
    t.join(timeout=5)
    out = got["r"]
    assert not isinstance(out, Exception), out
    assert out[0]["subject"] == "Hi"
