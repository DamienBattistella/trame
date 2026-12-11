import { useState } from "react";
import { Check, CircleHelp, Loader2, MessageSquarePlus, X } from "lucide-react";
import type { MeetingAnswer, MeetingResponse } from "@/types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ANSWERS } from "@/lib/mailMeeting";

/** Répondre : la réponse, prévenir ou non l'organisateur, et un mot facultatif. */
export type Answer = { answer: MeetingAnswer; send: boolean; comment: string };

/** Les icônes des trois réponses, les mêmes partout (boutons, menus, lignes). */
export const ANSWER_ICON: Record<MeetingAnswer, React.ReactNode> = {
  accept: <Check className="size-4 text-success" aria-hidden />,
  tentative: <CircleHelp className="size-4 text-warning" aria-hidden />,
  decline: <X className="size-4 text-destructive" aria-hidden />,
};

/**
 * Répondre à une invitation, le même bloc dans Mails et dans le Calendrier (docs/design-system.md §4) :
 * Accepter, Provisoire, Refuser (la réponse déjà donnée est enfoncée), prévenir ou non l'organisateur,
 * et un mot facultatif. Pas d'optimisme : le bouton choisi tourne jusqu'à la preuve.
 */
export function Rsvp({ current, requested, organizer, busy, onAnswer }: {
  /** La réponse déjà donnée ; « none » si aucune. */
  current: MeetingResponse;
  /** L'organisateur demande-t-il une réponse ? Sinon, ni interrupteur ni mot. */
  requested: boolean;
  organizer: string;
  /** La réponse en cours d'envoi ; « other » quand une autre invitation attend Outlook. */
  busy: MeetingAnswer | "other" | null;
  onAnswer: (a: Answer) => void;
}) {
  const [send, setSend] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const notify = requested && send;
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Répondre à l'invitation">
      <div className="flex flex-wrap items-center gap-1.5">
        {ANSWERS.map((a) => {
          const chosen = current === a.response;
          return (
            <Button key={a.answer} size="sm" className="h-8 rounded-full"
              variant={chosen ? "secondary" : a.answer === "accept" && current === "none" ? "default" : "outline"}
              disabled={busy !== null || chosen} aria-pressed={chosen}
              onClick={() => onAnswer({ answer: a.answer, send: notify, comment: notify ? (note ?? "").trim() : "" })}>
              {busy === a.answer ? <Loader2 className="size-4 animate-spin" /> : a.answer === "accept" && current === "none" ? <Check className="size-4" aria-hidden /> : ANSWER_ICON[a.answer]}
              {a.label}
            </Button>
          );
        })}
      </div>
      {requested ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <label className="flex items-center gap-2">
            <Switch size="sm" checked={send} onCheckedChange={setSend} disabled={busy !== null} aria-label="Prévenir l'organisateur de ma réponse" />
            Prévenir {organizer || "l'organisateur"}
          </label>
          {send && note === null && (
            <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setNote("")} disabled={busy !== null}>
              <MessageSquarePlus className="size-3.5" aria-hidden /> Ajouter un mot
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">L’organisateur ne demande pas de réponse.</p>
      )}
      {notify && note !== null && (
        <Textarea value={note} onChange={(ev) => setNote(ev.target.value.slice(0, 2000))} rows={2} autoFocus disabled={busy !== null}
          placeholder="Un mot pour l'organisateur (facultatif)" aria-label="Un mot pour l'organisateur" className="min-h-0 text-sm" />
      )}
    </div>
  );
}
