from __future__ import annotations
import itertools
import queue
import threading
import time
from typing import Any, Optional

from drivers.mail_ops import MailOps


class OutlookBridgeUnavailable(RuntimeError):
    """Une op mail n'a pas pu passer à la fenêtre Outlook web (pas prête, pas de réponse)."""


class OutlookMailBridge(MailOps):
    """« Outlook intégré » (voie B) : lit la boîte dans la fenêtre Outlook web de Trame, avec le
    jeton qu'Outlook y pose lui-même (il ne quitte jamais la page). Même protocole que « Teams
    intégré » : les ops vont à la page par l'interface (/api/outlook-web/op-poll) qui en renvoie
    les réponses (/api/outlook-web/op-reply). Partage les ops mail de MailOps ; seul le canal change."""

    can_read_mail = True
    RPC_TIMEOUT = 30.0
    # Toutes les ops mail sont « quiet » : un échec ne dit rien de repères à recontrôler.
    _QUIET_OPS = frozenset({"maillist", "mailfolders", "mailfiles", "mailcount", "mailthread", "mailsearch", "mailready", "mailme", "mailgesture", "maildraft", "maildraftattachment", "mailempty", "mailattachment", "mailanalysisfiles", "mailphotos", "calendarrespond", "calendarcreate", "calendarschedule", "calendarupdate", "calendarcancel", "calendarcategories", "calendarmetadata", "calendareventbody"})
    # Gestes faits en voie B, ouvrir une pièce jointe reçue, transférer et répondre à une invitation compris.
    GESTURES = ("read", "archive", "delete", "flag", "draft", "preview", "cancel_preview", "send", "forward", "attachment", "draft_attachment", "mime", "respond", "empty", "react")
    # L'API REST d'Outlook prend un fichier joint en un seul POST : 3 Mo au plus par fichier.
    MAIL_FILE_MAX = 3 * 1024 * 1024

    def __init__(self) -> None:
        self._commands: "queue.Queue[dict]" = queue.Queue()
        self._pending: dict[int, dict] = {}
        self._lock = threading.Lock()
        self._ids = itertools.count(1)
        self._last_poll = 0.0

    # --- canal (points d'entrée HTTP, appelés par l'interface) ---
    def _is_live(self, cmd: dict) -> bool:
        with self._lock:
            live = cmd["id"] in self._pending
        return live and time.time() < cmd["deadline"]

    def next_command(self, wait: float = 20.0) -> Optional[dict]:
        self._last_poll = time.monotonic()
        end = time.monotonic() + wait
        while True:
            try:
                cmd = self._commands.get(timeout=max(0.0, end - time.monotonic()))
            except queue.Empty:
                return None
            if self._is_live(cmd):
                return cmd
            self._last_poll = time.monotonic()

    def next_commands(self, wait: float = 20.0, limit: int = 8) -> list[dict]:
        first = self.next_command(wait)
        if first is None:
            return []
        batch = [first]
        cap = max(1, min(16, int(limit)))
        while len(batch) < cap:
            try:
                cmd = self._commands.get_nowait()
            except queue.Empty:
                break
            if self._is_live(cmd):
                batch.append(cmd)
        return batch

    def deliver(self, cid: int, ok: bool, result: Any = None, error: Optional[str] = None) -> None:
        with self._lock:
            slot = self._pending.get(cid)
        if slot is not None:
            slot.update(ok=ok, result=result, error=error)
            slot["event"].set()

    def relay_connected(self) -> bool:
        return time.monotonic() - self._last_poll < 30.0

    @staticmethod
    def _dispatched(message: str) -> OutlookBridgeUnavailable:
        err = OutlookBridgeUnavailable(message)
        err.dispatched = True
        return err

    def _rpc(self, op: str, timeout: Optional[float] = None, **args: Any) -> Any:
        if not self.relay_connected():
            # Rien n'est parti vers la page : échec net, que l'interface peut relancer.
            err = OutlookBridgeUnavailable("Outlook intégré : la fenêtre Outlook web de Trame n'est pas prête.")
            err.reason = "not_ready"
            raise err
        cid = next(self._ids)
        slot = {"event": threading.Event()}
        with self._lock:
            self._pending[cid] = slot
        wait = timeout or self.RPC_TIMEOUT
        self._commands.put({"id": cid, "op": op, "args": args, "deadline": time.time() + wait,
                            "deadline_ms": int((time.time() + wait - 1.0) * 1000)})
        try:
            if not slot["event"].wait(wait):
                raise self._dispatched(f"Outlook intégré : pas de réponse à « {op} ».")
            if not slot.get("ok"):
                raise self._dispatched(f"Outlook intégré : {slot.get('error') or op + ' a échoué'}")
            return slot.get("result")
        finally:
            with self._lock:
                self._pending.pop(cid, None)

    # --- noms « pilote » attendus par le watcher (délèguent aux ops de MailOps) ---
    def mail_list(self, top: int = 50, folder: str = "inbox") -> list[dict]:
        return self.mail_list_api(top, folder)

    def mail_folders(self) -> dict:
        return self.mail_folders_api()

    def mail_list_files(self, ids: list) -> dict:
        return self.mail_list_files_api(ids)

    def mail_count(self, start: str, end: str) -> dict:
        return self.mail_count_api(start, end)

    def mail_thread(self, conversation_id: str, *, rich: bool = False) -> list[dict]:
        return self.mail_thread_api(conversation_id, rich=rich)

    def mail_search(self, query: str, top: int = 10, bodies: int = 4) -> list[dict]:
        return self.mail_search_api(query, top, bodies)

    def mail_thread_truncated(self) -> bool:
        return self.mail_thread_truncated_api()

    def mail_ready(self) -> dict:
        return self.mail_ready_api()

    def mail_me(self) -> dict:
        return self.mail_me_api()

    def calendar_prepare(self, target: Optional[dict]) -> dict:
        return self._rpc("calendarprepare", target=target)

    def calendar_apply(self, command: dict) -> dict:
        return self._rpc("calendarapply", **command)

    def mail_gesture(self, action: str, message_id: str, conversation_id: str, text: str = "",
                     reply_all: bool = False, read: bool = True, **more: Any) -> dict:
        if action not in self.GESTURES or action in ("attachment", "mime", "forward"):
            raise ValueError(f"geste non disponible par Outlook web : {action}")
        return self.mail_gesture_api(action, message_id, conversation_id, text, reply_all, read,
                                     expect=more.get("expect"), files=more.get("files"),
                                     forward_to=more.get("forward_to"), flagged=more.get("flagged", True),
                                     response=more.get("response", ""), send_response=more.get("send_response", True),
                                     reply_html=more.get("reply_html", ""), preview_id=more.get("preview_id", ""),
                                     signature=more.get("signature", ""), reaction=more.get("reaction", ""),
                                     remove=bool(more.get("remove", False)))

    def mail_draft(self, action: str, message_id: str, conversation_id: str, **args: Any) -> dict:
        return self._mail_call("maildraft", timeout=60, action=action, id=message_id,
                               conversationId=conversation_id, **args)

    def mail_draft_attachment(self, action: str, message_id: str, conversation_id: str,
                              files: Optional[list] = None, attachment_id: str = "") -> dict:
        return self.mail_draft_attachment_api(action, message_id, conversation_id, files=files, attachment_id=attachment_id)

    def mail_empty(self, folder: str, limit: int) -> dict:
        return self.mail_empty_api(folder, limit)

    def calendar_respond(self, event_id: str, response: str, send_response: bool = True, text: str = "") -> dict:
        return self.calendar_respond_api(event_id, response, send_response, text)

    def calendar_create(self, subject: str, start: str, end: str, attendees: list, online: bool = True,
                        place: str = "", text: str = "", private: bool = False, categories=()) -> dict:
        return self.calendar_create_api(subject, start, end, attendees, online, place, text, private, categories)

    def calendar_categories(self) -> dict:
        return {"categories": self._mail_call("calendarcategories", timeout=10).get("categories", [])}

    def calendar_event_body(self, event_id: str) -> dict:
        return self._mail_call("calendareventbody", timeout=8, eventId=event_id)

    def calendar_metadata(self, start: str, end: str) -> dict:
        raw = self._mail_call("calendarmetadata", timeout=8, start=start, end=end).get("events")
        if not isinstance(raw, dict):
            return {}
        return {
            event_id: {
                "categories": [c for c in categories[:50] if isinstance(c, str) and 0 < len(c) <= 255]
                if isinstance(categories := event.get("categories"), list) else [],
                "private": event.get("private") is True,
            }
            for event_id, event in raw.items()
            if self.CALENDAR_EVENT_ID.fullmatch(event_id) and isinstance(event, dict)
        }

    def calendar_update(self, event_id: str, **changes) -> dict:
        return self.calendar_update_api(event_id, **changes)

    def calendar_cancel(self, event_id: str, text: str = "") -> dict:
        return self.calendar_cancel_api(event_id, text)

    def calendar_schedule(self, addresses: list, start: str, end: str, interval: int = 30) -> dict:
        return self.calendar_schedule_api(addresses, start, end, interval)

    def mail_photos(self, addresses: list) -> dict:
        return self.mail_photos_api(addresses)

    def mail_analysis_files(self, messages: list[tuple[str, str]]) -> dict[str, list[dict]]:
        return self.mail_analysis_files_api(messages)

    def mail_attachment(self, message_id: str, conversation_id: str, attachment_id: str, *,
                        analysis: bool = False) -> dict:
        return self.mail_attachment_api(message_id, conversation_id, attachment_id, analysis=analysis)

    def mail_mime(self, message_id: str, conversation_id: str) -> dict:
        return self.mail_mime_api(message_id, conversation_id)

    def mail_can_send(self) -> bool:
        # Le jeton qu'Outlook web a posé porte-t-il Mail.Send (vu par la page, en booléen) ?
        # Sans lui, déposer un brouillon reste possible ; « Envoyer » est grisé.
        return self.mail_can_send_api()
