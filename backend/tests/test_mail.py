"""Mails Outlook en lecture seule : la page lit la boîte sur Graph avec le jeton que Teams a
posé (voie A de docs/outlook-mails.md) ; le moteur nettoie, l'API rend la liste et un fil."""
from __future__ import annotations

from drivers.mock import MockTeamsDriver
from drivers.web_api import WebApiDriver
from drivers.web_bridge import WebBridgeDriver

CONV = "AAQkADAwATM0MDAAMS1iNjc0LTVjZjQtMDACLTAwCgAQAJk3pE8dGk1Nqz8"


def raw(**kw):
    base = {"id": "m1", "conversation_id": CONV, "subject": "  Devis   allée ", "from": {"name": "Ana Martin", "address": "ana@ex.fr"},
            "to": [{"name": "Moi", "address": "moi@ex.fr"}], "cc": [], "received": "2026-11-30T08:12:00Z", "read": False,
            "preview": "Bonjour,\n voici le devis", "attachments": True, "importance": "high", "focused": True,
            "sensitivity": "normal", "draft": False}
    return {**base, **kw}


class Page(WebBridgeDriver):
    """Le pont sans fenêtre : `_rpc` rend ce que la page aurait rendu."""

    def __init__(self, replies):
        self.replies = replies
        self.calls = []

    def _rpc(self, op, timeout=None, **args):
        self.calls.append((op, args))
        return self.replies[op]


def test_bridge_cleans_the_inbox_the_page_returns():
    page = Page({"maillist": {"ok": True, "messages": [
        raw(), raw(id="m2", received="pas une date", importance="énorme", focused=False), "pas un mail"]}})
    got = page.mail_list_api(50)
    assert page.calls == [("maillist", {"top": 50})]
    assert got[0]["subject"] == "Devis allée" and got[0]["preview"] == "Bonjour, voici le devis"
    assert got[0]["from"] == {"name": "Ana Martin", "address": "ana@ex.fr"} and got[0]["importance"] == "high"
    assert (got[1]["received"], got[1]["importance"], got[1]["focused"]) == ("", "normal", False)
    assert len(got) == 2


def test_bridge_thread_keeps_the_text_body_and_passes_the_refusal_reason():
    page = Page({"mailthread": {"ok": True, "messages": [raw(body="Bonjour,\n\nvoici le devis.")]}})
    got = page.mail_thread_api(CONV)
    assert page.calls == [("mailthread", {"conversationId": CONV})]
    assert got[0]["body"] == "Bonjour,\n\nvoici le devis."
    page = Page({"maillist": {"ok": False, "reason": "forbidden", "error": "Graph répond 403"}})
    try:
        page.mail_list_api()
        raise AssertionError("aurait dû lever")
    except WebBridgeDriver.ApiError as e:
        assert e.reason == "forbidden" and "403" in str(e)


def test_web_api_driver_reads_mail_through_the_page():
    page = Page({"maillist": {"ok": True, "messages": [raw()]}, "mailthread": {"ok": True, "messages": [raw(body="x")]}})
    d = WebApiDriver(page)
    assert d.can_read_mail
    assert d.mail_list()[0]["id"] == "m1" and d.mail_thread(CONV)[0]["body"] == "x"


def mail_driver(inbox=None, thread=None, fail=None):
    d = MockTeamsDriver(interval=9999)
    d.can_read_mail = True

    def mail_list(top=50):
        if fail:
            raise fail
        return inbox or []

    d.mail_list = mail_list
    d.mail_thread = lambda conversation_id: thread or []
    return d


def test_api_mail_inbox_and_thread(make_client):
    client, _w, _d = make_client(driver=mail_driver(inbox=[{"id": "m1"}], thread=[{"id": "m1", "body": "b"}]))
    assert client.get("/api/mail").json() == {"ok": True, "messages": [{"id": "m1"}]}
    assert client.get("/api/mail/thread", params={"id": CONV}).json()["messages"][0]["body"] == "b"
    assert client.get("/api/mail/thread", params={"id": "pas d'id'"}).status_code == 422


def test_api_mail_errors_carry_the_reason(make_client):
    client, _w, _d = make_client()
    assert client.get("/api/mail").status_code == 501
    err = WebBridgeDriver.ApiError("Le jeton de Teams n'a pas le droit de lire les mails")
    err.reason = "forbidden"
    client, _w, _d = make_client(driver=mail_driver(fail=err))
    r = client.get("/api/mail")
    assert r.status_code == 403 and r.json()["code"] == "forbidden"
    err = WebBridgeDriver.ApiError("Teams n'a pas encore appelé Graph")
    err.reason = "no_graph_token"
    client, _w, _d = make_client(driver=mail_driver(fail=err))
    r = client.get("/api/mail")
    assert r.status_code == 503 and r.json()["code"] == "no_graph_token"
