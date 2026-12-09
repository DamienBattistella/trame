import { useState } from "react";
import { AlertTriangle, CalendarClock, CalendarDays, CalendarX2, Check, ChevronDown, CircleHelp, ExternalLink, Loader2, MapPin, MessageSquarePlus, Repeat, Users, Video, X } from "lucide-react";
import type { MailMeeting, MailMessage, MailPerson, MeetingAnswer, MeetingResponse } from "@/types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openExternal } from "@/desktop";
import { cn } from "@/lib/utils";
import { agendaLayout, ANSWERS, answerable, conflictLine, meetingWhen, meetingWhenRelative, RESPONSE_LABEL } from "@/lib/mailMeeting";

/** Répondre : la réponse, prévenir ou non l'organisateur, et un mot facultatif. */
export type Answer = { answer: MeetingAnswer; send: boolean; comment: string };

const ANSWER_ICON: Record<MeetingAnswer, React.ReactNode> = {
  accept: <Check className="size-4 text-success" aria-hidden />,
  tentative: <CircleHelp className="size-4 text-warning" aria-hidden />,
  decline: <X className="size-4 text-destructive" aria-hidden />,
};
const RESPONSE_TONE: Record<MeetingResponse, string> = {
  none: "text-muted-foreground",
  organizer: "text-muted-foreground",
  accepted: "text-success",
  tentative: "text-warning",
  declined: "text-destructive",
};
const RESPONSE_ICON: Partial<Record<MeetingResponse, React.ReactNode>> = {
  accepted: <Check className="size-3.5" aria-hidden />,
  tentative: <CircleHelp className="size-3.5" aria-hidden />,
  declined: <X className="size-3.5" aria-hidden />,
};
const hm = (d: Date) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const who = (p: MailPerson | null) => (p ? p.name || p.address : "");

/** Ma réponse déjà donnée, en pastille. */
export function ResponseChip({ response, className }: { response: MeetingResponse; className?: string }) {
  if (response === "none") return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", RESPONSE_TONE[response], className)}>
      {RESPONSE_ICON[response]} {RESPONSE_LABEL[response]}
    </span>
  );
}

/** Le bouton « RSVP » d'une ligne de la boîte : un menu Accepter, Provisoire, Refuser. */
export function RsvpMenu({ meeting, busy, onAnswer }: { meeting: MailMeeting; busy: boolean; onAnswer: (a: Answer) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1 px-2 text-xs" disabled={busy} aria-label="Répondre à l'invitation">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : "RSVP"}
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ANSWERS.map((a) => (
          <DropdownMenuItem key={a.answer} disabled={meeting.response === a.response} onSelect={() => onAnswer({ answer: a.answer, send: meeting.responseRequested, comment: "" })}>
            {ANSWER_ICON[a.answer]} {a.label}
          </DropdownMenuItem>
        ))}
        {meeting.responseRequested && (
          <>
            <DropdownMenuSeparator />
            {ANSWERS.map((a) => (
              <DropdownMenuItem key={`${a.answer}-quiet`} disabled={meeting.response === a.response} onSelect={() => onAnswer({ answer: a.answer, send: false, comment: "" })}
                className="text-xs text-muted-foreground">
                {a.label} sans prévenir l'organisateur
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Sous une ligne de la boîte : le créneau, les conflits ou ma réponse, et le bouton RSVP. Comme
 * dans Outlook, sans ouvrir le mail.
 */
export function MeetingStrip({ meeting, busy, now, onAnswer }: { meeting: MailMeeting; busy: boolean; now: Date; onAnswer: (a: Answer) => void }) {
  const when = meetingWhen(meeting, false, now);
  if (!when && meeting.kind !== "cancelled") return null;
  const past = meeting.end ? meeting.end.getTime() < now.getTime() : false;
  const cancelled = meeting.cancelled;
  return (
    <div className="flex items-center gap-1.5 rounded-md border bg-muted/40 py-1.5 pr-1.5 pl-2">
      {cancelled ? <CalendarX2 className="size-4 shrink-0 text-destructive" aria-hidden /> : <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className={cn("truncate text-xs", cancelled && "line-through")} title={meetingWhen(meeting, true)}>{when || "Réunion"}</span>
        <span className="truncate text-[0.7rem] text-muted-foreground">
          {cancelled ? <span className="text-destructive">Annulée</span>
            : past ? "Passée"
            : meeting.response !== "none" && meeting.response !== "organizer" ? <ResponseChip response={meeting.response} className="text-[0.7rem]" />
            : meeting.conflicts ? <span className="text-warning">{conflictLine(meeting.conflicts)}</span>
            : conflictLine(meeting.conflicts) || (meeting.response === "organizer" ? RESPONSE_LABEL.organizer : "")}
        </span>
      </span>
      {answerable(meeting) && !past && (
        <span onClick={(e) => e.stopPropagation()}>
          <RsvpMenu meeting={meeting} busy={busy} onAnswer={onAnswer} />
        </span>
      )}
    </div>
  );
}

/** L'agenda de mon jour autour de l'invitation : les heures, l'invitation en avant, le reste en gris. */
function DayAgenda({ meeting }: { meeting: MailMeeting }) {
  if (!meeting.start || !meeting.end || !meeting.agenda?.length || meeting.allDay) return null;
  const { hours, blocks } = agendaLayout(meeting.agenda, { start: meeting.start, end: meeting.end });
  const ROW = 2.5; // rem par heure
  return (
    <div className="max-h-52 overflow-y-auto rounded-md border bg-background/60" role="img"
      aria-label={`Mon agenda ce jour-là : ${blocks.map((b) => `${b.item.subject || "Occupé"} de ${hm(b.item.start)} à ${hm(b.item.end)}`).join(", ")}`}>
      <div className="relative flex" style={{ height: `${hours.length * ROW}rem` }}>
        <div className="w-10 shrink-0 border-r">
          {hours.map((h) => (
            <div key={h} className="pr-1.5 text-right text-[0.7rem] text-muted-foreground tabular-nums" style={{ height: `${ROW}rem` }}>
              {h}
            </div>
          ))}
        </div>
        <div className="relative flex-1">
          {hours.map((h, i) => (
            <div key={h} className="absolute inset-x-0 border-t border-border/60" style={{ top: `${i * ROW}rem` }}>
              <div className="border-t border-dashed border-border/40" style={{ marginTop: `${ROW / 2}rem` }} />
            </div>
          ))}
          {blocks.map((b, i) => {
            const self = b.item.self;
            const unsure = self && (meeting.response === "none" || meeting.response === "tentative");
            return (
              <div key={i}
                className={cn("absolute overflow-hidden rounded-sm border-l-4 px-1.5 py-0.5 text-[0.7rem] leading-tight",
                  self ? "z-10 border-primary bg-primary/15 ring-1 ring-primary/60" : "border-muted-foreground/40 bg-muted text-muted-foreground",
                  b.item.showAs === "free" && "opacity-60")}
                style={{
                  top: `calc(${b.top}% + 1px)`, height: `calc(${b.height}% - 2px)`,
                  left: `calc(${(b.lane / b.lanes) * 100}% + 2px)`, width: `calc(${100 / b.lanes}% - 4px)`,
                  ...(unsure ? { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in oklab, var(--primary) 18%, transparent) 6px 9px)" } : {}),
                }}>
                <span className={cn("block truncate", self && "font-semibold text-foreground")}>{b.item.subject || "Occupé"}</span>
                <span className="block truncate opacity-80">{hm(b.item.start)} – {hm(b.item.end)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * La carte d'une invitation en tête du mail, comme Outlook : quand, mon agenda ce jour-là, où,
 * qui invite, les conflits, rejoindre, et la réponse (accepter, provisoire, refuser ; prévenir
 * l'organisateur ou non ; un mot facultatif).
 */
export function MeetingCard({ message, meeting, busy, now, onAnswer }: { message: MailMessage; meeting: MailMeeting; busy: MeetingAnswer | null; now: Date; onAnswer: (a: Answer) => void }) {
  const [changing, setChanging] = useState(false);
  const [send, setSend] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const when = meetingWhen(meeting, true);
  const past = meeting.end ? meeting.end.getTime() < now.getTime() : false;
  const cancelled = meeting.cancelled;
  const invited = message.to.length + message.cc.length;
  const clashes = (meeting.agenda ?? []).filter((e) => !e.self && !e.cancelled && e.showAs !== "free" && meeting.start && meeting.end
    && e.start < meeting.end && e.end > meeting.start);
  const open = answerable(meeting) && (meeting.response === "none" || changing);
  const answer = (a: MeetingAnswer) => {
    const notify = send && meeting.responseRequested;
    onAnswer({ answer: a, send: notify, comment: notify ? (note ?? "").trim() : "" });
    setChanging(false);
  };
  const organizer = meeting.organizer ?? message.from;
  return (
    <section aria-label="Invitation à une réunion" className={cn("flex flex-col gap-3 rounded-lg border p-3", cancelled ? "border-destructive/40 bg-destructive/5" : "bg-muted/30")}>
      {cancelled && (
        <p className="flex items-center gap-2 text-sm font-medium text-destructive">
          <CalendarX2 className="size-4 shrink-0" aria-hidden /> Réunion annulée{organizer ? ` par ${who(organizer)}` : ""}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn("text-sm font-medium", cancelled && "line-through")}>{when || "Horaire à voir dans Outlook"}</span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {meeting.start && <span>{meetingWhenRelative(meeting.start, now)}</span>}
            {meeting.recurring && <span className="inline-flex items-center gap-1"><Repeat className="size-3" aria-hidden /> Périodique</span>}
            {past && !cancelled && <span>· Passée</span>}
          </span>
        </div>
        {!open && meeting.response !== "none" && (
          <span className="flex items-center gap-2">
            <ResponseChip response={meeting.response} className="text-sm" />
            {answerable(meeting) && !past && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setChanging(true)} disabled={busy !== null}>Changer</Button>
            )}
          </span>
        )}
        {open && (
          <span role="group" aria-label="Répondre à l'invitation" className="flex flex-wrap gap-1.5">
            {ANSWERS.map((a) => (
              <Button key={a.answer} variant={a.answer === "accept" ? "default" : "outline"} size="sm" className="h-8" disabled={busy !== null || meeting.response === a.response}
                onClick={() => answer(a.answer)}>
                {busy === a.answer ? <Loader2 className="size-4 animate-spin" /> : a.answer === "accept" ? <Check className="size-4" aria-hidden /> : ANSWER_ICON[a.answer]}
                {a.label}
              </Button>
            ))}
            {changing && <Button variant="ghost" size="sm" className="h-8" onClick={() => setChanging(false)}>Annuler</Button>}
          </span>
        )}
      </div>

      {open && !meeting.responseRequested && (
        <p className="pl-7 text-xs text-muted-foreground">L’organisateur ne demande pas de réponse.</p>
      )}
      {open && meeting.responseRequested && (
        <div className="flex flex-col gap-2 pl-7">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <label className="flex items-center gap-2">
              <Switch checked={send} onCheckedChange={setSend} aria-label="Prévenir l'organisateur de ma réponse" />
              Prévenir {who(organizer) || "l'organisateur"}
            </label>
            {send && note === null && (
              <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setNote("")}>
                <MessageSquarePlus className="size-3.5" aria-hidden /> Ajouter un mot
              </button>
            )}
          </div>
          {send && note !== null && (
            <Textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 2000))} rows={2} autoFocus
              placeholder="Un mot pour l'organisateur (facultatif)" aria-label="Un mot pour l'organisateur" className="min-h-0 text-sm" />
          )}
        </div>
      )}

      {!cancelled && <DayAgenda meeting={meeting} />}

      <div className="flex flex-col gap-1.5 text-sm">
        {meeting.location && (
          <span className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate">{meeting.location}</span>
          </span>
        )}
        <span className="flex items-center gap-2">
          <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate">
            {meeting.response === "organizer" ? "Tu organises" : <><span className="font-medium">{who(organizer)}</span> t'invite</>}
            {invited > 1 && <span className="text-muted-foreground"> · {invited} invités</span>}
          </span>
        </span>
        {!cancelled && !past && meeting.conflicts !== null && (
          <span className={cn("flex items-start gap-2", meeting.conflicts ? "text-warning" : "text-muted-foreground")}>
            {meeting.conflicts ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />}
            <span className="min-w-0">
              {conflictLine(meeting.conflicts)}
              {clashes.length > 0 && <span className="text-muted-foreground"> : {clashes.map((e) => `${e.subject || "Occupé"} (${hm(e.start)} – ${hm(e.end)})`).join(", ")}</span>}
            </span>
          </span>
        )}
      </div>

      {(meeting.joinUrl || meeting.eventWebLink) && (
        <div className="flex flex-wrap gap-2">
          {meeting.joinUrl && !cancelled && !past && (
            <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal" onClick={() => void openExternal(meeting.joinUrl)}>
              <Video className="size-4" aria-hidden /> <span>Rejoindre la réunion Teams</span>
            </Button>
          )}
          {meeting.eventWebLink && (
            <Button size="sm" variant="ghost" className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal" onClick={() => void openExternal(meeting.eventWebLink)}>
              <ExternalLink className="size-4" aria-hidden /> <span>{cancelled ? "Retirer du calendrier dans Outlook" : "Ouvrir dans le calendrier"}</span>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
