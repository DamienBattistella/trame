import type { MailMessage } from "../types.ts";

/** Ce que la veille des mails sait, partagé entre la veille, le rail et la section Mails. */
export type MailWatchState = {
  /** Fils Prioritaire non lus, à la dernière lecture de la boîte. */
  unread: number;
  /** Boîte lisible (jeton Graph posé par Teams) ; null tant que personne n'a demandé. */
  ready: boolean | null;
  canSend: boolean;
};

let state: MailWatchState = { unread: 0, ready: null, canSend: false };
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

/** Les mails Prioritaire non lus apparus depuis la lecture précédente (rien à la première). */
export function newArrivals(known: Set<string> | null, messages: MailMessage[]): MailMessage[] {
  if (!known) return [];
  return messages.filter((m) => wanted(m) && !known.has(m.id));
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
