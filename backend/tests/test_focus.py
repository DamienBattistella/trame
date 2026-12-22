from __future__ import annotations
import json

import pytest

from conftest import FakeBrain, RefusingDriver, at_noon
from drivers.mock import MockTeamsDriver
from models import IncomingMessage, Surface

USER_VIEW = "19:ee55@thread.v2"
DM_DRAFT = "19:bb22@thread.v2"
DM_AUTO = "19:aa11@thread.v2"

DIGEST = json.dumps({"summary": "Résumé.", "open_points": [], "topics": [], "search_queries": []})


def _msg(thread_id: str, text: str = "Salut, tu as un moment ?"):
    return IncomingMessage(thread_id=thread_id, sender="Quelqu'un", text=text, received_at="10:00", surface=Surface.dm)


def _looking_at(driver: MockTeamsDriver, thread_id: str = USER_VIEW) -> MockTeamsDriver:
    driver._active = thread_id
    return driver


class NoReturnDriver(MockTeamsDriver):
    """The user's previous conversation can no longer be reopened."""

    def open_thread(self, thread_id: str) -> bool:
        return False if thread_id == USER_VIEW else super().open_thread(thread_id)


class ScreenShareDriver(MockTeamsDriver):
    def is_screen_sharing(self) -> bool:
        return True


def test_focused_restores_previous_even_on_error():
    driver = _looking_at(MockTeamsDriver(interval=9999))
    with pytest.raises(RuntimeError):
        with driver.focused(DM_DRAFT) as focus:
            assert focus.ok and focus.previous == USER_VIEW and driver.active_thread() == DM_DRAFT
            raise RuntimeError("boom")
    assert driver.active_thread() == USER_VIEW and focus.restored is True


def test_focused_without_restore_and_unknown_target():
    driver = _looking_at(MockTeamsDriver(interval=9999))
    with driver.focused(DM_DRAFT, restore=False) as focus:
        pass
    assert focus.ok and focus.restored is None and driver.active_thread() == DM_DRAFT
    with driver.focused("19:inconnu@thread.v2") as focus:
        assert not focus.ok
    assert driver.active_thread() == DM_DRAFT and focus.restored is None


def test_auto_send_restores_user_view(make_client):
    _client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)))
    assert watcher._process(_msg(DM_AUTO)) == "sent"
    assert driver.typed == [(DM_AUTO, "Réponse de test", True)]
    assert driver.opened == [DM_AUTO, USER_VIEW, DM_AUTO, USER_VIEW]
    assert driver.active_thread() == USER_VIEW


def test_auto_send_warns_when_view_cannot_be_restored(make_client):
    _client, watcher, driver = make_client(driver=_looking_at(NoReturnDriver(interval=9999)))
    assert watcher._process(_msg(DM_AUTO)) == "sent"
    assert driver.typed == [(DM_AUTO, "Réponse de test", True)]
    assert any(log.level == "warn" and "rouvrir" in log.text for log in watcher.state.logs)


def test_auto_send_refused_never_types(make_client):
    _client, watcher, driver = make_client(driver=_looking_at(RefusingDriver(interval=9999)))
    assert watcher._process(_msg(DM_AUTO)) == "draft"
    assert driver.typed == [] and driver.active_thread() == USER_VIEW


def test_send_restores_but_compose_leaves_target_open(make_client):
    client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)))
    assert watcher._process(_msg(DM_DRAFT), force_draft=True) == "draft"
    d = watcher.state.drafts[0]
    assert client.post(f"/api/drafts/{d.id}/compose").status_code == 200
    assert driver.active_thread() == DM_DRAFT

    driver._active = USER_VIEW
    assert client.post(f"/api/drafts/{d.id}/send").status_code == 200
    assert driver.active_thread() == USER_VIEW
    assert driver.typed == [(DM_DRAFT, "Réponse de test", False), (DM_DRAFT, "Réponse de test", True)]


def test_brief_reads_target_then_restores(make_client):
    brain = FakeBrain(completion=DIGEST)
    client, _watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)), brain=brain)
    r = client.post(f"/api/threads/{DM_DRAFT}/brief")
    assert r.status_code == 200, r.json()
    assert driver.opened == [DM_DRAFT, USER_VIEW]
    assert driver.active_thread() == USER_VIEW
    assert "Lucas Bernard" in brain.prompts[0]


def test_brief_on_already_open_thread_does_not_switch(make_client):
    client, _watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999), DM_DRAFT),
                                           brain=FakeBrain(completion=DIGEST))
    assert client.post(f"/api/threads/{DM_DRAFT}/brief").status_code == 200
    assert driver.active_thread() == DM_DRAFT and driver.opened == [DM_DRAFT]


def test_brief_unconfirmed_thread_is_409_and_not_cached(make_client):
    brain = FakeBrain(completion=DIGEST)
    client, watcher, driver = make_client(driver=_looking_at(RefusingDriver(interval=9999)), brain=brain)
    r = client.post(f"/api/threads/{DM_DRAFT}/brief")
    assert r.status_code == 409 and r.json()["ok"] is False
    assert "Lucas Bernard" in r.json()["error"]
    assert brain.prompts == []
    assert client.get(f"/api/threads/{DM_DRAFT}/brief").json() == {"ok": True, "brief": None}
    assert driver.active_thread() == USER_VIEW
    assert watcher.state.logs[0].level == "warn"


def test_brief_never_switches_conversation_during_screen_share(make_client):
    brain = FakeBrain(completion=DIGEST)
    client, _watcher, driver = make_client(driver=_looking_at(ScreenShareDriver(interval=9999)), brain=brain)
    r = client.post(f"/api/threads/{DM_DRAFT}/brief")
    assert r.status_code == 409 and "Partage d'écran" in r.json()["error"]
    assert driver.opened == [] and brain.prompts == []
    driver._active = DM_DRAFT
    assert client.post(f"/api/threads/{DM_DRAFT}/brief").status_code == 200


class SummaryBrain(FakeBrain):
    def __init__(self):
        super().__init__()
        self.summaries: list[str] = []

    def draft(self, soul, thread_summary, incoming, github_context="", people_context=""):
        self.summaries.append(thread_summary)
        return super().draft(soul, thread_summary, incoming, github_context)


def test_background_draft_reads_history_then_restores(make_client):
    brain = SummaryBrain()
    _client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)), brain=brain)
    assert watcher._process(_msg(DM_DRAFT)) == "draft"
    assert driver.opened == [DM_DRAFT, USER_VIEW] and driver.active_thread() == USER_VIEW
    assert "Lucas Bernard:" in brain.summaries[0]


def test_history_cache_avoids_reopening_within_ttl(make_client, monkeypatch):
    brain = SummaryBrain()
    _client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)), brain=brain)
    watcher._process(_msg(DM_DRAFT))
    watcher._process(_msg(DM_DRAFT, "Et sinon ?"))
    assert driver.opened == [DM_DRAFT, USER_VIEW]
    assert brain.summaries[0] == brain.summaries[1] != ""
    real = watcher._history[DM_DRAFT]
    watcher._history[DM_DRAFT] = (real[0] - watcher.HISTORY_TTL - 1, real[1])
    watcher._process(_msg(DM_DRAFT, "Toujours là ?"))
    assert driver.opened == [DM_DRAFT, USER_VIEW, DM_DRAFT, USER_VIEW]


def test_history_on_open_thread_does_not_switch(make_client):
    brain = SummaryBrain()
    _client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999), DM_DRAFT), brain=brain)
    watcher._process(_msg(DM_DRAFT))
    assert driver.opened == [] and brain.summaries[0]


def test_history_never_switches_during_screen_share(make_client):
    _client, watcher, driver = make_client(driver=_looking_at(ScreenShareDriver(interval=9999)))
    assert watcher._summary(DM_DRAFT, 15) == ""
    assert driver.opened == [] and DM_DRAFT not in watcher._history


def test_engine_starts_when_teams_driver_cannot_load(monkeypatch, make_client):
    import builtins
    import app as appmod
    from drivers.unavailable import UnavailableDriver
    real_import = builtins.__import__

    def no_uia(name, *args, **kwargs):
        if name == "drivers.windows_uia":
            raise ImportError("No module named 'uiautomation'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setenv("TRAME_DRIVER", "uia")
    monkeypatch.setattr(appmod.os, "name", "nt")
    monkeypatch.setattr(builtins, "__import__", no_uia)
    driver = appmod.make_driver()
    monkeypatch.setattr(builtins, "__import__", real_import)
    assert isinstance(driver, UnavailableDriver)
    client, watcher, _ = make_client(driver=driver)
    assert client.get("/api/state").status_code == 200 and watcher.state.selftest_ok is False
    assert driver.type_focused("19:x@thread.v2", "hello", True, True).ok is False


def test_merge_takes_names_from_teams_and_migrates_raw_labels(make_client):
    from models import WatchEntity, Surface
    _c, watcher, _d = make_client()
    watcher.state.watchlist = [
        WatchEntity(thread_id="name:Chat Bertrand GAUTHIER Offline Last message salut 25/11",
                    display_name="Chat Bertrand GAUTHIER Offline Last message salut 25/11", surface=Surface.dm,
                    watch=True, mode="auto"),
        WatchEntity(thread_id="19:old@thread.v2", display_name="Ancien nom", surface=Surface.dm, watch=False),
        WatchEntity(thread_id="19:gone@thread.v2", display_name="Disparu en Auto", surface=Surface.dm, mode="auto"),
    ]
    merged = watcher._merge([
        WatchEntity(thread_id="name:Bertrand GAUTHIER", display_name="Bertrand GAUTHIER", surface=Surface.dm),
        WatchEntity(thread_id="19:old@thread.v2", display_name="Nouveau nom", surface=Surface.group),
    ])
    by = {w.thread_id: w for w in merged}
    assert by["name:Bertrand GAUTHIER"].watch and by["name:Bertrand GAUTHIER"].mode == "auto"
    assert by["19:old@thread.v2"].display_name == "Nouveau nom" and by["19:old@thread.v2"].surface == Surface.group
    assert "19:gone@thread.v2" in by and not any(t.startswith("name:Chat ") for t in by)


def test_show_in_teams_opens_without_typing(make_client):
    client, _watcher, driver = make_client()
    r = client.post("/api/threads/19%3Abb22%40thread.v2/show")
    assert r.status_code == 200 and driver.active_thread() == "19:bb22@thread.v2" and driver.typed == []
    assert client.post("/api/threads/19%3Ainconnu%40thread.v2/show").status_code == 404


def test_manual_mode_read_suggest_send(make_client):
    client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)))
    t = "19%3Abb22%40thread.v2"
    msgs = client.get(f"/api/threads/{t}/messages").json()["messages"]
    assert msgs and all({"sender", "text", "at", "mine"} <= m.keys() for m in msgs)
    assert driver.active_thread() == USER_VIEW
    assert client.post(f"/api/threads/{t}/suggest").json()["text"] == "Réponse de test"
    assert client.post(f"/api/threads/{t}/send", json={"text": "   "}).status_code == 422
    assert client.post(f"/api/threads/{t}/send", json={"text": "C'est noté."}).json() == {"ok": True}
    assert driver.typed[-1] == (DM_DRAFT, "C'est noté.", True) and driver.active_thread() == USER_VIEW


def test_manual_send_waits_during_screen_share(make_client):
    # Nothing is typed while the screen is shared: the message waits in the outbox.
    client, watcher, driver = make_client(driver=_looking_at(ScreenShareDriver(interval=9999)))
    r = client.post("/api/threads/19%3Abb22%40thread.v2/send", json={"text": "Coucou"})
    assert r.status_code == 200 and r.json()["queued"]["text"] == "Coucou" and driver.typed == []
    watcher.flush_outbox()
    assert driver.typed == [] and watcher.state.outbox[0].status == "waiting"


def test_thread_history_cached_between_clicks(make_client):
    client, _watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)))
    t = "19%3Abb22%40thread.v2"
    client.get(f"/api/threads/{t}/messages")
    client.get(f"/api/threads/{t}/messages")
    assert driver.opened == [DM_DRAFT, USER_VIEW]
    client.get(f"/api/threads/{t}/messages?fresh=true")
    assert driver.opened == [DM_DRAFT, USER_VIEW, DM_DRAFT, USER_VIEW]


class LongThreadDriver(MockTeamsDriver):
    """A conversation of 120 messages, of which Teams can go back as far as asked."""

    def read_context(self, thread_id: str, last_n: int):
        return [IncomingMessage(thread_id=thread_id, sender="Quelqu'un", text=f"Message {i}", received_at="10:00",
                                surface=Surface.dm) for i in range(120)][-last_n:]


def test_thread_history_goes_back_and_reports_the_start(make_client):
    client, _watcher, driver = make_client(driver=_looking_at(LongThreadDriver(interval=9999)))
    t = "19%3Abb22%40thread.v2"
    first = client.get(f"/api/threads/{t}/messages?last=30").json()
    assert len(first["messages"]) == 30 and first["messages"][-1]["text"] == "Message 119" and first["top"] is False
    older = client.get(f"/api/threads/{t}/messages?last=90").json()
    assert len(older["messages"]) == 90 and older["messages"][0]["text"] == "Message 30" and older["top"] is False
    # A longer read covers a shorter one: no new trip to Teams.
    opened = len(driver.opened)
    again = client.get(f"/api/threads/{t}/messages?last=30").json()
    assert len(driver.opened) == opened and again["messages"][0]["text"] == "Message 90" and again["top"] is False
    whole = client.get(f"/api/threads/{t}/messages?last=150").json()
    assert len(whole["messages"]) == 120 and whole["top"] is True
    # Start reached: asking for more needs no other read.
    opened = len(driver.opened)
    assert client.get(f"/api/threads/{t}/messages?last=300").json()["top"] is True and len(driver.opened) == opened


def test_received_message_drops_cached_history(make_client):
    client, watcher, driver = make_client(driver=_looking_at(MockTeamsDriver(interval=9999)))
    unfollowed = next(w for w in watcher.state.watchlist if w.thread_id == "19:ee55@thread.v2")
    t = unfollowed.thread_id.replace(":", "%3A").replace("@", "%40")
    client.get(f"/api/threads/{t}/messages")
    opened = len(driver.opened)
    client.get(f"/api/threads/{t}/messages")
    assert len(driver.opened) == opened
    watcher._on_message(_msg(unfollowed.thread_id, "Nouveau message"))
    client.get(f"/api/threads/{t}/messages")
    assert len(driver.opened) > opened


def test_merge_migrates_unstable_react_ids(make_client):
    from models import WatchEntity, Surface
    _c, watcher, _d = make_client()
    watcher.state.watchlist = [
        WatchEntity(thread_id="menurmh", display_name="Romain CUREAU", surface=Surface.dm, watch=True, mode="auto"),
        WatchEntity(thread_id="menur9z", display_name="Parti", surface=Surface.dm, watch=True),
    ]
    merged = watcher._merge([WatchEntity(thread_id="name:Romain CUREAU", display_name="Romain CUREAU", surface=Surface.dm)])
    by = {w.thread_id: w for w in merged}
    assert by["name:Romain CUREAU"].watch and by["name:Romain CUREAU"].mode == "auto"
    assert "menurmh" not in by and "menur9z" not in by


def test_teams_web_is_the_default_driver_on_windows(monkeypatch):
    import app as appmod
    from drivers.web_bridge import WebBridgeDriver
    monkeypatch.delenv("TRAME_DRIVER", raising=False)
    monkeypatch.setattr(appmod.os, "name", "nt")
    d = appmod.make_driver()
    # « API Teams web » devant (session Teams signée dans la page), pilote de la page dessous.
    assert type(d).__name__ == "WebApiDriver" and isinstance(d.inner, WebBridgeDriver)


class DirectReader(MockTeamsDriver):
    """Lit un fil sur le service de chat sans ouvrir la conversation ; `refuse` simule un repli."""

    def __init__(self, *a, refuse=False, **kw):
        super().__init__(*a, **kw)
        self.refuse = refuse
        self.direct: list[str] = []

    def read_history_direct(self, thread_id, last_n, since=None):
        self.direct.append(thread_id)
        if self.refuse:
            return None
        msgs = [IncomingMessage(thread_id=thread_id, sender="Ana", text=f"API {i}", received_at="10:00",
                                surface=Surface.dm, id=str(1700000000000 + i)) for i in range(3)]
        return msgs, True


def test_thread_read_on_the_chat_service_never_opens_the_conversation(make_client):
    client, _watcher, driver = make_client(driver=_looking_at(DirectReader(interval=9999)))
    msgs = client.get(f"/api/threads/19%3Abb22%40thread.v2/messages").json()["messages"]
    assert [m["text"] for m in msgs] == ["API 0", "API 1", "API 2"]
    assert driver.direct == [DM_DRAFT]
    # Ni ouverture ni retour : la vue de l'utilisateur et l'état lu de la conversation restent.
    assert driver.opened == [] and driver.active_thread() == USER_VIEW


def test_thread_read_falls_back_to_opening_the_conversation(make_client):
    client, _watcher, driver = make_client(driver=_looking_at(DirectReader(interval=9999, refuse=True)))
    msgs = client.get(f"/api/threads/19%3Abb22%40thread.v2/messages").json()["messages"]
    assert msgs and driver.direct == [DM_DRAFT]
    assert driver.opened == [DM_DRAFT, USER_VIEW]  # lu par la page, vue rendue ensuite


def test_draft_context_is_read_without_opening_the_conversation(make_client):
    _client, watcher, driver = make_client(driver=_looking_at(DirectReader(interval=9999)))
    at_noon(watcher)
    text = watcher._summary(DM_DRAFT, 10)
    assert "Ana: API 2" in text and driver.opened == []
