"""Which meetings already have a report in a GitHub repo, whoever wrote it.

`publish.report_state` only knows the exact file Trame itself would create. Teams' reports
are often written elsewhere (the `/meeting-report` skill in a terminal, a colleague, a
deck) and named after their subject, not the meeting title: `docs/reports/core/
2026-11-25-suivi-hexagone-10.md` for the meeting « Point de suivi Hexagone 10 ».

So this module indexes the dated report files of a repo (one tree call, plus the open pull
requests that add some) and pairs each meeting with them: same day, and words of the
meeting title found in the file name. Words most report names share (« weekly »,
« alliage » in alliage) count less, so two meetings of the same day do not both claim the
same report. Read-only: nothing here writes to GitHub.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date as Date, timedelta
from typing import Iterable, Optional

from github.publish import title_key

# A folder that holds reports: docs/reports, comptes-rendus, minutes, meetings, cr…
_REPORT_DIR_RE = re.compile(r"report|compte|rendu|minute|meeting|reunion|réunion|^crs?$", re.IGNORECASE)
_DATE_RE = re.compile(r"(20\d\d)-(\d\d)-(\d\d)")
_EXT_RE = re.compile(r"\.(md|html?)$", re.IGNORECASE)
_SKIP_NAMES = {"readme", "index", "template", "html-shell"}
# Words that tell nothing about a meeting's subject.
STOPWORDS = {
    "le", "la", "les", "de", "des", "du", "et", "a", "au", "aux", "en", "pour", "sur", "avec", "un", "une",
    "par", "d", "l", "s", "the", "and", "of", "for", "on", "with", "to", "in", "at", "point", "reunion",
    "meeting", "deck", "slide", "slides", "compte", "rendu", "cr", "html", "md",
}
MAX_SAME_DAY = 6


def words(text: str) -> list[str]:
    """Significant, de-accented words of a title or a file name, plural « s »/« x » dropped."""
    out: list[str] = []
    for w in title_key(text).split():
        if w in STOPWORDS or (len(w) < 2 and not w.isdigit()):
            continue
        if len(w) > 4 and w[-1] in "sx":
            w = w[:-1]
        if w not in out:
            out.append(w)
    return out


def _same(a: str, b: str) -> bool:
    if a == b:
        return True
    short, long_ = (a, b) if len(a) <= len(b) else (b, a)
    return len(short) >= 5 and long_.startswith(short)


@dataclass
class RepoReport:
    """One report of a repo: a dated file (its .md and .html twins count once), a dated
    folder (a deck), or the same added by an open pull request."""
    repo: str
    path: str
    date: str
    label: str
    url: str
    words: list[str] = field(default_factory=list)
    # The report's own title (its first « # » heading), read only for reports whose file
    # name says nothing but the date (« core/2026-10-12.md »).
    heading: str = ""
    # What the file name says besides the date (empty for « 2026-10-12.md »).
    name: str = ""
    pr_number: Optional[int] = None
    pr_url: str = ""
    pr_draft: bool = False

    def as_dict(self) -> dict:
        return {"repo": self.repo, "path": self.path, "date": self.date, "label": self.label, "url": self.url,
                "heading": self.heading,
                "prNumber": self.pr_number, "prUrl": self.pr_url, "prDraft": self.pr_draft}


def _unit(path: str) -> Optional[tuple[str, str, str, bool]]:
    """(unit path, date, name, is_folder) of a report file, or None if it is not one."""
    parts = path.split("/")
    if len(parts) < 2 or not _EXT_RE.search(parts[-1]):
        return None
    if not any(_REPORT_DIR_RE.search(p) for p in parts[:-1]):
        return None
    for i in range(len(parts) - 1, -1, -1):
        seg = _EXT_RE.sub("", parts[i])
        m = _DATE_RE.search(seg)
        if not m:
            continue
        try:
            Date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
        is_folder = i < len(parts) - 1
        unit = "/".join(parts[:i] + [seg]) if not is_folder else "/".join(parts[: i + 1])
        name = (seg[: m.start()] + " " + seg[m.end():]).strip(" -_")
        return unit, m.group(0), name, is_folder
    return None


def index_files(repo: str, paths: Iterable[str], pr: Optional[dict] = None) -> list[RepoReport]:
    """The reports among a repo's file paths (or a pull request's files)."""
    units: dict[str, RepoReport] = {}
    for path in paths:
        path = str(path or "").lstrip("/")
        found = _unit(path)
        if not found:
            continue
        unit, day, name, is_folder = found
        if not is_folder and _EXT_RE.sub("", path.rsplit("/", 1)[-1]).lower() in _SKIP_NAMES:
            continue
        parent = unit.rsplit("/", 1)[0].rsplit("/", 1)[-1] if "/" in unit else ""
        label = f"{parent}/{unit.rsplit('/', 1)[-1]}" if parent else unit
        rep = units.get(unit)
        if rep is None:
            rep = RepoReport(repo=repo, path=path, date=day, label=label, url="", name=name,
                             words=words(f"{name} {parent if _REPORT_DIR_RE.search(parent) is None else ''}"))
            units[unit] = rep
        # The Markdown is the source; an .html twin only when there is no .md.
        if is_folder:
            rep.path = unit
        elif path.lower().endswith(".md") or not rep.path.lower().endswith(".md"):
            rep.path = path
    for rep in units.values():
        if pr:
            rep.pr_number = pr.get("number")
            rep.pr_url = str(pr.get("url") or "")
            rep.pr_draft = bool(pr.get("isDraft"))
            rep.url = rep.pr_url
        else:
            kind = "blob" if _EXT_RE.search(rep.path) else "tree"
            rep.url = f"https://github.com/{repo}/{kind}/HEAD/{rep.path}"
    return list(units.values())


def needs_heading(r: RepoReport) -> bool:
    """A report named by its date alone: its heading is the only clue to its meeting."""
    return not r.heading and _EXT_RE.search(r.path) is not None and not [w for w in words(r.name) if not w.isdigit()]


_HEADING_RE = re.compile(r"^\s{0,3}#\s+(.+?)\s*#*\s*$", re.MULTILINE)


def heading_of(text: str) -> str:
    """The first « # » heading of a Markdown report (or <h1>/<title> of an HTML one)."""
    m = _HEADING_RE.search(text or "") or re.search(r"<(?:h1|title)[^>]*>(.*?)</", text or "", re.IGNORECASE | re.DOTALL)
    return " ".join(re.sub(r"<[^>]+>|[*_`]", "", m.group(1)).split())[:200] if m else ""


def set_heading(r: RepoReport, text: str) -> None:
    """Keep the report's heading (from its text) and its words."""
    heading = heading_of(text)
    if not heading:
        return
    r.heading = heading
    r.words = r.words + [w for w in words(heading) if w not in r.words]


def merge(files: list[RepoReport], prs: list[RepoReport]) -> list[RepoReport]:
    """Merged reports, plus those only in an open pull request (a merged file wins)."""
    seen = {(r.repo, r.path) for r in files}
    return files + [r for r in prs if (r.repo, r.path) not in seen]


def _common(reports: list[RepoReport]) -> set[str]:
    """Words that many report names of a repo share: weak evidence for a match."""
    counts: dict[str, int] = {}
    for r in reports:
        for w in r.words:
            counts[w] = counts.get(w, 0) + 1
    limit = max(3, len(reports) // 25)
    return {w for w, n in counts.items() if n > limit}


def score(title_words: list[str], report: RepoReport, common: set[str]) -> float:
    """How much of the meeting title the report's name (or heading) carries. Words many
    reports share count less; a report of the same day with any shared word may still
    win if no other meeting of that day claims it better (see match_all)."""
    total = 0.0
    for w in title_words:
        if any(_same(w, rw) for rw in report.words):
            total += 0.4 if (w in common or len(w) < 4) else 1.0
    return total


# Below this, the match is shown as « probable » rather than certain.
SURE = 1.0


def _shift(day: str, days: int) -> str:
    try:
        return (Date.fromisoformat(day) + timedelta(days=days)).isoformat()
    except ValueError:
        return ""


def match(title: str, day: Optional[str], reports: list[RepoReport], common: Optional[set[str]] = None) -> dict:
    """The report of one meeting, if any, and the other reports of the same day.

    A match needs the same day (or the next one, written after the meeting, with a
    stronger name match) and a word of the title in the report's name."""
    day = (day or "").strip()
    if not _DATE_RE.fullmatch(day):
        return {"match": None, "sameDay": []}
    common = _common(reports) if common is None else common
    tw = words(title)
    best: Optional[tuple[float, RepoReport]] = None
    for r in reports:
        if r.date == day:
            s = score(tw, r, common)
        elif r.date == _shift(day, 1):
            # Written the day after: only with a clear name match.
            s = score(tw, r, common)
            s = s - 0.5 if s >= 2.0 else 0.0
        else:
            continue
        if s > 0 and (best is None or s > best[0]):
            best = (s, r)
    same_day = [r.as_dict() for r in reports if r.date == day and (best is None or r is not best[1])][:MAX_SAME_DAY]
    hit = {**best[1].as_dict(), "score": round(best[0], 2), "sure": best[0] >= SURE} if best else None
    return {"match": hit, "sameDay": same_day}


def match_all(meetings: list[dict], reports: list[RepoReport]) -> dict[str, dict]:
    """match() for a list of meetings ({meetingId, title, date}); one report is given to
    one meeting only — the best-scoring one of its day — so a single weekly report does
    not light up every meeting of that day."""
    common = _common(reports)
    out = {str(m.get("meetingId") or ""): {**match(str(m.get("title") or ""), m.get("date"), reports, common),
                                           "_day": str(m.get("date") or "")}
           for m in meetings if m.get("meetingId")}
    owner: dict[tuple[str, str], tuple[float, str]] = {}
    for mid, res in out.items():
        hit = res["match"]
        if hit:
            key = (hit["repo"], hit["path"])
            if key not in owner or hit["score"] > owner[key][0]:
                owner[key] = (hit["score"], mid)
    for mid, res in out.items():
        hit = res["match"]
        if hit and owner[(hit["repo"], hit["path"])][1] != mid:
            if hit["date"] == res.get("_day"):
                res["sameDay"] = [{k: v for k, v in hit.items() if k not in ("score", "sure")}, *res["sameDay"]][:MAX_SAME_DAY]
            res["match"] = None
    for res in out.values():
        res.pop("_day", None)
    return out
