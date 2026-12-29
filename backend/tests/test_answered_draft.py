"""Une réponse préparée quitte « À traiter » une fois vue, et disparaît quand l'utilisateur a répondu lui-même."""
from __future__ import annotations

from conftest import FakeBrain
from drivers.mock import MockTeamsDriver
from models import IncomingMessage, Surface

DM = "19:bb22@thread.v2"
URL = "/api/threads/19%3Abb22%40thread.v2/messages"


def _msg(mid, text, mine=False):
    return IncomingMessage(id=str(mid), thread_id=DM, sender="Moi" if mine else "Lucas Bernard", text=text,
                           surface=Surface.dm, received_at="12:19", from_me=mine)


class Thread(MockTeamsDriver):
    """Un fil lu sans ouvrir la conversation, comme par le service de chat."""
    msgs: list = []

    def read_history_direct(self, thread_id, last_n, since=None):
        return (list(self.msgs), True) if thread_id == DM else None


def _drafts(client):
    return [d for d in client.get("/api/state").json()["drafts"] if d["thread_id"] == DM]


def _live(watcher, own_id=None):
    entity = next(w for w in watcher.state.watchlist if w.thread_id == DM)
    watcher._apply_live_list([entity.model_copy(update={"last_own_message_id": own_id})])


def test_my_own_answer_drops_the_prepared_reply_even_after_a_later_message(make_client):
    driver = Thread(interval=9999)
    client, watcher, _ = make_client(driver=driver)
    driver.msgs = [_msg(1000, "Connecteur par établissement ?")]
    watcher._on_message(driver.msgs[0])
    assert len(_drafts(client)) == 1
    # Relire le fil sans y avoir répondu ne change rien.
    assert client.get(URL).status_code == 200 and len(_drafts(client)) == 1
    driver.msgs += [_msg(2000, "C'est par établissement.", mine=True), _msg(3000, "ok merci")]
    client.get(URL + "?fresh=true")
    assert _drafts(client) == []


def test_an_answer_typed_in_teams_drops_it_without_opening_the_conversation(make_client):
    driver = Thread(interval=9999)
    client, watcher, _ = make_client(driver=driver)
    driver.msgs = [_msg(1000, "Tu valides ?")]
    watcher._on_message(driver.msgs[0])
    _live(watcher, "900")  # mon message d'avant la question
    assert len(_drafts(client)) == 1
    _live(watcher, "2000")
    assert _drafts(client) == []


def test_an_answer_given_while_the_reply_is_being_written_leaves_no_proposal(make_client):
    driver = Thread(interval=9999)

    class SlowBrain(FakeBrain):
        def draft(self, *args, **kwargs):
            _live(holder[0], "2000")
            return super().draft(*args, **kwargs)

    holder = []
    client, watcher, _ = make_client(driver=driver)
    holder.append(watcher)
    watcher.brain = SlowBrain()
    driver.msgs = [_msg(1000, "Tu valides ?")]
    watcher._on_message(driver.msgs[0])
    assert watcher.brain.calls and _drafts(client) == []


def test_a_reply_left_by_an_assistant_is_never_dropped_for_an_earlier_answer(make_client):
    client, watcher, _ = make_client(driver=Thread(interval=9999))
    watcher.propose_external_reply(DM, "Je t'envoie le compte-rendu.")
    _live(watcher, "2000")
    assert [d["proposal"] for d in _drafts(client)] == ["Je t'envoie le compte-rendu."]


def test_a_seen_reply_stays_proposed_and_a_fresher_one_is_unseen(make_client):
    driver = Thread(interval=9999)
    client, watcher, _ = make_client(driver=driver)
    driver.msgs = [_msg(1000, "Tu valides ?")]
    watcher._on_message(driver.msgs[0])
    draft = _drafts(client)[0]
    assert draft["seen"] is False
    assert client.post(f"/api/drafts/{draft['id']}/seen").json() == {"ok": True}
    assert [(d["seen"], d["proposal"]) for d in _drafts(client)] == [(True, draft["proposal"])]
    driver.msgs.append(_msg(2000, "Alors ?"))
    watcher._on_message(driver.msgs[-1])
    assert [d["seen"] for d in _drafts(client)] == [False]
    assert client.post("/api/drafts/inconnu/seen").status_code == 404
