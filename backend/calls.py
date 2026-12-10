"""Calls inside Trame: the Teams links its call window opens.

Trame takes calls through Teams web, in a Trame window (« Appel · Trame ») that shares the
signed-in Teams session. Microsoft's own calling page does the media; Trame only chooses what
it opens: ``https://teams.microsoft.com/l/call/0/0?users=<a>,<b>&withVideo=true``, people
given by their sign-in address (UPN) or, failing that, their Teams id (``8:orgid:<guid>``).
The link is rebuilt from checked parts, never taken as it came. Meeting links get the same
« stay in the web page » parameters in the interface (``ui/src/lib/calls.ts``).
"""
from __future__ import annotations

import re
from typing import Iterable, Optional
from urllib.parse import urlencode

CALL_BASE = "https://teams.microsoft.com/l/call/0/0"
# Teams web asks « Open the Teams app? » before a deep link; these keep it in the page.
STAY_IN_WEB = (("msLaunch", "false"), ("suppressPrompt", "true"), ("directDl", "true"))
# A call rings everyone at once: past 20 people, Trame sends to a meeting rather than ringing.
MAX_PEOPLE = 20

UPN = re.compile(r"^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63}){1,8}$")
MRI = re.compile(r"^8:orgid:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def person(raw: object) -> Optional[str]:
    """raw when it names one person a call can ring (UPN or Teams id), else None."""
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    return s if UPN.fullmatch(s) or MRI.fullmatch(s) else None


def call_url(people: Iterable[object], video: bool = False) -> Optional[str]:
    """The Teams link that calls these people, or None when none can be rung (or too many)."""
    seen: list[str] = []
    for p in people:
        s = person(p)
        if s and s.casefold() not in (x.casefold() for x in seen):
            seen.append(s)
    if not seen or len(seen) > MAX_PEOPLE:
        return None
    query = [("users", ",".join(seen))]
    if video:
        query.append(("withVideo", "true"))
    return f"{CALL_BASE}?{urlencode([*query, *STAY_IN_WEB], safe=',:@')}"

