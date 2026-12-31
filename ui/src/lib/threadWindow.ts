// Ouvrir un fil SUR un message (résultat de recherche, message enregistré ou épinglé, ligne
// d'activité) : une fenêtre de messages autour de lui, puis la suite dans les deux sens
// (docs/teams-web-api.md § 23). Fonctions pures, testées dans tests/threadWindow.test.ts.
import type { MessageHit, ThreadMessage } from "../types";

/** Où reprendre pour continuer : repère à redemander au moteur ; null : plus rien de ce côté. */
export type ThreadWindow = { anchor: string; older: string | null; newer: string | null };

export type WindowPage = { messages: ThreadMessage[]; older: string | null; newer: string | null };

/** Le fil affiché contient-il ce message ? */
export function hasMessage(messages: readonly ThreadMessage[] | null, id: string | null | undefined): boolean {
  return Boolean(id) && (messages ?? []).some((m) => m.id === id);
}

/** Faut-il demander une fenêtre ? Seulement pour un résultat qui porte l'id de son message,
 *  absent du fil chargé, une fois l'historique lu, et une seule fois par résultat. */
export function needsWindow(o: { messageId: string | null | undefined; messages: readonly ThreadMessage[] | null; historyReady: boolean; windowed: boolean; tried: boolean }): boolean {
  return Boolean(o.messageId) && o.historyReady && !o.windowed && !o.tried && !hasMessage(o.messages, o.messageId);
}

/** Une fenêtre vient d'être lue autour de `anchor`. null : rien à montrer (le fil reste tel quel). */
export function openWindow(anchor: string, page: WindowPage): { messages: ThreadMessage[]; window: ThreadWindow } | null {
  if (!page.messages.length) return null;
  return { messages: dedupe(page.messages), window: { anchor, older: page.older, newer: page.newer } };
}

function dedupe(messages: readonly ThreadMessage[]): ThreadMessage[] {
  const seen = new Set<string>();
  return messages.filter((m) => {
    if (!m.id) return true;
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

/** Des messages plus anciens arrivent : placés avant, sans doublon. Une page qui n'apporte
 *  rien ferme ce côté (pas de boucle sur un repère qui n'avance pas). */
export function mergeOlder(messages: readonly ThreadMessage[], window: ThreadWindow, page: WindowPage): { messages: ThreadMessage[]; window: ThreadWindow } {
  const known = new Set(messages.map((m) => m.id).filter(Boolean));
  const fresh = dedupe(page.messages).filter((m) => !m.id || !known.has(m.id));
  const older = fresh.length && page.older !== window.older ? page.older : null;
  return { messages: [...fresh, ...messages], window: { ...window, older } };
}

/** Des messages plus récents arrivent : placés après, sans doublon. */
export function mergeNewer(messages: readonly ThreadMessage[], window: ThreadWindow, page: WindowPage): { messages: ThreadMessage[]; window: ThreadWindow } {
  const known = new Set(messages.map((m) => m.id).filter(Boolean));
  const fresh = dedupe(page.messages).filter((m) => !m.id || !known.has(m.id));
  const newer = fresh.length && page.newer !== window.newer ? page.newer : null;
  return { messages: [...messages, ...fresh], window: { ...window, newer } };
}

/** La fenêtre a rejoint le présent : plus rien de plus récent à lire, le fil redevient vivant. */
export function atPresent(window: ThreadWindow | null): boolean {
  return window !== null && window.newer === null;
}

/** Combien de messages relire pour que le fil vivant contienne encore le message ouvert. */
export function liveSpan(shown: number, page: number, max: number): number {
  return Math.max(page, Math.min(max, shown + page));
}

/** Un message à ouvrir qui ne vient pas de la recherche (activité, enregistré, épinglé) : la même
 *  forme qu'un résultat, sans extrait surligné. null sans conversation ou sans id de message. */
export function jumpHit(o: { threadId: string | null; messageId: string | null | undefined; conversation?: string; sender?: string; text?: string; mine?: boolean }): MessageHit | null {
  if (!o.threadId || !o.messageId) return null;
  const text = (o.text ?? "").trim();
  return { threadId: o.threadId, conversation: o.conversation ?? "", sender: o.sender ?? "", at: "", mine: Boolean(o.mine), text, excerpt: text, match: null, links: [], messageId: o.messageId };
}

/** Position du message cité dans le fil affiché : par son id quand Teams le donne ; sans id, le
 *  message du même auteur, plus haut que la réponse, dont le texte commence par l'extrait cité
 *  (Teams le coupe et le met sur une ligne). -1 : pas dans le fil chargé. */
export function quotedIndex(shown: readonly ThreadMessage[], from: number, quote: { id?: string | null; sender: string; text: string }): number {
  if (quote.id) return shown.findIndex((m) => m.id === quote.id);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const excerpt = flat(quote.text).replace(/\s*(…|\.{3})$/, "");
  if (!excerpt) return -1;
  for (let i = Math.min(from, shown.length) - 1; i >= 0; i--) {
    if (shown[i].sender === quote.sender && flat(shown[i].text).startsWith(excerpt)) return i;
  }
  return -1;
}

/** Position du message trouvé dans le fil affiché : par son id quand le résultat en porte un,
 *  sinon par son texte et son auteur (le plus récent s'il revient). -1 : absent. */
export function foundIndex(shown: readonly ThreadMessage[], found: MessageHit | null, fold: (s: string) => string): number {
  if (!found) return -1;
  if (found.messageId) {
    const at = shown.findIndex((m) => m.id === found.messageId);
    if (at >= 0) return at;
  }
  const text = fold(found.text);
  if (!text) return -1;
  for (let i = shown.length - 1; i >= 0; i--) {
    if (fold(shown[i].text) === text && (shown[i].sender === found.sender || shown[i].mine === found.mine)) return i;
  }
  return -1;
}
