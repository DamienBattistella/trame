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


def test_engine_picks_outlook_source(make_client):
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    # Par défaut : voie B (Outlook web) ; la voie A (Teams) seulement si elle est choisie.
    assert w._mail_source() == "outlook" and w._mail_driver() is w.outlook_mail
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    assert w._mail_source() == "teams" and w._mail_driver() is w.driver
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    assert w._mail_source() == "outlook" and w._mail_driver() is w.outlook_mail
    # La lecture passe maintenant par le canal Outlook : sans relais, « pas prête ».
    r = client.get("/api/mail")
    assert r.status_code == 503 and r.json()["code"] == "not_ready"
    # Sans relais, ouvrir une pièce jointe échoue aussi net, et jamais par le pilote Teams.
    r = client.get("/api/mail/attachment", params={"message_id": MID, "conversation_id": CONV, "attachment_id": "AAMkATTACH01"})
    assert r.status_code == 503 and driver.gestures == []


def test_engine_opens_received_attachment_through_outlook(make_client):
    """Voie B : une pièce jointe reçue s'ouvre par la fenêtre Outlook web (mail vérifié dans la
    page), et la liste des fichiers d'un fil remonte avec ses mails ; rien par le pilote Teams."""
    import base64
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    data = base64.b64encode(b"%PDF-1.4 devis").decode()
    served = {}
    t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: {"ok": True, "name": "Devis.pdf", "type": "application/pdf",
                                                                               "size": 14, "data": data}, wait=5.0)))
    t.start()
    r = client.get("/api/mail/attachment", params={"message_id": MID, "conversation_id": CONV, "attachment_id": "AAMkATTACH01"})
    t.join()
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Devis.pdf" and r.json()["data"] == data and r.json()["size"] == 14
    cmd = served["cmd"]
    assert cmd["op"] == "mailattachment"
    assert cmd["args"] == {"id": MID, "conversationId": CONV, "attachmentId": "AAMkATTACH01"}
    # Le fil rend les fichiers listés par la page (noms et tailles, jamais le contenu).
    files = [{"id": "AAMkATTACH01", "name": "Devis.pdf", "type": "application/pdf", "size": 14, "kind": "file"}]
    t = threading.Thread(target=lambda: _serve(b, lambda c: {"ok": True, "messages": [{"id": MID, "conversation_id": CONV, "body": "Ci-joint",
                                                                                        "attachments": True, "files": files}]}, wait=5.0))
    t.start()
    r = client.get("/api/mail/thread", params={"id": CONV})
    t.join()
    assert r.status_code == 200, r.text
    assert r.json()["messages"][0]["files"] == files
    assert driver.gestures == []


def test_engine_archives_and_marks_read_through_outlook(make_client):
    """Voie B : archiver et marquer lu passent par la fenêtre Outlook web, pas par le pilote Teams."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    for action, extra, reply in (("archive", {}, {"ok": True, "moved_to": "AAMkMOVED1"}),
                                 ("delete", {}, {"ok": True, "moved_to": "AAMkMOVED2"}),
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


def _gesture_via_outlook(client, b, body, reply):
    served = {}
    t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
    t.start()
    r = client.post("/api/mail/gesture", json=body)
    t.join()
    return r, served.get("cmd")


def test_engine_drafts_and_sends_through_outlook(make_client):
    """Voie B : déposer et envoyer une réponse passent par la fenêtre Outlook web, avec le texte,
    « répondre à tous », les destinataires confirmés et les fichiers ; rien par le pilote Teams."""
    from tests.test_mail import full_driver, raw, CONV, MID, PDF
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    ana = {"name": "Ana", "address": "ana@ex.fr"}
    r, cmd = _gesture_via_outlook(client, b, {
        "action": "draft", "message_id": MID, "conversation_id": CONV, "text": "Merci Ana", "reply_all": True,
        "attachments": [{"name": "Devis.pdf", "type": "application/pdf", "data": PDF}],
    }, {"ok": True, "to": [ana], "cc": [], "files": ["Devis.pdf"],
        "web_link": "https://outlook.cloud.microsoft/mail/deeplink/compose/AAMk"})
    assert r.status_code == 200, r.text
    assert cmd["op"] == "mailgesture" and cmd["args"]["action"] == "draft" and cmd["args"]["all"] is True
    assert cmd["args"]["text"] == "Merci Ana" and cmd["args"]["files"][0]["name"] == "Devis.pdf"
    assert r.json()["web_link"].startswith("https://outlook.cloud.microsoft/") and r.json()["files"] == ["Devis.pdf"]
    r, cmd = _gesture_via_outlook(client, b, {
        "action": "send", "message_id": MID, "conversation_id": CONV, "text": "Merci Ana", "expect": ["Ana@ex.fr"],
    }, {"ok": True, "sent": True, "to": [ana], "cc": []})
    assert r.status_code == 200 and r.json()["sent"] is True, r.text
    assert cmd["args"]["action"] == "send" and cmd["args"]["expect"] == ["ana@ex.fr"]
    assert driver.gestures == []  # rien n'est passé par le pilote Teams


def test_engine_outlook_send_failures_say_outlook_and_never_replay(make_client):
    """Voie B : un envoi sans réponse est « non confirmé » (Outlook web, pas Teams), un écart de
    destinataires est refusé avec le brouillon laissé, et un fichier trop lourd ne part pas."""
    from tests.test_mail import full_driver, raw, CONV, MID
    import base64
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    send = {"action": "send", "message_id": MID, "conversation_id": CONV, "text": "Ok", "expect": ["ana@ex.fr"]}
    # La page ne répond pas : peut-être parti, jamais « non envoyé ».
    b.RPC_TIMEOUT = 0.3
    orig = b._mail_call
    b._mail_call = lambda op, timeout=30, **a: orig(op, timeout=0.3, **a)
    t = threading.Thread(target=lambda: b.next_command(5.0))  # prise, jamais rendue
    t.start()
    r = client.post("/api/mail/gesture", json=send)
    t.join()
    assert r.status_code == 409 and r.json()["code"] == "uncertain", r.text
    assert "Outlook web" in r.json()["error"] and "Teams" not in r.json()["error"]
    b._mail_call = orig
    # Outlook vise d'autres destinataires : refus net, le brouillon reste.
    r, _cmd = _gesture_via_outlook(client, b, send, {"ok": False, "reason": "recipients_changed", "draft_left": True,
                                                    "error": "Outlook adresse cette réponse à d'autres destinataires"})
    assert r.status_code == 409 and r.json()["code"] == "recipients_changed", r.text
    assert "Le brouillon reste dans Outlook" in r.json()["error"]
    # Plus de 3 Mo : refusé avant tout appel à la page.
    big = base64.b64encode(b"%PDF-1.4 " + b"x" * (3 * 1024 * 1024)).decode()
    r = client.post("/api/mail/gesture", json={**send, "action": "draft", "attachments": [{"name": "Gros.pdf", "type": "application/pdf", "data": big}]})
    assert r.status_code == 413 and "Gros.pdf" in r.json()["error"], r.text
    assert b.next_command(0.1) is None and driver.gestures == []


def test_outlook_can_send_follows_the_page():
    """« Envoyer » n'est proposé en voie B que si la page voit Mail.Send dans le jeton d'Outlook."""
    b = OutlookMailBridge()
    _ready(b)
    assert b.mail_can_send() is False
    t = threading.Thread(target=lambda: _serve(b, lambda c: {"ok": True, "ready": True, "can_send": True}))
    t.start()
    assert b.mail_ready() == {"ready": True, "can_send": True}
    t.join()
    assert b.mail_can_send() is True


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


def test_delete_refused_with_teams_source(make_client):
    """Supprimer n'existe que par Outlook web : avec la source Teams, refus net, rien ne part."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/mail/gesture", json={"action": "delete", "message_id": MID, "conversation_id": CONV})
    assert r.status_code == 501 and driver.gestures == []
