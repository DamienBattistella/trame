import base64
import io
import json
import zipfile
from datetime import date, datetime, timezone
from urllib.parse import parse_qs, urlsplit

import pytest

import transcripts
from conftest import FakeBrain


def attachment(name, content, mime=None):
    return {"name": name, "data": base64.b64encode(content).decode("ascii"), "type": mime}


def test_agent_discussion_reads_attached_documents_and_images(make_client):
    class ImageBrain(FakeBrain):
        supports_images = True

        def complete(self, prompt, timeout=None, images=()):
            self.images = images
            return super().complete(prompt, timeout)

    workbook = io.BytesIO()
    with zipfile.ZipFile(workbook, "w") as archive:
        archive.writestr("xl/worksheets/sheet1.xml", "<worksheet><sheetData><row>"
                         '<c t="inlineStr"><is><t>Atelier mardi</t></is></c>'
                         "</row></sheetData></worksheet>")
    image = attachment("capture.png", b"\x89PNG\r\n\x1a\nexample", "image/png")
    brain = ImageBrain(completion="L’atelier est mardi.")
    client, _, _ = make_client(brain=brain)
    response = client.post("/api/agent/discuss", json={
        "question": "Analyse les fichiers joints.",
        "screen": {"section": "morning", "label": "Matin"},
        "attachments": [image, attachment("agenda.xlsx", workbook.getvalue()),
                        attachment("note.md", b"Salle B\npassword=faux-parametre")],
    })
    assert response.status_code == 200
    assert brain.images == [f"data:image/png;base64,{image['data']}"]
    prompt = brain.prompts[-1]
    for value in ("agenda.xlsx", "Atelier mardi", "note.md", "Salle B", "capture.png", "[masqué]"):
        assert value in prompt
    assert "faux-parametre" not in prompt


@pytest.mark.parametrize(("file", "error"), [
    (attachment("capture.png", b"\x89PNG\r\n\x1a\nexample"), "le modèle choisi ne lit pas les images"),
    (attachment("archive.zip", b"PK"), "format non pris en charge"),
    ({"name": "note.txt", "data": "!"}, "contenu illisible"),
])
def test_agent_discussion_explains_file_errors_before_calling_model(make_client, file, error):
    brain = FakeBrain(completion="Réponse de test")
    client, _, _ = make_client(brain=brain)
    response = client.post("/api/agent/discuss", json={"question": "Lis ce fichier.", "attachments": [file]})
    assert response.status_code == 422
    assert error in response.json()["error"]
    assert not brain.prompts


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


def test_agent_discussion_accepts_presence_screen(make_client):
    brain = FakeBrain(completion="Bonjour.")
    client, _, _ = make_client(brain=brain)
    response = client.post("/api/agent/discuss", json={
        "question": "Bonjour.",
        "screen": {"section": "presence", "label": "Présence"},
    })
    assert response.status_code == 200
    assert "presence · Présence" in brain.prompts[-1]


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


@pytest.mark.parametrize("mail_attached", [False, True])
def test_agent_rewrites_commands_into_a_readable_github_issue(make_client, monkeypatch, mail_attached):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    title = "Corriger l’erreur de synchronisation (API)"
    description = "## Contexte\n\nLa réponse contient `null`.\n\n- Vérifier le décodage."
    draft = {"repo": "example/portail", "title": title, "body": description}
    commands = ('Je vérifie le dépôt.\n\n<invoke name="Bash"> '
                '<parameter name="command">gh issue list -R example/portail</parameter> </invoke>')
    scripted_brain(monkeypatch, brain, commands, f"```trame-issue\n{json.dumps(draft)}\n```")
    body = {"question": "Crée une issue sur le projet GitHub.", "request_id": "155ee123"}
    path = "/api/agent/discuss"
    if mail_attached:
        path = "/api/mail/discuss"
        body.update(conversation_id="mailconv01", message_id="message01")
        monkeypatch.setattr(watcher, "_research", lambda *args, **kwargs: ("", ""))
        monkeypatch.setattr(watcher, "mail_thread", lambda _: {
            "messages": [{"id": "message01", "subject": "Incident de synchronisation", "sensitivity": "normal",
                          "body": "Le projet example/portail renvoie null."}],
            "truncated": False,
        })

    result = client.post(path, json=body)
    assert result.status_code == 200
    payload = result.json()
    answer = payload["answer"]
    assert "<invoke" not in answer and "trame-issue" not in answer and "gh issue list" not in answer
    assert "Brouillon d’issue GitHub" in answer and f"### {title}\n\n{description}" in answer
    assert payload["issue_form"]["prefilled"] is True
    link = urlsplit(payload["issue_form"]["url"])
    assert (link.scheme, link.netloc, link.path) == ("https", "github.com", "/example/portail/issues/new")
    assert parse_qs(link.query) == {"title": [title], "body": [description]}
    assert "gh issue list" not in brain.prompts[-1]
    assert any(step["text"] == "Brouillon d’issue préparé" for step in result.json()["run"]["steps"])


@pytest.mark.parametrize("completion,expected,attempts", [
    ('<invoke name="Bash"> <parameter name="command">gh issue create', "réponse lisible", 2),
    ('```trame-issue\n{"repo":"example/..","title":"Titre","body":"Description"}\n```', "brouillon d’issue est illisible", 1),
])
def test_agent_shows_a_readable_error_for_unusable_issue_output(make_client, completion, expected, attempts):
    brain = FakeBrain(completion=completion)
    client, _, _ = make_client(brain=brain)
    result = client.post("/api/agent/discuss", json={"question": "Crée une issue sur GitHub."})
    assert result.status_code == 200
    answer = result.json()["answer"]
    assert expected in answer and "gh issue create" not in answer and "trame-issue" not in answer
    assert len(brain.prompts) == attempts


def test_agent_keeps_the_full_preview_when_the_github_url_would_be_too_long(make_client):
    description = "Détail de l’erreur.\n" * 400
    draft = {"repo": "example/portail", "title": "Corriger l’erreur", "body": description}
    brain = FakeBrain(completion=f"```trame-issue\n{json.dumps(draft)}\n```")
    client, _, _ = make_client(brain=brain)
    result = client.post("/api/agent/discuss", json={"question": "Crée une issue sur example/portail."})
    assert result.status_code == 200
    payload = result.json()
    assert payload["answer"].endswith(description.strip())
    assert payload["issue_form"] == {"url": "https://github.com/example/portail/issues/new", "prefilled": False}


def read(*calls):
    return "```trame-read\n" + json.dumps([{"name": name, "args": args} for name, args in calls]) + "\n```"


@pytest.mark.parametrize("attached,complete", [(True, True), (False, True), (True, False)])
def test_agent_counts_the_inbox_from_settings_or_detached(make_client, monkeypatch, attached, complete):
    brain = FakeBrain()
    client, watcher, _ = make_client(brain=brain)
    monkeypatch.setattr(watcher.skills, "active", lambda: [])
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
        "attachments": [attachment("note.txt", b"Confirmer la salle B")],
    })
    assert response.status_code == 200
    assert response.json()["answer"] == "Le créneau est libre."
    assert "Dispo pour 14 h ?" in brain.prompts[-1]
    assert "Confirmer la salle B" in brain.prompts[-1]
    assert 'get_calendar : {"start": "2026-12-08", "end": "2026-12-08", "events": []}' in brain.prompts[-1]
