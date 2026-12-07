import type { WatchEntity } from "../types";

export function compareConversationRank(a: WatchEntity, b: WatchEntity): number {
  return (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
    a.displayName.replace(/^#/, "").localeCompare(b.displayName.replace(/^#/, ""), "fr", { sensitivity: "base" });
}

export function compareConversationActivity(a: WatchEntity, b: WatchEntity): number {
  return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || compareConversationRank(a, b);
}
