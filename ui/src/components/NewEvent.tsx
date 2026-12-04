import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Clock, Loader2, MapPin, Send, Users, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InitialsAvatar } from "@/components/kit";
import { cn } from "@/lib/utils";
import { Trame } from "@/api";
import { MailPerson } from "@/types";
import { isMailAddress, utcInstant } from "@/lib/calendar";
import { mailWatchState, subscribeMailWatch } from "@/lib/mailWatch";

/** Le créneau proposé à l'ouverture : un jour local et deux heures « HH:MM ». */
export interface NewEventSlot {
  date: string;
  start: string;
  end: string;
}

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
  onClose,
  onCreated,
}: {
  trame: Trame;
  /** null : fermé. */
  slot: NewEventSlot | null;
  onClose: () => void;
  /** Créé, ou peut-être créé (incertain) : relire l'agenda. */
  onCreated: () => void;
}) {
  const [subject, setSubject] = useState("");
  const [date, setDate] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [online, setOnline] = useState(true);
  const [place, setPlace] = useState("");
  const [text, setText] = useState("");
  const [people, setPeople] = useState<MailPerson[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mail = useSyncExternalStore(subscribeMailWatch, mailWatchState);

  useEffect(() => {
    if (!slot) return;
    setSubject("");
    setDate(slot.date);
    setStart(slot.start);
    setEnd(slot.end);
    setOnline(true);
    setPlace("");
    setText("");
    setPeople([]);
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
    }
  };

  const from = utcInstant(date, start);
  const to = utcInstant(date, end);
  const slotError = !from || !to ? "Créneau illisible." : Date.parse(to) <= Date.parse(from) ? "La fin doit suivre le début." : null;
  const pending = typed && !isMailAddress(typed) && suggestions.length === 0 ? "Adresse incomplète : choisis une personne ou tape son adresse." : null;
  const ready = Boolean(subject.trim()) && !slotError && !busy;

  const create = async () => {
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
      location: place.trim(),
      text: text.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      if (res.code === "uncertain") {
        toast.warning("Création non confirmée", { description: res.error });
        onCreated();
        onClose();
        return;
      }
      setError(res.error);
      return;
    }
    toast.success(res.invited ? "Invitation envoyée" : "Événement créé", {
      description: res.invited ? `${subject.trim()} · ${res.invited} participant${res.invited > 1 ? "s" : ""}` : subject.trim(),
    });
    onCreated();
    onClose();
  };

  return (
    <Dialog open={slot !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-4rem))] flex-col gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="px-5 pt-5 pb-3">
          <DialogTitle>Nouvelle réunion</DialogTitle>
          <DialogDescription>Créée dans ton agenda Outlook. Avec des participants, l'invitation leur est envoyée.</DialogDescription>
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
                placeholder={people.length ? "" : "Participants : nom ou adresse"}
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
          <label className="flex items-center gap-2 text-sm">
            <Video className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex-1">Réunion Teams</span>
            <Switch size="sm" checked={online} onCheckedChange={setOnline} aria-label="Réunion Teams" />
          </label>
          <div className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Input aria-label="Lieu" placeholder="Lieu" value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} />
          </div>
          <Textarea aria-label="Détails" placeholder="Détails pour les participants" value={text} maxLength={4000} rows={3} onChange={(e) => setText(e.target.value)} />
          {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <DialogFooter className="pt-1">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Annuler
            </Button>
            <Button type="submit" disabled={!ready}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : people.length ? <Send className="size-4" /> : null}
              {people.length ? `Envoyer à ${people.length} participant${people.length > 1 ? "s" : ""}` : "Enregistrer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
