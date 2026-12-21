"""Meeting report dialog: a skill applied to a .vtt in several turns. Every skill and
transcript here is made up for the tests."""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

import reflection
import reports
import transcripts as t
from brain.base import Brain
from conftest import FakeBrain

SKILL = """---
name: meeting-report
description: "Compte-rendu fictif pour les tests. À utiliser pour un compte-rendu de réunion."
---

Écris un compte-rendu, puis demande si l'utilisateur veut des issues de suivi.
"""

VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Alice Martin>On livre vendredi.\n\n" \
      "00:00:05.000 --> 00:00:08.000\n<v Thomas Petit>Je prépare la recette.\n"


@pytest.fixture(autouse=True)
def transcripts_dir(tmp_path, monkeypatch):
    folder = tmp_path / "Transcriptions"
    monkeypatch.setattr(t, "default_dir", lambda: folder)
    import os
    monkeypatch.setattr(os, "startfile", lambda _p: None, raising=False)
    return folder


class Scripted(Brain):
    label = "Test"
    model = "scripté"

    def __init__(self, answers):
        self.answers = list(answers)
        self.prompts: list[str] = []
        self.gate: threading.Event | None = None

    def draft(self, *a, **k):
        raise NotImplementedError

    def complete(self, prompt, timeout=None):
        self.prompts.append(prompt)
        if self.gate is not None:
            while not self.gate.wait(0.01):
                reflection.check_cancelled()
        return self.answers.pop(0) if self.answers else "Rien."


def wait_for(client, rid, statuses=("waiting", "done", "error", "cancelled"), timeout=5.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        r = client.get(f"/api/reports/{rid}").json()["report"]
        if r["status"] in statuses:
            return r
        time.sleep(0.02)
    raise AssertionError(f"statut {r['status']}")


def setup(make_client, fresh_home, transcripts_dir, brain, skill=True, vtt=True, github_auth=None):
    if skill:
        d = fresh_home / "skills" / "meeting-report"
        d.mkdir(parents=True, exist_ok=True)
        (d / "SKILL.md").write_text(SKILL, encoding="utf-8")
        (d / "reference").mkdir(exist_ok=True)
        (d / "reference" / "modele.md").write_text("# Modèle fictif", encoding="utf-8")
    if vtt:
        transcripts_dir.mkdir(parents=True, exist_ok=True)
        (transcripts_dir / "2026-11-24 Point interop HL7.vtt").write_text(VTT, encoding="utf-8")
    client, watcher, driver = make_client(brain=brain, github_auth=github_auth)
    return client, watcher, driver


START = {"thread_id": "19:meeting_demo1@thread.v2", "mid": "1", "title": "Point interop HL7", "date": "2026-11-24"}


def test_one_click_opens_a_reviewable_pr_in_the_displayed_repo(
        make_client, fresh_home, transcripts_dir, tmp_path, monkeypatch):
    from github import publish
    from test_github_publish import FakeGh, STATUS_OK, WRITE_ON

    markdown = "# CR\n\n## Point d'attention\n\nLa date de livraison reste à confirmer."
    brain = Scripted([f"<compte-rendu>\n{markdown}\n</compte-rendu>"])
    brain.gate = threading.Event()
    auth = SimpleNamespace(status=lambda: STATUS_OK, cancel=lambda: None)
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain, github_auth=auth)
    watcher.auto_reporter.home = lambda: tmp_path
    monkeypatch.setattr("autoreport.POLL", 0.02)
    github = FakeGh()
    calls = []

    def run(cmd, timeout, stdin):
        calls.append(cmd)
        return github.run(cmd, timeout, stdin)

    watcher.github_writer = publish.GithubWriter(run=run)
    mid = t.meeting_id(START["thread_id"], START["mid"])
    write = {**WRITE_ON, "repos_allowlist": ["acme/portail", "acme/interop"], "default_repo": "acme/portail",
             "repo_map": {publish.series_key(START["thread_id"]): "acme/interop"}}
    watcher.cfg["context"]["github"]["write"] = write
    meeting = {"meeting_id": mid, "title": START["title"], "date": START["date"]}

    def target():
        res = client.post("/api/reports/targets", json={"meetings": [meeting]})
        assert res.status_code == 200 and not res.json()["blocked"]
        return res.json()["targets"][mid]

    shown = target()["repo"]
    assert shown == "acme/interop" and not github.created_prs
    assert client.post("/api/reports/launch", json={**meeting, "repo": "acme/autre"}).status_code == 403
    assert client.post("/api/reports/launch", json={**meeting, "repo": shown}).status_code == 202
    assert target()["job"]["status"] == "running"
    assert client.post("/api/reports/launch", json={**meeting, "repo": shown}).status_code == 202
    write["repo_map"] = {}
    brain.gate.set()
    deadline = time.monotonic() + 5
    while (job := target()["job"])["status"] == "running" and time.monotonic() < deadline:
        time.sleep(0.02)

    assert job["status"] == "published" and job["repo"] == shown, job
    assert github.created_prs[0]["draft"] is False
    assert "sans relecture humaine" in github.created_prs[0]["body"]
    assert any("repos/acme/interop/pulls" in call for call in calls)
    assert client.post("/api/reports/launch", json={**meeting, "repo": shown}).status_code == 202
    assert target()["job"]["status"] == "published"
    assert len(github.created_prs) == len(brain.prompts) == 1
    assert reports.AUTONOMOUS_RULE in brain.prompts[0]
    detail = client.get(f"/api/reports/{job['reportId']}").json()["report"]
    assert detail["report"] == markdown and detail["published"]["repo"] == shown


def test_multi_turn_question_answer_then_report(make_client, fresh_home, transcripts_dir):
    brain = Scripted([
        "[[skill:meeting-report/reference/modele.md]]",
        "Voici.\n<compte-rendu>\n# CR\n- Livraison vendredi\n</compte-rendu>\n"
        "<question>Des issues de suivi ?<options>Oui | Non</options></question>",
        "<compte-rendu>\n# CR\n- Livraison vendredi\n\n## Issues proposées\n- Recette\n</compte-rendu>",
        "C'est noté, le compte-rendu ne change pas.",
    ])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    rid = r["report"]["id"]
    r = wait_for(client, rid)
    assert r["status"] == "waiting"
    turn = r["turns"][-1]
    assert turn["question"] == "Des issues de suivi ?" and turn["options"] == ["Oui", "Non"]
    assert turn["text"] == "Voici." and r["report"].startswith("# CR")
    # The prompt shown is the prompt sent (the one after the reference file was read).
    assert turn["prompt"] == brain.prompts[1]
    assert "Écris un compte-rendu" in turn["prompt"] and "<v Alice Martin>On livre vendredi." in turn["prompt"]
    assert "# Modèle fictif" in turn["prompt"] and "# Modèle fictif" not in brain.prompts[0]
    assert r["references"] == ["reference/modele.md"]
    run = next(x for x in watcher.reflections.snapshot() if x["id"] == turn["runId"])
    assert run["action"] == "report" and "meeting-report" in run["skills"]
    assert client.post(f"/api/reports/{rid}/answer", json={"text": "  "}).status_code == 422
    r = client.post(f"/api/reports/{rid}/answer", json={"text": "Oui"}).json()["report"]
    r = wait_for(client, rid, ("done", "error"))
    assert r["status"] == "done" and "Issues proposées" in r["report"]
    assert "[Utilisateur] Oui" in brain.prompts[2] and "<question>Des issues de suivi ?" in brain.prompts[2]
    assert r["turns"][-1]["prompt"] == brain.prompts[2]
    assert [x["role"] for x in r["turns"]] == ["assistant", "user", "assistant"]
    # Done is not the end: the workshop stays a conversation (a message without report keeps it).
    assert client.post(f"/api/reports/{rid}/answer", json={"text": "encore"}).status_code == 200
    r = wait_for(client, rid, ("done", "error"))
    assert r["status"] == "done" and "Issues proposées" in r["report"] and r["turns"][-1]["text"].startswith("C'est noté")
    # Saved next to the .vtt, never overwriting.
    r = client.post(f"/api/reports/{rid}/save").json()["report"]
    assert r["savedPath"].endswith("2026-11-24 Point interop HL7.md")
    assert Path(r["savedPath"]).read_text(encoding="utf-8").startswith("# CR")
    r = client.post(f"/api/reports/{rid}/save").json()["report"]
    assert r["savedPath"].endswith("2026-11-24 Point interop HL7 (2).md")


def test_vtt_is_fetched_when_absent(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# CR\n</compte-rendu>"])
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, brain, vtt=False)
    meeting = client.get("/api/meetings").json()["meetings"][0]
    r = client.post("/api/reports", json={"thread_id": meeting["thread_id"], "mid": meeting["mid"],
                                          "title": meeting["title"], "date": meeting["date"]}).json()
    assert r["ok"], r
    assert Path(r["report"]["vttPath"]).is_file() and Path(r["report"]["vttPath"]).parent == transcripts_dir
    r = wait_for(client, r["report"]["id"])
    assert r["status"] == "done" and r["report"] == "# CR"
    assert "Sofia Marino" in brain.prompts[0]


def test_missing_skill_is_a_clear_error(make_client, fresh_home, transcripts_dir):
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, Scripted([]), skill=False)
    res = client.post("/api/reports", json=START)
    assert res.status_code == 404
    assert "Skill « meeting-report » introuvable" in res.json()["error"]


def test_cancel_stops_the_running_turn(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>trop tard</compte-rendu>"])
    brain.gate = threading.Event()
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, brain)
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    end = time.monotonic() + 3
    while not brain.prompts and time.monotonic() < end:
        time.sleep(0.01)
    live = client.get(f"/api/reports/{rid}").json()["report"]
    assert live["status"] == "running" and live["pendingPrompt"] == brain.prompts[0]
    client.post(f"/api/reports/{rid}/cancel")
    r = wait_for(client, rid, ("cancelled", "done", "error"))
    assert r["status"] == "cancelled" and r["report"] == ""
    assert client.post(f"/api/reports/{rid}/cancel").status_code == 409


def test_path_must_be_a_vtt_of_the_transcripts_folder(make_client, fresh_home, transcripts_dir, tmp_path):
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, Scripted([]))
    (tmp_path / "ailleurs.vtt").write_text(VTT, encoding="utf-8")
    assert client.post("/api/reports", json={"path": str(tmp_path / "ailleurs.vtt")}).status_code == 422
    ok = client.post("/api/reports", json={"path": str(transcripts_dir / "2026-11-24 Point interop HL7.vtt")})
    assert ok.status_code == 200


@pytest.mark.parametrize("standalone", [None, "copilot.exe"])
def test_long_report_reaches_copilot_stdin(make_client, fresh_home, transcripts_dir, monkeypatch, standalone):
    import subprocess
    import sys

    from brain.copilot import CopilotBrain

    # Replace the CLI with a process that verifies the complete UTF-8 prompt.
    # Keep CopilotBrain's normal command construction, timeout and pipe handling.
    script = (
        "import sys\n"
        "assert sys.argv[1:] == ['--model', 'fictif', '--reasoning-effort', 'low']\n"
        "prompt = sys.stdin.buffer.read().decode('utf-8')\n"
        "assert prompt.count('Décision : livraison vendredi.') == 1100\n"
        "assert 'Dernière décision : recette validée.' in prompt\n"
        "sys.stdout.buffer.write(b'<compte-rendu>Compte rendu complet</compte-rendu>')\n"
    )
    popen = subprocess.Popen
    launcher = [standalone] if standalone else ["gh", "copilot", "--"]

    def launch(command, **kwargs):
        assert command[:len(launcher)] == launcher
        return popen([sys.executable, "-c", script, *command[len(launcher):]], **kwargs)

    monkeypatch.setattr("brain.copilot._standalone_cli", lambda: standalone)
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir,
                           CopilotBrain(model="fictif", effort="low"))
    transcript = VTT + "\n".join(["Décision : livraison vendredi."] * 1100) + "\nDernière décision : recette validée."
    (transcripts_dir / "2026-11-24 Point interop HL7.vtt").write_text(transcript, encoding="utf-8")
    monkeypatch.setattr(subprocess, "Popen", launch)

    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    report = wait_for(client, rid)
    assert report["status"] == "done", report.get("error")
    assert report["report"] == "Compte rendu complet"


def test_no_script_run_when_brain_budget_is_exceeded(make_client, fresh_home, transcripts_dir, monkeypatch):
    import subprocess
    calls = []
    brain = Scripted([])
    brain.max_prompt_chars = 100
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, brain)
    (fresh_home / "skills" / "meeting-report" / "scripts").mkdir()
    (fresh_home / "skills" / "meeting-report" / "scripts" / "x.py").write_text("raise SystemExit", encoding="utf-8")
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: calls.append(a))
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: calls.append(a))
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    r = wait_for(client, rid)
    assert r["status"] == "error" and "trop longue" in r["error"] and brain.prompts == []
    assert calls == []


def test_parse_answer_and_untagged_report():
    msg, q, opts, rep = reports.parse_answer("Salut\n<question>Laquelle ?</question>")
    assert (msg, q, opts, rep) == ("Salut", "Laquelle ?", [], "")
    assert reports.parse_answer("# Juste un CR")[3] == ""


def test_mcp_latest_report_and_mock_brain_flow(make_client, fresh_home, transcripts_dir):
    from brain.mock import MockBrain
    client, watcher, _d = setup(make_client, fresh_home, transcripts_dir, MockBrain())
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    r = wait_for(client, rid)
    assert r["status"] == "waiting" and r["turns"][-1]["options"] == ["Oui", "Non"]
    assert "Alice Martin" in r["report"]
    client.post(f"/api/reports/{rid}/answer", json={"text": "Oui"})
    r = wait_for(client, rid, ("done", "error"))
    assert r["status"] == "done" and "Brouillons d'issues" in r["report"]
    watcher.cfg.setdefault("mcp", {}).update(enabled=True, token="t")
    res = client.post("/mcp", headers={"Authorization": "Bearer t"},
                      json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": {"name": "get_meeting_report", "arguments": {}}})
    assert "Brouillons d'issues" in res.json()["result"]["content"][0]["text"]


def test_turn_without_report_nor_question_is_an_error(make_client, fresh_home, transcripts_dir):
    # Le cerveau ne demande que des fichiers de référence : erreur claire, pas « Terminé » à vide.
    brain = Scripted(["[[skill:meeting-report/reference/modele.md]]"] * 10)
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, brain)
    rid = client.post("/api/reports", json=START).json()["report"]["id"]
    r = wait_for(client, rid)
    assert r["status"] == "error" and "fichiers de référence" in r["error"], r
    assert len(brain.prompts) == reports.MAX_REF_LOADS + 1
    # Réponse vide : erreur aussi.
    brain2 = Scripted([""])
    client2, _w2, _d2 = setup(make_client, fresh_home, transcripts_dir, brain2)
    rid2 = client2.post("/api/reports", json=START).json()["report"]["id"]
    r2 = wait_for(client2, rid2)
    assert r2["status"] == "error" and "ni compte-rendu ni question" in r2["error"], r2


def test_report_click_reopens_the_pending_automatic_report(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# CR auto\n</compte-rendu>", "<compte-rendu>\n# CR neuf\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    skill = watcher.skills.find("meeting-report")
    vtt = transcripts_dir / "2026-11-24 Point interop HL7.vtt"
    mid = t.meeting_id(START["thread_id"], START["mid"])
    auto = watcher.reports.start(skill, vtt, "Point interop HL7", mid, autonomous=True)
    assert wait_for(client, auto["id"])["status"] == "done"
    # Le clic « Compte-rendu » rouvre le compte-rendu automatique : pas de nouvel appel au cerveau.
    r = client.post("/api/reports", json=START).json()
    assert r["ok"] and r["report"]["id"] == auto["id"] and r["report"]["report"] == "# CR auto"
    assert len(brain.prompts) == 1
    # Rouvert, il a un lecteur : plus en mode automatique, et un second clic le rouvre encore.
    assert watcher.reports.get(auto["id"]).autonomous is False
    assert client.post("/api/reports", json=START).json()["report"]["id"] == auto["id"]
    # Publié, il ne bloque plus un nouveau compte-rendu.
    watcher.reports.get(auto["id"]).published = {"url": "https://example.invalid/pr/1"}
    r = client.post("/api/reports", json=START).json()
    assert r["report"]["id"] != auto["id"]
    assert wait_for(client, r["report"]["id"])["report"] == "# CR neuf"


def test_report_click_on_a_manual_report_still_starts_a_new_one(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# CR 1\n</compte-rendu>", "<compte-rendu>\n# CR 2\n</compte-rendu>"])
    client, _w, _d = setup(make_client, fresh_home, transcripts_dir, brain)
    first = client.post("/api/reports", json=START).json()["report"]["id"]
    assert wait_for(client, first)["status"] == "done"
    second = client.post("/api/reports", json=START).json()["report"]["id"]
    assert second != first and wait_for(client, second)["report"] == "# CR 2"


def test_the_report_template_is_read_from_the_first_turn(make_client, fresh_home, transcripts_dir):
    # The report's shape (« Compte-rendu — … », « Organisateur ») is what repos read: the
    # skill's template goes in the very first prompt instead of waiting for the brain to ask.
    ref = fresh_home / "skills" / "meeting-report" / "reference"
    ref.mkdir(parents=True)
    (ref / "report-template.md").write_text("# Gabarit fictif du compte-rendu", encoding="utf-8")
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, _watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    wait_for(client, r["report"]["id"], ("done", "error"))
    assert "# Gabarit fictif du compte-rendu" in brain.prompts[0]


def test_entourage_gives_speakers_roles_and_name_spellings(make_client, fresh_home, transcripts_dir):
    # As anarlog sends its dictionary with each summary: the brain gets the speakers it
    # knows, the people named, and how their teammates' names are spelt, never the
    # tone or the relation (how the user talks to them).
    import people
    directory = people.Directory(people.Directory.parse(json.dumps({"people": [
        {"name": "Alice Martin", "role": "Cheffe de projet", "team": "Interop", "tone": "tutoiement",
         "relation": "N+1", "note": "aime les chiffres"},
        {"name": "Thomas Petit", "role": "Testeur", "team": "Recette"},
        {"name": "Ludivine Kerbrat", "role": "Développeuse", "team": "Interop"},
        {"name": "Hors Sujet", "team": "Paie"},
    ]})))
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    watcher.people = directory
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    wait_for(client, r["report"]["id"], ("done", "error"))
    prompt = brain.prompts[0]
    block = prompt[prompt.index(reports.VOCAB_START):prompt.index(reports.VOCAB_END)]
    assert "- Alice Martin : Cheffe de projet, équipe Interop" in block
    assert "- Thomas Petit : Testeur, équipe Recette" in block
    assert "Ludivine Kerbrat" in block
    assert "Hors Sujet" not in block
    for private in ("tutoiement", "N+1", "aime les chiffres"):
        assert private not in prompt
    assert prompt.index(reports.VOCAB_END) < prompt.index(reports.VTT_START)


def test_no_entourage_block_without_a_known_speaker(make_client, fresh_home, transcripts_dir):
    import people
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    watcher.people = people.Directory()
    r = client.post("/api/reports", json=START).json()
    wait_for(client, r["report"]["id"], ("done", "error"))
    assert reports.VOCAB_START not in brain.prompts[0]


def test_a_broken_entourage_never_blocks_the_report(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)

    class Broken:
        def vocabulary(self, *_a):
            raise RuntimeError("annuaire illisible")

    watcher.people = Broken()
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    assert wait_for(client, r["report"]["id"], ("done", "error"))["status"] == "done"
    assert reports.VOCAB_START not in brain.prompts[0]


FORMAT = "Commence par les décisions, puis un tableau des actions avec responsable et échéance."


def test_the_format_rule_goes_after_the_skill_and_before_the_transcript(make_client, fresh_home, transcripts_dir):
    # As anarlog's editable « Auto » format: the user's rule shapes the report; the material
    # (entourage, transcript) is still sent apart, so the rule cannot take it out.
    import people
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)
    watcher.people = people.Directory(people.Directory.parse(json.dumps({"people": [
        {"name": "Alice Martin", "role": "Cheffe de projet"}]})))
    assert client.put("/api/settings", json={"reports": {"format": f"  {FORMAT}\n"}}).status_code == 200
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    assert r["report"]["customFormat"] is True
    wait_for(client, r["report"]["id"], ("done", "error"))
    prompt = brain.prompts[0]
    start, end = prompt.index(reports.FORMAT_START), prompt.index(reports.FORMAT_END)
    assert FORMAT in prompt[start:end] and reports.FORMAT_RULE in prompt[start:end]
    assert prompt.index("--- Fin du skill « meeting-report » ---") < start
    assert end < prompt.index(reports.VOCAB_START) < prompt.index(reports.VTT_START)
    assert "On livre vendredi." in prompt and "Alice Martin : Cheffe de projet" in prompt


def test_without_a_format_rule_the_prompt_is_unchanged():
    s = reports.Session(id="cr1", title="Hebdo", meeting_id="", skill=SimpleNamespace(name="meeting-report", references=[]),
                        body="Méthode.", vtt_path=Path("x.vtt"), vtt="WEBVTT", cues=3)
    before = reports.build_prompt(s)
    assert reports.FORMAT_START not in before
    s.custom_format = FORMAT
    after = reports.build_prompt(s)
    block = "\n".join(["", reports.FORMAT_START, reports.FORMAT_RULE, FORMAT, reports.FORMAT_END, ""])
    assert after.count(block) == 1 and after.replace(block, "", 1) == before


def test_automatic_reports_get_the_same_format_rule():
    s = reports.Session(id="cr1", title="Hebdo", meeting_id="t#1", skill=SimpleNamespace(name="meeting-report", references=[]),
                        body="Méthode.", vtt_path=Path("x.vtt"), vtt="WEBVTT", cues=3, autonomous=True,
                        custom_format=FORMAT)
    prompt = reports.build_prompt(s)
    assert FORMAT in prompt and reports.AUTONOMOUS_RULE in prompt


def test_a_broken_format_reader_never_blocks_the_report(make_client, fresh_home, transcripts_dir):
    brain = Scripted(["<compte-rendu>\n# Compte-rendu — Point\n</compte-rendu>"])
    client, watcher, _ = setup(make_client, fresh_home, transcripts_dir, brain)

    def broken():
        raise RuntimeError("réglage illisible")

    watcher.reports._format = broken
    r = client.post("/api/reports", json=START).json()
    assert r["ok"], r
    assert wait_for(client, r["report"]["id"], ("done", "error"))["status"] == "done"
    assert reports.FORMAT_START not in brain.prompts[0]
