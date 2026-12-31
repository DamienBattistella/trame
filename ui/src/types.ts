export type RemoteMcpTransport = "lan" | "tunnel" | "direct";
export type RemoteMcpStatus = "online" | "standby" | "offline";
export type RemoteMcpServer = {
  id: string;
  name: string;
  url: string;
  transport: RemoteMcpTransport;
  lastSyncedAt: number | null;
  lastStatus: RemoteMcpStatus;
  teamsAuthenticated: boolean;
  outlookAuthenticated: boolean;
};

import type { AutomationPatch, AutomationSettings } from "@/lib/automations";
import type { SkinTone } from "@/lib/emoji";
import type { McpAgent, McpAgentPatch } from "@/lib/mcp";
import type { RailSection } from "@/lib/rail";

export type Surface = "dm" | "group" | "channel";
export type Mode = "draft" | "auto";
/** Présence Teams de la personne d'une conversation privée. */
export type Presence = "available" | "busy" | "in_call" | "in_meeting" | "presenting" | "dnd" | "brb" | "away" | "ooo" | "offline";
/** Ce que l'on peut choisir comme statut dans Teams (« Réinitialiser » : Teams décide à nouveau). */
export type StatusChoice = "available" | "busy" | "dnd" | "brb" | "away" | "offline" | "reset";
/** « Rétablir le statut après » de Teams ; null : jusqu'à ce qu'on le change. */
export type StatusDuration = "30m" | "1h" | "2h" | "today" | "week";

export interface WatchEntity {
  threadId: string;
  displayName: string;
  surface: Surface;
  watch: boolean;
  mode: Mode;
  namedPeople: string[];
  /** Position dans la liste de Teams. */
  rank?: number | null;
  /** Heure du dernier message telle que Teams l'affiche (« 04:49 », « 25/11 »). */
  lastActivity?: string | null;
  /** Date du dernier message, en millisecondes Unix. */
  lastActivityAt?: number | null;
  unread?: boolean;
  /** Statut lu dans Teams (conversation privée seulement) ; absent quand Teams ne le dit pas. */
  presence?: Presence | null;
  /** Notifications coupées dans Teams. */
  muted?: boolean;
  /** Aperçu du dernier message, comme la liste de Teams (« Toi : … », « Marion : … »). */
  lastPreview?: string | null;
  /** Identifiant du message de l’aperçu quand le service de chat le fournit. */
  lastPreviewMessageId?: string | null;
  /** Groupe : quelques membres, pour l'avatar en mosaïque (vide : les initiales). */
  faces?: string[];
}

export interface DraftItem {
  id: string;
  threadId: string;
  from: string;
  surface: Surface;
  incoming: string;
  proposal: string;
  receivedAt: string;
  mode: Mode;
  usedGithub?: string;
  senderLabel?: string;
  /** Message auquel la réponse répond : cité dans Teams à l'envoi. */
  replyTo?: MessageRef | null;
  /** Des messages sont arrivés depuis cette proposition, aucune plus récente ne l'a remplacée. */
  stale?: boolean;
  /** Vue dans sa conversation : toujours proposée, elle ne la signale plus. */
  seen?: boolean;
}

/** Message tout juste reçu, annoncé par une notification Windows. */
/** L'issue d'un compte-rendu automatique, à annoncer par une notification. */
export interface ReportNotice {
  id: string;
  title: string;
  body: string;
  status: string;
  url: string;
  at: string;
}

export interface Notice {
  id: string;
  threadId: string;
  conversation: string;
  from: string;
  text: string;
  at: string;
  surface: Surface;
  /** On te mentionne dans ce message. */
  mentioned?: boolean;
  /** La conversation est suivie dans Trame. */
  followed?: boolean;
}

export type LogLevel = "info" | "warn" | "sent" | "draft";

export interface LogItem {
  at: string;
  /** Date et heure ISO locales (vide pour une ligne d'avant ce champ). */
  ts?: string;
  level: LogLevel;
  text: string;
}

/** Recherche et filtres du panneau Activité. Aucun niveau choisi = tous. */
export interface LogFilters {
  q: string;
  levels: LogLevel[];
  /** Date et heure ISO locales, sans fuseau. */
  since?: string;
}

export interface LogPage {
  items: LogItem[];
  /** Lignes qui correspondent en tout, au-delà de cette page. */
  total: number;
  /** Curseur de la page suivante (plus ancienne), null à la fin. */
  next: string | null;
}

export type Brain = "claude" | "copilot";

export type Effort = "" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Settings {
  onboarded: boolean;
  brain: Brain;
  /** Vide : le réglage par défaut de Claude Code ou de Copilot. */
  models: { claudeModel: string; claudeEffort: Effort; copilotModel: string; copilotEffort: Effort };
  github: {
    enabled: boolean;
    allRepos: boolean;
    /** Dépôts lus quand « Chercher dans tous mes dépôts » est coupé. */
    reposAllowlist: string[];
    /** Appuyer les réponses sur la documentation et le code des dépôts. */
    knowledge: boolean;
    write: GithubWriteSettings;
  };
  safety: {
    autoPauseOnScreenShare: boolean;
    selftestGate: boolean;
    countdownSeconds: number;
    neverAutoSendIfMessageContains: string[];
    /** 🤖 à la fin de chaque message envoyé sans clic (mode Auto). */
    markAutoReplies: boolean;
    /** Garde-fous du mode Auto : plafond par heure et par conversation (0 : aucun),
     *  heures de silence (« HH:MM », peut passer minuit), envois le week-end. */
    autoMaxPerHour: number;
    autoQuietHours: boolean;
    autoQuietFrom: string;
    autoQuietTo: string;
    autoWeekends: boolean;
  };
  brief: { enabled: boolean; lastMessages: number; range: BriefRange };
  /** Relances : proposer de relancer une question restée sans réponse depuis delayHours heures ouvrées. */
  followUps: { enabled: boolean; delayHours: number };
  /** Fiche avant réunion : montrée (enabled), préparée d'office leadMinutes avant une réunion à plusieurs (auto). */
  meetingBrief: { enabled: boolean; auto: boolean; leadMinutes: number };
  /** Archivage : sans activité depuis afterDays jours (0 : jamais), et masquer aussi dans Teams (service de chat). */
  archive: { afterDays: number; hideInTeams: boolean };
  telemetry: { enabled: boolean; endpoint: string; includeContent: boolean };
  mcp: { enabled: boolean; token: string; allowSend: boolean; lan: boolean; remoteServers: RemoteMcpServer[]; agents: McpAgent[] };
  /** typing : montrer à tes interlocuteurs que tu écris (« en train d'écrire »), comme Teams. */
  teamsWeb: { enabled: boolean; typing: boolean };
  /** Réglages › Labs : essais désactivés par défaut. */
  labs: { myDay: boolean; reachTimes: boolean; morningBrief: boolean };
  /** Compte-rendu de réunion : consigne de format ajoutée au skill (vide : le skill seul). */
  reports: { format: string };
  /** Réglages › Automatisations : les actions lancées quand le compte-rendu d'une réunion est prêt. */
  automations: AutomationSettings;
  /** Préférences d'interface, gardées dans config.json : une mise à jour ne les perd pas. */
  ui: {
    conversationSort: ConversationSort; updateCheckMinutes: UpdateCheckMinutes; theme: Theme;
    conversationListWidth: number | null;
    mailListWidth: number | null;
    /** Largeur de l'appel mis à côté d'une section ; null : celle par défaut. */
    callPaneWidth: number | null;
    notificationSound: NotificationSound;
    conversationNotificationSound: NotificationSound;
    mailNotificationSound: NotificationSound;
    updateNotificationSound: UpdateNotificationSound;
    /** Rappels du calendrier : 15 min avant un événement, puis à l'heure où il commence. */
    eventAlerts: boolean;
    eventNotificationSound: NotificationSound;
    calendarView: CalendarView; calendarSource: CalendarSource; calendarPersonal: boolean; emojiTone: SkinTone; entourageView: EntourageView;
    presenceCalendar: boolean; presenceIdleMinutes: PresenceIdleMinutes;
    orgDepth: number; mailFocus: MailFocus; mailFolder: MailFolder; mailSource: MailSource; activityUnreadOnly: boolean;
    mailSignature: string; mailWatch: boolean; mailKnowledge: boolean; notifications: boolean; notifyScope: "all" | "direct" | "mentions";
    notifySilent: boolean;
    notifyQuiet: boolean; notifyQuietFrom: string; notifyQuietTo: string;
    /** Section Appels : le filtre choisi, et la dernière visite (ISO, heure locale). */
    callsFilter: CallsFilter; callsSeenAt: string | null;
    /** Où se montre un appel en cours. */
    callView: CallView;
    /** Section Discussions : la vue ouverte (conversations, ou équipes et canaux), et les équipes dépliées. */
    inboxView: "chats" | "teams"; teamsOpen: string[];
    /** Les sections du menu « Plus » que l'utilisateur garde sur le rail (lib/rail.ts). */
    railPinned: RailSection[];
    mcpServersView: "map" | "list";
  };
}

/** Section Appels : tout l'historique, les manqués, les reçus ou les passés. */
export type CallsFilter = "all" | "missed" | "incoming" | "outgoing";
export const CALLS_FILTERS: readonly CallsFilter[] = ["all", "missed", "incoming", "outgoing"];

/** Un appel en cours : à la place de la section, dans une colonne à côté, ou dans sa fenêtre. */
export type CallView = "full" | "side" | "window";
export const CALL_VIEWS: readonly CallView[] = ["full", "side", "window"];

export type ConversationSort = "recent" | "alpha";
export type Theme = "dark" | "light";
export const PRESENCE_IDLE_MINUTES = [0, 1, 3, 5, 10, 15, 30, 60] as const;
export type PresenceIdleMinutes = (typeof PRESENCE_IDLE_MINUTES)[number];
/** Vue du calendrier : la semaine en colonnes, ou un seul jour. */
/** « week » : 7 jours ; « work_week » : lundi au vendredi, comme Teams ; « day » : un jour. */
export type CalendarView = "week" | "work_week" | "day";
/** Suppression dans une série : cette occurrence, elle et les suivantes, ou toute la série. */
export type CalendarDeleteScope = "this" | "following" | "all";
export type CalendarSource = "outlook" | "google" | "both";
export type GoogleCalendarStatus =
  /** `renewing` : un compte déjà connecté, dont Google redemande l'accord ; son agenda reste lu. */
  | { state: "connecting"; url: string; renewing?: boolean }
  | { state: "unconfigured" | "disconnected" | "connected"; error?: string | null };
/** Mails : l'onglet de la boîte, comme dans Outlook (Prioritaire, Autres), ou tout. */
export type MailFocus = "focused" | "other" | "all";
/**
 * Mails : le dossier ouvert. Les noms bien connus d'Outlook, les sous-dossiers de la boîte de
 * réception (`id:<Id>`), plus « starred » (les mails avec un indicateur, tous dossiers) et « all ».
 */
export type MailKnownFolder = "inbox" | "starred" | "drafts" | "sentitems" | "all" | "junkemail" | "archive" | "deleteditems";
export type MailSubFolderId = `id:${string}`;
export type MailFolder = MailKnownFolder | MailSubFolderId;
export const MAIL_FOLDERS: readonly MailKnownFolder[] = ["inbox", "starred", "drafts", "sentitems", "all", "junkemail", "archive", "deleteditems"];
export const MAIL_SUBFOLDER_RE = /^id:[A-Za-z0-9+/=_.-]{8,400}$/;
export const isMailSubFolder = (value: unknown): value is MailSubFolderId =>
  typeof value === "string" && MAIL_SUBFOLDER_RE.test(value);
/** Un sous-dossier de la boîte de réception Outlook. */
export type MailSubFolder = { id: MailSubFolderId; name: string; unread: number; total: number };
/** Non lus et total d'un dossier, quand Outlook les a donnés. */
export type MailFolderCounts = Partial<Record<MailFolder, { unread: number; total: number }>>;
/** D'où Trame lit les mails : « teams » = voie A (jeton de Teams), « outlook » = voie B (Outlook web). */
export type MailSource = "teams" | "outlook";
/** Vue d’Organigram : la liste alphabétique ou l’organigramme. */
export type EntourageView = "list" | "org";
/** Son des notifications Windows : « off » (muet) ou un son du système. */
export type NotificationSound = "off" | "Default" | "IM" | "Mail" | "Reminder" | "SMS";
export type UpdateNotificationSound = NotificationSound | "UpdateChime";
export const NOTIFICATION_SOUNDS: readonly NotificationSound[] = ["off", "Default", "IM", "Mail", "Reminder", "SMS"];
/** Minutes entre deux recherches de mise à jour pendant que Trame tourne (0 : au lancement seulement). */
export type UpdateCheckMinutes = 0 | 5 | 15 | 60 | 360;
export const UPDATE_CHECK_CHOICES: readonly UpdateCheckMinutes[] = [5, 15, 60, 360, 0];

/** Ouverture de pull requests GitHub (écriture). Coupée par défaut : tant qu'elle l'est,
 *  Trame ne fait que lire GitHub. Même activée, elle n'ajoute qu'une branche + un fichier
 *  + une PR brouillon, jamais de push sur la branche protégée, jamais d'écrasement. */
export interface GithubWriteSettings {
  enabled: boolean;
  allRepos: boolean;
  reposAllowlist: string[];
  pathTemplate: string;
  draft: boolean;
  /** Reflet de Réglages › Automatisations › Pull request du compte-rendu (même réglage). */
  autoReport: boolean;
  /** Dépôt présélectionné pour publier un compte-rendu quand rien ne le lie à un autre ("" : aucun). */
  defaultRepo: string;
}

/** Une réunion traitée par les comptes-rendus automatiques. */
export interface AutoReportRecord {
  meetingId: string;
  title: string;
  date: string | null;
  /** running | published | confirm | repo | review | stopped | blocked | already | error */
  status: string;
  message: string;
  at: string;
  url?: string;
  repo?: string;
  reportId?: string | null;
}

export interface MeetingReportTarget {
  repo: string;
  job: Omit<AutoReportRecord, "meetingId"> | null;
}

/** Une pull request ouverte pour publier un compte-rendu. */
export interface PublishedRef {
  url: string;
  number: number | null;
  draft: boolean;
  repo: string;
  path: string;
  htmlPath?: string;
  branch: string;
}

/** Un compte-rendu trouvé dans un dépôt, quel que soit son auteur : fichier daté, dossier daté (deck), ou ajouté par une PR ouverte. */
export interface RepoReport {
  repo: string;
  /** Fichier (le .md de préférence) ou dossier du compte-rendu dans le dépôt. */
  path: string;
  /** Jour du compte-rendu (ISO), lu dans son nom. */
  date: string;
  /** « core/2026-11-25-suivi-hexagone-10 » : dossier parent + nom, sans extension. */
  label: string;
  /** Page GitHub du fichier, du dossier, ou de la PR qui l'ajoute. */
  url: string;
  /** Titre du compte-rendu, lu seulement quand son nom ne dit que la date. */
  heading?: string;
  prNumber?: number | null;
  prUrl?: string;
  prDraft?: boolean;
  /** Rapprochement : sûr (un mot propre du titre dans le nom) ou probable (mots courants du dépôt). */
  sure?: boolean;
}

/** Compte-rendu d'une réunion dans les dépôts : celui qui lui correspond, et les autres du même jour. */
export interface MeetingReports {
  match: RepoReport | null;
  sameDay: RepoReport[];
}

export interface MeetingReportsIndex {
  /** Dépôts fouillés (associés aux réunions, puis listes de Réglages › GitHub). */
  repos: string[];
  results: Record<string, MeetingReports>;
  /** Pourquoi rien n'a été cherché (pas connecté, aucun dépôt). */
  reason: string;
}

/** Le compte-rendu est-il déjà sur le dépôt lié : fusionné (fichier) ou en attente (PR ouverte) ? */
export interface GithubReportState {
  /** Dépôt lié à la réunion, ou null si aucun lien sûr n'a pu être établi. */
  repo: string | null;
  path?: string;
  branch?: string;
  exists?: boolean;
  url?: string;
  prUrl?: string;
  prNumber?: number | null;
  prDraft?: boolean;
  reason?: string;
  /** Le lien réunion → dépôt est sûr (lien GitHub ou association mémorisée), pas une simple correspondance de nom. */
  repoConfident?: boolean;
  repoReason?: string;
}

/** Ce que publierait un « Publier sur GitHub » : dépôt cible, branche, chemin, état déjà-présent, blocage éventuel. */
/** Ce que disent les dépôts sur une question : extraits lus et leurs sources. */
export interface RepoAnswer {
  question: string;
  sources: { repo: string; path: string }[];
  excerpts: string;
}

export interface PublishPlan {
  /** Pourquoi le chemin diffère du modèle des réglages (dossier des comptes-rendus du dépôt). */
  pathReason?: string;
  reportId: string;
  writeEnabled: boolean;
  repo: string | null;
  repoReason: string;
  repoConfident: boolean;
  path: string;
  htmlPath?: string;
  branch: string;
  base: string;
  draft: boolean;
  /** Dépôts où l'utilisateur peut ouvrir une PR (à choisir si le lien n'est pas sûr). */
  repos: string[];
  state: GithubReportState | null;
  /** Pourquoi la publication est impossible pour l'instant (écriture coupée, pas connecté, droit manquant…). */
  blocked: string;
}

/** Période lue pour un résumé : les N derniers messages, ou une plage de temps. */
export type BriefRange = "messages" | "today" | "24h" | "7d" | "30d";

export interface SettingsPatch {
  onboarded?: boolean;
  brain?: Brain;
  models?: Partial<Settings["models"]>;
  github?: { enabled?: boolean; allRepos?: boolean; reposAllowlist?: string[]; knowledge?: boolean; write?: Partial<GithubWriteSettings> };
  safety?: Partial<Settings["safety"]>;
  brief?: Partial<Settings["brief"]>;
  followUps?: Partial<Settings["followUps"]>;
  meetingBrief?: Partial<Settings["meetingBrief"]>;
  archive?: Partial<Settings["archive"]>;
  telemetry?: Partial<Settings["telemetry"]>;
  mcp?: { enabled?: boolean; regenerateToken?: boolean; allowSend?: boolean; lan?: boolean; remoteServers?: RemoteMcpServer[] } & McpAgentPatch;
  labs?: Partial<Settings["labs"]>;
  reports?: Partial<Settings["reports"]>;
  ui?: Partial<Settings["ui"]>;
  teamsWeb?: { typing?: boolean };
  automations?: AutomationPatch;
}

export type GithubKind = "pr" | "issue" | "commit";
export type GithubState = "open" | "closed" | "merged";

export interface BriefGithubItem {
  kind: GithubKind;
  repo: string;
  number: number | null;
  title: string;
  state: GithubState | null;
  url: string;
  why: string;
  /** Début de la description en texte simple (infobulle d'un lien), "" sinon. */
  summary?: string;
  author?: string;
  labels?: string[];
  /** Dernière mise à jour (ISO), null si inconnue. */
  updatedAt?: string | null;
  /** Couleur GitHub de chaque étiquette (hex sans #, "" si inconnue), dans l'ordre de `labels`. */
  labelColors?: string[];
  /** PR ouverte en brouillon. */
  draft?: boolean;
  /** Issue fermée : "completed", "not_planned" ou "duplicate" ; "" sinon. */
  stateReason?: string;
}

export interface JiraLinkItem {
  key: string;
  project: string;
  title: string;
  summary: string;
  status: string;
  statusCategory: string;
  author: string;
  labels: string[];
  updatedAt: string | null;
}

export interface Brief {
  threadId: string;
  displayName: string;
  generatedAt: string;
  summary: string;
  openPoints: string[];
  topics: string[];
  githubEnabled: boolean;
  github: BriefGithubItem[];
  sources: { messages: number; reposSearched: number; range: BriefRange };
}

/** Le petit jeu de réactions de Teams. */
/** Clé de réaction de Teams : les six rapides, ou tout emoji (« 1f44f_clappinghands »). */
export type Reaction = string;
/** Une réaction sur un message : combien l'ont mise, et si tu en fais partie. */
export interface ReactionCount {
  key: Reaction;
  /** L'emoji déduit de la clé par le moteur ; "" pour une émoticône propre à l'organisation. */
  emoji: string;
  count: number;
  mine: boolean;
  /** Les autres qui ont réagi, nommés quand Teams les donne (peut être plus court que count). */
  people?: string[];
}
/** Les personnes d'une réaction, avec un décompte quand Teams ne fournit pas tous les noms. */
export const reactionPeople = (t: ReactionCount): string[] => {
  const people = t.people ?? [];
  if (!people.length) {
    const who = t.mine ? (t.count > 1 ? `Toi et ${t.count - 1} autre${t.count > 2 ? "s" : ""}` : "Toi") : `${t.count} personne${t.count > 1 ? "s" : ""}`;
    return [who];
  }
  const names = [...(t.mine ? ["Toi"] : []), ...people];
  const rest = t.count - names.length;
  if (rest > 0) names.push(`et ${rest} autre${rest > 1 ? "s" : ""}`);
  return names;
};
export const REACTIONS: { key: Reaction; emoji: string; label: string }[] = [
  { key: "like", emoji: "👍", label: "J'aime" },
  { key: "heart", emoji: "❤️", label: "Cœur" },
  { key: "laugh", emoji: "😆", label: "Rigole" },
  { key: "surprised", emoji: "😮", label: "Surpris" },
  { key: "sad", emoji: "😢", label: "Triste" },
  { key: "angry", emoji: "😡", label: "En colère" },
];

/** Ce qu'on montre d'une réaction : son emoji, sinon sa clé (émoticône de l'organisation). */
export const reactionGlyph = (key: Reaction, emoji?: string) =>
  emoji || REACTIONS.find((r) => r.key === key)?.emoji || `:${key}:`;

/** L'image que Teams sert pour une émoticône sans équivalent Unicode (« launch », « faceinclouds »…) ;
 *  une clé inconnue du CDN y répond 404, l'interface retombe alors sur reactionGlyph. */
export const teamsEmoticonUrl = (key: Reaction) =>
  `https://statics.teams.cdn.office.net/evergreen-assets/personal-expressions/v2/assets/emoticons/${encodeURIComponent(key)}/default/30_f.png`;

export interface ThreadMessage {
  /** Identifiant du message dans Teams, quand le pilote le connaît. */
  id?: string | null;
  sender: string;
  text: string;
  at: string;
  mine: boolean;
  /** Réactions que tu as mises sur ce message. */
  reactions?: Reaction[];
  /** Toutes les réactions du message (les tiennes et celles des autres), quand Teams les donne. */
  reaction_counts?: ReactionCount[];
  /** Pièces jointes reçues : fichiers (nom, lien) et images (aperçu). */
  files?: ReceivedFile[];
  images?: ReceivedImage[];
  /** Message auquel celui-ci répond (affiché en citation). */
  replyTo?: MessageRef | null;
  /** Tes messages : true « Vu », false « Envoyé », absent ou null si Teams ne le dit pas. */
  seen?: boolean | null;
  /** Message supprimé : Teams n'en montre plus que « Ce message a été supprimé. » */
  deleted?: boolean;
  /** Liens du texte dont le texte n'est pas l'adresse (« [ALL-141] Recherche identité - Jira »). */
  links?: MessageLink[];
  /** Cartes d'aperçu sous le message (Jira, GitHub, un site), résumées. */
  cards?: LinkCard[];
  /** Message cité par cette réponse (« Répondre » dans Teams), lu dans Teams. */
  quote?: MessageQuote | null;
  /** Message transféré (« Transférer » dans Teams) : auteur et heure du message d'origine. */
  forward?: MessageForward | null;
  /** Personnes mentionnées (@nom), telles qu'elles apparaissent dans le texte. */
  mentions?: string[];
  /** Modifié par son auteur après l'envoi (« Modifié » dans Teams). */
  edited?: boolean;
  /** Marqué « Important » ou « Urgent » par son auteur dans Teams. */
  importance?: "high" | "urgent" | null;
  /** Canal : id de la publication à laquelle ce message répond (absent pour une publication). */
  thread_root?: string | null;
  /** Ajouté par l'interface à l'envoi, en attendant que Teams rende le message. */
  local?: boolean;
  /** Message envoyé d'ici dont l'issue n'est pas encore sûre : en cours, refusé, ou peut-être
   *  parti. Absent : parti, Teams ne l'a pas encore rendu. */
  sendState?: "sending" | "failed" | "uncertain";
  /** Repère de cet envoi local, pour Réessayer / Remettre dans la zone de saisie / Retirer. */
  sendId?: string;
  /** Pourquoi l'envoi a échoué, tel que le moteur l'a dit. */
  sendError?: string;
}

/** L'origine d'un message transféré, telle que Teams l'affiche en tête : auteur, heure. */
export interface MessageForward {
  sender: string;
  at: string;
  /** Id Teams du message d'origine, et conversation de Trame où il se trouve, quand Teams les dit. */
  id?: string | null;
  thread_id?: string | null;
}

/** Le message cité au-dessus d'une réponse : auteur, heure telle que Teams l'affiche, extrait. */
export interface MessageQuote {
  /** Id Teams du message cité, quand Teams le donne : un clic sur la citation y mène. */
  id?: string | null;
  sender: string;
  at: string;
  text: string;
}

/** Un lien du texte d'un message : son texte tel qu'affiché, son adresse (http/https). */
export interface MessageLink {
  text: string;
  url: string;
}

/** Une carte d'aperçu résumée : source, titre, adresse (peut manquer), quelques champs. */
export interface LinkCard {
  source: string;
  title: string;
  url: string;
  fields: string[];
}

/** Réunion d'une conversation de réunion : son lien (ouvert dans Teams) et si elle est en cours. */
export interface MeetingLink {
  url: string;
  live: boolean;
}

/** Activité d'une conversation, lue dans la liste que Trame interroge déjà. */
export interface ThreadActivity {
  /** Quelqu'un est en train d'écrire. */
  typing: boolean;
  /** « Ana est en train d'écrire », seulement pour la conversation ouverte dans la fenêtre Teams de Trame. */
  typingText: string | null;
  /** Ton dernier message vu, en direct ; null si la fenêtre Teams de Trame montre une autre conversation. */
  seen: boolean | null;
  /** Compteur d'indices « accusé de lecture » de Teams pour cette conversation : quand il change,
   *  les accusés sont relus (jamais à intervalle fixe). */
  receiptsRev?: number;
}

/** Un message trouvé : dans l'historique déjà lu par Trame, ou par la recherche de Teams. */
export interface MessageHit {
  /** null : conversation que Trame ne sait pas relier à sa liste (recherche de Teams). */
  threadId: string | null;
  conversation: string;
  sender: string;
  at: string;
  mine: boolean;
  text: string;
  /** Extrait sur une ligne, `match` y situe la correspondance [début, fin) ; null quand
   *  Teams a trouvé le message sans ces mots exacts (formes voisines). */
  excerpt: string;
  match: [number, number] | null;
  links?: MessageLink[];
  /** Id Teams du message, quand la recherche le donne (ou pour un message enregistré, épinglé,
   *  une ligne d'activité) : la discussion s'ouvre alors sur lui, avec ce qui l'entoure. */
  messageId?: string | null;
}

/** Jusqu'où va la recherche : messages lus par le moteur depuis son démarrage. */
export interface SearchScope {
  conversations: number;
  messages: number;
  /** Date ISO du démarrage du moteur (ou de sa réinitialisation). */
  since: string;
}
/** Un message précis du fil, cible d'une réaction ou d'une réponse. */
export type MessageRef = Pick<ThreadMessage, "id" | "sender" | "text" | "at">;

/** Une personne de l'entourage, telle que Trame la décrit au cerveau. */
export interface Person {
  name: string;
  aliases: string[];
  role: string | null;
  team: string | null;
  manager: string | null;
  relation: string | null;
  tone: string | null;
  note: string | null;
}

/** Une suggestion de « Nouvelle conversation » : l'entourage d'abord, puis la recherche de Teams. */
export interface PersonSuggestion {
  name: string;
  role: string | null;
  team: string | null;
  manager: string | null;
  source: "entourage" | "teams";
  /** Conversation privée déjà dans la liste, s'il y en a une. */
  threadId: string | null;
}

export interface PeopleSearch {
  people: PersonSuggestion[];
  /** Le pilote Teams sait démarrer une conversation. */
  canStart: boolean;
  /** Le pilote Teams sait chercher des personnes au-delà de l'entourage. */
  teamsSearch: boolean;
  /** Pourquoi le pilote ne peut pas démarrer de conversation. */
  unsupported: string | null;
  /** La recherche dans Teams a échoué : seul l'entourage est proposé. */
  teamsError: string | null;
}

export interface PeopleSummary {
  loaded: boolean;
  count: number;
  source: string | null;
  generatedAt: string | null;
}

export interface ClaudeStatus {
  installed: boolean;
  loggedIn: boolean;
  account: string | null;
  plan: string | null;
  loginPending: boolean;
  loginUrl: string | null;
}

export interface GithubStatus {
  installed: boolean;
  loggedIn: boolean;
  account: string | null;
  scopes: string[];
  ssoBlocked: string[];
  loginPending: boolean;
  loginResult?: "ok" | "failed" | null;
  loginError?: string | null;
}

export interface GithubLogin {
  code: string;
  verificationUrl: string;
}

/** Vérification des faits d'un message avant envoi : lecture seule, n'envoie rien. */
export type FactVerdict = "contredit" | "non_verifiable" | "ok";
export interface FactClaim {
  /** Passage du message, tel quel : la correction le remplace. */
  excerpt: string;
  verdict: FactVerdict;
  /** Source citée : message du fil, fiche de l'entourage ou GitHub. */
  source: string;
  fix: string | null;
}
export interface FactCheck {
  threadId: string;
  checkedAt: string;
  claims: FactClaim[];
  sources: { messages: number; people: number; github: number };
}

/** Fichier joint à un message reçu ; `url` vide : à ouvrir dans Teams. */
export interface ReceivedFile {
  name: string;
  url: string;
  /** Lien de partage, quand `url` est l'adresse directe du fichier : c'est lui qui s'ouvre dans le navigateur. */
  share?: string;
  /** « video » : lue dans Trame (lien de partage résolu en téléchargement direct). */
  kind?: "video" | "";
}

/** Téléchargement direct d'un fichier reçu : adresse pré-signée par SharePoint pour ce
 *  fichier seul, valable environ une heure. Jamais enregistrée. */
export interface FileLink {
  name: string;
  size: number;
  mime: string;
  url: string;
}

/** Image d'un message reçu ; `data` absent quand Teams ne l'affichait pas à la lecture. */
export interface ReceivedImage {
  data: string | null;
  width: number;
  height: number;
}

/** Ce que le pilote Teams permet pour les pièces jointes, et les limites affichées. */
export interface AttachmentLimits {
  canAttach: boolean;
  /** Pourquoi « Joindre » est désactivé (pilote sans pièces jointes). */
  unsupported: string | null;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

/** Un fichier choisi par l'utilisateur, prêt à partir avec le message (contenu en base64). */
export interface PendingFile {
  id: string;
  name: string;
  size: number;
  type: string;
  data: string;
  /** Aperçu affichable tout de suite (URL du fichier choisi), avant que ses octets soient lus. */
  url?: string;
}

/** Une étape d'une action suivie dans le panneau Réflexion : étape de Trame, réflexion du modèle, ou échec. */
export interface ReflectionStep {
  /** Millisecondes depuis le début de l'action. */
  atMs: number;
  kind: "step" | "thinking" | "error";
  text: string;
}

export type ReflectionAction = "correct" | "check" | "suggest" | "report" | "mail";

/** Ce que fait le modèle pendant une action de la zone de réponse. Reste local : jamais envoyé dans Teams. */
export interface ReflectionRun {
  id: string;
  requestId?: string;
  action: ReflectionAction | string;
  title: string;
  threadId: string | null;
  conversation: string | null;
  provider: string;
  model: string;
  startedAt: string;
  status: "running" | "done" | "error" | "cancelled";
  steps: ReflectionStep[];
  result: string;
  durationMs: number | null;
  /** Le cerveau a transmis le texte de sa réflexion (sinon : étapes de Trame seulement). */
  reasoning: boolean;
  /** Skills dont le texte a été donné au modèle pendant l'action. */
  skills?: string[];
  rev: number;
}

/** Un skill d'agent (dossier avec SKILL.md) que Trame peut proposer au cerveau. */
export interface SkillInfo {
  name: string;
  description: string;
  /** « Trame », le dossier partagé (~/.agents/skills…) ou « git <url> ». */
  source: string;
  path: string;
  version: string;
  size: number;
  enabled: boolean;
  /** Le skill contient des scripts : Trame ne les exécute jamais. */
  hasScripts: boolean;
  scripts: string[];
  references: string[];
}

export interface SkillsSummary {
  ownDir: string;
  dirs: string[];
  /** Dépôts git, avec leur dernière mise à jour de la session (syncedAt en secondes Unix, null avant la première). */
  repos: { url: string; branch: string; commit?: string; syncedAt?: number | null; error?: string }[];
  /** Mise à jour automatique des dépôts, en heures (0 = à la main seulement). */
  autoUpdateHours?: number;
  sources: { label: string; path: string; exists: boolean; defaultOn: boolean }[];
  skills: SkillInfo[];
  ignored: { folder: string; source: string; reason: string }[];
  limits: { skillKb: number; fileKb: number; maxActive: number };
}

/** Une réunion Teams terminée (carte « récapitulatif » d'une conversation de réunion). */
export interface Meeting {
  /** Conversation de réunion + carte : ce que le moteur demande pour la transcription. */
  meetingId: string;
  threadId: string;
  mid: string;
  title: string;
  /** Créneau tel que Teams l'écrit (« mardi 24 novembre 2026 11:00 - 11:45 »). */
  when: string;
  /** Date ISO, si le créneau a pu être lu. */
  date: string | null;
  /** Début et fin « HH:MM », si le créneau a des heures lisibles. */
  start: string | null;
  end: string | null;
  chat: string;
  /** Connu une fois la transcription relue (propriétaire de l'enregistrement). */
  organizer: string;
  transcript: boolean;
  /** Le .vtt déjà enregistré dans le dossier des transcriptions, s'il y est. */
  saved: { path: string; name: string } | null;
}

/** Une personne d'un mail : nom affiché et adresse. */
export interface MailPerson {
  name: string;
  address: string;
}

/** Un mail de la boîte Outlook, lu sur Graph dans la page Teams (lecture seule). */
export interface MailMessage {
  id: string;
  conversationId: string;
  subject: string;
  from: MailPerson;
  to: MailPerson[];
  cc: MailPerson[];
  /** Répondre à (Reply-To) : quand il y en a, c'est là que part la réponse, pas chez l'expéditeur. */
  replyTo: MailPerson[];
  /** Date de réception (UTC, ISO) ; null si Graph ne l'a pas donnée. */
  received: Date | null;
  read: boolean;
  preview: string;
  attachments: boolean;
  importance: "low" | "normal" | "high";
  /** Boîte Prioritaire (sinon Autres). */
  focused: boolean;
  /** normal, personal, private, confidential ; toute autre valeur (unknown, vide) se traite comme confidentielle. */
  sensitivity: string;
  draft: boolean;
  /** Indicateur de suivi posé dans Outlook. */
  flagged: boolean;
  /** Le mail dans Outlook web (vide si Outlook ne l'a pas donné). */
  webLink: string;
  /** Le texte propre à ce mail (sans la citation des précédents) : seulement dans un fil. */
  body: string;
  /** Corps HTML brut du même mail, réservé au volet de lecture. */
  bodyHtml?: string;
  /** Les images que ce corps HTML insère par `cid:` (clé en minuscules, sans « cid: »), en data URL. */
  inlineImages?: Record<string, string>;
  /**
   * Ses pièces jointes (noms et tailles, jamais le contenu) : seulement dans un fil, et seulement
   * quand Graph les a données. Absent avec `attachments` vrai : à ouvrir dans Outlook.
   */
  files?: MailAttachment[];
  /** Une invitation de réunion (ou son annulation, ou une réponse reçue) : absent pour un mail ordinaire. */
  meeting?: MailMeeting;
  /** Les réactions emoji posées sur ce mail dans Outlook (seulement dans un fil). */
  reaction_counts?: ReactionCount[];
}

/** Un brouillon Outlook ouvert pour être modifié. */
export interface MailDraft {
  id: string;
  /** Peut changer quand l'objet change. */
  conversationId: string;
  /** Version lue : un enregistrement est refusé si le brouillon a changé dans Outlook depuis. */
  revision: string;
  to: MailPerson[];
  cc: MailPerson[];
  bcc: MailPerson[];
  subject: string;
  /** Le texte de l'utilisateur en Markdown, sans la signature ni l'échange cité. */
  text: string;
  /** Le corps entier, signature et échange cité compris : l'aperçu avant l'envoi. */
  bodyHtml: string;
  /** null : Outlook n'a pas donné la liste. */
  files: MailAttachment[] | null;
  /** Le texte porte une image ou un tableau que le Markdown ne garde pas. */
  formattingLost: boolean;
  signature: boolean;
  quote: boolean;
  webLink: string;
}

/** Les 6 réactions emoji prises en charge par Outlook sur un mail. */
export type MailReactionKey = "like" | "heart" | "celebrate" | "laugh" | "surprised" | "sad";
export const MAIL_REACTIONS: { key: MailReactionKey; emoji: string; label: string }[] = [
  { key: "like", emoji: "👍", label: "J'aime" },
  { key: "heart", emoji: "❤️", label: "Cœur" },
  { key: "celebrate", emoji: "🎉", label: "Bravo" },
  { key: "laugh", emoji: "😆", label: "Rigole" },
  { key: "surprised", emoji: "😮", label: "Surpris" },
  { key: "sad", emoji: "😢", label: "Triste" },
];

/** Ma réponse à une invitation. `organizer` : c'est moi qui l'organise. */
export type MeetingResponse = "none" | "organizer" | "accepted" | "tentative" | "declined";
/** Ce que je peux répondre à une invitation. */
export type MeetingAnswer = "accept" | "tentative" | "decline";

/** Une catégorie du carnet Outlook et sa couleur prédéfinie (preset0 à preset24, ou none). */
export interface CalendarCategory {
  name: string;
  color: string;
}

/** « Nouvelle réunion » : ce que le calendrier demande de créer. Instants UTC (« …Z »). */
export interface NewCalendarEvent {
  subject: string;
  start: string;
  end: string;
  attendees: { address: string; name?: string; optional?: boolean }[];
  online: boolean;
  private: boolean;
  categories: string[];
  location: string;
  text: string;
}

/** Modifier une réunion que j'organise : seuls les champs présents changent. */
export interface CalendarEventUpdate {
  eventId: string;
  subject?: string;
  /** Instants UTC, « AAAA-MM-JJTHH:MM:SSZ ». */
  start?: string;
  end?: string;
  location?: string;
  addAttendees: { address: string; name?: string; optional?: boolean }[];
  /** Par nom affiché : l'agenda ne montre jamais les adresses. */
  removeAttendees: string[];
  /** Le titre actuel, pour le journal. */
  label?: string;
}

/** Une réunion vue dans un mail (voie B, Outlook web), d'après l'événement lié de l'agenda. */
export interface MailMeeting {
  /** request : invitation (ou mise à jour) ; cancelled : annulation ; accepted, tentative, declined : réponse reçue. */
  kind: "request" | "cancelled" | "accepted" | "tentative" | "declined" | "other";
  /** Le reste n'est là que si Outlook a rendu l'événement lié. */
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  location: string;
  organizer: MailPerson | null;
  response: MeetingResponse;
  responseRequested: boolean;
  cancelled: boolean;
  /** free, tentative, busy, oof, workingelsewhere : comment le créneau apparaît dans mon agenda. */
  showAs: string;
  recurring: boolean;
  /** Le lien Teams pour rejoindre (vide sinon). */
  joinUrl: string;
  /** L'événement dans le calendrier d'Outlook web (vide sinon). */
  eventWebLink: string;
  /** Mes autres événements occupés sur ce créneau ; null : inconnu (passé, annulé, non lu). */
  conflicts: number | null;
  /** Volet de lecture : mes événements du jour autour du créneau (l'invitation marquée `self`). */
  agenda?: MeetingAgendaItem[];
}

/** Un événement de mon agenda autour d'une invitation. */
export interface MeetingAgendaItem {
  subject: string;
  start: Date;
  end: Date;
  showAs: string;
  cancelled: boolean;
  self: boolean;
}

/** Une pièce jointe d'un mail. `kind` : file (téléchargeable), item (mail joint), reference (lien OneDrive), other. */
export interface MailAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  kind: "file" | "item" | "reference" | "other";
}

/** Un événement de l'agenda Teams sur un jour (découpé par jour, heure locale). */
export interface CalendarEvent {
  source?: "outlook" | "google";
  /** Unique par jour : un événement qui passe minuit a un morceau par jour. */
  id: string;
  eventId: string;
  title: string;
  date: string;
  /** « HH:MM » ; null pour un événement sur la journée. */
  start: string | null;
  end: string | null;
  allDay: boolean;
  /** free, tentative, busy, oof (absent), workingElsewhere. */
  showAs: string;
  private: boolean;
  categories: string[];
  /** Réunion Teams (lien pour la rejoindre). */
  online: boolean;
  /** Conversation Teams de la réunion (« 19:meeting_… », ou le canal). */
  chatId: string;
  /** thread_id de Trame de la conversation de réunion (« title-19:meeting_… »), sinon "". */
  threadId: string;
  joinUrl: string;
  organizer: string;
  location: string;
  recurring: boolean;
  /** Ma réponse à l'invitation : accepted, tentative, declined, pending (sans réponse), organizer, ou "". */
  response: string;
  /** Annulée par l'organisateur : gardée, barrée, comme dans Teams. */
  cancelled: boolean;
  started: boolean;
  ended: boolean;
  /** Les participants (sans salle), bornés ; `attendeesTotal` dit combien il y en a en tout. */
  attendees: CalendarAttendee[];
  attendeesTotal: number;
}

/** Un participant d'une réunion de l'agenda : son nom et sa réponse, jamais son adresse. */
export interface CalendarAttendee {
  name: string;
  /** accepted, tentative, declined, pending (pas de réponse), organizer. */
  response: string;
  optional: boolean;
}

/** Une transcription enregistrée en .vtt sur le poste. */
export interface SavedTranscript {
  path: string;
  name: string;
  directory: string;
  cues: number;
  speakers: string[];
  /** Faux si la liste n'a pas pu être relue jusqu'au bout. */
  complete: boolean;
  organizer: string;
}

/** Un tour de l'échange d'un compte-rendu : le cerveau (avec le prompt exact envoyé), l'utilisateur,
 *  ou Trame (une étape ouverte, ce qui a été créé). */
export interface ReportTurn {
  role: "assistant" | "user" | "trame";
  text: string;
  at: string;
  /** Question posée à l'utilisateur (le compte-rendu attend sa réponse). */
  question: string;
  options: string[];
  /** Compte-rendu (Markdown) rendu à ce tour. */
  report: string;
  /** Le prompt envoyé au cerveau pour ce tour, mot pour mot. */
  prompt: string;
  /** Action du panneau Réflexion de ce tour. */
  runId: string;
}

/** Un compte-rendu de réunion : un skill appliqué à une transcription .vtt, en plusieurs tours. */
export interface ReportSession {
  id: string;
  title: string;
  meetingId: string;
  skill: string;
  skillSource: string;
  vttPath: string;
  vttChars: number;
  cues: number;
  provider: string;
  model: string;
  status: "running" | "waiting" | "done" | "error" | "cancelled";
  turns: ReportTurn[];
  report: string;
  error: string;
  savedPath: string;
  runId: string;
  /** Le prompt en cours d'envoi (pendant que le cerveau travaille). */
  pendingPrompt: string;
  /** Pull request ouverte pour ce compte-rendu (null tant qu'il n'est pas publié sur GitHub). */
  published: PublishedRef | null;
  startedAt: string;
  rev: number;
  references: string[];
  /** Étape du skill en cours : le compte-rendu, puis les issues de suivi, puis les règles métier. */
  phase: ReportPhase;
  /** Dépôt des suites (issues, règles) choisi par l'utilisateur. */
  followupRepo: string;
  /** Rédigé avec la consigne de format de l'utilisateur (Réglages › GitHub). */
  customFormat: boolean;
  issues: IssueProposal[];
  rules: RuleProposal[];
}

export type ReportPhase = "report" | "issues" | "rules";

/** Une issue de suivi proposée par le cerveau ; rien n'est créé sans case cochée et clic. */
export interface IssueProposal {
  key: string;
  title: string;
  body: string;
  kind: "task" | "bug";
  labels: string[];
  source: string;
  status: "proposed" | "duplicate" | "created" | "error";
  url: string;
  number: number | null;
  message: string;
  duplicate: { number: number; url: string; title: string } | null;
}

/** Une règle métier proposée, écrite en brouillon dans docs/domain/ sur la branche de la PR du compte-rendu. */
export interface RuleProposal {
  key: string;
  ruleId: string;
  title: string;
  file: string;
  block: string;
  context: string;
  severity: string;
  header: string;
  status: "proposed" | "written" | "error";
  url: string;
  message: string;
  newFile: boolean;
}

export type MailCalendarEvent = {
  subject: string;
  start: string;
  end: string;
  location: string;
  all_day: boolean;
};

export type MailCalendarAction = {
  id: string;
  action: "create" | "update" | "delete";
  previous: MailCalendarEvent | null;
  proposed: MailCalendarEvent | null;
  default_duration: boolean;
  meeting: boolean;
};
