"""Rappels du calendrier : 15 min avant un événement, puis à l'heure où il commence."""
import json
from datetime import datetime, timedelta, timezone

import pytest

import event_alerts
from watcher import Watcher


@pytest.fixture(autouse=True)
def no_background_loop(monkeypatch):
    """Les tests appellent eux-mêmes le passage des rappels."""
    monkeypatch.setattr(Watcher, "EVENT_ALERT_EVERY", 9999)


START = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)


def ev(start=START, **kw):
    return {"id": "e1", "subject": "Point hebdo", "start": start.isoformat().replace("+00:00", "Z"),
            "end": (start + timedelta(minutes=30)).isoformat(), **kw}


def kinds(events, now, done=()):
    return [n.kind for n in event_alerts.due(events, now, set(done))]


@pytest.mark.parametrize("offset,expected", [
    (timedelta(minutes=-15, seconds=-1), []),
    (timedelta(minutes=-15), ["soon"]),
    (timedelta(seconds=-1), ["soon"]),   # ajouté ou lu tard : prévenir quand même
    (timedelta(0), ["start"]),
    (timedelta(minutes=5), []),          # sortie de veille : trop tard pour « ça commence »
])
def test_reminder_window(offset, expected):
    assert kinds([ev()], START + offset) == expected


@pytest.mark.parametrize("change", [{"cancelled": True}, {"all_day": True}, {"response": "Declined"}, {"start": None}])
def test_no_reminder_for_events_not_attended_or_without_time(change):
    assert kinds([{**ev(), **change}], START) == []


def test_moved_event_is_reminded_again_and_same_event_in_two_calendars_once():
    first = event_alerts.due([ev(), ev(id="google:1", subject="Point  Hebdo")], START, set())
    assert len(first) == 1
    later = START + timedelta(hours=1)
    assert kinds([ev(later)], later, {first[0].id}) == ["start"]


def test_engine_publishes_each_reminder_once_and_survives_an_agenda_failure(make_client):
    client, watcher, driver = make_client()
    now = datetime.now().astimezone().replace(microsecond=0)
    start = now + timedelta(minutes=15)
    driver.can_read_calendar = True
    driver.calendar_events = lambda first, last: [ev(start.astimezone(timezone.utc))]
    notices = lambda: [n["kind"] for n in client.get("/api/state").json()["event_notices"]]
    assert watcher.refresh_event_agenda(now)
    watcher.event_alert_tick(now)
    watcher.event_alert_tick(now + timedelta(seconds=2))
    assert notices() == ["soon"]

    def down(first, last):
        raise RuntimeError("Teams absent")
    driver.calendar_events = down
    assert not watcher.refresh_event_agenda(now)
    watcher.event_alert_tick(start)
    assert notices() == ["start", "soon"]


def test_only_the_chosen_calendars_are_read(make_client):
    client, watcher, driver = make_client()
    now = datetime.now().astimezone()
    driver.can_read_calendar = True
    driver.calendar_events = lambda first, last: [ev(now, subject="Teams")]
    watcher.google_events = lambda first, last: [ev(now, subject="Google")]
    titles = {}
    for source in ("outlook", "google", "both"):
        assert client.put("/api/settings", json={"ui": {"calendar_source": source}}).status_code == 200
        watcher.refresh_event_agenda(now)
        watcher.state.event_notices, watcher._alerts_done = [], {}
        watcher.event_alert_tick(now)
        titles[source] = {n["title"] for n in client.get("/api/state").json()["event_notices"]}
    assert titles == {"outlook": {"Teams"}, "google": {"Google"}, "both": {"Teams", "Google"}}


def test_choice_is_kept_without_losing_other_keys(make_client, fresh_home):
    client, watcher, driver = make_client()
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {})["cle_inconnue"] = "gardée"
    path.write_text(json.dumps(cfg), encoding="utf-8")
    watcher.cfg.setdefault("ui", {})["cle_inconnue"] = "gardée"
    body = {"ui": {"event_alerts": False, "event_notification_sound": "off"}}
    assert client.put("/api/settings", json=body).status_code == 200
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert (ui["event_alerts"], ui["event_notification_sound"]) == (False, "off")
    assert json.loads(path.read_text(encoding="utf-8"))["ui"]["cle_inconnue"] == "gardée"
    now = datetime.now().astimezone()
    driver.can_read_calendar = True
    driver.calendar_events = lambda first, last: [ev(now)]
    watcher.refresh_event_agenda(now)
    watcher.event_alert_tick(now)
    assert client.get("/api/state").json()["event_notices"] == []
