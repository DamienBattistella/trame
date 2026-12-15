"""Favoris synchronisés avec Teams : la section « Favoris » de Teams web est la source."""
from __future__ import annotations
import json

import pytest

from drivers.base import TeamsFavoritesFull
from drivers.mock import MockTeamsDriver
from drivers.web_bridge import WebBridgeDriver

SOFIA, LUCAS, PROD, CHIARA = "19:aa11@thread.v2", "19:bb22@thread.v2", "19:dd44@thread.v2", "19:ee55@thread.v2"


def _rail(expanded: bool = True) -> list[dict]:
    # Ce que rend l'opération « list » du pont : en-têtes de dossiers puis leurs lignes.
    return [
        {"label": "Vues rapides Mentions", "aria": "expanded=true", "id": ""},
        {"label": "Favoris Foundation 24/11", "aria": "expanded=true" if expanded else "", "id": "", "folder": "favorites"},
        *([{"label": "Foundation 24/11 Vous : ok", "id": "title-chat-list-item_19:f00@thread.v2", "fav": True},
           {"label": "Hexaflux 26/11 Santiago: bonjour", "id": "title-chat-list-item_19:4e@thread.v2", "fav": True}]
          if expanded else []),
        # Une section perso repliée : son nom seul, jamais une conversation.
        {"label": "Projets", "aria": "", "id": "", "folder": "section"},
        {"label": "Conversations Marion", "aria": "expanded=true", "id": "", "folder": "section"},
        {"label": "Marion Guernoté 09:38", "id": "title-chat-list-item_19:a1@thread.v2"},
    ]


def test_bridge_reads_the_favorites_section_in_teams_order():
    d = WebBridgeDriver()
    seen: list[list[str]] = []
    d.on_favorites = seen.append
    d._rpc = lambda op, **_: _rail()
    names = [c.display_name for c in d.list_conversations()]
    assert names == ["Foundation", "Hexaflux", "Marion Guernoté"]
    assert d.teams_favorites() == ["title-19:f00@thread.v2", "title-19:4e@thread.v2"]
    assert seen == [["title-19:f00@thread.v2", "title-19:4e@thread.v2"]]
    d.list_conversations()
    assert len(seen) == 1, "même section : pas de nouvel appel"


def test_collapsed_favorites_section_says_nothing():
    d = WebBridgeDriver()
    seen: list[list[str]] = []
    d.on_favorites = seen.append
    d._rpc = lambda op, **_: _rail(expanded=False)
    d.list_conversations()
    assert d.teams_favorites() is None and seen == []


def test_empty_favorites_section_is_an_answer():
    d = WebBridgeDriver()
    seen: list[list[str]] = []
    d.on_favorites = seen.append
    d._rpc = lambda op, **_: [r for r in _rail() if not r.get("fav")]
    d.list_conversations()
    assert d.teams_favorites() == [] and seen == [[]]


def test_trame_favorites_follow_teams(make_client, fresh_home):
    _c, watcher, _d = make_client()
    watcher.state.favorites = [LUCAS, SOFIA, CHIARA]
    watcher._sync_teams_favorites([PROD, SOFIA, LUCAS])
    # Ceux que Teams n'a plus partent ; l'ordre de Trame reste pour les autres ; les
    # nouveaux suivent, dans l'ordre de Teams.
    assert watcher.state.favorites == [LUCAS, SOFIA, PROD]
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))["favorites"]
    assert saved == [LUCAS, SOFIA, PROD]


class TeamsFavoritesDriver(MockTeamsDriver):
    supports_teams_favorites = True

    def __init__(self, *a, accept: bool = True, full: bool = False, **kw):
        super().__init__(*a, **kw)
        self.accept, self.calls = accept, []
        self.full = full

    def set_teams_favorite(self, thread_id: str, favorite: bool) -> bool:
        self.calls.append((thread_id, favorite))
        if favorite and self.full:
            raise TeamsFavoritesFull()
        if not self.accept:
            self.last_error = "Teams intégré : entrée « Supprimer de la section » introuvable"
        return self.accept


def test_star_in_trame_sets_the_favorite_in_teams(make_client, fresh_home):
    driver = TeamsFavoritesDriver(interval=9999)
    client, watcher, _ = make_client(driver=driver)
    assert client.post(f"/api/favorite/{SOFIA}", json={"favorite": True}).json()["favorites"] == [SOFIA]
    assert client.post(f"/api/favorite/{SOFIA}", json={"favorite": False}).json()["favorites"] == []
    assert driver.calls == [(SOFIA, True), (SOFIA, False)]


def test_teams_refusal_changes_nothing(make_client, fresh_home):
    driver = TeamsFavoritesDriver(interval=9999, accept=False)
    client, watcher, _ = make_client(driver=driver)
    watcher.state.favorites = [SOFIA]
    r = client.post(f"/api/favorite/{SOFIA}", json={"favorite": False})
    assert r.status_code == 502 and "Supprimer de la section" in str(r.json())
    assert client.post(f"/api/favorite/{LUCAS}", json={"favorite": True}).status_code == 502
    assert watcher.state.favorites == [SOFIA]


def test_favorites_beyond_teams_limit_keep_their_order_across_sync_and_restart(make_client):
    driver = TeamsFavoritesDriver(interval=9999, full=True)
    client, watcher, _ = make_client(driver=driver)
    watcher._page_favorites([SOFIA, LUCAS])

    url = f"/api/favorite/{CHIARA}"
    assert client.post(url, json={"favorite": True}).json()["favorites"] == [SOFIA, LUCAS, CHIARA]
    assert client.post(url, json={"favorite": True}).json()["favorites"] == [SOFIA, LUCAS, CHIARA]
    assert driver.calls == [(CHIARA, True)]
    client.put("/api/favorites", json={"order": [CHIARA, SOFIA, LUCAS]})

    client, watcher, driver = make_client(driver=TeamsFavoritesDriver(interval=9999))
    assert watcher.state.favorites == [CHIARA, SOFIA, LUCAS]
    watcher._page_favorites([LUCAS, PROD])
    assert watcher.state.favorites == [CHIARA, LUCAS, PROD]
    assert client.post(url, json={"favorite": False}).json()["favorites"] == [LUCAS, PROD]
    assert driver.calls == []

    assert client.post(url, json={"favorite": True}).json()["favorites"] == [LUCAS, PROD, CHIARA]
    assert driver.calls == [(CHIARA, True)]


def test_local_favorite_joins_sync_when_pinned_from_teams(make_client, fresh_home):
    driver = TeamsFavoritesDriver(interval=9999, full=True)
    client, watcher, _ = make_client(driver=driver)
    client.post(f"/api/favorite/{SOFIA}", json={"favorite": True})
    watcher._page_favorites([SOFIA])
    saved = json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    assert saved["local_favorites"] == []

    watcher._page_favorites([])
    assert watcher.state.favorites == []


# --- Épingler par le service de chat (WebApiDriver), la page en repli -------------------
def test_api_pins_with_proof_and_falls_back_to_the_page_only_when_nothing_left():
    from drivers.web_api import WebApiDriver

    class Inner:
        chat_aliases: dict = {}
        last_error = None
        page_calls: list = []
        reply: dict = {"ok": True}

        @staticmethod
        def chat_id(t):
            return t[len("title-"):] if t.startswith("title-") else None

        def teams_pin_api(self, thread_id, pinned):
            return dict(Inner.reply)

        def set_teams_favorite(self, thread_id, favorite):
            Inner.page_calls.append((thread_id, favorite))
            return True

        def _items(self):
            return []
    d = WebApiDriver(Inner())
    assert d.set_teams_favorite("title-19:a@thread.v2", True) is True
    assert d.routes()["pin"]["via"] == "api" and Inner.page_calls == []
    Inner.reply = {"ok": False, "attempted": False, "limitReached": True, "error": "limite atteinte"}
    with pytest.raises(TeamsFavoritesFull, match="limite atteinte"):
        d.set_teams_favorite("title-19:a@thread.v2", True)
    assert Inner.page_calls == [] and d.routes()["pin"]["via"] == "api"
    Inner.reply = {"ok": False, "attempted": False, "error": "épinglées illisibles"}
    assert d.set_teams_favorite("title-19:a@thread.v2", True) is True
    assert Inner.page_calls == [("title-19:a@thread.v2", True)] and d.routes()["pin"]["via"] == "page"
    # Parti sans preuve : jamais refait par la page (un double clic serait pire).
    Inner.reply = {"ok": False, "attempted": True, "uncertain": True, "error": "écrit mais pas encore relu"}
    assert d.set_teams_favorite("title-19:a@thread.v2", False) is False
    assert len(Inner.page_calls) == 1 and "relu" in d.last_error
    # Sans identifiant Teams prouvé : la page, comme avant.
    assert d.set_teams_favorite("name:Ana Martin", True) is True and len(Inner.page_calls) == 2


# --- Les épinglées de Teams (lues par le service) font foi pour les favoris de Trame ----
class PinnedDriver(MockTeamsDriver):
    teams_pins_authoritative = True
    can_read_preferences = True

    def __init__(self, *a, prefs=None, **kw):
        super().__init__(*a, **kw)
        self.prefs = prefs or {}
        self.opened: list = []

    def teams_preferences(self, fresh=False):
        return dict(self.prefs)

    def open_older(self, thread_id):
        from models import Surface, WatchEntity
        self.opened.append(thread_id)
        return WatchEntity(thread_id=thread_id, display_name="Vieux projet", surface=Surface.group)


def test_trame_favorites_follow_teams_pins_and_missing_ones_join_the_list(make_client, fresh_home):
    _c, watcher, _d = make_client()
    OLD = "19:old@thread.v2"
    watcher.driver = PinnedDriver(prefs={"pinned": [PROD, OLD, SOFIA], "pinned_total": 3, "pinned_unlinked": {}, "recent_reactions": []})
    watcher.state.favorites = [LUCAS, SOFIA, CHIARA]
    assert watcher.sync_pinned_from_teams() is None
    assert any(w.thread_id == OLD and w.watch for w in watcher.state.watchlist)  # entrée, suivie comme toutes
    assert watcher.state.favorites == [SOFIA, PROD, OLD]
    # La section « Favoris » de la page ne décide plus.
    watcher._page_favorites([LUCAS])
    assert watcher.state.favorites == [SOFIA, PROD, OLD]


def test_nothing_moves_while_a_pin_is_not_linked_yet(make_client, fresh_home):
    _c, watcher, _d = make_client()
    watcher.driver = PinnedDriver(prefs={"pinned": [PROD], "pinned_total": 2, "pinned_unlinked": {"group": 1}, "recent_reactions": []})
    watcher.state.favorites = [LUCAS, SOFIA]
    assert "reliées" in watcher.sync_pinned_from_teams()
    assert watcher.state.favorites == [LUCAS, SOFIA]


def test_drivers_without_teams_pins_keep_the_page_section(make_client, fresh_home):
    _c, watcher, _d = make_client()
    watcher.state.favorites = [LUCAS]
    assert watcher.sync_pinned_from_teams() == "pilote sans épinglées Teams"
    watcher._page_favorites([PROD])
    assert watcher.state.favorites == [PROD]


def test_last_pinned_sync_is_visible(make_client, fresh_home, monkeypatch):
    client, watcher, _d = make_client()
    watcher.driver = PinnedDriver(prefs={"pinned": [PROD], "pinned_total": 1, "pinned_unlinked": {}, "recent_reactions": []})
    assert client.get("/api/teams/preferences").json()["pinned_sync"] is None
    # Un tour de la boucle, sans attendre : arrêt demandé juste après.
    waits = iter([False, True])
    monkeypatch.setattr(watcher._stop, "wait", lambda *_a: next(waits))
    watcher._pinned_loop()
    sync = client.get("/api/teams/preferences").json()["pinned_sync"]
    assert sync["runs"] == 1 and sync["result"] == "aligné" and sync["at"]
