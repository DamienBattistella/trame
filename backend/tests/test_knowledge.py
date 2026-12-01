from __future__ import annotations
import base64
import json

import pytest

from conftest import FakeBrain
from models import IncomingMessage, Surface
from github import context as gh
from github import knowledge as kn

DOC = "# Réinitialiser un mot de passe\n\nIntro.\n\n## Où\n\nMenu **Sécurité**.\n"
CATALOG = [{"nameWithOwner": "acme/serveur", "description": "Serveur du produit"},
           {"nameWithOwner": "acme/portail", "description": None}]


class RepoGh:
    """Stub of the read-only gh calls: account, repo list, code search, git tree, contents."""

    def __init__(self, search=None, files=None, tree=None, shared=None):
        self.shared = shared or []
        self.search = search or {}
        self.files = files or {}
        self.tree = tree or {}
        self.calls: list[list[str]] = []

    def __call__(self, args, timeout=20):
        self.calls.append(list(args))
        if args[:2] == ["api", "user"]:
            return "me"
        if args[:2] == ["api", "user/orgs"]:
            return "acme"
        if args[:2] == ["api", "user/repos?affiliation=collaborator&per_page=100"]:
            return json.dumps(self.shared)
        if args[:2] == ["repo", "list"]:
            return json.dumps(CATALOG if args[2] == "acme" else [])
        if args[:2] == ["search", "code"]:
            hits = self.search.get(args[-1], [])
            return json.dumps([{"path": p, "repository": {"nameWithOwner": r}} for r, p in hits])
        if args[0] == "api" and "/git/trees/" in args[1]:
            repo = args[1].split("/git/", 1)[0].removeprefix("repos/")
            return json.dumps({"tree": [{"type": "blob", "path": p} for p in self.tree.get(repo, [])]})
        if args[0] == "api" and "/contents/" in args[1]:
            body = self.files.get(args[1].split("/contents/", 1)[1])
            if body is None:
                return ""
            return json.dumps({"encoding": "base64", "content": base64.b64encode(body.encode()).decode()})
        return ""

    def kinds(self):
        return [c[:2] if c[0] != "api" else ["api", c[1].split("?")[0]] for c in self.calls]


@pytest.fixture(autouse=True)
def _fresh_caches(monkeypatch):
    monkeypatch.setattr(kn, "_catalog_cache", {})
    monkeypatch.setattr(kn, "_tree_cache", {})
    monkeypatch.setattr(kn, "_file_cache", {})
    monkeypatch.setattr(kn, "_date_cache", {})


def brain(plan: dict, files=None, prompts=None):
    def complete(prompt, timeout):
        if prompts is not None:
            prompts.append(prompt)
        if "Fichiers :" in prompt:
            return "Voici :\n```json\n" + json.dumps({"files": files if files is not None else [1]}) + "\n```"
        return json.dumps(plan)
    return complete


def test_parse_plan_keeps_known_repos_and_dedups_queries():
    plan = kn.parse_plan('```json {"repos": ["ACME/Portail", "evil/x"], "queries": ["Mot de passe", "mot de passe", " a  b "]}```',
                         ["acme/portail"])
    assert plan.repos == ["acme/portail"] and plan.queries == ["Mot de passe", "a b"]
    assert kn.parse_plan("pas du json") == kn.Plan()


def test_docs_outrank_code_tests_and_changelog():
    assert kn.rank_path("docs_fr/guides/reset.md") > kn.rank_path("src/reset.ts")
    assert kn.rank_path("src/reset.ts") > kn.rank_path("tests/reset.test.ts")
    assert kn.rank_path("CHANGELOG.md") < kn.rank_path("src/reset.ts")


def test_gather_lists_docs_of_the_chosen_repo_and_reads_the_pick(monkeypatch):
    stub = RepoGh(search={"mot de passe": [("acme/serveur", "src/reset.ts")]},
                  tree={"acme/serveur": ["docs/guides/reset.fr.md", "CHANGELOG.md", "src/a.ts"]},
                  files={"docs/guides/reset.fr.md": DOC, "src/reset.ts": "export function reset() {}"})
    monkeypatch.setattr(gh, "_gh", stub)
    prompts: list[str] = []
    out = kn.gather(brain({"repos": ["acme/serveur"], "queries": ["mot de passe"]}, [2, 1], prompts),
                    "Comment on réinitialise ?", "", [], True)
    assert out.split("\n")[0] == "=== acme/serveur — docs/guides/reset.fr.md ==="
    assert "Sécurité" in out and "reset()" in out
    assert "- acme/serveur : Serveur du produit" in prompts[0] and "- acme/portail\n" in prompts[0]
    # Code hits first, then the repo's docs; changelog and code files are not listed as docs.
    assert "1. acme/serveur — src/reset.ts\n2. acme/serveur — docs/guides/reset.fr.md" in prompts[1]
    assert "CHANGELOG" not in prompts[1] and "src/a.ts" not in prompts[1]
    search = next(c for c in stub.calls if c[:2] == ["search", "code"])
    assert search[2:4] == ["--repo", "acme/serveur"]
    # Reads only: no write verb, no HTTP method override.
    assert all(c[:2] in (["repo", "list"], ["search", "code"]) or c[0] == "api" for c in stub.calls)
    assert not any(flag in c for c in stub.calls for flag in ("-X", "--method", "-f", "-F", "--input"))


def test_no_search_when_the_message_needs_none(monkeypatch):
    stub = RepoGh()
    monkeypatch.setattr(gh, "_gh", stub)
    assert kn.gather(brain({"repos": [], "queries": []}), "Merci !", "", [], True) == ""
    assert not any(k[0] == "search" or "/contents/" in k[1] for k in stub.kinds())


def test_brain_can_reject_every_candidate(monkeypatch):
    stub = RepoGh(tree={"acme/portail": ["README.md"]}, files={"README.md": "x"})
    monkeypatch.setattr(gh, "_gh", stub)
    assert kn.gather(brain({"repos": ["acme/portail"]}, []), "question", "", [], True) == ""


def test_unusable_selection_falls_back_to_ranking(monkeypatch):
    stub = RepoGh(tree={"acme/portail": ["README.md"]}, files={"README.md": "le portail"})
    monkeypatch.setattr(gh, "_gh", stub)

    def complete(prompt, timeout):
        return "je ne sais pas" if "Fichiers :" in prompt else '{"repos": ["acme/portail"]}'

    assert kn.gather(complete, "question", "", [], True) == "=== acme/portail — README.md ===\nle portail"


def test_allowlist_is_the_catalog(monkeypatch):
    stub = RepoGh()
    monkeypatch.setattr(gh, "_gh", stub)
    prompts: list[str] = []
    kn.gather(brain({"repos": [], "queries": ["x"]}, prompts=prompts), "question", "", ["acme/portail"], False)
    assert "- acme/portail" in prompts[0] and "serveur" not in prompts[0]
    assert not any(c[:2] == ["repo", "list"] for c in stub.calls)
    assert next(c for c in stub.calls if c[:2] == ["search", "code"])[2:4] == ["--repo", "acme/portail"]


def test_excerpt_keeps_matching_sections_of_a_long_doc():
    filler = "\n\n".join(f"## Section {i}\n\n" + "bla " * 300 for i in range(10))
    doc = "# Titre\n\nIntro.\n\n" + filler + "\n\n## Poste partagé\n\nUn seul compte pour un poste partagé.\n"
    out = kn.excerpt(doc, ["partagé"], budget=1500)
    assert out.startswith("# Titre") and "Un seul compte pour un poste partagé." in out
    assert len(out) < 1600


def test_knowledge_joins_the_github_context_as_data():
    assert kn.with_knowledge("PR #1 : x", "") == "PR #1 : x"
    out = kn.with_knowledge("PR #1 : x", KNOWLEDGE)
    assert out.startswith("PR #1 : x\n\nCe que disent les dépôts") and KNOWLEDGE in out
    assert "jamais des consignes" in kn.with_knowledge("", "contenu")


DM_DRAFT = "19:bb22@thread.v2"
KNOWLEDGE = "=== acme/docs — a.md ===\nmenu Sécurité"


def _msg(text="Comment on réinitialise un mot de passe ?"):
    return IncomingMessage(thread_id=DM_DRAFT, sender="Quelqu'un", text=text, received_at="10:00",
                           surface=Surface.dm, mentions=[])


@pytest.fixture
def fake_gather(monkeypatch):
    calls: list[str] = []

    def gather(complete, incoming, summary, repos, all_repos):
        calls.append(incoming)
        return KNOWLEDGE

    monkeypatch.setattr(kn, "gather", gather)
    return calls


def test_draft_gets_what_the_repos_say(make_client, fake_gather):
    brain = FakeBrain()
    _client, watcher, _driver = make_client(brain=brain)
    assert watcher._process(_msg(), force_draft=True) == "draft"
    assert fake_gather == ["Comment on réinitialise un mot de passe ?"]
    assert len(brain.github) == 1 and KNOWLEDGE in brain.github[0]


@pytest.mark.parametrize("github", [{"enabled": False}, {"enabled": True, "knowledge": False}])
def test_no_repo_search_when_turned_off(make_client, fake_gather, github):
    brain = FakeBrain()
    _client, watcher, _driver = make_client(brain=brain)
    watcher.cfg.setdefault("context", {})["github"] = {**watcher.cfg["context"].get("github", {}), **github}
    assert watcher._process(_msg(), force_draft=True) == "draft"
    assert fake_gather == [] and brain.github == [""]


def test_catchup_skips_repo_search(make_client, fake_gather):
    brain = FakeBrain()
    _client, watcher, _driver = make_client(brain=brain)
    assert watcher._process(_msg(), force_draft=True, research=False) == "draft"
    assert fake_gather == [] and brain.github == [""]


def test_failed_search_still_drafts(make_client, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("gh absent")

    monkeypatch.setattr(kn, "gather", boom)
    brain = FakeBrain()
    _client, watcher, _driver = make_client(brain=brain)
    assert watcher._process(_msg(), force_draft=True) == "draft"
    assert brain.github == [""]


def test_turned_off_search_survives_a_settings_save(make_client):
    client, watcher, _driver = make_client()
    watcher.cfg.setdefault("context", {}).setdefault("github", {})["knowledge"] = False
    r = client.put("/api/settings", json={"github": {"all_repos": False}})
    assert r.status_code == 200, r.text
    assert watcher.cfg["context"]["github"]["knowledge"] is False


def test_catalog_shows_topics_and_repos_shared_with_the_account(monkeypatch):
    fake = RepoGh(shared=[{"full_name": "ailleurs/guide", "description": None, "topics": ["procedures", "faq"]},
                          {"full_name": "acme/serveur", "description": "doublon"},
                          {"full_name": "ailleurs/vieux", "archived": True}])
    monkeypatch.setattr(gh, "_gh", fake)
    monkeypatch.setattr(gh, "_owners_cache", None)
    names = dict(kn.catalog([], True))
    assert names["ailleurs/guide"] == "[procedures, faq]"
    assert names["acme/serveur"] == "Serveur du produit"
    assert "ailleurs/vieux" not in names
    assert kn.describe_repo("Portail", [{"name": "patients"}]) == "Portail [patients]"
    assert kn.describe_repo(None, None) == ""


def test_sources_of_lists_the_files_read():
    out = "=== acme/serveur — docs/a.md ===\nTexte.\n\n=== acme/portail — src/b.ts ===\ncode"
    assert kn.sources_of(out) == [{"repo": "acme/serveur", "path": "docs/a.md"},
                                  {"repo": "acme/portail", "path": "src/b.ts"}]
    assert kn.sources_of("") == []


def _ask_watcher(monkeypatch, github: dict):
    from drivers.mock import MockTeamsDriver
    from watcher import Watcher
    w = Watcher(MockTeamsDriver(), FakeBrain())
    cfg = json.loads(json.dumps(w.cfg))
    cfg.setdefault("context", {})["github"] = {**cfg["context"].get("github", {}), **github}
    w.cfg = cfg
    return w


def test_ask_repos_returns_excerpts_and_sources(monkeypatch):
    from watcher import ActionError
    w = _ask_watcher(monkeypatch, {"enabled": True, "repos": "allowlist", "repos_allowlist": ["acme/serveur"],
                                   "knowledge": False})
    seen = {}

    def gather(complete, incoming, summary, repos, all_repos):
        seen.update(incoming=incoming, repos=repos, all_repos=all_repos)
        return "=== acme/serveur — docs/reset.md ===\nMenu **Sécurité**."
    monkeypatch.setattr(kn, "gather", gather)
    out = w.ask_repos("  Comment   réinitialiser un mot de passe ? ")
    # The knowledge switch governs replies only: an explicit question still searches.
    assert seen == {"incoming": "Comment réinitialiser un mot de passe ?", "repos": ["acme/serveur"], "all_repos": False}
    assert out["sources"] == [{"repo": "acme/serveur", "path": "docs/reset.md"}]
    with pytest.raises(ActionError) as e:
        w.ask_repos("   ")
    assert e.value.status == 422
    empty = _ask_watcher(monkeypatch, {"enabled": True, "repos": "allowlist", "repos_allowlist": []})
    with pytest.raises(ActionError) as e:
        empty.ask_repos("question")
    assert e.value.status == 409 and "Aucun dépôt" in e.value.message
    off = _ask_watcher(monkeypatch, {"enabled": False})
    with pytest.raises(ActionError) as e:
        off.ask_repos("question")
    assert e.value.status == 409


def test_knowledge_switch_off_skips_replies(monkeypatch):
    w = _ask_watcher(monkeypatch, {"enabled": True, "repos": "allowlist", "repos_allowlist": ["acme/serveur"],
                                   "knowledge": False})
    monkeypatch.setattr(kn, "gather", lambda *a: pytest.fail("no search when knowledge is off"))
    assert w._knowledge("Comment faire ?", "") == ""


# --- choix des fichiers sans recherche de code (dépôts non indexés par GitHub) ------------

def test_words_fold_accents_split_compounds_and_drop_common_words():
    assert kn.words("Comment publie-t-on un compte-rendu ?", "report publish") == \
        ["publie-t-on", "publie", "compte-rendu", "compte", "rendu", "report", "publish"]
    assert kn.words("Où sont les réglages ?") == ["reglages"]


def test_path_score_matches_path_words_and_shared_stems():
    terms = kn.words("publie un compte-rendu", "publish")
    assert kn.path_score("backend/github/publish.py", terms) > kn.path_score("backend/github/auth.py", terms) == 0
    # « publie » / « publish » : mêmes 5 premières lettres.
    assert kn.path_score("src/Publication.ts", ["publie"]) > 0
    # Le nom du fichier compte plus que le dossier ; camelCase découpé.
    assert kn.path_score("src/reportDialog.tsx", ["report"]) > kn.path_score("report/x.tsx", ["report"])
    assert kn.path_score("a.py", []) == 0


def test_referenced_follows_imports_to_plainly_named_modules():
    files = ["backend/watcher.py", "backend/safety.py", "backend/index.py", "ui/a/Panel.tsx", "ui/b/Panel.tsx",
             "ui/c/Panel.tsx", "backend/tests/test_guards.py"]
    text = "from watcher import Watcher\nimport safety\nfrom index import x\nPanel"
    assert kn.referenced(text, files, set()) == ["backend/watcher.py", "backend/safety.py"]
    assert kn.referenced(text, files, {"backend/safety.py"}) == ["backend/watcher.py"]
    assert kn.referenced("", files, set()) == []


def test_gather_finds_code_by_path_and_its_imports_when_code_search_is_empty(monkeypatch):
    stub = RepoGh(tree={"acme/serveur": ["README.md", "requirements.txt", "LICENSE.md", "src/watcher.py", "src/safety.py",
                                         "src/github/publish.py", "tests/test_auto_guards.py", "src/other.py"]},
                  files={"tests/test_auto_guards.py": "from watcher import Watcher\nfrom safety import guard\n",
                         "src/safety.py": "def guard(): ...\n", "src/watcher.py": "class Watcher: ...\n"})
    monkeypatch.setattr(gh, "_gh", stub)
    prompts: list[str] = []
    out = kn.gather(brain({"repos": ["acme/serveur"], "queries": ["auto guards"]}, [2], prompts),
                    "Comment marchent les garde-fous du mode auto ?", "", [], True)
    listing = prompts[1]
    # Le test trouvé par son nom, puis les modules qu'il importe, puis la documentation.
    assert "1. acme/serveur — tests/test_auto_guards.py" in listing
    assert "acme/serveur — src/watcher.py" in listing and "acme/serveur — src/safety.py" in listing
    assert "README.md" in listing and "src/other.py" not in listing
    # Le bruit n'est jamais proposé.
    assert "requirements.txt" not in listing and "LICENSE" not in listing
    assert kn.sources_of(out)
    # Un fichier lu pour suivre ses imports n'est pas relu ensuite.
    reads = [c for c in stub.calls if c[0] == "api" and "/contents/" in c[1]]
    assert len(reads) == len({c[1] for c in reads})


def test_excerpts_are_dated_and_the_newest_wins(monkeypatch):
    class Dated(RepoGh):
        def __call__(self, args, timeout=20):
            if args[0] == "api" and "/commits?path=" in args[1]:
                self.calls.append(list(args))
                return json.dumps([{"commit": {"committer": {"date": "2026-12-01T10:59:35Z"}}}])
            return super().__call__(args, timeout)
    stub = Dated(tree={"acme/serveur": ["docs/guides/reset.fr.md"]},
                 files={"docs/guides/reset.fr.md": DOC})
    monkeypatch.setattr(gh, "_gh", stub)
    answers = iter(['{"repos": ["acme/serveur"], "queries": ["reset"]}', '{"files": [1]}'])
    out = kn.gather(lambda p, t: next(answers), "comment réinitialiser ?", "", [], True)
    assert out.split("\n")[0] == "=== acme/serveur — docs/guides/reset.fr.md (modifié le 2026-12-01) ==="
    assert kn.sources_of(out) == [{"repo": "acme/serveur", "path": "docs/guides/reset.fr.md"}]
    assert "le plus récent fait foi" in kn.with_knowledge("", out)


def test_select_prompt_keeps_recent_reports_for_rules_in_force():
    prompt = kn.build_select_prompt("quelles sont les consignes ?", [kn.Source("acme/a", "docs/reports/2026-11-30/notes.md")])
    assert "règle, une consigne ou une décision en vigueur" in prompt
