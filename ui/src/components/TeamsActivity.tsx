import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  AppWindow,
  AtSign,
  Bell,
  Bookmark,
  ChevronRight,
  Hash,
  Loader2,
  Lock,
  MessageCircle,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
  Reply,
  Search,
  SmilePlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InitialsAvatar } from "@/components/kit";
import { cn } from "@/lib/utils";
import { SavedMessage, Trame, TeamsActivityItem, TeamsActivityPlace, TeamsCall } from "@/api";
import { teamsEmoticonUrl } from "@/types";
import {
  ActionTone,
  ActivityRow,
  callKind,
  dayLabel,
  describeAction,
  groupReactions,
  peopleLabel,
  placeLabel,
  relativeTime,
  rowMatches,
  topPeople,
  whereOf,
} from "@/lib/teamsActivity";

type Filter = "all" | "mentions" | "reactions" | "calls" | "saved" | "apps";
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "Tout" },
  { key: "mentions", label: "Mentions et réponses" },
  { key: "reactions", label: "Réactions" },
  { key: "calls", label: "Appels" },
  { key: "apps", label: "Applications" },
  { key: "saved", label: "Enregistrés" },
];

/** « 14:05 » aujourd'hui, sinon « 27/11 14:05 ». */
export function activityTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? hm : `${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })} ${hm}`;
}

/** « 3 min 20 s », « 45 s ». */
export function callDuration(s: number): string {
  if (!s) return "";
  const m = Math.floor(s / 60);
  return m ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`;
}

const fullDate = (iso: string | null) => {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleString("fr-FR", { dateStyle: "full", timeStyle: "short" });
};

const isApp = (a: TeamsActivityItem) => a.place === "app" || describeAction(a).tone === "app";

/** Pastille de l'action, posée sur l'avatar : couleur et icône de ce qui s'est passé. */
const TONE: Record<ActionTone, string> = {
  mention: "bg-primary text-primary-foreground",
  reply: "bg-[oklch(0.55_0.2_293)] text-white",
  reaction: "bg-background ring-1 ring-border",
  app: "bg-[oklch(0.5_0.03_260)] text-white",
  missed: "bg-destructive text-white",
  call: "bg-success text-success-foreground",
  saved: "bg-warning text-warning-foreground",
  other: "bg-muted-foreground text-background",
};
/** Étiquette de l'action, même teinte en plus doux. */
const CHIP: Record<ActionTone, string> = {
  mention: "border-primary/30 bg-primary/10 text-primary",
  reply: "border-[oklch(0.55_0.2_293)]/30 bg-[oklch(0.55_0.2_293)]/10 text-[oklch(0.5_0.2_293)] dark:text-[oklch(0.78_0.13_293)]",
  reaction: "border-warning/30 bg-warning/10 text-foreground",
  app: "border-border bg-secondary text-foreground",
  missed: "border-destructive/30 bg-destructive/10 text-destructive",
  call: "border-success/30 bg-success/10 text-foreground",
  saved: "border-warning/30 bg-warning/10 text-foreground",
  other: "border-border bg-secondary text-muted-foreground",
};

/** Le volet « Activité » de Teams lu par Trame : mentions, réponses et réactions à tes messages,
 *  dans toutes les conversations, notifications d'applications et derniers appels. Chaque ligne
 *  dit l'action précise, le lieu (canal, réunion, groupe…) et l'application qui notifie. Un clic
 *  ouvre la conversation dans la liste (non suivie si elle n'y était pas). */
export function TeamsActivity({
  trame,
  open,
  onOpenChange,
  onOpened,
}: {
  trame: Trame;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpened: (threadId: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [activity, setActivity] = useState<TeamsActivityItem[]>([]);
  const [calls, setCalls] = useState<TeamsCall[]>([]);
  const [saved, setSaved] = useState<SavedMessage[]>([]);
  const [supported, setSupported] = useState(true);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void trame.teamsActivity().then((res) => {
      if (!alive) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSupported(res.supported);
      setActivity(res.activity);
      setCalls(res.calls);
    });
    void trame.savedMessages().then((res) => {
      if (alive && res.ok) setSaved(res.saved);
    });
    return () => {
      alive = false;
    };
  }, [open, round]);

  const counts = useMemo(
    () => ({
      all: activity.length + calls.length,
      mentions: activity.filter((a) => a.kind === "mention" || a.kind === "reply").length,
      reactions: activity.filter((a) => a.kind === "reaction").length,
      calls: calls.length,
      apps: activity.filter(isApp).length,
      saved: saved.length,
    }),
    [activity, calls, saved],
  );
  const missed = calls.filter((c) => c.missed).length;
  const busiest = useMemo(() => topPeople(activity.filter((a) => a.kind !== "other"), 4), [activity]);

  const rows = useMemo<ActivityRow[]>(() => {
    const keep = (a: TeamsActivityItem) =>
      filter === "all" ||
      (filter === "mentions" && (a.kind === "mention" || a.kind === "reply")) ||
      (filter === "reactions" && a.kind === "reaction") ||
      (filter === "apps" && isApp(a));
    const sorted = activity.filter(keep).sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
    const acts: ActivityRow[] = groupReactions(sorted).map(({ item, others }) => ({ type: "activity", at: item.at, item, others }));
    const cs: ActivityRow[] = filter === "all" || filter === "calls" ? calls.map((item) => ({ type: "call", at: item.at, item })) : [];
    // Les enregistrés gardent leur propre filtre : ce sont des messages choisis, pas du flux.
    const sv: ActivityRow[] = filter === "saved" ? saved.map((item) => ({ type: "saved", at: item.at, item })) : [];
    return [...acts, ...cs, ...sv].filter((r) => rowMatches(r, query)).sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  }, [activity, calls, saved, filter, query]);

  // Par jour : « Aujourd'hui », « Hier », « Lundi 24 novembre ».
  const days = useMemo(() => {
    const out: Array<{ label: string; rows: ActivityRow[] }> = [];
    for (const r of rows) {
      const label = dayLabel(r.at);
      const last = out[out.length - 1];
      if (last && last.label === label) last.rows.push(r);
      else out.push({ label, rows: [r] });
    }
    return out;
  }, [rows]);

  const choose = async (threadId: string | null) => {
    if (!threadId || opening) return;
    if (!trame.state.watchlist.some((w) => w.threadId === threadId)) {
      setOpening(threadId);
      const res = await trame.openOlder(threadId);
      setOpening(null);
      if (!res.ok) {
        toast.error("Conversation introuvable dans la liste de Teams", { description: res.error });
        return;
      }
    }
    onOpened(threadId);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !opening && onOpenChange(o)}>
      <DialogContent className="flex h-[min(46rem,calc(100dvh-4rem))] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="space-y-1 px-5 pt-5 pb-3">
          <div className="flex items-center gap-2 pr-8">
            <DialogTitle className="flex-1">Activité Teams</DialogTitle>
            <button
              type="button"
              onClick={() => setRound((n) => n + 1)}
              disabled={loading}
              aria-label="Relire l'activité"
              title="Relire l'activité"
              className="grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </button>
          </div>
          <DialogDescription>Qui t'a sollicité, où et comment : mentions, réponses, réactions, notifications d'applications, appels et messages enregistrés.</DialogDescription>
        </DialogHeader>

        {!loading && !error && counts.all > 0 && (
          <div className="mx-5 mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Résumé de l'activité">
            <Stat icon={<AtSign className="size-4" />} tone="mention" n={counts.mentions} label={counts.mentions > 1 ? "mentions" : "mention"} onClick={() => setFilter("mentions")} />
            <Stat icon={<SmilePlus className="size-4" />} tone="reaction" n={counts.reactions} label={counts.reactions > 1 ? "réactions" : "réaction"} onClick={() => setFilter("reactions")} />
            <Stat icon={<PhoneMissed className="size-4" />} tone="missed" n={missed} label={missed > 1 ? "appels manqués" : "appel manqué"} onClick={() => setFilter("calls")} />
            <Stat icon={<AppWindow className="size-4" />} tone="app" n={counts.apps} label={counts.apps > 1 ? "notifs d'apps" : "notif d'app"} onClick={() => setFilter("apps")} />
          </div>
        )}

        {filter === "all" && !query && busiest.length > 1 && (
          <div className="mx-5 mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>Te sollicitent le plus :</span>
            {busiest.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => setQuery(p.name)}
                className="inline-flex items-center gap-1.5 rounded-full border border-border py-0.5 pr-2 pl-0.5 text-foreground hover:bg-accent"
                title={`Voir l'activité de ${p.name}`}
              >
                <InitialsAvatar name={p.name} className="size-5 text-[9px]" />
                {p.name.split(" ")[0]}
                <span className="text-muted-foreground tabular-nums">{p.count}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2 px-5 pb-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtrer l'activité">
            {FILTERS.filter((f) => f.key !== "apps" || counts.apps > 0).map((f) => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs",
                  filter === f.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-accent",
                )}
              >
                {f.label}
                {f.key === "calls" && missed > 0 ? (
                  <span className={cn("tabular-nums", filter !== f.key && "text-destructive")}>({missed} manqué{missed > 1 ? "s" : ""})</span>
                ) : (
                  counts[f.key] > 0 && <span className={cn("tabular-nums", filter === f.key ? "opacity-80" : "text-muted-foreground")}>{counts[f.key]}</span>
                )}
              </button>
            ))}
          </div>
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Chercher une personne, une conversation, une application…"
              aria-label="Chercher dans l'activité"
              className="h-8 w-full rounded-lg border border-input bg-transparent pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            {query && (
              <button type="button" onClick={() => setQuery("")} aria-label="Effacer" className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-accent">
                <X className="size-3.5" />
              </button>
            )}
          </label>
        </div>

        {!supported && (
          <p className="mx-5 mb-3 flex gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="status">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>Le pilote Teams actuel ne sait pas lire l'activité de Teams.</span>
          </p>
        )}
        {error && (
          <p className="mx-5 mb-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm" role="alert">
            {error}
          </p>
        )}
        <div aria-label="Activité Teams" role="list" className="min-h-0 flex-1 overflow-y-auto border-t border-border px-2 pb-3">
          {loading && (
            <div role="listitem" className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Lecture de l'activité de Teams…
            </div>
          )}
          {!loading && supported && !error && rows.length === 0 && (
            <div role="listitem" className="px-3 py-6 text-center text-sm text-muted-foreground">
              {query ? `Rien pour « ${query} ».` : "Rien de récent ici."}
            </div>
          )}
          {!loading &&
            days.map((day) => (
              <section key={day.label} aria-label={day.label}>
                <h3 className="sticky top-0 z-10 bg-background/95 px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase backdrop-blur">
                  {day.label}
                </h3>
                {day.rows.map((r, i) => {
                  const threadId = r.item.threadId;
                  const busy = opening !== null && opening === threadId;
                  return (
                    <div role="listitem" key={`${r.type}-${r.at}-${i}`}>
                      <button
                        type="button"
                        onClick={() => void choose(threadId)}
                        disabled={!threadId || Boolean(opening)}
                        title={threadId ? "Ouvrir la conversation" : "Cette conversation ne s'ouvre pas dans Trame"}
                        className="group flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
                      >
                        {r.type === "activity" ? <ActivityRowView item={r.item} others={r.others} busy={busy} /> : r.type === "call" ? <CallRowView call={r.item} busy={busy} /> : <SavedRowView item={r.item} busy={busy} />}
                        <span className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
                          <time className="text-xs text-muted-foreground tabular-nums" dateTime={r.at ?? undefined} title={fullDate(r.at)}>
                            {relativeTime(r.at) || activityTime(r.at)}
                          </time>
                          {threadId && <ChevronRight className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </section>
            ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ icon, tone, n, label, onClick }: { icon: React.ReactNode; tone: ActionTone; n: number; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex items-center gap-2 rounded-xl border px-3 py-2 text-left hover:brightness-95", n ? CHIP[tone] : "border-border text-muted-foreground")}>
      {icon}
      <span className="min-w-0">
        <span className="block text-base leading-none font-semibold tabular-nums">{n}</span>
        <span className="block truncate text-[11px] opacity-80">{label}</span>
      </span>
    </button>
  );
}

/** Avatar de la personne (ou de l'application) et la pastille de l'action. */
function Badged({ name, app, badge, tone, stacked = [] }: { name: string; app?: boolean; badge: React.ReactNode; tone: ActionTone; stacked?: string[] }) {
  return (
    <span className="relative mt-0.5 shrink-0">
      {app ? (
        <span className="grid size-9 place-items-center rounded-lg bg-secondary text-sm font-semibold text-foreground" aria-hidden>
          {name ? name.trim().charAt(0).toUpperCase() : <AppWindow className="size-4" />}
        </span>
      ) : stacked.length ? (
        <span className="relative block size-9">
          <span className="absolute top-0 right-0 rounded-full ring-2 ring-background"><InitialsAvatar name={stacked[1] ?? ""} className="size-6 text-[9px]" /></span>
          <span className="absolute bottom-0 left-0 rounded-full ring-2 ring-background"><InitialsAvatar name={name} className="size-6 text-[9px]" /></span>
        </span>
      ) : (
        <InitialsAvatar name={name || "?"} />
      )}
      <span className={cn("absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full text-[11px] ring-2 ring-background", TONE[tone])}>{badge}</span>
    </span>
  );
}

/** L'emoji d'une réaction ; l'image de Teams pour ses émoticônes maison ; l'icône sinon. */
function ReactionGlyph({ item, className }: { item: TeamsActivityItem; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (item.emoji) return <span className={cn("leading-none", className)}>{item.emoji}</span>;
  if (item.reaction && !broken)
    return <img src={teamsEmoticonUrl(item.reaction)} alt={item.reaction} draggable={false} className={cn("size-3.5", className)} onError={() => setBroken(true)} />;
  return <SmilePlus className="size-3" />;
}

function PlaceIcon({ place, className }: { place: TeamsActivityPlace; className?: string }) {
  const Icon = place === "channel" ? Hash : place === "meeting" ? Video : place === "group" ? Users : place === "app" ? AppWindow : MessageCircle;
  return <Icon className={cn("size-3", className)} />;
}

function Chip({ tone, children, title }: { tone: ActionTone; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex max-w-full items-center gap-1 truncate rounded-md border px-1.5 py-px text-[11px] font-medium", CHIP[tone])}>
      {children}
    </span>
  );
}

function ActivityRowView({ item, others, busy }: { item: TeamsActivityItem; others: TeamsActivityItem[]; busy: boolean }) {
  const action = describeAction(item);
  const app = isApp(item);
  const people = [item.from, ...others.map((o) => o.from)];
  const many = new Set(people.filter(Boolean)).size > 1;
  const who = app ? item.app || item.from || "Application" : peopleLabel(people);
  const verb = many && item.kind === "reaction" ? "ont réagi à ton message" : action.verb;
  const where = whereOf(item);
  const place = placeLabel(item.place, item.members);
  // Emojis distincts du groupe : 👍❤️🔥.
  const reactions = [item, ...others].filter((r, i, all) => (r.emoji || r.reaction) && all.findIndex((x) => (x.emoji || x.reaction) === (r.emoji || r.reaction)) === i);
  const badge = busy ? (
    <Loader2 className="size-3 animate-spin" />
  ) : item.kind === "reaction" ? (
    <ReactionGlyph item={item} />
  ) : item.kind === "mention" ? (
    <AtSign className="size-3" />
  ) : item.kind === "reply" ? (
    <Reply className="size-3" />
  ) : app ? (
    <AppWindow className="size-3" />
  ) : (
    <Bell className="size-3" />
  );
  return (
    <>
      <Badged name={app ? item.app || item.from : item.from} app={app} badge={badge} tone={action.tone} stacked={many ? people : []} />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm leading-snug">
          <span className="font-semibold">{who}</span> <span className="text-muted-foreground">{verb}</span>
          {app && item.from && item.app && <span className="text-muted-foreground"> · de {item.from}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          <Chip tone={action.tone}>
            {item.kind === "reaction" && reactions.length > 0 ? (
              <span className="inline-flex items-center gap-0.5">
                {reactions.slice(0, 4).map((r, i) => (
                  <ReactionGlyph key={i} item={r} />
                ))}
              </span>
            ) : null}
            {action.label}
            {others.length > 0 && <span className="tabular-nums opacity-70">×{others.length + 1}</span>}
          </Chip>
          {(place || where) && !(app && where === who) && (
            <Chip tone="other" title={[place, where].filter(Boolean).join(" · ")}>
              {item.privateChannel ? <Lock className="size-3" /> : <PlaceIcon place={item.place} />}
              {where ? <span className="truncate">{where}</span> : place}
              {where && place && item.place !== "app" && <span className="opacity-70">· {place}</span>}
            </Chip>
          )}
          {!item.threadId && item.place !== "app" && <span className="text-[11px] text-muted-foreground">hors de ta liste</span>}
        </span>
        {item.preview && <span className="line-clamp-2 border-l-2 border-border pl-2 text-xs text-muted-foreground">{item.preview}</span>}
      </span>
    </>
  );
}

function SavedRowView({ item, busy }: { item: SavedMessage; busy: boolean }) {
  return (
    <>
      <Badged name={item.sender} badge={busy ? <Loader2 className="size-3 animate-spin" /> : <Bookmark className="size-3" />} tone="saved" />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm leading-snug">
          <span className="font-semibold">{item.sender || "Message enregistré"}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1">
          <Chip tone="saved">Enregistré</Chip>
          {item.conversation && (
            <Chip tone="other">
              <MessageCircle className="size-3" />
              <span className="truncate">{item.conversation}</span>
            </Chip>
          )}
        </span>
        {item.text && <span className="line-clamp-3 border-l-2 border-border pl-2 text-xs text-muted-foreground">{item.text}</span>}
      </span>
    </>
  );
}

function CallRowView({ call, busy }: { call: TeamsCall; busy: boolean }) {
  const who = call.with || "Correspondant inconnu";
  const tone: ActionTone = call.missed ? "missed" : "call";
  const verb = call.missed ? "a essayé de t'appeler" : call.direction === "outgoing" ? "· tu as appelé" : "t'a appelé";
  const length = callDuration(call.durationS);
  const kind = callKind(call.callType);
  const Icon = call.missed ? PhoneMissed : call.direction === "outgoing" ? PhoneOutgoing : call.durationS ? PhoneIncoming : Phone;
  return (
    <>
      <Badged name={who} badge={busy ? <Loader2 className="size-3 animate-spin" /> : <Icon className="size-3" />} tone={tone} />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm leading-snug">
          <span className={cn("font-semibold", call.missed && "text-destructive")}>{who}</span> <span className="text-muted-foreground">{verb}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1">
          <Chip tone={tone}>
            <Icon className="size-3" />
            {call.missed ? "Appel manqué" : call.direction === "outgoing" ? "Appel sortant" : "Appel entrant"}
          </Chip>
          {length && <Chip tone="other">{length}</Chip>}
          {kind && <Chip tone="other">{kind}</Chip>}
        </span>
      </span>
    </>
  );
}
