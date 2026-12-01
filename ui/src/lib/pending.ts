/**
 * Pastille de l'icône de la zone de notification, comme Teams : une conversation attend
 * tant qu'elle est non lue ou qu'un brouillon est à relire. Une conversation en sourdine
 * non lue ne compte pas (comme la LED du rail Discussions) ; un brouillon compte toujours.
 */
export function pendingCount(
  watchlist: { threadId: string; unread?: boolean; muted?: boolean }[],
  drafts: { threadId: string }[]
): number {
  const ids = new Set(drafts.map((d) => d.threadId));
  for (const c of watchlist) if (c.unread && !c.muted) ids.add(c.threadId);
  return ids.size;
}
