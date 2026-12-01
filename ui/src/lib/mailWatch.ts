import type { MailMessage, MailPerson } from "../types.ts";

/** Une lecture de la boîte au plus toutes les 3 min, veille et section Mails confondues. */
export const READ_MS = 3 * 60_000;

/** Ce que Trame sait de la boîte, partagé entre la veille, le rail et la section Mails : une seule boîte. */
export type MailWatchState = {
  /** Fils Prioritaire non lus, à la dernière lecture de la boîte. */
  unread: number;
  /** Boîte lisible (jeton Graph posé par Teams) ; null tant que personne n'a demandé. */
  ready: boolean | null;
  canSend: boolean;
  /** La dernière boîte lue, par la veille ou par la section Mails ; null tant que personne ne l'a lue. */
  inbox: MailMessage[] | null;
  me: MailPerson | null;
  /** Heure de cette lecture (ms), 0 avant la première. */
  readAt: number;
  /** Compte les gestes faits ici (lu, archive) : une lecture partie avant un geste ne doit pas l'écraser. */
  gen: number;
};

let state: MailWatchState = { unread: 0, ready: null, canSend: false, inbox: null, me: null, readAt: 0, gen: 0 };
const subscribers = new Set<() => void>();

export const mailWatchState = () => state;
export function setMailWatch(patch: Partial<MailWatchState>) {
  state = { ...state, ...patch };
  for (const f of subscribers) f();
}
export function subscribeMailWatch(f: () => void) {
  subscribers.add(f);
  return () => {
    subscribers.delete(f);
  };
}

const wanted = (m: MailMessage) => !m.read && m.focused && !m.draft;

/** Nombre de fils Prioritaire qui ont au moins un mail non lu. */
export const unreadFocused = (messages: MailMessage[]) => new Set(messages.filter(wanted).map((m) => m.conversationId || m.id)).size;

/**
 * Publie une boîte qui vient d'être lue (veille ou section Mails) : liste, compteur et heure.
 * `gen` est le compteur de gestes relevé avant la lecture : s'il a bougé entre-temps, la lecture
 * est abandonnée (elle ferait revenir un mail tout juste archivé) et la fonction rend false.
 */
export function setMailInbox(messages: MailMessage[], me: MailPerson | null, canSend: boolean, gen?: number, now = Date.now()): boolean {
  if (gen !== undefined && gen !== state.gen) return false;
  setMailWatch({ inbox: messages, me: me && (me.address || me.name) ? me : state.me, canSend, unread: unreadFocused(messages), ready: true, readAt: now });
  return true;
}

/** Un geste fait ici (lu, archive) : part de la liste du moment, pas de celle d'un rendu passé, sans modifier les mails en place. */
export function changeMailInbox(change: (list: MailMessage[]) => MailMessage[]): MailMessage[] | null {
  if (!state.inbox) return null;
  const next = change(state.inbox);
  setMailWatch({ inbox: next, unread: unreadFocused(next), gen: state.gen + 1 });
  return next;
}

/**
 * Les fils gardés en mémoire qui ne sont plus à jour : la boîte montre dans leur conversation
 * un mail qu'ils n'ont pas. Seuls ceux-là sont à relire, les autres restent.
 */
export function staleThreads(inbox: MailMessage[], cached: Iterable<[string, { messages: MailMessage[] }]>): string[] {
  const out: string[] = [];
  for (const [conv, thread] of cached) {
    const ids = new Set(thread.messages.map((m) => m.id));
    if (inbox.some((m) => (m.conversationId || m.id) === conv && !ids.has(m.id))) out.push(conv);
  }
  return out;
}

const receivedAt = (m: MailMessage) => (m.received ? m.received.getTime() : 0);
/** La date de réception la plus récente d'une lecture (0 si aucune). */
export const newestReceived = (messages: MailMessage[]) => messages.reduce((max, m) => Math.max(max, receivedAt(m)), 0);

/**
 * Les mails Prioritaire non lus apparus depuis la lecture précédente (rien à la première).
 * `since` : la date du mail le plus récent déjà vu ; un vieux mail qui rentre dans la fenêtre
 * des 50 derniers (après un archivage) n'est pas une arrivée.
 */
export function newArrivals(known: Set<string> | null, messages: MailMessage[], since = 0): MailMessage[] {
  if (!known) return [];
  return messages.filter((m) => wanted(m) && !known.has(m.id) && receivedAt(m) >= since);
}

/** Une seule notification pour une arrivée : l'expéditeur et l'objet, ou le compte et les noms. */
export function arrivalNotice(fresh: MailMessage[]): { title: string; body: string } | null {
  if (!fresh.length) return null;
  const name = (m: MailMessage) => m.from.name || m.from.address || "Inconnu";
  if (fresh.length === 1) return { title: `Mail de ${name(fresh[0])}`, body: fresh[0].subject || "(sans objet)" };
  const names = [...new Set(fresh.map(name))];
  return {
    title: `${fresh.length} nouveaux mails`,
    body: names.length > 3 ? `${names.slice(0, 3).join(", ")} et ${names.length - 3} autre${names.length - 3 > 1 ? "s" : ""}` : names.join(", "),
  };
}
