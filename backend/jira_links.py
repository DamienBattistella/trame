"""Read-only issue previews from the Jira site configured on the local engine."""
from __future__ import annotations

import base64
import json
import os
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_http = build_opener(_NoRedirect())
_key = re.compile(r"[A-Z][A-Z0-9]{1,9}-[0-9]{1,7}")
_fields = "project,summary,description,status,reporter,labels,updated"
_summary_limit = 280
_label_limit = 6


def _issue_summary(description: str | dict | None) -> str:
    def text_of(node):
        kind = node.get("type")
        if kind == "text":
            return node.get("text", "")
        if kind in {"mention", "emoji"}:
            attrs = node.get("attrs", {})
            return attrs.get("text") or attrs.get("shortName") or ""
        if kind == "inlineCard":
            return node.get("attrs", {}).get("url", "")
        content = "".join(text_of(child) for child in node.get("content", []))
        return f"{content} " if kind in {"paragraph", "heading", "hardBreak", "codeBlock", "tableCell", "tableHeader"} else content

    plain = text_of(description) if isinstance(description, dict) else description or ""
    summary = " ".join(plain.split())
    if len(summary) <= _summary_limit:
        return summary
    shortened = summary[:_summary_limit - 2]
    prefix = shortened.rpartition(" ")[0] or shortened
    return f"{prefix} …"


def link_info(site: str, key: str) -> dict | None:
    base = os.environ.get("JIRA_URL", "").strip().rstrip("/")
    # Only the locally configured site may receive credentials. The link only identifies the issue.
    if not base or site != base or not _key.fullmatch(key):
        return None
    try:
        parsed = urlsplit(base)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.query or parsed.fragment:
            return None
        cloud = parsed.hostname.endswith(".atlassian.net")
        headers = {"Accept": "application/json"}
        if cloud:
            email = os.environ.get("JIRA_EMAIL") or os.environ.get("JIRA_USERNAME")
            token = os.environ.get("JIRA_API_TOKEN")
            if not email or not token:
                return None
            credentials = base64.b64encode(f"{email}:{token}".encode()).decode("ascii")
            headers["Authorization"] = f"Basic {credentials}"
        else:
            token = os.environ.get("JIRA_PERSONAL_TOKEN")
            if not token:
                return None
            headers["Authorization"] = f"Bearer {token}"

        version = 3 if cloud else 2
        request = Request(f"{base}/rest/api/{version}/issue/{key}?fields={_fields}", headers=headers)
        with _http.open(request, timeout=5) as response:
            payload = json.loads(response.read(1024 * 1024))
        fields = payload["fields"]
        project = fields.get("project") or {}
        status = fields.get("status") or {}
        reporter = fields.get("reporter") or {}
        return {
            "key": payload.get("key") or key,
            "project": project.get("key") or key.split("-", 1)[0],
            "title": fields["summary"],
            "summary": _issue_summary(fields.get("description")),
            "status": status.get("name") or "",
            "statusCategory": (status.get("statusCategory") or {}).get("key") or "",
            "author": reporter.get("displayName") or "",
            "labels": (fields.get("labels") or [])[:_label_limit],
            "updatedAt": fields.get("updated"),
        }
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return None
