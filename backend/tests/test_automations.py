"""Automatisations de réunion : état par action, réessai ciblé, export qui n'écrase rien,
brouillon Teams jamais envoyé, migration de auto_reports.json."""
from __future__ import annotations

import json

import pytest

import automations as autos
import autoreport as ar
from github.publish import slugify
from test_autoreport import GOOD, FakeReports, FakeWatcher, meeting


class Watcher(FakeWatcher):
    def __init__(self, tmp_path, **kw):
        super().__init__(tmp_path, **kw)
        self.recaps: list[tuple[str, str, str]] = []
        self.recap_error: Exception | None = None

    def github_publish_plan(self, report_id, status, target_repo=None):
        return {**self.plan, **({"repo": target_repo} if target_repo else {})}

    def propose_meeting_recap(self, meeting_id, title, text):
        if self.recap_error:
            raise self.recap_error
        self.recaps.append((meeting_id, title, text))


def runner(tmp_path, actions=("report_pr", "teams_recap", "markdown_export"), **kw):
    w = Watcher(tmp_path, **kw)
    r = ar.AutoReporter(w, lambda: tmp_path, actions=lambda: list(actions), export_dir=lambda: tmp_path / "export")
    return r, w


def stored(tmp_path) -> dict:
    return json.loads((tmp_path / ar.STATE_FILE).read_text(encoding="utf-8"))


# --- migration ----------------------------------------------------------------------------

def test_state_written_before_automations_is_migrated_without_loss(tmp_path):
    old = {"since": "2026-11-20T09:00:00+01:00", "meetings": {
        "t1#1": {"title": "Point hebdo", "date": "2026-11-26", "status": "published", "message": "PR brouillon sur acme/interop",
                 "at": "2026-11-26T12:00:00+01:00", "reportId": "cr1", "repo": "acme/interop",
                 "url": "https://github.com/acme/interop/pull/7", "custom": "gardé"},
        "t2#1": {"title": "Revue", "status": "stopped", "message": "le skill attend une réponse", "at": "2026-11-25T10:00:00+01:00"}}}
    (tmp_path / ar.STATE_FILE).write_text(json.dumps(old), encoding="utf-8")
    r, w = runner(tmp_path)

    jobs = r.jobs()
    pub = jobs["t1#1"]
    for key, value in old["meetings"]["t1#1"].items():
        assert pub[key] == value
    assert pub["actions"]["report_pr"]["status"] == "published"
    assert pub["actions"]["report_pr"]["url"].endswith("/pull/7")
    assert jobs["t2#1"]["status"] == "stopped" and jobs["t2#1"]["actions"] == {}
    # Déjà traitée : la boucle ne la reprend pas, et le moment d'activation est gardé.
    assert r.process(meeting("t1#1")) == {}
    assert w.published == [] and w.recaps == []
    r.record(meeting("t9#1"), "running")
    data = stored(tmp_path)
    assert data["since"] == old["since"] and data["meetings"]["t1#1"]["custom"] == "gardé" and data["version"] == 2


# --- la chaîne ----------------------------------------------------------------------------

def test_report_ready_runs_each_enabled_action_in_order_and_keeps_its_state(tmp_path):
    r, w = runner(tmp_path)
    rec = r.process(meeting())
    assert rec["status"] == "published" and rec["url"].endswith("/pull/7")
    assert [s["status"] for s in rec["actions"].values()] == ["published", "drafted", "exported"]
    # Teams : un brouillon, jamais un envoi.
    assert len(w.recaps) == 1 and w.recaps[0][0] == "t1#1" and "Décisions" in w.recaps[0][2]
    path = rec["actions"]["markdown_export"]["path"]
    text = open(path, encoding="utf-8").read()
    assert autos.owner_of(text) == "t1#1" and "Le flux ORU passe en v2.5." in text


def test_without_the_pr_action_the_meeting_is_done_not_published(tmp_path):
    r, w = runner(tmp_path, actions=("markdown_export",))
    rec = r.process(meeting())
    assert rec["status"] == "done" and w.published == [] and w.recaps == []
    assert list(rec["actions"]) == ["markdown_export"]


def test_a_short_report_is_still_exported_but_not_published(tmp_path):
    short = "# Point\n\nRien de neuf cette semaine.\n"
    r, w = runner(tmp_path, reports=FakeReports(report=short))
    rec = r.process(meeting())
    acts = rec["actions"]
    assert acts["report_pr"]["status"] == "review" and w.published == []
    assert acts["teams_recap"]["status"] == "drafted" and acts["markdown_export"]["status"] == "exported"


def test_a_failed_action_is_retried_alone_without_replaying_the_others(tmp_path):
    r, w = runner(tmp_path)
    w.recap_error = RuntimeError("Conversation introuvable.")
    rec = r.process(meeting())
    assert rec["actions"]["teams_recap"] == {**rec["actions"]["teams_recap"], "status": "error",
                                             "message": "Conversation introuvable."}
    # L'échec du brouillon n'a arrêté ni la PR ni l'export.
    assert rec["status"] == "published" and rec["actions"]["markdown_export"]["status"] == "exported"
    assert ar.notice_for(rec)[1].endswith("à réessayer dans Réglages › Automatisations : Récapitulatif en brouillon dans Teams.")

    with pytest.raises(ar.RetryError) as refused:
        r.retry("t1#1", "report_pr", background=False)
    assert refused.value.status == 409  # seule une action en échec se relance

    w.recap_error = None
    after = r.retry("t1#1", "teams_recap", background=False)
    assert after["actions"]["teams_recap"]["status"] == "drafted"
    assert len(w.published) == 1 and len(w.recaps) == 1
    assert stored(tmp_path)["meetings"]["t1#1"]["actions"]["markdown_export"]["status"] == "exported"


def test_retry_after_a_restart_uses_the_saved_report_file(tmp_path):
    r, w = runner(tmp_path, actions=("teams_recap",))
    w.recap_error = RuntimeError("Teams ne répond pas")
    saved = tmp_path / "cr.md"
    saved.write_text(GOOD, encoding="utf-8")
    w.reports.s = None
    r.process(meeting())
    data = stored(tmp_path)
    data["meetings"]["t1#1"]["reportPath"] = str(saved)
    (tmp_path / ar.STATE_FILE).write_text(json.dumps(data), encoding="utf-8")
    w.reports.get = lambda sid: (_ for _ in ()).throw(KeyError(sid))  # Trame a redémarré
    w.recap_error = None
    assert r.retry("t1#1", "teams_recap", background=False)["actions"]["teams_recap"]["status"] == "drafted"
    assert "Le flux ORU passe en v2.5." in w.recaps[0][2]


def test_retry_refuses_unknown_meetings_and_actions(tmp_path):
    r, _w = runner(tmp_path)
    with pytest.raises(ar.RetryError) as e:
        r.retry("nope#1", "teams_recap")
    assert e.value.status == 404
    with pytest.raises(ar.RetryError) as e:
        r.retry("t1#1", "slack")
    assert e.value.status == 422


# --- export Markdown ----------------------------------------------------------------------

def test_export_never_overwrites_a_file_of_another_meeting_or_a_foreign_file(tmp_path):
    folder = tmp_path / "export"
    path, updated = autos.export_markdown(folder, "a#1", "Point hebdo", "2026-11-26", GOOD, slugify)
    assert not updated
    with pytest.raises(autos.ExportRefused, match="autre réunion"):
        autos.export_markdown(folder, "b#1", "Point hebdo", "2026-11-26", "# Autre\n\nx", slugify)
    assert autos.owner_of(path.read_text(encoding="utf-8")) == "a#1"
    mine = folder / "2026-11-27-notes.md"
    mine.write_text("# Mes notes\n", encoding="utf-8")
    with pytest.raises(autos.ExportRefused, match="pas un export de Trame"):
        autos.export_markdown(folder, "c#1", "Notes", "2026-11-27", GOOD, slugify)
    assert mine.read_text(encoding="utf-8") == "# Mes notes\n"


def test_regenerating_updates_the_existing_export_even_after_a_rename(tmp_path):
    r, w = runner(tmp_path, actions=("markdown_export",))
    first = r.process(meeting())["actions"]["markdown_export"]["path"]
    # Régénéré (clic dans Réunions) sous un autre titre : même fichier, mis à jour.
    w.reports.report = GOOD.replace("v2.5", "v2.6")
    r.launch(meeting(title="Point hebdo interop"), "acme/interop")
    import time
    for _ in range(200):
        if r.jobs()["t1#1"]["status"] != "running":
            break
        time.sleep(0.02)
    rec = r.jobs()["t1#1"]
    assert rec["actions"]["markdown_export"]["path"] == first
    assert rec["actions"]["markdown_export"]["message"].startswith("export mis à jour")
    assert "v2.6" in open(first, encoding="utf-8").read()
    assert len(list((tmp_path / "export").glob("*.md"))) == 1


# --- récapitulatif ------------------------------------------------------------------------

def test_recap_keeps_decisions_and_actions_and_falls_back_to_the_text():
    text = autos.recap_text("Point hebdo", GOOD)
    assert text.startswith("Récapitulatif de la réunion « Point hebdo »")
    assert "Le flux ORU passe en v2.5." in text and "Alice : mettre à jour le mapping." in text
    assert "Alice, Bob." not in text  # participants : pas dans le récapitulatif
    assert "Rien d'autre" in autos.recap_text("X", "# Notes\n\nRien d'autre.")


def test_recap_lands_in_to_review_and_is_never_sent(tmp_path):
    from conftest import FakeBrain
    from drivers.mock import MockTeamsDriver
    from watcher import Watcher as RealWatcher
    driver = MockTeamsDriver()
    real = RealWatcher(driver, FakeBrain())
    thread = real.state.watchlist[0].thread_id if real.state.watchlist else driver.list_conversations()[0].thread_id
    typed_before = list(driver.typed)
    draft = real.propose_meeting_recap(f"{thread}#1700000000000", "Point hebdo", autos.recap_text("Point hebdo", GOOD))
    assert draft.mode == "draft" and draft.thread_id == thread
    assert any(d.id == draft.id for d in real.state.drafts)
    assert driver.typed == typed_before and driver.sent_files == []  # rien tapé ni envoyé dans Teams


# --- un compte-rendu rédigé ou régénéré à la main ------------------------------------------

def manual(report=GOOD, sid="cr5", mid="t1#1"):
    from pathlib import Path
    from types import SimpleNamespace
    return SimpleNamespace(id=sid, meeting_id=mid, title="Point hebdo", report=report, automatic=False,
                           vtt_path=Path("2026-11-26 Point hebdo.vtt"))


def test_a_manual_report_runs_recap_and_export_but_never_publishes(tmp_path):
    r, w = runner(tmp_path)
    r._report_ready(manual(), [k for k in r.actions() if k != "report_pr"])
    rec = r.jobs()["t1#1"]
    assert set(rec["actions"]) == {"teams_recap", "markdown_export"} and w.published == []
    assert len(w.recaps) == 1
    first = rec["actions"]["markdown_export"]["path"]
    assert first.endswith("2026-11-26-point-hebdo.md")
    # Régénéré : le même export est mis à jour, le nouvel essai repart de ce compte-rendu.
    r._report_ready(manual(GOOD + "\n## Ajout\n\nNouveau point.\n", sid="cr6"), ["markdown_export"])
    rec = r.jobs()["t1#1"]
    assert rec["actions"]["markdown_export"]["path"] == first and rec["reportId"] == "cr6"
    assert "Nouveau point." in open(first, encoding="utf-8").read()
    assert len(list((tmp_path / "export").iterdir())) == 1


def test_a_manual_report_keeps_the_pr_state_of_the_meeting(tmp_path):
    r, w = runner(tmp_path)
    r.process(meeting())
    r._report_ready(manual(sid="cr9"), ["markdown_export"])
    rec = r.jobs()["t1#1"]
    assert rec["status"] == "published" and rec["actions"]["report_pr"]["status"] == "published"
    assert len(w.published) == 1


def test_the_automatic_chain_does_not_run_its_actions_twice(tmp_path, monkeypatch):
    r, _w = runner(tmp_path)
    started = []
    monkeypatch.setattr(r, "_report_ready", lambda s, kinds: started.append(kinds))
    auto = manual()
    auto.automatic = True
    r.on_report_ready(auto)
    r.on_report_ready(manual(mid=""))
    assert started == []
