import { useEffect, useState } from "react";
import { ExternalLink, Loader2, NotebookPen } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { Button } from "@/components/ui/button";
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

  const buttonVariant = compact ? "ghost" : "default";
  return (
    <div className={compact ? "flex min-w-0 flex-col items-end gap-1" : "flex min-w-0 flex-col items-start gap-1.5"}>
      {report && <ReportDialog trame={trame} session={report} onClose={() => { setReport(null); refresh(true); }} />}
      <div className="flex flex-wrap items-center gap-1">
        {running ? (
          <span role="status" data-report-running="" className="inline-flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Génération en cours{job?.repo ? ` sur ${job.repo}` : "…"}
          </span>
        ) : result ? (
          <Button variant={compact ? "ghost" : "outline"} size="sm" className="rounded-full" onClick={() => void openExternal(result.url)}>
            <ExternalLink className="size-4" /> {result.pr ? "Voir la PR" : "Voir le compte-rendu"}
          </Button>
        ) : !blocked && repo ? (
          <Button variant={buttonVariant} size="sm" className="h-auto min-h-8 whitespace-normal rounded-full text-left"
            disabled={disabled} onClick={() => void launch()} aria-label={`Générer le compte-rendu de ${meeting.title} et ouvrir une PR dans ${repo}`}>
            <NotebookPen className="size-4 shrink-0" />
            <span className="min-w-0">
              {compact ? "Générer le CR" : "Générer le compte-rendu"}
              <span className="block text-xs font-normal break-all opacity-85">PR dans {repo}</span>
            </span>
          </Button>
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
          <Button variant="outline" size="sm" className="rounded-full" disabled={disabled || opening} onClick={() => void details()}>
            Générer en mode interactif
          </Button>
        )}
      </div>
      {!running && choosing && !blocked && !result && (
        repos ? (
          <RepoCombobox repos={repos} value={repo} onChange={(value) => { setRepoOverride(value); setChoosing(false); }}
            className="min-w-52" placeholder="Dépôt de la pull request…" />
        ) : <span role="status" className="text-xs text-muted-foreground">Chargement des dépôts…</span>
      )}
      {!running && !result && (blocked || job?.message) && (
        <p role="status" className="max-w-72 text-xs text-muted-foreground">{blocked || job?.message}</p>
      )}
    </div>
  );
}
