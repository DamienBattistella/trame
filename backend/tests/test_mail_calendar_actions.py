import json

import pytest

from conftest import FakeBrain


CONVERSATION = "AAQkCALENDAR1"
MESSAGE = "AAMkCALENDAR1"
CURRENT = {
    "id": "AAMkEVENT001", "subject": "Visite", "start": "2026-12-14T13:10:00Z", "end": "2026-12-14T13:55:00Z",
    "location": "Paris", "all_day": False, "meeting": False,
}


@pytest.mark.parametrize(("request_text", "proposal", "expected_fields"), [
    ("Peux-tu créer ce rendez-vous ?", {"action": "create", "subject": "Visite", "start": "2026-12-14T14:10+01:00"},
     {"subject": "Visite", "start": "2026-12-14T13:10:00Z", "end": "2026-12-14T13:40:00Z"}),
    ("Décale cette visite à 16 h.", {"action": "update", "target_subject": "Visite", "target_day": "2026-12-14",
                                    "start": "2026-12-14T16:00+01:00"},
     {"start": "2026-12-14T15:00:00Z", "end": "2026-12-14T15:45:00Z"}),
    ("Supprime cette visite.", {"action": "delete", "target_subject": "Visite", "target_day": "2026-12-14"}, {}),
])
def test_discussion_prepares_then_executes_each_confirmed_action_once(
    make_client, monkeypatch, request_text, proposal, expected_fields,
):
    completion = "Voici la proposition.\n```trame-calendar\n" + json.dumps(proposal) + "\n```"
    brain = FakeBrain(completion=completion)
    client, watcher, _ = make_client(brain=brain)
    watcher.cfg["ui"]["mail_source"] = "outlook"
    monkeypatch.setattr(watcher.outlook_mail, "mail_thread", lambda *args, **kwargs: [
        {"id": MESSAGE, "subject": "Convocation", "body": "Visite le 14 décembre à 14 h 10", "sensitivity": "normal"},
    ])
    monkeypatch.setattr(watcher, "_research", lambda *args, **kwargs: ("", ""))
    commands = []

    def rpc(op, **args):
        commands.append((op, args))
        if op == "mailanalysisfiles":
            return {"ok": True, "files": {}}
        if op == "calendarprepare":
            return {"ok": True, "account": "moi@example.com", "event": CURRENT if args["target"] else None}
        return {"ok": True}

    monkeypatch.setattr(watcher.outlook_mail, "_rpc", rpc)
    response = client.post("/api/mail/discuss", json={
        "conversation_id": CONVERSATION, "message_id": MESSAGE, "question": request_text,
    })
    result = response.json()
    assert result["answer"] == "Voici la proposition."
    assert "Trame présentera les détails" in brain.prompts[-1]
    assert [op for op, _ in commands] == ["mailanalysisfiles", "calendarprepare"]
    action = result["calendar_action"]
    creating = proposal["action"] == "create"
    assert action["action"] == proposal["action"] and action["default_duration"] is creating
    assert (action["previous"] is None) is creating
    assert (action["proposed"] is None) is (proposal["action"] == "delete")
    assert ("account" not in action) and ("id" not in (action["previous"] or {}))
    body = {"proposal_id": action["id"]}
    path = "/api/mail/discuss/calendar/confirm"
    assert client.post(path, json=body).status_code == 200
    assert client.post(path, json=body).status_code == 409
    assert commands[2:] == [("calendarapply", {
        "action": proposal["action"], "event": None if creating else CURRENT,
        "account": "moi@example.com", "fields": expected_fields,
    })]
