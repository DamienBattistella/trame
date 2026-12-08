import json
from datetime import date, datetime, timezone

import pytest

import transcripts
from conftest import FakeBrain


def test_agent_discussion_keeps_context_and_history_between_screens(make_client):
    brain = FakeBrain(completion="Le créneau retenu est mardi à 14 h.")
    client, _, _ = make_client(brain=brain)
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
    for fact in ("14 h · Atelier", "Que dit le fil Teams ?"):
        assert fact in prompt


def test_agent_discussion_reads_only_a_known_meeting_transcript(make_client, fresh_home, monkeypatch):
    brain = FakeBrain(completion="La validation a été reportée.")
    client, watcher, _ = make_client(brain=brain)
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


def scripted_brain(monkeypatch, brain, *responses):
    sequence = iter(responses)

    def complete(prompt, timeout=None):
        brain.prompts.append(prompt)
        return next(sequence)

    monkeypatch.setattr(brain, "complete", complete)


def read(*calls):
    return "```trame-read\n" + json.dumps([{"name": name, "args": args} for name, args in calls]) + "\n```"


@pytest.mark.parametrize("attached,complete", [(True, True), (False, True), (True, False)])
def test_agent_counts_the_inbox_from_settings_or_detached(make_client, monkeypatch, attached, complete):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    watcher.cfg["ui"]["mail_knowledge"] = False  # Le réglage concerne les brouillons Teams.
    answer = "Il y a 67 mails." if complete else "Au moins 67 mails."
    scripted_brain(monkeypatch, brain, read(("count_inbox_mails", {"start": "2026-12-08"})), answer)
    commands = []

    def rpc(op, **args):
        commands.append((op, args))
        return {"ok": True, "count": 67, "complete": complete}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    body = {"question": "Combien de messages ai-je reçus aujourd'hui ?", "request_id": "a1"}
    if attached:
        body["screen"] = {"section": "settings", "label": "Réglages"}
    response = client.post("/api/agent/discuss", json=body)
    assert response.status_code == 200
    assert response.json()["answer"] == answer
    assert response.json()["run"]["steps"][2]["text"] == "Consultation · Décompte de mails reçus dans la boîte de réception"
    assert len(commands) == 1
    op, args = commands[0]
    assert op == "mailcount"
    for key, day in (("start", 8), ("end", 9)):
        expected = datetime(2026, 12, day).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        assert args[key] == expected
    assert '"count": 67' in brain.prompts[-1]
    assert f'"complete": {json.dumps(complete)}' in brain.prompts[-1]


def test_agent_can_follow_team_results_with_agenda_from_another_section(make_client, monkeypatch):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    scripted_brain(monkeypatch, brain,
                   read(("search_messages", {"query": "Atelier", "teams": True})),
                   read(("get_calendar", {"start": "2026-12-08"})),
                   "Agenda et Teams concordent.")
    team_calls = []
    calendar_calls = []

    def search(query, limit, deep):
        team_calls.append((query, deep))
        return {"scope": "recent", "results": [{"text": "Atelier à 14 h dans Teams"}]}

    def calendar(start, end):
        calendar_calls.append((start, end))
        return {"events": [{"title": "Atelier à 14 h dans l’agenda"}]}

    monkeypatch.setattr(watcher, "search_teams", search)
    monkeypatch.setattr(watcher, "calendar", calendar)
    response = client.post("/api/agent/discuss", json={
        "question": "Vérifie l’horaire de l’atelier.", "screen": {"section": "organigram", "label": "Organigramme"},
    })
    assert response.status_code == 200
    assert response.json()["answer"] == "Agenda et Teams concordent."
    assert team_calls == [("Atelier", False)]
    assert calendar_calls == [("2026-12-08", "2026-12-08")]
    assert "Atelier à 14 h dans Teams" in brain.prompts[-1]
    assert "Atelier à 14 h dans l’agenda" in brain.prompts[-1]


def test_agent_tool_rejects_writes_and_preserves_existing_confidentiality(make_client, monkeypatch):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    watcher.cfg.setdefault("mcp", {}).update({"enabled": True, "allow_send": True, "token": "test-only-token"})
    scripted_brain(monkeypatch, brain,
                   read(("set_paused", {"paused": True}),
                        ("read_mail", {"conversation_id": "mailconv01"}),
                        ("get_settings", {})),
                   "Le fil est privé.")
    monkeypatch.setattr(watcher, "mail_thread", lambda _: {
        "messages": [{"sensitivity": "private", "body": "MAIL PRIVE DE TEST"}], "truncated": False,
    })
    response = client.post("/api/agent/discuss", json={"question": "Lis le fil de mails."})
    assert response.status_code == 200
    assert watcher.state.paused is False
    prompt = brain.prompts[-1]
    assert "Source de consultation inconnue." in prompt
    assert "Mail confidentiel ou privé" in prompt
    assert "MAIL PRIVE DE TEST" not in prompt
    assert "test-only-token" not in prompt
    assert "set_paused" not in brain.prompts[0]


def test_agent_consults_the_calendar_with_a_mail_attached(make_client, monkeypatch):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    scripted_brain(monkeypatch, brain, read(("get_calendar", {"start": "2026-12-08"})), "Le créneau est libre.")
    monkeypatch.setattr(watcher, "_research", lambda *args, **kwargs: ("", ""))
    monkeypatch.setattr(watcher, "mail_thread", lambda _: {
        "messages": [{"id": "message01", "subject": "Proposition", "body": "Dispo pour 14 h ?", "sensitivity": "normal"}],
        "truncated": False,
    })
    monkeypatch.setattr(watcher, "calendar", lambda start, end: {"events": []})
    response = client.post("/api/mail/discuss", json={
        "question": "Mon agenda est-il libre ?", "conversation_id": "mailconv01", "message_id": "message01",
    })
    assert response.status_code == 200
    assert response.json()["answer"] == "Le créneau est libre."
    assert "Dispo pour 14 h ?" in brain.prompts[-1]
    assert 'get_calendar : {"start": "2026-12-08", "end": "2026-12-08", "events": []}' in brain.prompts[-1]
