import type { KeyboardEvent } from "react";
import { Loader2, PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export const replyProposalTextarea = "field-sizing-content read-only:opacity-60 max-h-48 min-h-14 resize-none rounded-2xl border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent";
/** La même zone, agrandie : presque toute la hauteur de la fenêtre, pour un long texte. */
export const expandedProposalTextarea = "h-[max(10rem,calc(100dvh-22rem))] max-h-none";
export const replyComposerSurface = "rounded-2xl border border-input bg-transparent shadow-xs transition-[color,box-shadow,border-color] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30";

export function isReplyProposalShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  return event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey &&
    !event.metaKey && !event.nativeEvent.isComposing;
}

export function ReplyProposal({ id, text, expanded, onAccept }: { id: string; text: string; expanded?: boolean; onAccept: () => void }) {
  return (
    <div
      id={id}
      data-testid="ghost-proposal"
      className={cn("pointer-events-none z-10 max-h-48 overflow-hidden px-3 py-2 text-base break-words whitespace-pre-wrap text-muted-foreground md:text-sm", expanded && expandedProposalTextarea)}
    >
      <span className="sr-only">Réponse proposée, Tab pour l'utiliser. </span>
      {text}
      <button
        type="button"
        tabIndex={-1}
        title="Utiliser la réponse proposée (Tab)"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAccept}
        className="pointer-events-auto ml-1.5 inline-flex -translate-y-px cursor-pointer items-center gap-1 rounded border bg-background/80 px-1.5 align-middle font-sans text-2xs leading-4 text-muted-foreground hover:border-primary/40 hover:text-foreground"
      >
        <span aria-hidden>⇥</span> Tab
      </button>
    </div>
  );
}

export function ProposeReplyButton({ busy, disabled, another, targeted, onClick }: {
  busy: boolean;
  disabled: boolean;
  another: boolean;
  targeted?: boolean;
  onClick: () => void;
}) {
  const label = targeted ? "Proposer une réponse à ce message" : another ? "Autre proposition" : "Proposer une réponse";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="sm" className="rounded-full" aria-label={label} aria-busy={busy}
          disabled={disabled} onClick={onClick}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />}
          {another && !targeted ? "Autre proposition" : "Proposer"}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{targeted ? label : another ? "Proposer une autre réponse" : "Proposer une réponse dans ta voix"}</TooltipContent>
    </Tooltip>
  );
}
