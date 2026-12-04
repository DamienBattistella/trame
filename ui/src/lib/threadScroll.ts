/** Suivi du bas du fil : ce qui est arrivé depuis la dernière lecture.
 *  Règle des messageries (Teams, Slack, WhatsApp) : en bas du fil, il suit les arrivées ;
 *  remonté pour lire, il ne bouge pas et compte les nouveaux messages, à rejoindre d'un clic. */

export type Arrival = { mine: boolean };

/** Messages ajoutés à la fin du fil entre deux lectures (clés stables, dans l'ordre du fil).
 *  null : le fil a changé autrement (autre conversation, relecture complète sans repère commun). */
export function arrivals<T extends Arrival>(before: readonly string[], after: readonly string[], messages: readonly T[]): T[] | null {
  if (!before.length) return null;
  const last = before[before.length - 1];
  const at = after.lastIndexOf(last);
  if (at < 0) return null;
  return messages.slice(at + 1);
}

/** Nouveaux messages des autres, à signaler à qui lit plus haut. */
export function unseenCount(added: readonly Arrival[]): number {
  return added.filter((m) => !m.mine).length;
}

/** Libellé du bouton de retour en bas. */
export function jumpLabel(unseen: number): string {
  if (unseen <= 0) return "Aller au dernier message";
  return unseen === 1 ? "1 nouveau message" : `${unseen > 99 ? "99+" : unseen} nouveaux messages`;
}
