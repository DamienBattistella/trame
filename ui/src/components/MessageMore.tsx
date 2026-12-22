import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Bookmark, BookmarkX, CalendarClock, Forward, Languages, Loader2, MoreHorizontal, Pin, PinOff } from "lucide-react";
import { toast } from "sonner";
import type { PinnedMessage, Trame } from "@/api";
import type { MessageRef, ThreadMessage, WatchEntity } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DoneCheck } from "@/components/ui/done-check";
import { IconAction } from "@/components/IconAction";
import { cn } from "@/lib/utils";
import {
  FORWARD_COMMENT_MAX, MESSAGE_ACTION_FAILED as FAILED, MESSAGE_ACTION_LABELS as LABELS, NO_MARKS, NO_MESSAGE_ACTIONS, SCHEDULE_MAX_MS,
  addScheduling, defaultScheduleTime, endCancel, endMark, forwardTargets, fromLocalInput, isMarkPending, isMarked, languageName, scheduleProblem,
  scheduledWhen, settleScheduling, startCancel, startMark, toLocalInput, withMarksRead, withScheduledRead,
  type Marks, type MessageActionsOffer, type ScheduledMessage, type Translation,
} from "@/lib/messageActions";

// Actions sur un message par les services de Teams (docs/teams-web-api.md § 22) : enregistrer,
// épingler, transférer, traduire (menu « Plus d'actions » du message) et programmer un envoi
// (zone de saisie). Une action que Teams n'offre pas sur ce compte n'a pas de bouton.

const refOf = (m: ThreadMessage): MessageRef => ({ id: m.id ?? null, sender: m.sender, text: m.text, at: m.at });
const excerpt = (t: string, n = 240) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);

// Messages programmés par conversation, hors du composant : un envoi programmé encore en route
// reste affiché (et se conclut) même si tu es allé voir une autre conversation entre-temps.
const scheduledByThread = new Map<string, ScheduledMessage[]>();
const scheduledListeners = new Set<() => void>();
const NONE: ScheduledMessage[] = [];
const scheduledOf = (threadId: string) => scheduledByThread.get(threadId) ?? NONE;
const updateScheduled = (threadId: string, change: (list: ScheduledMessage[]) => ScheduledMessage[]) => {
  const next = change(scheduledOf(threadId));
  if (next.length) scheduledByThread.set(threadId, next);
  else scheduledByThread.delete(threadId);
  scheduledListeners.forEach((l) => l());
};
const onScheduled = (l: () => void) => {
  scheduledListeners.add(l);
  return () => void scheduledListeners.delete(l);
};

// La liste des enregistrés vaut pour toutes les conversations : relue au plus une fois par
// minute en passant de l'une à l'autre, et aussitôt après un enregistrement fait d'ici.
const SAVED_TTL_MS = 60_000;
let savedRead: { at: number; list: ReturnType<Trame["savedMessages"]> } | null = null;
const readSaved = (trame: Trame) => {
  if (!savedRead || Date.now() - savedRead.at > SAVED_TTL_MS) savedRead = { at: Date.now(), list: trame.savedMessages() };
  return savedRead.list;
};

/** L'état des actions de message d'une conversation, et leurs gestes optimistes. */
export function useMessageActions(trame: Trame, threadId: string) {
  const [offer, setOffer] = useState<MessageActionsOffer>(NO_MESSAGE_ACTIONS);
  const [saved, setSaved] = useState<Marks>(NO_MARKS);
  const [pins, setPins] = useState<Marks>(NO_MARKS);
  // Épinglés lus dans Teams, et ceux épinglés d'ici que la relecture ne montre pas encore.
  const [pinnedRead, setPinnedRead] = useState<PinnedMessage[]>([]);
  const [pinnedHere, setPinnedHere] = useState<PinnedMessage[]>([]);
  const [translations, setTranslations] = useState<ReadonlyMap<string, Translation>>(new Map());
  const scheduled = useSyncExternalStore(onScheduled, () => scheduledOf(threadId));
  const turn = useRef(0);
  const now = useRef(threadId);
  now.current = threadId;

  useEffect(() => {
    setOffer(NO_MESSAGE_ACTIONS);
    setSaved(NO_MARKS);
    setPins(NO_MARKS);
    setPinnedRead([]);
    setPinnedHere([]);
    setTranslations(new Map());
    let alive = true;
    void trame.threadPinned(threadId).then((r) => {
      if (!alive || !r.ok) return;
      setPinnedRead(r.pinned);
      setPins((m) => withMarksRead(m, r.pinned.map((p) => p.id)));
    });
    void trame.threadMessageActions(threadId).then((o) => {
      if (!alive) return;
      setOffer(o);
      if (o.save)
        void readSaved(trame).then((r) => {
          if (!r.ok) savedRead = null;
          if (alive && r.ok) setSaved((m) => withMarksRead(m, r.saved.filter((s) => s.threadId === threadId && s.messageId).map((s) => s.messageId!)));
        });
      if (o.schedule)
        void trame.threadScheduled(threadId).then((r) => {
          if (r.ok && r.supported) updateScheduled(threadId, (local) => withScheduledRead(local, r.scheduled));
        });
    });
    return () => {
      alive = false;
    };
  }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bascule optimiste : la marque change au clic (atténuée), devient sûre à la preuve, revient au refus.
  const toggle = (kind: "save" | "pin", m: ThreadMessage) => {
    const id = m.id;
    if (!id) return;
    const tid = threadId;
    const marks = kind === "save" ? saved : pins;
    const set = kind === "save" ? setSaved : setPins;
    const want = !isMarked(marks, id);
    const t = ++turn.current;
    set((s) => startMark(s, id, want, t));
    if (kind === "pin" && want) setPinnedHere((l) => [{ id, sender: m.sender, at: new Date().toISOString(), text: m.text.replace(/\s+/g, " ").trim().slice(0, 500), files: m.files?.length ?? 0 }, ...l.filter((p) => p.id !== id)]);
    const call = kind === "save" ? trame.saveMessage(tid, refOf(m), want) : trame.pinMessage(tid, refOf(m), want);
    void call.then((res) => {
      if (kind === "save") savedRead = null;
      if (now.current === tid) set((s) => endMark(s, id, t, res.ok));
      if (res.ok) return;
      toast.error(FAILED[kind === "save" ? (want ? "save" : "unsave") : want ? "pin" : "unpin"], { description: res.error });
      if (res.code === "unavailable" && now.current === tid) setOffer((o) => ({ ...o, [kind]: false }));
    });
  };

  // Lecture seule : « Traduction… » sous le message, puis le texte ; un second clic rend l'original.
  const translate = (m: ThreadMessage) => {
    const id = m.id;
    if (!id) return;
    const tid = threadId;
    const had = translations.get(id);
    const put = (v: Translation | null) =>
      setTranslations((all) => {
        const next = new Map(all);
        if (v) next.set(id, v);
        else next.delete(id);
        return next;
      });
    if (had?.state === "loading") return;
    if (had?.state === "done") return put({ ...had, shown: !had.shown });
    if (had?.state === "same") return put(null);
    put({ state: "loading" });
    void trame.translateMessage(tid, refOf(m)).then((res) => {
      if (now.current !== tid) return;
      if (res.ok) return put(res.same || !res.text ? { state: "same", language: res.language } : { state: "done", text: res.text, language: res.language, shown: true });
      put(null);
      toast.error(FAILED.translate, { description: res.error });
      if (res.code === "unavailable") setOffer((o) => ({ ...o, translate: false }));
    });
  };

  // Envoi programmé : le message apparaît tout de suite (« Programmation… »). Refusé : il
  // disparaît et `restore` rend le texte à la zone de saisie. Incertain : il reste, marqué.
  const schedule = (text: string, at: Date, restore: (threadId: string, text: string) => void) => {
    const tid = threadId;
    const tmp = `local-${Date.now()}-${++turn.current}`;
    updateScheduled(tid, (l) => addScheduling(l, tmp, text, at));
    void trame.scheduleMessage(tid, text, at).then((res) => {
      const uncertain = !res.ok && res.code === "uncertain";
      updateScheduled(tid, (l) => settleScheduling(l, tmp, res.ok ? { ok: true, id: res.scheduled?.id ?? null, at: res.scheduled?.at } : { ok: false, uncertain }));
      if (res.ok) return;
      toast.error(FAILED.schedule, { description: res.error });
      if (!uncertain) restore(tid, text);
      if (res.code === "unavailable" && now.current === tid) setOffer((o) => ({ ...o, schedule: false }));
    });
  };
  const cancelScheduled = (s: ScheduledMessage) => {
    const tid = threadId;
    // Parti sans preuve : seul ce repère local s'efface, rien n'est demandé à Teams.
    if (s.state === "uncertain") return updateScheduled(tid, (l) => l.filter((x) => x.id !== s.id));
    if (s.state) return;
    updateScheduled(tid, (l) => startCancel(l, s.id));
    void trame.cancelScheduled(tid, s.id).then((res) => {
      updateScheduled(tid, (l) => endCancel(l, s.id, res.ok));
      if (!res.ok) toast.error(FAILED.unschedule, { description: res.error });
    });
  };

  const pinned = useMemo(() => {
    const read = pinnedRead.filter((p) => isMarked(pins, p.id));
    const here = pinnedHere.filter((p) => isMarked(pins, p.id) && !read.some((r) => r.id === p.id));
    return [...here, ...read];
  }, [pinnedRead, pinnedHere, pins]);

  return { offer, saved, pins, pinned, translations, scheduled, toggle, translate, schedule, cancelScheduled };
}

export type MessageActionsState = ReturnType<typeof useMessageActions>;

/** Le menu « Plus d'actions » d'un message, dans sa barre de gestes : enregistrer, épingler,
 *  transférer, traduire. Sans rien à offrir : pas de bouton. */
export function MessageMoreMenu({ message, actions, onForward }: { message: ThreadMessage; actions: MessageActionsState; onForward: () => void }) {
  const { offer } = actions;
  const id = message.id;
  if (!id || !(offer.save || offer.pin || offer.forward || offer.translate)) return null;
  const isSaved = isMarked(actions.saved, id);
  const isPinned = isMarked(actions.pins, id);
  const translation = actions.translations.get(id);
  const showsTranslation = translation?.state === "same" || (translation?.state === "done" && translation.shown);
  const canTranslate = offer.translate && Boolean(message.text.trim());
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={LABELS.more}
              data-testid="message-more"
              className="grid size-7 place-items-center rounded-full border-l text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-muted data-[state=open]:text-foreground"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{LABELS.more}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-56">
        {offer.save && (
          <DropdownMenuItem onSelect={() => actions.toggle("save", message)}>
            {isSaved ? <BookmarkX /> : <Bookmark />}
            {isSaved ? LABELS.unsave : LABELS.save}
          </DropdownMenuItem>
        )}
        {offer.pin && (
          <DropdownMenuItem onSelect={() => actions.toggle("pin", message)}>
            {isPinned ? <PinOff /> : <Pin />}
            {isPinned ? LABELS.unpin : LABELS.pin}
          </DropdownMenuItem>
        )}
        {offer.forward && (
          <DropdownMenuItem onSelect={onForward}>
            <Forward />
            {LABELS.forward}
          </DropdownMenuItem>
        )}
        {canTranslate && (
          <DropdownMenuItem disabled={translation?.state === "loading"} onSelect={() => actions.translate(message)}>
            <Languages />
            {showsTranslation ? LABELS.original : LABELS.translate}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Ce qu'un message porte : enregistré, épinglé. Atténué tant que Teams n'a pas confirmé. */
export function MessageMarks({ message, actions, className }: { message: ThreadMessage; actions: MessageActionsState; className?: string }) {
  const id = message.id;
  if (!id) return null;
  const isSaved = isMarked(actions.saved, id);
  const isPinned = isMarked(actions.pins, id);
  if (!isSaved && !isPinned) return null;
  const mark = (pending: boolean, label: string, icon: React.ReactNode) => (
    <span data-pending={pending || undefined} className={cn("flex items-center gap-1 transition-opacity", pending && "opacity-60")}>
      {icon}
      {pending ? `${label}…` : label}
    </span>
  );
  return (
    <span className={cn("flex items-center gap-2 text-xs text-muted-foreground", className)}>
      {isSaved && mark(isMarkPending(actions.saved, id), isMarkPending(actions.saved, id) ? "Enregistrement" : "Enregistré", <Bookmark className="size-3" aria-hidden />)}
      {isPinned && mark(isMarkPending(actions.pins, id), isMarkPending(actions.pins, id) ? "Épinglage" : "Épinglé", <Pin className="size-3 -rotate-45" aria-hidden />)}
    </span>
  );
}

/** La traduction d'un message par Teams, sous son texte. */
export function MessageTranslation({ message, actions }: { message: ThreadMessage; actions: MessageActionsState }) {
  const t = message.id ? actions.translations.get(message.id) : undefined;
  if (!t || (t.state === "done" && !t.shown)) return null;
  if (t.state === "loading")
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden /> Traduction…
      </span>
    );
  if (t.state === "same")
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Languages className="size-3" aria-hidden /> Déjà en {languageName(t.language)} : rien à traduire
      </span>
    );
  return (
    <div data-testid="message-translation" className="flex flex-col gap-0.5 border-l-2 border-link/40 pl-2 text-left">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Languages className="size-3" aria-hidden /> Traduit par Teams en {languageName(t.language)}
      </span>
      <span className="whitespace-pre-wrap">{t.text}</span>
    </div>
  );
}

/** Transférer un message vers une conversation de Trame. Pas d'optimisme ici : le message part
 *  vers une AUTRE conversation, hors de l'écran ; le bouton attend la preuve de Teams. */
export function ForwardDialog({
  trame, source, message, conversations, onClose,
}: {
  trame: Trame;
  source: WatchEntity;
  message: ThreadMessage | null;
  conversations: readonly WatchEntity[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [to, setTo] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (!message) return;
    setQuery("");
    setTo(null);
    setComment("");
    setBusy(false);
    setDone(null);
  }, [message]);
  const targets = useMemo(() => forwardTargets(conversations, query), [conversations, query]);
  const chosen = conversations.find((c) => c.threadId === to) ?? null;
  const submit = async () => {
    if (!message || !chosen || busy || done) return;
    setBusy(true);
    const res = await trame.forwardMessages(source.threadId, [refOf(message)], chosen.threadId, comment.trim());
    setBusy(false);
    // Refusé : le dialogue reste ouvert, la destination et le mot saisis sont gardés.
    if (!res.ok) return void toast.error(FAILED.forward, { description: res.error });
    setDone(chosen.displayName);
    setTimeout(onClose, 1100);
  };
  return (
    <Dialog open={message !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Transférer ce message</DialogTitle>
          <DialogDescription>Il part dans la conversation choisie, en ton nom, avec le nom de son auteur.</DialogDescription>
        </DialogHeader>
        {message && (
          <blockquote className="rounded-xl border-l-2 border-primary/40 bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
            <span className="block text-xs font-medium text-muted-foreground">{message.sender}</span>
            {excerpt(message.text) || "Pièce jointe"}
          </blockquote>
        )}
        <div className="flex flex-col gap-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher une conversation" aria-label="Rechercher une conversation" className="rounded-full" autoFocus />
          <div role="radiogroup" aria-label="Conversation de destination" className="flex max-h-48 flex-col gap-0.5 overflow-y-auto rounded-xl border p-1">
            {targets.length === 0 && <p className="px-2 py-3 text-center text-xs text-muted-foreground">Aucune conversation de ce nom.</p>}
            {targets.map((c) => (
              <button
                key={c.threadId}
                type="button"
                role="radio"
                aria-checked={to === c.threadId}
                disabled={busy || Boolean(done)}
                onClick={() => setTo(c.threadId)}
                className={cn("truncate rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring", to === c.threadId && "bg-primary/10 font-medium")}
              >
                {c.displayName}
              </button>
            ))}
          </div>
          <Textarea
            value={comment}
            maxLength={FORWARD_COMMENT_MAX}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Ajouter un mot (facultatif)"
            aria-label="Mot d'accompagnement"
            className="min-h-16"
            disabled={busy || Boolean(done)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={!chosen || busy || Boolean(done)} onClick={() => void submit()}>
            {done ? <DoneCheck label={`Transféré à ${done}`} /> : busy ? <Loader2 className="size-4 animate-spin" /> : <Forward className="size-4" />}
            {done ? "Transféré" : busy ? "Transfert…" : LABELS.forward}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** « Programmer l'envoi », dans la zone de saisie : une date et une heure, vérifiées ici. */
export function ScheduleButton({ disabled, blocked, onSchedule }: { disabled: boolean; blocked: string | null; onSchedule: (at: Date) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const at = fromLocalInput(value);
  const problem = scheduleProblem(at);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) setValue(toLocalInput(defaultScheduleTime()));
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <IconAction label={LABELS.schedule} hint={blocked ?? "Programmer l'envoi : Teams enverra ce message à l'heure choisie"} disabled={disabled || Boolean(blocked)} data-testid="schedule-send">
          <CalendarClock className="size-4" />
        </IconAction>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col gap-2">
        <label htmlFor="schedule-at" className="text-sm font-medium">
          Envoyer plus tard
        </label>
        <Input
          id="schedule-at"
          type="datetime-local"
          value={value}
          min={toLocalInput(new Date())}
          max={toLocalInput(new Date(Date.now() + SCHEDULE_MAX_MS))}
          onChange={(e) => setValue(e.target.value)}
        />
        <p className={cn("text-xs", problem ? "text-destructive" : "text-muted-foreground")}>{problem ?? `Teams l'enverra ${scheduledWhen(at!.toISOString())}.`}</p>
        <Button
          size="sm"
          className="self-end rounded-full"
          disabled={Boolean(problem)}
          onClick={() => {
            if (!at || problem) return;
            setOpen(false);
            onSchedule(at);
          }}
        >
          <CalendarClock className="size-4" />
          Programmer
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** Les messages programmés de la conversation, en fin de fil, à la place qu'ils prendront. */
export function ScheduledItems({ actions }: { actions: MessageActionsState }) {
  if (!actions.scheduled.length) return null;
  return (
    <>
      {actions.scheduled.map((s) => {
        const pending = s.state === "scheduling" || s.state === "cancelling";
        return (
          <div key={s.id} data-testid="scheduled-message" data-state={s.state ?? "scheduled"} className="flex flex-col items-end gap-1 pl-[20%]">
            <div className={cn("max-w-full rounded-2xl border border-dashed px-3.5 py-2 text-sm leading-5 whitespace-pre-wrap wrap-anywhere transition-opacity", pending && "opacity-60", s.state === "uncertain" && "border-warning")}>
              {s.text}
            </div>
            <span className="mr-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              {pending ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <CalendarClock className="size-3" aria-hidden />}
              {s.state === "scheduling" ? `Programmation… (${scheduledWhen(s.at)})`
                : s.state === "cancelling" ? "Annulation…"
                : s.state === "uncertain" ? "Programmation non confirmée : vérifie dans Teams avant de recommencer"
                : `Programmé pour ${scheduledWhen(s.at)}`}
              {!pending && (
                <>
                  <span aria-hidden>·</span>
                  <button type="button" className="font-medium text-link hover:underline" onClick={() => actions.cancelScheduled(s)}>
                    {s.state === "uncertain" ? "Retirer" : "Annuler l'envoi"}
                  </button>
                </>
              )}
            </span>
          </div>
        );
      })}
    </>
  );
}
