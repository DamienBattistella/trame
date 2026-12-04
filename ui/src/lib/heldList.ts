/** Coyote time sur les listes (Discussions, Mails) : tant que la souris s'y active, les lignes
 *  ne bougent pas sous elle. Un message reçu qui ferait remonter une conversation, une
 *  conversation nouvelle ou qui s'en va : tout attend la fin du gel, et le clic tombe sur la
 *  ligne visée. Le contenu des lignes (non-lu, aperçu, heure) se met à jour sur place. */

/** Délai après le dernier mouvement de la souris sur la liste. */
export const HOLD_MS = 1200;
/** Après avoir quitté la liste : le temps d'y revenir. */
export const LEAVE_MS = 600;
/** Gel continu au plus : au-delà, la liste se remet à jour une fois, même si la souris bouge. */
export const MAX_HOLD_MS = 8000;

/** La liste à montrer pendant un gel : les lignes déjà affichées, à la même place, avec leur
 *  contenu à jour ; une ligne partie reste (telle qu'elle était), une nouvelle attend. */
export function holdOrder<T>(shown: T[], next: T[], key: (t: T) => string): T[] {
  const fresh = new Map(next.map((t) => [key(t), t]));
  return shown.map((t) => fresh.get(key(t)) ?? t);
}

/** Quand finit le gel, après un mouvement à `now` : `HOLD_MS` plus tard, sans que le gel
 *  commencé à `since` dépasse `MAX_HOLD_MS` (0 : il faut dégeler tout de suite). */
export function holdEnd(now: number, since: number, ms = HOLD_MS): number {
  if (since && now - since >= MAX_HOLD_MS) return 0;
  return now + ms;
}
