import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessagesSquare, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, RefreshCw, Search, Users, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { InitialsAvatar } from "@/components/kit";
import { startCall, useCallState } from "@/components/CallControls";
import type { TeamsCall, Trame } from "@/api";
import type { CallsFilter, PersonSuggestion } from "@/types";
import { callBackTarget, callDurationLabel, callLabel, filterCalls, groupCallsByDay, localIso, missedNoticesSince, missedSince } from "@/lib/calls";
import { callKind } from "@/lib/teamsActivity";
import { cn } from "@/lib/utils";

const FILTERS: { key: CallsFilter; label: string }[] = [
  { key: "all", label: "Tous" },
  { key: "missed", label: "Manqués" },
  { key: "incoming", label: "Reçus" },
  { key: "outgoing", label: "Passés" },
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
    <section aria-labelledby="calls-title" className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="calls-title" className="text-xl font-semibold tracking-tight">Appels</h2>
          <p className="text-sm text-muted-foreground">Tes appels Teams, passés et reçus dans Trame. L'appel s'ouvre dans une fenêtre Teams de Trame, avec ta session.</p>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground" aria-label="Relire l'historique des appels" disabled={loading} onClick={() => void load()}>
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Relire l'historique</TooltipContent>
        </Tooltip>
      </header>

      <NewCall trame={trame} />

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filtrer les appels">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => trame.setCallsFilter(f.key)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs",
                filter === f.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-accent",
              )}
            >
              {f.label}
              {counts[f.key] > 0 && (
                <span className={cn("tabular-nums", filter === f.key ? "opacity-80" : f.key === "missed" ? "text-destructive" : "text-muted-foreground")}>{counts[f.key]}</span>
              )}
            </button>
          ))}
          <label className="relative ml-auto block w-full sm:w-56">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Chercher une personne"
              aria-label="Chercher dans l'historique des appels"
              className="h-8 w-full rounded-lg border border-input bg-transparent pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            {query && (
              <button type="button" onClick={() => setQuery("")} aria-label="Effacer" className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-accent">
                <X className="size-3.5" />
              </button>
            )}
          </label>
        </div>

        {!supported ? (
          <Empty title="Historique indisponible" body="L'historique des appels se lit dans Teams intégré : vérifie-le dans Réglages › Connexions & APIs." />
        ) : calls === null ? (
          error ? <Empty title="Historique illisible" body={error} /> : <Empty title="Lecture de l'historique…" body="" />
        ) : (
          <>
            {error && <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">Historique incomplet : {error}</p>}
            {days.length === 0 ? (
              <Empty title={query || filter !== "all" ? "Aucun appel ne correspond" : "Aucun appel récent"} body={query || filter !== "all" ? "Change le filtre ou la recherche." : "Tes appels Teams apparaîtront ici."} />
            ) : (
              days.map((d) => (
                <div key={d.day} className="flex flex-col">
                  <h3 className="sticky top-0 z-[1] bg-background/95 py-1.5 text-xs font-medium text-muted-foreground backdrop-blur">{d.day}</h3>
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
    </section>
  );
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-2xl border border-dashed px-6 py-10 text-center">
      <Phone className="mb-1 size-6 text-muted-foreground" aria-hidden />
      <p className="font-medium">{title}</p>
      {body && <p className="max-w-sm text-sm text-muted-foreground">{body}</p>}
    </div>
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
    <li className="group flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-accent/50" data-call-row>
      {group ? (
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
          <Users className="size-4" />
        </span>
      ) : (
        <InitialsAvatar name={who} className="size-9" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate font-medium", call.missed && "text-destructive")}>{who}</span>
        <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
          <Icon className={cn("size-3 shrink-0", call.missed && "text-destructive")} aria-hidden />
          <span className="truncate">{details}</span>
        </span>
      </div>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{timeOf(call.at)}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        {call.threadId && (
          <RowAction label={`Ouvrir la conversation avec ${who}`} hint="Ouvrir la conversation" onClick={() => onOpenConversation(call.threadId!)}>
            <MessagesSquare className="size-4" />
          </RowAction>
        )}
        <RowAction label={`Rappeler ${who} en audio`} hint={target ? "Rappeler (audio)" : "Correspondant inconnu : rappel impossible"} disabled={!target || busy} onClick={() => back(false)}>
          <Phone className="size-4" />
        </RowAction>
        <RowAction label={`Rappeler ${who} en vidéo`} hint={target ? "Rappeler (vidéo)" : "Correspondant inconnu : rappel impossible"} disabled={!target || busy} onClick={() => back(true)}>
          <Video className="size-4" />
        </RowAction>
      </div>
    </li>
  );
}

function RowAction({ label, hint, disabled, onClick, children }: { label: string; hint: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground hover:text-foreground" aria-label={label} disabled={disabled} onClick={onClick}>
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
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
    <div className="relative flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3">
      <label className="relative min-w-0 flex-1">
        <Phone className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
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
          placeholder="Appeler quelqu'un : tape un nom"
          aria-label="Personne à appeler"
          role="combobox"
          aria-expanded={open && people.length > 0}
          aria-controls="new-call-people"
          className="h-9 w-full rounded-xl border border-input bg-background pr-3 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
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
      </label>
      <Button className="rounded-full" disabled={!picked || Boolean(call.outgoing)} onClick={() => go(false)}>
        <Phone className="size-4" /> Audio
      </Button>
      <Button variant="outline" className="rounded-full" disabled={!picked || Boolean(call.outgoing)} onClick={() => go(true)}>
        <Video className="size-4" /> Vidéo
      </Button>
    </div>
  );
}
