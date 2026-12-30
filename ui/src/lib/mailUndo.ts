import type { MailFolder, MailMessage, MailPerson } from "../types.ts";

/** Un fil archivé ou supprimé, tant qu'il peut revenir. */
export type MovedThread = {
  conv: string;
  action: "archive" | "delete";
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

/** Combien de déplacements restent annulables : de quoi trier une boîte d'une traite. */
const MAX_UNDO = 50;

/** Les derniers déplacements, du plus ancien au plus récent : chacun s'annule une fois. */
export function undoStack(max = MAX_UNDO) {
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
 * Les déplacements annoncés par le même toast : ceux qui se suivent tant qu'il est affiché.
 * Chaque série a son propre identifiant, pour ne jamais écrire dans un toast qui se ferme.
 */
export function undoGroup(max = MAX_UNDO) {
  let series = 0;
  let entries: MovedThread[] = [];
  const id = () => `mail-undo-${series}`;
  return {
    id,
    entries: (): readonly MovedThread[] => entries,
    add(entry: MovedThread) {
      if (!entries.length) series += 1;
      entries = [...entries, entry].slice(-max);
    },
    /** Retire l'entrée ; faux si le toast ne l'annonçait pas. */
    remove(entry: MovedThread): boolean {
      const had = entries.includes(entry);
      entries = entries.filter((e) => e !== entry);
      return had;
    },
    /** Le toast `of` est parti : la série est finie, sauf si une autre a déjà commencé. */
    close(of: string = id()) {
      if (of === id()) entries = [];
    },
  };
}

const SHOWN_SUBJECTS = 3;
const plural = (n: number) => (n > 1 ? "s" : "");

/** Ce que dit le toast d'une série : combien de fils, lesquels (le dernier d'abord), quoi annuler. */
export function undoNotice(entries: readonly MovedThread[]): { title: string; subjects: string[]; more: number; label: string } {
  const archived = entries.filter((e) => e.action === "archive").length;
  const deleted = entries.length - archived;
  const subjects = entries.map((e) => e.targets[0]?.subject || "(sans objet)").reverse();
  // Quatre objets tiennent dans la place de trois et de « et 1 autre ».
  const shown = subjects.length === SHOWN_SUBJECTS + 1 ? subjects : subjects.slice(0, SHOWN_SUBJECTS);
  const title =
    entries.length === 1
      ? archived ? "Archivé" : "Supprimé"
      : archived && deleted
        ? `${archived} fil${plural(archived)} archivé${plural(archived)}, ${deleted} supprimé${plural(deleted)}`
        : `${entries.length} fils ${archived ? "archivés" : "supprimés"}`;
  return { title, subjects: shown, more: subjects.length - shown.length, label: entries.length > 1 ? "Tout annuler" : "Annuler" };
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
