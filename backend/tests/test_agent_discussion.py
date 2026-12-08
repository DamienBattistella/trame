import json
from datetime import date

import transcripts
from conftest import FakeBrain


def test_agent_discussion_keeps_context_and_history_between_screens(make_client, monkeypatch):
    brain = FakeBrain(completion="Le créneau retenu est mardi à 14 h.")
    client, watcher, _ = make_client(brain=brain)
    monkeypatch.setattr(watcher, "_research", lambda *args: ("Extrait du dépôt", "Extrait Outlook"))
    response = client.post("/api/agent/discuss", json={
        "question": "Cela correspond-il à la décision prise dans l’autre écran ?",
        "request_id": "a1",
        "history": [{"question": "Que dit le fil Teams ?", "answer": "Il indique mardi à 14 h."}],
        "screen": {"section": "calendar", "label": "Calendrier · mardi", "text": "14 h · Atelier"},
    })
    assert response.status_code == 200
    result = response.json()
    assert result["answer"] == brain.completion
    assert result["run"]["requestId"] == "a1"
    assert result["run"]["status"] == "done"
    assert result["run"]["steps"][0]["text"] == "Écran joint : Calendrier · mardi"
    prompt = brain.prompts[-1]
    for fact in ("14 h · Atelier", "Que dit le fil Teams ?", "Extrait du dépôt", "Extrait Outlook"):
        assert fact in prompt


def test_agent_discussion_reads_only_a_known_meeting_transcript(make_client, fresh_home, monkeypatch):
    brain = FakeBrain(completion="La validation a été reportée.")
    client, watcher, _ = make_client(brain=brain)
    monkeypatch.setattr(watcher, "_research", lambda *args: ("", ""))
    monkeypatch.setattr(transcripts, "chosen_dir", lambda _home: fresh_home)
    meeting = {"meeting_id": "meeting-1", "thread_id": "thread-1", "mid": "1",
               "title": "Atelier", "date": "2030-05-03", "transcript": True}
    transcripts.store_meetings(fresh_home, [meeting], "2030-05-03T16:00:00")
    filename = transcripts.file_name("Atelier", date(2030, 5, 3))
    (fresh_home / filename).write_text("Validation reportée à lundi.", encoding="utf-8")

    screen = {"section": "meetings", "label": "Atelier", "meeting_id": "meeting-1"}
    assert client.post("/api/agent/discuss", json={"question": "Quelle décision ?", "screen": screen}).status_code == 200
    assert "Validation reportée à lundi." in brain.prompts[-1]

    screen["meeting_id"] = "autre"
    assert client.post("/api/agent/discuss", json={"question": "Quelle décision ?", "screen": screen}).status_code == 200
    assert "Validation reportée à lundi." not in brain.prompts[-1]


def test_general_agent_proposes_an_outlook_event_and_confirms_it_once(make_client, monkeypatch):
    proposal = {"action": "create", "subject": "Atelier", "start": "2030-05-03T14:00+02:00"}
    brain = FakeBrain(completion="Voici le rendez-vous.\n```trame-calendar\n" + json.dumps(proposal) + "\n```")
    client, watcher, _ = make_client(brain=brain)
    watcher.cfg["ui"]["mail_source"] = "outlook"
    monkeypatch.setattr(watcher, "_research", lambda *args: ("", ""))
    commands = []

    def rpc(op, **args):
        commands.append((op, args))
        return {"ok": True, "account": "moi@example.com", "event": None}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    response = client.post("/api/agent/discuss", json={"question": "Crée un atelier le 3 mai 2030 à 14 h."})
    assert response.status_code == 200
    assert [op for op, _ in commands] == ["calendarprepare"]
    action = response.json()["calendar_action"]
    assert action["proposed"]["start"] == "2030-05-03T12:00:00Z"
    assert action["proposed"]["end"] == "2030-05-03T12:30:00Z"

    confirmation = {"proposal_id": action["id"]}
    path = "/api/mail/discuss/calendar/confirm"
    assert client.post(path, json=confirmation).status_code == 200
    assert client.post(path, json=confirmation).status_code == 409
    assert [op for op, _ in commands] == ["calendarprepare", "calendarapply"]
