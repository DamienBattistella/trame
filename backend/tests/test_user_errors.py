"""Erreurs dues au compte ou au fournisseur, distinguées des bugs sans être masquées."""
from __future__ import annotations
import json

import pytest

import telemetry
import user_errors
from journal import Journal, now_item


@pytest.fixture(autouse=True)
def _off():
    yield
    telemetry.configure({"enabled": False})


@pytest.mark.parametrize("text, kind", [
    ("claude a échoué: You exceeded your current quota, please check your plan", user_errors.QUOTA),
    ("Error code: 429 - {'error': {'type': 'insufficient_quota'}}", user_errors.QUOTA),
    ("claude a échoué: Credit balance is too low", user_errors.CREDITS),
    ("HTTP 402", user_errors.CREDITS),
    ("claude a échoué: Invalid API key · Please run /login", user_errors.INVALID_KEY),
    ("Graph: InvalidAuthenticationToken - Lifetime validation failed, the token is expired.",
     user_errors.SESSION_EXPIRED),
    ("AADSTS700082: The refresh token has expired due to inactivity.", user_errors.SESSION_EXPIRED),
    ("Lecture des mails impossible : session expirée", user_errors.SESSION_EXPIRED),
    ("gh copilot a échoué: You are not logged into any GitHub hosts. Run gh auth login", user_errors.NOT_CONNECTED),
    ("Claude n'est pas connecté sur ce poste", user_errors.NOT_CONNECTED),
    ("Too Many Requests", user_errors.RATE_LIMIT),
    ("Recherche Teams : statut 429", user_errors.RATE_LIMIT),
])
def test_recognizes_account_and_provider_errors(text, kind):
    assert user_errors.classify(text) == kind


@pytest.mark.parametrize("text", [
    "Lecture impossible pour Chloé : délai dépassé",  # a timeout in Trame is not the account
    "KeyError: 'thread_id'",
    "La conversation compte 429 messages",  # a number alone is not an HTTP status
    "Envoyé à Lucas : « mon quota exceeded, rate limit atteint »",  # message text is data
    "",
    None,
])
def test_leaves_real_bugs_and_message_text_alone(text):
    assert user_errors.classify(text) is None


def test_exceptions_by_mark_status_and_cause():
    assert user_errors.classify_exception(user_errors.UserError("x", user_errors.QUOTA)) == user_errors.QUOTA

    class ApiError(RuntimeError):
        def __init__(self, status):
            super().__init__("échec")
            self.status = status

    assert user_errors.classify_exception(ApiError(401)) == user_errors.SESSION_EXPIRED
    assert user_errors.classify_exception(ApiError(500)) is None
    try:
        try:
            raise ApiError(429)
        except ApiError as inner:
            raise RuntimeError("lecture impossible") from inner
    except RuntimeError as outer:
        assert user_errors.classify_exception(outer) == user_errors.RATE_LIMIT
    assert user_errors.classify_exception(ValueError("bug")) is None


def test_brain_failure_keeps_its_message_and_type():
    err = user_errors.runtime_error("claude a échoué: Credit balance is too low")
    assert isinstance(err, RuntimeError) and str(err) == "claude a échoué: Credit balance is too low"
    assert err.user_error_kind == user_errors.CREDITS
    bug = user_errors.runtime_error("claude a échoué: Traceback (most recent call last)")
    assert type(bug) is RuntimeError


def test_copilot_not_connected_is_a_user_error():
    from brain.copilot import CopilotAuthRequired
    assert user_errors.classify_exception(CopilotAuthRequired("Connecte ton compte")) == user_errors.NOT_CONNECTED


def _records(path):
    telemetry.flush()
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def test_telemetry_marks_user_errors_without_hiding_them(fresh_home):
    (fresh_home / "otel.jsonl").unlink(missing_ok=True)
    telemetry.configure({"enabled": True, "endpoint": ""})
    telemetry.event("warn", "Correction impossible : le cerveau a échoué (claude a échoué: Credit balance is too low)")
    telemetry.event("warn", "Correction impossible : le cerveau a échoué (KeyError: 'x')")
    telemetry.event("sent", "Envoyé à Lucas : « session expirée »")
    with pytest.raises(user_errors.UserError):
        with telemetry.span("brain.user_error_check"):
            raise user_errors.runtime_error("claude a échoué: rate limit")
    records = _records(fresh_home / "otel.jsonl")
    logs = [r for r in records if "body" in r]
    marked = next(r for r in logs if "Credit balance" in r["body"])
    assert marked["severity_text"] == "WARN"  # same level: the user still sees it
    assert marked["attributes"]["trame.error.cause"] == "user"
    assert marked["attributes"]["trame.error.kind"] == user_errors.CREDITS
    assert all("trame.error.cause" not in r["attributes"] for r in logs if "KeyError" in r["body"] or "Envoyé" in r["body"])
    span = next(r for r in records if r.get("name") == "trame.brain.user_error_check")
    assert span["status"]["status_code"] == "ERROR"
    assert span["attributes"]["trame.error.kind"] == user_errors.RATE_LIMIT


def test_journal_marks_user_errors_on_disk_and_keeps_them(tmp_path):
    path = tmp_path / "journal.jsonl"
    j = Journal(path)
    j.append(now_item("warn", "Mails : HTTP 401, session expirée"))
    j.append(now_item("warn", "Lecture impossible : délai dépassé"))
    lines = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines()]
    assert lines[0]["level"] == "warn" and lines[0]["cause"] == "user" and lines[0]["kind"] == user_errors.SESSION_EXPIRED
    assert "cause" not in lines[1]
    reloaded = Journal(path).query("session")["items"]
    assert [i.text for i in reloaded] == ["Mails : HTTP 401, session expirée"]
