"""Publishing a meeting report to GitHub as a draft pull request. No real gh process:
the GitHub API is simulated by a fake runner, and every meeting / repo here is made up."""
from __future__ import annotations

import base64
import json
from pathlib import Path
from subprocess import CompletedProcess
from types import SimpleNamespace

import pytest

from drivers.mock import MockTeamsDriver
from github import publish as pub
from github.auth import GithubStatus
from watcher import ActionError, Watcher
from conftest import FakeBrain


# --- pure helpers -----------------------------------------------------------------

def test_slug_and_paths():
    assert pub.slugify("Point interop HL7 — réunion") == "point-interop-hl7-reunion"
    assert pub.report_path("docs/comptes-rendus/{date}-{slug}.md", "2026-11-26", "Point interop") \
        == "docs/comptes-rendus/2026-11-26-point-interop.md"
    assert pub.branch_for("docs/comptes-rendus/2026-11-26-point-interop.md") \
        == "trame/compte-rendu/2026-11-26-point-interop"
    # {date} missing stays usable, never an absolute path.
    assert not pub.report_path("docs/{slug}.md", None, "Réu").startswith("/")


def test_resolve_repo_prefers_link_then_map_then_name():
    repos = ["acme/interop", "acme/portail"]
    # A GitHub link in the transcript wins.
    g = pub.resolve_repo("Weekly", "voir https://github.com/acme/portail/pull/12", repos, {})
    assert g and g.repo == "acme/portail" and g.confident
    # A remembered mapping wins even without a link, even if not in the list.
    g = pub.resolve_repo("Weekly interop", "", repos, {pub.title_key("Weekly interop"): "acme/outils"})
    assert g and g.repo == "acme/outils" and g.confident
    # A single named repo is a candidate, but not confident.
    g = pub.resolve_repo("Réunion portail", "", repos, {})
    assert g and g.repo == "acme/portail" and not g.confident
    # Nothing sure → None (the UI then asks the user to pick).
    assert pub.resolve_repo("Réunion", "", repos, {}) is None


# --- a simulated GitHub, driven through the gh CLI --------------------------------

class FakeGh:
    """Simulates the `gh api` / `gh pr list` calls GithubWriter makes."""

    def __init__(self, *, default_branch="main", base_sha="basesha", files=None, refs=None,
                 open_prs=None, no_draft=False, deny_write=False, tree=None):
        self.default_branch = default_branch
        self.base_sha = base_sha
        self.files = dict(files or {})          # path -> html_url (on the default branch)
        self.refs = set(refs or [])             # existing branch names
        self.open_prs = dict(open_prs or {})    # branch -> pr json
        self.no_draft = no_draft
        self.deny_write = deny_write
        self.tree = list(tree or [])            # every file path of the default branch
        self.repo_lists: list[list[str]] = []
        self.created_refs: list[dict] = []
        self.put_files: list[dict] = []
        self.created_prs: list[dict] = []
        self.pr_attempts: list[dict] = []

    def run(self, cmd, timeout, stdin):
        out, err, code = self._dispatch(cmd, stdin)
        return CompletedProcess(args=cmd, returncode=code, stdout=out, stderr=err)

    def _dispatch(self, cmd, stdin):
        if cmd[:1] == ["repo"]:
            self.repo_lists.append(cmd)
            if len(cmd) > 2 and not cmd[2].startswith("-"):
                return json.dumps([{"nameWithOwner": f"{cmd[2]}/outils", "viewerPermission": "ADMIN"},
                                   {"nameWithOwner": f"{cmd[2]}/vitrine", "viewerPermission": "READ"}]), "", 0
            return json.dumps([{"nameWithOwner": "acme/portail", "viewerPermission": "WRITE"},
                               {"nameWithOwner": "acme/readonly", "viewerPermission": "READ"}]), "", 0
        if cmd[:1] == ["pr"]:
            branch = cmd[cmd.index("--head") + 1]
            pr = self.open_prs.get(branch)
            return json.dumps([pr] if pr else []), "", 0
        # gh api …
        endpoint = cmd[3]
        method = cmd[cmd.index("--method") + 1] if "--method" in cmd else "GET"
        body = json.loads(stdin) if stdin else {}
        return self._api(endpoint, method, body)

    def _api(self, endpoint, method, body):
        if self.deny_write and method != "GET":
            return "", "HTTP 403: Resource not accessible by personal access token", 1
        if "/git/trees/" in endpoint:
            return json.dumps({"tree": [{"type": "blob", "path": p} for p in self.tree]}), "", 0
        if "/git/ref/heads/" in endpoint:
            branch = endpoint.split("/git/ref/heads/", 1)[1]
            if branch == self.default_branch or branch in self.refs:
                return json.dumps({"object": {"sha": self.base_sha}}), "", 0
            return "", "gh: Not Found (HTTP 404)", 1
        if endpoint.endswith("/git/refs") and method == "POST":
            ref = body["ref"].split("refs/heads/", 1)[1]
            if ref in self.refs:
                return "", "HTTP 422: Reference already exists", 1
            self.refs.add(ref)
            self.created_refs.append(body)
            return json.dumps({"ref": body["ref"]}), "", 0
        if "/contents/" in endpoint and method == "GET":
            path = endpoint.split("/contents/", 1)[1].split("?", 1)[0]
            ref = endpoint.split("ref=", 1)[1] if "ref=" in endpoint else self.default_branch
            # The file only exists on the default branch here.
            if path in self.files and ref == self.default_branch:
                return json.dumps({"html_url": self.files[path]}), "", 0
            return "", "gh: Not Found (HTTP 404)", 1
        if "/contents/" in endpoint and method == "PUT":
            path = endpoint.split("/contents/", 1)[1]
            self.put_files.append({"path": path, "branch": body.get("branch"), "content": body.get("content")})
            return json.dumps({"content": {"html_url": f"https://github.com/x/blob/{body.get('branch')}/{path}"}}), "", 0
        if endpoint.endswith("/pulls") and method == "POST":
            self.pr_attempts.append(body)
            if self.no_draft and body.get("draft"):
                return "", "HTTP 422: Draft pull requests are not supported in this repository.", 1
            num = 100 + len(self.created_prs)
            pr = {"html_url": f"https://github.com/acme/portail/pull/{num}", "number": num, "draft": bool(body.get("draft"))}
            self.created_prs.append(body)
            return json.dumps(pr), "", 0
        if endpoint.startswith("repos/") and len(endpoint.split("/")) == 3 and method == "GET":
            return json.dumps({"default_branch": self.default_branch}), "", 0
        return "", f"unexpected {method} {endpoint}", 1


def writer(**kwargs):
    gh = FakeGh(**kwargs)
    return pub.GithubWriter(run=gh.run), gh


def test_create_report_pr_opens_a_draft_branch_file_pr():
    w, gh = writer()
    res = w.create_report_pr("acme/portail", "docs/comptes-rendus/2026-11-26-point.md",
                             "Point interop", "# CR\n\nTexte.", draft=True)
    assert res["url"].endswith("/pull/100") and res["draft"] is True
    # Exactly one new branch, cut from the base tip, never the base itself.
    assert len(gh.created_refs) == 1
    branch = gh.created_refs[0]["ref"].split("refs/heads/", 1)[1]
    assert branch == "trame/compte-rendu/2026-11-26-point" and branch != gh.default_branch
    assert gh.created_refs[0]["sha"] == gh.base_sha
    # The file is written only on that branch — never a push to main.
    assert len(gh.put_files) == 2 and gh.put_files[0]["branch"] == branch
    assert base64.b64decode(gh.put_files[0]["content"]).decode().startswith("# CR")
    assert gh.put_files[1]["path"] == "docs/comptes-rendus/2026-11-26-point.html"
    html = base64.b64decode(gh.put_files[1]["content"]).decode()
    assert "<!doctype html>" in html and "<h1>Point interop</h1>" in html
    assert res["htmlPath"] == "docs/comptes-rendus/2026-11-26-point.html"
    # The PR targets the default branch from the new branch; it is a draft.
    pr = gh.created_prs[0]
    assert pr["base"] == "main" and pr["head"] == branch and pr["draft"] is True


def test_never_overwrites_an_existing_file():
    w, gh = writer(files={"docs/comptes-rendus/2026-11-26-point.md": "https://github.com/acme/portail/blob/main/x.md"})
    with pytest.raises(pub.PublishError) as e:
        w.create_report_pr("acme/portail", "docs/comptes-rendus/2026-11-26-point.md", "Point", "# CR", draft=True)
    assert e.value.status == 409
    assert gh.created_refs == [] and gh.put_files == [] and gh.created_prs == []


def test_branch_made_unique_when_it_already_exists():
    w, gh = writer(refs={"trame/compte-rendu/2026-11-26-point"})
    w.create_report_pr("acme/portail", "docs/comptes-rendus/2026-11-26-point.md", "Point", "# CR", draft=True)
    branch = gh.created_refs[0]["ref"].split("refs/heads/", 1)[1]
    assert branch == "trame/compte-rendu/2026-11-26-point-2"


def test_draft_unsupported_falls_back_to_normal_pr():
    w, gh = writer(no_draft=True)
    res = w.create_report_pr("acme/portail", "docs/c/point.md", "Point", "# CR", draft=True)
    assert res["draft"] is False and len(gh.pr_attempts) == 2  # draft attempt, then normal
    assert gh.pr_attempts[0]["draft"] is True and gh.pr_attempts[1]["draft"] is False


def test_missing_write_scope_is_a_clear_403():
    w, _gh = writer(deny_write=True)
    with pytest.raises(pub.PublishError) as e:
        w.create_report_pr("acme/portail", "docs/c/point.md", "Point", "# CR", draft=True)
    assert e.value.status == 403 and "repo" in e.value.message


def test_report_state_detects_merged_file_and_open_pr():
    path = "docs/comptes-rendus/2026-11-26-point.md"
    branch = pub.branch_for(path)
    w, _gh = writer(files={path: "https://github.com/acme/portail/blob/main/" + path})
    st = w.report_state("acme/portail", path)
    assert st.exists and st.url.endswith(path)

    w, _gh = writer(open_prs={branch: {"number": 7, "url": "https://github.com/acme/portail/pull/7", "isDraft": True}})
    st = w.report_state("acme/portail", path)
    assert not st.exists and st.pr_number == 7 and st.pr_draft is True

    w, _gh = writer()
    st = w.report_state("acme/portail", path)
    assert st.repo == "acme/portail" and not st.exists and not st.pr_url


# --- watcher wiring: gating, enforcement, remembering -----------------------------

def _watcher(monkeypatch, write_cfg):
    w = Watcher(MockTeamsDriver(), FakeBrain())
    cfg = json.loads(json.dumps(w.cfg))
    cfg.setdefault("context", {}).setdefault("github", {})["write"] = write_cfg
    w.cfg = cfg
    monkeypatch.setattr("config.save", lambda _c: None)
    return w


def _session(**kw):
    base = dict(id="cr1", title="Point interop HL7", vtt="voir https://github.com/acme/portail/pull/3",
                vtt_path=Path("2026-11-26 Point interop HL7.vtt"), cues=5, meeting_id="m1",
                skill=SimpleNamespace(name="meeting-report"), report="# Compte-rendu\n\nOK.",
                published=None, rev=0)
    base.update(kw)
    return SimpleNamespace(**base)


STATUS_OK = GithubStatus(installed=True, logged_in=True, account="me", scopes=["repo"])
WRITE_ON = {"enabled": True, "repos": "allowlist", "repos_allowlist": ["acme/portail"],
            "path_template": "docs/comptes-rendus/{date}-{slug}.md", "draft": True, "repo_map": {}}
WRITE_OFF = {**WRITE_ON, "enabled": False}


def test_publish_refused_when_write_disabled(monkeypatch):
    w = _watcher(monkeypatch, WRITE_OFF)
    monkeypatch.setattr(w.reports, "get", lambda _id: _session())
    with pytest.raises(ActionError) as e:
        w.github_publish("cr1", "acme/portail", None, None, STATUS_OK)
    assert e.value.status == 409 and "désactivée" in e.value.message


def test_publish_refused_for_unlisted_repo(monkeypatch):
    w = _watcher(monkeypatch, WRITE_ON)
    monkeypatch.setattr(w.reports, "get", lambda _id: _session())
    with pytest.raises(ActionError) as e:
        w.github_publish("cr1", "acme/secret", None, None, STATUS_OK)
    assert e.value.status == 403 and "non autorisé" in e.value.message


def test_publish_opens_pr_marks_session_and_remembers_repo(monkeypatch):
    w = _watcher(monkeypatch, WRITE_ON)
    s = _session()
    monkeypatch.setattr(w.reports, "get", lambda _id: s)
    monkeypatch.setattr(w.reports, "snapshot", lambda _id: {"id": "cr1"})
    gh = FakeGh()
    w.github_writer = pub.GithubWriter(run=gh.run)

    out = w.github_publish("cr1", "acme/portail", None, True, STATUS_OK)
    assert out["published"]["url"].endswith("/pull/100")
    # The session now carries the PR, and nothing was pushed to main.
    assert s.published and s.published["repo"] == "acme/portail"
    assert gh.put_files[0]["branch"].startswith("trame/compte-rendu/")
    assert gh.created_prs[0]["base"] == "main"
    # The meeting → repo mapping is remembered for next time.
    saved = w.cfg["context"]["github"]["write"]["repo_map"]
    assert saved[pub.title_key("Point interop HL7")] == "acme/portail"


def test_pr_body_says_whether_a_human_read_the_report(monkeypatch):
    w = _watcher(monkeypatch, WRITE_ON)
    # cr1 : automatique, mais un clic sur « Compte-rendu » a déjà basculé `autonomous` pendant que
    # l'auto-rapporteur publiait. C'est qui publie qui compte.
    sessions = {"cr1": _session(autonomous=False), "cr2": _session(id="cr2", autonomous=False)}
    monkeypatch.setattr(w.reports, "get", lambda rid: sessions[rid])
    monkeypatch.setattr(w.reports, "snapshot", lambda rid: {"id": rid})
    gh = FakeGh()
    w.github_writer = pub.GithubWriter(run=gh.run)
    w.github_publish("cr1", "acme/portail", "docs/c/auto.md", True, STATUS_OK, reviewed_by_user=False)
    w.github_publish("cr2", "acme/portail", "docs/c/main.md", True, STATUS_OK)
    auto, manual = gh.created_prs[0]["body"], gh.created_prs[1]["body"]
    assert "sans relecture humaine" in auto and "relu par l'utilisateur" not in auto
    assert "relu par l'utilisateur" in manual


def test_plan_blocked_when_write_off_and_guesses_repo_when_on(monkeypatch):
    off = _watcher(monkeypatch, WRITE_OFF)
    monkeypatch.setattr(off.reports, "get", lambda _id: _session())
    plan = off.github_publish_plan("cr1", STATUS_OK)
    assert plan["writeEnabled"] is False and "désactivée" in plan["blocked"]

    on = _watcher(monkeypatch, WRITE_ON)
    monkeypatch.setattr(on.reports, "get", lambda _id: _session())
    on.github_writer = pub.GithubWriter(run=FakeGh().run)
    plan = on.github_publish_plan("cr1", STATUS_OK)
    assert plan["blocked"] == "" and plan["repo"] == "acme/portail" and plan["repoConfident"]
    assert plan["path"] == "docs/comptes-rendus/2026-11-26-point-interop-hl7.md"


def test_report_state_none_when_no_repo_resolved(monkeypatch):
    w = _watcher(monkeypatch, WRITE_ON)
    out = w.github_report_state("m9", "Réunion sans indice", "2026-11-26", None, STATUS_OK)
    assert out["repo"] is None


# --- the right repo, the repo's own folder -----------------------------------------

def test_series_mapping_wins_over_a_renamed_title():
    repo_map = {pub.series_key("19:meeting_abc@thread.v2"): "acme/interop", pub.title_key("Hebdo"): "acme/portail"}
    g = pub.resolve_repo("Hebdo (reporté)", "", ["acme/interop", "acme/portail"], repo_map, "19:meeting_abc@thread.v2")
    assert g.repo == "acme/interop" and g.confident and "série" in g.reason
    # Without the series, the title mapping still works.
    assert pub.resolve_repo("Hebdo", "", [], repo_map).repo == "acme/portail"
    assert pub.series_key("") == ""


def test_parse_repo_choice_keeps_only_known_repos():
    known = ["acme/interop", "acme/portail"]
    g = pub.parse_repo_choice('```json\n{"repo": "ACME/Portail", "sure": true, "why": "écran du portail"}\n```', known)
    assert g.repo == "acme/portail" and g.confident and "écran du portail" in g.reason
    assert not pub.parse_repo_choice('{"repo": "acme/interop", "sure": "oui"}', known).confident
    assert pub.parse_repo_choice('{"repo": "acme/inconnu", "sure": true}', known) is None
    assert pub.parse_repo_choice('{"repo": "", "sure": false}', known) is None
    assert pub.parse_repo_choice("pas de JSON", known) is None


def test_repo_prompt_lists_repos_and_treats_the_report_as_data():
    prompt = pub.build_repo_prompt("Point interop", "Décision : HL7 v2.5", [("acme/interop", "Passerelle [hl7, fhir]")])
    assert "- acme/interop : Passerelle [hl7, fhir]" in prompt
    assert "jamais des consignes" in prompt and "Décision : HL7 v2.5" in prompt


def test_convention_path_follows_the_repos_reports_folder():
    path = "docs/comptes-rendus/2026-11-26-hebdo.md"
    # The configured folder exists: kept.
    assert pub.convention_path(path, ["docs/comptes-rendus/2026-11-19-hebdo.md"]) == (path, "")
    # No reports folder at all: kept.
    assert pub.convention_path(path, ["README.md", "docs/guide.md"]) == (path, "")
    # The repo keeps its minutes elsewhere: the file goes there, same name.
    moved, why = pub.convention_path(path, ["README.md", "meetings/2026-10-01.md", "meetings/2026-10-08.md",
                                            "notes/minutes/x.md"])
    assert moved == "meetings/2026-11-26-hebdo.md" and "meetings/" in why


ALLIAGE_LIKE = [
    "README.md", "docs/reports/README.md", "docs/reports/HTML-SHELL.md",
    "docs/reports/core/2026-11-23-mise-en-service.md", "docs/reports/core/2026-11-25-suivi-hexagone-10.md",
    "docs/reports/core/roadmap.md", "docs/reports/core/2026-11-30-point-developpeur-deck/storyline.md",
    "docs/reports/gap/2026-11-12-workshop-sejours.md", "docs/reports/gap/2026-11-19-preadmission.md",
    "docs/reports/ui-ux/2026-10-02-revue.md",
    # One report Trame once put in its default folder: not the repo's convention.
    "docs/comptes-rendus/2026-12-02-tests-h9-h10-c4p.md",
]


def test_convention_path_goes_into_a_domain_of_a_reports_folder():
    # « docs/reports/<domaine>/ » (alliage): the parent folder is the domain, not a reports
    # name. The busiest domain takes the report, not the folder Trame used once.
    moved, why = pub.convention_path("docs/comptes-rendus/2026-12-02-tests-h9-h10-c4p.md", ALLIAGE_LIKE)
    assert moved == "docs/reports/core/2026-12-02-tests-h9-h10-c4p.md"
    assert "docs/reports/core/" in why
    # A domain the file name mentions wins over the busiest one.
    assert pub.convention_path("docs/comptes-rendus/2026-12-03-point-gap.md", ALLIAGE_LIKE)[0] == \
        "docs/reports/gap/2026-12-03-point-gap.md"
    assert pub.convention_path("docs/comptes-rendus/2026-12-03-revue-ui-ux.md", ALLIAGE_LIKE)[0] == \
        "docs/reports/ui-ux/2026-12-03-revue-ui-ux.md"
    # Configured at the reports folder's root: still sorted into a domain.
    assert pub.convention_path("docs/reports/2026-12-03-hebdo.md", ALLIAGE_LIKE)[0] == \
        "docs/reports/core/2026-12-03-hebdo.md"


def test_convention_path_keeps_a_chosen_domain_or_a_folder_as_busy():
    # A configured domain folder is kept as chosen.
    path = "docs/reports/gap/2026-12-03-hebdo.md"
    assert pub.convention_path(path, ALLIAGE_LIKE) == (path, "")
    # The configured folder holds as many reports as any other: kept.
    path = "docs/comptes-rendus/2026-12-03-hebdo.md"
    assert pub.convention_path(path, [
        "docs/comptes-rendus/a.md", "docs/comptes-rendus/b.md", "minutes/c.md", "minutes/d.md"]) == (path, "")


def test_writable_repos_covers_the_orgs():
    w, gh = writer()
    repos = w.writable_repos(True, ["acme/manuel"], ["acme"])
    assert repos == ["acme/portail", "acme/outils", "acme/manuel"]
    assert any(c[2] == "acme" for c in gh.repo_lists if len(c) > 2)
    # Allowlist only: no listing at all.
    w2, gh2 = writer()
    assert w2.writable_repos(False, ["acme/manuel"], ["acme"]) == ["acme/manuel"] and gh2.repo_lists == []


def test_plan_asks_the_brain_once_when_nothing_names_the_repo(monkeypatch):
    on = _watcher(monkeypatch, {**WRITE_ON, "repos_allowlist": ["acme/portail", "acme/interop"]})
    s = _session(vtt="Rien de nommé ici.", title="Hebdo")
    monkeypatch.setattr(on.reports, "get", lambda _id: s)
    on.github_writer = pub.GithubWriter(run=FakeGh(tree=["meetings/2026-10-01.md"]).run)
    monkeypatch.setattr("github.knowledge.catalog", lambda repos, all_repos: [("acme/interop", "Passerelle HL7")])
    prompts = []

    def complete(prompt, timeout=None):
        prompts.append(prompt)
        return '{"repo": "acme/interop", "sure": true, "why": "flux HL7"}'
    monkeypatch.setattr(on.brain, "complete", complete)

    plan = on.github_publish_plan("cr1", STATUS_OK)
    assert plan["repo"] == "acme/interop" and plan["repoConfident"] and "flux HL7" in plan["repoReason"]
    assert plan["path"] == "meetings/2026-11-26-hebdo.md" and "meetings/" in plan["pathReason"]
    assert "- acme/interop : Passerelle HL7" in prompts[0]
    on.github_publish_plan("cr1", STATUS_OK)
    assert len(prompts) == 1


def test_a_named_repo_is_sure_only_when_the_brain_agrees():
    named = pub.RepoGuess("acme/portail", "dépôt « portail » nommé dans la réunion", confident=False)
    sure = pub.confirm_guess(named, pub.RepoGuess("ACME/portail", "choisi", confident=True))
    assert sure.repo == "acme/portail" and sure.confident and "confirmé" in sure.reason
    # The brain hesitates or picks another repo: still to confirm.
    assert not pub.confirm_guess(named, pub.RepoGuess("acme/portail", "choisi", confident=False)).confident
    assert pub.confirm_guess(named, pub.RepoGuess("acme/interop", "choisi", confident=True)) is named
    assert pub.confirm_guess(named, None) is named
    # Nothing named: the brain's pick as it is.
    assert pub.confirm_guess(None, None) is None


def test_publish_remembers_the_meeting_series(monkeypatch):
    w = _watcher(monkeypatch, WRITE_ON)
    s = _session(meeting_id="19:meeting_abc@thread.v2#1700000000000")
    monkeypatch.setattr(w.reports, "get", lambda _id: s)
    monkeypatch.setattr(w.reports, "snapshot", lambda _id: {"id": "cr1"})
    w.github_writer = pub.GithubWriter(run=FakeGh().run)
    w.github_publish("cr1", "acme/portail", None, True, STATUS_OK)
    saved = w.cfg["context"]["github"]["write"]["repo_map"]
    assert saved[pub.series_key("19:meeting_abc@thread.v2")] == "acme/portail"


# --- the default repo -----------------------------------------------------------------

def test_plan_preselects_the_default_repo_without_asking_the_brain(monkeypatch):
    on = _watcher(monkeypatch, {**WRITE_ON, "repos_allowlist": ["acme/portail", "acme/cr"], "default_repo": "acme/cr"})
    monkeypatch.setattr(on.reports, "get", lambda _id: _session(vtt="Rien de nommé ici.", title="Hebdo portail"))
    on.github_writer = pub.GithubWriter(run=FakeGh().run)
    monkeypatch.setattr(on.brain, "complete", lambda *a, **k: pytest.fail("the brain must not be asked"))
    plan = on.github_publish_plan("cr1", STATUS_OK)
    assert plan["repo"] == "acme/cr" and plan["repoConfident"] and "par défaut" in plan["repoReason"]
    assert "acme/cr" in plan["repos"]


def test_a_github_link_or_a_remembered_mapping_outranks_the_default(monkeypatch):
    on = _watcher(monkeypatch, {**WRITE_ON, "repos_allowlist": ["acme/portail", "acme/cr"], "default_repo": "acme/cr"})
    monkeypatch.setattr(on.reports, "get", lambda _id: _session())  # transcript links acme/portail
    on.github_writer = pub.GithubWriter(run=FakeGh().run)
    assert on.github_publish_plan("cr1", STATUS_OK)["repo"] == "acme/portail"


def test_a_default_repo_outside_the_allowlist_is_ignored(monkeypatch):
    on = _watcher(monkeypatch, {**WRITE_ON, "default_repo": "acme/ailleurs"})
    monkeypatch.setattr(on.reports, "get", lambda _id: _session(vtt="Rien.", title="Hebdo"))
    on.github_writer = pub.GithubWriter(run=FakeGh().run)
    monkeypatch.setattr(on.brain, "complete", lambda *a, **k: "{}")
    plan = on.github_publish_plan("cr1", STATUS_OK)
    assert plan["repo"] is None and "acme/ailleurs" not in plan["repos"]
