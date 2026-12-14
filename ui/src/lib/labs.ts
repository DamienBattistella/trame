// Présence : mise en forme des synthèses « Ma journée » et « Quand joindre ».
// Logique pure, testée dans tests/labs.test.ts.
import type { Presence } from "../types.ts";
import { fold } from "./textSearch.ts";

export type DayCategory = "meeting" | "working" | "pause" | "offline";

export interface MyDaySummary {
  day: string;
  observedSeconds: number;
  firstAt: string | null;
  lastAt: string | null;
  byCategory: Record<DayCategory, number>;
  meetings: { count: number; seconds: number };
  focus: { start: string; end: string; seconds: number }[];
  timeline: { start: string; end: string; presence: Presence }[];
}

export interface ReachPerson {
  threadId: string;
  name: string;
  hours: { hour: number; ratio: number | null }[];
  best: [number, number][];
  knownHours: number;
}

/** Même rangement que le moteur (`labs._category`) : la frise et la légende disent la même chose. */
export function categoryOf(p: Presence): DayCategory {
  if (p === "in_meeting" || p === "in_call" || p === "presenting") return "meeting";
  if (p === "available" || p === "busy" || p === "dnd") return "working";
  if (p === "brb" || p === "away") return "pause";
  return "offline";
}

const PRESENCES: readonly Presence[] = ["available", "busy", "in_call", "in_meeting", "presenting", "dnd", "brb", "away", "ooo", "offline"];
const HM = /^\d{2}:\d{2}$/;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const hm = (v: unknown) => (typeof v === "string" && HM.test(v) ? v : null);

export function mapMyDay(s: any): MyDaySummary {
  const c = s?.by_category ?? {};
  return {
    day: String(s?.day ?? ""),
    observedSeconds: num(s?.observed_seconds),
    firstAt: hm(s?.first_at),
    lastAt: hm(s?.last_at),
    byCategory: { meeting: num(c.meeting), working: num(c.working), pause: num(c.pause), offline: num(c.offline) },
    meetings: { count: num(s?.meetings?.count), seconds: num(s?.meetings?.seconds) },
    focus: (Array.isArray(s?.focus) ? s.focus : [])
      .filter((f: any) => hm(f?.start) && hm(f?.end))
      .map((f: any) => ({ start: f.start, end: f.end, seconds: num(f.seconds) })),
    timeline: (Array.isArray(s?.timeline) ? s.timeline : [])
      .filter((t: any) => hm(t?.start) && hm(t?.end) && PRESENCES.includes(t?.presence))
      .map((t: any) => ({ start: t.start, end: t.end, presence: t.presence as Presence })),
  };
}

export function mapReachPerson(p: any): ReachPerson {
  return {
    threadId: String(p?.thread_id ?? ""),
    name: String(p?.name ?? ""),
    hours: (Array.isArray(p?.hours) ? p.hours : []).map((h: any) => ({
      hour: num(h?.hour),
      ratio: typeof h?.ratio === "number" ? Math.min(1, Math.max(0, h.ratio)) : null,
    })),
    best: (Array.isArray(p?.best) ? p.best : []).filter((r: any) => Array.isArray(r) && r.length === 2).map((r: any) => [num(r[0]), num(r[1])] as [number, number]),
    knownHours: num(p?.known_hours),
  };
}

/** « 1 h 05 », « 45 min », « 0 min ». */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}

/** « 09:30 » → « 9 h 30 », « 14:00 » → « 14 h ». */
export function clock(value: string): string {
  const [h, m] = value.split(":").map(Number);
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}

/** Plages joignables : « 9 h – 11 h, 14 h – 15 h » ; vide si rien de sûr. */
export function bestText(best: [number, number][]): string {
  return best.map(([from, to]) => `${from} h – ${to} h`).join(", ");
}

/** Ce que la ligne d'une personne dit, en une phrase. */
export function reachSentence(p: ReachPerson): string {
  if (p.knownHours < 3) return "Pas encore assez d'observations.";
  if (!p.best.length) return "Rarement disponible aux heures observées.";
  return `Souvent disponible ${bestText(p.best)}.`;
}

/** En-tête d'une conversation 1:1 : « souvent disponible 9 h – 11 h », ou rien tant que ce n'est pas sûr. */
export function reachHint(p: ReachPerson | undefined): string | null {
  if (!p || p.knownHours < 3 || !p.best.length) return null;
  return `Souvent disponible ${p.best.map(([from, to]) => `${from}–${to} h`).join(", ")}`;
}

/** Les personnes avec une plage sûre d'abord, puis par nom. */
export function sortReach(people: ReachPerson[]): ReachPerson[] {
  const rank = (p: ReachPerson) => (p.knownHours < 3 ? 2 : p.best.length ? 0 : 1);
  return [...people].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "fr"));
}

/** Personnes dont le nom contient tous les mots de la requête, sans accents ni casse. */
export function filterReach(people: ReachPerson[], query: string): ReachPerson[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return people;
  return people.filter((p) => {
    const name = fold(p.name);
    return words.every((w) => name.includes(w));
  });
}

/** Part de chaque catégorie dans le temps observé, en %, arrondie à l'entier, total 100. */
export function categoryShares(byCategory: Record<DayCategory, number>): Record<DayCategory, number> {
  const keys: DayCategory[] = ["meeting", "working", "pause", "offline"];
  const total = keys.reduce((s, k) => s + byCategory[k], 0);
  const out = { meeting: 0, working: 0, pause: 0, offline: 0 } as Record<DayCategory, number>;
  if (!total) return out;
  const raw = keys.map((k) => (byCategory[k] / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => [v - floors[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  keys.forEach((k, i) => (out[k] = floors[i]));
  return out;
}

const minutesOf = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return h * 60 + m;
};

/** Position d'une plage sur une frise de `from` h à `to` h, en % (gauche, largeur). */
export function timelineBox(start: string, end: string, from = 7, to = 20): { left: number; width: number } | null {
  const span = (to - from) * 60;
  const a = Math.max(minutesOf(start) - from * 60, 0);
  const b = Math.min(minutesOf(end) - from * 60, span);
  if (b <= a) return null;
  return { left: (a / span) * 100, width: ((b - a) / span) * 100 };
}

// --- aperçu (moteur absent) ---

export const DEMO_MY_DAY: MyDaySummary = {
  day: "",
  observedSeconds: 8.5 * 3600,
  firstAt: "08:42",
  lastAt: "18:10",
  byCategory: { meeting: 2.75 * 3600, working: 4.5 * 3600, pause: 0.75 * 3600, offline: 0.5 * 3600 },
  meetings: { count: 4, seconds: 2.75 * 3600 },
  focus: [
    { start: "08:42", end: "10:00", seconds: 78 * 60 },
    { start: "14:30", end: "16:00", seconds: 90 * 60 },
  ],
  timeline: [
    { start: "08:42", end: "10:00", presence: "available" },
    { start: "10:00", end: "11:00", presence: "in_meeting" },
    { start: "11:00", end: "12:15", presence: "busy" },
    { start: "12:15", end: "13:00", presence: "away" },
    { start: "13:00", end: "13:30", presence: "offline" },
    { start: "13:30", end: "14:30", presence: "in_call" },
    { start: "14:30", end: "16:00", presence: "dnd" },
    { start: "16:00", end: "17:00", presence: "in_meeting" },
    { start: "17:00", end: "18:10", presence: "available" },
  ],
};

const demoHours = (ratios: (number | null)[]) => ratios.map((ratio, i) => ({ hour: 7 + i, ratio }));

export const DEMO_REACH: ReachPerson[] = [
  { threadId: "19:bb22@thread.v2", name: "Lucas Bernard", hours: demoHours([null, 0.8, 0.9, 0.7, 0.3, 0.2, 0.4, 0.75, 0.8, 0.5, 0.2, null, null]), best: [[8, 11], [14, 16]], knownHours: 11 },
  { threadId: "19:aa11@thread.v2", name: "Sofia Marino", hours: demoHours([null, null, 0.2, 0.3, 0.1, 0.4, 0.5, 0.3, 0.2, 0.65, 0.7, 0.4, null]), best: [[16, 18]], knownHours: 10 },
  { threadId: "demo-3", name: "Inès Robert", hours: demoHours([null, null, null, 0.5, null, null, null, null, null, null, null, null, null]), best: [], knownHours: 1 },
];
