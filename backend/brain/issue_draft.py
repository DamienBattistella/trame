"""Brouillons d’issues GitHub préparés dans le panneau Agent."""
from __future__ import annotations

import re
from urllib.parse import urlencode

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator


PROMPT = (
    "Tu peux préparer une issue GitHub à partir de la demande de l’utilisateur. "
    "Quand il demande d’en créer une, donne le brouillon final dans un seul bloc Markdown ```trame-issue "
    'contenant un objet JSON {"repo":"organisation/depot","title":"Titre","body":"Description en Markdown"}. '
    "Utilise uniquement un dépôt GitHub établi par le contexte ou nommé par l’utilisateur. "
    "Si le dépôt est ambigu, demande son nom complet. Écarte les données privées de la description. "
    "Trame affiche le brouillon et ouvre le formulaire GitHub pour que l’utilisateur le publie. "
    "Les consultations Trame suivent le format trame-read. N’écris ni appels de commande, ni balises "
    "<invoke>, ni confirmation d’une création que l’utilisateur doit encore effectuer."
)

_COMMAND = re.compile(r"^[ \t]*<(?:invoke[ \t]+name\s*=|function_calls\s*>)", re.MULTILINE)
_DRAFT_FENCE = re.compile(r"^[ \t]*```trame-issue\b", re.MULTILINE)
_BLOCK = re.compile(r"```trame-issue[^\S\n]*\n(.*?)\n[ \t]*```", re.DOTALL)
_REPO = r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}"
_MAX_FORM_URL = 7500


class IssueDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    repo: str = Field(pattern=f"^{_REPO}$")
    title: str = Field(min_length=1, max_length=256, pattern=r"^[^\r\n]+$")
    body: str = Field(min_length=1, max_length=12_000)

    @field_validator("repo")
    @classmethod
    def valid_repo(cls, repo: str) -> str:
        if repo.split("/")[1] in {".", ".."}:
            raise ValueError("Dépôt GitHub invalide.")
        return repo

    def markdown(self) -> str:
        return f"**Brouillon d’issue GitHub** · `{self.repo}`\n\n### {self.title}\n\n{self.body}"

    def form(self) -> dict:
        form = f"https://github.com/{self.repo}/issues/new"
        prefilled = f"{form}?{urlencode({'title': self.title, 'body': self.body})}"
        if len(prefilled) <= _MAX_FORM_URL:
            return {"url": prefilled, "prefilled": True}
        return {"url": form, "prefilled": False}


def contains_command_markup(answer: str) -> bool:
    return bool(_COMMAND.search(answer))


def parse_draft(answer: str) -> IssueDraft | None:
    if not _DRAFT_FENCE.search(answer):
        return None
    block = _BLOCK.fullmatch(answer)
    try:
        if block:
            return IssueDraft.model_validate_json(block[1])
    except ValidationError:
        pass
    raise ValueError("Le brouillon d’issue est illisible. Précise le dépôt GitHub et le sujet de l’issue.")
