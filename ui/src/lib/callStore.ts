// L'état d'appel de l'interface, partagé hors de React : le relais du pont (TeamsWebRelay) y
// verse les événements de Teams intégré, les boutons d'appel y posent leurs gestes. Les
// composants le lisent par useSyncExternalStore. Les règles sont dans calls.ts (callReducer).
import type { CallView } from "../types.ts";
import { type CallAction, type CallState, NO_CALL, callReducer, parkAfter, stagedCall } from "./calls.ts";

let state: CallState = NO_CALL;
const listeners = new Set<() => void>();
const parkers = new Set<() => void>();

export function callState(): CallState {
  return state;
}

// La disposition retenue dans les réglages, pour les gestes faits hors de React.
let preferred: CallView = "full";
export function setPreferredCallView(view: CallView): void {
  preferred = view;
}
/** La disposition de l'appel : celle choisie pour lui, sinon celle des réglages. */
export const callView = (): CallView => state.view ?? preferred;

/** L'utilisateur va ailleurs dans Trame : l'appel qui prenait toute la place passe à côté, pour
 *  cet appel seulement (la disposition retenue ne change pas). */
export function makeRoomForSection(): void {
  if (stagedCall(state, preferred) && callView() === "full") dispatchCall({ type: "view", view: "side" });
}

export function subscribeCalls(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Appelé quand Teams intégré, montré pour un appel, doit retourner hors écran (fin de l'appel). */
export function onParkAfterCall(fn: () => void): () => void {
  parkers.add(fn);
  return () => parkers.delete(fn);
}

export function dispatchCall(action: CallAction): void {
  const prev = state;
  const next = callReducer(prev, action);
  if (next === prev) return;
  state = next;
  for (const fn of listeners) fn();
  if (parkAfter(prev, next)) for (const fn of parkers) fn();
}

// Réponses du pont aux gestes d'appel (ids « call:N »), attendues par leur auteur.
let seq = 0;
const waiting = new Map<string, (r: { ok: boolean; result?: any; error?: string }) => void>();

/** Un id de commande d'appel, et la promesse de sa réponse (null si elle n'arrive pas à temps). */
export function callCommand(timeoutMs = 8000): { id: string; reply: Promise<{ ok: boolean; result?: any; error?: string } | null> } {
  const id = `call:${++seq}`;
  const reply = new Promise<{ ok: boolean; result?: any; error?: string } | null>((resolve) => {
    const t = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, timeoutMs);
    waiting.set(id, (r) => {
      clearTimeout(t);
      waiting.delete(id);
      resolve(r);
    });
  });
  return { id, reply };
}

/** Une réponse du pont : true si elle répondait à un geste d'appel (elle ne va pas au moteur). */
export function takeCallReply(payload: { id?: unknown; ok?: boolean; result?: unknown; error?: string }): boolean {
  const id = typeof payload?.id === "string" ? payload.id : "";
  if (!id.startsWith("call:")) return false;
  waiting.get(id)?.({ ok: Boolean(payload.ok), result: payload.result, error: payload.error });
  return true;
}

/** Pour les tests : repartir de zéro. */
export function resetCalls(): void {
  state = NO_CALL;
  preferred = "full";
  waiting.clear();
}
