from __future__ import annotations
import copy
import re
import secrets
import time
from typing import Annotated, Literal, Optional, get_args

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

BrainName = Literal["claude", "copilot"]
Effort = Literal["", "low", "medium", "high", "xhigh", "max"]
# Période lue pour un résumé : les N derniers messages, ou une plage de temps.
BriefRange = Literal["messages", "today", "24h", "7d", "30d"]
BRIEF_RANGES: tuple[str, ...] = ("messages", "today", "24h", "7d", "30d")
# A model is passed as a command-line value: alias or full name only, never an option.
_MODEL = re.compile(r"^(|[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,79})$")


def _model(v: object) -> str:
    v = str(v or "").strip()
    if not _MODEL.match(v):
        raise ValueError("nom de modèle invalide (lettres, chiffres, . _ - : [ ])")
    return v


class ModelSettings(BaseModel):
    """Haiku by default for Claude: fast and enough for short Teams replies. Empty keeps
    the CLI's own default (the user's Claude Code / Copilot setting)."""
    claude_model: str = "haiku"
    claude_effort: Effort = ""
    copilot_model: str = "gpt-6-luna"
    copilot_effort: Effort = "low"

    @field_validator("claude_model", "copilot_model", mode="before")
    @classmethod
    def _check(cls, v):
        return _model(v)


# Where a published meeting report lands, and the branch it rides in on. {date} is the
# meeting day (ISO), {slug} the de-accented title; the file is always a new .md.
DEFAULT_PATH_TEMPLATE = "docs/comptes-rendus/{date}-{slug}.md"
# The repo preselected in the publish dialog when nothing ties the meeting to another one
# (a remembered mapping or a GitHub link in the transcript). "" = no default.
DEFAULT_REPORT_REPO = "Dedalus-ERP-PAS/alliage"
_REPO_NAME_RE = re.compile(r"^[\w.-]+/[\w.-]+$")


def _clean_repos(v: list[str]) -> list[str]:
    out: list[str] = []
    for r in v:
        r = str(r or "").strip()
        if r and r not in out:
            out.append(r)
    return out


class GithubWriteSettings(BaseModel):
    """Opening pull requests on GitHub. Off by default: until the user turns it on, Trame
    only ever reads GitHub. Even on, it only adds a branch + a new file + a draft PR —
    never a push to a protected branch, never an overwrite, never a merge."""
    enabled: bool = False
    all_repos: bool = False
    repos_allowlist: list[str] = Field(default_factory=list)
    path_template: str = DEFAULT_PATH_TEMPLATE
    draft: bool = True
    # After a meeting with a transcript: fetch it, write the report with the meeting-report
    # skill, check it, and open a draft PR in the repo it belongs to. Off until turned on.
    auto_report: bool = False
    default_repo: str = DEFAULT_REPORT_REPO

    @field_validator("repos_allowlist")
    @classmethod
    def _repos(cls, v: list[str]) -> list[str]:
        return _clean_repos(v)

    @field_validator("default_repo")
    @classmethod
    def _default_repo(cls, v: str) -> str:
        v = str(v or "").strip()
        if v and not _REPO_NAME_RE.match(v):
            raise ValueError("dépôt par défaut invalide (attendu : organisation/dépôt)")
        return v

    @field_validator("path_template")
    @classmethod
    def _template(cls, v: str) -> str:
        v = str(v or "").strip().lstrip("/")
        if not v:
            return DEFAULT_PATH_TEMPLATE
        if ".." in v.split("/") or "\\" in v or "{slug}" not in v:
            raise ValueError("chemin invalide : relatif, sans « .. », avec {slug} et terminé par .md")
        if not v.lower().endswith(".md"):
            raise ValueError("le chemin doit se terminer par .md")
        return v


class GithubSettings(BaseModel):
    enabled: bool
    all_repos: bool
    # Repos read when all_repos is off (PR / issue facts, documentation and code).
    repos_allowlist: list[str] = Field(default_factory=list)
    # Ground replies in what the repos' documentation and code say.
    knowledge: bool = True
    write: GithubWriteSettings = GithubWriteSettings()

    @field_validator("repos_allowlist")
    @classmethod
    def _repos(cls, v: list[str]) -> list[str]:
        return _clean_repos(v)


class SafetySettings(BaseModel):
    auto_pause_on_screen_share: bool
    selftest_gate: bool
    countdown_seconds: int = Field(ge=0, le=60)
    never_auto_send_if_message_contains: list[str]
    # 🤖 at the end of every message sent without a click (Auto mode).
    mark_auto_replies: bool = True
    # Auto mode guards: at most N automatic replies per hour and conversation (0: no
    # cap), no automatic reply during quiet hours (may cross midnight) nor on weekends.
    auto_max_per_hour: int = Field(default=5, ge=0, le=60)
    auto_quiet_hours: bool = False
    auto_quiet_from: str = Field(default="19:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    auto_quiet_to: str = Field(default="08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    auto_weekends: bool = True

    @field_validator("never_auto_send_if_message_contains")
    @classmethod
    def _clean(cls, v: list[str]) -> list[str]:
        return [t.strip() for t in v if t.strip()]


class BriefSettings(BaseModel):
    enabled: bool
    last_messages: int = Field(ge=10, le=100)
    range: BriefRange = "messages"


class FollowUpSettings(BaseModel):
    """Relances : proposer de relancer une question restée sans réponse depuis
    delay_hours heures ouvrées (samedi et dimanche non comptés)."""
    enabled: bool = True
    delay_hours: int = Field(default=24, ge=1, le=168)


class MeetingBriefSettings(BaseModel):
    """Fiche avant réunion : reprendre le dernier compte-rendu de la série. `enabled` montre
    la fiche (Calendrier, Réunions, MCP) ; `auto` la prépare d'office `lead_minutes` avant une
    réunion Teams à plusieurs qui a déjà de la matière, et le signale par une notification."""
    enabled: bool = True
    auto: bool = True
    lead_minutes: int = Field(default=60, ge=10, le=240)


def _meeting_brief(value: object) -> MeetingBriefSettings:
    mb = value if isinstance(value, dict) else {}
    return MeetingBriefSettings(enabled=mb.get("enabled") is not False, auto=mb.get("auto") is not False,
                                lead_minutes=_int(mb.get("lead_minutes", 60), 60, 10, 240))


def follow_up_delay(f: dict) -> int:
    return _int((f or {}).get("delay_hours", 24), 24, 1, 168)


class ArchiveSettings(BaseModel):
    """Archivage automatique des conversations sans activité depuis after_days jours
    (0 : jamais), et masquage dans Teams par le service de chat de Teams (désactivé par défaut)."""
    after_days: int = Field(default=0, ge=0, le=365)
    hide_in_teams: bool = False


def archive_after(a: dict) -> int:
    days = _int((a or {}).get("after_days", 0), 0, 0, 365)
    return days


class TelemetrySettings(BaseModel):
    enabled: bool = False
    endpoint: str = Field(default="", max_length=300)
    include_content: bool = False

    @field_validator("endpoint")
    @classmethod
    def _url(cls, v: str) -> str:
        v = v.strip()
        if v and not re.match(r"^https?://[^\s]+$", v):
            raise ValueError("URL OTLP/HTTP attendue (http://… ou https://…), ou vide pour un fichier local")
        return v


class RemoteMcpServer(BaseModel):
    id: str
    name: str
    url: str
    transport: Literal["lan", "tunnel", "direct"] = "lan"
    last_synced_at: Optional[float] = None
    last_status: Literal["online", "standby", "offline"] = "standby"
    teams_authenticated: bool = False
    outlook_authenticated: bool = False


MCP_ACCESS = ("read", "prepare", "send")
MAX_MCP_AGENTS = 20


class McpScope(BaseModel):
    """La portée facultative d'une clé : une seule discussion (thread_id) ou une seule réunion
    (meeting_id, avec les autres occurrences de sa série en lecture du détail)."""
    kind: Literal["conversation", "meeting"]
    id: str = Field(min_length=1, max_length=700)
    label: str = Field(default="", max_length=200)


class McpAgent(BaseModel):
    """Un assistant et sa propre clé : ses droits se règlent, et se retirent, sans toucher aux autres."""
    id: str = Field(min_length=1)
    name: str
    token: str = Field(min_length=16)
    access: Literal["read", "prepare", "send"] = "read"
    created_at: Optional[float] = None
    # Absente : tout Trame. Une portée illisible rend l'assistant illisible, donc sans accès.
    scope: Optional[McpScope] = None


class McpSettings(BaseModel):
    enabled: bool = False
    token: str = ""
    allow_send: bool = False
    # Reachable from the local network (private addresses, /mcp only), not just this machine.
    lan: bool = False
    remote_servers: list[RemoteMcpServer] = Field(default_factory=list)
    agents: list[McpAgent] = Field(default_factory=list)


class TeamsWebSettings(BaseModel):
    enabled: bool = True
    # Client temps réel de Trame (Trouter) dans la page Teams : un message est relu dès que Teams
    # le signale. Désactivé : l'écoute passive et la relecture périodique restent seules.
    realtime: bool = True
    # Pièces jointes envoyées par les services plutôt que par la page (docs/teams-web-api.md, § 21).
    # Activées par défaut (auto-test image et fichier réussi sur un vrai Teams le 18/12/2026) ; la
    # page reste le repli quand aucun message n'est parti.
    # `attachments_api` : la voie entière (images dans le corps du message).
    # `files_api` : en plus, les fichiers par OneDrive.
    attachments_api: bool = True
    files_api: bool = True
    # « En train d'écrire » : quand tu écris dans la zone de saisie de Trame, Teams le montre à
    # tes interlocuteurs, comme son propre client (qui n'a pas d'interrupteur pour cela).
    typing: bool = True


class LabsSettings(BaseModel):
    """Réglages › Labs : fonctionnalités expérimentales, toutes désactivées par défaut.
    Les données de présence (`labs.json`) sont effacées quand leur essai est désactivé."""
    # Synthèse de ta propre journée à partir de ta présence Teams.
    my_day: bool = False
    # Tendance horaire « souvent joignable » des personnes des conversations 1:1.
    reach_times: bool = False
    morning_brief: bool = False


def _export_folder(v: object) -> str:
    """Dossier d'export : vide (dossier des transcriptions › Comptes-rendus) ou chemin absolu local."""
    v = str(v or "").strip().strip('"')
    if not v:
        return ""
    if len(v) > 400 or "\x00" in v or v.startswith(("\\\\", "//")):
        raise ValueError("dossier d'export invalide (chemin local complet attendu)")
    if not (re.match(r"^[A-Za-z]:[\\/]", v) or v.startswith("/")):
        raise ValueError("indique un chemin complet pour le dossier d'export")
    return v


class AutomationAction(BaseModel):
    enabled: bool = False


class MarkdownExportAction(AutomationAction):
    folder: str = ""

    @field_validator("folder", mode="before")
    @classmethod
    def _folder(cls, v):
        return _export_folder(v)


class ReportReadyAutomations(BaseModel):
    """Quand le compte-rendu d'une réunion est prêt (transcription disponible, skill
    meeting-report) : les actions s'enchaînent dans cet ordre. Toutes coupées par défaut."""
    report_pr: AutomationAction = AutomationAction()
    teams_recap: AutomationAction = AutomationAction()
    markdown_export: MarkdownExportAction = MarkdownExportAction()


class AutomationsSettings(BaseModel):
    report_ready: ReportReadyAutomations = ReportReadyAutomations()

    def any_on(self) -> bool:
        r = self.report_ready
        return r.report_pr.enabled or r.teams_recap.enabled or r.markdown_export.enabled


ConversationSort = Literal["recent", "alpha"]
# Minutes between two looks for a new release while the app runs (0: at launch only).
UpdateCheckMinutes = Literal[0, 5, 15, 60, 360]
UPDATE_CHECK_CHOICES = (0, 5, 15, 60, 360)
Theme = Literal["dark", "light"]
# Son des notifications Windows : « off » (muet, comportement historique) ou un son du système.
NotificationSound = Literal["off", "Default", "IM", "Mail", "Reminder", "SMS"]
NOTIFICATION_SOUNDS = ("off", "Default", "IM", "Mail", "Reminder", "SMS")
UpdateNotificationSound = Literal[NotificationSound, "UpdateChime"]
DEFAULT_UPDATE_NOTIFICATION_SOUND: UpdateNotificationSound = "UpdateChime"
UPDATE_NOTIFICATION_SOUND_MIGRATED = "update_notification_sound_migrated"
# « week » : 7 jours ; « work_week » : du lundi au vendredi, comme la vue « Work week » de Teams.
CalendarView = Literal["week", "work_week", "day"]
CALENDAR_VIEWS = ("week", "work_week", "day")
CalendarSource = Literal["outlook", "google", "both"]
CALENDAR_SOURCES = ("outlook", "google", "both")
# Mails : l'onglet de la boîte de réception, comme dans Outlook (Prioritaire, Autres) ou tout.
MailFocus = Literal["focused", "other", "all"]
MAIL_FOCUS = ("focused", "other", "all")
# Les dossiers de la colonne Mails (noms bien connus de Graph, sous-dossiers `id:<Id>`, plus « suivis » et « tous »).
MAIL_FOLDERS = ("inbox", "starred", "drafts", "sentitems", "all", "junkemail", "archive", "deleteditems")
MAIL_FOLDER_ID_RE = re.compile(r"^id:[A-Za-z0-9+/=_.-]{8,400}$")


def valid_mail_folder(value: object) -> bool:
    return isinstance(value, str) and (value in MAIL_FOLDERS or bool(MAIL_FOLDER_ID_RE.match(value)))


def _check_mail_folder(value: str) -> str:
    if not valid_mail_folder(value):
        raise ValueError(f"dossier de mails inconnu : {value}")
    return value


MailFolder = Annotated[str, AfterValidator(_check_mail_folder)]
# D'où Trame lit les mails : « teams » = voie A (jeton Graph posé par Teams), « outlook » = voie B
# (fenêtre Outlook web de Trame, jeton posé par Outlook).
MailSource = Literal["teams", "outlook"]
MAIL_SOURCES = ("teams", "outlook")
EmojiTone = Literal[0, 1, 2, 3, 4, 5]
# Discussions : délai (s) pendant lequel un message envoyé peut encore être annulé ; 0 = aucun.
SendDelay = Literal[0, 3, 5, 10]
SEND_DELAYS = (0, 3, 5, 10)
# Réglages › Entourage : la liste alphabétique ou l'organigramme.
EntourageView = Literal["list", "org"]
# Organigramme : niveaux affichés sous la personne ouverte.
OrgDepth = Literal[1, 2, 3, 4, 5, 6]
# Notifications Windows : tous les messages ; privés, mentions et suivies ; mentions seulement.
NotifyScope = Literal["all", "direct", "mentions"]
NOTIFY_SCOPES = ("all", "direct", "mentions")
# Appels : tout l'historique, les manqués, les reçus ou les passés.
CallsFilter = Literal["all", "missed", "incoming", "outgoing"]
CALLS_FILTERS = ("all", "missed", "incoming", "outgoing")
# Où se montre un appel : toute la section, une colonne à côté, ou sa propre fenêtre.
CallView = Literal["full", "side", "window"]
CALL_VIEWS = ("full", "side", "window")
# Instant ISO (« 2026-12-10T09:30:00 ») : la dernière visite de la section Appels.
SEEN_AT = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$"
PresenceIdleMinutes = Literal[0, 1, 3, 5, 10, 15, 30, 60]
PRESENCE_IDLE_MINUTES = (0, 1, 3, 5, 10, 15, 30, 60)


ListWidth = Annotated[int, Field(strict=True, ge=240, le=640)]
CallPaneWidth = Annotated[int, Field(strict=True, ge=320, le=2400)]


def _list_width(value: object, low: int = 240, high: int = 640) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and low <= value <= high else None


InboxView = Literal["chats", "teams"]
# Une équipe Teams par l'id de son fil, ou « other » (canaux dont l'équipe n'est pas connue).
TEAM_ID = r"^(other|19:[A-Za-z0-9_.:=-]{1,200}@thread\.(tacv2|skype))$"
TEAMS_OPEN_MAX = 500
# Sections secondaires (menu « Plus ») que l'utilisateur garde sur le rail.
RailSection = Literal["calls", "meetings", "organigram", "presence"]
RAIL_SECTIONS = get_args(RailSection)


def _teams_open(value: object) -> list[str]:
    ids = [t for t in value if isinstance(t, str) and re.fullmatch(TEAM_ID, t)] if isinstance(value, list) else []
    return list(dict.fromkeys(ids))[:TEAMS_OPEN_MAX]


class UiSettings(BaseModel):
    """Interface preferences, kept in config.json (in %APPDATA%) so updates keep them."""
    conversation_sort: ConversationSort = "recent"
    conversation_list_width: Optional[ListWidth] = None
    mail_list_width: Optional[ListWidth] = None
    call_pane_width: Optional[CallPaneWidth] = None
    update_check_minutes: UpdateCheckMinutes = 15
    theme: Theme = "dark"
    notification_sound: NotificationSound = "off"
    conversation_notification_sound: NotificationSound = "off"
    mail_notification_sound: NotificationSound = "off"
    update_notification_sound: UpdateNotificationSound = DEFAULT_UPDATE_NOTIFICATION_SOUND
    # Rappels du calendrier : 15 min avant un événement, puis à l'heure où il commence.
    event_alerts: bool = True
    event_notification_sound: NotificationSound = "Reminder"
    calendar_view: CalendarView = "week"
    # Absences, événements privés et événements sans réunion Teams dans le calendrier.
    calendar_source: CalendarSource = "outlook"
    calendar_personal: bool = False
    presence_calendar: bool = True
    presence_idle_minutes: PresenceIdleMinutes = 5
    # Teinte de peau des emoji (0 : sans ; 1 à 5 : 🏻 à 🏿), messages et réactions.
    emoji_tone: EmojiTone = 0
    send_delay: SendDelay = 5
    entourage_view: EntourageView = "list"
    org_depth: OrgDepth = 3
    mail_focus: MailFocus = "focused"
    # Le dossier ouvert dans Mails (Réception par défaut).
    mail_folder: MailFolder = "inbox"
    mail_source: MailSource = "outlook"
    mail_signature: str = ""
    # Veille des mails : relire la boîte toutes les 3 min et prévenir des nouveaux Prioritaire.
    mail_watch: bool = False
    # Répondre sur Teams avec les mails : chercher dans la boîte (reçus et envoyés) ce qui répond
    # au message, en brouillon seulement. Activé par défaut.
    mail_knowledge: bool = True
    # Volet « Activité Teams » : ne montrer que ce que Teams tient pour non lu.
    activity_unread_only: bool = False
    # Notifications Windows : interrupteur, portée et heures calmes (avant : localStorage seul).
    notifications: bool = True
    notify_silent: bool = False
    notify_scope: NotifyScope = "all"
    notify_quiet: bool = False
    notify_quiet_from: str = "19:00"
    notify_quiet_to: str = "08:00"
    # Section Appels : le filtre choisi, et la dernière visite (les manqués d'après comptent sur le rail).
    calls_filter: CallsFilter = "all"
    call_view: CallView = "full"
    calls_seen_at: Optional[str] = None
    # Section Discussions : la vue ouverte (conversations, ou équipes et canaux), et les équipes dépliées.
    inbox_view: InboxView = "chats"
    teams_open: list[str] = Field(default_factory=list)
    # Les sections du menu « Plus » épinglées sur le rail (aucune par défaut).
    rail_pinned: list[RailSection] = Field(default_factory=list)
    mcp_servers_view: Literal["map", "list"] = "map"


REPORT_FORMAT_MAX = 2000


class ReportsSettings(BaseModel):
    """Compte-rendu de réunion. `format` : consigne de forme de l'utilisateur (ordre des
    sections, longueur…), ajoutée au skill dans chaque prompt. Vide : le skill seul."""
    format: str = Field(default="", max_length=REPORT_FORMAT_MAX)


class Settings(BaseModel):
    onboarded: bool
    brain: BrainName
    models: ModelSettings = ModelSettings()
    github: GithubSettings
    safety: SafetySettings
    brief: BriefSettings
    follow_ups: FollowUpSettings = FollowUpSettings()
    meeting_brief: MeetingBriefSettings = MeetingBriefSettings()
    archive: ArchiveSettings = ArchiveSettings()
    telemetry: TelemetrySettings = TelemetrySettings()
    mcp: McpSettings = McpSettings()
    teams_web: TeamsWebSettings = TeamsWebSettings()
    labs: LabsSettings = LabsSettings()
    reports: ReportsSettings = ReportsSettings()
    ui: UiSettings = UiSettings()
    automations: AutomationsSettings = AutomationsSettings()


class _Patch(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ModelsPatch(_Patch):
    claude_model: Optional[str] = None
    claude_effort: Optional[Effort] = None
    copilot_model: Optional[str] = None
    copilot_effort: Optional[Effort] = None

    @field_validator("claude_model", "copilot_model", mode="before")
    @classmethod
    def _check(cls, v):
        return None if v is None else _model(v)


class GithubWritePatch(_Patch):
    enabled: Optional[bool] = None
    all_repos: Optional[bool] = None
    repos_allowlist: Optional[list[str]] = None
    path_template: Optional[str] = None
    draft: Optional[bool] = None
    auto_report: Optional[bool] = None
    default_repo: Optional[str] = None


class GithubPatch(_Patch):
    enabled: Optional[bool] = None
    all_repos: Optional[bool] = None
    repos_allowlist: Optional[list[str]] = None
    knowledge: Optional[bool] = None
    write: Optional[GithubWritePatch] = None


class SafetyPatch(_Patch):
    auto_pause_on_screen_share: Optional[bool] = None
    selftest_gate: Optional[bool] = None
    countdown_seconds: Optional[int] = Field(default=None, ge=0, le=60)
    never_auto_send_if_message_contains: Optional[list[str]] = None
    mark_auto_replies: Optional[bool] = None
    auto_max_per_hour: Optional[int] = Field(default=None, ge=0, le=60)
    auto_quiet_hours: Optional[bool] = None
    auto_quiet_from: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    auto_quiet_to: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    auto_weekends: Optional[bool] = None


class BriefPatch(_Patch):
    enabled: Optional[bool] = None
    last_messages: Optional[int] = Field(default=None, ge=10, le=100)
    range: Optional[BriefRange] = None


class FollowUpPatch(_Patch):
    enabled: Optional[bool] = None
    delay_hours: Optional[int] = Field(default=None, ge=1, le=168)


class MeetingBriefPatch(_Patch):
    enabled: Optional[bool] = None
    auto: Optional[bool] = None
    lead_minutes: Optional[int] = Field(default=None, ge=10, le=240)


class ArchivePatch(_Patch):
    after_days: Optional[int] = Field(default=None, ge=0, le=365)
    hide_in_teams: Optional[bool] = None


class TelemetryPatch(_Patch):
    enabled: Optional[bool] = None
    endpoint: Optional[str] = Field(default=None, max_length=300)
    include_content: Optional[bool] = None


class McpAgentAdd(_Patch):
    name: str = Field(min_length=1, max_length=60)
    access: Literal["read", "prepare", "send"] = "read"


class McpAgentUpdate(_Patch):
    id: str
    access: Optional[Literal["read", "prepare", "send"]] = None
    regenerate_token: Optional[bool] = None
    # Absente : portée inchangée. clear_scope : retour à tout Trame.
    scope: Optional[McpScope] = None
    clear_scope: Optional[bool] = None


class McpPatch(_Patch):
    enabled: Optional[bool] = None
    allow_send: Optional[bool] = None
    lan: Optional[bool] = None
    regenerate_token: Optional[bool] = None
    remote_servers: Optional[list[RemoteMcpServer]] = None
    # Un geste par assistant, jamais la liste entière : une fenêtre en retard n'efface pas une clé.
    add_agent: Optional[McpAgentAdd] = None
    update_agent: Optional[McpAgentUpdate] = None
    remove_agent: Optional[str] = None


class TeamsWebPatch(_Patch):
    realtime: Optional[bool] = None
    attachments_api: Optional[bool] = None
    files_api: Optional[bool] = None
    typing: Optional[bool] = None


class LabsPatch(_Patch):
    my_day: Optional[bool] = None
    reach_times: Optional[bool] = None
    morning_brief: Optional[bool] = None


class ReportsPatch(_Patch):
    format: Optional[str] = Field(default=None, max_length=REPORT_FORMAT_MAX)

    @field_validator("format")
    @classmethod
    def _format(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else v.strip()


class UiPatch(_Patch):
    conversation_sort: Optional[ConversationSort] = None
    conversation_list_width: Optional[ListWidth] = None
    mail_list_width: Optional[ListWidth] = None
    call_pane_width: Optional[CallPaneWidth] = None
    update_check_minutes: Optional[UpdateCheckMinutes] = None
    theme: Optional[Theme] = None
    notification_sound: Optional[NotificationSound] = None
    conversation_notification_sound: Optional[NotificationSound] = None
    mail_notification_sound: Optional[NotificationSound] = None
    update_notification_sound: Optional[UpdateNotificationSound] = None
    event_alerts: Optional[bool] = None
    event_notification_sound: Optional[NotificationSound] = None
    calendar_view: Optional[CalendarView] = None
    calendar_source: Optional[CalendarSource] = None
    calendar_personal: Optional[bool] = None
    presence_calendar: Optional[bool] = None
    presence_idle_minutes: Optional[PresenceIdleMinutes] = None
    emoji_tone: Optional[EmojiTone] = None
    send_delay: Optional[SendDelay] = None
    entourage_view: Optional[EntourageView] = None
    org_depth: Optional[OrgDepth] = None
    mail_focus: Optional[MailFocus] = None
    mail_folder: Optional[MailFolder] = None
    mail_source: Optional[MailSource] = None
    mail_signature: Optional[str] = None
    mail_watch: Optional[bool] = None
    mail_knowledge: Optional[bool] = None
    activity_unread_only: Optional[bool] = None
    notifications: Optional[bool] = None
    notify_silent: Optional[bool] = None
    notify_scope: Optional[NotifyScope] = None
    notify_quiet: Optional[bool] = None
    notify_quiet_from: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    notify_quiet_to: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    calls_filter: Optional[CallsFilter] = None
    call_view: Optional[CallView] = None
    calls_seen_at: Optional[str] = Field(default=None, pattern=SEEN_AT)
    inbox_view: Optional[InboxView] = None
    teams_open: Optional[list[Annotated[str, Field(pattern=TEAM_ID)]]] = Field(default=None, max_length=TEAMS_OPEN_MAX)
    rail_pinned: Optional[list[RailSection]] = Field(default=None, max_length=len(RAIL_SECTIONS))
    mcp_servers_view: Optional[Literal["map", "list"]] = None


class AutomationActionPatch(_Patch):
    enabled: Optional[bool] = None


class MarkdownExportPatch(AutomationActionPatch):
    folder: Optional[str] = None

    @field_validator("folder", mode="before")
    @classmethod
    def _folder(cls, v):
        return None if v is None else _export_folder(v)


class ReportReadyPatch(_Patch):
    report_pr: Optional[AutomationActionPatch] = None
    teams_recap: Optional[AutomationActionPatch] = None
    markdown_export: Optional[MarkdownExportPatch] = None


class AutomationsPatch(_Patch):
    report_ready: Optional[ReportReadyPatch] = None


class SettingsPatch(_Patch):
    onboarded: Optional[bool] = None
    brain: Optional[BrainName] = None
    models: Optional[ModelsPatch] = None
    github: Optional[GithubPatch] = None
    safety: Optional[SafetyPatch] = None
    brief: Optional[BriefPatch] = None
    follow_ups: Optional[FollowUpPatch] = None
    meeting_brief: Optional[MeetingBriefPatch] = None
    archive: Optional[ArchivePatch] = None
    telemetry: Optional[TelemetryPatch] = None
    mcp: Optional[McpPatch] = None
    labs: Optional[LabsPatch] = None
    teams_web: Optional[TeamsWebPatch] = None
    reports: Optional[ReportsPatch] = None
    ui: Optional[UiPatch] = None
    automations: Optional[AutomationsPatch] = None


def _int(value, default: int, lo: int, hi: int) -> int:
    try:
        return min(hi, max(lo, int(value)))
    except (TypeError, ValueError):
        return default


def _hhmm(value, default: str) -> str:
    return value if isinstance(value, str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", value) else default


def _models(brain: dict) -> ModelSettings:
    claude, copilot = brain.get("claude", {}) or {}, brain.get("copilot", {}) or {}
    levels = ("low", "medium", "high", "xhigh", "max")
    effort, cop_effort = claude.get("effort", ""), copilot.get("effort", "low")
    try:
        return ModelSettings(claude_model=claude.get("model", "haiku"), copilot_model=copilot.get("model", "gpt-6-luna"),
                             claude_effort=effort if effort in levels else "",
                             copilot_effort=cop_effort if cop_effort in levels else "")
    except ValueError:
        return ModelSettings()


def from_config(cfg: dict) -> Settings:
    """Tolerates hand-edited config.json: out-of-range or wrong-typed values fall back
    to safe values instead of breaking the settings API."""
    gh = cfg.get("context", {}).get("github", {})
    safety = cfg.get("safety", {})
    reply = cfg.get("reply", {})
    brief = cfg.get("brief", {})
    automations = _automations(cfg)
    write = _github_write(gh.get("write", {}) or {})
    # Un seul interrupteur : celui des automatisations (l'ancien en est le reflet).
    write.auto_report = automations.report_ready.report_pr.enabled
    return Settings(
        onboarded=bool(cfg.get("onboarded", False)),
        brain="copilot" if cfg.get("brain", {}).get("provider") == "copilot" else "claude",
        models=_models(cfg.get("brain", {})),
        github=GithubSettings(enabled=bool(gh.get("enabled", True)), all_repos=gh.get("repos", "all") == "all",
                              repos_allowlist=[r for r in (gh.get("repos_allowlist") if isinstance(gh.get("repos_allowlist"), list) else []) if isinstance(r, str)],
                              knowledge=gh.get("knowledge", True) is not False,
                              write=write),
        safety=SafetySettings(
            auto_pause_on_screen_share=bool(safety.get("auto_pause_on_screen_share", True)),
            selftest_gate=bool(reply.get("selector_selftest_gate", True)),
            countdown_seconds=_int(reply.get("auto_send_countdown_seconds", 5), 5, 0, 60),
            never_auto_send_if_message_contains=[
                t for t in safety.get("never_auto_send_if_message_contains", []) if isinstance(t, str)
            ],
            mark_auto_replies=bool(safety.get("mark_auto_replies", True)),
            auto_max_per_hour=_int(safety.get("auto_max_per_hour", 5), 5, 0, 60),
            auto_quiet_hours=bool(safety.get("auto_quiet_hours", False)),
            auto_quiet_from=_hhmm(safety.get("auto_quiet_from"), "19:00"),
            auto_quiet_to=_hhmm(safety.get("auto_quiet_to"), "08:00"),
            auto_weekends=bool(safety.get("auto_weekends", True)),
        ),
        brief=BriefSettings(
            enabled=bool(brief.get("enabled", True)),
            last_messages=_int(brief.get("last_messages", 30), 30, 10, 100),
            range=brief.get("range") if brief.get("range") in BRIEF_RANGES else "messages",
        ),
        follow_ups=FollowUpSettings(enabled=bool((cfg.get("follow_ups") or {}).get("enabled", True)),
                                    delay_hours=follow_up_delay(cfg.get("follow_ups") or {})),
        meeting_brief=_meeting_brief(cfg.get("meeting_brief")),
        archive=ArchiveSettings(after_days=archive_after(cfg.get("archive") or {}),
                                hide_in_teams=bool((cfg.get("archive") or {}).get("hide_in_teams", False))),
        telemetry=_telemetry(cfg.get("telemetry", {})),
        teams_web=TeamsWebSettings(enabled=True, realtime=teams_web_realtime(cfg), **teams_web_attachments(cfg),
                                   typing=teams_web_typing(cfg)),
        mcp=McpSettings(enabled=bool(cfg.get("mcp", {}).get("enabled", False)), token=str(cfg.get("mcp", {}).get("token", "") or ""),
                        allow_send=bool(cfg.get("mcp", {}).get("allow_send", False)),
                        lan=bool(cfg.get("mcp", {}).get("lan", False)),
                        remote_servers=_remote_servers(cfg.get("mcp", {}).get("remote_servers")),
                        agents=_mcp_agents(cfg.get("mcp", {}).get("agents"))),
        labs=_labs(cfg.get("labs")),
        reports=ReportsSettings(format=report_format(cfg)),
        ui=_ui(cfg.get("ui", {})),
        automations=automations,
    )


def _automations(cfg: dict) -> AutomationsSettings:
    """Section `automations`. Migration : tant que la PR automatique n'y a pas de valeur,
    elle reprend l'ancien réglage « Compte-rendu automatique » (github.write.auto_report)."""
    a = cfg.get("automations")
    a = a if isinstance(a, dict) else {}
    rr = a.get("report_ready")
    rr = rr if isinstance(rr, dict) else {}

    def section(name: str) -> dict:
        v = rr.get(name)
        return v if isinstance(v, dict) else {}

    pr = section("report_pr")
    if "enabled" in pr:
        pr_on = pr.get("enabled") is True
    else:
        legacy = (((cfg.get("context") or {}).get("github") or {}).get("write") or {})
        pr_on = isinstance(legacy, dict) and legacy.get("auto_report") is True
    export = section("markdown_export")
    try:
        folder = _export_folder(export.get("folder"))
    except ValueError:
        folder = ""
    return AutomationsSettings(report_ready=ReportReadyAutomations(
        report_pr=AutomationAction(enabled=pr_on),
        teams_recap=AutomationAction(enabled=section("teams_recap").get("enabled") is True),
        markdown_export=MarkdownExportAction(enabled=export.get("enabled") is True, folder=folder),
    ))


def normalize_notification_prefs(cfg: dict) -> tuple[dict, bool]:
    """Fill missing notification preferences and migrate the legacy muted update alert once."""
    out = copy.deepcopy(cfg)
    ui_value = out.get("ui")
    if not isinstance(ui_value, dict):
        return out, False
    ui = ui_value
    legacy_sound = _notification_sound(ui.get("notification_sound"))
    defaults = {
        "conversation_notification_sound": legacy_sound,
        "mail_notification_sound": legacy_sound,
        "update_notification_sound": DEFAULT_UPDATE_NOTIFICATION_SOUND,
        "notifications": True,
        "notify_scope": "all",
        "notify_quiet": False,
        "notify_quiet_from": "19:00",
        "notify_quiet_to": "08:00",
    }
    changed = ui.get(UPDATE_NOTIFICATION_SOUND_MIGRATED) is not True
    if changed:
        if _uses_legacy_update_mute(ui):
            ui["update_notification_sound"] = DEFAULT_UPDATE_NOTIFICATION_SOUND
        ui[UPDATE_NOTIFICATION_SOUND_MIGRATED] = True
    for key, value in defaults.items():
        if key not in ui:
            ui[key] = value
            changed = True
    return out, changed

def _saved_repo(v) -> str:
    """A hand-edited default repo that is not owner/name is dropped, not fatal."""
    v = str(v or "").strip() if isinstance(v, str) else ""
    return v if _REPO_NAME_RE.match(v) else ""


def _github_write(w: dict) -> GithubWriteSettings:
    """Tolerates hand-edited config: a bad value falls back to the safe default
    (write off), never breaking the settings API."""
    try:
        return GithubWriteSettings(
            enabled=bool(w.get("enabled", False)),
            all_repos=w.get("repos", "allowlist") == "all",
            repos_allowlist=[r for r in w.get("repos_allowlist", []) if isinstance(r, str)],
            path_template=str(w.get("path_template") or DEFAULT_PATH_TEMPLATE),
            draft=bool(w.get("draft", True)),
            auto_report=w.get("auto_report") is True,
            default_repo=_saved_repo(w.get("default_repo", DEFAULT_REPORT_REPO)),
        )
    except ValueError:
        return GithubWriteSettings()


def _notification_sound(value, fallback: NotificationSound = "off") -> NotificationSound:
    return value if value in NOTIFICATION_SOUNDS else fallback


def _uses_legacy_update_mute(ui: dict) -> bool:
    return ui.get("update_notification_sound") == "off" and ui.get(UPDATE_NOTIFICATION_SOUND_MIGRATED) is not True


def _ui(u: dict) -> UiSettings:
    u = u if isinstance(u, dict) else {}
    sort, every = u.get("conversation_sort"), u.get("update_check_minutes")
    legacy_sound = _notification_sound(u.get("notification_sound"))
    update_sound = u.get("update_notification_sound", DEFAULT_UPDATE_NOTIFICATION_SOUND)
    if _uses_legacy_update_mute(u):
        update_sound = DEFAULT_UPDATE_NOTIFICATION_SOUND
    return UiSettings(
        conversation_sort=sort if sort in ("recent", "alpha") else "recent",
        conversation_list_width=_list_width(u.get("conversation_list_width")),
        mail_list_width=_list_width(u.get("mail_list_width")),
        call_pane_width=_list_width(u.get("call_pane_width"), 320, 2400),
        update_check_minutes=every if type(every) is int and every in UPDATE_CHECK_CHOICES else 15,
        theme="light" if u.get("theme") == "light" else "dark",
        # Le son historique reste utilisé pour les comptes-rendus automatiques.
        notification_sound=legacy_sound,
        conversation_notification_sound=_notification_sound(u.get("conversation_notification_sound"), legacy_sound),
        mail_notification_sound=_notification_sound(u.get("mail_notification_sound"), legacy_sound),
        update_notification_sound="UpdateChime" if update_sound == "UpdateChime" else _notification_sound(update_sound),
        event_alerts=u.get("event_alerts") is not False,
        event_notification_sound=_notification_sound(u.get("event_notification_sound"), "Reminder"),
        calendar_view=view if (view := u.get("calendar_view")) in CALENDAR_VIEWS else "week",
        calendar_source=source if (source := u.get("calendar_source")) in CALENDAR_SOURCES else "outlook",
        calendar_personal=u.get("calendar_personal") is True,
        presence_calendar=u.get("presence_calendar") is not False,
        presence_idle_minutes=idle if type(idle := u.get("presence_idle_minutes")) is int and idle in PRESENCE_IDLE_MINUTES else 5,
        emoji_tone=tone if type(tone := u.get("emoji_tone")) is int and 0 <= tone <= 5 else 0,
        send_delay=delay if type(delay := u.get("send_delay")) is int and delay in SEND_DELAYS else 5,
        entourage_view="org" if u.get("entourage_view") == "org" else "list",
        org_depth=depth if type(depth := u.get("org_depth")) is int and 1 <= depth <= 6 else 3,
        mail_focus=focus if (focus := u.get("mail_focus")) in MAIL_FOCUS else "focused",
        mail_folder=folder if valid_mail_folder(folder := u.get("mail_folder")) else "inbox",
        mail_source=src if (src := u.get("mail_source_override")) in MAIL_SOURCES else "outlook",
        mail_signature=signature if isinstance(signature := u.get("mail_signature"), str) else "",
        mail_watch=u.get("mail_watch") is True,
        mail_knowledge=u.get("mail_knowledge") is not False,
        activity_unread_only=u.get("activity_unread_only") is True,
        notifications=u.get("notifications") is not False,
        notify_silent=u.get("notify_silent") is True,
        notify_scope=scope if (scope := u.get("notify_scope")) in NOTIFY_SCOPES else "all",
        notify_quiet=u.get("notify_quiet") is True,
        notify_quiet_from=_hhmm(u.get("notify_quiet_from"), "19:00"),
        notify_quiet_to=_hhmm(u.get("notify_quiet_to"), "08:00"),
        calls_filter=cf if (cf := u.get("calls_filter")) in CALLS_FILTERS else "all",
        call_view=cv if (cv := u.get("call_view")) in CALL_VIEWS else "full",
        calls_seen_at=seen if isinstance(seen := u.get("calls_seen_at"), str) and re.fullmatch(SEEN_AT, seen) else None,
        inbox_view="teams" if u.get("inbox_view") == "teams" else "chats",
        teams_open=_teams_open(u.get("teams_open")),
        rail_pinned=[s for s in RAIL_SECTIONS if s in pinned] if isinstance(pinned := u.get("rail_pinned"), list) else [],
        mcp_servers_view="list" if u.get("mcp_servers_view") == "list" else "map",
    )


def _remote_servers(value: object) -> list[RemoteMcpServer]:
    if not isinstance(value, list):
        return []
    out: list[RemoteMcpServer] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        try:
            out.append(RemoteMcpServer.model_validate(item))
        except Exception:
            continue
    return out


def _mcp_agents(value: object) -> list[McpAgent]:
    out: list[McpAgent] = []
    for item in value if isinstance(value, list) else []:
        try:
            out.append(McpAgent.model_validate(item))
        except ValueError:
            continue  # illisible : sans accès, mais gardé tel quel dans config.json
    return out


def _edit_mcp_agents(value: object, ops: dict) -> list:
    """Applique un geste à la liste de config.json ; ce qu'elle contient d'autre reste tel quel."""
    items = copy.deepcopy(value) if isinstance(value, list) else []
    if add := ops.get("add_agent"):
        name = " ".join(add["name"].split())
        known = _mcp_agents(items)
        if not name:
            raise ValueError("Donne un nom à cet assistant.")
        if any(a.name.casefold() == name.casefold() for a in known):
            raise ValueError(f"Un assistant s'appelle déjà « {name} ».")
        if len(known) >= MAX_MCP_AGENTS:
            raise ValueError(f"{MAX_MCP_AGENTS} assistants au plus : retires-en un d'abord.")
        items.append({"id": f"agent-{secrets.token_hex(4)}", "name": name, "token": secrets.token_urlsafe(24),
                      "access": add.get("access", "read"), "created_at": time.time()})
    if change := ops.get("update_agent"):
        item = next((i for i in items if isinstance(i, dict) and i.get("id") == change["id"]), None)
        if item is None:
            raise ValueError("Cet assistant n'existe plus.")
        if "access" in change:
            item["access"] = change["access"]
        if change.get("clear_scope"):
            item.pop("scope", None)
        elif change.get("scope"):
            scope = McpScope.model_validate(change["scope"])
            item["scope"] = {**scope.model_dump(), "label": " ".join(scope.label.split())}
        if change.get("regenerate_token"):
            item["token"] = secrets.token_urlsafe(24)
    if gone := ops.get("remove_agent"):
        items = [i for i in items if not (isinstance(i, dict) and i.get("id") == gone)]
    return items


def teams_web_realtime(cfg: dict) -> bool:
    """Client temps réel de Trame (Trouter) : activé tant que `teams_web.realtime` n'est pas faux."""
    section = cfg.get("teams_web") if isinstance(cfg, dict) else None
    return not (isinstance(section, dict) and section.get("realtime") is False)


def teams_web_attachments(cfg: dict) -> dict:
    """Pièces jointes par les services : `teams_web.attachments_api` et `teams_web.files_api`
    (fichiers par OneDrive) sont activés tant qu'ils ne sont pas faux."""
    section = cfg.get("teams_web") if isinstance(cfg, dict) else None
    section = section if isinstance(section, dict) else {}
    return {"attachments_api": section.get("attachments_api") is not False, "files_api": section.get("files_api") is not False}


def teams_web_typing(cfg: dict) -> bool:
    """« En train d'écrire » signalé à Teams : activé tant que `teams_web.typing` n'est pas faux
    (le défaut suit Teams, qui le montre toujours)."""
    section = cfg.get("teams_web") if isinstance(cfg, dict) else None
    return not (isinstance(section, dict) and section.get("typing") is False)


def report_format(cfg: dict) -> str:
    """La consigne de format des comptes-rendus (`reports.format`), vide si absente ou illisible.
    Trop longue (écrite à la main), elle est coupée ici sans être réécrite sur le disque."""
    section = cfg.get("reports") if isinstance(cfg, dict) else None
    value = section.get("format") if isinstance(section, dict) else None
    return value.strip()[:REPORT_FORMAT_MAX] if isinstance(value, str) else ""


def _labs(value: object) -> LabsSettings:
    labs = value if isinstance(value, dict) else {}
    return LabsSettings(
        my_day=labs.get("my_day") is True,
        reach_times=labs.get("reach_times") is True,
        morning_brief=labs.get("morning_brief") is True,
    )


def _telemetry(t: dict) -> TelemetrySettings:
    try:
        return TelemetrySettings(enabled=bool(t.get("enabled", False)), endpoint=str(t.get("endpoint", "") or ""),
                                 include_content=bool(t.get("include_content", False)))
    except Exception:
        return TelemetrySettings()


def _merge(base: dict, patch: dict) -> dict:
    out = dict(base)
    for k, v in patch.items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def apply(cfg: dict, patch: SettingsPatch) -> tuple[dict, Settings]:
    """Deep-merge a partial settings patch and map it back onto the config.json keys."""
    raw = patch.model_dump(exclude_unset=True, exclude_none=True)
    regenerate = bool(raw.get("mcp", {}).pop("regenerate_token", False))
    agent_ops = {k: raw["mcp"].pop(k) for k in ("add_agent", "update_agent", "remove_agent") if k in raw.get("mcp", {})}
    # L'ancien interrupteur (github.write.auto_report) pilote la PR automatique ; un choix
    # fait dans les automatisations l'emporte s'il arrive dans le même enregistrement.
    legacy_auto = raw.get("github", {}).get("write", {}).get("auto_report")
    pr_patch = raw.get("automations", {}).get("report_ready", {}).get("report_pr", {})
    if legacy_auto is not None and "enabled" not in pr_patch:
        raw.setdefault("automations", {}).setdefault("report_ready", {}).setdefault("report_pr", {})["enabled"] = legacy_auto
    merged = Settings.model_validate(_merge(from_config(cfg).model_dump(), raw))
    merged.github.write.auto_report = merged.automations.report_ready.report_pr.enabled
    if merged.mcp.enabled and (regenerate or not merged.mcp.token):
        merged.mcp.token = secrets.token_urlsafe(24)
    out = copy.deepcopy(cfg)
    out["onboarded"] = merged.onboarded
    brain_cfg = out.setdefault("brain", {})
    brain_cfg["provider"] = merged.brain
    claude = brain_cfg.setdefault("claude", {})
    claude["model"], claude["effort"] = merged.models.claude_model, merged.models.claude_effort
    copilot = brain_cfg.setdefault("copilot", {})
    copilot["model"], copilot["effort"] = merged.models.copilot_model, merged.models.copilot_effort
    gh = out.setdefault("context", {}).setdefault("github", {})
    gh["enabled"] = merged.github.enabled
    gh["repos"] = "all" if merged.github.all_repos else "allowlist"
    gh["repos_allowlist"] = merged.github.repos_allowlist
    gh["knowledge"] = merged.github.knowledge
    w = gh.setdefault("write", {})
    w["enabled"] = merged.github.write.enabled
    w["repos"] = "all" if merged.github.write.all_repos else "allowlist"
    w["repos_allowlist"] = merged.github.write.repos_allowlist
    w["path_template"] = merged.github.write.path_template
    w["draft"] = merged.github.write.draft
    w["auto_report"] = merged.github.write.auto_report
    w["default_repo"] = merged.github.write.default_repo
    w.setdefault("repo_map", {})  # meeting title → repo, learned on publish; kept across edits
    reply = out.setdefault("reply", {})
    reply["selector_selftest_gate"] = merged.safety.selftest_gate
    reply["auto_send_countdown_seconds"] = merged.safety.countdown_seconds
    safety = out.setdefault("safety", {})
    safety["auto_pause_on_screen_share"] = merged.safety.auto_pause_on_screen_share
    safety["never_auto_send_if_message_contains"] = merged.safety.never_auto_send_if_message_contains
    safety["mark_auto_replies"] = merged.safety.mark_auto_replies
    for key in ("auto_max_per_hour", "auto_quiet_hours", "auto_quiet_from", "auto_quiet_to", "auto_weekends"):
        safety[key] = getattr(merged.safety, key)
    # Merge, never replace: keys this version does not know (hand-edited, or written by
    # another version) must survive a settings save, so an update never drops an option.
    for name in ("brief", "follow_ups", "meeting_brief", "archive", "telemetry", "mcp", "teams_web", "labs", "reports", "ui"):
        section = out.get(name)
        section = section if isinstance(section, dict) else {}
        values = getattr(merged, name).model_dump(exclude={"mail_source"} if name == "ui" else None)
        if name == "mcp":
            # Les clés des assistants ne changent que par un geste explicite.
            del values["agents"]
            if agent_ops:
                values["agents"] = _edit_mcp_agents(section.get("agents"), agent_ops)
                merged.mcp.agents = _mcp_agents(values["agents"])
        if name == "reports":
            # Seul ce que l'utilisateur vient de changer est écrit : la consigne enregistrée
            # reste mot pour mot quand une autre section est enregistrée.
            values = {k: v for k, v in values.items() if k in raw.get(name, {})}
            if not values and name not in out:
                continue
        if name in ("teams_web", "meeting_brief"):
            # Un défaut n'est pas un choix : il n'est pas écrit, sinon il resterait figé sur le
            # disque quand une version suivante le change.
            values = {k: v for k, v in values.items() if k in section or k in raw.get(name, {})}
        out[name] = {**section, **values}
    out["ui"][UPDATE_NOTIFICATION_SOUND_MIGRATED] = True
    # Automatisations : fusion action par action ; un déclencheur, une action ou une clé
    # inconnus de cette version restent tels quels.
    autos = out.get("automations")
    autos = dict(autos) if isinstance(autos, dict) else {}
    for trigger, actions in merged.automations.model_dump().items():
        section = autos.get(trigger)
        section = dict(section) if isinstance(section, dict) else {}
        patched = raw.get("automations", {}).get(trigger, {})
        for kind, values in actions.items():
            current = section.get(kind)
            current = current if isinstance(current, dict) else {}
            # Un défaut n'est pas un choix : seul ce qui est déjà sur le disque ou vient
            # d'être choisi est écrit.
            values = {k: v for k, v in values.items() if k in current or k in patched.get(kind, {})}
            if values or kind in section:
                section[kind] = {**current, **values}
        if section or trigger in autos:
            autos[trigger] = section
    if autos or "automations" in out:
        out["automations"] = autos
    # Le sélecteur a disparu. Un ancien choix est conservé sur disque, mais seul
    # un choix explicite fait après ce changement (outil MCP) sert au diagnostic.
    if "mail_source" in raw.get("ui", {}):
        out["ui"]["mail_source_override"] = merged.ui.mail_source
    return out, merged
