"""WebApiDriver : photos de profil lues sur le middletier par l'identifiant de la personne, et non
plus sur les avatars que la page a chargés (aucun dans la fenêtre Teams masquée), repli sur la page."""
from __future__ import annotations

import base64

import pytest

from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver

PHOTO = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x00" * 60).decode()
MOI, ANA_OID = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
ME = f"8:orgid:{MOI}"
ANA, PAUL = f"8:orgid:{ANA_OID}", "8:orgid:paul"
DM_ANA, DM_PAUL, GROUP = f"19:{ANA_OID}_{MOI}@unq.gbl.spaces", "19:paul_moi@unq.gbl.spaces", "19:projet@thread.v2"


class FakePage:
    def __init__(self, photos=None, fail=None):
        self.photos = photos or {}
        self.fail = fail
        self.asked: list[list[str]] = []
        self.page: list[str] = []

    def teams_people(self, kind, **args):
        assert kind == "photos"
        self.asked.append(list(args["mris"]))
        if self.fail:
            raise WebBridgeDriver.ApiError(self.fail)
        mine = {("me" if m == "me" else m): self.photos.get(ME if m == "me" else m) for m in args["mris"]}
        return {"ok": True, "photos": {m: p for m, p in mine.items() if p}}

    def people_photos(self, known=()):
        self.page.append("people")
        return {"page": PHOTO}

    def my_photo(self):
        self.page.append("me")
        return None


def driver(page: FakePage) -> WebApiDriver:
    d = WebApiDriver(page)
    st = d._chat
    st.me, st.ok = ME, True
    st.rows = {
        "c-ana": {"id": "c-ana", "kind": "dm", "other": ANA},
        "c-paul": {"id": "c-paul", "kind": "dm", "other": PAUL},
        "c-self": {"id": "c-self", "kind": "dm", "other": ME},
        "c-group": {"id": "c-group", "kind": "group"},
    }
    st.mapped = {DM_PAUL: "c-paul", "48:notes": "c-self", GROUP: "c-group"}
    st.dm_others = {t: m for t in (DM_ANA, DM_PAUL, "48:notes", GROUP) if (m := d._dm_other(t, st.mapped))}
    return d


def test_the_person_of_a_one_to_one_comes_from_the_service_or_from_the_chat_id():
    d = driver(FakePage())
    # Paul from the row the chat service gave; Ana (not linked to the service yet) from the id
    # of the chat itself; never oneself, never a group.
    assert d._chat.dm_others == {DM_PAUL: PAUL, DM_ANA: ANA}
    assert d._dm_other(f"19:{MOI}_{MOI}@unq.gbl.spaces", {}) is None


def test_photos_of_every_one_to_one_come_from_the_middletier():
    page = FakePage({ANA: PHOTO, PAUL: "javascript:alert(1)"})
    assert driver(page).people_photos() == {DM_ANA: PHOTO}
    # Only the other person of 1:1 chats: never oneself, never a group.
    assert page.asked == [sorted([ANA, PAUL])] and page.page == []


def test_people_without_photo_wait_for_the_full_round():
    page = FakePage({ANA: PHOTO})
    d = driver(page)
    d.people_photos()
    d.people_photos([DM_ANA])  # Paul had none a moment ago: not asked again
    assert page.asked == [sorted([ANA, PAUL])]
    d.people_photos()  # the full round asks everyone again
    assert page.asked[-1] == sorted([ANA, PAUL])


def test_own_photo_comes_from_the_middletier():
    page = FakePage({ME: PHOTO})
    # « me » is resolved by the page: the engine only learns its own id after the list.
    assert driver(page).my_photo() == PHOTO and page.asked == [["me"]] and page.page == []


def test_falls_back_on_the_page_when_the_middletier_refuses():
    page = FakePage(fail="middletier inconnu pour l'instant")
    d = driver(page)
    assert d.people_photos() == {"page": PHOTO}
    assert d.my_photo() is None
    assert page.page == ["people", "me"]


def test_before_teams_is_ready_the_next_round_tries_again():
    page = FakePage(fail="middletier inconnu pour l'instant")
    d = WebApiDriver(page)  # list not read yet, no session
    with pytest.raises(RuntimeError):
        d.people_photos()
    with pytest.raises(RuntimeError):
        d.my_photo()
    assert page.page == []


def test_watcher_asks_again_at_the_next_round_after_a_failed_read(make_client):
    _, watcher, driver = make_client()
    calls = []

    def not_ready(known=()):
        calls.append("people")
        raise RuntimeError("liste des conversations pas encore lue")

    def me_not_ready():
        calls.append("me")
        raise RuntimeError("session Teams pas encore prête")

    driver.people_photos, driver.my_photo = not_ready, me_not_ready
    watcher._photo_at = watcher._people_photo_at = None  # as at start-up
    watcher.apply_people_photos()
    watcher.apply_my_photo()
    watcher.apply_people_photos()
    watcher.apply_my_photo()
    # Not held back for minutes: each round tries again until Teams answers.
    assert calls == ["people", "me", "people", "me"]
    driver.people_photos, driver.my_photo = (lambda known=(): {}), (lambda: PHOTO)
    watcher.apply_people_photos()
    watcher.apply_my_photo()
    assert watcher.state.my_photo == PHOTO


def test_own_photo_is_served_under_ones_own_name(make_client):
    from models import Surface, WatchEntity
    client, watcher, driver = make_client()
    watcher.state.watchlist = [WatchEntity(thread_id="48:notes", display_name="Moi Même", surface=Surface.dm, is_self=True)]
    driver.my_photo = lambda: PHOTO
    rev = watcher.state.photos_rev
    watcher.apply_my_photo(force=True)
    # The UI is told to read the photos again: the chat with oneself and one's own messages.
    assert watcher.state.photos_rev == rev + 1
    assert client.get("/api/photos").json()["photos"] == {"Moi Même": PHOTO}
