"""Content of files explicitly attached to a private agent discussion."""
from __future__ import annotations

import io
import json
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from typing import Sequence

from attachments import Attachment, AttachmentError, human_size
from brain import mail_files
from workplace.extract import EXTRACTABLE_OFFICE_RE, PDF_RE, TEXT_EXT_RE, extract_content_buffer

EXCERPT_CHARS = 1800


def prepare(files: Sequence[Attachment], *, vision: bool) -> tuple[str, list[str], str]:
    if not files:
        return "", [], ""

    documents, images = [], []
    partial_files = []
    for file in files:
        label = f"« {file.name} »"
        kind = mail_files.kind({"kind": "file", "name": file.name, "type": file.mime})
        if kind == "image":
            if not vision:
                raise AttachmentError(f"{label} : le modèle choisi ne lit pas les images.")
            if file.size > mail_files.IMAGE_LIMIT:
                raise AttachmentError(f"{label} dépasse {human_size(mail_files.IMAGE_LIMIT)} pour une image.")
            image, _ = mail_files.read(file.wire(), kind)
            if not image:
                raise AttachmentError(f"{label} : image illisible.")
            images.append(image)
            documents.append({"nom": file.name, "image": len(images)})
            continue

        text, partial = _read_document(file, kind)
        if not text:
            raise AttachmentError(f"{label} : aucun texte lisible.")
        if partial:
            partial_files.append(file.name)
        documents.append({"nom": file.name, "extrait" if partial else "texte": text})

    note = f"Texte fourni par extraits · {', '.join(partial_files)}." if partial_files else ""
    return "\n\nFichiers joints par l’utilisateur (JSON) :\n" + json.dumps(documents, ensure_ascii=False), images, note


def _read_document(file: Attachment, kind: str) -> tuple[str, bool]:
    mime = file.mime.lower().split(";", 1)[0].strip()
    office = EXTRACTABLE_OFFICE_RE.search(file.name)
    if kind == "text" or TEXT_EXT_RE.search(file.name) or mime in {"application/json", "application/xml"}:
        return mail_files.read(file.wire(), "text", max_chars=EXCERPT_CHARS)
    if not (office or PDF_RE.search(file.name) or mime == "application/pdf"):
        raise AttachmentError(f"« {file.name} » : format non pris en charge.")
    try:
        if office:
            with zipfile.ZipFile(io.BytesIO(file.data)) as archive:
                if sum(member.file_size for member in archive.infolist()) > 25 * 1024 * 1024:
                    raise AttachmentError(f"« {file.name} » : document trop volumineux une fois décompressé.")
        result = extract_content_buffer(file.name, file.mime, file.data)
    except AttachmentError:
        raise
    except (ET.ParseError, KeyError, OSError, RuntimeError, subprocess.SubprocessError, ValueError, zipfile.BadZipFile) as e:
        raise AttachmentError(f"« {file.name} » : extraction du texte impossible.") from e
    text, partial = mail_files.text_excerpt(result["text"], EXCERPT_CHARS)
    return text, partial or result["truncated"]
