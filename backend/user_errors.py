"""Erreurs « utilisateur » : dues au compte de l'utilisateur ou au fournisseur, pas à Trame.

Quota dépassé, crédits épuisés, clé d'API ou jeton refusés, session Teams ou Graph
expirée, limite de débit, Claude ou Copilot non connecté : Trame ne peut rien y
corriger, l'utilisateur si (se reconnecter, attendre, changer d'offre). Les compter
comme des bugs noie les vrais dans la télémétrie et le journal.

Ce module ne fait que reconnaître ces erreurs ; il ne masque rien. L'appelant garde
l'erreur, son niveau et son texte pour l'utilisateur, et y ajoute une marque
(`trame.error.cause = "user"` et `trame.error.kind`) pour trier les traces.

Pur et sans dépendance : il ne lit que du texte, une exception ou un code HTTP.
"""
from __future__ import annotations
import re
from typing import Optional

# Familles d'erreurs utilisateur. L'ordre compte : la première qui reconnaît le texte
# l'emporte (un « 429 … quota exceeded » est un quota, pas une simple limite de débit).
QUOTA = "quota"
CREDITS = "credits"
INVALID_KEY = "invalid_key"
SESSION_EXPIRED = "session_expired"
NOT_CONNECTED = "not_connected"
RATE_LIMIT = "rate_limit"

KINDS = (QUOTA, CREDITS, INVALID_KEY, SESSION_EXPIRED, NOT_CONNECTED, RATE_LIMIT)

# Repères en minuscules, cherchés tels quels dans le texte mis en minuscules. Un repère
# doit être propre à l'erreur visée : « expired » ou « limit » seuls attraperaient de
# vrais bugs (un délai dépassé dans Trame n'est pas la faute du compte).
_MARKERS: dict[str, tuple[str, ...]] = {
    QUOTA: (
        "exceeded your current quota",
        "insufficient_quota",
        "quota exceeded",
        "quota_exceeded",
        "quota dépassé",
        "billing_hard_limit_reached",
        "usage limit reached",
        "monthly limit reached",
        "you've reached your monthly",
        "you have reached your monthly",
    ),
    CREDITS: (
        "credit balance is too low",
        "insufficient credits",
        "insufficient balance",
        "insufficient funds",
        "not enough credits",
        "upgrade or purchase credits",
        "payment required",
        "plans & billing",
        "plans and billing",
        "crédits épuisés",
        "plus de crédit",
    ),
    INVALID_KEY: (
        "invalid api key",
        "invalid_api_key",
        "incorrect api key",
        "api key is invalid",
        "apikey is invalid",
        "invalid x-api-key",
        "invalid apikey",
        "authentication_error",
        "bad credentials",
        "clé d'api invalide",
        "clé api invalide",
        "jeton invalide",
    ),
    SESSION_EXPIRED: (
        "invalidauthenticationtoken",
        "lifetime validation failed",
        "token is expired",
        "token has expired",
        "token expired",
        "refresh token has expired",
        "interaction_required",
        "aadsts50173",  # jeton révoqué (mot de passe changé)
        "aadsts70043",  # jeton de rafraîchissement expiré (accès conditionnel)
        "aadsts700082",  # jeton de rafraîchissement expiré (inactivité)
        "aadsts50078",  # MFA à refaire
        "aadsts50076",
        "no_graph_token",
        "session expirée",
        "session a expiré",
        "l'autorisation a expiré",
        "l’autorisation a expiré",
    ),
    NOT_CONNECTED: (
        "not logged in",
        "please run /login",
        "run claude login",
        "you are not logged into any github hosts",
        "gh auth login",
        "copilot is not enabled",
        "no copilot subscription",
        "not signed in",
        "n'est pas connecté",
        "n’est pas connecté",
        "non connecté",
        "reconnecte-toi",
        "reconnecte ton compte",
        "reconnecte github",
        "reconnecte l'assistant",
    ),
    RATE_LIMIT: (
        "rate limit",
        "rate_limit",
        "ratelimit",
        "too many requests",
        "toomanyrequests",
        "overloaded_error",
        "trop de requêtes",
    ),
}

# Codes HTTP cités dans un message (« HTTP 429 », « status 401 », « erreur 402 ») :
# seulement précédés d'un mot qui en fait un code, jamais un nombre quelconque.
_STATUS_RE = re.compile(r"\b(?:http|status|statut|code|error|erreur)\W{0,3}(401|402|429)\b", re.IGNORECASE)
_STATUS_KIND = {401: SESSION_EXPIRED, 402: CREDITS, 429: RATE_LIMIT}

# Le texte des messages cité « … » dans le journal est une donnée : un collègue qui écrit
# « quota exceeded » ne fait pas d'une ligne « Envoyé à … » une erreur de compte.
_QUOTED = re.compile(r"«.*»", re.DOTALL)


def classify(text: Optional[str]) -> Optional[str]:
    """La famille d'erreur utilisateur que ce texte décrit, ou None (bug, ou pas une erreur)."""
    if not text:
        return None
    lowered = _QUOTED.sub("", str(text)).lower()
    for kind in KINDS:
        if any(marker in lowered for marker in _MARKERS[kind]):
            return kind
    found = _STATUS_RE.search(lowered)
    return _STATUS_KIND[int(found.group(1))] if found else None


def classify_status(status: object) -> Optional[str]:
    """Un code HTTP qui, à lui seul, dit d'où vient le refus (401, 402, 429)."""
    try:
        return _STATUS_KIND.get(int(status))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def classify_exception(exc: Optional[BaseException]) -> Optional[str]:
    """La famille d'une exception : une marque posée par Trame (`user_error_kind`), son
    texte, son code HTTP (`status_code` ou `status`), puis ses causes enchaînées."""
    seen = 0
    while exc is not None and seen < 5:
        kind = getattr(exc, "user_error_kind", None)
        if kind in KINDS:
            return kind
        kind = classify(f"{type(exc).__name__}: {exc}")
        if kind:
            return kind
        for attr in ("status_code", "status"):
            kind = classify_status(getattr(exc, attr, None))
            if kind:
                return kind
        exc = exc.__cause__ or exc.__context__
        seen += 1
    return None


def is_user_error(value: object) -> bool:
    if isinstance(value, BaseException):
        return classify_exception(value) is not None
    return classify(value if isinstance(value, str) else None) is not None


def attributes(kind: Optional[str]) -> dict:
    """La marque à ajouter à une trace ou une ligne de journal (vide pour un vrai bug)."""
    return {"error.cause": "user", "error.kind": kind} if kind else {}


class UserError(RuntimeError):
    """Un échec dû au compte ou au fournisseur. Même texte qu'avant pour l'utilisateur :
    seule la marque `user_error_kind` s'ajoute, pour la télémétrie."""

    def __init__(self, message: str, kind: str):
        super().__init__(message)
        self.user_error_kind = kind


def runtime_error(message: str) -> RuntimeError:
    """L'erreur à lever pour un échec décrit par `message` : `UserError` quand il relève
    du compte ou du fournisseur, `RuntimeError` sinon. Les deux s'attrapent pareil."""
    kind = classify(message)
    return UserError(message, kind) if kind else RuntimeError(message)
