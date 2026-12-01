"""« Anciennes conversations » : celles que le service de chat connaît et que la liste ne montre
pas, parcourues à la demande, et ouvertes dans la liste seulement sur un clic."""
from __future__ import annotations

import json
import time

import pytest

from drivers.web_api import WebApiDriver
from models import Surface, WatchEntity
from tests.test_web_api_list import FakePage, row

NOW = int(time.time() * 1000)
DAY = 86400 * 1000
SHOWN = WatchEntity(thread_id="name:Ana Martin", display_name="Ana Martin", surface=Surface.dm)


def _rows():
    return [row("19:ana_x@unq.gbl.spaces", "dm", NOW, name="Ana Martin"),
            row("19:recent@thread.v2", "group", NOW - DAY, topic="Équipe Interop"),
            row("19:old@thread.v2", "group", NOW - 200 * DAY, topic="Vieux projet séjours"),
            row("19:meeting_abc@thread.v2", "meeting", NOW - 100 * DAY, topic="Revue de sprint"),
            row("19:p_q@unq.gbl.spaces", "dm", NOW - 300 * DAY, name="Marc Petit"),
            row("19:empty@thread.v2", "group", NOW - 50 * DAY, topic="Vide", empty=True),
            row("19:notopic@thread.v2", "group", NOW - 60 * DAY, topic=""),
            row("19:x_y@unq.gbl.spaces", "dm", NOW - 70 * DAY, name="Paul Roy"),
            row("19:y_z@unq.gbl.spaces", "dm", NOW - 80 * DAY, name="Paul Roy")]


def _driver():
    d = WebApiDriver(FakePage([SHOWN], _rows()))
    d.list_conversations()
    return d


def test_lists_what_the_list_does_not_show_most_recent_first():
    d = _driver()
    items, total = d.older_conversations(exclude=["name:Ana Martin"])
    assert [(e.thread_id, e.display_name, e.surface) for e in items] == [
        ("title-19:recent@thread.v2", "Équipe Interop", Surface.group),
        ("19:x_y@unq.gbl.spaces", "Paul Roy", Surface.dm),  # homonymes : chacun sous l'id de SA conversation
        ("19:y_z@unq.gbl.spaces", "Paul Roy", Surface.dm),
        ("title-19:meeting_abc@thread.v2", "Revue de sprint", Surface.group),
        ("title-19:old@thread.v2", "Vieux projet séjours", Surface.group),
        ("name:Marc Petit", "Marc Petit", Surface.dm),
    ]
    assert total == 6  # ni vide, ni sans nom, ni celle déjà dans la liste


def test_filter_by_name_ignores_case_and_accents_and_pages():
    d = _driver()
    items, total = d.older_conversations("SEJOURS vieux", exclude=["name:Ana Martin"])
    assert [e.display_name for e in items] == ["Vieux projet séjours"] and total == 1
    first, total = d.older_conversations(limit=2, exclude=["name:Ana Martin"])
    rest, _ = d.older_conversations(offset=2, limit=2, exclude=["name:Ana Martin"])
    assert total == 6 and [e.display_name for e in first + rest] == [
        "Équipe Interop", "Paul Roy", "Paul Roy", "Revue de sprint"]


def test_open_links_a_listed_conversation_only():
    d = _driver()
    d.older_conversations(exclude=["name:Ana Martin"])
    assert d.open_older("title-19:invented@thread.v2") is None  # jamais un id venu d'ailleurs
    e = d.open_older("name:Marc Petit")
    assert e.display_name == "Marc Petit" and e.surface == Surface.dm
    assert d._chat.mapped["name:Marc Petit"] == "19:p_q@unq.gbl.spaces"
    assert "name:Marc Petit" in d._chat.strong
    assert d._inner.chat_aliases["name:Marc Petit"] == "19:p_q@unq.gbl.spaces"
    # Gardée à la relecture suivante de la liste, même si la page ne la montre pas.
    d._map([SHOWN])
    assert d._chat.mapped["name:Marc Petit"] == "19:p_q@unq.gbl.spaces"
    # Un homonyme s'ouvre sous l'id de sa conversation, lisible par le service sans alias.
    h = d.open_older("19:y_z@unq.gbl.spaces")
    assert h.display_name == "Paul Roy" and d._chat.mapped["19:y_z@unq.gbl.spaces"] == "19:y_z@unq.gbl.spaces"
    assert d._inner.chat_id("19:y_z@unq.gbl.spaces") == "19:y_z@unq.gbl.spaces" if hasattr(d._inner, "chat_id") else True


def test_service_down_raises():
    class Down(FakePage):
        def chat_list(self, sync=""):
            raise RuntimeError("401")
    d = WebApiDriver(Down([SHOWN], []))
    with pytest.raises(RuntimeError):
        d.older_conversations()


def test_watcher_endpoints_list_and_open(make_client):
    client, watcher, _driver_ = make_client()
    d = _driver()
    watcher.driver = d
    r = client.get("/api/conversations/older?q=marc").json()
    assert r["ok"] and r["supported"] and r["total"] == 1
    tid = r["conversations"][0]["thread_id"]
    opened = client.post("/api/conversations/older/open", json={"thread_id": tid}).json()
    assert opened["ok"] and opened["conversation"]["display_name"] == "Marc Petit"
    assert any(w.thread_id == tid for w in watcher.state.watchlist)
    # Déjà dans la liste : n'est plus proposée.
    assert client.get("/api/conversations/older?q=marc").json()["total"] == 0
    assert client.post("/api/conversations/older/open", json={"thread_id": "title-19:nope@thread.v2"}).status_code == 404


def test_drivers_without_the_service_say_so(make_client):
    client, _watcher, _driver_ = make_client()
    r = client.get("/api/conversations/older").json()
    assert r["ok"] and r["supported"] is False and r["conversations"] == []


def test_untitled_groups_are_named_by_their_members():
    class Members(FakePage):
        asked: list = []

        def group_names_api(self, ids):
            Members.asked.append(list(ids))
            return {"19:notopic@thread.v2": "Ana Martin, Marc Petit +1"}, set()
    d = WebApiDriver(Members([SHOWN], _rows()))
    d.GROUP_NAMES_GAP = 0
    d.list_conversations()
    # Les noms s'apprennent en arrière-plan : l'ouverture ne les attend pas.
    d.older_conversations("marc", exclude=["name:Ana Martin"])
    d._group_learner.join(5)
    items, total = d.older_conversations("marc", exclude=["name:Ana Martin"])
    assert [(e.thread_id, e.display_name) for e in items] == [
        ("19:notopic@thread.v2", "Ana Martin, Marc Petit +1"), ("name:Marc Petit", "Marc Petit")]
    assert Members.asked == [["19:notopic@thread.v2"]]  # les groupes vides ne sont pas demandés
    # Déjà nommé : pas redemandé ; s'ouvre sous l'id de sa conversation.
    assert d._learn_group_names_soon() is None  # plus rien à nommer
    assert len(Members.asked) == 1
    opened = d.open_older("19:notopic@thread.v2")
    assert opened.display_name == "Ana Martin, Marc Petit +1" and d._chat.mapped["19:notopic@thread.v2"] == "19:notopic@thread.v2"


def test_group_names_refused_are_asked_again_unnamed_are_not():
    class Flaky(FakePage):
        asked: list = []
        reply: tuple = ({}, set())

        def group_names_api(self, ids):
            Flaky.asked.append(list(ids))
            return Flaky.reply
    d = WebApiDriver(Flaky([SHOWN], _rows()))
    d.GROUP_NAMES_GAP = 0
    d.list_conversations()
    # Refus (pause du service) : redemandé, puis la série s'arrête après deux refus de suite.
    d._learn_group_names_soon().join(5)
    assert Flaky.asked == [["19:notopic@thread.v2"], ["19:notopic@thread.v2"]]
    Flaky.reply = ({}, {"19:notopic@thread.v2"})  # lu, mais aucun membre nommé
    d._learn_group_names_soon().join(5)
    assert len(Flaky.asked) == 3 and d._learn_group_names_soon() is None


def test_a_full_reread_completes_the_list_instead_of_shrinking_it():
    d = _driver()
    total = d.older_conversations(exclude=["name:Ana Martin"])[1]

    class FirstPageOnly(FakePage):
        def chat_list(self, sync=""):
            return {"full": True, "rows": _rows()[:2], "sync": "S2", "me": "8:orgid:me"}
    object.__setattr__(d, "_inner", FirstPageOnly([SHOWN], []))
    d._chat.ok = False  # un échec de lecture : la suivante repart d'une liste complète
    assert d.older_conversations(exclude=["name:Ana Martin"])[1] == total



def test_channels_are_offered_as_team_and_channel():
    rows = _rows() + [
        {**row("19:team@thread.tacv2", "channel", NOW - 5 * DAY, topic=""), "space": "19:team@thread.tacv2", "team": "Interop H10"},
        {**row("19:chan@thread.tacv2", "channel", NOW - 6 * DAY, topic="Recette"), "space": "19:team@thread.tacv2", "team": ""},
        {**row("19:lost@thread.tacv2", "channel", NOW - 7 * DAY, topic="Orphelin"), "space": "", "team": ""}]
    d = WebApiDriver(FakePage([SHOWN], rows))
    d.list_conversations()
    items, _ = d.older_conversations("", exclude=["name:Ana Martin"], limit=100)
    chans = [(e.thread_id, e.display_name, e.surface) for e in items if e.surface == Surface.channel]
    assert chans == [("19:team@thread.tacv2", "Interop H10 › Général", Surface.channel),
                     ("19:chan@thread.tacv2", "Interop H10 › Recette", Surface.channel),
                     ("19:lost@thread.tacv2", "Orphelin", Surface.channel)]
    # Un canal s'ouvre sous l'id de sa conversation, lisible sans alias.
    opened = d.open_older("19:chan@thread.tacv2")
    assert opened.surface == Surface.channel and d._chat.mapped["19:chan@thread.tacv2"] == "19:chan@thread.tacv2"
    assert d._tid_of("19:chan@thread.tacv2") == "19:chan@thread.tacv2"


def test_opened_conversations_survive_a_restart(make_client, fresh_home):
    from models import Surface, WatchEntity
    CHAN = "19:chan@thread.tacv2"

    client, watcher, driver = make_client()
    driver.open_older = lambda tid: WatchEntity(thread_id=tid, display_name="Interop H10 › Recette", surface=Surface.channel)
    watcher.open_older(CHAN)
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert CHAN in saved["opened"]
    # Redémarrage : une nouvelle instance relit la liste ; la page ne montre pas le canal.
    _c2, w2, _d2 = make_client()
    kept = w2._merge([e for e in w2.state.watchlist if e.thread_id != CHAN] or [WatchEntity(thread_id="title-19:x@thread.v2", display_name="X", surface=Surface.group)])
    assert any(w.thread_id == CHAN and w.surface == Surface.channel for w in kept)


def test_the_rest_of_the_list_is_read_in_the_background():
    asked = []

    class Paged(FakePage):
        def chat_list(self, sync="", back=None, pages=2):
            asked.append(back)
            if back is None:
                return {"full": True, "rows": _rows()[:2], "sync": "S", "me": "8:orgid:me", "back": {"startTime": "1", "pageSize": "100"}}
            if back["startTime"] == "1":
                return {"full": False, "rows": _rows()[2:5], "sync": "", "me": "8:orgid:me", "back": {"startTime": "2", "pageSize": "100"}}
            return {"full": False, "rows": _rows()[5:], "sync": "", "me": "8:orgid:me", "back": None}
    d = WebApiDriver(Paged([SHOWN], []))
    d.MORE_GAP = 0
    d.list_conversations()
    d._more_loader.join(5)
    assert len(d._chat.rows) == len(_rows()) and d._chat.back is None
    assert asked[1:] == [{"startTime": "1", "pageSize": "100"}, {"startTime": "2", "pageSize": "100"}]


# --- Conversation d'une réunion, ouverte depuis le calendrier ---------------------------------

class CalendarPage(FakePage):
    def calendar_api(self, start, end):
        return [{"id": "E1", "subject": "Tests H9 - H10", "thread": "19:meeting_future@thread.v2"},
                {"id": "E2", "subject": "Canal", "thread": "19:chan@thread.tacv2", "root": "17"}]


def test_a_meeting_chat_opens_from_the_service_or_the_agenda_only():
    d = WebApiDriver(CalendarPage([SHOWN], _rows()))
    d.list_conversations()
    # Connue du service : sous son sujet, même hors de la liste.
    e = d.open_meeting_chat("19:meeting_abc@thread.v2")
    assert (e.thread_id, e.display_name, e.surface) == ("title-19:meeting_abc@thread.v2", "Revue de sprint", Surface.group)
    assert d._chat.mapped[e.thread_id] == "19:meeting_abc@thread.v2" and e.thread_id in d._chat.strong
    # Réunion à venir, personne n'y a écrit : inconnue du service tant que l'agenda n'est pas lu.
    assert d.open_meeting_chat("19:meeting_future@thread.v2") is None
    d.calendar_events("2026-12-01", "2026-12-07")
    f = d.open_meeting_chat("19:meeting_future@thread.v2")
    assert (f.thread_id, f.display_name) == ("title-19:meeting_future@thread.v2", "Tests H9 - H10")
    # Gardée à la relecture suivante de la liste.
    d._map([SHOWN])
    assert d._chat.mapped[f.thread_id] == "19:meeting_future@thread.v2"
    # Jamais un id inventé, ni autre chose qu'une conversation de réunion.
    assert d.open_meeting_chat("19:meeting_invented@thread.v2") is None
    assert d.open_meeting_chat("19:recent@thread.v2") is None
    assert d.open_meeting_chat("19:chan@thread.tacv2") is None


def test_watcher_opens_a_meeting_chat_once(make_client):
    client, watcher, _driver_ = make_client()
    d = WebApiDriver(CalendarPage([SHOWN], _rows()))
    d.list_conversations()
    d.calendar_events("2026-12-01", "2026-12-07")
    watcher.driver = d
    r = client.post("/api/conversations/meeting/open", json={"chat_id": "19:meeting_future@thread.v2"}).json()
    assert r["ok"] and r["conversation"]["thread_id"] == "title-19:meeting_future@thread.v2"
    assert r["conversation"]["display_name"] == "Tests H9 - H10"
    again = client.post("/api/conversations/meeting/open", json={"chat_id": "19:meeting_future@thread.v2"}).json()
    assert again["ok"] and sum(w.thread_id == "title-19:meeting_future@thread.v2" for w in watcher.state.watchlist) == 1
    assert client.post("/api/conversations/meeting/open", json={"chat_id": "19:meeting_nope@thread.v2"}).status_code == 404
