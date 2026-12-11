"""Labs : fonctionnalités expérimentales, désactivées par défaut (Réglages › Labs).

Deux essais, nourris par la présence Teams que la boucle de présence lit déjà
(`Watcher.apply_presence`, toutes les 20 s) : rien n'est demandé de plus à Teams.

- **Ma journée** (`my_day`) : ta propre présence, en plages horodatées, gardée
  `MY_DAY_DAYS` jours. La synthèse en tire le temps par état, les réunions et appels,
  les plages de concentration, la première et la dernière présence.
- **Quand joindre** (`reach_times`) : pour chaque personne d'une conversation 1:1,
  une tendance par heure de la journée (part du temps où elle était « Disponible »),
  les jours ouvrés seulement. Ce n'est **pas** un relevé : il n'y a ni date ni plage
  par personne, seulement deux compteurs par heure, atténués chaque jour
  (`REACH_DECAY`) pour que les anciens jours s'effacent d'eux-mêmes.

Approximatif par nature : Trame ne voit la présence que lorsqu'il tourne, et la
présence Teams dit si Teams est ouvert, pas ce que la personne fait. Désactiver un
essai efface ses données (`labs.json` dans le dossier de Trame).
"""
from __future__ import annotations

import json
import os
import threading
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Iterable, Optional

# Deux lectures espacées de plus que ça ne sont pas une même plage (Trame arrêté, PC en veille).
GAP_SECONDS = 90
# Une lecture ne compte jamais plus que ça dans les tendances (même raison).
SAMPLE_MAX_SECONDS = 60
MY_DAY_DAYS = 14
# Chaque nouveau jour ouvré, les compteurs précédents sont multipliés par ce facteur :
# un jour pèse environ deux fois moins au bout de trois jours.
REACH_DECAY = 0.8
REACH_HOURS = range(7, 20)  # 7 h à 19 h 59
# Une heure sans assez de lectures (après atténuation) ne dit rien.
REACH_MIN_SECONDS = 10 * 60
# Part du temps « Disponible » à partir de laquelle une heure est un bon moment.
REACH_GOOD_RATIO = 0.6
FOCUS_MIN_SECONDS = 30 * 60
SAVE_EVERY_SECONDS = 60

# Catégories de la synthèse : réunion, concentration possible, pause, hors ligne.
MEETING = frozenset({"in_meeting", "in_call", "presenting"})
WORKING = frozenset({"available", "busy", "dnd"})
PAUSE = frozenset({"brb", "away"})
OFF = frozenset({"offline", "ooo"})


def _category(presence: str) -> str:
    if presence in MEETING:
        return "meeting"
    if presence in WORKING:
        return "working"
    if presence in PAUSE:
        return "pause"
    return "offline"


def _parse(value: str) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None


class LabsStore:
    """Données des essais Labs, sur disque dans `labs.json`. Fil-sûr."""

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self._segments: list[list] = []  # [début ISO, fin ISO, présence]
        self._reach: dict[str, dict[str, list[float]]] = {}  # thread_id -> heure -> [disponible s, vu s]
        self._reach_day: Optional[str] = None
        self._last_sample: Optional[datetime] = None
        self._dirty = False
        self._saved_at: Optional[datetime] = None
        self._load()

    # --- disque ---
    def _load(self) -> None:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(raw, dict):
            return
        segs = raw.get("my_day", {}).get("segments") if isinstance(raw.get("my_day"), dict) else None
        if isinstance(segs, list):
            self._segments = [list(s) for s in segs if isinstance(s, list) and len(s) == 3
                              and _parse(s[0]) and _parse(s[1]) and isinstance(s[2], str)]
        reach = raw.get("reach") if isinstance(raw.get("reach"), dict) else {}
        people = reach.get("people") if isinstance(reach.get("people"), dict) else {}
        for tid, hours in people.items():
            if not isinstance(hours, dict):
                continue
            kept = {h: [float(v[0]), float(v[1])] for h, v in hours.items()
                    if isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v)}
            if kept:
                self._reach[str(tid)] = kept
        day = reach.get("day")
        self._reach_day = day if isinstance(day, str) else None

    def save(self, force: bool = False, now: Optional[datetime] = None) -> None:
        now = now or datetime.now()
        with self._lock:
            if not self._dirty:
                return
            if not force and self._saved_at and (now - self._saved_at).total_seconds() < SAVE_EVERY_SECONDS:
                return
            data = {"my_day": {"segments": self._segments},
                    "reach": {"day": self._reach_day, "people": self._reach}}
            self._dirty = False
            self._saved_at = now
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.path)
        except OSError:
            with self._lock:
                self._dirty = True

    # --- collecte ---
    def record(self, now: datetime, mine: Optional[str], others: dict[str, Optional[str]],
               my_day: bool, reach_times: bool) -> None:
        """Une lecture de la boucle de présence. `now` est l'heure locale (naïve ou non)."""
        now = now.replace(tzinfo=None, microsecond=0)
        with self._lock:
            elapsed = 0.0
            if self._last_sample is not None:
                elapsed = (now - self._last_sample).total_seconds()
                elapsed = elapsed if 0 < elapsed <= GAP_SECONDS else 0.0
            self._last_sample = now
            if my_day and mine:
                self._record_mine(now, mine)
            if reach_times:
                self._record_reach(now, others, min(elapsed, SAMPLE_MAX_SECONDS))

    def _record_mine(self, now: datetime, mine: str) -> None:
        stamp = now.isoformat(timespec="seconds")
        last = self._segments[-1] if self._segments else None
        if last is not None:
            end = _parse(last[1])
            close = end is not None and 0 <= (now - end).total_seconds() <= GAP_SECONDS and end.date() == now.date()
            if close and last[2] == mine:
                last[1] = stamp
                self._dirty = True
                return
            if close:
                # Le nouvel état commence là où le précédent s'arrête : pas de trou entre les deux.
                last[1] = stamp
        self._segments.append([stamp, stamp, mine])
        cutoff = (now - timedelta(days=MY_DAY_DAYS)).isoformat(timespec="seconds")
        self._segments = [s for s in self._segments if s[1] >= cutoff]
        self._dirty = True

    def _record_reach(self, now: datetime, others: dict[str, Optional[str]], seconds: float) -> None:
        if now.weekday() >= 5:
            return
        today = now.date().isoformat()
        if self._reach_day != today:
            if self._reach_day is not None:
                self._decay()
            self._reach_day = today
            self._dirty = True
        if not seconds or now.hour not in REACH_HOURS:
            return
        hour = str(now.hour)
        for tid, presence in others.items():
            # Absent du bureau : des congés, pas une habitude horaire. Inconnu : rien à compter.
            if not presence or presence == "ooo":
                continue
            cell = self._reach.setdefault(tid, {}).setdefault(hour, [0.0, 0.0])
            if presence == "available":
                cell[0] += seconds
            cell[1] += seconds
            self._dirty = True

    def _decay(self) -> None:
        for tid in list(self._reach):
            hours = {h: [v[0] * REACH_DECAY, v[1] * REACH_DECAY] for h, v in self._reach[tid].items()}
            hours = {h: v for h, v in hours.items() if v[1] >= 30}
            if hours:
                self._reach[tid] = hours
            else:
                del self._reach[tid]

    # --- effacement ---
    def clear_my_day(self) -> None:
        with self._lock:
            if self._segments:
                self._segments = []
                self._dirty = True
        self.save(force=True)

    def clear_reach(self) -> None:
        with self._lock:
            if self._reach or self._reach_day:
                self._reach, self._reach_day = {}, None
                self._dirty = True
        self.save(force=True)

    def clear(self) -> None:
        with self._lock:
            self._segments, self._reach, self._reach_day = [], {}, None
            self._last_sample = None
            self._dirty = True
        self.save(force=True)

    # --- lecture ---
    def segments(self) -> list[tuple[datetime, datetime, str]]:
        with self._lock:
            return [(_parse(s[0]), _parse(s[1]), s[2]) for s in self._segments]  # type: ignore[misc]

    def reach(self) -> dict[str, dict[str, list[float]]]:
        with self._lock:
            return {t: {h: list(v) for h, v in hours.items()} for t, hours in self._reach.items()}


# --- synthèses (logique pure) ---

def _merge_runs(spans: Iterable[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    out: list[tuple[datetime, datetime]] = []
    for start, end in sorted(spans):
        if out and (start - out[-1][1]).total_seconds() <= GAP_SECONDS:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def _hm(d: datetime) -> str:
    return d.strftime("%H:%M")


def my_day_summary(segments: Iterable[tuple[datetime, datetime, str]], day: date) -> dict:
    """La synthèse d'une journée à partir des plages de présence."""
    lo = datetime.combine(day, datetime.min.time())
    hi = lo + timedelta(days=1)
    clipped = [(max(s, lo), min(e, hi), p) for s, e, p in segments if s and e and e > lo and s < hi]
    clipped = [(s, e, p) for s, e, p in clipped if e >= s]
    by_state: dict[str, int] = {}
    by_category = {"meeting": 0, "working": 0, "pause": 0, "offline": 0}
    for s, e, p in clipped:
        secs = int((e - s).total_seconds())
        by_state[p] = by_state.get(p, 0) + secs
        by_category[_category(p)] += secs
    online = [(s, e) for s, e, p in clipped if p not in OFF]
    meetings = [r for r in _merge_runs((s, e) for s, e, p in clipped if p in MEETING) if r[1] > r[0]]
    focus = [r for r in _merge_runs((s, e) for s, e, p in clipped if p in WORKING)
             if (r[1] - r[0]).total_seconds() >= FOCUS_MIN_SECONDS]
    timeline = []
    for s, e, p in clipped:
        if timeline and timeline[-1]["presence"] == p and timeline[-1]["end"] == _hm(s):
            timeline[-1]["end"] = _hm(e)
        else:
            timeline.append({"start": _hm(s), "end": _hm(e), "presence": p})
    return {
        "day": day.isoformat(),
        "observed_seconds": sum(by_category.values()),
        "first_at": _hm(min(s for s, _ in online)) if online else None,
        "last_at": _hm(max(e for _, e in online)) if online else None,
        "by_state": by_state,
        "by_category": by_category,
        "meetings": {"count": len(meetings), "seconds": int(sum((e - s).total_seconds() for s, e in meetings))},
        "focus": [{"start": _hm(s), "end": _hm(e), "seconds": int((e - s).total_seconds())} for s, e in focus],
        "timeline": timeline,
    }


def reach_profile(hours: dict[str, list[float]]) -> dict:
    """Tendance horaire d'une personne : part du temps « Disponible » par heure, et les
    plages où elle est souvent joignable. None pour une heure sans assez de lectures."""
    ratios: list[Optional[float]] = []
    for h in REACH_HOURS:
        avail, seen = hours.get(str(h), [0.0, 0.0])
        ratios.append(round(avail / seen, 2) if seen >= REACH_MIN_SECONDS else None)
    best: list[list[int]] = []
    for i, h in enumerate(REACH_HOURS):
        r = ratios[i]
        if r is None or r < REACH_GOOD_RATIO:
            continue
        if best and best[-1][1] == h:
            best[-1][1] = h + 1
        else:
            best.append([h, h + 1])
    known = sum(1 for r in ratios if r is not None)
    return {"hours": [{"hour": h, "ratio": ratios[i]} for i, h in enumerate(REACH_HOURS)],
            "best": best, "known_hours": known}
