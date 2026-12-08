from datetime import datetime, timedelta, timezone

import pytest

import presence
import watcher as engine


NOW = datetime(2026, 12, 8, 10, tzinfo=timezone.utc)
MEETING = {"start": NOW.isoformat(), "end": (NOW + timedelta(hours=1)).isoformat(), "show_as": "busy"}


def test_meeting_boundaries_and_idle_priority():
    assert presence.automatic_choice([MEETING], NOW - timedelta(seconds=1), 299, 5) is None
    assert presence.automatic_choice([MEETING], NOW, 300, 5) == "busy"
    assert presence.automatic_choice([MEETING], NOW + timedelta(hours=1), 300, 5) == "away"
    assert presence.automatic_choice([], NOW, 3600, 0) is None
    assert presence.automatic_choice([], NOW, None, 5) is None


@pytest.mark.parametrize("fields", [
    {"all_day": True}, {"cancelled": True}, {"response": "Declined"}, {"show_as": "free"},
    {"show_as": "tentative"}, {"show_as": "oof"}, {"start": "invalid"},
])
def test_appointments_that_do_not_block_presence(fields):
    assert presence.automatic_choice([{**MEETING, **fields}], NOW, 0, 5) is None


def test_watcher_updates_only_on_transitions_and_releases_its_status(make_client, monkeypatch):
    _, watcher, driver = make_client()
    calls = []

    def update(choice, expiry, previous):
        calls.append((choice, previous))
        owned = {"availability": choice.title(), "expiry": expiry} if choice else None
        return {"ok": True, "owned": owned}

    class Clock(datetime):
        current = NOW

        @classmethod
        def now(cls, tz=None):
            return cls.current.astimezone(tz)

    idle = 301
    monkeypatch.setattr(engine, "datetime", Clock)
    monkeypatch.setattr(engine, "idle_seconds", lambda: idle)
    monkeypatch.setattr(driver, "can_read_calendar", True, raising=False)
    monkeypatch.setattr(driver, "calendar_events", lambda *_: [MEETING], raising=False)
    monkeypatch.setattr(driver, "set_automatic_status", update, raising=False)

    watcher._refresh_automatic_status()
    assert calls == [("busy", None)]
    busy = watcher._automatic_status
    Clock.current += timedelta(seconds=10)
    watcher._refresh_automatic_status()
    assert calls == [("busy", None)]
    Clock.current = NOW + timedelta(hours=1)
    watcher._refresh_automatic_status()
    assert calls[-1] == ("away", busy)
    away = watcher._automatic_status
    idle = 0
    watcher._refresh_automatic_status()
    assert calls[-1] == (None, away)
    assert watcher._automatic_status is None
