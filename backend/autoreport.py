"""Comptes-rendus automatiques : après une réunion dont la transcription est disponible,
Trame la récupère, en fait un compte-rendu avec le skill `meeting-report`, le contrôle,
puis ouvre une pull request brouillon dans le dépôt de la réunion.

Coupé tant que l'utilisateur ne l'active pas (Réglages › GitHub, avec l'écriture). Même
actif, il ne fait que ce que le bouton « Publier » ferait : une branche, un fichier neuf,
une PR **brouillon** ; jamais de push sur la branche par défaut, jamais de fusion. Il
s'arrête et laisse la main dès qu'un point n'est pas sûr : dépôt deviné sans certitude,
compte-rendu qui ne passe pas le contrôle, skill qui pose une question. Chaque réunion
n'est traitée qu'une fois (état gardé dans %APPDATA%\\Trame\\auto_reports.json) ; seules
les réunions terminées après l'activation sont prises.
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, Optional

STATE_FILE = "auto_reports.json"
SKILL = "meeting-report"
# Teams met quelques minutes à publier la transcription d'une réunion terminée.
SETTLE = timedelta(minutes=20)
MAX_AGE = timedelta(hours=36)
EVERY = 900.0
REPORT_TIMEOUT = 1800.0
POLL = 2.0
MAX_PER_TICK = 3
MAX_RECORDS = 200
MIN_REPORT_CHARS = 300
MAX_TO_CHECK = 8

AUTONOMOUS_ANSWER = ("Personne ne peut répondre : ce compte-rendu est rédigé automatiquement. Ne pose plus "
                     "de question ; rédige maintenant le compte-rendu complet et marque « (à vérifier) » ce "
                     "qui reste incertain.")

_HEADING = re.compile(r"^#{1,3} \S", re.MULTILINE)
_OUTCOMES = re.compile(r"^#{1,4} .*(d[ée]cision|action|à faire|a faire|prochaines? [ée]tapes?|suites?|"
                       r"next steps?|todo|relev[ée] de d[ée]cisions)", re.IGNORECASE | re.MULTILINE)
_TAGS = re.compile(r"</?(compte-rendu|question|options)>", re.IGNORECASE)
_TO_CHECK = re.compile(r"à vérifier|a verifier", re.IGNORECASE)


def quality_issues(report: str) -> list[str]:
    """Ce qui empêche de publier ce compte-rendu sans relecture ; vide s'il est publiable."""
    text = (report or "").strip()
    issues: list[str] = []
    if len(text) < MIN_REPORT_CHARS:
        issues.append(f"compte-rendu trop court ({len(text)} caractères)")
    if not _HEADING.search(text):
        issues.append("aucun titre Markdown")
    if not _OUTCOMES.search(text):
        issues.append("ni décisions ni actions")
    if _TAGS.search(text):
        issues.append("balises du dialogue restées dans le texte")
    unsure = len(_TO_CHECK.findall(text))
    if unsure > MAX_TO_CHECK:
        issues.append(f"{unsure} points « à vérifier »")
    return issues


def notice_for(rec: dict) -> Optional[tuple[str, str]]:
    """(titre, texte) de la notification d'une réunion traitée ; None quand il n'y a rien à
    dire (en cours, déjà publiée)."""
    title, message = rec.get("title") or "Réunion", rec.get("message") or ""
    status = rec.get("status")
    if status == "published":
        return "Compte-rendu publié", f"« {title} » : pull request brouillon sur {rec.get('repo') or 'GitHub'}, à relire."
    if status == "confirm":
        return "Compte-rendu prêt", f"« {title} » : confirme le dépôt {rec.get('repo') or ''} dans Réunions pour publier.".replace("  ", " ")
    if status == "repo":
        return "Compte-rendu prêt", f"« {title} » : choisis son dépôt dans Réunions pour publier."
    if status == "review":
        return "Compte-rendu à relire", f"« {title} » : {message}."
    if status in ("stopped", "blocked", "error"):
        return "Compte-rendu automatique arrêté", f"« {title} » : {message}."
    return None


def ended_at(m: dict) -> Optional[datetime]:
    """Fin de la réunion en heure locale (date + heure de fin, sinon de début), ou None."""
    day, clock = m.get("date"), m.get("end") or m.get("start")
    if not day or not clock:
        return None
    try:
        return datetime.fromisoformat(f"{day}T{clock}").astimezone()
    except ValueError:
        return None


def due(meetings: list[dict], done: dict, now: datetime, since: datetime) -> list[dict]:
    """Réunions à traiter : transcription disponible, terminées depuis SETTLE, pas plus
    vieilles que MAX_AGE ni d'avant l'activation, pas encore traitées. Plus anciennes d'abord."""
    out = []
    for m in meetings:
        mid = str(m.get("meeting_id") or "")
        end = ended_at(m)
        if not mid or not m.get("transcript") or mid in done or end is None:
            continue
        if end > now - SETTLE or end < max(now - MAX_AGE, since):
            continue
        out.append((end, m))
    return [m for _, m in sorted(out, key=lambda x: x[0])]


class AutoReporter:
    """La boucle qui enchaîne transcription → compte-rendu → contrôle → PR brouillon.
    Tout passe par le watcher (mêmes garde-fous que les boutons de l'interface)."""

    def __init__(self, watcher, home: Callable[[], Path], github_status: Callable[[], object] = lambda: None):
        self.w = watcher
        self.home = home
        self.github_status = github_status
        self._lock = threading.Lock()
        self._busy = False

    # --- état gardé sur le poste ---
    def _path(self) -> Path:
        return self.home() / STATE_FILE

    def load(self) -> dict:
        try:
            data = json.loads(self._path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        meetings = data.get("meetings")
        data["meetings"] = meetings if isinstance(meetings, dict) else {}
        return data

    def _store(self, data: dict) -> None:
        items = sorted(data["meetings"].items(), key=lambda kv: str(kv[1].get("at", "")), reverse=True)
        data["meetings"] = dict(items[:MAX_RECORDS])
        path = self._path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)

    def record(self, meeting: dict, status: str, message: str = "", **extra) -> dict:
        rec = {"title": str(meeting.get("title") or "Réunion"), "date": meeting.get("date"), "status": status,
               "message": message, "at": datetime.now().astimezone().isoformat(timespec="seconds"), **extra}
        with self._lock:
            data = self.load()
            data["meetings"][str(meeting["meeting_id"])] = rec
            self._store(data)
        announce = getattr(self.w, "announce_report", None)
        if status != "running" and callable(announce):
            announce(str(meeting["meeting_id"]), rec)
        return rec

    def since(self, now: datetime) -> datetime:
        """Moment de l'activation : seules les réunions terminées après sont traitées."""
        with self._lock:
            data = self.load()
            raw = data.get("since")
            try:
                return datetime.fromisoformat(str(raw))
            except (TypeError, ValueError):
                data["since"] = now.isoformat(timespec="seconds")
                self._store(data)
                return now

    def forget_since(self) -> None:
        """Coupé : la prochaine activation repart de son propre moment."""
        with self._lock:
            data = self.load()
            if data.pop("since", None) is not None:
                self._store(data)

    def recent(self, limit: int = 10) -> list[dict]:
        meetings = self.load()["meetings"]
        items = sorted(meetings.items(), key=lambda kv: str(kv[1].get("at", "")), reverse=True)
        return [{"meetingId": k, **v} for k, v in items[:limit]]

    # --- la boucle ---
    def tick(self, now: Optional[datetime] = None) -> list[dict]:
        """Un passage : traite au plus MAX_PER_TICK réunions dues. Jamais deux passages à la fois."""
        with self._lock:
            if self._busy:
                return []
            self._busy = True
        try:
            now = now or datetime.now().astimezone()
            since = self.since(now)
            listing = self.w.meetings(transcript_only=True)
            todo = due(listing.get("meetings", []), self.load()["meetings"], now, since)
            return [self.process(m) for m in todo[:MAX_PER_TICK]]
        finally:
            with self._lock:
                self._busy = False

    def process(self, m: dict) -> dict:
        title = str(m.get("title") or "Réunion")
        self.record(m, "running", "compte-rendu en cours")
        try:
            return self._process(m, title)
        except Exception as e:
            message = getattr(e, "message", None) or str(e) or type(e).__name__
            self.w.log("warn", f"Compte-rendu automatique de « {title} » arrêté : {message}")
            return self.record(m, "error", message[:300])

    def _process(self, m: dict, title: str) -> dict:
        w = self.w
        skill = w.skills.find(SKILL)
        if skill is None:
            return self.record(m, "error", f"skill « {SKILL} » introuvable (Réglages › Skills)")
        saved = (m.get("saved") or {}).get("path")
        if saved and Path(saved).is_file():
            vtt = Path(saved)
        else:
            vtt = Path(w.save_transcript(m["thread_id"], m["mid"])["path"])
        snap = w.reports.start(skill, vtt, title, str(m["meeting_id"]), autonomous=True)
        s = self._wait(snap["id"])
        if s.report:
            try:
                w.reports.save(s.id)
            except Exception:
                pass
        if s.status != "done" or not s.report:
            why = s.error or ("le skill attend une réponse" if s.status == "waiting" else f"état « {s.status} »")
            if s.status in ("waiting", "running"):
                w.reports.cancel(s.id)
            w.log("warn", f"Compte-rendu automatique de « {title} » non publié : {why}")
            return self.record(m, "stopped", why, reportId=s.id)
        issues = quality_issues(s.report)
        if issues:
            why = "contrôle qualité : " + ", ".join(issues)
            w.log("warn", f"Compte-rendu automatique de « {title} » à relire avant publication ({why})")
            return self.record(m, "review", why, reportId=s.id)
        status = self.github_status()
        plan = w.github_publish_plan(s.id, status)
        state = plan.get("state") or {}
        if plan.get("blocked"):
            return self.record(m, "blocked", plan["blocked"], reportId=s.id)
        if state.get("exists") or state.get("prUrl"):
            return self.record(m, "already", state.get("reason") or "déjà publié",
                               reportId=s.id, url=state.get("prUrl") or state.get("url") or "")
        if not plan.get("repo"):
            w.log("info", f"Compte-rendu automatique de « {title} » prêt : choisis son dépôt (Réunions › Compte-rendu)")
            return self.record(m, "repo", "aucun dépôt trouvé pour cette réunion", reportId=s.id)
        if not plan.get("repoConfident"):
            w.log("info", f"Compte-rendu automatique de « {title} » prêt pour {plan['repo']} : à confirmer "
                          "(Réunions › Compte-rendu)")
            return self.record(m, "confirm", f"dépôt deviné, à confirmer : {plan['repo']}",
                               reportId=s.id, repo=plan["repo"])
        out = w.github_publish(s.id, plan["repo"], plan.get("path"), True, status, reviewed_by_user=False)
        pub = out["published"]
        w.log("info", f"Compte-rendu automatique de « {title} » : pull request brouillon ouverte sur {pub['repo']}")
        return self.record(m, "published", f"PR brouillon sur {pub['repo']}", reportId=s.id,
                           repo=pub["repo"], url=pub["url"])

    def _wait(self, sid: str):
        """Attend la fin du compte-rendu ; répond une fois à une question du skill."""
        answered = False
        deadline = time.monotonic() + REPORT_TIMEOUT
        while True:
            s = self.w.reports.get(sid)
            if s.status == "waiting" and not answered:
                answered = True
                self.w.reports.answer(sid, AUTONOMOUS_ANSWER)
                continue
            if s.status != "running" or time.monotonic() > deadline:
                return s
            if self.w._stop.wait(POLL):
                return s
