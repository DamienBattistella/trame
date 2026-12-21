import { useEffect, useId, useRef, useState } from "react";
import { ExternalLink, FileText, GitPullRequest, Loader2, MessagesSquare, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { GroupList, SectionLabel } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { openExternal } from "@/desktop";
import {
  ACTION_LABELS,
  anyRunning,
  canRetry,
  isOn,
  markRetrying,
  mergeRuns,
  restoreRun,
  runRows,
  statusLabel,
  toneOf,
  togglePatch,
  type ActionKind,
  type ActionRun,
  type AutomationPatch,
  type AutomationRun,
  type AutomationSettings,
} from "@/lib/automations";
import { cn } from "@/lib/utils";

const ICONS: Record<ActionKind, React.ElementType> = {
  report_pr: GitPullRequest,
  teams_recap: MessagesSquare,
  markdown_export: FileText,
};

const HINTS: Record<ActionKind, string> = {
  report_pr: "Contrôle du compte-rendu, puis PR brouillon dans le dépôt de la réunion quand il est sûr. Sinon, tout attend ton clic dans Réunions.",
  teams_recap: "Décisions et actions déposées en brouillon dans la conversation de la réunion, à relire dans « À relire ». Rien ne part sans ton clic.",
  markdown_export: "Le compte-rendu en .md sur ce poste. Régénéré, il met à jour le même fichier ; un fichier d'une autre réunion n'est jamais écrasé.",
};

const TONE_CLASS = {
  ok: "text-success",
  running: "text-muted-foreground",
  waiting: "text-warning",
  failed: "text-destructive",
} as const;

/** Réglages › Automatisations : les actions lancées quand le compte-rendu d'une réunion est
 *  prêt, et l'état de chacune pour les dernières réunions traitées. */
export function AutomationsSettings({ trame, value, githubWrite, onChange }: {
  trame: Trame;
  value: AutomationSettings;
  /** GitHub consulté et écriture permise (Réglages › GitHub) : sans eux, pas de PR. */
  githubWrite: boolean;
  onChange: (patch: AutomationPatch) => void;
}) {
  const kinds: ActionKind[] = ["report_pr", "teams_recap", "markdown_export"];
  const anyOn = kinds.some((k) => isOn(value, k));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Après une réunion où tu étais invité, dès que sa transcription est disponible, Trame rédige le compte-rendu avec le
        skill meeting-report. Quand il est prêt, les actions allumées s'enchaînent dans cet ordre ; chacune garde son état et
        se relance seule en cas d'échec.
      </p>
      <div>
        <SectionLabel>Quand le compte-rendu est prêt</SectionLabel>
        <GroupList className="mt-1">
          {kinds.map((kind) => (
            <ActionRow
              key={kind}
              kind={kind}
              checked={isOn(value, kind)}
              disabled={kind === "report_pr" && !githubWrite}
              hint={kind === "report_pr" && !githubWrite
                ? "Allume d'abord « Consulter GitHub » et « Autoriser Trame à ouvrir des pull requests » (Réglages › GitHub)."
                : HINTS[kind]}
              onChange={(enabled) => onChange(togglePatch(kind, enabled))}
            >
              {kind === "markdown_export" && value.reportReady.markdownExport.enabled && (
                <ExportFolder trame={trame} value={value.reportReady.markdownExport.folder}
                  onChange={(folder) => onChange({ reportReady: { markdownExport: { folder } } })} />
              )}
            </ActionRow>
          ))}
          <div className="px-4 py-2.5 text-xs text-muted-foreground">
            {anyOn
              ? "Seulement pour les réunions terminées après l'activation, une fois par réunion. Le clic « Générer le compte-rendu » dans Réunions lance aussi ces actions."
              : "Tout est coupé : rien ne se passe sans ton clic dans Réunions."}
          </div>
        </GroupList>
      </div>
      {anyOn && <AutomationRuns trame={trame} />}
    </div>
  );
}

function ActionRow({ kind, checked, disabled, hint, onChange, children }: {
  kind: ActionKind;
  checked: boolean;
  disabled: boolean;
  hint: string;
  onChange: (v: boolean) => void;
  children?: React.ReactNode;
}) {
  const id = useId();
  const Icon = ICONS[kind];
  return (
    <div className="flex flex-col">
      <div className="flex min-h-14 items-center gap-3 px-4 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Label htmlFor={id} className={cn("font-medium", disabled && "text-muted-foreground")}>{ACTION_LABELS[kind]}</Label>
          <span id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</span>
        </div>
        <Switch id={id} aria-describedby={`${id}-hint`} checked={checked && !disabled} disabled={disabled} onCheckedChange={onChange} />
      </div>
      {children}
    </div>
  );
}

/** Dossier de l'export : vide = dossier des transcriptions › Comptes-rendus. */
function ExportFolder({ trame, value, onChange }: { trame: Trame; value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [fallback, setFallback] = useState("");
  const id = useId();
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    let live = true;
    void trame.automations().then((res) => {
      if (live && res.ok) setFallback(res.exportDir);
    });
    return () => { live = false; };
  }, [trame, value]);
  const commit = () => {
    const next = draft.trim();
    if (next !== value) onChange(next);
  };
  return (
    <div className="flex flex-col gap-1 px-4 pb-3 pl-15">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">Dossier de l'export</Label>
      <Input
        id={id}
        value={draft}
        placeholder={fallback || "Dossier des transcriptions › Comptes-rendus"}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(value);
        }}
        className="h-8 font-mono text-xs"
      />
    </div>
  );
}

/** Les dernières réunions traitées, action par action, avec « Réessayer » sur celle en échec. */
function AutomationRuns({ trame }: { trame: Trame }) {
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const runsRef = useRef<AutomationRun[]>([]);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const reportNotice = trame.state.reportNotices[0]?.id;

  const keep = (next: AutomationRun[]) => {
    runsRef.current = next;
    setRuns(next);
  };

  useEffect(() => {
    let live = true;
    void trame.automations().then((res) => {
      if (!live) return;
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError("");
      keep(mergeRuns(runsRef.current, res.recent));
    });
    return () => { live = false; };
  }, [trame, tick, reportNotice, trame.connected]);

  const busy = runs ? anyRunning(runs) : false;
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), busy ? 3000 : 60_000);
    return () => window.clearInterval(id);
  }, [busy]);

  /** Optimiste : « en cours » tout de suite ; un refus rend l'état d'avant, en le disant. */
  const retry = async (run: AutomationRun, kind: ActionKind) => {
    keep(markRetrying(runsRef.current, run.meetingId, kind));
    const res = await trame.retryAutomation(run.meetingId, kind);
    if (!res.ok) {
      keep(restoreRun(runsRef.current, run));
      toast.error("Nouvel essai impossible", { description: res.error });
      return;
    }
    keep(mergeRuns(runsRef.current, runsRef.current.map((r) => (r.meetingId === run.meetingId ? { ...r, ...res.meeting, actions: { ...r.actions, ...res.meeting.actions } } : r))));
  };

  return (
    <div>
      <SectionLabel>Dernières réunions traitées</SectionLabel>
      <GroupList className="mt-1">
        {error ? (
          <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-muted-foreground">
            <span>Lecture impossible : {error}</span>
            <Button variant="outline" size="sm" className="rounded-full" onClick={() => setTick((t) => t + 1)}>
              <RefreshCw className="size-4" /> Réessayer
            </Button>
          </div>
        ) : runs === null ? (
          <div className="px-4 py-3 text-sm text-muted-foreground">Lecture des dernières réunions…</div>
        ) : runs.length === 0 ? (
          <div className="px-4 py-3 text-sm text-muted-foreground">
            Aucune pour l'instant : Trame regarde les réunions terminées toutes les 15 minutes.
          </div>
        ) : (
          runs.map((run) => <RunItem key={run.meetingId} run={run} onRetry={(kind) => void retry(run, kind)} />)
        )}
      </GroupList>
    </div>
  );
}

function RunItem({ run, onRetry }: { run: AutomationRun; onRetry: (kind: ActionKind) => void }) {
  const rows = runRows(run);
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="truncate text-sm font-medium">{run.title}</span>
      {rows.length === 0 ? (
        <span className={cn("text-xs", TONE_CLASS[toneOf(run.status)])}>
          {run.status === "running" ? (
            <span className="inline-flex items-center gap-1.5"><Loader2 className="size-3 animate-spin" /> Compte-rendu en cours de rédaction</span>
          ) : (
            `Compte-rendu ${statusLabel(run.status)}${run.message ? ` : ${run.message}` : ""}`
          )}
        </span>
      ) : (
        <ul className="flex flex-col gap-1">
          {rows.map(({ kind, run: state }) => (
            <ActionLine key={kind} kind={kind} state={state} onRetry={() => onRetry(kind)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ActionLine({ kind, state, onRetry }: { kind: ActionKind; state: ActionRun; onRetry: () => void }) {
  const Icon = ICONS[kind];
  const tone = toneOf(state.status);
  const running = tone === "running";
  return (
    <li className={cn("flex min-h-7 items-center gap-2 text-xs", running && "opacity-70")}>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="shrink-0 text-foreground">{ACTION_LABELS[kind]}</span>
      <span className={cn("inline-flex shrink-0 items-center gap-1", TONE_CLASS[tone])}>
        {running && <Loader2 className="size-3 animate-spin" aria-hidden />}
        {statusLabel(state.status)}
      </span>
      {state.message && <span className="min-w-0 truncate text-muted-foreground" title={state.message}>— {state.message}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {state.url && !running && (
          <Button variant="ghost" size="sm" className="h-7 rounded-full" onClick={() => void openExternal(state.url!)}>
            <ExternalLink className="size-3.5" /> Voir la PR
          </Button>
        )}
        {canRetry(state) && (
          <Button variant="outline" size="sm" className="h-7 rounded-full" onClick={onRetry}
            aria-label={`Réessayer : ${ACTION_LABELS[kind]}`}>
            <RefreshCw className="size-3.5" /> Réessayer
          </Button>
        )}
      </span>
    </li>
  );
}
