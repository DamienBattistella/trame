import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Info,
  Loader2,
  Lock,
  MapPin,
  MessagesSquare,
  RefreshCw,
  Repeat,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { CalendarEvent, Meeting } from "@/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { JoinMeeting } from "@/components/JoinMeeting";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { InitialsAvatar, Segment } from "@/components/kit";
import { MeetingReportAction, useMeetingReportTargets } from "@/components/MeetingReportAction";
import { ReportDialog } from "@/components/ReportDialog";
import { memory, type Fetch } from "@/components/Meetings";
import { cn } from "@/lib/utils";
import { useMedia } from "@/lib/useMedia";
import { useGoogleEvents } from "@/lib/useGoogleCalendar";
import { durationLabel, durationMinutes, fold, occurrences, shortPath, slotOf } from "@/lib/meetings";
import {
  addDays,
  byDay,
  canRequestMeetingReport,
  dayLabel,
  hourRange,
  isoDay,
  isoWeek,
  joinCalendar,
  meetingChatId,
  layoutDay,
  monthGrid,
  monthLabel,
  parseDay,
  rangeLabel,
  meetingPhase,
  relativeLabel,
  transcriptOffer,
  untimed,
  visibleDays,
  weekSpan,
  WEEKDAY_SHORT,
  type CalItem,
  type Placed,
} from "@/lib/calendar";
import type { ReportSession } from "@/types";

/** Hauteur d'une heure dans la grille : 64 px au moins, plus sur un écran haut, pour que la
 *  journée de travail tienne sans défiler (11 h visibles, 120 px par heure au plus). */
const HOUR = 64;
const HOUR_MAX = 120;
const FIT_HOURS = 11;
const LONG_WEEKDAY = new Intl.DateTimeFormat("fr-FR", { weekday: "long" });

/** Un bloc du calendrier : un événement de l'agenda, sa réunion lue, ou une réunion lue seule. */
type Item = CalItem<CalendarEvent, Meeting>;

type Tone = "saved" | "available" | "none" | "live" | "upcoming" | "personal" | "google";

/** L'agenda lu par semaine (lundi → événements), gardé le temps de la session. */
const agenda = new Map<string, CalendarEvent[]>();

/** Une couleur par état, pas par réunion : vert transcription enregistrée, violet Teams à récupérer,
 *  neutre sans transcription, pulsé en cours, pointillé à venir, effacé pour une absence ou un événement perso. */
const TONE: Record<Tone, { label: string; block: string; dot: string; title: string }> = {
  saved: {
    label: "Transcription enregistrée",
    block: "border-success/45 bg-success/12 hover:bg-success/18",
    dot: "bg-success",
    title: "text-success",
  },
  available: {
    label: "Transcription à récupérer",
    block: "border-teams/50 bg-teams/14 hover:bg-teams/20",
    dot: "bg-teams",
    title: "text-[color-mix(in_oklch,var(--teams)_55%,var(--foreground))]",
  },
  none: {
    label: "Sans transcription",
    block: "border-border bg-muted/50 hover:bg-muted",
    dot: "bg-muted-foreground/60",
    title: "text-foreground",
  },
  live: {
    label: "Réunion en cours",
    block: "border-teams/50 bg-teams/8 hover:bg-teams/14",
    dot: "bg-teams animate-pulse motion-reduce:animate-none",
    title: "text-foreground",
  },
  upcoming: {
    label: "À venir",
    block: "border-dashed border-teams/50 bg-transparent hover:bg-teams/10",
    dot: "border border-dashed border-teams bg-transparent",
    title: "text-foreground",
  },
  personal: {
    label: "Absence ou événement perso",
    block: "border-border/60 bg-muted/20 hover:bg-muted/45",
    dot: "bg-muted-foreground/25",
    title: "text-muted-foreground",
  },
  google: {
    label: "Google Agenda",
    block: "border-sky-600/45 bg-sky-500/12 hover:bg-sky-500/20 dark:border-sky-400/45",
    dot: "bg-sky-600 dark:bg-sky-400",
    title: "text-sky-800 dark:text-sky-200",
  },
};

const timeZone = (() => {
  try {
    return new Intl.DateTimeFormat("fr-FR", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
})();

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * Calendrier : l'agenda Teams de la semaine (ou d'un jour) en grille horaire, comme Teams ou
 * Outlook, avec les transcriptions des réunions lues rattachées à leur rendez-vous. La couleur
 * dit l'état de la transcription ; un clic ouvre le volet (transcription, détails, compte-rendu,
 * lien pour rejoindre). L'agenda est lu sur Graph dans la page Teams de Trame, sans rien y ouvrir ;
 * sans agenda (pilote sans Graph), restent les réunions lues, comme avant.
 */
export function Calendar({ trame, onOpenConversation, onGoogleSettings }: {
  trame: Trame;
  onOpenConversation: (threadId: string) => void;
  onGoogleSettings: () => void;
}) {
  // Conversation de réunion en cours d'ouverture (id Teams), pour le bouton de sa fiche.
  const [openingChat, setOpeningChat] = useState<string | null>(null);
  const [meetings, setMeetings] = useState<Meeting[] | null>(memory.meetings);
  const [fetches, setFetches] = useState<Record<string, Fetch>>(memory.fetches);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [anchor, setAnchor] = useState(() => new Date());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [report, setReport] = useState<ReportSession | null>(null);
  const [now, setNow] = useState(() => new Date());
  const view = trame.calendarView;
  const personal = trame.calendarPersonal;
  const wide = useMedia("(min-width: 80rem)");
  const span = useMemo(() => weekSpan(anchor), [anchor]);
  const outlookOn = trame.calendarSource !== "google";
  const googleOn = trame.calendarSource !== "outlook";
  const google = useGoogleEvents(trame, googleOn, span.start, span.end);
  const [events, setEvents] = useState<Record<string, CalendarEvent[]>>(() => Object.fromEntries(agenda));
  const [agendaState, setAgendaState] = useState<"idle" | "loading" | "unavailable">("idle");
  const [agendaError, setAgendaError] = useState<string | null>(null);
  const outlookRequest = useRef<{ week: string; token: symbol } | null>(null);
  const currentOutlookWeek = useRef<string | null>(null);
  currentOutlookWeek.current = outlookOn ? span.start : null;

  useEffect(() => {
    memory.meetings = meetings;
    memory.fetches = fetches;
  }, [meetings, fetches]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // Au premier affichage, la liste gardée sur le poste, comme dans Réunions.
  useEffect(() => {
    if (!outlookOn || memory.meetings) return;
    let active = true;
    void trame.knownMeetings().then((res) => {
      if (!active || !res.ok || res.meetings.length === 0 || memory.meetings) return;
      memory.readAt = res.readAt;
      memory.directory = res.directory;
      setMeetings(res.meetings);
    });
    return () => { active = false; };
  }, [outlookOn, trame.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // L'agenda de la semaine affichée : lu à l'arrivée sur une semaine, relu sur demande.
  const readAgenda = async (week: { start: string; end: string }) => {
    if (currentOutlookWeek.current !== week.start || outlookRequest.current?.week === week.start) return;
    const token = Symbol();
    outlookRequest.current = { week: week.start, token };
    setAgendaState("loading");
    setAgendaError(null);
    const res = await trame.calendar(week.start, week.end);
    if (outlookRequest.current?.token !== token) return;
    outlookRequest.current = null;
    if (currentOutlookWeek.current !== week.start) return;
    if (!res.ok) {
      // Pilote sans agenda : le calendrier montre les réunions lues, comme avant, sans alerte.
      setAgendaState(res.status === 501 ? "unavailable" : "idle");
      if (res.status !== 501) setAgendaError(res.error);
      return;
    }
    setAgendaState("idle");
    setAgendaError(null);
    agenda.set(week.start, res.events);
    setEvents((all) => ({ ...all, [week.start]: res.events }));
    memory.directory = res.directory;
    setMeetings(res.meetings);
  };
  useEffect(() => {
    if (!outlookOn) return;
    void readAgenda(span);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void readAgenda(span);
    }, 5 * 60_000);
    return () => {
      outlookRequest.current = null;
      window.clearInterval(timer);
    };
  }, [outlookOn, span.start, trame.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = async () => {
    setLoading(true);
    setError(null);
    const res = await trame.listMeetings();
    if (!res.ok) {
      await readAgenda(span);
      setLoading(false);
      setError({ message: res.error, status: res.status });
      return;
    }
    memory.readAt = new Date();
    memory.directory = res.directory;
    setMeetings(res.meetings);
    setFetches((f) => Object.fromEntries(Object.entries(f).filter(([, x]) => x.state === "error")));
    await readAgenda(span);
    setLoading(false);
  };

  const savedOf = (m: Meeting) => {
    const f = fetches[m.meetingId];
    return f?.state === "ok" ? { path: f.saved.path, name: f.saved.name } : m.saved;
  };
  const toneOf = (it: Item): Tone => {
    const m = it.meeting;
    if (m) {
      if (savedOf(m)) return "saved";
      if (meetingPhase(it, now) === "upcoming") return "upcoming";
      return m.transcript ? "available" : "none";
    }
    const e = it.event!;
    if (e.source === "google") return "google";
    if (e.showAs === "oof" || e.private || !e.online) return "personal";
    return e.ended ? "none" : e.started ? "live" : "upcoming";
  };

  const days = useMemo(() => visibleDays(anchor, view), [anchor, view]);
  const weekEvents = outlookOn ? events[span.start] ?? null : null;
  const items = useMemo(
    () => joinCalendar([...(weekEvents ?? []), ...(google.events ?? [])], outlookOn ? meetings ?? [] : [], personal),
    [weekEvents, meetings, personal, outlookOn, google.events],
  );
  const perDay = useMemo(() => byDay(items), [items]);
  const counts = useMemo(() => occurrences(meetings ?? []), [meetings]);
  const placedByDay = useMemo(() => days.map((d) => layoutDay(perDay.get(isoDay(d)) ?? [])), [days, perDay]);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const todayShown = days.some((d) => isoDay(d) === isoDay(now));
  // L'heure actuelle reste dans la grille quand aujourd'hui est affiché, même tôt le matin ou le soir.
  const range = useMemo(
    () => hourRange([...placedByDay.flat(), ...(todayShown ? [{ start: nowMinutes, end: nowMinutes + 30 }] : [])]),
    [placedByDay, todayShown, Math.floor(nowMinutes / 30)] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const allDay = days.map((d) => untimed(perDay.get(isoDay(d)) ?? []));
  const shownCount = placedByDay.reduce((n, p) => n + p.length, 0) + allDay.reduce((n, a) => n + a.length, 0);
  const latest = useMemo(
    () => (meetings ?? []).map((m) => m.date).filter((d): d is string => !!d).sort().pop() ?? null,
    [meetings]
  );

  const step = (dir: -1 | 1) => setAnchor((a) => addDays(a, dir * (view === "day" ? 1 : 7)));
  const today = isoDay(now);
  const onToday = days.some((d) => isoDay(d) === today);
  const refreshing = googleOn && google.loading || outlookOn && (loading || agendaState === "loading");
  const refreshLabel = googleOn ? "Actualiser les agendas affichés" : "Relire les réunions dans Teams";
  const refresh = () => {
    if (googleOn) google.refresh();
    if (outlookOn) {
      if (googleOn) void readAgenda(span);
      else void load();
    }
  };

  const fetchOne = async (m: Meeting) => {
    setFetches((f) => ({ ...f, [m.meetingId]: { state: "run" } }));
    const res = await trame.saveTranscript(m, memory.directory || undefined);
    if (!res.ok) {
      const kind = res.status === 404 ? "none" : res.status === 403 ? "denied" : "other";
      setFetches((f) => ({ ...f, [m.meetingId]: { state: "error", error: res.error, kind } }));
      toast.error("Transcription non récupérée", { description: res.error });
      return;
    }
    memory.directory = res.directory;
    setFetches((f) => ({ ...f, [m.meetingId]: { state: "ok", saved: res } }));
    setMeetings((ms) => ms?.map((x) => (x.meetingId === m.meetingId ? { ...x, transcript: true, organizer: res.organizer || x.organizer, saved: { path: res.path, name: res.name } } : x)) ?? ms);
    toast.success("Transcription enregistrée", { description: res.name, action: { label: "Ouvrir", onClick: () => void openFile(res.path) } });
  };
  const openFile = async (path: string, reveal = false) => {
    const res = await trame.openTranscript(path, reveal);
    if (!res.ok) toast.error(reveal ? "Fichier non affiché" : "Fichier non ouvert", { description: res.error });
  };
  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      toast.success("Chemin copié", { description: path });
    } catch {
      toast.error("Chemin non copié");
    }
  };
  const canReport = (it: Item, meeting: Meeting) => Boolean(savedOf(meeting)) || canRequestMeetingReport({
    ...meeting, date: it.date, start: it.start ?? meeting.start, end: it.end ?? meeting.end,
  }, now);
  const selectedItem = items.find((item) => item.key === selectedId);
  const selectedMeeting = selectedItem?.meeting;
  const reports = useMeetingReportTargets(trame, selectedItem && selectedMeeting && canReport(selectedItem, selectedMeeting)
    ? [{ meeting: selectedMeeting, path: savedOf(selectedMeeting)?.path }]
    : []);

  const openChat = async (chatId: string, title: string) => {
    if (openingChat) return;
    setOpeningChat(chatId);
    const res = await trame.openMeetingChat(chatId, title);
    setOpeningChat(null);
    if (!res.ok) {
      toast.error("Conversation non ouverte", { description: res.error });
      return;
    }
    setSelectedId(null);
    onOpenConversation(res.conversation.threadId);
  };

  const detail = (it: Item) => {
    const e = it.event;
    const chatId = meetingChatId(it);
    const chat = chatId ? (
      <Chip
        onClick={() => void openChat(chatId, it.title)}
        disabled={openingChat !== null}
        icon={openingChat === chatId ? <Loader2 className="size-3.5 animate-spin" /> : <MessagesSquare className="size-3.5" />}
      >
        Ouvrir la conversation
      </Chip>
    ) : null;
    const join = e?.online && e.joinUrl && !e.ended ? <JoinMeeting meeting={{ url: e.joinUrl, live: e.started }} /> : null;
    if (!it.meeting) return <EventCard item={it} event={e!} now={now} tone={toneOf(it)} join={join} chat={chat} onClose={() => setSelectedId(null)} />;
    const raw = it.meeting;
    // Le titre et le créneau de l'agenda quand il y en a un ; l'organisateur de l'agenda à défaut.
    const m: Meeting = { ...raw, title: it.title, date: it.date, start: it.start ?? raw.start, end: it.end ?? raw.end, organizer: raw.organizer || e?.organizer || "" };
    return (
      <MeetingCard
        meeting={m}
        now={now}
        tone={toneOf(it)}
        saved={savedOf(raw)}
        fetch={fetches[raw.meetingId]}
        repeats={counts.get(fold(raw.title)) ?? 1}
        recurring={Boolean(e?.recurring)}
        join={join}
        chat={chat}
        onClose={() => setSelectedId(null)}
        onFetch={() => void fetchOne(raw)}
        onOpen={(p) => void openFile(p)}
        onReveal={(p) => void openFile(p, true)}
        onCopy={(p) => void copyPath(p)}
        reportAction={canReport(it, raw) && (
          <MeetingReportAction key={raw.meetingId} trame={trame} meeting={raw} path={savedOf(raw)?.path}
            target={reports.targets[raw.meetingId]} blocked={reports.blocked} refresh={reports.refresh}
            disabled={fetches[raw.meetingId]?.state === "run"}
            onShowDetails={(session) => { setSelectedId(null); setReport(session); }} />
        )}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 pb-4">
      {report && <ReportDialog trame={trame} session={report} onClose={() => setReport(null)} />}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-lg font-semibold">Calendrier</h1>
        <span className="text-base text-muted-foreground first-letter:uppercase tabular-nums" aria-live="polite">
          {rangeLabel(days)}
        </span>
        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground tabular-nums">
          Semaine {isoWeek(days[0])}
        </span>
        <div className="flex-1" />
        <Segment
          label="Agendas affichés"
          value={trame.calendarSource}
          onChange={trame.setCalendarSource}
          options={[
            { value: "outlook", label: "Outlook" },
            { value: "google", label: "Google" },
            { value: "both", label: "Les deux" },
          ]}
        />
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => setAnchor(new Date())} disabled={onToday && view !== "day"}>
          Aujourd'hui
        </Button>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" className="rounded-full" aria-label={view === "day" ? "Jour précédent" : "Semaine précédente"} onClick={() => step(-1)}>
            <ChevronLeft className="size-4" />
          </Button>
          <Button variant="outline" size="icon-sm" className="rounded-full" aria-label={view === "day" ? "Jour suivant" : "Semaine suivante"} onClick={() => step(1)}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
        <Segment
          label="Vue du calendrier"
          value={view}
          onChange={trame.setCalendarView}
          options={[
            { value: "day", label: "Jour" },
            { value: "work_week", label: "Semaine de travail" },
            { value: "week", label: "Semaine" },
          ]}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label={refreshLabel} onClick={refresh} disabled={refreshing}>
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{refreshLabel}</TooltipContent>
        </Tooltip>
        {outlookOn && agendaState !== "unavailable" && (
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Switch size="sm" checked={personal} onCheckedChange={trame.setCalendarPersonal} />
            Absences et événements perso Outlook
          </label>
        )}
      </div>

      {outlookOn && error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">Réunions non relues : {error.message}</span>
          <Button variant="ghost" size="sm" className="h-7 rounded-full" onClick={load}>Réessayer</Button>
        </div>
      )}
      {outlookOn && agendaError && !error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/5 px-4 py-2.5 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          <span className="min-w-0 flex-1">Agenda Outlook non actualisé · {agendaError}</span>
          <Button variant="ghost" size="sm" className="h-7 rounded-full" onClick={() => void readAgenda(span)}>Réessayer</Button>
        </div>
      )}
      {googleOn && (google.error || (google.status && google.status.state !== "connected")) && (
        <div role={google.error ? "alert" : "status"} className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-2.5 text-sm">
          <span className="min-w-0 flex-1">
            {google.error ?? (google.status?.state === "connecting"
              ? "Autorisation Google Agenda en attente."
              : google.status?.error ?? "Connecte Google Agenda pour afficher ses événements.")}
          </span>
          {google.error && <Button variant="ghost" size="sm" onClick={google.refresh}>Réessayer</Button>}
          <Button variant="outline" size="sm" onClick={onGoogleSettings}>Réglages Google Agenda</Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-5">
        {wide && (
          <aside aria-label="Navigation du calendrier" className="flex w-60 shrink-0 flex-col gap-5 3xl:w-72">
            <MiniMonth anchor={anchor} days={days} today={today} busy={perDay} onPick={setAnchor} />
            <Legend personal={personal} outlook={outlookOn} google={googleOn} />
            {outlookOn && <p className="px-1 text-xs text-pretty text-muted-foreground">
              {agendaState === "unavailable"
                ? `Les réunions Teams que Trame a lues, terminées ou en cours. ${meetings ? "" : "Aucune liste lue pour l'instant."}`
                : "Ton agenda Outlook, avec les transcriptions Teams disponibles."}
            </p>}
          </aside>
        )}

        <section
          aria-label={`Agenda du ${rangeLabel(days)}`}
          aria-busy={refreshing}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-card"
        >
          <Grid
            days={days}
            today={today}
            now={now}
            range={range}
            placedByDay={placedByDay}
            allDay={allDay}
            selectedId={selectedId}
            toneOf={toneOf}
            onSelect={setSelectedId}
            detail={detail}
          />
          {shownCount === 0 && (outlookOn || google.loading || google.events !== null) && (
            <EmptyOverlay
              loading={outlookOn && (loading || agendaState === "loading" && weekEvents === null) || google.loading && google.events === null}
              listed={!outlookOn || meetings !== null || weekEvents !== null || google.events !== null}
              latest={outlookOn ? latest : null}
              teamsOnly={!googleOn}
              onLoad={load}
              onLatest={() => latest && setAnchor(parseDay(latest)!)}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function Grid({
  days,
  today,
  now,
  range,
  placedByDay,
  allDay,
  selectedId,
  toneOf,
  onSelect,
  detail,
}: {
  days: Date[];
  today: string;
  now: Date;
  range: { from: number; to: number };
  placedByDay: Placed<Item>[][];
  allDay: Item[][];
  selectedId: string | null;
  toneOf: (m: Item) => Tone;
  onSelect: (id: string | null) => void;
  detail: (m: Item) => React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const [hour, setHour] = useState(HOUR);
  const [measured, setMeasured] = useState(false);
  const fit = Math.min(range.to - range.from, FIT_HOURS);
  // La hauteur d'une heure suit la place disponible : mesurée avant le premier dessin, puis à
  // chaque redimensionnement de la vue.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const free = el.clientHeight - (header.current?.offsetHeight ?? 0);
      setHour(Math.max(HOUR, Math.min(HOUR_MAX, Math.floor(free / fit))));
      setMeasured(true);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  // Quand l'heure change de hauteur, l'heure en haut de la vue reste la même.
  const shownHour = useRef(hour);
  useLayoutEffect(() => {
    const el = scroller.current;
    const prev = shownHour.current;
    shownHour.current = hour;
    if (el && prev !== hour) el.scrollTop = (el.scrollTop * hour) / prev;
  }, [hour]);
  const hours = Array.from({ length: range.to - range.from }, (_, i) => range.from + i);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowTop = ((nowMinutes - range.from * 60) / 60) * hour;
  const nowVisible = days.some((d) => isoDay(d) === today) && nowMinutes >= range.from * 60 && nowMinutes <= range.to * 60;
  const cols = { gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` };
  const hasAllDay = allDay.some((a) => a.length > 0);

  // À l'ouverture et en changeant de période : l'heure actuelle, sinon la première réunion, un peu au-dessus.
  const firstKey = days.map(isoDay).join();
  const anyPlaced = placedByDay.some((p) => p.length > 0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = Math.min(...placedByDay.flat().map((p) => p.start), Infinity);
    const target = nowVisible ? nowMinutes : first === Infinity ? range.from * 60 : first;
    el.scrollTop = Math.max(0, ((target - range.from * 60) / 60) * hour - hour);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstKey, anyPlaced, measured]);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]">
      <div ref={header} className="sticky top-0 z-20 border-b bg-card">
        <div className="grid" style={cols}>
          <div className="flex items-end justify-end pr-2 pb-2 text-2xs text-muted-foreground 3xl:text-xs">{timeZone}</div>
          {days.map((d) => {
            const iso = isoDay(d);
            const isToday = iso === today;
            const weekend = d.getDay() === 0 || d.getDay() === 6;
            return (
              <div key={iso} className={cn("@container flex min-w-0 items-center gap-1.5 border-l px-2 py-2.5 lg:px-3", weekend && "text-muted-foreground")}>
                <span
                  className={cn(
                    "grid h-7 min-w-7 place-items-center rounded-full px-1 text-lg font-medium tabular-nums",
                    isToday && "bg-primary font-semibold text-primary-foreground"
                  )}
                  aria-current={isToday ? "date" : undefined}
                >
                  {d.getDate()}
                </span>
                {days.length === 1 ? (
                  <span className="truncate text-sm text-muted-foreground first-letter:uppercase">{dayLabel(d)}</span>
                ) : (
                  <>
                    {/* Le nom du jour en entier dès que la colonne le permet (grand écran). */}
                    <span className="truncate text-sm text-muted-foreground first-letter:uppercase @min-[9rem]:hidden">{WEEKDAY_SHORT[(d.getDay() + 6) % 7]}</span>
                    <span className="hidden truncate text-sm text-muted-foreground first-letter:uppercase @min-[9rem]:inline">{LONG_WEEKDAY.format(d)}</span>
                  </>
                )}
              </div>
            );
          })}
        </div>

        {hasAllDay && (
          <div className="grid border-t" style={cols}>
            <div className="flex items-center justify-end pr-2 text-2xs text-muted-foreground">Sans heure</div>
            {allDay.map((items, i) => (
              <div key={i} className="flex min-w-0 flex-col gap-1 border-l p-1">
                {items.map((m) => (
                  <EventPopover key={m.key} open={selectedId === m.key} onOpen={(o) => onSelect(o ? m.key : null)} detail={detail(m)}>
                    <button
                      type="button"
                      aria-label={m.event?.source === "google" ? `${m.title}, Google Agenda` : undefined}
                      className={cn("truncate rounded-md border px-2 py-1 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60", TONE[toneOf(m)].block, TONE[toneOf(m)].title)}
                    >
                      {m.title}
                    </button>
                  </EventPopover>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="relative grid" style={{ ...cols, height: hours.length * hour }}>
        <div className="relative">
          {hours.map((h, i) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-2xs text-muted-foreground tabular-nums 3xl:text-xs" style={{ top: i * hour }}>
              {i === 0 ? "" : `${pad(h)}:00`}
            </span>
          ))}
          {nowVisible && (
            <span
              className="absolute right-1 z-10 -translate-y-1/2 rounded-md bg-destructive px-1 text-2xs font-medium text-destructive-foreground tabular-nums"
              style={{ top: nowTop }}
            >
              {hhmm(nowMinutes)}
            </span>
          )}
        </div>
        {days.map((d, di) => {
          const iso = isoDay(d);
          const weekend = d.getDay() === 0 || d.getDay() === 6;
          return (
            <div key={iso} className={cn("relative border-l", weekend && "bg-muted/25")}>
              {hours.map((h, i) => (
                <div key={h} aria-hidden className={cn("absolute inset-x-0 border-t border-border/60", i === 0 && "border-t-0")} style={{ top: i * hour }} />
              ))}
              {placedByDay[di].map((p) => (
                <EventBlock
                  key={p.item.key}
                  placed={p}
                  from={range.from}
                  hour={hour}
                  tone={toneOf(p.item)}
                  selected={selectedId === p.item.key}
                  onSelect={(open) => onSelect(open ? p.item.key : null)}
                  detail={detail(p.item)}
                />
              ))}
              {nowVisible && iso === today && (
                <div aria-hidden className="pointer-events-none absolute inset-x-0 z-10" style={{ top: nowTop }}>
                  <span className="absolute -top-[5px] -left-[5px] size-2.5 rounded-full bg-destructive" />
                  <div className="h-0.5 bg-destructive" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Le volet s'ancre sur le bloc cliqué, à droite (à gauche s'il manque la place). */
function EventPopover({ open, onOpen, detail, children }: { open: boolean; onOpen: (open: boolean) => void; detail: React.ReactNode; children: React.ReactNode }) {
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={16}
        className="max-h-(--radix-popover-content-available-height) w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {detail}
      </PopoverContent>
    </Popover>
  );
}

function EventBlock({
  placed: p,
  from,
  hour,
  tone,
  selected,
  onSelect,
  detail,
}: {
  placed: Placed<Item>;
  from: number;
  hour: number;
  tone: Tone;
  selected: boolean;
  onSelect: (open: boolean) => void;
  detail: React.ReactNode;
}) {
  const m = p.item;
  const top = ((p.start - from * 60) / 60) * hour;
  const height = Math.max(((p.end - p.start) / 60) * hour - 3, 20);
  const short = height < 44;
  const { start, end } = slotOf(m);
  // Lieu, sinon organisation : une ligne de plus quand le bloc est assez haut et assez large.
  const where = m.event?.location || m.event?.organizer || m.meeting?.organizer || "";
  const style: React.CSSProperties = {
    top: top + 1,
    height,
    left: `calc(${(p.column / p.columns) * 100}% + 3px)`,
    width: `calc(${100 / p.columns}% - 6px)`,
  };
  return (
    <EventPopover open={selected} onOpen={onSelect} detail={detail}>
      <button
        type="button"
        style={style}
        aria-label={`${m.title}, ${start} à ${end}, ${TONE[tone].label.toLowerCase()}`}
        className={cn(
          "@container absolute z-[1] flex min-w-0 overflow-hidden rounded-lg border px-2 text-left outline-none transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60",
          short ? "items-center gap-1.5 py-0" : "flex-col py-1.5",
          TONE[tone].block,
          selected && "z-[2] border-2 shadow-md"
        )}
      >
        <span className={cn("flex min-w-0 items-center gap-1 truncate text-compact leading-tight font-medium @min-[10rem]:text-sm", TONE[tone].title)}>
          {m.event?.private && <Lock className="size-3 shrink-0" aria-label="Privé" />}
          <span className="truncate">{m.title}</span>
        </span>
        <span className="truncate text-xs leading-tight text-muted-foreground tabular-nums">
          {short ? start : `${start} à ${end}`}
        </span>
        {!short && height >= 60 && where && (
          <span className="mt-0.5 hidden min-w-0 items-center gap-1 truncate text-xs leading-tight text-muted-foreground @min-[8rem]:flex">
            {m.event?.location ? <MapPin className="size-3 shrink-0" /> : <Users className="size-3 shrink-0" />}
            <span className="truncate">{where}</span>
          </span>
        )}
        {!short && height > 76 && tone === "available" && (
          <span className="mt-auto flex items-center gap-1 truncate text-xs text-muted-foreground">
            <Download className="size-3 shrink-0" /> À récupérer
          </span>
        )}
        {!short && height > 76 && tone === "saved" && (
          <span className="mt-auto flex items-center gap-1 truncate text-xs text-muted-foreground">
            <FileText className="size-3 shrink-0" /> Transcription
          </span>
        )}
      </button>
    </EventPopover>
  );
}

function MeetingCard({
  meeting: m,
  now,
  tone,
  saved,
  fetch,
  repeats,
  recurring,
  join,
  chat,
  onClose,
  onFetch,
  onOpen,
  onReveal,
  onCopy,
  reportAction,
}: {
  meeting: Meeting;
  now: Date;
  tone: Tone;
  saved: { path: string; name: string } | null;
  fetch?: Fetch;
  repeats: number;
  recurring: boolean;
  join: React.ReactNode;
  chat: React.ReactNode;
  onClose: () => void;
  onFetch: () => void;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onCopy: (path: string) => void;
  reportAction: React.ReactNode;
}) {
  const { start, end } = slotOf(m);
  const day = parseDay(m.date);
  const duration = durationLabel(durationMinutes(start, end));
  const phase = meetingPhase(m, now);
  const relative = phase === "live" ? null : relativeLabel(m, now);
  const running = fetch?.state === "run";
  const got = fetch?.state === "ok" ? fetch.saved : null;
  const refused = fetch?.state === "error" ? fetch : null;
  const when = [day ? dayLabel(day) : m.when || "Date inconnue", start && end ? `${start} à ${end}` : null].filter(Boolean).join(", ");
  // Réunion de canal : sa transcription se lit sur Graph, que le fil du canal la signale ou non.
  const channel = m.threadId.startsWith("chan:");
  const offer = transcriptOffer(m, now);


  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-2.5 px-5 pt-4 pb-3">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium">
            <span className={cn("size-2 rounded-full", TONE[tone].dot)} /> {TONE[tone].label}
          </span>
          {relative && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">{relative}</span>}
          <div className="flex-1" />
          <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label="Fermer" onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>
        <h2 className="text-xl leading-snug font-semibold text-balance">{m.title}</h2>
        <p className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums first-letter:uppercase">
          <Clock className="size-4 shrink-0" />
          <span className="first-letter:uppercase">{when}</span>
          {duration && <span>· {duration}</span>}
        </p>
        <div className="flex items-center gap-2">
          {m.organizer ? (
            <>
              <InitialsAvatar name={m.organizer} className="size-7" />
              <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Organisée par {m.organizer}</span>
            </>
          ) : (
            <span className="min-w-0 flex-1 text-sm text-muted-foreground">Organisation connue une fois la transcription relue</span>
          )}
          {join}
        </div>
        {reportAction}
      </div>

      <Tabs defaultValue="transcript" className="gap-0">
        <TabsList variant="line" className="h-9 w-full justify-start gap-4 border-b px-5">
          <TabsTrigger value="transcript" className="flex-none px-0">
            <FileText /> Transcription
          </TabsTrigger>
          <TabsTrigger value="details" className="flex-none px-0">
            <Info /> Détails
          </TabsTrigger>
        </TabsList>

        <TabsContent value="transcript" className="flex flex-col gap-3 px-5 py-4">
          <div className="rounded-xl border bg-muted/40 p-4">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <FileText className="size-4 text-link" /> Transcription
              </span>
              {saved && <span className="text-xs text-muted-foreground">Sur ce poste</span>}
            </div>
            <p className="text-sm text-pretty text-muted-foreground">
              {running
                ? channel
                  ? "Trame lit la transcription sur Graph…"
                  : "Trame relit la transcription dans sa fenêtre Teams…"
                : saved
                  ? `Enregistrée en .vtt, prête pour un compte-rendu.`
                  : refused
                    ? refused.error
                    : phase === "upcoming"
                      ? "Réunion à venir : la transcription pourra être récupérée une fois la réunion terminée."
                      : m.transcript
                        ? "Disponible dans Teams, pas encore enregistrée sur ce poste."
                        : reportAction
                          ? "La génération du compte-rendu cherchera la transcription dans Teams."
                          : channel
                            ? "Réunion de canal : Trame peut chercher sa transcription sur Graph."
                            : "Teams n'a pas de transcription pour cette réunion."}
            </p>
          </div>

          {(saved || got) && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-sm">
              <Fact icon={<FileText className="size-4" />} label="Fichier" value={saved?.name ?? got?.name ?? ""} />
              {got && got.speakers.length > 0 && <Fact icon={<Users className="size-4" />} label="Intervenants" value={got.speakers.join(", ")} />}
              {saved && <Fact icon={<FolderOpen className="size-4" />} label="Dossier" value={shortPath(saved.path)} />}
            </dl>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {saved ? (
              <>
                <Chip onClick={() => onOpen(saved.path)} icon={<FileText className="size-3.5" />}>Ouvrir</Chip>
                <Chip onClick={() => onReveal(saved.path)} icon={<FolderOpen className="size-3.5" />}>Afficher dans le dossier</Chip>
                <Chip onClick={() => onCopy(saved.path)} icon={<Copy className="size-3.5" />}>Copier le chemin</Chip>
              </>
            ) : (
              (offer === "fetch" || offer === "search") &&
              refused?.kind !== "none" &&
              refused?.kind !== "denied" && (
                <Chip onClick={onFetch} disabled={running} icon={running ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}>
                  {running ? "Récupération…" : offer === "fetch" ? "Récupérer la transcription" : "Chercher la transcription"}
                </Chip>
              )
            )}
            {chat}
          </div>
        </TabsContent>

        <TabsContent value="details" className="px-5 py-4">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2.5 text-sm">
            <Fact icon={<CalendarClock className="size-4" />} label="Date" value={day ? dayLabel(day) + " " + day.getFullYear() : m.when || "Inconnue"} />
            {start && end && <Fact icon={<Clock className="size-4" />} label="Horaire" value={`${start} à ${end}${duration ? ` · ${duration}` : ""}`} />}
            <Fact icon={<Repeat className="size-4" />} label="Série" value={repeats > 1 ? `${repeats} occurrences dans la liste` : recurring ? "Réunion récurrente" : "Réunion ponctuelle"} />
            {m.chat && m.chat !== m.title && <Fact icon={<MessagesSquare className="size-4" />} label="Conversation" value={m.chat} />}
          </dl>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Le volet d'un événement de l'agenda sans réunion lue : à venir, jamais lancé, ou perso. */
function EventCard({ item, event: e, now, tone, join, chat, onClose }: { item: Item; event: CalendarEvent; now: Date; tone: Tone; join: React.ReactNode; chat: React.ReactNode; onClose: () => void }) {
  const day = parseDay(item.date);
  const duration = e.allDay ? "" : durationLabel(durationMinutes(e.start, e.end));
  const relative = e.allDay ? null : relativeLabel(item, now);
  const when = [day ? dayLabel(day) : "", e.allDay ? "toute la journée" : `${e.start} à ${e.end}`].filter(Boolean).join(", ");
  const status = e.source === "google"
    ? e.showAs === "oof" ? "Absence dans ton agenda Google." : null
    : e.showAs === "oof"
    ? "Absence dans ton agenda."
    : !e.online
      ? "Événement de ton agenda, sans réunion Teams."
      : !e.started
        ? "Réunion Teams à venir : sa transcription arrivera ici une fois la réunion terminée."
        : !e.ended
          ? "Réunion en cours."
          : "Aucun appel Teams terminé trouvé pour cette réunion : pas de transcription.";
  return (
    <div className="flex flex-col gap-2.5 px-5 pt-4 pb-4">
      <div className="flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium">
          <span className={cn("size-2 rounded-full", TONE[tone].dot)} /> {TONE[tone].label}
        </span>
        {relative && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">{relative}</span>}
        <div className="flex-1" />
        <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label="Fermer" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <h2 className="flex items-center gap-2 text-xl leading-snug font-semibold text-balance">
        {e.private && <Lock className="size-4 shrink-0 text-muted-foreground" aria-label="Privé" />}
        {item.title}
      </h2>
      <p className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
        <Clock className="size-4 shrink-0" />
        <span className="first-letter:uppercase">{when}</span>
        {duration && <span>· {duration}</span>}
      </p>
      {e.location && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <MapPin className="size-4 shrink-0" /> <span className="min-w-0 truncate">{e.location}</span>
        </p>
      )}
      {(e.organizer || join) && (
        <div className="flex items-center gap-2">
          {e.organizer ? (
            <>
              <InitialsAvatar name={e.organizer} className="size-7" />
              <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Organisée par {e.organizer}</span>
            </>
          ) : (
            <div className="flex-1" />
          )}
          {join}
        </div>
      )}
      {(status || e.recurring) && (
        <p className="rounded-xl border bg-muted/40 p-3 text-sm text-pretty text-muted-foreground">
          {[status, e.recurring ? "Événement récurrent." : null].filter(Boolean).join(" ")}
        </p>
      )}
      {chat && <div className="flex flex-wrap items-center gap-2">{chat}</div>}
    </div>
  );
}

function Fact({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <>
      <dt className="flex items-center gap-2 text-muted-foreground">
        {icon} {label}
      </dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}

function Chip({ icon, children, onClick, disabled }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-3 text-xs font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60"
    >
      {icon}
      {children}
    </button>
  );
}

function MiniMonth({
  anchor,
  days,
  today,
  busy,
  onPick,
}: {
  anchor: Date;
  days: Date[];
  today: string;
  busy: Map<string, Item[]>;
  onPick: (d: Date) => void;
}) {
  const [month, setMonth] = useState(() => new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  useEffect(() => setMonth(new Date(anchor.getFullYear(), anchor.getMonth(), 1)), [anchor]);
  const shown = new Set(days.map(isoDay));
  const grid = monthGrid(month);
  return (
    <div className="rounded-2xl border bg-card p-3">
      <div className="mb-2 flex items-center justify-between pl-1">
        <span className="text-sm font-medium first-letter:uppercase">{monthLabel(month)}</span>
        <div className="flex">
          <Button variant="ghost" size="icon-sm" className="size-7 rounded-full" aria-label="Mois précédent" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}>
            <ChevronLeft className="size-4" />
          </Button>
          <Button variant="ghost" size="icon-sm" className="size-7 rounded-full" aria-label="Mois suivant" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
      <div role="grid" aria-label={monthLabel(month)} className="grid grid-cols-7 gap-y-0.5 text-center text-xs">
        <div role="row" className="contents">
          {["L", "M", "M", "J", "V", "S", "D"].map((l, i) => (
            <span key={i} role="columnheader" aria-label={WEEKDAY_SHORT[i]} className="py-1 text-muted-foreground">{l}</span>
          ))}
        </div>
        {grid.map((week) => {
          const inView = week.some((d) => shown.has(isoDay(d)));
          return (
            <div key={isoDay(week[0])} role="row" className={cn("col-span-7 grid grid-cols-7 rounded-lg", inView && days.length > 1 && "bg-secondary")}>
              {week.map((d) => {
                const iso = isoDay(d);
                const out = d.getMonth() !== month.getMonth();
                const has = busy.has(iso);
                return (
                  <button
                    key={iso}
                    type="button"
                    role="gridcell"
                    aria-selected={shown.has(iso)}
                    aria-label={`${dayLabel(d)}${has ? `, ${busy.get(iso)!.length} événement${busy.get(iso)!.length > 1 ? "s" : ""}` : ""}`}
                    onClick={() => onPick(d)}
                    className={cn(
                      "relative mx-auto grid size-7 place-items-center rounded-full tabular-nums outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60",
                      out && "text-muted-foreground",
                      days.length === 1 && shown.has(iso) && "bg-secondary",
                      iso === today && "bg-primary font-semibold text-primary-foreground hover:bg-primary"
                    )}
                  >
                    {d.getDate()}
                    {has && iso !== today && <span aria-hidden className="absolute bottom-0.5 size-1 rounded-full bg-link" />}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Legend({ personal, outlook, google }: { personal: boolean; outlook: boolean; google: boolean }) {
  const tones = (Object.keys(TONE) as Tone[])
    .filter((tone) => tone === "google" ? google : outlook && (personal || tone !== "personal"));
  return (
    <ul className="flex flex-col gap-2 px-1 text-xs text-muted-foreground" aria-label="Légende">
      {tones.map((t) => (
        <li key={t} className="flex items-center gap-2">
          <span className={cn("size-2.5 rounded-sm", TONE[t].dot)} /> {TONE[t].label}
        </li>
      ))}
    </ul>
  );
}

function EmptyOverlay({
  loading,
  listed,
  latest,
  teamsOnly,
  onLoad,
  onLatest,
}: {
  loading: boolean;
  listed: boolean;
  latest: string | null;
  teamsOnly: boolean;
  onLoad: () => void;
  onLatest: () => void;
}) {
  const latestDay = parseDay(latest);
  return (
    <div className="pointer-events-none absolute inset-0 top-14 grid place-items-center p-6">
      <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-2 rounded-2xl border bg-card/95 px-6 py-6 text-center shadow-sm">
        <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          {loading ? <Loader2 className="size-5 animate-spin" /> : <CalendarClock className="size-5" />}
        </span>
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {teamsOnly ? "Trame lit ton agenda et tes réunions dans Teams…" : "Trame lit les agendas sélectionnés…"}
          </p>
        ) : !listed ? (
          <>
            <div className="text-sm font-medium">Tes réunions ne sont pas encore lues</div>
            <p className="text-sm text-pretty text-muted-foreground">
              Trame ouvre tes conversations de réunion récentes dans sa fenêtre Teams, en lecture seule, pour les placer ici.
            </p>
            <Button className="mt-2 rounded-full" onClick={onLoad}>Chercher mes réunions</Button>
          </>
        ) : (
          <>
            <div className="text-sm font-medium">Aucun événement sur cette période</div>
            {latestDay ? (
              <Button variant="outline" className="mt-2 rounded-full" onClick={onLatest}>
                Aller à la dernière ({dayLabel(latestDay)})
              </Button>
            ) : teamsOnly ? (
              <p className="text-sm text-pretty text-muted-foreground">Trame ne connaît que les réunions qu'il a lues dans Teams.</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
