from email.message import Message
from io import BytesIO

import pytest

from attachments import Attachment
from brain.base import Brain, NO_REPLY, build_prompt
from brain.reply_gifs import CATALOG, ReplyGif, split_reply
from conftest import FakeBrain
from drivers.base import SendUncertain
from drivers.mock import MockTeamsDriver
from models import IncomingMessage, Surface
from watcher import ActionError


DM = "19:aa11@thread.v2"
GIF = Attachment("confettis.gif", "image/gif", b"GIF89a")
REPLY = "Génial, le résultat est prêt 🎉"


class MediaBrain(FakeBrain):
    draft_if_needed = Brain.draft_if_needed


def incoming(text="On a enfin le feu vert ! Tu confirmes que c'est bon pour toi ?"):
    return IncomingMessage(thread_id=DM, sender="Sofia Marino", text=text, received_at="10:00", surface=Surface.dm)


def start(make_client, completion, driver=None):
    brain = MediaBrain(completion=completion)
    _, watcher, driver = make_client(brain=brain, driver=driver)
    watcher.state.selftest_ok = True
    watcher.cfg["reply"]["fact_check_before_auto_send"] = False
    return watcher, driver, brain


def test_auto_reply_sends_contextual_gif_and_unicode_emoji(make_client, monkeypatch):
    watcher, driver, brain = start(make_client, f"{REPLY}\n[[GIF:fete]]")
    monkeypatch.setattr(ReplyGif, "download", lambda self: GIF)

    assert watcher._process(incoming(), research=False) == "sent"
    text = f"{REPLY}\n\n{CATALOG['fete'].credit}"
    assert driver.sent_files == [(DM, text, [(GIF.name, GIF.size)])]
    assert watcher.state.undoable[0].text == text
    assert "[[GIF:fete]]" in brain.prompts[0]
    assert "emoji Unicode" in brain.prompts[0]
    assert "feu vert" in brain.prompts[0]


def test_contextual_emoji_can_send_without_gif(make_client):
    watcher, driver, _ = start(make_client, "Oui, merci 👍🏽")
    assert watcher._process(incoming(), research=False) == "sent"
    assert driver.typed == [(DM, "Oui, merci 👍🏽", True)]
    assert driver.sent_files == []


@pytest.mark.parametrize("blocked", ["draft", "filter", "pause", "unsupported"])
def test_never_downloads_when_gif_cannot_be_sent(make_client, monkeypatch, blocked):
    class TextOnly(MockTeamsDriver):
        can_attach = False

    watcher, driver, brain = start(make_client, f"{REPLY}\n[[GIF:fete]]",
                                  driver=TextOnly(interval=9999) if blocked == "unsupported" else None)

    def unexpected_download(_):
        pytest.fail("le moteur ne devait pas demander le GIF")

    monkeypatch.setattr(ReplyGif, "download", unexpected_download)
    if blocked == "filter":
        watcher.cfg["safety"]["never_auto_send_if_message_contains"] = ["feu vert"]
    if blocked == "pause":
        monkeypatch.setattr(watcher, "_countdown_ok", lambda _: False)

    result = watcher._process(incoming(), force_draft=blocked == "draft", research=False)
    if blocked == "unsupported":
        assert result == "sent"
        assert driver.typed == [(DM, REPLY, True)]
    else:
        assert result == "draft"
        assert watcher.state.drafts[0].proposal == REPLY
    if blocked in ("draft", "unsupported"):
        assert "[[GIF:fete]]" not in brain.prompts[0]
    assert driver.sent_files == []


def test_unavailable_gif_falls_back_to_reply_text(make_client, monkeypatch):
    watcher, driver, _ = start(make_client, f"{REPLY}\n[[GIF:fete]]")

    def unavailable(_):
        raise TimeoutError

    monkeypatch.setattr(ReplyGif, "download", unavailable)
    assert watcher._process(incoming(), research=False) == "sent"
    assert driver.typed == [(DM, REPLY, True)]
    assert driver.sent_files == []


def test_auto_gif_uncertain_refuses_a_duplicate_text_reply(make_client, monkeypatch):
    class Uncertain(MockTeamsDriver):
        def _send_files_into_active(self, thread_id, text, files, reply_to=None, mentions=()):
            raise SendUncertain("GIF non relu")

    watcher, driver, _ = start(make_client, f"{REPLY}\n[[GIF:fete]]", driver=Uncertain(interval=9999))
    monkeypatch.setattr(ReplyGif, "download", lambda self: GIF)
    assert watcher._process(incoming(), research=False) == "draft"
    draft = watcher.state.drafts[0]
    assert draft.proposal == f"{REPLY}\n\n{CATALOG['fete'].credit}"
    monkeypatch.setattr(watcher, "thread_messages", lambda *args, **kwargs: [
        {"mine": True, "text": draft.proposal, "files": [{"name": GIF.name}]},
    ])
    with pytest.raises(ActionError) as error:
        watcher.send_draft(draft.id)
    assert error.value.code == "maybe_sent"
    assert driver.typed == []


def test_no_reply_marker_takes_precedence_over_gif(make_client):
    watcher, driver, _ = start(make_client, f"{NO_REPLY}\n[[GIF:fete]]")
    assert watcher._process(incoming(), research=False) is None
    assert driver.typed == [] and driver.sent_files == []


def test_only_known_standalone_gif_choice_is_interpreted():
    assert split_reply(REPLY + "\n[[GIF:bravo]]") == (REPLY, CATALOG["bravo"])
    assert split_reply(REPLY + "\n[[GIF:https://example.com/a.gif]]") == (REPLY, None)
    assert split_reply(REPLY + "\n[[GIF:ok]]\n[[GIF:bravo]]") == (REPLY, None)
    assert split_reply(REPLY + " [[GIF:ok]]") == (REPLY, None)
    assert "emoji Unicode" in build_prompt("Voix", "", "Bonjour", "")
    assert "[[GIF:ok]]" not in build_prompt("Voix", "", "Bonjour", "", allow_gif=True)


def test_catalog_download_verifies_the_returned_asset(monkeypatch):
    class Response(BytesIO):
        headers = Message()
        headers["Content-Type"] = "image/gif"

    def replace_asset(request, timeout):
        assert request.full_url == "https://upload.wikimedia.org/wikipedia/commons/0/07/Thumbsup.gif"
        assert timeout == 4
        return Response(b"GIF89a replacement")

    monkeypatch.setattr("brain.reply_gifs.urlopen", replace_asset)
    with pytest.raises(ValueError, match="version vérifiée"):
        CATALOG["ok"].download()
