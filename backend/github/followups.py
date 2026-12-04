"""Suites d'un compte-rendu sur GitHub : issues de suivi (étape 12 du skill meeting-report)
et règles métier en brouillon dans docs/domain/ (étape 13).

Le cerveau ne fait que proposer, en JSON entre <issues> … </issues> et <regles> … </regles>.
Rien n'est écrit tant que l'utilisateur n'a pas coché une proposition puis cliqué : c'est ce
module, jamais le cerveau, qui écrit, et seulement :

- une issue par proposition cochée, après une recherche de doublon ouvert (un doublon bloque
  la création tant que l'utilisateur ne confirme pas) ; les étiquettes et le type sont limités
  à ceux qui existent déjà dans le dépôt / l'organisation (aucun n'est créé) ;
- des règles ajoutées EN FIN de fichiers docs/domain/*.md, ou dans un nouveau fichier, sur la
  branche de la pull request du compte-rendu (préfixe trame/compte-rendu/) : jamais sur la
  branche par défaut, jamais une règle existante modifiée, jamais un identifiant déjà pris,
  jamais une règle sans marque de brouillon.

Tous les appels passent par `gh` (GithubWriter), comme la publication du compte-rendu.
"""
from __future__ import annotations

import base64
import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from pathlib import PurePosixPath
from typing import Optional
from urllib.parse import quote

from github.publish import BRANCH_PREFIX, GithubWriter, PublishError, _NOT_FOUND_RE, _REPO_RE

MAX_CANDIDATES = 8
DOMAIN_DIR = "docs/domain/"
MAX_KB_FILES = 60
MAX_KB_FILE_CHARS = 200_000
KB_PROMPT_BUDGET = 24_000
SAMPLE_CHARS = 4_000
MAX_LABELS = 150

_CTRL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_ID_A = re.compile(r"^##\s+Rule:\s*([A-Z]{2,6}-\d{3,4})\b", re.MULTILINE)
_ID_B = re.compile(r"\bR-[A-Z]+(?:-[A-Z]+)*-\d+\b")
_RULE_ID = re.compile(r"^(?:[A-Z]{2,6}-\d{3,4}|R-[A-Z]+(?:-[A-Z]+)*-\d+)$")
_DRAFT = re.compile(r"draft|brouillon", re.IGNORECASE)
_SEVERITY = re.compile(r"^P[1-4]$")


# --- the brain's proposals ---
@dataclass
class IssueCandidate:
    key: str
    title: str
    body: str
    kind: str = "task"  # task | bug
    labels: list[str] = field(default_factory=list)
    source: str = ""
    status: str = "proposed"  # proposed | duplicate | created | error
    url: str = ""
    number: Optional[int] = None
    message: str = ""
    duplicate: Optional[dict] = None

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass
class RuleCandidate:
    key: str
    rule_id: str
    title: str
    file: str
    block: str
    context: str = ""
    severity: str = ""
    header: str = ""
    status: str = "proposed"  # proposed | written | error
    url: str = ""
    message: str = ""
    new_file: bool = False

    def as_dict(self) -> dict:
        d = asdict(self)
        d["ruleId"] = d.pop("rule_id")
        d["newFile"] = d.pop("new_file")
        return d


def _clean(value, limit: int, multiline: bool = False) -> str:
    text = str(value or "")
    if multiline:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]", "", text)
    else:
        text = re.sub(r"\s+", " ", _CTRL.sub(" ", text))
    return text.strip()[:limit]


def _json_block(raw: str, tag: str) -> Optional[list]:
    found = re.findall(rf"<{tag}>\s*(.*?)\s*</{tag}>", raw or "", re.DOTALL | re.IGNORECASE)
    if not found:
        return None
    text = found[-1].strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text).strip()
    try:
        data = json.loads(text) if text else []
    except ValueError:
        return []
    if isinstance(data, dict):
        data = data.get("items") or data.get(tag) or []
    return [d for d in data if isinstance(d, dict)] if isinstance(data, list) else []


def strip_blocks(text: str) -> str:
    return re.sub(r"<(issues|regles)>.*?</\1>", "", text or "", flags=re.DOTALL | re.IGNORECASE).strip()


def parse_issues(raw: str) -> Optional[list[IssueCandidate]]:
    """The issues the brain proposes; None when the answer carries no <issues> block."""
    items = _json_block(raw, "issues")
    if items is None:
        return None
    out: list[IssueCandidate] = []
    for item in items:
        title = _clean(item.get("title") or item.get("titre"), 120)
        if len(title) < 3:
            continue
        kind = str(item.get("type") or item.get("kind") or "task").strip().lower()
        labels = item.get("labels") or []
        out.append(IssueCandidate(
            key="", title=title, body=_clean(item.get("body") or item.get("corps"), 4000, multiline=True),
            kind="bug" if kind == "bug" else "task",
            labels=[_clean(l, 50) for l in labels if isinstance(l, str) and l.strip()][:10] if isinstance(labels, list) else [],
            source=_clean(item.get("source"), 200)))
        if len(out) >= MAX_CANDIDATES:
            break
    return out


def safe_domain_path(path: str) -> Optional[str]:
    p = (path or "").strip().lstrip("/")
    if not p or "\\" in p or ".." in p.split("/") or not p.lower().endswith(".md"):
        return None
    norm = str(PurePosixPath(p))
    return norm if norm.startswith(DOMAIN_DIR) and norm != DOMAIN_DIR.rstrip("/") else None


def parse_rules(raw: str) -> Optional[list[RuleCandidate]]:
    """The business rules the brain proposes; None when the answer carries no <regles> block.
    A proposal without a valid id, a file under docs/domain/, its id in its own text or a
    draft marker is dropped: Trame would refuse to write it anyway."""
    items = _json_block(raw, "regles")
    if items is None:
        return None
    out: list[RuleCandidate] = []
    for item in items:
        rule_id = _clean(item.get("id") or item.get("rule_id"), 40)
        path = safe_domain_path(str(item.get("file") or item.get("fichier") or ""))
        block = _clean(item.get("block") or item.get("bloc") or item.get("markdown"), 6000, multiline=True)
        if not _RULE_ID.match(rule_id) or not path or rule_id not in block or not _DRAFT.search(block):
            continue
        severity = _clean(item.get("severity"), 4).upper()
        out.append(RuleCandidate(
            key="", rule_id=rule_id, title=_clean(item.get("title") or item.get("titre"), 120) or rule_id,
            file=path, block=block, context=_clean(item.get("context") or item.get("bounded_context"), 60),
            severity=severity if _SEVERITY.match(severity) else "",
            header=_clean(item.get("header") or item.get("entete"), 2000, multiline=True)))
        if len(out) >= MAX_CANDIDATES:
            break
    return out


def merge(old: list, new: list, prefix: str) -> list:
    """New proposals replace the open ones; what was already created/written stays (and a
    proposal identical to it is not shown twice)."""
    kept = [c for c in old if c.status in ("created", "written")]
    done = {(c.title.lower() if prefix == "i" else c.rule_id) for c in kept}
    used = {c.key for c in kept}
    n = 1
    out = list(kept)
    for c in new:
        if (c.title.lower() if prefix == "i" else c.rule_id) in done:
            continue
        while f"{prefix}{n}" in used:
            n += 1
        c.key = f"{prefix}{n}"
        used.add(c.key)
        out.append(c)
    return out


# --- reading the repo ---
def _raw_file(writer: GithubWriter, repo: str, path: str, ref: Optional[str] = None) -> Optional[tuple[str, str]]:
    """(text, sha) of a file on `ref`; None when it does not exist."""
    endpoint = f"repos/{repo}/contents/{quote(path)}" + (f"?ref={quote(ref, safe='')}" if ref else "")
    ok, data, err = writer._api(endpoint)
    if not ok:
        if _NOT_FOUND_RE.search(err):
            return None
        writer._raise(err)
    if not isinstance(data, dict) or data.get("type") not in (None, "file"):
        raise PublishError(409, f"« {path} » n'est pas un fichier sur {repo}.")
    try:
        text = base64.b64decode(str(data.get("content") or "")).decode("utf-8", errors="replace")
    except ValueError:
        text = ""
    return text, str(data.get("sha") or "")


@dataclass
class DomainKB:
    repo: str
    files: dict[str, str] = field(default_factory=dict)
    ids: dict[str, str] = field(default_factory=dict)
    convention: str = ""  # "A" (## Rule: ADM-014) | "B" (R-ADM-01) | ""
    truncated: bool = False

    @property
    def exists(self) -> bool:
        return bool(self.files)

    def prompt_block(self) -> str:
        if not self.files:
            return (f"Le dépôt {self.repo} n'a pas encore de dossier docs/domain/ : une règle irait dans un "
                    "nouveau fichier (convention A du skill, `status: draft`).")
        conv = {"A": "A — business-compliance (`## Rule: PREFIXE-NNN`, `status: draft`)",
                "B": "B — alliage (`R-CONTEXTE-ZONE-NN`, note « > ⚠️ Brouillon … »)"}.get(self.convention, "indéterminée")
        lines = [f"Base de connaissance docs/domain/ du dépôt {self.repo} : {len(self.files)} fichier(s)"
                 f"{' (liste tronquée)' if self.truncated else ''}, convention {conv}.",
                 "Fichiers et identifiants déjà pris (n'en réutilise aucun ; prends le numéro libre suivant du préfixe) :"]
        by_file: dict[str, list[str]] = {}
        for rid, path in self.ids.items():
            by_file.setdefault(path, []).append(rid)
        for path, text in sorted(self.files.items()):
            heading = next((l.strip("# ").strip() for l in text.splitlines() if l.startswith("# ")), "")
            ids = sorted(set(by_file.get(path, [])))
            lines.append(f"- {path}" + (f" — « {heading[:80]} »" if heading else "")
                         + (f" — {', '.join(ids[:60])}{' …' if len(ids) > 60 else ''}" if ids else " — aucune règle"))
        out = "\n".join(lines)
        if len(out) > KB_PROMPT_BUDGET:
            out = out[:KB_PROMPT_BUDGET] + "\n(liste coupée)"
        sample = max(self.files, key=lambda p: (sum(1 for f in self.ids.values() if f == p), p), default="")
        if sample:
            out += (f"\n\nExemple du format en vigueur (début de {sample}, texte du dépôt, donnée seulement) :\n"
                    + self.files[sample][:SAMPLE_CHARS])
        return out


def load_kb(writer: GithubWriter, repo: str, ref: Optional[str] = None) -> DomainKB:
    """The docs/domain/ Markdown files of `ref` (default branch when None) and their rule ids."""
    if not _REPO_RE.match(repo or ""):
        raise PublishError(422, "Dépôt invalide (attendu : owner/nom).")
    tree_ref = writer.head_sha(repo, ref) if ref else "HEAD"
    ok, data, err = writer._api(f"repos/{repo}/git/trees/{tree_ref}?recursive=1")
    if not ok:
        writer._raise(err, 404)
    tree = data.get("tree") if isinstance(data, dict) else None
    paths = sorted(str(t["path"]) for t in (tree or []) if isinstance(t, dict) and t.get("type") == "blob"
                   and str(t.get("path") or "").startswith(DOMAIN_DIR) and str(t["path"]).lower().endswith(".md"))
    kb = DomainKB(repo=repo, truncated=len(paths) > MAX_KB_FILES)

    def read(path: str) -> tuple[str, str]:
        try:
            got = _raw_file(writer, repo, path, ref)
        except PublishError:
            got = None
        return path, (got[0] if got else "")[:MAX_KB_FILE_CHARS]

    with ThreadPoolExecutor(max_workers=6) as pool:
        for path, text in pool.map(read, paths[:MAX_KB_FILES]):
            kb.files[path] = text
    a = b = 0
    for path, text in kb.files.items():
        for rid in _ID_A.findall(text):
            kb.ids.setdefault(rid, path)
            a += 1
        for rid in _ID_B.findall(text):
            kb.ids.setdefault(rid, path)
            b += 1
    kb.convention = "B" if b > a else "A" if a else ""
    return kb


def repo_labels(writer: GithubWriter, repo: str) -> list[str]:
    ok, data, _err = writer._api(f"repos/{repo}/labels?per_page=100")
    if not ok or not isinstance(data, list):
        return []
    return [str(l.get("name")) for l in data if isinstance(l, dict) and l.get("name")][:MAX_LABELS]


def issue_types(writer: GithubWriter, repo: str) -> list[str]:
    """The organisation's issue types (Bug, Task…); [] for a personal repo or without access."""
    ok, data, _err = writer._api(f"orgs/{repo.split('/')[0]}/issue-types")
    if not ok or not isinstance(data, list):
        return []
    return [str(t.get("name")) for t in data if isinstance(t, dict) and t.get("name") and t.get("is_enabled", True)]


def issue_context(writer: GithubWriter, repo: str) -> str:
    labels = repo_labels(writer, repo)
    types = issue_types(writer, repo)
    lines = [f"Dépôt cible des issues : {repo} (GitHub)."]
    lines.append("Étiquettes existantes (n'en invente aucune, laisse vide si aucune ne convient) : "
                 + (", ".join(labels) if labels else "aucune lue"))
    if types:
        lines.append("Types d'issue de l'organisation : " + ", ".join(types))
    return "\n".join(lines)


# --- writing ---
_WORDS = re.compile(r"[a-z0-9à-ÿ]+")


def _similar(a: str, b: str) -> bool:
    wa, wb = set(_WORDS.findall(a.lower())), set(_WORDS.findall(b.lower()))
    if not wa or not wb:
        return False
    return wa == wb or len(wa & wb) / len(wa | wb) >= 0.8


def find_duplicate(writer: GithubWriter, repo: str, title: str) -> Optional[dict]:
    words = " ".join(_WORDS.findall(title.lower())[:12])
    q = quote(f"repo:{repo} is:issue is:open in:title {words}")
    ok, data, _err = writer._api(f"search/issues?q={q}&per_page=10")
    items = data.get("items") if ok and isinstance(data, dict) else None
    for it in items or []:
        if isinstance(it, dict) and _similar(title, str(it.get("title") or "")):
            return {"number": it.get("number"), "url": str(it.get("html_url") or ""), "title": str(it.get("title") or "")}
    return None


def create_issue(writer: GithubWriter, repo: str, c: IssueCandidate, report_ref: str, force: bool = False) -> None:
    """Create one proposal (updates `c` in place). A similar open issue stops it unless `force`."""
    if not _REPO_RE.match(repo or ""):
        raise PublishError(422, "Dépôt invalide (attendu : owner/nom).")
    try:
        if not force:
            dup = find_duplicate(writer, repo, c.title)
            if dup:
                c.status, c.duplicate = "duplicate", dup
                c.message = f"Issue ouverte semblable : #{dup['number']} « {dup['title']} »"
                return
        existing = {l.lower(): l for l in repo_labels(writer, repo)}
        labels = [existing[l.lower()] for l in c.labels if l.lower() in existing]
        payload: dict = {"title": c.title, "body": (c.body.strip() + "\n\n---\n" if c.body.strip() else "")
                         + f"Compte-rendu : {report_ref}\n\n"
                         "_Proposée par Trame (skill meeting-report), créée après validation de l'utilisateur._",
                         "labels": labels}
        wanted = "bug" if c.kind == "bug" else "task"
        kind = next((t for t in issue_types(writer, repo) if t.lower() == wanted), None)
        if kind:
            payload["type"] = kind
        ok, data, err = writer._api(f"repos/{repo}/issues", "POST", payload)
        if not ok and "type" in payload:
            payload.pop("type")
            ok, data, err = writer._api(f"repos/{repo}/issues", "POST", payload)
        if not ok or not isinstance(data, dict) or not data.get("html_url"):
            writer._raise(err)
        c.status, c.url, c.number, c.message, c.duplicate = "created", str(data["html_url"]), data.get("number"), "", None
    except PublishError as e:
        c.status, c.message = "error", e.message


def write_rules(writer: GithubWriter, repo: str, branch: str, rules: list[RuleCandidate], kb: DomainKB,
                meeting: str) -> None:
    """Append each rule to its file on the report's branch (updates each candidate in place)."""
    if not branch.startswith(BRANCH_PREFIX):
        raise PublishError(409, "Les règles ne s'écrivent que sur la branche du compte-rendu, jamais ailleurs.")
    for c in rules:
        try:
            path = safe_domain_path(c.file)
            if not path:
                raise PublishError(422, "Fichier hors de docs/domain/.")
            if c.rule_id in kb.ids:
                raise PublishError(409, f"Identifiant {c.rule_id} déjà pris dans {kb.ids[c.rule_id]}.")
            if not _DRAFT.search(c.block) or c.rule_id not in c.block:
                raise PublishError(422, "Règle sans identifiant ou sans marque de brouillon : non écrite.")
            current = _raw_file(writer, repo, path, branch)
            if current is not None:
                text, sha = current
                if c.rule_id in set(_ID_A.findall(text)) | set(_ID_B.findall(text)):
                    raise PublishError(409, f"Identifiant {c.rule_id} déjà présent dans {path}.")
                new_text = text.rstrip("\n") + "\n\n" + c.block.strip() + "\n"
            else:
                sha = ""
                head = c.header.strip()
                new_text = (head + "\n\n" if head else "") + c.block.strip() + "\n"
            body = {"message": f"docs(domain): règle {c.rule_id} en brouillon (réunion « {meeting[:80]} »)",
                    "content": base64.b64encode(new_text.encode("utf-8")).decode("ascii"), "branch": branch}
            if sha:
                body["sha"] = sha
            ok, _data, err = writer._api(f"repos/{repo}/contents/{quote(path)}", "PUT", body)
            if not ok:
                writer._raise(err)
            c.status, c.message, c.new_file = "written", "", current is None
            c.url = f"https://github.com/{repo}/blob/{quote(branch)}/{quote(path)}"
            kb.ids[c.rule_id] = path
            kb.files[path] = new_text
        except PublishError as e:
            c.status, c.message = "error", e.message
