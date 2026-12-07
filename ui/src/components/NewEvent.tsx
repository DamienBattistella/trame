import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CalendarRange, CalendarSearch, Clock, Info, PartyPopper, Loader2, Lock, MapPin, Send, Sparkles, Tag, Users, Video, X } from "lucide-react";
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const add = (p: MailPerson) => {
    if (chosen.has(p.address.toLowerCase())) return;
    setPeople((list) => [...list, p]);
    setQuery("");
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === ";") {
      if (!typed) return;
      e.preventDefault();
      if (suggestions[0]) add(suggestions[0]);
      else if (isMailAddress(typed)) add({ name: typed, address: typed });
    } else if (e.key === "Backspace" && !query && people.length) {
      setPeople((list) => list.slice(0, -1));
    } else if (e.key === "Backspace" && !query && kept.length) {
      setKept((list) => list.slice(0, -1));
    }
  };

  const from = utcInstant(date, start);
  const to = utcInstant(date, end);
  const slotError = !from || !to ? "Créneau illisible." : Date.parse(to) <= Date.parse(from) ? "La fin doit suivre le début." : null;
  const pending = typed && !isMailAddress(typed) && suggestions.length === 0 ? "Adresse incomplète : choisis une personne ou tape son adresse." : null;
  const ready = Boolean(subject.trim()) && !slotError && !busy;

  // Modifier : seuls les champs qui changent partent ; un créneau déplacé envoie début et fin.
  const save = async (ev: CalendarEvent) => {
    if (!ready || !from || !to) return;
    const all = typed && isMailAddress(typed) && !chosen.has(typed.toLowerCase()) ? [...people, { name: typed, address: typed }] : people;
    const was = { from: utcInstant(ev.date, ev.start ?? ""), to: utcInstant(ev.date, ev.end ?? "") };
    const update: CalendarEventUpdate = {
      eventId: ev.eventId,
      label: ev.title,
      addAttendees: all.map((p) => ({ address: p.address, name: p.name !== p.address ? p.name : undefined })),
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
    const all = typed && isMailAddress(typed) && !chosen.has(typed.toLowerCase()) ? [...people, { name: typed, address: typed }] : people;
    setBusy(true);
    setError(null);
    const res = await trame.calendarCreate({
      subject: subject.trim(),
      start: from,
      end: to,
      attendees: all.map((p) => ({ address: p.address, name: p.name !== p.address ? p.name : undefined })),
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
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-4rem))] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="px-5 pt-5 pb-3">
          <DialogTitle>{editing ? "Modifier la réunion" : "Nouvelle réunion"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Seul ce que tu changes est envoyé. Les participants reçoivent la mise à jour d'Outlook."
              : "Créée dans ton agenda Outlook. Avec des participants, l'invitation leur est envoyée."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Input autoFocus aria-label="Titre" placeholder="Titre" value={subject} maxLength={255} onChange={(e) => setSubject(e.target.value)} className="text-base" />
          <div className="flex flex-wrap items-center gap-2">
            <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Input type="date" aria-label="Jour" value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" />
            <Input type="time" aria-label="Début" step={900} value={start} onChange={(e) => setStart(e.target.value)} className="w-auto" />
            <span className="text-muted-foreground">à</span>
            <Input type="time" aria-label="Fin" step={900} value={end} onChange={(e) => setEnd(e.target.value)} className="w-auto" />
          </div>
          {slotError && <p className="text-xs text-destructive">{slotError}</p>}
          <div className="flex flex-col gap-1.5">
            <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1 focus-within:ring-2 focus-within:ring-ring/60">
              <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              {kept.map((a) => (
                <span key={`kept-${a.name}`} title={`${a.name} (déjà invité${a.optional ? ", facultatif" : ""})`} className="inline-flex items-center gap-1 rounded-full bg-secondary py-0.5 pr-1 pl-0.5 text-xs">
                  <InitialsAvatar name={a.name} className="size-5" />
                  {a.name}
                  <button
                    type="button"
                    aria-label={`Retirer ${a.name}`}
                    onClick={() => setKept((list) => list.filter((x) => x !== a))}
                    className="rounded-full p-0.5 hover:bg-accent"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {people.map((p) => (
                <span key={p.address} title={p.address} className="inline-flex items-center gap-1 rounded-full bg-secondary py-0.5 pr-1 pl-0.5 text-xs">
                  <InitialsAvatar name={p.name} className="size-5" />
                  {p.name}
                  <button
                    type="button"
                    aria-label={`Retirer ${p.name}`}
                    onClick={() => setPeople((list) => list.filter((x) => x.address !== p.address))}
                    className="rounded-full p-0.5 hover:bg-accent"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              <input
                aria-label="Participants"
                placeholder={people.length || kept.length ? "" : "Participants : nom ou adresse"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKey}
                className="min-w-32 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            {suggestions.length > 0 && (
              <ul role="listbox" aria-label="Suggestions" className="flex flex-col rounded-md border p-1">
                {suggestions.map((p, i) => (
                  <li key={p.address}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === 0}
                      onClick={() => add(p)}
                      className={cn("flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent", i === 0 && "bg-accent/60")}
                    >
                      <InitialsAvatar name={p.name} className="size-6" />
                      <span className="min-w-0 truncate">{p.name}</span>
                      <span className="min-w-0 truncate text-xs text-muted-foreground">{p.address}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {pending && <p className="text-xs text-muted-foreground">{pending}</p>}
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
            <>
              <label className="flex items-center gap-2 text-sm">
                <Video className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex-1">Réunion Teams</span>
                <Switch size="sm" checked={online} onCheckedChange={setOnline} aria-label="Réunion Teams" />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex-1">Privé</span>
                <Switch size="sm" checked={privateEvent} onCheckedChange={setPrivateEvent} disabled={busy} aria-label="Privé" />
              </label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button className="w-fit" type="button" variant="outline" size="sm" disabled={busy}>
                    <Tag aria-hidden />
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
            </>
          )}
          <div className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Input aria-label="Lieu" placeholder="Lieu" value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} />
          </div>
          {editing ? (
            <p className="flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              <Info className="mt-px size-3.5 shrink-0" aria-hidden />
              <span>
                Le texte de l'invitation{editing.online ? " et le lien Teams restent" : " reste"} tel{editing.online ? "s" : ""} quel{editing.online ? "s" : ""}.
                {editing.recurring && " Seule cette occurrence est modifiée."}
              </span>
            </p>
          ) : (
            <Textarea aria-label="Détails" placeholder="Détails pour les participants" value={text} maxLength={4000} rows={3} onChange={(e) => setText(e.target.value)} />
          )}
          {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <DialogFooter className="sticky bottom-0 -mx-5 -mb-4 border-t bg-background px-5 py-3">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Annuler
            </Button>
            <Button type="submit" disabled={!ready}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : people.length || kept.length ? <Send className="size-4" /> : null}
              {editing
                ? people.length || kept.length ? "Envoyer la mise à jour" : "Enregistrer"
                : people.length ? `Envoyer à ${people.length} participant${people.length > 1 ? "s" : ""}` : "Enregistrer"}
            </Button>
          </DialogFooter>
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
  const [data, setData] = useState<PersonSchedule[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const key = people.map((p) => p.address.toLowerCase()).join(",");
  const from = utcInstant(date, hhmm(PLAN_FROM));
  const to = utcInstant(date, hhmm(PLAN_TO));

  useEffect(() => {
    if (!from || !to) return;
    let live = true;
    setState("loading");
    const t = window.setTimeout(async () => {
      const res = await trame.calendarSchedule(people.map((p) => p.address), from, to, PLAN_STEP);
      if (!live) return;
      if (!res.ok) {
        setState("error");
        setError(res.error);
        return;
      }
      setState("idle");
      setError(null);
      setData(res.people);
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [from, to, key]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // Le jour n'en fait pas partie : choisir une proposition change le jour, la liste doit rester.
  const searchKey = `${key}|${duration}`;
  useEffect(() => setMulti(null), [searchKey]);
  const searchDays = async () => {
    const days = workingDays(date, MULTI_DAYS);
    const rangeStart = days.length ? utcInstant(days[0], hhmm(PLAN_FROM)) : null;
    const rangeEnd = days.length ? utcInstant(days[days.length - 1], hhmm(PLAN_TO)) : null;
    if (!rangeStart || !rangeEnd) return;
    setMulti({ state: "loading", found: [] });
    const res = await trame.calendarSchedule(people.map((p) => p.address), rangeStart, rangeEnd, PLAN_STEP);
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
    <section aria-label="Assistant de planification" className="flex flex-col gap-2 rounded-xl border p-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <CalendarSearch className="size-4 text-link" aria-hidden /> Disponibilités
        {state === "loading" && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Lecture des disponibilités" />}
      </h3>
      {frenchHoliday(date) && (
        <p className="flex items-center gap-1.5 rounded-md bg-warning/10 px-2 py-1 text-xs text-warning">
          <PartyPopper className="size-3.5 shrink-0" aria-hidden /> Jour férié : {frenchHoliday(date)}. La recherche sur plusieurs jours le saute.
        </p>
      )}
      {state === "error" && !data ? (
        <p className="text-xs text-muted-foreground">Disponibilités illisibles : {error}</p>
      ) : (
        <div className="flex flex-col gap-1 overflow-x-auto">
          <div className="grid grid-cols-[7rem_1fr] items-end gap-2 text-2xs text-muted-foreground tabular-nums">
            <span />
            <div className="grid" style={{ gridTemplateColumns: `repeat(${PLAN_COUNT}, minmax(0.75rem, 1fr))` }}>
              {Array.from({ length: PLAN_COUNT / 2 }, (_, k) => (
                <span key={k} className="col-span-2 truncate">{PLAN_FROM / 60 + k}h</span>
              ))}
            </div>
          </div>
          {rows.map((r) => (
            <div key={r.schedule.address} className="grid grid-cols-[7rem_1fr] items-center gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs" title={r.schedule.error || [r.schedule.address, hoursLabel(r.schedule.workingHours)].filter(Boolean).join(" · ")}>
                <InitialsAvatar name={r.who === "Moi" ? "Moi" : r.who} className="size-5" />
                <span className="truncate">{r.who}</span>
              </span>
              <div className="relative grid h-6 gap-px" style={{ gridTemplateColumns: `repeat(${PLAN_COUNT}, minmax(0.75rem, 1fr))` }}>
                {r.cells.map((c, k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => pick(k)}
                    title={`${hhmm(PLAN_FROM + k * PLAN_STEP)} · ${CELL[c ?? "unknown"].label}`}
                    aria-label={`${r.who}, ${hhmm(PLAN_FROM + k * PLAN_STEP)}, ${CELL[c ?? "unknown"].label.toLowerCase()}`}
                    className={cn("h-full first:rounded-l-sm last:rounded-r-sm hover:ring-1 hover:ring-ring", CELL[c ?? "unknown"].cell)}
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
          {rows.some((r) => r.schedule.error) && (
            <p className="text-2xs text-muted-foreground">Agenda non partagé : la personne n'est pas comptée dans les propositions.</p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-2xs text-muted-foreground">
            {(["free", "busy", "tentative", "oof", "workingElsewhere", "offHours", "unknown"] as const).map((k) => (
              <span key={k} className="inline-flex items-center gap-1">
                <span aria-hidden className={cn("size-2.5 rounded-sm", CELL[k].cell)} /> {CELL[k].label}
              </span>
            ))}
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Sparkles className="size-3.5 text-link" aria-hidden />
          {suggestions.length ? (
            <>
              <span className="text-xs text-muted-foreground">Libres pour tous :</span>
              {suggestions.map((k) => {
                const m = PLAN_FROM + k * PLAN_STEP;
                const on = hhmm(m) === start;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => pick(k)}
                    aria-pressed={on}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-xs tabular-nums transition-colors hover:bg-accent",
                      on && "border-primary bg-primary/10 text-primary"
                    )}
                  >
                    {hhmm(m)} à {hhmm(Math.min(24 * 60, m + duration))}
                  </button>
                );
              })}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">Aucun créneau de cette durée libre pour tous ce jour-là.</span>
          )}
          {!multi && (
            <button
              type="button"
              onClick={() => void searchDays()}
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors hover:bg-accent",
                suggestions.length ? "text-link" : "border border-primary text-primary"
              )}
            >
              <CalendarRange className="size-3.5" aria-hidden /> Chercher sur {MULTI_DAYS} jours ouvrés
            </button>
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
            {multi.state === "loading" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
          </span>
          {multi.found.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {multi.found.map((f) => {
                const on = f.date === date && hhmm(f.start) === start;
                const [y, mo, d] = f.date.split("-").map(Number);
                return (
                  <button
                    key={`${f.date}-${f.start}`}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onPick(hhmm(f.start), hhmm(Math.min(24 * 60, f.start + duration)), f.date)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-xs tabular-nums transition-colors hover:bg-accent",
                      on && "border-primary bg-primary/10 text-primary"
                    )}
                  >
                    <span className="first-letter:uppercase">{DAY_LABEL.format(new Date(y, mo - 1, d))}</span> · {hhmm(f.start)} à{" "}
                    {hhmm(Math.min(24 * 60, f.start + duration))}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
