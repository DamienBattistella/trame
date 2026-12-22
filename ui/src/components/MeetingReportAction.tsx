import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, NotebookPen } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RepoCombobox } from "@/components/RepoCombobox";
import { ReportDialog } from "@/components/ReportDialog";
import { openExternal } from "@/desktop";
import type { Meeting, MeetingReportTarget, ReportSession } from "@/types";

export function useMeetingReportTargets(trame: Trame, meetings: { meeting: Meeting; path?: string }[]) {
  const [targets, setTargets] = useState<Record<string, MeetingReportTarget>>({});
  const [blocked, setBlocked] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const load = trame.meetingReportTargets;
  const key = JSON.stringify(meetings.map(({ meeting, path }) => trame.meetingReportBody(meeting, path)));
  const notice = trame.state.reportNotices[0]?.id;
  const loggedIn = trame.githubStatus?.loggedIn;
  const running = Object.values(targets).some((target) => target.job?.status === "running");

  useEffect(() => {
    const entries: Parameters<Trame["meetingReportTargets"]>[0] = JSON.parse(key);
    if (!entries.length) return;
    let live = true;
    const chunks = [];
    for (let i = 0; i < entries.length; i += 600) chunks.push(entries.slice(i, i + 600));
    void Promise.all(chunks.map(load)).then((results) => {
      if (!live) return;
      const failure = results.find((result) => !result.ok);
      if (failure && !failure.ok) {
        setError(failure.error);
        return;
      }
      setError("");
      setTargets(Object.assign({}, ...results.map((result) => result.ok ? result.targets : {})));
      setBlocked(results[0].ok ? results[0].blocked : "");
    });
    return () => { live = false; };
  }, [key, revision, notice, loggedIn, trame.connected, trame.demoMode, load]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setRevision((value) => value + 1), 5000);
    return () => clearInterval(timer);
  }, [running]);

  return { targets, blocked: error || blocked, refresh };
}

export function MeetingReportAction({ trame, meeting, path, target, blocked, refresh, existing, disabled, compact, onShowDetails }: {
  trame: Trame;
  meeting: Meeting;
  path?: string;
  target?: MeetingReportTarget;
  blocked: string;
  refresh: (detailsClosed?: boolean) => void;
  existing?: { url: string; pr: boolean };
  disabled?: boolean;
  compact?: boolean;
  onShowDetails?: (session: ReportSession) => void;
}) {
  const [repoOverride, setRepoOverride] = useState("");
  const [repos, setRepos] = useState<string[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [opening, setOpening] = useState(false);
  const [report, setReport] = useState<ReportSession | null>(null);
  const job = target?.job;
  const repo = repoOverride || target?.repo || "";
  const result = job?.url ? { url: job.url, pr: job.status === "published" || /\/pull\/\d+$/.test(job.url) } : existing;
  const running = launching || job?.status === "running";

  const launch = async () => {
    setLaunching(true);
    const res = await trame.launchMeetingReport(meeting, repo, path);
    if (!res.ok) {
      setLaunching(false);
      toast.error("Compte-rendu impossible", { description: res.error });
      return;
    }
    refresh();
  };

  useEffect(() => {
    if (job || blocked) setLaunching(false);
  }, [job, blocked]);

  const choose = async () => {
    if (choosing) {
      setChoosing(false);
      return;
    }
    setChoosing(true);
    if (repos) return;
    const res = await trame.githubWritableRepos();
    if (res.ok) setRepos(res.repos);
    else {
      setChoosing(false);
      toast.error("Dépôts indisponibles", { description: res.error });
    }
  };

  const details = async () => {
    setOpening(true);
    const res = job?.reportId
      ? await trame.getReport(job.reportId)
      : await trame.startReport(meeting, path);
    setOpening(false);
    if (res.ok) (onShowDetails ?? setReport)(res.report);
    else toast.error("Détail indisponible", { description: res.error });
  };

  const shortRepo = (value: string) => value.split("/").pop() || value;
  const notice = !running && !result ? (blocked || job?.message || "") : "";
  // Sur une ligne de liste, seule l'erreur de cette réunion se voit au repos : un réglage qui bloque
  // toutes les réunions (`blocked`) n'est pas une erreur de chacune, le détail le dit une fois.
  const rowError = !running && !result ? (job?.message ?? "") : "";
  const buttonVariant = compact ? "ghost" : "default";
  return (
    <div className={compact ? "flex min-w-0 flex-col items-end gap-1" : "flex min-w-0 flex-col items-start gap-1.5"}>
      {report && <ReportDialog trame={trame} session={report} onClose={() => { setReport(null); refresh(true); }} />}
      <div className="flex flex-wrap items-center gap-1">
        {running ? (
          <span
            role="status"
            data-report-running=""
            title={job?.repo ? `Génération en cours sur ${job.repo}` : "Génération en cours"}
            className={compact
              ? "inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-link"
              : "inline-flex items-center gap-1.5 px-2 text-xs text-muted-foreground"}
          >
            <Loader2 className="size-3.5 animate-spin" />
            {compact
              ? `Génération${job?.repo ? ` · ${shortRepo(job.repo)}` : "…"}`
              : `Génération en cours${job?.repo ? ` sur ${job.repo}` : "…"}`}
          </span>
        ) : result ? (
          <Button variant={compact ? "ghost" : "outline"} size="sm" className="rounded-full" onClick={() => void openExternal(result.url)}>
            <ExternalLink className="size-4" /> {result.pr ? "Voir la PR" : "Voir le compte-rendu"}
          </Button>
        ) : !blocked && repo ? (
          compact ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant={buttonVariant} size="sm" className={rowError ? "rounded-full sm:hidden group-hover:inline-flex group-focus-within:inline-flex" : "rounded-full"}
                  disabled={disabled} onClick={() => void launch()} aria-label={`Générer le compte-rendu de ${meeting.title} et ouvrir une PR dans ${repo}`}>
                  <NotebookPen className="size-4 shrink-0" />
                  Générer le CR
                </Button>
              </TooltipTrigger>
              <TooltipContent>PR dans {repo}</TooltipContent>
            </Tooltip>
          ) : (
            <Button variant={buttonVariant} size="sm" className="h-auto min-h-8 whitespace-normal rounded-full text-left"
              disabled={disabled} onClick={() => void launch()} aria-label={`Générer le compte-rendu de ${meeting.title} et ouvrir une PR dans ${repo}`}>
              <NotebookPen className="size-4 shrink-0" />
              <span className="min-w-0">
                Générer le compte-rendu
                <span className="block text-xs font-normal break-all opacity-85">PR dans {repo}</span>
              </span>
            </Button>
          )
        ) : !blocked && !target ? (
          <span role="status" className="px-2 text-xs text-muted-foreground">Recherche du dépôt…</span>
        ) : null}
        {!running && !result && !blocked && target && (!compact || !repo) && (
          <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" disabled={disabled}
            onClick={() => void choose()} aria-expanded={choosing}>
            {repo ? "Changer le dépôt" : "Choisir le dépôt"}
          </Button>
        )}
        {!running && job?.reportId && (
          <Button variant="ghost" size="sm" className="rounded-full" disabled={opening} onClick={() => void details()}>
            Détail
          </Button>
        )}
        {!running && !result && blocked && !job?.reportId && (
          <Button variant={compact ? "ghost" : "outline"} size="sm" className="rounded-full" title={compact ? blocked : undefined} disabled={disabled || opening} onClick={() => void details()}>
            {opening ? <Loader2 className="size-4 animate-spin" /> : <NotebookPen className="size-4" />}
            {compact ? "Compte-rendu" : "Générer en mode interactif"}
          </Button>
        )}
        {compact && rowError && (
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-report-notice=""
                aria-label={`Erreur de génération du compte-rendu : ${rowError}`}
                className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-2xs font-medium text-destructive transition-colors hover:bg-destructive/20 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <AlertTriangle className="size-3 shrink-0" aria-hidden />
                Erreur CR
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 text-xs leading-relaxed">
              <p className="font-medium text-destructive">Compte-rendu non généré</p>
              <p className="mt-1 text-pretty text-muted-foreground">{rowError}</p>
            </PopoverContent>
          </Popover>
        )}
      </div>
      {!running && choosing && !blocked && !result && (
        repos ? (
          <RepoCombobox repos={repos} value={repo} onChange={(value) => { setRepoOverride(value); setChoosing(false); }}
            className="min-w-52" placeholder="Dépôt de la pull request…" />
        ) : <span role="status" className="text-xs text-muted-foreground">Chargement des dépôts…</span>
      )}
      {!compact && notice && (
        <p role="status" className="max-w-72 text-xs text-muted-foreground">{notice}</p>
      )}
    </div>
  );
}
