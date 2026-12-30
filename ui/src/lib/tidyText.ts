const FENCE = /^\s*(```|~~~)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s/;
/** En dessous, une ligne s'arrête parce que l'auteur l'a voulu, pas parce qu'une fenêtre l'a coupée. */
const WRAPPED_AT = 60;

const indentOf = (line: string) => /^ */.exec(line)![0].length;

/** Le décalage commun à toutes les lignes ; une copie de terminal ne l'a souvent pas sur la première. */
function dedent(lines: string[]): string[] {
  const filled = lines.filter(Boolean);
  const [first, ...others] = filled;
  if (!first) return lines;
  const skipFirst = indentOf(first) === 0 && others.length > 1 && !LIST_ITEM.test(first) && !FENCE.test(first);
  const common = Math.min(...(skipFirst ? others : filled).map(indentOf));
  return common ? lines.map((line) => (indentOf(line) >= common ? line.slice(common) : line)) : lines;
}

/**
 * Remet au propre un texte collé, sans toucher aux mots : citation « > » qui couvre tout le texte,
 * décalage commun, puces, lignes coupées par une fenêtre, espaces et lignes vides en trop.
 * Le Markdown et les blocs de code restent.
 */
export function tidyText(text: string): string {
  let lines = text.replace(/\r\n?/g, "\n").replace(/[\u200b\ufeff]/g, "").split("\n").map((line) => line.trimEnd());
  // Une citation partielle est voulue : seule celle qui couvre tout le texte vient de la copie.
  while (lines.some(Boolean) && lines.every((line) => !line || /^\s*>/.test(line)))
    lines = lines.map((line) => line.replace(/^\s*> ?/, ""));
  lines = dedent(lines.map((line) => line.replace(/^\t+/, (tabs) => "    ".repeat(tabs.length))));

  const out: string[] = [];
  let code = false;
  let previous = ""; // la dernière ligne d'origine, avant recollage
  for (const raw of lines) {
    const fence = FENCE.test(raw);
    if (code || fence) {
      out.push(raw);
      if (fence) code = !code;
      previous = "";
      continue;
    }
    const line = raw.replace(/^(\s*)[•◦▪‣·●○]\s*/, "$1- ");
    if (!line && (!out.length || !out[out.length - 1])) continue;
    const continues = previous.length >= WRAPPED_AT && !/[.:;!?]$/.test(previous)
      && /^\s*\p{Ll}/u.test(line) && !/^\s*https?:/.test(line);
    if (continues) out[out.length - 1] += ` ${line.trimStart()}`;
    else out.push(line);
    previous = line;
  }
  return out.join("\n").trim();
}
