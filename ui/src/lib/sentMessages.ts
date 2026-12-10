import type { MessageRef, PendingFile, ThreadMessage } from "@/types";

/** Ce qu'il faut pour (re)faire un envoi : gardé tant que son issue n'est pas sûre. */
export interface SendJob {
  text: string;
  files: PendingFile[];
  replyTo: MessageRef | null;
  mentions: string[];
  /** Réponse proposée envoyée telle quelle (ou retouchée) : retirée une fois partie. */
  draftId?: string | null;
}

/** Un message envoyé d'ici, montré dans le fil tant que Teams ne l'a pas rendu. Il y entre
 *  dès le clic sur Envoyer (« Envoi… ») : l'utilisateur n'attend jamais Teams. */
export interface SentLocally {
  /** Repère de cet envoi (Réessayer, Remettre dans la zone de saisie, Retirer). */
  id?: string;
  /** Issue pas encore sûre : en cours, refusé, ou peut-être parti. Absent : parti. */
  state?: "sending" | "failed" | "uncertain";
  /** La raison d'un refus, telle que le moteur l'a dite. */
  error?: string;
  /** De quoi le refaire, tant qu'il n'est pas parti à coup sûr. */
  job?: SendJob;
  /** Pas encore parti : il part à cette heure (ms) et s'annule jusque-là (« Annuler l'envoi »). */
  holdUntil?: number;
  /** Le texte remis à Teams, dès que l'envoi l'a pris : avant, une retouche change le message lui-même. */
  sentText?: string;
  /** Identifiant confirmé par le service de chat lors de l’envoi. */
  messageId?: string;
  /** Retouche faite (↑) après que le texte est parti : montrée tout de suite, envoyée comme
   *  modification dès que Teams rend le message. */
  pendingEdit?: string;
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
/** Un envoi encore en cours, refusé ou incertain reste montré tant que l'utilisateur n'a pas
 *  décidé : il ne s'efface pas avec le temps. Parti, il cède la place après SENT_TTL_MS. */
const expired = (s: SentLocally, now: number) => !s.state && now - s.at > SENT_TTL_MS;

export function withSent(
  read: ThreadMessage[],
  sent: SentLocally[],
  now: number
): { messages: ThreadMessage[]; waiting: SentLocally[]; matched: { sent: SentLocally; real: ThreadMessage }[] } {
  const real = read.filter((m) => !m.local);
  const taken = new Set<number>();
  const waiting: SentLocally[] = [];
  const matched: { sent: SentLocally; real: ThreadMessage }[] = [];
  for (const s of sent) {
    if (expired(s, now)) continue;
    // Refusé : rien n'est parti, aucun message du fil ne peut être celui-ci.
    if (s.state === "failed" || s.state === "sending" || (s.pendingEdit && !s.messageId)) {
      waiting.push(s);
      continue;
    }
    if (s.messageId) {
      const hit = real.findIndex((m, i) => m.id === s.messageId && m.mine && !taken.has(i));
      if (hit >= 0) {
        taken.add(hit);
        matched.push({ sent: s, real: real[hit] });
      } else {
        waiting.push(s);
      }
      continue;
    }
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
    if (hit >= 0) {
      taken.add(hit);
      matched.push({ sent: s, real: real[hit] });
    }
    else waiting.push(s);
  }
  return { messages: [...real, ...waiting.map(shown)], waiting, matched };
}

const shown = (s: SentLocally): ThreadMessage =>
  s.state || s.id
    ? { ...s.message, ...(s.id ? { sendId: s.id } : {}), ...(s.state ? { sendState: s.state } : {}), ...(s.error ? { sendError: s.error } : {}), ...(s.holdUntil ? { sendHoldUntil: s.holdUntil } : {}), ...(s.pendingEdit ? { text: s.pendingEdit, edited: true } : {}) }
    : s.message;

/** Attend l'heure de départ d'un envoi retenu (« Annuler l'envoi »), sans dépasser : rend
 *  `false` s'il a été annulé entre-temps. « Envoyer maintenant » (holdUntil retiré) l'abrège. */
export async function waitHold(threadId: string, id: string, now: () => number = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
  for (;;) {
    const s = sentById(threadId, id);
    if (!s?.job) return false;
    const left = (s.holdUntil ?? 0) - now();
    if (left <= 0) return true;
    await sleep(Math.min(250, left));
  }
}

// Par conversation, en mémoire : quitter le fil et y revenir ne perd pas le message à peine parti.
const store = new Map<string, SentLocally[]>();

export const sentIn = (threadId: string): SentLocally[] => store.get(threadId) ?? [];

export function keepSent(threadId: string, sent: SentLocally[], now: number = Date.now()): void {
  if (sent.length) store.set(threadId, sent);
  else store.delete(threadId);
  // Les autres conversations ne gardent pas indéfiniment une image jamais relue.
  for (const [id, list] of store) {
    const live = list.filter((s) => !expired(s, now));
    if (!live.length) store.delete(id);
    else if (live.length !== list.length) store.set(id, live);
  }
}

// Qui suit les envois d'ici : la conversation ouverte se redessine quand l'issue d'un envoi
// arrive, même lancé avant d'y revenir.
const listeners = new Set<(threadId: string) => void>();
export function onSentChange(cb: (threadId: string) => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** Change (ou retire, avec `null`) un envoi d'ici. Sans effet s'il n'y est plus : Teams l'a
 *  déjà rendu, c'est la meilleure preuve. */
export function updateSent(threadId: string, id: string, patch: Partial<SentLocally> | null, now: number = Date.now()): SentLocally | null {
  const list = sentIn(threadId);
  const at = list.findIndex((s) => s.id === id);
  if (at < 0) return null;
  const next = patch ? { ...list[at], ...patch } : null;
  if (next) for (const k of Object.keys(patch!) as (keyof SentLocally)[]) if (patch![k] === undefined) delete next[k];
  keepSent(threadId, next ? list.map((s, i) => (i === at ? next : s)) : list.filter((_, i) => i !== at), now);
  for (const cb of listeners) cb(threadId);
  return next;
}

/** Ajoute un envoi d'ici, en cours, à la suite de ceux de la conversation. */
export function addSent(threadId: string, s: SentLocally, now: number = Date.now()): void {
  keepSent(threadId, [...sentIn(threadId), s], now);
  for (const cb of listeners) cb(threadId);
}

export const sentById = (threadId: string, id: string): SentLocally | null => sentIn(threadId).find((s) => s.id === id) ?? null;

export function latestFailedSend(threadId: string): SentLocally | null {
  const list = sentIn(threadId);
  for (let i = list.length - 1; i >= 0; i--) {
    const send = list[i];
    if (send.state === "failed" && send.id && send.job) return send;
  }
  return null;
}

export function beginSendRetry(threadId: string, id: string, force: boolean): boolean {
  const send = sentById(threadId, id);
  if (!send?.job || send.state !== (force ? "uncertain" : "failed")) return false;
  return Boolean(updateSent(threadId, id, { state: "sending", error: undefined, at: Date.now() }));
}

// Les envois d'une même conversation partent dans l'ordre, un par un : le suivant attend
// l'issue du précédent (réussi ou non). Deux conversations ne s'attendent pas : le moteur,
// qui pilote une seule page Teams, les fait passer l'une après l'autre.
const chains = new Map<string, Promise<void>>();
export function queueSend(threadId: string, run: () => Promise<void>): Promise<void> {
  const next = (chains.get(threadId) ?? Promise.resolve()).then(run).catch(() => {});
  chains.set(threadId, next);
  void next.then(() => {
    if (chains.get(threadId) === next) chains.delete(threadId);
  });
  return next;
}

/** Retouche (↑) d'un message envoyé d'ici, encore dans le fil en local. Pas encore remis à
 *  Teams : le message lui-même change (texte envoyé, texte cherché à la relecture). Déjà remis :
 *  la retouche est gardée (`pendingEdit`), montrée tout de suite et envoyée comme modification
 *  dès que Teams rend le message ; un renvoi (Réessayer) part avec le nouveau texte. Rend
 *  `false` si l'envoi n'est plus là (Teams l'a déjà rendu). */
export function retouchSent(threadId: string, id: string, text: string): "changed" | "pending" | false {
  const s = sentById(threadId, id);
  if (!s?.job || s.state === "failed" || s.state === "uncertain" || (!s.state && !s.messageId)) return false;
  if (s.sentText === undefined) {
    updateSent(threadId, id, { job: { ...s.job, text }, message: { ...s.message, text } });
    return "changed";
  }
  updateSent(threadId, id, { pendingEdit: text, job: { ...s.job, text } });
  return "pending";
}

/** Le message à retoucher par ↑ : ton dernier envoi d'ici, s'il est seul en fin de fil,
 *  du texte simple (sans fichier, citation ni mention) et pas refusé. */
export function retouchable(threadId: string): SentLocally | null {
  const list = sentIn(threadId);
  const last = list[list.length - 1];
  if (!last?.id || !last.job || last.state === "failed" || last.state === "uncertain" || (!last.state && !last.messageId)) return null;
  const j = last.job;
  return j.text.trim() && !j.files.length && !j.replyTo && !j.mentions.length ? last : null;
}
