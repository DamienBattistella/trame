from __future__ import annotations
import json

import pytest

from conftest import FakeBrain, RefusingDriver
import config as cfgmod
from models import IncomingMessage, Surface, WatchEntity

DM_DRAFT = "19:bb22@thread.v2"
DM_AUTO = "19:aa11@thread.v2"


def _msg(thread_id: str, text: str = "Salut, tu as un moment ?", mentions=None, surface=Surface.dm):
    return IncomingMessage(thread_id=thread_id, sender="Quelqu'un", text=text, received_at="10:00", surface=surface, mentions=mentions or [])


def _queue(watcher, thread_id=DM_DRAFT, text="Salut, tu as un moment ?"):
    assert watcher._process(_msg(thread_id, text), force_draft=True) == "draft"
    return next(d for d in watcher.state.drafts if d.thread_id == thread_id)


def test_one_draft_per_thread(make_client):
    _client, watcher, _driver = make_client()
    watcher._process(_msg(DM_DRAFT, "premier"))
    watcher._process(_msg(DM_DRAFT, "second"))
    drafts = [d for d in watcher.state.drafts if d.thread_id == DM_DRAFT]
    assert len(drafts) == 1 and drafts[0].incoming == "second"


def test_unwatched_and_group_without_mention_ignored(make_client):
    _client, watcher, _driver = make_client()
    assert watcher._process(_msg("19:dd44@thread.v2", surface=Surface.channel)) is None
    assert watcher._process(_msg("19:cc33@thread.v2", surface=Surface.group)) is None
    assert watcher._process(_msg("19:cc33@thread.v2", mentions=["Damien"], surface=Surface.group)) == "draft"


def test_send_uses_edited_text(make_client):
    client, watcher, driver = make_client()
    d = _queue(watcher)
    r = client.post(f"/api/drafts/{d.id}/send", json={"text": "  Texte modifié  "})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert driver.typed == [(DM_DRAFT, "Texte modifié", True)]
    assert all(x.id != d.id for x in watcher.state.drafts)


def test_send_without_body_uses_proposal(make_client):
    client, watcher, driver = make_client()
    d = _queue(watcher)
    assert client.post(f"/api/drafts/{d.id}/send").json() == {"ok": True}
    assert driver.typed == [(DM_DRAFT, "Réponse de test", True)]


def test_send_blank_text_falls_back_to_proposal(make_client):
    client, watcher, driver = make_client()
    d = _queue(watcher)
    assert client.post(f"/api/drafts/{d.id}/send", json={"text": "   "}).status_code == 200
    assert driver.typed[0][1] == "Réponse de test"


def test_send_unknown_draft(make_client):
    client, _watcher, _driver = make_client()
    r = client.post("/api/drafts/nope/send", json={"text": "x"})
    assert r.status_code == 404 and r.json()["ok"] is False and r.json()["error"]


def test_thread_send_uses_saved_text_after_its_draft_disappears(make_client):
    client, watcher, driver = make_client()
    draft = _queue(watcher)
    watcher.dismiss_draft(draft.id)
    replacement = _queue(watcher, text="Un nouveau message")

    r = client.post(f"/api/threads/{DM_DRAFT}/send", json={"text": "Mon texte", "draft_id": draft.id})

    assert r.json() == {"ok": True}
    assert driver.typed == [(DM_DRAFT, "Mon texte", True)]
    assert watcher.state.drafts == [replacement]


def test_thread_send_consumes_its_draft_when_present(make_client):
    client, watcher, driver = make_client()
    draft = _queue(watcher)

    r = client.post(f"/api/threads/{DM_DRAFT}/send", json={"text": "Mon texte", "draft_id": draft.id})

    assert r.json() == {"ok": True}
    assert driver.typed == [(DM_DRAFT, "Mon texte", True)]
    assert watcher.state.drafts == []


def test_thread_send_rejects_a_draft_from_another_thread(make_client):
    client, watcher, driver = make_client()
    draft = _queue(watcher)

    r = client.post(f"/api/threads/{DM_AUTO}/send", json={"text": "Mon texte", "draft_id": draft.id})

    assert r.status_code == 409
    assert driver.typed == []
    assert watcher.state.drafts == [draft]


def test_thread_send_does_not_fall_back_while_the_missing_draft_is_in_flight(make_client):
    client, watcher, driver = make_client()
    draft = _queue(watcher)

    with watcher._claim(draft.id):
        watcher.dismiss_draft(draft.id)
        r = client.post(f"/api/threads/{DM_DRAFT}/send", json={"text": "Mon texte", "draft_id": draft.id})

    assert r.status_code == 409
    assert driver.typed == []


def test_send_refused_when_thread_not_confirmed(make_client):
    client, watcher, driver = make_client(driver=RefusingDriver(interval=9999))
    d = _queue(watcher)
    r = client.post(f"/api/drafts/{d.id}/send", json={"text": "Version éditée"})
    assert r.status_code == 409 and r.json()["ok"] is False
    assert driver.typed == []
    kept = next(x for x in watcher.state.drafts if x.id == d.id)
    assert kept.proposal == "Version éditée"
    assert watcher.state.logs[0].level == "warn"


def test_type_reply_guard_on_mock():
    from drivers.mock import MockTeamsDriver
    driver = MockTeamsDriver(interval=9999)
    assert driver.type_reply("19:inconnu@thread.v2", "x", send=True) is False
    assert driver.typed == []
    driver._active = DM_DRAFT
    assert driver._type_into_active(DM_AUTO, "x", send=True) is False
    assert driver.type_reply(DM_AUTO, "x", send=True) is True
    assert driver.active_thread() == DM_AUTO


def test_auto_send_and_refusal(make_client):
    _client, watcher, driver = make_client()
    assert watcher._process(_msg(DM_AUTO)) == "sent"
    assert driver.typed == [(DM_AUTO, "Réponse de test", True)]

    _client2, watcher2, driver2 = make_client(driver=RefusingDriver(interval=9999))
    assert watcher2._process(_msg(DM_AUTO)) == "draft"
    assert driver2.typed == []
    assert any(d.thread_id == DM_AUTO for d in watcher2.state.drafts)


def test_auto_forced_to_draft_by_filter_on_incoming(make_client):
    _client, watcher, driver = make_client()
    assert watcher._process(_msg(DM_AUTO, "Question sur mon salaire")) == "draft"
    assert driver.typed == []


def test_compose_types_without_sending(make_client):
    client, watcher, driver = make_client()
    d = _queue(watcher)
    r = client.post(f"/api/drafts/{d.id}/compose", json={"text": "À finir dans Teams"})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert driver.typed == [(DM_DRAFT, "À finir dans Teams", False)]
    assert any(x.id == d.id for x in watcher.state.drafts)


def test_compose_refused(make_client):
    client, watcher, driver = make_client(driver=RefusingDriver(interval=9999))
    d = _queue(watcher)
    r = client.post(f"/api/drafts/{d.id}/compose")
    assert r.status_code == 409 and r.json()["ok"] is False
    assert driver.typed == []


def test_catchup_forces_draft_mode(make_client):
    client, watcher, driver = make_client()
    r = client.post("/api/catchup")
    assert r.status_code == 200
    body = r.json()
    # Toutes les conversations sont suivies : chaque non-lu a son brouillon.
    assert body["ok"] is True and body["queued"] == 4
    assert driver.typed == []
    threads = {d.thread_id for d in watcher.state.drafts}
    assert threads == {DM_AUTO, DM_DRAFT, "19:cc33@thread.v2", "19:ee55@thread.v2"}
    assert next(d for d in watcher.state.drafts if d.thread_id == DM_AUTO).mode == "auto"


def test_catchup_respects_pause(make_client):
    client, watcher, _driver = make_client()
    client.post("/api/pause", json={"paused": True})
    r = client.post("/api/catchup")
    assert r.status_code == 409 and r.json()["ok"] is False
    assert watcher.state.drafts == []


def test_settings_get(make_client):
    client, _watcher, _driver = make_client()
    r = client.get("/api/settings").json()
    assert r["ok"] is True
    assert r["settings"] == {
        "onboarded": False,
        "brain": "claude",
        "models": {"claude_model": "haiku", "claude_effort": "", "copilot_model": "gpt-6-luna", "copilot_effort": "low"},
        "github": {"enabled": True, "all_repos": True, "repos_allowlist": [], "knowledge": True,
                   "write": {"enabled": False, "all_repos": False, "repos_allowlist": [],
                             "path_template": "docs/comptes-rendus/{date}-{slug}.md", "draft": True, "auto_report": False,
                             "default_repo": "Dedalus-ERP-PAS/alliage"}},
        "safety": {
            "auto_pause_on_screen_share": True,
            "selftest_gate": True,
            "countdown_seconds": 0,
            "never_auto_send_if_message_contains": ["mot de passe", "confidentiel", "RH", "salaire"],
            "mark_auto_replies": True,
            "auto_max_per_hour": 5,
            "auto_quiet_hours": False,
            "auto_quiet_from": "19:00",
            "auto_quiet_to": "08:00",
            "auto_weekends": True,
        },
        "brief": {"enabled": True, "last_messages": 30, "range": "messages"},
        "follow_ups": {"enabled": True, "delay_hours": 24},
        "meeting_brief": {"enabled": True, "auto": True, "lead_minutes": 60},
        "archive": {"after_days": 0, "hide_in_teams": False},
        "telemetry": {"enabled": False, "endpoint": "", "include_content": False},
        "mcp": {"enabled": False, "token": "", "allow_send": False, "lan": False, "remote_servers": [], "agents": []},
        "teams_web": {"enabled": True, "realtime": True, "attachments_api": True, "files_api": True, "typing": True},
        "labs": {"my_day": False, "reach_times": False, "morning_brief": False},
        "reports": {"format": ""},
        "ui": {"conversation_sort": "recent", "update_check_minutes": 15, "theme": "dark", "notification_sound": "off",
            "conversation_list_width": None, "mail_list_width": None, "call_pane_width": None,
            "conversation_notification_sound": "off", "mail_notification_sound": "off", "update_notification_sound": "UpdateChime",
            "event_alerts": True, "event_notification_sound": "Reminder",
            "presence_calendar": True, "presence_idle_minutes": 5,
            "calendar_view": "week", "calendar_source": "outlook", "calendar_personal": False, "emoji_tone": 0, "send_delay": 5, "entourage_view": "list", "org_depth": 3, "mail_focus": "focused", "mail_folder": "inbox", "mail_source": "outlook", "activity_unread_only": False, "mail_watch": False, "mail_knowledge": True, "mail_signature": "",
            "notifications": True, "notify_silent": False, "notify_scope": "all", "notify_quiet": False, "notify_quiet_from": "19:00", "notify_quiet_to": "08:00", "calls_filter": "all", "call_view": "full", "calls_seen_at": None, "inbox_view": "chats", "teams_open": [], "rail_pinned": [], "mcp_servers_view": "map"},
        "automations": {"report_ready": {"report_pr": {"enabled": False}, "teams_recap": {"enabled": False},
                                         "markdown_export": {"enabled": False, "folder": ""}}},
    }


def test_settings_put_partial_hot_swap_and_persist(make_client, fresh_home):
    client, watcher, _driver = make_client()
    old_brain = watcher.brain
    r = client.put("/api/settings", json={"brain": "copilot", "safety": {"countdown_seconds": 12}, "github": {"all_repos": False}})
    assert r.status_code == 200
    s = r.json()["settings"]
    assert s["brain"] == "copilot" and s["safety"]["countdown_seconds"] == 12
    assert s["safety"]["auto_pause_on_screen_share"] is True
    assert s["github"]["enabled"] is True and s["github"]["all_repos"] is False
    assert s["github"]["write"]["enabled"] is False
    assert watcher.brain is not old_brain and isinstance(watcher.brain, FakeBrain) and watcher.brain.name == "copilot"
    assert watcher.state.brain == "copilot"
    assert watcher.cfg["reply"]["auto_send_countdown_seconds"] == 12
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["brain"]["provider"] == "copilot"
    assert saved["brain"]["claude"]["command"] == "claude"
    assert saved["reply"]["auto_send_countdown_seconds"] == 12
    assert saved["context"]["github"]["repos"] == "allowlist"
    assert client.get("/api/state").json()["brain"] == "copilot"


def test_conversation_sort_defaults_to_recent_and_persists(make_client, fresh_home):
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["conversation_sort"] == "recent"
    r = client.put("/api/settings", json={"ui": {"conversation_sort": "alpha"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["conversation_sort"] == "alpha"
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["ui"]["conversation_sort"] == "alpha"
    assert client.put("/api/settings", json={"ui": {"conversation_sort": "nope"}}).status_code == 422


def test_list_widths_are_saved_separately_and_keep_other_ui_choices(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert ui["conversation_list_width"] is None and ui["mail_list_width"] is None
    assert client.put("/api/settings", json={"ui": {"conversation_list_width": 350}}).status_code == 200
    res = client.put("/api/settings", json={"ui": {"mail_list_width": 480}})
    assert res.status_code == 200
    assert res.json()["settings"]["ui"]["conversation_list_width"] == 350
    for invalid in (239, 641, True, "350"):
        assert client.put("/api/settings", json={"ui": {"mail_list_width": invalid}}).status_code == 422
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["conversation_list_width"] == 350 and saved["mail_list_width"] == 480
    assert saved["theme"] == "light" and saved["future_option"] == 1


def test_calendar_view_defaults_to_week_persists_and_keeps_other_ui_choices(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"conversation_sort": "alpha", "theme": "light"})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["calendar_view"] == "week"
    r = client.put("/api/settings", json={"ui": {"calendar_view": "day"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["calendar_view"] == "day"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["calendar_view"] == "day" and saved["conversation_sort"] == "alpha" and saved["theme"] == "light"
    assert client.put("/api/settings", json={"ui": {"calendar_view": "month"}}).status_code == 422


def test_calendar_work_week_and_personal_events_persist_without_touching_saved_choices(make_client, fresh_home):
    """Les nouveaux choix du calendrier (semaine de travail, événements personnels) s'ajoutent sans
    rien réécrire : la vue déjà enregistrée et les autres préférences survivent."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"calendar_view": "day", "theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert ui["calendar_view"] == "day" and ui["calendar_personal"] is False
    r = client.put("/api/settings", json={"ui": {"calendar_personal": True}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["calendar_personal"] is True
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["calendar_view"] == "day" and saved["theme"] == "light" and saved["future_option"] == 1
    r = client.put("/api/settings", json={"ui": {"calendar_view": "work_week"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["calendar_view"] == "work_week"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["calendar_view"] == "work_week" and saved["calendar_personal"] is True


def test_emoji_tone_is_saved_and_keeps_other_ui_settings(make_client, fresh_home):
    """La teinte de peau des emoji s'enregistre sans rien réécrire ; une valeur hors bornes
    (écrite à la main) retombe sur « sans teinte » sans être refusée au chargement."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["emoji_tone"] == 0
    r = client.put("/api/settings", json={"ui": {"emoji_tone": 3}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["emoji_tone"] == 3
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["emoji_tone"] == 3 and saved["theme"] == "light" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"emoji_tone": 9}}).status_code == 422
    saved["emoji_tone"] = 9
    path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")), "ui": saved}), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["emoji_tone"] == 0


def test_automatic_status_preferences_are_saved_independently(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"presence_calendar": False, "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _, _ = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert ui["presence_calendar"] is False and ui["presence_idle_minutes"] == 5
    assert client.put("/api/settings", json={"ui": {"presence_idle_minutes": 7}}).status_code == 422
    assert client.put("/api/settings", json={"ui": {"presence_idle_minutes": 0}}).status_code == 200
    assert client.put("/api/settings", json={"ui": {"presence_calendar": True}}).status_code == 200
    restarted, _, _ = make_client()
    assert restarted.get("/api/settings").json()["settings"]["ui"]["presence_idle_minutes"] == 0
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["presence_calendar"] is True and saved["presence_idle_minutes"] == 0 and saved["future_option"] == 1


def test_settings_save_keeps_keys_it_does_not_know(make_client, fresh_home):
    """An update must never drop an option: a save keeps every key, known or not."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    for name in ("brief", "follow_ups", "meeting_brief", "archive", "telemetry", "mcp", "teams_web", "ui"):
        cfg.setdefault(name, {})["future_option"] = name
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"ui": {"conversation_sort": "alpha"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))
    for name in ("brief", "follow_ups", "meeting_brief", "archive", "telemetry", "mcp", "teams_web", "ui"):
        assert saved[name]["future_option"] == name
    assert saved["ui"]["conversation_sort"] == "alpha"
    assert saved["ui"]["design_system"] == "shadcn"


def test_report_format_survives_other_saves_and_reset_touches_nothing_else(make_client, fresh_home):
    """La consigne de format des comptes-rendus : enregistrée mot pour mot, gardée quand une
    autre section est enregistrée, avec les clés de `reports` qu'elle ne connaît pas ; « Revenir
    au format par défaut » ne vide qu'elle."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["reports"] = {"format": "Décisions d'abord.", "series_format": {"fil:19:x": "Relevé de décisions."}}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["reports"] == {"format": "Décisions d'abord."}
    assert client.put("/api/settings", json={"ui": {"theme": "light"}, "brief": {"enabled": False}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["reports"] == {"format": "Décisions d'abord.", "series_format": {"fil:19:x": "Relevé de décisions."}}
    r = client.put("/api/settings", json={"reports": {"format": "  Actions en tableau.  "}})
    assert r.json()["settings"]["reports"]["format"] == "Actions en tableau."
    assert client.put("/api/settings", json={"reports": {"format": ""}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["reports"] == {"format": "", "series_format": {"fil:19:x": "Relevé de décisions."}}
    assert saved["ui"]["theme"] == "light" and saved["brief"]["enabled"] is False
    assert client.put("/api/settings", json={"reports": {"format": "x" * 2001}}).status_code == 422


def test_report_format_is_not_written_until_the_user_sets_one(make_client, fresh_home):
    """Un défaut n'est pas un choix : sans consigne, rien n'apparaît dans config.json."""
    path = fresh_home / "config.json"
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["reports"] == {"format": ""}
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert "reports" not in json.loads(path.read_text(encoding="utf-8"))


def test_meeting_brief_settings_survive_a_save_and_defaults_stay_unwritten(make_client, fresh_home):
    """Fiche avant réunion (#469) : un choix enregistré survit à l'enregistrement d'une autre
    section, et un défaut jamais choisi n'est pas figé sur le disque (un défaut changé plus
    tard s'appliquera)."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["meeting_brief"] = {"auto": False, "lead_minutes": 30}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["meeting_brief"]
    assert saved == {"auto": False, "lead_minutes": 30}
    got = client.get("/api/settings").json()["settings"]["meeting_brief"]
    assert got == {"enabled": True, "auto": False, "lead_minutes": 30}
    assert client.put("/api/settings", json={"meeting_brief": {"lead_minutes": 90}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["meeting_brief"]
    assert saved == {"auto": False, "lead_minutes": 90}


def test_mail_source_uses_outlook_and_preserves_legacy_preferences(make_client, fresh_home):
    """L’ancien sélecteur disparaît. Sa valeur et les autres réglages restent sur disque."""
    from settings import from_config

    assert from_config({}).ui.mail_source == "outlook"
    assert from_config({"ui": {"mail_source": "n'importe quoi"}}).ui.mail_source == "outlook"
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"mail_source": "teams", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["mail_source"] == "outlook"
    assert watcher._mail_source() == "outlook"
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_source"] == "teams" and saved["future_option"] == 1
    assert "mail_source_override" not in saved


def test_mail_signature_persists_without_overwriting_other_settings(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"mail_watch": True, "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _, _ = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["mail_signature"] == ""

    signature = "Camille\nÉquipe Support"
    assert client.put("/api/settings", json={"ui": {"mail_signature": signature}}).status_code == 200
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    restarted, _, _ = make_client()
    assert restarted.get("/api/settings").json()["settings"]["ui"]["mail_signature"] == signature
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_watch"] is True and saved["future_option"] == 1
    cleared = restarted.put("/api/settings", json={"ui": {"mail_signature": ""}})
    assert cleared.status_code == 200 and cleared.json()["settings"]["ui"]["mail_signature"] == ""


def test_mail_focus_is_added_without_rewriting_saved_preferences(make_client, fresh_home):
    """L'onglet de la boîte mail s'ajoute aux préférences sans rien réécrire."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"calendar_view": "day", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["mail_focus"] == "focused"
    r = client.put("/api/settings", json={"ui": {"mail_focus": "all"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["mail_focus"] == "all"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_focus"] == "all" and saved["calendar_view"] == "day" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"mail_focus": "spam"}}).status_code == 422
    r = client.put("/api/settings", json={"ui": {"mail_watch": True}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["mail_watch"] is True
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_watch"] is True and saved["mail_focus"] == "all" and saved["future_option"] == 1


def test_mail_folder_is_added_without_rewriting_saved_preferences(make_client, fresh_home):
    """Le dossier ouvert dans Mails s'ajoute aux préférences sans rien réécrire."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"mail_focus": "other", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["mail_folder"] == "inbox"
    r = client.put("/api/settings", json={"ui": {"mail_folder": "sentitems"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["mail_folder"] == "sentitems"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_folder"] == "sentitems" and saved["mail_focus"] == "other" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"mail_folder": "outbox"}}).status_code == 422
    r_sub = client.put("/api/settings", json={"ui": {"mail_folder": "id:AAMkSUBFOLDER01"}})
    assert r_sub.status_code == 200 and r_sub.json()["settings"]["ui"]["mail_folder"] == "id:AAMkSUBFOLDER01"
    r = client.put("/api/settings", json={"ui": {"mail_focus": "all"}})
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["mail_folder"] == "id:AAMkSUBFOLDER01" and saved["future_option"] == 1


def test_activity_unread_switch_is_added_without_rewriting_saved_preferences(make_client, fresh_home):
    """L'interrupteur « Non lus » du volet Activité s'ajoute aux préférences sans rien réécrire."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"mail_focus": "all", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["activity_unread_only"] is False
    r = client.put("/api/settings", json={"ui": {"activity_unread_only": True}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["activity_unread_only"] is True
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["activity_unread_only"] is True and saved["mail_focus"] == "all" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"activity_unread_only": "oui"}}).status_code == 422


def test_github_read_allowlist_and_knowledge_are_saved_and_kept(make_client, fresh_home):
    """The read allowlist and the knowledge switch, once in config.json, survive any save."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    gh = cfg.setdefault("context", {}).setdefault("github", {})
    gh["repos_allowlist"], gh["knowledge"], gh["future_option"] = ["acme/doc"], False, 1
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    got = client.get("/api/settings").json()["settings"]["github"]
    assert got["repos_allowlist"] == ["acme/doc"] and got["knowledge"] is False
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["context"]["github"]
    assert saved["repos_allowlist"] == ["acme/doc"] and saved["knowledge"] is False and saved["future_option"] == 1
    r = client.put("/api/settings", json={"github": {"repos_allowlist": [" acme/doc ", "acme/api", "acme/api"], "knowledge": True}})
    assert r.json()["settings"]["github"]["repos_allowlist"] == ["acme/doc", "acme/api"]
    saved = json.loads(path.read_text(encoding="utf-8"))["context"]["github"]
    assert saved["repos_allowlist"] == ["acme/doc", "acme/api"] and saved["knowledge"] is True


def test_auto_report_is_off_by_default_saved_and_kept(make_client, fresh_home):
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["github"]["write"]["auto_report"] is False
    r = client.put("/api/settings", json={"github": {"write": {"enabled": True, "auto_report": True}}})
    assert r.json()["settings"]["github"]["write"]["auto_report"] is True
    path = fresh_home / "config.json"
    w = json.loads(path.read_text(encoding="utf-8"))["context"]["github"]["write"]
    assert w["auto_report"] is True and "repo_map" in w
    # Another save leaves it on.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["context"]["github"]["write"]["auto_report"] is True
    got = client.get("/api/github/auto-reports").json()
    assert got["ok"] and got["recent"] == []


def test_update_check_minutes_defaults_to_15_and_persists(make_client, fresh_home):
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["update_check_minutes"] == 15
    r = client.put("/api/settings", json={"ui": {"update_check_minutes": 60}})
    assert r.status_code == 200
    ui = r.json()["settings"]["ui"]
    assert ui == {"conversation_sort": "recent", "update_check_minutes": 60, "theme": "dark", "notification_sound": "off",
            "conversation_list_width": None, "mail_list_width": None, "call_pane_width": None,
            "conversation_notification_sound": "off", "mail_notification_sound": "off", "update_notification_sound": "UpdateChime",
            "event_alerts": True, "event_notification_sound": "Reminder",
            "presence_calendar": True, "presence_idle_minutes": 5,
            "calendar_view": "week", "calendar_source": "outlook", "calendar_personal": False, "emoji_tone": 0, "send_delay": 5, "entourage_view": "list", "org_depth": 3, "mail_focus": "focused", "mail_folder": "inbox", "mail_source": "outlook", "activity_unread_only": False, "mail_watch": False, "mail_knowledge": True, "mail_signature": "",
            "notifications": True, "notify_silent": False, "notify_scope": "all", "notify_quiet": False, "notify_quiet_from": "19:00", "notify_quiet_to": "08:00", "calls_filter": "all", "call_view": "full", "calls_seen_at": None, "inbox_view": "chats", "teams_open": [], "rail_pinned": [], "mcp_servers_view": "map"}
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["ui"]["update_check_minutes"] == 60
    # 0: at launch only; values outside the offered choices are refused.
    assert client.put("/api/settings", json={"ui": {"update_check_minutes": 0}}).json()["settings"]["ui"]["update_check_minutes"] == 0
    assert client.put("/api/settings", json={"ui": {"update_check_minutes": 7}}).status_code == 422


def test_update_check_minutes_hand_edited_falls_back_to_15():
    from settings import from_config

    for bad in (7, "15", True, None, -5):
        assert from_config({"ui": {"update_check_minutes": bad}}).ui.update_check_minutes == 15
    assert from_config({"ui": {"update_check_minutes": 360}}).ui.update_check_minutes == 360


def test_theme_defaults_to_dark_and_persists_without_losing_other_ui_keys(make_client, fresh_home):
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["theme"] == "dark"
    client.put("/api/settings", json={"ui": {"update_check_minutes": 60}})
    r = client.put("/api/settings", json={"ui": {"theme": "light", "notification_sound": "off"}})
    assert r.status_code == 200
    assert r.json()["settings"]["ui"] == {"conversation_sort": "recent", "update_check_minutes": 60, "theme": "light", "notification_sound": "off",
            "conversation_list_width": None, "mail_list_width": None, "call_pane_width": None,
            "conversation_notification_sound": "off", "mail_notification_sound": "off", "update_notification_sound": "UpdateChime",
            "event_alerts": True, "event_notification_sound": "Reminder",
            "presence_calendar": True, "presence_idle_minutes": 5,
            "calendar_view": "week", "calendar_source": "outlook", "calendar_personal": False, "emoji_tone": 0, "send_delay": 5, "entourage_view": "list", "org_depth": 3, "mail_focus": "focused", "mail_folder": "inbox", "mail_source": "outlook", "activity_unread_only": False, "mail_watch": False, "mail_knowledge": True, "mail_signature": "",
            "notifications": True, "notify_silent": False, "notify_scope": "all", "notify_quiet": False, "notify_quiet_from": "19:00", "notify_quiet_to": "08:00", "calls_filter": "all", "call_view": "full", "calls_seen_at": None, "inbox_view": "chats", "teams_open": [], "rail_pinned": [], "mcp_servers_view": "map"}
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["ui"]["theme"] == "light"
    assert saved["ui"]["update_check_minutes"] == 60
    assert client.put("/api/settings", json={"ui": {"theme": "blue"}}).status_code == 422


def test_rail_pinned_survives_other_saves_and_ignores_unknown_sections(make_client, fresh_home):
    from settings import from_config

    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"rail_pinned": ["meetings"], "future_option": 7})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["rail_pinned"] == ["meetings"]
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["ui"]["rail_pinned"] == ["meetings"]
    assert client.put("/api/settings", json={"ui": {"rail_pinned": ["calls", "meetings"]}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["rail_pinned"], saved["future_option"]) == (["calls", "meetings"], 7)
    assert client.put("/api/settings", json={"ui": {"rail_pinned": ["inbox"]}}).status_code == 422
    assert from_config({"ui": {"rail_pinned": ["nope", 3, "calls"]}}).ui.rail_pinned == ["calls"]
    assert from_config({"ui": {"rail_pinned": "calls"}}).ui.rail_pinned == []


def test_theme_hand_edited_falls_back_to_dark():
    from settings import from_config

    for bad in ("blue", "LIGHT", True, None, 1):
        assert from_config({"ui": {"theme": bad}}).ui.theme == "dark"
    assert from_config({"ui": {"theme": "light", "notification_sound": "off"}}).ui.theme == "light"
    # A config written before the theme existed keeps its other UI choices.
    assert from_config({"ui": {"conversation_sort": "alpha"}}).ui.conversation_sort == "alpha"


def test_notification_sound_defaults_to_off_and_persists_without_losing_other_ui_keys(make_client, fresh_home):
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["notification_sound"] == "off"
    client.put("/api/settings", json={"ui": {"theme": "light"}})
    r = client.put("/api/settings", json={"ui": {"notification_sound": "IM"}})
    assert r.status_code == 200
    assert r.json()["settings"]["ui"]["notification_sound"] == "IM"
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["ui"]["notification_sound"] == "IM"
    assert saved["ui"]["theme"] == "light"
    assert client.put("/api/settings", json={"ui": {"notification_sound": "Bell"}}).status_code == 422


def test_notification_sound_hand_edited_falls_back_to_off():
    from settings import from_config

    for bad in ("Bell", "im", True, None, 1, {}):
        assert from_config({"ui": {"notification_sound": bad}}).ui.notification_sound == "off"
    legacy = from_config({"ui": {"notification_sound": "Mail"}}).ui
    assert (legacy.notification_sound, legacy.conversation_notification_sound, legacy.mail_notification_sound) == (
        "Mail", "Mail", "Mail"
    )
    # A config without a sound choice gets the update chime and keeps its other UI choices.
    cfg = from_config({"ui": {"theme": "light"}}).ui
    assert (cfg.theme, cfg.notification_sound) == ("light", "off")
    assert cfg.update_notification_sound == "UpdateChime"


def test_notification_sounds_migrate_and_persist_independently(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    # Importing the app can already migrate the default config in this fixture.
    cfg["ui"] = {
        "notification_sound": "IM",
        "mail_notification_sound": "off",
        "future_option": 1,
    }
    path.write_text(json.dumps(cfg), encoding="utf-8")

    client, _watcher, _driver = make_client()
    defaults = {
        "notification_sound": "IM",
        "conversation_notification_sound": "IM",
        "mail_notification_sound": "off",
        "update_notification_sound": "UpdateChime",
    }
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert {key: ui[key] for key in defaults} == defaults
    migrated = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert {key: migrated[key] for key in defaults} == defaults

    changes = {
        "conversation_notification_sound": "SMS",
        "mail_notification_sound": "Mail",
        "update_notification_sound": "Reminder",
    }
    for key, sound in changes.items():
        assert client.put("/api/settings", json={"ui": {key: sound}}).status_code == 200
        assert client.put("/api/settings", json={"ui": {key: "Bell"}}).status_code == 422
    expected = {**defaults, **changes}
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert {key: saved[key] for key in expected} == expected
    assert saved["future_option"] == 1

    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert {key: ui[key] for key in expected} == expected

    response = client.put("/api/settings", json={"ui": {"update_notification_sound": "UpdateChime"}})
    assert response.status_code == 200
    expected["update_notification_sound"] = "UpdateChime"
    for key in ("notification_sound", "conversation_notification_sound", "mail_notification_sound"):
        assert client.put("/api/settings", json={"ui": {key: "UpdateChime"}}).status_code == 422
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert {key: saved[key] for key in expected} == expected
    assert saved["future_option"] == 1
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["update_notification_sound"] == "UpdateChime"


def test_update_notification_sound_migrates_legacy_off_once(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["ui"] = {
        "update_notification_sound": "off",
        "conversation_notification_sound": "IM",
        "notifications": False,
        "notify_quiet": True,
    }
    path.write_text(json.dumps(cfg), encoding="utf-8")

    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert ui["update_notification_sound"] == "UpdateChime"
    assert ui["conversation_notification_sound"] == "IM"
    assert ui["notifications"] is False
    assert ui["notify_quiet"] is True
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["update_notification_sound"] == "UpdateChime"

    response = client.put("/api/settings", json={"ui": {"update_notification_sound": "off"}})
    assert response.status_code == 200
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["update_notification_sound"] == "off"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["update_notification_sound"] == "off"


def test_settings_put_same_brain_keeps_instance(make_client):
    client, watcher, _driver = make_client()
    old_brain = watcher.brain
    client.put("/api/settings", json={"brain": "claude"})
    assert watcher.brain is old_brain


def test_settings_validation_errors(make_client, fresh_home):
    client, watcher, _driver = make_client()
    before = (fresh_home / "config.json").read_text(encoding="utf-8")
    for body in (
        {"safety": {"countdown_seconds": 61}},
        {"safety": {"countdown_seconds": -1}},
        {"brain": "gpt"},
        {"inconnu": True},
        {"safety": {"selftest_gate": "peut-être"}},
    ):
        r = client.put("/api/settings", json=body)
        assert r.status_code == 422, body
        assert r.json()["ok"] is False and r.json()["error"]
    assert (fresh_home / "config.json").read_text(encoding="utf-8") == before
    assert watcher.state.brain == "claude"


def test_safety_settings_apply_live(make_client):
    client, watcher, driver = make_client()
    client.put("/api/settings", json={"safety": {"never_auto_send_if_message_contains": ["build"]}})
    assert watcher._process(_msg(DM_AUTO, "Le build passe ?")) == "draft"
    assert driver.typed == []


def test_onboarded_in_state_and_persisted(make_client):
    client, watcher, _driver = make_client()
    assert client.get("/api/state").json()["onboarded"] is False
    client.put("/api/settings", json={"onboarded": True})
    assert client.get("/api/state").json()["onboarded"] is True
    client2, _w2, _d2 = make_client()
    assert client2.get("/api/state").json()["onboarded"] is True
    assert client2.get("/api/settings").json()["settings"]["onboarded"] is True


def test_state_keeps_alias_serialization(make_client):
    client, watcher, _driver = make_client()
    _queue(watcher)
    state = client.get("/api/state").json()
    assert "from" in state["drafts"][0] and "from_" not in state["drafts"][0]


def test_watchlist_bulk(make_client, fresh_home):
    client, watcher, driver = make_client()
    driver._convs.append(WatchEntity(thread_id="19:ff66@thread.v2", display_name="Nouveau fil", surface=Surface.group))
    r = client.put("/api/watchlist", json=[
        {"thread_id": "19:dd44@thread.v2", "watch": True, "mode": "auto"},
        {"thread_id": "19:ff66@thread.v2", "watch": True, "mode": "draft"},
        {"thread_id": "19:inconnu@thread.v2", "watch": True, "mode": "auto"},
    ])
    assert r.status_code == 200 and r.json() == {"ok": True, "count": 2, "missing": ["19:inconnu@thread.v2"]}
    by_id = {w.thread_id: w for w in watcher.state.watchlist}
    assert by_id["19:dd44@thread.v2"].watch and by_id["19:dd44@thread.v2"].mode == "auto"
    assert by_id["19:ff66@thread.v2"].display_name == "Nouveau fil" and by_id["19:ff66@thread.v2"].watch
    assert "19:inconnu@thread.v2" not in by_id
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert {w["thread_id"] for w in saved["watchlist"]} >= {"19:dd44@thread.v2", "19:ff66@thread.v2"}


def test_watchlist_bulk_validation(make_client):
    client, _watcher, _driver = make_client()
    r = client.put("/api/watchlist", json=[{"thread_id": "19:aa11@thread.v2", "mode": "turbo"}])
    assert r.status_code == 422 and r.json()["ok"] is False


def test_per_thread_endpoints_still_work(make_client):
    client, watcher, _driver = make_client()
    assert client.post("/api/mode/19:ee55@thread.v2", json={"mode": "auto"}).json() == {"ok": True}
    e = next(w for w in watcher.state.watchlist if w.thread_id == "19:ee55@thread.v2")
    assert e.watch and e.mode == "auto"


def test_soul_upload(make_client, fresh_home):
    client, watcher, _driver = make_client()
    r = client.post("/api/soul", json={"filename": "moi.md", "content": "# Moi\nTon direct."})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert (fresh_home / "SOUL.md").read_text(encoding="utf-8") == "# Moi\nTon direct."
    assert watcher.soul == "# Moi\nTon direct."


def test_soul_upload_validation(make_client, fresh_home):
    client, watcher, _driver = make_client()
    before = watcher.soul
    cases = [
        ({"filename": "moi.pdf", "content": "x"}, 422),
        ({"filename": "moi.md", "content": "   "}, 422),
        ({"filename": "moi.txt", "content": "é" * (40 * 1024)}, 413),
        ({"filename": "moi.md"}, 422),
    ]
    for body, status in cases:
        r = client.post("/api/soul", json=body)
        assert r.status_code == status, body
        assert r.json()["ok"] is False and r.json()["error"]
    assert watcher.soul == before
    assert (fresh_home / "SOUL.md").read_text(encoding="utf-8") == before


def test_foreign_web_origin_is_refused(make_client):
    client, watcher, driver = make_client()
    draft_id = watcher.state.drafts[0].id if watcher.state.drafts else None
    r = client.post("/api/pause", json={"paused": True}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["ok"] is False and watcher.state.paused is False
    r = client.post("/api/catchup", headers={"Origin": "http://localhost:3000"})
    assert r.status_code == 403
    assert client.get("/api/state", headers={"Origin": "tauri://localhost"}).status_code == 200
    assert client.get("/api/state", headers={"Origin": "http://localhost:5173"}).status_code == 200
    assert client.get("/api/state", headers={"Host": "attacker.example:8731"}).status_code == 403


def test_foreign_origin_websocket_is_closed(make_client):
    from starlette.websockets import WebSocketDisconnect
    client, _watcher, _driver = make_client()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws", headers={"Origin": "https://evil.example"}) as ws:
            ws.receive_text()
    with client.websocket_connect("/ws", headers={"Origin": "tauri://localhost"}) as ws:
        assert '"paused"' in ws.receive_text()


def test_unknown_thread_watch_is_404(make_client):
    client, _watcher, _driver = make_client()
    r = client.post("/api/watch/name:Q%26A%20%23prod", json={"watch": True})
    assert r.status_code == 404 and r.json()["ok"] is False


def test_hand_edited_settings_do_not_break_api(make_client, fresh_home):
    client, watcher, _driver = make_client()
    watcher.cfg = {**watcher.cfg, "reply": {"auto_send_countdown_seconds": 120}, "brain": {"provider": "gpt"}}
    r = client.get("/api/settings")
    assert r.status_code == 200
    assert r.json()["settings"]["safety"]["countdown_seconds"] == 60 and r.json()["settings"]["brain"] == "claude"


def test_selftest_reports_result(make_client):
    from conftest import RefusingDriver
    client, watcher, _driver = make_client()
    assert client.post("/api/selftest").json() == {"ok": True, "selftest_ok": True}

    class Broken(RefusingDriver):
        def selftest(self):
            raise RuntimeError("UIA")

    client, watcher, _driver = make_client(driver=Broken(interval=9999))
    assert client.post("/api/selftest").json() == {"ok": True, "selftest_ok": False} and watcher.state.selftest_ok is False


def test_websocket_sends_only_on_change(make_client, monkeypatch):
    import app as appmod
    monkeypatch.setattr(appmod, "WS_POLL", 0.01)
    client, watcher, _driver = make_client()
    with client.websocket_connect("/ws") as ws:
        first = ws.receive_text()
        watcher.set_paused(True)
        second = ws.receive_text()
    assert '"paused":false' in first and '"paused":true' in second


def test_soul_preview_uses_given_persona_without_saving(make_client, fresh_home):
    client, watcher, _driver = make_client()
    before = (fresh_home / "SOUL.md").read_text(encoding="utf-8")
    r = client.post("/api/soul/preview", json={"content": "# Moi\nTon direct."})
    assert r.status_code == 200 and r.json()["reply"] == "Réponse de test" and "PR #214" in r.json()["incoming"]
    assert (fresh_home / "SOUL.md").read_text(encoding="utf-8") == before
    assert client.post("/api/soul/preview", json={"content": ""}).status_code == 422


def test_factory_reset(make_client, fresh_home):
    client, watcher, _driver = make_client()
    client.put("/api/settings", json={"onboarded": True, "safety": {"countdown_seconds": 10}})
    client.post("/api/watch/19:ee55@thread.v2", json={"watch": True})
    client.post("/api/soul", json={"filename": "moi.md", "content": "# Moi"})
    client.post("/api/people", json={"filename": "e.json", "content": '{"people": [{"name": "A B"}]}'})
    assert client.post("/api/reset", json={}).status_code == 422
    assert client.post("/api/reset", json={"confirm": "RESET"}).json() == {"ok": True}
    s = client.get("/api/settings").json()["settings"]
    assert s["onboarded"] is False and s["safety"]["countdown_seconds"] == 5
    assert not any(w.watch for w in watcher.state.watchlist) and watcher.state.drafts == []
    assert watcher.soul != "# Moi"
    shipped = json.loads((cfgmod.ROOT / "ENTOURAGE.json").read_text(encoding="utf-8"))
    assert client.get("/api/people").json()["people"]["count"] == len(shipped["people"]) > 1
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["watchlist"] == [] and saved["onboarded"] is False


def test_get_soul_returns_custom_persona_only(make_client, fresh_home):
    client, _w, _d = make_client()
    assert client.get("/api/soul").json()["soul"] == {"custom": False, "filename": "SOUL.md", "content": ""}
    client.post("/api/soul", json={"filename": "moi.md", "content": "# Moi\nDirect."})
    assert client.get("/api/soul").json()["soul"] == {"custom": True, "filename": "SOUL.md", "content": "# Moi\nDirect."}


def test_diagnostics_endpoint(make_client):
    client, _w, _d = make_client()
    r = client.post("/api/diagnostics/teams", json={})
    assert r.status_code == 200 and r.json()["report"]["driver"] == "MockTeamsDriver"


def test_logs_export(make_client, fresh_home):
    client, watcher, _driver = make_client()
    watcher.log("sent", "Envoyé à Lucas : « mot de passe 1234 »")
    (fresh_home / "backend.log").write_text("Traceback: boom\n", encoding="utf-8")
    r = client.get("/api/logs/export").json()
    assert r["ok"] and r["filename"].startswith("trame-journaux-") and r["filename"].endswith(".txt")
    text = r["text"]
    assert "## Journal" in text and "Envoyé à Lucas" in text and "mot de passe 1234" not in text
    assert "Traceback: boom" in text and "## OpenTelemetry" in text


def test_model_and_effort_reach_the_cli(make_client):
    from app import make_brain
    from brain.claude import ClaudeBrain
    from brain.copilot import CopilotBrain
    client, watcher, _d = make_client()
    r = client.put("/api/settings", json={"models": {"claude_model": "opus", "claude_effort": "high"}})
    assert r.status_code == 200 and r.json()["settings"]["models"]["claude_effort"] == "high"
    b = make_brain(watcher.cfg)
    assert isinstance(b, ClaudeBrain)
    assert b.args[b.args.index("--model") + 1] == "opus" and b.args[b.args.index("--effort") + 1] == "high"
    assert b.timeout == 90.0 and "--tools" in b.args
    r = client.put("/api/settings", json={"brain": "copilot", "models": {"copilot_model": "gpt-5"}})
    c = make_brain(watcher.cfg)
    assert isinstance(c, CopilotBrain) and c.args[c.args.index("--model") + 1] == "gpt-5"


def test_model_cannot_inject_options(make_client):
    client, _w, _d = make_client()
    for bad in ["--dangerously-skip-permissions", "opus --tools Bash", "-x"]:
        r = client.put("/api/settings", json={"models": {"claude_model": bad}})
        assert r.status_code == 422, bad
    assert client.put("/api/settings", json={"models": {"claude_effort": "turbo"}}).status_code == 422


def test_claude_defaults_to_haiku():
    from app import make_brain
    b = make_brain({"brain": {"provider": "claude"}})
    assert b.args[b.args.index("--model") + 1] == "haiku" and "--effort" not in b.args
    b = make_brain({"brain": {"provider": "claude", "claude": {"model": ""}}})
    assert "--model" not in b.args


def test_copilot_defaults_to_gpt_6_luna_low():
    from app import make_brain
    c = make_brain({"brain": {"provider": "copilot"}})
    assert c.args[c.args.index("--model") + 1] == "gpt-6-luna"
    assert c.args[c.args.index("--reasoning-effort") + 1] == "low"
    assert c.timeout == 45.0


def test_refresh_conversations_adds_new_ones_and_keeps_choices(make_client):
    from models import Surface, WatchEntity
    client, watcher, driver = make_client()
    first = watcher.state.watchlist[0]
    first.watch, first.mode = True, "auto"
    before = len(watcher.state.watchlist)
    driver._convs.append(WatchEntity(thread_id="name:Nouvelle", display_name="Nouvelle", surface=Surface.dm))
    r = client.post("/api/conversations/refresh")
    assert r.status_code == 200 and r.json()["count"] == before + 1
    by = {w.thread_id: w for w in watcher.state.watchlist}
    assert "name:Nouvelle" in by and by[first.thread_id].watch and by[first.thread_id].mode == "auto"


def test_refresh_conversations_keeps_the_list_when_teams_gives_nothing(make_client):
    client, watcher, driver = make_client()
    before = list(watcher.state.watchlist)
    driver._convs = []
    assert client.post("/api/conversations/refresh").status_code == 409
    assert watcher.state.watchlist == before


def _incoming(thread_id="19:bb22@thread.v2", sender="Lucas", text="Salut"):
    from models import IncomingMessage, Surface
    return IncomingMessage(thread_id=thread_id, sender=sender, text=text, surface=Surface.dm, received_at="13:22")


def test_message_in_a_chat_not_yet_listed_is_announced_and_drafted(make_client):
    # Toute conversation est suivie, même un nouveau chat pas encore dans la liste.
    client, watcher, _driver = make_client()
    watcher._on_message(_incoming(thread_id="name:Inconnue", sender="Chiara", text="Tu as 5 min ?"))
    notice = client.get("/api/state").json()["notices"][0]
    assert (notice["from"], notice["text"], notice["conversation"]) == ("Chiara", "Tu as 5 min ?", "Chiara")
    assert notice["followed"] is True
    assert [(d.thread_id, d.mode) for d in watcher.state.drafts] == [("name:Inconnue", "draft")]


def test_every_conversation_is_followed_even_from_an_old_save(make_client):
    from models import WatchEntity, Surface
    # Une sauvegarde d'avant (« watch": false ») est lue suivie : Trame y prépare la réponse.
    e = WatchEntity(thread_id="19:x@thread.v2", display_name="X", surface=Surface.dm, watch=False)
    assert e.watch is True
    _client, watcher, _driver = make_client()
    watcher._on_message(_incoming(thread_id="19:ee55@thread.v2", sender="Chiara Rossi", text="Tu peux regarder ?"))
    assert any(d.thread_id == "19:ee55@thread.v2" for d in watcher.state.drafts)


def test_catchup_leaves_archived_conversations_alone(make_client):
    client, watcher, driver = make_client()
    asked = []
    real = driver.list_unread
    driver.list_unread = lambda ids=None: (asked.append(set(ids)), real(ids))[1]
    watcher.state.archived = {"19:ee55@thread.v2": object()}
    client.post("/api/catchup")
    listed = {w.thread_id for w in watcher.state.watchlist}
    assert asked == [listed - {"19:ee55@thread.v2"}]


def test_own_messages_and_sent_replies_are_not_announced(make_client):
    _client, watcher, _driver = make_client()
    watcher._on_message(_incoming(sender="Vous"))
    watcher._sent_recent["19:bb22@thread.v2"] = [(__import__("time").monotonic(), "Je regarde")]
    watcher._on_message(_incoming(text="Je regarde"))
    assert watcher.state.notices == []


def test_notices_are_capped_and_newest_first(make_client):
    _client, watcher, _driver = make_client()
    for i in range(25):
        watcher._notice(_incoming(text=f"m{i}"))
    assert len(watcher.state.notices) == 20 and watcher.state.notices[0].text == "m24"


def test_countdown_zero_is_kept(make_client, fresh_home):
    client, watcher, _d = make_client()
    r = client.put("/api/settings", json={"safety": {"countdown_seconds": 0}})
    assert r.status_code == 200 and r.json()["settings"]["safety"]["countdown_seconds"] == 0
    assert watcher.cfg["reply"]["auto_send_countdown_seconds"] == 0
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["reply"]["auto_send_countdown_seconds"] == 0
    assert client.get("/api/settings").json()["settings"]["safety"]["countdown_seconds"] == 0


def test_entourage_view_defaults_to_list_persists_and_keeps_other_ui_choices(make_client, fresh_home):
    """La vue de l'entourage (liste ou organigramme) s'ajoute sans rien réécrire de ce qui est enregistré."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"calendar_view": "day", "theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["entourage_view"] == "list"
    r = client.put("/api/settings", json={"ui": {"entourage_view": "org"}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["entourage_view"] == "org"
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["entourage_view"] == "org" and saved["calendar_view"] == "day"
    assert saved["theme"] == "light" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"entourage_view": "tree"}}).status_code == 422


def test_org_depth_defaults_to_three_persists_and_keeps_other_ui_choices(make_client, fresh_home):
    """Les niveaux de l'organigramme s'ajoutent sans rien réécrire ; une valeur hors bornes revient au défaut."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"entourage_view": "org", "theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["org_depth"] == 3
    r = client.put("/api/settings", json={"ui": {"org_depth": 5}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["org_depth"] == 5
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["org_depth"] == 5 and saved["entourage_view"] == "org"
    assert saved["theme"] == "light" and saved["future_option"] == 1
    assert client.put("/api/settings", json={"ui": {"org_depth": 9}}).status_code == 422
    saved["org_depth"] = 0
    path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")), "ui": saved}), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").json()["settings"]["ui"]["org_depth"] == 3


def test_a_colleague_writing_the_same_text_as_my_last_send_is_not_my_echo(make_client):
    _client, watcher, _driver = make_client()
    tid = "19:bb22@thread.v2"
    entity = next(w for w in watcher.state.watchlist if w.thread_id == tid)
    entity.watch, entity.mode = True, "draft"
    watcher._sent_recent[tid] = [(__import__("time").monotonic(), "Bonjour")]
    # Auteur inconnu : le garde-fou d'écho tient toujours (jamais de réponse à soi-même).
    watcher._on_message(_incoming(text="Bonjour"))
    assert watcher.state.notices == [] and watcher.state.drafts == []
    # Auteur prouvé par son identifiant : un message reçu comme un autre.
    msg = _incoming(text="Bonjour").model_copy(update={"from_me": False})
    watcher._on_message(msg)
    assert [n.text for n in watcher.state.notices] == ["Bonjour"]
    assert [d.thread_id for d in watcher.state.drafts] == [tid]
    # Ton nom reste un garde-fou, même si le service dit « pas de toi ».
    watcher.cfg.setdefault("triggers", {})["self_names"] = ["Lucas"]
    assert watcher._is_own_message(msg, watcher._self_names()) is True


def test_catchup_reports_unread_messages_that_gave_no_draft(make_client):
    from models import IncomingMessage, Surface
    client, watcher, driver = make_client()
    group = next(w for w in watcher.state.watchlist if w.surface != Surface.dm)
    group.watch = True
    driver.list_unread = lambda thread_ids=None: [IncomingMessage(
        thread_id=group.thread_id, sender="Paul", text="Quelqu'un a vu le build ?", received_at="10:00",
        surface=group.surface)]
    body = client.post("/api/catchup").json()
    assert body == {"ok": True, "queued": 0, "unread": 1}
    assert watcher.catchup() == 0  # MCP : toujours un entier


def test_notification_prefs_persist_and_keep_other_ui_keys(make_client, fresh_home):
    """Interrupteur, portée et heures calmes des notifications vivent dans la section ui :
    une valeur déjà enregistrée survit à un autre enregistrement, rien d'autre n'est réécrit."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert (ui["notifications"], ui["notify_scope"], ui["notify_quiet"]) == (True, "all", False)
    assert (ui["notify_quiet_from"], ui["notify_quiet_to"]) == ("19:00", "08:00")
    assert ui["notify_silent"] is False
    # Ce que la migration de l'interface envoie une fois, depuis l'ancien localStorage.
    legacy = {"notifications": False, "notify_scope": "mentions", "notify_quiet": True,
              "notify_quiet_from": "20:30", "notify_quiet_to": "07:15"}
    r = client.put("/api/settings", json={"ui": legacy})
    assert r.status_code == 200 and {k: r.json()["settings"]["ui"][k] for k in legacy} == legacy
    assert client.put("/api/settings", json={"ui": {"notify_silent": True}}).status_code == 200
    # Un autre enregistrement (ici le thème) ne remet aucun de ces choix au défaut.
    assert client.put("/api/settings", json={"ui": {"theme": "dark"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert {k: saved[k] for k in legacy} == legacy
    assert saved["notify_silent"] is True
    assert saved["theme"] == "dark" and saved["future_option"] == 1
    # Et un redémarrage du moteur les relit tels quels.
    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert {k: ui[k] for k in legacy} == legacy
    assert ui["notify_silent"] is True
    r = client.put("/api/settings", json={"ui": {"notify_silent": False}})
    assert r.status_code == 200 and r.json()["settings"]["ui"]["notify_silent"] is False
    assert {k: r.json()["settings"]["ui"][k] for k in legacy} == legacy
    for bad in ({"notify_scope": "none"}, {"notify_quiet_from": "25:00"}, {"notify_quiet_to": "8h"}):
        assert client.put("/api/settings", json={"ui": bad}).status_code == 422
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert {k: saved[k] for k in legacy} == legacy
    assert saved["notify_silent"] is False


@pytest.mark.parametrize("ui_value", [None, [], "invalide"] )
def test_notification_ui_section_not_object_does_not_crash(make_client, fresh_home, ui_value):
    """Une section ui malformée ne doit ni casser le démarrage ni être réécrite silencieusement."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["ui"] = ui_value
    path.write_text(json.dumps(cfg), encoding="utf-8")

    client, _watcher, _driver = make_client()
    assert client.get("/api/settings").status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["ui"] == ui_value


def test_notification_prefs_invalid_values_are_preserved_but_display_defaults(make_client, fresh_home):
    """Au démarrage, une valeur déjà enregistrée reste sur disque ; l'API continue d'utiliser un repli sûr."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({
        "theme": "light",
        "future_option": 1,
        "notifications": "oui",
        "notify_scope": "tout",
        "notify_quiet": "oui",
        "notify_quiet_from": "25:00",
        "notify_quiet_to": "8h",
    })
    path.write_text(json.dumps(cfg), encoding="utf-8")

    client, _watcher, _driver = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert (ui["notifications"], ui["notify_scope"], ui["notify_quiet"]) == (True, "all", False)
    assert (ui["notify_quiet_from"], ui["notify_quiet_to"]) == ("19:00", "08:00")

    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert saved["notifications"] == "oui"
    assert saved["notify_scope"] == "tout"
    assert saved["notify_quiet"] == "oui"
    assert saved["notify_quiet_from"] == "25:00"
    assert saved["notify_quiet_to"] == "8h"
    assert saved["theme"] == "light" and saved["future_option"] == 1


def test_notification_prefs_missing_keys_are_filled_at_engine_start(make_client, fresh_home):
    """Les clés absentes sont complétées une seule fois avec les valeurs sûres."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"theme": "light", "future_option": 1})
    path.write_text(json.dumps(cfg), encoding="utf-8")

    client, _watcher, _driver = make_client()
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["notifications"], saved["notify_scope"], saved["notify_quiet"]) == (True, "all", False)
    assert (saved["notify_quiet_from"], saved["notify_quiet_to"]) == ("19:00", "08:00")
    assert saved["theme"] == "light" and saved["future_option"] == 1


def test_notification_prefs_hand_edited_fall_back_to_defaults():
    from settings import from_config

    ui = from_config({"ui": {"notifications": "non", "notify_scope": "tout", "notify_quiet": "oui",
                             "notify_quiet_from": "25:00", "notify_quiet_to": 8}}).ui
    assert (ui.notifications, ui.notify_scope, ui.notify_quiet) == (True, "all", False)
    assert (ui.notify_quiet_from, ui.notify_quiet_to) == ("19:00", "08:00")
    assert from_config({"ui": {"notifications": False}}).ui.notifications is False


def test_teams_web_is_read_only(make_client, fresh_home):
    """Teams intégré n'a pas d'interrupteur : un PUT qui prétend le couper est refusé,
    au lieu d'être accepté puis relu « activé »."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("teams_web", {})["future_option"] = 1
    path.write_text(json.dumps(cfg), encoding="utf-8")
    before = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"teams_web": {"enabled": False}}).status_code == 422
    assert client.get("/api/settings").json()["settings"]["teams_web"] == {"enabled": True, "realtime": True, "attachments_api": True, "files_api": True, "typing": True}
    assert json.loads(path.read_text(encoding="utf-8"))["teams_web"] == before
    # Un enregistrement ordinaire garde la section et ses clés inconnues.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["teams_web"]["future_option"] == 1


def test_pause_survives_restart(make_client, fresh_home):
    """La pause est un garde-fou : un redémarrage du moteur ne la lève pas."""
    path = fresh_home / "config.json"
    safety_before = json.loads(path.read_text(encoding="utf-8"))["safety"]
    client, watcher, _driver = make_client()
    assert watcher.state.paused is False
    assert client.post("/api/pause", json={"paused": True}).json() == {"ok": True, "paused": True}
    saved = json.loads(path.read_text(encoding="utf-8"))["safety"]
    assert saved == {**safety_before, "global_pause": True}
    # Un enregistrement de réglages ne la lève pas non plus.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["safety"]["global_pause"] is True
    client, watcher, _driver = make_client()
    assert watcher.state.paused is True
    assert client.post("/api/pause", json={"paused": False}).json() == {"ok": True, "paused": False}
    assert json.loads(path.read_text(encoding="utf-8"))["safety"]["global_pause"] is False
    client, watcher, _driver = make_client()
    assert watcher.state.paused is False
    client.post("/api/pause", json={"paused": True})
    assert client.post("/api/reset", json={"confirm": "RESET"}).json() == {"ok": True}
    assert watcher.state.paused is False
    client, watcher, _driver = make_client()
    assert watcher.state.paused is False


def test_default_report_repo_is_alliage_and_a_saved_choice_survives(make_client, fresh_home):
    """Le dépôt par défaut des comptes-rendus vaut alliage tant que rien n'est enregistré ;
    un choix enregistré (même vide) n'est jamais réécrit par le défaut."""
    client, _watcher, _driver = make_client()
    write = lambda: client.get("/api/settings").json()["settings"]["github"]["write"]
    assert write()["default_repo"] == "Dedalus-ERP-PAS/alliage"
    r = client.put("/api/settings", json={"github": {"write": {"default_repo": "acme/cr"}}})
    assert r.status_code == 200 and write()["default_repo"] == "acme/cr"
    client.put("/api/settings", json={"ui": {"conversation_sort": "alpha"}})
    assert write()["default_repo"] == "acme/cr"
    assert client.put("/api/settings", json={"github": {"write": {"default_repo": ""}}}).status_code == 200
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["context"]["github"]["write"]["default_repo"] == "" and write()["default_repo"] == ""
    assert client.put("/api/settings", json={"github": {"write": {"default_repo": "pas un dépôt"}}}).status_code == 422


def test_send_delay_is_kept_and_checked():
    """« Annuler un envoi » : la valeur choisie survit ; une valeur inconnue revient au défaut (5 s)."""
    from settings import from_config
    assert from_config({"ui": {"send_delay": 0}}).ui.send_delay == 0
    assert from_config({"ui": {"send_delay": 10}}).ui.send_delay == 10
    assert from_config({"ui": {"send_delay": 7}}).ui.send_delay == 5
    assert from_config({"ui": {"send_delay": "3"}}).ui.send_delay == 5
    assert from_config({}).ui.send_delay == 5


def test_auto_report_setting_migrates_into_automations_without_loss(make_client, fresh_home):
    """Avant les automatisations, la PR automatique vivait dans github.write.auto_report :
    elle passe dans automations.report_ready.report_pr sans revenir au défaut, et les clés
    que cette version ne connaît pas survivent à un enregistrement."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    w = cfg.setdefault("context", {}).setdefault("github", {}).setdefault("write", {})
    w.update({"enabled": True, "auto_report": True, "draft": False, "default_repo": "acme/interop"})
    cfg["automations"] = {"report_ready": {"slack_recap": {"enabled": True}},
                          "before_meeting": {"brief": {"enabled": True, "minutes": 10}}}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()

    s = client.get("/api/settings").json()["settings"]
    assert s["automations"]["report_ready"]["report_pr"] == {"enabled": True}
    assert s["github"]["write"]["auto_report"] is True and s["github"]["write"]["draft"] is False

    r = client.put("/api/settings", json={"automations": {"report_ready": {"markdown_export": {"enabled": True}}}})
    assert r.status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))
    rr = saved["automations"]["report_ready"]
    assert rr["slack_recap"] == {"enabled": True}
    assert saved["automations"]["before_meeting"] == {"brief": {"enabled": True, "minutes": 10}}
    assert rr["markdown_export"]["enabled"] is True
    w = saved["context"]["github"]["write"]
    assert w["auto_report"] is True and w["draft"] is False and w["default_repo"] == "acme/interop"
    assert client.get("/api/settings").json()["settings"]["automations"]["report_ready"]["report_pr"]["enabled"] is True

    # Couper la PR depuis les automatisations coupe aussi l'ancien interrupteur (un seul réglage).
    client.put("/api/settings", json={"automations": {"report_ready": {"report_pr": {"enabled": False}}}})
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["automations"]["report_ready"]["report_pr"]["enabled"] is False
    assert saved["context"]["github"]["write"]["auto_report"] is False


def test_automation_export_folder_is_checked(make_client):
    client, _watcher, _driver = make_client()
    bad = client.put("/api/settings", json={"automations": {"report_ready": {"markdown_export": {"folder": "relatif"}}}})
    assert bad.status_code == 422
    ok = client.put("/api/settings", json={"automations": {"report_ready": {"markdown_export": {"folder": "C:\\CR"}}}})
    assert ok.json()["settings"]["automations"]["report_ready"]["markdown_export"]["folder"] == "C:\\CR"
