"""Temps réel de Teams (Trouter, docs/teams-web-api.md § 18) côté moteur : des indices revérifiés
champ par champ, qui déclenchent la relecture habituelle de la liste ; la relecture périodique
ne s'espace que tant qu'une source est prouvée vivante, et reprend son rythme au moindre doute."""
from __future__ import annotations

import json

import pytest

from drivers import web_api
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver, clean_chat_events, clean_trouter_diag
from tests.test_web_api_watch import DM, GROUP, FakePage, row, tick

JWT = "eyJhbGciOiJub25lIn0." + "A" * 60 + ".SIG"
ANA = "8:orgid:aaaaaaaa-0000-0000-0000-000000000001"
ALIVE = {"events": [], "lost": 0, "own": {"ready": True, "age_ms": 1200}, "tap": {"ready": False, "age_ms": None}}


def hint(kind="new_message", conv=GROUP, **more):
    return {"kind": kind, "conv": conv, "n": 1, "at": 1_800_000_000_000, "source": "own", **more}


def answer(*events, lost=0, own=True, tap=False, age=1200):
    return {"events": list(events), "lost": lost, "own": {"ready": own, "age_ms": age if own else None},
            "tap": {"ready": tap, "age_ms": age if tap else None}}


@pytest.fixture
def clock(monkeypatch):
    """L'horloge monotone du pilote, avancée à la main."""
    now = [1000.0]
    monkeypatch.setattr(web_api.time, "monotonic", lambda: now[0])

    class Clock:
        def advance(self, seconds):
            now[0] += seconds

    return Clock()


NEW = 9_999_999_999_999


def new_row(text):
    """Le groupe avec un nouveau dernier message, arrivé après le début de la surveillance."""
    return row(GROUP, "group", "Projet X", NEW, sender="Paul Durand", frm="8:orgid:paul", text=text)


def primed(rows=None):
    """Un pilote dont la liste est lue et la surveillance amorcée (deux coups d'œil)."""
    page = FakePage(rows or [row(GROUP, "group", "Projet X", 1), row(DM, "dm", "Ana Martin", 2)])
    d = WebApiDriver(page)
    tick(d)
    tick(d)
    page.syncs.clear()
    return d, page


# --- Les indices rendus par la page sont revérifiés champ par champ ---------------------------
def test_events_keep_only_kinds_ids_and_typing():
    out = clean_chat_events({
        "ok": True, "lost": 2, "token": JWT,
        "state": {"own": {"on": True, "ready": True, "age_ms": 1500.0, "epid": "x"}, "tap": {"open": 2, "age_ms": 40, "host": "evil"}},
        "events": [
            {"kind": "new_message", "conv": GROUP, "mid": "1795000000001", "n": 3, "at": 1_800_000_000_000, "source": "both",
             "content": "<p>secret</p>", "token": JWT},
            {"kind": "typing", "conv": DM, "typing": "start", "mri": ANA, "name": "Ana\nMartin " + "x" * 200, "n": 1, "at": 5, "source": "tap"},
            {"kind": "typing", "conv": DM, "typing": "clear", "mri": "8:orgid:" + JWT, "name": 7, "source": "pirate"},
            {"kind": "other", "conv": "", "n": 1, "at": 5, "source": "tap"},
            {"kind": "read_receipt", "conv": GROUP, "mid": "12", "n": "beaucoup", "at": -4},
            # Écartés : sorte hors liste, conversation qui n'en est pas une, saisie sans sens, pas un objet.
            {"kind": "presence", "conv": GROUP},
            {"kind": "new_message", "conv": "19:x@thread.v2/../../etc"},
            {"kind": "new_message", "conv": JWT},
            {"kind": "new_message"},
            {"kind": "typing", "conv": DM, "typing": "peut-être"},
            {"kind": "new_message", "conv": GROUP, "mid": "12; DROP"},
            "pas un objet",
        ],
    })
    assert out == {
        "lost": 2,
        "own": {"ready": True, "age_ms": 1500}, "tap": {"ready": True, "age_ms": 40},
        "events": [
            {"kind": "new_message", "conv": GROUP, "mid": "1795000000001", "n": 3, "at": 1_800_000_000_000, "source": "both"},
            {"kind": "typing", "conv": DM, "typing": "start", "mri": ANA, "name": ("Ana Martin " + "x" * 200)[:80], "n": 1, "at": 5, "source": "tap"},
            {"kind": "typing", "conv": DM, "typing": "clear", "n": 1, "at": 0, "source": ""},
            {"kind": "other", "conv": "", "n": 1, "at": 5, "source": "tap"},
            {"kind": "read_receipt", "conv": GROUP, "n": 1, "at": 0, "source": ""},
            # Un id de message qui n'est pas un nombre tombe ; l'indice reste.
            {"kind": "new_message", "conv": GROUP, "n": 1, "at": 0, "source": ""},
        ],
    }
    assert JWT not in json.dumps(out) and "secret" not in json.dumps(out)


def test_events_are_capped_and_a_refusal_is_an_error():
    many = clean_chat_events({"ok": True, "events": [hint(conv=f"19:c{i}@thread.v2") for i in range(500)]})
    assert len(many["events"]) == 200
    assert many["own"] == {"ready": False, "age_ms": None} and many["tap"] == {"ready": False, "age_ms": None}
    for bad in (None, [], "texte", {"ok": False, "error": "non"}, {"events": []}):
        with pytest.raises(ValueError):
            clean_chat_events(bad)


def test_chat_events_is_a_bounded_long_poll_that_never_alarms_the_page_check(monkeypatch):
    d = WebBridgeDriver()
    calls = []
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: calls.append((op, timeout, args)) or
                        {"ok": True, "events": [hint()], "lost": 0, "state": {"own": {"ready": True, "age_ms": 10}}})
    out = d.chat_events(20, own=False)
    assert out["events"] == [hint()] and out["own"] == {"ready": True, "age_ms": 10}
    # L'attente de la page reste sous le délai de la commande : la réponse arrive avant l'abandon.
    assert calls == [("chatevents", 26.0, {"wait": 20.0, "own": False})]
    d.chat_events(3600)
    assert calls[1] == ("chatevents", 31.0, {"wait": 25.0, "own": True})
    # Une attente sans geste : un échec ne dit rien des repères de la page.
    assert "chatevents" in WebBridgeDriver._QUIET_OPS and {"ping", "diagnose", "mailready"} <= WebBridgeDriver._QUIET_OPS
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: {"ok": False, "error": "opération inconnue : chatevents"})
    with pytest.raises(WebBridgeDriver.ApiError):
        d.chat_events()


def test_a_waiting_long_poll_does_not_hold_the_other_commands():
    """La commande part vers la page comme les autres : pendant qu'elle attend, la file reste libre."""
    import threading
    import time

    d = WebBridgeDriver()
    d._last_poll = time.monotonic()  # la fenêtre Teams de Trame relève la file
    got = {}
    waiter = threading.Thread(target=lambda: got.setdefault("events", d.chat_events(5)), daemon=True)
    waiter.start()
    first = d.next_commands(2.0)
    assert [c["op"] for c in first] == ["chatevents"]
    # Une autre opération passe et répond pendant l'attente.
    pinger = threading.Thread(target=lambda: got.setdefault("ping", d._rpc("ping", timeout=4)), daemon=True)
    pinger.start()
    second = d.next_commands(2.0)
    assert [c["op"] for c in second] == ["ping"]
    d.deliver(second[0]["id"], True, {"title": "Teams", "ready": True})
    pinger.join(2)
    assert got["ping"] == {"title": "Teams", "ready": True} and "events" not in got
    d.deliver(first[0]["id"], True, {"ok": True, "events": [], "lost": 0, "state": {}})
    waiter.join(2)
    assert got["events"]["events"] == []


# --- Diagnostic : des états et des comptes, rien d'autre --------------------------------------
def _page_trouter():
    return {
        "own": {"enabled": True, "state": "ready", "ready": True, "error": JWT, "host_source": "authz", "connects": 2,
                "reconnects": 1, "registrar_status": 200, "unregister_status": 0, "registered_age_s": 61.4, "frames": 40,
                "last_frame_age_s": 3, "last_event_age_s": None, "events": {"new_message": 4, "typing": 2, JWT: 9, "presence": "x"},
                "losses": 0, "epid": "11111111-1111-4111-8111-111111111111", "token": JWT, "host": "go-eu.trouter.teams.microsoft.com"},
        "tap": {"sockets_seen": 1, "sockets_open": 1, "frames": 12, "last_frame_age_s": 9, "last_event_age_s": 30,
                "events": {"new_message": 3}, "losses": 1, "url": "wss://x"},
        "queue": {"size": 0, "dropped": 0, "delivered": 7, "rows": [{"conv": GROUP}]},
        "poll": {"calls": 12, "last_age_s": 2, "waiting": True},
        "surl": "https://x/v4/f/secret/",
    }


def test_trouter_diagnosis_keeps_only_states_and_counts():
    out = clean_trouter_diag(_page_trouter())
    assert out == {
        "own": {"enabled": True, "state": "ready", "ready": True, "error": "other", "host_source": "authz", "connects": 2,
                "reconnects": 1, "registrar_status": 200, "unregister_status": 0, "registered_age_s": 61, "frames": 40,
                "last_frame_age_s": 3, "last_event_age_s": None, "events": {"new_message": 4, "typing": 2}, "losses": 0},
        "tap": {"sockets_seen": 1, "sockets_open": 1, "frames": 12, "last_frame_age_s": 9, "last_event_age_s": 30,
                "events": {"new_message": 3}, "losses": 1},
        "queue": {"size": 0, "dropped": 0, "delivered": 7},
        "poll": {"calls": 12, "last_age_s": 2, "waiting": True},
    }
    text = json.dumps(out)
    for secret in (JWT, "11111111-1111-4111-8111-111111111111", "trouter.teams.microsoft.com", GROUP, "secret"):
        assert secret not in text
    assert clean_trouter_diag(out) == out  # relu une seconde fois par le pilote API : inchangé
    assert clean_trouter_diag(None) is None and clean_trouter_diag("x") is None
    assert clean_trouter_diag({})["own"]["state"] == ""


def test_diagnose_travels_to_the_api_card_and_the_mcp_tool(monkeypatch):
    inner = WebBridgeDriver()
    monkeypatch.setattr(inner, "status", lambda: {"relay": True, "ready": True})
    monkeypatch.setattr(inner, "_rpc", lambda op, timeout=None, **args: {"sign_selftest": {"ok": True, "status": 200},
                                                                         "trouter": _page_trouter()})
    page = inner.diagnose()["diagnose"]
    assert page["trouter"] == clean_trouter_diag(_page_trouter())  # diagnose_teams → page.trouter
    d = WebApiDriver(inner)
    report = d.diagnose()
    assert report["teams_web"]["trouter"] == clean_trouter_diag(_page_trouter())
    assert report["teams_web"]["realtime"]["alive"] is False
    assert JWT not in json.dumps(report)
    # La carte « API Teams web » : mêmes clés qu'avant pour `health`, le temps réel à côté.
    assert set(d.health()) == {"signing", "chatsvc", "msal"}
    rt = d.realtime_health()
    assert rt["trouter"]["own"]["registrar_status"] == 200 and rt["realtime"]["polls"] == 0


def test_api_status_exposes_realtime_without_a_teams_page(make_client):
    client, _watcher, _driver = make_client()
    api = client.get("/api/teams-web").json()["api"]
    assert api["trouter"] is None and api["realtime"] is None


# --- Un indice de message fait relire la liste tout de suite -----------------------------------
def test_a_message_hint_triggers_the_usual_list_sync_and_the_usual_announcement(clock):
    d, page = primed()
    assert d._realtime_note(ALIVE) is False  # prouvé vivant, aucun indice : rien à relire
    tick(d)
    assert page.syncs == []
    # Un message arrive dans Teams ; Trouter le signale.
    page.rows = [new_row("Tu es là ?"), row(DM, "dm", "Ana Martin", 2)]
    assert d._realtime_note(answer(hint(conv=GROUP, mid=str(NEW)))) is True
    assert d._watch_wake.is_set() is False  # c'est la boucle d'attente qui réveille (voir plus bas)
    got = tick(d)
    assert page.syncs == ["S1"]  # relecture incrémentale, par la voie habituelle
    assert [(m.thread_id, m.text, m.id, m.sender) for m in got] == [("title-" + GROUP, "Tu es là ?", str(NEW), "Paul Durand")]
    # Une seconde relecture au coup d'œil suivant (le service peut rendre le message un instant après),
    # puis le rythme espacé reprend ; rien n'est signalé deux fois.
    assert tick(d) == [] and page.syncs == ["S1", "S1"]
    assert tick(d) == [] and page.syncs == ["S1", "S1"]
    rt = d.realtime()
    assert rt["hints"] == {"new_message": 1} and rt["hints_by_source"] == {"own": 1, "tap": 0}
    assert rt["syncs"] == 2 and rt["missed"] == 0 and rt["stretched"] is True


def test_hints_that_change_the_list_sync_and_the_others_do_not(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    for kind in ("message_update", "thread_update", "thread_activity", "read_receipt"):
        assert d._realtime_note(answer(hint(kind))) is True, kind
    assert d._realtime_note(answer({"kind": "other", "conv": "", "n": 1, "at": 0, "source": "tap"})) is True
    for ev in (hint("pins_changed"), hint("typing", DM, typing="start", mri=ANA, name="Ana Martin")):
        assert d._realtime_note(answer(ev)) is False, ev["kind"]


def test_the_periodic_read_stretches_only_while_a_source_is_proven_alive(clock):
    d, page = primed()
    # Rien de prouvé : une relecture à chaque coup d'œil, comme avant.
    for _ in range(3):
        tick(d)
    assert len(page.syncs) == 3
    # Source connectée, trame récente : la relecture périodique s'espace à 30 s.
    page.syncs.clear()
    d._realtime_note(ALIVE)
    for _ in range(5):
        clock.advance(2)
        tick(d)
    assert page.syncs == []
    for _ in range(10):  # la page continue de répondre « vivant »
        clock.advance(2)
        d._realtime_note(ALIVE)
        tick(d)
    assert page.syncs == ["S1"]  # une seule relecture en 30 s
    assert d.realtime()["stretched_ticks"] == 14


@pytest.mark.parametrize("reply", [
    answer(own=False),                          # client non connecté, pas de socket de Teams
    answer(own=True, age=76_000),               # connecté mais muet depuis plus de 75 s
    answer(own=False, tap=True, age=120_000),   # socket de Teams ouverte mais muette
    {"events": [], "lost": 0, "own": {"ready": True, "age_ms": None}, "tap": {"ready": False, "age_ms": None}},
])
def test_a_source_that_is_not_proven_alive_keeps_todays_cadence(clock, reply):
    d, page = primed()
    d._realtime_note(ALIVE)
    tick(d)
    assert page.syncs == []
    d._realtime_note(reply)  # le moment où la preuve tombe
    for _ in range(3):
        tick(d)
    assert len(page.syncs) == 3
    assert d.realtime()["alive"] is False and d.realtime()["stretched"] is False


def test_the_passive_tap_alone_is_enough_when_it_is_proven_alive(clock):
    d, page = primed()
    d._realtime_note(answer(own=False, tap=True, age=40_000))
    tick(d)
    assert page.syncs == [] and d.realtime()["sources"] == {"own": False, "tap": True}


def test_a_silent_page_or_an_error_brings_back_todays_cadence(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    tick(d)
    assert page.syncs == []
    # La page ne répond plus à l'attente longue : la preuve expire d'elle-même.
    clock.advance(WebApiDriver.REALTIME_ALIVE_GRACE + 1)
    tick(d)
    tick(d)
    assert len(page.syncs) == 2
    # Une erreur de l'attente longue : plus rien n'est prouvé, tout de suite.
    page.syncs.clear()
    d._realtime_note(ALIVE)
    tick(d)
    assert page.syncs == []
    d._realtime_failed(RuntimeError("Teams intégré : pas de réponse à « chatevents ».\ntrace"))
    tick(d)
    tick(d)
    assert len(page.syncs) == 2
    rt = d.realtime()
    assert rt["errors"] == 1 and rt["last_error"] == "Teams intégré : pas de réponse à « chatevents »." and rt["alive"] is False


def test_a_reported_loss_resyncs_now_and_distrusts_the_channel_for_a_while(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    assert d._realtime_note(answer(lost=3)) is True
    for _ in range(4):  # encore « vivant », mais plus cru : relecture à chaque coup d'œil
        clock.advance(2)
        d._realtime_note(ALIVE)
        tick(d)
    assert len(page.syncs) == 4
    rt = d.realtime()
    assert rt["lost"] == 3 and rt["alive"] is True and rt["stretched"] is False and rt["distrust_s"] > 500
    # Passé le délai, le rythme espacé reprend.
    clock.advance(WebApiDriver.REALTIME_DISTRUST)
    d._realtime_note(ALIVE)
    page.syncs.clear()
    tick(d)   # relecture due (plus de 30 s)
    tick(d)
    assert page.syncs == ["S1"]


def test_a_message_found_without_its_hint_means_the_channel_does_not_deliver(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    tick(d)
    # Un message arrive, aucun indice : la relecture périodique (30 s) le trouve quand même…
    page.rows = [new_row("Réunion décalée"), row(DM, "dm", "Ana Martin", 2)]
    clock.advance(31)
    d._realtime_note(ALIVE)
    got = tick(d)
    assert [m.text for m in got] == ["Réunion décalée"]
    assert d.realtime()["missed"] == 0  # l'indice peut encore arriver juste après
    # …et faute d'indice, le canal n'est plus cru : relecture à chaque coup d'œil.
    clock.advance(4)
    d._realtime_note(ALIVE)
    page.syncs.clear()
    for _ in range(3):
        tick(d)
    assert len(page.syncs) == 3
    rt = d.realtime()
    assert rt["missed"] == 1 and rt["stretched"] is False and rt["alive"] is True


def test_a_hint_that_arrives_just_after_the_read_is_not_a_miss(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    tick(d)
    page.rows = [new_row("Réunion décalée"), row(DM, "dm", "Ana Martin", 2)]
    clock.advance(31)
    d._realtime_note(ALIVE)
    assert len(tick(d)) == 1          # la relecture périodique a devancé l'indice
    clock.advance(1)
    d._realtime_note(answer(hint(conv=GROUP, mid=str(NEW))))
    clock.advance(4)
    tick(d)
    tick(d)
    assert d.realtime()["missed"] == 0 and d.realtime()["stretched"] is True


def test_until_the_list_is_read_nothing_is_stretched(clock):
    page = FakePage([row(GROUP, "group", "Projet X", 1)])
    d = WebApiDriver(page)
    d._realtime_note(answer(hint()))
    tick(d)  # première lecture : complète
    tick(d)
    assert page.syncs[0] == ""
    # Le service refuse à la relecture suivante : dès lors chaque coup d'œil réessaie, comme avant,
    # même avec un canal vivant.
    d._realtime_note(ALIVE)
    page.fail = "HTTP 503"
    page.syncs.clear()
    clock.advance(31)
    d._realtime_note(ALIVE)
    for _ in range(3):
        tick(d)
    assert page.syncs == ["S1", "", ""]


# --- La boucle d'attente longue ---------------------------------------------------------------
class Stop(Exception):
    pass


def loop(d, replies, enabled=None):
    """Joue la boucle sur une suite de réponses (une exception est levée telle quelle par la page)."""
    asked, slept = [], []
    queue = list(replies)

    def chat_events(wait, own):
        asked.append((wait, own))
        if not queue:
            raise Stop()
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    d._inner.chat_events = chat_events
    if enabled is not None:
        d.realtime_enabled = enabled
    stop = [False]

    def sleep(seconds):
        slept.append(seconds)
        if not queue:
            stop[0] = True

    try:
        d._realtime_loop(lambda: stop[0], sleep)
    except Stop:
        pass
    return asked, slept


def test_the_loop_wakes_the_watch_on_a_message_hint_only(clock):
    d, page = primed()
    asked, slept = loop(d, [ALIVE])
    assert asked[0] == (20.0, True) and d._watch_wake.is_set() is False
    asked, slept = loop(d, [answer(hint("typing", DM, typing="start", mri=ANA, name="Ana Martin"))])
    assert d._watch_wake.is_set() is False and slept == [0.3]  # jamais de boucle serrée sur la page
    loop(d, [answer(hint(conv=GROUP, mid=str(NEW)))])
    assert d._watch_wake.is_set() is True


def test_the_loop_wakes_at_most_once_a_second_under_a_burst(clock):
    d, page = primed()
    asked, slept = loop(d, [answer(hint(mid=str(i))) for i in range(4)])
    # Le premier réveil part tout de suite, les suivants attendent la seconde.
    assert slept == [1.0, 1.0, 1.0]
    assert d.realtime()["hints"] == {"new_message": 4}


def test_the_loop_backs_off_on_errors_and_falls_back_to_polling(clock):
    d, page = primed()
    d._realtime_note(ALIVE)
    boom = WebBridgeDriver.ApiError("opération inconnue : chatevents")
    asked, slept = loop(d, [boom, boom, boom, boom, boom, ALIVE, boom])
    # Doublé, borné à 60 s, remis à zéro par un succès (0,3 s : réponse immédiate sans rien à relire).
    assert slept == [5.0, 10.0, 20.0, 40.0, 60.0, 0.3, 5.0]
    assert d.realtime()["errors"] == 6 and d.realtime()["alive"] is False
    tick(d)
    tick(d)
    assert len(page.syncs) == 2


def test_the_loop_is_not_started_for_a_driver_without_the_op(clock):
    d = WebApiDriver(FakePage())
    d._start_realtime(lambda: True)
    assert d._realtime_thread is None
    d._realtime_loop(lambda: False)  # rend la main tout de suite : rien à attendre


def test_the_loop_runs_in_a_daemon_thread_and_stops_with_the_watch():
    import threading

    page = FakePage([row(GROUP, "group", "Projet X", 1)])
    calls = threading.Event()
    stop = threading.Event()

    def chat_events(wait, own):
        calls.set()
        stop.wait(0.05)
        return ALIVE

    page.chat_events = chat_events
    d = WebApiDriver(page)
    d._start_realtime(stop.is_set)
    thread = d._realtime_thread
    assert thread.daemon is True and thread.name == "trame-realtime"
    assert calls.wait(2)
    d._start_realtime(stop.is_set)
    assert d._realtime_thread is thread  # un seul fil
    stop.set()
    thread.join(2)
    assert not thread.is_alive()


# --- Interrupteur du client Trouter de Trame ---------------------------------------------------
def test_kill_switch_reaches_the_page_and_keeps_the_passive_tap(clock):
    d, page = primed()
    asked, _ = loop(d, [ALIVE], enabled=lambda: False)
    assert asked[0] == (20.0, False) and d.realtime()["enabled"] is False
    # L'écoute passive suffit encore à relire tout de suite.
    loop(d, [answer(hint(conv=DM, mid="3"), own=False, tap=True)], enabled=lambda: False)
    assert d._watch_wake.is_set() is True
    # Un interrupteur qui plante ne coupe rien.
    asked, _ = loop(d, [ALIVE], enabled=lambda: 1 / 0)
    assert asked[0] == (20.0, True)


def test_realtime_setting_defaults_on_and_survives_a_save(make_client, fresh_home):
    from settings import from_config, teams_web_realtime

    assert from_config({}).teams_web.realtime is True and teams_web_realtime({}) is True
    assert teams_web_realtime({"teams_web": "abîmé"}) is True and teams_web_realtime({"teams_web": {"realtime": None}}) is True
    assert from_config({"teams_web": {"realtime": False}}).teams_web.realtime is False
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["teams_web"] = {"realtime": False, "future_option": 1}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, watcher, driver = make_client()
    # La valeur enregistrée l'emporte sur le défaut, et le moteur la donne au pilote.
    assert client.get("/api/settings").json()["settings"]["teams_web"] == {"enabled": True, "realtime": False, "attachments_api": False, "files_api": False, "typing": True}
    assert driver.realtime_enabled() is False
    # Un enregistrement sans rapport ne la change pas, ni les clés inconnues de la section.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert saved["realtime"] is False and saved["future_option"] == 1
    # Réactivé par les réglages : pris en compte sans redémarrer, et gardé sur disque.
    assert client.put("/api/settings", json={"teams_web": {"realtime": True}}).status_code == 200
    assert driver.realtime_enabled() is True
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert saved["realtime"] is True and saved["future_option"] == 1
    # « Teams intégré » lui-même n'a toujours pas d'interrupteur.
    assert client.put("/api/settings", json={"teams_web": {"enabled": False}}).status_code == 422


# --- « En train d'écrire » : la page, complétée par les indices --------------------------------
def test_typing_hints_feed_the_typing_indicator_the_page_cannot_see(clock):
    d, page = primed()
    shown = {"typing": False, "typing_text": None, "seen": None}
    page.activity = lambda thread_id: dict(shown)
    assert d.activity("name:Ana Martin")["typing"] is False
    d._realtime_note(answer(hint("typing", DM, typing="start", mri=ANA, name="Ana Martin")))
    assert d.activity("name:Ana Martin") == {"typing": True, "typing_text": "Ana Martin est en train d'écrire", "seen": None}
    assert d.activity("title-" + GROUP)["typing"] is False  # une autre conversation
    # Fin de saisie signalée : éteint tout de suite.
    d._realtime_note(answer(hint("typing", DM, typing="clear", mri=ANA)))
    assert d.activity("name:Ana Martin")["typing"] is False
    # Sans fin signalée : éteint au bout de quelques secondes.
    d._realtime_note(answer(hint("typing", DM, typing="start", mri=ANA)))
    assert d.activity("name:Ana Martin") == {"typing": True, "typing_text": None, "seen": None}
    clock.advance(WebApiDriver.REALTIME_TYPING_TTL + 1)
    assert d.activity("name:Ana Martin")["typing"] is False
    # Ma propre saisie (un autre appareil) n'allume rien.
    d._realtime_note(answer(hint("typing", DM, typing="start", mri="8:orgid:me", name="Moi")))
    assert d.activity("name:Ana Martin")["typing"] is False
    # Ce que la page montre déjà passe tel quel.
    shown.update(typing=True, typing_text="Ana est en train d’écrire")
    assert d.activity("name:Ana Martin")["typing_text"] == "Ana est en train d’écrire"


def test_a_delivered_message_turns_the_typing_indicator_off(clock):
    d, page = primed()
    page.activity = lambda thread_id: {"typing": False, "typing_text": None, "seen": None}
    d._realtime_note(answer(hint("typing", GROUP, typing="start", mri=ANA, name="Ana Martin")))
    assert d.activity("title-" + GROUP)["typing"] is True
    page.rows = [new_row("Voilà"), row(DM, "dm", "Ana Martin", 2)]
    d._realtime_note(answer(hint(conv=GROUP, mid=str(NEW))))
    assert len(tick(d)) == 1
    assert d.activity("title-" + GROUP)["typing"] is False
