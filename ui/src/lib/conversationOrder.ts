import type { WatchEntity } from "../types";

export function compareConversationRank(a: WatchEntity, b: WatchEntity): number {
  return (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
    a.displayName.replace(/^#/, "").localeCompare(b.displayName.replace(/^#/, ""), "fr", { sensitivity: "base" });
}

export function compareConversationActivity(a: WatchEntity, b: WatchEntity): number {
  return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || compareConversationRank(a, b);
}

/**
 * L'ordre de la palette Ctrl+K : favoris (dans l'ordre choisi), discussions de la plus récente à la
 * plus ancienne, puis archivées. Le même partout, que Discussions soit ouvert ou non.
 */
export function paletteOrder(conversations: WatchEntity[], favorites: string[], archived: Record<string, unknown>): WatchEntity[] {
  const place = new Map(favorites.map((id, i) => [id, i]));
  const group = (c: WatchEntity) => (c.threadId in archived ? 2 : place.has(c.threadId) ? 0 : 1);
  return [...conversations].sort((a, b) => {
    const g = group(a);
    if (g !== group(b)) return g - group(b);
    return g === 0 ? place.get(a.threadId)! - place.get(b.threadId)! : g === 1 ? compareConversationActivity(a, b) : compareConversationRank(a, b);
  });
}
