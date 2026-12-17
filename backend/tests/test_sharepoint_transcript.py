"""Transcription d'une réunion lue sur SharePoint / Stream dans la page : troisième voie, entre
Graph et la page. Ordre des voies, occurrence, nettoyage de ce que la page rend, voie rapportée."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

import config as cfgmod
import transcripts as t
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver, clean_sp_shapes, clean_sp_transcript
from test_calendar import CHAN_JOIN, CHAN_THREAD, JOIN, MEET, calendar_driver, chan_event, ev
from test_mcp import _call, _enable

MID = "1795003480000"
ENTRIES = [{"speaker": "Ana Martin", "time": "00:00:01", "text": "Bonjour"},
           {"speaker": "Marc Dupont", "time": "00:00:05", "text": "On commence"}]
JWT = "eyJhbGciOiJub25lIn0.eyJhdWQiOiJodHRwczovL2NvbnRvc28ifQ.c2lnbmF0dXJl"


@pytest.fixture
def transcripts_dir(tmp_path, monkeypatch):
    """Jamais le vrai dossier Documents dans les tests."""
    folder = tmp_path / "Transcriptions"
    monkeypatch.setattr(t, "default_dir", lambda: folder)
    return folder


# --- Nettoyage de ce que la page rend ---------------------------------------------------------
def test_clean_keeps_only_turns_and_a_count():
    out = clean_sp_transcript({
        "ok": True, "recordings": 2, "url": "https://contoso.sharepoint.com/x.mp4", "token": JWT, "driveId": "b!x",
        "entries": [
            {"speaker": " Ana  Martin ", "time": "00:00:01", "text": "Bonjour\n à tous", "driveId": "b!x"},
            {"speaker": "Marc", "time": "pas une heure", "text": "Sans horodatage lisible"},
            {"speaker": "Marc", "time": "00:00:09", "text": ""},
            {"speaker": "", "time": "00:00:10", "text": "Sans personne"},
            {"speaker": "Marc", "time": "00:00:11", "text": f"voici {JWT}"},
            {"speaker": 3, "time": "00:00:12", "text": "Nom qui n'en est pas un"},
            {"speaker": "Marc", "time": "00:00:13", "text": {"x": 1}},
            "x", None,
        ],
    })
    assert out == {"ok": True, "recordings": 2, "entries": [
        {"speaker": "Ana Martin", "time": "00:00:01", "text": "Bonjour à tous"},
        {"speaker": "Marc", "time": "", "text": "Sans horodatage lisible"},
    ]}
    assert clean_sp_transcript({"ok": True, "entries": ENTRIES})["recordings"] == 1
    assert clean_sp_transcript({"ok": True, "entries": []}) == {"ok": False, "reason": "empty", "error": "transcription vide"}
    assert clean_sp_transcript({"ok": True, "entries": "x"})["reason"] == "empty"
    assert clean_sp_transcript({"ok": "yes", "entries": ENTRIES})["ok"] is False
    assert clean_sp_transcript(None) == {"ok": False, "reason": "error", "error": "réponse illisible de la page"}
    assert clean_sp_transcript([ENTRIES])["ok"] is False


def test_clean_failure_keeps_a_known_reason_and_one_scrubbed_line():
    out = clean_sp_transcript({"ok": False, "reason": "denied", "status": 403, "retry_in_s": 0,
                               "error": f"SharePoint refuse l'accès (HTTP 403)\nAuthorization: Bearer {JWT}",
                               "url": "https://contoso.sharepoint.com/x"})
    assert out == {"ok": False, "reason": "denied", "status": 403, "error": "SharePoint refuse l'accès (HTTP 403)"}
    leak = clean_sp_transcript({"ok": False, "reason": "token", "error": f"refus pour Bearer {JWT} et {JWT}"})
    assert JWT not in json.dumps(leak) and "eyJ" not in leak["error"]
    assert clean_sp_transcript({"ok": False, "reason": "<script>", "error": 5})["reason"] == "error"
    assert clean_sp_transcript({"ok": False, "reason": ["x"]})["reason"] == "error"
    throttled = clean_sp_transcript({"ok": False, "reason": "throttled", "status": 429, "retry_in_s": 120, "error": "x"})
    assert throttled["retry_in_s"] == 120 and throttled["status"] == 429
    assert "status" not in clean_sp_transcript({"ok": False, "reason": "error", "status": "200 OK"})


def test_clean_shapes_keeps_structure_and_drops_anything_else():
    raw = {
        "ok": True, "turns": 4, "token": JWT,
        "chat": {"status": 200, "messages": 12, "secret": "x",
                 "recordings": [{"tags": ["URIObject", "a", "https://contoso.sharepoint.com/x", 5],
                                 "attrs": {"a": ["href", "une valeur"], "https://x": ["href"]},
                                 "status": "success", "link": "href", "sharepoint": True, "call_id": True,
                                 "url": "https://contoso.sharepoint.com/x.mp4"}, "x"],
                 "occurrence": {"end": True, "start": True, "call_id": False, "by_call": "oui", "recordings": 1, "refused": 0}},
        "item": {"status": 200, "shape": {"id": "str(34)", "parentReference": {"driveId": "str(66)", "name": "Ana Martin"},
                                         "b!driveSecret": "str(3)", "video": {"width": "number"}}},
        "list": {"status": 200, "total": 2, "visible": 1,
                 "shape": {"value": {"array": 2, "item": {"id": "str(36)", "createdDateTime": "str:9999-99-99T99:99:99Z",
                                                         "isVisible": "boolean"}, "optional": ["isVisible", "une valeur"]}}},
        "content": {"status": 403, "reason": "denied", "error": f"refus {JWT}", "shape": "Ana Martin"},
    }
    out = clean_sp_shapes(raw)
    assert out == {
        "ok": True, "turns": 4,
        "chat": {"status": 200, "messages": 12,
                 "recordings": [{"tags": ["URIObject", "a"], "attrs": {"a": ["href"]}, "status": "success", "link": "href",
                                 "sharepoint": True, "call_id": True}],
                 "occurrence": {"end": True, "start": True, "call_id": False, "by_call": False, "recordings": 1, "refused": 0}},
        "item": {"status": 200, "shape": {"id": "str(34)", "parentReference": {"driveId": "str(66)", "name": None},
                                         "video": {"width": "number"}}},
        "list": {"status": 200, "total": 2, "visible": 1,
                 "shape": {"value": {"array": 2, "item": {"id": "str(36)", "createdDateTime": "str:9999-99-99T99:99:99Z",
                                                         "isVisible": "boolean"}, "optional": ["isVisible"]}}},
        "content": {"status": 403, "reason": "denied", "error": "refus {…}", "shape": None},
    }
    text = json.dumps(out, ensure_ascii=False)
    for secret in (JWT, "sharepoint.com", "Ana Martin", "une valeur", "driveSecret"):
        assert secret not in text
    assert clean_sp_shapes("x") == {"ok": False, "error": "réponse illisible de la page"}
    assert clean_sp_shapes({"ok": False, "error": "sonde en panne"})["error"] == "sonde en panne"


# --- Pont : conversation de la réunion, occurrence, op envoyée à la page ---------------------
def bridge(monkeypatch, answer):
    d = WebBridgeDriver()
    calls = []

    def rpc(op, timeout=None, **args):
        calls.append((op, args))
        return answer

    monkeypatch.setattr(d, "_rpc", rpc)
    return d, calls


def test_bridge_sends_the_teams_conversation_and_the_end_of_call_message(monkeypatch):
    d, calls = bridge(monkeypatch, {"ok": True, "entries": ENTRIES, "recordings": 1, "url": "https://contoso.sharepoint.com/x"})
    assert d.transcript_sharepoint("title-" + MEET, MID) == {"ok": True, "entries": ENTRIES, "recordings": 1}
    assert d.transcript_sharepoint("chan:" + CHAN_THREAD, MID)["ok"]
    d.chat_aliases["name:Ana Martin"] = "19:aaa_bbb@unq.gbl.spaces"
    assert d.transcript_sharepoint("name:Ana Martin", MID)["ok"]
    assert calls == [("sptranscript", {"thread": MEET, "mid": MID}),
                     ("sptranscript", {"thread": CHAN_THREAD, "mid": MID}),
                     ("sptranscript", {"thread": "19:aaa_bbb@unq.gbl.spaces", "mid": MID})]
    # Pas de conversation Teams connue, pas de fin d'appel : rien n'est demandé à la page.
    for thread_id, mid in (("name:Inconnu", MID), ("title-" + MEET, "abc"), ("title-" + MEET, ""), ("title-48:notes", MID),
                           ("chan:19:canal42@thread.tacv2", MID), ("chan:" + MEET, MID), ("title-" + MEET, "12")):
        assert d.transcript_sharepoint(thread_id, mid)["reason"] == "not_found"
    assert len(calls) == 3
    assert "sptranscript" in d._QUIET_OPS and "sptranscriptshape" in d._QUIET_OPS and "transcript" not in d._QUIET_OPS


def test_bridge_shapes_probe_is_cleaned(monkeypatch):
    d, calls = bridge(monkeypatch, {"ok": True, "turns": 3, "chat": {"status": 200, "messages": 4}, "token": JWT})
    assert d.sharepoint_transcript_shapes("title-" + MEET, MID) == {"ok": True, "turns": 3, "chat": {"status": 200, "messages": 4}}
    assert calls == [("sptranscriptshape", {"thread": MEET, "mid": MID})]
    assert d.sharepoint_transcript_shapes("name:Inconnu", MID)["ok"] is False and len(calls) == 1


# --- WebApiDriver : entrées, voie rapportée ------------------------------------------------
class Page:
    def __init__(self, sharepoint, page=None):
        self.sharepoint, self.page = sharepoint, page or {"ok": True, "entries": ENTRIES, "complete": True}
        self.asked, self._names = [], {"title-" + MEET: "Weekly Hexaflux"}

    def transcript_sharepoint(self, thread_id, mid):
        self.asked.append(("sharepoint", thread_id, mid))
        if isinstance(self.sharepoint, Exception):
            raise self.sharepoint
        return self.sharepoint

    def meeting_transcript(self, thread_id, mid, probe=False):
        self.asked.append(("page", thread_id, mid))
        return self.page


def test_web_api_reports_the_sharepoint_route():
    d = WebApiDriver(Page({"ok": True, "entries": ENTRIES, "recordings": 1}))
    assert d.routes()["transcript"]["tried"] is False
    assert d.meeting_transcript_sharepoint("title-" + MEET, MID) == {"ok": True, "entries": ENTRIES, "complete": True}
    route = d.routes()["transcript"]
    assert route["via"] == "api" and route["tried"] and "SharePoint" in route["reason"]
    # Plusieurs enregistrements pour l'occurrence : un seul est lu, relecture dite incomplète.
    several = WebApiDriver(Page({"ok": True, "entries": ENTRIES, "recordings": 2}))
    assert several.meeting_transcript_sharepoint("title-" + MEET, MID)["complete"] is False


def test_web_api_failure_names_sharepoint_on_the_page_route():
    page = Page({"ok": False, "reason": "no_recording", "error": "pas d'enregistrement terminé pour cette occurrence"})
    d = WebApiDriver(page)
    assert d.meeting_transcript_sharepoint("title-" + MEET, MID)["reason"] == "no_recording"
    assert d.routes()["transcript"]["tried"] is False  # un échec ne dit pas « api »
    assert d.meeting_transcript("title-" + MEET, MID)["ok"]
    route = d.routes()["transcript"]
    assert route["via"] == "page" and route["reason"] == "repli sur la page Teams (SharePoint : no_recording)"
    # La raison ne colle qu'à cette lecture-là.
    d.meeting_transcript("title-" + MEET, MID)
    assert d.routes()["transcript"]["reason"] == "repli sur la page Teams"
    d.meeting_transcript_sharepoint("title-" + MEET, MID)
    d.meeting_transcript("title-" + MEET, "1795009999999")
    assert d.routes()["transcript"]["reason"] == "repli sur la page Teams"


def test_web_api_turns_a_crash_or_an_empty_answer_into_a_failure():
    crash = WebApiDriver(Page(RuntimeError("Teams intégré : pas de réponse à « sptranscript ».")))
    res = crash.meeting_transcript_sharepoint("title-" + MEET, MID)
    assert res["ok"] is False and res["reason"] == "error" and "pas de réponse" in res["error"]
    hollow = WebApiDriver(Page({"ok": True, "entries": [{"speaker": "Ana", "time": "00:00:01", "text": "   "}], "recordings": 1}))
    assert hollow.meeting_transcript_sharepoint("title-" + MEET, MID)["reason"] == "empty"
    assert hollow.routes()["transcript"]["tried"] is False

    class Bare:
        pass

    assert WebApiDriver(Bare()).meeting_transcript_sharepoint("title-" + MEET, MID)["ok"] is False


# --- Moteur : ordre Graph → SharePoint → page ---------------------------------------------
def routed(graph=None, sharepoint=None, page=None, join=JOIN):
    """Un pilote dont les trois voies notent leur passage dans `driver.order`."""
    recap = {"thread_id": "title-" + MEET, "chat": "Weekly Hexaflux", "mid": MID, "title": "Weekly Hexaflux",
             "when": "mercredi 25 novembre 2026 09:00 - 10:00", "transcript": True}
    if join:
        recap["join_url"] = join
    driver = calendar_driver([ev()], [recap])
    driver.order, driver.recap = [], recap

    def meeting_transcript_graph(join_url, at=0):
        driver.order.append(("graph", join_url, at))
        return graph or {"ok": False, "reason": "graph_denied", "error": "HTTP 403"}

    def meeting_transcript_sharepoint(thread_id, mid):
        driver.order.append(("sharepoint", thread_id, mid))
        if isinstance(sharepoint, Exception):
            raise sharepoint
        return sharepoint or {"ok": False, "reason": "no_recording", "error": "pas d'enregistrement"}

    def meeting_transcript(thread_id, mid, probe=False):
        driver.order.append(("page", thread_id, mid))
        return page or {"ok": True, "title": "Weekly Hexaflux", "when": "mercredi 25 novembre 2026 09:00 - 10:00",
                        "entries": [{"speaker": "Page", "time": "00:00:01", "text": "Repli"}], "complete": True}

    driver.meeting_transcript_graph = meeting_transcript_graph
    driver.meeting_transcript_sharepoint = meeting_transcript_sharepoint
    driver.meeting_transcript = meeting_transcript
    return driver


def save(make_client, driver, thread_id="title-" + MEET, mid=MID, calendar=True):
    client, watcher, _d = make_client(driver=driver)
    if calendar:
        client.get("/api/calendar", params={"start": "2026-11-23", "end": "2026-11-29"})
    return client, watcher, client.post("/api/meetings/transcript", json={"thread_id": thread_id, "mid": mid})


def steps(driver):
    return [s[0] for s in driver.order]


def test_graph_first_then_nothing_else(make_client, transcripts_dir):
    driver = routed(graph={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, driver)
    assert res.status_code == 200 and steps(driver) == ["graph"]


def test_sharepoint_after_graph_and_before_the_page(make_client, transcripts_dir):
    driver = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, driver)
    saved = res.json()
    assert saved["ok"] and saved["name"] == "2026-11-25 Weekly Hexaflux.vtt", saved
    assert driver.order == [("graph", JOIN, int(MID)), ("sharepoint", "title-" + MEET, MID)]  # la page n'est pas touchée
    text = Path(saved["path"]).read_text(encoding="utf-8")
    assert "<v Ana Martin>Bonjour</v>" in text and "<v Marc Dupont>On commence</v>" in text
    assert saved["cues"] == 2 and saved["complete"] is True and saved["speakers"] == ["Ana Martin", "Marc Dupont"]
    t.parse_vtt(text)  # le même .vtt que les autres voies : relu par le moteur


def test_sharepoint_without_a_meeting_link(make_client, transcripts_dir):
    """« Réunion maintenant », appel d'un groupe : pas de lien de réunion, Graph n'est pas demandé."""
    driver = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True}, join="")
    client, watcher, _d = make_client(driver=driver)
    watcher._keep_meetings(cfgmod._home(), [driver.recap])
    res = client.post("/api/meetings/transcript", json={"thread_id": "title-" + MEET, "mid": MID})
    assert res.status_code == 200, res.text
    assert steps(driver) == ["sharepoint"]


def test_page_stays_the_last_fallback(make_client, transcripts_dir):
    driver = routed()
    _c, _w, res = save(make_client, driver)
    assert res.status_code == 200 and steps(driver) == ["graph", "sharepoint", "page"]
    assert "<v Page>Repli</v>" in Path(res.json()["path"]).read_text(encoding="utf-8")
    # Une panne de la voie SharePoint ne coûte que cette voie.
    broken = routed(sharepoint=RuntimeError("pont coupé"))
    _c, _w, res = save(make_client, broken)
    assert res.status_code == 200 and steps(broken) == ["graph", "sharepoint", "page"]


def test_page_failure_is_reported_as_before(make_client, transcripts_dir):
    driver = routed(page={"ok": False, "reason": "none"})
    _c, _w, res = save(make_client, driver)
    assert res.status_code == 404 and "Pas de transcription" in res.json()["error"]
    assert steps(driver) == ["graph", "sharepoint", "page"]


def test_sharepoint_is_not_asked_without_a_known_occurrence(make_client, transcripts_dir):
    # Réunion absente de la liste gardée (ni titre ni créneau pour nommer le .vtt) : la page.
    driver = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, driver, calendar=False)
    assert res.status_code == 200 and steps(driver) == ["page"]
    # Autre occurrence de la même conversation, inconnue elle aussi : le lien de la série sert à
    # Graph (comme avant), SharePoint n'est pas demandé.
    other = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, other, mid="1795609999000")
    assert steps(other) == ["graph", "page"]
    # Carte sans id de message : pas d'occurrence à retrouver sur le service de chat.
    odd = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, odd, mid="carte-1")
    assert "sharepoint" not in steps(odd)


def test_several_recordings_make_the_reading_incomplete(make_client, transcripts_dir):
    driver = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": False})
    _c, _w, res = save(make_client, driver)
    assert res.json()["complete"] is False


def test_empty_sharepoint_entries_never_make_a_file(make_client, transcripts_dir):
    driver = routed(sharepoint={"ok": True, "entries": [], "complete": True}, page={"ok": False, "reason": "none"})
    _c, _w, res = save(make_client, driver)
    assert res.status_code == 404 and not transcripts_dir.exists()


def test_screen_share_allows_the_api_routes_and_refuses_the_page(make_client, transcripts_dir):
    driver = routed(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    driver.is_screen_sharing = lambda: True
    _c, watcher, res = save(make_client, driver)
    assert res.status_code == 200 and steps(driver) == ["graph", "sharepoint"]
    assert watcher.state.screen_sharing is True
    blocked = routed()
    blocked.is_screen_sharing = lambda: True
    _c, _w, res = save(make_client, blocked)
    assert res.status_code == 409 and "Partage d'écran" in res.json()["error"]
    assert steps(blocked) == ["graph", "sharepoint"]  # la page n'est jamais ouverte


# --- Réunions de canal : pas de page, SharePoint entre Graph et le refus ---------------------
def channel(graph=None, sharepoint=None):
    recap = {"thread_id": "chan:" + CHAN_THREAD, "chat": "Revue d'équipe", "mid": MID, "title": "Revue d'équipe",
             "when": "jeudi 26 novembre 2026 10:00 - 11:00", "transcript": False, "join_url": CHAN_JOIN}
    driver = calendar_driver([chan_event()], [recap])
    driver.order = []

    def meeting_transcript_graph(join_url, at=0):
        driver.order.append(("graph", join_url, at))
        return graph or {"ok": False, "reason": "graph_denied", "error": "HTTP 403"}

    def meeting_transcript_sharepoint(thread_id, mid):
        driver.order.append(("sharepoint", thread_id, mid))
        return sharepoint or {"ok": False, "reason": "denied", "error": "HTTP 403"}

    def meeting_transcript(thread_id, mid, probe=False):
        driver.order.append(("page", thread_id, mid))
        return {"ok": False, "reason": "not_found"}

    driver.meeting_transcript_graph = meeting_transcript_graph
    driver.meeting_transcript_sharepoint = meeting_transcript_sharepoint
    driver.meeting_transcript = meeting_transcript
    return driver


def test_channel_meeting_reads_sharepoint_when_graph_refuses(make_client, transcripts_dir):
    driver = channel(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, driver, thread_id="chan:" + CHAN_THREAD)
    saved = res.json()
    assert saved["ok"] and saved["name"] == "2026-11-26 Revue d'équipe.vtt", saved
    assert driver.order == [("graph", CHAN_JOIN, int(MID)), ("sharepoint", "chan:" + CHAN_THREAD, MID)]


def test_channel_meeting_keeps_the_graph_refusal_when_sharepoint_has_nothing(make_client, transcripts_dir):
    driver = channel()
    _c, _w, res = save(make_client, driver, thread_id="chan:" + CHAN_THREAD)
    assert res.status_code == 403 and "Graph" in res.json()["error"]
    assert steps(driver) == ["graph", "sharepoint"]  # jamais la page pour une réunion de canal


def test_channel_meeting_never_seen_in_the_calendar_asks_nothing(make_client, transcripts_dir):
    # Lien inconnu (réunion jamais vue dans le Calendrier) : rien n'est demandé, même message qu'avant.
    unknown = channel(sharepoint={"ok": True, "entries": ENTRIES, "complete": True})
    _c, _w, res = save(make_client, unknown, thread_id="chan:" + CHAN_THREAD, calendar=False)
    assert res.status_code == 404 and "Calendrier" in res.json()["error"] and unknown.order == []


# --- Diagnostic ------------------------------------------------------------------------------
def test_diagnose_adds_the_sharepoint_probe_only_when_asked(make_client, transcripts_dir):
    driver = routed()
    asked = []
    driver.sharepoint_transcript_shapes = lambda thread_id, mid: asked.append((thread_id, mid)) or {"ok": True, "turns": 2}
    client, _watcher, _d = make_client(driver=driver)
    token = _enable(client)

    def diag(args):
        r = _call(client, token, "tools/call", {"name": "diagnose_teams", "arguments": args}).json()
        return json.loads(r["result"]["content"][0]["text"])

    assert "sharepoint_transcript" not in diag({})
    # Aucune réunion gardée : rien n'est demandé à la page.
    assert diag({"sharepoint_transcript": "latest"})["sharepoint_transcript"]["ok"] is False and asked == []
    client.get("/api/calendar", params={"start": "2026-11-23", "end": "2026-11-29"})
    assert diag({"sharepoint_transcript": "latest"})["sharepoint_transcript"] == {"ok": True, "turns": 2}
    assert diag({"sharepoint_transcript": t.meeting_id("title-" + MEET, MID)})["sharepoint_transcript"]["ok"] is True
    assert diag({"sharepoint_transcript": "title-inconnue#1"})["sharepoint_transcript"]["ok"] is False
    assert asked == [("title-" + MEET, MID)] * 2
