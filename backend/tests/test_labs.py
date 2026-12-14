"""Réglages › Labs : drapeaux, Ma journée, Quand joindre."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta

import labs
import settings as settingsmod
from drivers.mock import MockTeamsDriver
from models import Surface

# Jeudi 10 décembre 2026, jour ouvré.
DAY = date(2026, 12, 10)


def at(h: int, m: int = 0, s: int = 0, day: date = DAY) -> datetime:
    return datetime(day.year, day.month, day.day, h, m, s)


def feed(store: labs.LabsStore, start: datetime, minutes: int, mine=None, others=None, my_day=True, reach=False):
    """Une lecture toutes les 20 s, comme la boucle de présence."""
    for i in range(minutes * 3):
        store.record(start + timedelta(seconds=20 * i), mine, others or {}, my_day, reach)


# --- réglages ---

def test_labs_are_off_by_default():
    s = settingsmod.from_config({})
    assert s.labs.my_day is False and s.labs.reach_times is False
    assert s.labs.morning_brief is False


def test_labs_save_keeps_keys_it_does_not_know():
    cfg = {"labs": {"my_day": True, "future_trial": {"x": 1}}, "ui": {"theme": "light"}}
    out, merged = settingsmod.apply(cfg, settingsmod.SettingsPatch(labs=settingsmod.LabsPatch(reach_times=True)))
    assert out["labs"] == {
        "my_day": True, "reach_times": True, "morning_brief": False, "future_trial": {"x": 1},
    }
    assert merged.labs.my_day and merged.labs.reach_times
    assert out["ui"]["theme"] == "light"


def test_morning_brief_toggle_preserves_other_labs_settings():
    cfg = {"labs": {"my_day": True, "reach_times": True, "future_trial": {"x": 1}}}
    for enabled in (True, False):
        patch = settingsmod.SettingsPatch(labs=settingsmod.LabsPatch(morning_brief=enabled))
        cfg, saved = settingsmod.apply(cfg, patch)
        assert saved.labs.morning_brief is enabled
        assert settingsmod.from_config(cfg).labs.morning_brief is enabled
        assert cfg["labs"] == {
            "my_day": True, "reach_times": True, "morning_brief": enabled, "future_trial": {"x": 1},
        }


def test_another_section_save_keeps_labs():
    cfg = {"labs": {"my_day": True, "reach_times": True}}
    out, _ = settingsmod.apply(cfg, settingsmod.SettingsPatch(ui=settingsmod.UiPatch(theme="light")))
    assert out["labs"]["my_day"] is True and out["labs"]["reach_times"] is True


def test_hand_edited_labs_values_fall_back_to_off():
    s = settingsmod.from_config({"labs": {"my_day": "yes", "reach_times": 1}})
    assert s.labs.my_day is False and s.labs.reach_times is False
    assert settingsmod.from_config({"labs": "oops"}).labs.my_day is False


# --- Ma journée ---

def test_my_day_summary(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    feed(store, at(8, 30), 45, mine="available")    # concentration 8:30–9:15
    feed(store, at(9, 15), 60, mine="in_meeting")   # réunion
    feed(store, at(10, 15), 10, mine="away")        # pause
    feed(store, at(10, 25), 20, mine="busy")        # trop court pour une plage de concentration
    feed(store, at(10, 45), 15, mine="in_call")
    # Trame arrêté de 11:00 à 14:00 : un trou, pas une plage.
    feed(store, at(14, 0), 40, mine="dnd")
    summary = labs.my_day_summary(store.segments(), DAY)

    assert summary["first_at"] == "08:30"
    assert summary["last_at"].startswith("14:3")
    assert summary["meetings"]["count"] == 2
    assert 74 * 60 <= summary["meetings"]["seconds"] <= 75 * 60
    assert [f["start"] for f in summary["focus"]] == ["08:30", "14:00"]
    assert summary["by_category"]["pause"] >= 9 * 60
    # Le trou de midi n'est compté nulle part.
    assert summary["observed_seconds"] < 4 * 3600
    assert summary["timeline"][0] == {"start": "08:30", "end": "09:15", "presence": "available"}


def test_my_day_keeps_only_its_own_day(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    feed(store, at(9, day=DAY - timedelta(days=1)), 30, mine="available")
    feed(store, at(9), 30, mine="busy")
    summary = labs.my_day_summary(store.segments(), DAY)
    assert set(summary["by_state"]) == {"busy"}


def test_my_day_ignores_others_and_survives_a_restart(tmp_path):
    path = tmp_path / "labs.json"
    store = labs.LabsStore(path)
    feed(store, at(9), 10, mine="available", others={"dm1": "busy"})
    store.save(force=True)
    again = labs.LabsStore(path)
    assert again.segments() and again.reach() == {}
    assert "dm1" not in path.read_text(encoding="utf-8")


def test_old_days_are_dropped(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    feed(store, at(9, day=DAY - timedelta(days=labs.MY_DAY_DAYS + 2)), 5, mine="available")
    feed(store, at(9), 5, mine="available")
    assert all(s.date() == DAY for s, _, _ in store.segments())


# --- Quand joindre ---

def test_reach_profile_finds_good_hours(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    feed(store, at(9), 60, others={"dm1": "available"}, my_day=False, reach=True)
    feed(store, at(10), 60, others={"dm1": "available"}, my_day=False, reach=True)
    feed(store, at(11), 60, others={"dm1": "in_meeting"}, my_day=False, reach=True)
    profile = labs.reach_profile(store.reach()["dm1"])
    assert profile["best"] == [[9, 11]]
    by_hour = {h["hour"]: h["ratio"] for h in profile["hours"]}
    assert by_hour[9] == 1.0 and by_hour[11] == 0.0 and by_hour[15] is None


def test_reach_keeps_no_dates_nor_timeline(tmp_path):
    path = tmp_path / "labs.json"
    store = labs.LabsStore(path)
    feed(store, at(9), 30, others={"dm1": "available"}, my_day=False, reach=True)
    store.save(force=True)
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["my_day"]["segments"] == []
    assert set(saved["reach"]["people"]["dm1"]) == {"9"}  # une heure, deux compteurs, aucune date


def test_reach_skips_weekends_and_out_of_office(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    saturday = DAY + timedelta(days=2)
    feed(store, at(9, day=saturday), 30, others={"dm1": "available"}, my_day=False, reach=True)
    feed(store, at(9), 30, others={"dm2": "ooo"}, my_day=False, reach=True)
    assert store.reach() == {}


def test_reach_fades_old_days(tmp_path):
    store = labs.LabsStore(tmp_path / "labs.json")
    feed(store, at(9), 60, others={"dm1": "available"}, my_day=False, reach=True)
    first = store.reach()["dm1"]["9"][1]
    feed(store, at(9, day=DAY + timedelta(days=1)), 1, others={"dm1": "busy"}, my_day=False, reach=True)
    assert store.reach()["dm1"]["9"][1] < first


# --- moteur ---

class FixedPresence(MockTeamsDriver):
    def __init__(self, seen):
        super().__init__(interval=9999)
        self.seen = seen

    def presence(self):
        return dict(self.seen)


def _dm(watcher):
    return next(w for w in watcher.state.watchlist if w.surface == Surface.dm and not w.is_self)


def test_nothing_is_recorded_while_labs_are_off(make_client):
    client, watcher, driver = make_client(driver=FixedPresence({}))
    driver.seen = {_dm(watcher).thread_id: "available"}
    watcher.apply_presence()
    assert watcher.labs.reach() == {} and watcher.labs.segments() == []
    assert client.get("/api/labs/reach-times").status_code == 409
    assert client.get("/api/labs/my-day").status_code == 409


def test_reach_times_api_and_turning_it_off_erases(make_client):
    client, watcher, driver = make_client(driver=FixedPresence({}))
    dm = _dm(watcher)
    driver.seen = {dm.thread_id: "available"}
    assert client.put("/api/settings", json={"labs": {"reach_times": True}}).json()["settings"]["labs"]["reach_times"]
    watcher.apply_presence()
    start = at(9)
    for i in range(3 * 30):
        watcher.record_labs(start + timedelta(seconds=20 * i))
    people = client.get("/api/labs/reach-times").json()["people"]
    assert [p["thread_id"] for p in people] == [dm.thread_id]
    assert people[0]["name"] == dm.display_name

    client.put("/api/settings", json={"labs": {"reach_times": False}})
    assert watcher.labs.reach() == {}


def test_my_day_api(make_client):
    client, watcher, _ = make_client(driver=FixedPresence({}))
    client.put("/api/settings", json={"labs": {"my_day": True}})
    watcher.state.my_presence = "available"
    for i in range(3 * 10):
        watcher.record_labs(at(9) + timedelta(seconds=20 * i))
    body = client.get(f"/api/labs/my-day?day={DAY.isoformat()}").json()
    assert body["summary"]["first_at"] == "09:00"
    assert client.get("/api/labs/my-day?day=hier").status_code == 422
