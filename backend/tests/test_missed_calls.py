from datetime import datetime


def test_new_missed_calls_are_announced_once_in_the_api(make_client, monkeypatch):
    client, watcher, driver = make_client()
    now = datetime(2026, 12, 8, 11)
    monkeypatch.setattr(watcher, "_missed_calls_since", now.isoformat())
    historical = {"direction": "incoming", "missed": True, "at": "2026-12-08T10:58:00", "with": "Camille"}
    missed = {**historical, "id": "123", "at": "2026-12-08T11:00:00", "with": "Alex"}
    accepted = {**missed, "at": "2026-12-08T11:00:01", "missed": False}
    stale = {**missed, "at": "2026-12-08T10:45:00"}
    activity = {"activity": [], "calls": [], "errors": {"calls": "indisponible"}}
    monkeypatch.setattr(driver, "teams_activity", lambda *_: activity)

    watcher._check_missed_calls(now)
    activity.update(calls=[historical], errors={})
    watcher._check_missed_calls(now)
    assert client.get("/api/state").json()["missed_call_notices"] == []

    activity["calls"] = [accepted, missed, historical, stale]
    later = now.replace(minute=1)
    watcher._check_missed_calls(later)
    activity["calls"] = []
    watcher._check_missed_calls(later)
    activity["calls"] = [{**missed, "thread_id": "chat-with-alex"}]
    watcher._check_missed_calls(later)

    notices = client.get("/api/state").json()["missed_call_notices"]
    assert [notice["caller"] for notice in notices] == ["Alex"]
