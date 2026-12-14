import { inlineSegments, type InlineSegment } from "./markdownInline.ts";
import { isBlankText } from "./mailHtml.ts";

export type MailMarkdownBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: "code"; lang: string; code: string }
  | { kind: "list"; ordered: boolean; start?: number; items: { text: string; checked?: boolean }[] }
  | { kind: "blockquote"; lines: string[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "hr" };

const FENCE_RE = /^```([a-zA-Z0-9_-]*)\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UL_RE = /^\s*[-*+]\s+(.+)$/;
const OL_RE = /^\s*(\d+)[.)]\s+(.+)$/;
const HR_RE = /^\s*(-{3,}|\*{3,})\s*$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEP_RE = /^\s*\|?[\s:-]+\|[\s|:-]*$/;

const INLINE_SYNTAX_RE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/;

const BLOCK_SYNTAX_RE =
  /(?:^|\n)(?:```|#{1,6}\s+\S|\s*(?:[-*+]|\d+[.)])\s+\S|>\s*\S|\s*\|.*\|\s*\n\s*\|?[\s:-]+\|)/;

export function looksLikeMarkdown(text: string): boolean {
  if (!text) return false;
  return INLINE_SYNTAX_RE.test(text) || BLOCK_SYNTAX_RE.test(text);
}

const tableCells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

export function parseMailMarkdown(text: string): MailMarkdownBlock[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: MailMarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }

    const fence = FENCE_RE.exec(line.trimStart());
    if (fence) {
      const lang = fence[1].toLowerCase();
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !lines[index].trimStart().startsWith("```")) {
        codeLines.push(lines[index++]);
      }
      if (index < lines.length) index++;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        text: heading[2].trim(),
      });
      index++;
      continue;
    }

    if (TABLE_ROW_RE.test(line) && index + 1 < lines.length && TABLE_SEP_RE.test(lines[index + 1])) {
      const head = tableCells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && TABLE_ROW_RE.test(lines[index])) {
        rows.push(tableCells(lines[index++]));
      }
      blocks.push({ kind: "table", head, rows });
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ kind: "hr" });
      index++;
      continue;
    }

    const ul = UL_RE.exec(line);
    const ol = ul ? null : OL_RE.exec(line);
    if (ul || ol) {
      const ordered = Boolean(ol);
      const start = ol ? Number(ol[1]) : undefined;
      const items: { text: string; checked?: boolean }[] = [];
      const matcher = ordered ? OL_RE : UL_RE;
      while (index < lines.length) {
        const match = matcher.exec(lines[index]);
        if (!match) break;
        const raw = (ordered ? match[2] : match[1]).trim();
        const checkbox = /^\[( |x|X)\]\s+(.*)$/.exec(raw);
        if (checkbox) {
          items.push({ text: checkbox[2], checked: checkbox[1] !== " " });
        } else {
          items.push({ text: raw });
        }
        index++;
      }
      blocks.push({ kind: "list", ordered, start: ordered && start !== 1 ? start : undefined, items });
      continue;
    }

    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].startsWith(">")) {
        quoteLines.push(lines[index++].replace(/^>\s?/, ""));
      }
      blocks.push({ kind: "blockquote", lines: quoteLines });
      continue;
    }

    const paraLines: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !FENCE_RE.test(lines[index].trimStart()) &&
      !HEADING_RE.test(lines[index]) &&
      !HR_RE.test(lines[index]) &&
      !UL_RE.test(lines[index]) &&
      !OL_RE.test(lines[index]) &&
      !lines[index].startsWith(">") &&
      !(TABLE_ROW_RE.test(lines[index]) && index + 1 < lines.length && TABLE_SEP_RE.test(lines[index + 1]))
    ) {
      paraLines.push(lines[index++]);
    }
    if (!paraLines.length) paraLines.push(lines[index++]);
    blocks.push({ kind: "paragraph", lines: paraLines });
  }

  return blocks;
}

const RICH_HTML_SELECTOR =
  "a, b, strong, i, em, u, s, code, pre, h1, h2, h3, h4, h5, h6, ul, ol, li, table, blockquote, img, hr";

const PLAIN_WRAPPER_TAGS = new Set(["div", "p", "span", "br", "font"]);

function isPlainMarkdownFragment(root: ParentNode): boolean {
  if ("querySelector" in root && root.querySelector(RICH_HTML_SELECTOR)) return false;
  const elements = "querySelectorAll" in root ? Array.from(root.querySelectorAll("*")) : [];
  for (const element of elements) {
    if (!PLAIN_WRAPPER_TAGS.has(element.localName)) return false;
  }
  return true;
}

function fragmentToPlainLines(root: ParentNode): string {
  const parts: string[] = [];

  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push((node.nodeValue || "").replace(/\u00a0/g, " "));
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (tag === "br") {
      parts.push("\n");
      return;
    }
    if (element.hasAttribute("data-trame-gap")) {
      parts.push("\n\n");
      return;
    }
    const isBlock = tag === "p" || tag === "div";
    if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
      parts.push("\n");
    }
    for (const child of Array.from(element.childNodes)) {
      visit(child);
    }
    if (isBlock) {
      const separator = tag === "p" ? "\n\n" : "\n";
      if (!parts.length || !parts[parts.length - 1].endsWith("\n")) {
        parts.push(separator);
      } else if (tag === "p" && !parts[parts.length - 1].endsWith("\n\n")) {
        parts.push("\n");
      }
    }
  };

  for (const child of Array.from(root.childNodes)) {
    visit(child);
  }

  return parts
    .join("")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractMarkdownFromHtmlFragment(root: ParentNode): string | null {
  if (!isPlainMarkdownFragment(root)) return null;
  const text = fragmentToPlainLines(root);
  if (!text || isBlankText(text) || !looksLikeMarkdown(text)) return null;
  return text;
}

export function parseMailInline(text: string): InlineSegment[] {
  return inlineSegments(text);
}
