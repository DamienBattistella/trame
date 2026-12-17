// Actions sur un message par les services de Teams : enregistrer, épingler, transférer, traduire,
// programmer un envoi. Logique pure de l'interface optimiste (CLAUDE.md) : l'effet se voit au
// clic, reste « en cours » jusqu'à la preuve, et revient en arrière au refus.
// Testé par ui/tests/messageActions.test.ts.

/** Ce que Trame offre sur les messages d'une conversation. Une action dont le service ne répond
 *  pas vaut `false` : son bouton n'existe pas (jamais de bouton mort). */
export interface MessageActionsOffer {
  save: boolean;
  pin: boolean;
  forward: boolean;
  translate: boolean;
  schedule: boolean;
}
export const NO_MESSAGE_ACTIONS: MessageActionsOffer = { save: false, pin: false, forward: false, translate: false, schedule: false };

export function offerOf(raw: unknown): MessageActionsOffer {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { save: r.save === true, pin: r.pin === true, forward: r.forward === true, translate: r.translate === true, schedule: r.schedule === true };
}

// --- Marques d'un message (enregistré, épinglé) : une bascule optimiste ---------------------
// `base` : ce que Teams a prouvé (dernière relecture) ; `pending` : l'état voulu par un clic dont
// la preuve n'est pas encore arrivée. L'écran montre `pending` s'il existe, sinon `base`.

export interface Marks {
  base: ReadonlySet<string>;
  pending: ReadonlyMap<string, { want: boolean; turn: number }>;
}
export const NO_MARKS: Marks = { base: new Set(), pending: new Map() };

export const isMarked = (m: Marks, id: string): boolean => m.pending.get(id)?.want ?? m.base.has(id);
export const isMarkPending = (m: Marks, id: string): boolean => m.pending.has(id);

/** Une relecture de Teams : elle remplace ce qui est prouvé, pas les clics encore en route. */
export function withMarksRead(m: Marks, ids: Iterable<string>): Marks {
  return { base: new Set(ids), pending: m.pending };
}

/** Au clic : l'état voulu s'affiche tout de suite. `turn` identifie ce clic. */
export function startMark(m: Marks, id: string, want: boolean, turn: number): Marks {
  const pending = new Map(m.pending);
  pending.set(id, { want, turn });
  return { base: m.base, pending };
}

/** À l'issue : prouvé, l'état devient la base ; refusé, l'écran revient à l'état d'avant. Un clic
 *  plus récent sur le même message garde la main (son issue décidera). */
export function endMark(m: Marks, id: string, turn: number, ok: boolean): Marks {
  const mine = m.pending.get(id);
  const want = mine?.turn === turn ? mine.want : null;
  const base = new Set(m.base);
  if (ok && want !== null) {
    if (want) base.add(id);
    else base.delete(id);
  }
  if (want === null) return { base, pending: m.pending };
  const pending = new Map(m.pending);
  pending.delete(id);
  return { base, pending };
}

// --- Vocabulaire : un libellé par action, le même partout (docs/design-system.md §3) --------

export const MESSAGE_ACTION_LABELS = {
  more: "Plus d'actions",
  save: "Enregistrer ce message",
  unsave: "Retirer des enregistrés",
  pin: "Épingler ce message",
  unpin: "Désépingler ce message",
  forward: "Transférer",
  translate: "Traduire",
  original: "Afficher l'original",
  schedule: "Programmer l'envoi",
} as const;

/** Titre du toast d'échec d'une action (« <Action> impossible »). */
export const MESSAGE_ACTION_FAILED = {
  save: "Enregistrement impossible",
  unsave: "Retrait des enregistrés impossible",
  pin: "Épinglage impossible",
  unpin: "Désépinglage impossible",
  forward: "Transfert impossible",
  translate: "Traduction impossible",
  schedule: "Envoi programmé impossible",
  unschedule: "Annulation impossible",
} as const;

// --- Traduction (lecture seule) ----------------------------------------------------------------

export type Translation =
  | { state: "loading" }
  | { state: "done"; text: string; language: string; shown: boolean }
  /** Teams n'a rien à traduire : le message est déjà dans la langue demandée. */
  | { state: "same"; language: string };

const LANGUAGE_NAMES: Record<string, string> = { fr: "français", en: "anglais", de: "allemand", es: "espagnol", it: "italien", pt: "portugais", nl: "néerlandais" };
export const languageName = (code: string): string => LANGUAGE_NAMES[code.toLowerCase().split("-")[0]] ?? code;

// --- Transfert : la destination se choisit parmi les conversations de Trame -----------------

export interface ForwardTarget {
  threadId: string;
  displayName: string;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Conversations proposées pour un transfert : celles que Trame connaît, filtrées par nom (casse
 *  et accents ignorés), les noms qui commencent par la recherche d'abord. Jamais un id libre. */
export function forwardTargets<T extends ForwardTarget>(conversations: readonly T[], query: string, limit = 50): T[] {
  const q = fold(query);
  const seen = new Set<string>();
  const hits: Array<{ c: T; rank: number; i: number }> = [];
  conversations.forEach((c, i) => {
    if (!c.threadId || seen.has(c.threadId)) return;
    seen.add(c.threadId);
    const name = fold(c.displayName);
    if (q && !name.includes(q)) return;
    hits.push({ c, rank: q && name.startsWith(q) ? 0 : 1, i });
  });
  return hits.sort((a, b) => a.rank - b.rank || a.i - b.i).slice(0, limit).map((h) => h.c);
}

export const FORWARD_COMMENT_MAX = 4000;

// --- Envoi programmé -----------------------------------------------------------------------------

export const SCHEDULE_MIN_MS = 2 * 60 * 1000;
export const SCHEDULE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
// Marge de l'interface sur la limite du moteur : le temps du clic et de l'aller vers Teams.
const SCHEDULE_UI_MARGIN_MS = 60 * 1000;

/** Un message programmé de la conversation. `state` : absent quand Teams le montre dans sa liste ;
 *  « scheduling » en route vers Teams, « cancelling » annulation en route, « uncertain » parti
 *  sans preuve (jamais renvoyé sans clic). */
export interface ScheduledMessage {
  id: string;
  at: string;
  text: string;
  state?: "scheduling" | "cancelling" | "uncertain";
}

/** Pourquoi cette heure ne peut pas être programmée (vérifié ici, sans appel réseau), ou null. */
export function scheduleProblem(at: Date | null, now: Date = new Date()): string | null {
  if (!at || Number.isNaN(at.getTime())) return "Choisis une date et une heure.";
  const lead = at.getTime() - now.getTime();
  if (lead < SCHEDULE_MIN_MS + SCHEDULE_UI_MARGIN_MS) return "Trop proche : choisis une heure au moins 3 minutes plus tard.";
  if (lead > SCHEDULE_MAX_MS) return "Trop loin : 7 jours au plus.";
  return null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Valeur d'un champ `datetime-local` (heure locale, à la minute). */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Heure proposée d'office : demain 9 h si la journée est finie (après 17 h), sinon dans une
 *  heure, arrondie au quart d'heure suivant. */
export function defaultScheduleTime(now: Date = new Date()): Date {
  const d = new Date(now);
  if (d.getHours() >= 17) {
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d;
  }
  d.setTime(d.getTime() + 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  return d;
}

/** « aujourd'hui à 14:30 », « demain à 09:00 », « le 24/12 à 09:00 ». */
export function scheduledWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(now)) / 86_400_000);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 0) return `aujourd'hui à ${time}`;
  if (days === 1) return `demain à ${time}`;
  return `le ${pad(d.getDate())}/${pad(d.getMonth() + 1)} à ${time}`;
}

const byTime = (a: ScheduledMessage, b: ScheduledMessage) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
const sorted = (list: ScheduledMessage[]) => [...list].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || byTime(a, b));

/** Au clic sur « Programmer » : le message apparaît tout de suite, « Programmation… ». */
export function addScheduling(list: readonly ScheduledMessage[], tempId: string, text: string, at: Date): ScheduledMessage[] {
  return sorted([...list, { id: tempId, at: at.toISOString(), text, state: "scheduling" }]);
}

export type ScheduleOutcome = { ok: true; id: string | null; at?: string } | { ok: false; uncertain: boolean };

/** À l'issue : prouvé, il prend l'id de Teams ; refusé, il disparaît (le texte retourne dans la
 *  zone de saisie, côté écran) ; incertain, il reste, marqué « non confirmé ». */
export function settleScheduling(list: readonly ScheduledMessage[], tempId: string, outcome: ScheduleOutcome): ScheduledMessage[] {
  if (!outcome.ok && !outcome.uncertain) return list.filter((s) => s.id !== tempId);
  return sorted(
    list.map((s) => {
      if (s.id !== tempId) return s;
      if (!outcome.ok) return { ...s, state: "uncertain" as const };
      return { id: outcome.id || tempId, at: outcome.at || s.at, text: s.text };
    }),
  );
}

/** Annulation : le message s'efface au clic (atténué), et revient si Teams refuse. */
export function startCancel(list: readonly ScheduledMessage[], id: string): ScheduledMessage[] {
  return list.map((s) => (s.id === id && !s.state ? { ...s, state: "cancelling" as const } : s));
}

export function endCancel(list: readonly ScheduledMessage[], id: string, ok: boolean): ScheduledMessage[] {
  if (ok) return list.filter((s) => s.id !== id);
  return list.map((s) => (s.id === id && s.state === "cancelling" ? { id: s.id, at: s.at, text: s.text } : s));
}

/** Une relecture de Teams remplace la liste prouvée ; ce qui est encore en route, ou parti sans
 *  preuve, reste affiché par-dessus (sauf si Teams montre maintenant ce même message). */
export function withScheduledRead(local: readonly ScheduledMessage[], server: readonly ScheduledMessage[]): ScheduledMessage[] {
  const known = new Set(server.map((s) => s.id));
  const same = (a: ScheduledMessage) => server.some((s) => s.text === a.text && Math.abs(new Date(s.at).getTime() - new Date(a.at).getTime()) < 60_000);
  const kept = local.filter((s) => (s.state === "scheduling" && !known.has(s.id)) || (s.state === "uncertain" && !known.has(s.id) && !same(s)));
  const cancelling = new Set(local.filter((s) => s.state === "cancelling").map((s) => s.id));
  return sorted([...server.map((s) => (cancelling.has(s.id) ? { ...s, state: "cancelling" as const } : { id: s.id, at: s.at, text: s.text })), ...kept]);
}
