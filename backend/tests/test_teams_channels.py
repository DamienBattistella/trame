"""« Équipes » : les équipes Teams et leurs canaux, parcourus sans être suivis. Un canal lu ne
rejoint la liste des conversations qu'au premier geste de l'utilisateur."""
from __future__ import annotations

import json
import time

import pytest

from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver
from models import Surface, WatchEntity
from tests.test_web_api_list import FakePage, row

NOW = int(time.time() * 1000)
HOUR = 3600 * 1000
TEAM, DEPLOY, PRIVATE = "19:interop@thread.tacv2", "19:deploy@thread.tacv2", "19:incidents@thread.tacv2"
SHOWN = WatchEntity(thread_id="name:Ana Martin", display_name="Ana Martin", surface=Surface.dm)


def _team(tid=TEAM, name="Plateforme Interop", channels=(), **over):
    return {"id": tid, "name": name, "archived": False, "hidden": False, "channels": list(channels), **over}


def _channel(tid, name, **over):
    return {"id": tid, "name": name, "general": False, "kind": "standard", **over}


LISTING = [_team(channels=[_channel(PRIVATE, "Incidents", kind="private"), _channel(DEPLOY, "Déploiements"),
                           _channel(TEAM, "Général", general=True)])]
ROWS = [row(DEPLOY, "channel", NOW - HOUR, topic="Déploiements", space=TEAM, team="Plateforme Interop"),
        row(TEAM, "channel", NOW - 5 * HOUR, topic="", space=TEAM, team="Plateforme Interop"),
        row("19:perdu@thread.tacv2", "channel", NOW - 9 * HOUR, topic="Orphelin", space="19:inconnue@thread.tacv2")]


class Page(FakePage):
    def __init__(self, listing, rows=ROWS):
        super().__init__([SHOWN], rows)
        self.listing, self.asked = listing, 0

    def teams_channels_api(self):
        self.asked += 1
        if isinstance(self.listing, Exception):
            raise self.listing
        return self.listing


def _driver(listing=LISTING, rows=ROWS):
    d = WebApiDriver(Page(listing, rows))
    d.list_conversations()
    return d


# --- pilote de la page : ce qui vient de Teams est revérifié ---
def test_bridge_answer_is_revalidated(monkeypatch):
    d = WebBridgeDriver()
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **a: {"ok": True, "teams": [
        {"id": TEAM, "name": " Plateforme\nInterop ", "archived": "oui", "hidden": True, "token": "eyJ", "channels": [
            {"id": DEPLOY, "name": "Déploiements", "kind": "mystère", "general": 1},
            {"id": "19:x@thread.tacv2/../y", "name": "Forgé"}, {"id": PRIVATE, "name": ""}, "bruit"]},
        {"id": "https://evil.example.com", "name": "Forgée", "channels": []}, None]})
    assert d.teams_channels_api() == [
        {"id": TEAM, "name": "Plateforme Interop", "archived": False, "hidden": True, "channels": [
            {"id": DEPLOY, "name": "Déploiements", "general": False, "kind": "standard"}]}]


def test_bridge_refusal_raises_with_its_status(monkeypatch):
    d = WebBridgeDriver()
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **a: {"ok": False, "status": 403, "error": "refusé"})
    with pytest.raises(WebBridgeDriver.ApiError) as e:
        d.teams_channels_api()
    assert e.value.status == 403


# --- pilote « API Teams web » : l'agrégateur, complété par le service de chat ---
def test_channels_are_ordered_and_dated_by_the_chat_service():
    out = _driver().teams_channels()
    assert out["complete"] is True
    [team] = out["teams"]
    # « Général » d'abord, puis l'ordre alphabétique.
    assert [(c["thread_id"], c["name"], c["kind"], c["last_activity_at"]) for c in team["channels"]] == [
        (TEAM, "Général", "standard", NOW - 5 * HOUR),
        (DEPLOY, "Déploiements", "standard", NOW - HOUR),
        (PRIVATE, "Incidents", "private", None)]
    assert team["channels"][1]["label"] == "Plateforme Interop › Déploiements"
    # Le dernier message : le fil ouvert dans l'interface se relit quand il change.
    assert team["channels"][1]["last_message_id"] == str(NOW - HOUR)


def test_teams_keep_their_order_hidden_then_archived_last():
    out = _driver([_team(name="Close", archived=True), _team(name="Masquée", hidden=True), _team(name="B"), _team(name="A")]).teams_channels()
    assert [t["name"] for t in out["teams"]] == ["B", "A", "Masquée", "Close"]  # sinon, l'ordre de Teams


@pytest.mark.parametrize("listing", [RuntimeError("HTTP 403"), []])
def test_without_the_aggregator_the_channels_already_seen_are_shown_as_partial(listing):
    d = _driver(listing)
    out = d.teams_channels()
    assert out["complete"] is False
    assert [(t["id"], t["name"], [c["name"] for c in t["channels"]]) for t in out["teams"]] == [
        (TEAM, "Plateforme Interop", ["Général", "Déploiements"]),
        ("other", "Autres canaux", ["Orphelin"])]  # équipe inconnue : pas de nom inventé
    assert out["teams"][1]["channels"][0]["label"] == "Orphelin"
    assert "canaux déjà vus" in d.routes()["teams"]["reason"]


def test_no_source_at_all_raises():
    class Down(Page):
        def chat_list(self, sync=""):
            raise RuntimeError("401")
    with pytest.raises(RuntimeError, match="HTTP 403"):
        WebApiDriver(Down(RuntimeError("HTTP 403"))).teams_channels()


def test_the_listing_is_reused_until_asked_again():
    d = _driver()
    d.teams_channels()
    d._chat.rows[DEPLOY]["last"]["ts"] = NOW
    out = d.teams_channels()
    assert d._inner.asked == 1
    assert out["teams"][0]["channels"][1]["last_activity_at"] == NOW  # l'heure, elle, suit le service
    d.teams_channels(fresh=True)
    assert d._inner.asked == 2


def test_only_a_listed_channel_can_be_linked():
    d = _driver()
    d.teams_channels()
    assert DEPLOY not in d._chat.mapped  # parcourir ne relie rien
    assert d.open_channel("19:invente@thread.tacv2") is None
    entity = d.open_channel(DEPLOY)
    assert (entity.display_name, entity.surface) == ("Plateforme Interop › Déploiements", Surface.channel)
    assert d._chat.mapped[DEPLOY] == DEPLOY


# --- moteur : parcourir n'est pas suivre ---
MOCK_CHANNEL = "19:team0canal1@thread.tacv2"


def _listed(watcher):
    return any(w.thread_id == MOCK_CHANNEL for w in watcher.state.watchlist)


def test_reading_a_channel_does_not_add_it_to_the_list(make_client, fresh_home):
    client, watcher, _driver_ = make_client()
    r = client.get("/api/teams/channels").json()
    assert r["ok"] and r["supported"] and r["complete"]
    assert MOCK_CHANNEL in [c["thread_id"] for c in r["teams"][0]["channels"]]
    thread = client.get(f"/api/threads/{MOCK_CHANNEL}/messages").json()
    assert len(thread["messages"]) == 3
    # Ni dans la liste, ni enregistré, ni suivi par les relances ou les brouillons.
    assert not _listed(watcher)
    assert MOCK_CHANNEL not in (fresh_home / "config.json").read_text(encoding="utf-8")
    assert not watcher.state.drafts and not watcher.state.follow_ups
    # Un message lu là se retrouve dans la recherche sous le nom du canal, jamais sous son id.
    [hit] = client.get("/api/search", params={"q": "Vérifié côté labo"}).json()["results"]
    assert hit["conversation"] == "Plateforme Interop › Déploiements"


def test_a_channel_open_before_a_restart_is_found_again(make_client):
    client, watcher, _driver_ = make_client()
    assert watcher._channels == {}
    assert client.get(f"/api/threads/{MOCK_CHANNEL}/messages").status_code == 200
    assert client.get("/api/threads/19:inconnu@thread.tacv2/messages").status_code == 404


def test_writing_in_a_channel_adds_it_to_the_list(make_client, fresh_home):
    client, watcher, driver = make_client()
    client.get("/api/teams/channels")
    assert client.post(f"/api/threads/{MOCK_CHANNEL}/send", json={"text": "Merci !"}).status_code == 200
    assert driver.typed == [(MOCK_CHANNEL, "Merci !", True)]
    entity = next(w for w in watcher.state.watchlist if w.thread_id == MOCK_CHANNEL)
    assert (entity.display_name, entity.surface) == ("Plateforme Interop › Déploiements", Surface.channel)
    # Gardé au redémarrage et aux relectures de la liste.
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert MOCK_CHANNEL in saved["opened"]


def test_a_favorite_channel_joins_the_list(make_client):
    client, watcher, _driver_ = make_client()
    client.get("/api/teams/channels")
    assert client.post(f"/api/favorite/{MOCK_CHANNEL}", json={"favorite": True}).status_code == 200
    assert _listed(watcher) and MOCK_CHANNEL in watcher.state.favorites


def test_drivers_without_teams_say_so_and_failures_are_told(make_client, monkeypatch):
    client, watcher, driver = make_client()

    def down(fresh=False):
        raise RuntimeError("HTTP 403")
    monkeypatch.setattr(driver, "teams_channels", down)
    r = client.get("/api/teams/channels")
    assert r.status_code == 503 and "HTTP 403" in r.text
    monkeypatch.setattr(driver, "can_browse_teams", False)
    assert client.get("/api/teams/channels").json() == {"ok": True, "supported": False, "complete": False, "teams": []}


# --- réglages : la vue ouverte et les équipes dépliées survivent ---
def test_teams_view_choices_are_saved_and_survive_other_saves(make_client, fresh_home):
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("ui", {}).update({"inbox_view": "teams", "teams_open": [TEAM, "other"], "future_option": 7})
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver_ = make_client()
    ui = client.get("/api/settings").json()["settings"]["ui"]
    assert (ui["inbox_view"], ui["teams_open"]) == ("teams", [TEAM, "other"])
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["inbox_view"], saved["teams_open"], saved["future_option"]) == ("teams", [TEAM, "other"], 7)
    assert client.put("/api/settings", json={"ui": {"teams_open": []}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["ui"]
    assert (saved["inbox_view"], saved["teams_open"], saved["future_option"]) == ("teams", [], 7)


def test_teams_view_choices_default_when_absent_and_refuse_bad_values(make_client):
    from settings import from_config

    ui = from_config({"ui": {}}).ui
    assert (ui.inbox_view, ui.teams_open) == ("chats", [])
    ui = from_config({"ui": {"inbox_view": "x", "teams_open": [TEAM, 3, "nope", TEAM]}}).ui
    assert (ui.inbox_view, ui.teams_open) == ("chats", [TEAM])
    client, _watcher, _driver_ = make_client()
    assert client.put("/api/settings", json={"ui": {"teams_open": ["nope"]}}).status_code == 422
