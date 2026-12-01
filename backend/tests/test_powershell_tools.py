"""Static checks on the PowerShell tools in tools/ (no PowerShell runner in CI).

PowerShell variable names ignore case, and some automatic variables are read-only:
`$pid = ...` throws « Cannot overwrite variable PID », which an empty `catch {}` swallows
silently. That is how tools/probe-teams.ps1 never found the Teams window.
"""
import re
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[2] / "tools"
SCRIPTS = sorted(TOOLS.glob("*.ps1"))
# Read-only or constant automatic variables that a script must never assign.
_ASSIGN_AUTOMATIC = re.compile(
    r"(?im)^\s*\$(pid|host|home|error|args|input|true|false|null|pshome|shellid|executioncontext)\s*=(?!=)"
)


def test_tools_has_powershell_scripts():
    assert SCRIPTS, f"aucun script .ps1 dans {TOOLS}"


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.name)
def test_no_assignment_to_automatic_variable(script: Path):
    text = script.read_text(encoding="utf-8-sig")
    hits = [m.group(0).strip() for m in _ASSIGN_AUTOMATIC.finditer(text)]
    assert not hits, f"{script.name} assigne une variable automatique en lecture seule : {hits}"
