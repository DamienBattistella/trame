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
