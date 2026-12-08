import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CalendarPlus, CalendarRange, CalendarSearch, ChevronDown, Clock, Info, PartyPopper, Loader2, Lock, Send, Sparkles, Tag, Users, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InitialsAvatar } from "@/components/kit";
import { cn } from "@/lib/utils";
import type { Result, Trame } from "@/api";
import type { CalendarAttendee, CalendarCategory, CalendarEvent, CalendarEventUpdate, MailPerson } from "@/types";
import {
  frenchHoliday,
  categoryColor,
  planRow,
  commonFreeSlots,
  hhmm,
  multiDaySlots,
  workingDays,
  isMailAddress,
  utcInstant,
  type PlanCell,
  type WorkingHours,
  type PersonSchedule,
} from "@/lib/calendar";
import { mailWatchState, subscribeMailWatch } from "@/lib/mailWatch";

/** Le créneau proposé à l'ouverture : un jour local et deux heures « HH:MM ». */
export interface NewEventSlot {
  date: string;
  start: string;
  end: string;
  /** Une réunion que j'organise, à modifier : le dialogue s'ouvre rempli (créneau déplacé compris). */
  event?: CalendarEvent;
}

/** Les participants d'une réunion, sans l'organisateur (moi). */
export const guestsOf = (e: CalendarEvent): CalendarAttendee[] => e.attendees.filter((a) => a.response !== "organizer");

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Les personnes des mails lus (expéditeurs, destinataires), sans moi : les suggestions de participants. */
function knownPeople(inbox: { from: MailPerson; to: MailPerson[]; cc: MailPerson[] }[] | null, me: MailPerson | null): MailPerson[] {
  const seen = new Map<string, MailPerson>();
  const mine = (me?.address || "").toLowerCase();
  for (const m of inbox ?? [])
    for (const p of [m.from, ...m.to, ...m.cc]) {
      const key = (p?.address || "").toLowerCase();
      if (!key || key === mine || seen.has(key) || !isMailAddress(key)) continue;
      seen.set(key, { name: p.name || p.address, address: p.address });
    }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

/**
 * « Nouvelle réunion » : titre, créneau, participants, réunion Teams, lieu, mot. Créée dans l'agenda
 * par Outlook web ; avec des participants, l'invitation part. Une création non confirmée n'est
 * jamais rejouée : le dialogue se ferme et dit de vérifier l'agenda.
 */
export function NewEvent({
  trame,
  slot,
  categoryResult,
  onReadCategories,
  onClose,
  onCreated,
}: {
  trame: Trame;
  /** null : fermé. */
  slot: NewEventSlot | null;
  categoryResult: Result<{ categories: CalendarCategory[] }> | null;
  onReadCategories: () => void;
  onClose: () => void;
  /** Créé, ou peut-être créé (incertain) : relire l'agenda. */
  onCreated: () => void;
}) {
  const [subject, setSubject] = useState("");
  const [date, setDate] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [online, setOnline] = useState(true);
  const [privateEvent, setPrivateEvent] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const [place, setPlace] = useState("");
  const [text, setText] = useState("");
  const [people, setPeople] = useState<MailPerson[]>([]);
  // En modification : les participants déjà invités, par nom (l'agenda ne montre pas leur adresse).
  const [kept, setKept] = useState<CalendarAttendee[]>([]);
  const editing = slot?.event ?? null;
  const [query, setQuery] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  const fieldId = (field: string) => `${formId}-${field}`;
  const mail = useSyncExternalStore(subscribeMailWatch, mailWatchState);

  useEffect(() => {
    if (!slot) return;
    setSubject(slot.event?.title ?? "");
    setDate(slot.date);
    setStart(slot.start);
    setEnd(slot.end);
    setOnline(true);
    setPrivateEvent(false);
    setCategories([]);
    setPlace(slot.event?.location ?? "");
    setText("");
    setPeople([]);
    setKept(slot.event ? guestsOf(slot.event) : []);
    setQuery("");
    setShowSuggestions(false);
    setActiveSuggestion(-1);
    setError(null);
  }, [slot]);

  // Les suggestions viennent de la boîte déjà lue ; lue ici une fois si personne ne l'a fait.
  const [fetched, setFetched] = useState<MailPerson[]>([]);
  useEffect(() => {
    if (!slot || mail.inbox) return;
    let live = true;
    void trame.mailInbox().then((res) => {
      if (live && res.ok) setFetched(knownPeople(res.messages, res.me));
    });
    return () => {
      live = false;
    };
  }, [slot, mail.inbox]); // eslint-disable-line react-hooks/exhaustive-deps
  const directory = useMemo(() => (mail.inbox ? knownPeople(mail.inbox, mail.me) : fetched), [mail.inbox, mail.me, fetched]);

  const q = fold(query.trim());
  const chosen = new Set(people.map((p) => p.address.toLowerCase()));
  const suggestions = q
    ? directory.filter((p) => !chosen.has(p.address.toLowerCase()) && (fold(p.name).includes(q) || fold(p.address).includes(q))).slice(0, 6)
    : [];
  const typed = query.trim();
  const typedAddress = isMailAddress(typed) && !chosen.has(typed.toLowerCase());
  const attendees = typedAddress ? [...people, { name: typed, address: typed }] : people;
  const options = typedAddress && !suggestions.some((person) => person.address.toLowerCase() === typed.toLowerCase())
    ? [...suggestions, { name: typed, address: typed }]
    : suggestions;
  const activeOption = options[activeSuggestion];
  const suggestionsOpen = showSuggestions && options.length > 0;
  const add = (p: MailPerson) => {
    if (chosen.has(p.address.toLowerCase())) return;
    setPeople((list) => [...list, p]);
    setQuery("");
    setShowSuggestions(false);
    setActiveSuggestion(-1);
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setShowSuggestions(true);
      const current = activeOption ? activeSuggestion : -1;
      const next = e.key === "ArrowDown" ? (current + 1) % options.length : current - 1;
      setActiveSuggestion(next < 0 ? options.length - 1 : next);
    } else if (e.key === "Enter" || e.key === "," || e.key === ";") {
      if (!typed) return;
      e.preventDefault();
      if (activeOption) add(activeOption);
      else if (typedAddress) add({ name: typed, address: typed });
      else if (suggestions[0]) add(suggestions[0]);
    } else if (e.key === "Backspace" && !query && people.length) {
      setPeople((list) => list.slice(0, -1));
    } else if (e.key === "Backspace" && !query && kept.length) {
      setKept((list) => list.slice(0, -1));
    }
  };

  const from = utcInstant(date, start);
  const to = utcInstant(date, end);
  const minutes = toMin(end) - toMin(start);
  const slotError = !from || !to ? "Renseigne la date, l’heure de début et l’heure de fin." : Date.parse(to) <= Date.parse(from) ? "La fin doit suivre le début." : null;
  const pending = Boolean(typed && !isMailAddress(typed));
  const ready = Boolean(subject.trim()) && !slotError && !pending && !busy;

  // Modifier : seuls les champs qui changent partent ; un créneau déplacé envoie début et fin.
  const save = async (ev: CalendarEvent) => {
    if (!ready || !from || !to) return;
    const was = { from: utcInstant(ev.date, ev.start ?? ""), to: utcInstant(ev.date, ev.end ?? "") };
    const update: CalendarEventUpdate = {
      eventId: ev.eventId,
      label: ev.title,
      addAttendees: attendees.map((p) => ({ address: p.address, name: p.name !== p.address ? p.name : undefined })),
      removeAttendees: guestsOf(ev).filter((a) => !kept.includes(a)).map((a) => a.name),
    };
    if (subject.trim() !== ev.title) update.subject = subject.trim();
    if (from !== was.from || to !== was.to) Object.assign(update, { start: from, end: to });
    if (place.trim() !== ev.location) update.location = place.trim();
    if (!update.subject && !update.start && update.location === undefined && !update.addAttendees.length && !update.removeAttendees.length) {
      toast.info("Rien n'a changé", { description: ev.title });
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const res = await trame.calendarUpdate(update, ev);
    setBusy(false);
    if (!res.ok) {
      if (res.code === "uncertain") {
        toast.warning("Modification non confirmée", { description: res.error });
        onCreated();
        onClose();
        return;
      }
      setError(res.error);
      return;
    }
    const title = subject.trim();
    toast.success(res.notified ? "Mise à jour envoyée" : "Réunion modifiée", {
      description: res.notified ? `${title} · ${res.notified} participant${res.notified > 1 ? "s" : ""}` : title,
    });
    onCreated();
    onClose();
  };

  const create = async () => {
    if (editing) return save(editing);
    if (!ready || !from || !to) return;
    // Une adresse tapée mais pas encore validée par Entrée part avec les autres.
    setBusy(true);
    setError(null);
    const res = await trame.calendarCreate({
      subject: subject.trim(),
      start: from,
      end: to,
      attendees: attendees.map((p) => ({ address: p.address, name: p.name !== p.address ? p.name : undefined })),
      online,
      private: privateEvent,
      categories,
      location: place.trim(),
      text: text.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      if (res.code === "uncertain") {
        toast.warning("Vérifie l’événement dans Outlook", { description: res.error });
        onCreated();
        onClose();
        return;
      }
      setError(res.error);
      return;
    }
    const description = res.invited ? `${subject.trim()} · ${res.invited} participant${res.invited > 1 ? "s" : ""}` : subject.trim();
    const hidden = (privateEvent || !online) && !trame.calendarPersonal;
    toast.success(res.invited ? "Invitation envoyée" : "Événement créé", {
      description,
      action: hidden ? { label: "Afficher", onClick: () => trame.setCalendarPersonal(true) } : undefined,
    });
    onCreated();
    onClose();
  };

  return (
    <Dialog open={slot !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className="@container flex max-h-[calc(100dvh-1rem)] flex-col gap-0 p-0 outline-none motion-reduce:animate-none sm:max-h-[calc(100dvh-3rem)] sm:max-w-[46rem]"
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (!suggestionsOpen) return;
          event.preventDefault();
          setShowSuggestions(false);
          setActiveSuggestion(-1);
        }}
      >
        <DialogHeader className="flex-row items-center gap-3 rounded-t-2xl border-b bg-muted/30 px-4 py-4 pr-12 text-left @sm:px-6 @sm:pr-12">
          <span className="hidden size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-link @xs:grid">
            <CalendarPlus className="size-5" aria-hidden />
          </span>
          <div className="space-y-1">
            <DialogTitle className="leading-tight tracking-tight">{editing ? "Modifier la réunion" : "Nouvelle réunion"}</DialogTitle>
            <DialogDescription className="text-xs">
              {editing ? "Les participants recevront la mise à jour via Outlook." : "Agenda Outlook"}
            </DialogDescription>
          </div>
        </DialogHeader>
        <form
          noValidate
          aria-busy={busy}
          className="flex min-h-0 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 @sm:px-6">
            <label className="grid gap-1.5 text-sm font-medium">
              Titre
              <Input autoFocus required placeholder="Ex. Point projet" value={subject} maxLength={255} onChange={(e) => setSubject(e.target.value)} className="font-normal" />
            </label>
            <fieldset className="min-w-0">
              <legend className="mb-1.5 flex w-full items-center gap-1.5 text-sm font-medium">
                <Clock className="size-4 text-muted-foreground" aria-hidden /> Horaire
                {!slotError && minutes > 0 && (
                  <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs font-normal tabular-nums text-muted-foreground">
                    {minutes >= 60 && `${Math.floor(minutes / 60)} h`}{minutes % 60 !== 0 && ` ${minutes % 60} min`}
                  </span>
                )}
              </legend>
              <div className="grid grid-cols-2 gap-2 @sm:grid-cols-[1.35fr_1fr_1fr]">
                <label className="col-span-2 grid min-w-0 gap-1 text-xs text-muted-foreground @sm:col-span-1">
                  Date
                  <Input required type="date" value={date} onChange={(e) => setDate(e.target.value)} className="px-2 text-foreground tabular-nums" />
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                  Début
                  <Input required type="time" value={start} onChange={(e) => setStart(e.target.value)} className="px-2 text-foreground tabular-nums" />
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                  Fin
                  <Input required type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="px-2 text-foreground tabular-nums" aria-invalid={!!slotError} aria-describedby={slotError ? fieldId("slot-error") : undefined} />
                </label>
              </div>
              <p id={fieldId("slot-error")} className="text-xs text-destructive empty:hidden" aria-live="polite">{slotError}</p>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fieldId("participants")} className="flex items-center gap-1.5 text-sm font-medium">
                <Users className="size-4 text-muted-foreground" aria-hidden /> Participants
                <span aria-hidden className="ml-auto text-xs font-normal text-muted-foreground">
                  {attendees.length + kept.length || "Facultatif"}
                </span>
              </label>
              <div className="flex min-h-9 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border border-input px-2.5 py-0.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
                {kept.map((a) => (
                  <span key={`kept-${a.name}`} title={`${a.name} (déjà invité${a.optional ? ", facultatif" : ""})`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-secondary pl-1 text-xs">
                    <InitialsAvatar name={a.name} className="size-5" />
                    <span className="truncate">{a.name}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Retirer ${a.name}`}
                      onClick={() => setKept((list) => list.filter((x) => x !== a))}
                      className="rounded-full"
                    >
                      <X className="size-3" />
                    </Button>
                  </span>
                ))}
                {people.map((p) => (
                  <span key={p.address} title={p.address} className="inline-flex max-w-full items-center gap-1 rounded-full bg-secondary pl-1 text-xs">
                    <InitialsAvatar name={p.name} className="size-5" />
                    <span className="truncate">{p.name}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Retirer ${p.name}`}
                      onClick={() => setPeople((list) => list.filter((x) => x.address !== p.address))}
                      className="rounded-full"
                    >
                      <X className="size-3" />
                    </Button>
                  </span>
                ))}
                <input
                  id={fieldId("participants")}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={suggestionsOpen}
                  aria-controls={suggestionsOpen ? fieldId("suggestions") : undefined}
                  aria-activedescendant={suggestionsOpen && activeOption ? fieldId(`option-${activeSuggestion}`) : undefined}
                  aria-describedby={pending ? fieldId("participant-hint") : undefined}
                  autoComplete="off"
                  placeholder="Nom ou adresse e-mail"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setShowSuggestions(true);
                    setActiveSuggestion(-1);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => {
                    setShowSuggestions(false);
                    setActiveSuggestion(-1);
                  }}
                  onKeyDown={onKey}
                  className="min-h-8 min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
              {suggestionsOpen && (
                <ul id={fieldId("suggestions")} role="listbox" aria-label="Suggestions de participants" className="flex flex-col rounded-md border bg-popover p-1 text-popover-foreground">
                  {options.map((p, i) => (
                    <li key={p.address} role="presentation">
                      <button
                        type="button"
                        role="option"
                        id={fieldId(`option-${i}`)}
                        aria-selected={i === activeSuggestion}
                        tabIndex={-1}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => add(p)}
                        className={cn("flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent", i === activeSuggestion && "bg-accent")}
                      >
                        <InitialsAvatar name={p.name} className="size-6" />
                        <span className="grid min-w-0">
                          <span className="truncate">{p.name}</span>
                          {p.address !== p.name && <span className="truncate text-xs text-muted-foreground">{p.address}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {pending && (
                <p id={fieldId("participant-hint")} className="text-xs text-muted-foreground">
                  {suggestions.length ? "Sélectionne une personne pour l’ajouter." : "Saisis une adresse e-mail complète ou efface la recherche."}
                </p>
              )}
            </div>
            <Planner
              trame={trame}
              date={date}
              start={start}
              end={end}
              people={people}
              onPick={(a, b, day) => {
                if (day) setDate(day);
                setStart(a);
                setEnd(b);
              }}
            />
            {!editing && (
              <div className="grid gap-2 @lg:grid-cols-[1fr_1fr_auto]">
                <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm hover:bg-muted/50">
                  <Video className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">Réunion Teams</span>
                  <Switch size="sm" checked={online} onCheckedChange={setOnline} disabled={busy} />
                </label>
                <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm hover:bg-muted/50">
                  <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">Privé</span>
                  <Switch size="sm" checked={privateEvent} onCheckedChange={setPrivateEvent} disabled={busy} />
                </label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button className="h-10 justify-start" type="button" variant="outline" disabled={busy}>
                      <Tag className="text-muted-foreground" aria-hidden />
                      Catégories{categories.length > 0 && ` (${categories.length})`}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" aria-label="Catégories Outlook" className="max-h-[min(16rem,var(--radix-popover-content-available-height))] overflow-y-auto p-2">
                    {categoryResult?.ok ? (
                      categoryResult.categories.length ? categoryResult.categories.map((category) => (
                        <label key={category.name} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                          <input
                            type="checkbox"
                            checked={categories.includes(category.name)}
                            disabled={busy}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setCategories((current) => checked ? [...current, category.name] : current.filter((name) => name !== category.name));
                            }}
                          />
                          <CategoryDot color={category.color} />
                          <span className="min-w-0 break-words">{category.name}</span>
                        </label>
                      )) : <p className="p-2 text-sm text-muted-foreground">Aucune catégorie dans Outlook.</p>
                    ) : categoryResult ? (
                      <div className="space-y-2 p-2" role="status">
                        <p className="text-sm">{categoryResult.error}</p>
                        <Button type="button" variant="outline" size="sm" onClick={onReadCategories}>Réessayer</Button>
                      </div>
                    ) : <p className="p-2 text-sm text-muted-foreground" role="status">Lecture des catégories Outlook…</p>}
                  </PopoverContent>
                </Popover>
              </div>
            )}
            {editing ? (
              <div className="space-y-3">
                <label className="grid gap-1.5 text-sm font-medium">
                  Lieu
                  <Input value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} className="font-normal" />
                </label>
                <p className="flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <Info className="mt-px size-3.5 shrink-0" aria-hidden />
                  <span>
                    Le texte de l'invitation{editing.online ? " et le lien Teams restent" : " reste"} tel{editing.online ? "s" : ""} quel{editing.online ? "s" : ""}.
                    {editing.recurring && " Seule cette occurrence est modifiée."}
                  </span>
                </p>
              </div>
            ) : (
              <details className="group rounded-lg border">
                <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  Lieu et description
                  <ChevronDown className="ml-auto size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
                </summary>
                <div className="space-y-3 border-t px-3 pt-3 pb-4">
                  <label className="grid gap-1.5 text-sm">
                    Lieu
                    <Input placeholder="Ex. Salle 2" value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} />
                  </label>
                  <label className="grid gap-1.5 text-sm">
                    Description
                    <Textarea value={text} maxLength={4000} rows={3} onChange={(e) => setText(e.target.value)} />
                  </label>
                </div>
              </details>
            )}
          </div>
          <div className="shrink-0 rounded-b-2xl border-t bg-muted/30 px-4 py-3 @sm:px-6">
            {error && <p role="alert" className="mb-2 max-h-24 overflow-y-auto rounded-md bg-destructive/10 px-3 py-2 text-sm break-words text-destructive">{error}</p>}
            <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                Annuler
              </Button>
              <Button type="submit" disabled={!ready} className="min-w-0 max-w-full whitespace-normal">
                {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : attendees.length || kept.length ? <Send className="size-4" aria-hidden /> : null}
                {editing
                  ? attendees.length || kept.length ? "Envoyer la mise à jour" : "Enregistrer"
                  : attendees.length ? `Inviter ${attendees.length} participant${attendees.length > 1 ? "s" : ""}` : "Enregistrer"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CategoryDot({ color }: { color?: string }) {
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full border border-foreground/20 bg-muted-foreground/40"
    style={{ backgroundColor: categoryColor(color) }} />;
}

// --- Assistant de planification ------------------------------------------------------------------

/** La plage montrée : de 7 h à 20 h, par demi-heure, comme la vue de travail de Teams. */
const PLAN_FROM = 7 * 60;
const PLAN_TO = 20 * 60;
const PLAN_STEP = 30;
const PLAN_COUNT = (PLAN_TO - PLAN_FROM) / PLAN_STEP;
const PLAN_COLUMNS = { gridTemplateColumns: `repeat(${PLAN_COUNT}, minmax(0, 1fr))` };

const CELL: Record<Exclude<PlanCell, null> | "unknown", { cell: string; label: string }> = {
  // Comme Teams : libre en clair, hors horaires en grisé foncé.
  offHours: { cell: "bg-foreground/[0.03] ring-1 ring-inset ring-border/60", label: "Hors horaires" },
  free: { cell: "bg-muted", label: "Libre" },
  workingElsewhere: { cell: "bg-sky-500/35", label: "Ailleurs" },
  tentative: { cell: "bg-primary/35 bg-[repeating-linear-gradient(135deg,transparent_0_3px,var(--background)_3px_5px)]", label: "Provisoire" },
  busy: { cell: "bg-primary/75", label: "Occupé" },
  oof: { cell: "bg-fuchsia-500/70", label: "Absent" },
  unknown: { cell: "bg-[repeating-linear-gradient(135deg,var(--muted)_0_2px,transparent_2px_6px)]", label: "Non partagé" },
};

const DAY_SHORT: Record<string, string> = { monday: "lun.", tuesday: "mar.", wednesday: "mer.", thursday: "jeu.", friday: "ven.", saturday: "sam.", sunday: "dim." };
/** « lun.–jeu. 09:00–17:30 (Europe/London) » : les horaires déclarés, en infobulle. */
function hoursLabel(wh: WorkingHours | null | undefined): string {
  if (!wh || !wh.days.length) return "";
  const order = Object.keys(DAY_SHORT);
  const idx = wh.days.map((d) => order.indexOf(d)).filter((i) => i >= 0).sort((a, b) => a - b);
  const run = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  const days = run && idx.length > 2 ? `${DAY_SHORT[order[idx[0]]]}–${DAY_SHORT[order[idx[idx.length - 1]]]}` : idx.map((i) => DAY_SHORT[order[i]]).join(" ");
  return `Horaires : ${days} ${wh.start}–${wh.end}${wh.timeZone ? ` (${wh.timeZone})` : ""}`;
}

/** La recherche sur plusieurs jours : deux semaines de travail. */
const MULTI_DAYS = 10;
const DAY_LABEL = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short" });

const toMin = (hm: string) => (/^\d{2}:\d{2}$/.test(hm) ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) : NaN);

/**
 * Les disponibilités de chacun sur la journée choisie, moi en premier, et les créneaux où tout le
 * monde est libre. Un clic sur une case (ou une proposition) déplace le créneau en gardant sa
 * durée. Relues quand le jour ou la liste change ; une lecture ratée laisse le dialogue utilisable.
 */
function Planner({
  trame,
  date,
  start,
  end,
  people,
  onPick,
}: {
  trame: Trame;
  date: string;
  start: string;
  end: string;
  people: MailPerson[];
  /** `day` : un créneau trouvé un autre jour (recherche sur plusieurs jours). */
  onPick: (start: string, end: string, day?: string) => void;
}) {
  const key = people.map((p) => p.address.toLowerCase()).join(",");
  const from = utcInstant(date, hhmm(PLAN_FROM));
  const to = utcInstant(date, hhmm(PLAN_TO));
  const [attempt, setAttempt] = useState(0);
  const scheduleKey = `${from}|${to}|${key}|${attempt}`;
  const [schedule, setSchedule] = useState<{ key: string; result: Result<{ people: PersonSchedule[] }> } | null>(null);
  const result = schedule?.key === scheduleKey ? schedule.result : null;
  const data = result?.ok ? result.people : null;
  const error = result && !result.ok ? result.error : null;

  useEffect(() => {
    if (!from || !to) return;
    let live = true;
    const t = window.setTimeout(async () => {
      const res = await trame.calendarSchedule(people.map((p) => p.address), from, to, PLAN_STEP);
      if (live) setSchedule({ key: scheduleKey, result: res });
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [from, to, scheduleKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    if (!data || !from) return [];
    const t0 = Date.parse(from);
    return data.map((p) => {
      const who = p.me ? "Moi" : people.find((x) => x.address.toLowerCase() === p.address.toLowerCase())?.name || p.address;
      return { who, schedule: p, cells: planRow(p, t0, PLAN_STEP, PLAN_COUNT) };
    });
  }, [data, from, people]);

  const a = toMin(start), b = toMin(end);
  const need = Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.max(1, Math.ceil((b - a) / PLAN_STEP)) : 1;
  const today = new Date();
  const isToday = date === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const after = isToday ? Math.max(0, Math.ceil((today.getHours() * 60 + today.getMinutes() - PLAN_FROM) / PLAN_STEP)) : 0;
  const suggestions = rows.length ? commonFreeSlots(rows.map((r) => r.cells), need, after, 3) : [];
  const duration = Number.isFinite(a) && Number.isFinite(b) && b > a ? b - a : PLAN_STEP;
  // Recherche sur plusieurs jours : les 10 jours ouvrés à partir du jour choisi, lus d'un coup.
  // Oubliée quand la liste ou la durée change (elle ne vaudrait plus).
  const [multi, setMulti] = useState<{ state: "loading" | "done" | "error"; found: { date: string; start: number }[]; error?: string } | null>(null);
  const multiRequest = useRef(0);
  // Le jour n'en fait pas partie : choisir une proposition change le jour, la liste doit rester.
  const searchKey = `${key}|${duration}`;
  useEffect(() => {
    setMulti(null);
    return () => { multiRequest.current += 1; };
  }, [searchKey]);
  const searchDays = async () => {
    const days = workingDays(date, MULTI_DAYS);
    const rangeStart = days.length ? utcInstant(days[0], hhmm(PLAN_FROM)) : null;
    const rangeEnd = days.length ? utcInstant(days[days.length - 1], hhmm(PLAN_TO)) : null;
    if (!rangeStart || !rangeEnd) return;
    const request = ++multiRequest.current;
    setMulti({ state: "loading", found: [] });
    const res = await trame.calendarSchedule(people.map((p) => p.address), rangeStart, rangeEnd, PLAN_STEP);
    if (request !== multiRequest.current) return;
    if (!res.ok) {
      setMulti({ state: "error", found: [], error: res.error });
      return;
    }
    const found = multiDaySlots(res.people, days, rangeStart, {
      fromMin: PLAN_FROM, toMin: PLAN_TO, step: PLAN_STEP, need, perDay: 2, max: 8, notBefore: Date.now(),
    });
    setMulti({ state: "done", found });
  };
  const pick = (k: number) => {
    const m = PLAN_FROM + k * PLAN_STEP;
    onPick(hhmm(m), hhmm(Math.min(24 * 60, m + duration)));
  };
  const selLeft = Number.isFinite(a) ? ((Math.max(a, PLAN_FROM) - PLAN_FROM) / (PLAN_TO - PLAN_FROM)) * 100 : -1;
  const selRight = Number.isFinite(b) ? ((Math.min(b, PLAN_TO) - PLAN_FROM) / (PLAN_TO - PLAN_FROM)) * 100 : -1;
  const showSel = selLeft >= 0 && selRight > selLeft;

  return (
    <section aria-label="Disponibilités" className="min-w-0 space-y-3 rounded-xl border bg-muted/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <CalendarSearch className="size-4 text-link" aria-hidden /> Disponibilités
        </h3>
        {(rows.length > 0 || multi) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void searchDays()}
            disabled={!from || !to || !result || multi?.state === "loading"}
            className="h-auto min-h-8 min-w-0 max-w-full shrink whitespace-normal text-link"
          >
            <CalendarRange aria-hidden /> Chercher sur {MULTI_DAYS} jours ouvrés
          </Button>
        )}
      </div>
      {frenchHoliday(date) && (
        <p className="flex items-center gap-1.5 rounded-md bg-warning/10 px-2 py-1 text-xs text-warning">
          <PartyPopper className="size-3.5 shrink-0" aria-hidden /> Jour férié : {frenchHoliday(date)}. La recherche sur plusieurs jours le saute.
        </p>
      )}
      {!rows.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-xs text-muted-foreground">
            {!from || !to ? "Renseigne la date pour voir les disponibilités."
              : error !== null ? `Impossible de lire les disponibilités. ${error}`
              : !result ? "Lecture des disponibilités…"
              : "Aucune disponibilité à afficher."}
          </p>
          {error !== null && (
            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Réessayer</Button>
          )}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto overscroll-x-contain p-0.5">
            <div className="min-w-[32rem] space-y-1">
              <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-end gap-2 text-xs text-muted-foreground tabular-nums">
                <span />
                <div className="grid" style={PLAN_COLUMNS} aria-hidden>
                  {Array.from({ length: PLAN_COUNT / 2 }, (_, k) => (
                    <span key={k} className="col-span-2 truncate">{PLAN_FROM / 60 + k}h</span>
                  ))}
                </div>
              </div>
              {rows.map((r) => (
                <div key={r.schedule.address} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-xs" title={r.schedule.error || [r.schedule.address, hoursLabel(r.schedule.workingHours)].filter(Boolean).join(" · ")}>
                    <InitialsAvatar name={r.who === "Moi" ? "Moi" : r.who} className="size-5" />
                    <span className="truncate">{r.who}</span>
                  </span>
                  <div
                    role="group"
                    aria-label={`Créneaux pour ${r.who}`}
                    className="relative grid h-7"
                    style={PLAN_COLUMNS}
                    onKeyDown={(event) => {
                      const cells = Array.from(event.currentTarget.querySelectorAll("button"));
                      const index = cells.indexOf(event.target as HTMLButtonElement);
                      if (index < 0) return;
                      const next = event.key === "ArrowLeft" ? index - 1
                        : event.key === "ArrowRight" ? index + 1
                        : event.key === "Home" ? 0
                        : event.key === "End" ? cells.length - 1
                        : index;
                      if (next === index) return;
                      event.preventDefault();
                      cells[next]?.focus();
                    }}
                  >
                    {r.cells.map((c, k) => (
                      <button
                        key={k}
                        type="button"
                        tabIndex={k === (showSel ? Math.max(0, Math.floor((a - PLAN_FROM) / PLAN_STEP)) : 0) ? 0 : -1}
                        onClick={() => pick(k)}
                        title={`${hhmm(PLAN_FROM + k * PLAN_STEP)} · ${CELL[c ?? "unknown"].label}`}
                        aria-label={`${r.who}, ${hhmm(PLAN_FROM + k * PLAN_STEP)}, ${CELL[c ?? "unknown"].label.toLowerCase()}`}
                        className={cn("relative h-full border-r border-background/70 first:rounded-l-md last:rounded-r-md last:border-r-0 hover:z-10 hover:ring-1 hover:ring-ring focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring", CELL[c ?? "unknown"].cell)}
                      />
                    ))}
                    {showSel && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-[-2px] rounded-sm border-2 border-foreground/80"
                        style={{ left: `${selLeft}%`, width: `${selRight - selLeft}%` }}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          {rows.some((r) => r.schedule.error) && (
            <p className="text-xs text-muted-foreground">Les propositions excluent les agendas non partagés.</p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {(["free", "busy", "tentative", "oof", "workingElsewhere", "offHours", "unknown"] as const).map((k) => (
              <span key={k} className="inline-flex items-center gap-1">
                <span aria-hidden className={cn("size-2.5 rounded-sm", CELL[k].cell)} /> {CELL[k].label}
              </span>
            ))}
          </div>
        </>
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <Sparkles className="size-4 shrink-0 text-link" aria-hidden />
          {suggestions.length ? (
            <>
              <span className="text-xs text-muted-foreground">Libres pour tous :</span>
              {suggestions.map((k) => {
                const m = PLAN_FROM + k * PLAN_STEP;
                const on = hhmm(m) === start;
                return (
                  <Button
                    key={k}
                    type="button"
                    variant={on ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => pick(k)}
                    aria-pressed={on}
                    className={cn("h-7 rounded-full text-xs tabular-nums", on && "border border-link text-link")}
                  >
                    {hhmm(m)} à {hhmm(Math.min(24 * 60, m + duration))}
                  </Button>
                );
              })}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">Aucun créneau commun de cette durée pour la date choisie.</span>
          )}
        </div>
      )}
      {multi && (
        <div className="flex flex-col gap-1.5 border-t pt-2" aria-live="polite">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CalendarRange className="size-3.5 text-link" aria-hidden />
            {multi.state === "loading"
              ? `Recherche sur ${MULTI_DAYS} jours ouvrés…`
              : multi.state === "error"
                ? `Recherche impossible : ${multi.error}`
                : multi.found.length
                  ? `Libres pour tous sur ${MULTI_DAYS} jours ouvrés :`
                  : `Aucun créneau de cette durée libre pour tous sur ${MULTI_DAYS} jours ouvrés.`}
            {multi.state === "loading" && <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
          </span>
          {multi.found.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {multi.found.map((f) => {
                const on = f.date === date && hhmm(f.start) === start;
                const [y, mo, d] = f.date.split("-").map(Number);
                return (
                  <Button
                    key={`${f.date}-${f.start}`}
                    type="button"
                    variant={on ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={on}
                    onClick={() => onPick(hhmm(f.start), hhmm(Math.min(24 * 60, f.start + duration)), f.date)}
                    className={cn("h-7 rounded-full text-xs tabular-nums", on && "border border-link text-link")}
                  >
                    <span className="first-letter:uppercase">{DAY_LABEL.format(new Date(y, mo - 1, d))}</span> · {hhmm(f.start)} à{" "}
                    {hhmm(Math.min(24 * 60, f.start + duration))}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
