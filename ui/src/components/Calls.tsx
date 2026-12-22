import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, MessagesSquare, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, RefreshCw, SearchX, Users, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconAction } from "@/components/IconAction";
import { EmptyState } from "@/components/EmptyState";
import { ListSearch } from "@/components/ListSearch";
import { ListSkeleton, LoadState } from "@/components/LoadState";
import { PageHeader } from "@/components/PageHeader";
import { InitialsAvatar, SectionLabel, Segment } from "@/components/kit";
import { startCall, useCallState } from "@/components/CallControls";
import type { TeamsCall, Trame } from "@/api";
import type { CallsFilter, PersonSuggestion } from "@/types";
import { callBackTarget, callDurationLabel, callLabel, filterCalls, groupCallsByDay, localIso, missedNoticesSince, missedSince } from "@/lib/calls";
import { callKind } from "@/lib/teamsActivity";
import { cn } from "@/lib/utils";

const FILTERS: { value: CallsFilter; label: string }[] = [
  { value: "all", label: "Tous" },
  { value: "missed", label: "Manqués" },
  { value: "incoming", label: "Reçus" },
  { value: "outgoing", label: "Passés" },
];

const timeOf = (iso: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "";
};

/**
 * Section Appels : passer un appel (une personne de Teams), l'historique des appels Teams par
 * jour (manqués, reçus, passés) avec Rappeler en audio ou en vidéo, et la conversation liée.
 * Le filtre choisi et la dernière visite sont enregistrés (config.json) ; la visite efface la
 * pastille des manqués sur le rail.
 */
export function Calls({ trame, onOpenConversation }: { trame: Trame; onOpenConversation: (threadId: string) => void }) {
  const [calls, setCalls] = useState<TeamsCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const call = useCallState();
  const filter = trame.callsFilter;
  const seen = useRef({ mark: trame.markCallsSeen, at: trame.callsSeenAt, notices: trame.state.missedCallNotices });
  seen.current = { mark: trame.markCallsSeen, at: trame.callsSeenAt, notices: trame.state.missedCallNotices };

  const load = useCallback(async () => {
    setLoading(true);
    const res = await trame.teamsActivity();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSupported(res.supported);
    setError(res.errors.calls);
    setCalls(res.calls);
    // Vu maintenant : les manqués d'avant ne comptent plus sur le rail. Enregistré seulement
    // quand un manqué est arrivé depuis la dernière visite (pas une écriture par relecture).
    const { mark, at, notices } = seen.current;
    if (!at || missedSince(res.calls, at) > 0 || missedNoticesSince(notices, at) > 0) mark(localIso());
  }, [trame.connected, trame.demoMode]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  // Un appel vient de se finir (ou une fenêtre d'appel de se fermer) : l'historique a changé.
  const wasBusy = useRef(false);
  useEffect(() => {
    const busy = Boolean(call.active || call.incoming);
    if (wasBusy.current && !busy) {
      const t = setTimeout(() => void load(), 4000);
      wasBusy.current = busy;
      return () => clearTimeout(t);
    }
    wasBusy.current = busy;
  }, [call.active, call.incoming, load]);

  const shown = useMemo(() => filterCalls(calls ?? [], filter, query), [calls, filter, query]);
  const days = useMemo(() => groupCallsByDay(shown), [shown]);
  const counts = useMemo(() => {
    const all = calls ?? [];
    return { all: all.length, missed: filterCalls(all, "missed").length, incoming: filterCalls(all, "incoming").length, outgoing: filterCalls(all, "outgoing").length };
  }, [calls]);

  return (
    <section aria-label="Appels" className="flex w-full max-w-6xl flex-col gap-5 pb-6">
      <PageHeader
        title="Appels"
        description="Tes appels Teams, passés et reçus dans Trame. L'appel s'ouvre dans une fenêtre Teams de Trame, avec ta session."
        actions={
          <IconAction label="Relire" hint="Relire l'historique des appels" disabled={loading} onClick={() => void load()}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </IconAction>
        }
      />

      <div className="grid items-start gap-x-8 gap-y-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="xl:col-start-2 xl:row-start-1">
        <NewCall trame={trame} />
      </div>

      <div className="flex min-w-0 flex-col gap-2 xl:col-start-1 xl:row-start-1">
        <div className="flex flex-wrap items-center gap-2">
          <Segment
            label="Filtrer les appels"
            value={filter}
            onChange={trame.setCallsFilter}
            options={FILTERS.map((f) => (counts[f.value] > 0 ? { ...f, count: counts[f.value] } : f))}
          />
          <ListSearch hotkey value={query} onChange={setQuery} placeholder="Rechercher une personne" label="Rechercher dans l'historique des appels" className="ml-auto w-full sm:w-60" />
        </div>

        {!supported ? (
          <EmptyState compact icon={PhoneOff} title="Historique indisponible">L'historique des appels se lit dans Teams intégré : vérifie-le dans Réglages › Connexions & APIs.</EmptyState>
        ) : calls === null ? (
          error ? <LoadState loading="" error={error} onRetry={() => void load()} /> : <ListSkeleton label="Lecture de l'historique des appels…" />
        ) : (
          <>
            {error && (
              <p role="status" className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
                <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden /> Historique incomplet : {error}
              </p>
            )}
            {days.length === 0 ? (
              query || filter !== "all"
                ? <EmptyState compact icon={SearchX} title="Aucun appel ne correspond">Change le filtre ou la recherche.</EmptyState>
                : <EmptyState compact icon={Phone} title="Aucun appel récent">Tes appels Teams apparaîtront ici.</EmptyState>
            ) : (
              days.map((d) => (
                <div key={d.day} className="flex flex-col">
                  <h2 className="sticky top-0 z-[1] bg-background px-2 pt-3 pb-1 text-xs font-semibold text-muted-foreground">{d.day}</h2>
                  <ul className="flex flex-col">
                    {d.calls.map((c, i) => (
                      <CallRow key={`${c.at}-${c.with}-${i}`} trame={trame} call={c} busy={Boolean(call.outgoing)} onOpenConversation={onOpenConversation} />
                    ))}
                  </ul>
                </div>
              ))
            )}
          </>
        )}
      </div>
      </div>
    </section>
  );
}

function CallRow({ trame, call, busy, onOpenConversation }: { trame: Trame; call: TeamsCall; busy: boolean; onOpenConversation: (threadId: string) => void }) {
  const who = call.with || "Correspondant inconnu";
  const target = callBackTarget(call);
  const Icon = call.missed ? PhoneMissed : call.direction === "outgoing" ? PhoneOutgoing : PhoneIncoming;
  const group = /group|meet|conference/i.test(call.callType);
  const details = [callLabel(call), callKind(call.callType), callDurationLabel(call.durationS)].filter(Boolean).join(" · ");
  const back = (video: boolean) => target && void startCall(trame, target, who, video);
  return (
    <li className="group flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-accent/60" data-call-row>
      {group ? (
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
          <Users className="size-4" />
        </span>
      ) : (
        <InitialsAvatar name={who} className="size-9" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-sm font-semibold", call.missed && "text-destructive")}>{who}</span>
        <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
          <Icon className={cn("size-3 shrink-0", call.missed && "text-destructive")} aria-hidden />
          <span className="truncate">{details}</span>
        </span>
      </div>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{timeOf(call.at)}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        {call.threadId && (
          <IconAction label={`Ouvrir la conversation avec ${who}`} hint="Ouvrir la conversation" onClick={() => onOpenConversation(call.threadId!)}>
            <MessagesSquare className="size-4" />
          </IconAction>
        )}
        <IconAction label={`Rappeler ${who} en audio`} hint={target ? "Rappeler (audio)" : "Correspondant inconnu : rappel impossible"} disabled={!target || busy} onClick={() => back(false)}>
          <Phone className="size-4" />
        </IconAction>
        <IconAction label={`Rappeler ${who} en vidéo`} hint={target ? "Rappeler (vidéo)" : "Correspondant inconnu : rappel impossible"} disabled={!target || busy} onClick={() => back(true)}>
          <Video className="size-4" />
        </IconAction>
      </div>
    </li>
  );
}

/** « Nouvel appel » : une personne de Teams (ou de l'entourage), puis audio ou vidéo. */
function NewCall({ trame }: { trame: Trame }) {
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PersonSuggestion[]>([]);
  const [picked, setPicked] = useState<PersonSuggestion | null>(null);
  const [open, setOpen] = useState(false);
  const call = useCallState();
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    if (picked || q.length < 2) {
      setPeople([]);
      return;
    }
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const res = await trame.searchPeople(q);
      if (n !== seq.current) return;
      if (!res.ok) {
        setPeople([]);
        toast.error("Recherche de personnes impossible", { description: res.error });
        return;
      }
      setPeople(res.people);
      setOpen(true);
    }, 200);
    return () => clearTimeout(t);
  }, [query, picked]);

  const choose = (p: PersonSuggestion) => {
    setPicked(p);
    setQuery(p.name);
    setOpen(false);
  };
  const go = (video: boolean) => {
    if (!picked) return;
    void startCall(trame, picked.threadId ? { threadId: picked.threadId } : { name: picked.name }, picked.name, video);
  };
  return (
    <section aria-label="Passer un appel" className="relative flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-4">
      <div className="w-full">
        <SectionLabel>Passer un appel</SectionLabel>
      </div>
      <div className="relative min-w-52 flex-1 basis-full sm:basis-0 xl:basis-full">
        <Phone aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(null);
          }}
          onFocus={() => people.length && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !picked && people[0]) {
              e.preventDefault();
              choose(people[0]);
            } else if (e.key === "Enter" && picked) {
              e.preventDefault();
              go(false);
            } else if (e.key === "Escape") setOpen(false);
          }}
          placeholder="Nom d'une personne"
          aria-label="Personne à appeler"
          role="combobox"
          aria-expanded={open && people.length > 0}
          aria-controls="new-call-people"
          className="rounded-full bg-background pr-3 pl-9"
        />
        {open && people.length > 0 && (
          <ul id="new-call-people" role="listbox" className="absolute top-full right-0 left-0 z-20 mt-1 max-h-72 overflow-auto rounded-xl border bg-popover p-1 shadow-lg">
            {people.map((p) => (
              <li key={`${p.name}-${p.source}`} role="option" aria-selected={false}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent">
                  <InitialsAvatar name={p.name} className="size-7" />
                  <span className="min-w-0 flex-1 truncate">
                    {p.name}
                    {(p.role || p.team) && <span className="text-muted-foreground"> · {[p.role, p.team].filter(Boolean).join(", ")}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button className="rounded-full xl:flex-1" disabled={!picked || Boolean(call.outgoing)} onClick={() => go(false)}>
        <Phone className="size-4" /> Audio
      </Button>
      <Button variant="outline" className="rounded-full xl:flex-1" disabled={!picked || Boolean(call.outgoing)} onClick={() => go(true)}>
        <Video className="size-4" /> Vidéo
      </Button>
    </section>
  );
}
