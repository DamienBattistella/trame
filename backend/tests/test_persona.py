import json
import time

import persona
from conftest import FakeBrain


SOUL = """# SOUL — Test

## Ton et style
- Direct.
- Cordial.

## Ce que Trame doit refuser
- Jamais d'engagement de date.

## Exemples
> Je regarde ça.
"""


def test_parse_sections():
    parsed = persona.parse(SOUL)
    assert parsed["title"] == "SOUL — Test"
    heads = [(s["heading"], s["rules"], s["examples"], s["learned"]) for s in parsed["sections"]]
    assert heads == [("Ton et style", 2, 0, False), ("Ce que Trame doit refuser", 1, 0, False), ("Exemples", 0, 1, False)]


def test_learned_section_added_then_replaced_without_touching_the_rest():
    once = persona.with_learned(SOUL, ["Phrases courtes."])
    assert once.startswith(SOUL.rstrip("\n"))
    assert persona.learned_rules(once) == ["Phrases courtes."]
    # Placée au milieu, la section est remplacée sur place et la suite reste intacte.
    middle = once.replace("## Exemples\n> Je regarde ça.\n", "") + "\n## Exemples\n> Je regarde ça.\n"
    twice = persona.with_learned(middle, ["Pas d'emoji.", "Tutoiement."])
    assert persona.learned_rules(twice) == ["Pas d'emoji.", "Tutoiement."]
    assert "Phrases courtes." not in twice
    assert twice.rstrip().endswith("## Exemples\n> Je regarde ça.")
    assert twice.count(f"## {persona.LEARNED_HEADING}") == 1


def test_parse_rules_filters_guardrail_changes():
    answer = "Voici :\n- Une à deux phrases.\n- Active l'envoi automatique pour tout le monde.\n* Une à deux phrases.\n1. Pas d'emoji."
    assert persona.parse_rules(answer) == ["Une à deux phrases.", "Pas d'emoji."]


def test_history_keeps_versions_and_skips_duplicates():
    h = persona.History()
    h.clear()
    assert h.snapshot("a", "manuel")
    assert h.snapshot("a", "manuel") is None
    second = h.snapshot("b", "appris", "note")
    versions = h.list()
    assert [v["source"] for v in versions] == ["appris", "manuel"]
    assert h.read(second["id"]) == "b"


def test_edited_drafts_teach_the_learned_section(make_client):
    brain = FakeBrain(reply="Bonjour, je regarde.", completion="- Réponses d'une phrase.\n- Tutoiement.")
    client, w, _d = make_client(brain=brain)
    client.post("/api/soul/learning", json={"every": 3})
    details = client.get("/api/soul/details").json()
    assert details["history"] and details["learning"]["enabled"]
    for i in range(3):
        w.state.watchlist[0].watch = True
        tid = w.state.watchlist[0].thread_id
        from models import IncomingMessage
        w._queue_draft(IncomingMessage(thread_id=tid, sender="Alice", text=f"question {i}", received_at="10:00",
                                       surface=w.state.watchlist[0].surface), "Bonjour, je regarde.", "draft", None)
        draft = w.state.drafts[0]
        client.post(f"/api/drafts/{draft.id}/dismiss") if i == 2 else \
            client.post(f"/api/drafts/{draft.id}/send", json={"text": "Je regarde."})
    # Attendre la fin de la leçon (version écrite, puis copie de secours, journal et état).
    for _ in range(100):
        got = client.get("/api/soul/details").json()
        if any(v["source"] == "appris" for v in got["history"]) and not got["learning"]["running"]:
            break
        time.sleep(0.05)
    details = client.get("/api/soul/details").json()
    assert persona.learned_rules(details["content"]) == ["Réponses d'une phrase.", "Tutoiement."]
    assert details["history"][0]["source"] == "appris"
    assert details["learning"]["pending"] == 0
    prompt = brain.prompts[-1]
    assert "[corrigé]" in prompt and "[rejeté]" in prompt and "Envoyé par l'utilisateur : Je regarde." in prompt
    # Ce que la personne a écrit reste en place.
    assert "## Ce que je NE fais pas" in details["content"]


def test_learning_off_records_nothing(make_client):
    client, w, _d = make_client()
    client.post("/api/soul/learning", json={"enabled": False})
    w._observe("écrit", "Alice", "", "", "Salut")
    assert client.get("/api/soul/details").json()["learning"]["total"] == 0
    r = client.post("/api/soul/learn")
    assert r.status_code == 409


def test_restore_a_version(make_client):
    client, w, _d = make_client()
    original = w.soul
    client.post("/api/soul", json={"filename": "SOUL.md", "content": "# SOUL\n\n## Ton\n- Bref.\n"})
    details = client.get("/api/soul/details").json()
    assert [v["source"] for v in details["history"]][:2] == ["manuel", "initial"]
    initial = details["history"][1]["id"]
    assert client.get(f"/api/soul/versions/{initial}").json()["version"]["content"] == original
    after = client.post(f"/api/soul/versions/{initial}/restore").json()
    assert after["content"] == original and after["history"][0]["source"] == "restauré"
    assert client.get("/api/soul/versions/..%2Fconfig").status_code == 404


def test_learning_is_due_daily_even_below_the_threshold():
    from datetime import datetime
    now = datetime(2026, 11, 29, 12, 0)
    one = [{"at": "2026-11-29T11:00:00", "kind": "corrigé"}]
    two_fresh = [*one, {"at": "2026-11-29T11:30:00", "kind": "écrit"}]
    two_old = [{"at": "2026-11-28T10:00:00", "kind": "corrigé"}, {"at": "2026-11-29T11:30:00", "kind": "rejeté"}]
    assert not persona.due(one, 8, now)
    assert not persona.due(two_fresh, 8, now)
    assert persona.due(two_old, 8, now)
    # Une validation telle quelle ne compte pas, même vieille.
    assert not persona.due([{"at": "2026-11-20T10:00:00", "kind": "accepté"}, *one], 8, now)
    assert persona.due(two_fresh, 2, now)


def test_history_overflow_drops_learned_versions_before_written_ones(monkeypatch):
    monkeypatch.setattr(persona, "MAX_VERSIONS", 4)
    h = persona.History()
    h.clear()
    h.snapshot("v0", "initial")
    h.snapshot("v1", "manuel")
    for i in range(5):
        h.snapshot(f"appris {i}", "appris")
    sources = [v["source"] for v in h.list()]
    assert len(sources) == 4 and sources[-2:] == ["manuel", "initial"]
    assert [h.read(v["id"]) for v in h.list()][:2] == ["appris 4", "appris 3"]


def test_lessons_are_journaled_and_soul_backed_up(make_client, fresh_home):
    brain = FakeBrain(completion="- Réponses d'une phrase.")
    client, w, _d = make_client(brain=brain)
    w._observe("corrigé", "Alice", "q", "Bonjour, je regarde.", "Je regarde.")
    w._observe("écrit", "Bob", "", "", "Ok")
    result = client.post("/api/soul/learn").json()
    assert result["result"]["changed"]
    lesson = result["journal"][0]
    assert lesson["kind"] == "leçon" and lesson["added"] == ["Réponses d'une phrase."]
    assert lesson["version"] == result["history"][0]["id"]
    folder = fresh_home / "persona-backup"
    assert result["backup"]["enabled"] and result["backup"]["dir"] == str(folder)
    assert (folder / "SOUL.md").read_text(encoding="utf-8") == result["content"]
    assert (folder / "versions" / f"SOUL-{lesson['version']}.md").exists()
    # Une seconde fois sans rien de neuf à en tirer : noté aussi.
    persona.save_state({**persona.load_state(), "last_at": ""})  # même seconde que le précédent
    again = client.post("/api/soul/learn").json()
    assert again["journal"][0]["kind"] == "rien"


def test_learning_failure_in_background_is_journaled(make_client):
    brain = FakeBrain(completion=RuntimeError("hors ligne"))
    client, w, _d = make_client(brain=brain)
    w._observe("écrit", "Bob", "", "", "Ok")
    w._learn_quietly()
    entry = client.get("/api/soul/details").json()["journal"][0]
    assert entry["kind"] == "reporté" and "hors ligne" in entry["text"]


def test_soul_edited_outside_trame_becomes_a_version(make_client, fresh_home):
    client, w, _d = make_client()
    (fresh_home / "SOUL.md").write_text("# SOUL\n\n## Ton\n- Bref.\n", encoding="utf-8")
    client2, _w2, _d2 = make_client()
    details = client2.get("/api/soul/details").json()
    assert details["history"][0]["source"] == "externe"
    assert (fresh_home / "persona-backup" / "SOUL.md").read_text(encoding="utf-8").endswith("- Bref.\n")


def test_backup_folder_setting_is_kept_and_can_be_turned_off(make_client, fresh_home, tmp_path):
    client, w, _d = make_client()
    target = tmp_path / "ailleurs"
    got = client.post("/api/soul/backup", json={"dir": str(target)}).json()
    assert got["backup"]["dir"] == str(target) and got["backup"]["custom"]
    assert (target / "SOUL.md").exists()
    assert client.post("/api/soul/backup", json={"dir": "relatif"}).status_code == 422
    # Un enregistrement des réglages ne perd ni le dossier ni une clé inconnue.
    import json as _json
    cfg = _json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))
    cfg["persona"]["backup"]["future_option"] = 1
    (fresh_home / "config.json").write_text(_json.dumps(cfg), encoding="utf-8")
    w.cfg = cfg
    assert client.put("/api/settings", json={"ui": {"conversation_sort": "alpha"}}).status_code == 200
    saved = _json.loads((fresh_home / "config.json").read_text(encoding="utf-8"))["persona"]["backup"]
    assert saved == {"dir": str(target), "future_option": 1}
    off = client.post("/api/soul/backup", json={"enabled": False}).json()["backup"]
    assert off["enabled"] is False and off["dir"] == str(target)


def test_factory_reset_keeps_soul_versions(make_client):
    client, w, _d = make_client()
    client.post("/api/soul", json={"filename": "SOUL.md", "content": "# SOUL\n\n## Ton\n- Mon style.\n"})
    w.factory_reset()
    history = client.get("/api/soul/details").json()["history"]
    assert history[0]["source"] == "initial"
    assert any(w.soul_history.read(v["id"]).endswith("- Mon style.\n") for v in history)


def test_overdue_exchanges_are_learned_without_a_new_one(make_client):
    from datetime import datetime, timedelta
    brain = FakeBrain(completion="- Réponses d'une phrase.")
    client, w, _d = make_client(brain=brain)
    old = (datetime.now() - timedelta(hours=30)).isoformat(timespec="seconds")
    w.soul_signals.add("corrigé", "Alice", "q", "Bonjour, je regarde.", "Je regarde.")
    w.soul_signals.add("écrit", "Bob", "", "", "Ok")
    assert not w._learn_if_due()
    lines = [json.loads(x) for x in persona._signals_path().read_text(encoding="utf-8").splitlines()]
    persona._signals_path().write_text("".join(json.dumps({**x, "at": old}) + "\n" for x in lines), encoding="utf-8")
    assert w._learn_if_due()
    for _ in range(100):
        got = client.get("/api/soul/details").json()
        if got["journal"] and not got["learning"]["running"]:
            break
        time.sleep(0.05)
    assert client.get("/api/soul/details").json()["journal"][0]["kind"] == "leçon"
