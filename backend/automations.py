"""Automatisations de réunion : des déclencheurs, et pour chacun des actions empilées.

Le catalogue est ici ; les réglages (quelles actions sont allumées) vivent dans la section
`automations` de config.json (`settings.AutomationsSettings`) et l'état de chaque exécution,
action par action, dans %APPDATA%\\Trame\\auto_reports.json (`autoreport.AutoReporter`).

Règles reprises d'anarlog (docs/automations.mdx) :
- chaque action garde l'état de sa dernière exécution, avec une erreur courte ;
- une action en échec se relance seule, sans rejouer celles qui ont réussi ;
- l'export refuse d'écraser un fichier qui appartient à une autre réunion (ou à rien) ;
- régénérer un compte-rendu met à jour l'export existant au lieu d'en créer un second.

Rien ne part dans Teams : le récapitulatif est déposé en brouillon dans « À relire ».
"""
from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path
from typing import Optional

# --- le catalogue -------------------------------------------------------------------------

# Ordre de la chaîne : chaque déclencheur dit quand ses actions partent.
TRIGGERS: dict[str, str] = {
    "before_meeting": "Avant la réunion",
    "meeting_ended": "Réunion terminée",
    "transcript_ready": "Transcription disponible",
    "report_ready": "Compte-rendu prêt",
}

# Les actions du premier lot partent toutes quand le compte-rendu est prêt (rédigé par le
# skill meeting-report une fois la transcription disponible), dans cet ordre.
ACTIONS: dict[str, dict] = {
    "report_pr": {"trigger": "report_ready", "label": "Pull request du compte-rendu"},
    "teams_recap": {"trigger": "report_ready", "label": "Récapitulatif en brouillon dans Teams"},
    "markdown_export": {"trigger": "report_ready", "label": "Export Markdown"},
}
ACTION_ORDER: tuple[str, ...] = tuple(ACTIONS)

# États d'une action. « running » ne survit pas à un redémarrage.
OK = {"published", "already", "drafted", "exported"}
WAITING = {"confirm", "repo", "review"}  # attend un geste de l'utilisateur dans Réunions
FAILED = {"error", "blocked", "stopped"}
RETRYABLE = FAILED

# Le compte-rendu n'est publiable en PR que s'il passe le contrôle strict ; les autres actions
# (brouillon à relire, fichier local) se contentent du contrôle de base.
STRICT_ACTIONS = {"report_pr"}


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


# --- état d'exécution : migration du format d'avant (une ligne par réunion) ----------------

_PR_FIELDS = ("status", "message", "at", "repo", "url")
_PR_STATUSES = {"published", "already", "confirm", "repo", "blocked"}


def migrate_record(rec: dict) -> dict:
    """Ancien enregistrement (statut de la PR à plat) → même enregistrement, plus `actions`.
    Rien n'est retiré : les anciens champs restent lus par l'écran Réunions."""
    if not isinstance(rec, dict):
        return {}
    if isinstance(rec.get("actions"), dict):
        return rec
    out = dict(rec)
    actions: dict[str, dict] = {}
    if rec.get("status") in _PR_STATUSES or rec.get("repo") or rec.get("url"):
        actions["report_pr"] = {k: rec[k] for k in _PR_FIELDS if k in rec}
    out["actions"] = actions
    return out


def migrate_state(data: dict) -> dict:
    """auto_reports.json d'avant les automatisations → version 2, sans rien perdre."""
    data = dict(data) if isinstance(data, dict) else {}
    meetings = data.get("meetings")
    meetings = meetings if isinstance(meetings, dict) else {}
    data["meetings"] = {mid: migrate_record(rec) for mid, rec in meetings.items() if isinstance(rec, dict)}
    data["version"] = 2
    return data


def failed_actions(rec: dict) -> list[str]:
    return [k for k in ACTION_ORDER if (rec.get("actions") or {}).get(k, {}).get("status") in RETRYABLE]


# --- brouillon Teams : le récapitulatif --------------------------------------------------

_SECTION = re.compile(r"^(#{1,4})\s+(.*)$")
_KEEP = re.compile(r"d[ée]cision|action|à faire|a faire|prochaines? [ée]tapes?|suites?|next steps?|todo|r[ée]sum[ée]|synth[èe]se",
                   re.IGNORECASE)
RECAP_MAX = 3500


def recap_text(title: str, report: str) -> str:
    """Le récapitulatif posté en brouillon : le titre, puis les sections résumé, décisions et
    actions du compte-rendu. Sans elles, le début du compte-rendu."""
    lines = (report or "").strip().splitlines()
    kept: list[str] = []
    keep = False
    for line in lines:
        m = _SECTION.match(line)
        if m:
            keep = bool(_KEEP.search(m.group(2)))
            if keep:
                kept.append(f"**{m.group(2).strip()}**")
            continue
        if keep:
            kept.append(line)
    body = "\n".join(kept).strip()
    if not body:
        body = "\n".join(l for l in lines if not _SECTION.match(l)).strip()
    head = f"Récapitulatif de la réunion « {title or 'Réunion'} »"
    text = f"{head}\n\n{body}".strip()
    if len(text) > RECAP_MAX:
        text = text[: RECAP_MAX - 1].rstrip() + "…"
    return text


# --- export Markdown ---------------------------------------------------------------------

EXPORT_DIR = "Comptes-rendus"
ID_KEY = "trame_meeting_id"
_FRONT = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.DOTALL)


class ExportRefused(Exception):
    """Le fichier visé existe et n'appartient pas à cette réunion."""


def export_name(date: Optional[str], title: str, slugify) -> str:
    return f"{(date or '').strip() or 'sans-date'}-{slugify(title) or 'compte-rendu'}.md"


def owner_of(text: str) -> Optional[str]:
    """La réunion d'un fichier exporté par Trame (en-tête), None pour un fichier étranger."""
    m = _FRONT.match(text or "")
    if not m:
        return None
    for line in m.group(1).splitlines():
        key, _, value = line.partition(":")
        if key.strip() == ID_KEY:
            return value.strip().strip('"') or None
    return None


def export_body(meeting_id: str, title: str, date: Optional[str], report: str) -> str:
    safe_title = (title or "Réunion").replace('"', "'").replace("\n", " ")
    return (f'---\n{ID_KEY}: "{meeting_id}"\ntitle: "{safe_title}"\ndate: "{date or ""}"\n'
            f'exported_at: "{now_iso()}"\n---\n\n{(report or "").strip()}\n')


def export_markdown(folder: Path, meeting_id: str, title: str, date: Optional[str], report: str, slugify,
                    previous: Optional[str] = None) -> tuple[Path, bool]:
    """Écrit le compte-rendu dans `folder`. Renvoie (chemin, mis_à_jour).

    - Un export précédent de la même réunion (`previous`) est mis à jour sur place, même si le
      titre a changé : régénérer ne crée pas de second fichier.
    - Un fichier existant qui n'est pas l'export de cette réunion n'est jamais écrasé.
    """
    target: Optional[Path] = None
    if previous:
        p = Path(previous)
        try:
            if p.is_file() and owner_of(p.read_text(encoding="utf-8", errors="replace")) == meeting_id:
                target = p
        except OSError:
            target = None
    if target is None:
        target = Path(folder) / export_name(date, title, slugify)
    updated = False
    if target.exists():
        try:
            owner = owner_of(target.read_text(encoding="utf-8", errors="replace"))
        except OSError as e:
            raise ExportRefused(f"{target.name} illisible : {e.strerror or e}")
        if owner != meeting_id:
            who = "une autre réunion" if owner else "un fichier qui n'est pas un export de Trame"
            raise ExportRefused(f"{target.name} existe déjà et appartient à {who} : rien n'a été écrasé. "
                                "Renomme ou déplace ce fichier, puis réessaie.")
        updated = True
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(export_body(meeting_id, title, date, report))
    os.replace(tmp, target)
    return target, updated
