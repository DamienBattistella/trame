import { useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import type { Trame } from "@/api";
import type { MailMessage } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/lib/markdown";
import { fullDate, who } from "@/lib/mail";

type Turn = { question: string; answer: string; attachmentNote?: string };
type Exchange = { turns: Turn[]; question: string; pending: string; error: string };
const EMPTY: Exchange = { turns: [], question: "", pending: "", error: "" };

export function MailDiscussion({ trame, message, onClose, returnFocus }: {
  trame: Trame;
  message: MailMessage | null;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const [exchanges, setExchanges] = useState<Record<string, Exchange>>({});
  const scroll = useRef<HTMLDivElement>(null);
  const key = message ? JSON.stringify([trame.mailSource, message.conversationId, message.id]) : "";
  const exchange = exchanges[key] ?? EMPTY;
  const update = (patch: Partial<Exchange>) => setExchanges((old) => ({
    ...old,
    [key]: { ...(old[key] ?? EMPTY), ...patch },
  }));

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [key, exchange.turns, exchange.pending]);

  const ask = async () => {
    const question = exchange.question.trim();
    if (!message || !question || exchange.pending) return;
    update({ question: "", pending: question, error: "" });
    const history = exchange.turns.slice(-4).map((turn) => ({
      question: turn.question,
      answer: turn.answer.slice(0, 2000),
    }));
    const result = await trame.discussMail(message.conversationId, message.id, question, history);
    if (result.ok) {
      update({
        turns: [...exchange.turns, { question, answer: result.answer, attachmentNote: result.attachment_note }],
        pending: "",
      });
    } else {
      update({ question, pending: "", error: result.error });
    }
  };

  return (
    <Dialog open={Boolean(message)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex max-h-[85vh] flex-col sm:max-w-2xl"
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}
      >
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle>Discuter de ce mail</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {[message?.subject || "(sans objet)", message && who(message.from), message && fullDate(message.received)]
              .filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>
        <div ref={scroll} role="log" aria-label="Échange avec le modèle" className="min-h-0 space-y-4 overflow-auto text-sm">
          {!exchange.turns.length && !exchange.pending && (
            <p className="text-muted-foreground">
              Pose une question sur ce fil. Trame consulte les pièces jointes et cherche dans GitHub et Outlook selon tes réglages.
            </p>
          )}
          {exchange.turns.map((turn, index) => (
            <div key={index} className="space-y-3">
              <p className="ml-auto w-fit max-w-[85%] rounded-xl bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">{turn.question}</p>
              <Markdown text={turn.answer} className="px-1 wrap-anywhere" />
              {turn.attachmentNote && <p className="px-1 text-xs text-muted-foreground">{turn.attachmentNote}</p>}
            </div>
          ))}
          {exchange.pending && (
            <>
              <p className="ml-auto w-fit max-w-[85%] rounded-xl bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">{exchange.pending}</p>
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Recherche et préparation de la réponse…
              </p>
            </>
          )}
        </div>
        {exchange.error && <p role="alert" className="text-sm text-destructive">{exchange.error}</p>}
        <form className="flex shrink-0 flex-col items-end gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
          <Textarea
            className="max-h-32 resize-none"
            aria-label="Ta question"
            placeholder="Ta question sur ce mail…"
            value={exchange.question}
            onChange={(event) => update({ question: event.target.value })}
            disabled={Boolean(exchange.pending)}
            maxLength={2000}
          />
          <Button type="submit" disabled={Boolean(exchange.pending) || !exchange.question.trim()}>
            <Send className="size-4" aria-hidden /> Poser la question
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
