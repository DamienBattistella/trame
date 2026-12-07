import { useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2, MessageCircle, Send, X } from "lucide-react";
import { StickToBottom } from "use-stick-to-bottom";
import type { Trame } from "@/api";
import type { MailMessage, ReflectionRun } from "@/types";
import { StepLine } from "@/components/ReflectionPanel";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/lib/markdown";
import { fullDate, who } from "@/lib/mail";

type Turn = { question: string; answer: string; attachmentNote?: string; run?: ReflectionRun };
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
      answer: turn.answer.slice(0, 2000),
    }));
    const result = await trame.discussMail(message.conversationId, message.id, question, history, id);
    if (result.ok) {
      update({
        turns: [...exchange.turns, { question, answer: result.answer, attachmentNote: result.attachment_note, run: result.run }],
        pending: null,
      });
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
            <p className="text-muted-foreground">Pose une question sur ce fil. Trame consulte les pièces jointes et cherche dans GitHub et Outlook selon tes réglages.</p>
          )}
          {exchange.turns.map((turn, index) => (
            <div key={index} className="space-y-2.5">
              <p className={QUESTION_STYLE}>{turn.question}</p>
              {turn.run && <DiscussionSteps run={turn.run} />}
              <Markdown text={turn.answer} className="px-1 wrap-anywhere" />
              {turn.attachmentNote && <p className="px-1 text-xs text-muted-foreground">{turn.attachmentNote}</p>}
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
