import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronRight, Loader2, MessageCircle, PanelRightClose, Paperclip, Plus, Send, X } from "lucide-react";
import { toast } from "sonner";
import { StickToBottom } from "use-stick-to-bottom";
import type { Trame } from "@/api";
import type { MailCalendarAction, MailCalendarEvent, PendingFile, ReflectionRun } from "@/types";
import { openExternal } from "@/desktop";
import { StepLine } from "@/components/ReflectionPanel";
import { IconAction } from "@/components/IconAction";
import { PendingFiles } from "@/components/PendingFiles";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/lib/markdown";
import { useAgentContext, type AgentScreen } from "@/lib/agentContext";
import { agentHistory } from "@/lib/agentHistory";
import { failedAgentDraft, type AgentComposer, type AgentDraft } from "@/lib/agentDraft";
import { DEFAULT_LIMITS, filledData, limitsText, pastedFiles, releaseStagedFile, stageFiles } from "@/lib/attachments";
import { cn } from "@/lib/utils";

type Turn = {
  question: string;
  answer: string;
  context?: string;
  fileNames?: string[];
  attachmentNote?: string;
  run?: ReflectionRun;
  calendarAction?: MailCalendarAction;
  issueForm?: { url: string; prefilled: boolean };
  calendarState?: { status: "saving" | "done" | "dismissed" | "failed"; message?: string };
};
const EMPTY_DRAFT: AgentDraft = { question: "", files: [] };
const FILE_QUESTION = "Analyse les fichiers joints.";

const LABELS: Record<AgentScreen["section"], string> = {
  morning: "Matin",
  inbox: "Discussions",
  mail: "Mails",
  meetings: "Réunions",
  calendar: "Calendrier",
  organigram: "Organigramme",
  calls: "Appels",
  presence: "Présence",
  settings: "Réglages",
};
const EXAMPLE_GENERAL = "Aide-moi à organiser ma journée.";
const EXAMPLES: Record<AgentScreen["section"], string> = {
  morning: "Par quoi devrais-je commencer ma matinée ?",
  inbox: "Quels sont les points à retenir de cette discussion ?",
  mail: "Que me demande-t-on dans ce mail ?",
  meetings: "Quelles décisions ont été prises pendant cette réunion ?",
  calendar: "Quels créneaux sont libres dans la période affichée ?",
  organigram: "Qui est rattaché à cette personne ?",
  calls: "Aide-moi à préparer mon prochain appel.",
  presence: EXAMPLE_GENERAL,
  settings: EXAMPLE_GENERAL,
};
const QUESTION_STYLE = "ml-auto w-fit max-w-[90%] rounded-2xl bg-secondary px-3 py-2 wrap-anywhere whitespace-pre-wrap";
const emptyScreen = () => undefined;
const emptySubscription = () => () => {};

export const AGENT_PANEL_ID = "trame-agent-panel";

export function AgentPanel({ trame, tab, open, focusRequest, attach, onAttach, onClose }: {
  trame: Trame;
  tab: AgentScreen["section"];
  open: boolean;
  focusRequest: number;
  attach: boolean;
  onAttach: (attach: boolean) => void;
  onClose: () => void;
}) {
  const store = useAgentContext()?.store;
  const registered = useSyncExternalStore(store?.subscribe ?? emptySubscription, store?.get ?? emptyScreen);
  const screen: AgentScreen = registered?.section === tab ? registered : { section: tab, label: LABELS[tab] };
  const [turns, setTurns] = useState<Turn[]>([]);
  const [{ draft, error }, setComposer] = useState<AgentComposer>({ draft: EMPTY_DRAFT });
  const [pending, setPending] = useState<(AgentDraft & { id: string; context?: string }) | null>(null);
  const [dragging, setDragging] = useState(false);
  const [suggestions, setSuggestions] = useState<{ key: string; questions: string[] } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const inFlight = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const staged = useRef(new Map<string, PendingFile>());
  const liveRun = pending && trame.reflections.find((run) => run.requestId === pending.id);
  const attachedScreen = attach && !screen.unavailable ? screen : undefined;
  const available = trame.connected || trame.demoMode;
  const conversationId = attachedScreen?.mail?.conversationId;
  const messageId = attachedScreen?.mail?.id;
  const suggestionKey = JSON.stringify([trame.mailSource, conversationId, messageId]);
  const { mailDiscussionSuggestions } = trame;

  useEffect(() => {
    if (open) input.current?.focus();
    else setDragging(false);
  }, [open, focusRequest]);

  useLayoutEffect(() => {
    const active = new Set([...draft.files, ...(pending?.files ?? []), ...(error?.previous?.files ?? [])].map((file) => file.id));
    for (const [id, file] of staged.current) {
      if (active.has(id)) continue;
      releaseStagedFile(file);
      staged.current.delete(id);
    }
  }, [draft.files, pending, error]);

  useEffect(() => {
    const files = staged.current;
    return () => {
      files.forEach(releaseStagedFile);
      files.clear();
    };
  }, []);

  useEffect(() => {
    if (!open || pending || turns.length || !trame.connected || !conversationId || !messageId) return;
    let active = true;
    void mailDiscussionSuggestions(conversationId, messageId).then((result) => {
      if (active) setSuggestions({ key: suggestionKey, questions: result.ok ? result.questions : [] });
    });
    return () => { active = false; };
  }, [open, pending, turns.length, trame.connected, conversationId, messageId, suggestionKey, mailDiscussionSuggestions]);

  const updateDraft = (update: (current: AgentDraft) => AgentDraft) => setComposer(({ draft, error }) => ({
    draft: update(draft), error: error?.previous ? error : undefined,
  }));
  const setQuestion = (question: string) => updateDraft((current) => ({ ...current, question }));
  const pick = (files: File[]) => {
    const result = stageFiles(draft.files, files, DEFAULT_LIMITS);
    result.staged.forEach((file) => staged.current.set(file.id, file));
    if (result.staged.length) updateDraft((current) => ({ ...current, files: [...current.files, ...result.staged] }));
    if (result.refused.length) toast.error(result.refused.join(" · "));
  };
  const ask = async (submitted = draft) => {
    const text = submitted.question.trim();
    if (!available || (!text && !submitted.files.length) || inFlight.current) return;
    inFlight.current = true;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    const context = attachedScreen?.label;
    setComposer({ draft: submitted === draft ? EMPTY_DRAFT : draft });
    setPending({ ...submitted, id, question: text, context });
    try {
      const files = await Promise.all(submitted.files.map(filledData));
      const result = await trame.discussAgent(text || FILE_QUESTION, agentHistory(turns), id, attachedScreen, files);
      if (!result.ok) throw new Error(result.error);
      setTurns((old) => [...old, { question: text || FILE_QUESTION, answer: result.answer, context,
        fileNames: files.map((file) => file.name), attachmentNote: result.attachment_note, run: result.run,
        calendarAction: result.calendar_action, issueForm: result.issue_form }]);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "La question n’a pas pu être envoyée.";
      setComposer(({ draft }) => failedAgentDraft(draft, submitted, message));
    } finally {
      inFlight.current = false;
      setPending(null);
      setCancelling(false);
    }
  };

  if (!open) return null;

  const screenExample = (attachedScreen?.text || attachedScreen?.mail) ? EXAMPLES[tab] : EXAMPLE_GENERAL;
  const mailExamples = conversationId && suggestions?.key === suggestionKey ? suggestions.questions : [];
  const examples = [...(mailExamples.length ? mailExamples : [screenExample]), "Crée un rendez-vous dans mon agenda Outlook."];
  return (
    <aside
      id={AGENT_PANEL_ID}
      aria-labelledby="agent-panel-title"
      className="absolute inset-y-0 right-0 left-14 z-20 flex min-w-0 shrink-0 flex-col border-t border-l bg-background shadow-xl sm:left-auto sm:w-[25rem] xl:static xl:w-[clamp(23rem,28vw,31rem)] xl:shadow-none"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        pick(Array.from(event.dataTransfer.files));
        input.current?.focus();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
          <MessageCircle className="size-5" aria-hidden />
        </span>
        <h2 id="agent-panel-title" className="flex-1 text-sm font-semibold">Agent Trame</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Nouvelle discussion" title="Nouvelle discussion"
          disabled={Boolean(pending) || turns.some((turn) => turn.calendarState?.status === "saving")}
          onClick={() => { setTurns([]); setComposer({ draft: EMPTY_DRAFT }); input.current?.focus(); }}>
          <Plus className="size-4" aria-hidden />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Fermer le panneau de l’agent" title="Fermer le panneau" onClick={onClose}>
          <PanelRightClose className="size-4" aria-hidden />
        </Button>
      </header>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 text-xs">
        <div className="min-w-0">
          <p className="text-muted-foreground">Contexte</p>
          <p className="truncate font-medium" title={attach ? screen.label : undefined}>
            {attach ? screen.label : "Discussion générale"}
          </p>
        </div>
        <Button variant="outline" size="xs" onClick={() => onAttach(!attach)}>
          {attach ? "Détacher l’écran" : "Joindre l’écran"}
        </Button>
      </div>
      <StickToBottom className="relative min-h-0 flex-1 overflow-hidden" initial="instant" resize="instant">
        <StickToBottom.Content role="log" aria-label="Discussion avec l’agent" className="space-y-5 px-4 py-4 text-sm">
          {!turns.length && !pending && (
            <div className="space-y-3">
              <p className="text-base font-medium">Comment puis-je t’aider ?</p>
              {available && examples.map((example) => (
                <Button key={example} type="button" size="sm" variant="outline"
                  className="h-auto max-w-full justify-start whitespace-normal text-left"
                  onClick={() => { setQuestion(example); input.current?.focus(); }}>
                  {example}
                </Button>
              ))}
            </div>
          )}
          {turns.map(({ issueForm, ...turn }, index) => (
            <div key={index} className="space-y-2.5">
              <p className={QUESTION_STYLE}>{turn.question}</p>
              <AttachedFileNames names={turn.fileNames} />
              {turn.context && <p className="text-right text-xs text-muted-foreground">{turn.context}</p>}
              {turn.run && <DiscussionSteps run={turn.run} />}
              <Markdown text={turn.answer} className="px-1 wrap-anywhere" />
              {issueForm && (
                <div className="space-y-1 px-1">
                  <Button type="button" size="sm" variant="outline" className="h-auto whitespace-normal"
                    onClick={() => void openExternal(issueForm.url)}>
                    {issueForm.prefilled ? "Ouvrir le formulaire prérempli sur GitHub" : "Ouvrir le formulaire sur GitHub"}
                  </Button>
                  {!issueForm.prefilled && (
                    <p className="text-xs text-muted-foreground">Copie le titre et la description dans le formulaire.</p>
                  )}
                </div>
              )}
              {turn.attachmentNote && <p className="px-1 text-xs text-muted-foreground">{turn.attachmentNote}</p>}
              {turn.calendarAction && (
                <CalendarConfirmation
                  key={turn.calendarAction.id}
                  proposal={turn.calendarAction}
                  state={turn.calendarState}
                  confirm={trame.confirmCalendarAction}
                  onState={(calendarState) => setTurns((old) =>
                    old.map((item, i) => i === index ? { ...item, calendarState } : item))}
                />
              )}
            </div>
          ))}
          {pending && (
            <div className="space-y-2.5">
              <p className={QUESTION_STYLE}>{pending.question || FILE_QUESTION}</p>
              <AttachedFileNames names={pending.files.map((file) => file.name)} />
              {pending.context && <p className="text-right text-xs text-muted-foreground">{pending.context}</p>}
              {liveRun ? <DiscussionSteps run={liveRun} live /> : (
                <p role="status" className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Préparation de la réponse…
                </p>
              )}
            </div>
          )}
        </StickToBottom.Content>
      </StickToBottom>
      <form className={cn("shrink-0 space-y-2 border-t p-3", dragging && "border-dashed border-primary bg-primary/5")}
        onSubmit={(event) => { event.preventDefault(); void ask(); }}>
        {dragging && <p role="status" className="text-xs text-link">Dépose les fichiers pour les joindre.</p>}
        {attach && screen.unavailable && <p role="status" className="text-xs text-muted-foreground">{screen.unavailable}</p>}
        {!trame.connected && !trame.demoMode && <p role="status" className="text-xs text-muted-foreground">Moteur injoignable.</p>}
        {error && (
          <div className="space-y-1">
            <p role="alert" className="text-sm text-destructive">{error.message}</p>
            {error.previous && (draft.question || draft.files.length
              ? <Button type="button" variant="outline" size="xs" disabled={!available || Boolean(pending)}
                  onClick={() => void ask(error.previous)}>
                  Réessayer la question précédente
                </Button>
              : <Button type="button" variant="outline" size="xs"
                  onClick={() => { setComposer({ draft: error.previous ?? EMPTY_DRAFT }); input.current?.focus(); }}>
                  Remettre la question précédente dans la saisie
                </Button>)}
          </div>
        )}
        <PendingFiles files={draft.files} onRemove={(id) => {
          updateDraft((current) => ({ ...current, files: current.files.filter((file) => file.id !== id) }));
        }} />
        <div className="flex items-end gap-2">
          <input ref={picker} type="file" multiple hidden onChange={(event) => {
            pick(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
            input.current?.focus();
          }} />
          <IconAction type="button" label="Joindre un fichier" hint={`Joindre un fichier · ${limitsText(DEFAULT_LIMITS)}`}
            onClick={() => picker.current?.click()}>
            <Paperclip aria-hidden />
          </IconAction>
          <Textarea
            ref={input}
            className="max-h-32 min-h-10 resize-none"
            aria-label="Ta question à l’agent"
            placeholder="Écris à ton agent…"
            value={draft.question}
            onChange={(event) => setQuestion(event.target.value)}
            onPaste={(event) => {
              const files = pastedFiles(event.clipboardData, undefined, true);
              if (!files.length) return;
              if (!event.clipboardData.getData("text/plain").trim()) event.preventDefault();
              pick(files);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void ask();
            }}
            maxLength={2000}
          />
          {pending ? (
            <Button type="button" variant="outline" size="icon" aria-label="Arrêter la réponse" title="Arrêter la réponse"
              disabled={!liveRun || liveRun.status !== "running" || cancelling}
              onClick={async () => {
                if (!liveRun) return;
                setCancelling(true);
                const result = await trame.cancelReflection(liveRun.id);
                if (!result.ok) setCancelling(false);
              }}>
              <X className="size-4" aria-hidden />
            </Button>
          ) : (
            <Button type="submit" size="icon" aria-label="Envoyer la question" title="Envoyer la question"
              disabled={!available || (!draft.question.trim() && !draft.files.length)}>
              <Send className="size-4" aria-hidden />
            </Button>
          )}
        </div>
      </form>
    </aside>
  );
}

function AttachedFileNames({ names }: { names?: string[] }) {
  if (!names?.length) return null;
  return <p className="flex items-start justify-end gap-1 text-right text-xs text-muted-foreground wrap-anywhere">
    <Paperclip aria-hidden className="size-3.5 shrink-0" />
    <span>{names.join(", ")}</span>
  </p>;
}

const CALENDAR_LABELS = {
  create: ["Créer dans Outlook", "Rendez-vous créé dans Outlook."],
  update: ["Modifier dans Outlook", "Événement modifié dans Outlook."],
  delete: ["Supprimer dans Outlook", "Événement supprimé dans Outlook."],
} as const;

function calendarDate(iso: string, allDay: boolean) {
  return new Date(iso).toLocaleString("fr-FR", allDay
    ? { dateStyle: "full" }
    : { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
}

function CalendarEventDetails({ event }: { event: MailCalendarEvent }) {
  return (
    <div>
      <p className="font-medium">{event.subject || "(sans titre)"}</p>
      <p>{calendarDate(event.start, event.all_day)} {event.all_day ? "· Journée entière" : `→ ${calendarDate(event.end, false)}`}</p>
      {event.location && <p>{event.location}</p>}
    </div>
  );
}

function CalendarConfirmation({ proposal, state, confirm, onState }: {
  proposal: MailCalendarAction;
  state: Turn["calendarState"];
  confirm: Trame["confirmCalendarAction"];
  onState: (state: NonNullable<Turn["calendarState"]>) => void;
}) {
  const [button, success] = CALENDAR_LABELS[proposal.action];
  const saving = state?.status === "saving";
  const apply = async () => {
    onState({ status: "saving" });
    const result = await confirm(proposal.id);
    if (result.ok) {
      const event = proposal.proposed ?? proposal.previous;
      onState({ status: "done", message: event
        ? `${success} « ${event.subject} » · ${calendarDate(event.start, event.all_day)}` : success });
    } else {
      onState({ status: "failed", message: result.status ? result.error
        : `${result.error} Vérifie l’agenda Outlook avant de réessayer.` });
    }
  };

  if (state?.status === "dismissed") return <p className="px-1 text-xs text-muted-foreground">Proposition ignorée.</p>;
  return (
    <section aria-label="Action d’agenda proposée" className="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs">
      {proposal.previous && (
        <div>
          {proposal.proposed && <p className="text-muted-foreground">Avant</p>}
          <CalendarEventDetails event={proposal.previous} />
        </div>
      )}
      {proposal.proposed && (
        <div>
          {proposal.previous && <p className="text-muted-foreground">Après</p>}
          <CalendarEventDetails event={proposal.proposed} />
        </div>
      )}
      {proposal.default_duration && <p className="text-muted-foreground">Durée proposée de 30 min.</p>}
      {proposal.meeting && <p className="text-muted-foreground">Outlook peut notifier les participants.</p>}
      {state?.status === "done" && <p role="status" className="font-medium">{success}</p>}
      {state?.status === "failed" && <p role="alert" className="text-destructive">{state.message}</p>}
      {(!state || saving) && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={proposal.action === "delete" ? "destructive" : "default"}
            disabled={saving} onClick={() => void apply()}>
            {saving ? <><Loader2 className="size-4 animate-spin" aria-hidden /> Application…</> : button}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => onState({ status: "dismissed" })}>
            Ignorer
          </Button>
        </div>
      )}
    </section>
  );
}

function DiscussionSteps({ run, live = false }: { run: ReflectionRun; live?: boolean }) {
  const inProgress = live && run.status === "running";
  const model = [run.provider, run.model].filter(Boolean).join(" · ");

  return (
    <details open={live} className="group rounded-lg border bg-muted/30 px-3 py-2">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" aria-hidden />
        <span className="flex-1">{inProgress ? "Réflexion en cours…" : "Réflexion et étapes"}</span>
        {inProgress && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      </summary>
      {model && <p className="mt-2 text-xs text-muted-foreground">{model}</p>}
      <ol aria-label="Étapes" className="mt-2 flex flex-col gap-2 border-l pl-2 wrap-anywhere">
        {run.steps.map((step, index) => (
          <li key={index}>
            <StepLine step={step} live={inProgress && index === run.steps.length - 1} />
          </li>
        ))}
      </ol>
    </details>
  );
}
