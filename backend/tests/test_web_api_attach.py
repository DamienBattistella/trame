"""Pièces jointes envoyées par les services dans la page Teams (docs/teams-web-api.md, § 21) :
voie API d'abord puis la page quand aucun message n'est parti, « incertain » jamais refait,
interrupteurs (images oui, fichiers non par défaut) qui survivent à un enregistrement, auto-test
sur appel explicite seulement, nettoyage de tout ce que la page rend."""
from __future__ import annotations

import base64
import json

import pytest

import attachments as att
import settings as settingsmod
from drivers.base import Focus, SendUncertain
from drivers.web_api import ACTIONS, WebApiDriver
from drivers.web_bridge import (BridgeUnavailable, WebBridgeDriver, clean_attach_diag, clean_attach_result,
                                clean_attach_selftest)
from models import MessageRef
from test_mcp import _call, _enable

TID = "title-19:grp@thread.v2"
JWT = "eyJhbGciOiJub25lIn0.eyJhdWQiOiJodHRwczovL2NvbnRvc28ifQ.c2lnbmF0dXJl"
PNG = att.Attachment("capture.png", "image/png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 40)
JPG = att.Attachment("photo.JPG", "image/jpeg", b"\xff\xd8\xff\xe0" + b"\x00" * 40)
PDF = att.Attachment("plan.pdf", "application/pdf", b"%PDF-1.7\n" + b"A" * 200)
REF = MessageRef(id="1795777000001", sender="Ana Martin", text="Bonjour")


class FakePage:
    """La page Teams vue par WebApiDriver : `chat_attach` (services) et `type_focused` (DOM)."""

    def __init__(self, answer):
        self.answer = answer
        self.calls: list[dict] = []
        self.page: list[tuple] = []
        self.chat_aliases: dict[str, str] = {}

    _ref = staticmethod(WebBridgeDriver._ref)
    chat_id = staticmethod(WebBridgeDriver.chat_id)

    def chat_attach(self, thread_id, text, files, reply=None, mentions=(), allow_files=False):
        self.calls.append({"thread_id": thread_id, "text": text, "files": [f.name for f in files], "reply": reply,
                           "mentions": list(mentions), "allow_files": allow_files})
        return dict(self.answer)

    def chat_gesture(self, kind, thread_id, **args):
        raise AssertionError("un message avec pièce jointe ne passe pas par chatgesture")

    def type_focused(self, thread_id, text, send, restore, **kw):
        self.page.append((thread_id, text, send, tuple(sorted(kw))))
        return Focus(ok=True)


def driver(answer, **flags):
    page = FakePage(answer)
    d = WebApiDriver(page)
    if flags:
        d.attach_flags = lambda: flags
    return d, page


# --- Voie : les services d'abord, la page quand aucun message n'est parti ----------------------
def test_an_image_goes_through_the_services_and_never_touches_the_page():
    d, page = driver({"ok": True, "id": "1795777999001", "images": 1, "files": 0})
    focus = d.type_focused(TID, "Regarde", True, restore=True, files=[PNG], reply_to=REF, mentions=["Ana Martin"])
    assert focus.ok and focus.message_id == "1795777999001"
    assert page.page == []
    assert page.calls == [{"thread_id": TID, "text": "Regarde", "files": ["capture.png"], "allow_files": True,
                           "reply": {"id": "1795777000001", "sender": "Ana Martin", "text": "Bonjour"},
                           "mentions": ["Ana Martin"]}]
    route = d.routes()["attach"]
    assert route["via"] == "api" and route["tried"] is True
    assert "attach" in ACTIONS and "attach" in WebApiDriver.API_ACTIONS


def test_untried_attach_route_is_reported_as_wired_on_the_api():
    d, _page = driver({"ok": True})
    assert d.routes()["attach"] == {**d.routes()["attach"], "via": "api", "tried": False}


def test_nothing_sent_falls_back_to_the_page_exactly_as_before_with_the_reason():
    d, page = driver({"ok": False, "attempted": False, "error": "stockage d'images : création refusée (HTTP 403)", "orphans": 1})
    assert d.type_focused(TID, "Regarde", True, restore=True, files=[PNG], mentions=["Ana Martin"]).ok
    assert len(page.calls) == 1
    assert page.page == [(TID, "Regarde", True, ("files", "mentions"))]
    route = d.routes()["attach"]
    assert route["via"] == "page" and "création refusée (HTTP 403)" in route["reason"] and "OneDrive" in route["reason"]


def test_uncertain_is_surfaced_as_send_uncertain_and_never_retried_on_the_page():
    d, page = driver({"ok": False, "attempted": True, "uncertain": True, "error": "envoi non confirmé : vérifie dans Teams"})
    with pytest.raises(SendUncertain, match="vérifie dans Teams"):
        d.type_focused(TID, "Regarde", True, restore=True, files=[PNG])
    assert page.page == [] and len(page.calls) == 1  # ni la page, ni un second essai par les services
    assert d.routes()["attach"]["via"] == "api" and "non confirmé" in d.routes()["attach"]["reason"]


@pytest.mark.parametrize("answer", [
    {"ok": False},                                    # ni « rien n'est parti » ni « incertain » : doute
    {"ok": False, "attempted": True, "error": "x"},   # refus après un appel : on ne sait pas
    {"ok": False, "attempted": "false"},
])
def test_anything_that_is_not_an_explicit_nothing_sent_is_uncertain(answer):
    d, page = driver(answer)
    with pytest.raises(SendUncertain):
        d.type_focused(TID, "x", True, restore=True, files=[PNG])
    assert page.page == []


def test_files_stay_on_the_page_when_switched_off_without_sending_their_content_to_the_services():
    d, page = driver({"ok": True, "id": "1", "images": 0, "files": 1}, files_api=False)
    for files in ([PDF], [PNG, PDF], [att.Attachment("faux.png", "image/png", b"%PDF-1.7 pas une image")]):
        assert d.type_focused(TID, "ci-joint", True, restore=True, files=files).ok
    assert page.calls == [] and len(page.page) == 3
    assert d.routes()["attach"]["via"] == "page" and "teams_web.files_api" in d.routes()["attach"]["reason"]
    assert d.attach_settings() == {"images": True, "files": False}


def test_files_go_through_the_services_by_default():
    d, page = driver({"ok": True, "id": "1795777999002", "images": 1, "files": 1})
    assert d.type_focused(TID, "ci-joint", True, restore=True, files=[PNG, PDF]).ok
    assert page.page == [] and page.calls[0]["allow_files"] is True and page.calls[0]["files"] == ["capture.png", "plan.pdf"]
    assert d.attach_settings() == {"images": True, "files": True}


def test_the_whole_path_can_be_switched_off():
    d, page = driver({"ok": True, "id": "1", "images": 1, "files": 0}, attachments_api=False, files_api=True)
    assert d.type_focused(TID, "x", True, restore=True, files=[PNG]).ok
    assert page.calls == [] and len(page.page) == 1
    assert "teams_web.attachments_api" in d.routes()["attach"]["reason"]
    assert d.attach_settings() == {"images": False, "files": False}


def test_a_broken_switch_hook_means_the_defaults():
    d, _page = driver({"ok": True})
    d.attach_flags = lambda: 1 / 0
    assert d.attach_settings() == {"images": True, "files": True}
    d.attach_flags = lambda: "oui"
    assert d.attach_settings() == {"images": True, "files": True}
    d.attach_flags = lambda: {"files_api": "oui"}
    assert d.attach_settings() == {"images": True, "files": True}


def test_page_keeps_what_the_services_cannot_do():
    d, page = driver({"ok": True, "id": "1", "images": 1, "files": 0})
    # Conversation sans id Teams prouvé, réponse à un message sans id, saisie sans envoi.
    assert d.type_focused("name:Ana Martin", "x", True, restore=True, files=[PNG]).ok
    assert d.type_focused(TID, "x", True, restore=True, files=[PNG], reply_to=MessageRef(id=None, sender="Ana", text="x")).ok
    assert page.calls == [] and len(page.page) == 2
    assert "sans preuve suffisante" in d.routes()["attach"]["reason"]


def test_text_sends_are_unchanged_by_the_attachment_route():
    page = FakePage({"ok": True})
    page.chat_gesture = lambda kind, thread_id, **args: {"ok": True, "id": "9"}
    d = WebApiDriver(page)
    assert d.type_focused(TID, "C'est noté.", True, restore=True).ok
    assert page.calls == [] and page.page == [] and d.routes()["attach"]["tried"] is False


def test_inline_image_rule_matches_the_bridge():
    assert att.inline_image(PNG) and att.inline_image(JPG)
    assert att.inline_image(att.Attachment("a.gif", "image/gif", b"GIF89a....")) and att.inline_image(att.Attachment("a.jpeg", "", b"\xff\xd8\xff\xdb"))
    for name, data in (("faux.png", b"%PDF-1.7"), ("photo.png", b"\xff\xd8\xff\xe0"), ("image.webp", b"RIFF....WEBP"),
                       ("image.bmp", b"BM...."), ("plan.pdf", b"\x89PNG\r\n\x1a\n"), ("png", b"\x89PNG\r\n\x1a\n")):
        assert not att.inline_image(att.Attachment(name, "image/png", data)), name


# --- Le pilote de la page : ce qui part, ce qui est gardé de la réponse -------------------------
def bridge(reply=None, error=None, connected=True):
    d = WebBridgeDriver.__new__(WebBridgeDriver)
    d.chat_aliases = {}
    sent: list[tuple] = []

    def rpc(op, timeout=None, **args):
        sent.append((op, timeout, args))
        if error is not None:
            raise error
        return reply

    d._rpc = rpc
    d.relay_connected = lambda: connected
    return d, sent


def test_bridge_sends_only_the_chosen_bytes_and_a_budget():
    d, sent = bridge({"ok": True, "id": "1795777999001", "images": 1, "files": 1, "stage": "ok", "token": JWT})
    big = att.Attachment("gros.bin", "application/octet-stream", b"x" * (2 * 1024 * 1024))
    out = d.chat_attach(TID, "ci-joint", [PNG, big], reply={"id": "1", "sender": "Ana", "text": "x"}, mentions=("Ana",), allow_files=True)
    assert out == {"ok": True, "id": "1795777999001", "images": 1, "files": 1, "stage": "ok"}
    (op, timeout, args), = sent
    assert op == "chatattach" and args["thread"] == "19:grp@thread.v2" and args["allow_files"] is True
    assert args["files"][0] == {"name": "capture.png", "type": "image/png", "data": base64.b64encode(PNG.data).decode()}
    assert args["reply"] == {"id": "1", "sender": "Ana", "text": "x"} and args["mentions"] == ["Ana"]
    assert args["budget_s"] == 76 and timeout == pytest.approx(91.0, abs=0.1)  # 60 s + 2 Mio à 128 Kio/s, puis la marge
    assert "chatattach" in WebBridgeDriver._QUIET_OPS and "chatattachtest" in WebBridgeDriver._QUIET_OPS


def test_bridge_refuses_before_anything_travels():
    d, sent = bridge({"ok": True})
    assert d.chat_attach("name:Ana", "x", [PNG]) == {"ok": False, "attempted": False, "error": "conversation sans identifiant Teams"}
    d, sent2 = bridge({"ok": True}, connected=False)
    assert d.chat_attach(TID, "x", [PNG])["attempted"] is False
    assert sent == [] and sent2 == []


def test_bridge_no_answer_is_uncertain_but_a_refusal_before_the_start_is_not():
    d, _ = bridge(error=BridgeUnavailable("Teams intégré : pas de réponse à « chatattach »."))
    out = d.chat_attach(TID, "x", [PNG])
    assert out["attempted"] is True and out["uncertain"] is True
    for message in ("Teams intégré : commande expirée", "Teams intégré : opération inconnue : chatattach",
                    "Teams intégré : la fenêtre Teams de Trame n'est pas prête."):
        d, _ = bridge(error=BridgeUnavailable(message))
        assert d.chat_attach(TID, "x", [PNG])["attempted"] is False, message
    d, _ = bridge(error=RuntimeError(f"boom Bearer {JWT} https://contoso-my.sharepoint.com/x?tempauth=abc"))
    out = d.chat_attach(TID, "x", [PNG])
    assert out["uncertain"] is True and JWT not in out["error"] and "sharepoint" not in out["error"]


# --- Nettoyage de ce que la page rend --------------------------------------------------------------
def test_clean_result_keeps_three_shapes_only():
    ok = {"ok": True, "id": "1795777999001", "images": 1, "files": 2, "stage": "ok", "url": "https://x", "token": JWT}
    assert clean_attach_result(ok, expected=3) == {"ok": True, "id": "1795777999001", "images": 1, "files": 2, "stage": "ok"}
    # Un « ok » incomplet ou incohérent n'est pas un succès : incertain, jamais renvoyé seul.
    for bad in ({**ok, "id": "abc"}, {**ok, "id": None}, {**ok, "uncertain": True}, {"ok": True}, {**ok, "images": 0}):
        out = clean_attach_result(bad, expected=3)
        assert out["ok"] is False and out["attempted"] is True and out["uncertain"] is True, bad
    assert clean_attach_result({**ok, "ok": "yes"}, expected=3)["uncertain"] is True
    for junk in (None, "ok", [ok], 3):
        assert clean_attach_result(junk)["uncertain"] is True
    nothing = clean_attach_result({"ok": False, "attempted": False, "stage": "share", "orphans": 2, "images_left": 1,
                                   "error": f"partage refusé (HTTP 403)\nAuthorization: Bearer {JWT}", "driveId": "b!x"})
    assert nothing == {"ok": False, "attempted": False, "stage": "share", "orphans": 2, "images_left": 1,
                       "error": "partage refusé (HTTP 403)"}
    assert clean_attach_result({"ok": False, "attempted": False, "uncertain": True})["uncertain"] is True
    doubt = clean_attach_result({"ok": False, "attempted": True, "uncertain": True, "id": "1795777999001", "stage": "proof",
                                 "error": f"vérifie https://contoso-my.sharepoint.com/personal/x/plan.pdf {JWT}"})
    assert doubt["uncertain"] is True and doubt["id"] == "1795777999001" and doubt["stage"] == "proof"
    assert "sharepoint" not in doubt["error"] and JWT not in doubt["error"] and "{lien}" in doubt["error"]
    assert clean_attach_result({"ok": False, "attempted": False, "stage": "<script>", "orphans": -1, "error": None}) == {
        "ok": False, "attempted": False, "stage": "", "error": "envoi par l'API non tenté"}


SHAPE = {"fields": {"messagetype": "string", "amsreferences": {"array": 1, "item": "string"}},
         "properties": {"importance": "string", "files": "string"}, "files_encoding": "json",
         "files": {"array": 1, "item": {"fileName": "string", "fileInfo": {"shareUrl": "null"}}},
         "img": ["alt", "itemid", "src"]}
SELFTEST = {
    "ok": True, "parts": "all", "conversation": "notes", "result": "ok", "stage": "ok",
    "upload": {"image": {"create": 201, "content": 201}, "file": {"lookup": 404, "session": 200, "chunks": 1, "item": 200, "share": 0}},
    "message": {"status": 201, "proven": True}, "written": SHAPE, "stored": SHAPE,
    "diff": {"missing": [], "added": ["properties.s2spartnername"], "changed": ["files[].fileInfo.shareUrl"]},
    "reader": {"images": {"written": 1, "read": 1, "same": True}, "files": {"written": 1, "read": 1, "same_name": True, "same_url": True},
               "text": True},
    "cleanup": {"message": True, "file": True, "image": None},
}


def test_clean_selftest_keeps_statuses_and_structure_only():
    assert clean_attach_selftest(SELFTEST) == SELFTEST
    dirty = json.loads(json.dumps(SELFTEST))
    dirty.update({"token": JWT, "thread": "19:secret@thread.v2", "conversation": "19:secret@thread.v2", "parts": "tout",
                  "error": f"plan.pdf https://contoso-my.sharepoint.com/x {JWT}"})
    dirty["upload"]["file"]["uploadUrl"] = "https://contoso-my.sharepoint.com/upload?tempauth=abc"
    dirty["upload"]["file"]["session"] = "200 OK"
    dirty["stored"]["fields"]["content"] = "<p>le texte du message</p>"
    dirty["stored"]["files"]["item"]["fileName"] = "plan secret.pdf"
    dirty["stored"]["files"]["item"]["nom avec espace"] = "string"
    dirty["stored"]["img"].append("https://eu-api.asm.skype.com/v1/objects/0-a/views/imgo")
    dirty["diff"]["added"].append("un chemin avec des espaces")
    dirty["diff"]["missing"] = "properties.files"
    dirty["reader"]["files"]["names"] = ["plan.pdf"]
    dirty["cleanup"]["message"] = "oui"
    out = clean_attach_selftest(dirty)
    text = json.dumps(out, ensure_ascii=False)
    for secret in (JWT, "secret", "sharepoint", "asm.skype", "le texte", "tempauth", "espace"):
        assert secret not in text, secret
    assert out["conversation"] == "notes" and out["parts"] == "" and out["upload"]["file"]["session"] == 0
    assert out["stored"]["fields"]["content"] is None and out["stored"]["files"]["item"] == {"fileName": None, "fileInfo": {"shareUrl": "null"}}
    assert out["stored"]["img"] == ["alt", "itemid", "src"] and out["diff"]["missing"] == []
    assert out["diff"]["added"] == ["properties.s2spartnername"] and out["cleanup"]["message"] is None
    assert out["reader"]["files"] == {"written": 1, "read": 1, "same_name": True, "same_url": True}
    # Un succès se prouve : sans preuve à la relecture ni rapport du lecteur, ce n'en est pas un.
    assert clean_attach_selftest({**SELFTEST, "message": {"status": 201, "proven": False}})["ok"] is False
    assert clean_attach_selftest({**SELFTEST, "result": "uncertain"})["ok"] is False
    assert clean_attach_selftest({k: v for k, v in SELFTEST.items() if k != "reader"})["ok"] is False
    assert clean_attach_selftest(None) == {"ok": False, "error": "réponse illisible de la page"}


def test_clean_diag_keeps_counts_and_the_last_stage():
    assert clean_attach_diag({"sent": 2, "not_sent": 1, "uncertain": 0, "orphans": 1, "url": "https://x",
                              "last": {"result": "not_sent", "stage": "share", "images": 0, "files": 1, "at": 1795777999001, "name": "plan.pdf"}}) == {
        "sent": 2, "not_sent": 1, "uncertain": 0, "orphans": 1,
        "last": {"result": "not_sent", "stage": "share", "images": 0, "files": 1, "at": 1795777999001}}
    assert clean_attach_diag({"sent": "2", "last": {"result": JWT, "stage": JWT}}) == {
        "sent": 0, "not_sent": 0, "uncertain": 0, "orphans": 0, "last": {"result": "", "stage": "", "images": 0, "files": 0, "at": 0}}
    assert clean_attach_diag(None) is None and clean_attach_diag({})["last"] is None


def test_bridge_selftest_is_one_at_a_time_and_cleaned():
    d, sent = bridge({**SELFTEST, "token": JWT})
    assert d.attach_selftest("image") == SELFTEST
    assert sent[0][0] == "chatattachtest" and sent[0][2] == {"parts": "image"}
    assert d.attach_selftest("n'importe quoi") == SELFTEST and sent[1][2] == {"parts": "all"}
    assert WebBridgeDriver._ATTACH_SELFTEST.acquire(blocking=False)
    try:
        assert d.attach_selftest() == {"ok": False, "parts": "all", "error": "auto-test déjà en cours"}
    finally:
        WebBridgeDriver._ATTACH_SELFTEST.release()
    assert len(sent) == 2


# --- Réglages : défauts, survie à un enregistrement ---------------------------------------------
def test_switch_defaults_are_on_and_a_saved_false_wins():
    on = {"attachments_api": True, "files_api": True}
    assert settingsmod.teams_web_attachments({}) == on
    assert settingsmod.teams_web_attachments({"teams_web": "x"}) == on
    assert settingsmod.teams_web_attachments({"teams_web": {"attachments_api": None}}) == on
    assert settingsmod.teams_web_attachments({"teams_web": {"attachments_api": False, "files_api": False}}) == {
        "attachments_api": False, "files_api": False}
    web = settingsmod.from_config({}).teams_web
    assert (web.attachments_api, web.files_api, web.realtime) == (True, True, True)


def test_a_settings_save_does_not_freeze_the_defaults(make_client, fresh_home):
    """Un enregistrement sans rapport n'écrit pas les défauts de `teams_web` : seuls un choix et
    une clé déjà présente sont sur le disque."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["teams_web"] = {"files_api": False, "future_option": "x"}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, _watcher, _driver = make_client()
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["teams_web"] == {"files_api": False, "future_option": "x"}
    assert client.put("/api/settings", json={"teams_web": {"typing": True}}).status_code == 200
    assert json.loads(path.read_text(encoding="utf-8"))["teams_web"] == {
        "files_api": False, "future_option": "x", "typing": True}


def test_switches_survive_a_settings_save_and_keep_unknown_keys(make_client, fresh_home):
    """Une valeur enregistrée l'emporte sur le défaut et survit à un enregistrement qui ne la
    concerne pas ; une clé inconnue de la section aussi."""
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["teams_web"] = {"files_api": True, "attachments_api": False, "realtime": False, "future_option": "x"}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, watcher, _driver = make_client()
    got = client.get("/api/settings").json()["settings"]["teams_web"]
    assert got == {"enabled": True, "realtime": False, "attachments_api": False, "files_api": True, "typing": True}
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert (saved["files_api"], saved["attachments_api"], saved["realtime"], saved["future_option"]) == (True, False, False, "x")
    # Le moteur relit l'interrupteur à chaque envoi, et un changement s'enregistre sans toucher au reste.
    assert watcher.driver.attach_flags() == {"attachments_api": False, "files_api": True}
    assert client.put("/api/settings", json={"teams_web": {"attachments_api": True}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert (saved["files_api"], saved["attachments_api"], saved["realtime"], saved["future_option"]) == (True, True, False, "x")
    assert watcher.driver.attach_flags() == {"attachments_api": True, "files_api": True}


def test_switches_are_on_on_a_fresh_install_and_can_be_turned_off(make_client, fresh_home):
    client, watcher, _driver = make_client()
    assert watcher.driver.attach_flags() == {"attachments_api": True, "files_api": True}
    assert client.put("/api/settings", json={"teams_web": {"files_api": False}}).status_code == 200
    assert watcher.driver.attach_flags() == {"attachments_api": True, "files_api": False}
    assert json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))["teams_web"]["files_api"] is False
    assert client.put("/api/settings", json={"teams_web": {"files_api": "peut-être"}}).status_code == 422


# --- Auto-test : sur appel explicite seulement ------------------------------------------------------
def test_selftest_runs_only_on_an_explicit_confirmed_call(make_client):
    client, watcher, drv = make_client()
    asked: list[str] = []
    drv.attach_selftest = lambda parts="all": asked.append(parts) or dict(SELFTEST)
    token = _enable(client)

    def diag(args):
        r = _call(client, token, "tools/call", {"name": "diagnose_teams", "arguments": args}).json()["result"]
        assert r["isError"] is False
        return json.loads(r["content"][0]["text"])

    # Démarrage, réglages, état de l'API, diagnostic ordinaire : rien ne le lance.
    assert client.get("/api/teams-web").status_code == 200 and client.get("/api/health").status_code == 200
    assert "attachments_selftest" not in diag({}) and "attachments_selftest" not in diag({"attachments_selftest_confirm": True})
    assert asked == []
    # Demandé sans confirmation explicite : refusé, rien n'est écrit dans Teams.
    for args in ({"attachments_selftest": "all"}, {"attachments_selftest": "image", "attachments_selftest_confirm": False},
                 {"attachments_selftest": "all", "attachments_selftest_confirm": "true"}):
        out = diag(args)["attachments_selftest"]
        assert out["ok"] is False and out["ran"] is False and "attachments_selftest_confirm=true" in out["error"]
    assert asked == []
    assert diag({"attachments_selftest": "image", "attachments_selftest_confirm": True})["attachments_selftest"] == SELFTEST
    assert diag({"attachments_selftest": "all", "attachments_selftest_confirm": True})["attachments_selftest"] == SELFTEST
    assert asked == ["image", "all"]
    out = diag({"attachments_selftest": "tout", "attachments_selftest_confirm": True})["attachments_selftest"]
    assert out["ok"] is False and "parts" in out["error"] and asked == ["image", "all"]
    schema = next(t for t in _call(client, token, "tools/list").json()["result"]["tools"] if t["name"] == "diagnose_teams")
    assert schema["inputSchema"]["properties"]["attachments_selftest"]["enum"] == ["image", "file", "all"]
    assert "ÉCRIT dans Teams" in schema["description"]
    # Par l'API locale : même essai, même forme.
    assert client.post("/api/teams-web/attach-selftest", json={"parts": "file"}).json() == {"ok": True, "selftest": SELFTEST}
    assert client.post("/api/teams-web/attach-selftest", json={"parts": "x"}).status_code == 422
    assert asked == ["image", "all", "file"]


def test_selftest_is_refused_during_a_screen_share_and_without_a_teams_page(make_client):
    client, watcher, drv = make_client()
    assert client.post("/api/teams-web/attach-selftest", json={}).status_code == 501  # pilote sans page Teams
    asked: list[str] = []
    drv.attach_selftest = lambda parts="all": asked.append(parts) or dict(SELFTEST)
    watcher._screen_share_guarded = lambda: True
    assert client.post("/api/teams-web/attach-selftest", json={}).status_code == 409 and asked == []
    watcher._screen_share_guarded = lambda: False
    drv.attach_selftest = lambda parts="all": (_ for _ in ()).throw(RuntimeError("Teams intégré :\n pas de réponse"))
    out = client.post("/api/teams-web/attach-selftest", json={}).json()["selftest"]
    assert out == {"ok": False, "parts": "all", "error": "Teams intégré : pas de réponse"}


# --- État rapporté --------------------------------------------------------------------------------
def test_attach_state_is_reported_with_the_other_routes():
    class Page(FakePage):
        def diagnose(self, thread_id=None):
            return {"diagnose": {"attach": {"sent": 1, "not_sent": 0, "uncertain": 0, "orphans": 0, "secret": JWT,
                                            "last": {"result": "ok", "stage": "ok", "images": 1, "files": 0, "at": 5}}}}

    d = WebApiDriver(Page({"ok": True, "id": "1", "images": 1, "files": 0}))
    d.attach_flags = lambda: {"attachments_api": True, "files_api": True}
    status = d.attach_status()
    assert status == {"images": True, "files": True, "page": {"sent": 1, "not_sent": 0, "uncertain": 0, "orphans": 0,
                                                              "last": {"result": "ok", "stage": "ok", "images": 1, "files": 0, "at": 5}}}
    assert d.diagnose()["teams_web"]["attach"] == status


def test_api_status_exposes_attach_without_a_teams_page(make_client):
    client, _w, _d = make_client()
    api = client.get("/api/teams-web").json()["api"]
    assert api["attach"] is None
