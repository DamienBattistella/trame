"""Pièces jointes envoyées à la main depuis la vue d'une conversation.

Le fichier est choisi par l'utilisateur dans l'interface de Trame (sélecteur ou
glisser-déposer) : l'interface en lit le contenu et l'envoie au moteur, qui le
transmet au pilote. Aucun chemin ne circule : ni le moteur ni la page Teams ne
lisent jamais un fichier du disque, seulement les octets que l'utilisateur a choisis.
"""
from __future__ import annotations

import base64
import binascii
import re
import unicodedata
from dataclasses import dataclass
from pathlib import PurePath
from typing import Iterable, Optional

from pydantic import BaseModel, Field

MAX_FILES = 3
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 15 * 1024 * 1024
MAX_NAME = 180


class AttachmentIn(BaseModel):
    """Un fichier tel que l'interface l'envoie : nom, type MIME annoncé, contenu en base64."""
    name: str = Field(min_length=1, max_length=400)
    type: Optional[str] = Field(default=None, max_length=200)
    data: str = Field(max_length=(MAX_FILE_BYTES * 4) // 3 + 8)


@dataclass(frozen=True)
class Attachment:
    name: str
    mime: str
    data: bytes

    @property
    def size(self) -> int:
        return len(self.data)

    def wire(self) -> dict:
        """Forme transmise à la page Teams intégrée."""
        return {"name": self.name, "type": self.mime, "data": base64.b64encode(self.data).decode("ascii")}


class AttachmentError(ValueError):
    pass


def limits() -> dict:
    return {"max_files": MAX_FILES, "max_file_bytes": MAX_FILE_BYTES, "max_total_bytes": MAX_TOTAL_BYTES}


def human_size(n: int) -> str:
    if n < 1024:
        return f"{n} o"
    if n < 1024 * 1024:
        return f"{round(n / 1024)} Ko"
    return f"{n / (1024 * 1024):.1f} Mo".replace(".0 Mo", " Mo").replace(".", ",")


def _clean_name(raw: str) -> str:
    # Seul le nom compte : un chemin éventuel (C:\..\x.pdf, ../x.pdf) est réduit à sa fin.
    name = PurePath(raw.replace("\\", "/")).name
    name = "".join(ch for ch in name if ch >= " " and ch not in '<>:"/\\|?*').lstrip().rstrip(" .")
    if not name:
        raise AttachmentError("Fichier sans nom.")
    if len(name) > MAX_NAME:
        stem, dot, ext = name.rpartition(".")
        if stem and len(ext) < MAX_NAME - 1:
            name = stem[: MAX_NAME - len(ext) - 1] + dot + ext
        else:
            name = name[:MAX_NAME].rstrip(" .") or name[-MAX_NAME:]
    return name


def parse(items: Iterable[AttachmentIn]) -> list[Attachment]:
    """Valide les fichiers choisis : nombre, nom, taille, contenu lisible.
    Lève AttachmentError avec un message prêt à afficher."""
    items = list(items)
    if len(items) > MAX_FILES:
        raise AttachmentError(f"{MAX_FILES} fichiers au plus par envoi.")
    out: list[Attachment] = []
    total = 0
    for it in items:
        name = _clean_name(it.name)
        try:
            data = base64.b64decode(it.data, validate=True)
        except (binascii.Error, ValueError):
            raise AttachmentError(f"« {name} » : contenu illisible.") from None
        if not data:
            raise AttachmentError(f"« {name} » est vide.")
        if len(data) > MAX_FILE_BYTES:
            raise AttachmentError(f"« {name} » dépasse {human_size(MAX_FILE_BYTES)} ({human_size(len(data))}).")
        total += len(data)
        if total > MAX_TOTAL_BYTES:
            raise AttachmentError(f"Les fichiers dépassent {human_size(MAX_TOTAL_BYTES)} au total.")
        mime = (it.type or "").strip() or "application/octet-stream"
        out.append(Attachment(name=name, mime=mime, data=data))
    return out


# --- Image envoyée dans le corps du message par les services (docs/teams-web-api.md, § 21) ---
# Même règle que le pont Teams (teams-bridge.js, bloc « attach », imageKind) : png, jpeg ou gif,
# par l'extension ET par les premiers octets. Tout le reste est un fichier (OneDrive).
_INLINE_MAGIC = {"png": (b"\x89PNG\r\n\x1a\n",), "jpeg": (b"\xff\xd8\xff",), "gif": (b"GIF87a", b"GIF89a")}
_INLINE_EXT = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".gif": "gif"}


def inline_image(file: Attachment) -> bool:
    """Ce fichier part-il comme image dans le corps du message (stockage d'images de Teams) ?"""
    kind = _INLINE_EXT.get(PurePath(file.name).suffix.lower())
    return bool(kind) and file.data.startswith(_INLINE_MAGIC[kind])


def describe(files: list[Attachment]) -> str:
    return ", ".join(f"{f.name} ({human_size(f.size)})" for f in files)


# --- Un envoi déjà dans le fil ? (anti-doublon après un « Envoi non confirmé ») ---
# Même règle que le pont Teams (teams-bridge.js, messageFiles) : nom comparé sans accents ni
# casse, au renommage près d'un doublon par Teams / OneDrive (« nom 1.png », « nom (1).png »).
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".heic", ".heif")


def _fold(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    return " ".join("".join(c for c in s if not unicodedata.combining(c)).lower().split())


def same_file(wanted: str, label: str) -> bool:
    n = _fold(wanted)
    dot = n.rfind(".")
    stem, ext = (n[:dot], n[dot:]) if dot > 0 else (n, "")
    pattern = rf"(^|[\s,:;«\"'(]){re.escape(stem)}(?: \d{{1,3}}| ?\(\d{{1,3}}\))?{re.escape(ext)}(?=$|[\s,:;»\"')])"
    return re.search(pattern, _fold(label)) is not None


def shows(message: dict, text: str, names: Iterable[str]) -> bool:
    """Ce message du fil (tel que la lecture le donne) montre-t-il ce texte et ces fichiers ?
    Une image affichée sans son nom vaut pour une image voulue."""
    # Une mention s'affiche sans son « @ » une fois envoyée : comparés sans « @ » des deux côtés.
    if text and _fold(text).replace("@", "")[:40] not in _fold(message.get("text") or "").replace("@", ""):
        return False
    shown = [f.get("name", "") for f in message.get("files") or []]
    images = len(message.get("images") or [])
    for name in names:
        hit = next((i for i, label in enumerate(shown) if same_file(name, label)), None)
        if hit is not None:
            shown.pop(hit)
        elif images and name.lower().endswith(IMAGE_EXTENSIONS):
            images -= 1
        else:
            return False
    return True
