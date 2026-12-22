import type { MailFolder, MailMessage, MailPerson } from "../types.ts";

/** Un fil archivé ou supprimé, tant qu'il peut revenir. */
export type MovedThread = {
  conv: string;
  folder: MailFolder;
  targets: MailMessage[];
  /** Où chaque mail se montrait avant le geste : il y revient. */
  inInbox: ReadonlySet<string>;
  inFolder: ReadonlySet<string>;
  inFound: ReadonlySet<string>;
  /** Ce qu'Outlook a prouvé : le nouvel identifiant du mail et son dossier d'origine. */
  moved: Map<string, { id: string; from: string }>;
  settled: boolean;
  cancelled: boolean;
  /** Le fil était ouvert : la sélection que Trame a faite à sa place (fil suivant, ou aucun). */
  advancedTo?: number;
};

/** Refusé ou annulé, un fil se rouvre sauf si l'utilisateur a changé de fil ou écrit depuis. */
export const reopensMoved = (entry: MovedThread, selection: number, writing: boolean): boolean =>
  entry.advancedTo === selection && !writing;

/** Les derniers déplacements, du plus ancien au plus récent : chacun s'annule une fois. */
export function undoStack(max = 10) {
  let kept: MovedThread[] = [];
  return {
    push(entry: MovedThread) {
      kept = [...kept, entry].slice(-max);
    },
    last: (): MovedThread | null => kept[kept.length - 1] ?? null,
    /** Retire l'entrée ; faux si elle n'y était plus (déjà annulée). */
    take(entry: MovedThread): boolean {
      const had = kept.includes(entry);
      kept = kept.filter((e) => e !== entry);
      return had;
    },
    clear() {
      kept = [];
    },
  };
}

/**
 * Outlook change l'identifiant d'un mail qu'il déplace : un geste déjà en attente sur l'ancien
 * doit viser le nouveau.
 */
export function mailIds() {
  const next = new Map<string, string>();
  return {
    moved(from: string, to: string) {
      next.delete(to);
      if (from !== to) next.set(from, to);
    },
    current(id: string): string {
      const seen = new Set<string>();
      while (next.has(id) && !seen.has(id)) {
        seen.add(id);
        id = next.get(id)!;
      }
      return id;
    },
  };
}

const newestFirst = (a: MailMessage, b: MailMessage) => (b.received?.getTime() ?? 0) - (a.received?.getTime() ?? 0);

/** Remet des mails à leur place (le plus récent d'abord), sans doubler ceux qui y sont déjà. */
export function insertMails(list: readonly MailMessage[], mails: readonly MailMessage[]): MailMessage[] {
  const known = new Set(list.map((m) => m.id));
  const back = mails.filter((m) => !known.has(m.id));
  return back.length ? [...list, ...back].sort(newestFirst) : [...list];
}

/** Le mail revenu porte son nouvel identifiant, même si une relecture l'avait retiré ou déjà remis. */
export const replaceMail = (list: readonly MailMessage[], mail: MailMessage, id: string): MailMessage[] =>
  insertMails(list.filter((m) => m.id !== mail.id && m.id !== id), [{ ...mail, id }]);

/**
 * Les mails d'un fil trouvé par la recherche sur lesquels un geste porte : ceux qu'elle a trouvés,
 * le plus récent d'abord. Mes propres mails restent où ils sont, sauf si elle n'a trouvé qu'eux.
 */
export function foundTargets(found: readonly MailMessage[], conv: string, me: MailPerson | null): MailMessage[] {
  const mine = (m: MailMessage) => Boolean(me?.address) && m.from.address.toLowerCase() === me!.address.toLowerCase();
  const all = found.filter((m) => m.conversationId === conv && !m.draft).sort(newestFirst);
  const received = all.filter((m) => !mine(m));
  return received.length ? received : all;
}

/** Le fil voisin de `current` (le premier ou le dernier sans fil courant) que `wanted` accepte. */
export function neighborConversation(order: readonly string[], current: string | null, step: 1 | -1, wanted: (conv: string) => boolean = () => true): string | null {
  const at = current === null ? -1 : order.indexOf(current);
  for (let i = at < 0 ? (step === 1 ? 0 : order.length - 1) : at + step; i >= 0 && i < order.length; i += step)
    if (wanted(order[i])) return order[i];
  return null;
}
