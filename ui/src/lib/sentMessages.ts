import type { ThreadMessage } from "@/types";

/** Un message envoyé d'ici, montré dans le fil tant que Teams ne l'a pas rendu. */
export interface SentLocally {
  message: ThreadMessage;
  /** Noms des fichiers partis avec lui. */
  names: string[];
  /** Dernier message du fil relu avant l'envoi (`null` : fil vide, `undefined` : fil pas encore lu). */
  after: string | null | undefined;
  /** Combien de messages de suite portaient ce repère en fin de fil (sans identifiant, deux
   *  « ok » se confondent : ceux en plus à la relecture sont arrivés après). */
  afterRun?: number;
  at: number;
}

/** Au-delà, un message jamais retrouvé dans le fil n'y est plus montré en double. */
export const SENT_TTL_MS = 5 * 60 * 1000;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const lower = (s: string) => s.trim().toLowerCase();

/** Repère d'un message relu, pour retrouver « ce qui est arrivé après lui ». */
export const anchorOf = (m: ThreadMessage): string => (m.id ? `id:${m.id}` : `${m.sender}|${squash(m.text).slice(0, 80)}`);

/** Le repère à garder au moment d'envoyer : le dernier message que Teams a rendu. */
export function lastRead(messages: ThreadMessage[] | null): string | null | undefined {
  if (messages === null) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) if (!messages[i].local) return anchorOf(messages[i]);
  return null;
}

/** Longueur de la série de messages relus, en fin de fil, qui portent ce repère. */
export function trailingRun(messages: ThreadMessage[] | null, anchor: string | null | undefined): number {
  if (!messages || typeof anchor !== "string") return 0;
  const real = messages.filter((m) => !m.local);
  let n = 0;
  for (let i = real.length - 1; i >= 0 && anchorOf(real[i]) === anchor; i--) n++;
  return n;
}

const pieces = (m: ThreadMessage) => (m.files?.length ?? 0) + (m.images?.length ?? 0);

/** Ce message relu est-il, à coup sûr, celui envoyé d'ici ? Avec des fichiers, leurs noms
 *  font foi ; sinon le texte, aux espaces près. */
function same(real: ThreadMessage, sent: SentLocally): boolean {
  if (sent.names.length) {
    const got = (real.files ?? []).map((f) => lower(f.name));
    if (sent.names.every((n) => got.includes(lower(n)))) return true;
    // Une image collée telle quelle par Teams n'a pas de nom : le compte suffit, à texte égal.
    return pieces(real) >= sent.names.length && squash(real.text) === squash(sent.message.text);
  }
  return squash(real.text) === squash(sent.message.text);
}

/** Le fil à afficher : ce que Teams a rendu, suivi des messages envoyés d'ici qu'il n'a
 *  pas encore rendus. Un message envoyé disparaît dès que le sien est dans le fil, pour ne
 *  jamais paraître deux fois ; il n'est plus effacé par une relecture qui ne l'a pas encore.
 *  Rend aussi ceux qui restent en attente. */
export function withSent(read: ThreadMessage[], sent: SentLocally[], now: number): { messages: ThreadMessage[]; waiting: SentLocally[] } {
  const real = read.filter((m) => !m.local);
  const taken = new Set<number>();
  const waiting: SentLocally[] = [];
  for (const s of sent) {
    if (now - s.at > SENT_TTL_MS) continue;
    // Seuls tes messages arrivés après le repère peuvent être celui-ci.
    let from = 0;
    let known = s.after === null;
    if (typeof s.after === "string") {
      for (let i = real.length - 1; i >= 0; i--) {
        if (anchorOf(real[i]) === s.after) {
          // Série plus longue qu'à l'envoi : les messages en plus sont arrivés après.
          let run = 1;
          while (i - run >= 0 && anchorOf(real[i - run]) === s.after) run++;
          from = i + 1 - Math.max(0, run - Math.max(1, s.afterRun ?? 1));
          known = true;
          break;
        }
      }
    }
    if (!known) from = Math.max(0, real.length - 10);
    const free = (i: number) => i >= from && real[i].mine && !taken.has(i);
    let hit = real.findIndex((m, i) => free(i) && same(m, s));
    // Teams peut réécrire le texte (mention, lien, emoji) : un message à toi arrivé après
    // le repère et que rien d'autre n'explique est celui-ci, s'il porte autant de pièces
    // jointes. Un autre de tes messages (mode Auto, tapé dans Teams) ne passe pas pour la capture.
    if (hit < 0 && known) hit = real.findIndex((m, i) => free(i) && pieces(m) >= s.names.length && (s.names.length > 0 || pieces(m) === 0));
    if (hit >= 0) taken.add(hit);
    else waiting.push(s);
  }
  return { messages: [...real, ...waiting.map((s) => s.message)], waiting };
}

// Par conversation, en mémoire : quitter le fil et y revenir ne perd pas le message à peine parti.
const store = new Map<string, SentLocally[]>();

export const sentIn = (threadId: string): SentLocally[] => store.get(threadId) ?? [];

export function keepSent(threadId: string, sent: SentLocally[], now: number = Date.now()): void {
  if (sent.length) store.set(threadId, sent);
  else store.delete(threadId);
  // Les autres conversations ne gardent pas indéfiniment une image jamais relue.
  for (const [id, list] of store) {
    const live = list.filter((s) => now - s.at <= SENT_TTL_MS);
    if (!live.length) store.delete(id);
    else if (live.length !== list.length) store.set(id, live);
  }
}
