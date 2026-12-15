from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from brain.mock import MockBrain
from drivers.mock import MockTeamsDriver
from google_calendar import GoogleCalendar
from mcp_server import make_router
from watcher import Watcher
from workplace import (
    ClarityClient,
    OneDriveClient,
    SharePointClient,
    WorkplaceError,
    WorkplaceSession,
    assert_allowed_url,
    build_clarity_actuals_payload,
    build_kql_query,
    compute_missing_clarity_periods,
    normalize_onedrive_path,
    parse_clarity_period_label,
    round_half_hour,
)
from workplace.extract import (
    encode_graph_share_id,
    extract_content_buffer,
    extract_office_text,
    extract_sharepoint_canvas,
    parse_sharepoint_url,
)
from workplace.session import HttpResponse


def _make_docx(paragraphs: list[str]) -> bytes:
    buf = io.BytesIO()
    body = "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paragraphs)
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body}</w:body></w:document>"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", xml.encode("utf-8"))
    return buf.getvalue()


def _make_xlsx(rows: list[list[str]]) -> bytes:
    buf = io.BytesIO()
    shared = []
    sheet_rows = []
    for r_idx, row in enumerate(rows, 1):
        cells = []
        for val in row:
            shared.append(val)
            cells.append(f'<c t="s"><v>{len(shared) - 1}</v></c>')
        sheet_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    ss_xml = (
        '<?xml version="1.0" encoding="UTF-8"?><sst>'
        + "".join(f"<si><t>{s}</t></si>" for s in shared)
        + "</sst>"
    )
    sh_xml = f'<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>{"".join(sheet_rows)}</sheetData></worksheet>'
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("xl/sharedStrings.xml", ss_xml.encode("utf-8"))
        zf.writestr("xl/worksheets/sheet1.xml", sh_xml.encode("utf-8"))
    return buf.getvalue()


def _json_response(payload: Any, status: int = 200, set_cookies: list[str] | None = None) -> HttpResponse:
    return HttpResponse(
        status=status,
        headers={"content-type": "application/json"},
        set_cookies=set_cookies or [],
        body=json.dumps(payload).encode("utf-8"),
    )


def _entra_cookies() -> list[dict[str, Any]]:
    return [
        {"name": "ESTSAUTHPERSISTENT", "value": "fake-cookie", "domain": ".login.microsoftonline.com", "path": "/"}
    ]


def _make_fake_session(routes: dict[str, Any]) -> tuple[WorkplaceSession, list[tuple[str, str]]]:
    calls: list[tuple[str, str]] = []

    def transport(url: str, *, method: str = "GET", headers=None, body=None, timeout=15.0, follow_redirects=True):
        assert_allowed_url(url)
        calls.append((method, url))
        if url.startswith("https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize"):
            return HttpResponse(
                status=302,
                headers={"location": "https://teams.cloud.microsoft/v2/authv2#code=fake-auth-code"},
                set_cookies=[],
                body=b"",
            )
        if url == "https://login.microsoftonline.com/organizations/oauth2/v2.0/token":
            return _json_response({"access_token": "fake-bearer", "expires_in": 3600})
        for prefix, handler in routes.items():
            if url.startswith(prefix):
                if callable(handler):
                    return handler(url, method, headers or {}, body)
                return handler
        return HttpResponse(status=404, headers={"content-type": "text/plain"}, set_cookies=[], body=b"not found")

    session = WorkplaceSession(
        initial_cookies=_entra_cookies(),
        sharepoint_host="dedalusspa.sharepoint.com",
        transport=transport,
    )
    return session, calls


def test_extract_docx_xlsx_and_sharepoint_url_parsing():
    docx_bytes = _make_docx(["Compte rendu Hexagone 10", "Action 1 : valider Clarity"])
    assert extract_office_text(docx_bytes, "docx") == "Compte rendu Hexagone 10\nAction 1 : valider Clarity"

    extracted = extract_content_buffer(
        "CR.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        docx_bytes,
    )
    assert extracted["readableAsText"] is True
    assert extracted["format"] == "docx"
    assert "Hexagone 10" in extracted["text"]

    xlsx_bytes = _make_xlsx([["Projet", "Heures"], ["Hexagone", "14"]])
    assert "Projet | Heures" in extract_office_text(xlsx_bytes, "xlsx")

    p_site = parse_sharepoint_url("https://dedalusspa.sharepoint.com/sites/PBUERPFrance")
    assert p_site.kind_hint == "site"
    assert p_site.site_path == "/sites/PBUERPFrance"

    p_page = parse_sharepoint_url("https://dedalusspa.sharepoint.com/sites/PBUERPFrance/SitePages/Accueil.aspx")
    assert p_page.kind_hint == "page"

    p_share = parse_sharepoint_url("https://dedalusspa.sharepoint.com/:w:/r/sites/PBUERPFrance/doc")
    assert p_share.kind_hint == "share"
    assert encode_graph_share_id("https://dedalusspa.sharepoint.com/:w:/r/a").startswith("u!")

    canvas = extract_sharepoint_canvas(
        '<p>Bonjour</p><a href="/sites/PBUERPFrance/doc.docx">Doc Word</a>',
        "https://dedalusspa.sharepoint.com",
    )
    assert "Bonjour" in canvas["text"]
    assert canvas["links"][0]["url"] == "https://dedalusspa.sharepoint.com/sites/PBUERPFrance/doc.docx"

    assert "IsDocument:1" in build_kql_query("budget", kind="documents", filetype="docx")
    assert normalize_onedrive_path("/Agent-Docs/CR/fiche.docx/") == "Agent-Docs/CR/fiche.docx"
    with pytest.raises(ValueError):
        normalize_onedrive_path("../secret.docx")
    with pytest.raises(WorkplaceError):
        assert_allowed_url("https://evil.example.com/steal")


def test_sharepoint_search_read_docx_and_open_url():
    docx_bytes = _make_docx(["Spécification Word sur SharePoint"])
    routes = {
        "https://dedalusspa.sharepoint.com/_api/search/query": _json_response(
            {
                "PrimaryQueryResult": {
                    "RelevantResults": {
                        "TotalRows": 1,
                        "Table": {
                            "Rows": [
                                {
                                    "Cells": [
                                        {"Key": "Title", "Value": "Spec H10"},
                                        {"Key": "Path", "Value": "https://dedalusspa.sharepoint.com/sites/ERP/Spec.docx"},
                                        {"Key": "FileExtension", "Value": "docx"},
                                        {"Key": "IsDocument", "Value": "true"},
                                    ]
                                }
                            ]
                        },
                    }
                }
            }
        ),
        "https://graph.microsoft.com/v1.0/drives/drv1/items/it1/content": HttpResponse(
            status=200,
            headers={"content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
            set_cookies=[],
            body=docx_bytes,
        ),
        "https://graph.microsoft.com/v1.0/drives/drv1/items/it1": _json_response(
            {
                "id": "it1",
                "name": "Spec.docx",
                "size": len(docx_bytes),
                "webUrl": "https://dedalusspa.sharepoint.com/sites/ERP/Spec.docx",
                "file": {"mimeType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
            }
        ),
        "https://graph.microsoft.com/v1.0/shares/": _json_response(
            {
                "id": "it1",
                "name": "Spec.docx",
                "file": {},
                "parentReference": {"driveId": "drv1"},
            }
        ),
    }
    session, _calls = _make_fake_session(routes)
    client = SharePointClient(session)

    found = client.search("Spec", kind="documents", filetype="docx")
    assert found["count"] == 1
    assert found["results"][0]["title"] == "Spec H10"

    opened = client.open_url("https://dedalusspa.sharepoint.com/:w:/r/sites/ERP/Spec.docx")
    assert opened["kind"] == "file"
    assert opened["format"] == "docx"
    assert "Spécification Word sur SharePoint" in opened["text"]


def test_onedrive_list_upload_download_delete(tmp_path: Path):
    docx_file = tmp_path / "note.docx"
    docx_bytes = _make_docx(["Note Word personnelle"])
    docx_file.write_bytes(docx_bytes)

    def handle_content(_url, method, _headers, body):
        assert method == "PUT"
        assert body == docx_bytes
        return _json_response(
            {
                "id": "od-1",
                "name": "note.docx",
                "size": len(docx_bytes),
                "webUrl": "https://dedalusspa-my.sharepoint.com/personal/u/note.docx",
                "lastModifiedDateTime": "2026-12-15T10:00:00Z",
            }
        )

    def handle_item(_url, method, _headers, _body):
        if method == "DELETE":
            return HttpResponse(status=204, headers={}, set_cookies=[], body=b"")
        return _json_response(
            {
                "id": "od-1",
                "name": "note.docx",
                "webUrl": "https://dedalusspa-my.sharepoint.com/personal/u/note.docx",
                "@microsoft.graph.downloadUrl": "https://dedalusspa-my.sharepoint.com/dl/note.docx",
            }
        )

    routes = {
        "https://graph.microsoft.com/v1.0/me/drive/root/children": _json_response(
            {"value": [{"id": "od-1", "name": "note.docx", "size": len(docx_bytes), "file": {"mimeType": "application/docx"}}]}
        ),
        "https://graph.microsoft.com/v1.0/me/drive/root:/Agent-Docs/note.docx:/content": handle_content,
        "https://graph.microsoft.com/v1.0/me/drive/items/od-1": handle_item,
        "https://dedalusspa-my.sharepoint.com/dl/note.docx": HttpResponse(
            status=200, headers={"content-type": "application/octet-stream"}, set_cookies=[], body=docx_bytes
        ),
    }
    session, _ = _make_fake_session(routes)
    client = OneDriveClient(session, output_dir=str(tmp_path / "out"))

    listed = client.list()
    assert listed["count"] == 1
    uploaded = client.upload(local_path=str(docx_file), remote_path="Agent-Docs/note.docx")
    assert uploaded["id"] == "od-1"

    downloaded = client.download(item_id="od-1", output_path="dl/note.docx")
    assert Path(downloaded["localPath"]).read_bytes() == docx_bytes

    deleted = client.delete(item_id="od-1")
    assert deleted["deleted"] is True


def test_clarity_helpers_and_saml_timesheet_flow():
    assert parse_clarity_period_label("2026-04-06 00:00:00 - 2026-04-12 00:00:00") == {
        "start": "2026-04-06",
        "finish": "2026-04-12",
    }
    assert round_half_hour(3.26) == 3.5
    payload = build_clarity_actuals_payload("2026-04-06", "2026-04-07", {"2026-04-06": 7, "2026-04-07": 3.5})
    assert payload["totalHours"] == 10.5
    assert payload["actuals"]["segmentList"]["segments"][0]["value"] == 25200
    assert payload["actuals"]["segmentList"]["segments"][1]["value"] == 12600

    missing = compute_missing_clarity_periods(
        [{"id": 10, "start": "2026-04-06", "finish": "2026-04-12"}],
        [],
        "2026-04-01",
        "2026-04-30",
    )
    assert missing == [
        {"periodId": 10, "start": "2026-04-06", "finish": "2026-04-12", "state": "not_created", "timesheetId": None, "hours": 0}
    ]

    writes: list[tuple[str, str, dict]] = []

    def handle_timesheets(url, method, _headers, body):
        if method == "POST" and url.endswith("/ppm/rest/v1/timesheets"):
            data = json.loads(body.decode("utf-8"))
            writes.append((method, url, data))
            return _json_response({"_internalId": 9001})
        if method == "POST" and "/timeEntries" in url:
            data = json.loads(body.decode("utf-8"))
            writes.append((method, url, data))
            return _json_response({"_internalId": 501})
        if method == "PATCH" and "/timeEntries/501" in url:
            data = json.loads(body.decode("utf-8"))
            writes.append((method, url, data))
            return _json_response({"_internalId": 501})
        if "/timeEntries" in url:
            return _json_response({"_totalCount": 0, "_results": []})
        if url.endswith("limit=1"):
            return _json_response(
                {
                    "_results": [
                        {
                            "resourceId": 42,
                            "resourceName": "Damien",
                            "uniqueName": "dbattistella",
                            "resourceManager": "Manager",
                            "employmentType": {"displayValue": "Employee"},
                        }
                    ]
                }
            )
        return _json_response({"_results": []})

    routes = {
        "https://dedalus.itdhosting.de/niku/saml/redirect": HttpResponse(
            status=200,
            headers={"content-type": "text/html"},
            set_cookies=["sessionId=clarity-sid-123; Path=/; HttpOnly"],
            body=b"<html>ok</html>",
        ),
        "https://dedalus.itdhosting.de/ppm/rest/v1/lookups/SCH_BROWSE_TIMEPERIOD/lookupValues": _json_response(
            {"_results": [{"id": 10, "displayValue": "2026-04-13 00:00:00 - 2026-04-19 00:00:00"}]}
        ),
        "https://dedalus.itdhosting.de/ppm/rest/v1/timesheets": handle_timesheets,
    }
    session, _ = _make_fake_session(routes)
    client = ClarityClient(session)

    me = client.get_me()
    assert me["resourceId"] == 42

    dry = client.batch_fill_timesheets(
        date_from="2026-04-13",
        date_to="2026-04-19",
        default_allocations=[{"task_id": 777, "weight": 1}],
        dry_run=True,
    )
    assert dry["dryRun"] is True
    assert dry["totalWorkHours"] == 35.0
    assert writes == []

    real = client.batch_fill_timesheets(
        date_from="2026-04-13",
        date_to="2026-04-19",
        default_allocations=[{"task_id": 777, "weight": 1}],
        dry_run=False,
    )
    assert real["periodsSaved"] == 1
    assert len(writes) == 3
    assert writes[0][0] == "POST"
    assert writes[2][0] == "PATCH"


def test_mcp_exposes_sharepoint_onedrive_and_clarity_tools(fresh_home: Path):
    import config as cfgmod

    cfg = cfgmod.load()
    cfg["mcp"] = {"enabled": True, "token": "secret-tok", "allow_send": False}
    cfgmod.save(cfg)

    routes = {
        "https://dedalusspa.sharepoint.com/_api/search/query": _json_response(
            {"PrimaryQueryResult": {"RelevantResults": {"TotalRows": 0, "Table": {"Rows": []}}}}
        ),
        "https://graph.microsoft.com/v1.0/me/drive/root/children": _json_response({"value": []}),
        "https://dedalus.itdhosting.de/niku/saml/redirect": HttpResponse(
            status=200,
            headers={"content-type": "text/html"},
            set_cookies=["sessionId=sid-mcp; Path=/"],
            body=b"ok",
        ),
        "https://dedalus.itdhosting.de/ppm/rest/v1/timesheets": _json_response(
            {"_results": [{"resourceId": 99, "resourceName": "Damien", "uniqueName": "d"}]}
        ),
    }
    session, _ = _make_fake_session(routes)

    watcher = Watcher(driver=MockTeamsDriver(), brain=MockBrain())
    app = FastAPI()
    app.include_router(make_router(watcher, GoogleCalendar.for_home(fresh_home), workplace=session))

    headers = {
        "Authorization": "Bearer secret-tok",
        "Accept": "application/json",
        "MCP-Protocol-Version": "2025-06-18",
    }
    with TestClient(app) as client:
        listed = client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
        assert listed.status_code == 200
        names = {t["name"] for t in listed.json()["result"]["tools"]}
        assert {
            "sharepoint_search",
            "sharepoint_open_url",
            "sharepoint_read_file",
            "onedrive_list",
            "onedrive_upload",
            "onedrive_download",
            "onedrive_delete",
            "clarity_get_me",
            "clarity_list_timesheets",
            "clarity_save_timesheet",
            "clarity_batch_fill_timesheets",
        }.issubset(names)

        r_sp = client.post(
            "/mcp",
            headers=headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "sharepoint_search", "arguments": {"query": "H10"}}},
        ).json()["result"]
        assert not r_sp["isError"]
        assert r_sp["structuredContent"]["count"] == 0

        r_od = client.post(
            "/mcp",
            headers=headers,
            json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "onedrive_list", "arguments": {}}},
        ).json()["result"]
        assert not r_od["isError"]
        assert r_od["structuredContent"]["path"] == "/"

        r_cl = client.post(
            "/mcp",
            headers=headers,
            json={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "clarity_get_me", "arguments": {}}},
        ).json()["result"]
        assert not r_cl["isError"]
        assert r_cl["structuredContent"]["resourceId"] == 99
