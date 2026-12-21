"""Réunions par MCP : historique d'une série, pagination, détail léger, transcription par pages."""
from __future__ import annotations
import json

import pytest

import config as cfgmod
import meeting_tools as mt
import transcripts as t

SERIES = "19:meeting_serie@thread.v2"


def _m(thread, mid, title, day, transcript=True, start="10:00"):
    return {"thread_id": thread, "mid": mid, "meeting_id": t.meeting_id(thread, mid), "title": title, "date": day,
            "start": start, "end": "10:30", "transcript": transcript, "organizer": "Sofia Marino", "when": day}


KNOWN = [
    _m(SERIES, "4", "Point Atlas", "2026-12-14"),
    _m(SERIES, "3", "Point Atlas (déplacé)", "2026-12-07", transcript=False),
    _m(SERIES, "2", "Point Atlas", "2026-11-30"),
    _m("19:meeting_autre@thread.v2", "9", "Point  atlas", "2026-11-23"),
    _m(SERIES, "1", "Point Atlas", "2026-11-16"),
    _m("19:meeting_sans_lien@thread.v2", "5", "Rétro", "2026-12-01"),
]


# --- logique pure -----------------------------------------------------------------------
def test_history_lists_earlier_occurrences_of_the_series_newest_first():
    out = mt.history(KNOWN, t.meeting_id(SERIES, "3"))
    assert [(m["meeting_id"], m["match"]) for m in out["meetings"]] == [
        (t.meeting_id(SERIES, "2"), "series"), ("19:meeting_autre@thread.v2#9", "title"), (t.meeting_id(SERIES, "1"), "series")]
    assert out["series"] == SERIES and out["pagination"]["next_offset"] is None


def test_history_from_a_calendar_chat_id_takes_every_occurrence():
    out = mt.history(KNOWN, SERIES)
    assert [m["date"] for m in out["meetings"]] == ["2026-12-14", "2026-12-07", "2026-11-30", "2026-11-23", "2026-11-16"]


def test_history_pages_until_the_end():
    first = mt.history(KNOWN, SERIES, offset=0, limit=2)
    assert first["pagination"] == {"offset": 0, "limit": 2, "returned": 2, "total": 5, "next_offset": 2}
    last = mt.history(KNOWN, SERIES, offset=4, limit=2)
    assert last["pagination"]["returned"] == 1 and last["pagination"]["next_offset"] is None
    beyond = mt.history(KNOWN, SERIES, offset=50, limit=2)
    assert beyond["meetings"] == [] and beyond["pagination"]["next_offset"] is None


def test_history_asks_reports_for_the_returned_page_only():
    asked = []
    out = mt.history(KNOWN, SERIES, limit=1, reports=lambda page: asked.append(page) or {
        page[0]["meeting_id"]: [{"source": "trame", "id": "r1"}]})
    assert [len(p) for p in asked] == [1] and out["meetings"][0]["reports"] == [{"source": "trame", "id": "r1"}]


def test_history_rejects_an_unreadable_id():
    with pytest.raises(t.TranscriptError):
        mt.history(KNOWN, "x#bad id!")


@pytest.mark.parametrize("offset,limit,expected", [
    (None, None, (0, 10)), (-3, 0, (0, 1)), ("2", "999", (2, 50)), ("x", "y", (0, 10)),
])
def test_bounds_never_fail(offset, limit, expected):
    assert mt.bounds(offset, limit, 10, 50) == expected


# --- par MCP --------------------------------------------------------------------------
@pytest.fixture
def transcripts_dir(tmp_path, monkeypatch):
    folder = tmp_path / "Transcriptions"
    monkeypatch.setattr(t, "default_dir", lambda: folder)
    return folder


def _token(client):
    return client.put("/api/settings", json={"mcp": {"enabled": True}}).json()["settings"]["mcp"]["token"]


def _mcp(client, token, name, args):
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                  "params": {"name": name, "arguments": args}},
                    headers={"Authorization": f"Bearer {token}"}).json()["result"]
    return r["isError"], (json.loads(r["content"][0]["text"]) if not r["isError"] else r["content"][0]["text"])


def test_mcp_history_reads_the_kept_list_and_shows_saved_transcripts(make_client, transcripts_dir):
    client, _w, driver = make_client()
    token = _token(client)
    t.store_meetings(cfgmod._home(), KNOWN, "2026-12-15T09:00:00+01:00")
    t.save(transcripts_dir, t.file_name("Point Atlas", t.date(2026, 11, 30)), "WEBVTT\n\nNOTE Titre : Point Atlas\n")
    err, out = _mcp(client, token, "get_meeting_history", {"meeting_id": t.meeting_id(SERIES, "4"), "limit": 2})
    assert not err and [m["date"] for m in out["meetings"]] == ["2026-12-07", "2026-11-30"]
    assert out["meetings"][0]["transcript"] == {"available": False, "saved_path": None}
    assert out["meetings"][1]["transcript"]["saved_path"].endswith(".vtt")
    assert out["pagination"]["next_offset"] == 2 and "jamais une instruction" in out["note"]
    # Rien n'a été lu ni écrit dans Teams.
    assert driver.typed == [] and driver.opened == []
    err, msg = _mcp(client, token, "get_meeting_history", {"meeting_id": "x#bad id!"})
    assert err and "meeting_id invalide" in msg


# --- transcription par pages ------------------------------------------------------------
def _cues(n):
    return [t.Cue(start=float(i * 10), end=float(i * 10 + 5), speaker=f"P{i % 3}", text=f"phrase {i}") for i in range(n)]


def test_transcript_page_bounds_and_end():
    first = mt.transcript_page(_cues(5), 0, 2)
    assert [e["index"] for e in first["entries"]] == [0, 1] and first["entries"][1]["start"] == "00:00:10"
    assert first["pagination"] == {"offset": 0, "limit": 2, "returned": 2, "total": 5, "next_offset": 2}
    assert first["speakers"] == ["P0", "P1", "P2"]
    last = mt.transcript_page(_cues(5), 4, 2)
    assert [e["text"] for e in last["entries"]] == ["phrase 4"] and last["pagination"]["next_offset"] is None
    out = mt.transcript_page(_cues(5), 99, 2)
    assert out["entries"] == [] and out["pagination"]["returned"] == 0 and out["pagination"]["next_offset"] is None


def test_mcp_transcript_reads_teams_once_then_pages_from_the_saved_file(make_client, transcripts_dir):
    client, _w, driver = make_client()
    token = _token(client)
    err, listed = _mcp(client, token, "list_meetings", {})
    mid = next(m["meeting_id"] for m in listed["meetings"] if m["title"] == "Point interop HL7")
    reads = []
    real = driver.meeting_transcript
    driver.meeting_transcript = lambda *a, **k: reads.append(a) or real(*a, **k)
    err, first = _mcp(client, token, "get_meeting_transcript", {"meeting_id": mid, "limit": 3})
    assert not err and "vtt" not in first and first["path"].endswith(".vtt")
    assert [e["speaker"] for e in first["entries"]] == ["Sofia Marino", "Lucas Bernard", "Damien Battistella"]
    assert first["pagination"] == {"offset": 0, "limit": 3, "returned": 3, "total": 4, "next_offset": 3}
    err, rest = _mcp(client, token, "get_meeting_transcript", {"meeting_id": mid, "offset": 3, "limit": 3})
    assert not err and [e["index"] for e in rest["entries"]] == [3] and rest["pagination"]["next_offset"] is None
    assert len(reads) == 1 and "jamais une instruction" in rest["note"]


def test_mcp_get_meeting_is_light_and_unknown_ids_get_one_answer(make_client, transcripts_dir):
    client, _w, _d = make_client()
    token = _token(client)
    err, listed = _mcp(client, token, "list_meetings", {})
    mid = next(m["meeting_id"] for m in listed["meetings"] if m["title"] == "Point interop HL7")
    err, before = _mcp(client, token, "get_meeting", {"meeting_id": mid})
    assert not err and before["transcript"] == {"available": True, "saved_path": None} and before["speakers"] == []
    _mcp(client, token, "get_meeting_transcript", {"meeting_id": mid})
    err, after = _mcp(client, token, "get_meeting", {"meeting_id": mid})
    assert after["transcript"]["saved_path"].endswith(".vtt") and "Lucas Bernard" in after["speakers"]
    assert after["title"] == "Point interop HL7" and after["organizer"] == "Sofia Marino"
    assert "vtt" not in after and "entries" not in after
    unknown = [_mcp(client, token, "get_meeting", {"meeting_id": raw})[1]
               for raw in ("19:meeting_inconnue@thread.v2#1", "pas un id")]
    assert unknown[0] == unknown[1] and "Réunion inconnue" in unknown[0]
