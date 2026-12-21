"""Le skill public `agent-skills/trame` ne décrit que des outils qui existent, et tous."""
from __future__ import annotations
import re
from pathlib import Path

from mcp_server import TOOLS

SKILL = Path(__file__).resolve().parents[2] / "agent-skills" / "trame"
# Arguments and prompts named in the text, not tools.
NOT_TOOLS = {"thread_id", "conversation_id", "draft_id", "message_id", "meeting_id", "last_n", "max_chars",
             "page_from", "page_to", "next_offset", "request_key", "start_of_conversation", "dry_run", "trier_mes_messages", "ma_journee",
             "diagnostiquer_trame"}


def _named(text: str) -> set[str]:
    return set(re.findall(r"`([a-z]+(?:_[a-z]+)+)`", text)) - NOT_TOOLS


def test_skill_names_only_real_tools_and_lists_them_all():
    real = {t["name"] for t in TOOLS}
    reference = (SKILL / "references" / "outils.md").read_text(encoding="utf-8")
    skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
    in_reference = _named(reference)
    assert in_reference - real == set() and real - in_reference == set()
    assert _named(skill) - real == set()


def test_skill_header_has_name_and_description():
    head = (SKILL / "SKILL.md").read_text(encoding="utf-8").split("---")[1]
    assert re.search(r"^name: trame$", head, re.M) and re.search(r"^description: .{40,}", head, re.M)
