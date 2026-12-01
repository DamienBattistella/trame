"""Existing meeting reports in a repo, whoever wrote them, paired with the meetings list.
No real gh process: a fake runner answers the tree, pull request and raw file calls, and
every repo, file and meeting here is made up."""
from __future__ import annotations

import json
from subprocess import CompletedProcess

from drivers.mock import MockTeamsDriver
from github import publish as pub
from github import reports_index as ri
from github.auth import GithubStatus
from watcher import Watcher
from conftest import FakeBrain

REPO = "acme/plateforme"
TREE = [
    "README.md",
    "docs/reports/README.md",
    "docs/reports/core/2026-11-25-suivi-plateforme-10.md",
    "docs/reports/core/2026-11-25-suivi-plateforme-10.html",
    "docs/reports/core/2026-11-25-catalogue-roles.md",
    "docs/reports/interop/2026-11-25-strategie-rendez-vous-bornes.md",
    "docs/reports/core/2026-11-24-mise-en-service-site-pilote.md",
    "docs/reports/core/2026-10-12.md",
    "docs/reports/core/2026-11-30-point-developpeur-deck/index.html",
    "docs/reports/core/2026-11-30-point-developpeur-deck/storyline.md",
    "docs/formations/session-01-compte-rendu.md",
    "backend/migrations/2026-06-17-create-report.cjs",
    "docs/adr/2026-01-01-choix.md",
]


class FakeGh:
    def __init__(self, tree=TREE, prs=None, files=None, fail_tree=False):
        self.tree, self.prs, self.files, self.fail_tree = tree, prs or [], files or {}, fail_tree
        self.calls: list[list[str]] = []

    def run(self, cmd, timeout, stdin):
        self.calls.append(cmd)
        out, err, code = self._dispatch(cmd)
        return CompletedProcess(args=cmd, returncode=code, stdout=out, stderr=err)

    def _dispatch(self, cmd):
        if cmd[:2] == ["pr", "list"]:
            return json.dumps(self.prs), "", 0
        endpoint = cmd[-1]
        if "/git/trees/" in endpoint:
            if self.fail_tree:
                return "", "gh: Not Found (HTTP 404)", 1
            return json.dumps({"tree": [{"type": "blob", "path": p} for p in self.tree]}), "", 0
        if "/contents/" in endpoint and any("github.raw" in c for c in cmd):
            path = endpoint.split("/contents/", 1)[1]
            if path in self.files:
                return self.files[path], "", 0
            return "", "gh: Not Found (HTTP 404)", 1
        return "", f"unexpected {cmd}", 1


def index(tree=TREE):
    return ri.index_files(REPO, tree)


# --- pure index + matching ----------------------------------------------------------

def test_index_keeps_dated_reports_once_md_first():
    reps = {r.path: r for r in index()}
    assert "docs/reports/core/2026-11-25-suivi-plateforme-10.md" in reps
    assert "docs/reports/core/2026-11-25-suivi-plateforme-10.html" not in reps
    # A dated folder (a deck) counts once, linked as a folder.
    deck = reps["docs/reports/core/2026-11-30-point-developpeur-deck"]
    assert deck.url == f"https://github.com/{REPO}/tree/HEAD/docs/reports/core/2026-11-30-point-developpeur-deck"
    # Not reports: undated, outside a reports folder, README.
    assert not any("formations" in p or "migrations" in p or "adr" in p or p.endswith("README.md") for p in reps)
    assert reps["docs/reports/core/2026-11-24-mise-en-service-site-pilote.md"].url.endswith(
        "/blob/HEAD/docs/reports/core/2026-11-24-mise-en-service-site-pilote.md")


def test_match_by_day_and_title_words():
    reps = index()
    out = ri.match_all([
        {"meetingId": "a", "title": "Point de suivi Plateforme 10", "date": "2026-11-25"},
        {"meetingId": "b", "title": "Stratégie Gestion rendez-vous / Bornes", "date": "2026-11-25"},
        {"meetingId": "c", "title": "Atelier séjours", "date": "2026-11-25"},
        {"meetingId": "d", "title": "Mise en service site pilote", "date": "2026-11-24"},
    ], reps)
    assert out["a"]["match"]["path"].endswith("2026-11-25-suivi-plateforme-10.md") and out["a"]["match"]["sure"]
    assert out["b"]["match"]["path"].endswith("2026-11-25-strategie-rendez-vous-bornes.md")
    # No shared word: no report, but the reports of that day are offered.
    assert out["c"]["match"] is None and len(out["c"]["sameDay"]) == 3
    assert out["d"]["match"]["label"] == "core/2026-11-24-mise-en-service-site-pilote"
    # Report written the day after: accepted only for a clear name match.
    late = ri.match_all([{"meetingId": "e", "title": "Mise en service site pilote", "date": "2026-11-23"},
                         {"meetingId": "f", "title": "Catalogue", "date": "2026-11-24"}], reps)
    assert late["e"]["match"]["path"].endswith("2026-11-24-mise-en-service-site-pilote.md")
    assert late["e"]["sameDay"] == [] and late["f"]["match"] is None


def test_one_report_goes_to_the_best_meeting_of_its_day():
    reps = index()
    out = ri.match_all([
        {"meetingId": "x", "title": "Weekly plateforme", "date": "2026-11-25"},
        {"meetingId": "y", "title": "Point de suivi Plateforme 10", "date": "2026-11-25"},
    ], reps)
    assert out["y"]["match"]["path"].endswith("suivi-plateforme-10.md")
    assert out["x"]["match"] is None
    assert any(r["path"].endswith("suivi-plateforme-10.md") for r in out["x"]["sameDay"])


def test_no_date_no_match():
    out = ri.match_all([{"meetingId": "z", "title": "Mise en service site pilote", "date": None}], index())
    assert out["z"] == {"match": None, "sameDay": []}


def test_date_only_report_matches_through_its_heading():
    reps = index()
    bare = next(r for r in reps if r.path.endswith("2026-10-12.md"))
    assert ri.needs_heading(bare)
    assert ri.match_all([{"meetingId": "h", "title": "Réunion hebdomadaire Plateforme", "date": "2026-10-12"}],
                        reps)["h"]["match"] is None
    ri.set_heading(bare, "---\ntitle: x\n---\n\n# Réunion hebdomadaire Plateforme\n\nCorps.")
    assert bare.heading == "Réunion hebdomadaire Plateforme" and not ri.needs_heading(bare)
    hit = ri.match_all([{"meetingId": "h", "title": "Réunion hebdomadaire Plateforme", "date": "2026-10-12"}], reps)["h"]
    assert hit["match"]["heading"] == "Réunion hebdomadaire Plateforme"


def test_open_pr_report_is_listed_with_its_pr():
    pr = {"number": 42, "url": f"https://github.com/{REPO}/pull/42", "isDraft": True}
    reps = ri.merge(index(), ri.index_files(REPO, ["docs/reports/gap/2026-11-26-point-interop.md", "src/a.ts"], pr))
    hit = ri.match_all([{"meetingId": "p", "title": "Point technique / Interop", "date": "2026-11-26"}], reps)["p"]["match"]
    assert hit["prNumber"] == 42 and hit["prDraft"] and hit["url"].endswith("/pull/42")


# --- watcher wiring -------------------------------------------------------------------

STATUS_OK = GithubStatus(installed=True, logged_in=True, account="me", scopes=["repo"])


def _watcher(monkeypatch, gh: FakeGh, read=(REPO,), write=(), repo_map=None):
    w = Watcher(MockTeamsDriver(), FakeBrain())
    cfg = json.loads(json.dumps(w.cfg))
    g = cfg.setdefault("context", {}).setdefault("github", {})
    g["repos_allowlist"] = list(read)
    g["write"] = {"enabled": False, "repos": "allowlist", "repos_allowlist": list(write), "repo_map": repo_map or {}}
    w.cfg = cfg
    monkeypatch.setattr("config.save", lambda _c: None)
    w.github_writer = pub.GithubWriter(run=gh.run)
    return w


def test_watcher_matches_reads_headings_once_and_caches(monkeypatch):
    gh = FakeGh(files={"docs/reports/core/2026-10-12.md": "# Réunion hebdomadaire Plateforme\n"})
    w = _watcher(monkeypatch, gh)
    meetings = [{"meetingId": "m1", "title": "Mise en service site pilote", "date": "2026-11-24"},
                {"meetingId": "m2", "title": "Réunion hebdomadaire Plateforme", "date": "2026-10-12"}]
    out = w.github_meeting_reports(meetings, STATUS_OK)
    assert out["repos"] == [REPO]
    assert out["results"]["m1"]["match"]["repo"] == REPO
    assert out["results"]["m2"]["match"]["path"].endswith("2026-10-12.md")
    n = len(gh.calls)
    # Second call: index and heading served from cache, no GitHub call.
    again = w.github_meeting_reports(meetings, STATUS_OK)
    assert len(gh.calls) == n and again["results"]["m2"]["match"]["heading"] == "Réunion hebdomadaire Plateforme"
    # Only reads: a tree, a PR list, a raw file.
    assert all(c[:2] == ["pr", "list"] or c[0] == "api" for c in gh.calls)
    assert not any("--method" in c for c in gh.calls)


def test_watcher_repos_order_and_dedup(monkeypatch):
    w = _watcher(monkeypatch, FakeGh(), read=["acme/docs", "acme/plateforme"], write=["Acme/Plateforme"],
                 repo_map={"fil:x": "acme/cr"})
    assert w.report_repos() == ["acme/cr", "Acme/Plateforme", "acme/docs"]


def test_watcher_without_repo_or_login_explains(monkeypatch):
    w = _watcher(monkeypatch, FakeGh(), read=[])
    out = w.github_meeting_reports([{"meetingId": "m", "title": "t", "date": "2026-11-24"}], STATUS_OK)
    assert out["repos"] == [] and "Réglages" in out["reason"]
    w2 = _watcher(monkeypatch, FakeGh())
    off = GithubStatus(installed=True, logged_in=False, account="", scopes=[])
    assert w2.github_meeting_reports([], off)["repos"] == []


def test_watcher_unreadable_repo_gives_no_match_not_an_error(monkeypatch):
    w = _watcher(monkeypatch, FakeGh(fail_tree=True))
    out = w.github_meeting_reports([{"meetingId": "m", "title": "Mise en service site pilote", "date": "2026-11-24"}],
                                   STATUS_OK)
    assert out["results"]["m"] == {"match": None, "sameDay": []}
