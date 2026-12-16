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


def test_install_enables_copilot_without_recreating_the_brain(make_client, monkeypatch):
    monkeypatch.delenv("TRAME_BRAIN", raising=False)
    monkeypatch.setattr(copilot, "windows_installer", lambda: "winget.exe")
    installed = False
    install_calls = []
    monkeypatch.setattr(copilot, "_standalone_cli", lambda: "copilot.exe" if installed else None)

    def run(command, **kwargs):
        nonlocal installed
        if command[0] == "winget.exe":
            install_calls.append(command)
            installed = True
        elif command[0] == "gh":
            raise FileNotFoundError("gh")
        else:
            assert command[0] == "copilot.exe"
        return subprocess.CompletedProcess(command, 0, stdout=b"GitHub Copilot CLI 1.0", stderr=b"")

    monkeypatch.setattr(copilot.subprocess, "run", run)
    brain = copilot.CopilotBrain(model="gpt-6-luna")
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings/copilot/setup").json() == {
        "ok": True, "installed": False, "can_install": True, "signed_in": None, "account": None,
    }

    assert client.post("/api/settings/copilot/install").status_code == 200
    assert client.post("/api/settings/copilot/install").status_code == 200
    assert len(install_calls) == 1
    assert install_calls[0][:7] == ["winget.exe", "install", "--id", "GitHub.Copilot", "--exact", "--source", "winget"]
    assert client.get("/api/settings/copilot/setup").json()["installed"] is True

    def complete(command, **kwargs):
        assert command == ["copilot.exe", "--model", "gpt-6-luna"]
        assert kwargs["input"] == "Bonjour"
        return subprocess.CompletedProcess(command, 0, stdout="Réponse", stderr="")

    monkeypatch.setattr(copilot.subprocess, "run", complete)
    assert brain.complete("Bonjour") == "Réponse"


def test_catalog_requests_copilot_login_when_cli_has_no_account(make_client, monkeypatch):
    monkeypatch.delenv("TRAME_BRAIN", raising=False)
    monkeypatch.setattr(copilot, "_standalone_cli", lambda: "copilot.exe")
    signed_in = False

    def run(command, **kwargs):
        nonlocal signed_in
        if command[-1] == "--version":
            return subprocess.CompletedProcess(command, 0, stdout=b"GitHub Copilot CLI 1.0")
        if command[-2:] == ["login", "--web-flow"]:
            assert command == ["copilot.exe", "login", "--web-flow"]
            signed_in = True
            return subprocess.CompletedProcess(command, 0, stdout=b"")
        assert command == ["copilot.exe", "--headless", "--no-auto-update", "--stdio"]
        request = json.loads(kwargs["input"].partition(b"\r\n\r\n")[2])
        payload = {"jsonrpc": "2.0", "id": 1}
        if request["method"] == "auth.getStatus":
            payload["result"] = {"isAuthenticated": signed_in, "login": "test-user" if signed_in else None}
        else:
            assert request["method"] == "models.list"
            payload["error"] = {"code": -32603, "message": "Request models.list failed with message: Not authenticated."}
        response = json.dumps(payload).encode()
        frame = f"Content-Length: {len(response)}\r\n\r\n".encode() + response
        return subprocess.CompletedProcess(command, 0, stdout=frame)

    monkeypatch.setattr(copilot.subprocess, "run", run)
    client, _watcher, _driver = make_client()
    assert client.get("/api/settings/copilot/setup").json()["signed_in"] is False
    response = client.get("/api/settings/copilot/models")
    assert response.status_code == 401
    assert response.json()["code"] == "copilot_auth_required"
    response = client.post("/api/settings/copilot/login")
    assert response.status_code == 200
    assert response.json()["signed_in"] is True
    assert response.json()["account"] == "test-user"
