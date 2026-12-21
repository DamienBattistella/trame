"""Tests du résumé du matin préparé par l'agent (logique pure + endpoints API)."""
from __future__ import annotations

import json
from datetime import date, datetime
from pathlib import Path

import pytest

import morning_brief as mb


def test_heuristic_mail_filters_noise_and_keeps_requests():
    noise = {
        "from": {"name": "GitHub", "address": "notifications@github.com"},
        "subject": "PR merged?",
        "preview": "Peux-tu vérifier ?",
        "read": False,
        "flagged": False,
    }
    assert mb.heuristic_mail_needs_reply(noise, "damien@dedalus.com") is None

    mine = {
        "from": {"name": "Moi", "address": "damien@dedalus.com"},
        "subject": "Question ?",
        "preview": "Peux-tu valider ?",
        "read": True,
        "flagged": True,
    }
    assert mb.heuristic_mail_needs_reply(mine, "damien@dedalus.com") is None

    real = {
        "from": {"name": "Claire Moreau", "address": "claire@dedalus.com"},
        "subject": "Validation lot 2",
        "preview": "Peux-tu confirmer la date avant midi ?",
        "read": False,
        "flagged": True,
        "importance": "high",
    }
    verdict = mb.heuristic_mail_needs_reply(real, "damien@dedalus.com")
    assert verdict is not None
    assert verdict[1] == "urgent"


def test_parse_response_handles_code_fences():
    raw = """Voici la synthèse :
```json
{
  "summary": "Matinée chargée.",
  "focus_advice": "Traite Claire d'abord.",
  "agenda_prep": {"ev1": "Relire le lot 2"},
  "mails_needing_reply": [{"conversation_id": "c1", "why": "Attend validation", "priority": "urgent"}],
  "message_reasons": {"t1": "PR à relire"},
  "tasks": [{"title": "Répondre à Claire", "source": "mail", "source_ref": "c1", "priority": "urgent", "note": "avant midi"}]
}
```"""
    digest = mb.parse_response(raw)
    assert digest.summary == "Matinée chargée."
    assert digest.mails_needing_reply[0].conversation_id == "c1"
    assert digest.tasks[0].source == "mail"


def test_merge_tasks_preserves_manual_and_done_agent_tasks():
    existing = [
        {"id": "a1", "title": "Répondre à Claire", "done": True, "source": "mail", "source_ref": "c1",
         "priority": "urgent", "note": "", "origin": "agent", "created_at": "2026-12-11T08:00:00"},
        {"id": "a2", "title": "Ancienne tâche cochée", "done": True, "source": "teams", "source_ref": "t-old",
         "priority": "normal", "note": "", "origin": "agent", "created_at": "2026-12-11T08:00:00"},
        {"id": "u1", "title": "Appeler la DSI", "done": False, "source": "manual", "source_ref": "",
         "priority": "normal", "note": "", "origin": "user", "created_at": "2026-12-11T08:15:00"},
    ]
    generated = [
        {"title": "Répondre à Claire (mis à jour)", "source": "mail", "source_ref": "c1", "priority": "urgent", "note": "avant 12h"},
        {"title": "Relire la PR #418", "source": "teams", "source_ref": "t1", "priority": "normal", "note": ""},
    ]
    merged = mb.merge_tasks(existing, generated, "2026-12-11T09:00:00")
    by_id = {t["id"]: t for t in merged}
    assert by_id["a1"]["done"] is True
    assert by_id["a1"]["title"] == "Répondre à Claire (mis à jour)"
    assert "a2" in by_id and by_id["a2"]["done"] is True
    assert "u1" in by_id and by_id["u1"]["origin"] == "user"
    assert any(t["source_ref"] == "t1" and t["done"] is False for t in merged)


def test_store_crud_and_persistence(tmp_path: Path):
    path = tmp_path / "morning_brief.json"
    store = mb.MorningBriefStore(path)
    today = date.today().isoformat()
    assert store.get(today) is None

    task = store.add_task(today, "Préparer la démo", priority="urgent")
    assert task["origin"] == "user"
    assert task["done"] is False

    updated = store.update_task(today, task["id"], done=True)
    assert updated["done"] is True

    reloaded = mb.MorningBriefStore(path)
    brief = reloaded.get(today)
    assert brief is not None
    assert len(brief["tasks"]) == 1
    assert brief["tasks"][0]["done"] is True

    reloaded.delete_task(today, task["id"])
    assert reloaded.get(today)["tasks"] == []


def test_api_morning_brief_generate_and_tasks(make_client):
    client, watcher, _driver = make_client()
    today = date.today().isoformat()

    # Aucun résumé au départ
    r0 = client.get("/api/morning-brief", params={"day": today})
    assert r0.status_code == 200
    assert r0.json()["brief"] is None

    # Simuler un agenda et des mails Outlook (dont un mail bruit et un mail en attente)
    watcher.calendar = lambda start, end, now=None: {
        "events": [
            {"id": "ev-1", "subject": "Point quotidien", "date": today, "start": "09:30", "end": "09:45",
             "organizer": "Sofia", "response": "accepted", "join_url": "https://teams.microsoft.com/l/meetup-join/1"},
            {"id": "ev-2", "subject": "Atelier facturation", "date": today, "start": "14:00", "end": "15:00",
             "organizer": "Julie", "response": "notResponded", "is_organizer": False},
        ]
    }
    watcher.mail_inbox = lambda folder="inbox": {
        "me": {"name": "Damien", "address": "damien@dedalus.com"},
        "messages": [
            {"id": "m-1", "conversation_id": "conv-1", "subject": "Validation lot 2",
             "from": {"name": "Claire Moreau", "address": "claire@dedalus.com"},
             "received": f"{today}T07:45:00", "read": False, "focused": True, "flagged": True,
             "importance": "high", "preview": "Peux-tu valider le périmètre avant midi ?"},
            {"id": "m-2", "conversation_id": "conv-2", "subject": "Newsletter hebdo",
             "from": {"name": "Comms", "address": "noreply@dedalus.com"},
             "received": f"{today}T07:00:00", "read": False, "focused": True, "flagged": False,
             "importance": "normal", "preview": "Les nouvelles de la semaine."},
        ],
    }

    r1 = client.post("/api/morning-brief/generate", json={"day": today})
    assert r1.status_code == 200
    brief = r1.json()["brief"]
    assert brief["day"] == today
    assert len(brief["agenda"]) == 2
    assert len(brief["invitations"]) == 1
    assert [m["conversation_id"] for m in brief["mails"]] == ["conv-1"]
    assert len(brief["tasks"]) >= 1

    # Ajouter une tâche manuelle, la cocher, régénérer et vérifier qu'elle survit
    r_add = client.post("/api/morning-brief/tasks", json={"day": today, "title": "Appeler RH", "priority": "normal"})
    assert r_add.status_code == 200
    manual_id = r_add.json()["task"]["id"]

    r_patch = client.patch(f"/api/morning-brief/tasks/{manual_id}", json={"day": today, "done": True})
    assert r_patch.status_code == 200
    assert r_patch.json()["task"]["done"] is True

    r2 = client.post("/api/morning-brief/generate", json={"day": today})
    assert r2.status_code == 200
    tasks_after = r2.json()["brief"]["tasks"]
    assert any(t["id"] == manual_id and t["done"] is True for t in tasks_after)

    r_del = client.delete(f"/api/morning-brief/tasks/{manual_id}", params={"day": today})
    assert r_del.status_code == 200
    r_get = client.get("/api/morning-brief", params={"day": today})
    assert all(t["id"] != manual_id for t in r_get.json()["brief"]["tasks"])


def test_api_morning_task_refusals_say_why_instead_of_crashing(make_client):
    """Un refus du « Matin » (tâche inconnue, titre vide) répond 404 / 422 avec sa raison,
    pas une erreur 500 : les routes levaient HTTPException sans l'importer."""
    client, _watcher, _driver = make_client()
    today = date.today().isoformat()

    empty = client.post("/api/morning-brief/tasks", json={"day": today, "title": "   "})
    assert empty.status_code == 422
    assert empty.json()["error"] == "Le titre de la tâche est vide."

    assert client.post("/api/morning-brief/tasks", json={"day": today, "title": "Appeler RH"}).status_code == 200
    missing = client.delete("/api/morning-brief/tasks/nope", params={"day": today})
    assert missing.status_code == 404 and missing.json()["error"] == "Tâche introuvable."
    unknown = client.patch("/api/morning-brief/tasks/nope", json={"day": today, "done": True})
    assert unknown.status_code == 404 and unknown.json()["error"] == "Tâche introuvable."
