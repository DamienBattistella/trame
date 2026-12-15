/** Quand et comment Trame affiche une notification Windows pour un message reçu. */

export type NotifyScope = "all" | "direct" | "mentions";

export interface NotifyPrefs {
  /** all : tout ; direct : conversations privées, mentions et conversations suivies ;
   *  mentions : seulement quand on te mentionne. */
  scope: NotifyScope;
  silent: boolean;
  /** Heures calmes : aucune notification entre `from` et `to` (« HH:MM », peut passer minuit). */
  quiet: { on: boolean; from: string; to: string };
}

export const DEFAULT_PREFS: NotifyPrefs = { scope: "all", silent: false, quiet: { on: false, from: "19:00", to: "08:00" } };

/** Ce que la notification a besoin de savoir d'un message reçu. */
export interface NoticeLike {
  threadId: string;
  conversation: string;
  from: string;
  text: string;
  surface: "dm" | "group" | "channel";
  mentioned?: boolean;
  followed?: boolean;
}

export interface Toast {
  title: string;
  body: string;
}

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m ? Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]) : null;
};

/** Dans les heures calmes ? Une plage qui passe minuit (19:00 → 08:00) est prise en compte. */
export function inQuietHours(prefs: NotifyPrefs, now: Date): boolean {
  if (!prefs.quiet.on) return false;
  const from = minutes(prefs.quiet.from);
  const to = minutes(prefs.quiet.to);
  if (from === null || to === null || from === to) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return from < to ? t >= from && t < to : t >= from || t < to;
}

/** Les appels restent prioritaires pendant le mode silencieux, même aux heures calmes. */
export function canNotifyCall(enabled: boolean, prefs: NotifyPrefs, now: Date): boolean {
  return enabled && (prefs.silent || !inQuietHours(prefs, now));
}

export function wanted(n: NoticeLike, prefs: NotifyPrefs): boolean {
  if (prefs.scope === "mentions") return Boolean(n.mentioned);
  if (prefs.scope === "direct") return n.surface === "dm" || Boolean(n.mentioned);
  return true;
}

/**
 * Les notifications à afficher pour les messages arrivés d'un coup : filtrées par les
 * réglages, et regroupées (plusieurs messages d'une conversation : une seule notification ;
 * plus de trois conversations : un seul résumé). `hideText` : texte masqué (présentation).
 */
export function toasts(fresh: NoticeLike[], prefs: NotifyPrefs, now: Date, hideText = false): Toast[] {
  if (prefs.silent || inQuietHours(prefs, now)) return [];
  const kept = fresh.filter((n) => wanted(n, prefs));
  if (!kept.length) return [];
  const byThread = new Map<string, NoticeLike[]>();
  for (const n of kept) byThread.set(n.threadId, [...(byThread.get(n.threadId) ?? []), n]);
  if (byThread.size > 3) {
    return [{ title: `${kept.length} nouveaux messages`, body: `Dans ${byThread.size} conversations : ${[...byThread.values()].map((l) => l[0].conversation).slice(0, 3).join(", ")}…` }];
  }
  return [...byThread.values()].map((list) => {
    const last = list[list.length - 1];
    const title = last.conversation && last.conversation !== last.from ? `${last.from} · ${last.conversation}` : last.from;
    const text = hideText ? "Nouveau message" : last.text;
    return list.length > 1 ? { title, body: `${list.length} nouveaux messages · ${hideText ? "" : text}`.replace(/ · $/, "") } : { title, body: text };
  });
}

/** L'issue d'un compte-rendu automatique (publié, à confirmer, à relire, arrêté). */
export interface ReportNoticeLike {
  id: string;
  title: string;
  body: string;
}

/**
 * Les notifications des comptes-rendus automatiques arrivés d'un coup. Les heures calmes
 * comptent ; la portée (messages directs, mentions) ne concerne que les messages. Plus de
 * deux d'un coup : un seul résumé. `hideText` : titres de réunion masqués (présentation).
 */
export function reportToasts(fresh: ReportNoticeLike[], prefs: NotifyPrefs, now: Date, hideText = false): Toast[] {
  if (!fresh.length || prefs.silent || inQuietHours(prefs, now)) return [];
  if (fresh.length > 2) {
    return [{ title: `${fresh.length} comptes-rendus automatiques`, body: "Le détail est dans Réglages › GitHub." }];
  }
  return fresh.map((n) => ({ title: n.title, body: hideText ? "Le détail est dans Réglages › GitHub." : n.body }));
}

/** Les mêmes réglages, tels qu'ils sont enregistrés dans config.json (section ui). */
export interface NotifyUi {
  notifications: boolean;
  notifyScope: NotifyScope;
  notifySilent: boolean;
  notifyQuiet: boolean;
  notifyQuietFrom: string;
  notifyQuietTo: string;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Une heure « HH:MM » valide, sinon `fallback` (champ vidé, valeur écrite à la main). */
export const hhmm = (v: unknown, fallback: string): string => (typeof v === "string" && HHMM.test(v) ? v : fallback);
const SCOPE_VALUES: unknown[] = ["all", "direct", "mentions"];
export const toScope = (v: unknown): NotifyScope => (SCOPE_VALUES.includes(v) ? (v as NotifyScope) : "all");

export const prefsOfUi = (ui: NotifyUi): NotifyPrefs => ({
  scope: ui.notifyScope,
  silent: ui.notifySilent,
  quiet: { on: ui.notifyQuiet, from: ui.notifyQuietFrom, to: ui.notifyQuietTo },
});

// Avant, ces réglages ne vivaient que dans le localStorage de la fenêtre. Ils sont repris
// une fois dans config.json, puis les deux clés sont retirées.
const LEGACY_ON = "trame.notifications";
const LEGACY_PREFS = "trame.notifications.prefs";

/**
 * Ce que l'ancien stockage contient encore, prêt à être enregistré dans config.json.
 * `null` : rien à reprendre. Seul ce qui avait été choisi est repris : une valeur absente
 * ou illisible n'écrase rien par un défaut.
 */
export function legacyNotifyPatch(storage: Pick<Storage, "getItem">): Partial<NotifyUi> | null {
  const on = storage.getItem(LEGACY_ON);
  const rawPrefs = storage.getItem(LEGACY_PREFS);
  if (on === null && rawPrefs === null) return null;
  const patch: Partial<NotifyUi> = {};
  if (on !== null) patch.notifications = on !== "off";
  try {
    const raw = JSON.parse(rawPrefs || "null");
    if (raw && typeof raw === "object") {
      if (SCOPE_VALUES.includes(raw.scope)) patch.notifyScope = raw.scope;
      const quiet = raw.quiet;
      if (quiet && typeof quiet === "object") {
        if (typeof quiet.on === "boolean") patch.notifyQuiet = quiet.on;
        if (hhmm(quiet.from, "") !== "") patch.notifyQuietFrom = quiet.from;
        if (hhmm(quiet.to, "") !== "") patch.notifyQuietTo = quiet.to;
      }
    }
  } catch {
    /* valeur illisible : rien à reprendre de ce côté */
  }
  return patch;
}

/** L'ancien stockage de cette fenêtre ; `null` aussi quand le stockage est indisponible. */
export function legacyNotify(): Partial<NotifyUi> | null {
  try {
    return legacyNotifyPatch(localStorage);
  } catch {
    return null;
  }
}

/** À n'appeler qu'une fois les valeurs enregistrées dans config.json. */
export function clearLegacyNotify(): void {
  try {
    localStorage.removeItem(LEGACY_ON);
    localStorage.removeItem(LEGACY_PREFS);
  } catch {
    /* stockage indisponible : rien à retirer */
  }
}
