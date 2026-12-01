from __future__ import annotations

SEND = "/api/threads/19%3Abb22%40thread.v2/send"


def _presenting(watcher, driver, on: bool):
    driver.my_presence = "presenting" if on else "available"
    watcher.apply_own_status()


def test_presenting_counts_as_screen_sharing(make_client):
    client, watcher, driver = make_client()
    assert watcher.state.capabilities.own_status
    _presenting(watcher, driver, True)
    assert watcher.state.my_presence == "presenting" and watcher.state.screen_sharing
    assert any("Présentation en cours" in l.text for l in watcher.state.logs)
    # Nothing is typed in Teams while presenting: the message waits in the outbox.
    r = client.post(SEND, json={"text": "Je te réponds après"}).json()
    assert r["queued"]["reason"].startswith("Partage d'écran") and driver.typed == []


def test_end_of_presentation_resumes(make_client):
    client, watcher, driver = make_client()
    watcher.outbox_auto = False
    _presenting(watcher, driver, True)
    client.post(SEND, json={"text": "Après la démo"})
    _presenting(watcher, driver, False)
    assert not watcher.state.screen_sharing
    assert any("Présentation terminée" in l.text for l in watcher.state.logs)
    watcher.flush_outbox()
    assert driver.typed[-1][1] == "Après la démo"


def test_guard_off_ignores_presenting(make_client):
    client, watcher, driver = make_client()
    watcher.cfg.setdefault("safety", {})["auto_pause_on_screen_share"] = False
    _presenting(watcher, driver, True)
    assert not watcher.state.screen_sharing
    assert client.post(SEND, json={"text": "Coucou"}).json() == {"ok": True}


def _ended(watcher) -> int:
    return sum("Présentation terminée" in l.text for l in watcher.state.logs)


def test_a_failed_status_read_does_not_end_the_presentation(make_client, monkeypatch):
    client, watcher, driver = make_client()
    watcher.outbox_auto = False
    _presenting(watcher, driver, True)

    def broken(with_message: bool = False):
        raise RuntimeError("Teams ne répond pas")

    with monkeypatch.context() as m:
        m.setattr(driver, "my_status", broken)
        watcher.apply_own_status()
    assert watcher.state.my_presence == "presenting" and watcher.state.screen_sharing
    # Un statut illisible ne dit pas non plus que la présentation est finie.
    driver.my_presence = None
    watcher.apply_own_status()
    assert client.get("/api/me/status").json()["presence"] is None
    assert watcher.state.my_presence == "presenting" and watcher.state.screen_sharing
    assert _ended(watcher) == 0
    r = client.post(SEND, json={"text": "Pas pendant la démo"}).json()
    assert r["queued"]["reason"].startswith("Partage d'écran") and driver.typed == []
    # Teams affiche de nouveau un statut reconnu : Trame reprend, une seule fois.
    _presenting(watcher, driver, False)
    watcher.apply_own_status()
    assert watcher.state.my_presence == "available" and not watcher.state.screen_sharing
    assert _ended(watcher) == 1
    watcher.flush_outbox()
    assert driver.typed[-1][1] == "Pas pendant la démo"


def test_a_failed_read_outside_a_presentation_keeps_the_last_status(make_client, monkeypatch):
    _client, watcher, driver = make_client()
    driver.my_presence = "busy"
    watcher.apply_own_status()
    monkeypatch.setattr(driver, "my_status", lambda with_message=False: (_ for _ in ()).throw(RuntimeError("non")))
    watcher.apply_own_status()
    assert watcher.state.my_presence == "busy" and not watcher.state.screen_sharing


def test_reading_the_status_from_trame_ends_the_presentation_too(make_client):
    client, watcher, driver = make_client()
    _presenting(watcher, driver, True)
    driver.my_presence = "available"
    assert client.get("/api/me/status").json()["presence"] == "available"
    assert watcher.state.my_presence == "available" and not watcher.state.screen_sharing
    assert _ended(watcher) == 1
    watcher.apply_own_status()
    assert _ended(watcher) == 1
