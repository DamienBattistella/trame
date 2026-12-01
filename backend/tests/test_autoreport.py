"""Comptes-rendus automatiques : quelles réunions, quel contrôle, quand publier ou s'arrêter.
Aucun Teams, aucun cerveau, aucun gh : un faux watcher rejoue chaque étape."""
from __future__ import annotations

import json
import threading
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

import autoreport as ar
import reports as reportsmod

GOOD = ("# Point hebdo interop\n\n## Participants\n\nAlice, Bob.\n\n## Décisions\n\n- Le flux ORU passe en v2.5.\n"
        "- Les tests de charge se font sur la recette.\n\n## Actions\n\n- Alice : mettre à jour le mapping.\n"
        "- Bob : prévenir l'équipe recette (à vérifier).\n\n## Notes\n\nRien d'autre de bloquant ce jour-là ; prochain point la semaine prochaine, même heure, "
        "avec l'équipe recette.\n")
NOW = datetime(2026, 11, 26, 12, 0).astimezone()


def meeting(mid="t1#1", day="2026-11-26", end="11:00", transcript=True, **kw):
    return {"meeting_id": mid, "thread_id": mid.split("#")[0], "mid": mid.split("#")[1], "title": "Point hebdo",
            "date": day, "start": "10:30", "end": end, "transcript": transcript, **kw}


# --- règles pures ---------------------------------------------------------------------

def test_quality_accepts_a_real_report_and_names_what_is_missing():
    assert ar.quality_issues(GOOD) == []
    issues = ar.quality_issues("Réunion courte, rien à dire.")
    assert any("trop court" in i for i in issues) and "aucun titre Markdown" in issues and "ni décisions ni actions" in issues
    assert "balises du dialogue restées dans le texte" in ar.quality_issues(GOOD + "\n<question>Qui ?</question>")
    assert any("à vérifier" in i for i in ar.quality_issues(GOOD + " (à vérifier)" * 9))


def test_due_takes_settled_transcribed_meetings_after_activation_oldest_first():
    since = NOW - timedelta(hours=5)
    ms = [meeting("a#1", end="11:00"),                     # terminée il y a 1 h : due
          meeting("b#1", end="11:50"),                     # il y a 10 min : Teams publie encore
          meeting("c#1", end="09:00", transcript=False),  # pas de transcription
          meeting("d#1", end="06:00"),                     # avant l'activation
          meeting("e#1", end="10:00"),                     # due, plus ancienne
          meeting("f#1", end="10:30"),                     # déjà traitée
          meeting("g#1", day=None)]                        # sans date
    out = ar.due(ms, {"f#1": {"status": "published"}}, NOW, since)
    assert [m["meeting_id"] for m in out] == ["e#1", "a#1"]
    # Jamais plus vieille que MAX_AGE, même activé depuis longtemps.
    old = meeting("h#1", day="2026-11-24", end="11:00")
    assert ar.due([old], {}, NOW, NOW - timedelta(days=30)) == []


def test_autonomous_reports_tell_the_skill_not_to_ask():
    s = SimpleNamespace(skill=SimpleNamespace(name="meeting-report", references=[]), body="Méthode.", refs=[],
                        title="Hebdo", vtt_path=Path("x.vtt"), cues=3, vtt="WEBVTT", turns=[], autonomous=True)
    assert reportsmod.AUTONOMOUS_RULE in reportsmod.build_prompt(s)
    s.autonomous = False
    assert reportsmod.AUTONOMOUS_RULE not in reportsmod.build_prompt(s)


# --- la boucle, avec un faux watcher ------------------------------------------------------

class FakeReports:
    def __init__(self, report=GOOD, ask_first=False, end_status="done"):
        self.report, self.ask_first, self.end_status = report, ask_first, end_status
        self.started, self.answers, self.saved, self.cancelled = [], [], [], []
        self.s = None

    def start(self, skill, vtt, title, meeting_id, autonomous=False):
        self.started.append({"vtt": vtt, "title": title, "meeting_id": meeting_id, "autonomous": autonomous})
        waiting = self.ask_first
        self.s = SimpleNamespace(id="cr1", status="waiting" if waiting else self.end_status,
                                 report="" if waiting else self.report, error="")
        return {"id": "cr1"}

    def get(self, sid):
        return self.s

    def answer(self, sid, text):
        self.answers.append(text)
        self.s.status, self.s.report = self.end_status, self.report

    def save(self, sid):
        self.saved.append(sid)

    def cancel(self, sid):
        self.cancelled.append(sid)


class FakeWatcher:
    def __init__(self, tmp_path, reports=None, plan=None, skill=True):
        self.reports = reports or FakeReports()
        self.skills = SimpleNamespace(find=lambda name: SimpleNamespace(name=name) if skill else None)
        self.plan = {"repo": "acme/interop", "repoConfident": True, "path": "docs/cr/x.md", "blocked": "", "state": None,
                     **(plan or {})}
        self.published, self.logs, self.saved_transcripts = [], [], []
        self.vtt = tmp_path / "2026-11-26 Point hebdo.vtt"
        self.vtt.write_text("WEBVTT", encoding="utf-8")
        self._stop = threading.Event()
        self.listing = []

    def meetings(self, transcript_only=False):
        return {"meetings": self.listing}

    def save_transcript(self, thread_id, mid):
        self.saved_transcripts.append((thread_id, mid))
        return {"path": str(self.vtt)}

    def github_publish_plan(self, report_id, status):
        return self.plan

    def github_publish(self, report_id, repo, path, draft, status, reviewed_by_user=True):
        self.published.append({"repo": repo, "path": path, "draft": draft, "reviewed_by_user": reviewed_by_user})
        return {"published": {"repo": repo, "url": f"https://github.com/{repo}/pull/7"}}

    def log(self, level, text):
        self.logs.append((level, text))


def reporter(tmp_path, **kw):
    w = FakeWatcher(tmp_path, **kw)
    return ar.AutoReporter(w, lambda: tmp_path), w


def test_happy_path_fetches_writes_saves_and_opens_a_draft_pr(tmp_path):
    r, w = reporter(tmp_path)
    rec = r.process(meeting())
    assert rec["status"] == "published" and rec["url"].endswith("/pull/7")
    assert w.saved_transcripts == [("t1", "1")]
    assert w.reports.started[0]["autonomous"] is True and w.reports.started[0]["meeting_id"] == "t1#1"
    assert w.reports.saved == ["cr1"]
    assert w.published == [{"repo": "acme/interop", "path": "docs/cr/x.md", "draft": True, "reviewed_by_user": False}]
    # Traitée une seule fois, état gardé sur le poste.
    assert json.loads((tmp_path / ar.STATE_FILE).read_text(encoding="utf-8"))["meetings"]["t1#1"]["status"] == "published"


def test_already_saved_transcript_is_reused(tmp_path):
    r, w = reporter(tmp_path)
    r.process(meeting(saved={"path": str(w.vtt)}))
    assert w.saved_transcripts == []


@pytest.mark.parametrize("plan,status", [
    ({"repoConfident": False}, "confirm"),
    ({"repo": None}, "repo"),
    ({"blocked": "Connecte-toi d'abord à GitHub."}, "blocked"),
    ({"state": {"prUrl": "https://github.com/acme/interop/pull/3", "reason": "une pull request ouvre déjà ce compte-rendu"}}, "already"),
])
def test_anything_unsure_waits_for_the_user(tmp_path, plan, status):
    r, w = reporter(tmp_path, plan=plan)
    assert r.process(meeting())["status"] == status
    assert w.published == []


def test_a_report_failing_the_check_is_kept_but_not_published(tmp_path):
    r, w = reporter(tmp_path, reports=FakeReports(report="Trop court."))
    rec = r.process(meeting())
    assert rec["status"] == "review" and "trop court" in rec["message"]
    assert w.published == [] and w.reports.saved == ["cr1"]


def test_a_question_is_answered_once_then_the_report_goes_on(tmp_path):
    r, w = reporter(tmp_path, reports=FakeReports(ask_first=True))
    assert r.process(meeting())["status"] == "published"
    assert w.reports.answers == [ar.AUTONOMOUS_ANSWER]


def test_a_skill_that_keeps_asking_stops_the_meeting(tmp_path):
    reports = FakeReports(ask_first=True, end_status="waiting")
    reports.report = ""
    r, w = reporter(tmp_path, reports=reports)
    rec = r.process(meeting())
    assert rec["status"] == "stopped" and reports.cancelled == ["cr1"] and w.published == []


def test_missing_skill_and_errors_are_recorded(tmp_path):
    r, _w = reporter(tmp_path, skill=False)
    assert r.process(meeting())["status"] == "error"

    r2, w2 = reporter(tmp_path)
    w2.save_transcript = lambda *_: (_ for _ in ()).throw(RuntimeError("Teams ne répond pas"))
    rec = r2.process(meeting("z#1"))
    assert rec["status"] == "error" and "Teams ne répond pas" in rec["message"]
    assert any(level == "warn" for level, _ in w2.logs)


def test_tick_starts_from_activation_and_never_twice(tmp_path):
    r, w = reporter(tmp_path)
    # Première activation : rien d'antérieur n'est pris.
    w.listing = [meeting(end="11:00")]
    assert r.tick(NOW) == []
    later = NOW + timedelta(hours=2)
    w.listing = [meeting("n#1", end="13:00"), meeting(end="11:00")]
    assert [x["status"] for x in r.tick(later)] == ["published"]
    assert r.tick(later) == []
    assert [x["meetingId"] for x in r.recent()] == ["n#1"]
    # Coupé puis rallumé : repart du nouveau moment.
    r.forget_since()
    assert "since" not in json.loads((tmp_path / ar.STATE_FILE).read_text(encoding="utf-8"))


def test_notice_says_what_to_do_and_stays_quiet_otherwise():
    pub = ar.notice_for({"title": "Hebdo", "status": "published", "repo": "acme/interop"})
    assert pub[0] == "Compte-rendu publié" and "acme/interop" in pub[1] and "« Hebdo »" in pub[1]
    assert "confirme le dépôt acme/interop" in ar.notice_for({"title": "Hebdo", "status": "confirm", "repo": "acme/interop"})[1]
    assert "choisis son dépôt" in ar.notice_for({"title": "Hebdo", "status": "repo"})[1]
    assert ar.notice_for({"title": "Hebdo", "status": "review", "message": "contrôle qualité : trop court"})[0] == "Compte-rendu à relire"
    assert ar.notice_for({"title": "Hebdo", "status": "error", "message": "Teams ne répond pas"})[0] == "Compte-rendu automatique arrêté"
    assert ar.notice_for({"title": "Hebdo", "status": "running"}) is None
    assert ar.notice_for({"title": "Hebdo", "status": "already"}) is None


def test_each_outcome_reaches_the_state_once_not_the_running_step(tmp_path):
    from conftest import FakeBrain
    from drivers.mock import MockTeamsDriver
    from watcher import Watcher
    real = Watcher(MockTeamsDriver(), FakeBrain())
    r, w = reporter(tmp_path)
    w.announce_report = real.announce_report
    r.process(meeting())
    notices = real.state.report_notices
    assert [n.status for n in notices] == ["published"]
    assert notices[0].url.endswith("/pull/7") and notices[0].title == "Compte-rendu publié"
    # Dans l'état envoyé à l'interface.
    assert json.loads(real.state.model_dump_json(by_alias=True))["report_notices"][0]["status"] == "published"
    for i in range(12):
        real.announce_report(f"m{i}", {"title": "R", "status": "error", "message": "x", "at": str(i)})
    assert len(real.state.report_notices) == Watcher.MAX_REPORT_NOTICES
