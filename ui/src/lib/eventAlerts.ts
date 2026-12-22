/** Rappels du calendrier : le moteur dit quand (15 min avant, puis à l'heure), ici on décide
 *  lesquels montrer, où, et avec quel texte. */

import { inQuietHours, type NotifyPrefs } from "./notifyPrefs.ts";

export interface EventNotice {
  /** Stable (moment, heure, titre) : le même rappel n'est jamais montré deux fois. */
  id: string;
  kind: "soon" | "start";
  title: string;
  /** ISO avec fuseau. */
  start: string;
  end: string | null;
  location: string;
  joinUrl: string;
}

export const mapEventNotice = (n: any): EventNotice => ({
  id: String(n?.id ?? ""), kind: n?.kind === "start" ? "start" : "soon", title: String(n?.title ?? ""),
  start: String(n?.start ?? ""), end: typeof n?.end === "string" ? n.end : null,
  location: String(n?.location ?? ""), joinUrl: String(n?.join_url ?? ""),
});

const MINUTE = 60_000;
/** Passé ce délai après le début, « ça commence » n'est plus vrai (même valeur que le moteur). */
const GRACE = 5 * MINUTE;

/** Les rappels pas encore montrés et encore vrais : une fenêtre qui s'ouvre ou se reconnecte
 *  montre le rappel en cours, jamais ceux d'événements passés. Du plus ancien au plus récent. */
export function freshAlerts(notices: EventNotice[], seen: ReadonlySet<string>, now: Date): EventNotice[] {
  const t = now.getTime();
  return notices
    .filter((n) => {
      const start = Date.parse(n.start);
      return !seen.has(n.id) && (n.kind === "soon" ? t < start : t < start + GRACE);
    })
    .reverse();
}

/** Où le montrer : dans Trame au premier plan, sinon par Windows. Le mode silencieux coupe tout ;
 *  les heures calmes et l'interrupteur ne concernent que la notification Windows. */
export function alertChannel(focused: boolean, enabled: boolean, prefs: NotifyPrefs, now: Date): "app" | "windows" | null {
  if (prefs.silent) return null;
  if (focused) return "app";
  return enabled && !inQuietHours(prefs, now) ? "windows" : null;
}

const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** `hideText` : partage d'écran, ni titre ni lieu. */
export function alertText(n: EventNotice, now: Date, hideText = false): { title: string; body: string } {
  const what = hideText ? "un événement du calendrier" : n.title;
  const left = Math.max(1, Math.ceil((Date.parse(n.start) - now.getTime()) / MINUTE));
  const slot = n.end ? `${hm(n.start)} – ${hm(n.end)}` : hm(n.start);
  return {
    title: n.kind === "soon" ? `Dans ${left} min : ${what}` : `Maintenant : ${what}`,
    body: !hideText && n.location ? `${slot} · ${n.location}` : slot,
  };
}
