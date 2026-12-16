"""Mise en forme des mails MCP pour Outlook, à partir de Markdown."""

import re
from html.parser import HTMLParser

from markdown_it import MarkdownIt
from markdown_it.renderer import RendererHTML
from markdown_it.common.utils import escapeHtml

# Pantones 7686, 374, 7459 et 441 (Dedalus-ERP-PAS/brand, design-system/tokens.json).
BLUE = "#1d4f91"
GREEN = "#c5e86c"
AZURE = "#4298b5"
GREY = "#bec6c4"

_STYLES = {
    "p": "margin:0 0 12px;",
    "strong": "font-weight:700;",
    "ul": "margin:0 0 12px;padding-left:24px;",
    "ol": "margin:0 0 12px;padding-left:24px;",
    "a": f"color:{BLUE};text-decoration:underline;",
    "table": "border-collapse:collapse;margin:0 0 12px;",
    "th": f"padding:6px 10px;background-color:{BLUE};color:#ffffff;border:1px solid {GREY};",
    "td": f"padding:6px 10px;border:1px solid {GREY};",
    "blockquote": f"margin:0 0 12px;padding:8px 12px;border:1px solid {AZURE};",
}
for level in range(1, 7):
    size = 21 if level == 1 else 17
    _STYLES[f"h{level}"] = f"margin:16px 0 8px;font-size:{size}px;font-weight:700;color:{BLUE};"


class _OutlookRenderer(RendererHTML):
    def renderToken(self, tokens, idx, options, env):
        token = tokens[idx]
        if token.nesting == 1 and (style := _STYLES.get(token.tag)):
            existing = token.attrGet("style")
            token.attrSet("style", f"{existing.rstrip(';')};{style}" if existing else style)
        return super().renderToken(tokens, idx, options, env)

    def image(self, tokens, idx, options, env):
        # Pas d'images distantes dans le corps produit à partir du Markdown.
        return escapeHtml(self.renderInlineAsText(tokens[idx].children or [], options, env))


class _PlainText(HTMLParser):
    """Texte visible, avec des lignes pour les blocs et les cellules."""

    _BLOCKS = {"p", "li", "tr", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self):
        super().__init__()
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in self._BLOCKS or tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self._BLOCKS:
            self.parts.append("\n")
        elif tag in {"td", "th"}:
            self.parts.append(" ")

    def handle_data(self, data):
        self.parts.append(data)


_MARKDOWN = MarkdownIt("commonmark", {"html": False, "breaks": True}, renderer_cls=_OutlookRenderer).enable("table")
_MARKDOWN.validateLink = lambda url: bool(re.match(r"^(https?://|mailto:)", url, flags=re.IGNORECASE))

_STRIPE = (
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">'
    "<tr>"
    + "".join(
        f'<td width="{width}%" height="4" style="background-color:{color};font-size:1px;line-height:4px;">&nbsp;</td>'
        for width, color in ((69, BLUE), (12, AZURE), (12, GREEN), (7, GREY))
    )
    + "</tr></table>"
)


def render_dedalus_mail(markdown: str, *, stripe: bool = True) -> dict[str, str]:
    if not isinstance(markdown, str) or not markdown.strip() or len(markdown) > 20_000:
        raise ValueError("Le corps du mail doit contenir entre 1 et 20 000 caractères.")
    body = _MARKDOWN.render(markdown)
    plain = _PlainText()
    plain.feed(body)
    plain.close()
    text = "\n".join(line for raw in "".join(plain.parts).splitlines() if (line := " ".join(raw.split())))
    if not text:
        raise ValueError("Le corps du mail doit contenir du texte visible.")
    inner = f'{_STRIPE}<div style="padding:12px 0 4px;">{body}</div>' if stripe else body
    return {
        "html": (
            '<div style="max-width:680px;color:#1f2937;'
            'font-family:Aptos,Calibri,Arial,sans-serif;font-size:15px;line-height:1.55;">'
            f"{inner}</div>"
        ),
        "text": text,
    }
