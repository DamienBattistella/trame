import json
import subprocess

from brain import copilot


def test_copilot_catalog_preserves_saved_model(make_client, fresh_home, monkeypatch):
    monkeypatch.delenv("TRAME_BRAIN", raising=False)
    config = fresh_home / "config.json"
    saved = json.loads(config.read_text(encoding="utf-8"))
    saved["brain"]["copilot"].update(model="custom-model", effort="high")
    config.write_text(json.dumps(saved), encoding="utf-8")

    def run(command, *, input, **kwargs):
        assert command == ["gh", "copilot", "--", "--headless", "--no-auto-update", "--stdio"]
        header, request = input.split(b"\r\n\r\n", 1)
        assert header == f"Content-Length: {len(request)}".encode()
        assert json.loads(request) == {"jsonrpc": "2.0", "id": 1, "method": "models.list", "params": {}}
        models = [{"id": "auto", "name": "Auto"}, {"id": "gpt-6-luna", "name": "GPT-6 Luna"}]
        response = json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"models": models}}).encode()
        frame = f"Content-Length: {len(response)}\r\n\r\n".encode() + response
        return subprocess.CompletedProcess(command, 0, stdout=frame)

    monkeypatch.setattr(copilot.subprocess, "run", run)
    client, watcher, _driver = make_client()
    response = client.get("/api/settings/copilot/models")
    assert response.json() == {
        "ok": True, "models": [{"id": "auto", "name": "Auto"}, {"id": "gpt-6-luna", "name": "GPT-6 Luna"}],
    }
    assert json.loads(config.read_text(encoding="utf-8"))["brain"]["copilot"] == saved["brain"]["copilot"]
    assert watcher.get_settings().models.copilot_model == "custom-model"

    for model in ("gpt-6-luna", ""):
        response = client.put("/api/settings", json={"models": {"copilot_model": model}})
        assert response.status_code == 200
        assert response.json()["settings"]["models"]["copilot_effort"] == "high"
        assert json.loads(config.read_text(encoding="utf-8"))["brain"]["copilot"]["model"] == model


def test_copilot_catalog_reports_cli_failure(make_client, monkeypatch):
    monkeypatch.delenv("TRAME_BRAIN", raising=False)

    def run(command, **kwargs):
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])

    monkeypatch.setattr(copilot.subprocess, "run", run)
    client, _watcher, _driver = make_client()
    response = client.get("/api/settings/copilot/models")
    assert response.status_code == 503
    assert response.json()["error"].startswith("Catalogue Copilot indisponible.")
