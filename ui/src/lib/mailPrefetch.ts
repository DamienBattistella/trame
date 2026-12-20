import type { MailMessage } from "../types.ts";

/** Non lus lus d'avance, en tête de liste. Peu : un fil peut demander des dizaines d'appels à Outlook. */
export const PREFETCH_UNREAD = 4;
/** Attente avant de commencer : l'utilisateur qui parcourt la liste passe d'abord. */
export const PREFETCH_DELAY_MS = 400;
/** Après un refus d'Outlook (connexion, limite), aucune lecture d'avance pendant ce temps. */
export const PREFETCH_PAUSE_MS = 5 * 60_000;

export type PrefetchTarget = { conversationId: string; key: string };

/**
 * Les fils à lire d'avance, dans l'ordre : le suivant de la liste, puis les premiers non lus.
 * `rows` : une ligne par fil, son dernier mail. `tried` : les clés déjà demandées ; la clé change
 * quand un mail arrive, le fil est alors redemandé une fois, jamais en boucle.
 */
export function prefetchTargets(
  rows: readonly MailMessage[], open: string | null, cached: { has(conversationId: string): boolean }, tried: ReadonlySet<string>,
): PrefetchTarget[] {
  const at = open ? rows.findIndex((m) => m.conversationId === open) : -1;
  const next = at >= 0 ? rows.slice(at + 1, at + 2) : [];
  const unread = rows.filter((m) => !m.read && !m.draft && m.conversationId !== open).slice(0, PREFETCH_UNREAD);
  const out = new Map<string, PrefetchTarget>();
  for (const m of [...next, ...unread]) {
    const key = `${m.conversationId}\n${m.id}`;
    if (m.conversationId && !cached.has(m.conversationId) && !tried.has(key)) out.set(m.conversationId, { conversationId: m.conversationId, key });
  }
  return [...out.values()];
}

/**
 * Lit les fils un par un. S'arrête dès que `stopped` le dit (l'utilisateur a ouvert un fil) ou au
 * premier refus : le fil refusé pourra être redemandé. Rend false sur un refus.
 */
export async function runPrefetch(
  targets: readonly PrefetchTarget[], tried: Set<string>, stopped: () => boolean, read: (conversationId: string) => Promise<boolean>,
): Promise<boolean> {
  for (const { conversationId, key } of targets) {
    if (stopped()) return true;
    tried.add(key);
    if (!(await read(conversationId).catch(() => false))) {
      tried.delete(key);
      return false;
    }
  }
  return true;
}
