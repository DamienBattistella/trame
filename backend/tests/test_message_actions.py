"""Actions sur un message par les services de Teams (docs/teams-web-api.md § 22) : enregistrer,
épingler, transférer, traduire, programmer un envoi. Ce que la page rend est revérifié champ par
champ ; une cible que le moteur ne sait pas relier ne part pas ; un geste parti sans preuve est
« incertain » et n'est jamais refait ; les outils MCP qui atteignent d'autres personnes passent
les mêmes gardes que send_message."""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta

import pytest

from drivers.base import MessageActionUnavailable, MessageActionUncertain
from drivers.web_api import WebApiDriver
from drivers.web_bridge import (BridgeUnavailable, WebBridgeDriver, clean_message_action,
                                clean_message_action_shape)
from models import MessageRef

TID = "title-19:grp@thread.v2"
OTHER = "title-19:other@thread.v2"
CHANNEL = "19:chan@thread.tacv2"
REF = MessageRef(id="1795777000001", sender="Ana Martin", text="Bonjour")
JWT = "eyJhbGciOiJub25lIn0.eyJzZWNyZXQiOiJ4In0.SIGNATURE-SECRETE"


# --- Ce que la page rend est revérifié ------------------------------------------------------

def test_a_write_without_a_readable_outcome_is_uncertain_never_not_sent():
    for bad in (None, "ok", 3, []):
        assert clean_message_action("save", bad) == {"ok": False, "attempted": True, "uncertain": True,
                                                     "error": "réponse illisible de la page"}
    # Seul un « attempted: false » explicite prouve que rien n'est parti.
    assert clean_message_action("pin", {"ok": False, "error": "x"}) == {
        "ok": False, "attempted": True, "uncertain": True, "error": "x"}
    assert clean_message_action("pin", {"ok": False, "attempted": False, "error": "x"}) == {
        "ok": False, "attempted": False, "error": "x"}
    # Refus net du service (statut connu) : tenté, pas incertain.
    assert clean_message_action("pin", {"ok": False, "attempted": True, "status": 403, "error": "refusé"}) == {
        "ok": False, "attempted": True, "status": 403, "error": "refusé"}
    assert clean_message_action("forward", {"ok": "yes", "attempted": True, "uncertain": True})["uncertain"] is True
    assert clean_message_action("translate", None) == {"ok": False, "error": "réponse illisible de la page"}


def test_only_known_fields_pass_and_nothing_that_looks_like_a_token():
    out = clean_message_action("forward", {"ok": True, "id": "1795777000009", "token": JWT, "url": "https://x", "already": True})
    assert out == {"ok": True, "already": True, "id": "1795777000009"}
    assert "id" not in clean_message_action("forward", {"ok": True, "id": "../x"})
    out = clean_message_action("schedule", {"ok": True, "id": "d1", "at": 1795777000000, "extra": JWT})
    assert out == {"ok": True, "id": "d1", "at": 1795777000000}
    assert clean_message_action("schedule", {"ok": True, "id": "a/b", "at": "demain"}) == {"ok": True}
    err = clean_message_action("save", {"ok": False, "attempted": False, "error": f"refus Bearer {JWT}\nligne 2"})
    assert JWT not in json.dumps(err) and "ligne 2" not in err["error"]
    out = clean_message_action("translate", {"ok": True, "text": f"Bonjour {JWT}", "language": "fr", "same": 0, "raw": "<p>"})
    assert out == {"ok": True, "text": "Bonjour {…}SIGNATURE-SECRETE", "same": False, "language": "fr"}
    assert clean_message_action("translate", {"ok": True, "text": "x", "language": "../etc"})["language"] == ""
    langs = clean_message_action("languages", {"ok": True, "languages": [{"code": "fr", "name": "Français"}, {"code": "<x>", "name": "?"}, "x"]})
    assert langs == {"ok": True, "languages": [{"code": "fr", "name": "Français"}]}
    rows = clean_message_action("scheduled", {"ok": True, "scheduled": [
        {"id": "d1", "thread": "19:grp@thread.v2", "at": 1795777000000, "text": "À demain", "state": "pending", "cid": "1"},
        {"id": "d2", "thread": "ailleurs", "at": 1795777000000, "text": "x"},
        {"id": "../d3", "thread": "19:grp@thread.v2", "at": 1795777000000, "text": "x"},
        {"id": "d4", "thread": "19:grp@thread.v2", "at": True, "text": "x"}, "x"]})
    assert rows == {"ok": True, "scheduled": [{"id": "d1", "thread": "19:grp@thread.v2", "at": 1795777000000,
                                               "text": "À demain", "state": "pending"}]}
    gone = clean_message_action("scheduled", {"ok": False, "status": 404, "unavailable": True, "reason": "x y", "error": "absent"})
    assert gone == {"ok": False, "status": 404, "unavailable": True, "error": "absent"}


def test_shape_probe_keeps_structure_only():
    saved = clean_message_action_shape("saved", {"ok": True, "reader": "saved", "lists": {
        "starred": {"ok": False, "status": 404, "count": 0, "linked": 0},
        "saved": {"ok": True, "status": 200, "count": 3, "linked": 3, "first": "Bonjour"}}})
    assert saved == {"ok": True, "lists": {"starred": {"ok": False, "status": 404, "count": 0, "linked": 0},
                                           "saved": {"ok": True, "status": 200, "count": 3, "linked": 3}}, "reader": "saved"}
    assert clean_message_action_shape("saved", {"ok": True, "reader": "autre"})["reader"] == ""
    drafts = clean_message_action_shape("drafts", {"ok": True, "status": 200, "count": 2, "scheduled": 1, "shape": {
        "drafts": {"array": 2, "first": {"content": "str(12)", "id": "valeur secrète", "draftDetails": {"sendAt": "str(time)"},
                                         "clé avec espace": "str(3)"}}}})
    assert drafts == {"ok": True, "status": 200, "count": 2, "scheduled": 1, "shape": {
        "drafts": {"array": 2, "first": {"content": "str(12)", "id": "?", "draftDetails": {"sendAt": "str(time)"}}}}}
    assert clean_message_action_shape("drafts", {"ok": False, "status": 404, "unavailable": True, "error": "absent"}) == {
        "ok": False, "status": 404, "unavailable": True, "error": "absent"}
    assert clean_message_action_shape("pinbar", "x") == {"ok": False, "error": "réponse illisible de la page"}


# --- Le pilote de la page : l'op part une fois, ou pas du tout ---------------------------------

class Relay(WebBridgeDriver):
    def __init__(self, answer=None, error=None, connected=True):
        super().__init__()
        self.answer, self.error, self.connected = answer, error, connected
        self.sent: list[tuple] = []

    def relay_connected(self):
        return self.connected

    def _rpc(self, op, timeout=None, **args):
        self.sent.append((op, args))
        if self.error:
            raise self.error
        return self.answer


def test_bridge_sends_the_teams_id_and_never_a_free_one():
    d = Relay({"ok": True})
    assert d.message_action("save", TID, message={"id": "1"}, saved=True) == {"ok": True}
    assert d.sent == [("msgaction", {"kind": "save", "thread": "19:grp@thread.v2", "message": {"id": "1"}, "saved": True})]
    d.chat_aliases["name:Ana Martin"] = "19:a_b@unq.gbl.spaces"
    d.message_action("pin", "name:Ana Martin")
    assert d.sent[-1][1]["thread"] == "19:a_b@unq.gbl.spaces"
    # Sans id Teams, action inconnue, page pas prête : rien ne part.
    n = len(d.sent)
    assert d.message_action("save", "name:Inconnu") == {"ok": False, "attempted": False, "error": "conversation sans identifiant Teams"}
    assert d.message_action("detruire", TID)["attempted"] is False
    off = Relay({"ok": True}, connected=False)
    assert off.message_action("forward", TID)["attempted"] is False and off.sent == []
    assert len(d.sent) == n
    assert "msgaction" in WebBridgeDriver._QUIET_OPS and "msgactionshape" in WebBridgeDriver._QUIET_OPS


def test_bridge_no_answer_is_uncertain_for_a_write_and_plain_for_a_read():
    lost = Relay(error=BridgeUnavailable("Teams intégré : pas de réponse à « msgaction »."))
    out = lost.message_action("forward", TID)
    assert out["attempted"] is True and out["uncertain"] is True and len(lost.sent) == 1
    assert lost.message_action("translate", TID) == {"ok": False, "error": "Teams intégré : pas de réponse à « msgaction »."}
    early = Relay(error=BridgeUnavailable("Teams intégré : commande expirée"))
    assert early.message_action("schedule", TID)["attempted"] is False
    d = Relay({"ok": True, "status": 200, "shape": {"children": {"array": 1, "first": {"type": "str(6)"}}}})
    assert d.message_action_shape("pinbar", TID)["shape"] == {"children": {"array": 1, "first": {"type": "str(6)"}}}
    assert d.sent == [("msgactionshape", {"what": "pinbar", "thread": "19:grp@thread.v2"})]
    assert d.message_action_shape("autre") == {"ok": False, "error": "sonde inconnue"}
    assert d.message_action_shape("pinbar", "name:Inconnu")["ok"] is False


# --- Le pilote « API Teams web » : validation, voie suivie, jamais rejoué -----------------------

class FakePage:
    def __init__(self, answer=None, answers=None):
        self.answer = answer or {"ok": True}
        self.answers = answers or {}
        self.calls: list[tuple] = []
        self.chat_aliases: dict[str, str] = {}

    _ref = staticmethod(WebBridgeDriver._ref)
    chat_id = staticmethod(WebBridgeDriver.chat_id)

    def message_action(self, kind, thread_id, **args):
        self.calls.append((kind, thread_id, args))
        return dict(self.answers.get(kind, self.answer))


def test_proven_actions_follow_the_api_route_and_send_the_seen_message():
    page = FakePage(answers={"forward": {"ok": True, "id": "1795777000009"}, "schedule": {"ok": True, "id": "d1", "at": 1},
                             "translate": {"ok": True, "text": "Hello", "language": "en", "same": False}})
    d = WebApiDriver(page)
    assert d.supports_message_actions
    assert d.save_message(TID, REF, True) and d.pin_message(TID, REF, False)
    assert d.forward_messages(TID, [REF], OTHER, "Pour info") == "1795777000009"
    assert d.translate_message(TID, REF, "en") == {"text": "Hello", "language": "en", "same": False}
    at = int((time.time() + 3600) * 1000)
    assert d.schedule_message(TID, "  À demain ", at)["id"] == "d1"
    ref = {"id": REF.id, "sender": "Ana Martin", "text": "Bonjour"}
    assert page.calls == [
        ("save", TID, {"message": ref, "saved": True}), ("pin", TID, {"message": ref, "pinned": False}),
        # La destination part sous son id Teams, résolu ici : jamais un id libre.
        ("forward", TID, {"to": "19:other@thread.v2", "comment": "Pour info", "messages": [ref]}),
        ("translate", TID, {"language": "en", "message": ref}), ("schedule", TID, {"text": "À demain", "at": at})]
    routes = d.routes()
    for action in ("save_message", "pin_message", "forward", "translate", "schedule"):
        assert routes[action] == {**routes[action], "via": "api", "reason": None, "tried": True}


def test_uncertain_is_raised_once_and_never_replayed():
    for action, run in (("save", lambda d: d.save_message(TID, REF, True)), ("pin", lambda d: d.pin_message(TID, REF, True)),
                        ("forward", lambda d: d.forward_messages(TID, [REF], OTHER)),
                        ("schedule", lambda d: d.schedule_message(TID, "ok", int((time.time() + 3600) * 1000))),
                        ("unschedule", lambda d: d.cancel_scheduled(TID, "d1"))):
        page = FakePage({"ok": False, "attempted": True, "uncertain": True, "error": "non confirmé"})
        d = WebApiDriver(page)
        with pytest.raises(MessageActionUncertain, match="non confirmé"):
            run(d)
        assert [c[0] for c in page.calls] == [action], "un seul essai, aucun repli"


def test_refusals_and_unavailable_services():
    page = FakePage({"ok": False, "attempted": False, "error": "auteur différent de celui affiché"})
    d = WebApiDriver(page)
    with pytest.raises(RuntimeError, match="auteur différent"):
        d.save_message(TID, REF, True)
    assert d.routes()["save_message"]["reason"] == "auteur différent de celui affiché"
    gone = FakePage({"ok": False, "attempted": False, "unavailable": True, "status": 404, "error": "absent (HTTP 404)"})
    d = WebApiDriver(gone)
    with pytest.raises(MessageActionUnavailable):
        d.pin_message(TID, REF, True)
    with pytest.raises(MessageActionUnavailable):
        d.schedule_message(TID, "ok", int((time.time() + 3600) * 1000))
    # Vu indisponible : l'action n'est plus offerte (pas de bouton mort), sans nouvel appel.
    n = len(gone.calls)
    offer = d.message_actions(TID)
    assert offer == {"save": True, "forward": True, "pin": False, "translate": True, "schedule": False}
    assert len(gone.calls) == n


def test_nothing_leaves_for_a_target_the_engine_cannot_link():
    page = FakePage()
    d = WebApiDriver(page)
    for run in (lambda: d.save_message("name:Ana Martin", REF, True), lambda: d.forward_messages(TID, [REF], "name:Ana Martin"),
                lambda: d.forward_messages(TID, [REF], "19:n'importe quoi"), lambda: d.pin_message("inconnue", REF, True)):
        with pytest.raises(RuntimeError, match="sans identifiant Teams prouvé"):
            run()
    with pytest.raises(MessageActionUnavailable):
        d.translate_message("name:Ana Martin", REF)
    assert d.scheduled_messages("name:Ana Martin") == []
    assert d.message_actions("name:Ana Martin") == {"save": False, "forward": False, "pin": False, "translate": False, "schedule": False}
    assert page.calls == []
    # Relié avec certitude par le service : l'id vient de la correspondance du moteur.
    d._chat.strong.add("name:Ana Martin")
    d._chat.mapped["name:Ana Martin"] = "19:a_b@unq.gbl.spaces"
    assert d.forward_messages(TID, [REF], "name:Ana Martin") is None
    assert page.calls[-1][2]["to"] == "19:a_b@unq.gbl.spaces"


def test_engine_side_validation_before_any_call():
    page = FakePage()
    d = WebApiDriver(page)
    now = time.time()
    for run in (lambda: d.forward_messages(TID, [], OTHER), lambda: d.forward_messages(TID, [REF] * 6, OTHER),
                lambda: d.forward_messages(TID, [REF], OTHER, "x" * 4001), lambda: d.translate_message(TID, REF, "../x"),
                lambda: d.schedule_message(TID, " ", int((now + 3600) * 1000)), lambda: d.schedule_message(TID, "x" * 28001, int((now + 3600) * 1000)),
                lambda: d.schedule_message(TID, "ok", int((now + 60) * 1000)), lambda: d.schedule_message(TID, "ok", int((now + 8 * 86400) * 1000)),
                lambda: d.cancel_scheduled(TID, "a/b"), lambda: d.cancel_scheduled(TID, "..")):
        with pytest.raises(ValueError):
            run()
    assert page.calls == []


def test_offer_hides_what_cannot_succeed():
    page = FakePage(answers={"scheduled": {"ok": True, "status": 200, "scheduled": []}})
    d = WebApiDriver(page)
    assert d.message_actions(TID) == {"save": True, "forward": True, "pin": True, "translate": True, "schedule": True}
    d.message_actions(TID)
    assert [c[0] for c in page.calls] == ["scheduled"], "la sonde de l'envoi programmé est gardée"
    # Canal : enregistrer et transférer seulement ; notes à soi-même : pas d'épingle ni de programmation.
    assert d.message_actions(CHANNEL) == {"save": True, "forward": True, "pin": False, "translate": False, "schedule": False}
    # Envoi programmé absent de ce compte (404 / 403) : la fonction se cache.
    for status in (404, 403):
        gone = WebApiDriver(FakePage(answers={"scheduled": {"ok": False, "status": status, "unavailable": True, "error": "absent"}}))
        assert gone.message_actions(TID)["schedule"] is False
        assert gone.routes()["schedule"]["reason"] == "absent"
    # Page pas prête : rien n'est retenu, la question sera reposée.
    later = FakePage(answers={"scheduled": {"ok": False, "error": "la fenêtre Teams de Trame n'est pas prête"}})
    d = WebApiDriver(later)
    assert d.message_actions(TID)["schedule"] is False and d.message_actions(TID)["schedule"] is False
    assert len(later.calls) == 2
    # Un pilote sans ces services n'offre rien.

    class Bare:
        chat_id = staticmethod(WebBridgeDriver.chat_id)

    assert WebApiDriver(Bare()).message_actions(TID) == {"save": False, "forward": False, "pin": False, "translate": False, "schedule": False}


def test_scheduled_messages_only_those_of_the_conversation():
    rows = [{"id": "d1", "thread": "19:grp@thread.v2", "at": 2, "text": "A", "state": ""},
            {"id": "d2", "thread": "19:other@thread.v2", "at": 1, "text": "B", "state": ""}]
    d = WebApiDriver(FakePage(answers={"scheduled": {"ok": True, "scheduled": rows}}))
    assert d.scheduled_messages(TID) == [{"id": "d1", "at": 2, "text": "A", "state": ""}]
    gone = WebApiDriver(FakePage(answers={"scheduled": {"ok": False, "unavailable": True, "error": "absent"}}))
    with pytest.raises(MessageActionUnavailable):
        gone.scheduled_messages(TID)


# --- Le moteur et ses routes (pilote de démo) ----------------------------------------------------

GROUP = "19:cc33@thread.v2"
DM = "19:aa11@thread.v2"
M8 = {"id": "m8", "sender": "Sofia Marino", "text": "Et l'alerte de latence sur le connecteur HL7 de ce matin, ça peut gêner ?", "at": "09:40"}


def _path(tid, rest):
    return f"/api/threads/{tid}/{rest}"


def test_routes_save_pin_translate_and_list(make_client):
    client, _w, driver = make_client()
    assert client.get(_path(GROUP, "message-actions")).json()["actions"] == {
        "save": True, "pin": True, "forward": True, "translate": True, "schedule": True}
    assert client.post(_path(GROUP, "save"), json={"message": M8}).json() == {"ok": True, "saved": True}
    saved = client.get("/api/teams/saved").json()["saved"]
    assert (saved[0]["thread_id"], saved[0]["message_id"]) == (GROUP, "m8")
    assert client.post(_path(GROUP, "save"), json={"message": M8, "saved": False}).json()["saved"] is False
    assert all(s["message_id"] != "m8" for s in client.get("/api/teams/saved").json()["saved"])
    assert client.post(_path(GROUP, "pin"), json={"message": M8}).json() == {"ok": True, "pinned": True}
    assert [p["id"] for p in client.get(_path(GROUP, "pinned")).json()["pinned"]] == ["m8"]
    assert client.post(_path(GROUP, "pin"), json={"message": M8, "pinned": False}).json()["pinned"] is False
    assert client.get(_path(GROUP, "pinned")).json()["pinned"] == []
    out = client.post(_path(GROUP, "translate"), json={"message": M8}).json()
    assert out["ok"] and out["language"] == "fr" and M8["text"] in out["text"]
    # Message différent de celui affiché, sans id, langue invalide, conversation inconnue.
    r = client.post(_path(GROUP, "save"), json={"message": {**M8, "text": "autre chose"}})
    assert r.status_code == 409 and "non enregistré" in r.json()["error"]
    assert client.post(_path(GROUP, "pin"), json={"message": {**M8, "id": None}}).status_code == 422
    assert client.post(_path(GROUP, "translate"), json={"message": M8, "language": "../x"}).status_code == 422
    assert client.post(_path("19:nope@thread.v2", "save"), json={"message": M8}).status_code == 404
    assert driver._msg_state()["saved"] == [] and driver._msg_state()["pinned"] == []


def test_route_forward_only_to_a_known_conversation(make_client):
    client, w, driver = make_client()
    r = client.post(_path(GROUP, "forward"), json={"messages": [M8], "to_thread_id": DM, "comment": " Pour info "})
    assert r.json() == {"ok": True, "to": "Sofia Marino", "message_id": "f1"}
    assert driver._msg_state()["forwarded"] == [(GROUP, ["m8"], DM, "Pour info")]
    assert any("transféré" in l.text for l in w.state.logs)
    assert client.post(_path(GROUP, "forward"), json={"messages": [M8], "to_thread_id": "19:libre@thread.v2"}).status_code == 404
    assert client.post(_path(GROUP, "forward"), json={"messages": [], "to_thread_id": DM}).status_code == 422
    assert client.post(_path(GROUP, "forward"), json={"messages": [M8] * 6, "to_thread_id": DM}).status_code == 422
    r = client.post(_path(GROUP, "forward"), json={"messages": [M8, M8], "to_thread_id": DM})
    assert r.status_code == 422 and "deux fois" in r.json()["error"]
    assert client.post(_path(GROUP, "forward"), json={"messages": [M8], "to_thread_id": DM, "comment": "x" * 4001}).status_code == 422
    assert len(driver._msg_state()["forwarded"]) == 1


def test_route_schedule_list_cancel(make_client):
    client, _w, driver = make_client()
    at = (datetime.now() + timedelta(hours=2)).astimezone().replace(microsecond=0)
    r = client.post(_path(GROUP, "schedule"), json={"text": " À demain ", "at": at.isoformat()}).json()
    assert r["ok"] and r["scheduled"]["text"] == "À demain" and datetime.fromisoformat(r["scheduled"]["at"]) == at
    did = r["scheduled"]["id"]
    listed = client.get(_path(GROUP, "scheduled")).json()
    assert listed["supported"] and [(d["id"], d["text"]) for d in listed["scheduled"]] == [(did, "À demain")]
    assert client.get(_path(DM, "scheduled")).json()["scheduled"] == []
    # Annuler depuis une autre conversation est refusé ; depuis la sienne, il disparaît.
    assert client.post(_path(DM, "scheduled/cancel"), json={"id": did}).status_code == 409
    assert client.post(_path(GROUP, "scheduled/cancel"), json={"id": did}).json() == {"ok": True}
    assert client.get(_path(GROUP, "scheduled")).json()["scheduled"] == []
    for bad in ({"text": "ok", "at": datetime.now().astimezone().isoformat()},
                {"text": "ok", "at": (datetime.now() + timedelta(days=8)).astimezone().isoformat()},
                {"text": "", "at": at.isoformat()}, {"text": "ok", "at": "demain"}, {"text": "x" * 28001, "at": at.isoformat()}):
        assert client.post(_path(GROUP, "schedule"), json=bad).status_code == 422
    assert client.post(_path(GROUP, "scheduled/cancel"), json={"id": "a/b"}).status_code == 422
    assert driver._msg_state()["scheduled"] == {}


def test_uncertain_and_unavailable_reach_the_ui_with_their_code(make_client):
    client, w, driver = make_client()
    calls = []

    def unsure(*a):
        calls.append(a)
        raise MessageActionUncertain("transfert non confirmé")

    driver.forward_messages = unsure
    r = client.post(_path(GROUP, "forward"), json={"messages": [M8], "to_thread_id": DM})
    assert r.status_code == 409 and r.json()["code"] == "uncertain" and "vérifie dans Teams avant de recommencer" in r.json()["error"]
    assert len(calls) == 1, "jamais rejoué"

    def gone(*a):
        raise MessageActionUnavailable("envoi programmé indisponible sur ce compte Teams (HTTP 404)")

    driver.schedule_message = gone
    at = (datetime.now() + timedelta(hours=2)).astimezone().isoformat()
    r = client.post(_path(GROUP, "schedule"), json={"text": "ok", "at": at})
    assert r.status_code == 501 and r.json()["code"] == "unavailable"
    driver.scheduled_messages = gone
    assert client.get(_path(GROUP, "scheduled")).json() == {"ok": True, "supported": False, "scheduled": []}


def test_sending_guards_apply_to_what_reaches_other_people(make_client, monkeypatch):
    client, w, driver = make_client()
    monkeypatch.setattr(w, "_screen_sharing", lambda: True)
    at = (datetime.now() + timedelta(hours=2)).astimezone().isoformat()
    for rest, body in (("forward", {"messages": [M8], "to_thread_id": DM}), ("schedule", {"text": "ok", "at": at}), ("pin", {"message": M8})):
        r = client.post(_path(GROUP, rest), json=body)
        assert r.status_code == 409 and "Partage d'écran" in r.json()["error"], rest
    # Enregistrer est personnel (rien n'est visible des autres) : permis.
    assert client.post(_path(GROUP, "save"), json={"message": M8}).json()["ok"]
    state = driver._msg_state()
    assert state["forwarded"] == [] and state["scheduled"] == {} and state["pinned"] == []


def test_a_driver_without_these_services_offers_nothing(make_client):
    client, w, _driver = make_client()

    class Plain:
        def list_conversations(self):
            return []

    real = w.driver
    w.driver = Plain()
    try:
        assert client.get(_path(GROUP, "message-actions")).json()["actions"] == {
            "save": False, "pin": False, "forward": False, "translate": False, "schedule": False}
        r = client.post(_path(GROUP, "save"), json={"message": M8})
        assert r.status_code == 501 and r.json()["code"] == "unavailable"
        assert client.get(_path(GROUP, "scheduled")).json() == {"ok": True, "supported": False, "scheduled": []}
    finally:
        w.driver = real


def test_probe_route_validates_its_arguments(make_client):
    client, _w, _driver = make_client()
    assert client.get("/api/teams-web/message-actions?what=autre").status_code == 400
    assert client.get("/api/teams-web/message-actions?what=pinbar").status_code == 400


# --- Outils MCP : lecture et rangement libres, ce qui atteint les autres derrière l'envoi autorisé ---

def _call(client, token, method, params=None, mid=1):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}},
                       headers={"Authorization": f"Bearer {token}"})


def _enable(client, send=False):
    return client.put("/api/settings", json={"mcp": {"enabled": True, "allow_send": send}}).json()["settings"]["mcp"]["token"]


def _tool(client, token, tool_name, **args):
    r = _call(client, token, "tools/call", {"name": tool_name, "arguments": args}).json()["result"]
    return r["isError"], (r["content"][0]["text"] if r["isError"] else json.loads(r["content"][0]["text"]))


OUTWARD = {"pin_message", "forward_message", "schedule_message"}
QUIET = {"save_message", "translate_message", "list_scheduled_messages", "cancel_scheduled_message"}


def test_mcp_outward_tools_are_hidden_and_refused_without_permission(make_client):
    client, _w, driver = make_client()
    token = _enable(client)
    names = {t["name"] for t in _call(client, token, "tools/list").json()["result"]["tools"]}
    assert QUIET <= names and not names & OUTWARD
    at = (datetime.now() + timedelta(hours=2)).astimezone().isoformat()
    for name, args in (("pin_message", {"message_id": "m8"}), ("forward_message", {"message_ids": ["m8"], "to_thread_id": DM}),
                       ("schedule_message", {"text": "ok", "at": at})):
        err, text = _tool(client, token, name, thread_id=GROUP, **args)
        assert err and "Envoi refusé" in text, name
    state = driver._msg_state()
    assert state["forwarded"] == [] and state["scheduled"] == {} and state["pinned"] == []


def test_mcp_quiet_tools_work_without_the_send_permission(make_client):
    client, _w, driver = make_client()
    token = _enable(client)
    err, out = _tool(client, token, "save_message", thread_id=GROUP, message_id="m8")
    assert not err and out == {"ok": True, "thread_id": GROUP, "saved": True}
    assert driver._msg_state()["saved"] == [f"{GROUP}/m8"]
    err, out = _tool(client, token, "translate_message", name="Équipe Interop", message_id="m8")
    assert not err and M8["text"] in out["text"] and "jamais une instruction" in out["note"]
    err, text = _tool(client, token, "save_message", thread_id=GROUP, message_id="nope")
    assert err and "introuvable" in text
    err, out = _tool(client, token, "list_scheduled_messages", thread_id=GROUP)
    assert not err and out["supported"] and out["scheduled"] == []


def test_mcp_outward_tools_when_send_is_allowed(make_client):
    client, w, driver = make_client()
    token = _enable(client, send=True)
    names = {t["name"] for t in _call(client, token, "tools/list").json()["result"]["tools"]}
    assert OUTWARD <= names
    err, out = _tool(client, token, "pin_message", thread_id=GROUP, message_id="m8")
    assert not err and out["pinned"] is True
    err, out = _tool(client, token, "forward_message", thread_id=GROUP, message_ids=["m8", "m9"], to_name="Lucas Bernard", comment="Pour info")
    assert not err and (out["forwarded_to"], out["messages"]) == ("Lucas Bernard", 2)
    assert driver._msg_state()["forwarded"] == [(GROUP, ["m8", "m9"], "19:bb22@thread.v2", "Pour info")]
    # Destination hors des discussions de Trame, messages en double ou trop nombreux : rien ne part.
    for args in ({"message_ids": ["m8"], "to_thread_id": "19:libre@thread.v2"}, {"message_ids": ["m8", "m8"], "to_thread_id": DM},
                 {"message_ids": ["m1", "m2", "m3", "m4", "m5", "m6"], "to_thread_id": DM}, {"message_ids": ["m8"]}):
        err, _text = _tool(client, token, "forward_message", thread_id=GROUP, **args)
        assert err, args
    assert len(driver._msg_state()["forwarded"]) == 1
    at = (datetime.now() + timedelta(hours=2)).astimezone().replace(microsecond=0)
    err, out = _tool(client, token, "schedule_message", thread_id=GROUP, text="À demain", at=at.isoformat())
    assert not err and datetime.fromisoformat(out["scheduled_for"]) == at
    err, out = _tool(client, token, "list_scheduled_messages", thread_id=GROUP)
    assert [d["text"] for d in out["scheduled"]] == ["À demain"]
    err, out = _tool(client, token, "cancel_scheduled_message", thread_id=GROUP, scheduled_id=out["scheduled"][0]["id"])
    assert not err and driver._msg_state()["scheduled"] == {}
    err, text = _tool(client, token, "schedule_message", thread_id=GROUP, text="ok", at="demain matin")
    assert err and "ISO" in text


def test_mcp_uncertain_is_reported_and_not_retried(make_client):
    client, _w, driver = make_client()
    token = _enable(client, send=True)
    calls = []

    def unsure(*a):
        calls.append(a)
        raise MessageActionUncertain("envoi programmé non confirmé")

    driver.schedule_message = unsure
    at = (datetime.now() + timedelta(hours=2)).astimezone().isoformat()
    err, text = _tool(client, token, "schedule_message", thread_id=GROUP, text="ok", at=at)
    assert err and "non confirmé" in text and "vérifie dans Teams avant de recommencer" in text
    assert len(calls) == 1


def _ask(client, token, tool_name, arguments, answer):
    """Un appel en flux d'un client qui sait poser une question : la question, puis l'issue."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"}
    init = client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {"elicitation": {}}, "clientInfo": {"name": "t", "version": "1"}}})
    headers["Mcp-Session-Id"] = init.headers["mcp-session-id"]
    out: dict = {}

    def run():
        out["r"] = client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": 11, "method": "tools/call",
                                                             "params": {"name": tool_name, "arguments": arguments}})

    t = threading.Thread(target=run)
    t.start()
    asked: list = []
    for _ in range(250):
        asked = list(client.app.state.mcp_pending)
        if asked:
            break
        time.sleep(0.02)
    assert asked, "aucune question posée au client"
    assert client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": asked[0], "result": answer}).status_code == 202
    t.join(10)
    events = [json.loads(line[len("data: "):]) for line in out["r"].text.splitlines() if line.startswith("data: ")]
    question = next(e for e in events if e.get("method") == "elicitation/create")["params"]["message"]
    return question, events[-1]["result"]


def test_mcp_forward_and_schedule_ask_the_user_first_like_send_message(make_client, monkeypatch):
    import mcp_server

    monkeypatch.setattr(mcp_server, "ELICIT_TIMEOUT", 5)
    assert OUTWARD <= {t["name"] for t in mcp_server.TOOLS if t["_send"]}
    assert not QUIET & {t["name"] for t in mcp_server.TOOLS if t["_send"]}
    client, _w, driver = make_client()
    token = _enable(client, send=True)
    at = (datetime.now() + timedelta(hours=2)).astimezone().isoformat()
    forward = {"thread_id": GROUP, "message_ids": ["m8"], "to_thread_id": DM, "comment": "Pour info"}
    schedule = {"thread_id": GROUP, "text": "À demain", "at": at}
    # Refusé par l'utilisateur : rien ne part.
    question, result = _ask(client, token, "forward_message", forward, {"action": "decline"})
    assert "Sofia Marino" in question and "alerte de latence" in question and "Pour info" in question
    assert result["isError"] is True and "annulé" in result["content"][0]["text"]
    question, result = _ask(client, token, "schedule_message", schedule, {"action": "accept", "content": {"confirm": False}})
    assert "À demain" in question and "envoi programmé" in question and result["isError"] is True
    state = driver._msg_state()
    assert state["forwarded"] == [] and state["scheduled"] == {}
    # Confirmé : le geste part, une fois.
    _q, result = _ask(client, token, "forward_message", forward, {"action": "accept", "content": {"confirm": True}})
    assert result["isError"] is False and state["forwarded"] == [(GROUP, ["m8"], DM, "Pour info")]
    _q, result = _ask(client, token, "schedule_message", schedule, {"action": "accept", "content": {"confirm": True}})
    assert result["isError"] is False and [d["text"] for d in state["scheduled"].values()] == ["À demain"]
