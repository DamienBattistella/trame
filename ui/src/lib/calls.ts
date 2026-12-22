// Appels dans Trame : liens de la fenêtre d'appel, historique de la section Appels, et état
// d'un appel (entrant, en cours, en préparation). Fonctions pures, testées dans tests/calls.test.ts.
//
// Un appel passe par une page Teams web montrée dans Trame (à la place de la section, à côté, ou
// dans la fenêtre « Appel · Trame ») : Trame choisit le lien, Teams fait le reste. Un appel reçu sonne dans Teams intégré : le pont l'annonce, Trame
// propose Répondre / Refuser, et l'interface suit l'appel jusqu'à sa fin.
import type { TeamsCall } from "../api.ts";
import type { CallsFilter, CallView } from "../types.ts";
import { meetingUrl } from "./meeting.ts";
import { dayLabel } from "./teamsActivity.ts";

// webjoin demande au lanceur Teams de rejoindre la réunion sur le Web.
const MEETING_WEB_PARAMS = new Map([
  ["webjoin", "true"],
  ["msLaunch", "false"],
  ["suppressPrompt", "true"],
  ["suppressAutoDownload", "true"],
  ["directDl", "false"],
]);
const HOSTS = new Set(["teams.microsoft.com", "teams.cloud.microsoft", "teams.live.com"]);
const CALL_PATHS = ["/l/call/", "/l/meetup-join/", "/meet/"];

/** Un lien que la fenêtre d'appel accepte (même règle que l'application de bureau), sinon null. */
export function callWindowUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 4096 || /[\s\u0000-\u001f]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.port || u.username || u.password || !HOSTS.has(u.hostname)) return null;
  return CALL_PATHS.some((p) => u.pathname.startsWith(p) && u.pathname.length > p.length) ? raw : null;
}

/** Le lien d'une réunion, prêt pour la fenêtre d'appel : la page web sans détour par l'application. */
export function inAppMeetingUrl(raw: unknown): string | null {
  const url = meetingUrl(raw);
  if (!url) return null;
  const parsed = new URL(url);
  const query = parsed.search.slice(1).split("&").filter((parameter) => {
    const name = new URLSearchParams(parameter).keys().next().value;
    return name !== undefined && !MEETING_WEB_PARAMS.has(name);
  });
  for (const [name, value] of MEETING_WEB_PARAMS) query.push(`${name}=${value}`);
  return `${parsed.origin}${parsed.pathname}?${query.join("&")}${parsed.hash}`;
}

// --- Historique (section Appels) -----------------------------------------------------------

const ms = (iso: string | null | undefined) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
};
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Les appels que montre le filtre choisi, et dont le correspondant répond à la recherche. */
export function filterCalls(calls: readonly TeamsCall[], filter: CallsFilter, query = ""): TeamsCall[] {
  const q = fold(query.trim());
  return calls.filter((c) => {
    if (filter === "missed" && !c.missed) return false;
    if (filter === "incoming" && c.direction !== "incoming") return false;
    if (filter === "outgoing" && c.direction !== "outgoing") return false;
    return !q || fold(c.with || "").includes(q);
  });
}

/** Par jour (« Aujourd'hui », « Hier », « Lundi 8 décembre »…), du plus récent au plus ancien. */
export function groupCallsByDay(calls: readonly TeamsCall[], now = new Date()): { day: string; calls: TeamsCall[] }[] {
  const sorted = [...calls].sort((a, b) => (ms(b.at) || 0) - (ms(a.at) || 0));
  const out: { day: string; calls: TeamsCall[] }[] = [];
  for (const c of sorted) {
    const day = dayLabel(c.at, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.calls.push(c);
    else out.push({ day, calls: [c] });
  }
  return out;
}

/** Fenêtre des manqués comptés tant que la section Appels n'a jamais été ouverte. */
export const UNSEEN_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Appels manqués arrivés après la dernière visite de la section (24 h, sans visite enregistrée). */
export function missedSince(calls: readonly TeamsCall[], seenAt: string | null, now = new Date()): number {
  const since = seenAt ? ms(seenAt) : now.getTime() - UNSEEN_WINDOW_MS;
  const from = Number.isFinite(since) ? since : now.getTime() - UNSEEN_WINDOW_MS;
  return calls.filter((c) => c.missed && c.direction === "incoming" && ms(c.at) > from).length;
}

/** Les avis d'appel manqué du moteur arrivés après la dernière visite de la section Appels (la
 *  pastille du rail). Sans visite enregistrée, tous comptent ; un avis sans heure ne compte qu'alors. */
export function missedNoticesSince(notices: ReadonlyArray<{ at?: string | null }>, seenAt: string | null): number {
  const since = seenAt ? ms(seenAt) : NaN;
  if (!Number.isFinite(since)) return notices.length;
  return notices.filter((n) => ms(n.at) > since).length;
}

/** L'instant présent comme le garde le moteur (heure locale, sans fuseau) : « 2026-12-10T09:30:00 ». */
export function localIso(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Qui rappeler : la personne (son id Teams) d'abord, sinon la conversation (un groupe). */
export function callBackTarget(call: Pick<TeamsCall, "mri" | "threadId">): { mri: string } | { threadId: string } | null {
  if (call.mri) return { mri: call.mri };
  if (call.threadId) return { threadId: call.threadId };
  return null;
}

/** Libellé d'un appel de l'historique : « Appel manqué », « Appel reçu », « Appel passé », « Sans réponse ». */
export function callLabel(call: Pick<TeamsCall, "missed" | "direction" | "durationS">): string {
  if (call.missed) return "Appel manqué";
  if (call.direction === "incoming") return "Appel reçu";
  return call.durationS ? "Appel passé" : "Sans réponse";
}

/** Durée lisible : « 12 min 22 s », « 45 s », « 1 h 02 » ; "" pour un appel sans durée. */
export function callDurationLabel(s: number): string {
  if (!s || s < 0) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${String(m).padStart(2, "0")}`;
  return m ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`;
}

// --- État d'un appel -----------------------------------------------------------------------

/** La page où se déroule un appel : Teams intégré (appel reçu) ou celle ouverte pour un appel passé. */
export type CallWindow = "teams-web" | "teams-call";

export type IncomingCall = {
  id: number;
  caller: string;
  video: boolean;
  /** ringing : à décider ; answering / declining : le geste est parti, pas encore prouvé. */
  phase: "ringing" | "answering" | "declining";
};

export type OutgoingCall = { key: string; label: string; video: boolean };

export type CallState = {
  incoming: IncomingCall | null;
  /** Un appel en cours, et où. */
  active: CallWindow | null;
  /** Avec qui, ou quelle réunion ; "" si Trame ne le sait pas. */
  label: string;
  /** Teams intégré a été montré par Trame pour cet appel : il retourne hors écran à la fin. */
  shownForCall: boolean;
  /** Disposition choisie pour cet appel ; null : celle retenue dans les réglages. */
  view: CallView | null;
  /** Un appel en préparation (lien demandé au moteur, fenêtre pas encore ouverte). */
  outgoing: OutgoingCall | null;
};

export const NO_CALL: CallState = { incoming: null, active: null, label: "", shownForCall: false, view: null, outgoing: null };

export type CallAction =
  | { type: "bridge"; event: "ringing" | "active" | "idle"; id: number; caller: string; video: boolean }
  | { type: "answer" }
  | { type: "answer-failed" }
  | { type: "shown-for-call" }
  | { type: "decline" }
  | { type: "decline-failed" }
  | { type: "dial"; key: string; label: string; video: boolean }
  | { type: "dial-open"; key: string }
  | { type: "dial-failed"; key: string }
  | { type: "call-window-open"; label?: string }
  | { type: "call-window-closed" }
  | { type: "view"; view: CallView };

/** L'état suivant. Un geste se voit tout de suite (« Connexion… », carte retirée), et un refus
 *  ramène l'état d'avant ; seul un événement du pont dit qu'un appel a été pris ou s'est fini. */
export function callReducer(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case "bridge": {
      if (action.event === "ringing") {
        const same = state.incoming && state.incoming.id === action.id;
        const incoming: IncomingCall = same
          ? { ...state.incoming!, caller: action.caller || state.incoming!.caller, video: action.video }
          : { id: action.id, caller: action.caller, video: action.video, phase: "ringing" };
        return { ...state, incoming };
      }
      if (action.event === "active") return { ...state, incoming: null, active: "teams-web", label: state.incoming?.caller || action.caller };
      // idle : l'appel reçu ne sonne plus (pris ailleurs, refusé, raccroché) ou s'est fini.
      if (state.active === "teams-call") return { ...state, incoming: null, shownForCall: false };
      return { ...NO_CALL, outgoing: state.outgoing };
    }
    case "answer":
      return state.incoming ? { ...state, incoming: { ...state.incoming, phase: "answering" } } : state;
    case "answer-failed":
    case "decline-failed":
      return state.incoming ? { ...state, incoming: { ...state.incoming, phase: "ringing" } } : state;
    case "shown-for-call":
      return { ...state, shownForCall: true };
    case "decline":
      return state.incoming ? { ...state, incoming: { ...state.incoming, phase: "declining" } } : state;
    case "dial":
      return { ...state, outgoing: { key: action.key, label: action.label, video: action.video } };
    case "dial-open":
      return state.outgoing?.key === action.key ? { ...state, outgoing: null, active: "teams-call", label: state.outgoing.label } : state;
    case "dial-failed":
      return state.outgoing?.key === action.key ? { ...state, outgoing: null } : state;
    case "call-window-open":
      return state.active === "teams-call" ? state : { ...state, active: "teams-call", label: action.label ?? "" };
    case "call-window-closed":
      return state.active === "teams-call" ? { ...state, active: null, label: "", view: null } : state;
    case "view":
      return state.view === action.view ? state : { ...state, view: action.view };
  }
}

/** Ce que l'état demande de faire de Teams intégré à la fin d'un appel : le remettre hors écran
 *  s'il avait été montré pour l'appel (jamais s'il était déjà ouvert par l'utilisateur). */
export function parkAfter(prev: CallState, next: CallState): boolean {
  return prev.shownForCall && !next.shownForCall;
}

// --- L'appel dans la fenêtre de Trame --------------------------------------------------------

/** La page Teams à montrer dans Trame, ou null : pas d'appel, ou un appel dans sa fenêtre. Teams
 *  intégré ne s'y montre que pour un appel (`shownForCall`), dès « Répondre » : le micro et la
 *  caméra s'autorisent dans la page. */
export function stagedCall(state: CallState, preferred: CallView): CallWindow | null {
  if ((state.view ?? preferred) === "window") return null;
  if (state.active === "teams-call") return "teams-call";
  return state.shownForCall ? "teams-web" : null;
}

export type Box = { x: number; y: number; width: number; height: number };

/** Sous cette taille, la page d'appel n'est plus lisible : mieux vaut la cacher un instant. */
const MIN_STAGE = { width: 240, height: 180 };

/**
 * La place de la page Teams dans la sienne (`slot`), sans rien recouvrir de Trame. C'est une vue
 * native : elle passe au-dessus de toute l'interface, donc un toast, un menu ou un dialogue de
 * Trame s'afficherait dessous. Elle se resserre pour laisser un petit élément visible, et se
 * retire (null, l'appel continue) quand il ne reste pas assez de place.
 */
export function placeCall(slot: Box, obstacles: readonly Box[]): Box | null {
  let [left, top, right, bottom] = [slot.x, slot.y, slot.x + slot.width, slot.y + slot.height];
  for (const o of obstacles) {
    const [ox, oy, oRight, oBottom] = [o.x, o.y, o.x + o.width, o.y + o.height];
    if (o.width <= 0 || o.height <= 0 || ox >= right || oRight <= left || oy >= bottom || oBottom <= top) continue;
    const cuts = [
      [left, top, right, oy],
      [left, oBottom, right, bottom],
      [left, top, ox, bottom],
      [oRight, top, right, bottom],
    ];
    const area = ([l, t, r, b]: number[]) => Math.max(0, r - l) * Math.max(0, b - t);
    [left, top, right, bottom] = cuts.reduce((best, c) => (area(c) > area(best) ? c : best));
  }
  const box = { x: left, y: top, width: right - left, height: bottom - top };
  return box.width < MIN_STAGE.width || box.height < MIN_STAGE.height ? null : box;
}
