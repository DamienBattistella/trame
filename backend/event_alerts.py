"""Rappels du calendrier : 15 minutes avant un événement, puis à l'heure où il commence.

Logique pure : le `Watcher` relit l'agenda (Teams, Google) et appelle `due` toutes les
quelques secondes ; l'interface transforme chaque avis en notification Windows, ou en
message dans Trame quand sa fenêtre est au premier plan.

On part des événements bruts, pas de leur découpage par jour : un événement qui passe
minuit ne « commence » qu'une fois.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Iterable, Optional

import meeting as meetingmod
from models import EventNotice

LEAD = timedelta(minutes=15)
# Poste sorti de veille, agenda lu tard : passé ce délai, « ça commence » n'est plus vrai.
GRACE = timedelta(minutes=5)


def _moment(value: Any, now: datetime) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(now.tzinfo)
    except (TypeError, ValueError):
        return None


def due(events: Iterable[dict], now: datetime, done: set[str]) -> list[EventNotice]:
    """Les rappels à donner maintenant (`now` avec fuseau), sans ceux déjà donnés (`done`).

    Ni événement annulé, ni sur la journée, ni invitation refusée. L'heure de début fait
    partie de l'identifiant : un événement déplacé est rappelé à sa nouvelle heure. Le même
    événement lu dans deux agendas (même titre, même heure) ne donne qu'un rappel."""
    out: list[EventNotice] = []
    seen = set(done)
    for e in events:
        if e.get("cancelled") or e.get("all_day") or str(e.get("response") or "").lower().startswith("declin"):
            continue
        start = _moment(e.get("start"), now)
        if start is None or not (start - LEAD <= now < start + GRACE):
            continue
        kind = "soon" if now < start else "start"
        title = str(e.get("subject") or "").strip() or ("Privé" if e.get("private") else "Occupé")
        key = f"{kind}|{int(start.timestamp())}|{' '.join(title.casefold().split())}"
        if key in seen:
            continue
        seen.add(key)
        end = _moment(e.get("end"), now)
        out.append(EventNotice(id=key, kind=kind, title=title, start=start.isoformat(),
                               end=end.isoformat() if end else None, location=str(e.get("location") or ""),
                               join_url=meetingmod.join_url(e.get("join_url")) or ""))
    return out
