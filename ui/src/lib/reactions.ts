import type { Reaction, ThreadMessage } from "@/types";

/** Le message une fois ta réaction mise ou retirée : le décompte suit, le tien en plus ou en
 *  moins, les autres inchangés. Pur : testé par ui/tests/reactions.test.ts. */
export function withOwnReaction(x: ThreadMessage, reaction: Reaction, remove: boolean, glyph: string): ThreadMessage {
  const had = x.reactions ?? [];
  const counts = (x.reaction_counts ?? [])
    .map((r) => (r.key !== reaction ? r : { ...r, mine: !remove, count: r.count + (remove ? -1 : r.mine ? 0 : 1) }))
    .filter((r) => r.count > 0);
  if (!remove && x.reaction_counts && !counts.some((r) => r.key === reaction))
    counts.push({ key: reaction, emoji: glyph.startsWith(":") ? "" : glyph, count: 1, mine: true });
  if (remove) return { ...x, reactions: had.filter((r) => r !== reaction), reaction_counts: x.reaction_counts ? counts : undefined };
  return had.includes(reaction) ? x : { ...x, reactions: [...had, reaction], reaction_counts: x.reaction_counts ? counts : undefined };
}

/** Applique ta réaction au message visé, où qu'il soit dans la liste : dans un canal, l'ordre
 *  affiché (réponses sous leur publication) n'est pas celui de la liste. Le message lui-même
 *  d'abord ; si la liste a été relue entre-temps, le même message (id, sinon auteur et texte).
 *  Un seul message est touché. */
export function reactOn(list: ThreadMessage[], m: ThreadMessage, reaction: Reaction, remove: boolean, glyph: string): ThreadMessage[] {
  const same = (x: ThreadMessage) => (m.id && x.id ? m.id === x.id : m.text === x.text && m.sender === x.sender);
  const hit = list.includes(m) ? (x: ThreadMessage) => x === m : same;
  let done = false;
  return list.map((x) => {
    if (done || !hit(x)) return x;
    done = true;
    return withOwnReaction(x, reaction, remove, glyph);
  });
}
