from __future__ import annotations
from functools import lru_cache
import json
import os
from pathlib import Path
import shutil
import subprocess
from threading import Lock

import reflection
import user_errors

from winproc import _creationflags
from brain.base import Brain, build_prompt, clean_reply
from brain.isolation import sandbox_dir

DEFAULT_ARGS = ["copilot", "--", "-p"]
_install_lock = Lock()


class CopilotAuthRequired(ValueError):
    # Copilot not connected: the user's account, not a bug (see user_errors).
    user_error_kind = user_errors.NOT_CONNECTED


def _invocation(command: str, args: list[str] | None) -> tuple[list[str], list[str]]:
    args = list(args) if args and "suggest" not in args else list(DEFAULT_ARGS)
    if args[0] == "copilot":
        extra = args[2:] if args[1:2] == ["--"] else args[1:]
        if command == "gh" and (copilot := _standalone_cli()):
            return [copilot], extra
        return [command, "copilot", "--"], extra
    return [command], args


def _standalone_cli() -> str | None:
    if os.name != "nt":
        return None
    # A running Trame instance still has its original PATH after WinGet installs Copilot.
    if local_app_data := os.environ.get("LOCALAPPDATA"):
        link = Path(local_app_data) / "Microsoft" / "WinGet" / "Links" / "copilot.exe"
        if link.is_file():
            return str(link)
    if candidate := shutil.which("copilot"):
        if _is_github_copilot(candidate):
            return candidate
    return None


@lru_cache(maxsize=8)
def _is_github_copilot(path: str) -> bool:
    # Other tools (including AWS Copilot) expose a command named "copilot".
    try:
        return b"github copilot" in _run_cli([path, "--version"], timeout=8).stdout.lower()
    except (OSError, subprocess.SubprocessError):
        return False


def cli_installed(command: str, args: list[str] | None) -> bool:
    launcher, _ = _invocation(command, args)
    try:
        proc = _run_cli([*launcher, "--version"], timeout=8)
    except (OSError, subprocess.SubprocessError):
        return False
    return bool(proc.stdout.strip())


def windows_installer() -> str | None:
    return shutil.which("winget") if os.name == "nt" else None


def install_cli(command: str, args: list[str] | None, winget: str) -> None:
    with _install_lock:
        if cli_installed(command, args):
            return
        _run_cli(
            [winget, "install", "--id", "GitHub.Copilot", "--exact", "--source", "winget",
             "--scope", "user", "--accept-package-agreements", "--accept-source-agreements",
             "--disable-interactivity"],
            timeout=240,
        )
        if not cli_installed(command, args):
            raise OSError("Copilot executable unavailable after installation")


def login_cli(command: str, args: list[str] | None) -> None:
    launcher, _ = _invocation(command, args)
    _run_cli([*launcher, "login", "--web-flow"], timeout=300)


def _run_cli(command: list[str], *, timeout: float, input: bytes | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        command, input=input, stdin=subprocess.DEVNULL if input is None else None,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=sandbox_dir(),
        creationflags=_creationflags(), timeout=timeout, check=True,
    )


def _rpc(command: str, args: list[str] | None, method: str) -> dict:
    launcher, _ = _invocation(command, args)
    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": {}}).encode()
    frame = f"Content-Length: {len(request)}\r\n\r\n".encode("ascii") + request
    proc = _run_cli([*launcher, "--headless", "--no-auto-update", "--stdio"], input=frame, timeout=15)
    header, _, body = proc.stdout.partition(b"\r\n\r\n")
    if not header.lower().startswith(b"content-length:"):
        raise ValueError("Trame attend une réponse JSON-RPC de Copilot.")
    length = int(header.split(b":", 1)[1].splitlines()[0])
    response = json.loads(body[:length])
    error = response.get("error") if isinstance(response, dict) and response.get("id") == 1 else None
    if isinstance(error, dict) and "not authenticated" in str(error.get("message", "")).lower():
        raise CopilotAuthRequired("Connecte ton compte à GitHub Copilot pour charger les modèles.")
    result = response.get("result") if isinstance(response, dict) and response.get("id") == 1 else None
    if not isinstance(result, dict):
        raise ValueError(f"Copilot n'a pas répondu à {method}.")
    return result


def auth_status(command: str, args: list[str] | None) -> tuple[bool | None, str | None]:
    try:
        result = _rpc(command, args, "auth.getStatus")
    except (OSError, subprocess.SubprocessError, ValueError):
        return None, None
    signed_in = result.get("isAuthenticated")
    account = result.get("login")
    return signed_in if isinstance(signed_in, bool) else None, account if isinstance(account, str) else None


def list_models(command: str = "gh", args: list[str] | None = None) -> list[dict[str, str]]:
    models = _rpc(command, args, "models.list").get("models")
    if not isinstance(models, list):
        raise ValueError("Copilot n'a pas renvoyé de catalogue.")

    catalog: dict[str, str] = {}
    for model in models:
        if isinstance(model, dict) and isinstance(model.get("id"), str) and model["id"]:
            name = model.get("name")
            catalog.setdefault(model["id"], name if isinstance(name, str) and name else model["id"])
    return [{"id": model_id, "name": name} for model_id, name in catalog.items()]


class CopilotBrain(Brain):
    """Alternative brain via the GitHub Copilot CLI (`gh copilot`)."""

    label = "Copilot"

    TIMEOUTS = {"": 60.0, "low": 45.0, "medium": 60.0, "high": 90.0, "xhigh": 150.0, "max": 240.0}

    def __init__(self, command: str = "gh", args: list[str] | None = None, timeout: float | None = None,
                 model: str = "", effort: str = ""):
        self.command = command
        # `gh copilot suggest` (old extension) is an interactive shell-command helper that
        # hangs until the timeout: older configs carrying it get the non-interactive form.
        args = list(args) if args and "suggest" not in args else list(DEFAULT_ARGS)
        # A piped prompt runs non-interactively and bypasses Windows' command-line limit.
        prompt_flag = next((arg for arg in args if arg in ("-p", "--prompt")), None)
        if prompt_flag is not None:
            args.remove(prompt_flag)
        self._prompt_on_stdin = prompt_flag is not None
        # Custom launchers without a Copilot prompt flag keep their positional argument.
        self.max_prompt_chars = None if self._prompt_on_stdin else 24_000
        extra = (["--model", model] if model and "--model" not in args else []) + \
                (["--reasoning-effort", effort] if effort and "--reasoning-effort" not in args else [])
        self.model, self.effort = model, effort
        self.args = args + extra
        self.timeout = timeout or self.TIMEOUTS.get(effort, 60.0)

    def draft(self, soul: str, thread_summary: str, incoming: str, github_context: str = "", people_context: str = "") -> str:
        return clean_reply(self.ask(build_prompt(soul, thread_summary, incoming, github_context, people_context)))

    def complete(self, prompt: str, timeout: float | None = None) -> str:
        launcher, args = _invocation(self.command, self.args)
        command = [*launcher, *args]
        if not self._prompt_on_stdin:
            command.append(prompt)
        input_text = prompt if self._prompt_on_stdin else None
        timeout = timeout or self.timeout
        if reflection.active():
            return self._cancellable(command, input_text, timeout)
        proc = subprocess.run(
            command,
            input=input_text,
            stdin=subprocess.DEVNULL if input_text is None else None,
            capture_output=True,
            cwd=sandbox_dir(),
            creationflags=_creationflags(),
            text=True, encoding="utf-8", errors="replace",
            timeout=timeout,
        )
        if proc.returncode != 0:
            raise user_errors.runtime_error(f"gh copilot a échoué: {proc.stderr.strip()[:200]}")
        return proc.stdout.strip()

    def _cancellable(self, command: list[str], input_text: str | None, timeout: float) -> str:
        proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=sandbox_dir(), creationflags=_creationflags(),
            text=True, encoding="utf-8", errors="replace",
        )
        unhook = reflection.on_cancel(proc.kill)
        try:
            out, err = proc.communicate(input=input_text, timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise
        finally:
            unhook()
        reflection.check_cancelled()
        if proc.returncode != 0:
            raise user_errors.runtime_error(f"gh copilot a échoué: {(err or '').strip()[:200]}")
        return (out or "").strip()
