from __future__ import annotations

from brain.base import build_prompt
from drivers.web_bridge import _reaction_counts
from models import ReactionCount, reactions_note


def test_people_read_from_the_page_bounded_and_deduplicated():
    raw = [{"key": "surprised", "count": 5, "people": ["Santiago Monteagudo", "Gilles  Hortion", "", "Santiago Monteagudo", 42]},
           {"key": "like", "count": 1, "people": "pas une liste"}]
    out = _reaction_counts(raw)
    assert out[0].people == ["Santiago Monteagudo", "Gilles Hortion", "42"]
    assert out[1].people == []


def test_note_for_the_brain():
    counts = [ReactionCount(key="surprised", emoji="😮", count=5, people=["Santiago", "Gilles"]),
              ReactionCount(key="like", emoji="👍", count=1, mine=True),
              ReactionCount(key="launch", count=2)]
    assert reactions_note(counts) == " [réactions : 😮 ×5 (Santiago, Gilles) ; 👍 ×1 (moi) ; :launch: ×2]"
    assert reactions_note([]) == ""


def test_prompt_explains_the_note_only_when_present():
    assert "réactions Teams" in build_prompt("soul", "Ana: off today [réactions : 😮 ×5]", "x", "")
    assert "réactions Teams" not in build_prompt("soul", "Ana: off today", "x", "")
