"""Contrat entre l'interface et le moteur : ce que l'interface envoie vraiment est accepté,
et un refus du moteur lui arrive en clair, en français."""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from models import MessageRef

DM = "19:aa11@thread.v2"
DM_URL = "/api/threads/19%3Aaa11%40thread.v2"
SOFIA = "Sofia Marino"
ORIGIN = {"Origin": "http://tauri.localhost"}


def test_message_ref_accepts_an_empty_text_with_an_id():
    # Une image ou un fichier seul n'a pas de texte : l'identifiant suffit à le désigner.
    assert MessageRef(id="123", text="").text == ""
    assert MessageRef(id="123").text == ""


@pytest.mark.parametrize("ref", [{"text": ""}, {"id": None, "text": "  "}, {"id": " ", "text": ""}, {"sender": SOFIA}])
def test_message_ref_needs_an_id_or_a_text(ref):
    with pytest.raises(ValidationError):
        MessageRef(**ref)


def test_react_to_a_message_without_text(make_client):
    client, _watcher, driver = make_client()
    r = client.post(f"{DM_URL}/react", json={"message": {"id": "m2", "sender": SOFIA, "text": "", "at": "16:42"}, "reaction": "like"})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert driver.reactions == {f"{DM}/m2": ["like"]}


def test_delete_a_message_without_text_is_not_a_validation_error(make_client):
    client, _watcher, _driver = make_client()
    # Le message m2 est de Sofia : refus métier (403), plus « Requête invalide ».
    r = client.post(f"{DM_URL}/delete", json={"message": {"id": "m2", "sender": SOFIA, "text": ""}})
    assert r.status_code == 403 and "Requête invalide" not in r.json()["error"]


def test_empty_text_with_an_id_still_checks_the_author(make_client):
    client, _watcher, driver = make_client()
    r = client.post(f"{DM_URL}/react", json={"message": {"id": "m2", "sender": "Quelqu'un d'autre", "text": ""}, "reaction": "like"})
    assert r.status_code == 409 and driver.reactions == {}


def test_react_without_id_nor_text_is_refused(make_client):
    client, _watcher, driver = make_client()
    r = client.post(f"{DM_URL}/react", json={"message": {"sender": SOFIA, "text": ""}, "reaction": "like"})
    assert r.status_code == 422 and driver.reactions == {}


def test_no_quoted_reply_to_a_message_without_text(make_client):
    client, _watcher, driver = make_client()
    r = client.post(f"{DM_URL}/send", json={"text": "Bien vu", "reply_to": {"id": "m2", "sender": SOFIA, "text": ""}})
    assert r.status_code == 422 and r.json()["ok"] is False
    assert driver.typed == [] and driver.replies == []


def test_unexpected_engine_error_reaches_the_ui(make_client, monkeypatch):
    client, watcher, _driver = make_client()

    def boom():
        raise OSError("disque plein")

    monkeypatch.setattr(watcher, "forget_soul_signals", boom)
    r = client.post("/api/soul/signals/forget", headers=ORIGIN)
    assert r.status_code == 500
    assert r.json() == {"ok": False, "error": "Erreur interne du moteur : OSError"}
    # Sans cet en-tête, l'application installée ne lit pas la réponse et annonce un moteur injoignable.
    assert r.headers["access-control-allow-origin"] == ORIGIN["Origin"]
    assert any("Erreur interne du moteur" in item.text and "disque plein" in item.text for item in watcher.state.logs)


def test_action_errors_keep_their_own_answer(make_client):
    client, _watcher, _driver = make_client()
    r = client.post("/api/threads/19%3Ainconnu%40thread.v2/react", headers=ORIGIN,
                    json={"message": {"id": "m2", "text": "x"}, "reaction": "like"})
    assert r.status_code == 404 and r.json()["ok"] is False
    assert r.headers["access-control-allow-origin"] == ORIGIN["Origin"]


def test_meeting_brief_accepts_what_the_ui_sends(make_client):
    """Fiche avant réunion (#469) : le corps de `prepareMeetingBrief` (ui/src/api.ts) tel quel,
    y compris un événement Google sans conversation ni début connu, est accepté."""
    client, _watcher, _driver = make_client()
    body = {"title": "Point hebdo", "date": "2030-05-06", "start": "", "thread_id": "", "event_id": "g-1",
            "meeting_id": "", "organizer": "", "attendees": [{"name": "Bruno", "response": "pending", "optional": True}]}
    r = client.post("/api/meeting-brief", json=body)
    assert r.status_code == 200 and r.json()["brief"]["participants"][0]["name"] == "Bruno"
    # Une date illisible : refus en clair, en français.
    r = client.post("/api/meeting-brief", json={**body, "date": "06/05/2030"})
    assert r.status_code == 422 and "Requête invalide" not in r.json().get("error", "")
