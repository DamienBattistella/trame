"""Réunions pour le serveur MCP : pagination, historique d'une série, transcription par pages.

Logique pure (rien n'est lu dans Teams ici) : `mcp_server` lui passe la liste des réunions
gardée sur le poste (`transcripts.load_meetings`) et les comptes-rendus connus.
"""
from __future__ import annotations

from typing import Any, Callable, Iterable, Optional

import transcripts as transcriptsmod
from github import publish as ghpublish

HISTORY_LIMIT = 10
HISTORY_MAX = 50
TRANSCRIPT_LIMIT = 40
TRANSCRIPT_MAX = 200


def bounds(offset: Any, limit: Any, default: int, maximum: int) -> tuple[int, int]:
    """offset et limit d'un appel MCP, ramenés dans leurs bornes (jamais d'erreur)."""
    try:
        off = max(0, int(offset or 0))
    except (TypeError, ValueError):
        off = 0
    try:
        lim = int(limit) if limit not in (None, "") else default
    except (TypeError, ValueError):
        lim = default
    return off, max(1, min(maximum, lim))


def pagination(offset: int, limit: int, returned: int, total: int) -> dict:
    """{offset, limit, returned, total, next_offset} ; next_offset absent (None) = fin."""
    following = offset + returned
    return {"offset": offset, "limit": limit, "returned": returned, "total": total,
            "next_offset": following if returned and following < total else None}


def series_of(raw: str) -> tuple[str, str]:
    """(conversation de la série, carte de l'occurrence ou "") d'un meeting_id, ou d'un
    chat_id seul (l'id de conversation d'un événement de get_calendar)."""
    raw = str(raw or "").strip()
    if "#" in raw:
        return transcriptsmod.split_meeting_id(raw)
    if not raw or len(raw) > 700:
        raise transcriptsmod.TranscriptError("meeting_id invalide : prends-le dans list_meetings ou get_calendar.")
    return raw, ""


def history(known: Iterable[dict], meeting_id: str, offset: Any = 0, limit: Any = None,
            saved: Callable[[dict], Optional[str]] = lambda m: None,
            reports: Callable[[list[dict]], dict[str, list[dict]]] = lambda page: {}) -> dict:
    """Les occurrences précédentes d'une réunion, les plus récentes d'abord.

    Même série = même conversation de réunion (toutes les occurrences d'une réunion
    récurrente la partagent) ; s'y ajoutent, marquées `match="title"`, les réunions qui portent
    le titre d'une occurrence de la série mais se tiennent dans une autre conversation
    (invitations envoyées une à une).
    Avec un meeting_id, seules les occurrences antérieures à celle-ci ; avec un chat_id seul,
    toutes. `saved(m)` rend le chemin du .vtt déjà sur le poste ; `reports(page)` les
    comptes-rendus connus, par meeting_id (appelé pour la page seulement)."""
    thread_id, mid = series_of(meeting_id)
    items = [m for m in known if m.get("meeting_id")]
    current = next((m for m in items if m.get("thread_id") == thread_id and str(m.get("mid")) == mid), None) if mid else None
    title = (current or {}).get("title") or next((m.get("title") for m in items if m.get("thread_id") == thread_id), "")
    # Les titres de toute la série : une occurrence renommée garde le lien avec les autres.
    keys = {ghpublish.title_key(m.get("title") or "") for m in items if m.get("thread_id") == thread_id}
    keys = {k for k in keys | {ghpublish.title_key(title)} if k}

    def when(m: dict) -> tuple:
        return (m.get("date") or "", m.get("start") or "", str(m.get("mid") or ""))

    picked = []
    for m in items:
        if m.get("thread_id") == thread_id:
            how = "series"
        elif ghpublish.title_key(m.get("title") or "") in keys:
            how = "title"
        else:
            continue
        if current is not None and (m is current or when(m) >= when(current)):
            continue
        picked.append((m, how))
    picked.sort(key=lambda p: when(p[0]), reverse=True)
    off, lim = bounds(offset, limit, HISTORY_LIMIT, HISTORY_MAX)
    page = picked[off:off + lim]
    found = reports([m for m, _ in page]) if page else {}
    meetings = [{
        "meeting_id": m["meeting_id"], "title": m.get("title") or "", "date": m.get("date"),
        "start": m.get("start"), "end": m.get("end"), "organizer": m.get("organizer") or "", "match": how,
        "transcript": {"available": bool(m.get("transcript")), "saved_path": saved(m) if m.get("transcript") else None},
        "reports": found.get(m["meeting_id"], []),
    } for m, how in page]
    return {"meeting_id": str(meeting_id), "series": thread_id, "title": title, "meetings": meetings,
            "pagination": pagination(off, lim, len(meetings), len(picked))}


def transcript_page(cues: list, offset: Any = 0, limit: Any = None) -> dict:
    """Une page de prises de parole d'une transcription (cues de `transcripts.parse_vtt`)."""
    off, lim = bounds(offset, limit, TRANSCRIPT_LIMIT, TRANSCRIPT_MAX)
    page = cues[off:off + lim]
    return {"entries": [{"index": off + i, "start": transcriptsmod.format_timestamp(c.start)[:8],
                         "speaker": c.speaker, "text": c.text} for i, c in enumerate(page)],
            "speakers": sorted({c.speaker for c in cues if c.speaker}),
            "pagination": pagination(off, lim, len(page), len(cues))}


def find(known: Iterable[dict], meeting_id: str) -> Optional[dict]:
    """La réunion de la liste gardée, ou None (même réponse pour un id illisible ou inconnu)."""
    try:
        thread_id, mid = transcriptsmod.split_meeting_id(str(meeting_id or ""))
    except transcriptsmod.TranscriptError:
        return None
    return next((m for m in known if m.get("thread_id") == thread_id and str(m.get("mid")) == mid), None)


def detail(m: dict, saved_path: Optional[str], speakers: list[str], reports: list[dict]) -> dict:
    """Le détail léger d'une réunion, sans le texte de la transcription."""
    return {"meeting_id": m["meeting_id"], "title": m.get("title") or "", "date": m.get("date"), "when": m.get("when") or "",
            "start": m.get("start"), "end": m.get("end"), "chat": m.get("chat") or "", "series": m.get("thread_id"),
            "organizer": m.get("organizer") or "", "speakers": speakers,
            "transcript": {"available": bool(m.get("transcript")), "saved_path": saved_path},
            "reports": reports}
