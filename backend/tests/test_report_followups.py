"""Les suites d'un compte-rendu (issues de suivi, règles métier en brouillon) : le cerveau
propose, Trame n'écrit que ce que l'utilisateur coche. GitHub est simulé ; dépôts, réunions
et règles sont fictifs."""
from __future__ import annotations

import base64
import json
import threading
import time
from types import SimpleNamespace
from urllib.parse import unquote

import pytest

from github import followups as fu
from github import publish as pub
from test_github_publish import STATUS_OK, WRITE_ON, FakeGh
from test_reports import START, Scripted, setup, transcripts_dir, wait_for  # noqa: F401 (fixture)


class FollowGh(FakeGh):
    """FakeGh plus labels, issue types, issue search/creation and readable docs/domain files per branch."""

    def __init__(self, *, labels=("bug", "documentation", "interop"), types=("Bug", "Task"), domain=None,
                 open_issues=(), **kw):
        super().__init__(**kw)
        self.labels = list(labels)
        self.types = list(types)
        self.open_issues = list(open_issues)  # titles
        # branch -> {path: text}; the default branch is "main".
        self.domain = {"main": dict(domain or {})}
        self.created_issues: list[dict] = []
        self.domain_puts: list[dict] = []
        self.tree = list(self.domain["main"])

    def _api(self, endpoint, method, body):
        path_part = endpoint.split("?", 1)[0]
        if path_part.endswith("/labels"):
            return json.dumps([{"name": l} for l in self.labels]), "", 0
        if path_part.endswith("/issue-types"):
            return (json.dumps([{"name": t, "is_enabled": True} for t in self.types]), "", 0) if self.types \
                else ("", "gh: Not Found (HTTP 404)", 1)
        if path_part == "search/issues":
            q = unquote(endpoint.split("q=", 1)[1].split("&", 1)[0])
            words = set(q.split("in:title", 1)[1].split())
            items = [{"number": 40 + i, "html_url": f"https://github.com/acme/interop/issues/{40 + i}", "title": t}
                     for i, t in enumerate(self.open_issues) if words & set(t.lower().split())]
            return json.dumps({"items": items}), "", 0
        if path_part.endswith("/issues") and method == "POST":
            if body.get("type") and body["type"] not in self.types:
                return "", "HTTP 422: invalid type", 1
            num = 300 + len(self.created_issues)
            self.created_issues.append(body)
            return json.dumps({"html_url": f"https://github.com/acme/interop/issues/{num}", "number": num}), "", 0
        if "/git/trees/" in endpoint:
            ref = endpoint.split("/git/trees/", 1)[1].split("?", 1)[0]
            branch = "main" if ref == "HEAD" else ref.removeprefix("sha-")
            files = self.domain.get(branch, self.domain["main"])
            return json.dumps({"tree": [{"type": "blob", "path": p} for p in files]}), "", 0
        if "/git/ref/heads/" in endpoint:
            branch = endpoint.split("/git/ref/heads/", 1)[1]
            if branch in self.domain or branch in self.refs:
                return json.dumps({"object": {"sha": f"sha-{branch}"}}), "", 0
        if "/contents/docs/domain/" in endpoint:
            path = unquote(path_part.split("/contents/", 1)[1])
            ref = unquote(endpoint.split("ref=", 1)[1]) if "ref=" in endpoint else "main"
            files = self.domain.setdefault(ref, dict(self.domain["main"]))
            if method == "GET":
                if path not in files:
                    return "", "gh: Not Found (HTTP 404)", 1
                return json.dumps({"type": "file", "sha": f"blob-{len(files[path])}",
                                   "content": base64.b64encode(files[path].encode()).decode()}), "", 0
            branch = body["branch"]
            files = self.domain.setdefault(branch, dict(self.domain["main"]))
            if path in files and body.get("sha") != f"blob-{len(files[path])}":
                return "", "HTTP 409: sha mismatch", 1
            files[path] = base64.b64decode(body["content"]).decode()
            self.domain_puts.append({"path": path, "branch": branch, "sha": body.get("sha")})
            return json.dumps({"content": {}}), "", 0
        if endpoint.endswith("/git/refs") and method == "POST":
            out = super()._api(endpoint, method, body)
            self.domain.setdefault(body["ref"].split("refs/heads/", 1)[1], dict(self.domain["main"]))
            return out
        return super()._api(endpoint, method, body)


RULE_B = ("### R-INT-OBX-03 — Un message OBX doit passer les tests avant fusion\n\n"
          "> ⚠️ Brouillon issu de la réunion du 24/11/2026 — à valider\n\nSource : compte-rendu.")
DOMAIN = {"docs/domain/interop-rules.md": "# Règles interop\n\n### R-INT-OBX-01 — A\n\n### R-INT-OBX-02 — B\n"}


# --- parsing ---------------------------------------------------------------------

def test_proposals_are_parsed_and_unsafe_ones_dropped():
    raw = ('ok <issues>```json\n[{"title": "Préparer\\nla démo", "type": "bug", "labels": ["interop", 3]},'
           '{"title": "x"}]\n```</issues>')
    issues = fu.parse_issues(raw)
    assert [(i.title, i.kind, i.labels) for i in issues] == [("Préparer la démo", "bug", ["interop"])]
    assert fu.parse_issues("rien") is None and fu.parse_issues("<issues>pas du json</issues>") == []
    rules = fu.parse_rules("<regles>" + json.dumps([
        {"id": "R-INT-OBX-03", "file": "docs/domain/interop-rules.md", "block": RULE_B, "severity": "p2"},
        {"id": "R-INT-OBX-04", "file": "../secrets.md", "block": RULE_B.replace("03", "04")},
        {"id": "R-INT-OBX-05", "file": "docs/domain/x.md", "block": "R-INT-OBX-05 sans marque"},
        {"id": "pas-un-id", "file": "docs/domain/x.md", "block": "pas-un-id brouillon"},
        {"id": "R-INT-OBX-06", "file": "docs/domain/x.md", "block": "autre id, brouillon"},
    ]) + "</regles>")
    assert [(r.rule_id, r.severity) for r in rules] == [("R-INT-OBX-03", "P2")]
    assert fu.safe_domain_path("docs/domain/../../.github/workflows/x.md") is None
    assert fu.safe_domain_path("/docs/domain/sub/a.md") == "docs/domain/sub/a.md"


def test_merge_keeps_what_was_created():
    a = fu.IssueCandidate("i1", "Faire A", "", status="created", url="u")
    b = fu.IssueCandidate("i2", "Faire B", "")
    new = [fu.IssueCandidate("", "Faire A", ""), fu.IssueCandidate("", "Faire C", "")]
    merged = fu.merge([a, b], new, "i")
    assert [(c.key, c.title, c.status) for c in merged] == [("i1", "Faire A", "created"), ("i2", "Faire C", "proposed")]


# --- GitHub writes ---------------------------------------------------------------

def test_issue_created_with_existing_labels_and_type_only():
    gh = FollowGh()
    w = pub.GithubWriter(run=gh.run)
    c = fu.IssueCandidate("i1", "Préparer la démo interop", "Messages de test.", "task", ["interop", "inventée"])
    fu.create_issue(w, "acme/interop", c, "https://github.com/acme/interop/pull/9")
    assert c.status == "created" and c.number == 300
    sent = gh.created_issues[0]
    assert sent["labels"] == ["interop"] and sent["type"] == "Task"
    assert "pull/9" in sent["body"] and "Messages de test." in sent["body"]


def test_similar_open_issue_stops_creation_until_forced():
    gh = FollowGh(open_issues=["Préparer la démo interop"], types=())
    w = pub.GithubWriter(run=gh.run)
    c = fu.IssueCandidate("i1", "Préparer la démo interop", "")
    fu.create_issue(w, "acme/interop", c, "ref")
    assert c.status == "duplicate" and c.duplicate["number"] == 40 and not gh.created_issues
    fu.create_issue(w, "acme/interop", c, "ref", force=True)
    assert c.status == "created" and "type" not in gh.created_issues[0]


def test_kb_lists_ids_and_detects_convention():
    gh = FollowGh(domain=DOMAIN)
    kb = fu.load_kb(pub.GithubWriter(run=gh.run), "acme/interop")
    assert kb.convention == "B" and set(kb.ids) == {"R-INT-OBX-01", "R-INT-OBX-02"}
    block = kb.prompt_block()
    assert "docs/domain/interop-rules.md" in block and "R-INT-OBX-02" in block and "convention B" in block


def test_rules_appended_on_report_branch_never_reusing_an_id():
    gh = FollowGh(domain=DOMAIN, refs={"trame/compte-rendu/x"})
    w = pub.GithubWriter(run=gh.run)
    kb = fu.load_kb(w, "acme/interop", None)
    ok = fu.RuleCandidate("r1", "R-INT-OBX-03", "Tests", "docs/domain/interop-rules.md", RULE_B)
    taken = fu.RuleCandidate("r2", "R-INT-OBX-02", "Pris", "docs/domain/interop-rules.md", RULE_B.replace("03", "02"))
    new = fu.RuleCandidate("r3", "R-ADM-01", "Neuve", "docs/domain/admission-rules.md",
                           "### R-ADM-01 — X\n\n> ⚠️ Brouillon", header="# Règles admission")
    with pytest.raises(pub.PublishError):
        fu.write_rules(w, "acme/interop", "main", [ok], kb, "Point")
    fu.write_rules(w, "acme/interop", "trame/compte-rendu/x", [ok, taken, new], kb, "Point")
    assert (ok.status, taken.status, new.status) == ("written", "error", "written") and new.new_file
    files = gh.domain["trame/compte-rendu/x"]
    assert files["docs/domain/interop-rules.md"].startswith(DOMAIN["docs/domain/interop-rules.md"].rstrip())
    assert files["docs/domain/interop-rules.md"].rstrip().endswith("Source : compte-rendu.")
    assert files["docs/domain/admission-rules.md"].startswith("# Règles admission\n\n### R-ADM-01")
    assert gh.domain["main"] == DOMAIN  # the default branch is never written
    assert all(p["branch"] == "trame/compte-rendu/x" for p in gh.domain_puts)


# --- the whole workshop, through the API ----------------------------------------

def test_workshop_report_then_issues_then_rules(make_client, fresh_home, transcripts_dir, monkeypatch):
    issues = json.dumps([{"title": "Préparer la démo interop", "type": "task", "labels": ["interop"], "body": "B"},
                         {"title": "Relire le mapping OBX", "type": "bug", "labels": []}])
    rules = json.dumps([{"id": "R-INT-OBX-03", "title": "Tests", "file": "docs/domain/interop-rules.md", "block": RULE_B}])
    brain = Scripted([
        "<compte-rendu>\n# CR\n\n## Décisions\n- Démo jeudi\n</compte-rendu>",
        "Deux suites.\n<issues>" + issues + "</issues>",
        "Une règle.\n<regles>" + rules + "</regles>",
    ])
    auth = SimpleNamespace(status=lambda: STATUS_OK, cancel=lambda: None)
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain, github_auth=auth)
    gh = FollowGh(domain=DOMAIN)
    watcher.github_writer = pub.GithubWriter(run=gh.run)
    watcher.cfg["context"]["github"]["write"] = {**WRITE_ON, "repos_allowlist": ["acme/interop"]}
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    r = wait_for(client, rid, ("done", "error"))
    assert r["status"] == "done" and r["phase"] == "report"

    url = f"/api/reports/{rid}"
    assert client.post(f"{url}/followups", json={"kind": "issues", "repo": "acme/autre"}).status_code == 403
    assert client.post(f"{url}/followups", json={"kind": "issues", "repo": "acme/interop"}).status_code == 200
    r = wait_for(client, rid, ("done", "error"))
    assert r["phase"] == "issues" and [i["title"] for i in r["issues"]] == ["Préparer la démo interop", "Relire le mapping OBX"]
    assert "Étape en cours : issues" in brain.prompts[1] and "interop, documentation" not in brain.prompts[0]
    assert "Étiquettes existantes" in brain.prompts[1] and "[Trame] Étape suivante" in brain.prompts[1]
    assert not gh.created_issues  # proposing creates nothing
    assert client.post(f"{url}/issues", json={"repo": "acme/interop", "keys": []}).status_code == 422
    r = client.post(f"{url}/issues", json={"repo": "acme/interop", "keys": ["i1"]}).json()["report"]
    assert [i["status"] for i in r["issues"]] == ["created", "proposed"] and len(gh.created_issues) == 1
    assert r["turns"][-1]["role"] == "trame" and "#300" in r["turns"][-1]["text"]

    assert client.post(f"{url}/followups", json={"kind": "rules", "repo": "acme/interop"}).status_code == 200
    r = wait_for(client, rid, ("done", "error"))
    assert r["phase"] == "rules" and r["rules"][0]["ruleId"] == "R-INT-OBX-03"
    assert "R-INT-OBX-02" in brain.prompts[2] and "#300" in brain.prompts[2]
    assert not gh.created_prs
    r = client.post(f"{url}/rules", json={"repo": "acme/interop", "keys": ["r1"]}).json()["report"]
    # The report was published first, then the rule appended on its branch.
    assert r["published"] and r["rules"][0]["status"] == "written"
    branch = r["published"]["branch"]
    assert "R-INT-OBX-03" in gh.domain[branch]["docs/domain/interop-rules.md"]
    assert "R-INT-OBX-03" not in gh.domain["main"]["docs/domain/interop-rules.md"]


def test_rules_step_refused_without_knowledge_base(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# CR\n</compte-rendu>"])
    auth = SimpleNamespace(status=lambda: STATUS_OK, cancel=lambda: None)
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain, github_auth=auth)
    watcher.github_writer = pub.GithubWriter(run=FollowGh().run)
    watcher.cfg["context"]["github"]["write"] = {**WRITE_ON, "repos_allowlist": ["acme/interop"]}
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    wait_for(client, rid, ("done", "error"))
    res = client.post(f"/api/reports/{rid}/followups", json={"kind": "rules", "repo": "acme/interop"})
    assert res.status_code == 409 and "docs/domain" in res.json()["error"]
    assert len(brain.prompts) == 1
