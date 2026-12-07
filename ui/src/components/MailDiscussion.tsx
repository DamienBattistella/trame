import { useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2, MessageCircle, Send, X } from "lucide-react";
import { StickToBottom } from "use-stick-to-bottom";
import type { Trame } from "@/api";
import type { MailCalendarAction, MailCalendarEvent, MailMessage, ReflectionRun } from "@/types";
import { StepLine } from "@/components/ReflectionPanel";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/lib/markdown";
import { fullDate, who } from "@/lib/mail";

type Turn = {
  question: string;
  answer: string;
  attachmentNote?: string;
  run?: ReflectionRun;
  calendarAction?: MailCalendarAction;
  calendarState?: { status: "saving" | "done" | "dismissed" | "failed"; message?: string };
};
type Exchange = {
  turns: Turn[];
  question: string;
  pending: { id: string; question: string } | null;
  error: string;
  suggestions?: string[] | null;
};
const EMPTY: Exchange = { turns: [], question: "", pending: null, error: "" };
const QUESTION_STYLE = "ml-auto w-fit max-w-[85%] rounded-2xl bg-secondary px-3 py-2 wrap-anywhere whitespace-pre-wrap";

export const MAIL_DISCUSSION_ID = "mail-discussion";

export function MailDiscussion({ trame, message, onClose }: {
  trame: Trame;
  message: MailMessage | null;
  onClose: () => void;
}) {
  const [exchanges, setExchanges] = useState<Record<string, Exchange>>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const key = message ? JSON.stringify([trame.mailSource, message.conversationId, message.id]) : "";
  const exchange = exchanges[key] ?? EMPTY;
  const pending = exchange.pending;
  const isStarting = trame.connected && Boolean(key) && !exchange.turns.length;
  const suggestions = exchange.suggestions;
  const conversationId = message?.conversationId;
  const messageId = message?.id;
  const { mailDiscussionSuggestions } = trame;
  const liveRun = pending && trame.reflections.find((run) =>
    run.action === "mail_discussion" && run.requestId === pending.id);

  useEffect(() => {
    if (key) input.current?.focus();
  }, [key]);

  useEffect(() => {
    if (!isStarting || suggestions !== undefined || !conversationId || !messageId) return;
    let active = true;
    void mailDiscussionSuggestions(conversationId, messageId).then((result) => {
      if (!active) return;
      setExchanges((old) => ({
        ...old,
        [key]: { ...(old[key] ?? EMPTY), suggestions: result.ok ? result.questions : null },
      }));
    });
    return () => { active = false; };
  }, [conversationId, isStarting, key, mailDiscussionSuggestions, messageId, suggestions]);

  if (!message) return null;

  const update = (patch: Partial<Exchange>) => setExchanges((old) => ({
    ...old,
    [key]: { ...(old[key] ?? EMPTY), ...patch },
  }));

  const ask = async () => {
    const question = exchange.question.trim();
    if (!question || pending) return;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    update({ question: "", pending: { id, question }, error: "" });
    input.current?.focus();
    const history = exchange.turns.slice(-4).map((turn) => ({
      question: turn.question,
      answer: [turn.answer, turn.calendarState?.status === "done" && turn.calendarState.message]
        .filter(Boolean).join("\n").slice(0, 2000),
    }));
    const result = await trame.discussMail(message.conversationId, message.id, question, history, id);
    if (result.ok) {
      setExchanges((old) => ({
        ...old,
        [key]: {
          ...old[key],
          turns: [...old[key].turns, { question, answer: result.answer, attachmentNote: result.attachment_note,
            run: result.run, calendarAction: result.calendar_action }],
          pending: null,
        },
      }));
    } else {
      update({ question, pending: null, error: result.error });
    }
  };

  return (
    <aside
      id={MAIL_DISCUSSION_ID}
      aria-labelledby="mail-discussion-title"
      className="flex min-h-0 w-full shrink-0 flex-col bg-sidebar md:w-[clamp(20rem,32vw,30rem)] md:border-l"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
          <MessageCircle className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="mail-discussion-title" className="text-sm font-semibold">Discuter de ce mail</h2>
          <p className="mt-0.5 line-clamp-2 text-sm wrap-anywhere" title={message.subject}>{message.subject || "(sans objet)"}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{who(message.from)} · {fullDate(message.received)}</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Fermer la discussion" onClick={onClose}>
          <X className="size-4" aria-hidden />
        </Button>
      </header>
      <StickToBottom key={key} className="relative min-h-0 flex-1 overflow-hidden" initial="instant" resize="instant">
        <StickToBottom.Content role="log" aria-label="Discussion avec le modèle" className="space-y-5 px-4 py-4 text-sm">
          {!exchange.turns.length && !pending && (
            <p className="text-muted-foreground">
              Pose une question sur ce fil. Trame consulte les pièces jointes et cherche dans GitHub et Outlook selon tes réglages.
              {trame.mailSource === "outlook" && " Tu peux aussi lui demander de créer, modifier ou supprimer un événement dans ton agenda."}
            </p>
          )}
          {exchange.turns.map((turn, index) => (
            <div key={index} className="space-y-2.5">
              <p className={QUESTION_STYLE}>{turn.question}</p>
              {turn.run && <DiscussionSteps run={turn.run} />}
              <Markdown text={turn.answer} className="px-1 wrap-anywhere" />
              {turn.attachmentNote && <p className="px-1 text-xs text-muted-foreground">{turn.attachmentNote}</p>}
              {turn.calendarAction && (
                <CalendarConfirmation
                  key={turn.calendarAction.id}
                  proposal={turn.calendarAction}
                  state={turn.calendarState}
                  confirm={trame.confirmCalendarAction}
                  onState={(calendarState) => setExchanges((old) => ({
                    ...old,
                    [key]: {
                      ...old[key],
                      turns: old[key].turns.map((item, i) => i === index ? { ...item, calendarState } : item),
                    },
                  }))}
                />
              )}
            </div>
          ))}
          {pending && (
            <div className="space-y-2.5">
              <p className={QUESTION_STYLE}>{pending.question}</p>
              {liveRun ? (
                <DiscussionSteps run={liveRun} live />
              ) : (
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Lecture du fil…
                </p>
              )}
            </div>
          )}
        </StickToBottom.Content>
      </StickToBottom>
      <form
        className="shrink-0 space-y-2 border-t p-3"
        onSubmit={(event) => { event.preventDefault(); void ask(); }}
      >
        {exchange.error && <p role="alert" className="text-sm text-destructive">{exchange.error}</p>}
        {isStarting && !pending && (
          <div className="max-h-[30dvh] space-y-1.5 overflow-y-auto">
            {suggestions === undefined && (
              <p role="status" className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> Préparation de questions…
              </p>
            )}
            {suggestions === null && (
              <Button type="button" variant="ghost" size="sm" onClick={() => {
                update({ suggestions: undefined });
                input.current?.focus();
              }}>
                Relancer les suggestions
              </Button>
            )}
            {suggestions?.map((question) => (
              <Button
                key={question}
                type="button"
                variant="outline"
                className="h-auto w-full justify-start px-3 py-2 text-left text-xs wrap-anywhere whitespace-normal"
                onClick={() => {
                  update({ question, error: "" });
                  input.current?.focus();
                }}
              >
                {question}
              </Button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            ref={input}
            className="max-h-32 min-h-10 resize-none"
            aria-label="Ta question"
            placeholder="Ta question sur ce mail…"
            value={exchange.question}
            onChange={(event) => update({ question: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void ask();
            }}
            readOnly={Boolean(pending)}
            maxLength={2000}
          />
          <Button type="submit" size="icon" aria-label="Envoyer la question" title="Envoyer la question" disabled={Boolean(pending) || !exchange.question.trim()}>
            <Send className="size-4" aria-hidden />
          </Button>
        </div>
      </form>
    </aside>
  );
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
