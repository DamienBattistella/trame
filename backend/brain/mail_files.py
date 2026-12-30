"""Pièces jointes fournies à une discussion privée, avec leur provenance."""
from __future__ import annotations

import base64
import codecs
import re
from pathlib import PurePosixPath

IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
               ".gif": "image/gif", ".webp": "image/webp"}
IMAGE_LIMIT = 4 * 1024 * 1024
# En dessous (en pixels), une icône de signature ; au-delà de ce côté, le modèle refuse l'image.
ICON_PIXELS = 16_000
IMAGE_MAX_SIDE = 8000
TEXT_TYPES = {".log", ".txt", ".out", ".err", ".trace", ".csv", ".json", ".jsonl", ".xml"}
TEXT_LIMIT = 10 * 1024 * 1024
TEXT_CHARS = 1000

_KEY_BLOCK = re.compile(r"-----BEGIN [^-\n]*PRIVATE KEY-----.*?(?:-----END [^-\n]*PRIVATE KEY-----|\Z)", re.DOTALL)
_CREDENTIAL = re.compile(
    r"""(?ix)(\b(?:[\w.-]{0,60}(?:token|password|secret|api[-_]?key)[\w.-]{0,60}|authorization)
        ["']?\s*[:=]\s*)(?:bearer\s+|basic\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)"""
)
_TOKEN = re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|"
                    r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b")
_ERROR = re.compile(r"\b(?:error|erreur|exception|fatal|panic|traceback)\b", re.IGNORECASE)
_CONTROL = re.compile(r"[\x00-\x08\x0e-\x1f]")


def kind(file: dict) -> str:
    if file.get("kind") != "file":
        return ""
    name = str(file.get("name") or "").lower()
    suffix = PurePosixPath(name).suffix
    mime = str(file.get("type") or "").split(";", 1)[0].strip().lower()
    if mime in IMAGE_TYPES.values() or suffix in IMAGE_TYPES:
        return "image"
    if mime.startswith("text/") or suffix in TEXT_TYPES or ".log." in name:
        return "text"
    return ""


def read(file: dict, file_kind: str, *, max_chars: int = TEXT_CHARS) -> tuple[str, bool]:
    """Extrait textuel ou data URL, et indicateur de coupure du texte."""
    data = str(file.get("data") or "")
    limit = IMAGE_LIMIT if file_kind == "image" else TEXT_LIMIT
    if not data or len(data) > 4 * ((limit + 2) // 3):
        return "", False
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError:
        return "", False
    if not raw or len(raw) > limit:
        return "", False
    if file_kind == "image":
        mime = next((mime for magic, mime in (
            (b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg"),
            (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"),
        ) if raw.startswith(magic)), "")
        if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
            mime = "image/webp"
        return (f"data:{mime};base64,{data}" if mime else ""), False

    encoding = "utf-16" if raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)) else "utf-8-sig"
    try:
        text = raw.decode(encoding)
    except UnicodeError:
        if encoding != "utf-8-sig":
            return "", False
        text = raw.decode("cp1252", errors="replace")
    return text_excerpt(text, max_chars)


def image_size(data_url: str) -> tuple[int, int] | None:
    """Largeur et hauteur lues dans l'en-tête d'un PNG, GIF ou JPEG ; None si elles sont inconnues."""
    raw = base64.b64decode(data_url.partition(",")[2])
    if raw.startswith(b"\x89PNG") and len(raw) >= 24:
        return int.from_bytes(raw[16:20], "big"), int.from_bytes(raw[20:24], "big")
    if raw.startswith(b"GIF8") and len(raw) >= 10:
        return int.from_bytes(raw[6:8], "little"), int.from_bytes(raw[8:10], "little")
    if raw.startswith(b"\xff\xd8"):
        at = 2
        while at + 9 <= len(raw) and raw[at] == 0xFF:
            marker = raw[at + 1]
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                return int.from_bytes(raw[at + 7:at + 9], "big"), int.from_bytes(raw[at + 5:at + 7], "big")
            at += 2 + int.from_bytes(raw[at + 2:at + 4], "big")
    return None


def worth_showing(data_url: str) -> bool:
    """Une capture ou une photo, pas l'icône d'une signature ni une image que le modèle refuserait."""
    size = image_size(data_url)
    return size is None or (size[0] * size[1] >= ICON_PIXELS and max(size) <= IMAGE_MAX_SIDE)


def text_excerpt(text: str, max_chars: int = TEXT_CHARS) -> tuple[str, bool]:
    if _CONTROL.search(text):
        return "", False
    text = _TOKEN.sub("[masqué]", _CREDENTIAL.sub(r"\1[masqué]", _KEY_BLOCK.sub("[clé masquée]", text))).strip()
    text = re.sub(r"\n{3,}", "\n\n", text.replace("\r\n", "\n").replace("\r", "\n"))
    if len(text) <= max_chars:
        return text, False
    head, tail = max_chars // 5, max_chars // 3
    marker = "\n[…]\n"
    middle = text[head:-tail]
    # Garder les dernières lignes d'erreur qui auraient disparu entre le début et la fin.
    errors = [line.strip()[:160] for line in middle.splitlines() if _ERROR.search(line)]
    if errors:
        sample = "\n".join(dict.fromkeys(errors[-3:]))[-(max_chars - head - tail - 2 * len(marker)):]
        return f"{text[:head]}{marker}{sample}{marker}{text[-tail:]}", True
    return f"{text[:head]}{marker}{text[-(max_chars - head - len(marker)):]}", True


def source(mail: dict, name: str) -> str:
    subject = " ".join(str(mail.get("subject") or "(sans objet)").split())[:200]
    date = str(mail.get("received") or "date inconnue")[:10]
    filename = " ".join(name.split())[:150]
    return f"« {filename} », mail « {subject} » ({date})"
