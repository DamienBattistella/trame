"""Panneau « Personnes » : membres d'une conversation de groupe, lus sur le service de chat."""
from __future__ import annotations

import pytest

from drivers.web_api import WebApiDriver
from tests.test_older_conversations import SHOWN
from tests.test_teams_activity import _bridge
from tests.test_web_api_list import FakePage

ME = "8:orgid:00000000-0000-0000-0000-000000000001"
ANA = "8:orgid:00000000-0000-0000-0000-000000000002"
MARC = "8:orgid:00000000-0000-0000-0000-000000000003"


def test_roster_is_read_for_a_group_only_and_checked():
    d, seen = _bridge({"ok": True, "members": [
        {"mri": ANA, "name": "Ana\nLima", "me": False, "admin": True},
        {"mri": ME, "name": "Moi", "me": True, "admin": "yes"},
        {"mri": ANA, "name": "doublon"},
        {"mri": "javascript:x", "name": "X"},
        {"mri": "28:bot", "name": "Bot"},
        "pas un objet"]})
    out = d.chat_roster_api("title-19:grp@thread.v2", fresh=True)
    assert seen == [("chatroster", {"thread": "19:grp@thread.v2", "fresh": True})]
    assert out == [{"mri": ANA, "name": "Ana Lima", "me": False, "admin": True},
                   {"mri": ME, "name": "Moi", "me": True, "admin": False}]
    # Un tête-à-tête ou un id inconnu : rien n'est demandé à la page.
    for tid in ("19:a_b@unq.gbl.spaces", "name:Ana Lima", "javascript:x"):
        with pytest.raises(d.ApiError):
            d.chat_roster_api(tid)
    assert len(seen) == 1
    refused, _ = _bridge({"ok": False, "status": 429, "error": "pause"})
    with pytest.raises(refused.ApiError):
        refused.chat_roster_api("19:grp@thread.v2")


class RosterPage(FakePage):
    def __init__(self, *a, fail=False, **k):
        super().__init__(*a, **k)
        self.fail = fail
        self.photo_asks: list[list[str]] = []

    def chat_roster_api(self, thread_id, fresh=False):
        if self.fail:
            raise RuntimeError("membres refusés par Teams (HTTP 403)")
        return [{"mri": MARC, "name": "Marc Petit", "me": False, "admin": False},
                {"mri": ANA, "name": "Ana Lima", "me": False, "admin": True},
                {"mri": "8:orgid:00000000-0000-0000-0000-000000000009", "name": "", "me": False, "admin": False},
                {"mri": ME, "name": "Zoé Moi", "me": True, "admin": False}]

    def teams_people(self, kind, timeout=15.0, **args):
        if kind == "of":
            return {"ok": True, "people": {ANA: {"availability": "Busy", "activity": "InAMeeting"}, MARC: {"availability": "Away"}}}
        if kind == "photos":
            self.photo_asks.append(list(args["mris"]))
            return {"ok": True, "photos": {ANA: "data:image/jpeg;base64,AAAA", MARC: "javascript:alert(1)"}}
        return {"ok": False}


def test_members_carry_presence_and_photo_me_first_then_by_name(make_client):
    page = RosterPage([SHOWN], [])
    d = WebApiDriver(page)
    assert d.can_read_members
    out = d.conversation_members("title-19:grp@thread.v2")
    names = [m["name"] for m in out["members"]]
    assert names == ["Zoé Moi", "Ana Lima", "Marc Petit", "Personne inconnue"] and out["total"] == 4
    ana = out["members"][1]
    assert ana["presence"] == "in_meeting" and ana["admin"] and ana["photo"] == "data:image/jpeg;base64,AAAA"
    assert out["members"][2]["presence"] == "away" and out["members"][2]["photo"] is None  # photo invalide écartée
    assert d.routes()["members"]["via"] == "api"
    # Photos gardées : la conversation rouverte ne les redemande pas.
    d.conversation_members("title-19:grp@thread.v2")
    assert len(page.photo_asks) == 1

    client, watcher, _ = make_client()
    watcher.driver = d
    r = client.get("/api/threads/title-19:grp@thread.v2/members").json()
    assert r["ok"] and r["supported"] and r["members"][0]["me"]


def test_members_refused_is_a_clean_error(make_client):
    d = WebApiDriver(RosterPage([SHOWN], [], fail=True))
    with pytest.raises(RuntimeError):
        d.conversation_members("19:grp@thread.v2")
    assert d.routes()["members"]["via"] == "page"
    client, watcher, _ = make_client()
    watcher.driver = d
    r = client.get("/api/threads/19:grp@thread.v2/members")
    assert r.status_code == 503 and "Membres indisponibles" in r.text
