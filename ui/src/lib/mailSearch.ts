import type { MailMessage } from "../types.ts";

/** Attente après la dernière frappe : Outlook n'est pas interrogé à chaque lettre. */
export const SEARCH_DELAY_MS = 450;
/** Le plus de mails qu'une recherche d'Outlook rend. */
export const SEARCH_MAX = 50;
/** En dessous, seuls les mails déjà lus sont filtrés : deux lettres trouveraient toute la boîte. */
const SEARCH_MIN = 3;
const KEEP_MS = 60_000;
const KEEP = 20;

/** Ce qui part à Outlook pour ce texte ; null : trop court pour une recherche dans toute la boîte. */
export function outlookQuery(text: string): string | null {
  const q = text.replace(/["\\]/g, " ").trim().replace(/\s+/g, " ").slice(0, 200);
  return q.length >= SEARCH_MIN ? q : null;
}

/** Une ligne par fil trouvé, le plus récent d'abord, sans les fils que la liste montre déjà. */
export function outlookRows(found: readonly MailMessage[], shown: readonly MailMessage[]): MailMessage[] {
  const seen = new Set(shown.map((m) => m.conversationId));
  return [...found]
    .sort((a, b) => (b.received?.getTime() ?? 0) - (a.received?.getTime() ?? 0))
    .filter((m) => {
      if (!m.conversationId || m.draft || seen.has(m.conversationId)) return false;
      seen.add(m.conversationId);
      return true;
    });
}

/** Les dernières recherches, gardées une minute : effacer une lettre puis la remettre ne redemande rien. */
export function searchMemory(now: () => number = Date.now) {
  const kept = new Map<string, { messages: MailMessage[]; at: number }>();
  return {
    get(query: string): MailMessage[] | null {
      const hit = kept.get(query);
      return hit && now() - hit.at < KEEP_MS ? hit.messages : null;
    },
    set(query: string, messages: MailMessage[]) {
      kept.delete(query);
      kept.set(query, { messages, at: now() });
      if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
    },
    /** Un geste fait sur un mail trouvé vaut pour toutes les recherches gardées ; une recherche vidée est oubliée. */
    change(fn: (messages: MailMessage[]) => MailMessage[]) {
      for (const [query, hit] of kept) {
        const messages = fn(hit.messages);
        if (hit.messages.length && !messages.length) kept.delete(query);
        else kept.set(query, { ...hit, messages });
      }
    },
  };
}
