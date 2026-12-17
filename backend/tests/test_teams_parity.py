"""Parité avec Teams : aperçu du dernier message dans la liste, absents du bureau et note de
statut des membres, messages marqués « Important » / « Urgent »."""
from __future__ import annotations

from datetime import datetime, timezone

from drivers.web_api import WebApiDriver, _live_note
from drivers.web_bridge import WebBridgeDriver
from models import Surface, WatchEntity
from tests.test_group_members import ANA, MARC, RosterPage
from tests.test_older_conversations import SHOWN
from tests.test_web_api_list import DM, GRP, NOW, FakePage, row

ME = "8:orgid:me"  # celui que rend FakePage.chat_list


def _last(**k):
    return {"id": str(NOW), "ts": NOW, "user": True, "from": "8:orgid:x", **k}


def test_list_preview_from_the_service_like_teams():
    rows = [row(GRP, "group", NOW - 1000, topic="Projet FHIR", last=_last(sender="Marion Guernoté", text="https://github.com/x/y/issues/1")),
            row(DM, "dm", NOW - 2000, name="Marc Petit", last=_last(sender="Marc Petit", text="ok  pour\nmoi")),
            row("19:mine@thread.v2", "group", NOW - 3000, topic="Équipe", last=_last(**{"from": ME, "text": "c'est parti"})),
            row("19:file@thread.v2", "group", NOW - 4000, topic="Fichiers", last=_last(sender="Ana Lima", text="", files=1)),
            row("19:sys@thread.v2", "group", NOW - 5000, topic="Système", last=_last(user=False, text="Ana a rejoint"))]
    d = WebApiDriver(FakePage([SHOWN], rows))
    got = {e.display_name: e.last_preview for e in d.list_conversations()}
    assert got["Projet FHIR"] == "Marion : https://github.com/x/y/issues/1"
    assert got["Marc Petit"] == "ok pour moi"  # tête-à-tête : le texte seul, espaces repliés
    assert got["Équipe"] == "Toi : c'est parti"
    assert got["Fichiers"] == "Ana : Fichier joint"
    assert got["Système"] is None  # un événement n'est pas un message : rien d'inventé


def test_long_preview_is_cut():
    d = WebApiDriver(FakePage([SHOWN], []))
    out = d._preview_of({"last": _last(text="x" * 500)}, Surface.dm)
    assert len(out) == d.PREVIEW_MAX and out.endswith("…")


def test_page_preview_when_the_service_is_not_there():
    d = WebBridgeDriver()
    rail = [{"label": "Hexagone 10 - Developers 10:43 Isabelle: ok", "id": "title-chat-list-item_19:h10@thread.v2"},
            {"label": "Isabelle Ravet 10:45 merci", "id": "title-chat-list-item_19:ir@unq.gbl.spaces"}]
    d._rpc = lambda op, **_: rail
    got = {e.display_name: e.last_preview for e in d.list_conversations()}
    assert got == {"Hexagone 10 - Developers": "Isabelle : ok", "Isabelle Ravet": "merci"}


def test_engine_keeps_the_preview_but_never_saves_it(make_client):
    _c, watcher, _d = make_client()
    tid = f"title-{GRP}"
    watcher.state.watchlist = [WatchEntity(thread_id=tid, display_name="Projet FHIR", surface=Surface.group, rank=0)]
    watcher._apply_live_list([WatchEntity(thread_id=tid, display_name="Projet FHIR", surface=Surface.group, rank=0, last_preview="Toi : ok")])
    assert watcher.state.watchlist[0].last_preview == "Toi : ok"
    # Un coup d'œil sans aperçu ne l'efface pas.
    watcher._apply_live_list([WatchEntity(thread_id=tid, display_name="Projet FHIR", surface=Surface.group, rank=0)])
    assert watcher.state.watchlist[0].last_preview == "Toi : ok"
    watcher._persist_watchlist()
    assert all("last_preview" not in w for w in watcher.cfg["watchlist"])


class AwayPage(RosterPage):
    def teams_people(self, kind, timeout=15.0, **args):
        if kind == "of":
            return {"ok": True, "people": {
                ANA: {"availability": "Away", "ooo": True, "note": {"message": "En congés jusqu'au 8", "expiry": "2999-01-01T00:00:00Z"}},
                MARC: {"availability": "Available", "note": {"message": "vieille note", "expiry": "2000-01-01T00:00:00Z"}}}}
        return {"ok": True, "photos": {}}


def test_members_carry_out_of_office_and_live_note():
    d = WebApiDriver(AwayPage([SHOWN], []))
    by = {m["name"]: m for m in d.conversation_members("title-19:grp@thread.v2")["members"]}
    assert by["Ana Lima"]["ooo"] and by["Ana Lima"]["presence"] == "ooo" and by["Ana Lima"]["note"] == "En congés jusqu'au 8"
    assert not by["Marc Petit"]["ooo"] and by["Marc Petit"]["note"] == ""  # note expirée : rien
    assert by["Personne inconnue"]["note"] == ""


def test_live_note():
    now = datetime(2026, 12, 3, tzinfo=timezone.utc)
    assert _live_note({"message": " a \n b ", "expiry": "2026-12-04T00:00:00Z"}, now) == "a b"
    assert _live_note({"message": "fini", "expiry": "2026-12-02T00:00:00Z"}, now) == ""
    assert _live_note({"message": "sans échéance"}, now) == "sans échéance"
    assert _live_note({"message": "échéance illisible", "expiry": "bientôt"}, now) == "échéance illisible"
    assert _live_note("pas un objet", now) == "" and _live_note(None, now) == ""


def test_importance_is_read_and_checked():
    d = WebBridgeDriver()
    raw = [{"id": "1", "sender": "Céline", "text": "comité à 14 h", "at": "10:41", "importance": "high"},
           {"id": "2", "sender": "Céline", "text": "tout de suite", "at": "10:42", "importance": "urgent"},
           {"id": "3", "sender": "Céline", "text": "normal", "at": "10:43", "importance": "normal"},
           {"id": "4", "sender": "Céline", "text": "<b>", "at": "10:44", "importance": "<script>"}]
    got = [m.importance for m in d._messages("title-19:grp@thread.v2", raw)]
    assert got == ["high", "urgent", None, None]


def test_pinned_messages_are_read_on_graph_and_checked():
    d = WebBridgeDriver()
    asked = []

    def rpc(op, **args):
        asked.append((op, args.get("chat")))
        return {"ok": True, "pinned": [
            {"id": "1764000000000", "sender": "Damien Battistella", "at": "2026-11-24T09:00:00Z",
             "text": "Pour info :\nhttps://ls004482.dedalus.lan/core/admin/feature-flags"},
            {"id": "pas-un-id", "sender": "X", "text": "écarté"},
            {"id": "1764000000001", "sender": "Ana", "text": "", "files": 2},
            {"id": "1764000000002", "sender": "Ana", "text": "", "files": 0},
            "pas un objet"]}

    d._rpc = rpc
    out = d.pinned_graph("title-19:h10@thread.v2")
    assert asked == [("graphpins", "19:h10@thread.v2")]
    assert out["ok"] and [p["id"] for p in out["pinned"]] == ["1764000000000", "1764000000001"]
    assert out["pinned"][0]["text"] == "Pour info : https://ls004482.dedalus.lan/core/admin/feature-flags"
    assert out["pinned"][1]["files"] == 2
    # Sans id Teams (tête-à-tête repéré par son nom, tes notes) : rien n'est demandé à la page.
    assert d.pinned_graph("name:Ana Lima")["reason"] == "not_found"
    assert d.pinned_graph("48:notes")["reason"] == "not_found"
    assert len(asked) == 1


def test_pinned_endpoint_reports_refusals_plainly(make_client):
    client, watcher, _ = make_client()

    class Driver:
        def __init__(self, res):
            self.res = res

        def pinned_graph(self, thread_id):
            return self.res

    real = watcher.driver
    try:
        watcher.driver = Driver({"ok": True, "pinned": [{"id": "1764000000000", "sender": "A", "at": "", "text": "t", "files": 0}]})
        r = client.get("/api/threads/title-19:h10@thread.v2/pinned").json()
        assert r["ok"] and r["supported"] and r["pinned"][0]["text"] == "t"
        watcher.driver = Driver({"ok": False, "reason": "denied", "error": "Graph refuse (HTTP 403)"})
        r = client.get("/api/threads/title-19:h10@thread.v2/pinned").json()
        assert r["ok"] and r["pinned"] == [] and r["error"] == "Graph refuse (HTTP 403)"
    finally:
        watcher.driver = real
    # Pilote sans lecture des épinglés (page seule) : pas pris en charge, sans erreur.
    watcher.driver = object()
    try:
        r = client.get("/api/threads/title-19:h10@thread.v2/pinned").json()
    finally:
        watcher.driver = real
    assert r["ok"] and r["supported"] is False and r["pinned"] == []
    # La démo sait épingler un message (§ 22) : rien d'épinglé au départ.
    r = client.get("/api/threads/title-19:h10@thread.v2/pinned").json()
    assert r["ok"] and r["supported"] is True and r["pinned"] == []


class FacesPage(RosterPage):
    def teams_people(self, kind, timeout=15.0, **args):
        if kind == "photos":
            self.photo_asks.append(list(args["mris"]))
            return {"ok": True, "photos": {MARC: "data:image/jpeg;base64,BBBB"}}
        return {"ok": True, "people": {}}


def test_group_faces_put_photos_first_and_skip_me():
    page = FacesPage([SHOWN], [])
    d = WebApiDriver(page)
    assert d.can_read_group_faces
    faces = d.group_faces("title-19:grp@thread.v2")
    # Toi et le membre sans nom écartés ; la photo d'abord, puis par nom.
    assert faces == [{"name": "Marc Petit", "photo": "data:image/jpeg;base64,BBBB"}, {"name": "Ana Lima", "photo": None}]
    d.group_faces("title-19:grp@thread.v2")
    assert len(page.photo_asks) == 1  # photos gardées une heure


def test_engine_fills_group_mosaics_a_few_at_a_time(make_client):
    _c, watcher, _d = make_client()
    groups = [WatchEntity(thread_id=f"title-19:g{i}@thread.v2", display_name=f"G{i}", surface=Surface.group, rank=i) for i in range(6)]
    watcher.state.watchlist = groups + [WatchEntity(thread_id="name:Ana", display_name="Ana", surface=Surface.dm, rank=6)]
    read: list[str] = []

    class Driver:
        can_read_group_faces = True

        def group_faces(self, tid):
            read.append(tid)
            if tid.endswith("g1@thread.v2"):
                raise RuntimeError("refusé")
            return [{"name": "Marc Petit", "photo": "data:image/jpeg;base64,BBBB"}, {"name": "Ana Lima", "photo": None}]

    real = watcher.driver
    try:
        watcher.driver = Driver()
        rev = watcher.state.photos_rev
        watcher.apply_group_faces()
        assert read == [g.thread_id for g in groups[: watcher.GROUP_FACES_PER_ROUND]]
        by = {w.thread_id: w for w in watcher.state.watchlist}
        assert by[groups[0].thread_id].faces == ["Marc Petit", "Ana Lima"]
        assert by[groups[1].thread_id].faces == []  # refusé : les initiales
        assert watcher.photos_by_name()["Marc Petit"] == "data:image/jpeg;base64,BBBB"
        assert watcher.state.photos_rev == rev + 1
        watcher.apply_group_faces()  # tour suivant : les groupes restants, pas les mêmes
        assert read[4:] == [groups[4].thread_id, groups[5].thread_id]
        # Un coup d'œil à la liste garde la mosaïque ; jamais enregistrée.
        watcher._apply_live_list([WatchEntity(thread_id=groups[0].thread_id, display_name="G0", surface=Surface.group, rank=0)])
        assert by[groups[0].thread_id].faces == ["Marc Petit", "Ana Lima"]
        watcher._persist_watchlist()
        assert all("faces" not in w for w in watcher.cfg["watchlist"])
    finally:
        watcher.driver = real
