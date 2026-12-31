"""Le corps d'un brouillon Outlook, découpé pour être modifié : le texte de l'utilisateur, sa
signature, puis l'échange cité. Seul le texte change ; la signature et la citation restent telles
qu'Outlook les a écrites, à l'octet près."""
from __future__ import annotations

import html as htmlmod
import re
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Optional

_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
_LINES = {"div", "p", "ul", "ol", "li", "tr", "table", "blockquote", "pre", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6"}
_HIDDEN = {"style", "script", "head", "title"}
# Un paragraphe se ferme seul devant un bloc : le rouvrir avant le nouveau texte ne sert à rien.
_REOPENED = {"div", "table", "tbody", "thead", "tr", "td", "th", "center", "section", "article"}

_SIGNATURE = re.compile(r"^(x_)*(signature|ms-outlook-mobile-signature)$", re.IGNORECASE)
_QUOTE = re.compile(r"^(x_)*(divrplyfwdmsg|appendonsend|mail-editor-reference-message-container"
                    r"|ms-outlook-mobile-body-separator-line)$", re.IGNORECASE)
# Outlook pour Windows ne nomme pas sa citation : un filet gris au-dessus de « De : … ».
_QUOTE_STYLE = re.compile(r"border-top:\s*solid\s+#(e1e1e1|b5c4df)", re.IGNORECASE)


@dataclass(frozen=True)
class DraftBody:
    """Positions dans le HTML : [start, own_end[ le texte, [own_end, quote_start[ la signature,
    [quote_start, end[ la citation (vide quand il n'y en a pas)."""
    source: str
    start: int
    own_end: int
    quote_start: int
    end: int
    # Balises encore ouvertes à la fin du texte, à rouvrir devant le nouveau.
    reopen: str
    # Balises encore ouvertes au début de la citation, à refermer si on la retire.
    close: str

    @property
    def own(self) -> str:
        return self.source[self.start:self.own_end]

    @property
    def signature(self) -> bool:
        return self.quote_start > self.own_end

    @property
    def quote(self) -> bool:
        return self.end > self.quote_start


class _Splitter(HTMLParser):
    def __init__(self, source: str):
        super().__init__(convert_charrefs=True)
        self._lines = [0]
        for m in re.finditer("\n", source):
            self._lines.append(m.end())
        self.start = 0
        self.end = len(source)
        self.signature: Optional[int] = None
        self.quote: Optional[int] = None
        self.stack: list[tuple[str, str]] = []
        self.signature_stack: list[tuple[str, str]] = []
        self.quote_stack: list[tuple[str, str]] = []
        self._rule: Optional[int] = None

    def _at(self) -> int:
        line, column = self.getpos()
        return self._lines[line - 1] + column

    def handle_starttag(self, tag, attrs):
        at, raw = self._at(), self.get_starttag_text() or ""
        if tag == "body":
            self.start, self.stack = at + len(raw), []
            return
        if self.quote is not None:
            return
        a = {k: v or "" for k, v in attrs}
        ident, classes = a.get("id", "").strip(), a.get("class", "").lower().split()
        if (_QUOTE.match(ident) or "gmail_quote" in classes or (tag == "blockquote" and a.get("type", "").lower() == "cite")
                or (tag == "div" and _QUOTE_STYLE.search(a.get("style", "")))):
            self.quote = self._rule if self._rule is not None else at
            self.quote_stack = list(self.stack)
            return
        if self.signature is None and (_SIGNATURE.match(ident) or "gmail_signature" in classes):
            self.signature, self.signature_stack = at, list(self.stack)
        # Le filet qu'Outlook pose juste avant la citation en fait partie.
        self._rule = at if tag == "hr" else None
        if tag not in _VOID:
            self.stack.append((tag, raw))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID and tag != "body" and self.quote is None and self.stack:
            self.stack.pop()

    def handle_endtag(self, tag):
        if tag == "body":
            self.end = self._at()
        if self.quote is not None:
            return
        self._rule = None
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if data.strip():
            self._rule = None


def split_draft(source: str) -> DraftBody:
    s = _Splitter(source)
    s.feed(source)
    s.close()
    end = max(s.start, s.end)
    quote = end if s.quote is None else s.quote
    signed = s.signature is not None and s.signature < quote
    own_end = s.signature if signed else quote
    stack = s.signature_stack if signed else s.quote_stack if s.quote is not None else []
    return DraftBody(source, s.start, own_end, quote, end,
                     "".join(raw for tag, raw in stack if tag in _REOPENED),
                     "".join(f"</{tag}>" for tag, _ in reversed(s.quote_stack)))


def replace_text(source: str, new_html: Optional[str], *, keep_quote: bool = True) -> str:
    """Le corps avec un nouveau texte (None : inchangé), signature gardée ; keep_quote=False retire
    l'échange cité."""
    body = split_draft(source)
    head = source[:body.start] + (body.own if new_html is None else body.reopen + new_html)
    signature = source[body.own_end:body.quote_start]
    if keep_quote or not body.quote:
        return head + signature + source[body.quote_start:]
    # Sans signature, le texte finit où la citation commence : mêmes balises à refermer.
    return head + signature + body.close + source[body.end:]


def text_html(text: str) -> str:
    """Un texte brut en HTML : un paragraphe par bloc, ses retours à la ligne gardés."""
    clean = re.sub(r"\r\n?", "\n", str(text)).strip()
    return "<div>" + "".join(
        "<p>" + htmlmod.escape(block).replace("\n", "<br>") + "</p>" for block in re.split(r"\n{2,}", clean)) + "</div>"


class _Markdown(HTMLParser):
    """Le texte de l'utilisateur en Markdown simple, celui que `render_dedalus_mail` sait relire."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.lossy = False
        self._hidden = 0
        self._lists: list[Optional[int]] = []
        self._links: list[tuple[int, str]] = []
        self._marks: list[tuple[str, int]] = []

    def _tail(self) -> str:
        return self.out[-1] if self.out else "\n"

    def _line(self) -> None:
        if not self._tail().endswith("\n"):
            self.out.append("\n")

    def handle_starttag(self, tag, attrs):
        if tag in _HIDDEN:
            self._hidden += 1
        if self._hidden:
            return
        if tag == "br":
            self.out.append("\n")
        elif tag in ("img", "table", "object", "video"):
            self.lossy = True
        if tag in _LINES:
            self._line()
        if tag in ("ul", "ol"):
            self._lists.append(1 if tag == "ol" else None)
        elif tag == "li":
            depth = max(0, len(self._lists) - 1)
            number = self._lists[-1] if self._lists else None
            self.out.append("   " * depth + (f"{number}. " if number else "- "))
            if number:
                self._lists[-1] = number + 1
        elif tag in ("strong", "b"):
            self._marks.append(("**", len(self.out)))
        elif tag in ("em", "i"):
            self._marks.append(("*", len(self.out)))
        elif tag == "a":
            self._links.append((len(self.out), str(dict(attrs).get("href") or "")))
        elif re.fullmatch(r"h[1-6]", tag):
            self.out.append("#" * int(tag[1]) + " ")

    def handle_endtag(self, tag):
        if tag in _HIDDEN:
            self._hidden = max(0, self._hidden - 1)
            return
        if self._hidden:
            return
        if tag in ("strong", "b", "em", "i"):
            if self._marks:
                mark, at = self._marks.pop()
                self._wrap(at, mark, mark)
        elif tag == "a" and self._links:
            at, href = self._links.pop()
            label = "".join(self.out[at:]).strip()
            if re.match(r"(https?://|mailto:)", href, re.IGNORECASE) and label and label not in (href, href.removeprefix("mailto:")):
                self._wrap(at, "[", f"]({href})")
        if tag in ("ul", "ol") and self._lists:
            self._lists.pop()
        if tag in ("td", "th"):
            self.out.append(" ")
        if tag in _LINES:
            self._line()
        if tag in ("p", "ul", "ol", "table", "blockquote") or re.fullmatch(r"h[1-6]", tag):
            if not self._lists:
                self.out.append("\n")

    def _wrap(self, at: int, before: str, after: str) -> None:
        """Entoure le texte écrit depuis `at` ; les espaces du bord restent dehors, sinon les
        marques Markdown ne sont pas reconnues. Rien autour d'un texte vide ou sur plusieurs lignes."""
        inner = "".join(self.out[at:])
        bare = inner.strip()
        if not bare or "\n" in bare:
            return
        lead = inner[:len(inner) - len(inner.lstrip())]
        self.out[at:] = [lead + before + bare + after + inner[len(inner.rstrip()):]]

    def handle_data(self, data):
        if self._hidden:
            return
        text = re.sub(r"[ \t\r\n\f]+", " ", data.replace("\u200b", ""))
        if self._tail().endswith(("\n", " ")):
            text = text.lstrip(" ")
        if text:
            self.out.append(text.replace("\xa0", " "))


def draft_markdown(html: str) -> tuple[str, bool]:
    """(texte, perte) : le HTML en Markdown ; perte quand une image ou un tableau n'y tient pas."""
    m = _Markdown()
    m.feed(html)
    m.close()
    lines = [line.rstrip() for line in "".join(m.out).split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip(), m.lossy
