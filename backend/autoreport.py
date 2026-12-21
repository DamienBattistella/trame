"""Récupère la transcription, applique `meeting-report`, puis enchaîne les actions du
déclencheur « compte-rendu prêt » (voir `automations`) : PR du compte-rendu si le rapport
passe les contrôles, récapitulatif en brouillon dans Teams (« À relire »), export Markdown.
Le clic dans Réunions ou Calendrier fixe le dépôt et demande une PR prête pour revue. La
boucle planifiée (Réglages › Automatisations) traite les réunions terminées après son
activation et ouvre des brouillons pour les dépôts identifiés avec certitude.
L'état de chaque traitement, action par action, est conservé dans
%APPDATA%\\Trame\\auto_reports.json ; une action en échec se relance seule (`retry`).
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, Optional

import automations as autos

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


def quality_issues(report: str, *, strict: bool = True) -> list[str]:
    """Ce qui empêche de publier ce compte-rendu sans relecture ; vide s'il est publiable."""
    text = (report or "").strip()
    issues: list[str] = []
    if strict and len(text) < MIN_REPORT_CHARS:
        issues.append(f"compte-rendu trop court ({len(text)} caractères)")
    if not _HEADING.search(text):
        issues.append("aucun titre Markdown")
    if not strict and not re.sub(r"^#{1,6} .*$", "", text, flags=re.MULTILINE).strip():
        issues.append("aucun contenu sous les titres")
    if strict and not _OUTCOMES.search(text):
        issues.append("ni décisions ni actions")
    if _TAGS.search(text):
        issues.append("balises du dialogue restées dans le texte")
    unsure = len(_TO_CHECK.findall(text))
    if strict and unsure > MAX_TO_CHECK:
        issues.append(f"{unsure} points « à vérifier »")
    return issues


def notice_for(rec: dict) -> Optional[tuple[str, str]]:
    """(titre, texte) de la notification d'une réunion traitée ; None quand il n'y a rien à
    dire (en cours, déjà publiée)."""
    said = _notice(rec)
    failed = autos.failed_actions(rec) if rec.get("status") != "running" else []
    failed = [k for k in failed if k != "report_pr" or rec.get("status") not in ("stopped", "blocked", "error")]
    if not failed:
        return said
    names = ", ".join(autos.ACTIONS[k]["label"] for k in failed)
    title = rec.get("title") or "Réunion"
    extra = f"à réessayer dans Réglages › Automatisations : {names}"
    if said is None:
        return "Automatisation en échec", f"« {title} » : {extra}."
    return said[0], f"{said[1].rstrip('.')} ; {extra}."


def _notice(rec: dict) -> Optional[tuple[str, str]]:
    title, message = rec.get("title") or "Réunion", rec.get("message") or ""
    status = rec.get("status")
    if status == "done":
        return "Compte-rendu prêt", f"« {title} » : {message or 'automatisations exécutées'}."
    if status == "published":
        publication = message or f"PR sur {rec.get('repo') or 'GitHub'}"
        return "Compte-rendu publié", f"« {title} » : {publication}, à relire."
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


class RetryError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


_VTT_DAY = re.compile(r"^(\d{4}-\d{2}-\d{2})\b")


class AutoReporter:
    """Génération et publication à la demande ou depuis la boucle planifiée."""

    def __init__(self, watcher, home: Callable[[], Path], github_status: Callable[[], object] = lambda: None,
                 actions: Callable[[], list[str]] = lambda: ["report_pr"],
                 export_dir: Optional[Callable[[], Path]] = None):
        self.w = watcher
        self.home = home
        self.github_status = github_status
        # Les actions allumées du déclencheur « compte-rendu prêt », dans l'ordre de la chaîne.
        self.actions = actions
        self.export_dir = export_dir or (lambda: self.home() / autos.EXPORT_DIR)
        self._lock = threading.Lock()
        self._busy = False
        self._active: set[str] = set()
        self._publish_lock = threading.Lock()

    # --- état gardé sur le poste ---
    def _path(self) -> Path:
        return self.home() / STATE_FILE

    def load(self) -> dict:
        try:
            data = json.loads(self._path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        return autos.migrate_state(data if isinstance(data, dict) else {})

    def _store(self, data: dict) -> None:
        items = sorted(data["meetings"].items(), key=lambda kv: str(kv[1].get("at", "")), reverse=True)
        data["meetings"] = dict(items[:MAX_RECORDS])
        path = self._path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)

    def record(self, meeting: dict, status: str, message: str = "", actions: Optional[dict] = None, **extra) -> dict:
        """L'état de la réunion. L'état des actions déjà exécutées est gardé, celui des
        actions données (`actions`) remplacé."""
        rec = {"title": str(meeting.get("title") or "Réunion"), "date": meeting.get("date"), "status": status,
               "message": message, "at": autos.now_iso(), **extra}
        with self._lock:
            data = self.load()
            mid = str(meeting["meeting_id"])
            previous = data["meetings"].get(mid) or {}
            rec["actions"] = {**(previous.get("actions") or {}), **(actions or {})}
            for key in ("reportPath", "launchRepo"):
                if key in previous and key not in rec:
                    rec[key] = previous[key]
            data["meetings"][mid] = rec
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

    def jobs(self) -> dict:
        with self._lock:
            return {mid: rec if rec.get("status") != "running" or mid in self._active else
                    {**rec, "status": "stopped", "message": "Trame a redémarré pendant la génération."}
                    for mid, rec in self.load()["meetings"].items()}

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
        mid = str(m["meeting_id"])
        with self._lock:
            if mid in self._active or mid in self.load()["meetings"]:
                return {}
            self._active.add(mid)
        return self._run(m)

    def launch(self, m: dict, repo: str) -> None:
        """Le dépôt montré avant le clic reste la cible pendant tout le traitement."""
        mid = str(m["meeting_id"])
        with self._lock:
            if mid in self._active:
                return
            previous = self.load()["meetings"].get(mid, {})
            if previous.get("status") in ("published", "already") and previous.get("repo") == repo:
                return
            self._active.add(mid)
        try:
            self.record(m, "running", "Génération en cours", repo=repo, launchRepo=repo)
            threading.Thread(target=self._run, args=(m, repo), daemon=True, name="trame-report-pr").start()
        except Exception:
            with self._lock:
                self._active.discard(mid)
            raise

    def _run(self, m: dict, repo: Optional[str] = None) -> dict:
        title = str(m.get("title") or "Réunion")
        try:
            if repo is None:
                self.record(m, "running", "compte-rendu en cours")
            return self._process(m, title, repo)
        except Exception as e:
            message = getattr(e, "message", None) or str(e) or type(e).__name__
            self.w.log("warn", f"Compte-rendu automatique de « {title} » arrêté : {message}")
            return self.record(m, "error", message[:300], repo=repo)
        finally:
            with self._lock:
                self._active.discard(str(m["meeting_id"]))

    def _process(self, m: dict, title: str, repo: Optional[str]) -> dict:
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
        report_path = getattr(s, "saved_path", "") or ""
        kinds = self.actions()
        if repo is not None and "report_pr" not in kinds:
            kinds = ["report_pr", *kinds]
        extra = {"reportId": s.id, **({"reportPath": report_path} if report_path else {})}
        return self._run_actions(m, title, s.id, s.report, kinds, repo, extra)

    # --- les actions du déclencheur « compte-rendu prêt » ---
    def _run_actions(self, m: dict, title: str, report_id: str, report: str, kinds: list[str],
                     repo: Optional[str], extra: dict) -> dict:
        """Chaque action est exécutée et enregistrée à part : l'échec de l'une n'arrête pas
        les suivantes et ne défait pas les précédentes."""
        done: dict[str, dict] = {}
        for kind in (k for k in autos.ACTION_ORDER if k in kinds):
            done[kind] = self._act(m, title, report_id, report, kind, repo)
        pr = done.get("report_pr")
        if pr is not None:
            top = {k: v for k, v in pr.items() if k not in ("at",)}
        else:
            failed = [k for k, v in done.items() if v["status"] in autos.FAILED]
            if failed:
                top = {"status": "error", "message": "; ".join(done[k]["message"] for k in failed)}
            else:
                top = {"status": "done", "message": ", ".join(v["message"] for v in done.values() if v.get("message"))}
        status, message = top.pop("status"), top.pop("message", "")
        return self.record(m, status, message, actions=done, **{**extra, **top})

    def _act(self, m: dict, title: str, report_id: str, report: str, kind: str, repo: Optional[str]) -> dict:
        """Une action ; renvoie son état ({status, message, at, …}), jamais d'exception."""
        w = self.w
        try:
            strict = kind in autos.STRICT_ACTIONS and repo is None
            issues = quality_issues(report, strict=strict)
            if issues:
                why = "contrôle qualité : " + ", ".join(issues)
                w.log("warn", f"{autos.ACTIONS[kind]['label']} de « {title} » à relire ({why})")
                out = {"status": "review", "message": why}
            elif kind == "report_pr":
                with self._publish_lock:
                    out = self._publish(m, report_id, title, repo)
            elif kind == "teams_recap":
                w.propose_meeting_recap(str(m["meeting_id"]), title, autos.recap_text(title, report))
                out = {"status": "drafted", "message": "récapitulatif à relire dans « À relire »"}
            elif kind == "markdown_export":
                previous = (((self.load()["meetings"].get(str(m["meeting_id"])) or {}).get("actions") or {})
                            .get("markdown_export") or {}).get("path")
                from github.publish import slugify
                path, updated = autos.export_markdown(self.export_dir(), str(m["meeting_id"]), title, m.get("date"),
                                                      report, slugify, previous)
                out = {"status": "exported", "message": f"{'export mis à jour' if updated else 'exporté'} : {path.name}",
                       "path": str(path)}
            else:
                out = {"status": "error", "message": f"action inconnue : {kind}"}
        except autos.ExportRefused as e:
            w.log("warn", f"Export Markdown de « {title} » refusé : {e}")
            out = {"status": "error", "message": str(e)[:300]}
        except Exception as e:
            message = getattr(e, "message", None) or str(e) or type(e).__name__
            w.log("warn", f"{autos.ACTIONS.get(kind, {}).get('label', kind)} de « {title} » arrêté : {message}")
            out = {"status": "error", "message": message[:300]}
        return {**out, "at": autos.now_iso()}

    def _publish(self, m: dict, report_id: str, title: str, repo: Optional[str]) -> dict:
        w = self.w
        status = self.github_status()
        plan = (w.github_publish_plan(report_id, status, target_repo=repo) if repo else
                w.github_publish_plan(report_id, status))
        state = plan.get("state") or {}
        if plan.get("blocked"):
            return {"status": "blocked", "message": plan["blocked"]}
        if state.get("exists") or state.get("prUrl"):
            return {"status": "already", "message": state.get("reason") or "déjà publié", "repo": plan["repo"],
                    "url": state.get("prUrl") or state.get("url") or ""}
        if not plan.get("repo"):
            w.log("info", f"Compte-rendu automatique de « {title} » prêt : choisis son dépôt (Réunions › Compte-rendu)")
            return {"status": "repo", "message": "aucun dépôt trouvé pour cette réunion"}
        if not plan.get("repoConfident"):
            w.log("info", f"Compte-rendu automatique de « {title} » prêt pour {plan['repo']} : à confirmer "
                          "(Réunions › Compte-rendu)")
            return {"status": "confirm", "message": f"dépôt deviné, à confirmer : {plan['repo']}", "repo": plan["repo"]}
        out = w.github_publish(report_id, plan["repo"], plan.get("path"), repo is None, status,
                               reviewed_by_user=False)
        pub = out["published"]
        kind = "PR brouillon" if pub.get("draft", repo is None) else "PR prête pour revue"
        return {"status": "published", "message": f"{kind} sur {pub['repo']}", "repo": pub["repo"], "url": pub["url"]}

    # --- un compte-rendu rédigé ou régénéré à la main ---
    def on_report_ready(self, s) -> None:
        """Appelé par `Reports` quand un compte-rendu est prêt. Celui de la chaîne automatique a
        déjà ses actions ; un compte-rendu rédigé ou régénéré depuis Réunions lance ici le
        récapitulatif et l'export (régénéré : l'export existant est mis à jour). La PR reste
        un clic : un compte-rendu écrit à la main n'est jamais publié seul."""
        mid = str(getattr(s, "meeting_id", "") or "")
        if not mid or getattr(s, "automatic", False):
            return
        kinds = [k for k in self.actions() if k != "report_pr"]
        if not kinds:
            return
        with self._lock:
            if mid in self._active:
                return
        threading.Thread(target=self._report_ready, args=(s, kinds), daemon=True, name="trame-report-ready").start()

    def _report_ready(self, s, kinds: list[str]) -> None:
        mid, title = str(s.meeting_id), str(s.title or "Réunion")
        rec = self.load()["meetings"].get(mid)
        date = (rec or {}).get("date") or (m.group(1) if (m := _VTT_DAY.match(Path(str(s.vtt_path)).stem)) else None)
        meeting = {"meeting_id": mid, "title": title, "date": date}
        if rec is None:
            self._run_actions(meeting, title, s.id, s.report, kinds, None, {"reportId": s.id})
            return
        for kind in (k for k in autos.ACTION_ORDER if k in kinds):
            self._set_action(meeting, kind, self._act(meeting, title, s.id, s.report, kind, None))
        with self._lock:
            data = self.load()
            if mid in data["meetings"]:
                # Un nouvel essai part du compte-rendu le plus récent.
                data["meetings"][mid]["reportId"] = s.id
                self._store(data)

    # --- relancer une seule action ---
    def retry(self, meeting_id: str, kind: str, background: bool = True) -> dict:
        """Relance l'action `kind` d'une réunion, si elle est en échec, sans rejouer les
        autres. Renvoie l'état de la réunion (action « running » quand elle part en fond)."""
        if kind not in autos.ACTIONS:
            raise RetryError(422, f"Action inconnue : {kind}.")
        key = f"{meeting_id}|{kind}"
        with self._lock:
            rec = self.load()["meetings"].get(meeting_id)
            if rec is None:
                raise RetryError(404, "Cette réunion n'a pas encore été traitée.")
            state = (rec.get("actions") or {}).get(kind) or {}
            if key in self._active or meeting_id in self._active:
                raise RetryError(409, "Cette action est déjà en cours.")
            if state.get("status") not in autos.RETRYABLE:
                raise RetryError(409, "Seule une action en échec se relance.")
            self._active.add(key)
        m = {"meeting_id": meeting_id, "title": rec.get("title"), "date": rec.get("date")}
        try:
            running = self._set_action(m, kind, {"status": "running", "message": "nouvel essai en cours",
                                                 "at": autos.now_iso()})
            if not background:
                return self._retry(m, kind, rec)
            threading.Thread(target=self._retry, args=(m, kind, rec), daemon=True, name="trame-automation-retry").start()
            return running
        except Exception:
            with self._lock:
                self._active.discard(key)
            raise

    def _retry(self, m: dict, kind: str, rec: dict) -> dict:
        mid, title = str(m["meeting_id"]), str(m.get("title") or "Réunion")
        try:
            report_id, report = self._report_of(rec)
            if not report:
                out = {"status": "error", "at": autos.now_iso(),
                       "message": "compte-rendu introuvable (Trame a redémarré ?) : régénère-le depuis Réunions"}
            elif kind == "report_pr" and not report_id:
                out = {"status": "error", "at": autos.now_iso(),
                       "message": "Trame a redémarré depuis la rédaction : régénère le compte-rendu depuis Réunions"}
            else:
                # Un clic dans Réunions avait fixé le dépôt : le nouvel essai garde cette cible.
                out = self._act(m, title, report_id, report, kind, rec.get("launchRepo") or None)
            self.w.log("info", f"{autos.ACTIONS[kind]['label']} de « {title} » relancé : {out['status']}")
            return self._set_action(m, kind, out, announce=True)
        finally:
            with self._lock:
                self._active.discard(f"{mid}|{kind}")

    def _report_of(self, rec: dict) -> tuple[str, str]:
        """(id de session, texte) du compte-rendu ; le fichier .md enregistré après un redémarrage."""
        rid = str(rec.get("reportId") or "")
        if rid:
            try:
                s = self.w.reports.get(rid)
                if s.report:
                    return rid, s.report
            except Exception:
                pass
        path = rec.get("reportPath")
        if path:
            try:
                return "", Path(path).read_text(encoding="utf-8")
            except OSError:
                pass
        return "", ""

    def _set_action(self, m: dict, kind: str, state: dict, announce: bool = False) -> dict:
        mid = str(m["meeting_id"])
        with self._lock:
            data = self.load()
            rec = data["meetings"].get(mid)
            if rec is None:
                return {}
            rec["actions"] = {**(rec.get("actions") or {}), kind: state}
            if kind == "report_pr" and state["status"] != "running":
                # L'écran Réunions lit l'état de la PR à plat.
                rec.update({k: v for k, v in state.items() if k != "at"})
            data["meetings"][mid] = rec
            self._store(data)
        notify = getattr(self.w, "announce_report", None)
        if announce and callable(notify):
            notify(mid, {**rec, "at": state.get("at")})
        return {"meetingId": mid, **rec}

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
