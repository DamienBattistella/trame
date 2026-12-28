import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAgentContext, useAgentScreen } from "@/lib/agentContext";
import {
  AlertTriangle,
  BookCheck,
  BookDashed,
  CalendarClock,
  CalendarPlus,
  CalendarX,
  Check,
  ClipboardList,
  CircleHelp,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  FolderOpen,
  GitPullRequest,
  House,
  Info,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  MessagesSquare,
  NotebookPen,
  Pencil,
  RefreshCw,
  Repeat,
  SlidersHorizontal,
  Trash2,
  Users,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { Result, Trame } from "@/api";
import type { CalendarCategory, CalendarDeleteScope, CalendarEvent, MailMessage, Meeting, MeetingAnswer, MeetingResponse, ThreadMessage } from "@/types";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/IconAction";
import { Chip } from "@/components/Chip";
import { MeetingBrief } from "@/components/MeetingBrief";
import { briefTargetOf } from "@/lib/meetingBrief";
import { PageHeader } from "@/components/PageHeader";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { CategoryDot, NewEvent, guestsOf, type NewEventSlot } from "@/components/NewEvent";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { JoinMeeting } from "@/components/JoinMeeting";
import { joinMeeting } from "@/components/CallControls";
import { meetingUrl } from "@/lib/meeting";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InitialsAvatar, Segment } from "@/components/kit";
import { MeetingReportAction, useMeetingReportTargets } from "@/components/MeetingReportAction";
import { MailRichBody } from "@/components/MailRichBody";
import { MessageText } from "@/components/MessageText";
import { ReportDialog } from "@/components/ReportDialog";
import { memory, RepoReportBadge, type Fetch } from "@/components/Meetings";
import { cn } from "@/lib/utils";
import { openExternal } from "@/desktop";
import { mailWatchState, READ_MS, setMailInbox, subscribeMailWatch } from "@/lib/mailWatch";
import { useMedia } from "@/lib/useMedia";
import { useGoogleEvents } from "@/lib/useGoogleCalendar";
import { DELETE_SCOPES, deleteRefusal, guestCount } from "@/lib/calendarDelete";
import { isDeleteEventKey } from "@/lib/shortcuts";
import { ANSWERS, rsvpDone, rsvpFailed } from "@/lib/mailMeeting";
import { Rsvp } from "@/components/Rsvp";
import { durationLabel, durationMinutes, fold, occurrences, shortPath, slotOf } from "@/lib/meetings";
import {
  addDays,
  byDay,
  canRequestMeetingReport,
  crState,
  previousOccurrence,
  relatedMails,
  threadDigest,
  dayLabel,
  eventMark,
  hourRange,
  isoDay,
  isoWeek,
  slotFromDrag,
  nextSlot,
  splitAbsences,
  workPlace,
  type DayAbsence,
  joinState,
  joinCalendar,
  meetingChatId,
  foldDay,
  layoutDay,
  MARK_LABEL,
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
  type CrState,
  type EventMark,
  type Fold,
  type Placed,
} from "@/lib/calendar";
import type { MeetingReportsIndex, RepoReport, ReportSession } from "@/types";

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
let agentCalendarRevision = 0;

/** Une couleur par état, pas par réunion : vert transcription enregistrée, violet Teams à récupérer,
 *  neutre sans transcription, pulsé en cours, pointillé à venir, effacé pour une absence ou un événement perso. */
const TONE: Record<Tone, { label: string; block: string; dot: string; title: string }> = {
  google: {
    label: "Google Agenda",
    block: "border-sky-600/45 bg-sky-500/12 hover:bg-sky-500/20 dark:border-sky-400/45",
    dot: "bg-sky-600 dark:bg-sky-400",
    title: "text-sky-800 dark:text-sky-200",
  },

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
  const [contextId, setContextId] = useState<string | null>(null);
  const agent = useAgentContext();
  const [report, setReport] = useState<ReportSession | null>(null);
  // « Nouvelle réunion » : le créneau choisi (clic, glissé ou bouton) ; null, dialogue fermé.
  const [newSlot, setNewSlot] = useState<NewEventSlot | null>(null);
  const [categoryResult, setCategoryResult] = useState<Result<{ categories: CalendarCategory[] }> | null>(null);
  const [categoryRefresh, setCategoryRefresh] = useState(0);
  const [cancelling, setCancelling] = useState<CalendarEvent | null>(null);
  const [now, setNow] = useState(() => new Date());
  const view = trame.calendarView;
  const personal = trame.calendarPersonal;
  const wide = useMedia(agent?.docked ? "(min-width: 111rem)" : "(min-width: 80rem)");
  const span = useMemo(() => weekSpan(anchor), [anchor]);
  const outlookOn = trame.calendarSource !== "google";
  const googleOn = trame.calendarSource !== "outlook";
  const google = useGoogleEvents(trame, googleOn, span.start, span.end);
  const [events, setEvents] = useState<Record<string, CalendarEvent[]>>(() => Object.fromEntries(agenda));
  const [agendaState, setAgendaState] = useState<"idle" | "loading" | "unavailable">("idle");
  const [agendaError, setAgendaError] = useState<string | null>(null);
  const agendaRequest = useRef(0);

  useEffect(() => {
    if (!outlookOn) return;
    let active = true;
    setCategoryResult(null);
    void trame.calendarCategories().then((result) => {
      if (active) setCategoryResult(result);
    });
    return () => { active = false; };
  }, [outlookOn, trame.connected, trame.demoMode, trame.mailSource, categoryRefresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const categoryColors = useMemo(() => new Map(
    categoryResult?.ok ? categoryResult.categories.map(({ name, color }) => [name, color]) : [],
  ), [categoryResult]);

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
    void trame.knownMeetings().then((res) => {
      if (!res.ok || res.meetings.length === 0 || memory.meetings) return;
      memory.readAt = res.readAt;
      memory.directory = res.directory;
      setMeetings(res.meetings);
    });
  }, [outlookOn]); // eslint-disable-line react-hooks/exhaustive-deps

  // L'agenda de la semaine affichée : lu à l'arrivée sur une semaine, relu sur demande.
  const readAgenda = async (week: { start: string; end: string }) => {
    const request = ++agendaRequest.current;
    const revision = trame.agentCalendarRevision;
    setAgendaState("loading");
    const res = await trame.calendar(week.start, week.end);
    if (request !== agendaRequest.current || revision !== agentCalendarRevision) return;
    if (!res.ok) {
      // Pilote sans agenda : le calendrier montre les réunions lues, comme avant, sans alerte.
      setAgendaState(res.status === 501 ? "unavailable" : "idle");
      if (res.status !== 501) setAgendaError(res.error);
      return;
    }
    setAgendaState("idle");
    setAgendaError(null);
    // L'agenda et les réunions lues avec lui vont ensemble dans le cache du module : si l'écran a
    // été quitté pendant la lecture, le retour retrouve les deux (et non un agenda sans réunions).
    agenda.set(week.start, res.events);
    memory.meetings = res.meetings;
    memory.directory = res.directory;
    setEvents((all) => ({ ...all, [week.start]: res.events }));
    setMeetings(res.meetings);
  };
  useEffect(() => {
    if (!outlookOn) return;
    if (agentCalendarRevision !== trame.agentCalendarRevision) {
      agentCalendarRevision = trame.agentCalendarRevision;
      agenda.clear();
      setEvents({});
    }
    void readAgenda(span);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void readAgenda(span);
    }, 5 * 60_000);
    return () => {
      agendaRequest.current += 1;
      window.clearInterval(timer);
    };
  }, [outlookOn, span.start, trame.connected, trame.agentCalendarRevision]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = async () => {
    setCategoryRefresh((count) => count + 1);
    setLoading(true);
    setError(null);
    const res = await trame.listMeetings();
    if (!res.ok) {
      setLoading(false);
      setError({ message: res.error, status: res.status });
      return;
    }
    memory.readAt = new Date();
    memory.directory = res.directory;
    memory.meetings = res.meetings;
    setMeetings(res.meetings);
    setFetches((f) => Object.fromEntries(Object.entries(f).filter(([, x]) => x.state === "error")));
    if (agendaState !== "unavailable") await readAgenda(span);
    setLoading(false);
  };

  // Les comptes-rendus des dépôts GitHub, comme dans Réunions : relus à chaque nouvelle liste
  // et après chaque compte-rendu généré.
  const [crIndex, setCrIndex] = useState<MeetingReportsIndex | null>(memory.crIndex);
  const githubReady = trame.githubStatus?.loggedIn;
  const reportNotice = trame.state.reportNotices[0]?.id;
  const crKey = useMemo(() => (meetings ?? []).map((m) => `${m.meetingId}@${m.date ?? ""}`).join("|"), [meetings]);
  useEffect(() => {
    if (!githubReady || !meetings?.length) return;
    let live = true;
    void trame.githubMeetingReports(meetings.map((m) => ({ meetingId: m.meetingId, title: m.title, date: m.date }))).then((res) => {
      if (!live || !res.ok) return;
      const index = { repos: res.repos, results: res.results, reason: res.reason };
      memory.crIndex = index;
      setCrIndex(index);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crKey, githubReady, reportNotice]);
  // Dépôts réellement fouillés : sinon, on ne prétend pas qu'un compte-rendu manque.
  const crSearched = Boolean(githubReady && crIndex && !crIndex.reason && crIndex.repos.length);
  // « Préparer » : la boîte mail partagée avec la veille et la section Mails (une lecture toutes les
  // 3 min au plus), relue à l'ouverture de « Préparer » si elle est trop vieille.
  const inbox = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().inbox);
  const [mailState, setMailState] = useState<"idle" | "loading" | "unavailable">("idle");
  const readInbox = async () => {
    const w = mailWatchState();
    if (mailState === "loading" || (w.inbox && Date.now() - w.readAt < READ_MS)) return;
    setMailState("loading");
    const gen = w.gen;
    const res = await trame.mailInbox();
    if (res.ok) setMailInbox(res.messages, res.me, res.canSend, gen);
    setMailState(res.ok || mailWatchState().inbox ? "idle" : "unavailable");
  };
  // Le fil Teams de la réunion, lu seulement à la demande : le lire ouvre la conversation dans
  // la fenêtre Teams (sans rien y écrire). Gardé par réunion le temps de la session.
  const [threads, setThreads] = useState<Record<string, ThreadRead>>(() => Object.fromEntries(threadReads));
  const readThread = async (chatId: string) => {
    const put = (r: ThreadRead) => {
      threadReads.set(chatId, r);
      setThreads((all) => ({ ...all, [chatId]: r }));
    };
    put({ state: "loading" });
    const res = await trame.threadMessages(`title-${chatId}`, true, 15);
    if (res.ok) put({ state: "ok", messages: res.messages });
    else put({ state: "error", error: res.status === 404 ? "Teams ne montre pas encore ce fil : ouvre la conversation." : res.error });
  };
  const prepareOf = (it: Item) => {
    const e = it.event;
    if (!e || e.ended || e.cancelled || e.showAs === "oof" || e.private) return null;
    const chatId = meetingChatId(it);
    const previous = previousOccurrence(it, meetings ?? [], now);
    const saved = previous ? savedOf(previous) : null;
    const target = briefTargetOf(it);
    return (
      <Prepare
        key={it.key}
        brief={target ? <MeetingBrief trame={trame} target={target} /> : null}
        onOpen={() => void readInbox()}
        previous={previous}
        cr={previous ? crState({ event: null, meeting: previous }, crIndex?.results[previous.meetingId], crSearched, Boolean(saved), now) : null}
        crReport={previous ? crIndex?.results[previous.meetingId]?.match ?? null : null}
        saved={saved}
        onOpenFile={(path) => void openFile(path)}
        mails={inbox ? relatedMails(it.title, inbox, now) : null}
        mailState={mailState}
        thread={chatId ? threads[chatId] ?? { state: "idle" } : null}
        onReadThread={() => chatId && void readThread(chatId)}
      />
    );
  };

  const crOf = (it: Item): CrState | null =>
    crState(it, it.meeting ? crIndex?.results[it.meeting.meetingId] : undefined, crSearched, Boolean(it.meeting && savedOf(it.meeting)), now);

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
  // Les absences horaires passent en fond de colonne ; le lieu de travail se lit dans l'agenda
  // complet (même quand les événements perso sont masqués), comme l'icône de Teams.
  const splitByDay = useMemo(() => days.map((d) => splitAbsences(perDay.get(isoDay(d)) ?? [])), [days, perDay]);
  const placedByDay = useMemo(() => splitByDay.map((x) => layoutDay(x.rest)), [splitByDay]);
  const absences = splitByDay.map((x) => x.absence);
  const places = days.map((d) => workPlace((weekEvents ?? []).filter((e) => e.date === isoDay(d))));
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const todayShown = days.some((d) => isoDay(d) === isoDay(now));
  // L'heure actuelle reste dans la grille quand aujourd'hui est affiché, même tôt le matin ou le soir.
  const range = useMemo(
    () => hourRange([...placedByDay.flat(), ...(todayShown ? [{ start: nowMinutes, end: nowMinutes + 30 }] : [])]),
    [placedByDay, todayShown, Math.floor(nowMinutes / 30)] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const allDay = splitByDay.map((x) => untimed(x.rest));
  const shownCount = placedByDay.reduce((n, p) => n + p.length, 0) + allDay.reduce((n, a) => n + a.length, 0);
  const latest = useMemo(
    () => (meetings ?? []).map((m) => m.date).filter((d): d is string => !!d).sort().pop() ?? null,
    [meetings]
  );

  const step = (dir: -1 | 1) => setAnchor((a) => addDays(a, dir * (view === "day" ? 1 : 7)));
  const today = isoDay(now);
  const onToday = days.some((d) => isoDay(d) === today);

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
  const visible = days.flatMap((day) => perDay.get(isoDay(day)) ?? []);
  const displayed = visible.filter((item) => item.event?.source !== "google");
  const eventContext = displayed.find((item) => item.key === contextId);
  const period = rangeLabel(days);
  const slot = (item: Item) => [item.event?.private ? "Événement privé" : item.title, item.date,
    item.start ?? "Journée entière", item.end, item.event?.cancelled ? "Annulé" : item.event?.showAs,
  ].filter(Boolean).join(" · ");
  const activeEvent = eventContext?.event;
  const missingSlots = agendaState !== "idle" || Boolean(agendaError) || !weekEvents || !personal || displayed.length > 60;
  useAgentScreen({
    section: "calendar",
    label: activeEvent?.private ? "Événement privé" : eventContext?.title || `Calendrier · ${period}`,
    meetingId: activeEvent?.private ? undefined : eventContext?.meeting?.meetingId,
    text: [`Période affichée dans le calendrier Teams : ${period}`,
      missingSlots ? "La liste est partielle : elle ne suffit pas à confirmer un créneau libre." : "Créneaux affichés par Teams.",
      eventContext && `Événement sélectionné : ${slot(eventContext)}`,
      activeEvent && !activeEvent.private && [activeEvent.organizer, activeEvent.location,
        activeEvent.attendees.map((person) => person.name).join(", ")].filter(Boolean).join(" · ").slice(0, 1200),
      ...displayed.slice(0, 60).map(slot)].filter(Boolean).join("\n").slice(0, 7200),
  });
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

  // Répondre à une invitation depuis le volet : une réponse à la fois, jamais renvoyée si le
  // résultat est incertain. Réussie, la réponse est reportée sur l'événement (bloc, volet).
  const [answering, setAnswering] = useState<{ eventId: string; answer: MeetingAnswer } | null>(null);
  const respond = async (e: CalendarEvent, answer: MeetingAnswer, send: boolean, note: string) => {
    if (answering) return;
    setAnswering({ eventId: e.eventId, answer });
    const said = ANSWERS.find((x) => x.answer === answer)!;
    // Le mot ne part qu'avec la notification : sans prévenir l'organisateur, il n'a nulle part où aller.
    const text = send ? note.trim() : "";
    const res = await trame.calendarRespond({ eventId: e.eventId, response: answer, sendResponse: send, text: text || undefined, subject: e.title });
    setAnswering(null);
    if (!res.ok) {
      toast.error(rsvpFailed(res.code), { description: res.error });
      return;
    }
    const response = res.response || said.response;
    const showAs = answer === "accept" ? "busy" : answer === "tentative" ? "tentative" : "free";
    setEvents((all) => Object.fromEntries(Object.entries(all).map(([week, list]) =>
      [week, list.map((x) => (x.eventId === e.eventId ? { ...x, response, showAs } : x))])));
    const done = rsvpDone(answer, { notify: send, requested: res.responseRequested, organizer: e.organizer, comment: text });
    toast.success(done.title, { description: `${e.title} · ${done.description}` });
  };

  // Supprimer l'événement sélectionné : depuis sa fiche ou par Suppr, toujours avec confirmation.
  const askDelete = (e: CalendarEvent) => {
    const refusal = deleteRefusal(e);
    if (refusal) {
      toast.info("Suppression impossible", { description: refusal });
      return;
    }
    setSelectedId(null);
    setCancelling(e);
  };
  const onDeleteKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onDeleteKey.current = (key) => {
    const e = selectedItem?.event;
    // La fiche de l'événement est elle-même un volet ouvert : seul un autre dialogue garde la touche.
    if (!e || !isDeleteEventKey(key) || document.querySelector('[data-slot="dialog-content"][data-state="open"]')) return;
    key.preventDefault();
    askDelete(e);
  };
  useEffect(() => {
    const listen = (key: KeyboardEvent) => onDeleteKey.current(key);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  const afterDelete = (e: CalendarEvent) => {
    if (e.source === "google") return google.refresh();
    // Une série touche aussi les autres semaines déjà lues : elles seront relues à leur ouverture.
    if (e.recurring) {
      agenda.clear();
      setEvents((all) => (all[span.start] ? { [span.start]: all[span.start] } : {}));
    }
    void readAgenda(span);
  };

  const detail = (it: Item) => {
    const e = it.event;
    const categories = e?.categories.length ? (
      <div className="flex flex-wrap gap-1.5" aria-label="Catégories Outlook" role="group">
        {e.categories.map((name) => (
          <span key={name} className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs">
            <CategoryDot color={categoryColors.get(name)} />
            <span className="break-all">{name}</span>
          </span>
        ))}
      </div>
    ) : null;
    const chatId = meetingChatId(it);
    const chat = (
      <>
        {chatId && (
          <Chip onClick={() => void openChat(chatId, it.title)} disabled={openingChat !== null}
            icon={openingChat === chatId ? <Loader2 className="size-3.5 animate-spin" /> : <MessagesSquare className="size-3.5" />}>
            Ouvrir la conversation
          </Chip>
        )}
        {agent && e?.source !== "google" && (
          <Chip onClick={() => { setContextId(it.key); setSelectedId(null); agent.open(); }}
            icon={<MessageCircle className="size-3.5" />}>
            Discuter de cet événement
          </Chip>
        )}
      </>
    );
    // Rejoindre ferme le volet : resté ouvert, il repousserait la page de l'appel (voir placeCall).
    const join = e?.online && e.joinUrl && !e.ended && !e.cancelled ? (
      <PopoverClose asChild>
        <JoinMeeting meeting={{ url: e.joinUrl, live: e.started }} title={e.title} />
      </PopoverClose>
    ) : null;
    const people = e && e.attendees.length > 0 ? <Attendees key={e.id} event={e} /> : null;
    const invitation = e && e.source !== "google" && !e.private && e.eventId
      ? <InvitationContent key={`invitation-${e.id}`} read={() => trame.calendarEventBody(e.eventId, e.date)} />
      : null;
    const rsvp = e && canAnswer(e) ? (
      <div className="rounded-xl border p-3">
        <Rsvp current={e.response === "pending" ? "none" : (e.response as MeetingResponse)} requested organizer={e.organizer}
          busy={answering?.eventId === e.eventId ? answering.answer : answering ? "other" : null}
          onAnswer={(a) => void respond(e, a.answer, a.send, a.comment)} />
      </div>
    ) : null;
    // Une réunion que j'organise : la modifier (titre, créneau, lieu, participants) ou l'annuler.
    const manage = e && deleteRefusal(e) === null ? (
      <div className="flex flex-wrap items-center gap-2">
        {canMove(e) && (
          <Chip
            icon={<Pencil className="size-3.5" />}
            onClick={() => {
              setSelectedId(null);
              setNewSlot({ date: e.date, start: e.start!, end: e.end!, event: e });
            }}
          >
            Modifier
          </Chip>
        )}
        <Chip
          icon={guestCount(e) ? <CalendarX className="size-3.5" /> : <Trash2 className="size-3.5" />}
          onClick={() => askDelete(e)}
        >
          {guestCount(e) ? "Annuler la réunion" : "Supprimer"}
        </Chip>
      </div>
    ) : null;
    if (!it.meeting) return <EventCard item={it} event={e!} now={now} tone={toneOf(it)} join={join} chat={chat} people={people} categories={categories} rsvp={rsvp ?? manage} invitation={invitation} prepare={prepareOf(it)} onClose={() => setSelectedId(null)} />;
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
        people={people}
        invitation={invitation}
        categories={categories}
        manage={manage}
        onClose={() => setSelectedId(null)}
        onFetch={() => void fetchOne(raw)}
        onOpen={(p) => void openFile(p)}
        onReveal={(p) => void openFile(p, true)}
        onCopy={(p) => void copyPath(p)}
        cr={crOf(it)}
        crReport={crIndex?.results[raw.meetingId]?.match ?? null}
        reportAction={canReport(it, raw) && (
          <MeetingReportAction key={raw.meetingId} trame={trame} meeting={raw} path={savedOf(raw)?.path}
            target={reports.targets[raw.meetingId]} blocked={reports.blocked} refresh={reports.refresh}
            disabled={fetches[raw.meetingId]?.state === "run"}
            onShowDetails={(session) => { setSelectedId(null); setReport(session); }} />
        )}
      />
    );
  };

  const refreshing = googleOn && google.loading || outlookOn && (loading || agendaState === "loading");
  const refreshLabel = googleOn ? "Actualiser les agendas affichés" : "Relire les réunions dans Teams";
  const refresh = () => {
    if (googleOn) google.refresh();
    if (outlookOn) {
      if (googleOn) void readAgenda(span);
      else void load();
    }
  };

  // Quels agendas, et ce que veulent dire les couleurs présentes à l'écran : dans la colonne de
  // gauche quand elle a sa place, sinon derrière « Affichage ». Jamais aux deux endroits.
  const display = (
    <div className="flex flex-col gap-4 px-1">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold">Agendas affichés</span>
        <Segment
          label="Agendas affichés"
          className="w-full [&>button]:flex-1"
          value={trame.calendarSource}
          onChange={trame.setCalendarSource}
          options={[
            { value: "outlook", label: "Outlook" },
            { value: "google", label: "Google" },
            { value: "both", label: "Les deux" },
          ]}
        />
        {outlookOn && agendaState !== "unavailable" && (
          <label className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>Absences et événements perso</span>
            <Switch size="sm" aria-label="Afficher les absences et les événements perso" checked={personal} onCheckedChange={trame.setCalendarPersonal} />
          </label>
        )}
        {outlookOn && agendaState === "unavailable" && (
          <p className="text-xs text-pretty text-muted-foreground">
            Les réunions Teams que Trame a lues, terminées ou en cours. {meetings ? "" : "Aucune liste lue pour l'instant."}
          </p>
        )}
      </div>
      <Legend
        tones={new Set(visible.map(toneOf))}
        marks={new Set(visible.map((it) => eventMark(it.event)))}
        crs={new Set(visible.map(crOf))}
        absence={absences.some((a) => a.allDay || a.ranges.length > 0)}
        elsewhere={places.some(Boolean)}
      />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 pb-4">
      {report && <ReportDialog trame={trame} session={report} onClose={() => setReport(null)} />}
      <NewEvent trame={trame} slot={newSlot} categoryResult={categoryResult}
        onReadCategories={() => setCategoryRefresh((count) => count + 1)}
        onClose={() => setNewSlot(null)} onCreated={() => void readAgenda(span)} />
      <CancelMeeting trame={trame} event={cancelling} onClose={() => setCancelling(null)} onDone={afterDelete} />

      <PageHeader
        title="Calendrier"
        meta={
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="outline" size="sm" className="mr-1 rounded-full" onClick={() => setAnchor(new Date())} disabled={onToday && view !== "day"}>
              Aujourd'hui
            </Button>
            <IconAction label={view === "day" ? "Jour précédent" : "Semaine précédente"} className="size-8" onClick={() => step(-1)}>
              <ChevronLeft className="size-4" />
            </IconAction>
            <IconAction label={view === "day" ? "Jour suivant" : "Semaine suivante"} className="size-8" onClick={() => step(1)}>
              <ChevronRight className="size-4" />
            </IconAction>
            <span className="ml-1 text-sm font-semibold first-letter:uppercase tabular-nums" aria-live="polite">{rangeLabel(days)}</span>
            <span className="ml-1 text-sm text-muted-foreground tabular-nums">Semaine {isoWeek(days[0])}</span>
          </div>
        }
        actions={
          <>
            <IconAction label={refreshLabel} onClick={refresh} disabled={refreshing}>
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
            </IconAction>
            {!wide && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="rounded-full">
                    <SlidersHorizontal className="size-4" /> Affichage
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={16} className="w-72 rounded-2xl p-4">{display}</PopoverContent>
              </Popover>
            )}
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
            {outlookOn && (
              <Button size="sm" className="rounded-full" onClick={() => setNewSlot(nextSlot(days, new Date()))}>
                <CalendarPlus className="size-4" /> Nouvelle réunion
              </Button>
            )}
          </>
        }
      />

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
          <aside aria-label="Navigation du calendrier" className="flex w-60 shrink-0 flex-col gap-5 overflow-y-auto [scrollbar-width:none] 3xl:w-72">
            <MiniMonth anchor={anchor} days={days} today={today} busy={perDay} onPick={setAnchor} />
            {display}
          </aside>
        )}

        <section
          aria-label={`Réunions du ${rangeLabel(days)}`}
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
            categoryColors={categoryColors}
            selectedId={selectedId}
            toneOf={toneOf}
            crOf={crOf}
            onNewSlot={outlookOn ? (d, slot) => setNewSlot({ date: isoDay(d), start: hhmm(slot.start), end: hhmm(slot.end) }) : undefined}
            onMove={(d, it, a, b) => it.event && setNewSlot({ date: isoDay(d), start: hhmm(a), end: hhmm(b), event: it.event })}
            chatOf={(it) => {
              const id = meetingChatId(it);
              return id ? { busy: openingChat === id, open: () => void openChat(id, it.title) } : null;
            }}
            onSelect={(id) => {
              setSelectedId(id);
              if (id) setContextId(id);
            }}
            absences={absences}
            places={places}
            onPickDay={(d) => {
              // Comme Teams : un clic sur un jour de la semaine l'ouvre en vue Jour.
              setSelectedId(null);
              setAnchor(d);
              trame.setCalendarView("day");
            }}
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
  categoryColors,
  selectedId,
  toneOf,
  crOf,
  chatOf,
  onNewSlot,
  onMove,
  onSelect,
  onPickDay,
  absences,
  places,
  detail,
}: {
  days: Date[];
  today: string;
  now: Date;
  range: { from: number; to: number };
  placedByDay: Placed<Item>[][];
  allDay: Item[][];
  categoryColors: ReadonlyMap<string, string>;
  selectedId: string | null;
  toneOf: (m: Item) => Tone;
  crOf: (m: Item) => CrState | null;
  chatOf: (m: Item) => { busy: boolean; open: () => void } | null;
  onNewSlot?: (d: Date, slot: { start: number; end: number }) => void;
  /** Un bloc d'une réunion que j'organise, glissé : le dialogue de modification s'ouvre au nouveau créneau. */
  onMove: (d: Date, item: Item, start: number, end: number) => void;
  onSelect: (id: string | null) => void;
  onPickDay: (d: Date) => void;
  absences: DayAbsence[];
  places: ({ kind: "elsewhere"; title: string } | null)[];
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
  // Un créneau vide choisi à la souris : enfoncé, glissé, relâché (comme Teams). Un clic sur un
  // bloc ou un bouton n'en démarre pas ; Échap ou une sortie de la colonne l'abandonne.
  const [drag, setDrag] = useState<{ di: number; y0: number; y1: number } | null>(null);
  const yIn = (e: React.PointerEvent<HTMLDivElement>) => e.clientY - e.currentTarget.getBoundingClientRect().top;
  const startDrag = (di: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onNewSlot || e.button !== 0 || (e.target as HTMLElement).closest("button, a, [role=dialog]")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const y = yIn(e);
    setDrag({ di, y0: y, y1: y });
  };
  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const y = yIn(e);
    setDrag((d) => (d ? { ...d, y1: y } : d));
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const slot = slotFromDrag(drag.y0, yIn(e), hour, range.from, range.to);
    setDrag(null);
    onNewSlot?.(days[drag.di], slot);
  };
  const dragSlot = drag ? slotFromDrag(drag.y0, drag.y1, hour, range.from, range.to) : null;
  const nowVisible = days.some((d) => isoDay(d) === today) && nowMinutes >= range.from * 60 && nowMinutes <= range.to * 60;
  const cols = { gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` };
  // Plus de colonnes que ça dans un jour et les blocs ne se lisent plus : le reste se replie en « +N ».
  const maxColumns = days.length === 1 ? 6 : 3;
  const foldedByDay = useMemo(() => placedByDay.map((p) => foldDay(p, maxColumns)), [placedByDay, maxColumns]);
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
          {days.map((d, i) => {
            const iso = isoDay(d);
            const isToday = iso === today;
            const weekend = d.getDay() === 0 || d.getDay() === 6;
            return (
              <div key={iso} className="flex min-w-0 border-l">
                {days.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => onPickDay(d)}
                    aria-label={`Voir ${LONG_WEEKDAY.format(d)} ${d.getDate()} en vue Jour`}
                    className={cn(
                      "@container flex min-w-0 flex-1 items-center gap-1.5 px-2 py-2.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset lg:px-3",
                      weekend && "text-muted-foreground"
                    )}
                  >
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
              </button>
                ) : (
                  <div className={cn("@container flex min-w-0 flex-1 items-center gap-1.5 px-2 py-2.5 lg:px-3", weekend && "text-muted-foreground")}>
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
                )}
                {places[i] && (
                  <span
                    role="img"
                    aria-label={`À distance : ${places[i]!.title}`}
                    title={`À distance : ${places[i]!.title}`}
                    className="flex shrink-0 items-center pr-2 text-muted-foreground lg:pr-3"
                  >
                    <House className="size-4" />
                  </span>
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
                      aria-label={markedLabel(`${m.title}${eventLabels(m.event)}`, eventMark(m.event))}
                      className={cn(
                        "relative flex min-w-0 items-center gap-1 overflow-hidden rounded-md border px-2 py-1 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                        TONE[toneOf(m)].block,
                        TONE[toneOf(m)].title,
                        MARK_BLOCK[eventMark(m.event) ?? "none"]
                      )}
                    >
                      <MarkDecor mark={eventMark(m.event)} />
                      <MarkIcon mark={eventMark(m.event)} />
                      {m.event?.private && <Lock className="size-3 shrink-0" aria-hidden />}
                      <EventCategoryDots event={m.event} colors={categoryColors} />
                      <span className={cn("truncate", MARK_TITLE[eventMark(m.event) ?? "none"])}>{m.title}</span>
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
              {/* L'heure pleine que l'étiquette de l'heure actuelle recouvrirait est tue. */}
              {i === 0 || (nowVisible && Math.abs(h * 60 - nowMinutes) < 15) ? "" : `${pad(h)}:00`}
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
            <div
              key={iso}
              className={cn("relative cursor-cell border-l select-none", weekend && "bg-muted/25")}
              onPointerDown={startDrag(di)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => e.key === "Escape" && setDrag(null)}
              title="Clique ou glisse pour créer une réunion"
            >
              {drag?.di === di && dragSlot && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-1 z-[4] rounded-lg border-2 border-primary bg-primary/15 px-2 py-1 text-xs font-medium text-link tabular-nums"
                  style={{ top: ((dragSlot.start - range.from * 60) / 60) * hour, height: ((dragSlot.end - dragSlot.start) / 60) * hour }}
                >
                  {hhmm(dragSlot.start)} à {hhmm(dragSlot.end)}
                </div>
              )}
              {hours.map((h, i) => (
                <div key={h} aria-hidden className={cn("absolute inset-x-0 border-t border-border/60", i === 0 && "border-t-0")} style={{ top: i * hour }} />
              ))}
              {absences[di].allDay && (
                <div
                  className="pointer-events-none absolute inset-0 bg-muted/60"
                  style={ABSENCE_HATCH}
                  title={`Absent : ${absences[di].allDay}`}
                />
              )}
              {absences[di].ranges.map((r) => {
                const top = Math.max(0, ((r.start - range.from * 60) / 60) * hour);
                const bottom = Math.min(hours.length * hour, ((r.end - range.from * 60) / 60) * hour);
                if (bottom <= top) return null;
                return (
                  <div
                    key={`oof-${r.start}`}
                    title={`Absent ${minutesLabel(r.start)}–${minutesLabel(r.end)} : ${r.title}`}
                    className="absolute inset-x-0 overflow-hidden border-y border-muted-foreground/20 px-1.5 pt-0.5 text-3xs text-muted-foreground"
                    style={{ ...ABSENCE_HATCH, top, height: bottom - top }}
                  >
                    <span className="rounded-sm bg-background/80 px-1">{r.title}</span>
                  </div>
                );
              })}
              {foldedByDay[di].folds.map((f) => (
                <FoldBlock
                  key={`fold-${f.start}-${f.items[0].item.key}`}
                  fold={f}
                  from={range.from}
                  hour={hour}
                  selectedId={selectedId}
                  onSelect={onSelect}
                  detail={detail}
                />
              ))}
              {foldedByDay[di].shown.map((p) => (
                <EventBlock
                  key={p.item.key}
                  placed={p}
                  from={range.from}
                  hour={hour}
                  tone={toneOf(p.item)}
                  categoryColors={categoryColors}
                  cr={crOf(p.item)}
                  chat={days.length === 1 ? chatOf(p.item) : null}
                  join={joinState(p.item.event, now)}
                  roomy={days.length === 1}
                  selected={selectedId === p.item.key}
                  onSelect={(open) => onSelect(open ? p.item.key : null)}
                  onMove={p.item.event && canMove(p.item.event) ? (a, b) => onMove(d, p.item, a, b) : undefined}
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

/** Position horizontale d'un bloc : sa colonne et les colonnes libres qu'il couvre à droite. */
const columnStyle = (column: number, span: number, columns: number): React.CSSProperties => ({
  left: `calc(${(column / columns) * 100}% + 3px)`,
  width: `calc(${(span / columns) * 100}% - 6px)`,
});

/** « +N » : les réunions repliées d'un créneau trop chargé, listées dans le volet, puis le détail de celle choisie. */
function FoldBlock({
  fold: f,
  from,
  hour,
  selectedId,
  onSelect,
  detail,
}: {
  fold: Fold<Item>;
  from: number;
  hour: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  detail: (m: Item) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const picked = f.items.find((p) => p.item.key === selectedId)?.item;
  const top = ((f.start - from * 60) / 60) * hour;
  const height = Math.max(((f.end - f.start) / 60) * hour - 3, 20);
  const n = f.items.length;
  const label = `${n} autre${n > 1 ? "s" : ""} réunion${n > 1 ? "s" : ""}, ${hhmm(f.start)} à ${hhmm(f.end)}`;
  return (
    <Popover
      open={open || !!picked}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o && picked) onSelect(null);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          style={{ top: top + 1, height, ...columnStyle(f.column, 1, f.columns) }}
          aria-label={label}
          title={label}
          className={cn(
            "absolute z-[1] flex items-start justify-center rounded-lg border border-dashed bg-muted/60 px-1 py-1 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60",
            (open || picked) && "border-solid bg-muted text-foreground"
          )}
        >
          +{n}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={16}
        className="max-h-(--radix-popover-content-available-height) w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {picked ? (
          <div className="flex flex-col">
            <button
              type="button"
              onClick={() => onSelect(null)}
              className="flex items-center gap-1 px-5 pt-3 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronLeft className="size-3.5" /> {label}
            </button>
            {detail(picked)}
          </div>
        ) : (
          <div className="flex flex-col gap-1 p-2">
            <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{label}</p>
            {f.items.map(({ item: m }) => {
              const mark = eventMark(m.event);
              const { start, end } = slotOf(m);
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => onSelect(m.key)}
                  aria-label={markedLabel(`${m.title}, ${start} à ${end}`, mark)}
                  className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
                >
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{start}</span>
                  <MarkIcon mark={mark} />
                  <span className={cn("truncate", MARK_TITLE[mark ?? "none"])}>{m.title}</span>
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

const eventLabels = (event?: CalendarEvent | null) =>
  `${event?.private ? ", privé" : ""}${event?.categories.length ? `, ${event.categories.join(", ")}` : ""}`;

function EventCategoryDots({ event, colors }: { event?: CalendarEvent | null; colors: ReadonlyMap<string, string> }) {
  if (!event?.categories.length) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5" title={event.categories.join(", ")}>
      {event.categories.slice(0, 3).map((name) => <CategoryDot key={name} color={colors.get(name)} />)}
    </span>
  );
}

function EventBlock({
  placed: p,
  from,
  hour,
  tone,
  categoryColors,
  selected,
  onSelect,
  detail,
  cr,
  join,
  roomy,
  chat,
  onMove,
}: {
  /** Glisser le bloc (réunion que j'organise) : nouveau début et fin, en minutes du jour. */
  onMove?: (start: number, end: number) => void;
  placed: Placed<Item>;
  from: number;
  hour: number;
  tone: Tone;
  categoryColors: ReadonlyMap<string, string>;
  cr?: CrState | null;
  join?: "soon" | "live" | null;
  /** Vue Jour : la colonne est assez large pour écrire « Rejoindre ». */
  roomy?: boolean;
  /** Vue Jour : la conversation de la réunion s'ouvre depuis le bloc, comme dans Teams. */
  chat?: { busy: boolean; open: () => void } | null;
  selected: boolean;
  onSelect: (open: boolean) => void;
  detail: React.ReactNode;
}) {
  const m = p.item;
  const mark = eventMark(m.event);
  // Glisser au quart d'heure, comme Teams ; au-delà de 8 px, ce n'est plus un clic.
  const [move, setMove] = useState<{ y0: number; dy: number } | null>(null);
  const moved = useRef(false);
  const shift = move ? Math.max(-p.start, Math.min(24 * 60 - p.end, Math.round((move.dy / hour) * 4) * 15)) : 0;
  const top = ((p.start + shift - from * 60) / 60) * hour;
  const height = Math.max(((p.end - p.start) / 60) * hour - 3, 20);
  const short = height < 44;
  // Le titre va à la ligne tant que l'heure garde la sienne : un mot coupé n'apprend rien.
  const titleLines = Math.max(1, Math.floor((height - 10 - 16) / 16));
  const slot = slotOf(m);
  const { start, end } = shift ? { start: hhmm(p.start + shift), end: hhmm(p.end + shift) } : slot;
  // Lieu, sinon organisation : une ligne de plus quand le bloc est assez haut et assez large.
  const where = m.event?.location || m.event?.organizer || m.meeting?.organizer || "";
  const style: React.CSSProperties = {
    top: top + 1,
    height,
    ...columnStyle(p.column, p.span, p.columns),
  };
  const joinUrl = join ? meetingUrl(m.event?.joinUrl) : null;
  // Le libellé en vue Jour, sur un bloc assez large ; sinon l'icône seule, pour laisser le titre
  // lisible (le libellé reste dans l'infobulle et pour les lecteurs d'écran).
  const joinWide = Boolean(roomy) && p.span / p.columns >= 0.5;
  const joinButton = joinUrl && (
    <button
      type="button"
      onClick={() => void joinMeeting(joinUrl, m.title)}
      aria-label={`Rejoindre ${m.title} dans Trame`}
      title="Rejoindre dans Trame"
      style={{ top: top + (short ? 2 : 5), right: `calc(${(1 - (p.column + p.span) / p.columns) * 100}% + 8px)` }}
      className={cn(
        "absolute z-[3] inline-flex items-center gap-1 rounded-full font-medium shadow-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
        short ? "h-5 px-1.5 text-2xs" : "h-6 px-2 text-xs",
        join === "live" ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border bg-background hover:bg-accent"
      )}
    >
      <Video className={short ? "size-3" : "size-3.5"} aria-hidden />
      {joinWide && "Rejoindre"}
    </button>
  );
  // À gauche de « Rejoindre » quand il y est, sinon à sa place ; jamais sur un bloc trop étroit.
  const chatShown = chat && joinWide;
  const chatButton = chatShown && (
    <button
      type="button"
      onClick={chat.open}
      disabled={chat.busy}
      aria-label={`Ouvrir la conversation de ${m.title}`}
      title="Ouvrir la conversation"
      style={{
        top: top + (short ? 2 : 5),
        right: `calc(${(1 - (p.column + p.span) / p.columns) * 100}% + ${joinUrl ? (short ? 98 : 112) : 8}px)`,
      }}
      className={cn(
        "absolute z-[3] inline-flex items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60",
        short ? "size-5" : "size-6"
      )}
    >
      {chat.busy ? <Loader2 className={cn("animate-spin", short ? "size-3" : "size-3.5")} aria-hidden /> : <MessagesSquare className={short ? "size-3" : "size-3.5"} aria-hidden />}
    </button>
  );
  return (
    <>
    {joinButton}
    {chatButton}
    <EventPopover open={selected} onOpen={onSelect} detail={detail}>
      <button
        type="button"
        style={style}
        onPointerDown={(e) => {
          if (!onMove || e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          moved.current = false;
          setMove({ y0: e.clientY, dy: 0 });
        }}
        onPointerMove={(e) => {
          if (!move) return;
          const dy = e.clientY - move.y0;
          if (Math.abs(dy) > 8) moved.current = true;
          setMove({ ...move, dy: moved.current ? dy : 0 });
        }}
        onPointerUp={() => {
          if (!move) return;
          setMove(null);
          if (moved.current && shift && onMove) onMove(p.start + shift, p.end + shift);
        }}
        onPointerCancel={() => setMove(null)}
        onClick={(e) => {
          // Un glissé n'ouvre pas le volet.
          if (moved.current) {
            e.preventDefault();
            moved.current = false;
          }
        }}
        title={`${m.title}\n${start} à ${end}${onMove ? "\nGlisse pour déplacer" : ""}`}
        aria-label={markedLabel(`${m.title}, ${start} à ${end}, ${TONE[tone].label.toLowerCase()}${cr ? `, ${CR[cr].label.toLowerCase()}` : ""}${eventLabels(m.event)}`, mark)}
        className={cn(
          "@container absolute z-[1] flex min-w-0 overflow-hidden rounded-lg border text-left outline-none transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60",
          roomy || p.span / p.columns >= 0.5 ? "px-2" : "px-1",
          short ? "items-center justify-between gap-1.5 py-0" : "flex-col py-1",
          joinUrl && (joinWide ? (chatShown ? (short ? "pr-32" : "pr-36") : short ? "pr-24" : "pr-28") : "pr-9"),
          !joinUrl && chatShown && "pr-9",
          TONE[tone].block,
          MARK_BLOCK[mark ?? "none"],
          selected && "z-[2] border-2 shadow-md",
          onMove && "cursor-grab",
          move && moved.current && "z-[4] cursor-grabbing opacity-90 shadow-lg ring-2 ring-primary/60"
        )}
      >
        <MarkDecor mark={mark} />
        <span className={cn("flex min-w-0 gap-1 text-xs leading-4 font-semibold @min-[12rem]:text-compact", short ? "items-center" : "items-start [&>svg]:mt-0.5", TONE[tone].title)}>
          {m.event?.private && <Lock className="size-3 shrink-0" aria-hidden />}
          <MarkIcon mark={mark} />
          <EventCategoryDots event={m.event} colors={categoryColors} />
          <span
            className={cn("min-w-0", short || titleLines === 1 ? "truncate" : "line-clamp-(--lines) hyphens-auto", MARK_TITLE[mark ?? "none"])}
            style={{ "--lines": titleLines } as React.CSSProperties}
          >
            {m.title}
          </span>
          {short && <CrIcon cr={cr} />}
        </span>
        {/* L'heure en entier ou pas du tout : l'échelle à gauche la donne déjà. */}
        <span className={cn("items-center gap-1 text-2xs leading-4 whitespace-nowrap tabular-nums", mark === "cancelled" || mark === "declined" ? "text-foreground" : "text-foreground/70", short ? "hidden shrink-0 @min-[9rem]:flex" : "flex")}>
          {!short && <CrIcon cr={cr} />}
          {short ? start : <><span className="hidden @min-[2rem]:inline">{start}</span><span className="hidden @min-[5.5rem]:inline">à {end}</span></>}
        </span>
        {!short && height >= 60 && where && (
          <span className="mt-0.5 hidden min-w-0 items-center gap-1 truncate text-xs leading-tight text-foreground/70 @min-[8rem]:flex">
            {m.event?.location ? <MapPin className="size-3 shrink-0" /> : <Users className="size-3 shrink-0" />}
            <span className="truncate">{where}</span>
          </span>
        )}
        {!short && height > 76 && tone === "available" && (
          <span className="mt-auto flex items-center gap-1 truncate text-xs text-foreground/70">
            <Download className="size-3 shrink-0" /> À récupérer
          </span>
        )}
        {!short && height > 76 && tone === "saved" && (
          <span className="mt-auto flex items-center gap-1 truncate text-xs text-foreground/70">
            <FileText className="size-3 shrink-0" /> Transcription
          </span>
        )}
      </button>
    </EventPopover>
    </>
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
  people,
  invitation,
  categories,
  manage,
  onClose,
  onFetch,
  onOpen,
  onReveal,
  onCopy,
  reportAction,
  cr,
  crReport,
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
  people: React.ReactNode;
  invitation: React.ReactNode;
  categories: React.ReactNode;
  manage?: React.ReactNode;
  onClose: () => void;
  onFetch: () => void;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onCopy: (path: string) => void;
  reportAction: React.ReactNode;
  cr: CrState | null;
  crReport: RepoReport | null;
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
          {crReport ? (
            <RepoReportBadge report={crReport} />
          ) : cr === "todo" ? (
            <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium ring-1 ring-border ring-inset", CR.todo.tone)}>
              <NotebookPen className="size-3" /> {CR.todo.short}
            </span>
          ) : null}
          <div className="flex-1" />
          <IconAction label="Fermer" onClick={onClose}>
            <X className="size-4" />
          </IconAction>
        </div>
        <h2 className="text-xl leading-snug font-semibold text-balance">{m.title}</h2>
        {categories}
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
        {people}
        {manage}
        {invitation}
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

// Ce que Teams montre en plus de la couleur (voir eventMark) : barré et estompé pour une
// réunion annulée ou refusée, liseré hachuré pour une invitation sans réponse ou provisoire.
const MARK_BLOCK: Record<EventMark | "none", string> = {
  cancelled: "opacity-75",
  declined: "opacity-75",
  pending: "pl-3",
  tentative: "pl-3",
  free: "bg-transparent",
  elsewhere: "",
  none: "",
};
const MARK_TITLE: Record<EventMark | "none", string> = {
  cancelled: "line-through",
  declined: "line-through",
  pending: "",
  tentative: "",
  free: "",
  elsewhere: "",
  none: "",
};
// Absences en fond de colonne : hachures neutres, sous les réunions, comme Teams.
const ABSENCE_HATCH: React.CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 18%, transparent) 0 1px, transparent 1px 7px)",
};
const minutesLabel = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const HATCH: React.CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, var(--teams) 0 2px, transparent 2px 5px)",
};
/** Lecture à la demande du fil Teams d'une réunion (bloc « Préparer »). */
type ThreadRead = { state: "idle" | "loading" | "ok" | "error"; messages?: ThreadMessage[]; error?: string };
/** Fils déjà lus pendant la session, par id Teams de la réunion : rouvrir le volet ne relit pas. */
const threadReads = new Map<string, ThreadRead>();

/** Badge compte-rendu d'une réunion terminée : icône du bloc, libellé et couleurs (comme Réunions). */
const CR: Record<CrState, { icon: typeof BookCheck; label: string; short: string; tone: string }> = {
  merged: { icon: BookCheck, label: "Compte-rendu rédigé", short: "CR", tone: "text-success" },
  pr: { icon: GitPullRequest, label: "Compte-rendu en pull request", short: "CR en PR", tone: "text-warning" },
  probable: { icon: BookDashed, label: "Compte-rendu probable", short: "CR ?", tone: "text-muted-foreground" },
  todo: { icon: NotebookPen, label: "Compte-rendu à faire", short: "CR à faire", tone: "text-link" },
};
function CrIcon({ cr }: { cr: CrState | null | undefined }) {
  if (!cr) return null;
  const { icon: Icon, label, tone } = CR[cr];
  return <Icon className={cn("size-3 shrink-0", tone)} aria-label={label} />;
}

const markedLabel = (label: string, mark: EventMark | null) => (mark ? `${label}, ${MARK_LABEL[mark].toLowerCase()}` : label);

/** Le liseré hachuré d'un bloc, pour une invitation sans réponse ou provisoire. */
function MarkDecor({ mark }: { mark: EventMark | null }) {
  if (mark !== "pending" && mark !== "tentative") return null;
  return <span aria-hidden className="absolute inset-y-0 left-0 w-1.5 opacity-70" style={HATCH} />;
}

/** L'icône devant le titre : réunion annulée, travail ailleurs. */
function MarkIcon({ mark }: { mark: EventMark | null }) {
  if (mark === "cancelled") return <CalendarX aria-hidden className="size-3 shrink-0" />;
  if (mark === "elsewhere") return <House aria-hidden className="size-3 shrink-0" />;
  return null;
}

function MarkChip({ mark }: { mark: EventMark }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium">
      {mark === "pending" || mark === "tentative" ? (
        <span aria-hidden className="size-2 rounded-sm" style={HATCH} />
      ) : mark === "cancelled" ? (
        <CalendarX aria-hidden className="size-3" />
      ) : mark === "elsewhere" ? (
        <House aria-hidden className="size-3" />
      ) : null}
      {MARK_LABEL[mark]}
    </span>
  );
}

/** Le volet d'un événement de l'agenda sans réunion lue : à venir, jamais lancé, ou perso. */
/** Une réunion que j'organise, ni annulée ni finie : modifiable et annulable. */
const canManage = (e: CalendarEvent) => e.source !== "google" && e.response === "organizer" && !e.cancelled && !e.ended && !e.allDay && Boolean(e.eventId);
/** Son créneau se modifie d'ici : dans la journée (le morceau d'une réunion qui passe minuit, non). */
const canMove = (e: CalendarEvent) => canManage(e) && Boolean(e.start && e.end) && e.start! < e.end! && e.start !== "00:00";

/**
 * Supprimer un événement (Suppr, ou le bouton de sa fiche). Une réunion que j'organise est annulée :
 * les participants Outlook reçoivent l'annulation, avec un mot facultatif. Dans une série, on choisit
 * jusqu'où va le geste. Jamais rejoué.
 */
function CancelMeeting({ trame, event: e, onClose, onDone }: { trame: Trame; event: CalendarEvent | null; onClose: () => void; onDone: (e: CalendarEvent) => void }) {
  const [note, setNote] = useState("");
  const [scope, setScope] = useState<CalendarDeleteScope>("this");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; readOnly: boolean } | null>(null);
  useEffect(() => {
    setNote("");
    setScope("this");
    setError(null);
  }, [e]);
  const google = e?.source === "google";
  const guests = e ? guestCount(e) : 0;
  // Arrêter une série passe par sa date de fin : Outlook n'y joint pas de mot.
  const withNote = guests > 0 && scope !== "following";
  const go = async () => {
    if (!e || busy) return;
    setBusy(true);
    setError(null);
    const res = google
      ? await trame.googleCalendarDelete({ eventId: e.eventId, label: e.title, scope }, e)
      : await trame.calendarCancel({ eventId: e.eventId, text: withNote ? note.trim() || undefined : undefined, label: e.title, scope }, e);
    setBusy(false);
    if (!res.ok) {
      if (res.code === "uncertain") {
        toast.warning(guests ? "Annulation non confirmée" : "Suppression non confirmée", { description: res.error });
        onDone(e);
        onClose();
        return;
      }
      setError({ message: res.error, readOnly: res.code === "google_read_only" });
      return;
    }
    const done = res.deleted
      ? { this: "Événement supprimé", following: "Événements supprimés", all: "Série supprimée" }
      : { this: "Réunion annulée", following: "Réunions annulées", all: "Série annulée" };
    toast.success(done[scope], {
      description: res.notified ? `${e.title} · ${res.notified} participant${res.notified > 1 ? "s" : ""} prévenu${res.notified > 1 ? "s" : ""}` : e.title,
    });
    onDone(e);
    onClose();
  };
  const authorize = async () => {
    setBusy(true);
    const res = await trame.connectGoogleCalendar(true);
    setBusy(false);
    if (!res.ok) return setError({ message: res.error, readOnly: true });
    if (res.state !== "connecting") return;
    void openExternal(res.url);
    setError({ message: "Donne ton accord dans le navigateur, puis reviens supprimer l'événement ici.", readOnly: true });
  };
  return (
    <Dialog open={e !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{guests ? "Annuler la réunion ?" : "Supprimer l'événement ?"}</DialogTitle>
          <DialogDescription>
            {e && (
              <>
                « {e.title} », {e.date && parseDay(e.date) ? dayLabel(parseDay(e.date)!) : e.date}
                {e.start && e.end ? `, ${e.start} à ${e.end}` : ""}.{" "}
                {guests
                  ? `${guests} participant${guests > 1 ? "s" : ""} recevr${guests > 1 ? "ont" : "a"} l'annulation d'Outlook.`
                  : google
                    ? "Si tu as invité du monde, Google prévient les invités."
                    : "Il disparaît de ton agenda."}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {e?.recurring && (
          <fieldset className="flex flex-col gap-1" disabled={busy}>
            <legend className="mb-1.5 text-sm font-semibold">C'est un événement récurrent</legend>
            {DELETE_SCOPES.map(({ value, label }) => (
              <label key={value} className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-accent">
                <input type="radio" name="delete-scope" className="size-4 accent-primary" value={value} checked={scope === value} onChange={() => setScope(value)} />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {withNote && (
          <Textarea aria-label="Mot pour les participants" placeholder="Un mot pour les participants (facultatif)" value={note} maxLength={2000} rows={3} onChange={(x) => setNote(x.target.value)} />
        )}
        {error && (
          <div role="alert" className="flex flex-col items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <p>{error.message}</p>
            {error.readOnly && (
              <Button type="button" variant="outline" size="sm" className="text-foreground" onClick={() => void authorize()} disabled={busy}>
                Autoriser la suppression
              </Button>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {guests ? "Garder" : "Annuler"}
          </Button>
          <Button type="button" variant="destructive" onClick={() => void go()} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : guests ? <CalendarX className="size-4" /> : <Trash2 className="size-4" />}
            {guests ? `Annuler et prévenir ${guests} participant${guests > 1 ? "s" : ""}` : "Supprimer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Une invitation à laquelle répondre : pas annulée, pas finie, et dont je ne suis pas l'organisateur. */
const canAnswer = (e: CalendarEvent) =>
  e.source !== "google" && !e.cancelled && !e.ended && ["pending", "tentative", "accepted", "declined"].includes(e.response);

function EventCard({ item, event: e, now, tone, join, chat, people, categories, rsvp, invitation, prepare, onClose }: { item: Item; event: CalendarEvent; now: Date; tone: Tone; join: React.ReactNode; chat: React.ReactNode; people: React.ReactNode; categories: React.ReactNode; rsvp: React.ReactNode; invitation: React.ReactNode; prepare: React.ReactNode; onClose: () => void }) {
  const day = parseDay(item.date);
  const duration = e.allDay ? "" : durationLabel(durationMinutes(e.start, e.end));
  const relative = e.allDay ? null : relativeLabel(item, now);
  const when = [day ? dayLabel(day) : "", e.allDay ? "toute la journée" : `${e.start} à ${e.end}`].filter(Boolean).join(", ");
  const mark = eventMark(e);
  const noTranscript = e.online && e.ended && !e.cancelled;
  return (
    <div className="flex flex-col gap-2.5 px-5 pt-4 pb-4">
      <div className="flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium">
          <span className={cn("size-2 rounded-full", TONE[tone].dot)} /> {TONE[tone].label}
        </span>
        {mark && <MarkChip mark={mark} />}
        {relative && !e.cancelled && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">{relative}</span>}
        <div className="flex-1" />
        <IconAction label="Fermer" onClick={onClose}>
          <X className="size-4" />
        </IconAction>
      </div>
      <h2 className={cn("flex items-center gap-2 text-xl leading-snug font-semibold text-balance", MARK_TITLE[mark ?? "none"])}>
        {e.private && <Lock className="size-4 shrink-0 text-muted-foreground" aria-label="Privé" />}
        {item.title}
      </h2>
      {categories}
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
      {invitation}
      {rsvp}
      {people}
      {e.recurring && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Repeat className="size-3.5 shrink-0" aria-hidden /> Événement récurrent
        </p>
      )}
      {noTranscript && <p className="text-xs text-muted-foreground">Aucune transcription disponible.</p>}
      {prepare}
      {chat && <div className="flex flex-wrap items-center gap-2">{chat}</div>}
    </div>
  );
}

function EventDisclosure({ label, icon: Icon, onOpen, children }: {
  label: string;
  icon: typeof FileText;
  onOpen?: () => void;
  children: React.ReactNode;
}) {
  return (
    <details className="group min-w-0 rounded-xl border"
      onToggle={(event) => { if (event.currentTarget.open) onOpen?.(); }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl p-3 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <Icon className="size-4 shrink-0 text-link" aria-hidden />
        <span className="flex-1">{label}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" aria-hidden />
      </summary>
      <div className="flex min-w-0 flex-col gap-2.5 overflow-x-auto px-3 pt-1 pb-3">{children}</div>
    </details>
  );
}

function InvitationContent({ read }: { read: () => ReturnType<Trame["calendarEventBody"]> }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof read>> | null>(null);
  const loading = useRef(false);
  const load = async () => {
    if (loading.current) return;
    loading.current = true;
    setResult(null);
    try {
      setResult(await read());
    } finally {
      loading.current = false;
    }
  };
  const empty = <p className="text-sm text-muted-foreground">Cette invitation ne contient pas de texte.</p>;
  return (
    <EventDisclosure label="Contenu de l’invitation" icon={FileText} onOpen={() => { if (!result) void load(); }}>
      {!result ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Lecture de l’invitation…
        </p>
      ) : !result.ok ? (
        <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          <p role="status">{result.error}</p>
          <Chip icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>Réessayer</Chip>
        </div>
      ) : !result.body.trim() ? empty : result.format === "html" ? (
        <MailRichBody html={result.body} fallback={empty} />
      ) : (
        <div className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"><MessageText text={result.body} /></div>
      )}
    </EventDisclosure>
  );
}

// Les participants groupés par réponse, dans l'ordre de Teams (« Organisateur », « Accepté »…).
const ATTENDEE_GROUPS: { response: string; label: string; count: (n: number) => string; icon: React.ReactNode }[] = [
  { response: "organizer", label: "Organisateur", count: () => "", icon: null },
  { response: "accepted", label: "Accepté", count: (n) => `${n} ${n > 1 ? "acceptés" : "accepté"}`,
    icon: <Check className="size-3 text-success" aria-hidden /> },
  { response: "tentative", label: "Provisoire", count: (n) => `${n} provisoire${n > 1 ? "s" : ""}`,
    icon: <CircleHelp className="size-3 text-warning" aria-hidden /> },
  { response: "declined", label: "Refusé", count: (n) => `${n} ${n > 1 ? "refusés" : "refusé"}`,
    icon: <X className="size-3 text-destructive" aria-hidden /> },
  { response: "pending", label: "Sans réponse", count: (n) => `${n} sans réponse`,
    icon: <Clock className="size-3 text-muted-foreground" aria-hidden /> },
];

/** Le décompte des réponses et la liste dépliable. L'organisateur est ajouté s'il manque à la liste. */
function Attendees({ event: e }: { event: CalendarEvent }) {
  const listed = e.organizer && !e.attendees.some((a) => a.name === e.organizer)
    ? [{ name: e.organizer, response: "organizer", optional: false }, ...e.attendees]
    : e.attendees;
  const more = Math.max(0, e.attendeesTotal - e.attendees.length);
  const total = listed.length + more;
  const [open, setOpen] = useState(false);
  const groups = ATTENDEE_GROUPS.map((g) => ({ ...g, people: listed.filter((a) => (a.response || "pending") === g.response) }))
    .filter((g) => g.people.length > 0);
  // Une réponse hors vocabulaire tombe dans « Sans réponse », plutôt que de disparaître.
  const known = new Set(ATTENDEE_GROUPS.map((g) => g.response));
  const odd = listed.filter((a) => !known.has(a.response || "pending"));
  if (odd.length) {
    const pending = groups.find((g) => g.response === "pending");
    if (pending) pending.people.push(...odd);
    else groups.push({ ...ATTENDEE_GROUPS[ATTENDEE_GROUPS.length - 1], people: odd });
  }
  const summary = groups.filter((g) => g.response !== "organizer").map((g) => g.count(g.people.length));
  return (
    <section aria-label="Participants" className="flex flex-col gap-2 rounded-xl border p-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="-m-1 flex items-center gap-2 rounded-md p-1 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <Users className="size-4 shrink-0 text-link" aria-hidden />
        <span className="text-sm font-medium">{total} participant{total > 1 ? "s" : ""}</span>
        <span className="min-w-0 flex-1 text-xs text-pretty text-muted-foreground">{summary.join(" · ")}</span>
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      {open && (
        <div className="flex max-h-64 flex-col gap-2.5 overflow-y-auto">
          {groups.map((g) => (
            <div key={g.response} className="flex flex-col gap-1">
              <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                {g.label}{g.response !== "organizer" && ` (${g.people.length})`}
              </span>
              <ul className="flex flex-col gap-1">
                {g.people.map((a, i) => (
                  <li key={`${a.name}-${i}`} className="flex min-w-0 items-center gap-2 text-sm">
                    <span className="relative shrink-0">
                      <InitialsAvatar name={a.name} className="size-6" />
                      {g.icon && (
                        <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border">
                          {g.icon}
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 truncate">{a.name}</span>
                    {a.optional && <span className="shrink-0 text-xs text-muted-foreground">facultatif</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {more > 0 && <span className="text-xs text-muted-foreground">Et {more} autre{more > 1 ? "s" : ""}, non listé{more > 1 ? "s" : ""} ici.</span>}
        </div>
      )}
    </section>
  );
}

/** « Préparer » une réunion à venir : la dernière fois (date, compte-rendu, transcription) et les
 *  mails du même sujet. Le fil Teams reste derrière « Ouvrir la conversation » : le lire ouvrirait
 *  la conversation dans la fenêtre Teams. */
function Prepare({
  brief,
  onOpen,
  previous,
  cr,
  crReport,
  saved,
  onOpenFile,
  mails,
  mailState,
  thread,
  onReadThread,
}: {
  /** Fiche avant réunion (MeetingBrief) ; null quand la réunion n'en a pas. */
  brief: React.ReactNode;
  onOpen: () => void;
  previous: Meeting | null;
  cr: CrState | null;
  crReport: RepoReport | null;
  saved: { path: string; name: string } | null;
  onOpenFile: (path: string) => void;
  mails: MailMessage[] | null;
  mailState: "idle" | "loading" | "unavailable";
  thread: ThreadRead | null;
  onReadThread: () => void;
}) {
  const prevDay = parseDay(previous?.date ?? null);
  return (
    <EventDisclosure label="Préparer" icon={ClipboardList} onOpen={onOpen}>
      {brief}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">Dernière fois</span>
        {previous && prevDay ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="first-letter:uppercase tabular-nums">{dayLabel(prevDay)}</span>
            {crReport ? (
              <RepoReportBadge report={crReport} />
            ) : cr === "todo" ? (
              <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium ring-1 ring-border ring-inset", CR.todo.tone)}>
                <NotebookPen className="size-3" /> {CR.todo.short}
              </span>
            ) : null}
            {saved && (
              <Chip icon={<FileText className="size-3.5" />} onClick={() => onOpenFile(saved.path)}>
                Transcription
              </Chip>
            )}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">Première fois : aucune réunion précédente de ce nom.</span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">Mails du même sujet</span>
        {mails === null ? (
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            {mailState === "loading" ? <><Loader2 className="size-3.5 animate-spin" /> Lecture de la boîte…</> : "Boîte mail pas encore lue."}
          </span>
        ) : mails.length === 0 ? (
          <span className="text-sm text-muted-foreground">Aucun dans les 30 derniers jours.</span>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {mails.map((m) => {
              const body = (
                <>
                  <Mail className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{m.subject || "(sans objet)"}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {m.from.name || m.from.address} · {m.received ? dayLabel(m.received) : ""}
                  </span>
                </>
              );
              return (
                <li key={m.id}>
                  {m.webLink ? (
                    <button
                      type="button"
                      onClick={() => void openExternal(m.webLink)}
                      title="Ouvrir dans Outlook"
                      className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 py-1 text-sm">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {thread && (
        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1">Fil de la réunion</span>
            {(thread.state === "ok" || thread.state === "error") && (
              <button type="button" onClick={onReadThread} className="rounded-sm text-xs text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                {thread.state === "error" ? "Réessayer" : "Relire"}
              </button>
            )}
          </span>
          {thread.state === "idle" ? (
            <div className="flex flex-wrap items-center gap-2">
              <Chip icon={<MessagesSquare className="size-3.5" />} onClick={onReadThread}>
                Lire le fil
              </Chip>
              <span className="text-xs text-pretty text-muted-foreground">Trame l'ouvre dans sa fenêtre Teams, sans rien y écrire.</span>
            </div>
          ) : thread.state === "loading" ? (
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Lecture du fil dans Teams…
            </span>
          ) : thread.state === "error" ? (
            <span role="alert" className="text-sm text-pretty text-destructive">{thread.error}</span>
          ) : (
            (() => {
              const lines = threadDigest(thread.messages ?? []);
              return lines.length === 0 ? (
                <span className="text-sm text-muted-foreground">Aucun message dans le fil.</span>
              ) : (
                <ul aria-label="Derniers messages du fil" className="flex flex-col gap-1.5">
                  {lines.map((m, k) => (
                    <li key={m.id ?? k} className="flex flex-col text-sm">
                      <span className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{m.mine ? "Toi" : m.sender}</span> · {m.at}
                      </span>
                      <span className="line-clamp-2 text-pretty">{m.line}</span>
                    </li>
                  ))}
                </ul>
              );
            })()
          )}
        </div>
      )}
    </EventDisclosure>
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
          <IconAction label="Mois précédent" className="size-7" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}>
            <ChevronLeft className="size-4" />
          </IconAction>
          <IconAction label="Mois suivant" className="size-7" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}>
            <ChevronRight className="size-4" />
          </IconAction>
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

/** La légende de ce qui est à l'écran, et de rien d'autre : une couleur absente ne s'explique pas. */
function Legend({ tones, marks, crs, absence, elsewhere }: {
  tones: ReadonlySet<Tone>;
  marks: ReadonlySet<EventMark | null>;
  crs: ReadonlySet<CrState | null>;
  absence: boolean;
  elsewhere: boolean;
}) {
  const rows: { key: string; mark: React.ReactNode; label: string }[] = [
    ...(Object.keys(TONE) as Tone[]).filter((t) => tones.has(t)).map((t) => ({
      key: t,
      mark: <span className={cn("size-2.5 rounded-sm", TONE[t].dot)} />,
      label: TONE[t].label,
    })),
    ...(marks.has("pending") || marks.has("tentative")
      ? [{ key: "pending", mark: <span className="size-2.5 rounded-sm opacity-70" style={HATCH} />, label: "Sans réponse ou provisoire" }] : []),
    ...(marks.has("cancelled") || marks.has("declined")
      ? [{ key: "cancelled", mark: <span className="w-2.5 text-center leading-none line-through">a</span>, label: "Annulée ou refusée" }] : []),
    ...(absence ? [{ key: "absence", mark: <span className="size-2.5 rounded-sm bg-muted" style={ABSENCE_HATCH} />, label: "Absence" }] : []),
    ...(elsewhere || marks.has("elsewhere") ? [{ key: "elsewhere", mark: <House className="size-2.5 shrink-0" />, label: "Travail à distance" }] : []),
    ...(Object.keys(CR) as CrState[]).filter((k) => crs.has(k)).map((k) => {
      const Icon = CR[k].icon;
      return { key: k, mark: <Icon className={cn("size-2.5 shrink-0", CR[k].tone)} />, label: CR[k].label };
    }),
  ];
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-semibold">Légende</span>
      <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-2">
            <span aria-hidden className="grid w-2.5 place-items-center">{r.mark}</span> {r.label}
          </li>
        ))}
      </ul>
    </div>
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
