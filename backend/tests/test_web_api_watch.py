"""WebApiDriver : liste de la page complétée par le service de chat (ids des tête-à-tête,
non-lus, nouveaux messages), avec repli exact sur la page quand le service refuse."""
from __future__ import annotations

from drivers import rail_label
from drivers.preview_watch import PreviewWatcher
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver
from models import Surface, WatchEntity

ME = "8:orgid:me"
GROUP = "19:grp@thread.v2"
DM = "19:aaaaaaaa-0000-0000-0000-000000000001_bbbbbbbb-0000-0000-0000-000000000002@unq.gbl.spaces"


def row(cid, kind, name, last_id=None, sender="Ana Martin", frm="8:orgid:ana", text="Salut", horizon=0, user=True):
    last = None if last_id is None else {"id": str(last_id), "ts": last_id, "from": frm, "sender": sender,
                                         "user": user, "text": text, "files": 0, "images": 0, "at": "10:00"}
    return {"id": cid, "kind": kind, "name": name, "topic": name if kind != "dm" else "", "horizon": horizon, "last": last}


class FakePage:
    """Le pilote de la page : liste fixe, aperçus suivis comme le vrai, service de chat pilotable."""

    POLL_SECONDS = 0

    def __init__(self, rows=None):
        self.chat_aliases: dict[str, str] = {}
        self._previews = PreviewWatcher()
        self._kinds = {"title-" + GROUP: Surface.group, "name:Ana Martin": Surface.dm}
        self.labels = {"title-" + GROUP: "Chat Projet X Last message Paul: bonjour 09:00", "name:Ana Martin": "Chat Ana Martin Away Last message Salut 10:00"}
        self.rows = rows or []
        self.fail = None
        self.syncs: list[str] = []
        self.on_conversations = None

    chat_id = staticmethod(WebBridgeDriver.chat_id)

    def _items(self, deep=False):
        return [{"thread_id": t, "label": lab, "parsed": rail_label.parse(lab)} for t, lab in self.labels.items()]

    def _entities(self, items):
        out = []
        for rank, it in enumerate(items):
            t = it["thread_id"]
            out.append(WatchEntity(thread_id=t, display_name="Projet X" if t.startswith("title-") else "Ana Martin",
                                   surface=self._kinds[t], rank=rank, unread=False))
        return out

    def chat_list(self, sync=""):
        self.syncs.append(sync)
        if self.fail:
            raise WebBridgeDriver.ApiError(self.fail)
        return {"rows": list(self.rows), "sync": "S1", "full": not sync, "me": ME}

    def list_unread(self, thread_ids=None):
        return []


def tick(d):
    got = []
    d.watch_tick(got.append)
    return got


def test_conversations_are_linked_to_their_teams_id_without_changing_trame_ids():
    page = FakePage([row(GROUP, "group", "Projet X", 1), row(DM, "dm", "Ana Martin", 2)])
    d = WebApiDriver(page)
    seen = []
    page.on_conversations = seen.append
    tick(d)
    # Les ids de Trame restent ceux de la page ; le tête-à-tête est relié par son nom.
    assert d.chat_map()["mapped"] == 2 and d.chat_map()["mapped_by_name"] == 1
    assert page.chat_aliases == {"name:Ana Martin": DM}
    assert {e.thread_id for e in seen[0]} == {"title-" + GROUP, "name:Ana Martin"}


def test_two_one_to_one_chats_with_the_same_name_are_never_guessed():
    other = DM.replace("0001_", "0009_")
    page = FakePage([row(DM, "dm", "Ana Martin", 2), row(other, "dm", "Ana Martin", 3)])
    d = WebApiDriver(page)
    tick(d)
    assert page.chat_aliases == {} and d.chat_map()["mapped_by_name"] == 0


def test_unread_comes_from_the_read_horizon_and_ignores_my_own_messages():
    page = FakePage([row(GROUP, "group", "Projet X", 2000, horizon=1000),
                     row(DM, "dm", "Ana Martin", 3000, frm=ME, sender="Moi", horizon=1000)])
    d = WebApiDriver(page)
    seen = []
    page.on_conversations = seen.append
    tick(d)
    unread = {e.thread_id: e.unread for e in seen[0]}
    assert unread == {"title-" + GROUP: True, "name:Ana Martin": False}
    assert d.routes()["unread"]["via"] == "api"


def test_new_message_reported_once_with_full_text_id_and_sender_no_flood_at_start():
    page = FakePage([row(GROUP, "group", "Projet X", 1000, text="ancien")])
    d = WebApiDriver(page)
    assert tick(d) == []  # premier passage : on note, on ne rejoue rien
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_999_999, sender="Paul Durand", frm="8:orgid:paul",
                     text="Le point est décalé à 15 h, ça te va ?")]
    got = tick(d)
    assert [(m.thread_id, m.sender, m.text, m.id) for m in got] == [
        ("title-" + GROUP, "Paul Durand", "Le point est décalé à 15 h, ça te va ?", "9999999999999")]
    assert tick(d) == []  # pas deux fois
    assert page.syncs[1:] == ["S1", "S1"]  # lectures suivantes incrémentales


def test_my_own_messages_and_thread_events_are_not_new_messages():
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    d = WebApiDriver(page)
    tick(d)
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_999_998, frm=ME)]
    assert tick(d) == []
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_999_999, user=False)]
    assert tick(d) == []


def test_page_previews_are_not_doubled_for_linked_conversations():
    page = FakePage([row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 1000)])
    d = WebApiDriver(page)
    tick(d)
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Nouveau 10:05"  # la page voit un nouvel aperçu…
    page.rows = [row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 9_999_999_999_999, text="Nouveau")]
    got = tick(d)
    assert [m.text for m in got] == ["Nouveau"] and got[0].id == "9999999999999"  # …un seul message, celui du service


def test_sidebar_publishes_the_preview_message_id_before_the_message_event():
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    driver = WebApiDriver(page)
    tick(driver)
    observed = []
    page.on_conversations = lambda entities: observed.extend(
        (e.last_preview, e.last_preview_message_id) for e in entities if e.thread_id == "title-" + GROUP
    )
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_999_999, text="Nouveau")]
    driver.watch_tick(lambda message: observed.append(message.id))
    assert observed == [("Ana : Nouveau", "9999999999999"), "9999999999999"]


def test_refusal_falls_back_to_the_page_exactly_and_restarts_with_a_full_list():
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    d = WebApiDriver(page)
    tick(d)
    page.fail = "service de chat refusé (HTTP 401)"
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Tu es là ? 10:06"
    got = tick(d)
    assert [(m.thread_id, m.text) for m in got] == [("name:Ana Martin", "Tu es là ?")]  # l'aperçu de la page
    assert d.routes()["watch"]["via"] == "page" and "HTTP 401" in d.routes()["watch"]["reason"]
    page.fail = None
    tick(d)
    assert page.syncs[-1] == ""  # reprise par une liste complète


def test_last_message_going_back_to_an_older_one_is_not_a_new_message():
    # Le dernier message supprimé : la conversation redonne le précédent (plus ancien).
    page = FakePage([row(GROUP, "group", "Projet X", 9_999_999_999_000)])
    d = WebApiDriver(page)
    tick(d)
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_998_000, text="message d'avant")]
    assert tick(d) == []


def test_old_messages_are_never_replayed_when_a_conversation_is_linked_later():
    # Constaté en direct : des messages du 10/11 et du 16/11 annoncés au démarrage.
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    d = WebApiDriver(page)
    tick(d)
    page.rows = [row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 1_731_200_000_000, text="vieux")]
    assert tick(d) == []
    # Et même si un ancien message remplace un autre ancien message, rien n'est annoncé.
    page.rows = [row(GROUP, "group", "Projet X", 1_731_300_000_000), row(DM, "dm", "Ana Martin", 1_731_200_000_000)]
    assert tick(d) == []


def test_one_to_one_linked_by_name_only_when_its_last_message_is_the_one_the_page_shows():
    # Constaté en direct : « Céline M. » relié par son nom à une AUTRE conversation de la même
    # personne (dernier message de mardi, alors que la page affichait celui de 13:44).
    page = FakePage([row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 1000, text="Message de mardi")])
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Tu as deux minutes ? 13:44"
    d = WebApiDriver(page)
    tick(d)
    assert "name:Ana Martin" not in d._chat.mapped and page.chat_aliases == {}
    # Le fil de ce tête-à-tête est donc lu par la page, et son nouveau message vient de l'aperçu.
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Tu es là ? 13:46"
    assert [(m.thread_id, m.text) for m in tick(d)] == [("name:Ana Martin", "Tu es là ?")]
    # Quand l'aperçu (tronqué par la page) et le dernier message concordent, il est relié.
    page.rows = [row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 1001, text="Tu es là ? Je t'appelle")]
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Tu es là ? Je t'app… 13:46"
    tick(d)
    assert page.chat_aliases == {"name:Ana Martin": DM}


def test_image_or_file_alone_is_named_as_such():
    page = FakePage([row(GROUP, "group", "Projet X", 1000)])
    d = WebApiDriver(page)
    tick(d)
    r = row(GROUP, "group", "Projet X", 9_999_999_999_999, text="")
    r["last"]["images"] = 1
    page.rows = [r]
    assert [m.text for m in tick(d)] == ["(image)"]


def test_one_to_one_also_linked_when_the_page_shows_the_same_time_of_last_message():
    # Aperçu non comparable (« a envoyé une image », emoji…) : la même heure ou le même jour suffit,
    # comparés sur la date réelle du message.
    from datetime import datetime, timedelta
    now = datetime.now()
    t1344 = int(now.replace(hour=13, minute=44, second=0, microsecond=0).timestamp() * 1000)
    page = FakePage([row(GROUP, "group", "Projet X", 1000), row(DM, "dm", "Ana Martin", 1000, text="")])
    page.rows[1]["last"]["ts"] = t1344
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message A envoyé une image 13:44"
    d = WebApiDriver(page)
    if now.hour * 60 + now.minute >= 13 * 60 + 44:  # 13:44 aujourd'hui, déjà passé
        tick(d)
        assert page.chat_aliases == {"name:Ana Martin": DM}
    # Le cas réel : la page dit 13:44, le service a un message de mardi : jamais relié.
    page.rows[1]["last"]["ts"] = int((now - timedelta(days=3)).timestamp() * 1000)
    tick(d)
    assert page.chat_aliases == {}
    # La liste écrit la date (« 26/11 ») là où le fil écrit « Hier 18:31 » : même jour.
    y = now - timedelta(days=1)
    page.rows[1]["last"]["ts"] = int(y.replace(hour=18, minute=31).timestamp() * 1000)
    page.labels["name:Ana Martin"] = f"Chat Ana Martin Away Last message A envoyé une image {y:%d/%m}"
    tick(d)
    assert page.chat_aliases == {"name:Ana Martin": DM}


def test_chat_with_myself_is_found_as_notes_or_as_a_one_to_one_with_me():
    # Nouveau Teams : la conversation avec soi-même est un tête-à-tête « 19:<moi>_<moi>@unq ».
    me_guid = "11111111-2222-3333-4444-555555555555"
    self_id = f"19:{me_guid}_{me_guid}@unq.gbl.spaces"
    page = FakePage([row(GROUP, "group", "Projet X", 1000), row(self_id, "dm", "Damien B", 1000, frm=ME, text="Note à moi")])
    page.rows[1]["other"] = ME
    page.labels = {"title-" + GROUP: "Chat Projet X Last message Paul: bonjour 09:00",
                   "name:Damien B": "Chat Damien B (You) Last message You: Note à moi 10:00"}
    page._kinds["name:Damien B"] = Surface.dm
    orig = page._entities

    def entities(items):
        out = orig([i for i in items if i["thread_id"] != "name:Damien B"])
        out.append(WatchEntity(thread_id="name:Damien B", display_name="Damien B", surface=Surface.dm, is_self=True))
        return out

    page._entities = entities
    d = WebApiDriver(page)
    tick(d)
    assert page.chat_aliases == {"name:Damien B": self_id}



def test_list_time_is_compared_on_the_real_date_of_the_last_message():
    from datetime import datetime
    from drivers.web_api import _same_when
    now = datetime(2026, 11, 27, 15, 0)
    ms = lambda d: int(d.timestamp() * 1000)
    assert _same_when("13:44", ms(datetime(2026, 11, 27, 13, 44)), now)
    assert not _same_when("13:44", ms(datetime(2026, 11, 25, 13, 44)), now)  # même heure, autre jour
    assert _same_when("26/11", ms(datetime(2026, 11, 26, 18, 31)), now)       # constaté : « Hier 18:31 »
    assert _same_when("Hier", ms(datetime(2026, 11, 26, 9, 0)), now)
    assert _same_when("03/01/2025", ms(datetime(2025, 1, 3, 8, 0)), now)
    assert not _same_when("03/01/2024", ms(datetime(2025, 1, 3, 8, 0)), now)
    assert not _same_when("mardi", ms(datetime(2026, 11, 24, 8, 0)), now)     # inconnu : non (prudence)
    assert not _same_when("", ms(now), now) and not _same_when("13:44", 0, now)



def test_evidence_strength_text_and_minute_are_strong_day_is_weak():
    from datetime import datetime, timedelta
    from drivers.web_api import _evidence
    now = datetime.now()
    r = row(DM, "dm", "Ana Martin", 1000, text="Tu as deux minutes ?")
    assert _evidence(("Tu as deux min…", "26/11"), r) == "text"
    r["last"]["ts"] = int((now - timedelta(minutes=1)).timestamp() * 1000)
    hm = (now - timedelta(minutes=1)).strftime("%H:%M")
    assert _evidence(("(image)", hm), r) == "minute"
    y = now - timedelta(days=1)
    r["last"]["ts"] = int(y.timestamp() * 1000)
    assert _evidence(("(image)", y.strftime("%d/%m")), r) == "day"
    assert _evidence(("autre chose", "02/01"), r) is None


def test_recent_conversations_beyond_the_page_stay_in_the_list_tick_after_tick_and_bring_new_messages():
    import time as _t
    now = int(_t.time() * 1000)
    far = "19:far@thread.v2"
    page = FakePage([row(GROUP, "group", "Projet X", 1), row(DM, "dm", "Ana Martin", 2), row(far, "group", "Équipe lointaine", now)])
    d = WebApiDriver(page)
    seen = []
    page.on_conversations = seen.append
    assert tick(d) == []  # premier passage : rien de rejoué
    tick(d)
    assert [e.thread_id for e in seen[0]][-1] == "title-" + far
    assert [e.thread_id for e in seen[1]][-1] == "title-" + far  # toujours là au tour suivant
    assert seen[1][-1].last_activity_at == now
    page.rows = [row(far, "group", "Équipe lointaine", now + 5000, text="Nouveau message")]
    got = tick(d)
    assert [(m.thread_id, m.text) for m in got] == [("title-" + far, "Nouveau message")]


# --- revue de la réception (nov. 2026) : jamais deux fois le même message, liens prouvés ---

def _now_ms():
    import time as _t
    return int(_t.time() * 1000)


def test_a_message_seen_by_the_page_while_the_service_was_down_is_not_signalled_again():
    now = _now_ms()
    page = FakePage([row(GROUP, "group", "Projet X", now - 600000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
    d = WebApiDriver(page)
    tick(d)
    page.fail = "HTTP 401"
    page.labels["title-" + GROUP] = "Chat Projet X Last message Paul: tu es dispo ? 10:06"
    down = tick(d)
    assert [m.text for m in down] == ["tu es dispo ?"]
    page.fail = None
    page.rows = [row(GROUP, "group", "Projet X", now, sender="Paul", frm="8:orgid:paul", text="tu es dispo ?")]
    assert tick(d) == []  # le service le relit : déjà signalé par la page


def test_one_to_one_whose_proof_fails_once_keeps_its_link_one_tick_and_is_signalled_once():
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut")])
    d = WebApiDriver(page)
    tick(d)
    assert d._chat.mapped.get("name:Ana Martin") == DM
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Nouveau 10:05"
    first = tick(d)  # la page voit le message une seconde avant le service
    page.rows = [row(DM, "dm", "Ana Martin", now, text="Nouveau")]
    second = tick(d)
    assert len(first) + len(second) == 1
    assert "name:Ana Martin" not in d._chat.strong or second  # jamais écrit sur une preuve manquée


def test_the_one_tick_grace_holds_when_the_service_adds_conversations_in_the_same_tick():
    # Cas courant : la fenêtre de Teams dessine peu de lignes, le service en ajoute à chaque tour
    # (la correspondance est alors relue deux fois dans le tour).
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut"),
                     row(GROUP, "group", "Projet X", now - 900000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
    del page.labels["title-" + GROUP]  # la page ne dessine pas le groupe : ajouté depuis le service
    d = WebApiDriver(page)
    tick(d)
    assert d._chat.mapped.get("name:Ana Martin") == DM and d._chat.extra.get("title-" + GROUP) == GROUP
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Nouveau message, la suite n'est pas… 10:05"
    first = tick(d)  # la page voit le message un tour avant le service
    assert first == []  # pas de signalement par l'aperçu (tronqué, sans id) : le lien tient un tour
    assert d._chat.mapped.get("name:Ana Martin") == DM
    assert "name:Ana Martin" not in page.chat_aliases and "name:Ana Martin" not in d._chat.strong
    page.rows = [row(DM, "dm", "Ana Martin", now, text="Nouveau message, la suite n'est pas coupée"), page.rows[1]]
    second = tick(d)
    assert [(m.thread_id, m.text) for m in second] == [("name:Ana Martin", "Nouveau message, la suite n'est pas coupée")]


def test_the_grace_lasts_one_tick_only_even_with_conversations_added_from_the_service():
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut"),
                     row(GROUP, "group", "Projet X", now - 900000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
    del page.labels["title-" + GROUP]
    d = WebApiDriver(page)
    tick(d)
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Une tout autre conversation 10:05"
    assert tick(d) == [] and d._chat.mapped.get("name:Ana Martin") == DM  # un tour de grâce
    later = tick(d)  # la preuve manque encore : le lien tombe, la page redevient la source
    assert "name:Ana Martin" not in d._chat.mapped
    # Le message retenu pendant la grâce n'est pas perdu : signalé une fois, par la page.
    assert [m.text for m in later] == ["Une tout autre conversation"]
    assert tick(d) == []


def test_a_message_the_service_returns_during_the_grace_is_not_signalled_again_when_the_link_drops():
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut")])
    d = WebApiDriver(page)
    tick(d)
    # Le message arrive des deux côtés au même tour, où un homonyme apparaît : plus de preuve
    # par le nom, le lien tient un tour (le service signale le message) puis tombe.
    other = "19:cccccccc-0000-0000-0000-000000000003_bbbbbbbb-0000-0000-0000-000000000002@unq.gbl.spaces"
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Nouveau 10:05"
    page.rows = [row(DM, "dm", "Ana Martin", now, text="Nouveau"), row(other, "dm", "Ana Martin", now - 86400000, text="Vieux")]
    first, second = tick(d), tick(d)
    assert [(m.text, m.id) for m in first] == [("Nouveau", str(now))] and second == []
    assert "name:Ana Martin" not in d._chat.mapped and d._chat.held == {}


def test_an_image_the_service_returns_during_the_grace_is_not_signalled_again_when_the_link_drops():
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut")])
    d = WebApiDriver(page)
    tick(d)
    # Même scénario avec une image seule : l'aperçu de la page ne dit pas « (image) ».
    other = "19:cccccccc-0000-0000-0000-000000000003_bbbbbbbb-0000-0000-0000-000000000002@unq.gbl.spaces"
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Image 10:05"
    new = row(DM, "dm", "Ana Martin", now, text="")
    new["last"]["images"] = 1
    page.rows = [new, row(other, "dm", "Ana Martin", now - 86400000, text="Vieux")]
    first, second = tick(d), tick(d)
    assert [(m.text, m.id) for m in first] == [("(image)", str(now))] and second == []
    assert d._chat.held == {}


def test_a_conversation_added_from_the_service_does_not_bypass_the_proof_once_the_page_shows_it():
    now = _now_ms()
    page = FakePage([row(DM, "dm", "Ana Martin", now - 600000, text="Salut")])
    del page.labels["name:Ana Martin"]
    d = WebApiDriver(page)
    tick(d)
    assert d._chat.extra.get("name:Ana Martin") == DM and d._chat.started == {}
    # La page montre maintenant « Ana Martin », mais une autre conversation (aperçu sans rapport).
    page.labels["name:Ana Martin"] = "Chat Ana Martin Away Last message Une tout autre conversation 08:12"
    tick(d)
    assert "name:Ana Martin" not in d._chat.strong


def test_full_list_read_keeps_the_conversations_added_from_the_service():
    now = _now_ms()
    far = "19:far@thread.v2"
    page = FakePage([row(GROUP, "group", "Projet X", 1), row(far, "group", "Équipe lointaine", now)])
    page.list_all_conversations = lambda: page._entities(page._items())
    d = WebApiDriver(page)
    assert "title-" + far in [e.thread_id for e in d.list_all_conversations()]


def test_added_conversations_get_a_list_label_the_archiving_can_read():
    from datetime import datetime, timedelta
    from drivers.web_api import _list_label
    import archiving
    now = datetime(2026, 11, 27, 18, 0)
    ms = lambda dt: int(dt.timestamp() * 1000)
    assert _list_label(ms(now.replace(hour=9, minute=5)), now) == "09:05"
    assert _list_label(ms(now - timedelta(days=1)), now) == "Hier"
    assert _list_label(ms(datetime(2026, 11, 20, 10, 0)), now) == "20/11"
    assert _list_label(ms(datetime(2025, 3, 2, 10, 0)), now) == "02/03/25"
    for label, day in [("09:05", now.date()), ("Hier", (now - timedelta(days=1)).date()),
                       ("20/11", datetime(2026, 11, 20).date())]:
        assert archiving.label_date(label, now.date()) == day


def test_several_messages_between_two_ticks_are_all_signalled_in_order_never_mine():
    from models import IncomingMessage
    now = _now_ms()
    page = FakePage([row(GROUP, "group", "Projet X", now - 600000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
    reads = []

    def read_history_api(tid, last_n, since=None):
        reads.append((tid, last_n))
        mk = lambda i, who, txt, me=False: IncomingMessage(thread_id=tid, sender=who, text=txt, received_at="10:0" + str(i),
                                                         surface=Surface.group, id=str(now - 600000 + i), from_me=me)
        return [mk(1, "Paul", "premier"), mk(2, "Moi", "ma réponse", True), mk(3, "Ana", "deuxième"),
                mk(4, "Paul", "dernier")], False

    page.read_history_api = read_history_api
    d = WebApiDriver(page)
    tick(d)
    page.rows = [row(GROUP, "group", "Projet X", now - 600000 + 4, sender="Paul", frm="8:orgid:paul", text="dernier")]
    # Le dernier est arrivé après le début de la surveillance : on recule primed_at pour le test.
    d._chat.primed_at = (now - 600000) / 1000 - 1
    got = tick(d)
    assert [m.text for m in got] == ["premier", "deuxième", "dernier"]
    assert len(reads) == 1


def test_only_the_last_message_without_a_service_read():
    now = _now_ms()
    page = FakePage([row(GROUP, "group", "Projet X", now - 600000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
    d = WebApiDriver(page)  # pas de read_history_api : rien à relire
    tick(d)
    page.rows = [row(GROUP, "group", "Projet X", now - 600000 + 4, sender="Paul", frm="8:orgid:paul", text="dernier")]
    d._chat.primed_at = (now - 600000) / 1000 - 1
    assert [m.text for m in tick(d)] == ["dernier"]


def _mentioning(last_id, horizon=0):
    r = row(GROUP, "group", "Projet X", last_id, sender="Paul Durand", frm="8:orgid:paul",
            text="Damien Battistella tu peux valider ?", horizon=horizon)
    r["last"]["mentions"] = ["Damien Battistella", "Damien Battistella", ""]
    return r


def test_mentions_of_the_last_message_reach_the_watcher_live_and_on_catch_up():
    import safety
    page = FakePage([row(GROUP, "group", "Projet X", 1000, text="ancien")])
    d = WebApiDriver(page)
    tick(d)
    page.rows = [_mentioning(9_999_999_999_999, horizon=1000)]
    [live] = tick(d)
    assert live.mentions == ["Damien Battistella"] and live.surface == Surface.group
    # La règle d'un groupe (« mention ») se déclenche enfin avec le vrai pilote.
    assert safety.should_react("group", live.mentions, [], {}, ["Damien Battistella"])
    [unread] = d.list_unread(["title-" + GROUP])
    assert unread.mentions == ["Damien Battistella"]
    # Sans mention : liste vide, comme avant.
    page.rows = [row(GROUP, "group", "Projet X", 9_999_999_999_999_9, sender="Paul Durand", frm="8:orgid:paul")]
    assert tick(d)[0].mentions == []


def test_author_is_proven_only_when_my_id_is_known():
    from models import IncomingMessage
    now = _now_ms()

    class NoId(FakePage):
        def chat_list(self, sync=""):
            return {**super().chat_list(sync), "me": ""}

    def history(tid, last_n, since=None):
        return [IncomingMessage(thread_id=tid, sender="Ana", text="entre deux", received_at="10:01",
                                surface=Surface.group, id=str(now - 600000 + 2), from_me=False)], False

    for cls, expected in ((FakePage, False), (NoId, None)):
        page = cls([row(GROUP, "group", "Projet X", now - 600000, sender="Paul", frm="8:orgid:paul", text="bonjour")])
        page.read_history_api = history
        d = WebApiDriver(page)
        tick(d)
        page.rows = [row(GROUP, "group", "Projet X", now - 600000 + 4, sender="Paul", frm="8:orgid:paul", text="dernier")]
        d._chat.primed_at = (now - 600000) / 1000 - 1
        got = tick(d)
        assert [(m.text, m.from_me) for m in got] == [("entre deux", expected), ("dernier", expected)]
        assert [m.from_me for m in d.list_unread()] == [expected]


def test_a_conversation_just_read_stays_read_while_the_list_lags_but_not_past_a_new_message():
    page = FakePage([row(GROUP, "group", "Projet X", 2000, horizon=1000)])
    page.chat_gesture = lambda kind, thread_id, **args: {"ok": True}
    d = WebApiDriver(page)
    unread = {}
    page.on_conversations = lambda shown: unread.update({e.thread_id: e.unread for e in shown})
    tick(d)
    assert unread["title-" + GROUP] is True
    assert d.mark_read("title-" + GROUP) is True
    # La liste du service rend encore l'ancien horizon : la conversation ne repasse pas en non-lu.
    tick(d)
    assert unread["title-" + GROUP] is False
    page.rows = [row(GROUP, "group", "Projet X", 3000, horizon=1000)]
    tick(d)
    assert unread["title-" + GROUP] is True


def test_the_list_says_when_the_last_message_is_mine():
    page = FakePage([row(GROUP, "group", "Projet X", 2000), row(DM, "dm", "Ana Martin", 3000, frm=ME)])
    d = WebApiDriver(page)
    seen = {}
    page.on_conversations = lambda shown: seen.update({e.thread_id: e.last_own_message_id for e in shown})
    tick(d)
    assert seen == {"title-" + GROUP: None, "name:Ana Martin": "3000"}
