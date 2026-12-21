// Fiche avant réunion (#469) : mapping de la réponse du moteur, cible d'une réunion, préparation
// optimiste et notifications. Logique pure, testée dans ui/tests/meetingBrief.test.ts.
import { inQuietHours, type NotifyPrefs } from "./notifyPrefs.ts";
import type { CalendarEvent, Meeting } from "../types.ts";

/** report : écrit dans le compte-rendu ; inferred : déduit par le modèle. */
export type BriefOrigin = "report" | "inferred";

export interface BriefItem {
  text: string;
  owner: string;
  due: string;
  source: BriefOrigin;
}

export interface BriefSource {
  kind: "report" | "transcript";
  origin: "github" | "local";
  date: string;
  label: string;
  url: string;
  path: string;
}

export interface BriefPerson {
  name: string;
  role: string;
  team: string;
  response: string;
}

export interface MeetingBrief {
  key: string;
  title: string;
  date: string;
  generatedAt: string;
  automatic: boolean;
  /** « local » : fiche reprise du compte-rendu sans le modèle. */
  brain: string;
  summary: string;
  openActions: BriefItem[];
  decisions: BriefItem[];
  topics: BriefItem[];
  participants: BriefPerson[];
  sources: BriefSource[];
  lastOccurrence: { date: string; title: string } | null;
  errors: string[];
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

const mapItem = (i: any): BriefItem => ({
  text: str(i?.text),
  owner: str(i?.owner),
  due: str(i?.due),
  // Origine inconnue : « déduit », jamais « écrit dans le compte-rendu ».
  source: i?.source === "report" ? "report" : "inferred",
});

export function mapMeetingBrief(b: any): MeetingBrief {
  return {
    key: str(b?.key),
    title: str(b?.title),
    date: str(b?.date),
    generatedAt: str(b?.generatedAt),
    automatic: Boolean(b?.automatic),
    brain: str(b?.brain),
    summary: str(b?.summary),
    openActions: list(b?.openActions).map(mapItem).filter((i) => i.text),
    decisions: list(b?.decisions).map(mapItem).filter((i) => i.text),
    topics: list(b?.topics).map(mapItem).filter((i) => i.text),
    participants: list(b?.participants)
      .map((p) => ({ name: str(p?.name), role: str(p?.role), team: str(p?.team), response: str(p?.response) }))
      .filter((p) => p.name),
    sources: list(b?.sources).map((s) => ({
      kind: s?.kind === "transcript" ? "transcript" : "report",
      origin: s?.origin === "github" ? "github" : "local",
      date: str(s?.date),
      label: str(s?.label),
      url: str(s?.url),
      path: str(s?.path),
    })),
    lastOccurrence: b?.lastOccurrence ? { date: str(b.lastOccurrence.date), title: str(b.lastOccurrence.title) } : null,
    errors: list(b?.errors).map(str).filter(Boolean),
  };
}

/** Ce que le moteur demande pour préparer une fiche (corps de POST /api/meeting-brief). */
export interface BriefTarget {
  title: string;
  date: string;
  start: string;
  threadId: string;
  eventId: string;
  meetingId: string;
  organizer: string;
  attendees: { name: string; response: string; optional: boolean }[];
}

/** La cible d'une réunion à venir, depuis l'agenda (participants compris) et/ou la liste des
 *  réunions (conversation de réunion). null pour ce qui n'a pas de fiche : passé, annulé, privé,
 *  journée entière, ou sans titre ni conversation. */
export function briefTargetOf(item: { event: CalendarEvent | null; meeting: Meeting | null; title: string; date: string | null; start?: string | null }): BriefTarget | null {
  const e = item.event;
  const m = item.meeting;
  if (!item.date || (e && (e.cancelled || e.private || e.allDay || e.ended))) return null;
  const threadId = e?.threadId || m?.threadId || "";
  if (!threadId && !item.title.trim()) return null;
  return {
    title: item.title,
    date: item.date,
    start: item.start ?? "",
    threadId,
    eventId: e?.eventId ?? "",
    meetingId: m?.meetingId ?? "",
    organizer: e?.organizer || m?.organizer || "",
    attendees: (e?.attendees ?? []).map((a) => ({ name: a.name, response: a.response, optional: a.optional })),
  };
}

export const targetKey = (t: BriefTarget) => `${t.threadId || t.title}|${t.date}`;

// ── Préparation optimiste ─────────────────────────────────────────────────────
// Au clic, la section dit tout de suite « Préparation… » ; une fiche déjà là reste affichée,
// atténuée, jusqu'à la nouvelle. Un refus ramène la fiche d'avant, avec l'erreur.

export interface BriefView {
  brief: MeetingBrief | null;
  /** idle : rien en cours ; loading : relue du moteur ; preparing : préparation en cours. */
  state: "idle" | "loading" | "preparing";
  error: string | null;
}

export const emptyView = (): BriefView => ({ brief: null, state: "idle", error: null });
export const startPrepare = (v: BriefView): BriefView => ({ ...v, state: "preparing", error: null });
export const prepareDone = (_v: BriefView, brief: MeetingBrief): BriefView => ({ brief, state: "idle", error: null });
export const prepareFailed = (v: BriefView, error: string): BriefView => ({ brief: v.brief, state: "idle", error });
/** Une relecture qui arrive pendant une préparation ne l'écrase pas. */
export const loaded = (v: BriefView, brief: MeetingBrief | null): BriefView =>
  v.state === "preparing" ? v : { brief: brief ?? v.brief, state: "idle", error: v.error };

/** Rien d'utile à montrer : ni élément, ni participant (la section reste repliée en une ligne). */
export const briefIsEmpty = (b: MeetingBrief) =>
  !b.openActions.length && !b.decisions.length && !b.topics.length && !b.participants.length;

// ── Notifications ─────────────────────────────────────────────────────────────

export interface BriefNotice {
  id: string;
  title: string;
  body: string;
  key: string;
  date: string;
  at: string;
}

export const mapBriefNotice = (n: any): BriefNotice => ({
  id: str(n?.id), title: str(n?.title), body: str(n?.body), key: str(n?.key), date: str(n?.date), at: str(n?.at),
});

/** Les notifications à montrer pour des fiches fraîchement préparées : aucune en mode silencieux
 *  ou en heures calmes ; regroupées au-delà de deux ; le titre de la réunion caché pendant un
 *  partage d'écran. */
export function briefToasts(fresh: BriefNotice[], prefs: NotifyPrefs, now: Date, hideText = false): { title: string; body: string }[] {
  if (!fresh.length || prefs.silent || inQuietHours(prefs, now)) return [];
  if (fresh.length > 2) return [{ title: `${fresh.length} fiches avant réunion prêtes`, body: "Elles sont dans Calendrier › Préparer." }];
  return fresh.map((n) => ({ title: n.title, body: hideText ? "Elle est dans Calendrier › Préparer." : n.body }));
}

// ── Démo (sans moteur) ────────────────────────────────────────────────────────

export function demoMeetingBrief(t: BriefTarget, now: Date = new Date()): MeetingBrief {
  const prev = new Date(`${t.date}T12:00:00`);
  prev.setDate(prev.getDate() - 7);
  const last = prev.toISOString().slice(0, 10);
  return {
    key: targetKey(t),
    title: t.title,
    date: t.date,
    // Heure locale, comme le moteur (isoformat de l'heure du poste).
    generatedAt: new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19),
    automatic: false,
    brain: "claude",
    summary: "La dernière fois, la date de livraison a été fixée ; deux actions restent ouvertes.",
    openActions: [
      { text: "Relancer l'éditeur sur le connecteur", owner: "Alice Martin", due: "vendredi", source: "report" },
      { text: "Rédiger la note de version", owner: "Thomas Petit", due: "", source: "report" },
    ],
    decisions: [{ text: "Livraison de la 10.2 le 15 janvier", owner: "", due: "", source: "report" }],
    topics: [
      { text: "Migration des comptes : toujours sans porteur", owner: "", due: "", source: "report" },
      { text: "Le planning de janvier paraît tendu", owner: "", due: "", source: "inferred" },
    ],
    participants: [
      { name: t.organizer || "Alice Martin", role: "Cheffe de projet", team: "Plateforme", response: "organizer" },
      ...t.attendees.filter((a) => a.name !== (t.organizer || "Alice Martin")).slice(0, 4)
        .map((a) => ({ name: a.name, role: "", team: "", response: a.response })),
    ],
    sources: [{ kind: "report", origin: "github", date: last, label: `Wifsimster/passerelle · reports/${last}-point-hebdo`,
                url: `https://github.com/Wifsimster/passerelle/blob/HEAD/docs/reports/${last}-point-hebdo.md`, path: "" }],
    lastOccurrence: { date: last, title: t.title },
    errors: [],
  };
}
