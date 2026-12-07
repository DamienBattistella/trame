"""Archivage des conversations : âge de la dernière activité et règles de protection.

Rien n'est supprimé : une conversation archivée quitte seulement les sections principales
de Trame, et revient d'elle-même au premier message reçu, comme un chat masqué de Teams.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Iterable, Optional

# Choix proposés dans Réglages › Conversations ; 0 : jamais d'archivage automatique.
AFTER_DAYS = (0, 7, 14, 30, 90)

_TIME = re.compile(r"^\d{1,2}:\d{2}$")
_DAY_MONTH = re.compile(r"^(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?$")
_WEEKDAYS = {
    "lun": 0, "mar": 1, "mer": 2, "jeu": 3, "ven": 4, "sam": 5, "dim": 6,
    "mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6,
}


def label_date(label: Optional[str], today: date) -> Optional[date]:
    """Jour de la dernière activité d'après l'heure que Teams affiche dans sa liste :
    « 09:31 » (aujourd'hui), « Hier », « mar. » (cette semaine), « 25/11 », « 25/11/25 ».
    None quand le libellé ne dit rien de sûr : on n'archive jamais sur une supposition."""
    text = (label or "").strip().casefold().rstrip(".")
    if not text:
        return None
    if _TIME.match(text):
        return today
    if text in ("hier", "yesterday"):
        return today - timedelta(days=1)
    head = text[:3]
    if head in _WEEKDAYS and text.isalpha():
        back = (today.weekday() - _WEEKDAYS[head]) % 7 or 7
        return today - timedelta(days=back)
    m = _DAY_MONTH.match(text)
    if not m:
        return None
    day, month, year = int(m.group(1)), int(m.group(2)), m.group(3)
    try:
        if year:
            y = int(year)
            return date(y + 2000 if y < 100 else y, month, day)
        # Sans année, une date « à venir » est celle de l'an dernier.
        year = today.year - ((month, day) > (today.month, today.day))
        return date(year, month, day)
    except ValueError:
        return None


def label_timestamp(label: Optional[str], now: datetime) -> Optional[int]:
    """Horodatage en millisecondes d'un libellé lu dans la liste Teams."""
    day = label_date(label, now.date())
    if day is None:
        return None
    text = (label or "").strip()
    if _TIME.fullmatch(text):
        hour, minute = map(int, text.split(":"))
        if hour >= 24 or minute >= 60:
            return None
        return int(now.replace(hour=hour, minute=minute, second=0, microsecond=0).timestamp() * 1000)
    return int(datetime.combine(day, datetime.min.time(), now.tzinfo).timestamp() * 1000)


def newer_in_list(old_label: Optional[str], archived_on: Optional[date], new_label: Optional[str], today: date) -> bool:
    """La liste Teams montre une activité plus récente qu'à l'archivage. Les libellés sont
    relatifs au jour où on les lit (« 14:32 », puis « Hier », puis « 25/11 ») : on compare
    donc les jours, pas les textes. Le même jour, seule une autre heure compte.
    Libellé ou date d'archivage illisible : on retombe sur la comparaison des textes."""
    was, now = (old_label or "").strip(), (new_label or "").strip()
    old = label_date(was, archived_on) if archived_on else None
    new = label_date(now, today)
    if old is None or new is None:
        return was != now
    return new > old or (new == old and bool(_TIME.match(now)) and now != was)


def last_activity(label: Optional[str], seen: Optional[datetime], now: datetime) -> Optional[date]:
    """Le plus récent de ce que Teams affiche et de ce que Trame a vu passer."""
    days = [d for d in (label_date(label, now.date()), seen.date() if seen else None) if d is not None]
    return max(days) if days else None


def protected(thread_id: str, *, favorites: Iterable[str], drafts: Iterable[str], follow_ups: Iterable[str],
              auto: bool) -> Optional[str]:
    """Pourquoi l'archivage automatique doit laisser cette conversation, ou None.
    Une conversation en mode Auto n'est jamais coupée en silence."""
    if thread_id in set(favorites):
        return "favori"
    if thread_id in set(drafts):
        return "réponse à relire"
    if thread_id in set(follow_ups):
        return "relance en cours"
    if auto:
        return "mode Auto"
    return None


def is_stale(activity: Optional[date], after_days: int, today: date) -> bool:
    """Sans activité depuis au moins after_days jours. Jamais quand l'âge est inconnu."""
    return bool(after_days) and activity is not None and (today - activity).days >= after_days
