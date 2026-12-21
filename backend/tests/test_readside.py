"""Lecture enrichie par le service de chat (docs/teams-web-api.md, § 23) côté moteur : flux
d'activité marqué lu, accusés de lecture, « en train d'écrire » sortant, fenêtre de messages.
Tout est revérifié champ par champ, rien n'est rejoué, et la saisie n'est signalée que depuis la
zone de saisie de l'utilisateur. Rien ici n'a été vérifié sur un vrai Teams."""
from __future__ import annotations

import json
import pathlib
import time

import pytest

from drivers import readside
from drivers.mock import MockTeamsDriver
from drivers.web_api import ACTIONS, WebApiDriver
from drivers.web_bridge import BridgeUnavailable, WebBridgeDriver
from tests.test_web_api_watch import DM, GROUP, FakePage, row, tick

JWT = "eyJhbGciOiJub25lIn0." + "A" * 60 + ".SIG"
BACKEND = pathlib.Path(__file__).resolve().parent.parent


# --- Ce que la page rend est revérifié champ par champ ----------------------------------------
def test_feed_read_answers_are_reduced_to_their_outcome():
    assert readside.clean_feed_read({"ok": True, "token": JWT}) == {"ok": True, "already": False}
    assert readside.clean_feed_read({"ok": True, "already": True}) == {"ok": True, "already": True}
    nothing = readside.clean_feed_read({"ok": False, "attempted": False, "error": "notification\nintrouvable " + "x" * 400})
    assert nothing["attempted"] is False and "\n" not in nothing["error"] and len(nothing["error"]) <= 200
    refused = readside.clean_feed_read({"ok": False, "attempted": True, "refused": True, "error": "HTTP 403"})
    assert refused["refused"] is True and refused["uncertain"] is False
    # Parti sans refus net ni preuve, ou réponse illisible : incertain, jamais « fait ».
    assert readside.clean_feed_read({"ok": False, "attempted": True})["uncertain"] is True
    assert readside.clean_feed_read("n'importe quoi")["uncertain"] is True
    assert readside.clean_feed_read({"ok": "true"})["ok"] is False


def test_receipts_keep_only_message_ids_counts_and_names():
    out = readside.clean_receipts({"ok": True, "enabled": True, "others": 3, "token": JWT, "messages": [
        {"id": "1795000000001", "count": 2, "readers": ["Ana\nLima", "Ana Lima", "", 7, "Marc " + "x" * 400], "mri": "8:orgid:x"},
        {"id": "1795000000001", "count": 9, "readers": []},                     # doublon
        {"id": "javascript:alert(1)", "count": 1, "readers": ["Eva"]},           # id invalide
        {"id": "1795000000002", "count": "beaucoup", "readers": ["Eva"]},        # compte illisible : celui des noms
        "pas un objet",
    ]})
    assert out["enabled"] is True and out["others"] == 3
    assert [m["id"] for m in out["messages"]] == ["1795000000001", "1795000000002"]
    assert out["messages"][0]["readers"][0] == "Ana Lima" and len(out["messages"][0]["readers"]) == 2
    assert all(len(n) <= 200 for n in out["messages"][0]["readers"])
    assert out["messages"][1] == {"id": "1795000000002", "count": 1, "readers": ["Eva"]}
    assert JWT not in json.dumps(out) and "mri" not in json.dumps(out)
    # Coupés : une raison de la liste fermée, rien d'autre.
    assert readside.clean_receipts({"ok": True, "enabled": False, "reason": "own_setting", "messages": [{"id": "1"}]}) == {
        "enabled": False, "reason": "own_setting", "others": 0, "messages": []}
    assert readside.clean_receipts({"ok": True, "enabled": False, "reason": JWT})["reason"] == "disabled"
    with pytest.raises(ValueError):
        readside.clean_receipts({"ok": False, "error": "HTTP 500"})


def test_window_keeps_numeric_cursors_only():
    out = readside.clean_window({"ok": True, "messages": [{"id": "1", "text": "a"}, "x"], "older": "1795000000001",
                                 "newer": "https://evil.example/messages/epochTimeStamp/5?x=" + JWT, "anchored": 1})
    assert out == {"messages": [{"id": "1", "text": "a"}], "older": "1795000000001", "newer": None, "anchored": False}
    with pytest.raises(ValueError):
        readside.clean_window({"ok": False, "error": "refusé"})


def test_diagnosis_keeps_counts_statuses_and_field_names():
    out = readside.clean_readside_diag({
        "feed": {"reads": 3, "writes": 1, "proven": 1, "uncertain": 0, "status": 200, "bookmark": True, "seen": "oui",
                 "keys": ["consumptionhorizon", "consumptionHorizonBookmark", JWT, "8:orgid:x", 4], "token": JWT},
        "receipts": {"reads": 2, "status": 404, "disabled": 1, "members": 4, "parsed": 3, "own_setting": "pirate",
                     "keys": ["consumptionhorizons", "id"], "entry_keys": ["id", "consumptionhorizon", "messageVisibilityTime"]},
        "typing": {"sent": 2, "cleared": 1, "throttled": 5, "failed": -1, "status": 201},
        "window": {"reads": 1, "status": 200, "messages": 40, "anchored": 1, "older": True, "newer": False,
                   "keys": ["messages", "_metadata"], "metadata_keys": ["backwardLink", "forwardLink", "https://x/y"]},
        "extra": {"token": JWT},
    })
    assert set(out) == {"feed", "receipts", "typing", "window"}
    assert out["feed"]["keys"] == ["consumptionHorizonBookmark", "consumptionhorizon"] and out["feed"]["seen"] is False
    assert out["receipts"]["own_setting"] == "unknown" and out["receipts"]["status"] == 404
    assert out["typing"] == {"sent": 2, "cleared": 1, "throttled": 5, "failed": 0, "status": 201}
    assert out["window"]["metadata_keys"] == ["backwardLink", "forwardLink"]
    assert JWT not in json.dumps(out)
    assert readside.clean_readside_diag("x") is None


# --- Le pilote de la page : validation avant tout appel, un seul essai --------------------------
def bridge(monkeypatch, answer=None, fail=None):
    d = WebBridgeDriver()
    calls = []

    def rpc(op, timeout=None, **args):
        calls.append((op, args))
        if fail is not None:
            raise fail
        return answer(op, args) if callable(answer) else answer

    monkeypatch.setattr(d, "_rpc", rpc)
    monkeypatch.setattr(d, "relay_connected", lambda: True)
    return d, calls


def test_activity_read_is_validated_then_sent_once(monkeypatch):
    d, calls = bridge(monkeypatch, {"ok": True})
    # Sans id valide, rien ne part vers la page.
    for bad in (None, "", "abc", "12;34", "1" * 21):
        assert d.activity_read_api(bad) == {"ok": False, "attempted": False, "error": "notification sans identifiant Teams"}
    assert calls == []
    assert d.activity_read_api("1795000000001") == {"ok": True, "already": False}
    assert d.activity_read_api(everything=True)["ok"] is True
    assert calls == [("chatfeedread", {"id": "1795000000001"}), ("chatfeedread", {"all": True})]


def test_activity_read_without_an_answer_is_uncertain_and_never_replayed(monkeypatch):
    d, calls = bridge(monkeypatch, fail=BridgeUnavailable("Teams intégré : pas de réponse à « chatfeedread »."))
    res = d.activity_read_api("1795000000001")
    assert res["attempted"] is True and res["uncertain"] is True and len(calls) == 1
    # Refus rendu avant que le geste ne commence : rien n'est parti.
    d, calls = bridge(monkeypatch, fail=BridgeUnavailable("Teams intégré : commande expirée"))
    assert d.activity_read_api("1795000000001")["attempted"] is False
    # Fenêtre Teams pas prête : pas même d'appel.
    d, calls = bridge(monkeypatch, {"ok": True})
    monkeypatch.setattr(d, "relay_connected", lambda: False)
    assert d.activity_read_api("1795000000001")["attempted"] is False and calls == []


def test_receipts_window_and_typing_need_a_teams_id(monkeypatch):
    d, calls = bridge(monkeypatch, {"ok": True, "enabled": True, "others": 1, "messages": []})
    with pytest.raises(WebBridgeDriver.ApiError):
        d.receipts_api("name:Ana Martin")  # tête-à-tête pas encore relié
    with pytest.raises(WebBridgeDriver.ApiError):
        d.message_window_api("name:Ana Martin", "1795000000001")
    assert d.typing_api("name:Ana Martin", True) is False
    assert calls == []
    tid = "title-" + GROUP
    assert d.receipts_api(tid)["enabled"] is True
    assert calls == [("chatreceipts", {"thread": GROUP})]
    # Repère ou sens invalide : refusé avant l'appel.
    for anchor, direction in (("abc", "around"), ("1795000000001", "sideways"), ("", "older")):
        with pytest.raises(WebBridgeDriver.ApiError):
            d.message_window_api(tid, anchor, direction)
    assert len(calls) == 1


def test_window_converts_messages_like_a_thread_read(monkeypatch):
    page = {"ok": True, "anchored": True, "older": "1795000000000", "newer": None, "messages": [
        {"sender": "Ana Lima", "text": "Avant", "at": "09:00", "id": "1795000000001"},
        {"sender": "Moi", "text": "Le message cherché", "at": "09:05", "id": "1795000000002", "fromMe": True}]}
    d, calls = bridge(monkeypatch, page)
    out = d.message_window_api("title-" + GROUP, "1795000000002", "around", 500)
    assert calls == [("chatwindow", {"thread": GROUP, "anchor": "1795000000002", "direction": "around", "size": 100})]
    assert [(m.id, m.text) for m in out["messages"]] == [("1795000000001", "Avant"), ("1795000000002", "Le message cherché")]
    assert out["older"] == "1795000000000" and out["newer"] is None and out["anchored"] is True
    d, _ = bridge(monkeypatch, {"ok": False, "status": 404, "error": "fenêtre refusée"})
    with pytest.raises(WebBridgeDriver.ApiError):
        d.message_window_api("title-" + GROUP, "1795000000002")


def test_typing_never_raises_and_never_targets_the_self_chat(monkeypatch):
    d, calls = bridge(monkeypatch, fail=RuntimeError("boum"))
    assert d.typing_api("title-" + GROUP, True) is False and len(calls) == 1
    d, calls = bridge(monkeypatch, {"ok": True, "sent": True})
    d.chat_aliases["name:Moi"] = "48:notes"
    assert d.typing_api("name:Moi", True) is False and calls == []
    assert d.typing_api("title-" + GROUP, False) is True
    assert calls == [("chattyping", {"thread": GROUP, "active": False})]


def test_new_ops_never_trigger_a_landmark_check():
    assert {"chatfeedread", "chatreceipts", "chattyping", "chatwindow"} <= WebBridgeDriver._QUIET_OPS


# --- WebApiDriver : voies, correspondance forte, indices d'accusé de lecture --------------------
class ReadsidePage(FakePage):
    def __init__(self, rows=None):
        super().__init__(rows)
        self.typed: list[tuple[str, bool]] = []
        self.feed: list[tuple] = []
        self.feed_result = {"ok": True}

    def typing_api(self, thread_id, active):
        self.typed.append((thread_id, active))
        return True

    def activity_read_api(self, item_id=None, everything=False):
        self.feed.append((item_id, everything))
        return dict(self.feed_result)

    def receipts_api(self, thread_id):
        return {"enabled": False, "reason": "disabled", "others": 0, "messages": []}

    def message_window_api(self, thread_id, anchor, direction="around", size=40):
        raise WebBridgeDriver.ApiError("fenêtre refusée")


def wait_for(check, seconds=2.0):
    end = time.time() + seconds
    while time.time() < end and not check():
        time.sleep(0.01)
    return check()


def test_routes_report_the_four_actions():
    page = ReadsidePage([row(GROUP, "group", "Projet X", 1)])
    d = WebApiDriver(page)
    tick(d)
    assert {"activity_read", "receipts", "typing", "jump"} <= set(ACTIONS)
    assert d.routes()["activity_read"]["tried"] is False and d.routes()["activity_read"]["via"] == "api"
    assert d.mark_activity_read("1795000000001") == {"ok": True}
    assert d.routes()["activity_read"] == {**d.routes()["activity_read"], "via": "api", "reason": None, "tried": True}
    page.feed_result = {"ok": False, "attempted": False, "error": "notification introuvable"}
    assert d.mark_all_activity_read()["ok"] is False
    assert d.routes()["activity_read"]["via"] == "page" and "rien n'est parti" in d.routes()["activity_read"]["reason"]
    page.feed_result = {"ok": False, "attempted": True, "uncertain": True, "error": "non confirmé"}
    d.mark_activity_read("1795000000001")
    assert d.routes()["activity_read"]["via"] == "api" and d.routes()["activity_read"]["reason"] == "non confirmé"
    assert page.feed == [("1795000000001", False), (None, True), ("1795000000001", False)]  # jamais rejoué
    assert d.read_receipts("title-" + GROUP)["enabled"] is False
    assert "coupés" in d.routes()["receipts"]["reason"]
    with pytest.raises(WebBridgeDriver.ApiError):
        d.message_window("title-" + GROUP, "1795000000001")
    assert d.routes()["jump"]["via"] == "page"


def test_typing_needs_the_same_strong_match_as_a_write():
    # Tête-à-tête relié par son nom seulement (même nom, rien d'autre de commun) : pas d'écriture.
    page = ReadsidePage([row(GROUP, "group", "Projet X", 1), row(DM, "dm", "Ana Martin", 2, text="Un tout autre texte")])
    d = WebApiDriver(page)
    tick(d)
    assert "name:Ana Martin" not in d._chat.strong
    assert d.send_typing("name:Ana Martin", True) is False
    assert d.routes()["typing"]["via"] == "page" and page.typed == []
    # Groupe : l'id Teams est dans l'id de Trame.
    assert d.send_typing("title-" + GROUP, True) is True
    assert wait_for(lambda: page.typed == [("title-" + GROUP, True)])
    assert wait_for(lambda: d.routes()["typing"]["via"] == "api")


def test_typing_failure_is_silent():
    page = ReadsidePage([row(GROUP, "group", "Projet X", 1)])
    page.typing_api = lambda thread_id, active: (_ for _ in ()).throw(RuntimeError("boum"))
    d = WebApiDriver(page)
    tick(d)
    assert d.send_typing("title-" + GROUP, True) is True  # remis au fil démon, sans attendre
    assert wait_for(lambda: d.routes()["typing"].get("reason") == "signal non confirmé (sans conséquence)")


def test_read_receipt_hints_bump_the_conversation_counter():
    page = ReadsidePage([row(GROUP, "group", "Projet X", 1), row(DM, "dm", "Ana Martin", 2)])
    d = WebApiDriver(page)
    tick(d)
    tid = "title-" + GROUP
    assert d.receipts_rev(tid) == 0 and d.receipts_rev("inconnue") == 0
    hint = {"kind": "read_receipt", "conv": GROUP, "n": 1, "at": 1, "source": "own"}
    d._realtime_note({"events": [hint, {**hint, "kind": "new_message"}], "lost": 0, "own": {"ready": True, "age_ms": 10}, "tap": {}})
    assert d.receipts_rev(tid) == 1 and d.receipts_rev("name:Ana Martin") == 0
    d._realtime_note({"events": [hint], "lost": 0, "own": {"ready": True, "age_ms": 10}, "tap": {}})
    assert d.receipts_rev(tid) == 2


def test_diagnosis_reaches_the_api_card_without_changing_health(monkeypatch):
    class Inner(ReadsidePage):
        def diagnose(self, thread_id=None):
            return {"diagnose": {"readside": {"feed": {"reads": 2, "status": 200, "keys": ["consumptionhorizon", JWT]}}}}

    d = WebApiDriver(Inner())
    assert set(d.health()) == {"signing", "chatsvc", "msal"}
    rs = d.readside_health()
    assert rs["feed"]["reads"] == 2 and rs["feed"]["keys"] == ["consumptionhorizon"] and rs["typing"]["sent"] == 0
    assert d.diagnose()["teams_web"]["readside"]["feed"]["status"] == 200
    assert JWT not in json.dumps(d.diagnose()["teams_web"])


# --- API locale, avec le pilote simulé -----------------------------------------------------------
def unread_ids(client):
    return [a["id"] for a in client.get("/api/teams/activity").json()["activity"] if a["unread"]]


def test_opening_an_activity_item_marks_it_read(make_client):
    client, _watcher, driver = make_client()
    before = unread_ids(client)
    assert len(before) == 2
    assert client.post("/api/teams/activity/read", json={"id": before[0]}).json() == {"ok": True}
    assert unread_ids(client) == before[1:]
    assert client.post("/api/teams/activity/read", json={"all": True}).status_code == 200
    assert unread_ids(client) == []
    # L'un ou l'autre, jamais les deux ni aucun ; un id de forme inattendue est refusé.
    assert client.post("/api/teams/activity/read", json={}).status_code == 400
    assert client.post("/api/teams/activity/read", json={"id": before[0], "all": True}).status_code == 400
    assert client.post("/api/teams/activity/read", json={"id": "../x"}).status_code == 422


def test_activity_read_refusals_are_told_apart(make_client):
    client, _watcher, driver = make_client()
    first = unread_ids(client)[0]
    driver.activity_read_result = {"ok": False, "attempted": False, "error": "notification introuvable"}
    res = client.post("/api/teams/activity/read", json={"id": first})
    assert res.status_code == 409 and "Rien n'est parti" in res.json()["error"]
    driver.activity_read_result = {"ok": False, "attempted": True, "uncertain": True, "error": "non confirmé"}
    res = client.post("/api/teams/activity/read", json={"all": True})
    assert res.status_code == 502 and "vérifie dans Teams" in res.json()["error"]
    driver.activity_read_result = {"ok": False, "attempted": True, "refused": True, "error": "HTTP 403"}
    assert client.post("/api/teams/activity/read", json={"id": first}).status_code == 502
    assert first in unread_ids(client)  # rien n'est montré comme lu sans preuve
    driver.can_mark_activity_read = False
    assert client.post("/api/teams/activity/read", json={"id": first}).status_code == 501


def test_receipts_show_who_has_seen_or_nothing(make_client):
    client, watcher, driver = make_client()
    dm = next(w.thread_id for w in watcher.state.watchlist if w.surface.value == "dm")
    body = client.get(f"/api/threads/{dm}/receipts").json()
    assert body["ok"] and body["supported"] and body["enabled"] and body["others"] == 1
    assert body["messages"] and all(m["count"] == 1 and len(m["readers"]) == 1 for m in body["messages"])
    # Accusés coupés dans Teams : rien à montrer, et jamais une erreur.
    driver.receipts_enabled = False
    assert client.get(f"/api/threads/{dm}/receipts").json() == {
        "ok": True, "supported": True, "enabled": False, "reason": "disabled", "others": 0, "messages": []}
    driver.read_receipts = lambda thread_id: (_ for _ in ()).throw(RuntimeError("service en panne"))
    assert client.get(f"/api/threads/{dm}/receipts").json()["reason"] == "error"
    driver.can_read_receipts = False
    assert client.get(f"/api/threads/{dm}/receipts").json()["supported"] is False


def test_window_opens_on_a_message_and_pages_both_ways(make_client):
    client, _watcher, driver = make_client()
    tid = "19:bb22@thread.v2"
    hit = client.post("/api/search/teams", json={"q": "premier jet", "deep": True}).json()["results"][0]
    assert hit["thread_id"] == tid and hit["message_id"] == "o0"
    around = client.get(f"/api/threads/{tid}/window", params={"anchor": "o0"}).json()
    assert around["ok"] and around["supported"] and around["anchored"]
    ids = [m["id"] for m in around["messages"]]
    assert ids[0] == "o0" and around["older"] is None and around["newer"] == "m3"
    assert {"id", "sender", "text", "at", "mine", "reactions", "files", "images"} <= set(around["messages"][0])
    newer = client.get(f"/api/threads/{tid}/window", params={"anchor": around["newer"], "direction": "newer"}).json()
    assert newer["messages"][0]["id"] == "m3" and newer["older"] is None
    older = client.get(f"/api/threads/{tid}/window", params={"anchor": "m3", "direction": "older"}).json()
    assert older["messages"][-1]["id"] == "m3" and older["newer"] is None
    assert client.get(f"/api/threads/{tid}/window", params={"anchor": "o0", "direction": "sideways"}).status_code == 400
    assert client.get(f"/api/threads/{tid}/window", params={"anchor": "a/b"}).status_code == 400
    assert client.get(f"/api/threads/{tid}/window", params={"anchor": "inconnu"}).status_code == 503
    assert client.get("/api/threads/19:nulle-part@thread.v2/window", params={"anchor": "o0"}).status_code == 404
    driver.can_jump_to_message = False
    assert client.get(f"/api/threads/{tid}/window", params={"anchor": "o0"}).json()["supported"] is False


def test_thread_activity_carries_the_receipt_counter_only_when_the_driver_has_one(make_client):
    client, watcher, driver = make_client()
    tid = watcher.state.watchlist[0].thread_id
    assert "receipts_rev" not in client.get(f"/api/threads/{tid}/activity").json()
    driver.receipts_rev = lambda thread_id: 3
    assert client.get(f"/api/threads/{tid}/activity").json()["receipts_rev"] == 3


# --- « En train d'écrire » : un réglage, et seulement la zone de saisie -------------------------
def test_typing_setting_defaults_on_like_teams_and_survives_a_save(make_client, fresh_home):
    from settings import from_config, teams_web_typing

    assert from_config({}).teams_web.typing is True and teams_web_typing({}) is True
    assert teams_web_typing({"teams_web": "abîmé"}) is True and teams_web_typing({"teams_web": {"typing": None}}) is True
    assert from_config({"teams_web": {"typing": False}}).teams_web.typing is False
    path = fresh_home / "config.json"
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg["teams_web"] = {"typing": False, "realtime": False, "future_option": 1}
    path.write_text(json.dumps(cfg), encoding="utf-8")
    client, watcher, driver = make_client()
    tid = watcher.state.watchlist[0].thread_id
    # La valeur enregistrée l'emporte sur le défaut : rien n'est signalé à Teams.
    assert client.get("/api/settings").json()["settings"]["teams_web"]["typing"] is False
    assert client.post(f"/api/threads/{tid}/typing", json={"active": True}).json() == {"ok": True, "sent": False, "reason": "disabled"}
    assert getattr(driver, "typing_sent", []) == []
    # Un enregistrement sans rapport ne la change pas, ni les autres clés de la section.
    assert client.put("/api/settings", json={"ui": {"theme": "light"}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert saved["typing"] is False and saved["realtime"] is False and saved["future_option"] == 1
    # Réactivé : pris en compte sans redémarrer, gardé sur disque, le reste intact.
    assert client.put("/api/settings", json={"teams_web": {"typing": True}}).status_code == 200
    saved = json.loads(path.read_text(encoding="utf-8"))["teams_web"]
    assert saved["typing"] is True and saved["realtime"] is False and saved["future_option"] == 1
    assert client.post(f"/api/threads/{tid}/typing", json={"active": True}).json() == {"ok": True, "sent": True}
    assert client.post(f"/api/threads/{tid}/typing", json={"active": False}).json() == {"ok": True, "sent": True}
    assert driver.typing_sent == [(tid, True), (tid, False)]


def test_typing_is_only_for_known_conversations_and_capable_drivers(make_client):
    client, watcher, driver = make_client()
    assert client.post("/api/threads/19:inconnue@thread.v2/typing", json={"active": True}).json() == {
        "ok": True, "sent": False, "reason": "unknown"}
    tid = watcher.state.watchlist[0].thread_id
    driver.send_typing = lambda thread_id, active: (_ for _ in ()).throw(RuntimeError("boum"))
    assert client.post(f"/api/threads/{tid}/typing", json={"active": True}).json() == {"ok": True, "sent": False, "reason": "error"}
    driver.can_send_typing = False
    assert client.post(f"/api/threads/{tid}/typing", json={"active": True}).json()["reason"] == "unsupported"


def test_typing_is_never_sent_for_drafts_prepared_by_the_assistant_or_mcp(make_client):
    client, watcher, driver = make_client()
    tid = watcher.state.watchlist[0].thread_id
    # Réponse préparée par un assistant externe (MCP), proposition du cerveau, puis envoi.
    watcher.propose_external_reply(tid, "Réponse préparée par un agent.")
    client.post(f"/api/threads/{tid}/suggest", json={})
    client.post(f"/api/threads/{tid}/send", json={"text": "Envoyé depuis Trame."})
    assert getattr(driver, "typing_sent", []) == []
    # Un seul point d'entrée : la route de la zone de saisie. Ni l'outil MCP, ni la file
    # d'envoi, ni le cerveau n'appellent le signal ; l'op de la page n'a qu'un appelant.
    sources = {p.name: p.read_text(encoding="utf-8") for p in [*BACKEND.glob("*.py"), *(BACKEND / "drivers").glob("*.py"), *(BACKEND / "brain").glob("*.py")]}
    assert sorted(n for n, s in sources.items() if "send_typing" in s) == sorted(
        n for n in ("app.py", "watcher.py", "web_api.py", "mock.py") if "send_typing" in sources[n])
    assert "send_typing" not in sources["mcp_server.py"] and "typing_api" not in sources["mcp_server.py"]
    assert sources["app.py"].count("watcher.send_typing(") == 1 and sources["watcher.py"].count("send_typing(") == 1
    assert [n for n, s in sources.items() if '"chattyping"' in s] == ["web_bridge.py"]
    assert sources["web_bridge.py"].count('_rpc("chattyping"') == 1
