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


def test_engine_requests_html_only_for_the_reading_pane(make_client):
    from tests.test_mail import CONV

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    bridge = watcher.outlook_mail
    _ready(bridge)
    table = "<table><tr><td>Version actuelle</td><td>Fabric</td></tr></table>"
    served = {}
    def reply(cmd):
        return {"ok": True, "messages": [{"id": "m", "body": "Version actuelle Fabric", "body_html": table}]}
    for rich in (True, False):
        relay = threading.Thread(target=lambda: served.update(cmd=_serve(bridge, reply)))
        relay.start()
        response = client.get("/api/mail/thread", params={"id": CONV, "rich": str(rich).lower()})
        relay.join()
        assert response.status_code == 200
        assert served["cmd"]["args"].get("rich", False) is rich
        assert response.json()["messages"][0].get("body_html") == (table if rich else None)


def test_inline_images_reach_the_reading_pane_only_when_valid(make_client):
    from tests.test_mail import CONV

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    bridge = watcher.outlook_mail
    _ready(bridge)
    png = "data:image/png;base64,iVBORw0KGgo="
    images = {"Image001.png@01DB": png, "evil.svg@01DB": "data:image/svg+xml;base64,PHN2Zz4=",
              "remote@01DB": "https://evil.example/x.png", "with space": png, "huge@01DB": "data:image/png;base64," + "A" * 1_500_000}
    def reply(cmd):
        return {"ok": True, "messages": [{"id": "m", "body": "", "body_html": '<img src="cid:image001.png@01DB">', "images": images}]}
    relay = threading.Thread(target=lambda: _serve(bridge, reply))
    relay.start()
    response = client.get("/api/mail/thread", params={"id": CONV, "rich": "true"})
    relay.join()
    assert response.status_code == 200
    assert response.json()["messages"][0]["images"] == {"image001.png@01db": png}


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
    client.put("/api/settings", json={"ui": {"mail_source": "outlook", "mail_signature": "Camille\nSupport"}})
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
    assert cmd["args"]["signature"] == "Camille\nSupport"
    assert r.json()["web_link"].startswith("https://outlook.cloud.microsoft/") and r.json()["files"] == ["Devis.pdf"]
    r, cmd = _gesture_via_outlook(client, b, {
        "action": "send", "message_id": MID, "conversation_id": CONV, "text": "Merci Ana", "expect": ["Ana@ex.fr"],
    }, {"ok": True, "sent": True, "to": [ana], "cc": []})
    assert r.status_code == 200 and r.json()["sent"] is True, r.text
    assert cmd["args"]["action"] == "send" and cmd["args"]["expect"] == ["ana@ex.fr"]
    assert cmd["args"]["signature"] == "Camille\nSupport"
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


def test_engine_deletes_and_flags_through_outlook(make_client):
    """Voie B : supprimer (Éléments supprimés) et l'indicateur de suivi passent par Outlook web ;
    avec la source Teams, ces gestes sont refusés avant tout appel."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    for action in ("delete", "flag"):
        r = client.post("/api/mail/gesture", json={"action": action, "message_id": MID, "conversation_id": CONV})
        assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    assert driver.gestures == []
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    r, cmd = _gesture_via_outlook(client, b, {"action": "delete", "message_id": MID, "conversation_id": CONV},
                                  {"ok": True, "moved_to": "AAMkDELETED1"})
    assert r.status_code == 200, r.text
    assert cmd["args"]["action"] == "delete" and cmd["args"]["id"] == MID
    r, cmd = _gesture_via_outlook(client, b, {"action": "flag", "message_id": MID, "conversation_id": CONV, "flagged": False},
                                  {"ok": True, "flagged": False})
    assert r.status_code == 200 and r.json()["flagged"] is False, r.text
    assert cmd["args"]["action"] == "flag" and cmd["args"]["flagged"] is False
    assert driver.gestures == []


def test_engine_forwards_through_outlook_to_the_typed_addresses_only(make_client):
    """Voie B : un transfert part aux adresses saisies (en minuscules, dédoublonnées) ; un envoi
    exige que les adresses confirmées soient les mêmes, et une adresse illisible n'appelle rien."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    bob = {"name": "", "address": "bob@ex.fr"}
    r, cmd = _gesture_via_outlook(client, b, {"action": "draft", "message_id": MID, "conversation_id": CONV, "text": "Pour info",
                                              "forward_to": ["Bob@ex.fr", "bob@ex.fr"]},
                                  {"ok": True, "to": [bob], "cc": [], "web_link": ""})
    assert r.status_code == 200, r.text
    assert cmd["args"]["forward"] is True and cmd["args"]["to"] == ["bob@ex.fr"] and cmd["args"]["text"] == "Pour info"
    r, cmd = _gesture_via_outlook(client, b, {"action": "send", "message_id": MID, "conversation_id": CONV, "text": "Pour info",
                                              "forward_to": ["bob@ex.fr"], "expect": ["bob@ex.fr"]},
                                  {"ok": True, "sent": True, "to": [bob], "cc": []})
    assert r.status_code == 200 and r.json()["sent"] is True, r.text
    assert cmd["args"]["forward"] is True and cmd["args"]["expect"] == ["bob@ex.fr"]
    for bad in ({"forward_to": ["pas une adresse"]}, {"forward_to": ["bob@ex.fr"], "expect": ["ana@ex.fr"], "action": "send"},
                {"forward_to": ["bob@ex.fr"], "action": "archive"}):
        r = client.post("/api/mail/gesture", json={"action": "draft", "message_id": MID, "conversation_id": CONV, "text": "x", **bad})
        assert r.status_code == 422, r.text
    assert b.next_command(0.1) is None and driver.gestures == []


def test_engine_reads_mail_photos_through_outlook_and_caches_them(make_client):
    """Photos des personnes des mails : lues par Outlook web, seules les images JPEG/PNG gardées,
    « pas de photo » retenu ; une seconde demande ne rappelle pas la page."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/mail/photos", json={"addresses": ["ana@ex.fr"]})
    assert r.status_code == 200 and r.json()["available"] is False and r.json()["photos"] == {}
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    jpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    served = {}
    t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: {"ok": True, "photos": {
        "ana@ex.fr": jpeg, "bob@ex.fr": None, "eve@ex.fr": "data:text/html;base64,PHNjcmlwdD4="}}, wait=5.0)))
    t.start()
    r = client.post("/api/mail/photos", json={"addresses": ["Ana@ex.fr", "bob@ex.fr", "eve@ex.fr", "zoe@ex.fr", "nope"]})
    t.join()
    assert r.status_code == 200, r.text
    assert served["cmd"]["op"] == "mailphotos"
    assert served["cmd"]["args"]["addresses"] == ["ana@ex.fr", "bob@ex.fr", "eve@ex.fr", "zoe@ex.fr"]
    assert r.json()["photos"] == {"ana@ex.fr": jpeg, "bob@ex.fr": None}
    # Déjà connues (photo ou absence) : pas de nouvel appel ; eve et zoe (illisible, non lue) seront redemandées plus tard.
    r = client.post("/api/mail/photos", json={"addresses": ["ana@ex.fr", "bob@ex.fr"]})
    assert r.json()["photos"] == {"ana@ex.fr": jpeg, "bob@ex.fr": None}
    assert b.next_command(0.1) is None


def test_outlook_meeting_invite_is_cleaned_and_kept_on_the_mail():
    """Une invitation : genre, créneau UTC, lieu, organisateur, ma réponse, conflits et agenda
    gardés ; un lien Teams étranger, une heure hors format ou un genre inconnu sont jetés."""
    b = OutlookMailBridge()
    _ready(b)
    invite = {"kind": "request", "start": "2026-12-11T10:00:00Z", "end": "2026-12-11T11:00:00Z", "location": " Réunion  Teams ",
              "organizer": {"name": "Edouard", "address": "edouard@ex.fr"}, "response": "none", "conflicts": 2,
              "join_url": "https://teams.microsoft.com/l/meetup-join/19%3ameeting", "show_as": "tentative",
              "agenda": [{"subject": "Partage", "start": "2026-12-11T10:00:00Z", "end": "2026-12-11T11:00:00Z", "self": True},
                         {"subject": "Bad", "start": "demain", "end": "2026-12-11T11:00:00Z"}]}
    msgs = [
        {"id": "AAMk1", "conversation_id": "CONV-abc-123", "subject": "Partage", "meeting": invite},
        {"id": "AAMk2", "conversation_id": "CONV-abc-124", "subject": "Piège",
         "meeting": {**invite, "join_url": "https://evil.example/teams", "start": "11/12/2026", "conflicts": True, "response": "boss"}},
        {"id": "AAMk3", "conversation_id": "CONV-abc-125", "subject": "Inconnu", "meeting": {"kind": "party"}},
        {"id": "AAMk4", "conversation_id": "CONV-abc-126", "subject": "Annulé : x", "meeting": {"kind": "cancelled"}},
    ]
    t = threading.Thread(target=lambda: _serve(b, lambda c: {"ok": True, "messages": msgs, "me": {"name": "", "address": "moi@ex.fr"}}))
    t.start()
    out = b.mail_list(50)
    t.join()
    m = out[0]["meeting"]
    assert m["kind"] == "request" and m["start"] == "2026-12-11T10:00:00Z" and m["location"] == "Réunion Teams"
    assert m["organizer"] == {"name": "Edouard", "address": "edouard@ex.fr"} and m["conflicts"] == 2 and m["show_as"] == "tentative"
    assert m["join_url"].startswith("https://teams.microsoft.com/") and [e["subject"] for e in m["agenda"]] == ["Partage"]
    bad = out[1]["meeting"]
    assert bad["join_url"] == "" and bad["start"] == "" and bad["conflicts"] is None and bad["response"] == "none"
    assert "meeting" not in out[2]
    assert out[3]["meeting"] == {"kind": "cancelled"}


def test_engine_responds_to_an_invite_through_outlook_only(make_client):
    """Répondre à une invitation : voie B seulement, réponse et « prévenir l'organisateur » transmis
    avec le mot ; sans réponse valable, rien ne part ; une réponse perdue est « non confirmée »."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    body = {"action": "respond", "message_id": MID, "conversation_id": CONV, "response": "accept"}
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/mail/gesture", json=body)
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    r = client.post("/api/mail/gesture", json={**body, "response": None})
    assert r.status_code == 422, r.text
    r = client.post("/api/mail/gesture", json={**body, "action": "read"})
    assert r.status_code == 422, r.text
    assert b.next_command(0.1) is None
    r, cmd = _gesture_via_outlook(client, b, {**body, "response": "tentative", "send_response": False, "text": "Je confirme lundi"},
                                  {"ok": True, "response": "tentative"})
    assert r.status_code == 200 and r.json()["response"] == "tentative", r.text
    assert cmd["args"]["action"] == "respond" and cmd["args"]["response"] == "tentative"
    assert cmd["args"]["sendResponse"] is False and cmd["args"]["text"] == "Je confirme lundi"
    r, _cmd = _gesture_via_outlook(client, b, body, {"ok": True, "response": "accepted", "response_requested": False})
    assert r.status_code == 200 and r.json()["response_requested"] is False, r.text
    # Outlook ne montre pas la réponse : « non confirmée », jamais rejouée.
    r, _cmd = _gesture_via_outlook(client, b, body, {"ok": False, "reason": "uncertain", "error": "Outlook ne montre pas encore la réponse"})
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "non confirmée" in r.json()["error"], r.text
    # La page ne répond pas : l'organisateur a peut-être été prévenu.
    orig = b._mail_call
    b._mail_call = lambda op, timeout=30, **a: orig(op, timeout=0.3, **a)
    t = threading.Thread(target=lambda: b.next_command(5.0))
    t.start()
    r = client.post("/api/mail/gesture", json=body)
    t.join()
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "agenda" in r.json()["error"], r.text
    b._mail_call = orig
    assert driver.gestures == []


def test_engine_responds_to_an_invite_from_the_calendar_through_outlook_only(make_client):
    """Répondre depuis le calendrier : par l'id de l'événement, voie B seulement, réponse et
    « prévenir l'organisateur » transmis ; id ou réponse illisible, rien ne part ; une réponse
    perdue est « non confirmée », jamais rejouée."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    eid = "AAMkADEvent-occurrence_123="
    body = {"event_id": eid, "response": "accept", "subject": "Atelier parcours patient"}

    def via(body, reply):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.post("/api/calendar/respond", json=body)
        t.join()
        return r, served.get("cmd")

    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/calendar/respond", json=body)
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    assert client.post("/api/calendar/respond", json={**body, "response": "maybe"}).status_code == 422
    assert client.post("/api/calendar/respond", json={**body, "event_id": "../events"}).status_code == 422
    assert b.next_command(0.1) is None
    r, cmd = via({**body, "response": "tentative", "send_response": False, "text": "Je confirme lundi"},
                 {"ok": True, "response": "tentative", "response_requested": True})
    assert r.status_code == 200 and r.json()["response"] == "tentative", r.text
    assert cmd["op"] == "calendarrespond"
    assert cmd["args"] == {"eventId": eid, "response": "tentative", "sendResponse": False, "text": "Je confirme lundi"}
    r, _cmd = via(body, {"ok": True, "response": "accepted", "response_requested": False})
    assert r.status_code == 200 and r.json() == {"ok": True, "response": "accepted", "response_requested": False}, r.text
    r, _cmd = via(body, {"ok": False, "reason": "error", "error": "tu organises cette réunion : rien à accepter"})
    assert r.status_code >= 400 and "organises" in r.json()["error"], r.text
    r, _cmd = via(body, {"ok": False, "reason": "uncertain", "error": "Outlook ne montre pas encore la réponse"})
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "non confirmée" in r.json()["error"], r.text
    # La page ne répond pas : l'organisateur a peut-être été prévenu.
    orig = b._mail_call
    b._mail_call = lambda op, timeout=30, **a: orig(op, timeout=0.3, **a)
    t = threading.Thread(target=lambda: b.next_command(5.0))
    t.start()
    r = client.post("/api/calendar/respond", json=body)
    t.join()
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "agenda" in r.json()["error"], r.text
    b._mail_call = orig
    assert driver.gestures == []


def test_engine_reads_calendar_category_names_and_colors(make_client, monkeypatch):
    client, w, _ = make_client()
    payload = {"ok": True, "categories": [{"name": "Projet R&D", "color": "preset7"}]}
    seen = []

    def reply(op, **args):
        seen.append(op)
        return payload

    monkeypatch.setattr(w.outlook_mail, "_mail_call", reply)
    res = client.get("/api/calendar/categories")
    assert res.status_code == 200 and res.json() == payload
    assert seen == ["calendarcategories"]


def test_engine_creates_an_event_from_the_calendar_through_outlook_only(make_client):
    """« Nouvelle réunion » : voie B seulement, créneau et participants transmis tels quels ;
    titre, créneau ou adresse illisible, rien ne part ; une création perdue est « non
    confirmée », jamais rejouée."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    body = {"subject": "Point projet", "start": "2099-12-11T14:00:00Z", "end": "2099-12-11T14:30:00Z",
            "attendees": [{"address": "hugo@ex.fr", "name": "Hugo Lefèvre"}, {"address": "lea@ex.fr", "optional": True}],
            "online": True, "location": "Salle 3", "text": "Ordre du jour"}

    def via(body, reply):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.post("/api/calendar/create", json=body)
        t.join()
        return r, served.get("cmd")

    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/calendar/create", json=body)
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    assert client.post("/api/calendar/create", json={**body, "subject": ""}).status_code == 422
    assert client.post("/api/calendar/create", json={**body, "start": "demain"}).status_code == 422
    assert client.post("/api/calendar/create", json={**body, "attendees": [{"address": "pas une adresse"}]}).status_code == 422
    assert client.post("/api/calendar/create", json={**body, "categories": [""]}).status_code == 422
    assert b.next_command(0.1) is None
    r, cmd = via(body, {"ok": True, "event_id": "AAMkNEWEVENT01", "join_url": "https://teams.microsoft.com/l/meetup-join/x", "invited": 2})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "event_id": "AAMkNEWEVENT01", "join_url": "https://teams.microsoft.com/l/meetup-join/x", "invited": 2}
    assert cmd["op"] == "calendarcreate"
    assert cmd["args"] == {"subject": "Point projet", "start": "2099-12-11T14:00:00Z", "end": "2099-12-11T14:30:00Z",
                           "attendees": [{"address": "hugo@ex.fr", "name": "Hugo Lefèvre", "optional": False},
                                         {"address": "lea@ex.fr", "name": "", "optional": True}],
                           "online": True, "place": "Salle 3", "text": "Ordre du jour", "private": False, "categories": []}
    r, cmd = via({**body, "private": True, "categories": ["Projet R&D", "Client"]},
                 {"ok": True, "event_id": "AAMkNEWEVENT01"})
    assert r.status_code == 200, r.text
    assert cmd["args"]["private"] is True and cmd["args"]["categories"] == ["Projet R&D", "Client"]
    r, _cmd = via(body, {"ok": False, "reason": "uncertain", "error": "Outlook n'a pas confirmé la création"})
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "non confirmée" in r.json()["error"], r.text
    r, _cmd = via(body, {"ok": False, "reason": "forbidden", "error": "événement non créé : Outlook refuse (403)"})
    assert r.status_code >= 400 and "403" in r.json()["error"], r.text
    # La page ne répond pas : l'invitation est peut-être partie.
    orig = b._mail_call
    b._mail_call = lambda op, timeout=30, **a: orig(op, timeout=0.3, **a)
    t = threading.Thread(target=lambda: b.next_command(5.0))
    t.start()
    r = client.post("/api/calendar/create", json=body)
    t.join()
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "agenda" in r.json()["error"], r.text
    b._mail_call = orig


def test_engine_updates_and_cancels_my_meeting_through_outlook_only(make_client):
    """Modifier ou annuler une réunion que j'organise : voie B seulement ; seuls les champs
    présents partent ; id, créneau ou adresse illisible, rien ne part ; jamais rejouée."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    update = {"event_id": "AAMkMINE00001", "start": "2099-12-11T15:00:00Z", "end": "2099-12-11T15:30:00Z",
              "add_attendees": [{"address": "nora@ex.fr", "name": "Nora Petit"}], "remove_attendees": ["Léa Roux"],
              "label": "Point projet"}
    cancel = {"event_id": "AAMkMINE00001", "text": "Reporté à janvier", "label": "Point projet"}

    def via(path, body, reply):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.post(path, json=body)
        t.join()
        return r, served.get("cmd")

    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    for path, body in (("/api/calendar/update", update), ("/api/calendar/cancel", cancel)):
        r = client.post(path, json=body)
        assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    assert client.post("/api/calendar/update", json={**update, "event_id": "../me/x"}).status_code == 422
    assert client.post("/api/calendar/update", json={**update, "start": "demain"}).status_code == 422
    assert client.post("/api/calendar/update", json={**update, "subject": " "}).status_code == 422
    assert client.post("/api/calendar/update", json={**update, "add_attendees": [{"address": "Nora"}]}).status_code == 422
    assert client.post("/api/calendar/cancel", json={**cancel, "event_id": "../me/x"}).status_code == 422
    assert b.next_command(0.1) is None
    r, cmd = via("/api/calendar/update", update, {"ok": True, "changed": ["start", "end", "attendees", "<b>"], "notified": 2})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "changed": ["start", "end", "attendees"], "notified": 2}
    assert cmd["op"] == "calendarupdate"
    assert cmd["args"] == {"eventId": "AAMkMINE00001", "start": "2099-12-11T15:00:00Z", "end": "2099-12-11T15:30:00Z",
                           "addAttendees": [{"address": "nora@ex.fr", "name": "Nora Petit", "optional": False}],
                           "removeAttendees": ["Léa Roux"]}
    r, cmd = via("/api/calendar/cancel", cancel, {"ok": True, "notified": 2, "deleted": False})
    assert r.status_code == 200 and r.json() == {"ok": True, "notified": 2, "deleted": False}, r.text
    assert cmd["op"] == "calendarcancel" and cmd["args"] == {"eventId": "AAMkMINE00001", "text": "Reporté à janvier", "scope": "this"}
    r, cmd = via("/api/calendar/cancel", {**cancel, "scope": "following"}, {"ok": True, "notified": 2, "deleted": False})
    assert r.status_code == 200 and cmd["args"]["scope"] == "following", r.text
    r, _cmd = via("/api/calendar/cancel", cancel, {"ok": False, "reason": "error", "error": "seul l'organisateur peut modifier ou annuler cette réunion"})
    assert r.status_code >= 400 and "organisateur" in r.json()["error"], r.text
    r, _cmd = via("/api/calendar/update", update, {"ok": False, "reason": "uncertain", "error": "Outlook ne montre pas encore la modification"})
    assert r.status_code == 409 and r.json()["code"] == "uncertain", r.text
    # La page ne répond pas : l'annulation est peut-être partie.
    orig = b._mail_call
    b._mail_call = lambda op, timeout=30, **a: orig(op, timeout=0.3, **a)
    t = threading.Thread(target=lambda: b.next_command(5.0))
    t.start()
    r = client.post("/api/calendar/cancel", json=cancel)
    t.join()
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "agenda" in r.json()["error"], r.text
    b._mail_call = orig


def test_engine_reads_availability_through_outlook_only(make_client):
    """Assistant de planification : voie B seulement, plage et adresses vérifiées avant l'appel,
    seuls l'état et les horaires reviennent."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    body = {"addresses": ["hugo@ex.fr"], "start": "2099-12-11T07:00:00Z", "end": "2099-12-11T19:00:00Z"}

    def via(body, reply):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.post("/api/calendar/schedule", json=body)
        t.join()
        return r, served.get("cmd")

    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/calendar/schedule", json=body)
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only", r.text
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    assert client.post("/api/calendar/schedule", json={**body, "start": "demain"}).status_code == 422
    assert client.post("/api/calendar/schedule", json={**body, "addresses": ["Hugo"]}).status_code == 422
    assert client.post("/api/calendar/schedule", json={**body, "interval": 20}).status_code == 422
    assert b.next_command(0.1) is None
    r, cmd = via(body, {"ok": True, "interval": 30, "people": [
        {"address": "moi@ex.fr", "me": True, "view": ["free", "busy", "weird"],
         "working_hours": {"days": ["monday", "noday"], "start": "08:30", "end": "17:30", "time_zone": "Romance Standard Time"},
         "items": [{"status": "busy", "start": "2099-12-11T07:30:00Z", "end": "2099-12-11T08:00:00Z", "subject": "x"}]},
        {"address": "hugo@ex.fr", "error": "agenda non partagé", "view": [], "items": []},
        {"address": "pas une adresse"},
    ]})
    assert r.status_code == 200, r.text
    assert cmd["op"] == "calendarschedule"
    assert cmd["args"] == {"addresses": ["hugo@ex.fr"], "start": "2099-12-11T07:00:00Z", "end": "2099-12-11T19:00:00Z", "interval": 30}
    assert r.json() == {"ok": True, "interval": 30, "people": [
        {"address": "moi@ex.fr", "me": True, "error": "", "view": ["free", "busy"],
         "working_hours": {"days": ["monday"], "start": "08:30", "end": "17:30", "time_zone": "Romance Standard Time"},
         "items": [{"status": "busy", "start": "2099-12-11T07:30:00Z", "end": "2099-12-11T08:00:00Z"}]},
        {"address": "hugo@ex.fr", "me": False, "working_hours": None, "error": "agenda non partagé", "view": [], "items": []},
    ]}
    r, _cmd = via(body, {"ok": False, "reason": "forbidden", "error": "disponibilités illisibles : Outlook refuse (403)"})
    assert r.status_code == 403 and "403" in r.json()["error"], r.text


def test_engine_downloads_whole_mail_as_eml_through_outlook(make_client):
    """Voie B : le mail entier (MIME) se lit par la fenêtre Outlook web, à la demande ; refusé
    net par la voie A, et un contenu illisible ou vide n'atteint jamais l'interface."""
    import base64
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    data = base64.b64encode(b"Subject: Caf\xe9\r\n\r\nbonjour").decode()
    for reply, status in (({"ok": True, "subject": " Récap ", "size": 1, "data": data}, 200),
                          ({"ok": True, "subject": "x", "data": "pas du base64 !"}, 502),
                          ({"ok": True, "subject": "x", "data": ""}, 502)):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(b, lambda c: reply, wait=5.0)))
        t.start()
        r = client.get("/api/mail/mime", params={"message_id": MID, "conversation_id": CONV})
        t.join()
        assert served["cmd"]["op"] == "mailmime" and served["cmd"]["args"] == {"id": MID, "conversationId": CONV}
        if status == 200:
            assert r.status_code == 200, r.text
            assert r.json()["data"] == data and r.json()["subject"] == "Récap" and r.json()["size"] == 24
        else:
            assert r.status_code >= 400 and "data" not in r.json()
    r = client.get("/api/mail/mime", params={"message_id": "x'", "conversation_id": CONV})
    assert r.status_code == 422
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.get("/api/mail/mime", params={"message_id": MID, "conversation_id": CONV})
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only" and driver.gestures == []


def _empty_via_outlook(client, b, body, replies):
    """Un faux relais qui sert une réponse par commande « mailempty », dans l'ordre."""
    cmds = []

    def serve():
        for reply in replies:
            cmds.append(_serve(b, lambda c, reply=reply: reply, wait=5.0))

    t = threading.Thread(target=serve)
    t.start()
    r = client.post("/api/mail/empty", json=body)
    t.join()
    return r, cmds


def test_empty_refused_with_teams_source_or_another_folder(make_client):
    """Vider n'existe que par Outlook web, et seulement pour Indésirables et la Corbeille."""
    from tests.test_mail import full_driver, raw
    driver = full_driver([raw()])
    client, _w, _d = make_client(driver=driver)
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    r = client.post("/api/mail/empty", json={"folder": "deleteditems", "count": 3})
    assert r.status_code == 501 and r.json()["code"] == "voie_b_only"
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    for body in ({"folder": "inbox", "count": 3}, {"folder": "archive", "count": 3}, {"folder": "junkemail", "count": 0}):
        assert client.post("/api/mail/empty", json=body).status_code == 422
    assert driver.gestures == []


def test_engine_empties_through_outlook_within_the_confirmed_count(make_client):
    """La page vide par tranches ; le moteur relance tant que ça avance, sans dépasser le nombre
    confirmé, et rend ce qui est fait et ce qui reste."""
    from tests.test_mail import full_driver, raw
    client, w, _d = make_client(driver=full_driver([raw()]))
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    r, cmds = _empty_via_outlook(client, b, {"folder": "deleteditems", "count": 120},
                                 [{"ok": True, "done": 70, "failed": 0, "remaining": 52},
                                  {"ok": True, "done": 50, "failed": 0, "remaining": 2}])
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "done": 120, "failed": 0, "remaining": 2}
    assert [c["op"] for c in cmds] == ["mailempty", "mailempty"]
    assert cmds[0]["args"]["folder"] == "deleteditems" and cmds[0]["args"]["limit"] == 120
    # La seconde tranche ne vise que ce qui reste du nombre confirmé.
    assert cmds[1]["args"]["limit"] == 50


def test_empty_failure_after_progress_says_what_was_done(make_client):
    """Un refus après une première tranche : le message dit ce qui est déjà parti."""
    from tests.test_mail import full_driver, raw
    client, w, _d = make_client(driver=full_driver([raw()]))
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    r, _cmds = _empty_via_outlook(client, b, {"folder": "junkemail", "count": 30},
                                  [{"ok": True, "done": 12, "failed": 0, "remaining": 18},
                                   {"ok": False, "reason": "forbidden", "error": "Indésirables non vidé : Outlook refuse (403)"}])
    assert r.status_code == 403, r.text
    assert "12 mails ont déjà été traités" in r.json()["error"]


def test_mcp_outlook_draft_actions_dispatch_to_the_existing_draft(make_client, monkeypatch):
    from tests.test_mail import CONV
    from tests.test_mcp import _call, _enable, _tool

    client, watcher, _ = make_client()
    token = _enable(client)
    draft_id = "AAMkDRAFT01"
    draft = {"id": draft_id, "conversation_id": CONV, "draft": True, "sensitivity": "normal", "preview": "Devis"}
    calls = []

    def rpc(op, **args):
        calls.append((op, args))
        if op == "maillist":
            assert args["folder"] == "drafts"
            return {"ok": True, "can_send": True, "messages": [
                draft, {**draft, "id": "AAMkDRAFT02", "sensitivity": "private", "preview": "Privé"},
            ]}
        if op == "mailthread":
            return {"ok": True, "messages": [draft]}
        assert op == "maildraft" and args["id"] == draft_id and args["conversationId"] == CONV
        if args["action"] == "read":
            return {"ok": True, "revision": "v1", "to": [{"address": "ana@example.org"}], "cc": [], "bcc": [],
                    "subject": "Devis", "preview": "Merci Ana", "attachments": False}
        return {"ok": True, "draft_id": draft_id}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    names = {t["name"] for t in _call(client, token, "tools/list").json()["result"]["tools"]}
    assert {"list_mail_drafts", "add_mail_draft_cc", "delete_mail_draft"} <= names
    assert "send_mail_draft" not in names

    err, out = _tool(client, token, "list_mail_drafts")
    assert not err and [d["draft_id"] for d in out["drafts"]] == [draft_id] and not out["can_send"]
    args = {"message_id": draft_id, "conversation_id": CONV}
    err, _ = _tool(client, token, "send_mail_draft", **args)
    assert err and not any(op == "maildraft" for op, _ in calls)
    err, _ = _tool(client, token, "add_mail_draft_cc", **args, cc=["adresse invalide"])
    assert err and not any(op == "maildraft" for op, _ in calls)
    err, _ = _tool(client, token, "add_mail_draft_cc", **args, cc=["gilles@example.org"])
    assert not err and calls[-1][1]["cc"] == ["gilles@example.org"]
    err, _ = _tool(client, token, "delete_mail_draft", **args)
    assert not err and calls[-1][1]["action"] == "delete"

    client.put("/api/settings", json={"mcp": {"allow_send": True}})
    err, _ = _tool(client, token, "send_mail_draft", **args)
    assert not err
    assert [params["action"] for op, params in calls if op == "maildraft"] == ["add_cc", "delete", "read", "send"]
    assert calls[-1][1]["revision"] == "v1"


def test_mcp_outlook_send_confirms_before_dispatch(make_client, monkeypatch):
    from tests.test_mail import CONV
    from tests.test_mcp_protocol import _call_and_wait_for_question, _enable, _events, _init, _post

    client, watcher, _ = make_client()
    token = _enable(client, allow_send=True)
    sid, _ = _init(client, token, capabilities={"elicitation": {}})
    monkeypatch.setattr(watcher, "mail_whole_thread", lambda conv: [])
    commands = []

    def rpc(op, **args):
        commands.append(args["action"])
        return {"ok": True, "revision": "v1", "to": [{"address": "ana@example.org"}], "cc": [],
                "bcc": [{"address": "bcc@example.org"}], "subject": "Devis", "preview": "Merci Ana",
                "attachments": True}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    args = {"message_id": "AAMkDRAFT01", "conversation_id": CONV}
    thread, out, question_id = _call_and_wait_for_question(client, token, sid, "send_mail_draft", args)
    assert commands == ["read"]
    response = _post(client, token, {"jsonrpc": "2.0", "id": question_id, "result": {"action": "decline"}}, sid=sid)
    assert response.status_code == 202
    thread.join(10)
    events = _events(out["r"].text)
    question = next(e["params"]["message"] for e in events if e.get("method") == "elicitation/create")
    assert all(value in question for value in ("ana@example.org", "bcc@example.org", "Merci Ana", "pièces jointes"))
    assert events[-1]["result"]["isError"]
    assert commands == ["read"]


def _draft_page(monkeypatch, watcher, **state):
    """Une fausse page Outlook qui garde un brouillon et applique ce que le moteur lui écrit."""
    from tests.test_mail import CONV

    draft = {"draft_id": "AAMkDRAFT01", "conversation_id": CONV, "revision": "v1", "subject": "RE: Devis",
             "to": [{"name": "Ana", "address": "ana@example.org"}], "cc": [], "bcc": [], "web_link": "", "body_type": "html",
             "body_html": '<html><body><p>Bonjour</p><div id="Signature">Damien</div><div id="divRplyFwdMsg">Ancien</div></body></html>',
             "files": [{"id": "ATT000001", "name": "v1.pdf", "type": "application/pdf", "size": 9, "kind": "file"}], **state}
    calls = []

    def rpc(op, **args):
        if op == "mailthread":
            return {"ok": True, "messages": [{"id": draft["draft_id"], "conversation_id": CONV, "draft": True, "sensitivity": "normal"}]}
        calls.append((op, args))
        if op == "maildraftattachment":
            if draft.get("refuse_files"):
                return {"ok": False, "reason": "error", "error": "fichier refusé"}
            draft["revision"] += "+"
        elif args["action"] in ("update", "create"):
            if args.get("revision") and args["revision"] != draft["revision"]:
                return {"ok": False, "reason": "recipients_changed", "error": "Le brouillon a changé."}
            draft.update({k: [{"name": "", "address": a} for a in args[k]] for k in ("to", "cc", "bcc") if k in args})
            draft.update({"subject": args.get("subject", draft["subject"]), "revision": draft["revision"] + "+",
                          "body_html": args.get("bodyHtml", draft["body_html"])})
        return {"ok": True, **draft}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    return draft, calls


def test_mcp_updates_recipients_subject_and_text_of_a_draft(make_client, monkeypatch):
    from tests.test_mail import CONV
    from tests.test_mcp import _enable, _tool

    client, watcher, _ = make_client()
    token = _enable(client)
    draft, calls = _draft_page(monkeypatch, watcher)
    args = {"message_id": "AAMkDRAFT01", "conversation_id": CONV}

    err, out = _tool(client, token, "read_mail_draft", **args)
    assert not err and out["text"] == "Bonjour" and out["signature"] and out["quote"] and out["files"][0]["id"] == "ATT000001"
    err, out = _tool(client, token, "update_mail_draft", **args, to=["ana@example.org", "seb@example.org"], cc=[], subject="Relecture")
    assert not err and [p["address"] for p in out["to"]] == ["ana@example.org", "seb@example.org"] and out["subject"] == "Relecture"
    # Sans texte donné, le corps n'est pas réécrit.
    assert "bodyHtml" not in calls[-1][1] and "bcc" not in calls[-1][1]

    err, _ = _tool(client, token, "update_mail_draft", **args, text="**Neuf**", format="dedalus")
    assert not err and "<strong" in draft["body_html"] and "Bonjour" not in draft["body_html"]
    assert '<div id="Signature">Damien</div><div id="divRplyFwdMsg">Ancien</div>' in draft["body_html"]
    err, _ = _tool(client, token, "update_mail_draft", **args, keep_quote=False)
    assert not err and "Ancien" not in draft["body_html"] and "Neuf" in draft["body_html"] and "Damien" in draft["body_html"]

    before = len(calls)
    for bad in ({"to": ["illisible"]}, {}, {"keep_quote": "non"}, {"text": "x", "format": "rtf"}):
        err, _ = _tool(client, token, "update_mail_draft", **args, **bad)
        assert err
    assert not any(a.get("action") == "update" for _, a in calls[before:])


def test_mcp_creates_a_new_mail_with_files_and_signature(make_client, monkeypatch):
    from tests.test_mail import PDF
    from tests.test_mcp import _enable, _tool

    client, watcher, _ = make_client()
    token = _enable(client)
    client.put("/api/settings", json={"ui": {"mail_signature": "Damien <R&D>"}})
    draft, calls = _draft_page(monkeypatch, watcher)
    err, out = _tool(client, token, "create_mail_draft", to=["ana@example.org"], cc=["leo@example.org"], subject="Relecture",
                     text="Bonjour <Ana>", attachments=[{"name": "Doc.pdf", "data": PDF}])
    assert not err and out["draft_id"] == "AAMkDRAFT01" and out["cc"][0]["address"] == "leo@example.org"
    assert "Bonjour &lt;Ana&gt;" in draft["body_html"] and "Damien &lt;R&amp;D&gt;" in draft["body_html"]
    assert [f["name"] for f in calls[-1][1]["files"]] == ["Doc.pdf"]
    # Un nouveau mail n'est jamais envoyé par sa création.
    assert [a["action"] for _, a in calls] == ["create"]


def test_mcp_new_draft_left_after_a_failure_says_so(make_client, monkeypatch):
    from tests.test_mcp import _enable, _tool

    client, watcher, _ = make_client()
    token = _enable(client)
    monkeypatch.setattr(watcher.outlook_mail, "_rpc", lambda op, **_: {
        "ok": False, "reason": "error", "error": "« Doc.pdf » non joint", "draft_left": True})
    err, text = _tool(client, token, "create_mail_draft", to=["ana@example.org"], subject="x", text="y")
    assert err and "Doc.pdf" in text and "reste dans Outlook" in text


def test_mcp_replaces_or_renames_a_draft_attachment(make_client, monkeypatch):
    from tests.test_mail import CONV, PDF
    from tests.test_mcp import _enable, _tool

    client, watcher, _ = make_client()
    token = _enable(client)
    _draft, calls = _draft_page(monkeypatch, watcher)
    args = {"message_id": "AAMkDRAFT01", "conversation_id": CONV, "attachment_id": "ATT000001"}
    err, _ = _tool(client, token, "replace_mail_draft_attachment", **args, name="v2.pdf", data=PDF)
    assert not err and calls[-1][1]["files"][0]["name"] == "v2.pdf" and calls[-1][1]["attachmentId"] == "ATT000001"
    err, _ = _tool(client, token, "replace_mail_draft_attachment", **args, name="Final.pdf")
    assert not err and calls[-1][1]["name"] == "Final.pdf" and "files" not in calls[-1][1]


def test_read_only_key_cannot_touch_drafts(make_client):
    from tests.test_mcp import _call
    from tests.test_mcp_agents import _add, _put

    client, _w, _d = make_client()
    _put(client, enabled=True)
    token = _add(client, "Lecteur", "read")["token"]
    names = {t["name"] for t in _call(client, token, "tools/list").json()["result"]["tools"]}
    assert "read_mail_draft" in names
    assert not names & {"create_mail_draft", "update_mail_draft", "replace_mail_draft_attachment"}


def test_api_saves_an_edited_draft_and_refuses_a_stale_one(make_client, monkeypatch):
    from tests.test_mail import CONV, PDF

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    draft, calls = _draft_page(monkeypatch, watcher)
    where = {"message_id": "AAMkDRAFT01", "conversation_id": CONV}
    opened = client.get("/api/mail/draft", params=where).json()
    assert opened["text"] == "Bonjour" and opened["revision"] == "v1"

    saved = client.post("/api/mail/draft", json={**where, "revision": "v1", "text": "Bonjour Ana", "bcc": ["leo@example.org"],
                                                 "attachments": [{"name": "v2.pdf", "data": PDF}], "remove_attachments": ["ATT000001"]})
    assert saved.status_code == 200 and saved.json()["text"] == "Bonjour Ana" and saved.json()["bcc"][0]["address"] == "leo@example.org"
    assert [a["action"] for op, a in calls if op == "maildraftattachment"] == ["add", "remove"]

    before = draft["body_html"]
    for change in ({"text": "Écrasé"}, {"subject": "Écrasé"}, {"remove_attachments": ["ATT000001"]}):
        r = client.post("/api/mail/draft", json={**where, "revision": "v1", **change})
        assert r.status_code == 409
    assert draft["body_html"] == before and [a["action"] for op, a in calls if op == "maildraftattachment"] == ["add", "remove"]

    draft["refuse_files"] = True
    r = client.post("/api/mail/draft", json={**where, "revision": draft["revision"], "subject": "Neuf", "remove_attachments": ["ATT000001"]})
    assert r.status_code == 502 and "enregistré" in r.json()["error"] and draft["subject"] == "Neuf"


def test_api_sends_only_the_confirmed_version_of_a_draft(make_client, monkeypatch):
    from tests.test_mail import CONV

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    where = {"message_id": "AAMkDRAFT01", "conversation_id": CONV}
    sent, answer = [], {"ok": True, "sent": True}

    def rpc(op, **args):
        sent.append((args["action"], args["revision"]))
        return answer

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    assert client.post("/api/mail/draft/send", json=where).status_code == 422 and not sent
    r = client.post("/api/mail/draft/send", json={**where, "revision": "v1"})
    assert r.status_code == 200 and r.json()["sent"] and sent == [("send", "v1")]
    # Sans preuve, l'envoi est dit incertain et n'est pas rejoué.
    answer = {"ok": False, "reason": "uncertain", "error": "Action non confirmée."}
    r = client.post("/api/mail/draft/send", json={**where, "revision": "v2"})
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and len(sent) == 2


def test_mail_react_gesture_and_thread_reactions(make_client, monkeypatch):
    from tests.test_mail import CONV, MID

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    seen = []

    def rpc(op, **args):
        seen.append((op, args))
        if op == "mailthread":
            return {
                "ok": True,
                "truncated": False,
                "messages": [{
                    "id": MID, "conversation_id": CONV, "subject": "Sujet",
                    "from": {"name": "Ana", "address": "ana@example.org"},
                    "received": "2026-12-10T09:00:00Z", "read": True, "sensitivity": "normal",
                    "body": "Bonjour",
                    "reaction_counts": [
                        {"key": "celebrate", "emoji": "🎉", "count": 2, "mine": True, "people": ["Ana"]},
                        {"key": "invalid", "emoji": "?", "count": 1, "mine": False},
                    ],
                }],
            }
        if op == "mailgesture":
            return {
                "ok": True,
                "reaction": args["reaction"],
                "removed": args["remove"],
                "reaction_counts": [] if args["remove"] else [
                    {"key": args["reaction"], "emoji": "👍", "count": 1, "mine": True, "people": []}
                ],
            }
        return {"ok": True}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)

    thread_res = client.get(f"/api/mail/thread?id={CONV}")
    assert thread_res.status_code == 200
    assert thread_res.json()["messages"][0]["reaction_counts"] == [
        {"key": "celebrate", "emoji": "🎉", "count": 2, "mine": True, "people": ["Ana"]},
    ]

    add = client.post("/api/mail/gesture", json={
        "action": "react", "message_id": MID, "conversation_id": CONV, "reaction": "like", "remove": False,
    })
    assert add.status_code == 200
    body = add.json()
    assert body["reaction"] == "like" and body["removed"] is False
    assert body["reaction_counts"] == [{"key": "like", "emoji": "👍", "count": 1, "mine": True, "people": []}]

    rem = client.post("/api/mail/gesture", json={
        "action": "react", "message_id": MID, "conversation_id": CONV, "reaction": "like", "remove": True,
    })
    assert rem.status_code == 200
    assert rem.json()["removed"] is True and rem.json()["reaction_counts"] == []

    # Réaction manquante ou inconnue -> 422
    assert client.post("/api/mail/gesture", json={
        "action": "react", "message_id": MID, "conversation_id": CONV,
    }).status_code == 422
    assert client.post("/api/mail/gesture", json={
        "action": "react", "message_id": MID, "conversation_id": CONV, "reaction": "nope",
    }).status_code == 422

    # Source Teams (voie A) -> 501 voie_b_only
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    voie_a = client.post("/api/mail/gesture", json={
        "action": "react", "message_id": MID, "conversation_id": CONV, "reaction": "like",
    })
    assert voie_a.status_code == 501 and voie_a.json()["code"] == "voie_b_only"


def test_early_thread_read_is_flagged_calm_for_outlook_only(make_client):
    from tests.test_mail import CONV

    client, watcher, _ = make_client()
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    bridge = watcher.outlook_mail
    _ready(bridge)
    for query, calm in (("&rich=true&calm=true", True), ("&rich=true", None)):
        served = {}
        t = threading.Thread(target=lambda: served.update(cmd=_serve(bridge, lambda c: {"ok": True, "messages": []})))
        t.start()
        assert client.get(f"/api/mail/thread?id={CONV}{query}").status_code == 200
        t.join()
        assert served["cmd"]["args"].get("calm") is calm


def test_engine_undoes_a_move_through_outlook(make_client):
    """Annuler un archivage : le mail repart dans le dossier d'origine qu'Outlook a donné ; sans ce
    dossier, ou avec la source Teams, refus avant tout appel."""
    from tests.test_mail import full_driver, raw, CONV, MID
    driver = full_driver([raw()])
    client, w, _d = make_client(driver=driver)
    body = {"action": "restore", "message_id": MID, "conversation_id": CONV, "folder_id": "FOLDER-CLIENTS"}
    client.put("/api/settings", json={"ui": {"mail_source": "teams"}})
    assert client.post("/api/mail/gesture", json=body).status_code == 501
    client.put("/api/settings", json={"ui": {"mail_source": "outlook"}})
    b = w.outlook_mail
    _ready(b)
    r, _cmd = _gesture_via_outlook(client, b, {"action": "archive", "message_id": MID, "conversation_id": CONV},
                                   {"ok": True, "moved_to": "AAMkMOVED1", "moved_from": "FOLDER-CLIENTS"})
    assert r.status_code == 200, r.text
    assert (r.json()["moved_to"], r.json()["moved_from"]) == ("AAMkMOVED1", "FOLDER-CLIENTS")
    r, cmd = _gesture_via_outlook(client, b, body, {"ok": True, "moved_to": "AAMkMOVED2"})
    assert r.status_code == 200 and r.json()["moved_to"] == "AAMkMOVED2", r.text
    assert cmd["args"]["action"] == "restore" and cmd["args"]["folder"] == "FOLDER-CLIENTS"
    assert client.post("/api/mail/gesture", json={**body, "folder_id": ""}).status_code == 422
    assert client.post("/api/mail/gesture", json={**body, "action": "archive"}).status_code == 422
    assert driver.gestures == []
