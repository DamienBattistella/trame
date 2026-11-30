from __future__ import annotations

from brain.base import build_prompt
from models import IncomingMessage, Reaction, Surface


def _msg(**kw):
    base = dict(thread_id="19:x@thread.v2", sender="Damien", text="Hello, je serai off today !", received_at="09:01", surface=Surface.group)
    return IncomingMessage(**{**base, **kw})


def test_line_without_reactions_is_unchanged():
    assert _msg().line() == "Damien: Hello, je serai off today !"
    assert _msg().line(with_time=True) == "[09:01] Damien: Hello, je serai off today !"


def test_line_lists_reactions_and_people():
    m = _msg(reactions=[Reaction(emoji="😮", count=5, people=["Santiago", "Gilles"]), Reaction(emoji="❤️", count=1)])
    assert m.line() == "Damien: Hello, je serai off today ! [réactions : 😮 ×5 (Santiago, Gilles) ; ❤️ ×1]"


def test_prompt_explains_reaction_notes():
    assert "réactions Teams" in build_prompt("soul", "Damien: x [réactions : 👍 ×1]", "y", "")


def test_thread_messages_carry_reactions(make_client):
    client, watcher, _ = make_client()
    msgs = client.get("/api/threads/19%3Acc33%40thread.v2/messages").json()["messages"]
    first = next(m for m in msgs if m["at"] == "09:15")
    assert first["reactions"][0] == {"emoji": "😮", "count": 3, "people": ["Chiara Rossi", "Lucas Bernard", "Marc Lefèvre"]}
    assert all(m["reactions"] == [] for m in msgs if m["at"] != "09:15")
