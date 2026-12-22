// Palette Ctrl+K : les conversations et les commandes de l'application, dans une seule liste.
import type { ComponentType } from "react";

/** Une action de la palette ; `keys` est le raccourci affiché à côté, s'il y en a un. */
export type PaletteCommand = {
  id: string;
  label: string;
  /** Rubrique affichée à droite : « Aller à », « Conversation », « Agent »… */
  group: string;
  keys?: string[];
  /** Le pictogramme de la commande, le même que sur le bouton qui fait la même chose. */
  icon?: ComponentType<{ className?: string }>;
  /** Autres mots qui la retrouvent (« pause » pour « Mettre l'agent en pause »). */
  keywords?: string[];
  /** Ne sort que si on la cherche : trop nombreuses pour la liste de départ (chaque rubrique des Réglages). */
  searchOnly?: boolean;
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

/** Une recherche à lancer dans une section, avec le texte tapé dans la palette. */
export type PaletteSearch = { id: string; label: (text: string) => string; icon?: PaletteCommand["icon"]; run: (text: string) => void };

/**
 * Ce que la palette affiche pour une recherche. Sans recherche : les premières conversations
 * (`idle`), puis les commandes, sans avoir à tout faire défiler. Avec : ce qui commence par le texte
 * passe avant ce qui le contient, conversations d'abord à égalité, favoris en tête ; les recherches
 * dans les messages et les mails ferment la marche. « > » ne garde que les commandes.
 */
export function filterPalette<C>(
  query: string,
  conversations: C[],
  commands: PaletteCommand[],
  { name, favorite, max = 50, idle = max, searches = [] }: { name: (c: C) => string; favorite: (c: C) => boolean; max?: number; idle?: number; searches?: PaletteSearch[] }
): PaletteEntry<C>[] {
  const raw = query.trimStart();
  const onlyCommands = raw.startsWith(COMMAND_PREFIX);
  const q = norm((onlyCommands ? raw.slice(COMMAND_PREFIX.length) : raw).trim());
  const convs = onlyCommands ? [] : conversations;
  if (!q) {
    return [
      ...convs.slice(0, idle).map((item) => ({ kind: "conversation" as const, item })),
      ...commands.filter((item) => !item.searchOnly).map((item) => ({ kind: "command" as const, item })),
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
  // Tri stable : à rang égal, l'ordre de la liste (favoris, discussions…) est gardé.
  const text = raw.trim();
  return [
    ...ranked.sort((a, b) => a.rank - b.rank).slice(0, max).map((r) => r.entry),
    ...(onlyCommands ? [] : searches).map((s) => ({
      kind: "command" as const,
      item: { id: s.id, label: s.label(text), group: "", icon: s.icon, run: () => s.run(text) },
    })),
  ];
}
