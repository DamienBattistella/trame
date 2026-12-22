import type { UpdateNotificationSound } from "@/types";

type TauriGlobal = {
  core?: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
  event?: { listen: (name: string, cb: () => void) => Promise<() => void> };
};

function tauri(): TauriGlobal | null {
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__ ?? null;
}

export const isDesktop = () => tauri() !== null;

/** Ouvre « Enregistrer sous » et renvoie le nom réellement enregistré, ou null après annulation. */
export async function saveMailEml(name: string, data: string): Promise<string | null> {
  const core = tauri()?.core;
  if (!core) throw new Error("L’enregistrement natif est indisponible.");
  return (await core.invoke("save_mail_eml", { name, data })) as string | null;
}

/** Version de l'application installée (celle de la release), null hors application. */
export async function appVersion(): Promise<string | null> {
  try {
    const v = await tauri()?.core?.invoke("plugin:app|version");
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/** Version publiée plus récente que celle installée ; `notes` = changelog (JSON) de latest.json. */
export type UpdateInfo = { version: string; notes: string | null };

/** Mises à jour : version disponible (null si à jour) ; erreur explicite sinon. */
export async function checkUpdate(): Promise<{ ok: true; update: UpdateInfo | null } | { ok: false; error: string }> {
  const t = tauri();
  if (!t?.core) return { ok: false, error: "Disponible dans l'application installée." };
  try {
    const u = (await t.core.invoke("check_update")) as UpdateInfo | null;
    return { ok: true, update: u?.version ? { version: u.version, notes: u.notes ?? null } : null };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// Mise à jour disponible, partagée entre la LED de l'en-tête et Réglages › Mises à jour.
let available: UpdateInfo | null = null;
const updateListeners = new Set<() => void>();

export function setAvailableUpdate(update: UpdateInfo | null): void {
  if (available?.version === update?.version) return;
  available = update;
  updateListeners.forEach((l) => l());
}
export const getAvailableUpdate = () => available;
export function subscribeAvailableUpdate(cb: () => void): () => void {
  updateListeners.add(cb);
  return () => updateListeners.delete(cb);
}

/** Fréquence de recherche des mises à jour (minutes, 0 : au lancement seulement), appliquée sans redémarrer. */
export async function setUpdateCheckMinutes(minutes: number): Promise<void> {
  try {
    await tauri()?.core?.invoke("set_update_check_minutes", { minutes });
  } catch {
    // Hors application, ou application plus ancienne : la boucle garde sa fréquence.
  }
}

/** Télécharge, installe et redémarre Trame. Ne revient qu'en cas d'échec. */
export async function installUpdate(): Promise<string | null> {
  try {
    await tauri()?.core?.invoke("install_update");
    return null;
  } catch (e) {
    return String(e);
  }
}

/** Outlook intégré (voie B, relevé) : fenêtre Outlook web de Trame. */
export async function outlookWebOpen(visible: boolean, reconnect = false): Promise<string | null> {
  try {
    await tauri()?.core?.invoke("outlook_web_open", { visible, reconnect });
    return null;
  } catch (e) {
    return String(e);
  }
}

/** Le relevé natif d'Outlook web (structure et compte des appels, workers compris) ; vide sans fenêtre. */
export async function outlookWebNet(): Promise<unknown[]> {
  try {
    const rows = await tauri()?.core?.invoke("outlook_web_net");
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** Déclenche la sonde de la voie B dans la fenêtre Outlook web (lecture seule, code de réponse seul). */
export async function outlookWebProbe(): Promise<void> {
  try {
    await tauri()?.core?.invoke("outlook_web_probe");
  } catch {
    /* fenêtre absente ou pas prête */
  }
}

/** Lit la forme de l'API d'Outlook (noms de champs seulement) dans la fenêtre Outlook web. */
export async function outlookWebShape(): Promise<void> {
  try {
    await tauri()?.core?.invoke("outlook_web_shape");
  } catch {
    /* fenêtre absente */
  }
}

/** Exécute une op mail (voie B, JSON) dans la fenêtre Outlook web. */
export async function outlookWebRun(cmd: string): Promise<string | null> {
  try {
    await tauri()?.core?.invoke("outlook_web_run", { cmd });
    return null;
  } catch (e) {
    return String(e);
  }
}

/** Auto-test de la lecture voie B dans la fenêtre Outlook web (structure seule). */
export async function outlookWebSelftest(): Promise<void> {
  try {
    await tauri()?.core?.invoke("outlook_web_selftest");
  } catch {
    /* fenêtre absente */
  }
}

export async function outlookWebClose(): Promise<void> {
  try {
    await tauri()?.core?.invoke("outlook_web_close");
  } catch {
    /* déjà fermée */
  }
}

/** Teams intégré (expérimental) : fenêtre Teams web de Trame. */
export async function teamsWebOpen(visible: boolean): Promise<string | null> {
  try {
    await tauri()?.core?.invoke("teams_web_open", { visible });
    return null;
  } catch (e) {
    return String(e);
  }
}
export async function teamsWebHide(): Promise<void> {
  try {
    await tauri()?.core?.invoke("teams_web_hide");
  } catch {
    /* fenêtre absente */
  }
}
/** La fenêtre Teams de Trame est-elle visible (à l'écran ou réduite) ? */
export async function teamsWebVisible(): Promise<boolean> {
  try {
    return Boolean(await tauri()?.core?.invoke("teams_web_visible"));
  } catch {
    return false;
  }
}
export async function teamsWebClose(): Promise<void> {
  try {
    await tauri()?.core?.invoke("teams_web_close");
  } catch {
    /* fenêtre absente */
  }
}
export async function teamsWebEval(script: string): Promise<boolean> {
  try {
    await tauri()?.core?.invoke("teams_web_eval", { script });
    return true;
  } catch {
    return false;
  }
}

/** Ouvre un appel ou une réunion : dans Trame (`docked`, la page attend alors sa place, voir
 *  `callViewPlace`) ou dans la fenêtre d'appel (Teams web, même session que Teams intégré). « opened » : nouvelle fenêtre ; « focused » : un appel y était déjà, il passe
 *  devant et rien n'est remplacé ; sinon le message d'erreur. */
export async function teamsCallOpen(url: string, docked: boolean): Promise<"opened" | "focused" | { error: string }> {
  const t = tauri();
  if (!t?.core) return { error: "Les appels s'ouvrent dans l'application de bureau Trame." };
  try {
    return (await t.core.invoke("teams_call_open", { url, docked })) === false ? "focused" : "opened";
  } catch (e) {
    return { error: String(e) };
  }
}

/** La fenêtre d'appel passe devant ; false si aucun appel n'y est ouvert. */
export async function teamsCallShow(): Promise<boolean> {
  try {
    return Boolean(await tauri()?.core?.invoke("teams_call_show"));
  } catch {
    return false;
  }
}
/** Raccroche l'appel de la fenêtre d'appel en la fermant. */
export async function teamsCallClose(): Promise<void> {
  try {
    await tauri()?.core?.invoke("teams_call_close");
  } catch {
    /* déjà fermée */
  }
}

/** Montre l'appel dans la fenêtre de Trame, à cette place (pixels CSS), ou l'y cache sans
 *  l'interrompre (null). Le message d'erreur, ou null. */
export async function callViewPlace(window: "teams-web" | "teams-call", rect: { x: number; y: number; width: number; height: number } | null): Promise<string | null> {
  try {
    // Pixels de l'écran : devicePixelRatio compte l'échelle de Windows et le zoom de l'interface.
    const px = (v: number) => Math.round(v * globalThis.devicePixelRatio);
    await tauri()?.core?.invoke("call_view_place", { window, rect: rect && { x: px(rect.x), y: px(rect.y), width: px(rect.width), height: px(rect.height) } });
    return null;
  } catch (e) {
    return String(e);
  }
}
/** Sort l'appel de Trame, dans sa propre fenêtre, sans le couper. */
export async function callViewFloat(window: "teams-web" | "teams-call"): Promise<void> {
  try {
    await tauri()?.core?.invoke("call_view_float", { window });
  } catch {
    /* appel déjà fini */
  }
}

/** Relance le moteur embarqué (application de bureau uniquement). */
export async function restartBackend(): Promise<boolean> {
  try {
    await tauri()?.core?.invoke("restart_backend");
    return true;
  } catch {
    return false;
  }
}

export async function autostartEnabled(): Promise<boolean> {
  try {
    return Boolean(await tauri()?.core?.invoke("plugin:autostart|is_enabled"));
  } catch {
    return false;
  }
}

/** true si le réglage a été appliqué (ou hors Tauri, où il est sans effet). */
export async function setAutostart(on: boolean): Promise<boolean> {
  const t = tauri();
  if (!t?.core) return true;
  try {
    await t.core.invoke(on ? "plugin:autostart|enable" : "plugin:autostart|disable");
    return true;
  } catch {
    return false;
  }
}

/** Écoute un événement émis par l'application de bureau ; sans effet dans un navigateur. */
export function onDesktopEvent<T = unknown>(name: string, cb: (payload: T) => void): () => void {
  let unlisten: (() => void) | undefined;
  let gone = false;
  const ev = tauri()?.event as { listen: (n: string, f: (e: { payload: T }) => void) => Promise<() => void> } | undefined;
  ev?.listen(name, (e) => cb(e.payload)).then((u) => (gone ? u() : (unlisten = u)));
  return () => {
    gone = true;
    unlisten?.();
  };
}

/** Pastille de l'icône de la zone de notification : `count` conversations en attente (0 l'éteint). */
export async function setTrayBadge(count: number): Promise<void> {
  try {
    await tauri()?.core?.invoke("set_tray_badge", { count });
  } catch {
    /* hors application, ou application plus ancienne sans pastille */
  }
}

/**
 * Son statut Teams dans la zone de notification (pastille de l'icône, sous-menu « Statut »).
 * `canSet` faux : moteur injoignable ou statut non modifiable, le sous-menu est grisé.
 */
export async function setTrayStatus(presence: string | null, canSet: boolean): Promise<void> {
  try {
    await tauri()?.core?.invoke("set_tray_status", { presence, canSet });
  } catch {
    /* hors application, ou application plus ancienne sans menu de statut */
  }
}

export function onTrayTogglePause(cb: () => void): () => void {
  let unlisten: (() => void) | undefined;
  tauri()?.event?.listen("tray-toggle-pause", cb).then((u) => (unlisten = u));
  return () => unlisten?.();
}

/** Ouvre un lien dans le navigateur du système (plugin shell de Tauri), sinon dans un nouvel onglet. */
export async function openExternal(url: string): Promise<void> {
  const t = tauri();
  if (t?.core) {
    try {
      await t.core.invoke("plugin:shell|open", { path: url });
      return;
    } catch {
      /* permission shell:allow-open absente : repli navigateur */
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Affiche une notification Windows. Sans effet hors de l'application installée. */
export async function notify(title: string, body: string, sound: UpdateNotificationSound = "off"): Promise<boolean> {
  try {
    const t = tauri();
    if (!t?.core) return false;
    await t.core.invoke("notify", { title, body, sound: sound === "off" ? null : sound });
    return true;
  } catch {
    return false;
  }
}


export type ExportedPairingSession = {
  source?: string;
  userAgent?: string;
  cookies: Record<string, unknown>[];
  origins: { origin: string; localStorage: { name: string; value: string }[]; sessionStorage: { name: string; value: string }[] }[];
};

/** Exporte la session WebView2 (cookies + stockage web) pour appairer un serveur Trame Linux MCP. */
export async function exportPairingSession(): Promise<ExportedPairingSession> {
  const t = tauri();
  if (!t?.core) {
    throw new Error("Ouvre Trame dans l'application Windows installée pour capturer ta session Microsoft.");
  }
  return (await t.core.invoke("export_pairing_session")) as ExportedPairingSession;
}
