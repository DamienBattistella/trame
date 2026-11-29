// Palette Ctrl+K : les conversations et les commandes de l'application, dans une seule liste.

/** Une action de la palette ; `keys` est le raccourci affiché à côté, s'il y en a un. */
export type PaletteCommand = {
  id: string;
  label: string;
  /** Rubrique affichée à droite : « Aller à », « Conversation », « Agent »… */
  group: string;
  keys?: string[];
  /** Autres mots qui la retrouvent (« pause » pour « Mettre l'agent en pause »). */
  keywords?: string[];
  run: () => void;
};

export type PaletteEntry<C> = { kind: "conversation"; item: C } | { kind: "command"; item: PaletteCommand };

/** Préfixe qui ne garde que les commandes, comme dans VS Code. */
export const COMMAND_PREFIX = ">";

export const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/^#/, "").toLowerCase();

/** 0 : le texte (ou un de ses mots) commence par la recherche ; 1 : il la contient ; null : rien. */
function score(text: string, q: string): 0 | 1 | null {
  const n = norm(text);
  if (n.startsWith(q) || n.includes(` ${q}`)) return 0;
  return n.includes(q) ? 1 : null;
}

const best = (scores: (0 | 1 | null)[]) => scores.reduce<0 | 1 | null>((a, s) => (s === null ? a : a === null ? s : (Math.min(a, s) as 0 | 1)), null);

/**
 * Ce que la palette affiche pour une recherche. Sans recherche : les conversations, puis les
 * commandes. Avec : ce qui commence par le texte passe avant ce qui le contient, conversations
 * d'abord à égalité, favoris en tête. « > » ne garde que les commandes.
 */
export function filterPalette<C>(
  query: string,
  conversations: C[],
  commands: PaletteCommand[],
  { name, favorite, max = 50 }: { name: (c: C) => string; favorite: (c: C) => boolean; max?: number }
): PaletteEntry<C>[] {
  const raw = query.trimStart();
  const onlyCommands = raw.startsWith(COMMAND_PREFIX);
  const q = norm((onlyCommands ? raw.slice(COMMAND_PREFIX.length) : raw).trim());
  const convs = onlyCommands ? [] : conversations;
  if (!q) {
    return [
      ...convs.slice(0, max).map((item) => ({ kind: "conversation" as const, item })),
      ...commands.map((item) => ({ kind: "command" as const, item })),
    ];
  }
  const ranked: { entry: PaletteEntry<C>; rank: number }[] = [];
  for (const item of convs) {
    const s = score(name(item), q);
    if (s !== null) ranked.push({ entry: { kind: "conversation", item }, rank: s * 4 + (favorite(item) ? 0 : 1) });
  }
  for (const item of commands) {
    const s = best([item.label, item.group, ...(item.keywords ?? [])].map((t) => score(t, q)));
    if (s !== null) ranked.push({ entry: { kind: "command", item }, rank: s * 4 + 2 });
  }
  // Tri stable : à rang égal, l'ordre de la liste (favoris, à relire, non lues…) est gardé.
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, max).map((r) => r.entry);
}
