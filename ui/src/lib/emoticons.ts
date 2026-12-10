const emojiByEmoticon = new Map([
  [":)", "🙂"],
  [":d", "😃"],
  [";)", "😉"],
  [";d", "😄"],
  [":p", "😛"],
  [";p", "😜"],
  [":(", "🙁"],
  [":'(", "😢"],
  [":o", "😮"],
  [":/", "😕"],
  [":|", "😐"],
  [":*", "😘"],
  ["xd", "😆"],
  ["<3", "❤️"],
]);

export function emojiForEmoticon(token: string) {
  return emojiByEmoticon.get(token.toLowerCase().replace(/^([:;])-/, "$1"));
}

export function emojiQuery(text: string, caret: number) {
  // Le deux-points doit commencer un mot et le curseur doit être à la fin du raccourci.
  if (/[\p{L}\p{M}\p{N}_:-]/u.test(text[caret] ?? "")) return null;
  const match = /(?:^|\s)(:([^\s:]{0,48}):?)$/u.exec(text.slice(0, caret));
  if (!match) return null;
  const [, token, query] = match;
  if (!query && token.length > 1) return null;
  const emoji = emojiForEmoticon(`:${query}`);
  if (!emoji && !/^[\p{L}\p{M}\p{N}_-]*$/u.test(query)) return null;
  return { start: caret - token.length, query: query.replace(/[_-]+/g, " ").trim(), emoji };
}

export function insertSuggestedEmoji(text: string, start: number, end: number, emoji: string) {
  return { text: text.slice(0, start) + emoji + text.slice(end), caret: start + emoji.length };
}

function replaceBefore(text: string, end: number) {
  // Trois caractères pour l'émoticône la plus longue, plus la séparation à gauche.
  const token = text.slice(Math.max(0, end - 4), end).match(/\S{2,3}$/)?.[0];
  if (!token) return null;
  const start = end - token.length;
  if (start > 0 && !/\s/.test(text[start - 1])) return null;
  const emoji = emojiForEmoticon(token);
  if (!emoji) return null;
  return { text: text.slice(0, start) + emoji + text.slice(end), delta: emoji.length - token.length };
}

/** L'espace ou le saut de ligne termine le raccourci. Le curseur reste après ce séparateur. */
export function expandTypedEmoticon(text: string, caret: number) {
  if (caret === 0 || !/\s/.test(text[caret - 1])) return null;
  const result = replaceBefore(text, caret - 1);
  return result && { text: result.text, caret: caret + result.delta };
}

/** Au moment de valider, la fin du texte termine aussi le dernier raccourci. */
export function expandFinalEmoticon(text: string): string {
  return replaceBefore(text, text.trimEnd().length)?.text ?? text;
}
