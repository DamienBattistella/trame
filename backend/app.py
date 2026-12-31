from __future__ import annotations
import asyncio
import json
from ipaddress import ip_address
import os
from datetime import date, datetime
import re
import subprocess
from contextlib import asynccontextmanager
from pathlib import Path, PurePath
from typing import Annotated, Any, Callable, Literal, Optional
from urllib import request as urlrequest
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator
from starlette.exceptions import HTTPException as StarletteHTTPException

import attachments as attachmod
import autoreport as autoreportmod
import automations as automationsmod
import feedback as feedbackmod
import config as cfgmod
import jira_links
import presence as presencemod
import journal as journalmod
import lan as lanmod
from mcp_discovery import discover_servers
import soul_template as soultpl
from mcp_server import make_router as make_mcp_router
import settings as settingsmod
from settings import BriefRange, SettingsPatch
from watcher import ActionError, Watcher
from models import MessageRef, Reaction
from brain.base import Brain
from brain.claude import ClaudeBrain
from brain import copilot as copilot_cli
from brain.copilot import CopilotBrain
from brain.mail_design import render_dedalus_mail
from drivers.base import TeamsDriver
from github import context as ghctx
from github.auth import GithubAuth
from brain.auth import ClaudeAuth
from google_calendar import GoogleCalendar, GoogleCalendarClient


def make_driver() -> TeamsDriver:
    # Teams web inside Trame (« Teams intégré ») is the driver. TRAME_DRIVER=uia keeps
    # the old desktop-app driver for diagnosis, TRAME_DRIVER=mock runs anywhere.
    mode = os.environ.get("TRAME_DRIVER") or ("web" if os.name == "nt" else "mock")
    if mode == "web":
        from drivers.web_api import WebApiDriver
        from drivers.web_bridge import WebBridgeDriver
        # « API Teams web » : la session Teams déjà authentifiée de l'utilisateur. Les appels
        # API se font dans la page, signés avec l'auth de la page (le jeton ne la quitte jamais,
        # docs/teams-web-api.md). Chaque action essaie l'API puis retombe sur la page ;
        # routes() dit la voie suivie.
        return WebApiDriver(WebBridgeDriver())
    if os.name == "nt" and mode != "mock":
        try:
            from drivers.windows_uia import WindowsUIADriver
            return WindowsUIADriver()
        except Exception as e:
            import sys
            from drivers.unavailable import UnavailableDriver
            print(f"[trame] pilote Teams indisponible : {e!r}", file=sys.stderr)
            return UnavailableDriver(repr(e))
    from drivers.mock import MockTeamsDriver
    return MockTeamsDriver(interval=float(os.environ.get("TRAME_MOCK_INTERVAL", "15")))


def make_brain(cfg: dict) -> Brain:
    if os.environ.get("TRAME_BRAIN") == "mock":
        from brain.mock import MockBrain
        return MockBrain()
    prov = cfg.get("brain", {}).get("provider", "claude")
    models = settingsmod.from_config(cfg).models
    if prov == "copilot":
        c = cfg["brain"].get("copilot", {})
        return CopilotBrain(command=c.get("command", "gh"), args=c.get("args"), model=models.copilot_model,
                            effort=models.copilot_effort)
    c = cfg.get("brain", {}).get("claude", {})
    return ClaudeBrain(command=c.get("command", "claude"), args=c.get("args"), model=models.claude_model,
                       effort=models.claude_effort)


# Packaged app (Tauri) and the Vite dev / preview servers only.
ALLOWED_ORIGIN = re.compile(r"^(https?://(localhost|127\.0\.0\.1):(517\d|4173)|tauri://localhost|https?://tauri\.localhost)$")
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "testserver"}


class LocalOnly:
    """The engine listens on loopback, but any web page the user opens can still reach
    127.0.0.1 (no-cors POSTs, WebSockets, DNS rebinding). Only the Trame UI may talk to
    it: the Host must be loopback and, when the browser sends an Origin, it must be the
    Trame UI's. Requests without Origin come from local tools, not from web pages.

    When the user opens the MCP server to the local network, the engine listens on every
    interface. A caller from another machine then reaches /mcp only (bearer token checked
    there), from a private address, and never from a web page; the UI's API and its
    WebSocket stay on this machine."""

    def __init__(self, app, lan_open: Callable[[], bool] = lambda: False):
        self.app = app
        self.lan_open = lan_open

    def _allowed(self, scope, headers: dict) -> bool:
        origin = headers.get("origin")
        remote = lanmod.remote_ip(scope)
        if remote is not None:
            return (scope["type"] == "http" and scope.get("path") == "/mcp" and origin is None
                    and lanmod.is_lan(remote) and self.lan_open())
        host = headers.get("host", "").rsplit(":", 1)[0].strip("[]").lower()
        return host in ALLOWED_HOSTS and (origin is None or bool(ALLOWED_ORIGIN.match(origin)))

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
            if not self._allowed(scope, headers):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                    return
                body = json.dumps({"ok": False, "error": "Origine non autorisée."}).encode()
                await send({"type": "http.response.start", "status": 403,
                            "headers": [(b"content-type", b"application/json")]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)


# Fermeture du relais : ce pilote n'a pas de fenêtre à relayer, inutile d'insister.
RELAY_OFF = 4409
WS_POLL = 0.25
WS_KEEPALIVE = 15.0
# While the model thinks, the reflection panel is fed this often.
WS_REFLECTION_POLL = 0.08




class AutomationRetryBody(BaseModel):
    meeting_id: str = Field(alias="meetingId", min_length=1, max_length=400)
    action: str = Field(min_length=1, max_length=40)

    model_config = {"populate_by_name": True}


class FileLinkBody(BaseModel):
    url: str = Field(max_length=2000)
    share: str = Field(default="", max_length=2000)
    thread_id: Optional[str] = Field(default=None, max_length=500)


class CallBody(BaseModel):
    thread_id: Optional[str] = Field(default=None, max_length=400)
    mri: Optional[str] = Field(default=None, max_length=130)
    # « Nouvel appel » : une personne choisie dans les suggestions, par son nom.
    name: Optional[str] = Field(default=None, max_length=200)
    video: bool = False


class PauseBody(BaseModel):
    paused: bool


class WatchBody(BaseModel):
    watch: bool


class MuteBody(BaseModel):
    muted: bool


class FavoriteBody(BaseModel):
    favorite: bool


class ArchiveBody(BaseModel):
    archived: bool


class FavoritesOrderBody(BaseModel):
    order: list[str] = Field(max_length=500)


class ModeBody(BaseModel):
    mode: Literal["draft", "auto"]


class TextBody(BaseModel):
    text: Optional[str] = None
    # Répondre à ce message précis du fil (citation Teams), pas seulement à la conversation.
    reply_to: Optional[MessageRef] = None
    # Noms écrits « @Nom » dans le texte, à transformer en vraies mentions Teams.
    mentions: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("reply_to")
    @classmethod
    def _quotable(cls, ref: Optional[MessageRef]) -> Optional[MessageRef]:
        # Une citation a besoin d'un extrait : pas de réponse citée à une image ou un fichier seul.
        if ref is not None and not ref.text.strip():
            raise ValueError("impossible de citer un message sans texte")
        return ref


class SkillToggleBody(BaseModel):
    enabled: bool


class SkillDirsBody(BaseModel):
    dirs: list[str] = Field(default_factory=list, max_length=10)


class SkillAutoUpdateBody(BaseModel):
    hours: int = Field(ge=0, le=24)


class SkillRepoBody(BaseModel):
    url: str = Field(max_length=300)
    branch: str = Field(default="", max_length=100)


class ReportStartBody(BaseModel):
    thread_id: str = Field(default="", max_length=300)
    mid: str = Field(default="", max_length=100)
    title: str = Field(default="", max_length=300)
    date: Optional[str] = Field(default=None, max_length=10)
    skill: str = Field(default="meeting-report", max_length=64)
    path: Optional[str] = Field(default=None, max_length=500)


class ReportAnswerBody(BaseModel):
    text: str = Field(max_length=4000)


class ReportFollowupBody(BaseModel):
    kind: Literal["issues", "rules"]
    repo: str = Field(max_length=200)


class ReportCreateBody(BaseModel):
    repo: str = Field(max_length=200)
    keys: list[str] = Field(max_length=20)
    force: list[str] = Field(default_factory=list, max_length=20)


class PublishPlanBody(BaseModel):
    report_id: str = Field(max_length=100)


class AskReposBody(BaseModel):
    question: str = Field(min_length=1, max_length=2000)


class FeedbackAnswer(BaseModel):
    question: str = Field(max_length=200)
    answer: str = Field(max_length=200)


class FeedbackDraftBody(BaseModel):
    kind: Literal["bug", "idea", "unknown"] = "unknown"
    remark: str = Field(default="", max_length=feedbackmod.MAX_REMARK)
    screen: str = Field(default="", max_length=60)
    error: str = Field(default="", max_length=600)
    images: list[str] = Field(default_factory=list, max_length=feedbackmod.MAX_IMAGES)
    answers: list[FeedbackAnswer] = Field(default_factory=list, max_length=1)


class FeedbackPublishBody(BaseModel):
    kind: Literal["bug", "idea"]
    title: str = Field(min_length=3, max_length=120)
    body: str = Field(min_length=1, max_length=30000)
    area: str = Field(default="autre", max_length=30)
    remark: str = Field(default="", max_length=feedbackmod.MAX_REMARK)
    diagnostics: str = Field(default="", max_length=20000)
    images: list[str] = Field(default_factory=list, max_length=feedbackmod.MAX_IMAGES)
    duplicate_of: Optional[int] = Field(default=None, ge=1)


class PublishBody(BaseModel):
    report_id: str = Field(max_length=100)
    repo: str = Field(max_length=200)
    path: Optional[str] = Field(default=None, max_length=400)
    draft: Optional[bool] = None


class ReportStateBody(BaseModel):
    meeting_id: str = Field(default="", max_length=300)
    title: str = Field(default="", max_length=300)
    date: Optional[str] = Field(default=None, max_length=10)
    path: Optional[str] = Field(default=None, max_length=600)


class ReportTargetsBody(BaseModel):
    meetings: list[ReportStateBody] = Field(max_length=600)


class ReportLaunchBody(ReportStateBody):
    repo: str = Field(max_length=200)


class MeetingRef(BaseModel):
    meeting_id: str = Field(max_length=300)
    title: str = Field(default="", max_length=300)
    date: Optional[str] = Field(default=None, max_length=10)


class MeetingReportsBody(BaseModel):
    meetings: list[MeetingRef] = Field(default_factory=list, max_length=600)


class FollowUpSendBody(BaseModel):
    text: Optional[str] = Field(default=None, max_length=8000)


class RemoteServerCheckBody(BaseModel):
    url: str = Field(min_length=4, max_length=300)


class RemoteServerPairBody(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=4, max_length=300)
    transport: Literal["lan", "tunnel", "direct"] = "lan"
    code: str = Field(min_length=4, max_length=32)
    session: dict[str, Any]


class SnoozeBody(BaseModel):
    hours: float = Field(default=24, gt=0, le=24 * 14)


class SendBody(TextBody):
    """A send clicked in the conversation view: text, plus files the user chose there."""
    attachments: list[attachmod.AttachmentIn] = Field(default_factory=list, max_length=attachmod.MAX_FILES)
    # Envoyer même si le même contenu, resté « non confirmé », semble déjà dans le fil.
    force: bool = False


class ThreadSendBody(SendBody):
    draft_id: Optional[str] = None


class OutboxRetryBody(BaseModel):
    # Renvoyer même si le message, resté « peut-être parti », semble déjà dans le fil.
    force: bool = False


def _files(body: Optional[SendBody]) -> list[attachmod.Attachment]:
    try:
        return attachmod.parse(body.attachments if body else [])
    except attachmod.AttachmentError as e:
        raise ActionError(422, f"Rien n'a été envoyé : {e}") from None


class ReactBody(BaseModel):
    message: MessageRef
    reaction: Reaction = "like"
    # True : retirer cette réaction (jamais une bascule : l'état voulu est dit explicitement).
    remove: bool = False


# --- Actions sur un message par les services de Teams (docs/teams-web-api.md § 22) ---
class SaveMessageBody(BaseModel):
    message: MessageRef
    # L'état voulu, dit explicitement (jamais une bascule).
    saved: bool = True


class PinMessageBody(BaseModel):
    message: MessageRef
    pinned: bool = True


class ForwardBody(BaseModel):
    messages: list[MessageRef] = Field(min_length=1, max_length=5)
    # Une conversation que Trame connaît (son thread_id), jamais un id Teams libre.
    to_thread_id: str = Field(min_length=1, max_length=400)
    comment: str = Field(default="", max_length=4000)


class TranslateBody(BaseModel):
    message: MessageRef
    language: Optional[str] = Field(default=None, pattern=r"^[a-z]{2,3}(-[a-z]{2,4})?$")


class ScheduleBody(BaseModel):
    text: str = Field(min_length=1, max_length=28000)
    at: datetime


class ScheduledCancelBody(BaseModel):
    id: str = Field(min_length=1, max_length=200)


class DeleteBody(BaseModel):
    message: MessageRef


class EditBody(BaseModel):
    message: MessageRef
    text: str


class CorrectBody(BaseModel):
    text: str = ""
    # The conversation being written in, to file the action in the reflection panel.
    thread_id: Optional[str] = None


class SuggestBody(BaseModel):
    # Proposer une réponse à ce message précis plutôt qu'au dernier reçu.
    message: Optional[MessageRef] = None


class CheckBody(BaseModel):
    # La limite utile (Watcher.CHECK_MAX_CHARS) est dite en français par le moteur.
    text: str = Field(max_length=100_000)
    # La réponse cite ce message : la vérification le prend comme contexte.
    message: Optional[MessageRef] = None


class WatchlistItem(BaseModel):
    thread_id: str = Field(min_length=1)
    watch: Optional[bool] = None
    mode: Optional[Literal["draft", "auto"]] = None


class StartBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ActivityReadBody(BaseModel):
    # Une notification du flux d'activité de Teams (son id), ou tout le flux.
    id: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,40}$")
    all: bool = False


class TypingBody(BaseModel):
    active: bool = True


class OpenOlderBody(BaseModel):
    thread_id: str = Field(min_length=1, max_length=300)


class OpenMeetingChatBody(BaseModel):
    chat_id: str = Field(min_length=1, max_length=300)


class SearchBody(BaseModel):
    q: str = Field(max_length=200)
    limit: int = Field(default=25, ge=1, le=50)
    # False : d'abord les conversations récentes sur le service de chat (rien d'ouvert) ;
    # True : la recherche de Teams, tout l'historique, par la fenêtre Teams de Trame.
    deep: bool = False


class StatusBody(BaseModel):
    presence: presencemod.Choice
    # « Rétablir le statut après » : 30 min, 1 h, 2 h, aujourd'hui, cette semaine ; absent : jusqu'à changement.
    duration: Optional[presencemod.Duration] = None
    # « Personnalisé » : jusqu'à une date et une heure locales, "AAAA-MM-JJTHH:MM" (sans durée).
    until: Optional[str] = Field(default=None, max_length=32)


class StatusMessageBody(BaseModel):
    text: str = Field(default="", max_length=presencemod.MESSAGE_MAX * 2)


class BriefBody(BaseModel):
    last_messages: Optional[int] = Field(default=None, ge=10, le=100)
    range: Optional[BriefRange] = None


SOUL_SAMPLE = "Salut, tu peux jeter un œil à la PR #214 avant demain ? Je bloque sur le mapping OBX."


class SoulPreviewBody(BaseModel):
    content: str = Field(min_length=1, max_length=64 * 1024)


class BridgeReply(BaseModel):
    id: int
    ok: bool
    result: Optional[Any] = None
    error: Optional[str] = None


class MailProposeBody(BaseModel):
    conversation_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    reply_all: bool = False
    expected_message_id: Optional[str] = Field(default=None, min_length=1, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")


class MailDiscussionTurn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    answer: str = Field(min_length=1, max_length=2000)


class MailDiscussionTarget(BaseModel):
    conversation_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    message_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")


class DiscussionBody(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    history: list[MailDiscussionTurn] = Field(default_factory=list, max_length=4)
    request_id: Optional[str] = Field(default=None, min_length=1, max_length=64, pattern=r"^[a-f0-9]+$")
    attachments: list[attachmod.AttachmentIn] = Field(default_factory=list, max_length=attachmod.MAX_FILES)

    def discussion_files(self) -> list[attachmod.Attachment]:
        try:
            return attachmod.parse(self.attachments)
        except attachmod.AttachmentError as e:
            raise ActionError(422, str(e)) from e


class MailDiscussionBody(DiscussionBody, MailDiscussionTarget):
    pass


class AgentScreenContext(BaseModel):
    section: Literal["morning", "inbox", "mail", "meetings", "calendar", "organigram", "calls", "presence", "settings"]
    label: str = Field(max_length=400)
    text: str = Field(default="", max_length=7200)
    meeting_id: str | None = Field(default=None, max_length=700)


class AgentDiscussionBody(DiscussionBody):
    screen: AgentScreenContext | None = None


class CalendarActionConfirmation(BaseModel):
    proposal_id: str = Field(pattern=r"^[a-f0-9]{32}$")


class MailGestureBody(BaseModel):
    action: Literal["read", "archive", "delete", "restore", "flag", "draft", "preview", "cancel_preview", "send", "respond", "react"]
    message_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    conversation_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    preview_id: str = Field(default="", max_length=400, pattern=r"^[A-Za-z0-9+/=_-]*$")
    text: Optional[str] = Field(default=None, max_length=20000)
    reply_all: bool = False
    read: bool = True
    subject: Optional[str] = Field(default=None, max_length=300)
    # Envoi : les adresses (en minuscules) que l'utilisateur a confirmées dans la boîte de dialogue.
    expect: Optional[list[Annotated[str, Field(max_length=200)]]] = Field(default=None, max_length=60)
    # Brouillon ou envoi : les fichiers à joindre (mêmes limites que dans Teams).
    attachments: list[attachmod.AttachmentIn] = Field(default_factory=list, max_length=attachmod.MAX_FILES)
    # Transfert (brouillon ou envoi) : les adresses saisies ; absent pour une réponse.
    forward_to: Optional[list[Annotated[str, Field(max_length=200)]]] = Field(default=None, max_length=30)
    # Indicateur de suivi : le poser (True) ou le retirer.
    flagged: bool = True
    # Invitation : accepter, provisoire ou refuser, et prévenir (ou non) l'organisateur. `text` : un mot facultatif.
    response: Optional[Literal["accept", "tentative", "decline"]] = None
    send_response: bool = True
    # Annuler un déplacement : le dossier d'origine, rendu par l'archivage ou la suppression.
    folder_id: str = Field(default="", max_length=400, pattern=r"^[A-Za-z0-9+/=_-]*$")
    # Réaction emoji Outlook sur un mail : poser ou retirer.
    reaction: Optional[Literal["like", "heart", "celebrate", "laugh", "surprised", "sad"]] = None
    remove: bool = False


MailAddresses = Optional[list[Annotated[str, Field(max_length=200)]]]


class MailDraftSendBody(BaseModel):
    message_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    conversation_id: str = Field(min_length=8, max_length=400, pattern=r"^[A-Za-z0-9+/=_-]+$")
    # La version ouverte dans l'interface : refusé si le brouillon a changé dans Outlook depuis.
    revision: str = Field(min_length=1, max_length=400)


class MailDraftBody(MailDraftSendBody):
    # Un champ absent n'est pas touché.
    to: MailAddresses = Field(default=None, max_length=30)
    cc: MailAddresses = Field(default=None, max_length=30)
    bcc: MailAddresses = Field(default=None, max_length=30)
    subject: Optional[str] = Field(default=None, max_length=255)
    text: Optional[str] = Field(default=None, max_length=20000)
    attachments: list[attachmod.AttachmentIn] = Field(default_factory=list, max_length=attachmod.MAX_FILES)
    remove_attachments: list[Annotated[str, Field(min_length=8, max_length=600)]] = Field(default_factory=list, max_length=50)


class MailEmptyBody(BaseModel):
    folder: Literal["junkemail", "deleteditems"]
    # Le nombre de mails que l'utilisateur a vu dans la confirmation : jamais plus.
    count: int = Field(ge=1, le=100_000)


class CalendarRespondBody(BaseModel):
    event_id: str = Field(max_length=600)
    response: Literal["accept", "tentative", "decline"]
    send_response: bool = True
    # Un mot pour l'organisateur, quand il est prévenu.
    text: Optional[str] = Field(default=None, max_length=2000)
    subject: Optional[str] = Field(default=None, max_length=300)


class CalendarAttendeeBody(BaseModel):
    address: str = Field(max_length=200)
    name: Optional[str] = Field(default=None, max_length=120)
    optional: bool = False


class CalendarCreateBody(BaseModel):
    subject: str = Field(min_length=1, max_length=255)
    # Instants UTC, « AAAA-MM-JJTHH:MM:SSZ ».
    start: str = Field(max_length=25)
    end: str = Field(max_length=25)
    attendees: list[CalendarAttendeeBody] = Field(default_factory=list, max_length=50)
    online: bool = True
    private: bool = False
    categories: list[Annotated[str, Field(min_length=1, max_length=255)]] = Field(default_factory=list, max_length=50)
    location: Optional[str] = Field(default=None, max_length=200)
    text: Optional[str] = Field(default=None, max_length=4000)


class CalendarUpdateBody(BaseModel):
    event_id: str = Field(min_length=8, max_length=600)
    # Seuls les champs présents sont modifiés. Instants UTC, « AAAA-MM-JJTHH:MM:SSZ ».
    subject: Optional[str] = Field(default=None, max_length=255)
    start: Optional[str] = Field(default=None, max_length=25)
    end: Optional[str] = Field(default=None, max_length=25)
    location: Optional[str] = Field(default=None, max_length=200)
    add_attendees: list[CalendarAttendeeBody] = Field(default_factory=list, max_length=50)
    # Par nom (affiché) ou adresse, tels que l'agenda les montre.
    remove_attendees: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=50)
    label: Optional[str] = Field(default=None, max_length=255)


class CalendarCancelBody(BaseModel):
    event_id: str = Field(min_length=8, max_length=600)
    text: Optional[str] = Field(default=None, max_length=2000)
    label: Optional[str] = Field(default=None, max_length=255)
    # Événement d'une série : lui seul, lui et les suivants, ou toute la série.
    scope: Literal["this", "following", "all"] = "this"


class GoogleCalendarDeleteBody(BaseModel):
    event_id: str = Field(min_length=8, max_length=1100)
    label: Optional[str] = Field(default=None, max_length=255)
    scope: Literal["this", "following", "all"] = "this"


class CalendarScheduleBody(BaseModel):
    addresses: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=20)
    # Instants UTC, « AAAA-MM-JJTHH:MM:SSZ ».
    start: str = Field(max_length=25)
    end: str = Field(max_length=25)
    interval: Literal[15, 30, 60] = 30


class MailSearchBody(BaseModel):
    query: str = Field(max_length=200)


class MailPhotosBody(BaseModel):
    addresses: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=40)


class TranscriptBody(BaseModel):
    thread_id: str = Field(min_length=1, max_length=300)
    mid: str = Field(min_length=1, max_length=40, pattern=r"^[0-9A-Za-z_-]+$")
    directory: Optional[str] = Field(default=None, max_length=400)
    # Diagnostic : la forme de la page de transcription (sans son texte), rien d'enregistré.
    probe: bool = False


class FolderBody(BaseModel):
    directory: Optional[str] = Field(default=None, max_length=400)


class FolderChoiceBody(BaseModel):
    directory: str = Field(min_length=1, max_length=400)


class TranscriptFileBody(BaseModel):
    path: str = Field(min_length=1, max_length=600)
    reveal: bool = False


class DiagnosticBody(BaseModel):
    thread_id: Optional[str] = None


class ResetBody(BaseModel):
    confirm: Literal["RESET"]


class SoulLearningBody(BaseModel):
    enabled: Optional[bool] = None
    every: Optional[int] = None


class SoulBackupBody(BaseModel):
    enabled: Optional[bool] = None
    dir: Optional[str] = None


class MeetingBriefAttendee(BaseModel):
    name: str = Field(max_length=200)
    response: str = Field(default="", max_length=40)
    optional: bool = False


class MeetingBriefBody(BaseModel):
    title: str = Field(default="", max_length=300)
    date: str = Field(min_length=10, max_length=10)
    thread_id: str = Field(default="", max_length=400)
    start: str = Field(default="", max_length=5)
    event_id: str = Field(default="", max_length=400)
    meeting_id: str = Field(default="", max_length=400)
    organizer: str = Field(default="", max_length=200)
    attendees: list[MeetingBriefAttendee] = Field(default_factory=list, max_length=200)
    request_id: Optional[str] = None


class MorningBriefGenerateBody(BaseModel):
    day: Optional[str] = None
    request_id: Optional[str] = None


class MorningTaskAddBody(BaseModel):
    day: Optional[str] = None
    title: str = Field(min_length=1, max_length=240)
    priority: Literal["urgent", "normal", "low"] = "normal"
    note: str = Field(default="", max_length=240)
    source: Literal["mail", "teams", "calendar", "manual"] = "manual"
    source_ref: str = Field(default="", max_length=240)


class MorningTaskPatchBody(BaseModel):
    day: Optional[str] = None
    done: Optional[bool] = None
    title: Optional[str] = Field(default=None, min_length=1, max_length=240)
    priority: Optional[Literal["urgent", "normal", "low"]] = None


class AttachSelftestBody(BaseModel):
    """Auto-test des pièces jointes par les services : l'image, le fichier, ou les deux."""
    parts: Literal["image", "file", "all"] = "all"


class SoulBody(BaseModel):
    filename: str
    content: str


def _error(status: int, message: str, code: Optional[str] = None) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False, "error": message, **({"code": code} if code else {})})


class EngineErrors:
    """An unexpected exception in a route is answered here, inside CORSMiddleware, as the
    usual `{ok: false, error}`. Left to Starlette, the 500 is produced outside CORS: the
    installed app cannot read it and announces an unreachable engine."""

    def __init__(self, app, log: Callable[[str, str], None]):
        self.app = app
        self.log = log

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = False

        async def wrapped(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, wrapped)
        except Exception as e:
            if started:
                raise
            try:
                self.log("warn", f"Erreur interne du moteur ({scope.get('path', '')}) : {type(e).__name__}: {e}")
            except Exception:
                pass
            await _error(500, f"Erreur interne du moteur : {type(e).__name__}")(scope, receive, send)


def create_app(
    driver: Optional[TeamsDriver] = None,
    brain: Optional[Brain] = None,
    brain_factory: Callable[[dict], Brain] = make_brain,
    github_auth: Optional[GithubAuth] = None,
    claude_auth: Optional[ClaudeAuth] = None,
    google_calendar: Optional[GoogleCalendar] = None,
) -> FastAPI:
    watcher = Watcher(driver or make_driver(), brain or brain_factory(cfgmod.load()), brain_factory=brain_factory)
    gh_auth = github_auth or GithubAuth()
    cl_auth = claude_auth or ClaudeAuth()
    google = google_calendar or GoogleCalendar.for_home(cfgmod.HOME)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        watcher.start()
        yield
        watcher.stop()
        gh_auth.cancel()
        cl_auth.cancel()
        google.cancel()

    app = FastAPI(title="Trame", lifespan=lifespan)
    app.state.watcher = watcher
    app.state.github_auth = gh_auth
    watcher.auto_reporter.github_status = gh_auth.status
    watcher.github_status = gh_auth.status
    watcher.google_events = google.events
    # Loopback-only server. Allow the dev origin (Vite) and the packaged Tauri origin
    # (tauri://localhost, http(s)://tauri.localhost) — otherwise POST actions are
    # blocked by CORS in the installed app.
    # Added first, so it runs inside CORS: its 500 carries the CORS headers too.
    app.add_middleware(EngineErrors, log=watcher.log)
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=ALLOWED_ORIGIN.pattern,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _mcp_lan_open() -> bool:
        mcp = watcher.cfg.get("mcp") or {}
        return bool(mcp.get("enabled") and mcp.get("lan"))

    # Set by run.py: the interfaces are chosen when the engine starts.
    app.state.lan_listening = False
    app.add_middleware(LocalOnly, lan_open=_mcp_lan_open)

    @app.exception_handler(ActionError)
    async def _action_error(_req: Request, exc: ActionError):
        return _error(exc.status, exc.message, exc.code)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_req: Request, exc: RequestValidationError):
        details = "; ".join(
            f"{'.'.join(str(p) for p in e.get('loc', ()) if p != 'body') or 'corps'} : {e.get('msg', '')}"
            for e in exc.errors()
        )
        return _error(422, f"Requête invalide — {details}")

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_req: Request, exc: StarletteHTTPException):
        message = "Ressource introuvable." if exc.status_code == 404 else str(exc.detail)
        return _error(exc.status_code, message)

    def state_payload() -> str:
        watcher.refresh_auto_today()
        return watcher.state.model_dump_json(by_alias=True)

    @app.get("/api/state")
    def get_state():
        return json.loads(state_payload())

    @app.get("/api/photos")
    def get_photos():
        return {"rev": watcher.state.photos_rev, "photos": watcher.photos_by_name()}

    @app.post("/api/pause")
    def set_pause(body: PauseBody):
        watcher.set_paused(body.paused)
        return {"ok": True, "paused": body.paused}

    @app.post("/api/favorite/{thread_id:path}")
    def set_favorite(thread_id: str, body: FavoriteBody):
        return {"ok": True, "favorites": watcher.set_favorite(thread_id, body.favorite)}

    @app.post("/api/mute/{thread_id:path}")
    def set_muted(thread_id: str, body: MuteBody):
        """Coupe (ou rétablit) les notifications de la conversation dans Teams."""
        return {"ok": True, "muted": watcher.set_muted(thread_id, body.muted)}

    @app.post("/api/archive/{thread_id:path}")
    def set_archived(thread_id: str, body: ArchiveBody):
        return {"ok": True, "archived": watcher.set_archived(thread_id, body.archived)}

    @app.get("/api/archive")
    def archive_status():
        return {"ok": True, "archived": watcher.archived_view(), "can_hide_in_teams": watcher.can_hide_in_teams()}

    @app.put("/api/favorites")
    def reorder_favorites(body: FavoritesOrderBody):
        return {"ok": True, "favorites": watcher.reorder_favorites(body.order)}

    @app.post("/api/mode/{thread_id:path}")
    def set_mode(thread_id: str, body: ModeBody):
        watcher.set_mode(thread_id, body.mode)
        return {"ok": True}

    @app.put("/api/watchlist")
    def put_watchlist(body: list[WatchlistItem]):
        count = watcher.upsert_watchlist((i.thread_id, i.watch, i.mode) for i in body)
        return {"ok": True, "count": count, "missing": list(watcher._last_missing)}

    @app.post("/api/conversations/refresh")
    def refresh_conversations():
        return {"ok": True, "count": watcher.refresh_conversations()}

    @app.get("/api/teams/saved")
    def teams_saved(limit: int = 50):
        """Messages enregistrés dans Teams (lecture seule)."""
        return {"ok": True, **watcher.saved_messages(max(1, min(200, limit)))}

    @app.get("/api/teams/preferences")
    def teams_preferences(fresh: bool = False):
        """Conversations épinglées dans Teams et réactions récentes (lecture seule)."""
        return {"ok": True, **watcher.teams_preferences(fresh),
                # Dernier alignement des favoris de Trame sur les épinglées (None : pas encore).
                "pinned_sync": getattr(watcher, "pinned_sync", None)}

    @app.get("/api/teams/channels")
    def teams_channels(fresh: bool = False):
        """Équipes Teams de l'utilisateur et leurs canaux (lecture seule)."""
        return {"ok": True, **watcher.teams_channels(fresh)}

    @app.post("/api/calls/link")
    def call_link(body: CallBody):
        """Le lien Teams d'un appel (audio ou vidéo) vers une conversation ou une personne de
        l'historique. La fenêtre d'appel de Trame l'ouvre ; rien ne sonne avant."""
        return {"ok": True, **watcher.call_link(body.thread_id, body.mri, body.video, body.name)}

    @app.get("/api/teams/activity")
    def teams_activity(limit: int = 50, calls: bool = True, kind: Optional[str] = None):
        """Flux « Activité » de Teams (mentions, réponses, réactions) et derniers appels."""
        if kind is not None and kind not in ("mention", "reply", "reaction", "other"):
            raise ActionError(400, "kind : mention, reply, reaction ou other.")
        return {"ok": True, **watcher.teams_activity(max(1, min(200, limit)), calls, kind)}

    @app.post("/api/teams/activity/read")
    def teams_activity_read(body: ActivityReadBody):
        """Marque lue dans Teams une notification du flux d'activité (`id`), ou toutes (`all`)."""
        if body.all == bool(body.id):
            raise ActionError(400, "id d'une notification, ou all : l'un ou l'autre.")
        watcher.mark_activity_read(body.id, body.all)
        return {"ok": True}

    @app.get("/api/conversations/older")
    def older_conversations(q: str = "", offset: int = 0, limit: int = 50):
        """Conversations que Teams connaît et que la liste ne montre pas (les plus anciennes)."""
        return {"ok": True, **watcher.older_conversations(q, max(0, offset), max(1, min(100, limit)))}

    @app.post("/api/conversations/older/open")
    def open_older_conversation(body: OpenOlderBody):
        """Ajoute à la liste une conversation trouvée dans les anciennes."""
        entity = watcher.open_older(body.thread_id)
        return {"ok": True, "conversation": json.loads(entity.model_dump_json())}

    @app.post("/api/conversations/meeting/open")
    def open_meeting_conversation(body: OpenMeetingChatBody):
        """Ajoute à la liste la conversation d'une réunion du calendrier."""
        entity = watcher.open_meeting_chat(body.chat_id)
        return {"ok": True, "conversation": json.loads(entity.model_dump_json())}

    @app.post("/api/conversations/start")
    def start_conversation(body: StartBody):
        """Opens (or creates) the private chat with someone, then lists it, unfollowed."""
        entity = watcher.start_conversation(body.name)
        return {"ok": True, "conversation": json.loads(entity.model_dump_json())}

    @app.post("/api/drafts/{draft_id}/send")
    def send_draft(draft_id: str, body: Optional[SendBody] = None):
        queued = watcher.send_draft(draft_id, body.text if body else None, body.reply_to if body else None,
                                    body.mentions if body else None, _files(body), force=bool(body and body.force),
                                    learn=True)
        # Teams pas prêt : le message attend dans la file d'envoi et partira seul.
        if queued:
            return {"ok": True, "queued": queued.model_dump()}
        message_id = watcher.delivered_message_id()
        return {"ok": True, "message_id": message_id} if message_id else {"ok": True}

    @app.post("/api/drafts/{draft_id}/compose")
    def compose_draft(draft_id: str, body: Optional[TextBody] = None):
        watcher.compose_draft(draft_id, body.text if body else None, body.reply_to if body else None)
        return {"ok": True}

    @app.post("/api/drafts/{draft_id}/seen")
    def draft_seen(draft_id: str):
        watcher.draft_seen(draft_id)
        return {"ok": True}

    @app.post("/api/drafts/{draft_id}/dismiss")
    def dismiss_draft(draft_id: str):
        watcher.dismiss_draft(draft_id, learn=True)
        return {"ok": True}

    @app.post("/api/follow-ups/{item_id}/send")
    def follow_up_send(item_id: str, body: Optional[FollowUpSendBody] = None):
        """Relance envoyée sur ton clic, par le chemin d'un envoi à la main."""
        queued = watcher.send_follow_up(item_id, body.text if body else None)
        return {"ok": True, "queued": queued.model_dump()} if queued else {"ok": True}

    @app.post("/api/follow-ups/{item_id}/snooze")
    def follow_up_snooze(item_id: str, body: Optional[SnoozeBody] = None):
        watcher.snooze_follow_up(item_id, body.hours if body else 24)
        return {"ok": True}

    @app.post("/api/follow-ups/{item_id}/ignore")
    def follow_up_ignore(item_id: str):
        watcher.ignore_follow_up(item_id)
        return {"ok": True}

    @app.post("/api/catchup")
    def catchup():
        queued = watcher.catchup()
        return {"ok": True, "queued": queued, "unread": watcher.last_catchup_unread}

    @app.get("/api/settings")
    def get_settings():
        return {"ok": True, "settings": watcher.get_settings().model_dump()}

    @app.put("/api/settings")
    def put_settings(body: SettingsPatch):
        return {"ok": True, "settings": watcher.update_settings(body).model_dump()}

    @app.get("/api/labs/my-day")
    def labs_my_day(day: Optional[str] = None):
        """Réglages › Labs › Ma journée : synthèse d'un jour (aujourd'hui par défaut)."""
        if not watcher.get_settings().labs.my_day:
            raise ActionError(409, "L'essai « Ma journée » est désactivé (Réglages › Labs).")
        try:
            when = date.fromisoformat(day) if day else date.today()
        except ValueError:
            raise ActionError(422, "Jour invalide (attendu : AAAA-MM-JJ).") from None
        return {"ok": True, "summary": watcher.labs_my_day(when)}

    @app.get("/api/labs/reach-times")
    def labs_reach_times():
        """Réglages › Labs › Quand joindre : tendance horaire des personnes des conversations 1:1."""
        if not watcher.get_settings().labs.reach_times:
            raise ActionError(409, "L'essai « Quand joindre » est désactivé (Réglages › Labs).")
        return {"ok": True, "people": watcher.labs_reach_times()}

    def copilot_command() -> tuple[str, list[str] | None]:
        config = watcher.cfg.get("brain", {}).get("copilot") or {}
        return config.get("command", "gh"), config.get("args")

    def copilot_setup_state(command: str, args: list[str] | None, installed: bool) -> dict:
        signed_in, account = copilot_cli.auth_status(command, args) if installed else (None, None)
        return {
            "ok": True,
            "installed": installed,
            "can_install": command == "gh" and copilot_cli.windows_installer() is not None,
            "signed_in": signed_in,
            "account": account,
        }

    @app.get("/api/settings/copilot/setup")
    def copilot_setup():
        if os.environ.get("TRAME_BRAIN") == "mock":
            return {"ok": True, "installed": True, "can_install": False, "signed_in": None, "account": None}
        command, args = copilot_command()
        return copilot_setup_state(command, args, copilot_cli.cli_installed(command, args))

    @app.post("/api/settings/copilot/install")
    def copilot_install():
        command, args = copilot_command()
        winget = copilot_cli.windows_installer()
        if not winget or command != "gh" or os.environ.get("TRAME_BRAIN") == "mock":
            raise ActionError(409, "L’installation de Copilot depuis Trame nécessite WinGet sur Windows.")
        try:
            copilot_cli.install_cli(command, args, winget)
        except (OSError, subprocess.SubprocessError):
            raise ActionError(502, "WinGet n’a pas pu installer Copilot. Vérifie que le poste autorise l’installation.") from None
        return copilot_setup_state(command, args, installed=True)

    @app.post("/api/settings/copilot/login")
    def copilot_login():
        if os.environ.get("TRAME_BRAIN") == "mock":
            raise ActionError(409, "La connexion Copilot est indisponible en mode démo.")
        command, args = copilot_command()
        try:
            copilot_cli.login_cli(command, args)
        except (OSError, subprocess.SubprocessError):
            raise ActionError(502, "La connexion à Copilot n’a pas abouti. Tu peux réessayer.") from None
        return copilot_setup_state(command, args, installed=True)

    @app.get("/api/settings/copilot/models")
    def copilot_models():
        if os.environ.get("TRAME_BRAIN") == "mock":
            return {"ok": True, "models": []}
        try:
            models = copilot_cli.list_models(*copilot_command())
        except copilot_cli.CopilotAuthRequired as e:
            raise ActionError(401, str(e), code="copilot_auth_required") from None
        except (OSError, subprocess.SubprocessError, ValueError):
            raise ActionError(503, "Catalogue Copilot indisponible. Vérifie que la CLI Copilot est installée, à jour et connectée.") from None
        return {"ok": True, "models": models}

    @app.get("/api/mcp/network")
    def mcp_network():
        """Where other machines reach the MCP server. `listening` says whether this run of
        the engine listens beyond loopback: a change of `mcp.lan` applies at the next start."""
        return {"ok": True, "listening": bool(app.state.lan_listening), "addresses": lanmod.addresses()}

    @app.get("/api/mcp/history")
    def mcp_history(agent: str = "", limit: int = 20):
        """Les derniers appels d'un assistant (clé commune si `agent` est vide) : outil, date, abouti ou non."""
        return {"ok": True, "calls": mcp_router.history.last(agent, max(1, min(200, limit)))}

    def _normalize_remote_url(raw: str) -> str:
        u = raw.strip().rstrip("/")
        if not (u.startswith("http://") or u.startswith("https://")):
            raise ActionError(422, "L'adresse du serveur doit commencer par http:// ou https://.")
        return u

    def _open_remote(req: urlrequest.Request, timeout: int):
        try:
            ip = ip_address(urlsplit(req.full_url).hostname or "")
        except ValueError:
            ip = None
        if ip is not None and (ip.is_loopback or lanmod.is_lan(ip)):
            return urlrequest.build_opener(urlrequest.ProxyHandler({})).open(req, timeout=timeout)
        return urlrequest.urlopen(req, timeout=timeout)

    @app.get("/api/mcp/remotes/discover")
    def mcp_remote_discover():
        return {"ok": True, "servers": discover_servers()}

    @app.post("/api/mcp/remotes/check")
    def mcp_remote_check(body: RemoteServerCheckBody):
        url = _normalize_remote_url(body.url)
        try:
            req = urlrequest.Request(f"{url}/health", method="GET")
            with _open_remote(req, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            return {"ok": True, "status": "offline", "teamsAuthenticated": False, "outlookAuthenticated": False, "error": str(exc)}
        browser = data.get("browser") or {}
        teams_ok = bool(browser.get("teamsAuthenticated"))
        outlook_ok = bool(browser.get("outlookAuthenticated"))
        paired = bool((data.get("pairing") or {}).get("paired"))
        status = "online" if (teams_ok or outlook_ok) else ("standby" if paired or data.get("ok") else "offline")
        return {
            "ok": True,
            "status": status,
            "paired": paired,
            "teamsAuthenticated": teams_ok,
            "outlookAuthenticated": outlook_ok,
        }

    @app.post("/api/mcp/remotes/pair")
    def mcp_remote_pair(body: RemoteServerPairBody):
        import time as _time
        import urllib.error
        import uuid
        url = _normalize_remote_url(body.url)
        payload = json.dumps({"code": body.code, "session": body.session}).encode("utf-8")
        req = urlrequest.Request(
            f"{url}/api/pairing/claim",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _open_remote(req, timeout=45) as resp:
                remote_res = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            try:
                msg = json.loads(detail).get("error") or detail
            except Exception:
                msg = detail
            raise ActionError(exc.code, f"Serveur Linux : {msg}")
        except Exception as exc:
            raise ActionError(502, f"Impossible de joindre le serveur Linux ({url}) : {exc}")

        applied = remote_res.get("applied") or {}
        teams_ok = bool(applied.get("teamsAuthenticated"))
        outlook_ok = bool(applied.get("outlookAuthenticated"))
        status = "online" if (teams_ok or outlook_ok) else "standby"

        cfg = cfgmod.load()
        current = settingsmod.from_config(cfg).mcp.remote_servers
        server_id = body.id or f"srv-{uuid.uuid4().hex[:8]}"
        entry = settingsmod.RemoteMcpServer(
            id=server_id,
            name=body.name.strip(),
            url=url,
            transport=body.transport,
            last_synced_at=_time.time(),
            last_status=status,
            teams_authenticated=teams_ok,
            outlook_authenticated=outlook_ok,
        )
        updated = [s for s in current if s.id != server_id and s.url.rstrip("/") != url]
        updated.append(entry)
        patch = SettingsPatch.model_validate({"mcp": {"remote_servers": [s.model_dump() for s in updated]}})
        new_cfg, new_settings = settingsmod.apply(cfg, patch)
        cfgmod.save(new_cfg)
        return {
            "ok": True,
            "server": entry.model_dump(),
            "remote": remote_res,
            "settings": new_settings.model_dump(),
        }

    @app.post("/api/threads/{thread_id:path}/brief")
    def post_brief(thread_id: str, body: Optional[BriefBody] = None):
        brief = watcher.generate_brief(thread_id, body.last_messages if body else None, body.range if body else None)
        return {"ok": True, "brief": brief.model_dump()}

    @app.get("/api/threads/{thread_id:path}/messages")
    def thread_messages(thread_id: str, last: int = 30, fresh: bool = False):
        # top: the start of the conversation was reached, there is nothing older to load.
        messages, top = watcher.thread_history(thread_id, max(5, min(500, last)), fresh)
        # meeting: a meeting chat's join link and whether it is in progress (else null).
        return {"ok": True, "messages": messages, "top": top, "meeting": watcher.thread_meeting(thread_id)}

    @app.get("/api/threads/{thread_id:path}/window")
    def thread_window(thread_id: str, anchor: str, direction: str = "around", size: int = 40):
        """Messages autour d'un message (résultat de recherche, enregistré, épinglé, activité),
        ou la suite plus ancienne / plus récente à partir d'un repère (`older`, `newer`)."""
        return {"ok": True, **watcher.thread_window(thread_id, anchor, direction, size)}

    @app.get("/api/threads/{thread_id:path}/receipts")
    def thread_receipts(thread_id: str):
        """Accusés de lecture : qui a vu tes derniers messages (rien si Teams les a coupés)."""
        return {"ok": True, **watcher.thread_receipts(thread_id)}

    @app.post("/api/threads/{thread_id:path}/typing")
    def thread_typing(thread_id: str, body: TypingBody):
        """« En train d'écrire » signalé à Teams depuis la zone de saisie (sans preuve ni réessai)."""
        return {"ok": True, **watcher.send_typing(thread_id, body.active)}

    @app.get("/api/threads/{thread_id:path}/pinned")
    def thread_pinned(thread_id: str):
        """Messages épinglés de la conversation dans Teams (Graph, lecture seule)."""
        return {"ok": True, **watcher.pinned_messages(thread_id)}

    @app.get("/api/threads/{thread_id:path}/members")
    def thread_members(thread_id: str, fresh: bool = False):
        """Membres d'une conversation de groupe, leur présence et leur photo (lecture seule)."""
        return {"ok": True, **watcher.conversation_members(thread_id, fresh)}

    @app.get("/api/threads/{thread_id:path}/activity")
    def thread_activity(thread_id: str):
        # typing / typing_text: someone is writing; seen: your last message was read.
        return {"ok": True, **watcher.thread_activity(thread_id)}

    @app.get("/api/search")
    def search_messages(q: str = "", limit: int = 50):
        return {"ok": True, **watcher.search_messages(q, max(1, min(200, limit)))}

    @app.post("/api/search/teams")
    def search_teams(body: SearchBody):
        return {"ok": True, **watcher.search_teams(body.q, body.limit, body.deep)}

    @app.get("/api/me/status")
    def get_my_status():
        """Own Teams status and status message (opens Teams' profile menu, then closes it)."""
        return {"ok": True, **watcher.my_status()}

    @app.post("/api/me/status")
    def post_my_status(body: StatusBody):
        return {"ok": True, **watcher.set_my_status(body.presence, body.duration, body.until)}

    @app.post("/api/me/status-message/suggest")
    def suggest_status_message(body: Optional[StatusMessageBody] = None):
        """A status message proposed in the user's voice. Nothing is sent to Teams."""
        return {"ok": True, **watcher.suggest_status_message(body.text if body else "")}

    @app.post("/api/me/status-message")
    def post_status_message(body: StatusMessageBody):
        return {"ok": True, **watcher.set_status_message(body.text)}

    @app.get("/api/meetings")
    def meetings():
        """Finished meetings of the recent meeting chats (opens them in Teams intégré)."""
        return {"ok": True, **watcher.meetings()}

    @app.get("/api/calendar")
    def calendar(start: str, end: str):
        """L'agenda Teams du jour `start` au jour `end` (AAAA-MM-JJ), lu sur Graph dans la page,
        et les réunions connues (transcriptions) : rien n'est ouvert dans la fenêtre Teams."""
        return {"ok": True, **watcher.calendar(start, end)}

    @app.get("/api/calendar/event-body")
    def calendar_event_body(event_id: str, day: date, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return {"ok": True, **watcher.calendar_event_body(event_id, day)}

    @app.get("/api/calendar/google/status")
    def google_calendar_status(response: Response):
        response.headers["Cache-Control"] = "no-store"
        return {"ok": True, **google.status()}

    @app.put("/api/calendar/google/client")
    def google_calendar_configure(body: GoogleCalendarClient):
        google.configure(body.client_id, body.client_secret)
        return {"ok": True, **google.status()}

    @app.post("/api/calendar/google/connect")
    def google_calendar_connect(response: Response, renew: bool = False):
        response.headers["Cache-Control"] = "no-store"
        return {"ok": True, **google.connect(renew)}

    @app.delete("/api/calendar/google/connection")
    def google_calendar_disconnect(pending: bool = False):
        """`pending` : abandonne seulement le consentement en cours, le compte déjà connecté reste."""
        google.cancel() if pending else google.disconnect()
        return {"ok": True}

    @app.post("/api/calendar/google/delete")
    def google_calendar_delete(body: GoogleCalendarDeleteBody):
        """Supprimer un événement Google, lui et les suivants, ou toute sa série : jamais rejoué."""
        name = f"« {body.label[:60]} »" if body.label else "un événement"
        try:
            out = google.delete(body.event_id, body.scope)
        except ActionError as e:
            if e.code == "uncertain":
                watcher.log("warn", f"Suppression de {name} dans Google Agenda non confirmée : vérifie l'agenda avant de recommencer")
            raise
        extent = {"this": "", "following": ", avec les suivants", "all": ", toute la série"}[body.scope]
        watcher.log("info", f"Événement supprimé de Google Agenda : {name}{extent}")
        return {"ok": True, **out}

    @app.get("/api/calendar/google")
    def google_calendar_events(start: date, end: date, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return {"ok": True, "events": google.agenda(start, end)}

    @app.post("/api/calendar/respond")
    def calendar_respond(body: CalendarRespondBody):
        """Accepter, provisoire ou refuser une invitation depuis le calendrier, par Outlook web, vérifié puis prouvé."""
        return {"ok": True, **watcher.calendar_respond(body.event_id, body.response, body.send_response,
                                                       body.text or "", body.subject or "")}

    @app.post("/api/calendar/create")
    def calendar_create(body: CalendarCreateBody):
        """Créer un événement dans l'agenda (« Nouvelle réunion »), par Outlook web : une seule écriture, jamais rejouée."""
        return {"ok": True, **watcher.calendar_create(body.subject, body.start, body.end,
                                                      [a.model_dump() for a in body.attendees], body.online,
                                                      body.location or "", body.text or "", body.private, body.categories)}

    @app.get("/api/calendar/categories")
    def calendar_categories():
        """Les catégories de la boîte Outlook, avec leur couleur."""
        return {"ok": True, **watcher.calendar_categories()}

    @app.post("/api/calendar/update")
    def calendar_update(body: CalendarUpdateBody):
        """Modifier une réunion que j'organise, par Outlook web : seuls les champs changés, une écriture prouvée."""
        return {"ok": True, **watcher.calendar_update(body.event_id, body.subject, body.start, body.end, body.location,
                                                      [a.model_dump() for a in body.add_attendees],
                                                      body.remove_attendees, body.label or "")}

    @app.post("/api/calendar/cancel")
    def calendar_cancel(body: CalendarCancelBody):
        """Annuler une réunion que j'organise (prévient les participants) ou supprimer un événement sans participant."""
        return {"ok": True, **watcher.calendar_cancel(body.event_id, body.text or "", body.label or "", body.scope)}

    @app.post("/api/calendar/schedule")
    def calendar_schedule(body: CalendarScheduleBody):
        """Les disponibilités des participants (assistant de planification), par Outlook web : lecture seule."""
        return {"ok": True, **watcher.calendar_schedule(body.addresses, body.start, body.end, body.interval)}

    @app.get("/api/mail")
    def mail_inbox(folder: str = "inbox"):
        """Un dossier Outlook (la boîte de réception par défaut), lu sur Graph : lecture seule."""
        return {"ok": True, **watcher.mail_inbox(folder)}

    @app.get("/api/mail/folders")
    def mail_folders():
        """Non lus et total de chaque dossier Outlook : lecture seule."""
        return {"ok": True, **watcher.mail_folders()}

    @app.post("/api/mail/search")
    def mail_search(body: MailSearchBody):
        """Les mails de toute la boîte Outlook qui répondent au texte : lecture seule. En POST : le
        texte cherché ne se retrouve pas dans une adresse journalisée."""
        return {"ok": True, "messages": watcher.mail_search(body.query, 50, bodies=False)["messages"]}

    @app.post("/api/mail/files")
    def mail_list_files(body: dict = Body(...)):
        """Les noms des pièces jointes de quelques mails de la liste (jamais leur contenu)."""
        ids = body.get("ids")
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids) or len(ids) > 30:
            raise ActionError(422, "Liste de mails illisible.")
        return {"ok": True, **watcher.mail_list_files(ids)}

    @app.post("/api/outlook-web/capture")
    def outlook_web_capture(body: dict = Body(...)):
        """Le relevé d'Outlook web (structure des appels seulement), envoyé par sa fenêtre."""
        watcher.set_outlook_capture(body)
        return {"ok": True}

    @app.get("/api/outlook-web/wanted")
    def outlook_web_wanted():
        """Une demande d'ouverture ou de fermeture de la fenêtre Outlook web (MCP), prise une fois."""
        return {"ok": True, "request": watcher.take_outlook_request()}

    @app.post("/api/outlook-web/applied")
    def outlook_web_applied(body: dict = Body(...)):
        """L'interface rend compte d'une demande d'ouverture ou de fermeture d'Outlook web."""
        watcher.set_outlook_applied(body.get("open") is True, body.get("error"))
        return {"ok": True}

    @app.get("/api/outlook-web/capture")
    def outlook_web_capture_read():
        """Le dernier relevé d'Outlook web, pour le diagnostic de la voie B."""
        return {"ok": True, **watcher.outlook_capture()}

    @app.get("/api/mail/ready")
    def mail_ready():
        """Les mails sont-ils lisibles maintenant ? Sans appel à Graph, sans journal."""
        return {"ok": True, **watcher.mail_ready()}

    @app.get("/api/mail/thread")
    def mail_thread(id: str, rich: bool = False, calm: bool = False):
        """Les mails d'une conversation Outlook : lecture seule. `calm` : lue d'avance, sans urgence."""
        return {"ok": True, **watcher.mail_thread(id, rich=rich, calm=calm)}

    @app.post("/api/mail/propose")
    def mail_propose(body: MailProposeBody):
        """Une réponse au dernier mail du fil, rédigée par le cerveau : rien n'est écrit dans Outlook."""
        return {"ok": True, **watcher.mail_propose(body.conversation_id, body.reply_all, body.expected_message_id)}

    @app.post("/api/mail/discuss/suggestions")
    def mail_discussion_suggestions(body: MailDiscussionTarget):
        """Deux ou trois questions pour ouvrir la discussion privée sur le mail."""
        return {"ok": True, "questions": watcher.mail_discussion_suggestions(body.conversation_id, body.message_id)}

    @app.post("/api/mail/discuss")
    def mail_discuss(body: MailDiscussionBody):
        """Une question privée à propos d'un mail, avec propositions d’agenda à confirmer."""
        return {"ok": True, **watcher.mail_discuss(body.conversation_id, body.message_id, body.question,
                                                  [turn.model_dump() for turn in body.history],
                                                  request_id=body.request_id, data=mcp_router.agent_data,
                                                  attachments=body.discussion_files())}

    @app.post("/api/mail/discuss/calendar/confirm")
    def confirm_calendar_action(body: CalendarActionConfirmation):
        watcher.apply_calendar_action(body.proposal_id)
        return {"ok": True}

    @app.post("/api/agent/discuss")
    def agent_discuss(body: AgentDiscussionBody):
        return {"ok": True, **watcher.agent_discuss(
            body.question, [turn.model_dump() for turn in body.history],
            data=mcp_router.agent_data, attachments=body.discussion_files(),
            screen=body.screen.model_dump() if body.screen else None, request_id=body.request_id,
        )}

    @app.post("/api/mail/gesture")
    def mail_gesture(body: MailGestureBody):
        """Lu / non lu, indicateur, archive, suppression, brouillon ou envoi (réponse, transfert), réponse à une invitation, dans Outlook, vérifié puis prouvé."""
        if body.attachments and body.action not in ("draft", "preview", "send"):
            raise ActionError(422, "Pièces jointes seulement pour un brouillon ou un envoi.")
        try:
            files = attachmod.parse(body.attachments)
            rendered = render_dedalus_mail(body.text or "", stripe=False) if body.action == "preview" else None
        except attachmod.AttachmentError as e:
            raise ActionError(422, f"Rien n'a été fait : {e}") from None
        except ValueError as e:
            raise ActionError(422, str(e)) from None
        more = {"preview_id": body.preview_id} if body.preview_id else {}
        if body.folder_id:
            more["folder_id"] = body.folder_id
        if rendered:
            more["reply_html"] = rendered["html"]
        return watcher.mail_gesture(body.action, body.message_id, body.conversation_id, rendered["text"] if rendered else body.text or "",
                                    body.reply_all, body.read, body.subject or "", expect=body.expect,
                                    files=files or None, forward_to=body.forward_to, flagged=body.flagged,
                                    response=body.response or "", send_response=body.send_response,
                                    reaction=body.reaction or "", remove=body.remove, **more)

    @app.get("/api/mail/draft")
    def mail_draft(message_id: str, conversation_id: str):
        """Un brouillon Outlook prêt à être modifié : destinataires, objet, texte, pièces jointes."""
        return {"ok": True, **watcher.mail_draft_open(message_id, conversation_id, rich=True)}

    @app.post("/api/mail/draft/send")
    def mail_draft_send(body: MailDraftSendBody):
        """Envoie un brouillon Outlook après confirmation, s'il n'a pas changé depuis l'aperçu."""
        return {"ok": True, **watcher.mail_draft_send(body.message_id, body.conversation_id, body.revision)}

    @app.post("/api/mail/draft")
    def mail_draft_save(body: MailDraftBody):
        """Enregistre un brouillon modifié dans Trame : seuls les champs donnés changent. Rien n'est envoyé."""
        try:
            files = attachmod.parse(body.attachments)
            html = None
            if body.text is not None:
                html = render_dedalus_mail(body.text, stripe=False)["html"] if body.text.strip() else ""
        except attachmod.AttachmentError as e:
            raise ActionError(422, f"Rien n'a été fait : {e}") from None
        except ValueError as e:
            raise ActionError(422, str(e)) from None
        return {"ok": True, **watcher.mail_draft_save(
            body.message_id, body.conversation_id, add=files, remove=body.remove_attachments, revision=body.revision,
            to=body.to, cc=body.cc, bcc=body.bcc, subject=body.subject, text_html=html)}

    @app.post("/api/mail/empty")
    def mail_empty(body: MailEmptyBody):
        """Vider Indésirables (vers Éléments supprimés) ou Éléments supprimés (effacé comme dans Outlook), après confirmation."""
        return {"ok": True, **watcher.mail_empty(body.folder, body.count)}

    @app.post("/api/mail/photos")
    def mail_photos(body: MailPhotosBody):
        """Les photos de profil des personnes des mails (data URL), lues par Outlook web."""
        return {"ok": True, **watcher.mail_photos(body.addresses)}

    @app.get("/api/mail/attachment")
    def mail_attachment(message_id: str, conversation_id: str, attachment_id: str):
        """Le contenu d'une pièce jointe d'un mail (base64, 10 Mo au plus), pour l'ouvrir ou l'enregistrer."""
        return {"ok": True, **watcher.mail_attachment(message_id, conversation_id, attachment_id)}

    @app.get("/api/mail/mime")
    def mail_mime(message_id: str, conversation_id: str):
        """Le mail entier (MIME, base64, 25 Mo au plus), pour l'enregistrer en .eml."""
        return {"ok": True, **watcher.mail_mime(message_id, conversation_id)}

    @app.get("/api/meetings/known")
    def meetings_known():
        """The meetings of the last reading, kept on this computer: Teams is not read."""
        return {"ok": True, **watcher.known_meetings()}

    @app.post("/api/meetings/transcript")
    def meeting_transcript(body: TranscriptBody):
        """Read one meeting's transcript in Teams and save it as a .vtt on this computer."""
        if body.probe:
            return {"ok": True, **watcher.probe_transcript(body.thread_id, body.mid)}
        return {"ok": True, **watcher.save_transcript(body.thread_id, body.mid, body.directory)}

    @app.post("/api/meetings/open-folder")
    def meetings_open_folder(body: FolderBody):
        """Open the transcripts folder in the Explorer (created when missing)."""
        return {"ok": True, **watcher.open_transcripts_folder(body.directory)}

    @app.get("/api/meetings/folder")
    def meetings_folder():
        """The transcripts folder, without reading Teams nor opening anything."""
        return {"ok": True, **watcher.transcripts_folder()}

    @app.post("/api/meetings/folder")
    def meetings_set_folder(body: FolderChoiceBody):
        """Choose the transcripts folder (remembered), without opening anything."""
        return {"ok": True, **watcher.set_transcripts_folder(body.directory)}

    @app.post("/api/meetings/file")
    def meetings_open_file(body: TranscriptFileBody):
        """Open a saved .vtt, or show it selected in the Explorer (reveal)."""
        return {"ok": True, **watcher.open_transcript_file(body.path, body.reveal)}

    @app.post("/api/threads/{thread_id:path}/send")
    def thread_send(thread_id: str, body: ThreadSendBody):
        queued = watcher.send_manual(thread_id, body.text or "", body.reply_to, body.mentions, _files(body), force=body.force,
                                     learn=True, draft_id=body.draft_id)
        if queued:
            return {"ok": True, "queued": queued.model_dump()}
        message_id = watcher.delivered_message_id()
        return {"ok": True, "message_id": message_id} if message_id else {"ok": True}

    @app.post("/api/files/link")
    def file_link(body: FileLinkBody):
        """A received file's direct download link (play a video in Trame, save a file)."""
        return {"ok": True, "link": watcher.file_link(body.url, body.thread_id, body.share)}

    @app.get("/api/attachments")
    def attachments_info():
        """Whether this Teams driver can attach files, and the limits the UI shows."""
        return {"ok": True, **watcher.attachments_info()}

    @app.post("/api/threads/{thread_id:path}/react")
    def thread_react(thread_id: str, body: ReactBody):
        watcher.react(thread_id, body.message, body.reaction, remove=body.remove)
        return {"ok": True}

    # --- Actions sur un message par les services de Teams (docs/teams-web-api.md § 22) ---
    @app.get("/api/threads/{thread_id:path}/message-actions")
    def thread_message_actions(thread_id: str):
        """Ce qui est offert sur les messages de cette conversation (enregistrer, épingler,
        transférer, traduire, programmer) : une action indisponible n'est pas annoncée."""
        return {"ok": True, "actions": watcher.message_actions(thread_id)}

    @app.post("/api/threads/{thread_id:path}/save")
    def thread_save_message(thread_id: str, body: SaveMessageBody):
        """Enregistre un message dans Teams (« Enregistrés ») ou l'en retire, prouvé par relecture."""
        watcher.save_message(thread_id, body.message, body.saved)
        return {"ok": True, "saved": body.saved}

    @app.post("/api/threads/{thread_id:path}/pin")
    def thread_pin_message(thread_id: str, body: PinMessageBody):
        """Épingle un message en haut de la conversation dans Teams, ou le désépingle."""
        watcher.pin_message(thread_id, body.message, body.pinned)
        return {"ok": True, "pinned": body.pinned}

    @app.post("/api/threads/{thread_id:path}/forward")
    def thread_forward(thread_id: str, body: ForwardBody):
        """Transfère 1 à 5 messages vers une conversation connue de Trame, avec un mot facultatif."""
        return {"ok": True, **watcher.forward_messages(thread_id, body.messages, body.to_thread_id, body.comment)}

    @app.post("/api/threads/{thread_id:path}/translate")
    def thread_translate(thread_id: str, body: TranslateBody):
        """Traduction d'un message par Teams (lecture seule), en français sauf demande contraire."""
        return {"ok": True, **watcher.translate_message(thread_id, body.message, body.language)}

    @app.get("/api/threads/{thread_id:path}/scheduled")
    def thread_scheduled(thread_id: str):
        """Messages programmés de la conversation (lecture seule)."""
        return {"ok": True, **watcher.scheduled_messages(thread_id)}

    @app.post("/api/threads/{thread_id:path}/schedule")
    def thread_schedule(thread_id: str, body: ScheduleBody):
        """Programme l'envoi d'un texte par Teams, prouvé par relecture de la liste."""
        return {"ok": True, "scheduled": watcher.schedule_message(thread_id, body.text, body.at)}

    @app.post("/api/threads/{thread_id:path}/scheduled/cancel")
    def thread_scheduled_cancel(thread_id: str, body: ScheduledCancelBody):
        """Annule un message programmé de cette conversation."""
        watcher.cancel_scheduled(thread_id, body.id)
        return {"ok": True}

    @app.post("/api/undo/{undo_id}")
    def undo_auto(undo_id: str):
        """Take back an automatic reply (deleted in Teams), within its window."""
        watcher.undo_auto(undo_id)
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/delete")
    def thread_delete(thread_id: str, body: DeleteBody):
        """Delete one of the user's own messages: asked from the discussion view only."""
        watcher.delete_message(thread_id, body.message)
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/edit")
    def thread_edit(thread_id: str, body: EditBody):
        """Replace the text of one of the user's own messages: asked from the discussion view only."""
        watcher.edit_message(thread_id, body.message, body.text)
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/suggest")
    def thread_suggest(thread_id: str, body: Optional[SuggestBody] = None):
        return {"ok": True, "text": watcher.suggest_reply(thread_id, target=body.message if body else None, learn=True)}

    @app.post("/api/threads/{thread_id:path}/check")
    def thread_check(thread_id: str, body: CheckBody):
        return {"ok": True, "check": watcher.fact_check(thread_id, body.text, body.message).model_dump()}

    @app.post("/api/correct")
    def correct_text(body: CorrectBody):
        text = watcher.correct_text(body.text, body.thread_id)
        return {"ok": True, "text": text, "changed": text != body.text.strip()}

    @app.get("/api/skills")
    def get_skills():
        return {"ok": True, **watcher.skills_summary()}

    @app.post("/api/skills/reload")
    def reload_skills():
        return {"ok": True, **watcher.reload_skills()}

    @app.put("/api/skills/dirs")
    def put_skill_dirs(body: SkillDirsBody):
        return {"ok": True, **watcher.set_skill_dirs(body.dirs)}

    @app.post("/api/skills/repos")
    def sync_skill_repo(body: SkillRepoBody):
        return {"ok": True, **watcher.sync_skill_repo(body.url, body.branch)}

    @app.put("/api/skills/auto-update")
    def put_skill_auto_update(body: SkillAutoUpdateBody):
        return {"ok": True, **watcher.set_skill_auto_update(body.hours)}

    @app.post("/api/skills/repos/remove")
    def remove_skill_repo(body: SkillRepoBody):
        return {"ok": True, **watcher.remove_skill_repo(body.url, body.branch)}

    @app.post("/api/skills/{name}")
    def toggle_skill(name: str, body: SkillToggleBody):
        return {"ok": True, **watcher.set_skill_enabled(name, body.enabled)}

    @app.post("/api/reports")
    def start_report(body: ReportStartBody):
        """Meeting report: a skill applied to the meeting's .vtt (fetched first if needed)."""
        return {"ok": True, "report": watcher.start_meeting_report(body.thread_id, body.mid, body.title, body.date,
                                                                   body.skill, body.path)}

    @app.get("/api/reports")
    def list_reports():
        return {"ok": True, "reports": watcher.reports.list()}

    @app.post("/api/reports/targets")
    def report_targets(body: ReportTargetsBody):
        return {"ok": True, **watcher.meeting_report_targets([m.model_dump() for m in body.meetings], gh_auth.status())}

    @app.post("/api/reports/launch", status_code=202)
    def launch_report(body: ReportLaunchBody):
        watcher.launch_meeting_report(body.model_dump(exclude={"repo"}), body.repo, gh_auth.status())
        return {"ok": True}

    @app.get("/api/reports/{report_id}")
    def get_report(report_id: str):
        return {"ok": True, "report": watcher.report_call(watcher.reports.snapshot, report_id)}

    @app.post("/api/reports/{report_id}/answer")
    def answer_report(report_id: str, body: ReportAnswerBody):
        return {"ok": True, "report": watcher.report_call(watcher.reports.answer, report_id, body.text)}

    @app.post("/api/reports/{report_id}/cancel")
    def cancel_report(report_id: str):
        return {"ok": True, "report": watcher.report_call(watcher.reports.cancel, report_id)}

    @app.post("/api/reports/{report_id}/followups")
    def report_followups(report_id: str, body: ReportFollowupBody):
        """Open the issues or rules step of the skill: Trame reads the repo, the brain proposes. No write."""
        return {"ok": True, "report": watcher.report_followups(report_id, body.kind, body.repo, gh_auth.status())}

    @app.post("/api/reports/{report_id}/issues")
    def report_issues(report_id: str, body: ReportCreateBody):
        """Create the follow-up issues the user ticked."""
        return {"ok": True, **watcher.report_create_issues(report_id, body.repo, body.keys, body.force, gh_auth.status())}

    @app.post("/api/reports/{report_id}/rules")
    def report_rules(report_id: str, body: ReportCreateBody):
        """Write the ticked business rules, as drafts, in the report's pull request."""
        return {"ok": True, **watcher.report_write_rules(report_id, body.repo, body.keys, gh_auth.status())}

    @app.post("/api/reports/{report_id}/save")
    def save_report(report_id: str):
        return {"ok": True, "report": watcher.report_call(watcher.reports.save, report_id)}

    @app.post("/api/reports/{report_id}/open-folder")
    def open_report_folder(report_id: str):
        report = watcher.report_call(watcher.reports.snapshot, report_id)
        return {"ok": True, **watcher.open_transcripts_folder(str(Path(report["vttPath"]).parent))}

    @app.get("/api/reflections")
    def get_reflections():
        """The last reply-box actions and what the model did during each, newest first."""
        return {"ok": True, "runs": watcher.reflections.snapshot()}

    @app.post("/api/reflections/{run_id}/cancel")
    def cancel_reflection(run_id: str):
        if not watcher.reflections.cancel(run_id):
            return _error(409, "Cette action n'est plus en cours.")
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/read")
    def mark_thread_read(thread_id: str):
        watcher.mark_read(thread_id)
        return {"ok": True}

    @app.post("/api/outbox/{item_id}/cancel")
    def outbox_cancel(item_id: str):
        watcher.cancel_queued(item_id)
        return {"ok": True}

    @app.post("/api/outbox/{item_id}/retry")
    def outbox_retry(item_id: str, body: Optional[OutboxRetryBody] = None):
        watcher.retry_queued(item_id, force=bool(body and body.force))
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/clear-compose")
    def clear_compose(thread_id: str):
        watcher.clear_compose(thread_id)
        return {"ok": True}

    @app.post("/api/threads/{thread_id:path}/show")
    def show_thread(thread_id: str):
        watcher.show_in_teams(thread_id)
        return {"ok": True}

    @app.get("/api/meeting-brief")
    def get_meeting_brief(date: str, title: str = "", thread_id: str = ""):
        enabled = watcher.get_settings().meeting_brief.enabled
        return {"ok": True, "enabled": enabled, "brief": watcher.get_meeting_brief(thread_id, title, date) if enabled else None}

    @app.post("/api/meeting-brief")
    def prepare_meeting_brief(body: MeetingBriefBody):
        """Prépare la fiche d'une réunion à venir. Lecture seule : rien n'est écrit ni dans
        Teams ni dans GitHub."""
        res = watcher.prepare_meeting_brief(body.model_dump(exclude={"request_id"}), request_id=body.request_id)
        run = res.pop("run", None)
        return {"ok": True, "brief": res, **({"run": run} if run is not None else {})}

    @app.get("/api/morning-brief")
    def get_morning_brief(day: Optional[str] = None):
        return {"ok": True, "brief": watcher.get_morning_brief(day)}

    @app.post("/api/morning-brief/generate")
    def generate_morning_brief(body: MorningBriefGenerateBody = MorningBriefGenerateBody()):
        res = watcher.generate_morning_brief(body.day, request_id=body.request_id)
        run = res.pop("run", None)
        return {"ok": True, "brief": res, **({"run": run} if run is not None else {})}

    @app.post("/api/morning-brief/tasks")
    def add_morning_task(body: MorningTaskAddBody):
        target = body.day or date.today().isoformat()
        try:
            task = watcher.morning_briefs.add_task(
                target, body.title, priority=body.priority, note=body.note,
                source=body.source, source_ref=body.source_ref,
            )
        except ValueError as e:
            raise ActionError(422, str(e))
        return {"ok": True, "task": task}

    @app.patch("/api/morning-brief/tasks/{task_id}")
    def patch_morning_task(task_id: str, body: MorningTaskPatchBody):
        target = body.day or date.today().isoformat()
        try:
            task = watcher.morning_briefs.update_task(
                target, task_id, done=body.done, title=body.title, priority=body.priority,
            )
        except KeyError as e:
            raise ActionError(404, e.args[0] if e.args else "Tâche introuvable.")
        except ValueError as e:
            raise ActionError(422, str(e))
        return {"ok": True, "task": task}

    @app.delete("/api/morning-brief/tasks/{task_id}")
    def delete_morning_task(task_id: str, day: Optional[str] = None):
        target = day or date.today().isoformat()
        try:
            watcher.morning_briefs.delete_task(target, task_id)
        except KeyError as e:
            raise ActionError(404, e.args[0] if e.args else "Tâche introuvable.")
        return {"ok": True}

    @app.get("/api/threads/{thread_id:path}/brief")
    def get_brief(thread_id: str):
        brief = watcher.cached_brief(thread_id)
        return {"ok": True, "brief": brief.model_dump() if brief else None}

    @app.get("/api/github/status")
    def github_status():
        return {"ok": True, "github": gh_auth.status().model_dump()}

    @app.get("/api/github/link")
    def github_link(kind: str, repo: str, number: int):
        """Title and state of a PR / issue linked in a message; null when GitHub is off or unreadable."""
        if not watcher.get_settings().github.enabled:
            return {"ok": True, "link": None}
        hit = ghctx.link_info(kind, repo, number)
        return {"ok": True, "link": hit.model_dump() if hit else None}

    @app.get("/api/jira/link")
    def jira_link(site: str, key: str):
        return {"ok": True, "link": jira_links.link_info(site, key)}

    @app.get("/api/github/auto-reports")
    def github_auto_reports():
        return {"ok": True, "on": watcher.auto_reports_on(), "recent": watcher.auto_reporter.recent()}

    @app.get("/api/automations")
    def automations_state():
        """Le catalogue (déclencheurs, actions), les actions allumées, le dossier d'export et
        l'état des dernières réunions traitées, action par action."""
        return {"ok": True, "on": watcher.automation_actions(),
                "exportDir": str(watcher.automation_export_dir()),
                "triggers": automationsmod.TRIGGERS,
                "actions": [{"kind": k, **v} for k, v in automationsmod.ACTIONS.items()],
                "recent": watcher.auto_reporter.recent(20)}

    @app.post("/api/automations/retry")
    def automations_retry(body: AutomationRetryBody):
        """Relance une seule action en échec d'une réunion ; les autres ne sont pas rejouées."""
        try:
            rec = watcher.auto_reporter.retry(body.meeting_id, body.action)
        except autoreportmod.RetryError as e:
            raise ActionError(e.status, e.message)
        return {"ok": True, "meeting": rec}

    @app.post("/api/github/knowledge")
    def github_knowledge(body: AskReposBody):
        return {"ok": True, **watcher.ask_repos(body.question)}

    @app.post("/api/github/login")
    def github_login():
        return {"ok": True, **gh_auth.login()}

    @app.get("/api/brain/claude/status")
    def claude_status():
        return {"ok": True, "claude": cl_auth.status().model_dump()}

    @app.post("/api/brain/claude/login")
    def claude_login():
        return {"ok": True, **cl_auth.login()}

    @app.post("/api/brain/claude/login/cancel")
    def claude_login_cancel():
        cl_auth.cancel()
        return {"ok": True}

    @app.post("/api/github/login/cancel")
    def github_login_cancel():
        gh_auth.cancel()
        return {"ok": True}

    @app.post("/api/github/publish/plan")
    def github_publish_plan(body: PublishPlanBody):
        """What publishing this report would do: target repo (guessed or to pick), branch,
        file path, whether it is already there, and why publishing may be blocked. No write."""
        return {"ok": True, "plan": watcher.github_publish_plan(body.report_id, gh_auth.status())}

    @app.get("/api/github/writable-repos")
    def github_writable_repos():
        """Repos a report may be published to, for the repo search fields. No write."""
        return {"ok": True, "repos": watcher.github_writable_repos(gh_auth.status())}

    @app.post("/api/github/publish")
    def github_publish(body: PublishBody):
        """Open a pull request (a draft unless unticked or refused by the repo) adding the
        report's .md to the chosen repo. This route is the explicit button, after the user
        confirmed the repo, branch, path and preview; the automatic report calls the same
        watcher method without a click when the user enabled it."""
        return {"ok": True, **watcher.github_publish(body.report_id, body.repo, body.path, body.draft, gh_auth.status())}

    @app.post("/api/github/report-state")
    def github_report_state(body: ReportStateBody):
        """Is this meeting's report already on its linked repo (file or open PR)? For the
        meetings list, so the user does not re-run the skill for nothing."""
        return {"ok": True, "state": watcher.github_report_state(body.meeting_id, body.title, body.date, body.path,
                                                                 gh_auth.status())}

    @app.post("/api/github/meeting-reports")
    def github_meeting_reports(body: MeetingReportsBody):
        """Which meetings already have a report in the repos (merged file or open PR),
        whoever wrote it: same day + title words. Read-only, for the meetings list."""
        meetings = [{"meetingId": m.meeting_id, "title": m.title, "date": m.date} for m in body.meetings]
        return {"ok": True, **watcher.github_meeting_reports(meetings, gh_auth.status())}

    @app.post("/api/soul")
    def post_soul(body: SoulBody):
        name = PurePath(body.filename.strip()).name
        if not name.lower().endswith((".md", ".txt")):
            raise ActionError(422, "Le persona doit être un fichier .md ou .txt.")
        if not body.content.strip():
            raise ActionError(422, "Le persona est vide.")
        if len(body.content.encode("utf-8")) > cfgmod.SOUL_MAX_BYTES:
            raise ActionError(413, "Le persona dépasse 64 Ko.")
        watcher.set_soul(body.content)
        return {"ok": True}

    @app.get("/api/people")
    def get_people():
        return {"ok": True, "people": watcher.people_summary().model_dump()}

    @app.get("/api/people/list")
    def list_people():
        """The imported entourage, person by person, for the settings directory. The
        email only serves name matching and stays in the engine."""
        data = watcher.people.data
        return {"ok": True, "people": [p.model_dump(exclude={"email"}) for p in (data.people if data else [])]}

    @app.get("/api/people/search")
    def search_people(q: str = "", limit: int = 8):
        """Suggestions for « Nouvelle conversation » (entourage, then Teams if the driver can)."""
        return {"ok": True, **watcher.people_search(q[:120], limit)}

    @app.post("/api/people")
    def post_people(body: SoulBody):
        if not PurePath(body.filename.strip()).name.lower().endswith(".json"):
            raise ActionError(422, "L'entourage doit être un fichier .json exporté d'Orbite.")
        return {"ok": True, "people": watcher.set_people(body.content).model_dump()}

    @app.delete("/api/people")
    def delete_people():
        watcher.clear_people()
        return {"ok": True}

    @app.get("/api/soul")
    def get_soul():
        custom = cfgmod.soul_is_custom()
        return {"ok": True, "soul": {"custom": custom, "filename": "SOUL.md", "content": watcher.soul if custom else ""}}

    @app.get("/api/soul/details")
    def soul_details():
        """Le SOUL.md en clair, lu section par section, ses versions et l'apprentissage."""
        return {"ok": True, **watcher.soul_details()}

    @app.get("/api/soul/versions/{version_id}")
    def soul_version(version_id: str):
        return {"ok": True, "version": watcher.soul_version(version_id)}

    @app.post("/api/soul/versions/{version_id}/restore")
    def soul_restore(version_id: str):
        watcher.restore_soul(version_id)
        return {"ok": True, **watcher.soul_details()}

    @app.post("/api/soul/learn")
    def soul_learn():
        result = watcher.learn_soul()
        return {"ok": True, "result": result, **watcher.soul_details()}

    @app.post("/api/soul/learning")
    def soul_learning(body: SoulLearningBody):
        watcher.set_soul_learning(body.enabled, body.every)
        return {"ok": True, **watcher.soul_details()}

    @app.post("/api/soul/backup")
    def soul_backup(body: SoulBackupBody):
        watcher.set_soul_backup(body.enabled, body.dir)
        return {"ok": True, **watcher.soul_details()}

    @app.post("/api/soul/signals/forget")
    def soul_forget():
        watcher.forget_soul_signals()
        return {"ok": True, **watcher.soul_details()}

    @app.get("/api/soul/template")
    def soul_template():
        try:
            convs = watcher.driver.list_conversations()
        except Exception:
            convs = []
        return {"ok": True, "content": soultpl.build(convs, None)}

    @app.post("/api/soul/preview")
    def soul_preview(body: SoulPreviewBody):
        return {"ok": True, "incoming": SOUL_SAMPLE, "reply": watcher.preview_soul(body.content, SOUL_SAMPLE)}

    @app.post("/api/reset")
    def reset(body: ResetBody):
        watcher.factory_reset()
        mcp_router.history.clear()
        return {"ok": True}

    mcp_router = make_mcp_router(watcher, google)
    app.state.mcp_pending = mcp_router.pending
    app.include_router(mcp_router)

    def _bridge():
        from drivers.web_bridge import WebBridgeDriver
        d = getattr(watcher.driver, "inner", watcher.driver)
        if not isinstance(d, WebBridgeDriver):
            raise ActionError(409, "Teams intégré n'est pas activé.")
        return d

    @app.get("/api/outlook-web/op-poll")
    def outlook_web_op_poll(batch: int = 1):
        """L'interface réclame la prochaine op mail (ou un lot) pour la fenêtre Outlook web (voie B)."""
        if batch > 1:
            cmds = watcher.outlook_mail.next_commands(20.0, limit=batch)
            return {"ok": True, "command": cmds[0] if cmds else None, "commands": cmds}
        cmd = watcher.outlook_mail.next_command(20.0)
        return {"ok": True, "command": cmd}

    @app.post("/api/outlook-web/op-reply")
    def outlook_web_op_reply(body: BridgeReply):
        """La fenêtre Outlook web rend le résultat d'une op mail (voie B)."""
        watcher.outlook_mail.deliver(body.id, body.ok, body.result, body.error)
        return {"ok": True}

    @app.get("/api/teams-web/poll")
    def teams_web_poll(batch: int = 1):
        bridge = _bridge()
        if batch > 1:
            cmds = bridge.next_commands(bridge.POLL_WAIT, limit=batch)
            return {"ok": True, "command": cmds[0] if cmds else None, "commands": cmds}
        cmd = bridge.next_command(bridge.POLL_WAIT)
        return {"ok": True, "command": cmd}

    @app.post("/api/teams-web/reply")
    def teams_web_reply(body: BridgeReply):
        _bridge().deliver(body.id, body.ok, body.result, body.error)
        return {"ok": True}

    # --- API Teams web (docs/teams-web-api.md): voie par action + santé de la signature ---
    @app.get("/api/teams-web")
    def teams_web_status():
        d = watcher.driver
        routes = getattr(d, "routes", None)
        health = getattr(d, "health", None)
        if callable(health):
            h = health()  # un seul diagnostic de la page pour les deux
        else:
            signing, chat = getattr(d, "signing", None), getattr(d, "chatsvc", None)
            h = {"signing": signing() if callable(signing) else None, "chatsvc": chat() if callable(chat) else None}
        return {"ok": True, "api": {
            "driver": type(d).__name__,
            "routes": routes() if callable(routes) else {},
            # Santé de la signature (statut HTTP d'une sonde signée) ; None si pas mesurée.
            "signing": h.get("signing"),
            # Session du service de chat ouverte dans la page ; None si pas mesurée.
            "chatsvc": h.get("chatsvc"),
            # Source de jetons MSAL de la page (noms, états, comptes) ; None si pas mesurée.
            "msal": h.get("msal"),
            # Lecture enrichie (§ 23) : comptes, statuts et noms de champs des dernières réponses.
            "readside": rs() if callable(rs := getattr(d, "readside_health", None)) else None,
            # Temps réel (Trouter) : états et comptes de la page, et ce qu'en fait le moteur.
            **(rt() if callable(rt := getattr(d, "realtime_health", None)) else {"trouter": None, "realtime": None}),
            # Pièces jointes par les services (§ 21) : interrupteurs et dernier essai ; None sans page Teams.
            "attach": att() if callable(att := getattr(d, "attach_status", None)) else None,
        }}

    def _feedback_gh() -> Optional[feedbackmod.FeedbackGithub]:
        st = gh_auth.status()
        if not st.installed or not st.logged_in:
            return None
        w = watcher.github_writer
        return feedbackmod.FeedbackGithub(w._api, w._call)

    def _feedback_diag(screen: str) -> str:
        h = watcher.health()
        brain = watcher.brain
        model = getattr(brain, "model", "") or ""
        logs = [(l.at, l.level, l.text) for l in watcher.state.logs]
        return feedbackmod.diagnostics(h.get("version", "dev"), type(watcher.driver).__name__,
                                       f"{brain.label or watcher.state.brain}{f' ({model})' if model else ''}",
                                       h.get("items", []), logs, screen)

    @app.post("/api/feedback/draft")
    def feedback_draft(body: FeedbackDraftBody):
        """Signalement : le cerveau rédige l'issue à partir de la remarque, des captures
        (masquées par l'interface) et du diagnostic ; cherche les issues qui ressemblent.
        Rien n'est publié."""
        for img in body.images:
            try:
                feedbackmod.decode_image(img)
            except feedbackmod.FeedbackError as e:
                raise ActionError(e.status, e.message)
        diag = _feedback_diag(body.screen)
        answers = [(a.question, a.answer) for a in body.answers]
        prompt = feedbackmod.build_prompt(body.kind, body.remark, body.screen, body.error, diag,
                                          len(body.images), answers)
        try:
            raw = watcher.brain.ask(prompt, timeout=180, images=body.images)
        except Exception as e:  # noqa: BLE001 — le cerveau peut échouer de mille façons
            raise ActionError(502, f"Le cerveau n'a pas pu rédiger l'issue : {e}")
        try:
            draft = feedbackmod.parse_draft(raw, answered=bool(answers))
        except feedbackmod.FeedbackError as e:
            raise ActionError(e.status, e.message)
        gh = _feedback_gh()
        similar = gh.similar(draft.search) if gh else []
        return {"ok": True, "draft": draft.model_dump(), "diagnostics": diag, "similar": similar,
                "ghReady": gh is not None, "repo": feedbackmod.REPO}

    @app.post("/api/feedback/publish")
    def feedback_publish(body: FeedbackPublishBody):
        """Après relecture : captures sur la branche `signalements`, puis l'issue (ou un
        commentaire sur l'issue existante choisie). Par le gh de l'utilisateur."""
        gh = _feedback_gh()
        if gh is None:
            raise ActionError(403, "Connecte GitHub dans Réglages pour envoyer un signalement.")
        try:
            urls = [gh.upload(*feedbackmod.decode_image(img)) for img in body.images]
            text = feedbackmod.render_body(body.body, urls, body.diagnostics, body.remark)
            if body.duplicate_of:
                res = gh.comment(body.duplicate_of, f"**Même problème signalé depuis Trame : {body.title}**\n\n{text}")
            else:
                labels = [feedbackmod.LABEL, feedbackmod.KIND_LABELS[body.kind]]
                if body.area in feedbackmod.AREAS and body.area != "autre":
                    labels.append(f"zone:{body.area}")
                res = gh.create_issue(body.title, text, labels)
        except feedbackmod.FeedbackError as e:
            raise ActionError(e.status, e.message)
        watcher.log("info", f"Signalement envoyé sur {feedbackmod.REPO} : "
                            f"{'commentaire sur ' if body.duplicate_of else ''}#{res.get('number')}")
        return {"ok": True, "number": res.get("number"), "url": res.get("url"), "comment": bool(body.duplicate_of)}

    @app.get("/api/feedback/mine")
    def feedback_mine():
        """Les signalements de l'utilisateur sur le dépôt de Trame et leur état."""
        gh = _feedback_gh()
        if gh is None:
            return {"ok": True, "items": [], "ghReady": False, "repo": feedbackmod.REPO}
        try:
            items = gh.mine()
        except feedbackmod.FeedbackError as e:
            raise ActionError(e.status, e.message)
        return {"ok": True, "items": items, "ghReady": True, "repo": feedbackmod.REPO}

    @app.get("/api/health")
    def get_health():
        """Santé de Trame : Teams, page Teams, file d'envoi, cerveau, veille, disque."""
        return {"ok": True, **watcher.health()}

    @app.get("/api/teams-web/msal")
    def teams_web_msal(mint: bool = False):
        """Sonde du cache MSAL de la page Teams (noms d'audiences et de droits, états, comptes ;
        jamais un jeton). `mint` : la page demande en plus un jeton par audience utile. Diagnostic."""
        return {"ok": True, "msal": _bridge().msal_probe(mint)}

    @app.get("/api/teams-web/substrate")
    def teams_web_substrate(q: str):
        """Sonde de forme de la recherche Substrate (docs/teams-web-api.md, § 19) : statuts, comptes,
        noms de champs et types de la réponse à une recherche ; jamais un résultat. Diagnostic."""
        if len("".join((q or "").split())) < 2:
            raise ActionError(400, "q : au moins deux caractères.")
        return {"ok": True, "substrate": _bridge().substrate_shape(q)}

    @app.post("/api/teams-web/attach-selftest")
    def teams_web_attach_selftest(body: AttachSelftestBody):
        """Auto-test des pièces jointes par les services (docs/teams-web-api.md, § 21), dans la
        conversation de l'utilisateur avec lui-même : statuts et structures seulement ; le message
        et les fichiers d'essai sont supprimés. Sur appel explicite, jamais lancé seul."""
        return {"ok": True, "selftest": watcher.attachments_selftest(body.parts)}

    @app.get("/api/teams-web/message-actions")
    def teams_web_message_actions(what: str, thread_id: Optional[str] = None):
        """Sonde de structure des actions sur un message (docs/teams-web-api.md, § 22) : quelle liste
        des enregistrés répond (48:starred ou 48:saved), forme des brouillons programmés et de la
        barre d'épinglés. Statuts, comptes, noms de champs et types ; jamais une valeur. Diagnostic."""
        if what not in ("saved", "drafts", "pinbar"):
            raise ActionError(400, "what : saved, drafts ou pinbar.")
        if what == "pinbar" and not thread_id:
            raise ActionError(400, "thread_id : requis pour pinbar.")
        return {"ok": True, "probe": _bridge().message_action_shape(what, thread_id)}

    @app.get("/api/teams-web/shape")
    def teams_web_shape(what: str):
        """Structure (noms de champs, types, longueurs ; jamais une valeur) des propriétés de
        l'utilisateur ou des brouillons sur le service de chat de Teams. Diagnostic."""
        if what not in ("properties", "drafts", "starred", "reminders", "channel"):
            raise ActionError(400, "what : properties, drafts, starred, reminders ou channel.")
        res = _bridge()._rpc("chatshape", what=what, timeout=30)
        return {"ok": True, "shape": res}

    @app.get("/api/teams-web/status")
    def teams_web_status():
        from drivers.web_bridge import WebBridgeDriver
        d = getattr(watcher.driver, "inner", watcher.driver)
        if not isinstance(d, WebBridgeDriver):
            return {"ok": True, "status": {"enabled": False}}
        status = d.status()
        watcher.note_teams_status(status, counts=False)
        return {"ok": True, "status": {"enabled": True, **status}}

    @app.get("/api/logs")
    def logs(q: str = "", levels: str = "", since: str = "", before: str = "", limit: int = 100):
        """Activité kept across restarts, newest first, filtered and paged (`before` = `next`)."""
        res = watcher.journal.query(q, journalmod.parse_levels(levels), journalmod.local_iso(since),
                                    journalmod.local_iso(before), max(1, min(500, limit)))
        return {"ok": True, **res, "items": [i.model_dump() for i in res["items"]]}

    @app.get("/api/logs/export")
    def logs_export(q: str = "", levels: str = "", since: str = ""):
        stamp = f"{datetime.now():%Y%m%d-%H%M%S}"
        since_iso = journalmod.local_iso(since)
        if q.strip() or set(journalmod.parse_levels(levels)) != set(journalmod.LEVELS) or since_iso:
            return {"ok": True, "filename": f"trame-activite-{stamp}.txt",
                    "text": watcher.export_activity(q, journalmod.parse_levels(levels), since_iso)}
        return {"ok": True, "filename": f"trame-journaux-{stamp}.txt", "text": watcher.export_logs()}

    @app.post("/api/diagnostics/teams")
    def diagnostics(body: DiagnosticBody):
        try:
            # Clicking a conversation is a UI action: same lock and screen-share rule
            # as typing, so it never races a send or shows up in a shared screen.
            with watcher._ui_lock:
                if body.thread_id and watcher._screen_share_guarded():
                    raise ActionError(409, "Partage d'écran en cours : test d'ouverture annulé.")
                report = watcher.driver.diagnose(body.thread_id)
        except ActionError:
            raise
        except Exception as e:
            report = {"error": repr(e)}
        watcher.log("info", "Diagnostic Teams lancé")
        return {"ok": True, "report": report}

    @app.post("/api/teams/check")
    def teams_check():
        # Lecture seule dans la page Teams : aucun menu ouvert, rien de cliqué.
        check = watcher.check_teams()
        if check is None:
            raise ActionError(409, "Contrôle impossible : Teams n'est pas affiché dans Trame.")
        return {"ok": True, "check": check.model_dump()}

    @app.post("/api/selftest")
    def selftest():
        try:
            ok = bool(watcher.driver.selftest())
        except Exception:
            ok = False
        watcher.teams_ready(ok)
        return {"ok": True, "selftest_ok": watcher.state.selftest_ok}

    def _relay_channel(name: str):
        if name == "outlook":
            return watcher.outlook_mail
        if name == "teams":
            try:
                return _bridge()
            except ActionError:
                return None
        return None

    @app.websocket("/ws/relay/{name}")
    async def relay_ws(socket: WebSocket, name: str):
        """Le relais d'une fenêtre cachée (Teams web, Outlook web), hors des 6 connexions HTTP que
        WebView2 partage entre toutes les requêtes de l'interface (voir drivers/relay.py)."""
        await socket.accept()
        channel = _relay_channel(name)
        if channel is None:
            await socket.close(RELAY_OFF)
            return
        closed = asyncio.Event()

        async def replies():
            try:
                while True:
                    text = await socket.receive_text()
                    try:
                        data = json.loads(text)
                        if isinstance(data, dict) and data.get("control") == "restart":
                            label = "Outlook" if name == "outlook" else "Teams"
                            why = " ".join(str(data.get("why") or "").split())[:200]
                            watcher.log("info" if data.get("done") else "warn",
                                        f"{label} : fenêtre cachée relancée" if data.get("done")
                                        else f"{label} : fenêtre cachée non relancée ({why or 'raison inconnue'})")
                            continue
                        body = BridgeReply.model_validate(data)
                    except ValueError:
                        continue
                    channel.deliver(body.id, body.ok, body.result, body.error)
            except (WebSocketDisconnect, RuntimeError, KeyError):
                pass
            finally:
                closed.set()

        reader = asyncio.create_task(replies())
        channel.relay_attached()
        try:
            await socket.send_text(json.dumps({"hello": name}))
            while not closed.is_set():
                # Par tranches d'une seconde : une interface partie ne garde pas la file, et un
                # ordre arrivé entre-temps revient à la connexion suivante.
                cmds = await asyncio.to_thread(channel.next_commands, 1.0)
                if closed.is_set():
                    channel.requeue(cmds)
                    break
                if cmds:
                    await socket.send_text(json.dumps({"commands": cmds}, ensure_ascii=False))
                if channel.take_restart():
                    await socket.send_text(json.dumps({"control": "restart"}))
                if _relay_channel(name) is not channel:
                    await socket.close(RELAY_OFF)
                    break
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            channel.relay_detached()
            reader.cancel()

    @app.websocket("/ws")
    async def ws(socket: WebSocket):
        # The state is checked often (changes show up within 250 ms) but only sent when it
        # changed, plus a keep-alive every 15 s: an idle Trame sends almost nothing and
        # the UI does not re-render the whole watchlist every second.
        await socket.accept()
        last = ""
        idle = 0.0
        closed = asyncio.Event()

        # A closed tab is only noticed when reading: without this, the loop would keep
        # running until its next send (up to the keep-alive) after the UI went away.
        async def until_closed():
            try:
                while (await socket.receive())["type"] != "websocket.disconnect":
                    pass
            except Exception:
                pass
            closed.set()

        reader = asyncio.create_task(until_closed())
        # Reflection runs go apart from the state, each one again only when it changed,
        # and more often while one is running: the panel follows the model as it thinks.
        revs: dict[str, int] = {}
        seen = -1
        seen_google = 0
        try:
            while not closed.is_set():
                payload = state_payload()
                if payload != last or idle >= WS_KEEPALIVE:
                    await socket.send_text(payload)
                    last, idle = payload, 0.0
                if watcher.reflections.seq != seen:
                    seen = watcher.reflections.seq
                    for run in watcher.reflections.changed_since(revs):
                        revs[run["id"]] = run["rev"]
                        await socket.send_text(json.dumps({"kind": "reflection", "run": run}, ensure_ascii=False))
                google_revision = google.revision
                if google_revision != seen_google:
                    seen_google = google_revision
                    await socket.send_text(json.dumps({"kind": "google_calendar", "revision": google_revision}))
                pause = WS_REFLECTION_POLL if watcher.reflections.running() else WS_POLL
                try:
                    await asyncio.wait_for(closed.wait(), pause)
                except asyncio.TimeoutError:
                    idle += pause
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            reader.cancel()

    return app


app = create_app()
watcher: Watcher = app.state.watcher
