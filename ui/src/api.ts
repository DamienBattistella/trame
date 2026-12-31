import { cutFrom } from "@/lib/calendarDelete";
import { backgroundLane, isBackground } from "@/lib/requestLane";
import { toRailPinned, type RailSection } from "@/lib/rail";
import { mapTeams, toInboxView, toTeamsOpen, type InboxView, type TeamsListing } from "@/lib/teamsBrowse";
import { agentPatchToWire, applyAgentPatch, toAgents, type McpCall } from "@/lib/mcp";
import { demoHistory } from "@/demoThread";
import { DEMO_TEAMS, demoChannelMessages } from "@/demoTeams";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentScreen } from "@/lib/agentContext";
import { NO_MESSAGE_ACTIONS, offerOf, type MessageActionsOffer, type ScheduledMessage } from "@/lib/messageActions";
import {
  Brain,
  Brief,
  BriefGithubItem,
  JiraLinkItem,
  GithubState,
  FactCheck,
  BriefRange,
  DraftItem,
  Effort,
  ConversationSort,
  UPDATE_CHECK_CHOICES,
  UpdateCheckMinutes,
  Theme,
  GithubLogin,
  GithubStatus,
  ClaudeStatus,
  ThreadActivity,
  ReactionCount,
  ThreadMessage,
  MeetingLink,
  PeopleSearch,
  PeopleSummary,
  Person,
  PersonSuggestion,
  LogFilters,
  LogItem,
  LogPage,
  MessageHit,
  Mode,
  MessageRef,
  Notice,
  ReportNotice,
  SearchScope,
  Reaction,
  RemoteMcpServer,
  RemoteMcpStatus,
  RemoteMcpTransport,
  Settings,
  SettingsPatch,
  Surface,
  WatchEntity,
  AttachmentLimits,
  PendingFile,
  Presence,
  PRESENCE_IDLE_MINUTES,
  StatusChoice, StatusDuration,
  ReflectionRun,
  Meeting,
  SavedTranscript,
  SkillsSummary,
  ReportSession,
  PublishPlan,
  RepoAnswer,
  MeetingReportTarget,
  PublishedRef,
  GithubReportState,
  MeetingReportsIndex,
  RepoReport,
  NOTIFICATION_SOUNDS,
  type NotificationSound,
  type CalendarView,
  type CalendarSource,
  type CalendarDeleteScope,
  type GoogleCalendarStatus,
  type MailAttachment,
  type MailDraft,
  type MailCalendarAction,
  type MailFocus,
  type MailFolder,
  type MailFolderCounts,
  type MailSubFolder,
  isMailSubFolder,
  MAIL_FOLDERS,
  CALLS_FILTERS,
  CALL_VIEWS,
  type CallView,
  type CallsFilter,
  type MailSource,
  type MailMessage, MailReactionKey,
  type MailMeeting,
  type MeetingAnswer,
  type MailPerson,
  type EntourageView,
  type CalendarEvent,
  type CalendarCategory,
  type NewCalendarEvent,
  type CalendarEventUpdate,
  type FileLink,
  type ReceivedFile,
} from "@/types";
import { demoSoulDetails, mapSoulDetails, SoulDetails } from "@/lib/persona";
import { setRecentReactions, type SkinTone } from "@/lib/emoji";
import { countReaction, parseReactionUsage, quickReactionsByUsage, REACTION_USAGE_KEY, type ReactionUsage } from "@/lib/reactionUsage";
import { mockBrief, mockConversations, mockDrafts, mockFavorites, mockFollowUps, mockLogs } from "@/mockData";
import { isDesktop, notify, setUpdateCheckMinutes as setDesktopUpdateCheckMinutes } from "@/desktop";
import { canNotifyCall, clearLegacyNotify, hhmm, legacyNotify, prefsOfUi, reportToasts, toasts, toScope, type NotifyPrefs, type NotifyUi } from "@/lib/notifyPrefs";
import { toast } from "sonner";
import { DemoArchive, demoTeamsSearch } from "@/lib/textSearch";
import type { GithubRef } from "@/lib/linkify";
import type { JiraTicketRef } from "@/lib/apps";
import { DEFAULT_LIMITS } from "@/lib/attachments";
import { filterLogs, isFiltered, logParams } from "@/lib/logFilters";
import { DEMO_MY_DAY, DEMO_REACH, mapMyDay, mapReachPerson, type MyDaySummary, type ReachPerson } from "@/lib/labs";
import {
  demoMorningBrief,
  mapMorningBrief,
  mapMorningTask,
  todayIso,
  type MorningBrief,
  type MorningPriority,
  type MorningTask,
  type MorningTaskSource,
} from "@/lib/morningBrief";
import {
  briefToasts,
  demoMeetingBrief,
  mapBriefNotice,
  mapMeetingBrief,
  type BriefNotice,
  type BriefTarget,
  type MeetingBrief,
} from "@/lib/meetingBrief";
import { mapEventNotice, type EventNotice } from "@/lib/eventAlerts";
import { demoCorrect } from "@/lib/demoCorrect";
import { playDemoReflection, type DemoPlan } from "@/lib/demoReflection";
import { demoSkills } from "@/lib/demoSkills";
import { demoCreateIssues, demoOutcome, demoPrompt, demoSession, demoTurn } from "@/lib/demoReport";
import { attentionOf, handledItems, UNDO_HANDLED_MS, withoutHandled } from "@/lib/pending";
import { withReading } from "@/lib/readOnView";
import { setPhotos } from "@/lib/photos";
import { lostAnswer, mailMatches } from "@/lib/mail";
import type { DraftChanges } from "@/lib/mailDraftEdit";
import { DiscussionHistoryCache, type DiscussionHistory } from "@/lib/discussionHistory";
import type { MessageReceipt, ThreadReceipts } from "@/lib/receipts";
import type { WindowPage } from "@/lib/threadWindow";
import { ListWidthPreferences, MAX_CALL_WIDTH, MIN_CALL_WIDTH, toListWidth, type ListWidths } from "@/lib/listWidths";
import type { Availability, PersonSchedule } from "@/lib/calendar";
import {
  automationsToWire, DEFAULT_AUTOMATIONS, mergeAutomations, readAutomations,
  type ActionKind, type AutomationRun,
} from "@/lib/automations";

const BRIEF_RANGES: readonly unknown[] = ["messages", "today", "24h", "7d", "30d"] satisfies BriefRange[];

/** Moteur Trame local. VITE_TRAME_PORT ne sert qu'au dev, pour un moteur de test. */
export const ENGINE = `127.0.0.1:${import.meta.env.VITE_TRAME_PORT || "8731"}`;
const HTTP = `http://${ENGINE}`;
const WS = `ws://${ENGINE}/ws`;
const SOUL_MAX_BYTES = 64 * 1024;
/** Réponse du moteur à une action annulée depuis le panneau Réflexion : pas une erreur à signaler. */
export const CANCELLED = "Action annulée.";
const MAX_REFLECTIONS = 20;

/** Ce qui est prêt dans Teams : « waiting » pendant la connexion, « off » sans Teams intégré. */
export type Readiness = { page: "waiting" | "ready" | "off"; chat: "waiting" | "ready" | "off"; since: string };

export interface TrameState {
  paused: boolean;
  screenSharing: boolean;
  brain: Brain;
  selftestOk: boolean;
  readiness: Readiness;
  onboarded: boolean;
  watchlist: WatchEntity[];
  drafts: DraftItem[];
  logs: LogItem[];
  notices: Notice[];
  /** at : heure de l'appel (ISO local), pour compter les manqués d'après la dernière visite d'Appels. */
  missedCallNotices: { id: string; caller: string; at?: string | null }[];
  /** Issues des comptes-rendus automatiques (plus récentes d'abord). */
  reportNotices: ReportNotice[];
  /** Fiches avant réunion préparées d'office (plus récentes d'abord). */
  briefNotices: BriefNotice[];
  /** Rappels du calendrier (plus récents d'abord). */
  eventNotices: EventNotice[];
  /** Gestes que le pilote Teams actif sait faire : réagir, répondre à un message précis. */
  capabilities: { react: boolean; reply: boolean; mentions: boolean; ownStatus: boolean; delete: boolean; edit: boolean };
  /** Son propre statut Teams, tel que Teams l'affiche ; null quand il ne le dit pas. */
  myPresence: Presence | null;
  /** Sa photo de profil Teams (data URL) ; null sans photo : l'icône de profil la remplace. */
  myPhoto: string | null;
  /** Change dès qu'une photo de personne est lue : les photos se relisent sur /api/photos. */
  photosRev: number;
  /** Messages envoyés quand Teams n'était pas prêt : ils partent dès qu'il l'est. */
  outbox: QueuedSend[];
  /** threadId -> compteur : change quand un message arrive ou que Trame en envoie un. */
  threadUpdates: Record<string, number>;
  /** Réponses parties seules (mode Auto), encore annulables : Trame les supprime dans Teams. */
  undoable: UndoableSend[];
  /** Ce que le mode Auto a envoyé seul aujourd'hui. */
  autoToday: { at: string; threadId: string; conversation: string; text: string }[];
  /** Dernier contrôle des repères de la page Teams ; null tant qu'il n'a pas tourné. */
  teamsCheck: TeamsCheck | null;
  /** Tes questions restées sans réponse, avec la relance proposée (jamais envoyée seule). */
  followUps: FollowUpItem[];
  /** Conversations épinglées en haut de la liste, dans l'ordre choisi. Indépendant de « Suivie ». */
  favorites: string[];
  /** Conversations archivées : hors des sections principales, de retour au premier message reçu. */
  archived: Record<string, ArchivedInfo>;
}

export type ArchivedInfo = { at: string; auto: boolean; hidden: boolean };

/** Un repère de la page Teams dont dépend Trame, introuvable. how « page » : absent au
 *  contrôle ; « usage » : absent quand une opération s'en est servie (menus). */
export interface TeamsLandmark {
  key: string;
  label: string;
  features: string[];
  how: "page" | "usage";
  at: string;
}

/** Contrôle de la page Teams web : summary dit ce qui ne marchera plus, vide si rien ne manque. */
export interface TeamsCheck {
  at: string;
  ok: boolean;
  summary: string;
  missing: TeamsLandmark[];
  /** Absents, mais leurs actions passent par l'API Teams web : ils ne servent plus qu'en repli. */
  fallback: TeamsLandmark[];
  verified: number;
  unverified: number;
}

const mapLandmark = (m: any): TeamsLandmark => ({
  key: String(m.key),
  label: String(m.label ?? m.key),
  features: Array.isArray(m.features) ? m.features.map(String) : [],
  how: m.how === "usage" ? "usage" : "page",
  at: String(m.at ?? ""),
});

function mapTeamsCheck(c: any): TeamsCheck | null {
  if (!c || typeof c !== "object") return null;
  return {
    at: String(c.at ?? ""),
    ok: Boolean(c.ok),
    summary: String(c.summary ?? ""),
    missing: (c.missing ?? []).map(mapLandmark),
    fallback: (c.fallback ?? []).map(mapLandmark),
    verified: Number(c.verified ?? 0),
    unverified: Number(c.unverified ?? 0),
  };
}

/** Une relance proposée : ta question restée sans réponse, depuis quand (ISO, heure
 *  locale), et le texte proposé, modifiable avant envoi. */
export interface FollowUpItem {
  id: string;
  threadId: string;
  conversation: string;
  question: string;
  askedAt: string;
  proposal: string;
}

function mapFollowUp(f: any): FollowUpItem {
  return {
    id: f.id,
    threadId: f.thread_id,
    conversation: f.conversation ?? "",
    question: f.question ?? "",
    askedAt: f.asked_at ?? "",
    proposal: f.proposal ?? "",
  };
}

/** Un message en file d'envoi. waiting : en attente ; sending : en cours ; failed :
 *  refusé, à ton action ; uncertain : peut-être parti, à vérifier dans Teams. */
export interface UndoableSend {
  id: string;
  threadId: string;
  conversation: string;
  text: string;
  sentAt: string;
  /** Fin de la fenêtre d'annulation (ms depuis l'époque). */
  expiresAtMs: number;
}

/** Santé de Trame (page Santé) : un point par sujet, du pire au meilleur dans `status`. */
export interface HealthReport {
  status: "ok" | "warn" | "error" | "unknown";
  items: { key: string; label: string; status: "ok" | "warn" | "error" | "unknown"; detail: string }[];
  version: string;
  uptimeS: number;
}

export interface QueuedSend {
  id: string;
  threadId: string;
  conversation: string;
  text: string;
  files: string[];
  queuedAt: string;
  attempts: number;
  status: "waiting" | "sending" | "failed" | "uncertain";
  reason: string;
}

function mapQueued(q: any): QueuedSend {
  return {
    id: q.id,
    threadId: q.thread_id,
    conversation: q.conversation,
    text: q.text ?? "",
    files: q.files ?? [],
    queuedAt: q.queued_at ?? "",
    attempts: Number(q.attempts ?? 0),
    status: q.status ?? "waiting",
    reason: q.reason ?? "",
  };
}

/** `code` : « maybe_sent », le même contenu, resté « non confirmé », semble déjà dans le fil. */
export type Result<T = {}> = ({ ok: true; error?: undefined } & T) | { ok: false; error: string; status?: number; code?: string };

export interface WatchlistEntry {
  threadId: string;
  watch: boolean;
  mode: Mode;
}

// --- mapping backend (snake_case / aliases) -> UI (camelCase) ---
function mapWatch(w: any): WatchEntity {
  return {
    threadId: w.thread_id,
    displayName: w.display_name,
    surface: w.surface as Surface,
    watch: w.watch,
    mode: w.mode,
    namedPeople: w.named_people ?? [],
    rank: typeof w.rank === "number" ? w.rank : null,
    lastActivity: w.last_activity ?? null,
    lastActivityAt: typeof w.last_activity_at === "number" ? w.last_activity_at : null,
    unread: Boolean(w.unread),
    presence: w.presence ?? null,
    muted: Boolean(w.muted),
    lastPreview: typeof w.last_preview === "string" && w.last_preview.trim() ? w.last_preview : null,
    lastPreviewMessageId: typeof w.last_preview_message_id === "string" ? w.last_preview_message_id : null,
    faces: Array.isArray(w.faces) ? w.faces.filter((n: unknown): n is string => typeof n === "string" && n.trim() !== "").slice(0, 4) : [],
  };
}
function mapDraft(d: any): DraftItem {
  return {
    id: d.id,
    threadId: d.thread_id,
    from: d.from,
    surface: d.surface as Surface,
    incoming: d.incoming,
    proposal: d.proposal,
    receivedAt: d.received_at,
    mode: d.mode,
    usedGithub: d.used_github ?? undefined,
    senderLabel: d.sender_label ?? undefined,
    replyTo: d.reply_to ? { id: d.reply_to.id ?? null, sender: d.reply_to.sender ?? "", text: d.reply_to.text, at: d.reply_to.at ?? "" } : null,
    stale: Boolean(d.stale),
    seen: Boolean(d.seen),
  };
}
function mapState(s: any): TrameState {
  return {
    paused: s.paused,
    screenSharing: s.screen_sharing,
    brain: s.brain,
    selftestOk: s.selftest_ok,
    readiness: {
      page: s.readiness?.page ?? (s.selftest_ok ? "ready" : "waiting"),
      chat: s.readiness?.chat ?? "off",
      since: s.readiness?.since ?? "",
    },
    onboarded: Boolean(s.onboarded),
    watchlist: (s.watchlist ?? []).map(mapWatch),
    drafts: (s.drafts ?? []).map(mapDraft),
    logs: (s.logs ?? []) as LogItem[],
    notices: (s.notices ?? []).map((n: any) => ({
      id: n.id,
      threadId: n.thread_id,
      conversation: n.conversation,
      from: n.from,
      text: n.text,
      at: n.at,
      surface: n.surface as Surface,
      mentioned: Boolean(n.mentioned),
      followed: Boolean(n.followed),
    })),
    missedCallNotices: s.missed_call_notices ?? [],
    briefNotices: (s.brief_notices ?? []).map(mapBriefNotice),
    eventNotices: (s.event_notices ?? []).map(mapEventNotice),
    reportNotices: (s.report_notices ?? []).map((n: any) => ({
      id: String(n.id),
      title: String(n.title ?? ""),
      body: String(n.body ?? ""),
      status: String(n.status ?? ""),
      url: String(n.url ?? ""),
      at: String(n.at ?? ""),
    })),
    capabilities: {
      react: Boolean(s.capabilities?.react),
      reply: Boolean(s.capabilities?.reply),
      mentions: Boolean(s.capabilities?.mentions),
      ownStatus: Boolean(s.capabilities?.own_status),
      delete: Boolean(s.capabilities?.delete),
      edit: Boolean(s.capabilities?.edit),
    },
    myPresence: s.my_presence ?? null,
    myPhoto: typeof s.my_photo === "string" ? s.my_photo : null,
    photosRev: Number(s.photos_rev ?? 0),
    outbox: (s.outbox ?? []).map(mapQueued),
    threadUpdates: s.thread_updates ?? {},
    autoToday: (s.auto_today ?? []).map((a: any) => ({ at: a.at ?? "", threadId: a.thread_id, conversation: a.conversation ?? "", text: a.text ?? "" })),
    undoable: (s.undoable ?? []).map((u: any) => ({
      id: u.id,
      threadId: u.thread_id,
      conversation: u.conversation,
      text: u.text ?? "",
      sentAt: u.sent_at ?? "",
      expiresAtMs: Number(u.expires_at_ms ?? 0),
    })),
    teamsCheck: mapTeamsCheck(s.teams_check),
    followUps: (s.follow_ups ?? []).map(mapFollowUp),
    favorites: Array.isArray(s.favorites) ? s.favorites.map(String) : [],
    archived: mapArchived(s.archived),
  };
}
/** Un message précis, tel que le moteur le vérifie dans Teams (auteur et texte). */
function messageRef(m: MessageRef) {
  return { id: m.id ?? null, sender: m.sender, text: m.text, at: m.at };
}
function toRemoteServers(raw: unknown): RemoteMcpServer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? ""),
      url: String(item.url ?? ""),
      transport: (item.transport === "tunnel" || item.transport === "direct" ? item.transport : "lan") as RemoteMcpTransport,
      lastSyncedAt: typeof item.last_synced_at === "number" ? item.last_synced_at : (typeof item.lastSyncedAt === "number" ? item.lastSyncedAt : null),
      lastStatus: (item.last_status === "online" || item.last_status === "offline" ? item.last_status : (item.lastStatus === "online" || item.lastStatus === "offline" ? item.lastStatus : "standby")) as RemoteMcpStatus,
      teamsAuthenticated: Boolean(item.teams_authenticated ?? item.teamsAuthenticated),
      outlookAuthenticated: Boolean(item.outlook_authenticated ?? item.outlookAuthenticated),
    }))
    .filter((s) => Boolean(s.id && s.url));
}

function remoteServersToBackend(list: RemoteMcpServer[]) {
  return list.map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    transport: s.transport,
    last_synced_at: s.lastSyncedAt,
    last_status: s.lastStatus,
    teams_authenticated: s.teamsAuthenticated,
    outlook_authenticated: s.outlookAuthenticated,
  }));
}

const DEFAULT_UPDATE_NOTIFICATION_SOUND = "UpdateChime";

function mapSettings(s: any): Settings {
  const g = s?.github ?? {};
  const f = s?.safety ?? {};
  const b = s?.brief ?? {};
  const legacySound = toSound(s?.ui?.notification_sound);
  const updateSound = s?.ui?.update_notification_sound;
  return {
    onboarded: Boolean(s?.onboarded),
    brain: s?.brain === "copilot" ? "copilot" : "claude",
    models: {
      claudeModel: String(s?.models?.claude_model ?? "haiku"),
      claudeEffort: (s?.models?.claude_effort ?? "") as Effort,
      copilotModel: String(s?.models?.copilot_model ?? "gpt-6-luna"),
      copilotEffort: (s?.models?.copilot_effort ?? "low") as Effort,
    },
    github: {
      enabled: Boolean(g.enabled),
      allRepos: Boolean(g.all_repos),
      reposAllowlist: Array.isArray(g.repos_allowlist) ? g.repos_allowlist : [],
      knowledge: g.knowledge === undefined ? true : Boolean(g.knowledge),
      write: {
        enabled: Boolean(g.write?.enabled),
        allRepos: Boolean(g.write?.all_repos),
        reposAllowlist: Array.isArray(g.write?.repos_allowlist) ? g.write.repos_allowlist : [],
        pathTemplate: String(g.write?.path_template ?? "docs/comptes-rendus/{date}-{slug}.md"),
        draft: g.write?.draft === undefined ? true : Boolean(g.write.draft),
        autoReport: Boolean(g.write?.auto_report),
        defaultRepo: typeof g.write?.default_repo === "string" ? g.write.default_repo : DEFAULT_REPORT_REPO,
      },
    },
    safety: {
      autoPauseOnScreenShare: Boolean(f.auto_pause_on_screen_share),
      selftestGate: Boolean(f.selftest_gate),
      countdownSeconds: Number(f.countdown_seconds ?? 5),
      neverAutoSendIfMessageContains: Array.isArray(f.never_auto_send_if_message_contains)
        ? f.never_auto_send_if_message_contains
        : [],
      markAutoReplies: f.mark_auto_replies === undefined ? true : Boolean(f.mark_auto_replies),
      autoMaxPerHour: Number(f.auto_max_per_hour ?? 5),
      autoQuietHours: Boolean(f.auto_quiet_hours),
      autoQuietFrom: f.auto_quiet_from ?? "19:00",
      autoQuietTo: f.auto_quiet_to ?? "08:00",
      autoWeekends: f.auto_weekends === undefined ? true : Boolean(f.auto_weekends),
    },
    brief: {
      enabled: b.enabled === undefined ? true : Boolean(b.enabled),
      lastMessages: Number(b.last_messages ?? 30),
      range: BRIEF_RANGES.includes(b.range) ? b.range : "messages",
    },
    followUps: {
      enabled: s?.follow_ups?.enabled === undefined ? true : Boolean(s.follow_ups.enabled),
      delayHours: Number(s?.follow_ups?.delay_hours ?? 24),
    },
    meetingBrief: {
      enabled: s?.meeting_brief?.enabled !== false,
      auto: s?.meeting_brief?.auto !== false,
      leadMinutes: Number(s?.meeting_brief?.lead_minutes ?? 60),
    },
    archive: {
      afterDays: Number(s?.archive?.after_days ?? 0),
      hideInTeams: Boolean(s?.archive?.hide_in_teams),
    },
    telemetry: {
      enabled: Boolean(s?.telemetry?.enabled),
      endpoint: String(s?.telemetry?.endpoint ?? ""),
      includeContent: Boolean(s?.telemetry?.include_content),
    },
    mcp: {
      enabled: Boolean(s?.mcp?.enabled),
      token: String(s?.mcp?.token ?? ""),
      allowSend: Boolean(s?.mcp?.allow_send),
      lan: Boolean(s?.mcp?.lan),
      remoteServers: toRemoteServers(s?.mcp?.remote_servers),
      agents: toAgents(s?.mcp?.agents),
    },
    teamsWeb: { enabled: Boolean(s?.teams_web?.enabled), typing: s?.teams_web?.typing !== false },
    automations: readAutomations(s?.automations, Boolean(g.write?.auto_report)),
    labs: {
      myDay: s?.labs?.my_day === true,
      reachTimes: s?.labs?.reach_times === true,
      morningBrief: s?.labs?.morning_brief === true,
    },
    reports: { format: typeof s?.reports?.format === "string" ? s.reports.format : "" },
    ui: {
      conversationSort: toSort(s?.ui?.conversation_sort),
      conversationListWidth: toListWidth(s?.ui?.conversation_list_width),
      mailListWidth: toListWidth(s?.ui?.mail_list_width),
      callPaneWidth: toListWidth(s?.ui?.call_pane_width, MIN_CALL_WIDTH, MAX_CALL_WIDTH),
      updateCheckMinutes: toCheckMinutes(s?.ui?.update_check_minutes),
      theme: s?.ui?.theme === "light" ? "light" : "dark",
      notificationSound: legacySound,
      conversationNotificationSound: toSound(s?.ui?.conversation_notification_sound, legacySound),
      mailNotificationSound: toSound(s?.ui?.mail_notification_sound, legacySound),
      updateNotificationSound: updateSound === undefined || updateSound === DEFAULT_UPDATE_NOTIFICATION_SOUND
        ? DEFAULT_UPDATE_NOTIFICATION_SOUND : toSound(updateSound),
      eventAlerts: s?.ui?.event_alerts !== false,
      eventNotificationSound: toSound(s?.ui?.event_notification_sound, "Reminder"),
      calendarView: toCalendarView(s?.ui?.calendar_view),
      calendarSource: s?.ui?.calendar_source === "google" || s?.ui?.calendar_source === "both" ? s.ui.calendar_source : "outlook",
      calendarPersonal: s?.ui?.calendar_personal === true,
      presenceCalendar: s?.ui?.presence_calendar !== false,
      presenceIdleMinutes: PRESENCE_IDLE_MINUTES.find((minutes) => minutes === s?.ui?.presence_idle_minutes) ?? 5,
      emojiTone: toneOf(s?.ui?.emoji_tone),
      entourageView: s?.ui?.entourage_view === "org" ? "org" : "list",
      orgDepth: orgDepthOf(s?.ui?.org_depth),
      mailFocus: toMailFocus(s?.ui?.mail_focus),
      mailFolder: toMailFolder(s?.ui?.mail_folder),
      mailSource: s?.ui?.mail_source === "teams" ? "teams" : "outlook",
      activityUnreadOnly: s?.ui?.activity_unread_only === true,
      callsFilter: (CALLS_FILTERS as readonly unknown[]).includes(s?.ui?.calls_filter) ? s.ui.calls_filter : "all",
      callView: (CALL_VIEWS as readonly unknown[]).includes(s?.ui?.call_view) ? s.ui.call_view : "full",
      callsSeenAt: typeof s?.ui?.calls_seen_at === "string" && SEEN_AT.test(s.ui.calls_seen_at) ? s.ui.calls_seen_at : null,
      inboxView: toInboxView(s?.ui?.inbox_view),
      teamsOpen: toTeamsOpen(s?.ui?.teams_open),
      railPinned: toRailPinned(s?.ui?.rail_pinned),
      mcpServersView: s?.ui?.mcp_servers_view === "list" ? "list" : "map",
      mailWatch: s?.ui?.mail_watch === true,
      mailKnowledge: s?.ui?.mail_knowledge !== false,
      mailSignature: typeof s?.ui?.mail_signature === "string" ? s.ui.mail_signature : "",
      notifications: s?.ui?.notifications !== false,
      notifyScope: toScope(s?.ui?.notify_scope),
      notifySilent: s?.ui?.notify_silent === true,
      notifyQuiet: s?.ui?.notify_quiet === true,
      notifyQuietFrom: hhmm(s?.ui?.notify_quiet_from, "19:00"),
      notifyQuietTo: hhmm(s?.ui?.notify_quiet_to, "08:00"),
    },
  };
}
/** Copie locale du thème, pour le premier rendu avant la réponse du moteur. */
const THEME_KEY = "trame.theme";
const toCalendarView = (v: unknown): CalendarView => (v === "day" || v === "work_week" ? v : "week");
const toMailFocus = (v: unknown): MailFocus => (v === "other" || v === "all" ? v : "focused");
// Instant enregistré de la dernière visite de la section Appels (même forme que le moteur).
const SEEN_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/;
const toMailFolder = (v: unknown): MailFolder => ((MAIL_FOLDERS as readonly unknown[]).includes(v) || isMailSubFolder(v) ? (v as MailFolder) : "inbox");
/** Niveaux de l'organigramme, 1 à 6 ; 3 par défaut. */
export const ORG_DEPTH_MAX = 6;
export const orgDepthOf = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= ORG_DEPTH_MAX ? v : 3;
const toneOf = (v: unknown): SkinTone => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 5 ? (v as SkinTone) : 0);
const toSound = (v: unknown, fallback: NotificationSound = "off"): NotificationSound =>
  NOTIFICATION_SOUNDS.includes(v as NotificationSound) ? (v as NotificationSound) : fallback;
const toSort = (v: unknown): ConversationSort => (v === "alpha" ? v : "recent");
const toCheckMinutes = (v: unknown): UpdateCheckMinutes =>
  UPDATE_CHECK_CHOICES.includes(v as UpdateCheckMinutes) ? (v as UpdateCheckMinutes) : 15;
function mapCheck(c: any): FactCheck {
  return {
    threadId: c.thread_id,
    checkedAt: c.checked_at,
    claims: (c.claims ?? []).map((x: any) => ({ excerpt: x.excerpt, verdict: x.verdict, source: x.source ?? "", fix: x.fix ?? null })),
    sources: { messages: c.sources?.messages ?? 0, people: c.sources?.people ?? 0, github: c.sources?.github ?? 0 },
  };
}

/** Démo : relit le message contre le fil de démonstration (PR #214, « avant ce soir »). */
function demoCheck(threadId: string, who: string, text: string): FactCheck {
  const asked = `${who}, 10:02 : « Tu peux relire la PR #214 avant ce soir ? »`;
  const claims: FactCheck["claims"] = [];
  for (const m of text.matchAll(/#\d+/g)) {
    claims.push(m[0] === "#214"
      ? { excerpt: m[0], verdict: "ok", source: asked, fix: null }
      : { excerpt: m[0], verdict: "contredit", source: asked, fix: "#214" });
  }
  for (const m of text.matchAll(/\b\d{1,2} ?h(?: ?\d{2})?\b/gi)) {
    claims.push({ excerpt: m[0], verdict: "non_verifiable", source: asked, fix: "ce soir" });
  }
  const order = { contredit: 0, non_verifiable: 1, ok: 2 } as const;
  claims.sort((a, b) => order[a.verdict] - order[b.verdict]);
  const now = new Date();
  const at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return { threadId, checkedAt: at, claims, sources: { messages: 3, people: 1, github: 0 } };
}

function mapBrief(b: any): Brief {
  return {
    threadId: b.thread_id,
    displayName: b.display_name,
    generatedAt: b.generated_at,
    summary: b.summary ?? "",
    openPoints: b.open_points ?? [],
    topics: b.topics ?? [],
    githubEnabled: Boolean(b.github_enabled),
    github: (b.github ?? []).map(mapGithub),
    sources: {
      messages: Number(b.sources?.messages ?? 0),
      reposSearched: Number(b.sources?.repos_searched ?? 0),
      range: BRIEF_RANGES.includes(b.sources?.range) ? b.sources.range : "messages",
    },
  };
}
function mapGithub(g: any): BriefGithubItem {
  return {
    kind: g.kind,
    repo: g.repo,
    number: g.number ?? null,
    title: g.title,
    state: g.state ?? null,
    url: g.url,
    why: g.why ?? "",
    summary: typeof g.summary === "string" ? g.summary : "",
    author: typeof g.author === "string" ? g.author : "",
    labels: Array.isArray(g.labels) ? g.labels.filter((l: unknown) => typeof l === "string") : [],
    updatedAt: typeof g.updated_at === "string" ? g.updated_at : null,
    labelColors: Array.isArray(g.label_colors) ? g.label_colors.map((c: unknown) => (typeof c === "string" ? c : "")) : [],
    draft: g.draft === true,
    stateReason: typeof g.state_reason === "string" ? g.state_reason : "",
  };
}
const DEMO_LINK_STATES: GithubState[] = ["open", "merged", "closed"];
function mapHit(h: any): MessageHit {
  return {
    threadId: h.thread_id ?? null,
    conversation: h.conversation,
    sender: h.sender,
    at: h.at,
    mine: Boolean(h.mine),
    text: h.text,
    excerpt: h.excerpt,
    match: Array.isArray(h.match) ? [h.match[0], h.match[1]] : null,
    links: Array.isArray(h.links) ? h.links : [],
    messageId: typeof h.message_id === "string" && h.message_id ? h.message_id : null,
  };
}

function mapPeople(p: any): PeopleSummary {
  return {
    loaded: Boolean(p?.loaded),
    count: Number(p?.count ?? 0),
    source: typeof p?.source === "string" ? p.source : null,
    generatedAt: typeof p?.generated_at === "string" ? p.generated_at : null,
  };
}
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
function mapPerson(p: any): Person {
  return {
    name: String(p?.name ?? ""),
    aliases: Array.isArray(p?.aliases) ? p.aliases.filter((a: unknown) => typeof a === "string") : [],
    role: text(p?.role),
    team: text(p?.team),
    manager: text(p?.manager),
    relation: text(p?.relation),
    tone: text(p?.tone),
    note: text(p?.note),
  };
}
function mapSuggestion(p: any): PersonSuggestion {
  return {
    name: String(p?.name ?? ""),
    role: text(p?.role),
    team: text(p?.team),
    manager: text(p?.manager),
    source: p?.source === "teams" ? "teams" : "entourage",
    threadId: text(p?.thread_id),
  };
}
const foldName = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const wordsMatch = (name: string, query: string) => {
  const tokens = foldName(name).split(/[^a-z0-9]+/).filter(Boolean);
  const words = foldName(query).split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => tokens.some((t) => t.startsWith(w)));
};
// Démo : un petit entourage et ce que la recherche de Teams trouverait en plus.
const DEMO_ENTOURAGE: Person[] = [
  { name: "Hugo Lannes", role: "Architecte", team: "Interop", manager: "Sofia Marino" },
  { name: "Élodie Faure", role: "Testeuse", team: "Qualité", manager: "Sofia Marino" },
  { name: "Lucas Bernard", role: "Développeur interop", team: "Hexagone", manager: "Sofia Marino" },
  { name: "Sofia Marino", role: "Cheffe de projet", team: "Interop", manager: null },
].map((p) => ({ aliases: [], relation: null, tone: null, note: null, ...p }));
const DEMO_TEAMS_PEOPLE = ["Alice Martin", "Antoine Girard", "Nadia Benali", "Thomas Petit"];
const demoStarted = new Set<string>();
/** Démo : messages « reçus » pendant la session (window.__trameDemoIncoming), pour voir le fil suivre. */
const demoIncoming = new Map<string, ThreadMessage[]>();
/** Démo : les conversations de réunion ont un lien de réunion, la première est en cours. */
const demoMeeting = (threadId: string): MeetingLink | null => {
  const m = /^19:meeting_x(\d+)@thread\.v2$/.exec(threadId);
  if (!m) return null;
  const url = `https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo${m[1]}%40thread.v2/0`;
  return { url, live: m[1] === "0" };
};

let demoPeople: PeopleSummary = { loaded: false, count: 0, source: null, generatedAt: null };
let demoPeopleList: Person[] = [];

function mapClaudeStatus(c: any): ClaudeStatus {
  return {
    installed: Boolean(c?.installed),
    loggedIn: Boolean(c?.logged_in),
    account: typeof c?.account === "string" && c.account ? c.account : null,
    plan: typeof c?.plan === "string" && c.plan ? c.plan : null,
    loginPending: Boolean(c?.login_pending),
    loginUrl: typeof c?.login_url === "string" && c.login_url ? c.login_url : null,
  };
}
// Démo : Claude installé, pas encore connecté ; la connexion aboutit après quelques secondes.
let demoClaude: ClaudeStatus = { installed: true, loggedIn: false, account: null, plan: null, loginPending: false, loginUrl: null };
let demoClaudeLoginAt = 0;

function mapGithubStatus(g: any): GithubStatus {
  return {
    installed: Boolean(g?.installed),
    loggedIn: Boolean(g?.logged_in),
    account: typeof g?.account === "string" && g.account ? g.account : null,
    scopes: Array.isArray(g?.scopes) ? g.scopes : [],
    ssoBlocked: Array.isArray(g?.sso_blocked) ? g.sso_blocked : [],
    loginPending: Boolean(g?.login_pending),
    loginResult: g?.login_result === "ok" || g?.login_result === "failed" ? g.login_result : null,
    loginError: typeof g?.login_error === "string" && g.login_error ? g.login_error : null,
  };
}
function settingsPatchToWire(p: SettingsPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.onboarded !== undefined) out.onboarded = p.onboarded;
  if (p.brain !== undefined) out.brain = p.brain;
  if (p.models) {
    const m: Record<string, unknown> = {};
    if (p.models.claudeModel !== undefined) m.claude_model = p.models.claudeModel;
    if (p.models.claudeEffort !== undefined) m.claude_effort = p.models.claudeEffort;
    if (p.models.copilotModel !== undefined) m.copilot_model = p.models.copilotModel;
    if (p.models.copilotEffort !== undefined) m.copilot_effort = p.models.copilotEffort;
    out.models = m;
  }
  if (p.github) {
    const g: Record<string, unknown> = {};
    if (p.github.enabled !== undefined) g.enabled = p.github.enabled;
    if (p.github.allRepos !== undefined) g.all_repos = p.github.allRepos;
    if (p.github.reposAllowlist !== undefined) g.repos_allowlist = p.github.reposAllowlist;
    if (p.github.knowledge !== undefined) g.knowledge = p.github.knowledge;
    if (p.github.write) {
      const w: Record<string, unknown> = {};
      if (p.github.write.enabled !== undefined) w.enabled = p.github.write.enabled;
      if (p.github.write.allRepos !== undefined) w.all_repos = p.github.write.allRepos;
      if (p.github.write.reposAllowlist !== undefined) w.repos_allowlist = p.github.write.reposAllowlist;
      if (p.github.write.pathTemplate !== undefined) w.path_template = p.github.write.pathTemplate;
      if (p.github.write.draft !== undefined) w.draft = p.github.write.draft;
      if (p.github.write.autoReport !== undefined) w.auto_report = p.github.write.autoReport;
      if (p.github.write.defaultRepo !== undefined) w.default_repo = p.github.write.defaultRepo;
      g.write = w;
    }
    out.github = g;
  }
  if (p.safety) {
    const f: Record<string, unknown> = {};
    if (p.safety.autoPauseOnScreenShare !== undefined) f.auto_pause_on_screen_share = p.safety.autoPauseOnScreenShare;
    if (p.safety.selftestGate !== undefined) f.selftest_gate = p.safety.selftestGate;
    if (p.safety.countdownSeconds !== undefined) f.countdown_seconds = p.safety.countdownSeconds;
    if (p.safety.neverAutoSendIfMessageContains !== undefined)
      f.never_auto_send_if_message_contains = p.safety.neverAutoSendIfMessageContains;
    if (p.safety.markAutoReplies !== undefined) f.mark_auto_replies = p.safety.markAutoReplies;
    if (p.safety.autoMaxPerHour !== undefined) f.auto_max_per_hour = p.safety.autoMaxPerHour;
    if (p.safety.autoQuietHours !== undefined) f.auto_quiet_hours = p.safety.autoQuietHours;
    if (p.safety.autoQuietFrom !== undefined) f.auto_quiet_from = p.safety.autoQuietFrom;
    if (p.safety.autoQuietTo !== undefined) f.auto_quiet_to = p.safety.autoQuietTo;
    if (p.safety.autoWeekends !== undefined) f.auto_weekends = p.safety.autoWeekends;
    out.safety = f;
  }
  if (p.brief) {
    const b: Record<string, unknown> = {};
    if (p.brief.enabled !== undefined) b.enabled = p.brief.enabled;
    if (p.brief.lastMessages !== undefined) b.last_messages = p.brief.lastMessages;
    if (p.brief.range !== undefined) b.range = p.brief.range;
    out.brief = b;
  }
  if (p.followUps) {
    const f: Record<string, unknown> = {};
    if (p.followUps.enabled !== undefined) f.enabled = p.followUps.enabled;
    if (p.followUps.delayHours !== undefined) f.delay_hours = p.followUps.delayHours;
    out.follow_ups = f;
  }
  if (p.meetingBrief) {
    const m: Record<string, unknown> = {};
    if (p.meetingBrief.enabled !== undefined) m.enabled = p.meetingBrief.enabled;
    if (p.meetingBrief.auto !== undefined) m.auto = p.meetingBrief.auto;
    if (p.meetingBrief.leadMinutes !== undefined) m.lead_minutes = p.meetingBrief.leadMinutes;
    out.meeting_brief = m;
  }
  if (p.archive) {
    const a: Record<string, unknown> = {};
    if (p.archive.afterDays !== undefined) a.after_days = p.archive.afterDays;
    if (p.archive.hideInTeams !== undefined) a.hide_in_teams = p.archive.hideInTeams;
    out.archive = a;
  }
  // Seul « typing » se règle ici : « Teams intégré » lui-même n'a pas d'interrupteur.
  if (p.teamsWeb?.typing !== undefined) out.teams_web = { typing: p.teamsWeb.typing };
  if (p.telemetry) {
    const t: Record<string, unknown> = {};
    if (p.telemetry.enabled !== undefined) t.enabled = p.telemetry.enabled;
    if (p.telemetry.endpoint !== undefined) t.endpoint = p.telemetry.endpoint;
    if (p.telemetry.includeContent !== undefined) t.include_content = p.telemetry.includeContent;
    out.telemetry = t;
  }
  if (p.mcp) {
    const m: Record<string, unknown> = agentPatchToWire(p.mcp);
    if (p.mcp.enabled !== undefined) m.enabled = p.mcp.enabled;
    if (p.mcp.regenerateToken) m.regenerate_token = true;
    if (p.mcp.allowSend !== undefined) m.allow_send = p.mcp.allowSend;
    if (p.mcp.lan !== undefined) m.lan = p.mcp.lan;
    if (p.mcp.remoteServers !== undefined) m.remote_servers = remoteServersToBackend(p.mcp.remoteServers);
    out.mcp = m;
  }
  if (p.automations) out.automations = automationsToWire(p.automations);
  if (p.labs) {
    const l: Record<string, unknown> = {};
    if (p.labs.myDay !== undefined) l.my_day = p.labs.myDay;
    if (p.labs.reachTimes !== undefined) l.reach_times = p.labs.reachTimes;
    if (p.labs.morningBrief !== undefined) l.morning_brief = p.labs.morningBrief;
    out.labs = l;
  }
  if (p.reports?.format !== undefined) out.reports = { format: p.reports.format };
  if (p.ui) {
    const u: Record<string, unknown> = {};
    if (p.ui.conversationSort !== undefined) u.conversation_sort = p.ui.conversationSort;
    if (p.ui.conversationListWidth !== undefined) u.conversation_list_width = p.ui.conversationListWidth;
    if (p.ui.mailListWidth !== undefined) u.mail_list_width = p.ui.mailListWidth;
    if (p.ui.callPaneWidth !== undefined) u.call_pane_width = p.ui.callPaneWidth;
    if (p.ui.updateCheckMinutes !== undefined) u.update_check_minutes = p.ui.updateCheckMinutes;
    if (p.ui.theme !== undefined) u.theme = p.ui.theme;
    if (p.ui.notificationSound !== undefined) u.notification_sound = p.ui.notificationSound;
    if (p.ui.conversationNotificationSound !== undefined) u.conversation_notification_sound = p.ui.conversationNotificationSound;
    if (p.ui.mailNotificationSound !== undefined) u.mail_notification_sound = p.ui.mailNotificationSound;
    if (p.ui.updateNotificationSound !== undefined) u.update_notification_sound = p.ui.updateNotificationSound;
    if (p.ui.eventAlerts !== undefined) u.event_alerts = p.ui.eventAlerts;
    if (p.ui.eventNotificationSound !== undefined) u.event_notification_sound = p.ui.eventNotificationSound;
    if (p.ui.calendarView !== undefined) u.calendar_view = p.ui.calendarView;
    if (p.ui.calendarSource !== undefined) u.calendar_source = p.ui.calendarSource;
    if (p.ui.calendarPersonal !== undefined) u.calendar_personal = p.ui.calendarPersonal;
    if (p.ui.presenceCalendar !== undefined) u.presence_calendar = p.ui.presenceCalendar;
    if (p.ui.presenceIdleMinutes !== undefined) u.presence_idle_minutes = p.ui.presenceIdleMinutes;
    if (p.ui.emojiTone !== undefined) u.emoji_tone = p.ui.emojiTone;
    if (p.ui.entourageView !== undefined) u.entourage_view = p.ui.entourageView;
    if (p.ui.orgDepth !== undefined) u.org_depth = p.ui.orgDepth;
    if (p.ui.mailFocus !== undefined) u.mail_focus = p.ui.mailFocus;
    if (p.ui.mailFolder !== undefined) u.mail_folder = p.ui.mailFolder;
    if (p.ui.mailSource !== undefined) u.mail_source = p.ui.mailSource;
    if (p.ui.mailWatch !== undefined) u.mail_watch = p.ui.mailWatch;
    if (p.ui.mailKnowledge !== undefined) u.mail_knowledge = p.ui.mailKnowledge;
    if (p.ui.mailSignature !== undefined) u.mail_signature = p.ui.mailSignature;
    if (p.ui.activityUnreadOnly !== undefined) u.activity_unread_only = p.ui.activityUnreadOnly;
    if (p.ui.callsFilter !== undefined) u.calls_filter = p.ui.callsFilter;
    if (p.ui.callView !== undefined) u.call_view = p.ui.callView;
    if (p.ui.callsSeenAt !== undefined && p.ui.callsSeenAt !== null) u.calls_seen_at = p.ui.callsSeenAt;
    if (p.ui.inboxView !== undefined) u.inbox_view = p.ui.inboxView;
    if (p.ui.teamsOpen !== undefined) u.teams_open = p.ui.teamsOpen;
    if (p.ui.railPinned !== undefined) u.rail_pinned = p.ui.railPinned;
    if (p.ui.mcpServersView !== undefined) u.mcp_servers_view = p.ui.mcpServersView;
    if (p.ui.notifications !== undefined) u.notifications = p.ui.notifications;
    if (p.ui.notifyScope !== undefined) u.notify_scope = p.ui.notifyScope;
    if (p.ui.notifySilent !== undefined) u.notify_silent = p.ui.notifySilent;
    if (p.ui.notifyQuiet !== undefined) u.notify_quiet = p.ui.notifyQuiet;
    if (p.ui.notifyQuietFrom !== undefined) u.notify_quiet_from = p.ui.notifyQuietFrom;
    if (p.ui.notifyQuietTo !== undefined) u.notify_quiet_to = p.ui.notifyQuietTo;
    out.ui = u;
  }
  return out;
}
export function mergeSettings(s: Settings, p: SettingsPatch): Settings {
  const merged = mergeSettingsSections(s, p);
  // Un seul réglage : l'interrupteur de la PR automatique a deux noms (GitHub, Automatisations).
  const pr = p.automations?.reportReady?.reportPr?.enabled ?? p.github?.write?.autoReport;
  if (pr === undefined) return merged;
  return {
    ...merged,
    github: { ...merged.github, write: { ...merged.github.write, autoReport: pr } },
    automations: mergeAutomations(merged.automations, { reportReady: { reportPr: { enabled: pr } } }),
  };
}

function mergeSettingsSections(s: Settings, p: SettingsPatch): Settings {
  return {
    ...s,
    ...(p.onboarded !== undefined && { onboarded: p.onboarded }),
    ...(p.brain !== undefined && { brain: p.brain }),
    models: { ...s.models, ...p.models },
    github: { ...s.github, ...p.github, write: { ...s.github.write, ...p.github?.write } },
    safety: { ...s.safety, ...p.safety },
    brief: { ...s.brief, ...p.brief },
    followUps: { ...s.followUps, ...p.followUps },
    meetingBrief: { ...s.meetingBrief, ...p.meetingBrief },
    archive: { ...s.archive, ...p.archive },
    telemetry: { ...s.telemetry, ...p.telemetry },
    teamsWeb: { ...s.teamsWeb, ...p.teamsWeb },
    labs: { ...s.labs, ...p.labs },
    reports: { ...s.reports, ...p.reports },
    automations: mergeAutomations(s.automations, p.automations),
    ui: { ...s.ui, ...p.ui },
    mcp: {
      enabled: p.mcp?.enabled ?? s.mcp.enabled,
      token: p.mcp?.enabled && !s.mcp.token ? "demo-jeton-local" : s.mcp.token,
      allowSend: p.mcp?.allowSend ?? s.mcp.allowSend,
      lan: p.mcp?.lan ?? s.mcp.lan,
      remoteServers: p.mcp?.remoteServers ?? s.mcp.remoteServers,
      agents: applyAgentPatch(s.mcp.agents, p.mcp ?? {}),
    },
  };
}

/** État initial : exemple dans un navigateur sans moteur, vide dans l'application
 *  (jamais de fausses conversations à l'écran d'un vrai poste). */
function mockState(): TrameState {
  if (isDesktop()) {
    return { paused: false, screenSharing: false, brain: "claude", selftestOk: false, readiness: { page: "waiting", chat: "off", since: "" }, onboarded: false, watchlist: [], drafts: [], logs: [], notices: [], missedCallNotices: [], reportNotices: [], briefNotices: [], eventNotices: [], capabilities: { react: false, reply: false, mentions: false, ownStatus: false, delete: false, edit: false }, myPresence: null, myPhoto: null, photosRev: 0, outbox: [], threadUpdates: {}, undoable: [], autoToday: [], teamsCheck: null, followUps: [], favorites: [], archived: {} };
  }
  return {
    paused: false,
    screenSharing: false,
    brain: "claude",
    selftestOk: true,
    readiness: { page: "ready", chat: "ready", since: "" },
    onboarded: false,
    watchlist: mockConversations.map((c) => ({ ...c })),
    drafts: mockDrafts.map((d) => ({ ...d })),
    logs: mockLogs.map((l) => ({ ...l })),
    notices: [],
    missedCallNotices: [],
    reportNotices: [],
    briefNotices: [],
    eventNotices: [],
    capabilities: { react: true, reply: true, mentions: true, ownStatus: true, delete: true, edit: true },
    myPresence: "available",
    myPhoto: null,
    photosRev: 0,
    outbox: [],
    threadUpdates: {},
    undoable: [],
    autoToday: [],
    teamsCheck: null,
    followUps: mockFollowUps.map((f) => ({ ...f })),
    favorites: [...mockFavorites],
    archived: {},
  };
}

/** Dépôt où vont la plupart des comptes-rendus, tant que l'utilisateur n'en a pas choisi un autre. */
export const DEFAULT_REPORT_REPO = "Dedalus-ERP-PAS/alliage";

// Réglages du mode démo : vivent le temps de la session.
let localSettings: Settings = {
  onboarded: false,
  brain: "claude",
  models: { claudeModel: "haiku", claudeEffort: "", copilotModel: "gpt-6-luna", copilotEffort: "low" },
  github: {
    enabled: true,
    allRepos: true,
    reposAllowlist: [],
    knowledge: true,
    write: { enabled: false, allRepos: false, reposAllowlist: ["Wifsimster/passerelle"], pathTemplate: "docs/comptes-rendus/{date}-{slug}.md", draft: true, autoReport: false, defaultRepo: DEFAULT_REPORT_REPO },
  },
  safety: {
    autoPauseOnScreenShare: true,
    selftestGate: true,
    countdownSeconds: 5,
    neverAutoSendIfMessageContains: ["RH", "confidentiel", "salaire"],
    markAutoReplies: true,
    autoMaxPerHour: 5,
    autoQuietHours: false,
    autoQuietFrom: "19:00",
    autoQuietTo: "08:00",
    autoWeekends: true,
  },
  brief: { enabled: true, lastMessages: 30, range: "messages" },
  followUps: { enabled: true, delayHours: 24 },
  meetingBrief: { enabled: true, auto: true, leadMinutes: 60 },
  archive: { afterDays: 0, hideInTeams: false },
  telemetry: { enabled: false, endpoint: "", includeContent: false },
  mcp: { enabled: false, token: "", allowSend: false, lan: false, remoteServers: [], agents: [] },
  teamsWeb: { enabled: false, typing: true },
  labs: { myDay: false, reachTimes: false, morningBrief: false },
  reports: { format: "" },
  automations: DEFAULT_AUTOMATIONS,
  ui: {
    conversationSort: "recent", updateCheckMinutes: 15, theme: "dark", notificationSound: "off",
    conversationListWidth: null, mailListWidth: null, callPaneWidth: null,
    conversationNotificationSound: "off", mailNotificationSound: "off", updateNotificationSound: DEFAULT_UPDATE_NOTIFICATION_SOUND,
    eventAlerts: true, eventNotificationSound: "Reminder",
    calendarView: "week", calendarSource: "outlook", calendarPersonal: false, emojiTone: 0, entourageView: "list", orgDepth: 3,
    presenceCalendar: true, presenceIdleMinutes: 5,
    mailFocus: "focused", mailFolder: "inbox", mailSource: "outlook", mailSignature: "", activityUnreadOnly: false, mailWatch: false, mailKnowledge: true,
    notifications: true, notifyScope: "all", notifySilent: false, notifyQuiet: false, notifyQuietFrom: "19:00", notifyQuietTo: "08:00",
    callsFilter: "all", callsSeenAt: null, callView: "full", inboxView: "chats", teamsOpen: [], railPinned: [], mcpServersView: "map",
  },
};
const localBriefs = new Map<string, Brief>();
const localMorningBriefs = new Map<string, MorningBrief>();
/** Mode démo : fiches avant réunion préparées pendant la session. */
const localMeetingBriefs = new Map<string, MeetingBrief>();
// Recherche du mode démo : comme le moteur, seuls les messages déjà lus (reçus ou ouverts).
const demoArchive = new DemoArchive();
for (const d of mockDrafts) demoArchive.add(d.threadId, [{ sender: d.from, text: d.incoming, at: d.receivedAt, mine: false }]);
/** Démo : message de statut. */
let demoStatusMessage = "";
/** Démo : réactions posées, par conversation et message. */
const demoReactions = new Map<string, Reaction[]>();
/** Mode démo : messages supprimés, par « conversation/id ». */
const demoDeleted = new Set<string>();
/** Mode démo : messages modifiés, nouveau texte par « conversation/id ». */
const demoEdited = new Map<string, string>();
/** Ce que Teams affiche à la place d'un message supprimé. */
export const DELETED_TEXT = "Ce message a été supprimé.";

// GitHub du mode démo : non connecté au départ, connecté ~6 s après le début de la connexion.
const DEMO_GITHUB_ACCOUNT = "Wifsimster";
const DEMO_LOGIN_MS = 6000;
let localGithub: GithubStatus = {
  installed: true,
  loggedIn: false,
  account: null,
  scopes: [],
  ssoBlocked: [],
  loginPending: false,
};
let localLoginStartedAt = 0;
function demoGithubStatus(): GithubStatus {
  if (localGithub.loginPending && Date.now() - localLoginStartedAt >= DEMO_LOGIN_MS) {
    localGithub = {
      ...localGithub,
      loggedIn: true,
      loginPending: false,
      account: DEMO_GITHUB_ACCOUNT,
      scopes: ["repo", "read:org"],
    };
  }
  return localGithub;
}

// Publication GitHub du mode démo : un dépôt lié déduit, une PR brouillon simulée, et le
// badge « déjà publié » qui apparaît sur la réunion une fois la PR ouverte.
const DEMO_WRITE_REPO = "Wifsimster/passerelle";
const demoPublishedReports: Record<string, PublishedRef> = {};
const demoPublishedMeetings = new Set<string>();
/** Dépôts proposés en démo : ceux d'un compte avec une organisation bien fournie. */
function demoWritableRepos(): string[] {
  const w = localSettings.github.write;
  const org = ["alliage", "hexaflux", "hexagone-referentials", "erp-pas-rd-infra", "foundation-skills"].map((r) => `Dedalus-ERP-PAS/${r}`);
  return Array.from(new Set([DEMO_WRITE_REPO, ...(w.defaultRepo ? [w.defaultRepo] : []), ...org, ...w.reposAllowlist]));
}

function demoPublishPlan(reportId: string, meetingId: string, title: string, date: string | null): PublishPlan {
  const w = localSettings.github.write;
  const slug = (title || "compte-rendu").normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60);
  const path = `docs/comptes-rendus/${date ? date + "-" : ""}${slug}.md`;
  const branch = `trame/compte-rendu/${date ? date + "-" : ""}${slug}`;
  const already = demoPublishedReports[reportId] ?? null;
  const status = demoGithubStatus();
  const blocked = !w.enabled
    ? "L'ouverture de pull requests est désactivée (Réglages › GitHub)."
    : !status.loggedIn
      ? "Connecte-toi d'abord à GitHub (Réglages › GitHub)."
      : "";
  return {
    reportId, writeEnabled: w.enabled, repo: DEMO_WRITE_REPO,
    repoReason: "lien GitHub vers Wifsimster/passerelle dans la transcription", repoConfident: true,
    path, branch, base: "main", draft: w.draft, repos: demoWritableRepos(),
    state: already
      ? { repo: DEMO_WRITE_REPO, exists: false, prUrl: already.url, prNumber: already.number, prDraft: already.draft, reason: "une pull request ouvre déjà ce compte-rendu", path, branch }
      : { repo: DEMO_WRITE_REPO, exists: false, path, branch },
    blocked,
  };
}
function demoReportState(meetingId: string): GithubReportState {
  const pub = demoPublishedMeetings.has(meetingId);
  if (!pub) return { repo: null };
  return { repo: DEMO_WRITE_REPO, exists: false, prUrl: `https://github.com/${DEMO_WRITE_REPO}/pull/215`, prNumber: 215, prDraft: true, reason: "une pull request ouvre déjà ce compte-rendu", repoConfident: true };
}

// Comptes-rendus déjà dans le dépôt de démo, écrits ailleurs que dans Trame : un sûr, un
// probable, un en PR brouillon, et une réunion sans compte-rendu mais avec un autre du même jour.
const DEMO_REPORTS_REPO = "Wifsimster/passerelle";
function demoMeetingReports(meetings: { meetingId: string; title: string; date: string | null }[]): MeetingReportsIndex {
  const results: MeetingReportsIndex["results"] = {};
  const slug = (t: string) => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 50);
  const rep = (m: { title: string; date: string | null }, folder: string, extra: Partial<RepoReport> = {}): RepoReport => {
    const label = `${folder}/${m.date}-${slug(m.title)}`;
    return { repo: DEMO_REPORTS_REPO, path: `docs/reports/${label}.md`, date: m.date ?? "", label,
      url: `https://github.com/${DEMO_REPORTS_REPO}/blob/HEAD/docs/reports/${label}.md`, sure: true, ...extra };
  };
  meetings.forEach((m, i) => {
    if (!m.date) return;
    const k = i % 5;
    if (k === 0) results[m.meetingId] = { match: rep(m, "core"), sameDay: [] };
    else if (k === 1) results[m.meetingId] = { match: rep(m, "interop", { sure: false }), sameDay: [] };
    else if (k === 2) {
      const r = rep(m, "gap", { prNumber: 87, prDraft: true, prUrl: `https://github.com/${DEMO_REPORTS_REPO}/pull/87` });
      results[m.meetingId] = { match: { ...r, url: r.prUrl! }, sameDay: [] };
    } else if (k === 3) results[m.meetingId] = { match: null, sameDay: [rep({ title: "Catalogue des rôles", date: m.date }, "core")] };
    else results[m.meetingId] = { match: null, sameDay: [] };
  });
  return { repos: [DEMO_REPORTS_REPO], results, reason: "" };
}

export type BriefPrefs = Settings["brief"] & { github: boolean };
const prefsOf = (s: Settings): BriefPrefs => ({ ...s.brief, github: s.github.enabled });


// « API Teams web » : voie suivie par action (appel API depuis la page / DOM) et santé de la
/** Une entrée du flux « Activité » de Teams. */
export type TeamsActivityPlace = "channel" | "meeting" | "chat" | "group" | "app" | "";
export type TeamsActivityItem = {
  kind: "mention" | "reply" | "reaction" | "other";
  type: string;
  /** Sous-type Teams : pour une mention, « person », « team », « channel », « tag »… */
  subtype: string;
  at: string | null;
  from: string;
  conversation: string;
  threadId: string | null;
  messageId: string | null;
  preview: string;
  /** Où ça s'est passé, lu dans l'id de la conversation (canal, réunion, groupe…). */
  place: TeamsActivityPlace;
  /** Clé de la réaction (« like ») et son emoji quand le moteur le connaît. */
  reaction: string;
  emoji: string;
  /** Application qui notifie (Workday, Planner…), équipe d'un canal, membres, canal privé. */
  app: string;
  team: string;
  members: number;
  privateChannel: boolean;
  /** Non lu dans Teams (la notification ne porte pas encore « isread »). */
  unread: boolean;
  /** Id de la notification elle-même, pour la marquer lue dans Teams ; null : pas possible. */
  id?: string | null;
};
/** Activité de démonstration : de quoi voir le volet sans Teams (mêmes formes que le moteur). */
export function demoTeamsActivity(now = Date.now()): { activity: TeamsActivityItem[]; calls: TeamsCall[] } {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const base = { subtype: "", conversation: "", threadId: null, messageId: null, place: "" as TeamsActivityPlace, reaction: "", emoji: "", app: "", team: "", members: 0, privateChannel: false, unread: false };
  const activity: TeamsActivityItem[] = [
    { ...base, kind: "reaction", type: "reactionInChat", at: at(4), unread: true, from: "Hugo Lambert", conversation: "Hugo Lambert", place: "chat", reaction: "like", emoji: "👍", threadId: "19:bb22@thread.v2", messageId: "11", preview: "Demande-lui directement, il saura faire" },
    { ...base, kind: "reaction", type: "reactionInChat", at: at(6), from: "Sofia Marino", conversation: "Developers", team: "Plateforme", place: "channel", reaction: "heart", emoji: "❤️", messageId: "12", preview: "Déploiement en cours" },
    { ...base, kind: "reaction", type: "reactionInChat", at: at(9), from: "Lucas Bernard", conversation: "Developers", team: "Plateforme", place: "channel", reaction: "fire", emoji: "🔥", messageId: "12", preview: "Déploiement en cours" },
    { ...base, kind: "mention", type: "mention", subtype: "channel", at: at(21), from: "Sofia Marino", conversation: "Developers", team: "Plateforme", place: "channel", messageId: "13", preview: "Tout le monde : on gèle les merges le temps du déploiement." },
    { ...base, kind: "mention", type: "mention", subtype: "person", at: at(87), unread: true, from: "Anna Keller", conversation: "Point migration hebdo", place: "meeting", threadId: "19:meeting_ff66@thread.v2", messageId: "14", preview: "Tu peux ajouter un peu de détail au ticket ? Il nous faut le mapping d'abord." },
    { ...base, kind: "reply", type: "reply", at: at(150), from: "Paul Girard", conversation: "Support", team: "Produit", place: "channel", privateChannel: true, messageId: "15", preview: "Rappel : pensez à saisir vos temps avant ce soir." },
    { ...base, kind: "mention", type: "mention", subtype: "tag", at: at(200), from: "Nora Haddad", conversation: "Assistants IA (licences)", place: "group", members: 14, threadId: "19:cc33@thread.v2", messageId: "16", preview: "Bonjour à tous, comme convenu voici le point sur les licences…" },
    { ...base, kind: "other", type: "msGraph", at: at(240), from: "Service RH", place: "app", app: "Workday", preview: "L'application mobile est disponible : téléchargez-la depuis votre store." },
    { ...base, kind: "mention", type: "mention", subtype: "person", at: at(60 * 26), from: "Lucas Bernard", conversation: "Équipe Interop", place: "group", members: 5, threadId: "19:dd44@thread.v2", messageId: "17", preview: "J'ai une PR bloquée par une question RGPD, tu peux regarder ?" },
  ];
  const calls: TeamsCall[] = [
    { direction: "incoming", missed: true, at: at(33), durationS: 0, with: "Chiara Rossi", threadId: "19:ee55@thread.v2", callType: "twoParty", mri: "8:orgid:0c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5" },
    { direction: "incoming", missed: false, at: at(60 * 3), durationS: 305, with: "Sofia Marino", threadId: "19:aa11@thread.v2", callType: "twoParty", mri: "8:orgid:2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e" },
    { direction: "outgoing", missed: false, at: at(60 * 5), durationS: 742, with: "Lucas Bernard", threadId: "19:bb22@thread.v2", callType: "twoParty", mri: "8:orgid:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" },
    { direction: "outgoing", missed: false, at: at(60 * 27), durationS: 0, with: "Nora Haddad", threadId: null, callType: "twoParty", mri: "8:orgid:3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f" },
    { direction: "outgoing", missed: false, at: at(60 * 50), durationS: 1830, with: "Équipe Interop", threadId: "19:cc33@thread.v2", callType: "group", mri: null },
  ];
  return { activity, calls };
}
/** Un message enregistré dans Teams. */
/** Une personne d'une conversation de groupe (panneau « Personnes »). */
export type GroupMember = { name: string; me: boolean; admin: boolean; presence: Presence | null; photo: string | null; unknown: boolean; ooo: boolean; note: string };

/** Message épinglé en haut d'une conversation dans Teams (lu sur Graph). */
export type PinnedMessage = { id: string; sender: string; at: string; text: string; files: number };

/** messageId : l'id Teams du message d'origine, pour ouvrir la conversation sur lui. */
export type SavedMessage = { sender: string; text: string; at: string | null; conversation: string; threadId: string | null; messageId: string | null };
/** Un appel de l'historique Teams. */
/** mri : l'id Teams du correspondant, pour le rappeler depuis la section Appels. */
export type TeamsCall = { direction: "incoming" | "outgoing"; missed: boolean; at: string | null; durationS: number; with: string; threadId: string | null; callType: string; mri: string | null };
// signature des appels API (le jeton reste dans la page, docs/teams-web-api.md).
/** tried : la voie a servi depuis le démarrage (false : câblée sur l'API mais rien de prouvé encore). */
export type ApiRoute = { via: "api" | "page"; reason: string | null; at: string; tried?: boolean };
export type ApiSigning = { ok?: boolean; status?: number; source?: string; error?: string } | null;
// Session du service de chat ouverte dans la page : étape atteinte (bearer → authz → chatsvc → ok).
export type ApiChatSession = { ok?: boolean; status?: number; stage?: string; region?: string; error?: string } | null;
export type TeamsApiStatus = { driver: string; routes: Record<string, ApiRoute>; signing: ApiSigning; chatsvc?: ApiChatSession };
const DEMO_TEAMS_API: TeamsApiStatus = {
  driver: "WebApiDriver",
  routes: Object.fromEntries(
    ["list", "read", "watch", "unread", "presence", "my_status", "search_people", "search_messages", "meetings", "transcript", "activity", "preferences", "saved",
      "send", "start_chat", "hide", "pin", "mute", "react", "mark_read", "delete", "edit", "set_status", "set_note"].map((k) => [
      k,
      k === "read"
        ? { via: "api" as const, reason: null, at: "10:02:11", tried: true }
        : k === "send"
          ? { via: "api" as const, reason: "câblé sur l'API Teams web, pas encore essayé", at: "10:02:12", tried: false }
          : { via: "page" as const, reason: "via la page Teams", at: "10:02:12", tried: false },
    ]),
  ),
  signing: { ok: true, status: 200, source: "path" },
  chatsvc: { ok: true, status: 200, stage: "ok", region: "emea" },
};

export function request<T = {}>(method: string, path: string, body?: unknown): Promise<Result<T>> {
  const send = () => requestNow<T>(method, path, body);
  return isBackground(method, path) ? backgroundLane(send) : send();
}

async function requestNow<T>(method: string, path: string, body?: unknown): Promise<Result<T>> {
  try {
    const res = await fetch(HTTP + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      /* corps vide ou non JSON */
    }
    if (!res.ok || data?.ok === false) {
      const error = typeof data?.error === "string" && data.error ? data.error : `Le moteur Trame a répondu ${res.status}.`;
      return { ok: false, error, status: res.status, ...(typeof data?.code === "string" ? { code: data.code } : {}) };
    }
    return { ...(data ?? {}), ok: true } as Result<T>;
  } catch {
    return { ok: false, error: "Le moteur Trame est injoignable." };
  }
}

export type CopilotModel = { id: string; name: string };
export type CopilotSetup = { installed: boolean; can_install: boolean; signed_in: boolean | null; account: string | null };

export function fetchCopilotSetup(): Promise<Result<CopilotSetup>> {
  return request("GET", "/api/settings/copilot/setup");
}

export function installCopilot(): Promise<Result<CopilotSetup>> {
  return request("POST", "/api/settings/copilot/install", {});
}

export function loginCopilot(): Promise<Result<CopilotSetup>> {
  return request("POST", "/api/settings/copilot/login", {});
}

export function fetchCopilotModels(): Promise<Result<{ models: CopilotModel[] }>> {
  return request("GET", "/api/settings/copilot/models");
}

/** Ce que le moteur écoute vraiment : le choix des interfaces se fait à son démarrage. */
export type McpNetwork = { listening: boolean; addresses: string[] };
/** Adresses du poste sur le réseau local, pour le MCP. null : moteur injoignable (ou démo). */
export async function fetchMcpNetwork(): Promise<McpNetwork | null> {
  const res = await request<McpNetwork>("GET", "/api/mcp/network");
  if (!res.ok) return null;
  return { listening: Boolean(res.listening), addresses: Array.isArray(res.addresses) ? res.addresses.map(String) : [] };
}

/** Les derniers appels d'un assistant ; null : le moteur ne répond pas. */
export async function fetchMcpCalls(agent: string): Promise<McpCall[] | null> {
  const res = await request<{ calls: McpCall[] }>("GET", `/api/mcp/history?agent=${encodeURIComponent(agent)}`);
  return res.ok && Array.isArray(res.calls) ? res.calls : null;
}

export type DiscoveredMcpServer = { name: string; url: string };

export async function discoverRemoteMcpServers(): Promise<DiscoveredMcpServer[]> {
  const res = await request<{ servers: DiscoveredMcpServer[] }>("GET", "/api/mcp/remotes/discover");
  return res.ok && Array.isArray(res.servers) ? res.servers : [];
}

export type RemoteServerCheck = {
  status: RemoteMcpStatus;
  paired: boolean;
  teamsAuthenticated: boolean;
  outlookAuthenticated: boolean;
  error?: string;
};

export async function checkRemoteMcpServer(url: string): Promise<RemoteServerCheck> {
  const res = await request<RemoteServerCheck>("POST", "/api/mcp/remotes/check", { url });
  if (!res.ok) {
    return { status: "offline", paired: false, teamsAuthenticated: false, outlookAuthenticated: false, error: res.error };
  }
  return {
    status: res.status ?? "offline",
    paired: Boolean(res.paired),
    teamsAuthenticated: Boolean(res.teamsAuthenticated),
    outlookAuthenticated: Boolean(res.outlookAuthenticated),
    error: res.error,
  };
}

export async function pairRemoteMcpServer(payload: {
  id?: string;
  name: string;
  url: string;
  transport: RemoteMcpTransport;
  code: string;
  session: Record<string, unknown>;
}): Promise<{ ok: true; server: RemoteMcpServer; settings?: Settings } | { ok: false; error: string }> {
  const res = await request<{ server: Record<string, unknown>; settings?: unknown }>("POST", "/api/mcp/remotes/pair", payload);
  if (!res.ok) return { ok: false, error: res.error || "Appairage impossible." };
  const mapped = toRemoteServers([res.server])[0];
  return {
    ok: true,
    server: mapped,
    settings: res.settings ? mapSettings(res.settings as Record<string, unknown>) : undefined,
  };
}


// Mode démo : skills fictifs, activation gardée le temps de la page.
const demoSkillState: SkillsSummary = demoSkills();

// Mode démo : réunions fictives, rien n'est lu ni écrit.
const DEMO_TRANSCRIPTS_DIR = String.raw`C:\Users\vous\Documents\Trame\Transcriptions`;
/** Nom du .vtt, comme le moteur le forme (« 2026-11-24 Titre.vtt »). */
const demoFileName = (m: Meeting) => `${m.date ? m.date + " " : ""}${m.title.replace(/[<>:"/\\|?*]/g, " ").replace(/\s+/g, " ").trim()}.vtt`;
// Réunions fictives datées par rapport à aujourd'hui, dans l'ordre des conversations
// (pas des dates) comme Teams les donne : récurrentes, plusieurs périodes, déjà récupérées.
const DEMO_MEETING_SEEDS: [title: string, daysAgo: number, start: string, end: string, transcript: boolean, saved?: boolean][] = [
  ["Point interop HL7", 2, "10:00", "10:30", true, true],
  ["Rétro sprint 42", 3, "16:00", "17:00", true],
  ["Café d'équipe", 6, "09:00", "09:15", false],
  ["Synchro inter-équipes", 0, "11:30", "12:00", true],
  ["Revue d'architecture", 0, "09:00", "10:00", true],
  ["Atelier parcours patient", 1, "15:30", "16:30", true],
  ["Point projet Atlas", 1, "13:45", "14:30", true],
  ["Synchro inter-équipes", 7, "11:30", "12:00", true, true],
  ["Point projet Atlas", 8, "13:45", "14:30", true, true],
  ["Démo de fin de sprint", 13, "14:30", "15:00", true],
  ["Synchro inter-équipes", 14, "11:30", "12:00", true],
  ["Synchro inter-équipes", 28, "11:30", "12:00", true, true],
  ["Point recette", 56, "10:00", "11:15", true],
  ["Comité de pilotage", 84, "14:00", "15:30", true],
  // À venir (demain) : la fiche avant réunion reprend la série.
  ["Synchro inter-équipes", -1, "11:30", "12:00", false],
];
/** Mode démo : Teams ne montre pas cette transcription (refus d'accès). */
const DEMO_DENIED = "Démo de fin de sprint";
function demoMeetings(): Meeting[] {
  const today = new Date();
  const fmt = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return DEMO_MEETING_SEEDS.map(([title, daysAgo, start, end, transcript, saved], i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    // Comme le moteur : la conversation d'une réunion Teams porte le préfixe « title- », comme son événement d'agenda.
    const m: Meeting = { meetingId: `demo-${i + 1}`, threadId: `title-19:meeting_demo${i + 1}@thread.v2`, mid: String(i + 1), title,
      when: `${fmt.format(d)} ${start} - ${end}`, date, start, end, chat: title, organizer: saved ? "Sofia Marino" : "",
      transcript, saved: null };
    return saved ? { ...m, saved: { path: `${DEMO_TRANSCRIPTS_DIR}\\${demoFileName(m)}`, name: demoFileName(m) } } : m;
  });
}
const mapEvent = (e: any, source: CalendarEvent["source"] = "outlook"): CalendarEvent => ({
  source,
  id: String(e.id), eventId: String(e.event_id || ""), title: String(e.title || "Occupé"), date: String(e.date),
  start: e.start ?? null, end: e.end ?? null, allDay: Boolean(e.all_day), showAs: String(e.show_as || ""),
  private: Boolean(e.private), online: Boolean(e.online), chatId: String(e.chat_id || ""), threadId: String(e.thread_id || ""),
  categories: Array.isArray(e.categories) ? [...new Set<string>(e.categories.filter((name: unknown) => typeof name === "string" && name.length > 0))] : [],
  joinUrl: String(e.join_url || ""), organizer: String(e.organizer || ""), location: String(e.location || ""),
  recurring: Boolean(e.recurring), response: String(e.response || ""), cancelled: Boolean(e.cancelled),
  started: Boolean(e.started), ended: Boolean(e.ended),
  attendees: Array.isArray(e.attendees)
    ? e.attendees.map((a: any) => ({ name: String(a?.name || ""), response: String(a?.response || ""), optional: Boolean(a?.optional) })).filter((a: { name: string }) => a.name)
    : [],
  attendeesTotal: Number(e.attendees_total) || 0,
});
/**
 * Les disponibilités de démo : moi d'après l'agenda de démo, les autres d'après un motif tiré de
 * l'adresse (stable d'un affichage à l'autre), une adresse externe illisible comme en vrai.
 */
function demoSchedule(addresses: string[], start: string, end: string, interval: number): PersonSchedule[] {
  const from = Date.parse(start), to = Date.parse(end);
  const seed = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const iso = (t: number) => `${new Date(t).toISOString().slice(0, 19)}Z`;
  const seen = new Set<string>();
  return addresses.filter((a) => !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase())).map((address, i) => {
    if (i > 0 && !address.endsWith("@exemple.fr")) return { address, me: false, error: "Agenda non partagé hors de l'organisation.", view: [], items: [] };
    const items: PersonSchedule["items"] = [];
    if (i === 0) {
      for (const e of demoCalendar(start.slice(0, 10), end.slice(0, 10), demoMeetings())) {
        if (e.allDay || !e.start || !e.end || e.cancelled || e.showAs === "free") continue;
        const a = new Date(`${e.date}T${e.start}:00`).getTime(), b = new Date(`${e.date}T${e.end === "24:00" ? "23:59" : e.end}:00`).getTime();
        if (b > from && a < to) items.push({ status: (["tentative", "oof", "workingElsewhere"].includes(e.showAs) ? e.showAs : "busy") as Availability, start: iso(a), end: iso(b) });
      }
    } else {
      // Un motif par personne ET par jour (7 h à 20 h, heure locale) : le même jour donne les
      // mêmes occupations, qu'on lise la journée seule ou deux semaines d'un coup.
      const first = new Date(from);
      for (let day = new Date(first.getFullYear(), first.getMonth(), first.getDate()); day.getTime() < to; day.setDate(day.getDate() + 1)) {
        const base = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 7).getTime();
        let h = seed(`${address}|${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`);
        for (let k = 0; k < 26; ) {
          h = (h * 1103515245 + 12345) >>> 0;
          const len = 1 + (h % 3);
          const a = base + k * 30 * 60_000, b = base + Math.min(26, k + len) * 30 * 60_000;
          if (h % 5 < 2 && b > from && a < to) items.push({ status: h % 7 === 0 ? "tentative" : "busy", start: iso(a), end: iso(b) });
          k += len + (h % 2);
        }
      }
    }
    // Des horaires de travail variés : 4 jours, une autre plage, un collègue à Londres.
    const h = seed(address) % 4;
    const week = ["monday", "tuesday", "wednesday", "thursday", "friday"];
    const workingHours = i === 0
      ? { days: week, start: "08:30", end: "18:00", timeZone: "Romance Standard Time" }
      : h === 0 ? { days: week.slice(0, 4), start: "09:00", end: "17:30", timeZone: "Romance Standard Time" }
        : h === 1 ? { days: week, start: "08:00", end: "16:00", timeZone: "GMT Standard Time" }
          : { days: week, start: "09:00", end: "18:00", timeZone: "Romance Standard Time" };
    return { address, me: i === 0, error: "", view: [], items, workingHours };
  });
}

/** Les événements créés en démo (« Nouvelle réunion ») : gardés le temps de la session. */
const demoCreated: CalendarEvent[] = [];
const DEMO_CALENDAR_CATEGORIES: CalendarCategory[] = [
  { name: "Projet", color: "preset7" },
  { name: "Client", color: "preset1" },
  { name: "Personnel", color: "preset8" },
];
/** Les réunions de démo modifiées (champs changés) ou annulées, le temps de la session. */
const demoEdits = new Map<string, Partial<CalendarEvent>>();
const demoGone = new Set<string>();
/** Les séries de démo arrêtées : titre → premier jour retiré (« » : toute la série). */
const demoCuts = new Map<string, string>();
const demoKept = (e: CalendarEvent) => !demoGone.has(e.eventId) && !(e.recurring && demoCuts.has(e.title) && e.date >= demoCuts.get(e.title)!);
function demoRemove(eventId: string, scope: CalendarDeleteScope, event?: CalendarEvent) {
  const from = event ? cutFrom(event, scope) : null;
  if (event && from !== null) demoCuts.set(event.title, from);
  else demoGone.add(eventId);
}
function demoGoogleCalendar(start: string, end: string): CalendarEvent[] {
  const today = new Date();
  const on = (offset: number) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const event = (id: string, title: string, date: string, from: string, to: string, recurring: boolean) =>
    mapEvent({ id: `google:${id}`, event_id: `google:${id}`, title, date, start: from, end: to, show_as: "busy", recurring }, "google");
  return [
    event("demo", "Rendez-vous personnel", on(1), "10:30", "11:30", false),
    // Une série : un jour sur deux, de part et d'autre de demain.
    ...Array.from({ length: 21 }, (_, k) => on(2 * k - 19)).map((date) => event(`demo_${date}`, "Cours de guitare", date, "17:30", "18:30", true)),
  ].filter((e) => demoKept(e) && e.date >= start && e.date <= end);
}

/** L'agenda de démo : chaque réunion de démo, une réunion à venir et une absence. */
function demoCalendar(start: string, end: string, meetings: Meeting[]): CalendarEvent[] {
  const now = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = iso(now);
  const tomorrow = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  // Les participants de démo : des réponses de chaque sorte, comme une vraie invitation.
  const people = (names: [string, string, boolean?][]) => names.map(([name, response, optional]) => ({ name, response, optional: Boolean(optional) }));
  const crew = people([["Sofia Marino", "organizer"], ["Hugo Lefèvre", "accepted"], ["Camille Dubois", "accepted"],
    ["Yanis Benali", "tentative"], ["Léa Roux", "declined", true], ["Nora Petit", "pending"], ["Marc Antoine", "pending", true]]);
  const base = { allDay: false, showAs: "busy", private: false, categories: [], recurring: false, location: "", organizer: "Sofia Marino", response: "accepted", cancelled: false,
    attendees: crew, attendeesTotal: crew.length };
  // Comme le moteur : commencée et terminée se lisent à l'horloge, pour qu'une réunion du jour puisse être en cours.
  const at = (date: string, hm: string | null) => new Date(`${date}T${hm ?? "00:00"}:00`).getTime();
  const out: CalendarEvent[] = meetings.map((m) => ({
    ...base, id: `ev-${m.meetingId}`, eventId: `ev-${m.meetingId}`, title: m.title, date: m.date ?? today, start: m.start, end: m.end,
    online: true, chatId: m.threadId.replace(/^title-/, ""), threadId: m.threadId,
    joinUrl: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(m.threadId.replace(/^title-/, ""))}/0`,
    started: at(m.date ?? today, m.start) <= now.getTime(), ended: at(m.date ?? today, m.end) <= now.getTime(),
  }));
  out.push({ ...base, id: "ev-next", eventId: "ev-next", title: "Revue de sprint", date: tomorrow, start: "10:00", end: "11:00",
    online: true, chatId: "19:meeting_demo_next@thread.v2", threadId: "title-19:meeting_demo_next@thread.v2",
    joinUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo_next%40thread.v2/0", started: false, ended: false });
  out.push({ ...base, id: "ev-oof", eventId: "ev-oof", title: "Absent", date: tomorrow, start: "14:00", end: "18:00", showAs: "oof", attendees: [], attendeesTotal: 0,
    online: false, chatId: "", threadId: "", joinUrl: "", organizer: "", started: false, ended: false });
  // Une journée de congés grise toute sa colonne ; le télétravail du jour se lit dans l'en-tête.
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const leave = [0, 1, 2, 3, 4].map((k) => iso(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + k)))
    .find((d) => d !== today && d !== tomorrow) ?? today;
  const allDay = { online: false, chatId: "", threadId: "", joinUrl: "", organizer: "", started: false, ended: false, attendees: [], attendeesTotal: 0 };
  out.push({ ...base, ...allDay, id: "ev-leave", eventId: "ev-leave", title: "Congés", date: leave, start: null, end: null,
    allDay: true, showAs: "oof", private: true });
  out.push({ ...base, ...allDay, id: "ev-remote", eventId: "ev-remote", title: "Télétravail", date: today, start: null, end: null,
    allDay: true, showAs: "workingElsewhere" });
  // Ce que Teams montre en plus de la couleur : une invitation sans réponse, une réponse provisoire, une réunion annulée.
  const invite = { online: true, chatId: "", threadId: "", joinUrl: "", started: false, ended: false };
  out.push({ ...base, ...invite, id: "ev-pending", eventId: "ev-pending", title: "Atelier parcours patient", date: tomorrow,
    start: "11:00", end: "12:00", response: "pending", organizer: "Hugo Lefèvre",
    attendees: people([["Hugo Lefèvre", "organizer"], ["Sofia Marino", "accepted"], ["Camille Dubois", "tentative"], ["Nora Petit", "pending"]]), attendeesTotal: 4,
    chatId: "19:meeting_demo_atelier@thread.v2", threadId: "title-19:meeting_demo_atelier@thread.v2" });
  out.push({ ...base, ...invite, id: "ev-tentative", eventId: "ev-tentative", title: "Point budget", date: tomorrow,
    start: "12:30", end: "13:00", response: "tentative", showAs: "tentative" });
  out.push({ ...base, ...invite, id: "ev-cancelled", eventId: "ev-cancelled", title: "Comité produit", date: tomorrow,
    start: "09:00", end: "09:45", cancelled: true });
  // Des chevauchements : une réunion qui s'étend sur une colonne libre, puis un créneau trop chargé replié en « +N ».
  const busy = { online: true, chatId: "", threadId: "", joinUrl: "", started: false, ended: false };
  ([
    ["ev-support", "Point support", "10:00", "10:15"],
    ["ev-vendor", "Appel fournisseur", "10:00", "10:30"],
    ["ev-adr", "Relecture ADR", "10:30", "11:00"],
    ["ev-security", "Revue sécurité", "14:00", "15:00"],
    ["ev-hr", "Point RH", "14:00", "14:30"],
    ["ev-demo", "Démo fournisseur", "14:15", "15:30"],
    ["ev-data", "Atelier données", "14:30", "15:00"],
  ] as const).forEach(([id, title, start, end]) => out.push({ ...base, ...busy, id, eventId: id, title, date: tomorrow, start, end }));
  // Une réunion que j'organise : modifiable et annulable.
  const mine = people([["Hugo Lefèvre", "accepted"], ["Camille Dubois", "tentative"], ["Nora Petit", "pending"]]);
  out.push({ ...base, ...busy, id: "ev-mine", eventId: "ev-mine", title: "Point d'équipe", date: tomorrow, start: "16:00", end: "16:30",
    organizer: DEMO_ME.name, response: "organizer", location: "Salle Volta", attendees: mine, attendeesTotal: mine.length,
    chatId: "19:meeting_demo_mine@thread.v2", threadId: "title-19:meeting_demo_mine@thread.v2",
    joinUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo_mine%40thread.v2/0" });
  out.push(...demoCreated);
  return out
    .filter(demoKept)
    .map((e) => (demoEdits.has(e.eventId) ? { ...e, ...demoEdits.get(e.eventId)!, id: e.id } : e))
    .filter((e) => e.date >= start && e.date <= end);
}
const mailPerson = (p: any): MailPerson => ({ name: String(p?.name || ""), address: String(p?.address || "") });
const MAIL_ATTACHMENT_KINDS = ["file", "item", "reference"] as const;
const mapMailAttachment = (a: any): MailAttachment => ({
  id: String(a?.id || ""), name: String(a?.name || "(sans nom)"), type: String(a?.type || ""),
  size: Number.isFinite(Number(a?.size)) ? Math.max(0, Number(a.size)) : 0,
  kind: (MAIL_ATTACHMENT_KINDS as readonly string[]).includes(a?.kind) ? a.kind : "other",
});
const MEETING_KINDS = ["request", "cancelled", "accepted", "tentative", "declined", "other"] as const;
const MEETING_RESPONSES = ["none", "organizer", "accepted", "tentative", "declined"] as const;
const isoDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const mapMailMeeting = (v: any): MailMeeting | undefined => {
  if (!v || typeof v !== "object" || !(MEETING_KINDS as readonly string[]).includes(v.kind)) return undefined;
  const organizer = v.organizer && (v.organizer.name || v.organizer.address) ? mailPerson(v.organizer) : null;
  return {
    kind: v.kind, start: isoDate(v.start), end: isoDate(v.end), allDay: v.all_day === true, location: String(v.location || ""),
    organizer, response: (MEETING_RESPONSES as readonly string[]).includes(v.response) ? v.response : "none",
    responseRequested: v.response_requested !== false, cancelled: v.cancelled === true || v.kind === "cancelled", showAs: String(v.show_as || "busy"),
    recurring: v.recurring === true,
    joinUrl: typeof v.join_url === "string" && /^https:\/\/(teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)\//.test(v.join_url) ? v.join_url : "",
    eventWebLink: typeof v.event_web_link === "string" && /^https:\/\/outlook\.(office365\.com|office\.com|cloud\.microsoft)\//.test(v.event_web_link) ? v.event_web_link : "",
    conflicts: Number.isInteger(v.conflicts) && v.conflicts >= 0 ? v.conflicts : null,
    ...(Array.isArray(v.agenda)
      ? { agenda: v.agenda.flatMap((e: any) => {
          const start = isoDate(e?.start), end = isoDate(e?.end);
          return start && end ? [{ subject: String(e.subject || ""), start, end, showAs: String(e.show_as || "busy"), cancelled: e.cancelled === true, self: e.self === true }] : [];
        }) }
      : {}),
  };
};
/** Les images insérées d'un mail (`cid:` → data URL), seulement des formats que le volet affiche. */
const mapInlineImages = (v: any): Record<string, string> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [cid, data] of Object.entries(v).slice(0, 12))
    if (cid && typeof data === "string" && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(data)) out[cid.toLowerCase()] = data;
  return Object.keys(out).length ? out : undefined;
};
const mapMail = (m: any): MailMessage => {
  const at = m.received ? new Date(String(m.received)) : null;
  return {
    id: String(m.id || ""), conversationId: String(m.conversation_id || ""), subject: String(m.subject || ""),
    from: mailPerson(m.from), to: (m.to || []).map(mailPerson), cc: (m.cc || []).map(mailPerson),
    replyTo: (Array.isArray(m.reply_to) ? m.reply_to : []).map(mailPerson),
    received: at && !Number.isNaN(at.getTime()) ? at : null, read: Boolean(m.read), preview: String(m.preview || ""),
    attachments: Boolean(m.attachments), importance: m.importance === "high" || m.importance === "low" ? m.importance : "normal",
    focused: m.focused !== false, sensitivity: String(m.sensitivity || "unknown"), draft: Boolean(m.draft), body: String(m.body || ""),
    flagged: m.flagged === true,
    webLink: typeof m.web_link === "string" && /^https:\/\/outlook\.(office365\.com|office\.com|cloud\.microsoft)\//.test(m.web_link) ? m.web_link : "",
    ...(typeof m.body_html === "string" && m.body_html ? { bodyHtml: m.body_html } : {}),
    ...((images) => (images ? { inlineImages: images } : {}))(mapInlineImages(m.images)),
    ...(Array.isArray(m.files) ? { files: m.files.map(mapMailAttachment).filter((a: MailAttachment) => a.id) } : {}),
    ...((meeting) => (meeting ? { meeting } : {}))(mapMailMeeting(m.meeting)),
    ...(Array.isArray(m.reaction_counts) && m.reaction_counts.length
      ? {
          reaction_counts: m.reaction_counts
            .filter((r: any) => r && typeof r === "object" && typeof r.key === "string" && typeof r.count === "number" && r.count > 0)
            .map((r: any): ReactionCount => ({
              key: String(r.key),
              emoji: String(r.emoji || ""),
              count: Math.floor(r.count),
              mine: r.mine === true,
              people: Array.isArray(r.people) ? r.people.map(String) : [],
            })),
        }
      : {}),
  };
};
/** La boîte de démo : quelques mails plausibles, Prioritaire et Autres, sur les dernières heures. */
// Un récapitulatif de portail comme en envoient les outils de suivi : tableaux imbriqués qui
// répètent leur taille de police à chaque niveau (tableau, cellule, span, lien).
const DEMO_DIGEST_ITEMS = [
  ["Le nouveau portail des utilisateurs est disponible", "2 nouveaux lecteurs clients (2 établissements)"],
  ["Fiche 47212 : correctif livré", "1 nouveau lecteur client (1 établissement)"],
  ["Fiche 34798 : documentation mise à jour", "1 nouveau lecteur client (1 établissement)"],
];
const DEMO_DIGEST_HTML =
  '<table width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;font-family:Segoe UI,sans-serif"><tr><td align="center" style="font-size:12px;padding:24px 0">' +
  '<table width="600" cellpadding="0" cellspacing="0" style="font-size:12px"><tr><td style="font-size:12px;padding:0 0 16px">' +
  '<p style="font-size:12px"><a href="https://portail.exemple.fr" style="font-size:12px;font-weight:bold">Portail des utilisateurs</a></p></td></tr>' +
  '<tr><td align="center" style="font-size:12px;padding:8px 0 24px"><span style="font-size:11px;color:#1f4e9c"><b>Récapitulatif quotidien de votre activité</b></span></td></tr>' +
  '<tr><td style="font-size:11px"><p style="font-size:11px"><span style="font-size:11px">Depuis le jeudi 3 décembre à 18:00, 13 publications de votre activité ont bougé.</span></p>' +
  DEMO_DIGEST_ITEMS.map(([title, line]) =>
    '<table width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;border-top:1px solid #cccccc"><tr><td style="font-size:11px;padding:10px 0">' +
    `<a href="https://portail.exemple.fr" style="font-size:11px">${title}</a><ul style="font-size:11px"><li style="font-size:10px"><span style="font-size:10px">${line}</span></li></ul></td></tr></table>`).join("") +
  "</td></tr></table></td></tr></table>";
const DEMO_MAIL: { conv: string; from: MailPerson; subject: string; body: string; html?: string; hoursAgo: number; read: boolean; focused: boolean; attachments?: boolean; importance?: "high"; invite?: boolean }[] = [
  { conv: "demo-conv-portail", from: { name: "Portail des utilisateurs", address: "portail@exemple.fr" }, subject: "Récapitulatif quotidien de votre activité - Portail des utilisateurs",
    body: "Depuis le jeudi 3 décembre à 18:00, 13 publications de votre activité ont bougé.", html: DEMO_DIGEST_HTML, hoursAgo: 0.2, read: false, focused: true },
  { conv: "demo-conv-invite", from: { name: "Edouard Caumont", address: "edouard.caumont@exemple.fr" }, subject: "Partage de bonnes pratiques IA", invite: true,
    body: "Hello,\n\nComme le WS IA est annulé, nous aimerions échanger autour de nos process et méthodes IA.\n\nMerci d'avance,\n\n________________________________________________________________________________\nRéunion Microsoft Teams\nRejoindre : https://teams.microsoft.com/l/meetup-join/demo\nNuméro de réunion : 332 825 498 706 046 7\nCode secret : m8yR3LR9\n________________________________________________________________________________",
    hoursAgo: 0.5, read: false, focused: true },
  { conv: "demo-conv-devis", from: { name: "Sofia Marino", address: "sofia.marino@exemple.fr" }, subject: "Devis migration Hexaflux : validation avant vendredi",
    body: "Bonjour Damien,\n\nTu trouveras le devis révisé en pièce jointe. Peux-tu me confirmer le périmètre du lot 2 avant vendredi ?\n\nMerci,\nSofia", hoursAgo: 1, read: false, focused: true, attachments: true, importance: "high" },
  { conv: "demo-conv-atelier", from: { name: "Hugo Lefèvre", address: "hugo.lefevre@exemple.fr" }, subject: "Atelier parcours patient : support et questions ouvertes",
    body: "Bonjour,\n\nEn pièce jointe le support de l'atelier. Questions ouvertes : circuit des urgences, rôle de l'accueil.\n\nHugo", hoursAgo: 20, read: true, focused: true, attachments: true },
  { conv: "demo-conv-copil", from: { name: "Marc Dupont", address: "marc.dupont@exemple.fr" }, subject: "Compte rendu COPIL du 27/11",
    body: "Bonjour à tous,\n\nVoici le compte rendu du COPIL. Points ouverts : planning de la recette, accès à l'environnement de préproduction.\n\nBonne journée,\nMarc", hoursAgo: 5, read: true, focused: true },
  { conv: "demo-conv-news", from: { name: "Lettre Tech Hebdo", address: "news@lettre-tech.exemple" }, subject: "Les nouveautés de la semaine",
    // Lettre telle qu'Exchange la convertit en texte : images entre crochets, liens `texte<adresse>`.
    body: "Au sommaire cette semaine : bases de données, observabilité et une sélection d'articles.\r\n\r\n[https://img.lettre-tech.exemple/2026/12/banniere.png]\r\n\r\nPostgreSQL 18 : ce qui change pour les index. Lire l'article<https://lettre-tech.exemple/articles/postgresql-18-index?utm_source=newsletter&utm_medium=email&utm_campaign=hebdo-49&utm_content=article-1>\r\n\r\nObservabilité : tracer sans tout journaliser. Je télécharge le guide<https://exemple.sharepoint.com/:f:/r/sites/tech/Shared%20Documents/Guides/Observabilite%20-%20Tracer%20sans%20tout%20journaliser.pdf?d=w40aeb746a22040aaa24249ac0cde6835&csf=1&web=1&e=2uoZi9>\r\n\r\nUne question ? Écris à la rédaction<mailto:redaction@lettre-tech.exemple>.", hoursAgo: 20, read: false, focused: false },
];
const DEMO_ME: MailPerson = { name: "Damien", address: "damien@exemple.fr" };
const mapMailDraft = (d: any): MailDraft => ({
  id: String(d.draft_id || ""), conversationId: String(d.conversation_id || ""), revision: String(d.revision || ""),
  to: (d.to || []).map(mailPerson), cc: (d.cc || []).map(mailPerson), bcc: (d.bcc || []).map(mailPerson),
  subject: String(d.subject || ""), text: String(d.text || ""), bodyHtml: String(d.body_html || ""),
  files: Array.isArray(d.files) ? d.files.map(mapMailAttachment).filter((a: MailAttachment) => a.id) : null,
  formattingLost: d.formatting_lost === true, signature: d.signature === true, quote: d.quote === true, webLink: String(d.web_link || ""),
});
/** Un geste sur un mail, côté interface. */
export type MailGesture = {
  action: "read" | "archive" | "delete" | "restore" | "flag" | "draft" | "preview" | "cancel_preview" | "send" | "respond" | "react";
  previewId?: string;
  messageId: string;
  conversationId: string;
  text?: string;
  replyAll?: boolean;
  read?: boolean;
  subject?: string;
  /** Envoi : les adresses (en minuscules) que l'utilisateur a confirmées ; la page n'envoie à personne d'autre. */
  expect?: string[];
  /** Brouillon ou envoi : les fichiers à joindre, relus sur le brouillon avant tout envoi. */
  files?: PendingFile[];
  /** Brouillon ou envoi : un transfert à ces adresses (minuscules) au lieu d'une réponse. */
  forwardTo?: string[];
  /** Indicateur de suivi : le poser (vrai) ou le retirer. */
  flagged?: boolean;
  /** Invitation : la réponse, et prévenir (ou non) l'organisateur ; `text` porte le mot facultatif. */
  response?: MeetingAnswer;
  sendResponse?: boolean;
  /** Annuler un déplacement : le dossier d'origine (`movedFrom` de l'archivage ou de la suppression). */
  folderId?: string;
  /** Réaction emoji Outlook : clé de réaction et retrait éventuel. */
  reaction?: MailReactionKey;
  remove?: boolean;
};
/** Les pièces jointes de démo, sur le mail du devis. */
const DEMO_MAIL_FILES: MailAttachment[] = [
  { id: "demo-att-devis-pdf", name: "Devis-Hexaflux-v3.pdf", type: "application/pdf", size: 248_310, kind: "file" },
  { id: "demo-att-planning", name: "planning-lot2.png", type: "image/png", size: 91_204, kind: "file" },
  { id: "demo-att-mail-fwd", name: "RE: périmètre lot 2", type: "", size: 18_002, kind: "item" },
];
/** Un texte en UTF-8, encodé en base64. */
const utf8Base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
/** Le contenu d'une pièce jointe de démo : une image dessinée, ou un petit texte. */
function demoMailAttachment(attachmentId: string): { name: string; type: string; size: number; data: string } | null {
  const meta = DEMO_MAIL_FILES.find((f) => f.id === attachmentId && f.kind === "file");
  if (!meta) return null;
  if (meta.type === "image/png" && typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 540;
    const g = c.getContext("2d");
    if (g) {
      g.fillStyle = "#1f2937";
      g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = "#93c5fd";
      ["Cadrage", "Développement", "Recette", "Mise en production"].forEach((label, i) => {
        g.fillRect(80 + i * 190, 140 + i * 80, 260, 50);
        g.fillStyle = "#e5e7eb";
        g.font = "22px sans-serif";
        g.fillText(label, 90 + i * 190, 172 + i * 80);
        g.fillStyle = "#93c5fd";
      });
      g.fillStyle = "#f9fafb";
      g.font = "bold 34px sans-serif";
      g.fillText("Planning lot 2 (démo)", 80, 80);
    }
    const data = c.toDataURL("image/png").replace(/^data:[^,]*,/, "");
    return { name: meta.name, type: meta.type, size: Math.floor((data.length * 3) / 4), data };
  }
  const text = "%PDF-1.4\n% Devis de démonstration Trame\n";
  return { name: meta.name, type: meta.type, size: text.length, data: btoa(text) };
}
/** Ma réponse à l'invitation de démo, gardée le temps de la session. */
let demoInviteResponse: MailMeeting["response"] = "none";
/** L'invitation de démo : dans neuf jours, de 11 h à 12 h, avec une réunion qui chevauche. */
function demoInvite(agenda: boolean): MailMeeting {
  const day = new Date();
  day.setDate(day.getDate() + 9);
  const at = (h: number, m = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
  return {
    kind: "request", start: at(11), end: at(12), allDay: false, location: "Réunion Microsoft Teams",
    organizer: { name: "Edouard Caumont", address: "edouard.caumont@exemple.fr" }, response: demoInviteResponse, responseRequested: true,
    cancelled: false, showAs: demoInviteResponse === "accepted" ? "busy" : "tentative", recurring: false,
    joinUrl: "https://teams.microsoft.com/l/meetup-join/demo", eventWebLink: "", conflicts: 1,
    ...(agenda
      ? { agenda: [
          { subject: "Point équipe", start: at(9, 30), end: at(10), showAs: "busy", cancelled: false, self: false },
          { subject: "Partage de bonnes pratiques IA", start: at(11), end: at(12), showAs: "tentative", cancelled: false, self: true },
          { subject: "Suivi : migration hebdo", start: at(11), end: at(11, 30), showAs: "busy", cancelled: false, self: false },
          { subject: "HFX - échange de connaissance", start: at(14), end: at(15), showAs: "busy", cancelled: false, self: false },
        ] }
      : {}),
  };
}
function demoMail(): MailMessage[] {
  const now = Date.now();
  return DEMO_MAIL.map((d, i) => ({
    id: `demo-mail-${i}`, conversationId: d.conv, subject: d.subject, from: d.from, to: [{ name: "Damien", address: "damien@exemple.fr" }], cc: [], replyTo: [],
    received: new Date(now - d.hoursAgo * 3600_000), read: d.read, preview: d.body.replace(/\s+/g, " ").slice(0, 160),
    attachments: Boolean(d.attachments), importance: d.importance ?? "normal", focused: d.focused, sensitivity: "normal", draft: false, flagged: false, webLink: "", body: "",
    ...(d.invite ? { meeting: demoInvite(false) } : {}),
  }));
}
/** Les dossiers de démo : la boîte, puis quelques envoyés, un brouillon, une archive, un indésirable. */
const DEMO_ME_PERSON: MailPerson = { name: "Damien", address: "damien@exemple.fr" };
/** Démo : les dossiers vidés pendant la session (Indésirables, Corbeille). */
const demoEmptied = new Set<MailFolder>();
/** Démo : les brouillons modifiés pendant la session. */
const demoDrafts = new Map<string, MailDraft>();
const demoDraftRow = (m: MailMessage): MailMessage => {
  const d = demoDrafts.get(m.id);
  return d ? { ...m, to: d.to, cc: d.cc, subject: d.subject, preview: d.text.replace(/\s+/g, " ").slice(0, 160), body: d.text, files: d.files ?? [], attachments: Boolean(d.files?.length) } : m;
};
function demoMailFolder(folder: MailFolder): MailMessage[] {
  if (demoEmptied.has(folder)) return [];
  const inbox = demoMail();
  const now = Date.now();
  const mine = (id: string, to: MailPerson, subject: string, preview: string, hoursAgo: number, draft = false): MailMessage => ({
    id, conversationId: `demo-${id}`, subject, from: DEMO_ME_PERSON, to: [to], cc: [], replyTo: [], received: new Date(now - hoursAgo * 3600_000),
    read: true, preview, attachments: false, importance: "normal", focused: true, sensitivity: "normal", draft, flagged: false, webLink: "", body: "",
  });
  const sent = [
    mine("sent-1", inbox[0]?.from ?? DEMO_ME_PERSON, `RE: ${inbox[0]?.subject ?? "Devis"}`, "Merci, je regarde et je reviens vers toi demain.", 2),
    mine("sent-2", { name: "Équipe projet", address: "projet@exemple.fr" }, "Compte rendu du point d'équipe", "Voici les décisions de ce matin.", 26),
  ];
  const drafts = [mine("draft-1", { name: "", address: "" }, "", "", 5, true), mine("draft-2", { name: "Support", address: "support@exemple.fr" }, "Accès VPN", "Bonjour, depuis ce matin…", 30, true)].map(demoDraftRow);
  switch (folder) {
    case "inbox": return inbox;
    case "starred": return inbox.slice(0, 2).map((m) => ({ ...m, flagged: true }));
    case "sentitems": return sent;
    case "drafts": return drafts;
    case "all": return [...inbox, ...sent, ...drafts].sort((a, b) => (b.received?.getTime() ?? 0) - (a.received?.getTime() ?? 0));
    case "archive": return inbox.slice(-2).map((m) => ({ ...m, id: `${m.id}-arch`, conversationId: `${m.conversationId}-arch`, read: true }));
    case "junkemail": return [{ ...mine("junk-1", DEMO_ME_PERSON, "Vous avez gagné !", "Cliquez ici pour réclamer votre lot.", 40), from: { name: "Loterie", address: "promo@loterie.exemple" }, read: false }];
    case "deleteditems": return [
      { ...mine("trash-1", DEMO_ME_PERSON, "Newsletter de novembre", "Les nouveautés du mois.", 60), from: { name: "Lettre d'info", address: "news@exemple.fr" } },
      { ...mine("trash-2", DEMO_ME_PERSON, "Invitation webinaire", "Inscrivez-vous dès maintenant.", 90), from: { name: "Événements", address: "events@exemple.fr" } },
    ];
    case "id:demo-subfolder-hexagone":
      return [
        { ...mine("sub-hex-1", DEMO_ME_PERSON, "[HEXAGONE-BUILD] Compilation réussie", "Build nocturne OK sur main.", 3), from: { name: "Build Hexagone", address: "build@exemple.fr" }, read: false },
        { ...mine("sub-hex-2", DEMO_ME_PERSON, "Point mise en recette", "Tout est prêt pour jeudi.", 19), from: { name: "Claire Martin", address: "claire@exemple.fr" }, read: true },
      ];
    default: return [];
  }
}
function demoMailChildren(): MailSubFolder[] {
  return [
    { id: "id:demo-subfolder-hexagone", name: "Hexagone - ERP", unread: 1, total: 2 },
  ];
}
function demoMailCounts(): MailFolderCounts {
  const inbox = demoMail();
  return { inbox: { unread: inbox.filter((m) => !m.read).length, total: inbox.length }, drafts: { unread: 0, total: 2 }, sentitems: { unread: 0, total: 2 },
    archive: { unread: 0, total: 2 },
    junkemail: demoEmptied.has("junkemail") ? { unread: 0, total: 0 } : { unread: 1, total: 1 },
    deleteditems: { unread: 0, total: demoEmptied.has("deleteditems") ? 0 : 2 + (demoEmptied.has("junkemail") ? 1 : 0) },
    "id:demo-subfolder-hexagone": { unread: 1, total: 2 } };
}
function demoMailThread(conversationId: string): MailMessage[] {
  const inFolders = demoMail().some((m) => m.conversationId === conversationId)
    ? demoMail()
    : [...new Map(MAIL_FOLDERS.flatMap(demoMailFolder).map((m) => [m.id, m])).values()];
  return inFolders
    .filter((m) => m.conversationId === conversationId)
    .map((m) => ({ ...m, body: DEMO_MAIL.find((d) => d.conv === conversationId)?.body ?? (m.draft ? m.body || m.preview : ""), ...(m.draft ? {} : m.attachments ? { files: DEMO_MAIL_FILES } : {}),
      ...(DEMO_MAIL.find((d) => d.conv === conversationId)?.html ? { bodyHtml: DEMO_MAIL.find((d) => d.conv === conversationId)!.html } : {}),
      ...(m.meeting ? { meeting: demoInvite(true) } : {}) }));
}
const mapMeeting = (m: any): Meeting => ({
  meetingId: m.meeting_id || `${m.thread_id}#${m.mid}`, threadId: m.thread_id, mid: String(m.mid), title: m.title || m.chat || "Réunion",
  when: m.when || "", date: m.date ?? null, start: m.start ?? null, end: m.end ?? null, chat: m.chat || "",
  organizer: m.organizer || "", transcript: Boolean(m.transcript),
  saved: m.saved?.path ? { path: String(m.saved.path), name: String(m.saved.name || "") } : null,
});

/** Seuls le nom, le type et le contenu partent : jamais un chemin sur le disque. */
// Démo : une capture jointe en fichier, et l'image qui en tient lieu.
const DEMO_CAPTURE = "https://example-my.sharepoint.com/:i:/g/personal/demo/IQCapture";
const DEMO_CAPTURE_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200"><rect width="640" height="200" fill="#16181d"/><rect y="150" width="640" height="6" fill="#f5a524"/><text x="40" y="100" font-family="sans-serif" font-size="34" fill="#e6e6e6">Recette OBX · 12 tests verts</text><circle cx="590" cy="88" r="12" fill="#3b82f6"/></svg>'
)}`;

const wireFiles = (files: PendingFile[]) => files.map(({ name, type, data }) => ({ name, type, data }));

const OFFLINE = "Le moteur Trame est injoignable : rien n'a été fait. Réessaie dans un instant.";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Live state via WebSocket, with mock fallback when the backend is offline. */
export function useTrame() {
  const [state, setState] = useState<TrameState>(mockState);
  // Réponses et relances d'une conversation « traitée » : cachées tout de suite, écartées
  // dans le moteur seulement une fois le délai d'annulation passé.
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const handledRef = useRef(handled);
  const holdHandled = (ids: string[], on: boolean) => {
    const next = new Set(handledRef.current);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    handledRef.current = next;
    setHandled(next);
  };
  // Conversations lues à l'instant, que Teams n'a pas encore confirmées : plus montrées non lues.
  const [reading, setReading] = useState<ReadonlyMap<string, string | null>>(new Map());
  const holdReading = (threadId: string, lastId: string | null, on: boolean) =>
    setReading((prev) => {
      // Fin d'un geste : un plus récent, pour un nouveau message, reste en cours.
      if (!on && prev.get(threadId) !== lastId) return prev;
      const next = new Map(prev);
      if (on) next.set(threadId, lastId);
      else next.delete(threadId);
      return next;
    });
  const shownState = useMemo(() => withReading(withoutHandled(state, handled), reading), [state, handled, reading]);
  const { watchlist, drafts, followUps, archived } = shownState;
  const attention = useMemo(() => attentionOf({ watchlist, drafts, followUps, archived }), [watchlist, drafts, followUps, archived]);
  const [discussionHistory] = useState(() => new DiscussionHistoryCache());
  const [connected, setConnected] = useState(false);
  const [everConnected, setEverConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const connectedRef = useRef(false);
  connectedRef.current = connected;
  // Démo (données d'exemple, actions simulées) : seulement dans un navigateur qui n'a
  // jamais vu le moteur. Dans l'application, ou après une coupure, une action hors
  // ligne échoue franchement : jamais de faux « Envoyé ».
  const demoMode = !isDesktop() && !everConnected;
  const demoRef = useRef(demoMode);
  demoRef.current = demoMode;
  const stateRef = useRef(state);
  // Démo : un message « reçu » à la demande (console : __trameDemoIncoming()), pour voir le fil le suivre.
  useEffect(() => {
    const w = window as unknown as { __trameDemoIncoming?: (threadId?: string, text?: string) => boolean };
    w.__trameDemoIncoming = (threadId, text) => {
      if (!demoRef.current || connectedRef.current) return false;
      const list = stateRef.current.watchlist;
      const conv = threadId ? list.find((x) => x.threadId === threadId || x.displayName === threadId) : list[0];
      if (!conv) return false;
      const got = demoIncoming.get(conv.threadId) ?? [];
      const n = got.length + 1;
      got.push({ id: `in${n}`, sender: conv.displayName, text: text ?? `Nouveau message n°${n}`, at: new Date().toTimeString().slice(0, 5), mine: false, reactions: [] });
      demoIncoming.set(conv.threadId, got);
      // Comme dans Teams : la conversation remonte en tête et passe en non lu.
      setState((s) => ({
        ...s,
        watchlist: s.watchlist.map((w) => (w.threadId === conv.threadId ? { ...w, rank: 0, unread: true } : { ...w, rank: typeof w.rank === "number" && w.rank >= 0 ? w.rank + 1 : w.rank })),
        threadUpdates: { ...s.threadUpdates, [conv.threadId]: (s.threadUpdates[conv.threadId] ?? 0) + 1 },
      }));
      return true;
    };
    return () => {
      delete w.__trameDemoIncoming;
    };
  }, []);
  stateRef.current = state;
  // Copie des réglages du brief, utile aux points d'entrée hors de l'onglet Réglages.
  const [briefPrefs, setBriefPrefs] = useState<BriefPrefs>(prefsOf(localSettings));
  // Tri de la liste des conversations, enregistré dans config.json.
  const [conversationSort, setConversationSortState] = useState<ConversationSort>(localSettings.ui.conversationSort);
  const [paneWidths, setPaneWidths] = useState<ListWidths>(() => ({
    conversationListWidth: localSettings.ui.conversationListWidth,
    mailListWidth: localSettings.ui.mailListWidth,
    callPaneWidth: localSettings.ui.callPaneWidth,
  }));
  const [listWidthPreferences] = useState(() => new ListWidthPreferences(paneWidths));
  // Fréquence de recherche des mises à jour, enregistrée dans config.json et transmise à l'application.
  const [updateCheckMinutes, setUpdateCheckMinutesState] = useState<UpdateCheckMinutes>(localSettings.ui.updateCheckMinutes);
  // Thème clair ou sombre, enregistré dans config.json ; recopié en local pour peindre le bon thème dès le démarrage.
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark"));
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);
  // Vue du calendrier (semaine ou jour), enregistrée dans config.json.
  const [calendarView, setCalendarViewState] = useState<CalendarView>(localSettings.ui.calendarView);
  const [calendarSource, setCalendarSourceState] = useState<CalendarSource>(localSettings.ui.calendarSource);
  const savedCalendarSource = useRef(localSettings.ui.calendarSource);
  const calendarSourceWrite = useRef<Promise<void> | null>(null);
  const [agentCalendarRevision, setAgentCalendarRevision] = useState(0);
  const [googleCalendarRevision, setGoogleCalendarRevision] = useState(0);
  const [calendarPersonal, setCalendarPersonalState] = useState<boolean>(localSettings.ui.calendarPersonal);
  const [emojiTone, setEmojiToneState] = useState<SkinTone>(localSettings.ui.emojiTone);
  const [reactionUsage, setReactionUsage] = useState<ReactionUsage>(() => {
    try {
      return parseReactionUsage(localStorage.getItem(REACTION_USAGE_KEY));
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(REACTION_USAGE_KEY, JSON.stringify(reactionUsage));
    } catch {
      // Le classement reste disponible en mémoire si le stockage local est indisponible.
    }
  }, [reactionUsage]);
  const [entourageView, setEntourageViewState] = useState<EntourageView>(localSettings.ui.entourageView);
  const [orgDepth, setOrgDepthState] = useState<number>(localSettings.ui.orgDepth);
  // Onglet de la boîte mail (Prioritaire, Autres, Tous), enregistré dans config.json.
  const [mailFocus, setMailFocusState] = useState<MailFocus>(localSettings.ui.mailFocus);
  // Le dossier ouvert dans Mails (Réception, Envoyés, …), enregistré dans config.json.
  const [mailFolder, setMailFolderState] = useState<MailFolder>(localSettings.ui.mailFolder);
  const [mailSource, setMailSourceState] = useState<MailSource>(localSettings.ui.mailSource);
  // Veille des mails (nouveaux Prioritaire, compteur du rail), enregistrée dans config.json.
  const [mailWatch, setMailWatchState] = useState<boolean>(localSettings.ui.mailWatch);
  // Répondre sur Teams avec les mails (recherche dans toute la boîte), enregistré dans config.json.
  const [mailKnowledge, setMailKnowledgeState] = useState<boolean>(localSettings.ui.mailKnowledge);
  // Fonctionnalités activées pour la page Présence et les conversations.
  const [labs, setLabsState] = useState<Settings["labs"]>(localSettings.labs);
  const [activityUnreadOnly, setActivityUnreadOnlyState] = useState<boolean>(localSettings.ui.activityUnreadOnly);
  // « En train d'écrire » montré à tes interlocuteurs pendant ta saisie (`teams_web.typing`).
  const [typingIndicator, setTypingIndicatorState] = useState<boolean>(localSettings.teamsWeb.typing);
  // Section Appels : filtre et dernière visite (les manqués d'après comptent sur le rail), dans config.json.
  const [callsFilter, setCallsFilterState] = useState<CallsFilter>(localSettings.ui.callsFilter);
  const [callView, setCallViewState] = useState<CallView>(localSettings.ui.callView);
  const [callsSeenAt, setCallsSeenAtState] = useState<string | null>(localSettings.ui.callsSeenAt);
  // Section Discussions : la vue ouverte et les équipes dépliées, dans config.json.
  const [inboxView, setInboxViewState] = useState<InboxView>(localSettings.ui.inboxView);
  const [teamsOpen, setTeamsOpenState] = useState<string[]>(localSettings.ui.teamsOpen);
  // Sections du menu « Plus » épinglées sur le rail, dans config.json.
  const [railPinned, setRailPinnedState] = useState<RailSection[]>(localSettings.ui.railPinned);
  const inboxPatch = useRef<Partial<Pick<Settings["ui"], "inboxView" | "teamsOpen" | "railPinned">>>({});
  const inboxSaving = useRef(false);
  // Notifications Windows (interrupteur, portée, heures calmes), enregistrées dans config.json.
  // Tant que l'ancien stockage local n'a pas été repris, c'est lui qui vaut au démarrage.
  const [notifyUi, setNotifyUi] = useState(() => ({ ...localSettings.ui, ...legacyNotify() }));
  const [pendingNotifySilent, setPendingNotifySilent] = useState<boolean | null>(null);
  const currentNotifyUi = pendingNotifySilent === null ? notifyUi : { ...notifyUi, notifySilent: pendingNotifySilent };
  const notifyRef = useRef(currentNotifyUi);
  notifyRef.current = currentNotifyUi;
  const applyPrefs = (s: Settings) => {
    setBriefPrefs(prefsOf(s));
    setThemeState(s.ui.theme);
    setCalendarViewState(s.ui.calendarView);
    savedCalendarSource.current = s.ui.calendarSource;
    if (!calendarSourceWrite.current) setCalendarSourceState(s.ui.calendarSource);
    setCalendarPersonalState(s.ui.calendarPersonal);
    setTypingIndicatorState(s.teamsWeb.typing);
    setEmojiToneState(s.ui.emojiTone);
    setEntourageViewState(s.ui.entourageView);
    setOrgDepthState(s.ui.orgDepth);
    setMailFocusState(s.ui.mailFocus);
    setMailFolderState(s.ui.mailFolder);
    setMailSourceState(s.ui.mailSource);
    setMailWatchState(s.ui.mailWatch);
    setMailKnowledgeState(s.ui.mailKnowledge);
    setLabsState(s.labs);
    setActivityUnreadOnlyState(s.ui.activityUnreadOnly);
    setCallsFilterState(s.ui.callsFilter);
    setCallViewState(s.ui.callView);
    setCallsSeenAtState(s.ui.callsSeenAt);
    // Un choix en cours d'enregistrement n'est pas recouvert par une réponse plus ancienne.
    if (!inboxSaving.current) {
      setInboxViewState(s.ui.inboxView);
      setTeamsOpenState(s.ui.teamsOpen);
      setRailPinnedState(s.ui.railPinned);
    }
    setNotifyUi(s.ui);
    setConversationSortState(s.ui.conversationSort);
    setUpdateCheckMinutesState(s.ui.updateCheckMinutes);
    void setDesktopUpdateCheckMinutes(s.ui.updateCheckMinutes);
  };
  // Dernier état connu de la connexion GitHub (null tant qu'il n'a pas été vérifié).
  const [githubStatus, setGithubStatus] = useState<GithubStatus | null>(null);
  const [claudeStatus, setClaudeStatus] = useState<ClaudeStatus | null>(null);
  // Panneau Réflexion : les dernières actions de la zone de réponse, la plus récente d'abord.
  const [reflections, setReflections] = useState<ReflectionRun[]>([]);
  const demoStopped = useRef(new Set<string>());
  const upsertReflection = (run: ReflectionRun) =>
    setReflections((list) => {
      const i = list.findIndex((r) => r.id === run.id);
      if (i < 0) return [run, ...list].slice(0, MAX_REFLECTIONS);
      if (list[i].rev > run.rev) return list;
      const next = list.slice();
      next[i] = run;
      return next;
    });

  // Photos des personnes : relues quand le moteur en annonce une nouvelle, et à chaque
  // (re)connexion. Hors ligne, les dernières lues restent affichées.
  useEffect(() => {
    if (!connected) return;
    let stale = false;
    void request<{ photos: Record<string, string> }>("GET", "/api/photos").then((res) => {
      if (!stale && res.ok && res.photos && typeof res.photos === "object") setPhotos(res.photos);
    });
    return () => {
      stale = true;
    };
  }, [connected, state.photosRev]);

  // Réactions récentes dans Teams : en tête du sélecteur de réactions. Relues à chaque
  // (re)connexion puis toutes les 10 minutes ; une erreur garde les dernières connues.
  useEffect(() => {
    if (!connected) return;
    const load = () =>
      void request<{ recent_reactions: string[] }>("GET", "/api/teams/preferences").then((res) => {
        if (res.ok && Array.isArray(res.recent_reactions)) setRecentReactions(res.recent_reactions.map(String));
      });
    load();
    const timer = setInterval(load, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, [connected]);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let lastFrame = "";
    // Les messages déjà annoncés. À la première trame après une connexion, tout ce qui
    // est là est ancien : on le note sans le rejouer.
    let announced: Set<string> | null = null;
    let announcedMissedCalls: Set<string> | null = null;
    let announcedReports: Set<string> | null = null;
    let announcedBriefs: Set<string> | null = null;
    const announceMissedCalls = (next: TrameState) => {
      const previous = announcedMissedCalls;
      announcedMissedCalls = new Set(next.missedCallNotices.map((call) => call.id));
      const ui = notifyRef.current;
      if (!previous || !canNotifyCall(ui.notifications, prefsOfUi(ui), new Date())) return;
      for (const call of [...next.missedCallNotices].reverse()) {
        if (previous.has(call.id)) continue;
        const title = "Appel Teams manqué";
        const body = next.screenSharing || !call.caller ? "Retrouve cet appel dans Appels." : call.caller;
        if (document.hasFocus()) toast.info(title, { description: body });
        else void notify(title, body, ui.conversationNotificationSound);
      }
    };
    // Comptes-rendus automatiques : notification Windows, ou simple toast quand Trame est
    // au premier plan (la notification Windows passerait inaperçue).
    const announceReports = (next: TrameState) => {
      const fresh = announcedReports ? next.reportNotices.filter((n) => !announcedReports!.has(n.id)) : [];
      announcedReports = new Set(next.reportNotices.map((n) => n.id));
      if (!fresh.length) return;
      const shown = reportToasts([...fresh].reverse(), prefsOfUi(notifyRef.current), new Date(), next.screenSharing);
      if (document.hasFocus()) {
        for (const t of shown) toast.info(t.title, { description: t.body });
      } else if (notifyRef.current.notifications) {
        for (const t of shown) notify(t.title, t.body, notifyRef.current.notificationSound);
      }
    };
    // Fiches avant réunion préparées d'office : même chemin que les comptes-rendus.
    const announceBriefs = (next: TrameState) => {
      const fresh = announcedBriefs ? next.briefNotices.filter((n) => !announcedBriefs!.has(n.id)) : [];
      announcedBriefs = new Set(next.briefNotices.map((n) => n.id));
      if (!fresh.length) return;
      const shown = briefToasts([...fresh].reverse(), prefsOfUi(notifyRef.current), new Date(), next.screenSharing);
      if (document.hasFocus()) {
        for (const t of shown) toast.info(t.title, { description: t.body });
      } else if (notifyRef.current.notifications) {
        for (const t of shown) notify(t.title, t.body, notifyRef.current.notificationSound);
      }
    };
    const announce = (next: TrameState) => {
      announceMissedCalls(next);
      announceReports(next);
      announceBriefs(next);
      const fresh = announced ? next.notices.filter((n) => !announced!.has(n.id)) : [];
      announced = new Set(next.notices.map((n) => n.id));
      // Trame au premier plan : la liste montre déjà le message.
      if (!fresh.length || !notifyRef.current.notifications || document.hasFocus()) return;
      // Filtrées (portée, heures calmes) et regroupées selon les réglages de notification.
      for (const t of toasts(fresh.reverse(), prefsOfUi(notifyRef.current), new Date(), next.screenSharing)) {
        notify(t.title, t.body, notifyRef.current.conversationNotificationSound);
      }
    };

    // Le moteur démarre en même temps que l'interface : on réessaie vite au début (250 ms),
    // puis de plus en plus calmement, jusqu'à 2 s entre deux essais.
    let delay = 0;
    const nextDelay = () => (delay = Math.min(2000, delay ? delay * 2 : 250));
    const connect = () => {
      if (closed) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(WS);
      } catch {
        retry = setTimeout(connect, nextDelay());
        return;
      }
      wsRef.current = ws;
      ws.onopen = () => {
        if (closed) return;
        delay = 0;
        discussionHistory.clear();
        setConnected(true);
        setEverConnected(true);
        // Le moteur renvoie toutes ses actions à chaque connexion ; redémarré, il en recompte les numéros.
        setReflections([]);
      };
      ws.onmessage = (e) => {
        if (closed) return;
        // Trame identique à la précédente (keep-alive) : aucun re-rendu.
        if (e.data === lastFrame) return;
        lastFrame = e.data;
        try {
          const data = JSON.parse(e.data);
          // Trames à part : une action suivie dans le panneau Réflexion.
          if (data?.kind === "reflection") return upsertReflection(data.run as ReflectionRun);
          if (data?.kind === "google_calendar") return setGoogleCalendarRevision((revision) => revision + 1);
          const next = mapState(data);
          announce(next);
          setState(next);
        } catch {
          /* ignore malformed frame */
        }
      };
      ws.onclose = () => {
        if (closed) return;
        lastFrame = "";
        announced = null;
        setConnected(false);
        retry = setTimeout(connect, nextDelay()); // reconnect if the backend restarts
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* already closing */
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      wsRef.current?.close();
    };
  }, []);

  /** Démo : rejoue la réflexion de l'action dans le panneau, puis rend le résultat simulé. */
  const demoReflect = async <T,>(plan: DemoPlan, data: T): Promise<Result<T>> => {
    if (!demoRef.current) return { ok: false, error: OFFLINE };
    const outcome = await playDemoReflection(plan, upsertReflection, (id) => demoStopped.current.has(id));
    return outcome === "done" ? ({ ok: true, ...data } as Result<T>) : { ok: false, error: CANCELLED, status: 409 };
  };
  const conversationName = (threadId: string | null) =>
    stateRef.current.watchlist.find((w) => w.threadId === threadId)?.displayName ?? null;

  /** Arrête une action en cours (le processus du cerveau est tué). */
  const cancelReflection = async (id: string): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      demoStopped.current.add(id);
      return { ok: true };
    }
    return request("POST", `/api/reflections/${encodeURIComponent(id)}/cancel`);
  };

  /** Hors backend : succès simulé en démo, échec explicite sinon. */
  const demo = async <T,>(ms: number, data: T): Promise<Result<T>> => {
    if (!demoRef.current) return { ok: false, error: OFFLINE };
    await wait(ms);
    return { ok: true, ...data } as Result<T>;
  };

  const patchWatch = (entries: WatchlistEntry[]) => {
    const byId = new Map(entries.map((e) => [e.threadId, e]));
    setState((s) => ({
      ...s,
      watchlist: s.watchlist.map((w) => {
        const e = byId.get(w.threadId);
        return e ? { ...w, watch: e.watch, mode: e.mode } : w;
      }),
    }));
  };
  const snapshot = (ids: string[]): WatchlistEntry[] => {
    const set = new Set(ids);
    return stateRef.current.watchlist
      .filter((w) => set.has(w.threadId))
      .map(({ threadId, watch, mode }) => ({ threadId, watch, mode }));
  };
  /** Mise à jour optimiste de la watchlist, annulée si le moteur refuse. */
  const applyWatch = async (next: WatchlistEntry[], send: () => Promise<Result>): Promise<Result> => {
    const prev = snapshot(next.map((e) => e.threadId));
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    patchWatch(next);
    if (!connectedRef.current) return { ok: true };
    const res = await send();
    if (!res.ok) patchWatch(prev);
    return res;
  };

  /** Optimiste, mais annulé si le moteur ne confirme pas : la pause doit être réelle. */
  const setPaused = async (p: boolean): Promise<Result> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    setState((s) => ({ ...s, paused: p }));
    if (!connectedRef.current) return { ok: true };
    const res = await request("POST", "/api/pause", { paused: p });
    if (!res.ok) setState((s) => ({ ...s, paused: !p }));
    return res;
  };

  /** Son statut Teams et son message de statut (le moteur ouvre puis referme le menu du profil). */
  const getMyStatus = async (): Promise<Result<{ presence: Presence | null; message: string }>> => {
    if (!connectedRef.current) return demo(300, { presence: stateRef.current.myPresence, message: demoStatusMessage });
    return request<{ presence: Presence | null; message: string }>("GET", "/api/me/status");
  };
  /** Change son statut dans Teams ; réussi seulement si Teams affiche ensuite ce statut. */
  /** `duration` : Teams remet le statut d'avant après ce délai ; null : jusqu'à changement. */
  // duration : une durée de Teams ; until : « Personnalisé », "AAAA-MM-JJTHH:MM" local. L'un ou l'autre.
  const setMyStatus = async (
    choice: StatusChoice,
    duration: StatusDuration | null = null,
    until: string | null = null
  ): Promise<Result<{ presence: Presence | null }>> => {
    if (!connectedRef.current) {
      const presence: Presence = choice === "reset" ? "available" : choice;
      const res = await demo(500, { presence });
      if (res.ok) setState((s) => ({ ...s, myPresence: presence }));
      return res;
    }
    const res = await request<{ presence: Presence | null }>("POST", "/api/me/status", {
      presence: choice,
      ...(until && choice !== "reset" ? { until } : duration && choice !== "reset" ? { duration } : {}),
    });
    if (res.ok) setState((s) => ({ ...s, myPresence: res.presence ?? null }));
    return res;
  };
  /** Message de statut (vide : l'efface), vérifié dans Teams. */
  const setStatusMessage = async (text: string): Promise<Result<{ message: string }>> => {
    if (!connectedRef.current) {
      const res = await demo(500, { message: text.replace(/\s+/g, " ").trim() });
      if (res.ok) demoStatusMessage = res.message;
      return res;
    }
    return request<{ message: string }>("POST", "/api/me/status-message", { text });
  };
  /** Un message de statut proposé dans ta voix ; rien n'est envoyé à Teams. `previous` :
   *  le message actuel, pour en proposer un autre. source « fallback » : message tout prêt. */
  const suggestStatusMessage = async (previous: string): Promise<Result<{ text: string; source: "brain" | "fallback" }>> => {
    if (!connectedRef.current) {
      const pool = ["🎧 Concentré, je réponds dès que possible", "☕ Pause rapide, je reviens vite", "🛠️ En plein dans le code, l'urgent passe toujours", "🚀 On avance bien aujourd'hui"];
      const others = pool.filter((m) => m !== previous.trim());
      return demo(900, { text: others[Math.floor(Math.random() * others.length)], source: "brain" as const });
    }
    return request<{ text: string; source: "brain" | "fallback" }>("POST", "/api/me/status-message/suggest", { text: previous });
  };

  /** Ouvre la conversation dans Teams et tape le texte, sans envoyer. */
  const composeDraft = (id: string, text: string): Promise<Result> =>
    connectedRef.current ? request("POST", `/api/drafts/${encodeURIComponent(id)}/compose`, { text }) : demo(900, {});
  const removeDraft = (id: string) =>
    setState((s) => ({ ...s, drafts: s.drafts.filter((d) => d.id !== id) }));
  /** La réponse préparée est sous les yeux, dans sa conversation : elle ne la signale plus. */
  const markDraftSeen = (id: string): void => {
    setState((s) => ({ ...s, drafts: s.drafts.map((d) => (d.id === id ? { ...d, seen: true } : d)) }));
    if (connectedRef.current) void request("POST", `/api/drafts/${encodeURIComponent(id)}/seen`);
  };
  const dismissDraft = async (id: string): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      removeDraft(id);
      return { ok: true };
    }
    const res = await request("POST", `/api/drafts/${encodeURIComponent(id)}/dismiss`);
    if (res.ok) {
      removeDraft(id);
      return res;
    }
    if (res.status === 404) {
      removeDraft(id);
      return { ok: true };
    }
    return res;
  };
  const catchUp = (): Promise<Result<{ queued: number; unread?: number }>> =>
    connectedRef.current ? request<{ queued: number; unread?: number }>("POST", "/api/catchup") : demo(1200, { queued: 0 });

  const getSettings = async (): Promise<Result<{ settings: Settings }>> => {
    const writes = listWidthPreferences.pending;
    await Promise.all(Object.values(writes));
    const applyLoadedPrefs = (settings: Settings) => {
      const widths = listWidthPreferences.load(settings.ui, writes);
      setPaneWidths((current) => ({ ...current, ...widths }));
      applyPrefs(settings);
    };
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      applyLoadedPrefs(localSettings);
      return { ok: true, settings: localSettings };
    }
    const res = await request<{ settings: unknown }>("GET", "/api/settings");
    if (!res.ok) return res;
    let settings = mapSettings(res.settings);
    // Reprise unique des notifications de l'ancien stockage local : elles sont enregistrées
    // dans config.json, et l'ancien stockage n'est retiré qu'une fois l'enregistrement confirmé.
    const legacy = legacyNotify();
    if (legacy) {
      const saved = Object.keys(legacy).length
        ? await request<{ settings: unknown }>("PUT", "/api/settings", settingsPatchToWire({ ui: legacy }))
        : null;
      if (saved && !saved.ok) settings = mergeSettings(settings, { ui: legacy });
      else {
        if (saved) settings = mapSettings(saved.settings);
        clearLegacyNotify();
      }
    }
    applyLoadedPrefs(settings);
    return { ok: true, settings };
  };
  useEffect(() => {
    getSettings();
  }, [connected]);
  const updateSettings = async (patch: SettingsPatch): Promise<Result<{ settings: Settings }>> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    const prevBrain = stateRef.current.brain;
    if (patch.brain) setState((s) => ({ ...s, brain: patch.brain! }));
    if (!connectedRef.current) {
      await wait(350);
      localSettings = mergeSettings(localSettings, patch);
      localSettings.mcp.agents = localSettings.mcp.agents.map((a) => (a.token ? a : { ...a, id: `demo-${a.name}`, token: `demo-cle-${a.name}` }));
      applyPrefs(localSettings);
      return { ok: true, settings: localSettings };
    }
    const res = await request<{ settings: unknown }>("PUT", "/api/settings", settingsPatchToWire(patch));
    if (!res.ok) {
      // Refusé par le moteur : le cerveau affiché redevient celui d'avant (sauf s'il a changé entre-temps).
      if (patch.brain) setState((s) => (s.brain === patch.brain ? { ...s, brain: prevBrain } : s));
      return res;
    }
    const settings = mapSettings(res.settings);
    setState((s) => ({ ...s, brain: settings.brain, onboarded: settings.onboarded }));
    applyPrefs(settings);
    return { ok: true, settings };
  };
  /** Optimiste : le tri change tout de suite, puis est enregistré pour les prochains lancements. */
  const setConversationSort = (sort: ConversationSort) => {
    setConversationSortState(sort);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { conversationSort: sort } });
  };

  const setPaneWidth = (pane: keyof ListWidths, width: number) =>
    listWidthPreferences.save(pane, width, async () => {
      const result = await updateSettings({ ui: { [pane]: width } });
      if (!result.ok) toast.error("Largeur non enregistrée", { description: result.error });
      return result.ok;
    }, (displayedWidth) => setPaneWidths((current) => ({ ...current, [pane]: displayedWidth })));

  /** Optimiste, comme le tri : l'application applique la fréquence tout de suite, le moteur l'enregistre. */
  const setUpdateCheckMinutes = (minutes: UpdateCheckMinutes) => {
    setUpdateCheckMinutesState(minutes);
    void setDesktopUpdateCheckMinutes(minutes);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { updateCheckMinutes: minutes } });
  };

  /** Optimiste, comme le tri : le thème change tout de suite, puis est enregistré. */
  const setTheme = (next: Theme) => {
    setThemeState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { theme: next } });
  };
  /** Notifications : le choix vaut tout de suite, puis est enregistré. Un ancien stockage local
   *  pas encore repris part dans le même enregistrement, pour ne pas revenir par-dessus. */
  const saveNotify = (patch: Partial<NotifyUi>) => {
    setNotifyUi((ui) => ({ ...ui, ...patch }));
    if (!connectedRef.current && !demoRef.current) return;
    const legacy = connectedRef.current ? legacyNotify() : null;
    void updateSettings({ ui: { ...legacy, ...patch } }).then((res) => {
      if (res.ok && legacy) clearLegacyNotify();
    });
  };
  const setNotifications = (on: boolean) => saveNotify({ notifications: on });
  /** Rappels du calendrier : le choix se voit tout de suite, un refus le ramène en le disant. */
  const setEventAlerts = async (on: boolean) => {
    setNotifyUi((ui) => ({ ...ui, eventAlerts: on }));
    const res = await updateSettings({ ui: { eventAlerts: on } });
    if (res.ok) return;
    setNotifyUi((ui) => ({ ...ui, eventAlerts: !on }));
    toast.error("Rappels du calendrier non enregistrés", { description: res.error });
  };
  const setNotifySilent = async (on: boolean) => {
    setPendingNotifySilent(on);
    const res = await updateSettings({ ui: { notifySilent: on } });
    setPendingNotifySilent(null);
    if (!res.ok) toast.error("Mode silencieux non enregistré", { description: res.error });
  };
  const setNotifyPrefs = (next: NotifyPrefs) =>
    saveNotify({
      notifyScope: toScope(next.scope),
      notifyQuiet: next.quiet.on,
      // Un champ d'heure vidé garde l'heure d'avant.
      notifyQuietFrom: hhmm(next.quiet.from, notifyRef.current.notifyQuietFrom),
      notifyQuietTo: hhmm(next.quiet.to, notifyRef.current.notifyQuietTo),
    });
  /** Optimiste, comme le tri : la vue change tout de suite, puis est enregistrée. */
  const setCalendarView = (next: CalendarView) => {
    setCalendarViewState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { calendarView: next } });
  };
  const setCalendarSource = (next: CalendarSource) => {
    setCalendarSourceState(next);
    const write = (calendarSourceWrite.current ?? Promise.resolve()).then(async () => {
      const result = await updateSettings({ ui: { calendarSource: next } });
      if (calendarSourceWrite.current !== write) return;
      calendarSourceWrite.current = null;
      if (!result.ok) {
        setCalendarSourceState(savedCalendarSource.current);
        toast.error("Vue du calendrier non enregistrée", { description: result.error });
      }
    });
    calendarSourceWrite.current = write;
  };
  /** Absences, événements privés et sans réunion Teams dans le calendrier : enregistré aussi. */
  const setCalendarPersonal = (next: boolean) => {
    setCalendarPersonalState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { calendarPersonal: next } });
  };
  /** Onglet de la boîte mail : change tout de suite, puis est enregistré. */
  /** Veille des mails : change tout de suite, puis est enregistrée. */
  const setMailWatch = (next: boolean) => {
    setMailWatchState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { mailWatch: next } });
  };
  /** Enregistre le réglage de recherche des mails pour les brouillons Teams. */
  const setMailKnowledge = async (next: boolean) => {
    const res = await updateSettings({ ui: { mailKnowledge: next } });
    if (!res.ok) toast.error("Réglage non enregistré", { description: res.error });
  };
  const setMailFocus = (next: MailFocus) => {
    setMailFocusState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { mailFocus: next } });
  };
  const setMailFolder = (next: MailFolder) => {
    setMailFolderState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { mailFolder: next } });
  };
  /** « Non lus » du volet Activité Teams : change tout de suite, puis est enregistré. */
  const setActivityUnreadOnly = (next: boolean) => {
    setActivityUnreadOnlyState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { activityUnreadOnly: next } });
  };
  /** « Montrer que j'écris » : change tout de suite, puis est enregistré ; un refus du moteur le
   *  remet comme avant, en le disant. */
  const setTypingIndicator = async (next: boolean): Promise<Result> => {
    const before = typingIndicator;
    setTypingIndicatorState(next);
    const res = await updateSettings({ teamsWeb: { typing: next } });
    if (!res.ok) setTypingIndicatorState(before);
    return res;
  };
  const setCallsFilter = (next: CallsFilter) => {
    setCallsFilterState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { callsFilter: next } });
  };
  /** Où se montre un appel : change tout de suite, retenu pour les suivants. */
  const setCallView = (next: CallView) => {
    if (next === callView) return;
    setCallViewState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { callView: next } });
  };
  /** Vue, équipes dépliées et rail : un enregistrement à la fois, le dernier choix l'emporte. */
  const saveInboxUi = async (patch: typeof inboxPatch.current) => {
    if (patch.inboxView) setInboxViewState(patch.inboxView);
    if (patch.teamsOpen) setTeamsOpenState(patch.teamsOpen);
    if (patch.railPinned) setRailPinnedState(patch.railPinned);
    if (!connectedRef.current && !demoRef.current) return;
    inboxPatch.current = { ...inboxPatch.current, ...patch };
    if (inboxSaving.current) return;
    inboxSaving.current = true;
    while (Object.keys(inboxPatch.current).length) {
      const sending = inboxPatch.current;
      inboxPatch.current = {};
      await updateSettings({ ui: sending });
    }
    inboxSaving.current = false;
  };
  const setInboxView = (next: InboxView) => void (next !== inboxView && saveInboxUi({ inboxView: next }));
  const setTeamsOpen = (next: string[]) => void saveInboxUi({ teamsOpen: next });
  const setRailPinned = (next: RailSection[]) => void saveInboxUi({ railPinned: next });
  /** La section Appels vient d'être vue : les manqués d'avant ne comptent plus sur le rail. */
  const markCallsSeen = (at: string) => {
    if (!SEEN_AT.test(at)) return;
    setCallsSeenAtState(at);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { callsSeenAt: at } });
  };
  /** Teinte de peau des emoji, messages et réactions : enregistrée aussi. */
  const setEmojiTone = (next: SkinTone) => {
    setEmojiToneState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { emojiTone: next } });
  };
  const setEntourageView = (next: EntourageView) => {
    setEntourageViewState(next);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { entourageView: next } });
  };
  /** Niveaux de l'organigramme sous la personne ouverte : enregistrés aussi. */
  const setOrgDepth = (next: number) => {
    const depth = orgDepthOf(next);
    setOrgDepthState(depth);
    if (connectedRef.current || demoRef.current) void updateSettings({ ui: { orgDepth: depth } });
  };
  const themeRef = useRef(theme);
  themeRef.current = theme;
  /** Alt+D, de n'importe où : bascule à partir du thème affiché. */
  const toggleTheme = () => setTheme(themeRef.current === "dark" ? "light" : "dark");

  /** Relit la liste des conversations dans Teams ; l'état arrive ensuite par le flux habituel. */
  const refreshConversations = async (): Promise<Result<{ count: number }>> => {
    if (!connectedRef.current) return demo(600, { count: stateRef.current.watchlist.length });
    return request<{ count: number }>("POST", "/api/conversations/refresh");
  };

  /** Échoue si une conversation n'est plus connue de Teams : rien n'est « suivi » en silence. */
  const saveWatchlist = async (entries: WatchlistEntry[]): Promise<Result<{ count: number }>> => {
    if (!connectedRef.current) return demo(500, { count: entries.length });
    const res = await request<{ count: number; missing?: string[] }>(
      "PUT",
      "/api/watchlist",
      entries.map((e) => ({ thread_id: e.threadId, watch: e.watch, mode: e.mode }))
    );
    if (!res.ok) return res;
    const missing = res.missing?.length ?? 0;
    if (missing > 0) {
      return {
        ok: false,
        error: `${missing} conversation${missing > 1 ? "s" : ""} introuvable${missing > 1 ? "s" : ""} dans Teams. Recharge la liste et réessaie.`,
      };
    }
    return { ok: true, count: res.count };
  };

  /** Skills d'agent : liste, sources, activation. En démo, des skills fictifs. */
  const skillsCall = async (method: string, path: string, body?: unknown, change?: (s: SkillsSummary) => void): Promise<Result<{ summary: SkillsSummary }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      change?.(demoSkillState);
      await wait(150);
      return { ok: true, summary: { ...demoSkillState, skills: demoSkillState.skills.map((x) => ({ ...x })) } };
    }
    const res = await request<SkillsSummary>(method, path, body);
    if (!res.ok) return res;
    const { ok: _ok, ...summary } = res;
    return { ok: true, summary: summary as SkillsSummary };
  };
  const getSkills = () => skillsCall("GET", "/api/skills");
  const reloadSkills = () => skillsCall("POST", "/api/skills/reload");
  const setSkillEnabled = (name: string, enabled: boolean) =>
    skillsCall("POST", `/api/skills/${encodeURIComponent(name)}`, { enabled }, (s) => {
      const sk = s.skills.find((x) => x.name === name);
      if (sk) sk.enabled = enabled;
    });
  const setSkillDirs = (dirs: string[]) => skillsCall("PUT", "/api/skills/dirs", { dirs }, (s) => (s.dirs = dirs));
  const syncSkillRepo = async (url: string, branch: string): Promise<Result<{ summary: SkillsSummary }>> => {
    if (!connectedRef.current && demoRef.current) return { ok: false, error: "Démo : aucun dépôt n'est récupéré." };
    return skillsCall("POST", "/api/skills/repos", { url, branch });
  };
  const removeSkillRepo = (url: string, branch: string) => skillsCall("POST", "/api/skills/repos/remove", { url, branch });
  const setSkillAutoUpdate = (hours: number) =>
    skillsCall("PUT", "/api/skills/auto-update", { hours }, (s) => (s.autoUpdateHours = hours));

  /** Entourage (ENTOURAGE.json exporté d'Orbite) : qui est qui, pour adapter les réponses. */
  const getPeople = async (): Promise<Result<{ people: PeopleSummary }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, people: { ...demoPeople } };
    }
    const res = await request<{ people: any }>("GET", "/api/people");
    if (!res.ok) return res;
    return { ok: true, people: mapPeople(res.people) };
  };
  /** L'entourage personne par personne, pour l'annuaire des réglages. */
  const listPeople = async (): Promise<Result<{ list: Person[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, list: [...demoPeopleList] };
    }
    const res = await request<{ people: any[] }>("GET", "/api/people/list");
    if (!res.ok) return res;
    return { ok: true, list: (res.people ?? []).map(mapPerson).filter((p) => p.name) };
  };
  /** « Nouvelle conversation » : personnes dont le nom commence par ce qui est tapé. */
  const searchPeople = async (query: string): Promise<Result<PeopleSearch>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(150);
      const dm = (name: string) =>
        stateRef.current.watchlist.find((w) => w.surface === "dm" && foldName(w.displayName) === foldName(name))?.threadId ?? null;
      const directory = demoPeopleList.length ? demoPeopleList : DEMO_ENTOURAGE;
      const seen = new Set<string>();
      const people: PersonSuggestion[] = [];
      for (const p of directory.filter((p) => wordsMatch(p.name, query) || p.aliases.some((a) => wordsMatch(a, query)))) {
        seen.add(foldName(p.name));
        people.push({ name: p.name, role: p.role, team: p.team, manager: p.manager, source: "entourage", threadId: dm(p.name) });
      }
      for (const name of DEMO_TEAMS_PEOPLE.filter((n) => wordsMatch(n, query) && !seen.has(foldName(n)))) {
        people.push({ name, role: null, team: null, manager: null, source: "teams", threadId: dm(name) });
      }
      return { ok: true, people: people.slice(0, 8), canStart: true, teamsSearch: true, unsupported: null, teamsError: null };
    }
    const res = await request<{
      people: any[];
      can_start: boolean;
      teams_search: boolean;
      unsupported: string | null;
      teams_error?: string | null;
    }>(
      "GET",
      `/api/people/search?q=${encodeURIComponent(query)}`
    );
    if (!res.ok) return res;
    return {
      ok: true,
      people: (res.people ?? []).map(mapSuggestion).filter((p) => p.name),
      canStart: Boolean(res.can_start),
      teamsSearch: Boolean(res.teams_search),
      unsupported: text(res.unsupported),
      teamsError: text(res.teams_error),
    };
  };
  /** Ouvre (ou crée) la conversation privée dans Teams ; elle rejoint la liste (suivie, comme toutes). */
  const startConversation = async (name: string): Promise<Result<{ conversation: WatchEntity }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(900);
      const known = stateRef.current.watchlist.find((w) => w.surface === "dm" && foldName(w.displayName) === foldName(name));
      if (known) return { ok: true, conversation: known };
      const conversation: WatchEntity = {
        threadId: `19:demo-${foldName(name).replace(/[^a-z0-9]+/g, "")}@unq.gbl.spaces`,
        displayName: name,
        surface: "dm",
        watch: true,
        mode: "draft",
        namedPeople: [],
        rank: 0,
        lastActivity: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
      };
      demoStarted.add(conversation.threadId);
      setState((s) => ({
        ...s,
        watchlist: [conversation, ...s.watchlist.map((w) => (typeof w.rank === "number" ? { ...w, rank: w.rank + 1 } : w))],
      }));
      return { ok: true, conversation };
    }
    const res = await request<{ conversation: any }>("POST", "/api/conversations/start", { name });
    if (!res.ok) return res;
    const conversation = mapWatch(res.conversation);
    // Visible tout de suite, sans attendre la prochaine trame du flux d'état.
    setState((s) => (s.watchlist.some((w) => w.threadId === conversation.threadId) ? s : { ...s, watchlist: [conversation, ...s.watchlist] }));
    return { ok: true, conversation };
  };
  /** Messages enregistrés dans Teams (« Enregistrés »). */
  const savedMessages = async (): Promise<Result<{ supported: boolean; saved: SavedMessage[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, supported: false, saved: [] };
    }
    const res = await request<{ supported: boolean; saved: any[] }>("GET", "/api/teams/saved?limit=100");
    if (!res.ok) return res;
    const saved: SavedMessage[] = (res.saved ?? []).map((m) => ({
      sender: String(m.sender ?? ""),
      text: String(m.text ?? ""),
      at: m.at ?? null,
      conversation: String(m.conversation ?? ""),
      threadId: m.thread_id ?? null,
      messageId: typeof m.message_id === "string" && m.message_id ? m.message_id : null,
    }));
    return { ok: true, supported: Boolean(res.supported), saved };
  };
  /** Le lien Teams d'un appel (audio ou vidéo) vers une conversation, ou une personne de
   *  l'historique (son id Teams). Rien ne sonne : la fenêtre d'appel de Trame l'ouvre ensuite. */
  const callLink = async (target: { threadId?: string | null; mri?: string | null; name?: string | null; video: boolean }): Promise<
    Result<{ url: string; with: string; people: number }>
  > => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, url: "https://teams.microsoft.com/l/call/0/0?users=demo%40example.com&msLaunch=false&suppressPrompt=true&directDl=true", with: "Démo", people: 1 };
    }
    const res = await request<{ url: string; with: string; people: number }>("POST", "/api/calls/link", {
      thread_id: target.threadId ?? null,
      mri: target.mri ?? null,
      name: target.name ?? null,
      video: target.video,
    });
    if (!res.ok) return res;
    return { ok: true, url: String(res.url), with: String(res.with ?? ""), people: Number(res.people) || 0 };
  };
  /** Flux « Activité » de Teams (mentions, réponses, réactions) et derniers appels. */
  const teamsActivity = async (): Promise<
    Result<{ supported: boolean; canMarkRead: boolean; activity: TeamsActivityItem[]; calls: TeamsCall[]; errors: { activity: string | null; calls: string | null } }>
  > => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, supported: true, canMarkRead: false, ...demoTeamsActivity(), errors: { activity: null, calls: null } };
    }
    const res = await request<{ supported: boolean; can_mark_read?: boolean; activity: any[]; calls: any[]; errors?: any }>("GET", "/api/teams/activity?limit=100");
    if (!res.ok) return res;
    const activity: TeamsActivityItem[] = (res.activity ?? []).map((a) => ({
      kind: ["mention", "reply", "reaction"].includes(a.kind) ? a.kind : "other",
      type: String(a.type ?? ""),
      at: a.at ?? null,
      from: String(a.from ?? ""),
      conversation: String(a.conversation ?? ""),
      threadId: a.thread_id ?? null,
      messageId: a.message_id ? String(a.message_id) : null,
      preview: String(a.preview ?? ""),
      subtype: String(a.subtype ?? ""),
      place: ["channel", "meeting", "chat", "group", "app"].includes(a.place) ? a.place : "",
      reaction: String(a.reaction ?? ""),
      emoji: String(a.emoji ?? ""),
      app: String(a.app ?? ""),
      team: String(a.team ?? ""),
      members: Number(a.members) || 0,
      privateChannel: a.private === true,
      unread: a.unread === true,
      id: typeof a.id === "string" && a.id ? a.id : null,
    }));
    const calls: TeamsCall[] = (res.calls ?? []).map((c) => ({
      direction: c.direction === "outgoing" ? "outgoing" : "incoming",
      missed: Boolean(c.missed),
      at: c.at ?? null,
      durationS: Number(c.duration_s) || 0,
      with: String(c.with ?? ""),
      threadId: c.thread_id ?? null,
      callType: String(c.type ?? ""),
      mri: typeof c.mri === "string" && c.mri ? c.mri : null,
    }));
    // Une des deux lectures peut avoir échoué seule : le volet le dit au lieu de montrer une liste vide.
    const errors = {
      activity: res.errors?.activity ? String(res.errors.activity) : null,
      calls: res.errors?.calls ? String(res.errors.calls) : null,
    };
    return { ok: true, supported: Boolean(res.supported), canMarkRead: res.can_mark_read === true, activity, calls, errors };
  };
  /** Marque lue dans Teams une notification du flux d'activité (`id`), ou toutes (`all`). Prouvé
   *  par Teams ou refusé : l'appelant affiche tout de suite et revient en arrière sur un refus. */
  const markActivityRead = async (target: { id: string } | { all: true }): Promise<Result> => {
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    return request("POST", "/api/teams/activity/read", target);
  };
  /** Accusés de lecture d'une conversation : qui a vu tes derniers messages. Jamais une erreur
   *  à afficher : `enabled: false` quand Teams n'en montre pas. */
  const threadReceipts = async (threadId: string): Promise<Result<ThreadReceipts>> => {
    if (!connectedRef.current) return demoRef.current ? { ok: true, supported: false, enabled: false, reason: "unsupported", others: 0, messages: [] } : { ok: false, error: OFFLINE };
    const res = await request<{ supported?: boolean; enabled?: boolean; reason?: string; others?: number; messages?: any[] }>(
      "GET",
      `/api/threads/${encodeURIComponent(threadId)}/receipts`
    );
    if (!res.ok) return res;
    const reason = ["own_setting", "disabled", "unsupported", "error"].includes(String(res.reason)) ? (res.reason as ThreadReceipts["reason"]) : "";
    const messages: MessageReceipt[] = (res.messages ?? [])
      .filter((m) => m && typeof m.id === "string")
      .map((m) => ({ id: m.id, count: Number(m.count) || 0, readers: Array.isArray(m.readers) ? m.readers.filter((n: unknown) => typeof n === "string") : [] }));
    return { ok: true, supported: res.supported === true, enabled: res.enabled === true, reason, others: Number(res.others) || 0, messages };
  };
  /** « En train d'écrire » signalé à Teams (ou sa fin). Sans attente, sans preuve, sans nouvel
   *  essai : un échec est silencieux. N'est appelé que pour une frappe dans la zone de saisie. */
  const sendTyping = (threadId: string, active: boolean): void => {
    if (!connectedRef.current) return;
    void request("POST", `/api/threads/${encodeURIComponent(threadId)}/typing`, { active }).catch(() => undefined);
  };
  /** Messages autour d'un message (`around`), ou la suite plus ancienne / plus récente à partir
   *  d'un repère rendu par un appel précédent. `supported: false` : le pilote ne sait pas. */
  const threadWindow = async (
    threadId: string,
    anchor: string,
    direction: "around" | "older" | "newer" = "around"
  ): Promise<Result<WindowPage & { supported: boolean; anchored: boolean }>> => {
    if (!connectedRef.current) return demoRef.current ? { ok: true, supported: false, anchored: false, messages: [], older: null, newer: null } : { ok: false, error: OFFLINE };
    const res = await request<{ supported?: boolean; anchored?: boolean; messages?: ThreadMessage[]; older?: string | null; newer?: string | null }>(
      "GET",
      `/api/threads/${encodeURIComponent(threadId)}/window?anchor=${encodeURIComponent(anchor)}&direction=${direction}`
    );
    if (!res.ok) return res;
    return {
      ok: true,
      supported: res.supported === true,
      anchored: res.anchored === true,
      messages: res.messages ?? [],
      older: typeof res.older === "string" && res.older ? res.older : null,
      newer: typeof res.newer === "string" && res.newer ? res.newer : null,
    };
  };
  /** « Anciennes conversations » : celles que Teams connaît et que la liste ne montre pas. */
  const olderConversations = async (
    query: string,
    offset = 0
  ): Promise<Result<{ supported: boolean; total: number; conversations: WatchEntity[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, supported: false, total: 0, conversations: [] };
    }
    const res = await request<{ supported: boolean; total: number; conversations: any[] }>(
      "GET",
      `/api/conversations/older?q=${encodeURIComponent(query)}&offset=${offset}&limit=50`
    );
    if (!res.ok) return res;
    return { ok: true, supported: Boolean(res.supported), total: Number(res.total) || 0, conversations: (res.conversations ?? []).map(mapWatch) };
  };
  /** Vue « Équipes » : les équipes Teams et leurs canaux. Rien ne rejoint la liste. */
  const teamsChannels = async (fresh = false): Promise<Result<{ listing: TeamsListing }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(500);
      return { ok: true, listing: DEMO_TEAMS };
    }
    const res = await request<Record<string, unknown>>("GET", `/api/teams/channels${fresh ? "?fresh=true" : ""}`);
    return res.ok ? { ok: true, listing: mapTeams(res) } : res;
  };
  /** Ajoute à la liste une conversation trouvée dans les anciennes. */
  const openOlder = async (threadId: string): Promise<Result<{ conversation: WatchEntity }>> => {
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    const res = await request<{ conversation: any }>("POST", "/api/conversations/older/open", { thread_id: threadId });
    if (!res.ok) return res;
    const conversation = mapWatch(res.conversation);
    setState((s) => (s.watchlist.some((w) => w.threadId === conversation.threadId) ? s : { ...s, watchlist: [conversation, ...s.watchlist] }));
    return { ok: true, conversation };
  };
  /** Ajoute à la liste la conversation d'une réunion du calendrier (« 19:meeting_… »). */
  const openMeetingChat = async (chatId: string, title: string): Promise<Result<{ conversation: WatchEntity }>> => {
    const threadId = `title-${chatId}`;
    const known = stateRef.current.watchlist.find((w) => w.threadId === threadId);
    if (known) return { ok: true, conversation: known };
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(400);
      const conversation: WatchEntity = { threadId, displayName: title, surface: "group", watch: true, mode: "draft", namedPeople: [], rank: 0 };
      demoStarted.add(threadId);
      setState((s) => ({ ...s, watchlist: [conversation, ...s.watchlist] }));
      return { ok: true, conversation };
    }
    const res = await request<{ conversation: any }>("POST", "/api/conversations/meeting/open", { chat_id: chatId });
    if (!res.ok) return res;
    const conversation = mapWatch(res.conversation);
    setState((s) => (s.watchlist.some((w) => w.threadId === conversation.threadId) ? s : { ...s, watchlist: [conversation, ...s.watchlist] }));
    return { ok: true, conversation };
  };
  const uploadPeople = async (filename: string, content: string): Promise<Result<{ people: PeopleSummary }>> => {
    if (!/\.json$/i.test(filename)) return { ok: false, error: "Le fichier doit être un .json exporté d'Orbite." };
    if (new Blob([content]).size > 512 * 1024) return { ok: false, error: "Le fichier dépasse 512 Ko." };
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(400);
      try {
        demoPeopleList = (JSON.parse(content)?.people ?? []).map(mapPerson).filter((p: Person) => p.name);
        demoPeople = { loaded: true, count: demoPeopleList.length, source: "Orbite", generatedAt: new Date().toISOString() };
      } catch {
        return { ok: false, error: "Fichier illisible : JSON invalide." };
      }
      return { ok: true, people: { ...demoPeople } };
    }
    const res = await request<{ people: any }>("POST", "/api/people", { filename, content });
    return res.ok ? { ok: true, people: mapPeople(res.people) } : res;
  };
  const removePeople = async (): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      demoPeople = { loaded: false, count: 0, source: null, generatedAt: null };
      demoPeopleList = [];
      return { ok: true };
    }
    return request("DELETE", "/api/people");
  };

  /** Modèle de SOUL.md pré-rempli avec ce que Teams sait déjà (nom, groupes, messages récents). */
  const getSoulTemplate = async (): Promise<Result<{ content: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(500);
      return {
        ok: true,
        content:
          "# SOUL — Toi\n\n## Qui je suis\n- Nom : Toi\n- Rôle : <ton poste, ton équipe>\n- Sujets du moment : Équipe Interop, Projet FHIR Passerelle\n\n## Ton et style\n- Direct et cordial, sans formules toutes faites.\n\n## Tu ou vous\n- Je tutoie mon équipe ; je vouvoie les clients.\n\n## Longueur\n- Une à trois phrases.\n\n## Ce que Trame doit refuser\n- Jamais d'engagement de date à ma place.\n\n## Exemples de messages écrits par moi\n> Je regarde ça ce soir et je te dis.\n",
      };
    }
    return request<{ content: string }>("GET", "/api/soul/template");
  };

  /** SOUL.md déposé précédemment (null si c'est encore celui livré par défaut). */
  const getSoul = async (): Promise<Result<{ soul: { filename: string; content: string } | null }>> => {
    if (!connectedRef.current) return { ok: true, soul: null };
    const res = await request<{ soul: { custom: boolean; filename: string; content: string } }>("GET", "/api/soul");
    if (!res.ok) return res;
    return { ok: true, soul: res.soul.custom ? { filename: res.soul.filename, content: res.soul.content } : null };
  };

  /** Réponse type rédigée avec ce persona (rien n'est enregistré). */
  const previewSoul = async (content: string): Promise<Result<{ incoming: string; reply: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(1800);
      return {
        ok: true,
        incoming: "Salut, tu peux jeter un œil à la PR #214 avant demain ? Je bloque sur le mapping OBX.",
        reply: "Oui, je regarde ce soir. Pour OBX, vérifie d'abord le type en OBX-2 : c'est souvent là que ça coince.",
      };
    }
    return request<{ incoming: string; reply: string }>("POST", "/api/soul/preview", { content });
  };

  /** Réglages › Persona : le SOUL.md lu section par section, ses versions, son apprentissage. */
  const soulCall = async (method: string, path: string, body?: unknown): Promise<Result<{ details: SoulDetails }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(400);
      return { ok: true, details: demoSoulDetails() };
    }
    const res = await request<Record<string, unknown>>(method, path, body);
    return res.ok ? { ok: true, details: mapSoulDetails(res) } : res;
  };
  const getSoulDetails = () => soulCall("GET", "/api/soul/details");
  const restoreSoulVersion = (id: string) => soulCall("POST", `/api/soul/versions/${encodeURIComponent(id)}/restore`);
  const learnSoul = () => soulCall("POST", "/api/soul/learn");
  const setSoulLearning = (patch: { enabled?: boolean; every?: number }) => soulCall("POST", "/api/soul/learning", patch);
  const forgetSoulSignals = () => soulCall("POST", "/api/soul/signals/forget");
  const setSoulBackup = (patch: { enabled?: boolean; dir?: string }) => soulCall("POST", "/api/soul/backup", patch);
  const getSoulVersion = async (id: string): Promise<Result<{ content: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, content: demoSoulDetails().content.split("\n## Appris")[0] + "\n" };
    }
    const res = await request<{ version: { content: string } }>("GET", `/api/soul/versions/${encodeURIComponent(id)}`);
    return res.ok ? { ok: true, content: res.version.content } : res;
  };

  /** Mode manuel : historique d'une conversation, réponse tapée à la main, proposition, ouverture dans Teams. */
  /** `last` : combien de messages remonter ; `top` dans la réponse : le début de la conversation est atteint. */
  const threadMessages = async (
    threadId: string,
    fresh = false,
    last = 30
  ): Promise<Result<DiscussionHistory>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      const meeting = demoMeeting(threadId);
      if (demoStarted.has(threadId)) return { ok: true, messages: [], top: true, meeting };
      const posts = demoChannelMessages(threadId);
      if (posts) return { ok: true, messages: posts, top: true, meeting: null };
      const conv = stateRef.current.watchlist.find((w) => w.threadId === threadId);
      const who = conv?.displayName ?? "Quelqu'un";
      const messages: ThreadMessage[] = [
        ...demoHistory(who),
        { id: "d1", sender: who, text: "Salut, tu as vu le ticket sur le mapping OBX ?", at: "09:12", mine: false, reactions: demoReactions.get(`${threadId}/d1`) ?? [] },
        demoDeleted.has(`${threadId}/d2`)
          ? { id: "d2", sender: "Toi", text: DELETED_TEXT, at: "09:14", mine: true, reactions: [], deleted: true }
          : demoEdited.has(`${threadId}/d2`)
            ? { id: "d2", sender: "Toi", text: demoEdited.get(`${threadId}/d2`)!, at: "09:14", mine: true, reactions: [], edited: true }
            : { id: "d2", sender: "Toi", text: "Oui, je regarde ce matin.", at: "09:14", mine: true, reactions: [] },
        {
          id: "d4",
          sender: who,
          text:
            "Les PR à relire :\nhttps://github.com/Wifsimster/passerelle/pull/214\nhttps://github.com/Wifsimster/passerelle/pull/215\nhttps://github.com/Wifsimster/passerelle/issues/198\nEt la doc (voir https://fr.wikipedia.org/wiki/Health_Level_7_(norme)), section « https://www.hl7.org/fhir/réponse.html ».",
          at: "09:40",
          mine: false,
          reactions: demoReactions.get(`${threadId}/d4`) ?? [],
        },
        // Lien dont le texte n'est pas l'adresse, carte Jira et aperçu GitHub, comme Teams les montre.
        {
          id: "d5",
          sender: who,
          text: "Les deux fiches pour la recette :\n[HL7-12] Typage OBX-2 - Jira\n[HL7-13] Unités UCUM - Jira",
          at: "09:52",
          mine: false,
          reactions: demoReactions.get(`${threadId}/d5`) ?? [],
          links: [
            { text: "[HL7-12] Typage OBX-2 - Jira", url: "https://example.atlassian.net/browse/HL7-12" },
            { text: "[HL7-13] Unités UCUM - Jira", url: "https://example.atlassian.net/browse/HL7-13" },
          ],
          cards: [
            { source: "Jira", title: "HL7-12: Typage OBX-2", url: "https://example.atlassian.net/browse/HL7-12", fields: ["Assigned to Lucas Bernard", "Medium", "OPEN"] },
            { source: "GitHub", title: "Mapping HL7 des résultats de labo · Pull Request #214", url: "https://github.com/Wifsimster/passerelle/pull/214", fields: [] },
          ],
        },
        // Capture collée, donc jointe en fichier : montrée en aperçu, comme dans Teams.
        { id: "d6", sender: "Toi", text: "La recette chez moi", at: "09:55", mine: true, files: [{ name: "capture-20261130-095512.png", url: DEMO_CAPTURE }] },
        { id: "d3", sender: who, text: "Top. Tu peux relire la PR #214 avant ce soir ?", at: "10:02", mine: false, reactions: demoReactions.get(`${threadId}/d3`) ?? [],
          // Réactions des collègues (données d'exemple) : toutes les réactions de Teams, avec leur nombre.
          reaction_counts: [
            { key: "like", emoji: "👍", count: 2, mine: false, people: ["Sofia Marino", "Lucas Bernard"] },
            { key: "1f44f_clappinghands", emoji: "👏", count: 1, mine: false, people: ["Chiara Rossi"] },
            { key: "sad", emoji: "😢", count: 1, mine: false },
            // Émoticônes Teams sans équivalent Unicode : l'interface montre l'image de Teams.
            { key: "launch", emoji: "", count: 1, mine: false },
            { key: "faceinclouds", emoji: "", count: 1, mine: false },
          ], files: [{ name: "Recette-OBX.pdf", url: "" }, { name: "Prototype - Suivi des résultats.html", url: "https://example-my.sharepoint.com/personal/demo/Documents/Prototype.html", share: "https://example-my.sharepoint.com/:u:/g/personal/demo/IQProto" }, { name: "demo-parcours.mp4", url: "https://example-my.sharepoint.com/:v:/g/personal/demo/IQDemo", kind: "video" }], images: [{ data: null, width: 0, height: 0 }] },
      ];
      messages.push(...(demoIncoming.get(threadId) ?? []));
      demoArchive.add(threadId, messages);
      return { ok: true, messages, top: true, meeting };
    }
    const query = new URLSearchParams({ last: String(last), ...(fresh ? { fresh: "true" } : {}) });
    const res = await request<{ messages: ThreadMessage[]; top?: boolean; meeting?: MeetingLink | null }>(
      "GET",
      `/api/threads/${encodeURIComponent(threadId)}/messages?${query}`
    );
    return res.ok ? { ...res, top: Boolean(res.top), meeting: res.meeting ?? null } : res;
  };
  /** Quelqu'un écrit, ton dernier message est vu : ce que montre la liste que le moteur
   *  interroge déjà (rien n'est ouvert dans Teams). Démo : rien à signaler. */
  /** Messages épinglés en haut d'une conversation dans Teams (Graph, lecture seule). */
  const threadPinned = async (threadId: string): Promise<Result<{ supported: boolean; pinned: PinnedMessage[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(200);
      const pinned: PinnedMessage[] = threadId === "19:bb22@thread.v2"
        ? [{ id: "h26c", sender: "Lucas Bernard", at: new Date().toISOString(), text: "Le comité avance à 14 h : merci d'envoyer vos points avant midi.", files: 0 },
           { id: "old", sender: "Lucas Bernard", at: "2026-11-24T09:03:00Z", text: "Le ticket de cadrage : https://example.atlassian.net/browse/HL7-9", files: 0 }]
        : [];
      return { ok: true, supported: true, pinned };
    }
    const res = await request<{ supported: boolean; pinned: any[] }>("GET", `/api/threads/${encodeURIComponent(threadId)}/pinned`);
    if (!res.ok) return res;
    const pinned: PinnedMessage[] = (res.pinned ?? [])
      .filter((p) => p && typeof p.id === "string")
      .map((p) => ({ id: p.id, sender: String(p.sender ?? ""), at: String(p.at ?? ""), text: String(p.text ?? ""), files: Number(p.files) || 0 }));
    return { ok: true, supported: Boolean(res.supported), pinned };
  };
  /** Membres d'une conversation de groupe, avec présence et photo (lecture seule). */
  const threadMembers = async (threadId: string, fresh = false): Promise<Result<{ supported: boolean; members: GroupMember[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(250);
      const demo: [string, boolean, boolean, Presence | null][] = [
        ["Camille Martin", true, true, "dnd"], ["Sofia Marino", false, false, "available"], ["Lucas Bernard", false, false, "in_meeting"],
        ["Nora Haddad", false, true, "busy"], ["Marc Petit", false, false, "ooo"], ["Léa Roux", false, false, "available"], ["Ana Lima", false, false, "offline"],
      ];
      return { ok: true, supported: true, members: demo.map(([name, me, admin, presence]) => ({
        name, me, admin, presence, photo: null, unknown: false, ooo: presence === "ooo", note: presence === "ooo" ? "En congés jusqu'au 8 décembre" : "",
      })) };
    }
    const res = await request<{ supported: boolean; members: any[] }>(
      "GET",
      `/api/threads/${encodeURIComponent(threadId)}/members${fresh ? "?fresh=true" : ""}`
    );
    if (!res.ok) return res;
    const members: GroupMember[] = (res.members ?? []).map((m) => ({
      name: String(m.name ?? ""),
      me: m.me === true,
      admin: m.admin === true,
      presence: (m.presence as Presence) ?? null,
      photo: typeof m.photo === "string" && /^data:image\/(png|jpeg);base64,/.test(m.photo) ? m.photo : null,
      unknown: m.name === "Personne inconnue",
      ooo: m.ooo === true,
      note: typeof m.note === "string" ? m.note : "",
    }));
    return { ok: true, supported: Boolean(res.supported), members };
  };
  const threadActivity = async (threadId: string): Promise<Result<ThreadActivity>> => {
    if (!connectedRef.current) return demoRef.current ? { ok: true, typing: false, typingText: null, seen: null } : { ok: false, error: OFFLINE };
    const res = await request<{ typing?: boolean; typing_text?: string | null; seen?: boolean | null; receipts_rev?: number }>(
      "GET",
      `/api/threads/${encodeURIComponent(threadId)}/activity`
    );
    if (!res.ok) return res;
    return { ok: true, typing: Boolean(res.typing), typingText: res.typing_text || null, seen: typeof res.seen === "boolean" ? res.seen : null, receiptsRev: Number(res.receipts_rev) || 0 };
  };
  /** Titre et état d'une PR / issue GitHub dont le lien est affiché dans un message (null : GitHub coupé ou illisible). */
  const githubLink = async (ref: GithubRef): Promise<BriefGithubItem | null> => {
    if (!connectedRef.current) {
      if (!demoRef.current || !localSettings.github.enabled) return null;
      await wait(300);
      const path = ref.kind === "pr" ? "pull" : "issues";
      const state = DEMO_LINK_STATES[ref.number % DEMO_LINK_STATES.length];
      return {
        kind: ref.kind,
        repo: `${ref.owner}/${ref.repo}`,
        number: ref.number,
        title: `${ref.kind === "pr" ? "Correctif" : "Anomalie"} de démonstration n° ${ref.number}`,
        state,
        // Quelques variantes pour voir toutes les couleurs de GitHub : brouillon, non planifiée.
        draft: ref.kind === "pr" && state === "open" && ref.number % 2 === 0,
        stateReason: ref.kind === "issue" && state === "closed" ? (ref.number % 2 ? "not_planned" : "completed") : "",
        url: `https://github.com/${ref.owner}/${ref.repo}/${path}/${ref.number}`,
        why: "Lien dans la conversation",
        summary:
          ref.kind === "pr"
            ? "Corrige l'envoi des documents quand le service distant répond lentement : nouvelle tentative, délai configurable et message clair en cas d'échec."
            : "Depuis la dernière version, l'envoi des documents échoue sans message. Attendu : l'envoi part comme avant, sans remplacer le paquet déployé.",
        author: "demo",
        labels: ref.kind === "pr" ? ["correctif", "risque:élevé"] : ["bug", "prioritaire"],
        labelColors: ref.kind === "pr" ? ["0e8a16", "b60205"] : ["d73a4a", "fbca04"],
        updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      };
    }
    const query = new URLSearchParams({ kind: ref.kind, repo: `${ref.owner}/${ref.repo}`, number: String(ref.number) });
    const res = await request<{ link: any }>("GET", `/api/github/link?${query}`);
    return res.ok && res.link ? mapGithub(res.link) : null;
  };
  const jiraLink = async (ref: JiraTicketRef): Promise<JiraLinkItem | null> => {
    if (!connectedRef.current) {
      if (!demoRef.current || ref.site !== "https://example.atlassian.net") return null;
      await wait(300);
      return {
        key: ref.key,
        project: ref.key.split("-")[0],
        title: ref.key === "HL7-12" ? "Typage OBX-2" : "Vérifier le format des résultats HL7",
        summary: "Contrôler le type et l’unité de chaque résultat et signaler les valeurs inconnues dans le rapport d’import.",
        status: "En cours",
        statusCategory: "indeterminate",
        author: "Lucas Bernard",
        labels: ["HL7", "recette"],
        updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      };
    }
    const query = new URLSearchParams(ref);
    const res = await request<{ link: JiraLinkItem | null }>("GET", `/api/jira/link?${query}`);
    return res.ok ? res.link : null;
  };
  /** Recherche dans les messages déjà lus par le moteur (rien n'est relu dans Teams). */
  const searchMessages = async (q: string): Promise<Result<{ results: MessageHit[]; scope: SearchScope }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(150);
      const names = new Map(stateRef.current.watchlist.map((w) => [w.threadId, w.displayName]));
      return { ok: true, results: demoArchive.search(q, names), scope: demoArchive.scope() };
    }
    const res = await request<{ results: any[]; scope: SearchScope }>("GET", `/api/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) return res;
    return { ok: true, results: res.results.map(mapHit), scope: res.scope };
  };
  /** Réunions terminées des conversations de réunion récentes (Trame les ouvre dans Teams, en lecture). */
  const listMeetings = async (): Promise<Result<{ meetings: Meeting[]; directory: string }>> => {
    if (!connectedRef.current) return demo(1200, { meetings: demoMeetings(), directory: DEMO_TRANSCRIPTS_DIR });
    const res = await request<{ meetings: any[]; directory: string }>("GET", "/api/meetings");
    return res.ok ? { ok: true, meetings: res.meetings.map(mapMeeting), directory: res.directory } : res;
  };
  /** L'agenda Teams du jour `start` au jour `end` (AAAA-MM-JJ) et les réunions connues, transcriptions
   *  rattachées : lu sur Graph dans la page Teams de Trame, rien n'y est ouvert. */
  const calendar = async (start: string, end: string): Promise<Result<{ events: CalendarEvent[]; meetings: Meeting[]; directory: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const meetings = demoMeetings();
      return demo(300, { events: demoCalendar(start, end, meetings), meetings, directory: DEMO_TRANSCRIPTS_DIR });
    }
    const res = await request<{ events: any[]; meetings: any[]; directory: string }>(
      "GET", `/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    return res.ok ? { ok: true, events: res.events.map((event) => mapEvent(event)), meetings: res.meetings.map(mapMeeting), directory: res.directory } : res;
  };
  const calendarEventBody = async (eventId: string, day: string): Promise<Result<{ body: string; format: "html" | "text" }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(300, { body: "Bonjour,\n\nVoici les sujets proposés pour notre rendez-vous :\n• Faire le point sur les actions en cours.\n• Décider des prochaines étapes.", format: "text" });
    }
    const query = new URLSearchParams({ event_id: eventId, day });
    const res = await request<{ body: string; format: "html" | "text" }>("GET", `/api/calendar/event-body?${query}`);
    if (res.ok && typeof res.body !== "string") return { ok: false, error: "Le contenu de cet événement est indisponible." };
    return res;
  };
  const googleCalendarStatus = (): Promise<Result<GoogleCalendarStatus>> => {
    if (demoRef.current) return Promise.resolve({ ok: true, state: "connected" });
    return request("GET", "/api/calendar/google/status");
  };
  const configureGoogleCalendar = (clientId: string, clientSecret: string): Promise<Result<GoogleCalendarStatus>> =>
    request("PUT", "/api/calendar/google/client", { client_id: clientId, client_secret: clientSecret });
  /** `renew` : redemander l'accord Google d'un compte déjà connecté (droit de supprimer). */
  const connectGoogleCalendar = (renew = false): Promise<Result<GoogleCalendarStatus>> =>
    request("POST", `/api/calendar/google/connect${renew ? "?renew=true" : ""}`);
  /** `pending` : n'abandonner que l'accord en cours, le compte reste connecté. */
  const disconnectGoogleCalendar = (pending = false): Promise<Result> =>
    request("DELETE", `/api/calendar/google/connection${pending ? "?pending=true" : ""}`);
  /** Supprimer un événement Google, lui et les suivants, ou toute sa série. Jamais rejoué. */
  const googleCalendarDelete = async (r: { eventId: string; label?: string; scope: CalendarDeleteScope }, demoEvent?: CalendarEvent):
    Promise<Result<{ notified: number; deleted: boolean }>> => {
    if (demoRef.current) {
      await wait(700);
      demoRemove(r.eventId, r.scope, demoEvent);
      return { ok: true, notified: 0, deleted: true };
    }
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    const res = await request("POST", "/api/calendar/google/delete", { event_id: r.eventId, label: r.label?.slice(0, 255) || null, scope: r.scope });
    if (res.ok) return { ok: true, notified: 0, deleted: true };
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie l'agenda avant de recommencer." };
    return res;
  };
  const googleCalendar = async (start: string, end: string): Promise<Result<{ events: CalendarEvent[] }>> => {
    if (demoRef.current) return demo(300, { events: demoGoogleCalendar(start, end) });
    const query = new URLSearchParams({ start, end });
    const res = await request<{ events: any[] }>("GET", `/api/calendar/google?${query}`);
    return res.ok ? { ok: true, events: res.events.map((event) => mapEvent(event, "google")) } : res;
  };
  const calendarCategories = (): Promise<Result<{ categories: CalendarCategory[] }>> => {
    if (!connectedRef.current) return demo(150, { categories: DEMO_CALENDAR_CATEGORIES });
    return request("GET", "/api/calendar/categories");
  };
  /**
   * Répondre à une invitation depuis le calendrier (accepter, provisoire, refuser), par Outlook web :
   * l'événement est relu avant, la réponse prouvée après. Jamais rejouée : une réponse perdue est
   * « uncertain », l'organisateur a peut-être déjà été prévenu.
   */
  const calendarRespond = async (r: { eventId: string; response: MeetingAnswer; sendResponse: boolean; text?: string; subject?: string }):
    Promise<Result<{ response: string; responseRequested?: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      return { ok: true, response: r.response === "accept" ? "accepted" : r.response === "tentative" ? "tentative" : "declined", responseRequested: true };
    }
    const res = await request<{ response?: string; response_requested?: boolean }>("POST", "/api/calendar/respond", {
      event_id: r.eventId, response: r.response, send_response: r.sendResponse, text: r.text || null, subject: r.subject || null,
    });
    if (res.ok) return { ok: true, response: String(res.response || ""), responseRequested: res.response_requested };
    // Le moteur n'a pas répondu : la réponse est peut-être partie.
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie l'agenda avant de répondre à nouveau." };
    return res;
  };
  /**
   * Créer un événement dans l'agenda (« Nouvelle réunion »), par Outlook web. Avec des participants,
   * l'invitation part : jamais rejouée. Une création perdue est « uncertain » : vérifier l'agenda.
   */
  /**
   * Les disponibilités des participants (assistant de planification), par Outlook web : moi en
   * premier, puis chaque adresse. Lecture seule ; ni sujet ni lieu.
   */
  const calendarSchedule = async (addresses: string[], start: string, end: string, interval = 30):
    Promise<Result<{ interval: number; people: PersonSchedule[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(450);
      return { ok: true, interval, people: demoSchedule([DEMO_ME.address, ...addresses], start, end, interval) };
    }
    const res = await request<{ interval?: number; people?: any[] }>("POST", "/api/calendar/schedule", { addresses, start, end, interval });
    if (!res.ok) return res;
    return {
      ok: true,
      interval: Number(res.interval) || interval,
      people: (res.people ?? []).map((p: any) => ({
        address: String(p?.address || ""), me: p?.me === true, error: String(p?.error || ""),
        view: Array.isArray(p?.view) ? p.view : [], items: Array.isArray(p?.items) ? p.items : [],
        workingHours: p?.working_hours && Array.isArray(p.working_hours.days)
          ? { days: p.working_hours.days.map(String), start: String(p.working_hours.start || ""), end: String(p.working_hours.end || ""), timeZone: String(p.working_hours.time_zone || "") }
          : null,
      })),
    };
  };
  const calendarCreate = async (r: NewCalendarEvent): Promise<Result<{ eventId: string; joinUrl: string; invited: number }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(800);
      const id = `ev-new-${demoCreated.length + 1}`;
      const pad = (n: number) => String(n).padStart(2, "0");
      const local = (iso: string) => {
        const d = new Date(iso);
        return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, hm: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
      };
      const a = local(r.start), b = local(r.end);
      const joinUrl = r.online ? `https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo_${id}%40thread.v2/0` : "";
      demoCreated.push({
        id, eventId: id, title: r.subject, date: a.date, start: a.hm, end: b.date === a.date ? b.hm : "24:00", allDay: false,
        showAs: "busy", private: r.private, categories: r.categories, online: r.online, chatId: "", threadId: "", joinUrl, organizer: DEMO_ME.name,
        location: r.location, recurring: false, response: "organizer", cancelled: false,
        started: false, ended: false,
        attendees: r.attendees.map((x) => ({ name: x.name || x.address, response: "pending", optional: Boolean(x.optional) })),
        attendeesTotal: r.attendees.length,
      });
      return { ok: true, eventId: id, joinUrl, invited: r.attendees.length };
    }
    const res = await request<{ event_id?: string; join_url?: string; invited?: number }>("POST", "/api/calendar/create", {
      subject: r.subject, start: r.start, end: r.end, online: r.online, location: r.location || null, text: r.text || null,
      private: r.private, categories: r.categories,
      attendees: r.attendees.map((x) => ({ address: x.address, name: x.name || null, optional: Boolean(x.optional) })),
    });
    if (res.ok) return { ok: true, eventId: String(res.event_id || ""), joinUrl: String(res.join_url || ""), invited: Number(res.invited) || 0 };
    // Le moteur n'a pas répondu : l'invitation est peut-être partie.
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie l'agenda avant de recommencer." };
    return res;
  };
  /**
   * Modifier une réunion que j'organise (titre, créneau, lieu, participants), par Outlook web :
   * seuls les champs changés partent, Outlook envoie la mise à jour. Jamais rejouée.
   */
  const calendarUpdate = async (r: CalendarEventUpdate, demoEvent?: CalendarEvent): Promise<Result<{ changed: string[]; notified: number }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      const pad = (n: number) => String(n).padStart(2, "0");
      const local = (iso: string) => {
        const d = new Date(iso);
        return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, hm: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
      };
      const edit: Partial<CalendarEvent> = { ...(demoEdits.get(r.eventId) ?? {}) };
      if (r.subject !== undefined) edit.title = r.subject;
      if (r.location !== undefined) edit.location = r.location;
      if (r.start) Object.assign(edit, { date: local(r.start).date, start: local(r.start).hm });
      if (r.end) edit.end = local(r.end).hm;
      if (demoEvent && (r.addAttendees.length || r.removeAttendees.length)) {
        const drop = new Set(r.removeAttendees.map((n) => n.toLowerCase()));
        const kept = (edit.attendees ?? demoEvent.attendees).filter((a) => !drop.has(a.name.toLowerCase()));
        edit.attendees = [...kept, ...r.addAttendees.map((x) => ({ name: x.name || x.address, response: "pending", optional: Boolean(x.optional) }))];
        edit.attendeesTotal = edit.attendees.length;
      }
      demoEdits.set(r.eventId, edit);
      const created = demoCreated.findIndex((e) => e.eventId === r.eventId);
      if (created >= 0) demoCreated[created] = { ...demoCreated[created], ...edit };
      const changed = [r.subject !== undefined && "subject", r.start && "start", r.end && "end", r.location !== undefined && "location",
        (r.addAttendees.length || r.removeAttendees.length) && "attendees"].filter(Boolean) as string[];
      return { ok: true, changed, notified: (edit.attendees ?? demoEvent?.attendees ?? []).filter((a) => a.response !== "organizer").length };
    }
    const res = await request<{ changed?: string[]; notified?: number }>("POST", "/api/calendar/update", {
      event_id: r.eventId, subject: r.subject ?? null, start: r.start ?? null, end: r.end ?? null, location: r.location ?? null,
      add_attendees: r.addAttendees.map((x) => ({ address: x.address, name: x.name || null, optional: Boolean(x.optional) })),
      remove_attendees: r.removeAttendees, label: r.label || null,
    });
    if (res.ok) return { ok: true, changed: Array.isArray(res.changed) ? res.changed.map(String) : [], notified: Number(res.notified) || 0 };
    // Le moteur n'a pas répondu : la mise à jour est peut-être partie.
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie l'agenda avant de recommencer." };
    return res;
  };
  /**
   * Annuler une réunion que j'organise : les participants reçoivent l'annulation (avec un mot) ;
   * sans participant, l'événement est supprimé. Jamais rejouée.
   */
  const calendarCancel = async (r: { eventId: string; text?: string; label?: string; scope?: CalendarDeleteScope }, demoEvent?: CalendarEvent):
    Promise<Result<{ notified: number; deleted: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      demoRemove(r.eventId, r.scope ?? "this", demoEvent);
      const notified = (demoEdits.get(r.eventId)?.attendees ?? demoEvent?.attendees ?? []).filter((a) => a.response !== "organizer").length;
      return { ok: true, notified, deleted: notified === 0 };
    }
    const res = await request<{ notified?: number; deleted?: boolean }>("POST", "/api/calendar/cancel", {
      event_id: r.eventId, text: r.text || null, label: r.label || null, scope: r.scope ?? "this",
    });
    if (res.ok) return { ok: true, notified: Number(res.notified) || 0, deleted: res.deleted === true };
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie l'agenda avant de recommencer." };
    return res;
  };
  /** La boîte de réception Outlook (au plus 50 mails), lue sur Graph dans la page Teams : lecture seule. */
  const mailInbox = async (folder: MailFolder = "inbox"): Promise<Result<{ messages: MailMessage[]; me: MailPerson; canSend: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(300, { messages: demoMailFolder(folder), me: DEMO_ME, canSend: true });
    }
    const path = folder === "inbox" ? "/api/mail" : `/api/mail?folder=${encodeURIComponent(folder)}`;
    const res = await request<{ messages: any[]; me?: any; can_send?: boolean }>("GET", path);
    return res.ok ? { ok: true, messages: res.messages.map(mapMail), me: mailPerson(res.me), canSend: res.can_send === true } : res;
  };
  /**
   * Vider Indésirables (tout part dans la Corbeille) ou la Corbeille (effacé comme dans Outlook),
   * au plus `count` mails : le nombre montré dans la confirmation. Jamais rejoué : une réponse
   * perdue est « incertaine », le dossier est peut-être déjà vidé en partie.
   */
  const mailEmpty = async (folder: "junkemail" | "deleteditems", count: number): Promise<Result<{ done: number; failed: number; remaining: number | null }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(900);
      const done = Math.min(count, demoMailFolder(folder).length);
      demoEmptied.add(folder);
      return { ok: true, done, failed: 0, remaining: 0 };
    }
    const res = await request<{ done?: number; failed?: number; remaining?: number | null }>("POST", "/api/mail/empty", { folder, count });
    if (res.ok) {
      const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
      return { ok: true, done: n(res.done), failed: n(res.failed), remaining: Number.isInteger(res.remaining) ? (res.remaining as number) : null };
    }
    if (res.status === undefined && !res.code)
      return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : regarde le dossier avant de recommencer, il est peut-être déjà vidé en partie." };
    return res;
  };
  /** Les mails de toute la boîte (tous dossiers, 50 au plus) trouvés par Outlook : lecture seule. */
  const mailSearch = async (query: string): Promise<Result<{ messages: MailMessage[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const all = [...new Map(MAIL_FOLDERS.flatMap(demoMailFolder).map((m) => [m.id, m])).values()];
      return demo(700, { messages: all.filter((m) => mailMatches(m, query)) });
    }
    const res = await request<{ messages: any[] }>("POST", "/api/mail/search", { query });
    return res.ok ? { ok: true, messages: res.messages.map(mapMail) } : res;
  };
  /** Les pièces jointes (noms, types, tailles) de quelques mails de la liste, pour les pastilles. */
  const mailListFiles = async (ids: string[]): Promise<Result<{ files: Record<string, MailAttachment[]> }>> => {
    const wanted = [...new Set(ids)].slice(0, 30);
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const all = MAIL_FOLDERS.flatMap(demoMailFolder);
      return demo(250, { files: Object.fromEntries(wanted.filter((id) => all.some((m) => m.id === id && m.attachments)).map((id) => [id, demoDrafts.get(id)?.files ?? DEMO_MAIL_FILES])) });
    }
    if (!wanted.length) return { ok: true, files: {} };
    const res = await request<{ files?: Record<string, unknown> }>("POST", "/api/mail/files", { ids: wanted });
    if (!res.ok) return res;
    const files: Record<string, MailAttachment[]> = {};
    for (const id of wanted) {
      const v = res.files?.[id];
      if (Array.isArray(v)) files[id] = v.map(mapMailAttachment).filter((a: MailAttachment) => a.id);
    }
    return { ok: true, files };
  };
  /** Non lus et total de chaque dossier (Réception, sous-dossiers, Brouillons, Envoyés, …), lus dans Outlook. */
  const mailFolders = async (): Promise<Result<{ folders: MailFolderCounts; children: MailSubFolder[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(200, { folders: demoMailCounts(), children: demoMailChildren() });
    }
    const res = await request<{ folders?: Record<string, unknown>; children?: unknown[] }>("GET", "/api/mail/folders");
    if (!res.ok) return res;
    const folders: MailFolderCounts = {};
    for (const f of MAIL_FOLDERS) {
      const v = res.folders?.[f] as { unread?: unknown; total?: unknown } | undefined;
      if (v && Number.isInteger(v.unread) && Number.isInteger(v.total)) folders[f] = { unread: v.unread as number, total: v.total as number };
    }
    const children: MailSubFolder[] = [];
    if (Array.isArray(res.children)) {
      for (const raw of res.children) {
        const c = raw as { id?: unknown; name?: unknown; unread?: unknown; total?: unknown } | null;
        if (c && isMailSubFolder(c.id) && typeof c.name === "string" && c.name.trim() && Number.isInteger(c.unread) && Number.isInteger(c.total)) {
          const item: MailSubFolder = { id: c.id, name: c.name.trim(), unread: c.unread as number, total: c.total as number };
          children.push(item);
          folders[item.id] = { unread: item.unread, total: item.total };
        }
      }
    }
    return { ok: true, folders, children };
  };
  /** La boîte est-elle lisible maintenant (jeton Graph posé par Teams) ? Sans appel à Graph, sans journal. */
  const mailReady = async (): Promise<Result<{ ready: boolean; canSend: boolean; available: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, ready: true, canSend: true, available: true };
    }
    const res = await request<{ ready: boolean; can_send: boolean; available: boolean }>("GET", "/api/mail/ready");
    return res.ok ? { ok: true, ready: res.ready === true, canSend: res.can_send === true, available: res.available !== false } : res;
  };
  /**
   * Une réponse au dernier mail reçu du fil, rédigée par le cerveau : rien n'est écrit dans Outlook.
   * `messageId` : le mail auquel le moteur a répondu, cible du brouillon ou de l'envoi qui suit.
   */
  const mailPropose = async (conversationId: string, replyAll: boolean, expectedMessageId: string): Promise<Result<{ text: string; messageId: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const last = demoMailThread(conversationId).find((mail) => mail.id === expectedMessageId);
      if (!last) return { ok: false, error: "Le fil a changé.", code: "mail_changed" };
      const text = `Bonjour ${last.from.name.split(" ")[0]},\n\nMerci pour ton message, je regarde et je reviens vers toi dans la journée.\n\nDamien`;
      return demoReflect({ action: "mail", threadId: conversationId, conversation: last.subject,
        before: ["Lecture du fil", "Contexte rassemblé : fil, dépôts et échanges précédents"],
        thinking: "Je prépare une réponse à partir du dernier mail et des échanges précédents.",
        after: "Réponse proposée", result: text }, { text, messageId: last.id });
    }
    const res = await request<{ text: string; message_id: string }>("POST", "/api/mail/propose", {
      conversation_id: conversationId, reply_all: replyAll, expected_message_id: expectedMessageId,
    });
    return res.ok ? { ok: true, text: res.text, messageId: String(res.message_id || "") } : res;
  };
  const mailDiscussionSuggestions = useCallback(async (
    conversationId: string,
    messageId: string,
  ): Promise<Result<{ questions: string[] }>> => {
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    return request("POST", "/api/mail/discuss/suggestions", {
      conversation_id: conversationId, message_id: messageId,
    });
  }, []);
  const discussMail = async (
    conversationId: string,
    messageId: string,
    question: string,
    history: { question: string; answer: string }[],
    requestId: string,
    files: PendingFile[] = [],
  ): Promise<Result<{
    answer: string;
    attachment_note?: string;
    run?: ReflectionRun;
    calendar_action?: MailCalendarAction;
    issue_form?: { url: string; prefilled: boolean };
  }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(700, { answer: "En démo, la recherche dans Outlook et les dépôts GitHub n’est pas disponible." });
    }
    return request("POST", "/api/mail/discuss", {
      conversation_id: conversationId, message_id: messageId, question, history, request_id: requestId,
      ...(files.length ? { attachments: wireFiles(files) } : {}),
    });
  };
  const confirmCalendarAction = async (proposalId: string): Promise<Result<{}>> => {
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    const result = await request("POST", "/api/mail/discuss/calendar/confirm", { proposal_id: proposalId });
    if (result.ok) setAgentCalendarRevision((revision) => revision + 1);
    return result;
  };
  const discussAgent = async (
    question: string,
    history: { question: string; answer: string }[],
    requestId: string,
    screen?: AgentScreen,
    files: PendingFile[] = [],
  ): ReturnType<typeof discussMail> => {
    if (files.length && !connectedRef.current && demoRef.current) {
      return { ok: false, error: "L’analyse des fichiers nécessite une connexion au moteur Trame." };
    }
    if (screen?.mail) return discussMail(screen.mail.conversationId, screen.mail.id, question, history, requestId, files);
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(700, { answer: "Le moteur et le calendrier Outlook seront accessibles une fois Trame connecté." });
    }
    return request("POST", "/api/agent/discuss", {
      question, history, request_id: requestId,
      ...(files.length ? { attachments: wireFiles(files) } : {}),
      screen: screen && { section: screen.section, label: screen.label.slice(0, 400),
        text: screen.text, meeting_id: screen.meetingId },
    });
  };
  /** Un geste sur un mail dans Outlook (lu / non lu, archive, brouillon de réponse, envoi), vérifié puis prouvé. */
  const mailGesture = async (g: MailGesture): Promise<Result<{ previewId?: string; bodyHtml?: string; images?: Record<string, string>; webLink?: string; to?: MailPerson[]; cc?: MailPerson[]; sent?: boolean; files?: string[]; flagged?: boolean; response?: string; responseRequested?: boolean; reaction?: MailReactionKey; removed?: boolean; reactionCounts?: ReactionCount[]; movedTo?: string; movedFrom?: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      if (["draft", "preview", "cancel_preview", "send"].includes(g.action)) return { ok: false, error: "Démo : le brouillon et l'envoi se font quand Trame est relié à Teams." };
      if (g.action === "respond") {
        demoInviteResponse = g.response === "accept" ? "accepted" : g.response === "tentative" ? "tentative" : "declined";
        return { ok: true, response: demoInviteResponse };
      }
      if (g.action === "archive" || g.action === "delete") return { ok: true, movedTo: `${g.messageId}-parti`, movedFrom: "demo-folder" };
      if (g.action === "restore") return { ok: true, movedTo: g.messageId.replace(/-parti$/, "") };
      return { ok: true };
    }
    const res = await request<{ draft_id?: string; body_html?: string; images?: Record<string, string>; web_link?: string; to?: any[]; cc?: any[]; sent?: boolean; files?: string[]; flagged?: boolean; response?: string; response_requested?: boolean; reaction?: MailReactionKey; removed?: boolean; reaction_counts?: any[]; moved_to?: string; moved_from?: string }>("POST", "/api/mail/gesture", {
      action: g.action, message_id: g.messageId, conversation_id: g.conversationId, text: g.text ?? null,
      reply_all: Boolean(g.replyAll), read: g.read ?? true, subject: g.subject ?? null,
      ...(g.previewId ? { preview_id: g.previewId } : {}),
      ...(g.expect ? { expect: g.expect } : {}),
      ...(g.files?.length ? { attachments: g.files.map((f) => ({ name: f.name, type: f.type || null, data: f.data })) } : {}),
      ...(g.forwardTo ? { forward_to: g.forwardTo } : {}),
      ...(g.folderId ? { folder_id: g.folderId } : {}),
      ...(g.action === "flag" ? { flagged: g.flagged !== false } : {}),
      ...(g.action === "respond" ? { response: g.response, send_response: g.sendResponse !== false } : {}),
      ...(g.action === "react" ? { reaction: g.reaction, remove: Boolean(g.remove) } : {}),
    });
    return res.ok
      ? { ok: true, previewId: res.draft_id, bodyHtml: res.body_html, images: res.images, webLink: res.web_link || undefined, to: (res.to || []).map(mailPerson), cc: (res.cc || []).map(mailPerson), sent: res.sent,
          files: Array.isArray(res.files) ? res.files.map(String) : [], flagged: res.flagged === true, response: typeof res.response === "string" ? res.response : undefined,
          responseRequested: res.response_requested,
          movedTo: res.moved_to || undefined, movedFrom: res.moved_from || undefined,
          reaction: res.reaction,
          removed: res.removed,
          reactionCounts: Array.isArray(res.reaction_counts)
            ? res.reaction_counts
                .filter((r: any) => r && typeof r === "object" && typeof r.key === "string" && typeof r.count === "number" && r.count > 0)
                .map((r: any): ReactionCount => ({
                  key: String(r.key),
                  emoji: String(r.emoji || ""),
                  count: Math.floor(r.count),
                  mine: r.mine === true,
                  people: Array.isArray(r.people) ? r.people.map(String) : [],
                }))
            : undefined }
      : lostAnswer(g.action, res);
  };
  /** Un brouillon Outlook prêt à être modifié (texte, destinataires, objet, pièces jointes) : lecture seule. */
  const mailDraftOpen = async (messageId: string, conversationId: string): Promise<Result<{ draft: MailDraft }>> => {
    if (!connectedRef.current) {
      const m = demoRef.current ? demoMailFolder("drafts").find((x) => x.id === messageId) : undefined;
      if (!m) return { ok: false, error: OFFLINE };
      return demo(300, { draft: demoDrafts.get(messageId) ?? { id: m.id, conversationId, revision: "1", to: m.to.filter((p) => p.address), cc: m.cc, bcc: [],
        subject: m.subject, text: m.preview, bodyHtml: "", files: [], formattingLost: false, signature: true, quote: false, webLink: "" } });
    }
    const res = await request<Record<string, unknown>>("GET", `/api/mail/draft?${new URLSearchParams({ message_id: messageId, conversation_id: conversationId })}`);
    return res.ok ? { ok: true, draft: mapMailDraft(res) } : res;
  };
  /** Envoie le brouillon confirmé, dans la version lue (`revision`) : jamais rejoué. */
  const mailDraftSend = async (draft: MailDraft): Promise<Result<{ sent: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE, code: "error" };
      return { ok: false, error: "Démo : l'envoi se fait quand Trame est relié à Teams.", code: "error" };
    }
    return lostAnswer("send", await request<{ sent: boolean }>("POST", "/api/mail/draft/send", {
      message_id: draft.id, conversation_id: draft.conversationId, revision: draft.revision,
    }));
  };
  /** Enregistre un brouillon dans Outlook et le rend relu : seuls les champs donnés changent, rien n'est envoyé. */
  const mailDraftSave = async (draft: MailDraft, changes: DraftChanges, files: PendingFile[], removed: string[]): Promise<Result<{ draft: MailDraft }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const people = (list: string[] | undefined, before: MailPerson[]) => list?.map((address) => before.find((p) => p.address === address) ?? { name: "", address }) ?? before;
      const next: MailDraft = { ...draft, revision: `${draft.revision}+`, subject: changes.subject ?? draft.subject, text: changes.text ?? draft.text,
        to: people(changes.to, draft.to), cc: people(changes.cc, draft.cc), bcc: people(changes.bcc, draft.bcc),
        files: [...(draft.files ?? []).filter((f) => !removed.includes(f.id)), ...files.map((f): MailAttachment => ({ id: f.id, name: f.name, type: f.type, size: f.size, kind: "file" }))] };
      demoDrafts.set(draft.id, next);
      return demo(700, { draft: next });
    }
    const res = await request<Record<string, unknown>>("POST", "/api/mail/draft", {
      message_id: draft.id, conversation_id: draft.conversationId, revision: draft.revision, ...changes,
      attachments: files.map((f) => ({ name: f.name, type: f.type || null, data: f.data })), remove_attachments: removed,
    });
    return res.ok ? { ok: true, draft: mapMailDraft(res) } : res;
  };
  /**
   * Les mails d'une conversation Outlook pour le volet de lecture. `truncated` :
   * le fil dépasse ce que la page lit (200 mails), il en manque donc. `calm` : lecture d'avance,
   * que personne n'attend ; elle passe par les files de fond et cède si Outlook limite.
   */
  const mailThread = async (conversationId: string, calm = false): Promise<Result<{ messages: MailMessage[]; truncated: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(200, { messages: demoMailThread(conversationId), truncated: false });
    }
    const res = await request<{ messages: any[]; truncated?: boolean }>("GET", `/api/mail/thread?id=${encodeURIComponent(conversationId)}&rich=true${calm ? "&calm=true" : ""}`);
    return res.ok ? { ok: true, messages: res.messages.map(mapMail), truncated: res.truncated === true } : res;
  };
  /** Les photos de profil des adresses des mails (data URL ; null : pas de photo), lues par Outlook web. */
  const mailPhotos = async (addresses: string[]): Promise<Result<{ photos: Record<string, string | null> }>> => {
    if (!connectedRef.current) return demo(0, { photos: {} });
    const res = await request<{ photos?: Record<string, unknown> }>("POST", "/api/mail/photos", { addresses: addresses.slice(0, 40) });
    if (!res.ok) return res;
    const photos: Record<string, string | null> = {};
    for (const [a, v] of Object.entries(res.photos ?? {}))
      if (v === null || (typeof v === "string" && /^data:image\/(png|jpeg);base64,/.test(v))) photos[a.toLowerCase()] = v as string | null;
    return { ok: true, photos };
  };
  /** Le contenu d'une pièce jointe d'un mail (base64, 10 Mo au plus), pour l'afficher ou l'enregistrer. */
  const mailAttachment = async (
    messageId: string,
    conversationId: string,
    attachmentId: string
  ): Promise<Result<{ name: string; type: string; size: number; data: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const file = demoMailAttachment(attachmentId);
      return file ? demo(400, file) : { ok: false, error: "Démo : cette pièce jointe s'ouvre dans Outlook." };
    }
    const q = new URLSearchParams({ message_id: messageId, conversation_id: conversationId, attachment_id: attachmentId });
    const res = await request<{ name: string; type: string; size: number; data: string }>("GET", `/api/mail/attachment?${q}`);
    return res.ok ? { ok: true, name: String(res.name || "piece-jointe"), type: String(res.type || ""), size: Number(res.size) || 0, data: String(res.data || "") } : res;
  };
  /** Le mail entier tel qu'Outlook le garde (MIME en base64, 25 Mo au plus), pour l'enregistrer en .eml. */
  const mailMime = async (messageId: string, conversationId: string): Promise<Result<{ subject: string; size: number; data: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const mime = [
        "From: Démo <demo@exemple.fr>", "Subject: =?utf-8?B?" + utf8Base64("Mail de démonstration") + "?=", "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", utf8Base64("Mail de démonstration de Trame."), "",
      ].join("\r\n");
      return demo(400, { subject: "Mail de démonstration", size: mime.length, data: utf8Base64(mime) });
    }
    const q = new URLSearchParams({ message_id: messageId, conversation_id: conversationId });
    const res = await request<{ subject: string; size: number; data: string }>("GET", `/api/mail/mime?${q}`);
    return res.ok ? { ok: true, subject: String(res.subject || ""), size: Number(res.size) || 0, data: String(res.data || "") } : res;
  };
  /** La liste de la dernière lecture, gardée sur le poste (survit aux mises à jour) : Teams n'est pas relu. */
  const knownMeetings = async (): Promise<Result<{ meetings: Meeting[]; directory: string; readAt: Date | null }>> => {
    if (!connectedRef.current) return demo(0, { meetings: [], directory: DEMO_TRANSCRIPTS_DIR, readAt: null });
    const res = await request<{ meetings: any[]; directory: string; read_at: string | null }>("GET", "/api/meetings/known");
    return res.ok
      ? { ok: true, meetings: res.meetings.map(mapMeeting), directory: res.directory, readAt: res.read_at ? new Date(res.read_at) : null }
      : res;
  };
  /** Téléchargement direct d'un fichier reçu (vidéo lue dans Trame, fichier enregistré),
   *  résolu dans la page Teams depuis son lien de partage SharePoint / OneDrive. */
  const fileLink = async ({ url, share }: Pick<ReceivedFile, "url" | "share">, threadId?: string): Promise<Result<{ link: FileLink }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(600);
      if (url === DEMO_CAPTURE) return { ok: true, link: { name: "capture.png", size: 0, mime: "image/svg+xml", url: DEMO_CAPTURE_IMAGE } };
      return { ok: false, error: "Démo : le fichier est disponible quand Trame est relié à Teams." };
    }
    return request("POST", "/api/files/link", { url, share: share || "", thread_id: threadId ?? null });
  };
  /** Relit la transcription d'une réunion dans Teams et l'enregistre en .vtt sur le poste. */
  const saveTranscript = async (m: Meeting, directory?: string): Promise<Result<SavedTranscript>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(2200);
      if (!m.transcript) return { ok: false, error: "Pas de transcription pour cette réunion.", status: 404 };
      if (m.title === DEMO_DENIED) return { ok: false, error: "Accès refusé : Teams ne te montre pas cette transcription.", status: 403 };
      const dir = directory || DEMO_TRANSCRIPTS_DIR;
      const name = demoFileName(m);
      return { ok: true, path: `${dir}\\${name}`, name, directory: dir, cues: 4, speakers: ["Lucas Bernard", "Sofia Marino"], complete: true, organizer: "Sofia Marino" };
    }
    const res = await request<any>("POST", "/api/meetings/transcript", { thread_id: m.threadId, mid: m.mid, directory: directory || null });
    if (!res.ok) return res;
    return { ok: true, path: res.path, name: res.name, directory: res.directory, cues: res.cues, speakers: res.speakers || [],
      complete: Boolean(res.complete), organizer: res.organizer || "" };
  };
  /** Ouvre le dossier des transcriptions dans l'Explorateur (créé s'il manque). */
  const openTranscriptsFolder = async (directory?: string): Promise<Result<{ directory: string }>> => {
    if (!connectedRef.current) return demo(300, { directory: directory || DEMO_TRANSCRIPTS_DIR });
    return request("POST", "/api/meetings/open-folder", { directory: directory || null });
  };
  /** Le dossier des transcriptions, sans lire Teams ni rien ouvrir. */
  const getTranscriptsFolder = async (): Promise<Result<{ directory: string }>> => {
    if (!connectedRef.current) return demo(0, { directory: DEMO_TRANSCRIPTS_DIR });
    return request("GET", "/api/meetings/folder");
  };
  /** Change le dossier des transcriptions (retenu pour les suivantes), sans rien ouvrir. */
  const setTranscriptsFolder = async (directory: string): Promise<Result<{ directory: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return /^[A-Za-z]:[\\/]/.test(directory.trim())
        ? demo(300, { directory: directory.trim() })
        : { ok: false, error: "Indique un chemin complet (par exemple C:\\Users\\toi\\Documents\\Transcriptions).", status: 422 };
    }
    return request("POST", "/api/meetings/folder", { directory });
  };
  /** Ouvre un .vtt enregistré, ou le montre sélectionné dans l'Explorateur (reveal). */
  const openTranscript = async (path: string, reveal = false): Promise<Result<{ path: string }>> => {
    if (!connectedRef.current) return demo(200, { path });
    return request("POST", "/api/meetings/file", { path, reveal });
  };
  /** Compte-rendu de réunion : un skill appliqué au .vtt (récupéré d'abord s'il manque), en plusieurs tours. */
  const demoReports = useRef(new Map<string, ReportSession>());
  const demoReportJobs = useRef<Record<string, MeetingReportTarget["job"]>>({});
  const demoReportTurn = async (s: ReportSession) => {
    const prompt = demoPrompt(s);
    s.pendingPrompt = prompt;
    const first = !s.turns.some((t) => t.role === "assistant");
    let runId = "";
    const outcome = await playDemoReflection(
      {
        action: "report",
        threadId: null,
        conversation: s.title,
        before: first
          ? [`Transcription : ${s.vttPath.split("\\").pop()}, ${s.cues} prise(s) de parole, ${s.vttChars} caractères (texte complet envoyé)`]
          : ["Réponse de l'utilisateur transmise, l'échange continue"],
        loaded: first ? s.skill : undefined,
        thinking: first
          ? "Je lis la transcription : deux participants, les tests OBX sont verts, la PR #214 sera fusionnée et la démo interop reste jeudi à 10 h. Le skill demande un compte-rendu structuré, puis de proposer des issues : je pose la question au lieu de les créer, Trame ne crée rien lui-même."
          : "L'utilisateur a répondu. Je reprends le compte-rendu et j'ajoute seulement ce qu'il a demandé, sous forme de texte à copier.",
        after: "Réponse reçue",
        result: "",
      },
      (run) => {
        runId = run.id;
        s.runId = run.id;
        upsertReflection(run);
      },
      (id) => demoStopped.current.has(id)
    );
    if (outcome === "cancelled" || s.status === "cancelled") {
      s.pendingPrompt = "";
      s.status = "cancelled";
      s.rev++;
      return;
    }
    s.pendingPrompt = "";
    const turn = demoTurn(s, prompt, runId);
    s.turns = [...s.turns, turn];
    if (turn.report) s.report = turn.report;
    if (turn.issues) s.issues = turn.issues;
    if (turn.rules) s.rules = turn.rules;
    s.status = turn.question ? "waiting" : "done";
    s.rev++;
  };
  const reportCall = async (method: string, path: string, body?: unknown): Promise<Result<{ report: ReportSession }>> =>
    request<{ report: ReportSession }>(method, path, body);
  const startReport = async (m: Meeting, path?: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const s = { ...demoSession(m, DEMO_TRANSCRIPTS_DIR), customFormat: Boolean(localSettings.reports.format) };
      demoReports.current.set(s.id, s);
      void demoReportTurn(s);
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", "/api/reports", { thread_id: m.threadId, mid: m.mid, title: m.title, date: m.date, path: path || null });
  };
  const meetingReportBody = (m: Meeting, path?: string) => ({
    meeting_id: m.meetingId, title: m.title.slice(0, 300), date: m.date, path: path || null,
  });
  const meetingReportTargets = useCallback(async (meetings: ReturnType<typeof meetingReportBody>[]): Promise<Result<{
    targets: Record<string, MeetingReportTarget>; blocked: string;
  }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const { blocked } = demoPublishPlan("", "", "", null);
      return { ok: true, blocked, targets: Object.fromEntries(meetings.map((m) => [
        m.meeting_id, { repo: localSettings.github.write.defaultRepo || DEMO_WRITE_REPO, job: demoReportJobs.current[m.meeting_id] ?? null },
      ])) };
    }
    return request("POST", "/api/reports/targets", { meetings });
  }, []);
  const launchMeetingReport = async (m: Meeting, repo: string, path?: string): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const s = { ...demoSession(m, DEMO_TRANSCRIPTS_DIR), customFormat: Boolean(localSettings.reports.format) };
      demoReports.current.set(s.id, s);
      const job = { title: m.title, date: m.date, status: "running", message: "Génération en cours", repo,
        at: new Date().toISOString(), reportId: s.id };
      demoReportJobs.current[m.meetingId] = job;
      void (async () => {
        await demoReportTurn(s);
        const plan = demoPublishPlan(s.id, m.meetingId, m.title, m.date);
        s.status = "done";
        s.turns = s.turns.map((turn) => ({ ...turn, question: "", options: [] }));
        s.published = { repo, url: `https://github.com/${repo}/pull/216`, number: 216,
          path: plan.path, branch: plan.branch, draft: false };
        demoPublishedReports[s.id] = s.published;
        demoReportJobs.current[m.meetingId] = { ...job, status: "published", message: `PR prête pour revue sur ${repo}`,
          url: s.published.url };
      })();
      return { ok: true };
    }
    return request("POST", "/api/reports/launch", { ...meetingReportBody(m, path), repo });
  };
  const getReport = async (id: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      return s ? { ok: true, report: { ...s, turns: [...s.turns] } } : { ok: false, error: OFFLINE };
    }
    return reportCall("GET", `/api/reports/${encodeURIComponent(id)}`);
  };
  const answerReport = async (id: string, text: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      s.turns = [...s.turns, { role: "user", text, at: new Date().toTimeString().slice(0, 8), question: "", options: [], report: "", prompt: "", runId: "" }];
      s.status = "running";
      s.rev++;
      void demoReportTurn(s);
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/answer`, { text });
  };
  const cancelReport = async (id: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      if (s.runId) demoStopped.current.add(s.runId);
      s.status = "cancelled";
      s.rev++;
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/cancel`);
  };
  const saveReport = async (id: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      await wait(300);
      s.savedPath = s.vttPath.replace(/\.vtt$/, ".md");
      s.rev++;
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/save`);
  };
  /** Ouvre l'étape « issues » ou « règles métier » du skill : Trame lit le dépôt, le cerveau propose. N'écrit rien. */
  const reportFollowups = async (id: string, kind: "issues" | "rules", repo: string): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      await wait(500);
      s.phase = kind;
      s.followupRepo = repo;
      s.turns = [...s.turns, { role: "trame", text: `Étape suivante demandée par l'utilisateur : ${kind === "issues" ? "les issues de suivi" : "les règles métier (docs/domain/, en brouillon)"}, dépôt ${repo}.`, at: new Date().toTimeString().slice(0, 8), question: "", options: [], report: "", prompt: "", runId: "" }];
      s.status = "running";
      s.rev++;
      void demoReportTurn(s);
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/followups`, { kind, repo });
  };
  /** Crée les issues cochées (une issue ouverte semblable arrête la création, sauf si elle est dans `force`). */
  const createReportIssues = async (id: string, repo: string, keys: string[], force: string[] = []): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      await wait(900);
      s.issues = demoCreateIssues(s.issues, repo, keys, force);
      s.turns = [...s.turns, demoOutcome(s.issues.filter((i) => keys.includes(i.key)), repo)];
      s.rev++;
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/issues`, { repo, keys, force });
  };
  /** Écrit les règles cochées, en brouillon, dans la PR du compte-rendu (publié d'abord s'il ne l'est pas). */
  const writeReportRules = async (id: string, repo: string, keys: string[]): Promise<Result<{ report: ReportSession }>> => {
    if (!connectedRef.current) {
      const s = demoReports.current.get(id);
      if (!s) return { ok: false, error: OFFLINE };
      await wait(1200);
      if (!s.published) {
        const plan = demoPublishPlan(s.id, s.meetingId, s.title, /20\d\d-\d\d-\d\d/.exec(s.vttPath)?.[0] ?? null);
        s.published = { url: `https://github.com/${repo}/pull/231`, number: 231, draft: false, repo, path: plan.path, branch: plan.branch };
        demoPublishedReports[s.id] = s.published;
      }
      const branch = s.published.branch;
      s.rules = s.rules.map((r) => keys.includes(r.key) ? { ...r, status: "written", url: `https://github.com/${repo}/blob/${branch}/${r.file}` } : r);
      s.turns = [...s.turns, { role: "trame", text: `Règles écrites en brouillon dans la pull request #${s.published.number} : ${s.rules.filter((r) => keys.includes(r.key)).map((r) => `${r.ruleId} (${r.file})`).join(", ")}.`, at: new Date().toTimeString().slice(0, 8), question: "", options: [], report: "", prompt: "", runId: "" }];
      s.rev++;
      return { ok: true, report: { ...s } };
    }
    return reportCall("POST", `/api/reports/${encodeURIComponent(id)}/rules`, { repo, keys });
  };
  const openReportFolder = async (id: string): Promise<Result<{ directory: string }>> => {
    if (!connectedRef.current) return demo(300, { directory: DEMO_TRANSCRIPTS_DIR });
    return request("POST", `/api/reports/${encodeURIComponent(id)}/open-folder`);
  };
  /** Recherche dans Teams, pour ce que Trame n'a pas lu. deep=false : les conversations
   *  récentes, lues sur le service de chat sans rien ouvrir (scope « recent », ou « teams » si
   *  le service manque) ; deep=true : la recherche de Teams, tout l'historique, par la page. */
  const searchTeams = async (q: string, deep = false): Promise<Result<{ results: MessageHit[]; scope: "recent" | "teams" }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(deep ? 1800 : 600);
      return { ok: true, results: demoTeamsSearch(q, stateRef.current.watchlist), scope: deep ? "teams" : "recent" };
    }
    const res = await request<{ results: any[]; scope?: string }>("POST", "/api/search/teams", { q, deep });
    if (!res.ok) return res;
    return { ok: true, results: res.results.map(mapHit), scope: res.scope === "recent" ? "recent" : "teams" };
  };
  /** Envoi à la main, avec les fichiers choisis par l'utilisateur (jamais en mode Auto). */
  /** `queued` : Teams n'était pas prêt, le message attend dans la file d'envoi et partira seul. */
  /** `force` : renvoyer quand même ce qui semble déjà parti (réponse « maybe_sent »). */
  /** `draftId` : proposition à retirer après l'envoi si elle existe encore. */
  const sendInThread = async (threadId: string, text: string, replyTo?: MessageRef | null, mentions: string[] = [], files: PendingFile[] = [], force = false, draftId?: string | null): Promise<Result<{ queued: QueuedSend | null; messageId?: string }>> => {
    if (!connectedRef.current) return demo(files.length ? 1500 : draftId ? 700 : 800, { queued: null });
    const res = await request<{ queued?: any; message_id?: string }>("POST", `/api/threads/${encodeURIComponent(threadId)}/send`, {
      text,
      reply_to: replyTo ? messageRef(replyTo) : null,
      mentions,
      attachments: wireFiles(files),
      ...(force ? { force: true } : {}),
      ...(draftId ? { draft_id: draftId } : {}),
    });
    return res.ok ? { ok: true, queued: res.queued ? mapQueued(res.queued) : null, messageId: res.message_id } : res;
  };
  /** Retire une réponse partie seule (mode Auto) : Trame la supprime dans Teams. */
  const undoAuto = (id: string): Promise<Result> =>
    connectedRef.current ? request("POST", `/api/undo/${encodeURIComponent(id)}`) : demo(600, {});
  /** Santé de Trame ; en démo, un exemple plausible. */
  const health = async (): Promise<Result<HealthReport>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return demo(300, {
        status: "warn" as const,
        version: "démo",
        uptimeS: 4380,
        items: [
          { key: "teams", label: "Connexion à Teams", status: "ok" as const, detail: "Connecté (démo)." },
          { key: "page", label: "Page Teams", status: "ok" as const, detail: "Repères présents (14 vérifiés, contrôle de 16:05)." },
          { key: "outbox", label: "File d'envoi", status: "warn" as const, detail: "1 message(s) en attente d'envoi." },
          { key: "brain", label: "Cerveau", status: "ok" as const, detail: "Claude · haiku" },
          { key: "pause", label: "Veille", status: "ok" as const, detail: "Active." },
          { key: "disk", label: "Espace disque", status: "ok" as const, detail: "42,0 Go libres sur 931,0 Go (C:\\)" },
        ],
      });
    }
    const res = await request<{ status: HealthReport["status"]; items: HealthReport["items"]; version: string; uptime_s: number }>("GET", "/api/health");
    return res.ok ? { ok: true, status: res.status, items: res.items, version: res.version, uptimeS: res.uptime_s } : res;
  };
  /** File d'envoi : retirer un message, ou le réessayer tout de suite. */
  const cancelQueued = (id: string): Promise<Result> =>
    connectedRef.current ? request("POST", `/api/outbox/${encodeURIComponent(id)}/cancel`) : demo(200, {});
  /** `force` : renvoyer quand même un message « peut-être parti » qui semble déjà dans le fil. */
  const retryQueued = (id: string, force = false): Promise<Result> =>
    connectedRef.current ? request("POST", `/api/outbox/${encodeURIComponent(id)}/retry`, force ? { force: true } : undefined) : demo(200, {});
  /** Relances : envoyer (sur ton clic, par le même chemin qu'un envoi à la main),
   *  reporter ou ignorer. `queued` : Teams n'était pas prêt, la relance attend dans la file d'envoi. */
  const dropFollowUp = (id: string) => setState((s) => ({ ...s, followUps: s.followUps.filter((f) => f.id !== id) }));
  const followUpAction = async (id: string, what: "snooze" | "ignore", body?: unknown): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(250);
      dropFollowUp(id);
      return { ok: true };
    }
    const res = await request("POST", `/api/follow-ups/${encodeURIComponent(id)}/${what}`, body);
    if (res.ok || res.status === 404) dropFollowUp(id);
    return res.ok || res.status === 404 ? { ok: true } : res;
  };
  const sendFollowUp = async (id: string, text: string): Promise<Result<{ queued: QueuedSend | null }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(800);
      dropFollowUp(id);
      return { ok: true, queued: null };
    }
    const res = await request<{ queued?: any }>("POST", `/api/follow-ups/${encodeURIComponent(id)}/send`, { text });
    if (!res.ok) return res;
    dropFollowUp(id);
    return { ok: true, queued: res.queued ? mapQueued(res.queued) : null };
  };
  const snoozeFollowUp = (id: string, hours = 24) => followUpAction(id, "snooze", { hours });
  const ignoreFollowUp = (id: string) => followUpAction(id, "ignore");
  /** Le pilote Teams sait-il joindre un fichier, et dans quelles limites. */
  const attachmentLimits = async (): Promise<Result<{ limits: AttachmentLimits }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, limits: DEFAULT_LIMITS };
    }
    const res = await request<{
      can_attach: boolean;
      unsupported: string | null;
      max_files: number;
      max_file_bytes: number;
      max_total_bytes: number;
    }>("GET", "/api/attachments");
    if (!res.ok) return res;
    return {
      ok: true,
      limits: {
        canAttach: Boolean(res.can_attach),
        unsupported: res.unsupported ?? null,
        maxFiles: res.max_files,
        maxFileBytes: res.max_file_bytes,
        maxTotalBytes: res.max_total_bytes,
      },
    };
  };
  /** Propose une réponse au dernier message reçu, ou à `target` (réponse à un message précis ;
   *  `mine` : un de tes messages, à relancer ou compléter). N'envoie jamais rien. */
  const suggestInThread = async (
    threadId: string,
    target?: MessageRef | null,
    opts: { mine?: boolean } = {}
  ): Promise<Result<{ text: string }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const quoted = target ? `« ${target.text.length > 40 ? target.text.slice(0, 40) + "…" : target.text} »` : "";
      const text = target && opts.mine
        ? `Petite relance sur ${quoted} : tu as pu regarder ? Je peux t'en dire plus si besoin.`
        : target
          ? `Bien vu pour ${quoted} : je m'en occupe et je te dis.`
          : "Oui, je la relis cet après-midi et je te fais un retour avant 17 h.";
      const who = conversationName(threadId) ?? "ton interlocuteur";
      return demoReflect(
        {
          action: "suggest",
          threadId,
          conversation: conversationName(threadId),
          before: ["Lecture du fil (15 derniers messages au plus)", "Contexte rassemblé : fil (3 messages), entourage (1 fiche), GitHub (non utilisé pour une proposition)"],
          thinking: target && opts.mine
            ? `Le message choisi est le tien, pas celui de ${who} : je ne me réponds pas, je propose une relance courte qui rappelle le point et laisse la porte ouverte. Ton direct, tutoiement comme dans le fil.`
            : target
            ? `${who} attend une réponse à un message précis, pas au dernier du fil. Je le cite et je réponds sur ce point seulement. Ton direct, tutoiement comme dans le fil, une phrase et un engagement.`
            : `${who} demande une relecture de la PR #214 avant ce soir. Le fil montre que c'est attendu aujourd'hui : je m'engage sur un créneau précis plutôt qu'un « je regarde ». Ton direct, tutoiement, une phrase.`,
          after: `Réponse reçue et nettoyée (${text.length} caractères)`,
          result: text,
          skill: !target && demoSkillState.skills.some((x) => x.name === "relecture-pr" && x.enabled) ? "relecture-pr" : undefined,
        },
        { text }
      );
    }
    return request<{ text: string }>("POST", `/api/threads/${encodeURIComponent(threadId)}/suggest`, target ? { message: messageRef(target) } : undefined);
  };
  /** Vérifie les faits d'un message prêt à partir (fil, entourage, GitHub). N'envoie jamais rien. */
  const checkInThread = async (threadId: string, text: string, target?: MessageRef | null): Promise<Result<{ check: FactCheck }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const who = stateRef.current.watchlist.find((w) => w.threadId === threadId)?.displayName ?? "Quelqu'un";
      const check = demoCheck(threadId, who, text);
      const bad = check.claims.filter((c) => c.verdict === "contredit").length;
      return demoReflect(
        {
          action: "check",
          threadId,
          conversation: conversationName(threadId),
          before: ["Lecture du fil (30 derniers messages au plus)", "Contexte rassemblé : fil (3 messages), entourage (1 fiche), GitHub (rien à lire)"],
          thinking: `Je relève les numéros, heures et jours cités dans le message, puis je cherche qui les a donnés dans le fil. ${who} a parlé de la PR #214 « avant ce soir » à 10:02 : c'est la source à comparer. Une valeur différente est une contradiction, une heure que personne n'a donnée reste non vérifiable.`,
          after: `Réponse reçue et validée : ${check.claims.length} affirmation(s) exploitable(s)`,
          result: check.claims.length ? `${check.claims.length} affirmation(s) relevée(s), ${bad} contredite(s)` : "Rien à signaler",
        },
        { check }
      );
    }
    const res = await request<{ check: any }>("POST", `/api/threads/${encodeURIComponent(threadId)}/check`, {
      text,
      message: target ? messageRef(target) : null,
    });
    return res.ok ? { ok: true, check: mapCheck(res.check) } : res;
  };
  /** Orthographe, grammaire et typographie du message en cours, par le cerveau choisi. N'envoie rien. */
  const correctText = async (text: string, threadId: string | null = null): Promise<Result<{ text: string; changed: boolean }>> => {
    if (!connectedRef.current) {
      const fixed = demoCorrect(text);
      const changed = fixed !== text.trim();
      return demoReflect(
        {
          action: "correct",
          threadId,
          conversation: conversationName(threadId),
          before: [`Message à corriger : ${text.length} caractères (ni le fil ni l'entourage ne sont lus)`],
          thinking: "Je relis l'orthographe, les accords et la typographie française : espaces insécables, apostrophes, guillemets. Je garde le ton, les mentions, les liens et les emoji tels quels, je ne réécris aucune phrase.",
          after: changed ? "Réponse reçue et validée : liens, mentions et code intacts" : "Réponse reçue : rien à corriger",
          result: fixed,
          skill: demoSkillState.skills.some((x) => x.name === "typographie-francaise" && x.enabled) ? "typographie-francaise" : undefined,
        },
        { text: fixed, changed }
      );
    }
    return request<{ text: string; changed: boolean }>("POST", "/api/correct", { text, thread_id: threadId });
  };
  /** Réaction en un clic sur un message précis, ou retrait de la sienne (`remove`).
   *  Réussie seulement si Teams l'affiche (ou ne l'affiche plus). */
  const reactInThread = async (threadId: string, target: MessageRef, reaction: Reaction, remove = false): Promise<Result> => {
    const connected = connectedRef.current;
    const res = connected
      ? await request("POST", `/api/threads/${encodeURIComponent(threadId)}/react`, { message: messageRef(target), reaction, remove })
      : await demo(500, {});
    if (!res.ok) return res;
    if (!connected && target.id) {
      const key = `${threadId}/${target.id}`;
      const mine = demoReactions.get(key) ?? [];
      if (remove) demoReactions.set(key, mine.filter((r) => r !== reaction));
      else if (!mine.includes(reaction)) demoReactions.set(key, [...mine, reaction]);
    }
    if (!remove) setReactionUsage((usage) => countReaction(usage, reaction));
    return res;
  };
  // --- Actions sur un message par les services de Teams (docs/teams-web-api.md § 22) ---
  // Sans moteur (démo) : rien n'est offert, donc aucun bouton.
  const threadPath = (threadId: string, rest: string) => `/api/threads/${encodeURIComponent(threadId)}/${rest}`;
  /** Ce qui est offert sur les messages de cette conversation (une action indisponible vaut false). */
  const threadMessageActions = async (threadId: string): Promise<MessageActionsOffer> => {
    if (!connectedRef.current) return NO_MESSAGE_ACTIONS;
    const res = await request<{ actions: unknown }>("GET", threadPath(threadId, "message-actions"));
    return res.ok ? offerOf(res.actions) : NO_MESSAGE_ACTIONS;
  };
  /** Enregistre un message dans Teams (« Enregistrés ») ou l'en retire. Réussi seulement prouvé. */
  const saveMessage = async (threadId: string, target: MessageRef, saved: boolean): Promise<Result> =>
    connectedRef.current ? request("POST", threadPath(threadId, "save"), { message: messageRef(target), saved }) : { ok: false, error: OFFLINE };
  /** Épingle un message en haut de la conversation dans Teams, ou le désépingle. */
  const pinMessage = async (threadId: string, target: MessageRef, pinned: boolean): Promise<Result> =>
    connectedRef.current ? request("POST", threadPath(threadId, "pin"), { message: messageRef(target), pinned }) : { ok: false, error: OFFLINE };
  /** Transfère des messages vers une conversation de Trame, avec un mot facultatif. */
  const forwardMessages = async (threadId: string, targets: MessageRef[], toThreadId: string, comment: string): Promise<Result<{ to: string }>> =>
    connectedRef.current
      ? request<{ to: string }>("POST", threadPath(threadId, "forward"), { messages: targets.map(messageRef), to_thread_id: toThreadId, comment })
      : { ok: false, error: OFFLINE };
  /** Traduction d'un message par Teams, en français (lecture seule). */
  const translateMessage = async (threadId: string, target: MessageRef): Promise<Result<{ text: string; language: string; same: boolean }>> => {
    if (!connectedRef.current) return { ok: false, error: OFFLINE };
    const res = await request<{ text: string; language: string; same: boolean }>("POST", threadPath(threadId, "translate"), { message: messageRef(target) });
    return res.ok ? { ok: true, text: String(res.text ?? ""), language: String(res.language ?? "fr"), same: Boolean(res.same) } : res;
  };
  /** Messages programmés de la conversation (lecture seule). */
  const threadScheduled = async (threadId: string): Promise<Result<{ supported: boolean; scheduled: ScheduledMessage[] }>> => {
    if (!connectedRef.current) return { ok: true, supported: false, scheduled: [] };
    const res = await request<{ supported: boolean; scheduled: any[] }>("GET", threadPath(threadId, "scheduled"));
    if (!res.ok) return res;
    const scheduled: ScheduledMessage[] = (res.scheduled ?? [])
      .filter((d) => d && typeof d.id === "string" && d.id && typeof d.at === "string")
      .map((d) => ({ id: d.id, at: d.at, text: String(d.text ?? "") }));
    return { ok: true, supported: Boolean(res.supported), scheduled };
  };
  /** Programme l'envoi d'un texte par Teams. Réussi seulement quand Teams le montre programmé. */
  const scheduleMessage = async (threadId: string, text: string, at: Date): Promise<Result<{ scheduled: { id: string | null; at: string } }>> =>
    connectedRef.current
      ? request<{ scheduled: { id: string | null; at: string } }>("POST", threadPath(threadId, "schedule"), { text, at: at.toISOString() })
      : { ok: false, error: OFFLINE };
  /** Annule un message programmé de cette conversation. */
  const cancelScheduled = async (threadId: string, id: string): Promise<Result> =>
    connectedRef.current ? request("POST", threadPath(threadId, "scheduled/cancel"), { id }) : { ok: false, error: OFFLINE };
  /** Supprime un de tes messages dans Teams. Réussie seulement si Teams le montre supprimé. */
  const deleteInThread = async (threadId: string, target: MessageRef): Promise<Result> => {
    if (!connectedRef.current) {
      if (!target.id) return { ok: false, error: "Message introuvable : rien n'a été supprimé." };
      const res = await demo(700, {});
      if (res.ok) demoDeleted.add(`${threadId}/${target.id}`);
      return res;
    }
    return request("POST", `/api/threads/${encodeURIComponent(threadId)}/delete`, { message: messageRef(target) });
  };
  /** Remplace le texte d'un de tes messages dans Teams. Réussie seulement si Teams montre le nouveau texte. */
  const editInThread = async (threadId: string, target: MessageRef, text: string): Promise<Result> => {
    if (!connectedRef.current) {
      if (!target.id) return { ok: false, error: "Message introuvable : rien n'a été modifié." };
      if (!text.trim()) return { ok: false, error: "Le nouveau texte est vide : pour retirer le message, supprime-le." };
      const res = await demo(700, {});
      if (res.ok) demoEdited.set(`${threadId}/${target.id}`, text.trim());
      return res;
    }
    return request("POST", `/api/threads/${encodeURIComponent(threadId)}/edit`, { message: messageRef(target), text });
  };
  /** Marque la conversation comme lue dans Teams, sans l'ouvrir. */
  /** Coupe (ou rétablit) les notifications de la conversation dans Teams. */
  /** Un champ d'une conversation changé tout de suite dans la liste ; `undo` le remet comme
   *  avant, sauf si un geste plus récent l'a déjà changé. */
  const patchEntity = <K extends "muted" | "unread">(threadId: string, key: K, value: WatchEntity[K]) => {
    const prev = stateRef.current.watchlist.find((w) => w.threadId === threadId)?.[key];
    setState((s) => ({ ...s, watchlist: s.watchlist.map((w) => (w.threadId === threadId ? { ...w, [key]: value } : w)) }));
    return () =>
      setState((s) => ({ ...s, watchlist: s.watchlist.map((w) => (w.threadId === threadId && w[key] === value ? { ...w, [key]: prev } : w)) }));
  };
  /** Sourdine dans Teams : optimiste, remise comme avant si le moteur refuse. */
  const setMuted = async (threadId: string, muted: boolean): Promise<Result> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    const undo = patchEntity(threadId, "muted", muted);
    if (!connectedRef.current) return demo(200, {});
    const res = await request<{ muted: boolean }>("POST", `/api/mute/${encodeURIComponent(threadId)}`, { muted });
    if (!res.ok) undo();
    return res;
  };
  /** Lu : la pastille non lu s'éteint tout de suite, et se rallume si Teams refuse. */
  const markRead = async (threadId: string): Promise<Result> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    if (!connectedRef.current) {
      patchEntity(threadId, "unread", false);
      return demo(200, {});
    }
    const lastId = () => stateRef.current.watchlist.find((w) => w.threadId === threadId)?.lastPreviewMessageId ?? null;
    const read = lastId();
    holdReading(threadId, read, true);
    const res = await request("POST", `/api/threads/${encodeURIComponent(threadId)}/read`);
    // Confirmé : l'état du moteur le dira au prochain envoi ; un message arrivé entre-temps reste non lu.
    if (res.ok && lastId() === read) patchEntity(threadId, "unread", false);
    holdReading(threadId, read, false);
    return res;
  };
  /**
   * Traitée : lue dans Teams, réponse préparée et relance écartées. Tout quitte l'écran au
   * geste ; `undo` ramène la réponse et la relance (pas le non-lu) tant que `settled` n'est pas
   * résolu. Trame fermé avant : rien n'est écarté. Un refus les ramène aussi.
   */
  const markHandled = (threadId: string): { discards: boolean; undo: () => void; settled: Promise<Result> } => {
    const items = handledItems(withoutHandled(stateRef.current, handledRef.current), threadId);
    const ids = [...items.drafts, ...items.followUps];
    const read = markRead(threadId);
    if (!ids.length) return { discards: false, undo: () => {}, settled: read };
    holdHandled(ids, true);
    let undone = false;
    let finish = () => {};
    const delay = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, UNDO_HANDLED_MS);
      finish = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    const undo = () => {
      undone = true;
      holdHandled(ids, false);
      finish();
    };
    const settle = async (): Promise<Result> => {
      const res = await read;
      if (res.ok) {
        await delay;
        if (undone) return { ok: true };
      }
      let failed: Result | null = res.ok ? null : res;
      if (!failed) {
        for (const id of items.drafts) {
          const r = await dismissDraft(id);
          if (!r.ok) failed ??= r;
        }
        for (const id of items.followUps) {
          const r = await ignoreFollowUp(id);
          if (!r.ok) failed ??= r;
        }
      }
      finish();
      holdHandled(ids, false);
      return failed ?? { ok: true };
    };
    return { discards: true, undo, settled: settle() };
  };
  /** Vide la zone de saisie de la conversation dans Teams (texte, pièce jointe en attente). */
  const clearCompose = async (threadId: string): Promise<Result> => {
    if (!connectedRef.current) return demo(400, {});
    return request("POST", `/api/threads/${encodeURIComponent(threadId)}/clear-compose`);
  };
  const showInTeams = async (threadId: string): Promise<Result> => {
    if (!connectedRef.current) return demo(400, {});
    return request("POST", `/api/threads/${encodeURIComponent(threadId)}/show`);
  };

  /** Journal, fin du backend.log et dernières traces OpenTelemetry, en un seul texte ;
   *  avec des filtres, seulement les lignes d'Activité qu'ils gardent. */
  const exportLogs = async (filters?: LogFilters): Promise<Result<{ filename: string; text: string }>> => {
    const filtered = !!filters && isFiltered(filters);
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const logs = filtered ? filterLogs(stateRef.current.logs, filters!) : stateRef.current.logs;
      const lines = logs.map((l) => `${l.at}  ${l.level.padEnd(5)}  ${l.text}`);
      const title = filtered ? "# Trame : activité filtrée (démo)" : "# Trame : journaux (démo)";
      const filename = filtered ? "trame-activite-demo.txt" : "trame-journaux-demo.txt";
      return { ok: true, filename, text: [title, "", "## Journal", ...lines].join("\n") + "\n" };
    }
    return request<{ filename: string; text: string }>("GET", `/api/logs/export${filtered ? logParams(filters!) : ""}`);
  };

  /** Activité conservée d'un démarrage à l'autre, filtrée, la plus récente d'abord. */
  const queryLogs = async (filters: LogFilters, before?: string | null, limit = 100): Promise<Result<LogPage>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const all = filterLogs(stateRef.current.logs, filters);
      return { ok: true, items: all, total: all.length, next: null };
    }
    return request<LogPage>("GET", `/api/logs${logParams(filters, { limit: String(limit), ...(before ? { before } : {}) })}`);
  };

  /** Teams intégré : état du pont (relais, page prête, titre). */
  const teamsWebStatus = async (): Promise<Result<{ status: { enabled: boolean; relay?: boolean; ready?: boolean; title?: string; error?: string } }>> => {
    if (!connectedRef.current) return demo(200, { status: { enabled: false } });
    return request("GET", "/api/teams-web/status");
  };

  /** « API Teams web » : voie par action (API page / DOM) et santé de la signature. */
  const teamsApiStatus = async (): Promise<Result<{ api: TeamsApiStatus }>> => {
    if (!connectedRef.current) return demo(200, { api: DEMO_TEAMS_API });
    return request("GET", "/api/teams-web");
  };

  /** Diagnostic de calibration du pilote Teams (structure seulement, pas le texte des messages). */
  const diagnoseTeams = async (threadId?: string): Promise<Result<{ report: unknown }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(800);
      return { ok: true, report: { driver: "démo", note: "Diagnostic disponible avec le moteur sur ton poste." } };
    }
    return request<{ report: unknown }>("POST", "/api/diagnostics/teams", { thread_id: threadId ?? null });
  };

  /** Contrôle des repères de la page Teams, en lecture seule (aucun menu ouvert). */
  const checkTeams = async (): Promise<Result<{ check: TeamsCheck | null }>> => {
    if (!connectedRef.current) return demoRef.current ? demo(600, { check: null }) : { ok: false, error: OFFLINE };
    const res = await request<{ check: unknown }>("POST", "/api/teams/check");
    if (!res.ok) return res;
    const check = mapTeamsCheck(res.check);
    setState((s) => ({ ...s, teamsCheck: check }));
    return { ok: true, check };
  };

  /** Zone de danger : réglages par défaut, plus rien en Auto, configuration à refaire. */
  const factoryReset = async (): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(600);
      discussionHistory.clear();
      setState((s) => ({ ...s, drafts: [], logs: [], onboarded: false, watchlist: s.watchlist.map((w) => ({ ...w, mode: "draft" })) }));
      return { ok: true };
    }
    const res = await request("POST", "/api/reset", { confirm: "RESET" });
    if (res.ok) discussionHistory.clear();
    return res;
  };

  const uploadSoul = async (filename: string, content: string): Promise<Result> => {
    if (!/\.(md|txt)$/i.test(filename)) return { ok: false, error: "Seuls les fichiers .md ou .txt sont acceptés." };
    if (new Blob([content]).size > SOUL_MAX_BYTES) return { ok: false, error: "Le fichier dépasse 64 Ko." };
    return connectedRef.current ? request("POST", "/api/soul", { filename, content }) : demo(500, {});
  };

  /** Dernier brief en cache ; `brief: null` s'il n'y en a pas encore (404 : conversation inconnue). */
  const getBrief = async (threadId: string): Promise<Result<{ brief: Brief | null }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, brief: localBriefs.get(threadId) ?? null };
    }
    const res = await request<{ brief: unknown }>("GET", `/api/threads/${encodeURIComponent(threadId)}/brief`);
    if (!res.ok) return res;
    return { ok: true, brief: res.brief ? mapBrief(res.brief) : null };
  };
  const generateBrief = async (
    threadId: string,
    opts: { lastMessages?: number; range?: BriefRange } = {}
  ): Promise<Result<{ brief: Brief }>> => {
    const { lastMessages, range } = opts;
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(3600);
      const conv = stateRef.current.watchlist.find((w) => w.threadId === threadId);
      const brief = mockBrief(threadId, conv?.displayName ?? "Conversation", {
        lastMessages: lastMessages ?? localSettings.brief.lastMessages,
        range: range ?? localSettings.brief.range,
        github: localSettings.github.enabled,
      });
      if (!demoGithubStatus().loggedIn) {
        brief.github = [];
        brief.sources = { ...brief.sources, reposSearched: 0 };
      }
      localBriefs.set(threadId, brief);
      return { ok: true, brief };
    }
    const res = await request<{ brief: unknown }>(
      "POST",
      `/api/threads/${encodeURIComponent(threadId)}/brief`,
      {
        ...(lastMessages !== undefined && { last_messages: lastMessages }),
        ...(range !== undefined && { range }),
      }
    );
    return res.ok ? { ok: true, brief: mapBrief(res.brief) } : res;
  };

  const getMorningBrief = async (day?: string): Promise<Result<{ brief: MorningBrief | null }>> => {
    const target = day || todayIso();
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      if (!localMorningBriefs.has(target)) localMorningBriefs.set(target, demoMorningBrief(target));
      return { ok: true, brief: localMorningBriefs.get(target) ?? null };
    }
    const q = day ? `?day=${encodeURIComponent(day)}` : "";
    const res = await request<{ brief: unknown }>("GET", `/api/morning-brief${q}`);
    if (!res.ok) return res;
    return { ok: true, brief: res.brief ? mapMorningBrief(res.brief) : null };
  };

  // Fiche avant réunion (#469) : lecture seule, rien n'est écrit dans Teams ni dans GitHub.
  const briefQuery = (t: BriefTarget) => new URLSearchParams({ date: t.date, title: t.title, thread_id: t.threadId }).toString();
  /** La fiche déjà préparée (rien n'est lu ni calculé) ; enabled : false quand elle est coupée dans les réglages. */
  const meetingBrief = async (t: BriefTarget): Promise<Result<{ brief: MeetingBrief | null; enabled: boolean }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      return { ok: true, enabled: localSettings.meetingBrief.enabled, brief: localMeetingBriefs.get(briefQuery(t)) ?? null };
    }
    const res = await request<{ brief: unknown; enabled?: boolean }>("GET", `/api/meeting-brief?${briefQuery(t)}`);
    return res.ok ? { ok: true, enabled: res.enabled !== false, brief: res.brief ? mapMeetingBrief(res.brief) : null } : res;
  };
  const prepareMeetingBrief = async (t: BriefTarget): Promise<Result<{ brief: MeetingBrief }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(1400);
      const fresh = demoMeetingBrief(t);
      localMeetingBriefs.set(briefQuery(t), fresh);
      return { ok: true, brief: fresh };
    }
    const res = await request<{ brief: unknown }>("POST", "/api/meeting-brief", {
      title: t.title, date: t.date, start: t.start, thread_id: t.threadId, event_id: t.eventId, meeting_id: t.meetingId,
      organizer: t.organizer, attendees: t.attendees,
    });
    return res.ok ? { ok: true, brief: mapMeetingBrief(res.brief) } : res;
  };

  const generateMorningBrief = async (day?: string): Promise<Result<{ brief: MorningBrief }>> => {
    const target = day || todayIso();
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(900);
      const prev = localMorningBriefs.get(target);
      const fresh = demoMorningBrief(target);
      if (prev) {
        const manual = prev.tasks.filter((t) => t.origin === "user");
        const doneById = new Map(prev.tasks.map((t) => [t.id, t.done]));
        fresh.tasks = [
          ...fresh.tasks.map((t) => ({ ...t, done: doneById.get(t.id) ?? t.done })),
          ...manual.filter((m) => !fresh.tasks.some((t) => t.id === m.id)),
        ];
      }
      fresh.generatedAt = new Date().toISOString().slice(0, 19);
      localMorningBriefs.set(target, fresh);
      return { ok: true, brief: fresh };
    }
    const res = await request<{ brief: unknown }>("POST", "/api/morning-brief/generate", {
      ...(day ? { day } : {}),
    });
    return res.ok ? { ok: true, brief: mapMorningBrief(res.brief) } : res;
  };

  const addMorningTask = async (input: {
    day?: string;
    title: string;
    priority?: MorningPriority;
    note?: string;
    source?: MorningTaskSource;
    sourceRef?: string;
  }): Promise<Result<{ task: MorningTask }>> => {
    const target = input.day || todayIso();
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(180);
      const brief = localMorningBriefs.get(target) ?? demoMorningBrief(target);
      const task: MorningTask = {
        id: `demo-task-${Date.now()}`,
        title: input.title.trim(),
        done: false,
        source: input.source ?? "manual",
        sourceRef: input.sourceRef ?? "",
        priority: input.priority ?? "normal",
        note: input.note ?? "",
        origin: "user",
        createdAt: new Date().toISOString().slice(0, 19),
      };
      brief.tasks = [...brief.tasks, task];
      localMorningBriefs.set(target, brief);
      return { ok: true, task };
    }
    const res = await request<{ task: unknown }>("POST", "/api/morning-brief/tasks", {
      day: target,
      title: input.title,
      priority: input.priority ?? "normal",
      note: input.note ?? "",
      source: input.source ?? "manual",
      source_ref: input.sourceRef ?? "",
    });
    return res.ok ? { ok: true, task: mapMorningTask(res.task) } : res;
  };

  const updateMorningTask = async (
    taskId: string,
    patch: { day?: string; done?: boolean; title?: string; priority?: MorningPriority }
  ): Promise<Result<{ task: MorningTask }>> => {
    const target = patch.day || todayIso();
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(120);
      const brief = localMorningBriefs.get(target) ?? demoMorningBrief(target);
      let updated: MorningTask | null = null;
      brief.tasks = brief.tasks.map((t) => {
        if (t.id !== taskId) return t;
        updated = {
          ...t,
          ...(patch.done !== undefined && { done: patch.done }),
          ...(patch.title !== undefined && { title: patch.title }),
          ...(patch.priority !== undefined && { priority: patch.priority }),
        };
        return updated;
      });
      if (!updated) return { ok: false, error: "Tâche introuvable." };
      localMorningBriefs.set(target, brief);
      return { ok: true, task: updated };
    }
    const res = await request<{ task: unknown }>("PATCH", `/api/morning-brief/tasks/${encodeURIComponent(taskId)}`, {
      day: target,
      ...(patch.done !== undefined && { done: patch.done }),
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.priority !== undefined && { priority: patch.priority }),
    });
    return res.ok ? { ok: true, task: mapMorningTask(res.task) } : res;
  };

  const deleteMorningTask = async (taskId: string, day?: string): Promise<Result> => {
    const target = day || todayIso();
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(120);
      const brief = localMorningBriefs.get(target);
      if (brief) {
        brief.tasks = brief.tasks.filter((t) => t.id !== taskId);
        localMorningBriefs.set(target, brief);
      }
      return { ok: true };
    }
    return request("DELETE", `/api/morning-brief/tasks/${encodeURIComponent(taskId)}?day=${encodeURIComponent(target)}`);
  };

  const getClaudeStatus = async (): Promise<Result<{ claude: ClaudeStatus }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(250);
      if (demoClaude.loginPending && Date.now() - demoClaudeLoginAt > 4000) {
        demoClaude = { ...demoClaude, loggedIn: true, loginPending: false, loginUrl: null, account: "toi@exemple.fr", plan: "Max" };
      }
      setClaudeStatus({ ...demoClaude });
      return { ok: true, claude: { ...demoClaude } };
    }
    const res = await request<{ claude: unknown }>("GET", "/api/brain/claude/status");
    if (!res.ok) return res;
    const claude = mapClaudeStatus(res.claude);
    setClaudeStatus(claude);
    return { ok: true, claude };
  };
  useEffect(() => {
    getClaudeStatus();
  }, [connected]);
  /** Lance `claude auth login` : le navigateur s'ouvre ; loginUrl sert de lien de secours. */
  const claudeLogin = async (): Promise<Result<{ loginUrl: string | null }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(600);
      demoClaude = { ...demoClaude, loginPending: true, loginUrl: "https://claude.ai/oauth/authorize" };
      demoClaudeLoginAt = Date.now();
      return { ok: true, loginUrl: demoClaude.loginUrl };
    }
    const res = await request<{ login_url: string | null }>("POST", "/api/brain/claude/login");
    return res.ok ? { ok: true, loginUrl: res.login_url ?? null } : res;
  };
  const cancelClaudeLogin = async (): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      demoClaude = { ...demoClaude, loginPending: false, loginUrl: null };
      return { ok: true };
    }
    return request("POST", "/api/brain/claude/login/cancel");
  };

  const getGithubStatus = async (): Promise<Result<{ github: GithubStatus }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(250);
      const github = { ...demoGithubStatus() };
      setGithubStatus(github);
      return { ok: true, github };
    }
    const res = await request<{ github: unknown }>("GET", "/api/github/status");
    if (!res.ok) return res;
    const github = mapGithubStatus(res.github);
    setGithubStatus(github);
    return { ok: true, github };
  };
  useEffect(() => {
    getGithubStatus();
  }, [connected]);
  /** Démarre la connexion par code (device flow) ; elle aboutit quand le code est saisi sur GitHub. */
  const githubLogin = async (): Promise<Result<GithubLogin>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(700);
      const cur = demoGithubStatus();
      if (cur.loggedIn) return { ok: false, error: "Tu es déjà connecté à GitHub.", status: 409 };
      localGithub = { ...cur, loginPending: true };
      localLoginStartedAt = Date.now();
      return { ok: true, code: "8F3A-2C1D", verificationUrl: "https://github.com/login/device" };
    }
    const res = await request<{ code: string; verification_url: string }>("POST", "/api/github/login");
    if (!res.ok) return res;
    return { ok: true, code: res.code, verificationUrl: res.verification_url || "https://github.com/login/device" };
  };
  const cancelGithubLogin = async (): Promise<Result> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(300);
      localGithub = { ...localGithub, loginPending: false };
      return { ok: true };
    }
    return request("POST", "/api/github/login/cancel");
  };

  /** Les automatisations de réunion : actions allumées, dossier d'export, dernières exécutions. */
  const automations = async (): Promise<Result<{ on: ActionKind[]; exportDir: string; recent: AutomationRun[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      const rr = localSettings.automations.reportReady;
      const on: ActionKind[] = [
        ...(rr.reportPr.enabled ? ["report_pr" as const] : []),
        ...(rr.teamsRecap.enabled ? ["teams_recap" as const] : []),
        ...(rr.markdownExport.enabled ? ["markdown_export" as const] : []),
      ];
      const at = new Date().toISOString();
      return {
        ok: true, on, exportDir: rr.markdownExport.folder || "C:\\Users\\toi\\Documents\\Trame\\Transcriptions\\Comptes-rendus",
        recent: on.length ? [{
          meetingId: "demo#1", title: "Point hebdo interop", date: null, status: "published", message: "", at,
          actions: {
            report_pr: { status: "published", message: `PR brouillon sur ${DEMO_WRITE_REPO}`, at, url: `https://github.com/${DEMO_WRITE_REPO}/pull/216` },
            teams_recap: { status: "error", message: "Conversation introuvable.", at },
            markdown_export: { status: "exported", message: "exporté : 2026-11-26-point-hebdo-interop.md", at },
          },
        }] : [],
      };
    }
    return request<{ on: ActionKind[]; exportDir: string; recent: AutomationRun[] }>("GET", "/api/automations");
  };
  /** Relance une seule action en échec d'une réunion (les autres ne sont pas rejouées). */
  const retryAutomation = async (meetingId: string, action: ActionKind): Promise<Result<{ meeting: AutomationRun }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(600);
      const at = new Date().toISOString();
      return { ok: true, meeting: { meetingId, title: "Point hebdo interop", date: null, status: "published", message: "", at,
        actions: { [action]: { status: action === "teams_recap" ? "drafted" : "exported", message: "", at } } } };
    }
    return request<{ meeting: AutomationRun }>("POST", "/api/automations/retry", { meetingId, action });
  };
  /** Ce que disent la documentation et le code des dépôts sur une question (lecture seule). */
  const askRepos = async (question: string): Promise<Result<RepoAnswer>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(600);
      return {
        ok: true,
        question,
        sources: [{ repo: DEMO_WRITE_REPO, path: "docs/guides/resultats-labo.md" }],
        excerpts: `=== ${DEMO_WRITE_REPO} — docs/guides/resultats-labo.md ===\nLes résultats arrivent en ORU^R01 ; le mapping est décrit dans **Paramètres › Interfaces**.`,
      };
    }
    return request<RepoAnswer>("POST", "/api/github/knowledge", { question });
  };
  /** Ce que « Publier sur GitHub » ferait pour ce compte-rendu : dépôt lié, branche, chemin, état déjà-présent. Ne publie rien. */
  const githubPublishPlan = async (reportId: string): Promise<Result<{ plan: PublishPlan }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(400);
      const s = demoReports.current.get(reportId);
      return { ok: true, plan: demoPublishPlan(reportId, s?.meetingId ?? "", s?.title ?? "Réunion", /20\d\d-\d\d-\d\d/.exec(s?.vttPath ?? "")?.[0] ?? null) };
    }
    return request<{ plan: PublishPlan }>("POST", "/api/github/publish/plan", { report_id: reportId });
  };
  /** Dépôts où un compte-rendu peut être publié (champs de recherche de dépôt). */
  const githubWritableRepos = async (): Promise<Result<{ repos: string[] }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(200);
      return { ok: true, repos: demoWritableRepos() };
    }
    return request<{ repos: string[] }>("GET", "/api/github/writable-repos");
  };
  /** Ouvre une pull request prête pour revue ajoutant le .md du compte-rendu au dépôt choisi (sur confirmation explicite). */
  const githubPublish = async (reportId: string, repo: string, opts?: { path?: string; draft?: boolean }): Promise<Result<{ published: PublishedRef; report: ReportSession }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(1300);
      const s = demoReports.current.get(reportId);
      if (!s) return { ok: false, error: OFFLINE };
      const plan = demoPublishPlan(reportId, s.meetingId, s.title, /20\d\d-\d\d-\d\d/.exec(s.vttPath)?.[0] ?? null);
      const num = 200 + Math.floor(Math.random() * 100);
      const published: PublishedRef = { url: `https://github.com/${repo}/pull/${num}`, number: num, draft: opts?.draft ?? plan.draft, repo, path: opts?.path ?? plan.path, branch: plan.branch };
      demoPublishedReports[reportId] = published;
      demoPublishedMeetings.add(s.meetingId);
      s.published = published;
      s.rev++;
      return { ok: true, published, report: { ...s } };
    }
    return request("POST", "/api/github/publish", { report_id: reportId, repo, path: opts?.path ?? null, draft: opts?.draft ?? null });
  };
  /** Le compte-rendu de cette réunion est-il déjà sur le dépôt lié (fichier ou PR ouverte) ? Pour la liste des réunions. */
  const githubReportState = async (m: { meetingId: string; title: string; date: string | null; path?: string }): Promise<Result<{ state: GithubReportState }>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(250);
      return { ok: true, state: demoReportState(m.meetingId) };
    }
    return request<{ state: GithubReportState }>("POST", "/api/github/report-state", { meeting_id: m.meetingId, title: m.title, date: m.date, path: m.path ?? null });
  };

  /** Quelles réunions ont déjà un compte-rendu dans les dépôts (fichier fusionné ou PR ouverte), quel qu'en soit l'auteur ? */
  const githubMeetingReports = async (meetings: { meetingId: string; title: string; date: string | null }[]): Promise<Result<MeetingReportsIndex>> => {
    if (!connectedRef.current) {
      if (!demoRef.current) return { ok: false, error: OFFLINE };
      await wait(400);
      return { ok: true, ...demoMeetingReports(meetings) };
    }
    return request<MeetingReportsIndex>("POST", "/api/github/meeting-reports", {
      meetings: meetings.slice(0, 600).map((m) => ({ meeting_id: m.meetingId, title: m.title.slice(0, 300), date: m.date })),
    });
  };

  /** Auto-test réel des repères de Teams (fenêtre, messages, zone de saisie). */
  const selftest = async (): Promise<Result<{ selftestOk: boolean }>> => {
    if (!connectedRef.current) return demo(1800, { selftestOk: true });
    const res = await request<{ selftest_ok: boolean }>("POST", "/api/selftest");
    if (!res.ok) return res;
    setState((s) => ({ ...s, selftestOk: Boolean(res.selftest_ok) }));
    return { ok: true, selftestOk: Boolean(res.selftest_ok) };
  };

  /** Bouton robot : toute conversation est suivie ; le robot la passe en Auto ou la remet en brouillons. */
  const setAuto = (threadId: string, on: boolean) => {
    const cur = stateRef.current.watchlist.find((w) => w.threadId === threadId);
    if (!cur) return Promise.resolve<Result>({ ok: true });
    const next: WatchlistEntry[] = [{ threadId, watch: true, mode: on ? "auto" : "draft" }];
    return applyWatch(next, () => saveWatchlist(next));
  };
  const setMode = (threadId: string, mode: Mode) => {
    const cur = stateRef.current.watchlist.find((w) => w.threadId === threadId);
    if (!cur) return Promise.resolve<Result>({ ok: true });
    return applyWatch([{ threadId, watch: cur.watch, mode }], () =>
      request("POST", `/api/mode/${encodeURIComponent(threadId)}`, { mode })
    );
  };

  /** Favoris : optimiste, remis comme avant si le moteur refuse. */
  const applyFavorites = async (next: string[], send: () => Promise<Result>): Promise<Result> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    const prev = stateRef.current.favorites;
    setState((s) => ({ ...s, favorites: next }));
    if (!connectedRef.current) return { ok: true };
    const res = await send();
    if (!res.ok) setState((s) => ({ ...s, favorites: prev }));
    return res;
  };
  /** Ajoute (en dernier) ou retire une conversation des favoris. */
  const toggleFavorite = (threadId: string) => {
    const cur = stateRef.current.favorites;
    const favorite = !cur.includes(threadId);
    return applyFavorites(favorite ? [...cur, threadId] : cur.filter((t) => t !== threadId), () =>
      request("POST", `/api/favorite/${encodeURIComponent(threadId)}`, { favorite })
    );
  };
  /** Archiver ou désarchiver : optimiste, remis comme avant si le moteur refuse. */
  const setArchived = async (threadId: string, archived: boolean): Promise<Result> => {
    if (!connectedRef.current && !demoRef.current) return { ok: false, error: OFFLINE };
    const prev = stateRef.current.archived;
    const next = { ...prev };
    if (archived) next[threadId] = { at: new Date().toISOString(), auto: false, hidden: false };
    else delete next[threadId];
    setState((s) => ({ ...s, archived: next }));
    if (!connectedRef.current) return { ok: true };
    const res = await request<{ archived: Record<string, unknown> }>("POST", `/api/archive/${encodeURIComponent(threadId)}`, { archived });
    setState((s) => ({ ...s, archived: res.ok ? mapArchived(res.archived) : prev }));
    return res;
  };
  /** Masquer dans Teams passe par le service de chat de Teams (API Teams web). */
  const archiveStatus = async (): Promise<Result<{ canHideInTeams: boolean }>> => {
    if (!connectedRef.current) return { ok: true, canHideInTeams: false };
    const res = await request<{ can_hide_in_teams: boolean }>("GET", "/api/archive");
    return res.ok ? { ok: true, canHideInTeams: Boolean(res.can_hide_in_teams) } : res;
  };
  /** Réglages › Labs › Ma journée : synthèse d'un jour (AAAA-MM-JJ, aujourd'hui par défaut). */
  const labsMyDay = async (day?: string): Promise<Result<{ summary: MyDaySummary }>> => {
    if (!connectedRef.current) return { ok: true, summary: DEMO_MY_DAY };
    const res = await request<{ summary: unknown }>("GET", `/api/labs/my-day${day ? `?day=${encodeURIComponent(day)}` : ""}`);
    return res.ok ? { ok: true, summary: mapMyDay(res.summary) } : res;
  };
  /** Réglages › Labs › Quand joindre : tendance horaire des personnes des conversations 1:1. */
  const labsReachTimes = async (): Promise<Result<{ people: ReachPerson[] }>> => {
    if (!connectedRef.current) return { ok: true, people: DEMO_REACH };
    const res = await request<{ people: unknown[] }>("GET", "/api/labs/reach-times");
    return res.ok ? { ok: true, people: (res.people ?? []).map(mapReachPerson) } : res;
  };
  /** Nouvel ordre des favoris (glisser-déposer, Ctrl+Maj+↑/↓). */
  const reorderFavorites = (order: string[]) =>
    applyFavorites(order, () => request("PUT", "/api/favorites", { order }));

  return {
    state: shownState,
    markHandled,
    connected,
    everConnected,
    demoMode,
    /** Conversations « À traiter » et leur raison : la seule source des compteurs et repères. */
    attention,
    setPaused,
    getMyStatus,
    setMyStatus,
    setStatusMessage,
    suggestStatusMessage,
    composeDraft,
    removeDraft,
    dismissDraft,
    markDraftSeen,
    catchUp,
    getSettings,
    updateSettings,
    getSkills,
    reloadSkills,
    startReport,
    meetingReportBody,
    meetingReportTargets,
    launchMeetingReport,
    getReport,
    answerReport,
    cancelReport,
    saveReport,
    reportFollowups,
    createReportIssues,
    writeReportRules,
    openReportFolder,
    setSkillEnabled,
    setSkillDirs,
    syncSkillRepo,
    removeSkillRepo,
    setSkillAutoUpdate,
    briefPrefs,
    conversationSort,
    setConversationSort,
    paneWidths,
    setPaneWidth,
    updateCheckMinutes,
    setUpdateCheckMinutes,
    theme,
    setTheme,
    toggleTheme,
    conversationNotificationSound: notifyUi.conversationNotificationSound,
    mailNotificationSound: notifyUi.mailNotificationSound,
    updateNotificationSound: notifyUi.updateNotificationSound,
    eventNotificationSound: notifyUi.eventNotificationSound,
    eventAlerts: notifyUi.eventAlerts,
    setEventAlerts,
    notifications: notifyUi.notifications,
    setNotifications,
    notifyPrefs: prefsOfUi(currentNotifyUi),
    setNotifySilent,
    notifySilentPending: pendingNotifySilent !== null,
    setNotifyPrefs,
    calendarView,
    setCalendarView,
    calendarSource,
    setCalendarSource,
    entourageView,
    setEntourageView,
    orgDepth,
    setOrgDepth,
    calendarPersonal,
    setCalendarPersonal,
    presenceCalendar: notifyUi.presenceCalendar,
    presenceIdleMinutes: notifyUi.presenceIdleMinutes,
    mailFocus,
    setMailFocus,
    mailFolder,
    setMailFolder,
    mailFolders,
    mailListFiles,
    mailSearch,
    mailSource,
    mailWatch,
    setMailWatch,
    mailKnowledge,
    setMailKnowledge,
    labs,
    mailReady,
    activityUnreadOnly,
    setActivityUnreadOnly,
    typingIndicator,
    setTypingIndicator,
    callsFilter,
    callView,
    setCallView,
    setCallsFilter,
    inboxView,
    setInboxView,
    teamsOpen,
    setTeamsOpen,
    railPinned,
    setRailPinned,
    teamsChannels,
    callsSeenAt,
    markCallsSeen,
    callLink,
    mailInbox,
    mailThread,
    mailPropose,
    mailDiscussionSuggestions,
    discussMail,
    discussAgent,
    confirmCalendarAction,
    agentCalendarRevision,
    googleCalendarRevision,
    mailGesture,
    mailDraftOpen,
    mailDraftSave,
    mailDraftSend,
    mailEmpty,
    mailAttachment,
    mailMime,
    mailPhotos,
    emojiTone,
    setEmojiTone,
    quickReactions: quickReactionsByUsage(reactionUsage),
    getBrief,
    generateBrief,
    githubStatus,
    getGithubStatus,
    claudeStatus,
    getClaudeStatus,
    claudeLogin,
    cancelClaudeLogin,
    githubLogin,
    cancelGithubLogin,
    githubPublishPlan,
    githubWritableRepos,
    askRepos,
    automations,
    retryAutomation,
    githubPublish,
    githubReportState,
    githubMeetingReports,
    saveWatchlist,
    refreshConversations,
    uploadSoul,
    getSoul,
    getSoulTemplate,
    factoryReset,
    discussionHistory,
    threadMessages,
    threadActivity,
    threadMembers,
    threadPinned,
    githubLink,
    jiraLink,
    searchMessages,
    searchTeams,
    listMeetings,
    knownMeetings,
    calendar,
    calendarEventBody,
    googleCalendar,
    googleCalendarStatus,
    configureGoogleCalendar,
    connectGoogleCalendar,
    disconnectGoogleCalendar,
    googleCalendarDelete,
    calendarRespond,
    calendarCreate,
    calendarCategories,
    calendarUpdate,
    calendarCancel,
    calendarSchedule,
    saveTranscript,
    fileLink,
    openTranscriptsFolder,
    getTranscriptsFolder,
    setTranscriptsFolder,
    openTranscript,
    reactInThread,
    threadMessageActions,
    saveMessage,
    pinMessage,
    forwardMessages,
    translateMessage,
    threadScheduled,
    scheduleMessage,
    cancelScheduled,
    deleteInThread,
    editInThread,
    sendInThread,
    attachmentLimits,
    suggestInThread,
    checkInThread,
    correctText,
    reflections,
    cancelReflection,
    showInTeams,
    markRead,
    setMuted,
    clearCompose,
    cancelQueued,
    health,
    undoAuto,
    retryQueued,
    sendFollowUp,
    snoozeFollowUp,
    ignoreFollowUp,
    diagnoseTeams,
    teamsWebStatus,
    teamsApiStatus,
    checkTeams,
    exportLogs,
    queryLogs,
    previewSoul,
    getSoulDetails,
    getSoulVersion,
    restoreSoulVersion,
    learnSoul,
    setSoulLearning,
    forgetSoulSignals,
    setSoulBackup,
    getPeople,
    listPeople,
    searchPeople,
    startConversation,
    olderConversations,
    openOlder,
    openMeetingChat,
    teamsActivity,
    markActivityRead,
    threadReceipts,
    sendTyping,
    threadWindow,
    savedMessages,
    uploadPeople,
    removePeople,
    selftest,
    setMode,
    setAuto,
    toggleFavorite,
    reorderFavorites,
    setArchived,
    archiveStatus,
    labsMyDay,
    labsReachTimes,
    getMorningBrief,
    generateMorningBrief,
    meetingBrief,
    prepareMeetingBrief,
    addMorningTask,
    updateMorningTask,
    deleteMorningTask,
  };
}

export type Trame = ReturnType<typeof useTrame>;
export { SOUL_MAX_BYTES };

function mapArchived(raw: unknown): Record<string, ArchivedInfo> {
  const out: Record<string, ArchivedInfo> = {};
  if (raw && typeof raw === "object")
    for (const [t, a] of Object.entries(raw as Record<string, any>))
      out[t] = { at: String(a?.at ?? ""), auto: Boolean(a?.auto), hidden: Boolean(a?.hidden) };
  return out;
}
