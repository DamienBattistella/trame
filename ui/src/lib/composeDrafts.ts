import type { MessageRef, PendingFile } from "@/types";

/** Ce que tu étais en train d'écrire dans une conversation : gardé quand tu vas en voir une
 *  autre, rendu au retour. En mémoire seulement (les fichiers pèsent), jamais sur disque. */
export interface ComposeDraft {
  text: string;
  files: PendingFile[];
  replyTo: MessageRef | null;
  /** Personnes choisies dans les suggestions « @ ». */
  chosen: string[];
  /** La proposition acceptée telle quelle, s'il y en a une (pour qu'une plus récente la remplace). */
  base: string;
}

/** Conversations dont la saisie en cours est gardée ; au-delà, la plus ancienne sort. */
export const KEPT_DRAFTS = 12;

const drafts = new Map<string, ComposeDraft>();

const empty = (d: ComposeDraft) => !d.text.trim() && !d.files.length && !d.replyTo;

export function keepCompose(threadId: string, draft: ComposeDraft): void {
  drafts.delete(threadId);
  if (empty(draft)) return;
  drafts.set(threadId, draft);
  while (drafts.size > KEPT_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

export const composeOf = (threadId: string): ComposeDraft | null => drafts.get(threadId) ?? null;

// Envois en cours, par conversation : y revenir pendant l'envoi ne rend pas la main sur un
// message qui est déjà en train de partir (jamais deux fois le même).
const sends = new Map<string, Promise<boolean>>();

/** À appeler avant d'attendre l'envoi ; la fonction rendue dit comment il s'est fini. */
export function markSending(threadId: string): (ok: boolean) => void {
  let end: (ok: boolean) => void = () => {};
  const going = new Promise<boolean>((resolve) => (end = resolve));
  sends.set(threadId, going);
  return (ok) => {
    if (sends.get(threadId) === going) sends.delete(threadId);
    end(ok);
  };
}

/** L'envoi en cours dans cette conversation : résolu à `true` s'il est parti (ou en file). */
export const sendingIn = (threadId: string): Promise<boolean> | null => sends.get(threadId) ?? null;

/** Deux citations visent-elles le même message ? Par id quand les deux en ont un, sinon par
 *  auteur et texte. */
export const sameQuote = (a: MessageRef | null | undefined, b: MessageRef | null | undefined): boolean =>
  Boolean(a && b) && (a!.id && b!.id ? a!.id === b!.id : a!.text === b!.text && a!.sender === b!.sender);

/** Ce qui distingue la citation d'une réponse proposée : vide sans citation. */
export const quoteKey = (ref: MessageRef | null | undefined): string => (ref ? ref.id || `${ref.sender}|${ref.text}` : "");

/** La citation à poser quand celle de la réponse proposée change pendant que la conversation
 *  est ouverte : la nouvelle, seulement si tu n'en as pas déjà choisi une et que la conversation
 *  sait citer. Même message visé qu'avant (`seen`) : rien, une citation retirée à la main ne
 *  revient pas. */
export function quoteToAdopt(seen: string, proposed: MessageRef | null | undefined, current: MessageRef | null, canReply: boolean): MessageRef | null {
  if (!proposed || !canReply || current) return null;
  return quoteKey(proposed) === seen ? null : proposed;
}
