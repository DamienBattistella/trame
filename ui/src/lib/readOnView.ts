/** Lu = vu. Une conversation est lue quand son dernier message est vraiment sous les yeux : fil à
 *  jour, en bas, fenêtre de Trame au premier plan. La règle est relue à chaque changement de l'un
 *  des trois : revenir sur Trame ou redescendre en bas du fil suffit, sans autre geste. */

export interface ThreadView {
  /** Le dernier message de la conversation est chargé et affiché (pas une fenêtre plus ancienne). */
  latest: boolean;
  atBottom: boolean;
  focused: boolean;
}

export const inView = (v: ThreadView): boolean => v.latest && v.atBottom && v.focused;

/** Refusé par Teams, ou repassé en non-lu pour le même message : deux essais de plus, espacés,
 *  puis plus rien tant que l'utilisateur ne revient pas devant la conversation. */
export const READ_RETRY_MS = [30_000, 120_000];

/** Quand marquer comme lu, sans jamais insister auprès de Teams pour un même message. */
export class ReadMarker {
  private tried: { key: string; at: number; times: number } | null = null;

  /** Délai avant de marquer `key` (le dernier message) comme lu ; null : rien à faire. */
  wait(view: ThreadView, unread: boolean, key: string, now: number): number | null {
    if (!inView(view)) {
      this.tried = null;
      return null;
    }
    if (!unread) return null;
    if (this.tried?.key !== key) return 0;
    const pause = READ_RETRY_MS[this.tried.times - 1];
    return pause === undefined ? null : Math.max(0, this.tried.at + pause - now);
  }

  started(key: string, now: number): void {
    this.tried = { key, at: now, times: this.tried?.key === key ? this.tried.times + 1 : 1 };
  }
}

type Row = { threadId: string; unread?: boolean; lastPreviewMessageId?: string | null };

/** L'état pendant que Teams confirme : les conversations de `reading` (avec leur dernier message au
 *  moment du geste) ne sont plus montrées non lues, même si le moteur les dit encore ainsi. Un
 *  message arrivé depuis, lui, se voit. */
export function withReading<S extends { watchlist: Row[] }>(s: S, reading: ReadonlyMap<string, string | null>): S {
  if (!reading.size) return s;
  const hide = (w: Row) => w.unread && reading.has(w.threadId) && reading.get(w.threadId) === (w.lastPreviewMessageId ?? null);
  if (!s.watchlist.some(hide)) return s;
  return { ...s, watchlist: s.watchlist.map((w) => (hide(w) ? { ...w, unread: false } : w)) };
}
