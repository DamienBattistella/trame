"""Extraction texte (DOCX, PPTX, XLSX, PDF, pages SharePoint) et parsing d'URLs."""

from __future__ import annotations

import base64
import html
import io
import os
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from typing import Optional
from urllib.parse import parse_qs, unquote, urlparse

EXTRACTABLE_OFFICE_RE = re.compile(r"\.(docx|pptx|xlsx)$", re.IGNORECASE)
PDF_RE = re.compile(r"\.pdf$", re.IGNORECASE)
TEXT_EXT_RE = re.compile(
    r"\.(txt|md|markdown|json|csv|tsv|xml|html?|ya?ml|ini|log|sql|ts|tsx|js|jsx|py|sh|ps1|css|svg)$",
    re.IGNORECASE,
)
SHARING_LINK_RE = re.compile(r"^/:[a-z]:/[a-z]/", re.IGNORECASE)
SHAREPOINT_HOST_RE = re.compile(r"^[a-z0-9-]+\.sharepoint\.com$", re.IGNORECASE)


def strip_html(raw: str) -> str:
    text = re.sub(r"<style[\s\S]*?</style>", " ", raw, flags=re.IGNORECASE)
    text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</(p|div|li|tr)>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def _xml_paragraphs(xml_bytes: bytes, para_tag: str) -> str:
    root = ET.fromstring(xml_bytes)
    lines: list[str] = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1]
        if tag != para_tag:
            continue
        parts: list[str] = []
        for sub in elem.iter():
            sub_tag = sub.tag.split("}")[-1]
            if sub_tag == "t" and sub.text:
                parts.append(sub.text)
            elif sub_tag == "tab":
                parts.append("\t")
            elif sub_tag == "br":
                parts.append("\n")
        line = "".join(parts).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def extract_office_text(data: bytes, ext: str) -> str:
    kind = ext.lower().lstrip(".")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        if kind == "docx":
            return _xml_paragraphs(archive.read("word/document.xml"), "p").strip()
        if kind == "pptx":
            slides = sorted(
                [name for name in names if re.match(r"^ppt/slides/slide\d+\.xml$", name)],
                key=lambda name: int(re.search(r"(\d+)", name).group(1)),
            )
            chunks: list[str] = []
            for idx, name in enumerate(slides, 1):
                txt = _xml_paragraphs(archive.read(name), "p")
                if txt:
                    chunks.append(f"--- Slide {idx} ---\n{txt}")
            return "\n\n".join(chunks).strip()
        if kind == "xlsx":
            shared: list[str] = []
            if "xl/sharedStrings.xml" in names:
                sr = ET.fromstring(archive.read("xl/sharedStrings.xml"))
                for si in sr:
                    shared.append(
                        "".join(
                            node.text or ""
                            for node in si.iter()
                            if node.tag.split("}")[-1] == "t"
                        )
                    )
            sheets = sorted(
                [name for name in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", name)],
                key=lambda name: int(re.search(r"(\d+)", name).group(1)),
            )
            chunks = []
            for idx, name in enumerate(sheets, 1):
                root = ET.fromstring(archive.read(name))
                rows: list[str] = []
                for row in root.iter():
                    if row.tag.split("}")[-1] != "row":
                        continue
                    vals: list[str] = []
                    for cell in row:
                        if cell.tag.split("}")[-1] != "c":
                            continue
                        cell_type = cell.attrib.get("t", "")
                        if cell_type == "inlineStr":
                            vals.append("".join(node.text or "" for node in cell.iter() if node.tag.split("}")[-1] == "t"))
                            continue
                        val_el = next((ch for ch in cell if ch.tag.split("}")[-1] == "v"), None)
                        if val_el is None or val_el.text is None:
                            vals.append("")
                        elif cell_type == "s":
                            index = int(val_el.text)
                            vals.append(shared[index] if 0 <= index < len(shared) else "")
                        else:
                            vals.append(val_el.text)
                    if any(vals):
                        rows.append(" | ".join(vals))
                    if len(rows) >= 200:
                        break
                if rows:
                    chunks.append(f"--- Sheet {idx} ---\n" + "\n".join(rows))
            return "\n\n".join(chunks).strip()
    raise ValueError(f"Format Office non supporté : {ext}")


def extract_pdf_text(
    data: bytes,
    page_from: Optional[int] = None,
    page_to: Optional[int] = None,
) -> str:
    pdftotext = (
        os.environ.get("TRAME_PDFTOTEXT_BIN")
        or os.environ.get("M365_PDFTOTEXT_BIN")
        or shutil.which("pdftotext")
    )
    if not pdftotext:
        raise RuntimeError("pdftotext est introuvable sur cette machine pour extraire le PDF.")
    args = [pdftotext, "-layout"]
    if page_from and page_from > 0:
        args.extend(["-f", str(page_from)])
    if page_to and page_to > 0:
        args.extend(["-l", str(page_to)])
    args.extend(["-", "-"])
    proc = subprocess.run(
        args,
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=25,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()[:200]
        raise RuntimeError(f"Extraction PDF impossible : {err or f'code {proc.returncode}'}")
    return proc.stdout.decode("utf-8", errors="replace").strip()


def extract_content_buffer(
    name: str,
    mime_type: str,
    data: bytes,
    *,
    page_from: Optional[int] = None,
    page_to: Optional[int] = None,
    max_chars: int = 20000,
) -> dict:
    capped = min(max(int(max_chars or 20000), 500), 100000)
    mime_lower = (mime_type or "").split(";")[0].strip().lower()
    is_plain = (
        mime_lower.startswith("text/")
        or mime_lower in ("application/json", "application/xml")
        or bool(TEXT_EXT_RE.search(name))
    )
    if is_plain:
        text = data.decode("utf-8", errors="replace")
        return {
            "readableAsText": True,
            "format": "text",
            "truncated": len(text) > capped,
            "text": text[:capped],
        }
    if PDF_RE.search(name) or mime_lower == "application/pdf":
        text = extract_pdf_text(data, page_from=page_from, page_to=page_to)
        return {
            "readableAsText": True,
            "format": "pdf",
            "truncated": len(text) > capped,
            "text": text[:capped],
        }
    office_match = EXTRACTABLE_OFFICE_RE.search(name)
    if office_match:
        ext = office_match.group(1).lower()
        text = extract_office_text(data, ext)
        return {
            "readableAsText": True,
            "format": ext,
            "truncated": len(text) > capped,
            "text": text[:capped],
        }
    return {
        "readableAsText": False,
        "format": "binary",
        "reason": "Format binaire non extractible en texte (formats supportés : texte, PDF, DOCX, PPTX, XLSX).",
    }


def extract_sharepoint_canvas(canvas_html: str, origin: str) -> dict:
    decoded = (
        (canvas_html or "")
        .replace("&quot;", '"')
        .replace("&#58;", ":")
        .replace("&#123;", "{")
        .replace("&#125;", "}")
        .replace("&amp;", "&")
    )
    links: list[dict[str, str]] = []
    seen: set[str] = set()

    for match in re.finditer(r'<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>', decoded, re.IGNORECASE):
        raw_href = match.group(1).strip()
        label = strip_html(match.group(2))[:180]
        if not raw_href or raw_href.startswith("#") or raw_href.lower().startswith("javascript:"):
            continue
        if raw_href.startswith(("http://", "https://")):
            full_url = raw_href
        elif raw_href.startswith("/"):
            full_url = f"{origin}{raw_href}"
        else:
            continue
        if full_url not in seen:
            seen.add(full_url)
            links.append({"text": label or full_url, "url": full_url})

    for match in re.finditer(r"https://[a-z0-9-]+\.sharepoint\.com/[^\s\"'\\<>]+", decoded, re.IGNORECASE):
        url = re.sub(r"[),.;]+$", "", match.group(0))
        if url not in seen and not re.search(r"/_layouts/15/images/", url, re.IGNORECASE):
            seen.add(url)
            tail = unquote(url.rsplit("/", 1)[-1] or url)[:180]
            links.append({"text": tail, "url": url})

    return {
        "text": strip_html(canvas_html or ""),
        "links": links[:100],
    }


def encode_graph_share_id(raw_url: str) -> str:
    encoded = (
        base64.b64encode(raw_url.encode("utf-8"))
        .decode("ascii")
        .rstrip("=")
        .replace("/", "_")
        .replace("+", "-")
    )
    return f"u!{encoded}"


@dataclass(frozen=True)
class ParsedSharePointUrl:
    host: str
    origin: str
    site_path: str
    target_server_relative_path: str
    kind_hint: str  # "site" | "page" | "path" | "share"


def parse_sharepoint_url(raw_url: str) -> ParsedSharePointUrl:
    parsed = urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not SHAREPOINT_HOST_RE.match(host):
        raise ValueError(f"URL SharePoint invalide : {raw_url}")
    origin = f"https://{host}"
    pathname = unquote(parsed.path or "/").rstrip("/") or "/"
    if SHARING_LINK_RE.match(pathname):
        return ParsedSharePointUrl(
            host=host,
            origin=origin,
            site_path="",
            target_server_relative_path=pathname,
            kind_hint="share",
        )
    query = parse_qs(parsed.query)
    id_vals = query.get("id")
    target_path = unquote(id_vals[0]).rstrip("/") if id_vals and id_vals[0] else pathname

    site_match = re.match(r"^(\/(?:sites|teams|personal)\/[^/]+)", target_path or pathname, re.IGNORECASE)
    site_path = site_match.group(1) if site_match else ""

    if target_path.lower().endswith(".aspx"):
        kind_hint = "page"
    elif target_path in (site_path, "/", ""):
        kind_hint = "site"
    else:
        kind_hint = "path"

    return ParsedSharePointUrl(
        host=host,
        origin=origin,
        site_path=site_path,
        target_server_relative_path=target_path or "/",
        kind_hint=kind_hint,
    )
