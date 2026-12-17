"""Recherche dans tout l'historique de Teams par Substrate (docs/teams-web-api.md, § 19) : ce que
le moteur garde de la réponse de la page, le thread_id de Trame de chaque résultat, la voie
suivie, et le repli sur la recherche de la page."""
from __future__ import annotations

import json

import pytest

from drivers.mock import MockTeamsDriver
from drivers.web_api import ACTIONS, WebApiDriver
from drivers.web_bridge import WebBridgeDriver, clean_substrate_shape, clean_substrate_state
import search

ME = "aaaaaaaa-0000-4000-8000-000000000001"
OTHER = "bbbbbbbb-0000-4000-8000-000000000002"
DM = f"19:{ME}_{OTHER}@unq.gbl.spaces"
GROUP = "19:grp@thread.v2"
CHANNEL = "19:channel01@thread.tacv2"
_JWT = "eyJhbGciOiJub25lIn0.eyJvaWQiOiJ4In0.SIG-SECRET"


def page_hit(**over):
    return {"conversation": "", "thread": CHANNEL, "message": "1760600000000", "root": "1760500000000", "type": "topic",
            "self": False, "sender": "Max Muster", "mine": False, "at": "16/10 07:00",
            "text": "Ask Erika about the release", "marks": [[4, 9]], **over}


# --- WebBridgeDriver : ce qui est gardé de la réponse de la page ---

def test_substrate_search_keeps_only_validated_business_fields(monkeypatch):
    d = WebBridgeDriver()
    calls = []
    answer = {"ok": True, "total": 3, "more": False, "pages": 1, "token": _JWT, "results": [
        page_hit(token=_JWT, address="max@contoso.example"),
        # Id de conversation ou de message d'une autre forme, texte vide, entrée illisible : écartés ou vidés.
        page_hit(thread="https://evil.example/x", message="1"),
        page_hit(thread=GROUP, message="abc", root="../x", type="<b>", sender=" Ana \n Martin " + "x" * 300, mine="yes",
                 at="x" * 90, text="  budget\n validé  ", marks=[[0, 6]]),
        page_hit(thread=GROUP, message="2", text="   "),
        "texte",
        # Doublon (même conversation, même message).
        page_hit(text="autre texte"),
        # Positions hors du texte, inversées ou pas entières : ignorées.
        page_hit(thread=DM, message="3", root="3", text="ok", marks=[[0, 9], [1, 1], ["0", 1], [True, 1], [0, 2], "x"]),
    ]}
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: calls.append((op, timeout, args)) or answer)
    out = d.search_messages_substrate("  erika   release ", 500)
    assert calls == [("substratesearch", 40, {"query": "erika release", "limit": 100})]
    assert out == [
        {"conversation": "", "sender": "Max Muster", "mine": False, "at": "16/10 07:00", "text": "Ask Erika about the release",
         "teams_id": CHANNEL, "message_id": "1760600000000", "root_id": "1760500000000", "kind": "topic", "marks": [[4, 9]]},
        # Le texte a été remis sur une ligne : ses positions ne valent plus, elles sont abandonnées.
        {"conversation": "", "sender": ("Ana Martin " + "x" * 300)[:200], "mine": False, "at": "x" * 40, "text": "budget validé",
         "teams_id": GROUP, "message_id": None, "root_id": None, "kind": None, "marks": []},
        {"conversation": "", "sender": "Max Muster", "mine": False, "at": "16/10 07:00", "text": "ok",
         "teams_id": DM, "message_id": "3", "root_id": None, "kind": "topic", "marks": [[0, 2]]},
    ]
    assert _JWT not in repr(out) and "contoso" not in repr(out)


def test_substrate_search_restrictions_are_checked_before_the_page_is_asked(monkeypatch):
    d = WebBridgeDriver()
    calls = []
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: calls.append(args) or {"ok": True, "results": []})
    assert d.search_messages_substrate("budget", 10, conversation=GROUP, sender=f"8:orgid:{OTHER}") == []
    assert calls == [{"query": "budget", "limit": 10, "conversation": GROUP, "sender": f"8:orgid:{OTHER}"}]
    for bad in ({"conversation": f"{GROUP} OR *"}, {"conversation": "19:x@evil.example"},
                {"sender": "8:orgid:abc) OR (x"}, {"sender": "28:bot"}):
        with pytest.raises(WebBridgeDriver.ApiError, match="invalide"):
            d.search_messages_substrate("budget", 10, **bad)
    assert len(calls) == 1


@pytest.mark.parametrize("answer, message, status", [
    ({"ok": False, "stage": "token", "status": 0, "error": "aucun jeton pour la recherche de Teams (source MSAL)"}, "aucun jeton", 0),
    ({"ok": False, "stage": "http", "status": 403, "error": "Substrate a refusé (HTTP 403)\nligne 2"}, r"HTTP 403\) ligne 2", 403),
    ({"ok": False}, "Substrate indisponible", None),
    ({"ok": "true", "results": []}, "Substrate indisponible", None),
    ({"ok": True, "results": {"0": page_hit()}}, "forme inattendue", None),
    ({"ok": True}, "forme inattendue", None),
    (None, "illisible", None),
    ("texte", "illisible", None),
])
def test_substrate_search_raises_on_anything_unexpected(monkeypatch, answer, message, status):
    d = WebBridgeDriver()
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: answer)
    with pytest.raises(WebBridgeDriver.ApiError, match=message) as err:
        d.search_messages_substrate("budget")
    assert err.value.status == status


def test_substrate_ops_are_quiet_and_fail_safe_without_the_page():
    # Un échec de Substrate ne dit rien des repères de la page : pas de recontrôle.
    assert {"substratesearch", "substrateshape"} <= WebBridgeDriver._QUIET_OPS
    assert {"chatsearch", "search"}.isdisjoint(WebBridgeDriver._QUIET_OPS) and "msalprobe" in WebBridgeDriver._QUIET_OPS
    with pytest.raises(Exception, match="pas prête"):
        WebBridgeDriver().search_messages_substrate("budget")


# --- Sonde de forme et état dans le diagnostic ---

def test_substrate_shape_keeps_names_types_and_counts_only(monkeypatch):
    d = WebBridgeDriver()
    calls = []
    answer = {
        "ok": True, "status": 200, "init": 200, "understood": True, "token": _JWT,
        "counts": {"entity_sets": 1, "results": 2, "parsed": 2, "with_message": 2, "with_root": 1, "with_sender": 2,
                   "with_time": 2, "with_marks": 1, "mine": 0, "total": 22770, "more": True, "secret": _JWT, "parsed_ids": ["1"]},
        "shape": {
            "ApiVersion": "str(2)",
            "EntitySets": {"array": 1, "first": {"EntityType": "str(7)", "ResultSets": {"array": 1, "first": {
                "Total": "number", "MoreResultsAvailable": "boolean",
                "Results": {"array": 2, "first": {
                    "HitHighlightedSummary": "str(36;marks)",
                    "Source": {"ClientThreadId": "str(25;conv)", "InternetMessageId": "str(13;digits)",
                               "DateTimeSent": "str(20;date)", "Preview": "Ask Erika about the release",
                               "Leak": _JWT, "Extensions": None, "<id>": {"a": "number"}, "<clé>": "str(1)",
                               "bad key!": "number", "Deep": "object(4)", "List": "array(3)", "N": 12, "B": True},
                }},
            }}}},
        },
    }
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: calls.append((op, args)) or answer)
    out = d.substrate_shape("  erika  release ")
    assert calls == [("substrateshape", {"query": "erika release"})]
    assert out["counts"] == {"entity_sets": 1, "results": 2, "parsed": 2, "with_message": 2, "with_root": 1, "with_sender": 2,
                             "with_time": 2, "with_marks": 1, "mine": 0, "total": 22770, "more": True}
    assert (out["ok"], out["status"], out["init"], out["understood"]) == (True, 200, 200, True)
    source = out["shape"]["EntitySets"]["first"]["ResultSets"]["first"]["Results"]["first"]["Source"]
    assert source == {"ClientThreadId": "str(25;conv)", "InternetMessageId": "str(13;digits)", "DateTimeSent": "str(20;date)",
                      "Preview": None, "Leak": None, "Extensions": None, "<id>": {"a": "number"}, "<clé>": "str(1)",
                      "Deep": "object(4)", "List": "array(3)", "N": 12, "B": None}
    text = json.dumps(out, ensure_ascii=False)
    assert _JWT not in text and "Erika" not in text and set(out) == {"ok", "status", "init", "counts", "understood", "shape"}


def test_substrate_shape_failures_and_short_queries(monkeypatch):
    d = WebBridgeDriver()
    calls = []
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: calls.append(op) or {
        "ok": False, "stage": "http", "status": 403, "init": 404, "error": "Substrate a refusé (HTTP 403)", "shape": {"secret": _JWT}})
    assert d.substrate_shape("erika") == {"ok": False, "status": 403, "init": 404, "stage": "http", "error": "Substrate a refusé (HTTP 403)"}
    assert d.substrate_shape(" e ")["stage"] == "query" and calls == ["substrateshape"]
    assert clean_substrate_shape("texte") == {"ok": False, "error": "réponse illisible de la page"}
    assert clean_substrate_shape({"ok": False, "stage": _JWT, "status": "403"}) == {"ok": False, "status": 0, "init": 0, "stage": "", "error": ""}
    # Une forme démesurée est coupée, jamais renvoyée telle quelle.
    deep: dict = {}
    node = deep
    for _ in range(60):
        node["a"] = {}
        node = node["a"]
    assert json.dumps(clean_substrate_shape({"ok": True, "shape": deep})["shape"]).count("{") <= 32


def test_diagnose_cleans_the_substrate_state_of_the_page(monkeypatch):
    d = WebBridgeDriver()
    state = {"last": {"ok": False, "stage": "http", "status": 429, "pages": 0, "results": 0, "at": 1795777000000, "error": _JWT},
             "throttled_s": 30, "searches": 4, "throttled": 1, "refused": 0, "token": _JWT}
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: {"rail": True, "substrate": state})
    out = d.diagnose()["diagnose"]
    assert out["substrate"] == {"throttled_s": 30, "searches": 4, "throttled": 1, "refused": 0,
                                "last": {"ok": False, "stage": "http", "status": 429, "pages": 0, "results": 0, "at": 1795777000000}}
    assert _JWT not in repr(out)
    assert clean_substrate_state({"last": None, "throttled_s": -4}) == {"throttled_s": 0, "searches": 0, "throttled": 0, "refused": 0, "last": None}
    assert clean_substrate_state({"last": {"stage": _JWT}})["last"]["stage"] == ""
    assert clean_substrate_state("x") is None
    # Un pont plus ancien, sans `substrate` : rien n'est ajouté.
    monkeypatch.setattr(d, "_rpc", lambda op, timeout=None, **args: {"rail": True})
    assert d.diagnose()["diagnose"] == {"rail": True}


# --- WebApiDriver : thread_id de Trame, nom de la conversation, voie suivie ---

def engine_hit(teams_id, **over):
    return {"conversation": "", "sender": "Ana Martin", "mine": False, "at": "14:02", "text": "La PR #214 est prête",
            "teams_id": teams_id, "message_id": "1760600000000", "root_id": None, "kind": None, "marks": [], **over}


class FakePage:
    def __init__(self, hits=None, fail=None):
        self.hits = hits if hits is not None else []
        self.fail = fail
        self.page: list[str] = []
        self.asked: list[tuple] = []

    def search_messages_substrate(self, query, limit=25):
        self.asked.append((query, limit))
        if self.fail:
            raise WebBridgeDriver.ApiError(self.fail, status=403)
        return [dict(h) for h in self.hits]

    def search_messages(self, query, limit=25):
        self.page.append(query)
        return []


def test_history_results_carry_the_trame_thread_id_and_the_name_of_their_conversation():
    unknown_dm = f"19:{ME}_cccccccc-0000-4000-8000-000000000003@unq.gbl.spaces"
    page = FakePage([
        engine_hit(GROUP), engine_hit(DM), engine_hit("48:notes", mine=True), engine_hit(CHANNEL, root_id="1760500000000"),
        engine_hit("19:known-channel@thread.tacv2"), engine_hit("19:noname@thread.v2"), engine_hit("19:linked@thread.v2"),
        engine_hit(unknown_dm, sender="Zoé Élan"), engine_hit(unknown_dm, mine=True, sender="Moi", message_id="2"),
        engine_hit("19:elsewhere@thread.v2"),
    ])
    d = WebApiDriver(page)
    st = d._chat
    st.mapped = {"name:Ana Martin": DM, "self-notes": "48:notes", "rail-id-7": "19:linked@thread.v2"}
    st.rows = {GROUP: {"id": GROUP, "kind": "group", "name": "Projet  X", "topic": "Projet X"},
               DM: {"id": DM, "kind": "dm", "name": "Ana Martin"},
               "19:known-channel@thread.tacv2": {"id": "19:known-channel@thread.tacv2", "kind": "channel", "name": "Général"},
               "19:noname@thread.v2": {"id": "19:noname@thread.v2", "kind": "group", "name": "", "topic": ""}}
    st.group_names = {"19:noname@thread.v2": "Ana, Marc +2"}
    got = d.search_history("pr", 30)
    assert page.asked == [("pr", 30)] and page.page == []
    assert [(h["thread_id"], h["conversation"]) for h in got] == [
        (f"title-{GROUP}", "Projet X"),
        ("name:Ana Martin", "Ana Martin"),
        ("self-notes", ""),
        # Un canal que Trame ne connaît pas : rendu quand même, sous un nom générique.
        (f"title-{CHANNEL}", "Canal Teams"),
        ("19:known-channel@thread.tacv2", "Général"),
        ("19:noname@thread.v2", "Ana, Marc +2"),
        ("rail-id-7", "Conversation de groupe"),
        # Tête-à-tête inconnu : l'autre personne est l'auteur, sauf pour mes propres messages.
        ("name:Zoé Élan", "Zoé Élan"),
        (None, ""),
        ("title-19:elsewhere@thread.v2", "Conversation de groupe"),
    ]
    assert all("teams_id" not in h for h in got)
    assert got[3]["root_id"] == "1760500000000" and got[0]["message_id"] == "1760600000000"


def test_history_route_is_reported_like_the_others():
    assert "search_history" in ACTIONS and "search_history" in WebApiDriver.API_ACTIONS
    d = WebApiDriver(FakePage([engine_hit(GROUP)]))
    assert d.can_search_history is True and d.search_history_proven is False
    untried = d.routes()["search_history"]
    assert untried["via"] == "api" and untried["tried"] is False
    d.search_history("pr")
    done = d.routes()["search_history"]
    assert (done["via"], done["reason"], done["tried"]) == ("api", None, True) and d.search_history_proven is True
    # La recherche dans les fils récents garde sa propre ligne.
    assert d.routes()["search_messages"]["tried"] is False

    failing = WebApiDriver(FakePage(fail="Substrate a refusé (HTTP 403)"))
    with pytest.raises(WebBridgeDriver.ApiError):
        failing.search_history("pr")
    route = failing.routes()["search_history"]
    assert route["via"] == "page" and "repli sur la page" in route["reason"] and "HTTP 403" in route["reason"]
    assert failing.search_history_proven is False

    # Vide alors que Substrate n'a encore rien rendu : dit, et à confirmer par la page.
    empty = WebApiDriver(FakePage([]))
    assert empty.search_history("pr") == [] and empty.search_history_proven is False
    assert "la page confirme" in empty.routes()["search_history"]["reason"]
    # Un pilote de page sans Substrate : la capacité est absente, la page reste la seule voie.
    assert WebApiDriver(object()).can_search_history is False
    # L'état « prouvé » reste sur ce pilote, jamais écrit sur celui de la page.
    assert not hasattr(d.inner, "_history_proven")


# --- Moteur : Substrate d'abord, la page en repli ---

class History(MockTeamsDriver):
    """Un pilote avec la recherche Substrate (tout l'historique) en plus de celle de la page."""

    can_search_history = True

    def __init__(self, *a, hits=None, fail=None, sharing=False, proven=True, page_fail=None, **kw):
        super().__init__(*a, **kw)
        self.hits = hits if hits is not None else []
        self.fail = fail
        self.sharing = sharing
        self.search_history_proven = proven
        self.page_fail = page_fail
        self.history_calls: list[str] = []
        self.page_calls: list[str] = []

    def search_history(self, query, limit=25):
        self.history_calls.append(query)
        if self.fail:
            raise RuntimeError(self.fail)
        return [dict(h) for h in self.hits]

    def search_messages(self, query, limit=25):
        self.page_calls.append(query)
        if self.page_fail:
            raise RuntimeError(self.page_fail)
        return [{"conversation": "", "sender": "Marc", "mine": False, "at": "12/03/2026", "text": "vieux budget 2025"}]

    def is_screen_sharing(self):
        return self.sharing


def found(thread_id=None, conversation="Canal Teams", **over):
    return {"conversation": conversation, "thread_id": thread_id, "sender": "Ana", "mine": False, "at": "12/03 10:00",
            "text": "Les budgets sont validés", "message_id": "1760600000000", "root_id": None, "kind": None, "marks": [[4, 11]], **over}


def test_history_search_uses_substrate_first_and_never_opens_teams_search(make_client):
    driver = History(interval=9999)
    client, watcher, _ = make_client(driver=driver)
    target = watcher.state.watchlist[0]
    driver.hits = [found(target.thread_id, "nom du service"), found(None), found("title-19:inconnue@thread.v2", "Conversation de groupe")]
    res = client.post("/api/search/teams", json={"q": "budget", "deep": True}).json()
    assert res["scope"] == "teams" and driver.history_calls == ["budget"] and driver.page_calls == []
    known, channel, unknown = res["results"]
    # La conversation vient de l'id rendu par Substrate ; son nom est celui que Trame affiche.
    assert (known["thread_id"], known["conversation"]) == (target.thread_id, target.display_name)
    # Conversation que Trame ne suit pas : montrée sans lien, comme la recherche de la page.
    assert (channel["thread_id"], channel["conversation"]) == (None, "Canal Teams")
    assert (unknown["thread_id"], unknown["conversation"]) == (None, "Conversation de groupe")
    # L'id du message sort avec le résultat : la conversation s'ouvre sur lui (§ 23). Rien d'autre de Substrate.
    assert set(known) == {"thread_id", "conversation", "sender", "at", "mine", "text", "excerpt", "match", "links", "cards", "message_id"}
    assert known["message_id"] == "1760600000000"
    assert any("Teams (Substrate)" in l.text for l in watcher.state.logs)


def test_history_search_runs_during_a_screen_share(make_client):
    driver = History(interval=9999, hits=[found()], sharing=True)
    client, _w, _ = make_client(driver=driver)
    res = client.post("/api/search/teams", json={"q": "budget", "deep": True})
    assert res.status_code == 200 and len(res.json()["results"]) == 1 and driver.page_calls == []


def test_substrate_failure_falls_back_to_the_page_search_exactly_as_before(make_client):
    driver = History(interval=9999, fail="Substrate a refusé (HTTP 403)")
    client, watcher, _ = make_client(driver=driver)
    res = client.post("/api/search/teams", json={"q": "budget", "deep": True}).json()
    assert res["scope"] == "teams" and driver.page_calls == ["budget"]
    assert res["results"][0]["text"] == "vieux budget 2025"
    assert any("Substrate impossible" in l.text and "HTTP 403" in l.text for l in watcher.state.logs)
    # Pendant un partage d'écran, le repli sur la page est refusé comme avant.
    sharing = History(interval=9999, fail="aucun jeton", sharing=True)
    client, _w, _ = make_client(driver=sharing)
    r = client.post("/api/search/teams", json={"q": "budget", "deep": True})
    assert r.status_code == 409 and "Partage d'écran" in r.json()["error"] and sharing.page_calls == []
    # Et une page qui échoue à son tour le dit.
    broken = History(interval=9999, fail="aucun jeton", page_fail="page de résultats de Teams non affichée")
    client, _w, _ = make_client(driver=broken)
    r = client.post("/api/search/teams", json={"q": "budget", "deep": True})
    assert r.status_code == 502 and "page de résultats" in r.json()["error"]


def test_an_empty_answer_is_confirmed_by_the_page_until_substrate_has_proven_itself(make_client):
    # Substrate n'a encore rien rendu depuis le démarrage : « aucun résultat » ne prouve rien.
    driver = History(interval=9999, proven=False)
    client, _w, _ = make_client(driver=driver)
    res = client.post("/api/search/teams", json={"q": "budget", "deep": True}).json()
    assert driver.history_calls == ["budget"] and driver.page_calls == ["budget"]
    assert [h["text"] for h in res["results"]] == ["vieux budget 2025"]
    # La page ne peut pas confirmer (partage d'écran, ou panne) : la réponse vide, sans erreur.
    for kw in ({"sharing": True}, {"page_fail": "champ de recherche de Teams introuvable"}):
        driver = History(interval=9999, proven=False, **kw)
        client, _w, _ = make_client(driver=driver)
        r = client.post("/api/search/teams", json={"q": "budget", "deep": True})
        assert r.status_code == 200 and r.json() == {"ok": True, "results": [], "scope": "teams"}
    # Substrate a déjà rendu des résultats : sa réponse vide fait foi, la page n'est pas touchée.
    driver = History(interval=9999, proven=True)
    client, _w, _ = make_client(driver=driver)
    assert client.post("/api/search/teams", json={"q": "budget", "deep": True}).json()["results"] == []
    assert driver.page_calls == []


def test_recent_step_still_runs_first_and_substrate_takes_over_when_it_fails(make_client):
    class Both(History):
        can_search_recent = True

        def __init__(self, *a, recent_fail=None, **kw):
            super().__init__(*a, **kw)
            self.recent_fail = recent_fail
            self.recent_calls: list[str] = []

        def search_recent(self, query, limit=25):
            self.recent_calls.append(query)
            if self.recent_fail:
                raise RuntimeError(self.recent_fail)
            return [{"conversation": "x", "thread_id": None, "sender": "Ana", "mine": False, "at": "10:00", "text": "budget récent"}]

    driver = Both(interval=9999, hits=[found()])
    client, _w, _ = make_client(driver=driver)
    first = client.post("/api/search/teams", json={"q": "budget"}).json()
    assert first["scope"] == "recent" and driver.history_calls == [] and driver.page_calls == []
    deep = client.post("/api/search/teams", json={"q": "budget", "deep": True}).json()
    assert deep["scope"] == "teams" and driver.recent_calls == ["budget"] and driver.history_calls == ["budget"]
    # Service de chat indisponible : Substrate avant la page.
    driver = Both(interval=9999, hits=[found()], recent_fail="service de chat indisponible")
    client, _w, _ = make_client(driver=driver)
    res = client.post("/api/search/teams", json={"q": "budget"}).json()
    assert res["scope"] == "teams" and driver.history_calls == ["budget"] and driver.page_calls == []


def test_words_highlighted_by_teams_mark_the_excerpt_when_the_query_is_not_in_the_text():
    # Teams trouve aussi les formes d'un mot : « budgets » pour « budgétaire ».
    h = search.hit(None, "x", "Ana", "10:00", False, "Les budgets sont validés", "budgétaire", marks=[[4, 11]])
    assert h["match"] == [4, 11] and h["excerpt"][4:11] == "budgets"
    # Les mots de la requête présents dans le texte gardent la priorité.
    h = search.hit(None, "x", "Ana", "10:00", False, "Les budgets sont validés", "validés", marks=[[4, 11]])
    assert h["excerpt"][h["match"][0]:h["match"][1]] == "validés"
    # Positions invalides, ou texte qui n'est pas sur une ligne : ignorées.
    for text, marks in (("Les budgets", [[4, 99]]), ("Les budgets", [[5, 5]]), ("Les budgets", ["x"]), ("Les budgets", [[True, 3]]),
                        ("Les  budgets", [[4, 11]]), ("Les budgets", None), ("Les budgets", [])):
        assert search.hit(None, "x", "Ana", "10:00", False, text, "compilation", marks=marks)["match"] is None


def test_history_through_the_teams_web_driver_end_to_end(make_client):
    inner = MockTeamsDriver(interval=999)
    inner.search_messages_substrate = lambda query, limit=25: [engine_hit(CHANNEL, text="Les budgets sont validés", marks=[[4, 11]])]
    inner.search_messages = lambda query, limit=25: (_ for _ in ()).throw(AssertionError("la page ne doit pas être touchée"))
    inner.diagnose = lambda thread_id=None: {"driver": "web_bridge", "diagnose": {}}
    client, _watcher, _driver = make_client(driver=WebApiDriver(inner))
    res = client.post("/api/search/teams", json={"q": "budgétaire", "deep": True}).json()
    assert res["scope"] == "teams"
    [hit] = res["results"]
    assert (hit["thread_id"], hit["conversation"], hit["sender"], hit["match"]) == (None, "Canal Teams", "Ana Martin", [4, 11])
    route = client.get("/api/teams-web").json()["api"]["routes"]["search_history"]
    assert (route["via"], route["tried"]) == ("api", True)


# --- Diagnostic : la sonde par l'outil MCP et par l'API locale ---

def test_substrate_probe_endpoint_needs_the_teams_page_and_a_real_query(make_client):
    client, _w, _d = make_client()
    assert client.get("/api/teams-web/substrate", params={"q": "budget"}).status_code == 409  # pilote sans page Teams
    bridge = WebBridgeDriver()
    bridge.substrate_shape = lambda q: {"ok": True, "asked": q}
    client, _w, _d = make_client(driver=bridge)
    assert client.get("/api/teams-web/substrate", params={"q": " a "}).status_code == 400
    assert client.get("/api/teams-web/substrate", params={"q": "budget"}).json() == {"ok": True, "substrate": {"ok": True, "asked": "budget"}}
