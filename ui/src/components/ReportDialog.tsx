import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Ban, BookCheck, Brain, Check, ChevronDown, ChevronRight, CircleCheck, CircleDot, Copy, ExternalLink, FileText, FolderOpen, GitPullRequest, Loader2, Lock, NotebookPen, Puzzle, Save, Send } from "lucide-react";
import { toast } from "sonner";
import { doneFlashes } from "@/lib/doneFlash";
import { DoneIcon } from "@/components/ui/done-check";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { StepLine } from "@/components/ReflectionPanel";
import { GithubLogo } from "@/brands";
import { RepoCombobox } from "@/components/RepoCombobox";
import { openExternal } from "@/desktop";
import { Markdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { refusePastedFiles } from "@/lib/pasteRefusal";
import type { Trame } from "@/api";
import type { PublishPlan, PublishedRef, ReflectionRun, ReportPhase, ReportSession, ReportTurn } from "@/types";

const REPORT_COPIED = "report:copied";
const PROMPT_COPIED = "report:prompt-copied";

const VTT_START = "=== Transcription (fichier .vtt, texte complet) ===";
const VTT_END = "=== Fin de la transcription ===";
const VTT_PREVIEW_LINES = 14;

const STATUS: Record<ReportSession["status"], string> = {
  running: "Le cerveau travaille…",
  waiting: "En attente de ta réponse",
  done: "Terminé",
  error: "Échec",
  cancelled: "Arrêté",
};

/**
 * Atelier du compte-rendu, en plein écran : le skill appliqué au .vtt, en direct et en
 * conversation. À gauche l'échange (étapes, réflexion du modèle, questions, réponses, et ce
 * que Trame a créé) ; à droite le compte-rendu, les issues et les règles métier proposées, et
 * le prompt exact envoyé. Après le compte-rendu, les étapes du skill s'ouvrent une à une à la
 * demande : le cerveau propose, l'utilisateur coche, Trame crée. Rien ne part dans Teams.
 */
export function ReportDialog({ trame, session, onClose }: { trame: Trame; session: ReportSession | null; onClose: () => void }) {
  const [s, setS] = useState<ReportSession | null>(session);
  const [tab, setTab] = useState<PaneTab>("report");
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [planError, setPlanError] = useState("");
  const [repo, setRepo] = useState("");
  useEffect(() => setS(session), [session?.id]);

  // Suit la session tant qu'elle tourne (la réflexion arrive, elle, par le WebSocket).
  useEffect(() => {
    if (!s || (s.status !== "running" && s.status !== "waiting")) return;
    let live = true;
    const tick = async () => {
      const res = await trame.getReport(s.id);
      if (live && res.ok) setS((old) => (old && res.report.rev < old.rev ? old : res.report));
    };
    const timer = setInterval(tick, s.status === "running" ? 400 : 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.id, s?.status]);

  // Le dépôt des suites : celui du compte-rendu publié, sinon celui que la publication choisirait.
  const hasReport = Boolean(s?.report);
  useEffect(() => {
    if (!s || !hasReport || plan || planError) return;
    let live = true;
    void trame.githubPublishPlan(s.id).then((res) => {
      if (!live) return;
      if (!res.ok) return setPlanError(res.error);
      setPlan(res.plan);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.id, hasReport]);
  useEffect(() => {
    if (repo || !s) return;
    const chosen = s.published?.repo || s.followupRepo || plan?.repo || plan?.repos[0] || "";
    if (chosen) setRepo(chosen);
  }, [s?.published?.repo, s?.followupRepo, plan, repo, s]);

  // Une étape qui s'ouvre montre son onglet.
  const phase = s?.phase ?? "report";
  useEffect(() => setTab(phase === "rules" ? "rules" : phase === "issues" ? "issues" : "report"), [phase]);

  if (!s) return null;
  const busy = s.status === "running";
  const stop = async () => {
    const res = await trame.cancelReport(s.id);
    if (res.ok) setS(res.report);
    else toast.error("Impossible d'arrêter", { description: res.error });
  };
  const repos = Array.from(new Set([...(s.published ? [s.published.repo] : []), ...(plan?.repo ? [plan.repo] : []), ...(plan?.repos ?? [])]));
  const blocked = plan?.blocked && plan.blocked !== "Pas encore de compte-rendu à publier." ? plan.blocked : planError;
  const tabs: { id: PaneTab; label: string; count?: number }[] = [
    { id: "report", label: "Compte-rendu" },
    { id: "issues", label: "Issues", count: s.issues.length },
    { id: "rules", label: "Règles métier", count: s.rules.length },
    { id: "prompt", label: "Prompt envoyé" },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-testid="report-dialog"
        className="flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:max-w-none"
      >
        <header className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b px-6 py-3 pr-14">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-secondary">
              <NotebookPen className="size-4" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="truncate text-base">Compte-rendu · {s.title}</DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="inline-flex items-center gap-1">
                  <Puzzle className="size-3" /> <span className="font-mono">{s.skill}</span>
                </span>
                {s.customFormat && <span>· Format personnalisé</span>}
                <span>· {s.provider}{s.model ? ` (${s.model})` : ""}</span>
                <span>· {s.cues} prises de parole</span>
                <span className={cn("font-medium", s.status === "error" && "text-destructive", s.status === "waiting" && "text-link")}>
                  · {STATUS[s.status]}
                </span>
              </DialogDescription>
            </div>
          </div>
          <Steps s={s} />
          {(busy || s.status === "waiting") && (
            <Button variant="outline" size="sm" className="rounded-full" onClick={stop}>
              <Ban className="size-4" /> Arrêter
            </Button>
          )}
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(22rem,2fr)_minmax(0,3fr)]">
          <Exchange trame={trame} s={s} onChange={setS} repo={repo} repos={repos} onRepo={setRepo} blocked={blocked} />
          <section className="flex min-h-0 flex-col border-l">
            <div role="tablist" className="flex gap-1 border-b px-4 pt-2">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
                    tab === t.id ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t.label}
                  {!!t.count && <span className="rounded-full bg-secondary px-1.5 text-2xs tabular-nums">{t.count}</span>}
                </button>
              ))}
            </div>
            {tab === "report" ? (
              <ReportPane trame={trame} s={s} onChange={setS} />
            ) : tab === "issues" ? (
              <IssuesPane trame={trame} s={s} repo={repo} onChange={setS} />
            ) : tab === "rules" ? (
              <RulesPane trame={trame} s={s} repo={repo} onChange={setS} />
            ) : (
              <PromptPane s={s} />
            )}
          </section>
        </div>

        <footer className="flex items-center gap-1.5 border-t px-6 py-2 text-xs text-muted-foreground">
          <Lock className="size-3 shrink-0" /> Rien n'est publié dans Teams et aucun script du skill n'est exécuté. Le cerveau ne fait que
          proposer : une issue ou une règle n'est créée qu'après ta sélection, les règles en brouillon dans la pull request du compte-rendu.
        </footer>
      </DialogContent>
    </Dialog>
  );
}

type PaneTab = "report" | "issues" | "rules" | "prompt";

const STEPS: { id: ReportPhase; label: string }[] = [
  { id: "report", label: "Compte-rendu" },
  { id: "issues", label: "Issues de suivi" },
  { id: "rules", label: "Règles métier" },
];

function Steps({ s }: { s: ReportSession }) {
  const current = STEPS.findIndex((x) => x.id === s.phase);
  return (
    <ol className="flex items-center gap-1 text-xs" aria-label="Étapes du skill">
      {STEPS.map((step, i) => {
        const done = i < current || (i === 0 && Boolean(s.report) && current > 0);
        const active = i === current;
        return (
          <li key={step.id} className="flex items-center gap-1" aria-current={active ? "step" : undefined}>
            {i > 0 && <ChevronRight className="size-3.5 text-muted-foreground/60" />}
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
                active ? "bg-secondary font-medium text-foreground" : done ? "text-foreground" : "text-muted-foreground"
              )}
            >
              <span className={cn("grid size-4 place-items-center rounded-full text-3xs", done ? "bg-success text-background" : active ? "bg-foreground text-background" : "border")}>
                {done ? <Check className="size-3" /> : i + 1}
              </span>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Exchange({ trame, s, onChange, repo, repos, onRepo, blocked }: {
  trame: Trame;
  s: ReportSession;
  onChange: (s: ReportSession) => void;
  repo: string;
  repos: string[];
  onRepo: (repo: string) => void;
  blocked: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  const runs = useMemo(() => new Map(trame.reflections.map((r) => [r.id, r])), [trame.reflections]);
  const assistantRuns = new Set(s.turns.map((t) => t.runId));
  const pending = s.status === "running" && s.runId && !assistantRuns.has(s.runId) ? runs.get(s.runId) : undefined;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [s.turns.length, pending?.rev, s.status]);
  const last = s.turns[s.turns.length - 1];
  const question = s.status === "waiting" && last?.role === "assistant" && last.question ? last : null;

  return (
    <section className="flex min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <ol className="flex flex-col gap-4" aria-label="Échange">
          {s.turns.map((t, i) => (
            <li key={i}>
              {t.role === "user" ? <UserTurn turn={t} /> : t.role === "trame" ? <TrameTurn turn={t} /> : <AssistantTurn turn={t} run={runs.get(t.runId)} />}
            </li>
          ))}
          {pending && (
            <li>
              <RunSteps run={pending} live />
            </li>
          )}
          {s.status === "running" && !pending && (
            <li className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Préparation…
            </li>
          )}
          {s.status === "error" && (
            <li role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {s.error}
            </li>
          )}
          {s.status === "cancelled" && <li className="text-sm text-muted-foreground">Compte-rendu arrêté.</li>}
        </ol>
        <div ref={end} />
      </div>
      {question ? (
        <AnswerBox trame={trame} s={s} turn={question} onChange={onChange} />
      ) : s.status === "done" && s.report ? (
        <>
          <NextStep trame={trame} s={s} onChange={onChange} repo={repo} repos={repos} onRepo={onRepo} blocked={blocked} />
          <AnswerBox trame={trame} s={s} onChange={onChange} />
        </>
      ) : null}
    </section>
  );
}

/** Ouvrir l'étape suivante du skill, sur le dépôt choisi. Le cerveau propose ; rien n'est créé ici. */
function NextStep({ trame, s, onChange, repo, repos, onRepo, blocked }: {
  trame: Trame;
  s: ReportSession;
  onChange: (s: ReportSession) => void;
  repo: string;
  repos: string[];
  onRepo: (repo: string) => void;
  blocked: string;
}) {
  const [opening, setOpening] = useState<ReportPhase | null>(null);
  const open = async (kind: "issues" | "rules") => {
    if (!repo) return;
    setOpening(kind);
    const res = await trame.reportFollowups(s.id, kind, repo);
    setOpening(null);
    if (!res.ok) return toast.error(kind === "issues" ? "Issues indisponibles" : "Règles indisponibles", { description: res.error });
    onChange(res.report);
  };
  const next: { kind: "issues" | "rules"; label: string }[] =
    s.phase === "report"
      ? [{ kind: "issues", label: "Proposer les issues de suivi" }, { kind: "rules", label: "Aller aux règles métier" }]
      : s.phase === "issues"
        ? [{ kind: "rules", label: "Passer aux règles métier" }, { kind: "issues", label: "Reproposer les issues" }]
        : [{ kind: "rules", label: "Reproposer les règles" }, { kind: "issues", label: "Revenir aux issues" }];
  // Les règles vont dans la PR du compte-rendu : une fois publié, son dépôt est fixé.
  const locked = Boolean(s.published);
  const [changing, setChanging] = useState(false);
  return (
    <div className="flex flex-col gap-2.5 border-t bg-muted/30 px-6 py-3" data-testid="report-next-step">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Étape suivante</span>
        {changing && !locked ? (
          <RepoCombobox repos={repos} value={repo} onChange={(v) => { onRepo(v); setChanging(false); }} className="min-w-56" placeholder="Choisir un dépôt" testId="followup-repo" />
        ) : (
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-xs">
            <GithubLogo className="size-3.5 shrink-0" />
            <span className="truncate font-mono">{repo || "aucun dépôt autorisé"}</span>
            {!locked && repos.length > 1 && (
              <button type="button" onClick={() => setChanging(true)} className="ml-1 text-link hover:underline">Changer</button>
            )}
          </span>
        )}
      </div>
      {blocked ? (
        <p role="status" className="text-xs text-warning">{blocked}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {next.map((n, i) => (
            <Button key={n.kind + i} size="sm" variant={i === 0 ? "default" : "outline"} className="rounded-full" disabled={!repo || opening !== null}
              onClick={() => void open(n.kind)}>
              {opening === n.kind ? <Loader2 className="size-4 animate-spin" /> : i === 0 ? <ArrowRight className="size-4" /> : null}
              {n.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function RunSteps({ run, live = false }: { run: ReflectionRun; live?: boolean }) {
  const [open, setOpen] = useState(live);
  useEffect(() => setOpen(live), [live]);
  return (
    <div className="flex flex-col gap-2" data-testid="report-run">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        <Brain className="size-3.5" /> Réflexion et étapes
        {live && <Loader2 className="size-3 animate-spin" />}
      </button>
      {open && (
        <ol className="flex flex-col gap-2 border-l pl-3">
          {run.steps.map((step, i) => (
            <li key={i}>
              <StepLine step={step} live={live && i === run.steps.length - 1} />
            </li>
          ))}
          {!live && !run.reasoning && (
            <li className="text-xs text-muted-foreground">Ce cerveau ne transmet pas le texte de sa réflexion : seules les étapes sont affichées.</li>
          )}
        </ol>
      )}
    </div>
  );
}

function AssistantTurn({ turn, run }: { turn: ReportTurn; run?: ReflectionRun }) {
  return (
    <div className="flex flex-col gap-2">
      {run && <RunSteps run={run} />}
      {turn.text && <p className="text-sm leading-relaxed whitespace-pre-wrap">{turn.text}</p>}
      {turn.report && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Check className="size-3.5" /> Compte-rendu {turn.report.length.toLocaleString("fr-FR")} caractères (onglet de droite)
        </p>
      )}
      {turn.question && (
        <div data-testid="report-question" className="rounded-xl border border-link/40 bg-link/5 px-3 py-2 text-sm">
          <span className="text-xs font-medium text-link">Question</span>
          <p className="mt-0.5 whitespace-pre-wrap">{turn.question}</p>
        </div>
      )}
    </div>
  );
}

function UserTurn({ turn }: { turn: ReportTurn }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] rounded-2xl bg-secondary px-3 py-2 text-sm whitespace-pre-wrap">{turn.text}</p>
    </div>
  );
}

function TrameTurn({ turn }: { turn: ReportTurn }) {
  // L'ouverture d'une étape : un séparateur, comme un chapitre de la conversation.
  const step = /^Étape suivante demandée par l'utilisateur : (les issues|les règles)/.exec(turn.text);
  if (step) {
    const issues = step[1] === "les issues";
    return (
      <div className="flex items-center gap-3 py-1 text-xs text-muted-foreground" data-testid="report-trame-turn" title={turn.text}>
        <span className="h-px flex-1 bg-border" />
        <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium">
          {issues ? <CircleDot className="size-3.5" /> : <BookCheck className="size-3.5" />}
          Étape {issues ? "2 · Issues de suivi" : "3 · Règles métier"}
        </span>
        <span className="h-px flex-1 bg-border" />
      </div>
    );
  }
  const failed = /Échec|Aucune .* (créée|écrite)/.test(turn.text);
  return (
    <div
      data-testid="report-trame-turn"
      className={cn(
        "flex items-start gap-2 rounded-xl border px-3 py-2 text-xs",
        failed ? "border-warning/30 bg-warning/5 text-warning" : "border-success/30 bg-success/5 text-foreground"
      )}
    >
      {failed ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> : <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" />}
      <span className="min-w-0 leading-relaxed whitespace-pre-wrap">{turn.text}</span>
    </div>
  );
}

/** La réponse à une question du skill, ou (sans question) une demande libre : corriger le compte-rendu, une proposition… */
function AnswerBox({ trame, s, turn, onChange }: { trame: Trame; s: ReportSession; turn?: ReportTurn; onChange: (s: ReportSession) => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = async (value: string) => {
    if (!value.trim()) return;
    setSending(true);
    const res = await trame.answerReport(s.id, value.trim());
    setSending(false);
    if (!res.ok) return toast.error("Message non transmis", { description: res.error });
    setText("");
    onChange(res.report);
  };
  const options = turn?.options ?? [];
  const placeholder = turn
    ? options.length ? "Ou écris ta réponse…" : "Ta réponse…"
    : s.phase === "issues"
      ? "Corrige les issues proposées (fusionner, reformuler, en retirer)…"
      : s.phase === "rules"
        ? "Corrige les règles proposées…"
        : "Demande une modification du compte-rendu…";
  return (
    <form
      className={cn("flex flex-col gap-2 px-6 py-3", turn && "border-t")}
      onSubmit={(e) => {
        e.preventDefault();
        void send(text);
      }}
    >
      {!!options.length && (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <Button key={o} type="button" size="sm" variant="outline" className="rounded-full" disabled={sending} onClick={() => send(o)}>
              {o}
            </Button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <Textarea
          aria-label={turn ? "Ta réponse" : "Ton message"}
          placeholder={placeholder}
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => refusePastedFiles(e, "Ce message ne porte que du texte : décris ce qu'il montre.")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(text);
            }
          }}
          className="min-h-0 flex-1 resize-none"
        />
        <Button type="submit" size="sm" className="rounded-full" disabled={sending || !text.trim()}>
          {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          {turn ? "Répondre" : "Envoyer"}
        </Button>
      </div>
    </form>
  );
}

function ReportPane({ trame, s, onChange }: { trame: Trame; s: ReportSession; onChange: (s: ReportSession) => void }) {
  const [saving, setSaving] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  if (!s.report) {
    return (
      <div className="grid flex-1 place-items-center px-8 text-center text-sm text-muted-foreground">
        {s.status === "running" ? (
          <span className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Le compte-rendu s'affichera ici.
          </span>
        ) : (
          "Pas encore de compte-rendu."
        )}
      </div>
    );
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s.report);
      doneFlashes.flash(REPORT_COPIED, "Compte-rendu copié");
    } catch {
      toast.error("Copie impossible");
    }
  };
  const save = async () => {
    setSaving(true);
    const res = await trame.saveReport(s.id);
    setSaving(false);
    if (!res.ok) return toast.error("Non enregistré", { description: res.error });
    onChange(res.report);
    toast.success("Compte-rendu enregistré", { description: res.report.savedPath });
  };
  const open = async () => {
    const res = await trame.openReportFolder(s.id);
    if (!res.ok) toast.error("Dossier non ouvert", { description: res.error });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <Button size="sm" variant="outline" className="rounded-full" onClick={copy}>
          <DoneIcon flashKey={REPORT_COPIED}>
            <Copy className="size-4" />
          </DoneIcon>{" "}
          Copier
        </Button>
        <Button size="sm" variant="outline" className="rounded-full" onClick={save} disabled={saving}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Enregistrer (.md)
        </Button>
        <Button size="sm" variant="ghost" className="rounded-full" onClick={open}>
          <FolderOpen className="size-4" /> Ouvrir le dossier
        </Button>
        {s.published ? (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full border-success/40 text-success hover:text-success"
            onClick={() => void openExternal(s.published!.url)}
            data-testid="report-open-pr"
          >
            <GitPullRequest className="size-4" /> Pull request #{s.published.number} <ExternalLink className="size-3.5" />
          </Button>
        ) : (
          <Button size="sm" variant="outline" className="rounded-full" onClick={() => setPublishOpen(true)} data-testid="report-publish">
            <GithubLogo className="size-4" /> Publier sur GitHub
          </Button>
        )}
        {s.savedPath && <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-muted-foreground" title={s.savedPath}>{s.savedPath}</span>}
      </div>
      {s.published && (
        <div className="flex items-center gap-2 border-b bg-success/5 px-4 py-2 text-xs text-muted-foreground">
          <Check className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0 flex-1 truncate">
            Publié sur <span className="font-medium">{s.published.repo}</span> · <span className="font-mono">{s.published.path}</span>
            {s.published.draft ? " · brouillon" : ""}
          </span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-sm" data-testid="report-markdown">
        <Markdown text={s.report} />
      </div>
      {publishOpen && <PublishDialog trame={trame} s={s} onPublished={onChange} onClose={() => setPublishOpen(false)} />}
    </div>
  );
}

/**
 * Publier le compte-rendu sur GitHub : ouvrir une pull request prête pour revue qui
 * ajoute le fichier Markdown au dépôt lié à la réunion. L'utilisateur voit le dépôt cible,
 * la branche, le chemin et un aperçu, puis confirme. Jamais de publication automatique,
 * jamais de push sur la branche protégée, jamais d'écrasement, jamais de fusion.
 */
function PublishDialog({ trame, s, onPublished, onClose }: { trame: Trame; s: ReportSession; onPublished: (s: ReportSession) => void; onClose: () => void }) {
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [repo, setRepo] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [result, setResult] = useState<PublishedRef | null>(null);

  useEffect(() => {
    let live = true;
    void trame.githubPublishPlan(s.id).then((res) => {
      if (!live) return;
      if (!res.ok) return setLoadError(res.error);
      setPlan(res.plan);
      setRepo(res.plan.repo ?? res.plan.repos[0] ?? "");
    });
    return () => {
      live = false;
    };
  }, [trame, s.id]);

  // L'état « déjà présent » est calculé pour le dépôt déduit : on ne l'affiche que si le dépôt choisi est bien celui-là.
  const state = plan && plan.state && repo === plan.repo ? plan.state : null;
  const alreadyThere = Boolean(state?.exists);
  const canPublish = Boolean(plan && !plan.blocked && repo && !alreadyThere && !publishing);

  const publish = async () => {
    if (!repo) return;
    setPublishing(true);
    const res = await trame.githubPublish(s.id, repo, { path: plan?.path, draft: false });
    setPublishing(false);
    if (!res.ok) return toast.error("Publication impossible", { description: res.error });
    setResult(res.published);
    onPublished(res.report);
    toast.success("Pull request ouverte", { description: `${res.published.repo} #${res.published.number}` });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg gap-0 p-0" data-testid="publish-dialog">
        <header className="flex items-start gap-3 border-b px-5 py-4 pr-12">
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-secondary">
            <GithubLogo className="size-4.5" />
          </span>
          <div className="min-w-0">
            <DialogTitle className="text-base">Publier sur GitHub</DialogTitle>
            <DialogDescription className="text-xs">Ouvre une pull request prête pour revue dans le dépôt lié. Rien n'est fusionné.</DialogDescription>
          </div>
        </header>

        {result ? (
          <div className="flex flex-col gap-4 px-5 py-6">
            <div className="flex items-center gap-2 text-sm">
              <Check className="size-4 text-success" /> Pull request prête pour revue.
            </div>
            <div className="rounded-xl border bg-muted/40 px-3 py-2 text-sm">
              <div className="truncate font-medium">{result.repo} · #{result.number}</div>
              <div className="truncate font-mono text-xs text-muted-foreground">{result.path}</div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" className="rounded-full" onClick={() => void openExternal(result.url)}>
                <ExternalLink className="size-4" /> Ouvrir la pull request
              </Button>
              <Button size="sm" className="rounded-full" onClick={onClose}>Fermer</Button>
            </div>
          </div>
        ) : loadError ? (
          <div className="flex flex-col gap-4 px-5 py-6">
            <p role="alert" className="text-sm text-destructive">{loadError}</p>
            <div className="flex justify-end">
              <Button size="sm" variant="outline" className="rounded-full" onClick={onClose}>Fermer</Button>
            </div>
          </div>
        ) : !plan ? (
          <div className="grid place-items-center px-5 py-10 text-sm text-muted-foreground">
            <span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> Préparation…</span>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-4 px-5 py-4">
              {plan.blocked && (
                <div role="alert" className="flex items-start gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                  <span>{plan.blocked}</span>
                </div>
              )}

              <Field label="Dépôt">
                {plan.repos.length === 0 && !plan.repo ? (
                  <span className="text-sm text-muted-foreground">Aucun dépôt autorisé. Ajoute-en un dans Réglages › GitHub.</span>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <RepoCombobox
                      repos={Array.from(new Set([...(plan.repo ? [plan.repo] : []), ...plan.repos]))}
                      value={repo}
                      onChange={setRepo}
                      disabled={publishing}
                      placeholder="Choisir un dépôt"
                      testId="publish-repo"
                    />
                    {repo && repo === plan.repo && !plan.repoConfident && (
                      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-2xs text-warning">
                        <AlertTriangle className="size-3 text-warning" /> déduit, à confirmer
                      </span>
                    )}
                  </div>
                )}
                {plan.repoReason && repo === plan.repo && <p className="text-xs text-muted-foreground">{plan.repoReason}.</p>}
              </Field>

              {alreadyThere ? (
                <div role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0">
                    Un compte-rendu est déjà présent sur ce dépôt : rien n'est écrasé.
                    {state?.url && (
                      <button type="button" className="ml-1 underline" onClick={() => void openExternal(state.url!)}>Le voir</button>
                    )}
                  </span>
                </div>
              ) : state?.prUrl ? (
                <div className="flex items-start gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
                  <GitPullRequest className="mt-0.5 size-4 shrink-0 text-warning" />
                  <span className="min-w-0">
                    Une pull request ouvre déjà ce compte-rendu (#{state.prNumber}).
                    <button type="button" className="ml-1 underline" onClick={() => void openExternal(state.prUrl!)}>L'ouvrir</button>
                  </span>
                </div>
              ) : null}

              <Field label="Branche"><span className="font-mono text-sm break-all">{plan.branch}</span></Field>
              <Field label="Fichier">
                <div className="rounded-xl border bg-muted/20 p-2">
                  <div className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-2 px-1 py-1 text-sm">
                    <span className="text-center font-mono text-xs font-semibold text-success" title="Ajout">+</span>
                    <span className="font-mono break-all">{plan.path}</span>
                  </div>
                  {plan.htmlPath ? (
                    <div className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-2 px-1 py-1 text-sm">
                      <span className="text-center font-mono text-xs font-semibold text-success" title="Ajout, rendu par le générateur du dépôt">+</span>
                      <span className="font-mono break-all">{plan.htmlPath}</span>
                    </div>
                  ) : null}
                </div>
                {plan.pathReason && <p className="text-xs text-muted-foreground">{plan.pathReason}.</p>}
              </Field>

              <details className="rounded-xl border">
                <summary className="cursor-pointer px-3 py-2 text-sm text-muted-foreground">Aperçu du compte-rendu</summary>
                <div className="max-h-56 overflow-auto border-t px-4 py-3 text-sm">
                  <Markdown text={s.report} />
                </div>
              </details>
            </div>

            <footer className="flex items-center justify-between gap-2 border-t px-5 py-3">
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Lock className="size-3" /> Branche + fichier + PR. Jamais sur {plan.base || "la branche par défaut"}, jamais de fusion.
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" className="rounded-full" onClick={onClose} disabled={publishing}>Annuler</Button>
                <Button size="sm" className="rounded-full" onClick={publish} disabled={!canPublish} data-testid="publish-confirm">
                  {publishing ? <Loader2 className="size-4 animate-spin" /> : <GitPullRequest className="size-4" />}
                  Créer la pull request
                </Button>
              </div>
            </footer>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function PromptPane({ s }: { s: ReportSession }) {
  const sent = s.turns.filter((t) => t.role === "assistant" && t.prompt);
  const options = [...sent.map((t, i) => ({ label: `Tour ${i + 1}`, prompt: t.prompt })), ...(s.pendingPrompt ? [{ label: `Tour ${sent.length + 1} (en cours)`, prompt: s.pendingPrompt }] : [])];
  const [pick, setPick] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const index = pick ?? options.length - 1;
  const current = options[index];
  if (!current) return <div className="grid flex-1 place-items-center text-sm text-muted-foreground">Le prompt s'affichera ici dès son envoi.</div>;

  const [before, rest = ""] = current.prompt.split(VTT_START);
  const [vtt = "", after = ""] = rest.split(VTT_END);
  const vttLines = vtt.replace(/^\n|\n$/g, "").split("\n");
  const hidden = Math.max(0, vttLines.length - VTT_PREVIEW_LINES);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(current.prompt);
      doneFlashes.flash(PROMPT_COPIED, `Prompt copié, ${current.prompt.length.toLocaleString("fr-FR")} caractères`);
    } catch {
      toast.error("Copie impossible");
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        {options.map((o, i) => (
          <button
            key={o.label}
            type="button"
            onClick={() => setPick(i)}
            className={cn("rounded-full px-2.5 py-1 text-xs", i === index ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-accent")}
          >
            {o.label}
          </button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">{current.prompt.length.toLocaleString("fr-FR")} caractères</span>
        <Button size="sm" variant="outline" className="rounded-full" onClick={copy}>
          <DoneIcon flashKey={PROMPT_COPIED}>
            <Copy className="size-4" />
          </DoneIcon>{" "}
          Copier le prompt
        </Button>
      </div>
      <pre data-testid="report-prompt" className="min-h-0 flex-1 overflow-auto px-6 py-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
        {before}
        {rest && (
          <>
            {VTT_START}
            {"\n"}
            {full ? vttLines.join("\n") : vttLines.slice(0, VTT_PREVIEW_LINES).join("\n")}
            {hidden > 0 && (
              <button
                type="button"
                onClick={() => setFull((f) => !f)}
                className="my-1 block rounded-md bg-muted px-2 py-1 font-sans text-xs text-link"
              >
                {full
                  ? "Replier la transcription"
                  : `… ${hidden.toLocaleString("fr-FR")} ligne${hidden > 1 ? "s" : ""} masquée${hidden > 1 ? "s" : ""} ici : le texte complet est bien envoyé. Tout afficher`}
              </button>
            )}
            {"\n"}
            {VTT_END}
            {after}
          </>
        )}
      </pre>
    </div>
  );
}


function Tick({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "mt-0.5 grid size-5 shrink-0 place-items-center rounded-md border transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-40",
        checked ? "border-foreground bg-foreground text-background" : "border-input hover:border-foreground/60"
      )}
    >
      {checked && <Check className="size-3.5" />}
    </button>
  );
}

/** La barre d'action d'une liste de propositions : en haut, jamais sous les notifications. */
function ActionBar({ total, picked, onAll, hint, children }: { total: number; picked: number; onAll: (on: boolean) => void; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/20 px-6 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium tabular-nums">
          {total ? `${picked} sélectionnée${picked > 1 ? "s" : ""} sur ${total}` : "Tout est fait"}
          {total > 0 && (
            <button type="button" onClick={() => onAll(picked < total)} className="ml-2 text-xs font-normal text-link hover:underline">
              {picked < total ? "Tout cocher" : "Tout décocher"}
            </button>
          )}
        </span>
        <span className="truncate text-xs text-muted-foreground" title={hint}>{hint}</span>
      </div>
      {children}
    </div>
  );
}

const cardTone = (status: string, picked: boolean) =>
  cn(
    "flex gap-3 rounded-xl border px-4 py-3 transition-colors",
    status === "created" || status === "written"
      ? "border-success/30 bg-success/5"
      : status === "duplicate"
        ? "border-warning/40 bg-warning/5"
        : status === "error"
          ? "border-destructive/40 bg-destructive/5"
          : picked
            ? "cursor-pointer border-foreground/40 bg-secondary/50"
            : "cursor-pointer hover:border-foreground/25 hover:bg-secondary/20"
  );

function PaneWaiting({ s, phase, empty }: { s: ReportSession; phase: ReportPhase; empty: string }) {
  return (
    <div className="grid flex-1 place-items-center px-8 text-center text-sm text-muted-foreground">
      {s.status === "running" && s.phase === phase ? (
        <span className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Le skill prépare ses propositions…
        </span>
      ) : (
        <span className="max-w-sm text-pretty">{empty}</span>
      )}
    </div>
  );
}

/** Étape 12 du skill : les issues de suivi proposées, aucune cochée d'office. Trame les crée sur clic. */
function IssuesPane({ trame, s, repo, onChange }: { trame: Trame; s: ReportSession; repo: string; onChange: (s: ReportSession) => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  if (!s.issues.length)
    return (
      <PaneWaiting s={s} phase="issues" empty={s.phase === "issues"
        ? "Aucune issue proposée : le skill n'a trouvé aucune suite actionnable dans le compte-rendu."
        : "Les issues de suivi se proposent après le compte-rendu : « Proposer les issues de suivi », à gauche."} />
    );
  const open = s.issues.filter((i) => i.status !== "created");
  const chosen = open.filter((i) => picked.has(i.key));
  const target = s.followupRepo || repo;
  const toggle = (key: string, on: boolean) => setPicked((p) => {
    const next = new Set(p);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });
  const create = async () => {
    setCreating(true);
    const keys = chosen.map((i) => i.key);
    // Une issue déjà signalée comme doublon et recochée : l'utilisateur confirme la création.
    const force = chosen.filter((i) => i.status === "duplicate").map((i) => i.key);
    const res = await trame.createReportIssues(s.id, target, keys, force);
    setCreating(false);
    if (!res.ok) return toast.error("Issues non créées", { description: res.error });
    onChange(res.report);
    const done = res.report.issues.filter((i) => keys.includes(i.key) && i.status === "created").length;
    const dups = res.report.issues.filter((i) => keys.includes(i.key) && i.status === "duplicate").length;
    setPicked(new Set(res.report.issues.filter((i) => keys.includes(i.key) && i.status === "duplicate").map((i) => i.key)));
    if (done) toast.success(`${done} issue${done > 1 ? "s" : ""} créée${done > 1 ? "s" : ""}`, { description: target });
    if (dups) toast.warning(`${dups} doublon${dups > 1 ? "s" : ""} possible${dups > 1 ? "s" : ""}`, { description: "Vérifie, puis recrée-la si elle manque vraiment." });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="report-issues">
      <ActionBar total={open.length} picked={chosen.length} onAll={(on) => setPicked(on ? new Set(open.map((i) => i.key)) : new Set())}
        hint="Aucune issue n'est cochée d'office. Étiquettes et type : seulement ceux qui existent sur le dépôt.">
        {open.length > 0 && <Button size="sm" className="rounded-full" disabled={!chosen.length || creating || !target || s.status === "running"} onClick={() => void create()} data-testid="issues-create">
          {creating ? <Loader2 className="size-4 animate-spin" /> : <CircleDot className="size-4" />}
          {chosen.length ? `Créer ${chosen.length} issue${chosen.length > 1 ? "s" : ""} sur ${target}` : "Coche les issues à créer"}
        </Button>}
      </ActionBar>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 py-4">
        {s.issues.map((i) => (
          <li key={i.key} className={cardTone(i.status, picked.has(i.key))}
            onClick={() => i.status !== "created" && !creating && toggle(i.key, !picked.has(i.key))}>
            {i.status === "created" ? (
              <CircleCheck className="mt-0.5 size-4.5 shrink-0 text-success" />
            ) : (
              <Tick checked={picked.has(i.key)} onChange={(v) => toggle(i.key, v)} label={`Créer « ${i.title} »`} disabled={creating} />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{i.title}</span>
                <span className={cn("rounded-full px-1.5 py-0.5 text-2xs", i.kind === "bug" ? "bg-destructive/10 text-destructive" : "bg-secondary")}>
                  {i.kind === "bug" ? "bug" : "tâche"}
                </span>
                {i.labels.map((l) => (
                  <span key={l} className="rounded-full border px-1.5 py-0.5 text-2xs text-muted-foreground">{l}</span>
                ))}
              </div>
              {i.body && <p className="text-sm text-pretty whitespace-pre-wrap text-muted-foreground">{i.body}</p>}
              {i.source && <p className="text-2xs text-muted-foreground/80">Source : {i.source}</p>}
              {i.status === "created" && (
                <button type="button" onClick={(e) => { e.stopPropagation(); void openExternal(i.url); }} className="inline-flex w-fit items-center gap-1 text-xs text-success hover:underline">
                  Issue #{i.number} créée <ExternalLink className="size-3" />
                </button>
              )}
              {i.status === "duplicate" && i.duplicate && (
                <p className="flex flex-wrap items-center gap-1 text-xs text-warning" role="status">
                  <AlertTriangle className="size-3.5" /> Issue ouverte semblable :
                  <button type="button" onClick={(e) => { e.stopPropagation(); void openExternal(i.duplicate!.url); }} className="underline">#{i.duplicate.number} « {i.duplicate.title} »</button>
                  — coche-la à nouveau pour la créer quand même.
                </p>
              )}
              {i.status === "error" && <p role="alert" className="text-xs text-destructive">{i.message}</p>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Étape 13 du skill : les règles métier durables, écrites en brouillon dans docs/domain/ sur la branche de la PR du compte-rendu. */
function RulesPane({ trame, s, repo, onChange }: { trame: Trame; s: ReportSession; repo: string; onChange: (s: ReportSession) => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [writing, setWriting] = useState(false);
  if (!s.rules.length)
    return (
      <PaneWaiting s={s} phase="rules" empty={s.phase === "rules"
        ? "Aucune règle proposée : la réunion n'a énoncé aucune règle métier durable. C'est le cas le plus courant."
        : "Les règles métier se proposent après le compte-rendu : « Aller aux règles métier », à gauche."} />
    );
  const open = s.rules.filter((r) => r.status !== "written");
  const chosen = open.filter((r) => picked.has(r.key));
  const target = s.published?.repo || s.followupRepo || repo;
  const toggle = (key: string, on: boolean) => setPicked((p) => {
    const next = new Set(p);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });
  const write = async () => {
    setWriting(true);
    const keys = chosen.map((r) => r.key);
    const res = await trame.writeReportRules(s.id, target, keys);
    setWriting(false);
    if (!res.ok) return toast.error("Règles non écrites", { description: res.error });
    onChange(res.report);
    setPicked(new Set());
    const done = res.report.rules.filter((r) => keys.includes(r.key) && r.status === "written").length;
    if (done) toast.success(`${done} règle${done > 1 ? "s" : ""} ajoutée${done > 1 ? "s" : ""} en brouillon`, { description: `Pull request #${res.report.published?.number}` });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="report-rules">
      <ActionBar total={open.length} picked={chosen.length} onAll={(on) => setPicked(on ? new Set(open.map((r) => r.key)) : new Set())}
        hint={s.published
          ? `Ajout en fin de fichier sur la branche ${s.published.branch}, jamais sur la branche par défaut ni sur une règle existante.`
          : "Le compte-rendu sera d'abord publié en pull request ; les règles s'ajoutent sur sa branche, en brouillon."}>
        {!open.length && s.published ? (
          <Button size="sm" variant="outline" className="rounded-full" onClick={() => void openExternal(s.published!.url)}>
            <GitPullRequest className="size-4" /> Voir la pull request #{s.published.number} <ExternalLink className="size-3.5" />
          </Button>
        ) : (
        <Button size="sm" className="rounded-full" disabled={!chosen.length || writing || !target || s.status === "running"} onClick={() => void write()} data-testid="rules-write">
          {writing ? <Loader2 className="size-4 animate-spin" /> : <GitPullRequest className="size-4" />}
          {!chosen.length
            ? "Coche les règles à ajouter"
            : s.published
              ? `Ajouter ${chosen.length} règle${chosen.length > 1 ? "s" : ""} à la PR #${s.published.number}`
              : `Publier le compte-rendu et ajouter ${chosen.length} règle${chosen.length > 1 ? "s" : ""}`}
        </Button>
        )}
      </ActionBar>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 py-4">
        {s.rules.map((r) => (
          <li key={r.key} className={cardTone(r.status, picked.has(r.key))}
            onClick={() => r.status !== "written" && !writing && toggle(r.key, !picked.has(r.key))}>
            {r.status === "written" ? (
              <CircleCheck className="mt-0.5 size-4.5 shrink-0 text-success" />
            ) : (
              <Tick checked={picked.has(r.key)} onChange={(v) => toggle(r.key, v)} label={`Ajouter ${r.ruleId}`} disabled={writing} />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs font-semibold">{r.ruleId}</span>
                <span className="text-sm font-medium">{r.title}</span>
                {r.severity && <span className="rounded-full bg-secondary px-1.5 py-0.5 text-2xs">{r.severity}</span>}
                <span className="rounded-full bg-warning/10 px-1.5 py-0.5 text-2xs text-warning">brouillon</span>
              </div>
              <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <FileText className="size-3" /> <span className="font-mono break-all">{r.file}</span>
                {r.context && <span>· {r.context}</span>}
                {r.header && <span>· nouveau fichier</span>}
              </p>
              <details className="rounded-lg border bg-background/60" open={s.rules.length <= 2} onClick={(e) => e.stopPropagation()}>
                <summary className="cursor-pointer px-3 py-1.5 text-xs text-muted-foreground">Texte ajouté en fin de fichier</summary>
                <div className="border-t px-4 py-3 text-sm">
                  <Markdown text={r.block} />
                </div>
              </details>
              {r.status === "written" && (
                <button type="button" onClick={(e) => { e.stopPropagation(); void openExternal(r.url); }} className="inline-flex w-fit items-center gap-1 text-xs text-success hover:underline">
                  Ajoutée dans la pull request #{s.published?.number} <ExternalLink className="size-3" />
                </button>
              )}
              {r.status === "error" && <p role="alert" className="text-xs text-destructive">{r.message}</p>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
