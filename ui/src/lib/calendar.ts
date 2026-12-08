/** Calendrier des réunions : semaines, jours, placement des créneaux dans la grille horaire
 *  et libellés relatifs. Rien ici ne parle au moteur ni au DOM. */

import { fold, slotOf, type MeetingLike } from "./meetings.ts";

/** Date locale en ISO (AAAA-MM-JJ), sans passer par l'UTC. */
export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Jour local à minuit d'une date ISO ; null si elle ne se lit pas. */
export function parseDay(iso: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Lundi de la semaine (convention française). */
export function weekStart(d: Date): Date {
  return addDays(d, -((d.getDay() + 6) % 7));
}

/** Les jours affichés : 7 à partir du lundi, du lundi au vendredi (semaine de travail), ou le seul jour choisi. */
export function visibleDays(anchor: Date, view: "week" | "work_week" | "day"): Date[] {
  if (view === "day") return [new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate())];
  const start = weekStart(anchor);
  return Array.from({ length: view === "work_week" ? 5 : 7 }, (_, i) => addDays(start, i));
}

/** La semaine entière du lundi au dimanche autour d'un jour : la période lue dans l'agenda. */
export function weekSpan(anchor: Date): { start: string; end: string } {
  const a = weekStart(anchor);
  return { start: isoDay(a), end: isoDay(addDays(a, 6)) };
}

/** Numéro de semaine ISO 8601. */
export function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

const MONTH_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const MONTH_LONG = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
export const WEEKDAY_SHORT = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const WEEKDAY_LONG = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

/** Indice du jour de la semaine, lundi = 0. */
export const weekdayIndex = (d: Date) => (d.getDay() + 6) % 7;

/** « 23 au 29 nov. 2026 », « 30 nov. au 6 déc. 2026 », « 28 déc. 2026 au 3 janv. 2027 » ; un jour : « mardi 24 novembre 2026 ». */
export function rangeLabel(days: Date[]): string {
  const a = days[0];
  const b = days[days.length - 1];
  if (days.length === 1) return `${WEEKDAY_LONG[weekdayIndex(a)]} ${a.getDate()} ${MONTH_LONG[a.getMonth()]} ${a.getFullYear()}`;
  if (a.getFullYear() !== b.getFullYear())
    return `${a.getDate()} ${MONTH_SHORT[a.getMonth()]} ${a.getFullYear()} au ${b.getDate()} ${MONTH_SHORT[b.getMonth()]} ${b.getFullYear()}`;
  if (a.getMonth() !== b.getMonth()) return `${a.getDate()} ${MONTH_SHORT[a.getMonth()]} au ${b.getDate()} ${MONTH_SHORT[b.getMonth()]} ${b.getFullYear()}`;
  return `${a.getDate()} au ${b.getDate()} ${MONTH_SHORT[a.getMonth()]} ${a.getFullYear()}`;
}

/** « novembre 2026 ». */
export const monthLabel = (d: Date) => `${MONTH_LONG[d.getMonth()]} ${d.getFullYear()}`;

/** « mar. 24 nov. » */
export const dayLabel = (d: Date) => `${WEEKDAY_SHORT[weekdayIndex(d)]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;

/** Les 6 semaines du mini-mois, du lundi qui précède le 1er. */
export function monthGrid(month: Date): Date[][] {
  const first = weekStart(new Date(month.getFullYear(), month.getMonth(), 1));
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(first, w * 7 + i)));
}

export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Une réunion placée dans la grille : minutes de début et de fin dans son jour, colonne parmi
 * celles qui se chevauchent, et nombre de colonnes couvertes vers la droite (`span`).
 */
export interface Placed<T> {
  item: T;
  start: number;
  end: number;
  column: number;
  columns: number;
  span: number;
}

/** Durée minimale affichée : un créneau de 5 minutes reste cliquable. */
const MIN_SPAN = 15;

type Slot = { column: number; start: number; end: number };
const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** Colonnes couvertes par `p` : la sienne, puis chaque colonne à droite tant qu'elle est libre sur tout son créneau. */
function spanOf(p: Slot, columns: number, occupants: Slot[]): number {
  let span = 1;
  for (let c = p.column + 1; c < columns; c++) {
    if (occupants.some((o) => o.column === c && overlaps(o, p))) break;
    span++;
  }
  return span;
}

/**
 * Les réunions d'un jour avec un horaire lisible, réparties en colonnes quand elles se
 * chevauchent (comme Outlook ou Teams) : chaque groupe de réunions qui se touchent partage
 * la largeur en autant de colonnes que nécessaire, et une réunion s'étend vers la droite
 * sur les colonnes libres pendant tout son créneau. Une réunion qui passe minuit s'arrête à 24 h.
 */
export function layoutDay<T extends MeetingLike>(items: T[]): Placed<T>[] {
  const timed = items
    .map((item) => {
      const { start, end } = slotOf(item);
      if (!start || !end) return null;
      const s = toMinutes(start);
      let e = toMinutes(end);
      if (e <= s) e = 24 * 60;
      return { item, start: s, end: Math.max(e, s + MIN_SPAN), column: 0, columns: 1, span: 1 };
    })
    .filter((x): x is Placed<T> => x !== null)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  let group: Placed<T>[] = [];
  let groupEnd = -1;
  const ends: number[] = [];
  const close = () => {
    for (const p of group) {
      p.columns = ends.length;
      p.span = spanOf(p, p.columns, group);
    }
    group = [];
    ends.length = 0;
  };
  for (const p of timed) {
    if (p.start >= groupEnd) {
      close();
      groupEnd = -1;
    }
    let col = ends.findIndex((e) => e <= p.start);
    if (col === -1) col = ends.push(p.end) - 1;
    else ends[col] = p.end;
    p.column = col;
    group.push(p);
    groupEnd = Math.max(groupEnd, p.end);
  }
  close();
  return timed;
}

/** Les réunions repliées sous un « +N » : leur créneau commun et la colonne où il s'affiche. */
export interface Fold<T> {
  start: number;
  end: number;
  column: number;
  columns: number;
  items: Placed<T>[];
}

/**
 * Au-delà de `max` colonnes, des blocs trop étroits ne se lisent plus : les `max - 1` premières
 * colonnes restent, les réunions des suivantes se replient dans un bloc « +N » posé dans la
 * dernière colonne, un par créneau. Les colonnes couvertes sont recalculées en conséquence.
 */
export function foldDay<T>(placed: Placed<T>[], max: number): { shown: Placed<T>[]; folds: Fold<T>[] } {
  if (max < 2 || placed.every((p) => p.columns <= max)) return { shown: placed, folds: [] };
  const shown: Placed<T>[] = [];
  const folds: Fold<T>[] = [];
  // Un groupe de chevauchement se reconnaît à ses membres consécutifs (layoutDay les trie par début).
  const groups: Placed<T>[][] = [];
  let groupEnd = -1;
  for (const p of placed) {
    if (p.start >= groupEnd || !groups.length) groups.push([]);
    groups[groups.length - 1].push(p);
    groupEnd = p.start >= groupEnd ? p.end : Math.max(groupEnd, p.end);
  }
  for (const group of groups) {
    if (group[0].columns <= max) {
      shown.push(...group);
      continue;
    }
    const keep = group.filter((p) => p.column < max - 1);
    const hidden = group.filter((p) => p.column >= max - 1).sort((a, b) => a.start - b.start);
    const own: Fold<T>[] = [];
    for (const p of hidden) {
      const last = own[own.length - 1];
      if (last && p.start < last.end) {
        last.end = Math.max(last.end, p.end);
        last.items.push(p);
      } else own.push({ start: p.start, end: p.end, column: max - 1, columns: max, items: [p] });
    }
    const occupants: Slot[] = [...keep, ...own];
    for (const p of keep) shown.push({ ...p, columns: max, span: spanOf(p, max, occupants) });
    folds.push(...own);
  }
  return { shown, folds };
}

/** Réunions sans horaire lisible : affichées en tête du jour, comme un événement « toute la journée ». */
export function untimed<T extends MeetingLike>(items: T[]): T[] {
  return items.filter((m) => !slotOf(m).start);
}

/** Les réunions rangées par jour ISO. */
export function byDay<T extends MeetingLike>(items: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const m of items) {
    if (!m.date) continue;
    const list = out.get(m.date);
    if (list) list.push(m);
    else out.set(m.date, [m]);
  }
  return out;
}

/** Plage d'heures de la grille : 8 h à 19 h, élargie pour montrer chaque réunion des jours affichés. */
export function hourRange(placed: { start: number; end: number }[]): { from: number; to: number } {
  let from = 8;
  let to = 19;
  for (const p of placed) {
    from = Math.min(from, Math.floor(p.start / 60));
    to = Math.max(to, Math.ceil(p.end / 60));
  }
  return { from, to: Math.min(to, 24) };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

/**
 * Où en est la réunion par rapport à maintenant : « En cours », « Dans 40 min »,
 * « Il y a 2 h », « Hier », « Il y a 3 jours ». Null sans date.
 */
/** Où en est la réunion maintenant : à venir, en cours, terminée ; null si on ne peut pas le dire
 *  (pas de date, ou un jour sans heures qui est aujourd'hui). */
export function meetingPhase(m: MeetingLike, now: Date): "upcoming" | "live" | "ended" | null {
  const day = parseDay(m.date);
  if (!day) return null;
  const { start, end } = slotOf(m);
  if (start && end) {
    const s = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, toMinutes(start));
    let e = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, toMinutes(end));
    if (e <= s) e = addDays(e, 1);
    const t = now.getTime();
    return t < s.getTime() ? "upcoming" : t < e.getTime() ? "live" : "ended";
  }
  const today = isoDay(now);
  return m.date === today ? null : (m.date ?? "") < today ? "ended" : "upcoming";
}

/** Ce que Trame propose pour la transcription : la récupérer (Teams en signale une), la chercher
 *  (réunion de canal, lue sur Graph), rien pendant la réunion, rien sans transcription. */
export function transcriptOffer(
  m: MeetingLike & { transcript: boolean; threadId: string },
  now: Date
): "fetch" | "search" | "live" | "none" {
  const phase = meetingPhase(m, now);
  if (phase === "live" || phase === "upcoming") return "live";
  if (m.transcript) return "fetch";
  return m.threadId.startsWith("chan:") ? "search" : "none";
}

/** Pour une occurrence déjà lue dans Teams, la génération manuelle peut tenter
 *  la récupération dès la fin d'appel, même si le créneau est encore ouvert. */
export function canRequestMeetingReport(
  m: MeetingLike & { transcript: boolean; mid: string },
  now: Date
): boolean {
  const phase = meetingPhase(m, now);
  if (phase === "upcoming") return false;
  if (m.transcript || phase === "live") return true;
  // Le message de fin d'appel est identifié par son horodatage en millisecondes.
  return meetingPhase(m, new Date(Number(m.mid))) === "live";
}

export function relativeLabel(m: MeetingLike, now: Date): string | null {
  const day = parseDay(m.date);
  if (!day) return null;
  const { start, end } = slotOf(m);
  if (start && end) {
    const s = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, toMinutes(start));
    let e = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, toMinutes(end));
    if (e <= s) e = addDays(e, 1);
    const t = now.getTime();
    if (t >= s.getTime() && t < e.getTime()) return "En cours";
    const sameDay = isoDay(now) === m.date;
    if (sameDay && t < s.getTime()) {
      const min = Math.round((s.getTime() - t) / 60_000);
      return min < 60 ? `Dans ${min} min` : `Dans ${plural(Math.round(min / 60), "h", "h")}`;
    }
    if (sameDay) {
      const min = Math.round((t - e.getTime()) / 60_000);
      return min < 60 ? `Il y a ${Math.max(min, 1)} min` : `Il y a ${plural(Math.round(min / 60), "h", "h")}`;
    }
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return "Aujourd'hui";
  if (days === 1) return "Hier";
  if (days === -1) return "Demain";
  return days > 0 ? `Il y a ${plural(days, "jour")}` : `Dans ${plural(-days, "jour")}`;
}

// --- Agenda et réunions lues : un seul bloc par rendez-vous -------------------------------

/** Ce que le calendrier lit d'une réunion lue (transcription), voir Meeting dans types.ts. */
export interface ReadMeeting extends MeetingLike {
  meetingId: string;
  threadId: string;
  mid: string;
  chat: string;
  transcript: boolean;
  saved: unknown;
}

/**
 * Compte-rendu d'une réunion, d'après les dépôts GitHub fouillés (même source que l'écran Réunions) :
 * rédigé (fusionné), en pull request, probable (même jour, nom proche), ou à faire (réunion
 * terminée, transcription disponible, rien trouvé). null : rien à signaler (pas de réunion Teams,
 * annulée, pas encore terminée, sans transcription, ou dépôts pas encore fouillés).
 */
export type CrState = "merged" | "pr" | "probable" | "todo";
export function crState(
  item: { event: { cancelled?: boolean } | null; meeting: (MeetingLike & { transcript: boolean }) | null },
  cr: { match: { prNumber?: number | null; sure?: boolean } | null } | undefined,
  searched: boolean,
  saved: boolean,
  now: Date
): CrState | null {
  const m = item.meeting;
  if (!m || item.event?.cancelled) return null;
  if (cr?.match) return cr.match.prNumber ? "pr" : cr.match.sure === false ? "probable" : "merged";
  if (!searched || meetingPhase(m, now) !== "ended") return null;
  return m.transcript || saved ? "todo" : null;
}

/** Ce que le calendrier lit d'un événement de l'agenda, voir CalendarEvent dans types.ts. */
export interface AgendaEvent {
  source?: "outlook" | "google";
  id: string;
  title: string;
  date: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  showAs: string;
  private: boolean;
  online: boolean;
  threadId: string;
  response?: string;
  cancelled?: boolean;
}

/** Ce que Teams montre en plus de la couleur : annulée, refusée, sans réponse, provisoire,
 * disponible ou travail ailleurs ; null pour un rendez-vous accepté ordinaire. */
export type EventMark = "cancelled" | "declined" | "pending" | "tentative" | "free" | "elsewhere";

export const MARK_LABEL: Record<EventMark, string> = {
  cancelled: "Annulée",
  declined: "Refusée",
  pending: "Sans réponse",
  tentative: "Provisoire",
  free: "Disponible",
  elsewhere: "Travail ailleurs",
};

export function eventMark(e: Pick<AgendaEvent, "showAs" | "response" | "cancelled"> | null | undefined): EventMark | null {
  if (!e) return null;
  if (e.cancelled) return "cancelled";
  if (e.response === "declined") return "declined";
  if (e.response === "pending") return "pending";
  if (e.response === "tentative" || e.showAs === "tentative") return "tentative";
  if (e.showAs === "free") return "free";
  if (e.showAs === "workingElsewhere") return "elsewhere";
  return null;
}

/** Un bloc du calendrier : un événement de l'agenda, sa réunion lue s'il en a une, ou une réunion seule. */
export interface CalItem<E extends AgendaEvent, M extends ReadMeeting> extends MeetingLike {
  key: string;
  event: E | null;
  meeting: M | null;
}

/** L'id Teams de la conversation de réunion d'un bloc (« 19:meeting_… »), "" s'il n'en a pas
 * (événement sans réunion Teams, réunion de canal : son fil vit dans le canal). */
export function meetingChatId(item: { event: { chatId?: string } | null; meeting: { threadId: string } | null }): string {
  const fromEvent = item.event?.chatId ?? "";
  if (fromEvent.startsWith("19:meeting_")) return fromEvent;
  const tid = item.meeting?.threadId ?? "";
  const cid = tid.startsWith("title-") ? tid.slice(6) : tid;
  return cid.startsWith("19:meeting_") ? cid : "";
}

/** Absence, événement privé ou sans réunion Teams : masqué sauf si l'utilisateur les affiche. */
export const isPersonal = (e: AgendaEvent) => e.showAs === "oof" || e.private || !e.online;

// Les 25 couleurs prédéfinies du carnet de catégories Outlook, dans l'ordre Preset0 à Preset24.
const OUTLOOK_CATEGORY_COLORS = [
  "#e74856", "#f7630c", "#a0522d", "#e1b600", "#168a2f",
  "#008f87", "#858000", "#1473e6", "#8764b8", "#c23967",
  "#69797e", "#47545c", "#838383", "#505050", "#222222",
  "#a4262c", "#b34700", "#6b3c24", "#886d00", "#08632c",
  "#006666", "#5d5f00", "#004e8c", "#5c2e91", "#8b214d",
];

export function categoryColor(preset: string | undefined): string | undefined {
  const index = /^preset(\d+)$/.exec(preset ?? "")?.[1];
  return index === undefined ? undefined : OUTLOOK_CATEGORY_COLORS[Number(index)];
}

const rank = (m: ReadMeeting) => (m.saved ? 2 : m.transcript ? 1 : 0);
const midOf = (m: ReadMeeting) => (/^\d+$/.test(m.mid) ? Number(m.mid) : 0);
const better = <M extends ReadMeeting>(a: M, b: M) => (rank(b) > rank(a) || (rank(b) === rank(a) && midOf(b) > midOf(a)) ? b : a);

/**
 * Une seule réunion par rendez-vous : un appel coupé puis relancé laisse deux fins d'appel
 * (même conversation, même créneau). On garde celle qui a la transcription enregistrée, sinon
 * disponible, sinon la dernière.
 */
export function dedupeMeetings<M extends ReadMeeting>(meetings: M[]): M[] {
  const by = new Map<string, M>();
  const order: string[] = [];
  for (const m of meetings) {
    const { start, end } = slotOf(m);
    const k = m.date && start ? `${m.threadId}|${m.date}|${start}|${end}` : `id|${m.meetingId}`;
    const kept = by.get(k);
    if (!kept) order.push(k);
    by.set(k, kept ? better(kept, m) : m);
  }
  return order.map((k) => by.get(k)!);
}

/** Écart entre deux débuts « HH:MM », en minutes ; Infinity si l'un manque. */
const gap = (a: string | null, b: string | null) => (a && b ? Math.abs(toMinutes(a) - toMinutes(b)) : Infinity);

/**
 * L'agenda d'abord, comme le calendrier de Teams : chaque événement est un bloc, et la réunion
 * lue qui lui correspond (même conversation de réunion, sinon même titre, le même jour, à moins
 * de 2 h) lui donne sa transcription. Les réunions lues sans événement (appel dans un groupe,
 * agenda pas lu) restent en blocs à part. Les événements personnels ne sont montrés que sur
 * demande, sauf s'ils portent une réunion lue.
 */
export function joinCalendar<E extends AgendaEvent, M extends ReadMeeting>(
  events: E[],
  meetings: M[],
  showPersonal: boolean
): CalItem<E, M>[] {
  const byEvent = new Map<string, M>();
  const alone: M[] = [];
  const perDay = new Map<string, E[]>();
  for (const e of events) {
    if (e.source === "google") continue;
    // Une réunion annulée n'a pas eu lieu : elle ne prend pas la transcription d'une autre.
    if (e.cancelled) continue;
    const list = perDay.get(e.date);
    if (list) list.push(e);
    else perDay.set(e.date, [e]);
  }
  for (const m of dedupeMeetings(meetings)) {
    const sameDay = m.date ? perDay.get(m.date) ?? [] : [];
    const start = slotOf(m).start;
    const near = (e: E) => e.allDay || gap(e.start, start) <= 120;
    const byThread = sameDay.filter((e) => e.threadId && e.threadId === m.threadId && near(e));
    const byTitle = sameDay.filter((e) => !e.threadId && [fold(m.title), fold(m.chat)].includes(fold(e.title)) && near(e));
    const pool = byThread.length ? byThread : byTitle;
    if (!pool.length) {
      alone.push(m);
      continue;
    }
    const e = pool.reduce((a, b) => (gap(b.start, start) < gap(a.start, start) ? b : a));
    const kept = byEvent.get(e.id);
    byEvent.set(e.id, kept ? better(kept, m) : m);
  }
  const out: CalItem<E, M>[] = [];
  for (const e of events) {
    const meeting = byEvent.get(e.id) ?? null;
    if (e.source !== "google" && !meeting && !showPersonal && isPersonal(e)) continue;
    out.push({ key: `ev:${e.id}`, title: e.title, when: "", date: e.date, start: e.allDay ? null : e.start, end: e.allDay ? null : e.end, event: e, meeting });
  }
  for (const m of alone) {
    const { start, end } = slotOf(m);
    out.push({ key: `m:${m.meetingId}`, title: m.title, when: m.when, date: m.date, start, end, event: null, meeting: m });
  }
  return out;
}

// ── Préparer une réunion à venir ─────────────────────────────────────────────

/**
 * La dernière fois qu'a eu lieu cette réunion : la plus récente des réunions lues, terminée avant
 * celle-ci, de la même conversation ou du même titre (réunion récurrente). null s'il n'y en a pas.
 */
export function previousOccurrence<M extends MeetingLike & { threadId: string }>(
  item: { title: string; date: string | null; start?: string | null; meeting: { threadId: string } | null },
  meetings: M[],
  now: Date
): M | null {
  const title = fold(item.title);
  const thread = item.meeting?.threadId ?? "";
  const before = `${item.date ?? ""} ${item.start ?? ""}`;
  let best: M | null = null;
  for (const m of meetings) {
    if (!m.date || meetingPhase(m, now) !== "ended") continue;
    if (!((thread && m.threadId === thread) || fold(m.title) === title)) continue;
    const at = `${m.date} ${slotOf(m).start ?? ""}`;
    if (item.date && at >= before) continue;
    if (!best || at > `${best.date} ${slotOf(best).start ?? ""}`) best = m;
  }
  return best;
}

/** Préfixes de réponse, transfert et invitation, ôtés avant de comparer un objet de mail au titre. */
const SUBJECT_PREFIX = /^\s*((re|tr|fw|fwd|ref|réf|accepte|accepté|refuse|refusé|provisoire|invitation|mis a jour|mis à jour|annule|annulé|annulation)\s*:\s*)+/i;
const STOP = new Set(["avec", "pour", "dans", "suivi", "point", "reunion", "sur", "des", "les", "une", "the", "and"]);
const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));

/** Un objet de mail parle-t-il de cette réunion ? Titre contenu dans l'objet (ou l'inverse), sinon
 *  la plupart des mots porteurs du titre (au moins deux) se retrouvent dans l'objet. */
export function subjectMatches(title: string, subject: string): boolean {
  const t = fold(title);
  const s = fold(subject.replace(SUBJECT_PREFIX, ""));
  if (t.length < 4 || !s) return false;
  if (s.includes(t) || (s.length >= 8 && t.includes(s))) return true;
  const tw = words(title);
  if (tw.length < 2) return false;
  const sw = new Set(words(s));
  const common = tw.filter((w) => sw.has(w)).length;
  return common >= 2 && common / tw.length >= 0.6;
}

/**
 * Les mails qui préparent la réunion : même sujet, reçus dans les 30 derniers jours, le plus récent
 * de chaque conversation, du plus récent au plus ancien, `limit` au plus.
 */
export function relatedMails<T extends { conversationId: string; subject: string; received: Date | null }>(
  title: string,
  mails: T[],
  now: Date,
  limit = 3
): T[] {
  const since = now.getTime() - 30 * 24 * 3600 * 1000;
  const byConv = new Map<string, T>();
  for (const m of mails) {
    if (!m.received || m.received.getTime() < since || !subjectMatches(title, m.subject)) continue;
    const key = m.conversationId || m.subject;
    const kept = byConv.get(key);
    if (!kept || kept.received!.getTime() < m.received.getTime()) byConv.set(key, m);
  }
  return [...byConv.values()].sort((a, b) => b.received!.getTime() - a.received!.getTime()).slice(0, limit);
}

/**
 * Les derniers messages du fil d'une réunion, pour le bloc « Préparer » : sans les messages
 * supprimés ni les vides (un fichier seul compte, avec son nom), les `n` plus récents, dans l'ordre.
 */
export function threadDigest<T extends { text: string; deleted?: boolean; files?: { name: string }[] }>(
  messages: T[],
  n = 5
): (T & { line: string })[] {
  return messages
    .filter((m) => !m.deleted)
    .map((m) => ({ ...m, line: m.text.replace(/\s+/g, " ").trim() || (m.files?.length ? `📎 ${m.files.map((f) => f.name).join(", ")}` : "") }))
    .filter((m) => m.line)
    .slice(-n);
}

/** Minutes avant le début où le bloc d'une réunion Teams propose « Rejoindre », comme Teams. */
export const JOIN_LEAD = 5;

/**
 * « Rejoindre » sur le bloc : réunion Teams avec un lien, ni annulée ni terminée, qui commence
 * dans `JOIN_LEAD` minutes ou moins (ou a commencé). "live" si elle est en cours, sinon "soon".
 */
export function joinState(
  e: { online: boolean; joinUrl: string; cancelled?: boolean; date: string; start: string | null; end: string | null; allDay?: boolean } | null,
  now: Date
): "soon" | "live" | null {
  if (!e || !e.online || !e.joinUrl || e.cancelled || e.allDay || !e.start || !e.end) return null;
  const phase = meetingPhase({ title: "", when: "", date: e.date, start: e.start, end: e.end }, now);
  if (phase === "live") return "live";
  if (phase !== "upcoming") return null;
  const day = parseDay(e.date)!;
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, toMinutes(e.start));
  return start.getTime() - now.getTime() <= JOIN_LEAD * 60_000 ? "soon" : null;
}

/** Les absences d'un jour (« Absent du bureau ») : la journée entière, ou des plages en minutes. */
export interface DayAbsence {
  /** Titre de l'absence qui couvre toute la journée, null s'il n'y en a pas. */
  allDay: string | null;
  ranges: { start: number; end: number; title: string }[];
}

const isAbsence = (e: { showAs: string; cancelled?: boolean } | null | undefined) => Boolean(e && e.showAs === "oof" && !e.cancelled);

/**
 * Comme Teams, une absence se lit dans le fond de la colonne plutôt qu'en bloc : une absence sur
 * toute la journée grise la colonne (et garde sa pastille en tête du jour, pour son volet), une
 * absence horaire devient une bande hachurée et quitte la grille des réunions (`rest`).
 */
export function splitAbsences<
  T extends { title: string; start?: string | null; end?: string | null; event: { showAs: string; cancelled?: boolean; allDay: boolean; source?: AgendaEvent["source"] } | null; meeting: unknown },
>(items: T[]): { rest: T[]; absence: DayAbsence } {
  const absence: DayAbsence = { allDay: null, ranges: [] };
  const rest: T[] = [];
  for (const it of items) {
    if (it.meeting || it.event?.source === "google" || !isAbsence(it.event)) {
      rest.push(it);
      continue;
    }
    if (it.event!.allDay || !it.start || !it.end) {
      absence.allDay ??= it.title;
      rest.push(it);
      continue;
    }
    const start = toMinutes(it.start);
    let end = toMinutes(it.end);
    if (end <= start) end = 24 * 60;
    if (start === 0 && end === 24 * 60) absence.allDay ??= it.title;
    else absence.ranges.push({ start, end, title: it.title });
  }
  absence.ranges.sort((a, b) => a.start - b.start);
  return { rest, absence };
}

/**
 * Où tu travailles ce jour-là, d'après l'agenda (« Travail à distance » / workingElsewhere), comme
 * l'icône maison de Teams dans l'en-tête du jour : un événement sur toute la journée ou d'au moins
 * 4 h. null : rien de dit (Teams n'indique pas « au bureau » dans l'agenda).
 */
export function workPlace(
  events: { showAs: string; cancelled?: boolean; allDay: boolean; start: string | null; end: string | null; title: string }[]
): { kind: "elsewhere"; title: string } | null {
  for (const e of events) {
    if (e.showAs !== "workingElsewhere" || e.cancelled) continue;
    if (e.allDay || !e.start || !e.end) return { kind: "elsewhere", title: e.title };
    let span = toMinutes(e.end) - toMinutes(e.start);
    if (span <= 0) span += 24 * 60;
    if (span >= 240) return { kind: "elsewhere", title: e.title };
  }
  return null;
}

/** Pas de la sélection d'un créneau vide, comme Teams : la demi-heure. */
export const SLOT_STEP = 30;

/**
 * Le créneau choisi à la souris dans une colonne : `y0` où le bouton est enfoncé, `y1` où il est
 * relâché (pixels depuis le haut de la grille), `hour` la hauteur d'une heure, `from` la première
 * heure affichée. Arrondi à la demi-heure ; un simple clic donne la demi-heure cliquée. Borné à la
 * journée affichée (`to`, exclue).
 */
export function slotFromDrag(y0: number, y1: number, hour: number, from: number, to: number, step = SLOT_STEP): { start: number; end: number } {
  const at = (y: number) => from * 60 + (Math.max(0, y) / hour) * 60;
  const lo = Math.min(at(y0), at(y1));
  const hi = Math.max(at(y0), at(y1));
  const max = to * 60;
  let start = Math.floor(lo / step) * step;
  let end = Math.ceil(hi / step) * step;
  if (end - start < step) end = start + step;
  if (end > max) {
    end = max;
    start = Math.min(start, end - step);
  }
  return { start: Math.max(from * 60, start), end };
}

/** « HH:MM » d'un nombre de minutes depuis minuit (24:00 pour la fin de journée). */
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** L'instant UTC (« AAAA-MM-JJTHH:MM:SSZ ») d'une heure locale d'un jour (« AAAA-MM-JJ », « HH:MM »). */
export function utcInstant(day: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [y, mo, d] = day.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  if (h > 24 || mi > 59 || (h === 24 && mi > 0)) return null;
  const t = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (Number.isNaN(t.getTime())) return null;
  return `${t.toISOString().slice(0, 19)}Z`;
}

/** Une adresse mail plausible, comme le moteur la vérifie. */
export const isMailAddress = (v: string) => /^[^@\s<>"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/.test(v.trim());

/**
 * Le créneau proposé par « Nouvelle réunion » : la prochaine demi-heure d'aujourd'hui quand
 * aujourd'hui est affiché (et qu'il reste au moins une demi-heure), sinon 9 h le premier jour
 * affiché. Une demi-heure.
 */
export function nextSlot(days: Date[], now: Date, step = SLOT_STEP): { date: string; start: string; end: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = days.find((d) => iso(d) === iso(now));
  const m = Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / step) * step;
  if (today && m + step <= 24 * 60) return { date: iso(today), start: hhmm(m), end: hhmm(m + step) };
  return { date: iso(days[0] ?? now), start: "09:00", end: hhmm(9 * 60 + step) };
}

// --- Assistant de planification -----------------------------------------------------------------

/** L'état d'une personne sur un pas de temps, comme getSchedule le rend. */
export type Availability = "free" | "tentative" | "busy" | "oof" | "workingElsewhere";

/** Les horaires de travail déclarés dans Outlook : jours (« monday »…), début et fin, fuseau. */
export interface WorkingHours {
  days: string[];
  start: string;
  end: string;
  /** Nom Windows (« Romance Standard Time ») ou IANA ; vide : inconnu. */
  timeZone: string;
}

export interface PersonSchedule {
  address: string;
  me: boolean;
  /** null : pas d'horaires déclarés, la personne compte sur toute la plage. */
  workingHours?: WorkingHours | null;
  /** Agenda illisible (externe, non partagé) : la ligne reste, sans état. */
  error: string;
  /** Un état par pas depuis le début de la plage demandée. */
  view: Availability[];
  /** Les occupations précises (UTC), plus fiables que la vue quand elles sont là. */
  items: { status: Availability; start: string; end: string }[];
}

const AVAILABILITY_RANK: Record<Availability, number> = { free: 0, workingElsewhere: 0, tentative: 1, busy: 2, oof: 3 };

/** Libre pour une réunion : libre ou « travaille ailleurs » (disponible à distance, comme Teams). */
export const isAvailable = (a: Availability | "offHours" | null) => a === null || (a !== "offHours" && AVAILABILITY_RANK[a] === 0);

/**
 * L'état de la personne pour chaque pas de `count` pas de `step` minutes à partir de `from` (ms).
 * Les occupations précises priment ; à défaut, la vue (alignée sur le même début). Plusieurs
 * occupations sur un pas : la plus forte (absent > occupé > provisoire). Agenda illisible : null.
 */
export function availabilityRow(p: PersonSchedule, from: number, step: number, count: number, viewFrom = from): (Availability | null)[] {
  if (p.error) return Array.from({ length: count }, () => null);
  const ms = step * 60_000;
  const spans = p.items
    .map((i) => ({ status: i.status, a: Date.parse(i.start), b: Date.parse(i.end) }))
    .filter((i) => Number.isFinite(i.a) && Number.isFinite(i.b) && i.b > i.a);
  return Array.from({ length: count }, (_, k) => {
    const a = from + k * ms;
    const b = a + ms;
    if (p.items.length) {
      let worst: Availability = "free";
      for (const s of spans) if (s.a < b && s.b > a && AVAILABILITY_RANK[s.status] > AVAILABILITY_RANK[worst]) worst = s.status;
      return worst;
    }
    const v = p.view[Math.round((a - viewFrom) / ms)];
    return v ?? "free";
  });
}

/**
 * Les premiers créneaux où tout le monde est disponible : `need` pas consécutifs, à partir du pas
 * `after`, au plus `max`, sans chevauchement entre deux propositions.
 */
export function commonFreeSlots(rows: (Availability | "offHours" | null)[][], need: number, after = 0, max = 3): number[] {
  const count = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const free = (k: number) => rows.every((r) => isAvailable(r[k] ?? null));
  const out: number[] = [];
  for (let k = Math.max(0, after); k + need <= count && out.length < max; k++) {
    let ok = true;
    for (let j = k; j < k + need && ok; j++) ok = free(j);
    if (ok) {
      out.push(k);
      k += need - 1;
    }
  }
  return out;
}

/** Les `n` prochains jours ouvrés (lundi à vendredi) à partir de `day` inclus, « AAAA-MM-JJ ». */
export function workingDays(day: string, n: number, holiday: (day: string) => string | null = frenchHoliday): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
  const [y, m, d] = day.split("-").map(Number);
  const out: string[] = [];
  for (let k = 0; out.length < n && k < n * 3; k++) {
    const t = new Date(y, m - 1, d + k);
    if (t.getDay() === 0 || t.getDay() === 6) continue;
    const iso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    if (holiday(iso)) continue;
    out.push(iso);
  }
  return out;
}

/** Le dimanche de Pâques (calendrier grégorien, algorithme de Meeus/Jones/Butcher). */
function easter(year: number): Date {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/**
 * Le nom du jour férié français de ce jour (« AAAA-MM-JJ »), ou null : les onze jours fériés
 * nationaux, dont Lundi de Pâques, Ascension et Lundi de Pentecôte. Ni ceux d'Alsace-Moselle,
 * ni ceux d'outre-mer.
 */
export function frenchHoliday(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split("-").map(Number);
  const fixed: Record<string, string> = {
    "01-01": "Jour de l'an", "05-01": "Fête du Travail", "05-08": "Victoire 1945", "07-14": "Fête nationale",
    "08-15": "Assomption", "11-01": "Toussaint", "11-11": "Armistice 1918", "12-25": "Noël",
  };
  const md = `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (fixed[md]) return fixed[md];
  const e = easter(y);
  const shift = (n: number) => new Date(e.getFullYear(), e.getMonth(), e.getDate() + n);
  const same = (t: Date) => t.getMonth() + 1 === m && t.getDate() === d;
  if (same(shift(1))) return "Lundi de Pâques";
  if (same(shift(39))) return "Ascension";
  if (same(shift(50))) return "Lundi de Pentecôte";
  return null;
}

/**
 * Recherche sur plusieurs jours : les créneaux de `need` pas libres pour tous, jour par jour,
 * dans la plage horaire `fromMin`–`toMin` de chaque jour. Les disponibilités couvrent toute la
 * période et commencent à `rangeStart` (UTC). Au plus `perDay` propositions par jour et `max`
 * en tout ; rien avant `notBefore` (ms), pour ne pas proposer d'heure passée.
 */
export function multiDaySlots(
  people: PersonSchedule[],
  days: string[],
  rangeStart: string,
  o: { fromMin: number; toMin: number; step: number; need: number; perDay?: number; max?: number; notBefore?: number }
): { date: string; start: number }[] {
  const viewFrom = Date.parse(rangeStart);
  const count = Math.floor((o.toMin - o.fromMin) / o.step);
  const out: { date: string; start: number }[] = [];
  for (const day of days) {
    if (out.length >= (o.max ?? 6)) break;
    const at = utcInstant(day, hhmm(o.fromMin));
    if (!at) continue;
    const from = Date.parse(at);
    const rows = people.map((p) => planRow(p, from, o.step, count, viewFrom));
    const after = o.notBefore ? Math.max(0, Math.ceil((o.notBefore - from) / (o.step * 60_000))) : 0;
    for (const k of commonFreeSlots(rows, o.need, after, o.perDay ?? 2)) {
      if (out.length >= (o.max ?? 6)) break;
      out.push({ date: day, start: o.fromMin + k * o.step });
    }
  }
  return out;
}

/** Les fuseaux Windows les plus courants (ce qu'Outlook rend) vers leur nom IANA. */
const WINDOWS_ZONES: Record<string, string> = {
  "romance standard time": "Europe/Paris",
  "w. europe standard time": "Europe/Berlin",
  "central europe standard time": "Europe/Budapest",
  "central european standard time": "Europe/Warsaw",
  "gmt standard time": "Europe/London",
  "greenwich standard time": "Atlantic/Reykjavik",
  "utc": "UTC",
  "coordinated universal time": "UTC",
  "e. europe standard time": "Europe/Chisinau",
  "fle standard time": "Europe/Kiev",
  "gtb standard time": "Europe/Bucharest",
  "morocco standard time": "Africa/Casablanca",
  "w. central africa standard time": "Africa/Lagos",
  "eastern standard time": "America/New_York",
  "central standard time": "America/Chicago",
  "mountain standard time": "America/Denver",
  "pacific standard time": "America/Los_Angeles",
  "india standard time": "Asia/Kolkata",
  "singapore standard time": "Asia/Singapore",
  "tokyo standard time": "Asia/Tokyo",
  "china standard time": "Asia/Shanghai",
  "aus eastern standard time": "Australia/Sydney",
};

/** Le nom IANA d'un fuseau rendu par Outlook (Windows ou déjà IANA) ; null si inconnu. */
export function ianaZone(name: string): string | null {
  const n = name.trim();
  if (!n) return null;
  const mapped = WINDOWS_ZONES[n.toLowerCase()];
  const zone = mapped ?? n;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Jour de la semaine et minutes depuis minuit d'un instant (ms) dans un fuseau IANA (null : local). */
function wallClock(t: number, zone: string | null): { day: string; minutes: number } {
  if (!zone) {
    const d = new Date(t);
    return { day: WEEKDAY_NAMES[d.getDay()], minutes: d.getHours() * 60 + d.getMinutes() };
  }
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return { day: get("weekday").toLowerCase(), minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * Le pas commençant à `t` (ms) et durant `step` minutes tombe-t-il dans les horaires de travail ?
 * Lus dans le fuseau déclaré (un fuseau inconnu : l'heure locale de ce poste). Sans horaires : oui.
 */
export function withinWorkingHours(wh: WorkingHours | null | undefined, t: number, step: number): boolean {
  if (!wh || !wh.days.length) return true;
  if (!/^\d{2}:\d{2}$/.test(wh.start) || !/^\d{2}:\d{2}$/.test(wh.end)) return true;
  const a = toMinutes(wh.start), b = toMinutes(wh.end);
  const { day, minutes } = wallClock(t, ianaZone(wh.timeZone));
  if (!wh.days.includes(day)) return false;
  // Horaires qui passent minuit (22:00–06:00) : dedans avant la fin ou après le début.
  return b > a ? minutes >= a && minutes + step <= b : minutes >= a || minutes + step <= b;
}

/** Un pas pour l'assistant : l'état d'occupation, « hors horaires », ou null (agenda illisible). */
export type PlanCell = Availability | "offHours" | null;

/** availabilityRow, puis « hors horaires » sur les pas libres en dehors des horaires de travail. */
export function planRow(p: PersonSchedule, from: number, step: number, count: number, viewFrom = from): PlanCell[] {
  return availabilityRow(p, from, step, count, viewFrom).map((c, k) =>
    c !== null && isAvailable(c) && !withinWorkingHours(p.workingHours, from + k * step * 60_000, step) ? "offHours" : c
  );
}
