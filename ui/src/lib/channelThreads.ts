// Fil d'un canal d'équipe : chaque réponse vient sous sa publication, comme dans Teams.
import type { ThreadMessage } from "@/types";

/** Publications dans l'ordre du fil, chacune suivie de ses réponses (dans leur ordre). Une réponse
 *  dont la publication n'est pas dans le fil lu reste à sa place. `reply[i]` : message i est une
 *  réponse placée sous sa publication. */
export function threadOrder(messages: ThreadMessage[]): { messages: ThreadMessage[]; reply: boolean[] } {
  const ids = new Set(messages.map((m) => m.id).filter(Boolean) as string[]);
  const under = new Map<string, ThreadMessage[]>();
  for (const m of messages) {
    const root = m.thread_root;
    if (root && ids.has(root) && root !== m.id) under.set(root, [...(under.get(root) ?? []), m]);
  }
  const out: ThreadMessage[] = [];
  const reply: boolean[] = [];
  for (const m of messages) {
    const root = m.thread_root;
    if (root && ids.has(root) && root !== m.id) continue; // placée sous sa publication
    out.push(m);
    reply.push(false);
    for (const r of (m.id && under.get(m.id)) || []) {
      out.push(r);
      reply.push(true);
    }
  }
  return { messages: out, reply };
}
