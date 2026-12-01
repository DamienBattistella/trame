// Découpe d'une ligne de Markdown simple en segments (code, gras, italique, lien, texte).
// Pur (aucun import) : testé tel quel par `node --test` (ui/tests/markdownInline.test.ts).

export type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "em"; text: string }
  | { kind: "link"; text: string; href: string };

// L'italique « _mot_ » seulement aux bords d'un mot : « get_meeting_transcript » ou
// « 2026_11_30_reunion.md » restent tels quels (comme le .md copié ou enregistré).
const INLINE =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*|(?<![\p{L}\p{N}_])_[^_\s](?:[^_]*[^_\s])?_(?![\p{L}\p{N}_]))|(\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/gu;

export function inlineSegments(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  const re = new RegExp(INLINE);
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: "code", text: m[1].slice(1, -1) });
    else if (m[2]) out.push({ kind: "strong", text: m[2].slice(2, -2) });
    else if (m[3]) out.push({ kind: "em", text: m[3].slice(1, -1) });
    else if (m[4]) out.push({ kind: "link", text: m[4].slice(1, m[4].indexOf("](")), href: m[5] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}
