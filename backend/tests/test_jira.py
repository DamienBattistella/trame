import io
import json
from urllib.error import HTTPError

import jira_links


def test_jira_cloud_preview_via_engine(make_client, monkeypatch):
    site = "https://example.atlassian.net"
    monkeypatch.setenv("JIRA_URL", f"{site}/")
    monkeypatch.setenv("JIRA_EMAIL", "test@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", "fixture")
    payload = {"key": "ABC-12", "fields": {
        "project": {"key": "ABC"},
        "summary": "Importer les résultats",
        "description": {"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Contrôler les champs"}, {"type": "text", "text": "."}]},
            {"type": "paragraph", "content": [{"type": "text", "text": "Afficher un bilan."}]},
        ]},
        "status": {"name": "En cours", "statusCategory": {"key": "indeterminate"}},
        "reporter": {"displayName": "Alex Martin"},
        "labels": ["recette"],
        "updated": "2026-12-07T10:00:00.000+0100",
    }}
    calls = []

    def read(request, timeout):
        calls.append(request.full_url)
        assert request.get_method() == "GET"
        assert request.get_header("Authorization").startswith("Basic ")
        return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr(jira_links._http, "open", read)
    client, _, _ = make_client()
    result = client.get("/api/jira/link", params={"site": site, "key": "ABC-12"})
    assert result.json() == {"ok": True, "link": {
        "key": "ABC-12", "project": "ABC", "title": "Importer les résultats",
        "summary": "Contrôler les champs. Afficher un bilan.", "status": "En cours",
        "statusCategory": "indeterminate", "author": "Alex Martin", "labels": ["recette"],
        "updatedAt": "2026-12-07T10:00:00.000+0100",
    }}
    assert len(calls) == 1
    assert calls[0].startswith(f"{site}/rest/api/3/issue/ABC-12?fields=")


def test_jira_data_center_preview_and_unreadable_issue(monkeypatch):
    site = "https://jira.example.com/work"
    monkeypatch.setenv("JIRA_URL", site)
    monkeypatch.setenv("JIRA_PERSONAL_TOKEN", "fixture")

    def read(request, timeout):
        assert request.full_url.startswith(f"{site}/rest/api/2/issue/ABC-12?fields=")
        assert request.get_header("Authorization").startswith("Bearer ")
        payload = {"fields": {"summary": "Sujet", "description": "Ligne une.\nLigne deux."}}
        return io.BytesIO(json.dumps(payload).encode())

    def unreadable(request, timeout):
        raise HTTPError(request.full_url, 403, "Forbidden", {}, None)

    monkeypatch.setattr(jira_links._http, "open", read)
    assert jira_links.link_info(site, "ABC-12")["summary"] == "Ligne une. Ligne deux."
    monkeypatch.setattr(jira_links._http, "open", unreadable)
    assert jira_links.link_info(site, "ABC-12") is None


def test_jira_preview_only_requests_the_configured_site_and_valid_keys(monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError("Jira must not be queried")

    monkeypatch.setenv("JIRA_URL", "https://example.atlassian.net")
    monkeypatch.setenv("JIRA_EMAIL", "test@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", "fixture")
    monkeypatch.setattr(jira_links._http, "open", unexpected)
    assert jira_links.link_info("https://other.atlassian.net", "ABC-12") is None
    assert jira_links.link_info("https://example.atlassian.net", "ABC-12/other") is None
    monkeypatch.delenv("JIRA_API_TOKEN")
    assert jira_links.link_info("https://example.atlassian.net", "ABC-12") is None
