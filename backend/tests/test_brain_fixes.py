"""Brain / persona fixes: learning after « Oublier les échanges », CRLF persona, empty
answers, « je vérifie » in the prompts, « #N » issues, the user's last message in the
context, images after a brain switch."""
from __future__ import annotations

import json

from conftest import FakeBrain
from drivers.mock import MockTeamsDriver
from github import context as gh
from github import knowledge as kn
from models import IncomingMessage, Surface
from soul_template import build
import persona

from test_vision import DM, BlindBrain, ScreenshotDriver, SeeingBrain


# --- persona learning after « Oublier les échanges » ---
def test_learning_counts_new_exchanges_after_forget(make_client):
    client, w, _d = make_client(brain=FakeBrain(completion="- Bref."))
    w.soul_signals.add("corrigé", "Alice", "q", "Bonjour, je regarde.", "Je regarde.")
    client.post("/api/soul/signals/forget")
    assert persona.load_state().get("last_at") != "None"
    w.soul_signals.add("corrigé", "Bob", "q2", "Bonjour, je vois.", "Je vois.")
    assert client.get("/api/soul/details").json()["learning"]["pending"] == 1
    assert client.post("/api/soul/learn").status_code != 409


def test_learning_tolerates_a_state_file_already_damaged(make_client):
    client, w, _d = make_client()
    persona.save_state({"last_at": None})
    w.soul_signals.add("corrigé", "Alice", "q", "Bonjour, je regarde.", "Je regarde.")
    assert client.get("/api/soul/details").json()["learning"]["pending"] == 1


# --- SOUL.md with CRLF ---
def test_crlf_persona_is_stored_with_plain_newlines(make_client, fresh_home):
    client, w, _d = make_client()
    client.post("/api/soul", json={"filename": "SOUL.md", "content": "# SOUL\r\n\r\n- a\r\n"})
    assert w.soul == "# SOUL\n\n- a\n"
    from config import HOME
    assert b"\r" not in (HOME / "SOUL.md").read_bytes()
    assert client.get("/api/soul/details").json()["content"] == "# SOUL\n\n- a\n"


# --- empty brain answer ---
def _incoming(entity, text="Merci pour ton aide !"):
    return IncomingMessage(thread_id=entity.thread_id, sender="Ana Martin", text=text,
                           received_at="10:00", surface=entity.surface)


def test_empty_answer_queues_no_draft(make_client):
    _client, w, driver = make_client(brain=FakeBrain(reply=""))
    entity = w.state.watchlist[0]
    entity.watch, entity.mode = True, "draft"
    before = len(w.state.drafts)
    assert w._process(_incoming(entity)) is None
    assert len(w.state.drafts) == before and driver.typed == []


def test_empty_answer_is_never_sent_automatically(make_client):
    _client, w, driver = make_client(brain=FakeBrain(reply="   "))
    entity = w.state.watchlist[0]
    entity.watch, entity.mode = True, "auto"
    w.state.selftest_ok = True
    w.cfg.setdefault("reply", {})["fact_check_before_auto_send"] = False
    w._screen_sharing = lambda: False
    assert w._process(_incoming(entity)) is None
    assert driver.typed == []


def test_empty_suggestion_is_an_error(make_client):
    client, _w, _d = make_client(driver=ScreenshotDriver(interval=9999), brain=FakeBrain(reply=""))
    assert client.post(f"/api/threads/{DM}/suggest").status_code == 502


# --- « je vérifie » ---
def test_prompts_no_longer_ask_to_say_it_is_being_checked():
    assert "tu vérifies" not in kn.with_knowledge("", "x")
    assert "je vérifie" not in build([], None)


# --- « #N » that is an issue ---
class IssueGh:
    def __call__(self, args, timeout=20):
        if args[:3] == ["issue", "view", "482"] and args[4] == "acme/portail":
            return json.dumps({"number": 482, "title": "Import bloqué", "state": "OPEN",
                               "url": "https://github.com/acme/portail/issues/482"})
        return ""


def test_hash_number_finds_an_issue(monkeypatch):
    monkeypatch.setattr(gh, "_gh", IssueGh())
    out = gh.fetch("l'issue #482 est toujours ouverte ?", ["acme/portail"], True)
    assert out.startswith("acme/portail • Issue #482")


# --- « Proposer une réponse » when the thread ends with the user's own message ---
class EndsWithMineDriver(MockTeamsDriver):
    def read_context(self, thread_id, last_n):
        def msg(sender, text, at):
            return IncomingMessage(thread_id=thread_id, sender=sender, text=text, received_at=at, surface=Surface.dm)
        return [msg("Alice Martin", "Tu peux relire la PR ?", "10:00"),
                msg("Damien Battistella", "Oui, c'est approuvé.", "10:05")]


def test_suggestion_keeps_the_users_last_message_in_context(make_client):
    brain = BlindBrain()
    _client, w, _d = make_client(driver=EndsWithMineDriver(interval=9999), brain=brain)
    w.suggest_reply(DM, 15)
    assert brain.calls == ["Tu peux relire la PR ?"]
    summary = brain.summaries[0]
    assert "pour contexte seulement" in summary
    assert summary.index("pour contexte seulement") < summary.index("Oui, c'est approuvé.")
    assert summary.count("Tu peux relire la PR ?") == 0


def test_suggestion_context_unchanged_when_their_message_is_last(make_client):
    brain = BlindBrain()
    _client, w, _d = make_client(driver=ScreenshotDriver(interval=9999), brain=brain)
    w.suggest_reply(DM, 15)
    assert "pour contexte seulement" not in brain.summaries[0]


# --- images cached with the summary, then a brain without vision ---
def test_cached_images_never_reach_a_brain_without_vision(make_client):
    _client, w, _d = make_client(driver=ScreenshotDriver(interval=9999), brain=SeeingBrain())
    summary = w._summary(DM, 15)
    images = w._history_images[DM]
    assert images
    w.brain = BlindBrain()
    assert w._draft_reply(summary, "sinon je le fais à la main", "", "", images) == "Réponse de test"


def test_brain_switch_drops_the_cached_summaries(make_client):
    client, w, _d = make_client(driver=ScreenshotDriver(interval=9999), brain=SeeingBrain())
    w._summary(DM, 15)
    assert w._history_images
    current = client.get("/api/settings").json()["settings"]["brain"]
    client.put("/api/settings", json={"brain": "copilot" if current == "claude" else "claude"})
    assert not w._history_images and not w._history


# --- stale thread context (>24h or overnight gap >12h) is dropped ---
class StaleThreadDriver(MockTeamsDriver):
    def __init__(self, msgs, **kw):
        super().__init__(**kw)
        self._msgs = msgs

    def read_context(self, thread_id, last_n):
        return list(self._msgs)


def test_summary_drops_context_older_than_gap_or_24h(make_client):
    from datetime import datetime
    from brain.base import build_prompt
    import follow_ups as fu

    now = datetime(2026, 12, 4, 15, 58)
    assert fu.parse_teams_time("mardi 10:36", now) == datetime(2026, 12, 1, 10, 36)

    msgs = [
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="sshd-session.exe", received_at="Hier 17:12", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Damien Battistella", text="tu peux tuer ce process et retenter en ssh -v ?", received_at="Hier 17:13", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="j'ai posé mes RTT pour Noël", received_at="15:58", surface=Surface.dm),
    ]
    _client, watcher, _d = make_client(driver=StaleThreadDriver(msgs, interval=9999), brain=BlindBrain())
    watcher._clock = lambda: now

    summary = watcher._summary(DM, 15, anchor=msgs[-1])
    assert "ssh -v" not in summary
    assert "sshd-session" not in summary
    assert "RTT pour Noël" in summary

    prompt = build_prompt("SOUL", summary, msgs[-1].text, "")
    assert "nouveau sujet" in prompt


def test_suggest_reply_drops_stale_context_before_last_message(make_client):
    from datetime import datetime

    now = datetime(2026, 12, 4, 15, 58)
    msgs = [
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="Problème SSH hier", received_at="Hier 17:12", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Damien Battistella", text="Retente en ssh -v", received_at="Hier 17:13", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="J'ai posé mes congés", received_at="15:58", surface=Surface.dm),
    ]
    brain = BlindBrain()
    _client, watcher, _d = make_client(driver=StaleThreadDriver(msgs, interval=9999), brain=brain)
    watcher._clock = lambda: now

    watcher.suggest_reply(DM, 15)
    assert brain.calls == ["J'ai posé mes congés"]
    assert brain.summaries[0] == ""


def test_recent_same_day_context_is_kept(make_client):
    from datetime import datetime

    now = datetime(2026, 12, 4, 15, 58)
    msgs = [
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="Tu as vu la PR ?", received_at="14:10", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Damien Battistella", text="Je regarde", received_at="14:15", surface=Surface.dm),
        IncomingMessage(thread_id=DM, sender="Victor Dumont", text="Merci !", received_at="15:58", surface=Surface.dm),
    ]
    brain = BlindBrain()
    _client, watcher, _d = make_client(driver=StaleThreadDriver(msgs, interval=9999), brain=brain)
    watcher._clock = lambda: now

    watcher.suggest_reply(DM, 15)
    assert "Tu as vu la PR ?" in brain.summaries[0]
    assert "Je regarde" in brain.summaries[0]
