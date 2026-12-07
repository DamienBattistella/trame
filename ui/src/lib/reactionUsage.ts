import { REACTIONS, type Reaction } from "../types.ts";

export type ReactionUsage = Partial<Record<Reaction, number>>;
export const REACTION_USAGE_KEY = "trame.reaction-usage";

export function parseReactionUsage(raw: string | null): ReactionUsage {
  if (!raw) return {};
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!saved || typeof saved !== "object") return {};
  return Object.fromEntries(REACTIONS.flatMap(({ key }) => {
    const count = (saved as Record<string, unknown>)[key];
    return typeof count === "number" && Number.isSafeInteger(count) && count > 0
      ? [[key, count]]
      : [];
  }));
}

export function countReaction(usage: ReactionUsage, reaction: Reaction): ReactionUsage {
  // Teams emploie « yes » ou « yes-toneN » pour les variantes du pouce levé.
  const key = /^yes(?:-tone[1-5])?$/.test(reaction) ? "like" : reaction;
  if (!REACTIONS.some((entry) => entry.key === key)) return usage;
  const count = usage[key] ?? 0;
  return { ...usage, [key]: Math.min(count + 1, Number.MAX_SAFE_INTEGER) };
}

export function quickReactionsByUsage(usage: ReactionUsage): typeof REACTIONS {
  // Le tri stable conserve l'ordre par défaut à fréquence égale.
  return [...REACTIONS].sort((a, b) => (usage[b.key] ?? 0) - (usage[a.key] ?? 0));
}
