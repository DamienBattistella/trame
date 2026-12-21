/** Automatisations de réunion : un déclencheur (« compte-rendu prêt ») et ses actions
 *  empilées. Lecture des réglages et de l'état des exécutions, libellés, et gestes
 *  optimistes (réessai d'une action). Rien ici ne parle au moteur. */

export type ActionKind = "report_pr" | "teams_recap" | "markdown_export";

/** Ordre de la chaîne, le même que celui du moteur (backend/automations.py). */
export const ACTION_ORDER: readonly ActionKind[] = ["report_pr", "teams_recap", "markdown_export"];

export const ACTION_LABELS: Record<ActionKind, string> = {
  report_pr: "Pull request du compte-rendu",
  teams_recap: "Récapitulatif en brouillon dans Teams",
  markdown_export: "Export Markdown",
};

export interface AutomationSettings {
  reportReady: {
    reportPr: { enabled: boolean };
    teamsRecap: { enabled: boolean };
    markdownExport: { enabled: boolean; folder: string };
  };
}

export interface AutomationPatch {
  reportReady?: {
    reportPr?: { enabled?: boolean };
    teamsRecap?: { enabled?: boolean };
    markdownExport?: { enabled?: boolean; folder?: string };
  };
}

export const DEFAULT_AUTOMATIONS: AutomationSettings = {
  reportReady: { reportPr: { enabled: false }, teamsRecap: { enabled: false }, markdownExport: { enabled: false, folder: "" } },
};

const on = (v: unknown) => (v as { enabled?: unknown } | undefined)?.enabled === true;

/** Réglages lus du moteur. Sans section (moteur d'avant), la PR suit l'ancien interrupteur. */
export function readAutomations(raw: unknown, legacyAutoReport = false): AutomationSettings {
  const rr = (raw as { report_ready?: Record<string, unknown> } | undefined)?.report_ready ?? {};
  const pr = rr.report_pr as { enabled?: unknown } | undefined;
  const exp = rr.markdown_export as { enabled?: unknown; folder?: unknown } | undefined;
  return {
    reportReady: {
      reportPr: { enabled: pr && "enabled" in pr ? pr.enabled === true : legacyAutoReport },
      teamsRecap: { enabled: on(rr.teams_recap) },
      markdownExport: { enabled: on(exp), folder: typeof exp?.folder === "string" ? exp.folder : "" },
    },
  };
}

/** Le patch envoyé au moteur : seulement ce qui a changé. */
export function automationsToWire(p: AutomationPatch): Record<string, unknown> {
  const rr = p.reportReady ?? {};
  const out: Record<string, Record<string, unknown>> = {};
  if (rr.reportPr?.enabled !== undefined) out.report_pr = { enabled: rr.reportPr.enabled };
  if (rr.teamsRecap?.enabled !== undefined) out.teams_recap = { enabled: rr.teamsRecap.enabled };
  if (rr.markdownExport) {
    const e: Record<string, unknown> = {};
    if (rr.markdownExport.enabled !== undefined) e.enabled = rr.markdownExport.enabled;
    if (rr.markdownExport.folder !== undefined) e.folder = rr.markdownExport.folder;
    out.markdown_export = e;
  }
  return { report_ready: out };
}

export function mergeAutomations(s: AutomationSettings, p: AutomationPatch | undefined): AutomationSettings {
  const rr = p?.reportReady ?? {};
  return {
    reportReady: {
      reportPr: { ...s.reportReady.reportPr, ...rr.reportPr },
      teamsRecap: { ...s.reportReady.teamsRecap, ...rr.teamsRecap },
      markdownExport: { ...s.reportReady.markdownExport, ...rr.markdownExport },
    },
  };
}

/** Patch d'un interrupteur d'action. */
export function togglePatch(kind: ActionKind, enabled: boolean): AutomationPatch {
  if (kind === "report_pr") return { reportReady: { reportPr: { enabled } } };
  if (kind === "teams_recap") return { reportReady: { teamsRecap: { enabled } } };
  return { reportReady: { markdownExport: { enabled } } };
}

export function isOn(s: AutomationSettings, kind: ActionKind): boolean {
  const rr = s.reportReady;
  return kind === "report_pr" ? rr.reportPr.enabled : kind === "teams_recap" ? rr.teamsRecap.enabled : rr.markdownExport.enabled;
}

// --- état des exécutions -----------------------------------------------------------------

export interface ActionRun {
  status: string;
  message?: string;
  at?: string;
  url?: string;
  repo?: string;
  path?: string;
}

export interface AutomationRun {
  meetingId: string;
  title: string;
  date: string | null;
  /** État de la réunion (génération du compte-rendu, puis PR). */
  status: string;
  message: string;
  at: string;
  actions?: Partial<Record<ActionKind, ActionRun>>;
}

export type Tone = "ok" | "running" | "waiting" | "failed";

const OK = new Set(["published", "already", "drafted", "exported", "done"]);
const FAILED = new Set(["error", "blocked", "stopped"]);
const WAITING = new Set(["confirm", "repo", "review"]);

const STATUS_LABELS: Record<string, string> = {
  running: "en cours",
  published: "PR ouverte",
  already: "déjà publié",
  drafted: "brouillon dans « À relire »",
  exported: "exporté",
  confirm: "dépôt à confirmer",
  repo: "dépôt à choisir",
  review: "à relire",
  stopped: "arrêté",
  blocked: "bloqué",
  error: "échec",
  done: "terminé",
};

export function toneOf(status: string): Tone {
  if (status === "running") return "running";
  if (FAILED.has(status)) return "failed";
  if (WAITING.has(status)) return "waiting";
  return OK.has(status) ? "ok" : "waiting";
}

export const statusLabel = (status: string) => STATUS_LABELS[status] ?? status;

/** Une action se relance seule quand elle a échoué et qu'aucun essai n'est en cours. */
export const canRetry = (run: ActionRun | undefined) => Boolean(run && FAILED.has(run.status));

/** Les lignes d'une réunion : ses actions exécutées, dans l'ordre de la chaîne. Une réunion
 *  arrêtée avant que le compte-rendu soit prêt n'a pas d'action : sa ligne dit pourquoi. */
export function runRows(run: AutomationRun): { kind: ActionKind; run: ActionRun }[] {
  return ACTION_ORDER.filter((k) => run.actions?.[k]).map((kind) => ({ kind, run: run.actions![kind]! }));
}

/** Geste optimiste : l'action passe tout de suite « en cours ». */
export function markRetrying(runs: AutomationRun[], meetingId: string, kind: ActionKind, at = new Date().toISOString()): AutomationRun[] {
  return runs.map((r) =>
    r.meetingId !== meetingId
      ? r
      : { ...r, actions: { ...r.actions, [kind]: { ...r.actions?.[kind], status: "running", message: "nouvel essai en cours", at } } },
  );
}

/** Refus du moteur : l'action retrouve l'état d'avant le clic. */
export function restoreRun(runs: AutomationRun[], before: AutomationRun): AutomationRun[] {
  return runs.map((r) => (r.meetingId === before.meetingId ? before : r));
}

const time = (iso: string | undefined) => {
  const t = Date.parse(iso ?? "");
  return Number.isNaN(t) ? 0 : t;
};

/** La réponse du moteur remplace la ligne ; une relecture plus ancienne ne fait pas
 *  revenir en arrière une action marquée « en cours » par un clic plus récent. */
export function mergeRuns(current: AutomationRun[], fresh: AutomationRun[]): AutomationRun[] {
  return fresh.map((f) => {
    const mine = current.find((c) => c.meetingId === f.meetingId);
    if (!mine?.actions) return f;
    const actions = { ...f.actions };
    for (const kind of ACTION_ORDER) {
      const local = mine.actions[kind];
      const remote = f.actions?.[kind];
      if (local?.status === "running" && remote && remote.status !== "running" && time(remote.at) < time(local.at)) {
        actions[kind] = local;
      }
    }
    return { ...f, actions };
  });
}

/** Le moteur a-t-il encore une action en cours ? (relire plus souvent) */
export const anyRunning = (runs: AutomationRun[]) =>
  runs.some((r) => r.status === "running" || runRows(r).some(({ run }) => run.status === "running"));
