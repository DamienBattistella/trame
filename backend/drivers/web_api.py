"""« API Teams web » devant le pilote de la page (DOM).

Remplace le GraphDriver : au lieu d'appeler Microsoft Graph, Trame s'appuie sur la session
Teams web déjà authentifiée de l'utilisateur. Les appels API se font DANS la page, signés avec
l'auth que le client Teams pose lui-même (le jeton ne quitte jamais la page, voir
`drivers/web_bridge.py` et `docs/teams-web-api.md`).

Teams v2 lit et écrit les messages par l'API REST de son service de chat (chatsvc), depuis un
Web Worker. La page ouvre sa propre session sur ce service (`chatsvc` dans teams-bridge.js) et
appelle aussi le service de présence et le middletier avec le jeton que Teams y pose. Chaque
action câblée essaie d'abord l'API, prouve son effet en relisant, et retombe sur la page (DOM)
quand rien n'est parti ; `routes()` dit, action par action, la voie suivie (« api » / « page »)
et si elle a servi depuis le démarrage. Restent sur la page : les transcriptions. La santé de
la signature et de la session chatsvc (auto-tests du pont) est
exposée pour l'écran Réglages.

Enveloppe transparente : tout ce qui n'est pas défini ici est délégué au pilote de la page.
"""
from __future__ import annotations
import re
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Iterable, Optional

import presence as presencemod
import transcripts as transcriptsmod
from drivers import rail_label
from drivers.base import DeleteUncertain, EditUncertain, Focus, ReactUncertain, SendUncertain, TeamsDriver, TeamsFavoritesFull
from drivers.web_bridge import _mentions, clean_msal_probe
from drivers.web_bridge import clean_trouter_diag
from attachments import Attachment, inline_image
from drivers.web_bridge import clean_attach_diag
from drivers.base import MessageActionUnavailable, MessageActionUncertain
from drivers.web_bridge import (MSG_COMMENT_MAX, MSG_DRAFT_ID, MSG_FORWARD_MAX, MSG_LANG, MSG_SCHEDULE_MAX_S,
                                MSG_SCHEDULE_MIN_S, MSG_TEXT_MAX)
from drivers import readside as readsidemod
from models import IncomingMessage, MessageRef, Surface, WatchEntity

# Attributs propres au wrapper (les autres sont lus/écrits sur le pilote de la page).
_OWN = {"_inner", "_routes", "_routes_lock", "_chat", "_health_cache", "_watch_wake", "_page_items_at", "_page_items_cache", "_page_entities_cache", "_more_loader"}


# Actions sur un message (§ 22) : services vus indisponibles, sonde de l'envoi programmé.
_OWN |= {"_msg_unavailable", "_msg_schedule"}

# Temps réel (Trouter) : état propre au pilote « API Teams web ».
_OWN |= {"_realtime", "_realtime_thread", "realtime_enabled"}
# Pièces jointes par les services (§ 21) : interrupteurs posés par le moteur.
_OWN |= {"attach_flags"}


def _live_note(note: object, now: Optional[datetime] = None) -> str:
    """Note de statut d'une personne, tant qu'elle n'a pas expiré ; vide sinon."""
    if not isinstance(note, dict):
        return ""
    text = " ".join(str(note.get("message") or "").split())[:280]
    expiry = str(note.get("expiry") or "")
    if text and expiry:
        try:
            end = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
            if end <= (now or datetime.now(timezone.utc)):
                return ""
        except ValueError:
            pass
    return text

def _norm(text: Optional[str]) -> str:
    t = " ".join(str(text or "").replace("…", " ").replace("...", " ").split()).casefold()
    return t.strip(" .,;:!?")


def _same_message(seen: Optional[tuple], row: dict) -> bool:
    """Le dernier message que la page affiche est-il celui de cette conversation sur le service de
    chat ? Oui si l'aperçu (souvent tronqué) est le début de son texte, ou si l'heure affichée est
    la même à la minute (« 13:44 ») ou le même jour (« 25/11 », « Hier »). Sinon : non (prudence)."""
    return _evidence(seen, row) is not None


def _evidence(seen: Optional[tuple], row: dict) -> Optional[str]:
    """Force de la concordance : « text » (même début de texte), « minute » (même heure à la
    minute), « day » (même jour seulement), None (aucune). Lire se contente du jour ; écrire
    exige le texte ou la minute (deux conversations d'une même personne, actives le même jour,
    ne doivent jamais être confondues pour un envoi)."""
    preview, when = seen if isinstance(seen, tuple) else (seen, None)
    last = row.get("last") or {}
    p, a = _norm(preview), _norm(last.get("text"))
    n = min(len(p), len(a), 24)
    if n >= 3 and p[:n] == a[:n]:
        return "text"
    if not _same_when(when, last.get("ts")):
        return None
    return "minute" if ":" in str(when or "") else "day"


def _same_when(shown: Optional[str], ts: Any, now: Optional[datetime] = None) -> bool:
    """L'heure affichée par la liste de la page (« 13:44 », « Hier », « 26/11 », « 26/11/2025 »)
    désigne-t-elle le moment `ts` (ms) du dernier message ? Comparé sur la date réelle : la liste
    écrit « 26/11 » là où le fil écrit « Hier 18:31 »."""
    try:
        when = datetime.fromtimestamp(int(ts) / 1000)
    except (TypeError, ValueError, OSError):
        return False
    s = str(shown or "").strip().casefold()
    now = now or datetime.now()
    if not s or int(ts) <= 0:
        return False
    hm = re.fullmatch(r"(\d{1,2})[:h](\d{2})", s)
    if hm:
        return (when.hour, when.minute) == (int(hm.group(1)), int(hm.group(2))) and (now - when).total_seconds() < 86400
    if s in ("hier", "yesterday"):
        return when.date() == (now - timedelta(days=1)).date()
    dmy = re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", s)
    if dmy:
        year = dmy.group(3)
        same = (when.day, when.month) == (int(dmy.group(1)), int(dmy.group(2)))
        return same and (year is None or when.year % 100 == int(year) % 100)
    return False


def _shown_text(last: dict) -> str:
    """Texte d'un dernier message ; une image ou un fichier seul est dit comme tel."""
    text = str(last.get("text") or "").strip()
    if text:
        return text
    if last.get("files"):
        return "(fichier)"
    return "(image)" if last.get("images") else ""


def _list_label(ts: Any, now: Optional[datetime] = None) -> Optional[str]:
    """L'heure d'un dernier message comme la liste de Teams l'écrit, recalculée à chaque tour :
    « 14:32 » aujourd'hui, « Hier », sinon « 25/11 » (« 25/11/25 » une autre année)."""
    try:
        when = datetime.fromtimestamp(int(ts) / 1000)
    except (TypeError, ValueError, OSError):
        return None
    if int(ts) <= 0:
        return None
    now = now or datetime.now()
    if when.date() == now.date():
        return f"{when:%H:%M}"
    if when.date() == (now - timedelta(days=1)).date():
        return "Hier"
    return f"{when:%d/%m}" if when.year == now.year else f"{when:%d/%m/%y}"


def _note_never() -> str:
    try:
        return datetime(9999, 12, 31).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (OverflowError, ValueError, OSError):
        return "9999-12-31T00:00:00Z"


def _newer(lid: str, prev: Optional[str]) -> bool:
    """Ids de messages Teams : des horodatages en ms, croissants. Sans précédent : nouveau."""
    if not prev:
        return True
    try:
        return int(lid) > int(prev)
    except ValueError:
        return lid != prev


class _ChatState:
    """Ce que le service de chat a dit de la liste : lignes par id Teams, syncState pour la
    prochaine lecture incrémentale, dernier message vu par conversation."""

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.sync = ""
        self.me = ""
        self.ok = False
        self.seen_last: dict[str, str] = {}
        self.primed_at: Optional[float] = None
        self.mapped: dict[str, str] = {}  # thread_id de Trame -> id Teams
        self.refused = 0  # reliées par le nom mais dont l'aperçu ne concorde pas
        self.self_seen: dict = {}  # conversation avec soi-même : candidats (heures seulement)
        # Reliées par le nom avec une preuve forte (texte, minute, ou soi-même) : seules celles-ci
        # (et celles dont l'id Teams est dans l'id de la page) reçoivent des gestes par le service.
        self.strong: set[str] = set()
        # Groupes sans sujet nommés par leurs membres (id Teams -> « Ana, Marc +2 »), et ceux
        # dont les membres n'ont rien donné (pas redemandés).
        self.group_names: dict[str, str] = {}
        # Où reprendre la lecture de la liste du service (conversations plus anciennes), None : lue.
        self.back: Optional[dict] = None
        self.group_tried: set[str] = set()
        self.presence_at = 0.0  # dernière lecture de la présence des tête-à-tête
        self.dm_others: dict[str, str] = {}  # thread_id d'un tête-à-tête -> mri de la personne
        self.photo_missing: dict[str, float] = {}  # mri sans photo -> heure du dernier essai
        # Tête-à-tête ouverts par Trame sur le service (« Nouvelle conversation ») : thread_id de
        # Trame -> id Teams. Gardés à chaque relecture de la liste, même absents de la page ; l'id
        # Teams contient l'identifiant de la personne choisie : la preuve est forte.
        self.started: dict[str, str] = {}
        # Conversations ajoutées à la liste depuis le service (la page ne les dessinait pas) : thread_id
        # -> id Teams. Reliées seulement tant que la page ne les montre pas elle-même.
        self.extra: dict[str, str] = {}
        # Lues depuis Trame à l'instant : id Teams -> (dernier message lu, valable jusqu'à, horloge monotone).
        self.read_to: dict[str, tuple[int, float]] = {}
        # Dernière liste des conversations plus anciennes (« Anciennes conversations ») : thread_id
        # -> (id Teams, nom, sorte, heure du dernier message). Seule une entrée de cette liste
        # peut être ouverte (open_older) : l'id Teams vient du service, jamais de l'interface.
        self.older: dict[str, tuple[str, str, Surface, int]] = {}
        # Canaux de la dernière liste « Équipes » : thread_id -> (id Teams, « Équipe › Canal », heure
        # du dernier message). Seul un canal de cette liste peut rejoindre la liste (open_channel).
        self.channels: dict[str, tuple[str, str, int]] = {}
        # Conversations de réunion vues dans l'agenda (id Teams -> sujet) : avec les lignes du
        # service, les seules qu'open_meeting_chat accepte d'ouvrir.
        self.calendar: dict[str, str] = {}
        # Dernier message signalé par l'aperçu de la page, par conversation : (texte replié, heure).
        # Le service ne le signale pas une seconde fois quand il relie la conversation ensuite.
        self.previewed: dict[str, tuple[str, float]] = {}
        # Conversations reliées au tour précédent dont la preuve vient d'échouer une fois : gardées un
        # tour (la page voit souvent un message une seconde avant le service).
        self.grace: set[str] = set()
        # Aperçu retenu pendant le tour de grâce : signalé au tour suivant si le lien tombe sans
        # que le service ait rendu ce message (jamais un message perdu).
        self.held: dict[str, IncomingMessage] = {}

class _Realtime:
    """Ce que le moteur sait du canal temps réel de Teams (Trouter, docs/teams-web-api.md § 18).
    Des INDICES seulement : ils déclenchent la relecture habituelle de la liste, jamais un
    message. Tant qu'une source est prouvée vivante, la relecture périodique s'espace ; au
    moindre doute (pas de réponse de la page, socket perdue, perte signalée, message trouvé sans
    indice), elle reprend son rythme d'avant. Fil-sûr."""

    # Sortes d'indices qui font relire la liste tout de suite.
    SYNC_KINDS = frozenset({"new_message", "message_update", "thread_update", "thread_activity", "read_receipt", "other"})

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.alive_until = 0.0      # une source est prouvée vivante jusque-là (horloge monotone)
        self.distrust_until = 0.0   # après une perte ou un message sans indice : rythme d'avant
        self.reads_due = 0          # relectures de la liste demandées par des indices
        self.read_at = 0.0          # dernière relecture de la liste
        self.woke_at = 0.0          # dernier réveil de la boucle de surveillance
        self.hinted: dict[str, float] = {}   # id Teams -> dernier indice de message
        self.hinted_any = 0.0                # dernier indice sans conversation
        self.pending: dict[str, float] = {}  # id Teams -> message signalé, indice pas encore vu
        self.typing: dict[str, tuple[float, str, str]] = {}  # id Teams -> (heure, mri, nom)
        self.receipts: dict[str, int] = {}   # id Teams -> nombre d'indices d'accusé de lecture (§ 23)
        self.counts: dict[str, int] = {}
        self.by_source = {"own": 0, "tap": 0}
        self.polls = self.errors = self.syncs = self.stretched = self.missed = self.lost = 0
        self.polled_at = 0.0
        self.last_error = ""
        self.sources = {"own": False, "tap": False}
        self.enabled = True

    def trusted(self, now: float) -> bool:
        return now < self.alive_until and now >= self.distrust_until

    def distrust(self, now: float, seconds: float) -> None:
        self.distrust_until = max(self.distrust_until, now + seconds)

    def summary(self, now: float) -> dict:
        """Diagnostic : états et comptes ; ni id de conversation ni nom."""
        with self.lock:
            return {"enabled": self.enabled, "alive": now < self.alive_until, "stretched": self.trusted(now),
                    "sources": dict(self.sources), "polls": self.polls, "errors": self.errors,
                    "last_error": self.last_error,
                    "last_poll_age_s": round(now - self.polled_at) if self.polled_at else None,
                    "hints": dict(self.counts), "hints_by_source": dict(self.by_source),
                    "syncs": self.syncs, "stretched_ticks": self.stretched, "missed": self.missed, "lost": self.lost,
                    "distrust_s": max(0, round(self.distrust_until - now))}


# Actions suivies, dans l'ordre d'affichage. Libellés côté UI (ApiTeamsWebSettings).
ACTIONS = ("list", "read", "watch", "unread", "presence", "my_status", "search_people",
           "search_messages", "mark_read", "react", "delete", "edit", "set_status", "set_note",
           "send", "start_chat", "hide", "meetings", "transcript", "activity", "preferences", "pin", "saved", "mute", "members")
# Recherche dans tout l'historique (Substrate, § 19), suivie à part de la recherche récente.
ACTIONS += ("search_history",)
# Envoi d'un message avec pièces jointes (§ 21), suivi à part de l'envoi d'un texte.
ACTIONS += ("attach",)
# Actions sur un message par les services de Teams (§ 22), API seule.
ACTIONS += ("save_message", "pin_message", "forward", "translate", "schedule")
# Lecture enrichie (§ 23) : activité marquée lue, accusés de lecture, saisie signalée, fenêtre.
ACTIONS += ("activity_read", "receipts", "typing", "jump")
# Équipes et canaux dont l'utilisateur est membre (§ 24), API seule.
ACTIONS += ("teams",)


class WebApiDriver:
    # Actions déjà câblées sur le service de chat (les autres restent sur la page).
    API_ACTIONS = frozenset({"read", "watch", "unread", "mark_read", "react", "delete", "edit", "send",
                             "presence", "my_status", "set_status", "set_note", "search_people", "start_chat",
                             "search_messages", "hide", "meetings", "activity", "preferences", "pin", "saved", "mute", "members"})
    API_ACTIONS = API_ACTIONS | {"search_history"}
    API_ACTIONS = API_ACTIONS | {"attach"}
    API_ACTIONS = API_ACTIONS | {"save_message", "pin_message", "forward", "translate", "schedule"}
    API_ACTIONS = API_ACTIONS | {"activity_read", "receipts", "typing", "jump"}
    API_ACTIONS = API_ACTIONS | {"teams"}
    # Présence des tête-à-tête : relue sur le service au plus toutes les PRESENCE_EVERY secondes.
    PRESENCE_EVERY = 60.0
    # Note de statut sans échéance : « jamais ». Teams écrit minuit le 31/12/9999 en heure locale
    # (« 9999-12-30T23:00:00Z » à Paris) ; si la conversion de fuseau déborde, minuit UTC.
    NOTE_NEVER = _note_never()
    # Écart toléré entre l'horloge du poste et celle de Teams pour dater un message « nouveau ».
    CLOCK_SKEW = 120
    # Messages relus au plus quand plusieurs sont arrivés dans une conversation entre deux tours.
    CATCH_UP = 20
    PAGE_REASON = "via la page Teams (pas encore câblé sur l'API Teams web)"

    PAGE_LIST_EVERY = 6.0
    # Interrupteur du client Trouter de Trame, posé par le moteur (`teams_web.realtime`) ; sans
    # lui : activé.
    realtime_enabled: Optional[Callable[[], bool]] = None
    # Interrupteurs des pièces jointes par les services, posés par le moteur (`teams_web.attachments_api`,
    # `teams_web.files_api`) : {"attachments_api": bool, "files_api": bool}. Sans eux : activés.
    attach_flags: Optional[Callable[[], dict]] = None

    def __init__(self, inner: TeamsDriver) -> None:
        object.__setattr__(self, "_inner", inner)
        object.__setattr__(self, "_routes", {})
        object.__setattr__(self, "_routes_lock", threading.Lock())
        object.__setattr__(self, "_chat", _ChatState())
        object.__setattr__(self, "_watch_wake", threading.Event())
        object.__setattr__(self, "_page_items_at", 0.0)
        object.__setattr__(self, "_page_items_cache", None)
        object.__setattr__(self, "_page_entities_cache", None)
        object.__setattr__(self, "_realtime", _Realtime())
        object.__setattr__(self, "_realtime_thread", None)
        # Équipes et canaux : (valable jusqu'à, équipes, raison d'un refus), et un seul appel à la fois.
        object.__setattr__(self, "_teams_cache", None)
        object.__setattr__(self, "_teams_lock", threading.Lock())

    def wake_watch(self) -> None:
        self._watch_wake.set()

    @property
    def inner(self) -> TeamsDriver:
        return self._inner

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    def __setattr__(self, name: str, value: Any) -> None:
        if name in _OWN:
            object.__setattr__(self, name, value)
        else:
            setattr(self._inner, name, value)

    def chat_ready(self) -> bool:
        """La dernière lecture de la liste par le service de chat a réussi."""
        return bool(self._chat.ok)

    def routes(self) -> dict[str, dict]:
        """Voie suivie par action, telle que constatée au dernier essai : « api » quand le
        service de chat a répondu, « page » sinon (pas encore câblé, ou repli sur la page avec
        la raison de l'échec)."""
        at = time.strftime("%H:%M:%S")
        with self._routes_lock:
            seen = dict(self._routes)
        out = {}
        for a in ACTIONS:
            if a in seen:
                out[a] = {**seen[a], "tried": True}
            elif a in self.API_ACTIONS:
                # Câblée sur l'API, mais pas encore essayée depuis le démarrage : rien de prouvé.
                out[a] = {"via": "api", "reason": "câblé sur l'API Teams web, pas encore essayé", "at": at, "tried": False}
            else:
                out[a] = {"via": "page", "reason": self.PAGE_REASON, "at": at, "tried": False}
        return out

    def _route(self, action: str, via: str, reason: Optional[str] = None) -> None:
        with self._routes_lock:
            self._routes[action] = {"via": via, "reason": reason, "at": time.strftime("%H:%M:%S")}

    # --- Lecture d'un fil par le service de chat, sans ouvrir la conversation ---
    def read_history_direct(self, thread_id: str, last_n: int,
                            since: Optional[datetime] = None) -> Optional[tuple[list[IncomingMessage], bool]]:
        """Le fil lu sur le service de chat de Teams sans ouvrir la conversation (elle n'est
        donc pas marquée comme lue). None quand ce n'est pas possible : l'appelant lit alors
        la page, comme avant (ouverture de la conversation)."""
        read = getattr(self._inner, "read_history_api", None)
        if not callable(read):
            return None
        try:
            out = read(thread_id, last_n, since)
        except Exception as e:
            self._route("read", "page", f"repli sur la page : {e}")
            return None
        self._route("read", "api")
        return out

    # --- Liste, non-lus et nouveaux messages : le service de chat à côté de la page ---------
    # La liste visible (noms, ordre, présence, favoris, ids enregistrés par Trame) reste celle de
    # la page : aucun identifiant ne change. Le service de chat dit, pour chaque conversation qu'il
    # sait relier, son id Teams (lecture d'un fil sans l'ouvrir), son état lu / non lu et son
    # dernier message (texte complet, id, auteur exact).
    def _refresh_chat(self) -> bool:
        read = getattr(self._inner, "chat_list", None)
        st = self._chat
        if not callable(read):
            return False
        try:
            res = read(st.sync)
        except Exception as e:
            st.ok, st.sync = False, ""  # la prochaine lecture repart d'une liste complète
            self._route("watch", "page", f"repli sur la page : {e}")
            self._route("unread", "page", f"repli sur la page : {e}")
            return False
        # Une lecture complète ne remplace pas la liste connue : elle ne rend que les premières
        # pages, et un seul échec de lecture (pause du service, page occupée) la déclenche. La
        # remplacer faisait retomber « Anciennes conversations » de 1 199 à 136 (vu en direct).
        # Une conversation quittée reste donc connue jusqu'au redémarrage : sans effet, elle
        # n'est plus dans la liste de Teams et rien ne s'y lit ni ne s'y écrit sans qu'on l'ouvre.
        for r in res.get("rows") or []:
            st.rows[str(r.get("id"))] = r
        st.sync = res.get("sync") or ""
        st.me = res.get("me") or st.me
        st.ok = True
        if res.get("full"):
            # La lecture complète ne rend que les premières pages : la suite, plus ancienne, se lit
            # en arrière-plan (vu en direct : 289 conversations lues sur environ 2 100 un matin).
            st.back = res.get("back")
            self._load_older_rows_soon()
        return True

    # Suite de la liste : MORE_PAGES pages par appel, une pause entre deux, au plus MORE_MAX pages.
    MORE_PAGES = 2
    MORE_GAP = 1.5
    MORE_MAX = 40

    def _load_older_rows_soon(self) -> Optional[threading.Thread]:
        st = self._chat
        read = getattr(self._inner, "chat_list", None)
        if not st.back or not callable(read):
            return None
        running = getattr(self, "_more_loader", None)
        if running is not None and running.is_alive():
            return running

        def run() -> None:
            pages = 0
            while st.back and pages < self.MORE_MAX:
                try:
                    res = read("", back=st.back, pages=self.MORE_PAGES)
                except TypeError:
                    return  # pilote sans suite de liste
                except Exception:
                    return  # refus : la prochaine lecture complète reprendra
                for r in res.get("rows") or []:
                    st.rows.setdefault(str(r.get("id")), r)
                st.back = res.get("back")
                pages += self.MORE_PAGES
                time.sleep(self.MORE_GAP)

        t = threading.Thread(target=run, name="trame-older-rows", daemon=True)
        object.__setattr__(self, "_more_loader", t)
        t.start()
        return t

    def _chat_for(self, entity: WatchEntity, dm_names: dict[str, Optional[str]], preview: Optional[tuple]) -> Optional[str]:
        rows = self._chat.rows
        chat_id = getattr(self._inner, "chat_id", None)
        cid = chat_id(entity.thread_id) if callable(chat_id) else None
        if cid:  # l'id Teams est dans l'id de la page : aucune supposition
            return cid if cid in rows else None
        # Sans id dans la page, on relie par le nom, puis on le prouve : l'aperçu que la page
        # affiche doit être le dernier message de cette conversation. Sinon, rien (constaté en
        # direct : un tête-à-tête relié par son nom à une autre conversation de la même personne).
        if entity.is_self:
            # Conversation avec soi-même : « 48:notes », ou un tête-à-tête dont l'autre est soi.
            me = self._chat.me
            mine = [c for c, r in rows.items() if c == "48:notes" or (r.get("kind") == "dm" and me and r.get("other") == me)]
            self._chat.self_seen = {"page_time": (preview or (None, None))[1],
                                    "candidates": [{"kind": "notes" if c == "48:notes" else "dm", "at": (rows[c].get("last") or {}).get("at")}
                                                   for c in mine]}
            hit = next((c for c in mine if _same_message(preview, rows[c])), None)
            if hit:  # tous les candidats sont à soi : un geste ne peut pas partir chez un autre
                self._chat.strong.add(entity.thread_id)
            return hit
        elif entity.thread_id.startswith("name:") and entity.surface == Surface.dm:
            cid = dm_names.get(entity.display_name.casefold())
        if not cid:
            return None
        proof = _evidence(preview, rows[cid])
        if proof is None:
            self._chat.refused += 1
            return None
        if proof in ("text", "minute"):
            self._chat.strong.add(entity.thread_id)
        return cid

    def _map(self, entities: list[WatchEntity], previews: Optional[dict[str, tuple]] = None,
             graced: Optional[frozenset] = None) -> dict[str, str]:
        """Conversations de la page reliées à leur id Teams. Un tête-à-tête n'est relié que par un
        nom porté par UNE seule conversation (deux homonymes : rien) et dont le dernier message est
        celui que la page affiche : sinon la page reste la source."""
        previews = previews or {}
        dm_names: dict[str, Optional[str]] = {}
        for cid, r in list(self._chat.rows.items()):
            name = str(r.get("name") or "").casefold()
            if r.get("kind") == "dm" and name:
                dm_names[name] = None if name in dm_names else cid
        mapped = {}
        st = self._chat
        before = dict(st.mapped)
        # `graced` : les grâces déjà accordées AVANT ce tour. watch_tick relit la correspondance
        # deux fois dans le même tour (ajouts du service) : la grâce du tour ne s'y annule pas.
        held = st.grace if graced is None else graced
        st.refused = 0
        st.strong = set()
        shown = {e.thread_id for e in entities}
        for e in entities:
            cid = self._chat_for(e, dm_names, previews.get(e.thread_id))
            if cid:
                mapped[e.thread_id] = cid
            elif e.thread_id in before and e.thread_id not in held and before[e.thread_id] in st.rows:
                # Une seule preuve manquée : gardé un tour pour la détection des messages (pas de
                # second signalement par l'aperçu), jamais pour lire par alias ni pour écrire.
                mapped[e.thread_id] = before[e.thread_id]
                st.grace.add(e.thread_id)
                continue
            st.grace.discard(e.thread_id)
        for tid, cid in list(st.started.items()):
            if tid not in mapped and cid not in mapped.values():
                mapped[tid] = cid
                st.strong.add(tid)
        for tid, cid in list(st.extra.items()):
            # Ajoutée depuis le service : seulement tant que la page ne montre pas ce thread_id.
            if tid not in shown and tid not in mapped and cid not in mapped.values():
                mapped[tid] = cid
                st.strong.add(tid)
        st.mapped = mapped
        # Remplacé d'un bloc : une lecture de fil en parallèle voit l'ancienne table ou la nouvelle.
        if isinstance(getattr(self._inner, "chat_aliases", None), dict):
            # Une conversation en grâce (preuve manquée une fois) n'est jamais lue par son alias.
            self._inner.chat_aliases = {t: c for t, c in mapped.items()
                                        if (t.startswith("name:") or c == "48:notes") and t not in st.grace}
        return mapped

    def _unread(self, row: dict) -> bool:
        """Non lu : le dernier message, écrit par quelqu'un d'autre, est plus récent que
        l'horizon de lecture de l'utilisateur."""
        last = row.get("last") or {}
        if not last.get("user") or not last.get("id") or (self._chat.me and last.get("from") == self._chat.me):
            return False
        try:
            read_to, until = self._chat.read_to.get(str(row.get("id")), (0, 0.0))
            horizon = max(int(row.get("horizon") or 0), read_to if time.monotonic() < until else 0)
            return int(last["id"]) > horizon
        except (TypeError, ValueError):
            return False

    # --- Liste : la page, complétée par le service ---------------------------------------
    # La page ne dessine que les lignes qu'elle a chargées. Le service connaît toute la liste :
    # Trame y ajoute les groupes nommés et les tête-à-tête actifs depuis RECENT_DAYS jours que la
    # page n'a pas montrés, sous les ids que la page leur donnerait (« title-19:… » pour un
    # groupe, « name:… » pour un tête-à-tête) : rien à migrer quand la page les montre ensuite.
    RECENT_DAYS = 30
    MAX_EXTRA = 150
    # Nom affiché de tes notes quand elles viennent du service (Teams les nomme d'après toi).
    SELF_NAME = "Mes notes"

    def _service_entities(self, known: Iterable[WatchEntity], start_rank: int) -> list[WatchEntity]:
        st = self._chat
        if not st.ok:
            return []
        seen_ids = {e.thread_id for e in known}
        # Conversations déjà montrées par la page (celles ajoutées au tour précédent ne comptent pas).
        seen_cids = {c for t, c in st.mapped.items() if t in seen_ids}
        seen_names = {e.display_name.casefold() for e in known if e.surface == Surface.dm}
        # Tes notes (conversation avec toi-même) : ajoutées seulement si la page n'en montre aucune.
        self_shown = any(e.is_self for e in known)
        dm_count: dict[str, int] = {}
        for r in list(st.rows.values()):
            if r.get("kind") == "dm" and r.get("name"):
                k = str(r["name"]).casefold()
                dm_count[k] = dm_count.get(k, 0) + 1
        horizon = (time.time() - self.RECENT_DAYS * 86400) * 1000
        rows = sorted((r for r in list(st.rows.values()) if (r.get("last") or {}).get("ts", 0) >= horizon),
                      key=lambda r: -(r.get("last") or {}).get("ts", 0))
        out: list[WatchEntity] = []
        kinds = getattr(self._inner, "_kinds", None)
        names = getattr(self._inner, "_names", None)
        for r in rows:
            cid = str(r.get("id") or "")
            if not cid or cid in seen_cids or r.get("hidden") or r.get("empty"):
                continue
            if r.get("kind") == "group" and str(r.get("topic") or "").strip():
                tid, name, surface = f"title-{cid}", str(r["topic"]).strip(), Surface.group
            elif r.get("kind") == "self" and cid == "48:notes" and not self_shown:
                tid, name, surface = "48:notes", self.SELF_NAME, Surface.dm
            elif r.get("kind") == "dm" and r.get("name") and dm_count.get(str(r["name"]).casefold()) == 1:
                name = str(r["name"]).strip()
                if name.casefold() in seen_names:
                    continue
                tid, surface = f"name:{name}", Surface.dm
            else:
                continue
            if tid in seen_ids:
                continue
            # Relié par construction (id Teams lu sur le service), tant que la page ne le montre pas.
            st.extra[tid] = cid
            if isinstance(names, dict):
                names.setdefault(tid, name)
            if isinstance(kinds, dict):
                kinds.setdefault(tid, surface)
            last = r.get("last") or {}
            out.append(WatchEntity(thread_id=tid, display_name=name, surface=surface, rank=start_rank + len(out),
                                   last_activity=_list_label(last.get("ts")), last_activity_at=last.get("ts"),
                                   unread=self._unread(r),
                                   is_self=tid == "48:notes"))
            if len(out) >= self.MAX_EXTRA:
                break
        return out

    # --- Conversations plus anciennes, à la demande ---------------------------------------
    # Le service connaît toutes les conversations (des milliers) ; la liste n'en montre que les
    # récentes. « Anciennes conversations » les parcourt de la plus récente à la plus ancienne,
    # filtrées par nom, sans rien ouvrir dans la page. Une conversation ne rejoint la liste que
    # quand l'utilisateur l'ouvre.
    @staticmethod
    def _fold(text: str) -> str:
        return "".join(c for c in unicodedata.normalize("NFD", text or "") if not unicodedata.combining(c)).casefold()

    def older_conversations(self, query: str = "", offset: int = 0, limit: int = 50,
                            exclude: Iterable[str] = ()) -> tuple[list[WatchEntity], int]:
        """Conversations du service que la liste ne montre pas (`exclude` : ses thread_id), de la
        plus récente à la plus ancienne ; chaque mot de `query` présent dans le nom (casse et accents
        ignorés). Rend une page et le total. Lève RuntimeError si le service est injoignable."""
        st = self._chat
        if not st.ok:
            self._refresh_chat()
        if not st.ok:
            raise RuntimeError("service de chat de Teams injoignable")
        skip = set(exclude)
        skip_cids = {c for t, c in st.mapped.items() if t in skip}
        dm_count: dict[str, int] = {}
        for r in list(st.rows.values()):
            if r.get("kind") == "dm" and r.get("name"):
                k = str(r["name"]).casefold()
                dm_count[k] = dm_count.get(k, 0) + 1
        words = self._fold(query).split()
        ordered = sorted(list(st.rows.values()), key=lambda r: -((r.get("last") or {}).get("ts", 0) or 0))
        self._learn_group_names_soon()
        found: list[tuple[str, str, str, Surface, dict]] = []
        for r in ordered:
            cid = str(r.get("id") or "")
            if not cid or cid in skip_cids or r.get("empty"):
                continue
            kind, topic = r.get("kind"), str(r.get("topic") or "").strip()
            if kind in ("group", "meeting") and topic:
                tid, name, surface = f"title-{cid}", topic, Surface.group
            elif kind in ("group", "meeting") and st.group_names.get(cid):
                # Sans sujet : nommé par ses membres, comme dans Teams ; sous l'id de sa conversation.
                tid, name, surface = cid, st.group_names[cid], Surface.group
            elif kind == "channel":
                # Canal d'équipe : « Équipe › Canal », sous l'id de sa conversation.
                tid, name, surface = cid, self._channel_name(r), Surface.channel
            elif kind == "dm" and r.get("name"):
                name = str(r["name"]).strip()
                # Homonymes : chacun sous l'id Teams de SA conversation (sans ambiguïté), la date
                # du dernier message les distingue ; un nom unique garde l'id de la page.
                tid = f"name:{name}" if dm_count.get(name.casefold()) == 1 else cid
                surface = Surface.dm
            else:
                continue
            if tid in skip or (words and not all(w in self._fold(name) for w in words)):
                continue
            found.append((tid, cid, name, surface, r))
        st.older = {tid: (cid, name, surface, int((r.get("last") or {}).get("ts", 0) or 0)) for tid, cid, name, surface, r in found}
        offset, limit = max(0, int(offset)), max(1, min(self.OLDER_PAGE, int(limit)))
        page = [WatchEntity(thread_id=tid, display_name=name, surface=surface, rank=offset + i,
                            last_activity=_list_label((r.get("last") or {}).get("ts")), unread=self._unread(r))
                for i, (tid, cid, name, surface, r) in enumerate(found[offset:offset + limit])]
        return page, len(found)

    OLDER_PAGE = 100
    # Groupes sans sujet nommés par appel de « Anciennes conversations » : les plus récents
    # d'abord, la suite aux ouvertures suivantes (un appel par groupe, 8 par seconde au plus).
    GROUP_NAMES_PER_CALL = 12

    # Pause entre deux séries : la page garde la main pour la liste et les lectures.
    GROUP_NAMES_GAP = 2.0

    def _groups_to_name(self) -> list[str]:
        st = self._chat
        rows = sorted(list(st.rows.values()), key=lambda r: -((r.get("last") or {}).get("ts", 0) or 0))
        return [str(r["id"]) for r in rows
                if r.get("kind") in ("group", "meeting") and not str(r.get("topic") or "").strip() and not r.get("empty")
                and r.get("id") and str(r["id"]) not in st.group_names and str(r["id"]) not in st.group_tried]

    def _learn_group_names_soon(self) -> Optional[threading.Thread]:
        """Nomme les groupes sans sujet EN ARRIÈRE-PLAN, par séries : l'ouverture de « Anciennes
        conversations » ne l'attend jamais (vu en direct : 4 s par série, et la relecture de la
        liste échouait pendant ce temps). Les noms apparaissent aux ouvertures suivantes."""
        learn = getattr(self._inner, "group_names_api", None)
        if not callable(learn) or not self._groups_to_name():
            return None
        running = getattr(self, "_group_learner", None)
        if running is not None and running.is_alive():
            return running

        def run() -> None:
            st = self._chat
            idle = 0
            while idle < 2:
                want = self._groups_to_name()[:self.GROUP_NAMES_PER_CALL]
                if not want:
                    return
                try:
                    got, empty = learn(want)
                except Exception:
                    got, empty = {}, set()
                st.group_names.update(got)
                # Seulement ceux lus sans nom : un refus (pause du service) est redemandé ensuite.
                st.group_tried.update(empty)
                idle = 0 if (got or empty) else idle + 1
                time.sleep(self.GROUP_NAMES_GAP)

        t = threading.Thread(target=run, name="trame-group-names", daemon=True)
        object.__setattr__(self, "_group_learner", t)
        t.start()
        return t

    def open_older(self, thread_id: str) -> Optional[WatchEntity]:
        """Relie une conversation de la dernière liste « Anciennes conversations » : lue et écrite
        ensuite par le service, comme une conversation de la liste. None si elle n'y est pas."""
        st = self._chat
        hit = st.older.get(thread_id)
        if hit is None:
            return None
        cid, name, surface, ts = hit
        return self._link(thread_id, cid, name, surface, ts)

    def _link(self, thread_id: str, cid: str, name: str, surface: Surface, ts: int) -> WatchEntity:
        """Relie au service une conversation que la page ne montre pas, sous son id Teams."""
        st = self._chat
        st.extra[thread_id] = cid
        st.mapped = {**st.mapped, thread_id: cid}
        st.strong.add(thread_id)
        if isinstance(getattr(self._inner, "chat_aliases", None), dict) and thread_id.startswith("name:"):
            self._inner.chat_aliases = {**self._inner.chat_aliases, thread_id: cid}
        for attr, value in (("_names", name), ("_kinds", surface)):
            table = getattr(self._inner, attr, None)
            if isinstance(table, dict):
                table[thread_id] = value
        return WatchEntity(thread_id=thread_id, display_name=name, surface=surface,
                           last_activity=_list_label(ts), last_activity_at=ts or None)

    # --- Équipes et canaux (§ 24) ---------------------------------------------------------
    # La réponse de l'agrégateur est lourde et bouge peu : gardée TEAMS_TTL s ; un refus n'est pas
    # redemandé avant TEAMS_RETRY s. L'heure des derniers messages, elle, vient des lignes du
    # service de chat : recalculée à chaque appel.
    TEAMS_TTL = 600.0
    TEAMS_RETRY = 60.0
    OTHER_TEAM = "other"

    @property
    def can_browse_teams(self) -> bool:
        return callable(getattr(self._inner, "teams_channels_api", None))

    def _teams_listing(self, fresh: bool) -> tuple[list[dict], str]:
        """Équipes rendues par l'agrégateur, ou ([], raison du refus)."""
        with self._teams_lock:
            now = time.monotonic()
            if not fresh and self._teams_cache is not None and now < self._teams_cache[0]:
                return self._teams_cache[1], self._teams_cache[2]
            try:
                teams, reason = self._inner.teams_channels_api(), ""
            except Exception as e:
                teams, reason = [], str(e) or type(e).__name__
            if not teams:
                reason = reason or "aucune équipe rendue par Teams"
            until = time.monotonic() + (self.TEAMS_TTL if teams else self.TEAMS_RETRY)
            object.__setattr__(self, "_teams_cache", (until, teams, reason))
            self._route("teams", "api", f"liste réduite aux canaux déjà vus : {reason}" if reason else None)
            return teams, reason

    def teams_channels(self, fresh: bool = False) -> dict:
        """Équipes de l'utilisateur et leurs canaux : {complete, teams}, dans l'ordre de Teams (les
        équipes masquées, puis les archivées, à la fin). Rien n'est ouvert ni relié : un canal lu
        ici se lit par son id Teams et ne rejoint pas la liste.
        La source est l'agrégateur de Teams (toutes les équipes, dans leur ordre) ; s'il refuse,
        les canaux déjà vus par le service de chat (`complete` faux). Lève RuntimeError si aucun
        des deux ne répond."""
        st = self._chat
        if not st.ok:
            self._refresh_chat()
        teams, reason = self._teams_listing(fresh)
        complete = not reason
        if not complete:
            if not st.ok:
                raise RuntimeError(reason)
            teams = self._teams_from_rows()
        rows = st.rows
        by_cid = {c: t for t, c in st.mapped.items()}
        channels: dict[str, tuple[str, str, int]] = {}
        out = []
        for t in sorted(teams, key=lambda t: (t["archived"], t["hidden"])):
            shown = []
            for c in t["channels"]:
                cid = c["id"]
                tid = by_cid.get(cid, cid)
                last = (rows.get(cid) or {}).get("last") or {}
                at = int(last.get("ts", 0) or 0)
                label = c["name"] if t["id"] == self.OTHER_TEAM else f"{t['name']} › {c['name']}"
                channels[tid] = (cid, label, at)
                shown.append({"thread_id": tid, "name": c["name"], "label": label, "general": c["general"], "kind": c["kind"],
                              "last_activity": _list_label(at) if at else None, "last_activity_at": at or None,
                              # Le dernier message d'une personne : le fil ouvert se relit quand il change.
                              "last_message_id": str(last["id"]) if last.get("id") and last.get("user") else None})
            shown.sort(key=lambda c: (not c["general"], self._fold(c["name"])))
            out.append({"id": t["id"], "name": t["name"], "archived": t["archived"], "channels": shown})
        st.channels = channels
        return {"complete": complete, "teams": out}

    def _teams_from_rows(self) -> list[dict]:
        """Repli : les canaux que le service de chat a rendus, groupés par équipe. Une équipe sans
        nom connu range ses canaux à part (OTHER_TEAM), plutôt que sous un nom inventé."""
        rows = self._chat.rows
        groups: dict[str, dict] = {}
        for r in list(rows.values()):
            cid = str(r.get("id") or "")
            if r.get("kind") != "channel" or not cid:
                continue
            space = str(r.get("space") or "") or cid
            name = str(r.get("team") or (rows.get(space) or {}).get("team") or "").strip()
            key = space if name else self.OTHER_TEAM
            team = groups.setdefault(key, {"id": key, "name": name or "Autres canaux", "archived": False,
                                           "hidden": False, "channels": []})
            general = cid == space
            team["channels"].append({"id": cid, "name": str(r.get("topic") or "").strip() or "Général",
                                     "general": general, "kind": "standard"})
        return sorted(groups.values(), key=lambda t: (t["id"] == self.OTHER_TEAM, self._fold(t["name"])))

    def open_channel(self, thread_id: str) -> Optional[WatchEntity]:
        """Relie un canal de la dernière liste « Équipes », pour le suivre comme une conversation de
        la liste. None s'il n'y est pas : l'id vient de Teams, jamais de l'interface."""
        hit = self._chat.channels.get(thread_id)
        if hit is None:
            return None
        cid, label, ts = hit
        return self._link(thread_id, cid, label, Surface.channel, ts)

    def open_meeting_chat(self, chat_id: str) -> Optional[WatchEntity]:
        """Relie la conversation d'une réunion (« 19:meeting_… ») pour l'ouvrir depuis le calendrier,
        même avant la réunion, quand personne n'y a encore écrit. L'id Teams doit venir du service
        de chat ou de l'agenda lu, jamais de l'interface seule : None sinon."""
        st = self._chat
        if not chat_id.startswith("19:meeting_"):
            return None
        if not st.ok:
            self._refresh_chat()
        row = st.rows.get(chat_id)
        if row is None and chat_id not in st.calendar:
            return None
        name = str((row or {}).get("topic") or "").strip() or st.calendar.get(chat_id, "").strip() or "Réunion"
        ts = int(((row or {}).get("last") or {}).get("ts", 0) or 0)
        return self._link(f"title-{chat_id}", chat_id, name, Surface.group, ts)

    def list_all_conversations(self) -> list[WatchEntity]:
        """La lecture complète de la page (défilement de la liste), complétée par le service :
        sans cela, une lecture complète retirait les conversations ajoutées depuis le service."""
        page = self._inner.list_all_conversations()
        if not self._chat.ok:
            self._refresh_chat()
        return self._with_muted(page + self._service_entities(page, len(page)))

    def _with_muted(self, entities: list[WatchEntity]) -> list[WatchEntity]:
        """Sourdine de Teams sur chaque conversation reliée au service (lue dans la liste), et
        aperçu de son dernier message."""
        for e in entities:
            if isinstance(e, WatchEntity):
                row = self._row_of(e.thread_id)
                e.muted = bool(row.get("muted"))
                preview = self._preview_of(row, e.surface)
                if preview:
                    e.last_preview = preview
                    e.last_preview_message_id = str(row["last"]["id"])
                last = row.get("last") or {}
                mine = bool(last.get("user") and self._chat.me and last.get("from") == self._chat.me)
                e.last_own_message_id = str(last["id"]) if mine and last.get("id") else None
        return entities

    PREVIEW_MAX = 140

    def _preview_of(self, row: dict, surface: Surface) -> Optional[str]:
        """Aperçu du dernier message, comme la liste de Teams : « Toi : … » pour les tiens,
        « Prénom : … » dans un groupe, le texte seul dans un tête-à-tête. None sans dernier
        message lisible (la page garde alors son aperçu)."""
        last = row.get("last") or {}
        if not last.get("id") or not last.get("user"):
            return None
        text = " ".join(str(last.get("text") or "").split())
        if not text:
            files, images = int(last.get("files") or 0), int(last.get("images") or 0)
            text = "Image" if images and not files else "Fichier joint" if files else ""
        if not text:
            return None
        text = text if len(text) <= self.PREVIEW_MAX else text[: self.PREVIEW_MAX - 1].rstrip() + "…"
        if self._chat.me and last.get("from") == self._chat.me:
            return f"Toi : {text}"
        sender = str(last.get("sender") or "").split()
        if surface != Surface.dm and sender:
            return f"{sender[0]} : {text}"
        return text

    def list_conversations(self, deep: bool = False) -> list[WatchEntity]:
        page = self._inner.list_conversations(deep)
        if not self._chat.ok:
            self._refresh_chat()
        extra = self._service_entities(page, len(page))
        if extra:
            self._route("list", "api", f"{len(extra)} conversation(s) ajoutée(s) depuis le service de chat")
        return self._with_muted(page + extra)

    def _page_snapshot(self) -> tuple[list[dict], list[WatchEntity]]:
        inner = self._inner
        st = self._chat
        now = time.monotonic()
        cached_items = self._page_items_cache
        cached_entities = self._page_entities_cache
        poll = float(getattr(inner, "POLL_SECONDS", 2.0))
        # Quand le service de chat est déjà connecté et synchronisé, inutile de relire tout le
        # DOM de Teams à chaque tour (toutes les 2 s) : on garde le dernier relevé de la page
        # quelques secondes et on s'appuie sur le syncState incrémental du service de chat.
        if (poll > 0 and st.ok and st.primed_at is not None and cached_items is not None
                and cached_entities is not None and now - self._page_items_at < self.PAGE_LIST_EVERY):
            return cached_items, [e.model_copy() for e in cached_entities]
        items = inner._items()
        entities = inner._entities(items)
        self._page_items_at = now
        self._page_items_cache = items
        self._page_entities_cache = [e.model_copy() for e in entities]
        return items, entities

    def watch_tick(self, on_message: Callable[[IncomingMessage], None]) -> None:
        """Un coup d'œil : la liste de la page (noms, ordre, présence), complétée par le service de
        chat (non-lus, nouveaux messages). Sans le service, exactement comme la page seule."""
        inner = self._inner
        items, entities = self._page_snapshot()
        api = self._refresh_chat_paced()
        previews = {it["thread_id"]: (getattr(it.get("parsed"), "preview", None), getattr(it.get("parsed"), "last_time", None))
                    for it in items}
        graced = frozenset(self._chat.grace)
        mapped = self._map(entities, previews, graced) if api else {}
        st = self._chat
        if api:
            for e in entities:
                row = st.rows.get(mapped.get(e.thread_id, ""))
                if row is not None:
                    e.unread = self._unread(row)
                    ts = (row.get("last") or {}).get("ts")
                    if ts and (not e.last_activity or _same_when(e.last_activity, ts)):
                        e.last_activity_at = ts
            self._route("unread", "api")
        if api:
            extra = self._service_entities(entities, len(entities))
            if extra:
                self._map(entities, previews, graced)  # les conversations ajoutées rejoignent la correspondance
                mapped = self._chat.mapped
                entities = entities + extra
                self._route("list", "api", f"{len(extra)} conversation(s) ajoutée(s) depuis le service de chat")
            # Après les ajouts : leurs tête-à-tête ont aussi leur présence.
            self._refresh_presence(entities, mapped)
        # La personne de chaque tête-à-tête, pour sa photo.
        st.dm_others = {e.thread_id: m for e in entities if e.surface == Surface.dm and not e.is_self
                        and (m := self._dm_other(e.thread_id, mapped))}
        if api:
            self._with_muted(entities)
        hook = getattr(inner, "on_conversations", None)
        if hook is not None and entities:
            try:
                hook(entities)
            except Exception:
                pass
        convs = {e.thread_id: e for e in entities}
        # Aperçus de la page : toujours suivis (pour un repli sans rafale), retenus seulement
        # pour les conversations que le service de chat ne relie pas.
        fresh = inner._previews.diff(((it["thread_id"], it.get("label") or "") for it in items), convs)
        # Retenu au tour précédent (grâce) et le lien est tombé : la page redevient la source.
        for tid, msg in list(st.held.items()):
            del st.held[tid]
            if tid not in mapped:
                st.previewed[tid] = (_norm(msg.text), time.time())
                on_message(msg)
        for msg in fresh:
            if msg.thread_id not in mapped:
                st.previewed[msg.thread_id] = (_norm(msg.text), time.time())
                on_message(msg)
            elif msg.thread_id in st.grace:
                st.held[msg.thread_id] = msg
        if not api:
            return
        now = time.time()
        for tid, cid in mapped.items():
            last = (st.rows.get(cid) or {}).get("last") or {}
            lid = str(last.get("id") or "")
            if not lid:
                continue
            prev = st.seen_last.get(cid)
            st.seen_last[cid] = lid
            if st.primed_at is None or prev == lid:
                continue
            # Nouveau seulement s'il est arrivé depuis le début de la surveillance ET plus récent que
            # le précédent : le dernier message d'une conversation peut redevenir un plus ancien (le
            # dernier supprimé, une conversation reliée plus tard) — jamais un ancien message rejoué.
            if int(last.get("ts") or 0) / 1000 < st.primed_at - self.CLOCK_SKEW or not _newer(lid, prev):
                continue
            if not last.get("user") or (st.me and last.get("from") == st.me):
                continue
            text = _shown_text(last)
            if not text:
                continue
            # Déjà signalé par l'aperçu de la page (service indisponible ou relié un tour plus tard) :
            # le même message, son début tronqué. Jamais deux fois.
            # Le service rend ce message pendant la grâce : lui seul le signale, quel que soit le
            # texte de l'aperçu (une image ou un fichier n'y est pas écrit comme « (image) »).
            st.held.pop(tid, None)
            seen = st.previewed.pop(tid, None)
            if seen and now - seen[1] < 600 and seen[0] and _norm(text).startswith(seen[0][:40]):
                continue
            e = convs.get(tid)
            surface = e.surface if e else Surface.dm
            # Plusieurs messages depuis le tour précédent : le service ne donne que le dernier. Les
            # autres sont relus (sans ouvrir la conversation) et signalés dans l'ordre, avant lui.
            for earlier in self._between(tid, prev, lid):
                on_message(earlier.model_copy(update={"surface": surface}))
            # Mentions : celles du dernier message, données par le service (sans elles, la règle
            # « mention » d'un groupe ou d'un canal ne se déclenche jamais). `from_me=False`
            # seulement quand ton identifiant est connu : l'auteur est alors prouvé.
            on_message(IncomingMessage(thread_id=tid, sender=str(last.get("sender") or ""), text=text,
                                       received_at=str(last.get("at") or ""), id=lid,
                                       surface=surface, mentions=_mentions(last.get("mentions")),
                                       from_me=False if st.me else None))
            self._realtime_saw_message(cid)
        if st.primed_at is None:
            st.primed_at = now
        self._route("watch", "api")

    def _between(self, tid: str, prev: Optional[str], lid: str) -> list[IncomingMessage]:
        """Les messages reçus strictement entre `prev` (dernier vu) et `lid` (nouveau dernier), lus
        sur le service de chat. Jamais les tiens, jamais au-delà de CATCH_UP ; rien si le service
        ne répond pas (le dernier reste signalé)."""
        if not prev:
            return []
        try:
            low, high = int(prev), int(lid)
        except ValueError:
            return []
        if high <= low:
            return []
        try:
            got = self.read_history_direct(tid, self.CATCH_UP, since=datetime.fromtimestamp(low / 1000))
        except Exception:
            return []
        if not got:
            return []
        out = []
        for m in got[0]:
            try:
                mid = int(m.id or 0)
            except ValueError:
                continue
            if low < mid < high and m.from_me is not True and (m.text or m.files or m.images):
                # Identifiant inconnu : le service ne sait pas dire qui a écrit (« pas de toi »
                # par défaut). L'auteur reste alors à vérifier par le nom et l'écho.
                out.append(m if self._chat.me else m.model_copy(update={"from_me": None}))
        return sorted(out, key=lambda m: int(m.id or 0))

    # --- Temps réel : indices Trouter (docs/teams-web-api.md, § 18) -------------------------
    # La page remet des indices (op `chatevents`, attente longue). Un indice de message fait
    # relire la liste tout de suite, par la voie habituelle ; rien d'autre ne change dans la
    # façon dont un message est converti, dédoublonné ou signalé.
    # Relecture périodique de la liste tant qu'une source temps réel est prouvée vivante.
    REALTIME_LIST_EVERY = 30.0
    # Une source est « prouvée vivante » : connectée, et une trame reçue depuis moins que ça.
    REALTIME_FRAME_MAX_AGE = 75.0
    # La preuve vaut ce délai après la dernière réponse de la page (attente longue + marge).
    REALTIME_ALIVE_GRACE = 35.0
    # Après une perte signalée ou un message trouvé sans indice : rythme d'avant pendant ce délai.
    REALTIME_DISTRUST = 600.0
    # Un message trouvé par la relecture doit avoir eu son indice dans cette fenêtre.
    REALTIME_HINT_WINDOW = 120.0
    REALTIME_HINT_SETTLE = 3.0
    # Au plus un réveil de la surveillance par seconde, même sous une rafale d'indices.
    REALTIME_WAKE_GAP = 1.0
    # Au moins ce délai entre deux attentes quand la page répond tout de suite sans rien à relire.
    REALTIME_POLL_GAP = 0.3
    REALTIME_TYPING_TTL = 8.0
    REALTIME_RETRY = (5.0, 60.0)

    def _realtime_on(self) -> bool:
        """Interrupteur du client Trouter de Trame (`teams_web.realtime`, activé par défaut)."""
        flag = self.realtime_enabled
        if flag is None:
            return True
        try:
            return bool(flag())
        except Exception:
            return True

    def _refresh_chat_paced(self) -> bool:
        """La relecture de la liste, à chaque coup d'œil comme avant ; espacée seulement quand une
        source temps réel est prouvée vivante et qu'aucun indice n'attend."""
        rt, st = self._realtime, self._chat
        now = time.monotonic()
        with rt.lock:
            self._realtime_settle(now)
            due = True
            if st.ok and st.primed_at is not None:
                if rt.reads_due > 0:
                    rt.reads_due -= 1
                    rt.syncs += 1
                elif rt.trusted(now) and now - rt.read_at < self.REALTIME_LIST_EVERY:
                    due = False
                    rt.stretched += 1
            else:
                rt.reads_due = 0
            if due:
                rt.read_at = now
        if not due:
            return True
        return self._refresh_chat()

    def _realtime_settle(self, now: float) -> None:
        """Un message signalé par la relecture alors que le temps réel était cru vivant : son indice
        doit être arrivé (avant, ou juste après). Sinon le canal ne livre pas : rythme d'avant."""
        rt = self._realtime
        for cid, at in list(rt.pending.items()):
            if now - at < self.REALTIME_HINT_SETTLE:
                continue
            del rt.pending[cid]
            if max(rt.hinted.get(cid, 0.0), rt.hinted_any) < at - self.REALTIME_HINT_WINDOW:
                rt.missed += 1
                rt.distrust(now, self.REALTIME_DISTRUST)

    def _realtime_saw_message(self, cid: str) -> None:
        rt = self._realtime
        now = time.monotonic()
        with rt.lock:
            rt.typing.pop(cid, None)
            if rt.trusted(now) and len(rt.pending) < 200:
                rt.pending.setdefault(cid, now)

    def _realtime_note(self, res: dict, now: Optional[float] = None) -> bool:
        """Une réponse de `chatevents` : note les indices et la preuve de vie. Vrai quand la liste
        doit être relue tout de suite."""
        rt = self._realtime
        now = time.monotonic() if now is None else now
        max_age = self.REALTIME_FRAME_MAX_AGE * 1000
        sync = False
        with rt.lock:
            rt.polls += 1
            rt.polled_at = now
            rt.last_error = ""
            for name in ("own", "tap"):
                src = res.get(name) or {}
                age = src.get("age_ms")
                rt.sources[name] = bool(src.get("ready")) and age is not None and age <= max_age
            rt.alive_until = now + self.REALTIME_ALIVE_GRACE if any(rt.sources.values()) else 0.0
            if res.get("lost"):
                # Des indices ont été perdus (Trouter le dit, ou la file de la page a débordé) :
                # tout relire, et ne plus se fier au canal pendant un moment.
                rt.lost += int(res["lost"])
                rt.distrust(now, self.REALTIME_DISTRUST)
                sync = True
            for ev in res.get("events") or []:
                kind, cid = ev["kind"], ev.get("conv") or ""
                rt.counts[kind] = rt.counts.get(kind, 0) + int(ev.get("n") or 1)
                for name in ("own", "tap"):
                    if ev.get("source") in (name, "both"):
                        rt.by_source[name] += 1
                if kind == "typing":
                    if ev.get("typing") == "start" and ev.get("mri") != (self._chat.me or None):
                        rt.typing[cid] = (now, ev.get("mri") or "", ev.get("name") or "")
                    elif ev.get("typing") == "clear":
                        rt.typing.pop(cid, None)
                    continue
                if kind == "read_receipt" and cid:
                    # Accusés de lecture (§ 23) : la conversation ouverte relit ses horizons.
                    rt.receipts[cid] = rt.receipts.get(cid, 0) + 1
                    if len(rt.receipts) > 500:
                        for old in list(rt.receipts)[:100]:
                            del rt.receipts[old]
                if kind not in rt.SYNC_KINDS:
                    continue
                sync = True
                if cid:
                    rt.hinted[cid] = now
                    if len(rt.hinted) > 500:
                        for old in sorted(rt.hinted, key=rt.hinted.get)[:100]:
                            del rt.hinted[old]
                else:
                    rt.hinted_any = now
            if sync:
                # Deux relectures : tout de suite, puis au coup d'œil suivant (le service de chat
                # peut rendre le message un instant après l'indice).
                rt.reads_due = 2
        return sync

    def _realtime_failed(self, error: Exception) -> None:
        """La page n'a pas répondu : plus rien n'est prouvé, la relecture reprend son rythme d'avant."""
        rt = self._realtime
        with rt.lock:
            rt.errors += 1
            rt.last_error = (str(error).splitlines() or [""])[0][:160]
            rt.alive_until = 0.0
            rt.sources = {"own": False, "tap": False}

    def _realtime_loop(self, should_stop: Callable[[], bool], sleep: Callable[[float], None] = time.sleep) -> None:
        """Attente longue des indices, dans son propre fil : elle n'occupe ni la boucle de
        surveillance ni la file des gestes (la page y répond hors file). Toute erreur ramène au
        rythme d'avant ; le fil est un démon, il ne retient jamais l'arrêt de Trame."""
        read = getattr(self._inner, "chat_events", None)
        if not callable(read):
            return
        rt = self._realtime
        wait = float(getattr(self._inner, "EVENTS_WAIT", 20.0))
        retry = self.REALTIME_RETRY[0]
        while not should_stop():
            rt.enabled = self._realtime_on()
            asked = time.monotonic()
            try:
                res = read(wait, rt.enabled)
            except Exception as e:
                self._realtime_failed(e)
                sleep(retry)
                retry = min(self.REALTIME_RETRY[1], retry * 2)
                continue
            retry = self.REALTIME_RETRY[0]
            if self._realtime_note(res):
                gap = self.REALTIME_WAKE_GAP - (time.monotonic() - rt.woke_at)
                if gap > 0:
                    sleep(gap)
                rt.woke_at = time.monotonic()
                self.wake_watch()
            elif time.monotonic() - asked < self.REALTIME_POLL_GAP:
                # Réponse immédiate sans rien à relire (saisies en rafale, état qui change) : pas de
                # boucle serrée sur la page.
                sleep(self.REALTIME_POLL_GAP)

    def _start_realtime(self, should_stop: Callable[[], bool]) -> None:
        thread = self._realtime_thread
        if (thread is not None and thread.is_alive()) or not callable(getattr(self._inner, "chat_events", None)):
            return
        thread = threading.Thread(target=self._realtime_loop, args=(should_stop,), name="trame-realtime", daemon=True)
        object.__setattr__(self, "_realtime_thread", thread)
        thread.start()

    def realtime(self) -> dict:
        """État du temps réel vu du moteur (comptes et états seulement)."""
        return self._realtime.summary(time.monotonic())

    def activity(self, thread_id: str) -> dict:
        """« En train d'écrire » : ce que la page montre, complété par les indices temps réel
        (la page ne le montre que pour les lignes qu'elle a dessinées)."""
        out = self._inner.activity(thread_id)
        if out.get("typing"):
            return out
        cid = self._chat.mapped.get(thread_id)
        rt = self._realtime
        with rt.lock:
            hit = rt.typing.get(cid) if cid else None
        if hit is None or time.monotonic() - hit[0] > self.REALTIME_TYPING_TTL:
            return out
        return {**out, "typing": True, "typing_text": out.get("typing_text") or (f"{hit[2]} est en train d'écrire" if hit[2] else None)}

    def watch(self, on_message: Callable[[IncomingMessage], None], should_stop: Callable[[], bool]) -> None:
        self._start_realtime(should_stop)
        while not should_stop():
            try:
                self.watch_tick(on_message)
            except Exception:
                pass
            delay = float(getattr(self._inner, "POLL_SECONDS", 2.0))
            if delay > 0:
                self._watch_wake.wait(delay)
                self._watch_wake.clear()

    def list_unread(self, thread_ids: Optional[Iterable[str]] = None) -> list[IncomingMessage]:
        """Non-lus : le service de chat pour les conversations qu'il relie, la page pour les autres."""
        st = self._chat
        if not st.ok or not st.mapped:
            return self._inner.list_unread(thread_ids)
        wanted = set(thread_ids) if thread_ids is not None else None
        out = [m for m in self._inner.list_unread(thread_ids) if m.thread_id not in st.mapped]
        kinds = dict(getattr(self._inner, "_kinds", {}) or {})
        for tid, cid in st.mapped.items():
            row = st.rows.get(cid)
            if (wanted is not None and tid not in wanted) or row is None or not self._unread(row):
                continue
            last = row["last"]
            text = _shown_text(last) or "(pièce jointe)"
            out.append(IncomingMessage(thread_id=tid, sender=str(last.get("sender") or ""), text=text,
                                       received_at=str(last.get("at") or ""), id=str(last.get("id")),
                                       surface=kinds.get(tid, Surface.dm),
                                       mentions=_mentions(last.get("mentions")),
                                       from_me=False if st.me and last.get("from") != st.me else None))
        return out

    def chat_map(self) -> dict:
        """État de la correspondance avec le service de chat (comptes seulement, aucun contenu)."""
        st = self._chat
        kinds: dict[str, int] = {}
        for r in st.rows.values():
            kinds[str(r.get("kind"))] = kinds.get(str(r.get("kind")), 0) + 1
        return {"ok": st.ok, "conversations": len(st.rows), "by_kind": kinds,
                "dm_named": sum(1 for r in st.rows.values() if r.get("kind") == "dm" and r.get("name")),
                "mapped": len(st.mapped), "mapped_by_name": sum(1 for t in st.mapped if t.startswith("name:")),
                "refused_by_preview": st.refused, "self": st.self_seen,
                "writable_by_name": sum(1 for t in st.mapped if t.startswith("name:") and t in st.strong),
                # Non-lus selon le service de chat : ids et horizon seulement (aucun texte).
                "unread": [{"thread": t, "last": (st.rows[c].get("last") or {}).get("id"), "horizon": st.rows[c].get("horizon"),
                            "type_user": (st.rows[c].get("last") or {}).get("user")}
                           for t, c in st.mapped.items() if c in st.rows and self._unread(st.rows[c])][:20]}

    # --- Gestes sur le service de chat, sans ouvrir la conversation ----------------------
    # Prouvés par relecture du service. Rien n'est parti (pas d'id Teams, message différent,
    # service indisponible avant l'appel) : la page fait le geste, comme avant. Parti sans
    # preuve : « incertain », jamais refait (un double est pire qu'un doute).
    def _gesture(self, action: str, kind: str, thread_id: str, **args: Any) -> Optional[dict]:
        gesture = getattr(self._inner, "chat_gesture", None)
        if not callable(gesture):
            return None
        chat_id = getattr(self._inner, "chat_id", None)
        if not (callable(chat_id) and chat_id(thread_id)) and thread_id not in self._chat.strong:
            self._route(action, "page", "repli sur la page : conversation reliée sans preuve suffisante pour écrire")
            return None
        res = gesture(kind, thread_id, **args)
        if res.get("ok"):
            self._route(action, "api")
            return res
        if not res.get("attempted"):
            self._route(action, "page", f"repli sur la page : {res.get('error') or 'geste non tenté'}")
            return None
        self._route(action, "api", res.get("error"))
        return res

    # --- Masquer dans Teams (archivage de Trame) -----------------------------------------
    @property
    def can_hide_chat(self) -> bool:
        return callable(getattr(self._inner, "chat_gesture", None))

    def set_teams_favorite(self, thread_id: str, favorite: bool) -> bool:
        """Épingle (ou désépingle) la conversation dans Teams par le service de chat, prouvé par
        relecture ; sans identifiant Teams prouvé ou si rien n'est parti, la page le fait (menu
        de la conversation), comme avant."""
        pin = getattr(self._inner, "teams_pin_api", None)
        chat_id = getattr(self._inner, "chat_id", None)
        proven = (callable(chat_id) and chat_id(thread_id)) or thread_id in self._chat.strong
        if callable(pin) and proven:
            res = pin(thread_id, favorite)
            if res.get("ok"):
                self._route("pin", "api")
                object.__setattr__(self, "_prefs_cache", None)  # les épinglées ont changé
                try:
                    self._inner._items()  # la section Favoris de la page se relit tout de suite
                except Exception:
                    pass
                return True
            if res.get("limitReached"):
                self._route("pin", "api", res.get("error"))
                raise TeamsFavoritesFull(res.get("error"))
            if res.get("attempted"):
                self._route("pin", "api", res.get("error"))
                self._inner.last_error = f"Teams : {res.get('error') or 'épinglage non confirmé'}"
                return False
            self._route("pin", "page", f"repli sur la page : {res.get('error') or 'non tenté'}")
        else:
            self._route("pin", "page", "repli sur la page : conversation sans identifiant Teams prouvé")
        return self._inner.set_teams_favorite(thread_id, favorite)

    @property
    def can_mute_chat(self) -> bool:
        return callable(getattr(self._inner, "chat_gesture", None))

    def set_muted(self, thread_id: str, muted: bool) -> bool:
        """Coupe (ou rétablit) les notifications de la conversation dans Teams, par le service de
        chat, puis relit. Pas de repli sur la page : son menu n'est pas piloté."""
        res = self._gesture("mute", "mute", thread_id, muted=bool(muted))
        if res is None:
            raise RuntimeError("conversation sans identifiant Teams prouvé")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "non confirmé par Teams")
        row = self._row_of(thread_id)
        if row:
            row["muted"] = bool(muted)
        return True

    def _row_of(self, thread_id: str) -> dict:
        """Ligne du service de chat d'une conversation de Trame (reliée, ou id dans son thread_id)."""
        st = self._chat
        # Ajoutée depuis le service (« extra ») : reliée avant même la correspondance suivante.
        cid = (st.mapped.get(thread_id) or st.extra.get(thread_id)
               or (thread_id[len("title-"):] if thread_id.startswith("title-") else thread_id))
        return st.rows.get(cid) or {}

    def hide_chat(self, thread_id: str, hide: bool) -> bool:
        """Masque (ou réaffiche) la conversation dans la liste de Teams, par le service de chat,
        puis relit. Pas de repli sur la page : son menu « Masquer » n'est pas piloté."""
        res = self._gesture("hide", "hide", thread_id, hidden=bool(hide))
        if res is None:
            raise RuntimeError("conversation sans identifiant Teams prouvé")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "non confirmé par Teams")
        return True

    def can_direct_gesture(self, thread_id: str) -> bool:
        st = self._chat
        if not st.ok:
            return False
        cid = st.mapped.get(thread_id)
        if not cid:
            chat_id = getattr(self._inner, "chat_id", None)
            cid = chat_id(thread_id) if callable(chat_id) else None
        return bool(cid and (cid == st.mapped.get(thread_id) or thread_id in st.strong))

    # La liste du service n'est relue que toutes les REALTIME_LIST_EVERY secondes, et une lecture
    # partie juste avant le geste revient avec l'ancien horizon : pendant ce délai, ce que Trame
    # vient de lire ne repasse pas en non-lu. Un message plus récent, lui, est bien non lu.
    READ_SETTLE = 60.0

    def mark_read(self, thread_id: str) -> bool:
        # Relevé avant le geste : un message arrivé pendant qu'il part n'est pas compté comme lu.
        row = self._row_of(thread_id)
        cid, last = str(row.get("id") or ""), str((row.get("last") or {}).get("id") or "")
        res = self._gesture("mark_read", "markread", thread_id)
        if res is None:
            ok = self._inner.mark_read(thread_id)
        else:
            ok = bool(res.get("ok"))
            if not ok:
                self._inner.last_error = res.get("error") or "marquer comme lu non confirmé"
        if ok:
            self._page_items_at = 0.0  # la liste de la page se relit au prochain coup d'œil
            if cid and last.isdigit():
                self._chat.read_to[cid] = (int(last), time.monotonic() + self.READ_SETTLE)
        return ok

    def react_focused(self, thread_id: str, target: MessageRef, reaction: str, restore: bool = True,
                      remove: bool = False) -> Focus:
        res = self._gesture("react", "react", thread_id, message=self._inner._ref(target), reaction=reaction,
                            remove=remove)
        if res is None:
            return self._inner.react_focused(thread_id, target, reaction, restore=restore, remove=remove)
        if res.get("uncertain"):
            raise ReactUncertain(res.get("error") or "réaction non confirmée")
        return Focus(ok=bool(res.get("ok")), reason=None if res.get("ok") else res.get("error"))

    # 🤖 dans le catalogue de réactions de Teams (ui/src/data/emoji.json).
    ROBOT_REACTION = "smilerobot"

    def react_to_last(self, thread_id: str, text: str = "") -> None:
        """Le 🤖 d'un envoi automatique, posé par le service de chat sur MON message qui vient de
        partir (retrouvé par son texte), prouvé par relecture : aucun clic dans la page. Le
        sélecteur d'emoji de la page cliquait le premier emoji visible (😆) au lieu du robot."""
        res = self._gesture("react", "reactmine", thread_id, text=text, reaction=self.ROBOT_REACTION)
        if res is None:
            self._inner.react_to_last(thread_id, text)
            return
        if res.get("uncertain"):
            raise ReactUncertain(res.get("error") or "réaction 🤖 non confirmée")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "réaction 🤖 refusée")

    def delete_focused(self, thread_id: str, target: MessageRef, restore: bool = True) -> Focus:
        res = self._gesture("delete", "delete", thread_id, message=self._inner._ref(target))
        if res is None:
            return self._inner.delete_focused(thread_id, target, restore=restore)
        if res.get("uncertain"):
            raise DeleteUncertain(res.get("error") or "suppression non confirmée")
        return Focus(ok=bool(res.get("ok")), reason=None if res.get("ok") else res.get("error"))

    def edit_focused(self, thread_id: str, target: MessageRef, text: str, restore: bool = True) -> Focus:
        res = self._gesture("edit", "edit", thread_id, message=self._inner._ref(target), text=text)
        if res is None:
            return self._inner.edit_focused(thread_id, target, text, restore=restore)
        if res.get("uncertain"):
            raise EditUncertain(res.get("error") or "modification non confirmée")
        return Focus(ok=bool(res.get("ok")), reason=None if res.get("ok") else res.get("error"))

    def type_focused(self, thread_id: str, text: str, send: bool, restore: bool,
                     reply_to: Optional[MessageRef] = None, mentions: Any = (), files: Any = ()) -> Focus:
        """Un envoi de texte, en réponse citée ou non, avec ou sans mentions, part par le service
        de chat ; une saisie sans envoi passe par la page. Une réponse à
        un message sans id Teams, ou une mention que le service ne sait pas relier à une
        personne de la conversation, passent aussi par la page. Un envoi avec pièce jointe part
        par les services quand c'est permis (§ 21, `_send_attachments`), sinon par la page."""
        replyable = reply_to is None or bool(reply_to.id)
        if send and replyable and not files and text.strip():
            extra: dict[str, Any] = {}
            if reply_to is not None:
                extra["reply"] = self._inner._ref(reply_to)
            if mentions:
                extra["mentions"] = [str(m) for m in mentions]
            res = self._gesture("send", "send", thread_id, text=text, **extra)
            if res is not None:
                if res.get("uncertain"):
                    raise SendUncertain(res.get("error") or "envoi non confirmé")
                return Focus(ok=bool(res.get("ok")), reason=None if res.get("ok") else res.get("error"),
                             message_id=res.get("id") if res.get("ok") else None)
        if send and replyable and files:
            # Pièces jointes : par les services d'abord (§ 21) ; la page quand aucun message n'est parti.
            sent = self._send_attachments(thread_id, text, files, reply_to, mentions)
            if sent is not None:
                return sent
        kwargs: dict[str, Any] = {}
        if reply_to is not None:
            kwargs["reply_to"] = reply_to
        if mentions:
            kwargs["mentions"] = mentions
        if files:
            kwargs["files"] = files
        return self._inner.type_focused(thread_id, text, send, restore, **kwargs)

    # --- Message avec pièces jointes par les services (docs/teams-web-api.md, § 21) ---------
    # Images dans le stockage de Teams, fichiers sur OneDrive, message par le service de chat,
    # prouvé par relecture ; le tout DANS la page. Même contrat que les gestes : prouvé, ou
    # « aucun message n'est parti » (la page envoie, comme avant), ou « incertain » (jamais refait).
    def attach_settings(self) -> dict:
        """Interrupteurs en vigueur : {"images": bool, "files": bool}. Les deux sont
        activés par défaut ; `teams_web.files_api` faux coupe les fichiers (OneDrive),
        `attachments_api` faux coupe toute la voie."""
        flags: Any = None
        hook = self.attach_flags
        if hook is not None:
            try:
                flags = hook()
            except Exception:
                flags = None
        flags = flags if isinstance(flags, dict) else {}
        on = flags.get("attachments_api") is not False
        return {"images": on, "files": on and flags.get("files_api") is not False}

    def _send_attachments(self, thread_id: str, text: str, files: Any, reply_to: Optional[MessageRef],
                          mentions: Any) -> Optional[Focus]:
        """Focus quand le message est parti et prouvé ; None quand aucun message n'est parti (la
        page prend le relais) ; SendUncertain quand il est peut-être parti."""
        attach = getattr(self._inner, "chat_attach", None)
        if not callable(attach):
            return None
        files = list(files)
        flags = self.attach_settings()
        if not flags["images"]:
            self._route("attach", "page", "pièces jointes par l'API désactivées (teams_web.attachments_api)")
            return None
        if not flags["files"] and not all(isinstance(f, Attachment) and inline_image(f) for f in files):
            # Décidé ici pour ne pas envoyer le contenu à la page deux fois ; elle revérifie de toute façon.
            self._route("attach", "page", "fichier joint : envoi par l'API désactivé (teams_web.files_api), la page l'envoie")
            return None
        chat_id = getattr(self._inner, "chat_id", None)
        if not (callable(chat_id) and chat_id(thread_id)) and thread_id not in self._chat.strong:
            self._route("attach", "page", "repli sur la page : conversation reliée sans preuve suffisante pour écrire")
            return None
        res = attach(thread_id, text, files, reply=self._inner._ref(reply_to) if reply_to is not None else None,
                     mentions=[str(m) for m in mentions or ()], allow_files=flags["files"])
        if res.get("ok") is True:
            self._route("attach", "api")
            return Focus(ok=True, message_id=res.get("id"))
        if res.get("attempted") is False:
            left = " ; un fichier téléversé n'a pas pu être supprimé de OneDrive" if res.get("orphans") else ""
            self._route("attach", "page", f"repli sur la page : {res.get('error') or 'envoi non tenté'}{left}")
            return None
        self._route("attach", "api", res.get("error"))
        raise SendUncertain(res.get("error") or "envoi non confirmé")

    def attach_status(self) -> dict:
        """Pièces jointes par les services : interrupteurs en vigueur et ce que dit la page
        (comptes, dernier essai). Même diagnostic de la page que `health`."""
        self.health()
        return {**self.attach_settings(), "page": getattr(self, "_health_attach", None)}

    # --- Recherche de messages : les fils récents sur le service --------------------------
    # Première étape de « Chercher aussi dans Teams » : les derniers messages des conversations
    # récentes, sur le service de chat, sans rien ouvrir dans la page. La recherche de Teams
    # (tout l'historique, par la page) reste une seconde étape, à la demande : search_messages.
    @property
    def can_search_recent(self) -> bool:
        return callable(getattr(self._inner, "search_messages_api", None))

    def search_recent(self, query: str, limit: int = 25) -> list[dict]:
        """Résultats du service, chacun avec le thread_id de Trame de sa conversation quand il
        est connu (même id que la page : « title-19:… », « name:… »). Lève si le service refuse."""
        try:
            found = self._inner.search_messages_api(query, limit)
        except Exception as e:
            self._route("search_messages", "page", f"service indisponible : {e}")
            raise
        self._route("search_messages", "api")
        st = self._chat
        by_cid = {c: t for t, c in st.mapped.items()}
        for r in found:
            cid = r.pop("teams_id", None)
            tid = by_cid.get(cid) if cid else None
            if tid is None and cid:
                row = st.rows.get(cid) or {}
                if cid == "48:notes":
                    tid = next((t for t, c in st.mapped.items() if c == "48:notes"), None)
                elif row.get("kind") == "dm" or cid.endswith("@unq.gbl.spaces"):
                    tid = f"name:{r['conversation']}" if r.get("conversation") else None
                else:
                    tid = f"title-{cid}"
            r["thread_id"] = tid
        return found

    # --- Recherche de messages : tout l'historique, par Substrate ---------------------------
    # Seconde étape de « Chercher aussi dans Teams » (« Chercher dans tout l'historique de
    # Teams ») : la recherche de Teams elle-même, appelée dans la page sur substrate.office.com,
    # sans rien y afficher (donc aussi pendant un appel ou un partage d'écran). Toute panne :
    # l'appelant lance la recherche de la page (search_messages), comme avant.
    @property
    def can_search_history(self) -> bool:
        return callable(getattr(self._inner, "search_messages_substrate", None))

    # Substrate a rendu au moins un résultat depuis le démarrage du moteur. Tant que ce n'est pas
    # le cas, une réponse vide ne prouve rien (voie non vérifiée) : l'appelant la fait confirmer
    # par la page.
    _history_proven = False

    @property
    def search_history_proven(self) -> bool:
        return bool(self._history_proven)

    def search_history(self, query: str, limit: int = 25) -> list[dict]:
        """Résultats de Substrate, chacun avec le thread_id de Trame de sa conversation (même
        règle que la liste : conversation reliée, « name:… », « title-19:… », id du canal) et son
        nom quand le service de chat le connaît. Lève si Substrate ne répond pas comme prévu."""
        try:
            found = self._inner.search_messages_substrate(query, limit)
        except Exception as e:
            self._route("search_history", "page", f"repli sur la page : {e}")
            raise
        if found:
            object.__setattr__(self, "_history_proven", True)
        self._route("search_history", "api", None if self._history_proven
                    else "aucun résultat, et Substrate n'a encore rien rendu depuis le démarrage : la page confirme")
        st = self._chat
        for r in found:
            cid = r.pop("teams_id", None) or ""
            row = st.rows.get(cid) or {}
            name = " ".join(str(row.get("name") or st.group_names.get(cid) or "").split())
            if not name and cid.endswith("@unq.gbl.spaces") and not r.get("mine"):
                name = r.get("sender") or ""  # tête-à-tête : l'autre personne est l'auteur
            r["thread_id"] = self._tid_of(cid, name)
            if not name and cid.endswith("@thread.tacv2"):
                name = "Canal Teams"
            elif not name and not cid.endswith("@unq.gbl.spaces") and cid != "48:notes":
                name = "Conversation de groupe"
            r["conversation"] = name
        return found

    # --- Flux d'activité et appels de Teams (48:notifications, 48:calllogs) ----------------
    @property
    def can_read_activity(self) -> bool:
        return callable(getattr(self._inner, "activity_api", None))

    def _tid_of(self, cid: Optional[str], name: str = "") -> Optional[str]:
        """thread_id de Trame d'une conversation Teams (même règle que la liste), ou None."""
        if not cid:
            return None
        st = self._chat
        tid = next((t for t, c in st.mapped.items() if c == cid), None)
        if tid is not None or cid == "48:notes":
            return tid
        row = st.rows.get(cid) or {}
        if row.get("kind") == "dm" or cid.endswith("@unq.gbl.spaces"):
            nm = name or str(row.get("name") or "")
            return f"name:{nm}" if nm else None
        if row.get("kind") == "channel":
            return cid  # comme dans « Anciennes conversations »
        # Un groupe sans sujet, nommé par ses membres : sous l'id de sa conversation, comme dans
        # « Anciennes conversations ».
        if row and not str(row.get("topic") or "").strip() and cid in st.group_names:
            return cid
        return f"title-{cid}"

    def thread_of_chat(self, chat_id: str) -> Optional[str]:
        """thread_id de Trame d'une conversation Teams (origine d'un message transféré), ou None."""
        return self._tid_of(chat_id)

    # Les épinglées de Teams, lues ici, font foi pour les favoris de Trame (choix de l'utilisateur).
    teams_pins_authoritative = True

    # Préférences Teams (épinglées, réactions récentes) : relues au plus toutes les PREFS_TTL s.
    PREFS_TTL = 300.0

    @property
    def can_read_preferences(self) -> bool:
        return callable(getattr(self._inner, "teams_prefs_api", None))

    def _reachable(self) -> set[str]:
        """thread_id que Trame sait ouvrir : ceux de la liste et des « Anciennes conversations »."""
        reachable = set(self._chat.mapped)
        # Ce que la page de Teams montre dans sa liste (même sans lien prouvé avec le service).
        drawn = getattr(self._inner, "_names", None)
        if isinstance(drawn, dict):
            reachable |= set(drawn)
        try:
            # Toute la liste, pas sa première page : older_conversations rend au plus OLDER_PAGE
            # entrées, mais retient toutes celles qu'il propose (vu en direct : 7 épinglées sur
            # 11 au-delà de la 100e passaient pour inatteignables).
            self.older_conversations("", 0, 1)
            reachable |= set(self._chat.older)
        except Exception:
            pass
        return reachable

    def teams_preferences(self, fresh: bool = False) -> dict:
        """Conversations épinglées dans Teams (thread_id de Trame, dans l'ordre de Teams, celles
        que Trame peut ouvrir) et réactions récentes de l'utilisateur. Lève si le service refuse."""
        cached = getattr(self, "_prefs_cache", None)
        now = time.monotonic()
        if cached and not fresh and now - cached[0] < self.PREFS_TTL:
            return cached[1]
        try:
            raw = self._inner.teams_prefs_api()
        except Exception as e:
            self._route("preferences", "page", f"service indisponible : {e}")
            raise
        self._route("preferences", "api")
        rows = self._chat.rows
        reachable = self._reachable()
        pinned = []
        # Épinglées que Trame ne sait pas ouvrir, comptées par sorte (jamais leur id) : un canal
        # n'est pas dans la liste des conversations ; une conversation absente de la liste du
        # service (« inconnue ») non plus.
        unlinked: dict[str, int] = {}
        for cid in raw["pinned"]:
            row = rows.get(cid) or {}
            tid = self._tid_of(cid, str(row.get("name") or ""))
            if tid in reachable and tid not in pinned:
                pinned.append(tid)
            elif tid not in pinned:
                kind = ("canal" if cid.endswith(("@thread.tacv2", "@thread.skype")) else
                        "inconnue" if not row else "vide" if row.get("empty") else str(row.get("kind") or "autre"))
                if row and kind in ("group", "meeting") and not str(row.get("topic") or "").strip():
                    kind += " sans sujet" + (" (nommé)" if cid in self._chat.group_names else "")
                unlinked[kind] = unlinked.get(kind, 0) + 1
        out = {"pinned": pinned, "pinned_total": len(raw["pinned"]), "pinned_unlinked": unlinked,
               "recent_reactions": raw["recent_reactions"]}
        object.__setattr__(self, "_prefs_cache", (now, out))
        return out

    def _channel_name(self, row: dict) -> str:
        """« Équipe › Canal » : le canal par son sujet (« Général » sans sujet, comme Teams),
        l'équipe par le nom porté sur son fil (spaceThreadTopic) quand la liste le connaît."""
        channel = str(row.get("topic") or "").strip() or "Général"
        space = str(row.get("space") or "")
        team_row = self._chat.rows.get(space) or {} if space else {}
        team = str(row.get("team") or team_row.get("team") or "").strip()
        return f"{team} › {channel}" if team and team != channel else channel

    def _conversation_name(self, cid: Optional[str], tid: Optional[str]) -> str:
        """Nom d'une conversation tel que Trame le connaît : sujet du groupe, nom de l'autre
        personne, nom donné par les membres (groupe sans sujet), ou celui de la page."""
        st = self._chat
        row = st.rows.get(cid or "") or {}
        if row.get("kind") == "channel":
            return self._channel_name(row)
        name = str((row.get("name") if row.get("kind") == "dm" else row.get("topic")) or "").strip()
        if not name and cid:
            name = st.group_names.get(cid, "")
        if not name and tid:
            drawn = getattr(self._inner, "_names", None)
            name = str((drawn or {}).get(tid) or (tid[len("name:"):] if tid.startswith("name:") else "")).strip()
        return name

    @property
    def can_read_saved(self) -> bool:
        return callable(getattr(self._inner, "starred_api", None))

    def saved_messages(self, limit: int = 50) -> dict:
        """Messages enregistrés dans Teams, chacun avec le thread_id de Trame de sa conversation
        quand Trame sait l'ouvrir (liste ou anciennes conversations). Lève si le service refuse."""
        try:
            out = self._inner.starred_api(limit)
        except Exception as e:
            self._route("saved", "page", f"service indisponible : {e}")
            raise
        self._route("saved", "api")
        rows = self._chat.rows
        reachable = self._reachable()
        for m in out["saved"]:
            cid = m.pop("teams_id", None)
            row = rows.get(cid or "") or {}
            tid = self._tid_of(cid, str(row.get("name") or "")) if cid else None
            m["thread_id"] = tid if tid in reachable else None
            m["conversation"] = self._conversation_name(cid, tid)
        return out

    # --- Actions sur un message par les services de Teams (§ 22) ----------------------------
    # Enregistrer, épingler, transférer, traduire, programmer un envoi : API seule, aucun geste
    # de page (donc aucun repli). Écritures : une cible que le moteur connaît et sait relier avec
    # certitude, un essai, preuve par relecture ; « incertain » n'est jamais rejoué.
    # Un service qui répond 404 / 403 est tenu pour indisponible pendant MSG_UNAVAILABLE_TTL.
    MSG_UNAVAILABLE_TTL = 600.0
    MSG_SCHEDULE_TTL = 600.0

    @property
    def supports_message_actions(self) -> bool:
        return callable(getattr(self._inner, "message_action", None))

    def _msg_chat(self, thread_id: str) -> Optional[str]:
        """Id Teams de la conversation, seulement si le lien est assez sûr pour écrire."""
        chat_id = getattr(self._inner, "chat_id", None)
        direct = chat_id(thread_id) if callable(chat_id) else None
        if direct:
            return direct
        if thread_id in self._chat.strong:
            aliases = getattr(self._inner, "chat_aliases", None)
            return (aliases.get(thread_id) if isinstance(aliases, dict) else None) or self._chat.mapped.get(thread_id)
        return None

    def _msg_off(self, action: str) -> bool:
        seen = getattr(self, "_msg_unavailable", None) or {}
        return time.monotonic() - seen.get(action, -1e9) < self.MSG_UNAVAILABLE_TTL

    def _msg_note(self, action: str, res: dict) -> dict:
        """Retient la voie suivie et, sur un 404 / 403 du service, son indisponibilité."""
        if res.get("unavailable"):
            seen = dict(getattr(self, "_msg_unavailable", None) or {})
            seen[action] = time.monotonic()
            object.__setattr__(self, "_msg_unavailable", seen)
            if action == "schedule":
                object.__setattr__(self, "_msg_schedule", (time.monotonic(), False))
        self._route(action, "api", None if res.get("ok") else res.get("error"))
        return res

    def _msg_write(self, action: str, kind: str, thread_id: str, what: str, **args: Any) -> dict:
        """Une écriture : {ok} prouvé, sinon lève. Incertain : MessageActionUncertain (jamais
        rejoué) ; indisponible sur ce compte : MessageActionUnavailable ; refus : RuntimeError."""
        if not self.supports_message_actions:
            raise MessageActionUnavailable("ce pilote Teams ne sait pas le faire")
        if not self._msg_chat(thread_id):
            self._route(action, "api", "conversation reliée sans preuve suffisante pour écrire")
            raise RuntimeError("conversation sans identifiant Teams prouvé")
        res = self._msg_note(action, self._inner.message_action(kind, thread_id, **args))
        if res.get("ok"):
            return res
        if res.get("uncertain"):
            raise MessageActionUncertain(res.get("error") or f"{what} non confirmé")
        if res.get("unavailable"):
            raise MessageActionUnavailable(res.get("error") or f"{what} indisponible sur ce compte Teams")
        raise RuntimeError(res.get("error") or f"{what} refusé par Teams")

    def _schedule_available(self, fresh: bool = False) -> bool:
        """L'envoi programmé répond-il sur ce compte ? Une lecture de la liste, gardée
        MSG_SCHEDULE_TTL ; 404 / 403, jeton absent ou page pas prête : non (la fonction se cache)."""
        cached = getattr(self, "_msg_schedule", None)
        now = time.monotonic()
        if cached and not fresh and now - cached[0] < self.MSG_SCHEDULE_TTL:
            return cached[1]
        if not self.supports_message_actions:
            return False
        try:
            res = self._inner.message_action("scheduled", None)
        except Exception as e:
            res = {"ok": False, "error": str(e)}
        ok = bool(res.get("ok"))
        # Page pas prête : on ne retient rien, la question sera reposée.
        if ok or res.get("unavailable") or res.get("status") or res.get("reason") in ("token", "region"):
            object.__setattr__(self, "_msg_schedule", (now, ok))
        self._route("schedule", "api", None if ok else res.get("error"))
        return ok

    def message_actions(self, thread_id: str) -> dict:
        """Ce qui est offert sur les messages de cette conversation : rien n'est annoncé qui ne
        puisse aboutir (conversation non reliée, canal, service vu indisponible)."""
        chat = self._msg_chat(thread_id) if self.supports_message_actions else None
        row = self._chat.rows.get(chat or "") or {}
        channel = bool(chat) and (chat.endswith(("@thread.tacv2",)) or row.get("kind") == "channel")
        plain = bool(chat) and chat != "48:notes" and not channel
        return {"save": bool(chat), "forward": bool(chat),
                "pin": plain and not self._msg_off("pin_message"),
                "translate": plain and not self._msg_off("translate"),
                "schedule": plain and not self._msg_off("schedule") and self._schedule_available()}

    def save_message(self, thread_id: str, target: MessageRef, saved: bool) -> bool:
        self._msg_write("save_message", "save", thread_id, "enregistrement", message=self._inner._ref(target),
                        saved=bool(saved))
        return True

    def pin_message(self, thread_id: str, target: MessageRef, pinned: bool) -> bool:
        self._msg_write("pin_message", "pin", thread_id, "épinglage", message=self._inner._ref(target),
                        pinned=bool(pinned))
        return True

    def forward_messages(self, thread_id: str, targets: list[MessageRef], to_thread_id: str, comment: str = "") -> Optional[str]:
        """Transfère 1 à 5 messages vers une conversation que le moteur sait relier ; rend l'id
        du message créé. La destination est un thread_id de Trame, jamais un id libre."""
        if not 1 <= len(targets) <= MSG_FORWARD_MAX:
            raise ValueError(f"transfert : de 1 à {MSG_FORWARD_MAX} messages")
        if len(comment or "") > MSG_COMMENT_MAX:
            raise ValueError("mot d'accompagnement trop long")
        dest = self._msg_chat(to_thread_id)
        if not dest:
            self._route("forward", "api", "destination reliée sans preuve suffisante pour écrire")
            raise RuntimeError("conversation de destination sans identifiant Teams prouvé")
        res = self._msg_write("forward", "forward", thread_id, "transfert", to=dest, comment=str(comment or ""),
                              messages=[self._inner._ref(t) for t in targets])
        return res.get("id")

    def translate_message(self, thread_id: str, target: MessageRef, language: str = "fr") -> dict:
        """Traduction d'un message par Teams (lecture seule) : {text, language, same}."""
        if not self.supports_message_actions or not self._msg_chat(thread_id):
            raise MessageActionUnavailable("conversation sans identifiant Teams prouvé")
        lang = str(language or "fr").strip().lower()
        if not MSG_LANG.fullmatch(lang):
            raise ValueError("langue inconnue")
        res = self._msg_note("translate", self._inner.message_action("translate", thread_id, language=lang,
                                                                     message=self._inner._ref(target)))
        if not res.get("ok"):
            if res.get("unavailable"):
                raise MessageActionUnavailable(res.get("error") or "traduction indisponible sur ce compte Teams")
            raise RuntimeError(res.get("error") or "traduction refusée par Teams")
        return {"text": res.get("text") or "", "language": res.get("language") or lang, "same": bool(res.get("same"))}

    def translation_languages(self, locale: str = "fr-FR") -> list[dict]:
        if not self.supports_message_actions:
            raise MessageActionUnavailable("ce pilote Teams ne sait pas le faire")
        res = self._msg_note("translate", self._inner.message_action("languages", None, locale=str(locale or "fr-FR")))
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "langues refusées par Teams")
        return res.get("languages") or []

    def schedule_message(self, thread_id: str, text: str, at_ms: int, now: Optional[float] = None) -> dict:
        """Programme l'envoi d'un texte : {id, at}. Heure en ms depuis l'époque, revérifiée ici."""
        body = (text or "").strip()
        lead = at_ms / 1000 - (time.time() if now is None else now)
        if not body or len(body) > MSG_TEXT_MAX:
            raise ValueError("message vide ou trop long")
        if lead < MSG_SCHEDULE_MIN_S:
            raise ValueError("heure d'envoi trop proche : au moins 2 minutes devant")
        if lead > MSG_SCHEDULE_MAX_S:
            raise ValueError("heure d'envoi trop lointaine : 7 jours au plus")
        res = self._msg_write("schedule", "schedule", thread_id, "envoi programmé", text=body, at=int(at_ms))
        object.__setattr__(self, "_msg_schedule", (time.monotonic(), True))
        return {"id": res.get("id"), "at": res.get("at") or int(at_ms)}

    def scheduled_messages(self, thread_id: str) -> list[dict]:
        """Messages programmés de cette conversation (lecture seule), le plus proche d'abord."""
        chat = self._msg_chat(thread_id) if self.supports_message_actions else None
        if not chat:
            return []
        res = self._msg_note("schedule", self._inner.message_action("scheduled", thread_id))
        if not res.get("ok"):
            if res.get("unavailable"):
                raise MessageActionUnavailable(res.get("error") or "envoi programmé indisponible sur ce compte Teams")
            raise RuntimeError(res.get("error") or "messages programmés refusés par Teams")
        return [{"id": d["id"], "at": d["at"], "text": d["text"], "state": d["state"]}
                for d in res.get("scheduled") or [] if d.get("thread") == chat]

    def cancel_scheduled(self, thread_id: str, draft_id: str) -> bool:
        if not MSG_DRAFT_ID.fullmatch(str(draft_id or "")):
            raise ValueError("message programmé inconnu")
        self._msg_write("schedule", "unschedule", thread_id, "annulation", id=str(draft_id))
        return True

    # --- Membres d'un groupe (panneau « Personnes ») ---------------------------------------
    # Photos des membres gardées une heure (une conversation rouverte ne les redemande pas).
    MEMBER_PHOTO_TTL = 3600.0

    @property
    def can_read_members(self) -> bool:
        return callable(getattr(self._inner, "chat_roster_api", None))

    def conversation_members(self, thread_id: str, fresh: bool = False) -> dict:
        """Membres d'une conversation de groupe, avec leur présence et leur photo quand le
        service les donne : « moi » d'abord, puis par nom. Lève si le service refuse."""
        try:
            raw = self._inner.chat_roster_api(thread_id, fresh)
        except Exception as e:
            self._route("members", "page", f"service indisponible : {e}")
            raise
        self._route("members", "api")
        mris = [m["mri"] for m in raw]
        res = self._people("presence", "of", mris=mris[:100]) if mris else None
        people = (res or {}).get("people") or {}
        cache = self.__dict__.setdefault("_member_photos", {})  # mri -> (at, photo|None)
        now = time.time()
        want = [m for m in mris[:60] if not (m in cache and now - cache[m][0] < self.MEMBER_PHOTO_TTL)]
        got = self._photos(want, 64) if want else {}
        if got is not None:
            for m in want:
                cache[m] = (now, got.get(m))
        members = []
        for m in raw:
            p = people.get(m["mri"]) if isinstance(people.get(m["mri"]), dict) else {}
            members.append({"name": m["name"] or "Personne inconnue", "me": m["me"], "admin": m["admin"],
                            "presence": presencemod.from_service(p.get("availability"), p.get("activity"), bool(p.get("ooo"))),
                            "photo": (cache.get(m["mri"]) or (0, None))[1],
                            # Absence du bureau (calendrier) et note de statut : le bandeau « absent » de Teams.
                            "ooo": bool(p.get("ooo")), "note": _live_note(p.get("note"))})
        members.sort(key=lambda x: (not x["me"], x["name"] == "Personne inconnue", _norm(x["name"])))
        return {"members": members, "total": len(members)}

    # --- Appels : les personnes qu'un appel ferait sonner ------------------------------------
    @property
    def can_call(self) -> bool:
        return callable(getattr(self._inner, "call_people", None))

    def call_people(self, thread_id: Optional[str] = None, mri: Optional[str] = None, name: Optional[str] = None) -> list[dict]:
        """Sans moi, [{mri, name, upn}] : l'autre d'un tête-à-tête, les membres d'un groupe, la
        personne de ce mri, ou la seule personne que Teams trouve sous ce nom (« Nouvel appel »).
        Une conversation repérée par son nom (« name:… ») passe par son id."""
        if name:
            res = self._people("search_people", "search", query=name, limit=8)
            if res is None or not res.get("ok"):
                raise RuntimeError((res or {}).get("error") or "recherche de personnes indisponible")
            want = _norm(name)
            hits = [p for p in res.get("people") or [] if _norm(str(p.get("name") or "")) == want]
            if not hits:
                raise RuntimeError(f"« {name} » introuvable dans Teams")
            if len({str(p.get("mri") or "") for p in hits}) > 1:
                raise RuntimeError(f"plusieurs « {name} » dans Teams : appelle depuis sa conversation")
            mri = str(hits[0].get("mri") or "")
            people = self._inner.call_people(mri=mri)
            email = str(hits[0].get("email") or "")
            return [{**p, "upn": p.get("upn") or email} for p in people]
        tid = thread_id
        if tid and not mri:
            tid = self._chat.mapped.get(tid) or tid
        return self._inner.call_people(thread_id=tid, mri=mri)

    # --- Mosaïque des groupes : quelques membres et leur photo -------------------------------
    FACES = 4

    @property
    def can_read_group_faces(self) -> bool:
        return self.can_read_members

    def group_faces(self, thread_id: str) -> list[dict]:
        """Jusqu'à FACES membres d'un groupe (hors toi), pour l'avatar en mosaïque de la liste,
        comme Teams : ceux qui ont une photo d'abord, puis par nom. [{name, photo|None}].
        Lève si le service refuse. Les photos partagent le cache du panneau « Personnes »."""
        raw = self._inner.chat_roster_api(thread_id, False)
        others = [m for m in raw if not m["me"] and m["name"]]
        cache = self.__dict__.setdefault("_member_photos", {})  # mri -> (at, photo|None)
        now = time.time()
        # Assez de candidats pour trouver des visages, sans lire les photos d'un grand groupe.
        pool = others[: self.FACES * 3]
        want = [m["mri"] for m in pool if not (m["mri"] in cache and now - cache[m["mri"]][0] < self.MEMBER_PHOTO_TTL)]
        got = self._photos(want, 48) if want else {}
        if got is not None:
            for m in want:
                cache[m] = (now, got.get(m))
        faces = [{"name": m["name"], "photo": (cache.get(m["mri"]) or (0, None))[1]} for m in pool]
        faces.sort(key=lambda f: (f["photo"] is None, _norm(f["name"])))
        return faces[: self.FACES]

    def teams_activity(self, limit: int = 50, calls: bool = True) -> dict:
        """Mentions, réponses et réactions du flux « Activité » de Teams, et derniers appels,
        chacun avec le thread_id de Trame de sa conversation quand il se déduit. Lève si le
        service refuse."""
        try:
            out = self._inner.activity_api(limit, calls)
        except Exception as e:
            self._route("activity", "page", f"service indisponible : {e}")
            raise
        self._route("activity", "api")
        return self._link_activity(out)

    @property
    def can_read_call_history(self) -> bool:
        return callable(getattr(self._inner, "call_history_api", None))

    def call_history(self, limit: int, cursor: Optional[str]) -> dict:
        return self._link_activity(self._inner.call_history_api(limit, cursor))

    def _link_activity(self, out: dict) -> dict:
        rows = self._chat.rows

        def name_of(cid: Optional[str]) -> str:
            return self._conversation_name(cid, None)

        # Seules les conversations qu'un clic peut ouvrir gardent leur thread_id : celles de la
        # liste et celles des « Anciennes conversations ». Un canal ou un fil que la liste de
        # Teams ne connaît pas n'a rien à ouvrir (vu en direct : 11 sur 89).
        reachable = self._reachable()

        def tid_of(cid: Optional[str], name: str = "") -> Optional[str]:
            tid = self._tid_of(cid, name)
            return tid if tid in reachable else None

        for a in out.get("activity", []):
            cid = a.pop("teams_id", None)
            if not a.get("conversation"):
                a["conversation"] = name_of(cid)
            a["thread_id"] = tid_of(cid)
        for c in out["calls"]:
            cid = c.pop("teams_id", None)
            if not c.get("with") and (rows.get(cid or "") or {}).get("kind") == "dm":
                c["with"] = name_of(cid)
            c["thread_id"] = tid_of(cid, c.get("with") or "")
        return out

    # --- Lecture enrichie par le service de chat (docs/teams-web-api.md, § 23) ---------------
    @property
    def can_mark_activity_read(self) -> bool:
        return callable(getattr(self._inner, "activity_read_api", None))

    def _feed_read(self, item_id: Optional[str], everything: bool) -> dict:
        res = self._inner.activity_read_api(item_id, everything)
        if res.get("ok"):
            self._route("activity_read", "api")
        elif not res.get("attempted"):
            self._route("activity_read", "page", f"rien n'est parti : {res.get('error') or 'geste non tenté'}")
        else:
            self._route("activity_read", "api", res.get("error"))
        return res

    def mark_activity_read(self, item_id: str) -> dict:
        """Une notification du flux d'activité marquée lue dans Teams (le compte de
        l'utilisateur seulement). {ok} prouvé ; {attempted: False} ; {uncertain: True}. Pas de
        repli sur la page : le volet Activité de Teams n'est pas piloté."""
        return self._feed_read(item_id, False)

    def mark_all_activity_read(self) -> dict:
        """Tout le flux d'activité marqué lu dans Teams (repère « tout marquer comme lu »)."""
        return self._feed_read(None, True)

    @property
    def can_read_receipts(self) -> bool:
        return callable(getattr(self._inner, "receipts_api", None))

    def read_receipts(self, thread_id: str) -> dict:
        """Qui a vu les derniers messages de l'utilisateur dans cette conversation. Lève si le
        service refuse ; {enabled: False} quand les accusés de lecture sont coupés."""
        try:
            out = self._inner.receipts_api(thread_id)
        except Exception as e:
            self._route("receipts", "page", f"service indisponible : {e}")
            raise
        self._route("receipts", "api", None if out.get("enabled") else f"accusés de lecture coupés ({out.get('reason') or 'Teams'})")
        return out

    def receipts_rev(self, thread_id: str) -> int:
        """Nombre d'indices d'accusé de lecture reçus (temps réel, § 18) pour cette conversation :
        quand il change, l'interface relit les accusés, sans interroger Teams à intervalle fixe."""
        cid = self._chat.mapped.get(thread_id)
        if not cid:
            return 0
        rt = self._realtime
        with rt.lock:
            return rt.receipts.get(cid, 0)

    @property
    def can_send_typing(self) -> bool:
        return callable(getattr(self._inner, "typing_api", None))

    def send_typing(self, thread_id: str, active: bool) -> bool:
        """« En train d'écrire » signalé à Teams pour cette conversation, sans attendre : un fil
        démon porte l'appel, sans preuve ni nouvel essai. Même exigence que pour écrire (§ 6) :
        une correspondance forte avec la conversation Teams, sinon rien ne part."""
        send = getattr(self._inner, "typing_api", None)
        chat_id = getattr(self._inner, "chat_id", None)
        if not callable(send):
            return False
        if not (callable(chat_id) and chat_id(thread_id)) and thread_id not in self._chat.strong:
            self._route("typing", "page", "rien n'est parti : conversation reliée sans preuve suffisante pour écrire")
            return False

        def run() -> None:
            try:
                ok = send(thread_id, bool(active))
            except Exception:
                ok = False
            self._route("typing", "api", None if ok else "signal non confirmé (sans conséquence)")

        threading.Thread(target=run, name="trame-typing", daemon=True).start()
        return True

    @property
    def can_jump_to_message(self) -> bool:
        return callable(getattr(self._inner, "message_window_api", None))

    def message_window(self, thread_id: str, anchor: str, direction: str = "around", size: int = 40) -> dict:
        """Fenêtre de messages autour d'un message (ou sa suite dans un sens), lue sur le service
        de chat sans ouvrir la conversation. Lève si ce n'est pas possible : l'interface garde
        alors le fil tel qu'il est."""
        try:
            out = self._inner.message_window_api(thread_id, anchor, direction, size)
        except Exception as e:
            self._route("jump", "page", f"service indisponible : {e}")
            raise
        self._route("jump", "api")
        return out

    # --- Réunions terminées : lues sur le service, sans ouvrir les conversations ------------
    MAX_MEETING_CHATS = 12
    # Groupes et tête-à-tête relus en plus pour leurs appels transcrits (« Réunion maintenant »,
    # réunion planifiée dans un groupe existant, appel transcrit) : les plus récents seulement.
    MAX_CALL_CHATS = 12

    def _meeting_chats(self, limit: Optional[int]) -> list[tuple[str, str, str]]:
        """(id Teams, thread_id de Trame, nom) des conversations où chercher des réunions : les
        conversations de réunion, puis les groupes nommés et tête-à-tête actifs depuis RECENT_DAYS
        jours. Le thread_id est celui de la page (même règle que la liste), et le nom est retenu
        pour que la transcription s'ouvre ensuite dans la page."""
        st = self._chat
        rows = sorted((r for r in list(st.rows.values()) if not r.get("hidden") and not r.get("empty")),
                      key=lambda r: -((r.get("last") or {}).get("ts") or 0))
        by_cid = {c: t for t, c in st.mapped.items()}
        dm_count: dict[str, int] = {}
        for r in rows:
            if r.get("kind") == "dm" and r.get("name"):
                k = str(r["name"]).casefold()
                dm_count[k] = dm_count.get(k, 0) + 1
        horizon = (time.time() - self.RECENT_DAYS * 86400) * 1000
        meetings: list[tuple[str, str, str]] = []
        calls: list[tuple[str, str, str]] = []
        names = getattr(self._inner, "_names", None)
        kinds = getattr(self._inner, "_kinds", None)
        for r in rows:
            cid, kind = str(r.get("id") or ""), r.get("kind")
            if not cid:
                continue
            topic = str(r.get("topic") or "").strip()
            if kind == "meeting":
                if len(meetings) >= (limit or self.MAX_MEETING_CHATS):
                    continue
                # Toujours « title-… » : l'id déjà gardé dans la liste des réunions du poste.
                tid, name, surface, into = f"title-{cid}", topic or "Réunion", Surface.group, meetings
            elif len(calls) >= self.MAX_CALL_CHATS or ((r.get("last") or {}).get("ts") or 0) < horizon:
                continue
            elif kind == "group" and topic:
                tid, name, surface, into = by_cid.get(cid) or f"title-{cid}", topic, Surface.group, calls
            elif kind == "dm" and r.get("name") and dm_count.get(str(r["name"]).casefold()) == 1:
                name = str(r["name"]).strip()
                tid, surface, into = by_cid.get(cid) or f"name:{name}", Surface.dm, calls
            else:
                continue
            # Le nom affiché par la page (jamais « Réunion » par défaut : il ouvrirait une autre conversation).
            if isinstance(names, dict) and (topic or surface == Surface.dm):
                names.setdefault(tid, name)
            if isinstance(kinds, dict):
                kinds.setdefault(tid, surface)
            into.append((cid, tid, name))
        return meetings + calls

    def list_meetings(self, limit: Optional[int] = None) -> list[dict]:
        """Les réunions terminées, lues sur le service de chat (rien n'est ouvert dans la page) :
        celles des conversations de réunion les plus récentes, et les appels transcrits des
        groupes et tête-à-tête récents. Mêmes champs et même `mid` que la lecture des cartes de
        la page, donc la transcription se relit comme avant. Service indisponible : la page,
        comme avant."""
        api = getattr(self._inner, "meetings_api", None)
        st = self._chat
        if callable(api):
            if not st.ok:
                self._refresh_chat()
            chats = self._meeting_chats(limit)
            if chats:
                try:
                    out = self._recaps_of(chats)
                except Exception as e:
                    self._route("meetings", "page", f"repli sur la page : {e}")
                else:
                    self._route("meetings", "api")
                    return out
        return self._inner.list_meetings(limit)

    def _recaps_of(self, chats: list[tuple[str, str, str]], links: Optional[dict] = None) -> list[dict]:
        """Les réunions terminées des conversations `chats` ((id Teams, thread_id, nom)), lues sur
        le service de chat ; `links` : id Teams -> lien de la réunion, gardé avec elle. Lève si le
        service refuse."""
        # Le sujet sert à retrouver l'occurrence dans l'agenda (créneau d'une occurrence
        # déplacée) ; un tête-à-tête n'en a pas.
        topics = {cid: (name if not tid.startswith("name:") else "") for cid, tid, name in chats}
        found = self._inner.meetings_api([cid for cid, _, _ in chats], topics)
        where = {cid: (tid, name) for cid, tid, name in chats}
        out = []
        for c in found:
            if c["thread"] not in where:
                continue
            tid, name = where[c["thread"]]
            for r in c["recaps"]:
                item = {"thread_id": tid, "chat": name, "mid": r["mid"], "title": name,
                        "when": r["when"], "transcript": r["transcript"]}
                join = (links and links.get(c["thread"])) or r.get("join_url")
                if join:
                    item["join_url"] = join
                out.append(item)
        return out

    # --- Agenda : le calendrier de Trame part de l'agenda, comme celui de Teams ---------------
    @property
    def can_read_calendar(self) -> bool:
        return callable(getattr(self._inner, "calendar_api", None))

    def calendar_event_body(self, event_id: str, day: str) -> dict:
        return self._inner.calendar_event_body_api(event_id, day)

    def calendar_events(self, start: str, end: str) -> list[dict]:
        """Les événements de l'agenda du jour `start` au jour `end` (inclus). Lève si Graph refuse."""
        events = self._inner.calendar_api(start, end)
        for e in events:
            cid = str(e.get("thread") or "")
            if cid.startswith("19:meeting_"):
                self._chat.calendar[cid] = str(e.get("subject") or "")
        return events

    # --- Mails Outlook : lus sur Graph dans la page, en lecture seule ---------------------------
    @property
    def can_read_mail(self) -> bool:
        return callable(getattr(self._inner, "mail_list_api", None))

    def mail_list(self, top: int = 50, folder: str = "inbox") -> list[dict]:
        """Les derniers mails d'un dossier. Lève si Graph n'est pas joignable ou refuse (`reason`)."""
        return self._inner.mail_list_api(top, folder)

    def mail_folders(self) -> dict:
        """Non lus et total de chaque dossier (vide si le pont ne sait pas les lire)."""
        folders = getattr(self._inner, "mail_folders_api", None)
        return folders() if callable(folders) else {}

    def mail_list_files(self, ids: list) -> dict:
        """Les pièces jointes (noms seulement) de quelques mails de la liste."""
        files = getattr(self._inner, "mail_list_files_api", None)
        return files(ids) if callable(files) else {}

    def mail_count(self, start: str, end: str) -> dict:
        return self._inner.mail_count_api(start, end)

    def mail_thread(self, conversation_id: str, *, rich: bool = False) -> list[dict]:
        """Les mails d'une conversation, du plus ancien au plus récent."""
        if rich:
            return self._inner.mail_thread_api(conversation_id, rich=True)
        return self._inner.mail_thread_api(conversation_id)

    def mail_search(self, query: str, top: int = 10, bodies: int = 4) -> list[dict]:
        """Les mails de toute la boîte (reçus, envoyés) trouvés pour `query`, lus sur Graph."""
        return self._inner.mail_search_api(query, top, bodies)

    def mail_thread_truncated(self) -> bool:
        """Le dernier fil lu était-il incomplet ? Vrai aussi quand le pont ne sait pas le dire."""
        cut = getattr(self._inner, "mail_thread_truncated_api", None)
        return bool(cut()) if callable(cut) else True

    def mail_ready(self) -> dict:
        """La boîte est-elle lisible maintenant (jeton Graph posé par Teams) ? Sans appel à Graph."""
        ready = getattr(self._inner, "mail_ready_api", None)
        return ready() if callable(ready) else {"ready": False, "can_send": False}

    def mail_can_send(self) -> bool:
        """Envoyer depuis Trame est possible (Mail.Send) ; sinon, brouillon seulement."""
        can = getattr(self._inner, "mail_can_send_api", None)
        return bool(can()) if callable(can) else False

    def mail_me(self) -> dict:
        """Mon nom et mon adresse côté Outlook (vides tant que la boîte n'a pas été lue)."""
        me = getattr(self._inner, "mail_me_api", None)
        return me() if callable(me) else {"name": "", "address": ""}

    def mail_gesture(self, action: str, message_id: str, conversation_id: str, text: str = "",
                     reply_all: bool = False, read: bool = True, expect: Optional[list] = None,
                     files: Optional[list] = None, reply_html: str = "", preview_id: str = "",
                     signature: str = "") -> dict:
        """Lu / non lu, archive, brouillon de réponse ou envoi (pièces jointes comprises), vérifié puis prouvé dans la page."""
        more = {}
        if files:
            more["files"] = files
        if preview_id:
            more["preview_id"] = preview_id
        if reply_html:
            more["reply_html"] = reply_html
        if signature:
            more["signature"] = signature
        return self._inner.mail_gesture_api(action, message_id, conversation_id, text, reply_all, read, expect=expect, **more)

    def mail_draft_attachment(self, action: str, message_id: str, conversation_id: str,
                              files: Optional[list] = None, attachment_id: str = "") -> dict:
        return self._inner.mail_draft_attachment_api(action, message_id, conversation_id, files=files, attachment_id=attachment_id)

    @property
    def can_open_mail_attachments(self) -> bool:
        return callable(getattr(self._inner, "mail_attachment_api", None))

    def mail_analysis_files(self, messages: list[tuple[str, str]]) -> dict[str, list[dict]]:
        return self._inner.mail_analysis_files_api(messages)

    def mail_attachment(self, message_id: str, conversation_id: str, attachment_id: str, *,
                        analysis: bool = False) -> dict:
        """Le contenu d'une pièce jointe d'un mail (base64, 10 Mo au plus), lu dans la page."""
        return self._inner.mail_attachment_api(message_id, conversation_id, attachment_id,
                                               **({"analysis": True} if analysis else {}))

    # Fil d'une réunion de canal : le canal et la publication qui l'annonce.
    CHANNEL_MEETING = re.compile(r"19:[A-Za-z0-9_.=-]{1,200}@thread\.tacv2;messageid=\d{1,20}")

    def meetings_of_chats(self, chats: list[tuple]) -> list[dict]:
        """Les réunions terminées des conversations de réunion `chats` ((id Teams, sujet de
        l'agenda[, lien de la réunion])), lues sur le service de chat même hors des
        MAX_MEETING_CHATS plus récentes : celles que l'agenda montre dans la période affichée,
        réunions de canal comprises (fil « canal;messageid=publication », thread_id « chan:… »,
        lien gardé pour lire la transcription sur Graph). Même forme que list_meetings."""
        if not callable(getattr(self._inner, "meetings_api", None)) or not chats:
            return []
        st = self._chat
        if not st.ok:
            self._refresh_chat()
        names = getattr(self._inner, "_names", None)
        kinds = getattr(self._inner, "_kinds", None)
        picked: list[tuple[str, str, str]] = []
        links: dict[str, str] = {}
        for chat in chats:
            cid, subject = chat[0], chat[1]
            join = chat[2] if len(chat) > 2 else ""
            if self.CHANNEL_MEETING.fullmatch(cid):
                picked.append((cid, f"chan:{cid}", subject or "Réunion de canal"))
                if join:
                    links[cid] = join
                continue
            if not re.fullmatch(r"19:meeting_[A-Za-z0-9_-]{1,200}@thread\.v2", cid):
                continue
            row = st.rows.get(cid) or {}
            # Le nom de la conversation (celui que la page affiche), sinon le sujet de l'agenda.
            name = str(row.get("topic") or "").strip() or subject or "Réunion"
            tid = f"title-{cid}"
            if isinstance(names, dict):
                names.setdefault(tid, name)
            if isinstance(kinds, dict):
                kinds.setdefault(tid, Surface.group)
            if join:
                links[cid] = join
            picked.append((cid, tid, name))
        return self._recaps_of(picked, links) if picked else []

    def meeting_transcript_graph(self, join_url: str, at: int = 0) -> dict:
        """Transcription d'une réunion de canal, lue sur Graph dans la page : mêmes entrées
        ({speaker, time, text}) que la lecture de la page, pour le même .vtt de Trame."""
        read = getattr(self._inner, "transcript_graph", None)
        if not callable(read):
            return {"ok": False, "reason": "error", "error": "lecture par Graph indisponible avec ce pilote"}
        res = read(join_url, at)
        if not res.get("ok"):
            return {**res, "reason": "graph_denied"} if res.get("reason") == "denied" else res
        try:
            cues = transcriptsmod.parse_vtt(res.get("vtt") or "")
        except transcriptsmod.TranscriptError as e:
            return {"ok": False, "reason": "empty", "error": f"transcription illisible : {e}"}
        entries = [{"speaker": c.speaker, "time": transcriptsmod.format_timestamp(c.start).split(".")[0], "text": c.text}
                   for c in cues]
        self._route("transcript", "api")
        return {"ok": True, "entries": entries, "complete": True}

    SHAREPOINT_ROUTE = "lue sur SharePoint (enregistrement de la réunion), sans toucher à la page"

    def meeting_transcript_sharepoint(self, thread_id: str, mid: str) -> dict:
        """Transcription de l'occurrence `mid` lue sur SharePoint / Stream dans la page, depuis
        l'enregistrement de la réunion (réunion planifiée, « Réunion maintenant », appel d'un
        groupe ou d'un tête-à-tête, réunion de canal) : mêmes entrées ({speaker, time, text}) que
        les autres voies. Ne touche pas à la page : possible pendant un appel. Un échec rend
        {ok: False, reason, error} ; l'appelant passe alors à la voie suivante."""
        read = getattr(self._inner, "transcript_sharepoint", None)
        if not callable(read):
            return {"ok": False, "reason": "error", "error": "lecture par SharePoint indisponible avec ce pilote"}
        try:
            res = read(thread_id, mid)
        except Exception as e:
            res = {"ok": False, "reason": "error", "error": " ".join(str(e).split())[:300]}
        res = res if isinstance(res, dict) else {"ok": False, "reason": "error", "error": "réponse illisible"}
        if res.get("ok") and not transcriptsmod.cues_from_entries(res.get("entries") or []):
            res = {"ok": False, "reason": "empty", "error": "transcription vide"}
        if not res.get("ok"):
            # Retenu pour dire, sur la voie suivante, pourquoi SharePoint n'a rien donné.
            object.__setattr__(self, "_sharepoint_miss", (thread_id, str(mid), str(res.get("reason") or "error")))
            return res
        self._route("transcript", "api", self.SHAREPOINT_ROUTE)
        # Plusieurs enregistrements pour l'occurrence : un seul est lu, la relecture est dite incomplète.
        return {"ok": True, "entries": res["entries"], "complete": int(res.get("recordings") or 1) <= 1}

    def meeting_transcript(self, thread_id: str, mid: str, probe: bool = False) -> dict:
        """La transcription se lit dans la page, qui ouvre la conversation par son nom. Une réunion
        de la liste gardée sur le poste (moteur redémarré) ou d'une conversation que la page n'a
        pas dessinée n'a pas encore de nom connu : il est pris sur le service de chat."""
        names = getattr(self._inner, "_names", None)
        chat_id = getattr(self._inner, "chat_id", None)
        if isinstance(names, dict) and thread_id not in names and not thread_id.startswith("name:") and callable(chat_id):
            cid = chat_id(thread_id)
            if cid:
                if not self._chat.ok:
                    self._refresh_chat()
                row = self._chat.rows.get(cid) or {}
                name = str(row.get("topic") or "").strip() or (str(row.get("name") or "").strip()
                                                              if row.get("kind") == "dm" else "")
                if name:
                    names[thread_id] = name
        miss = self.__dict__.pop("_sharepoint_miss", None)
        why = f" (SharePoint : {miss[2]})" if miss and miss[:2] == (thread_id, str(mid)) else ""
        self._route("transcript", "page", "repli sur la page Teams" + why)
        return self._inner.meeting_transcript(thread_id, mid, probe)

    # --- Nouvelle conversation : un tête-à-tête qui existe sur le service --------------
    def start_chat(self, name: str) -> Optional[WatchEntity]:
        """Le tête-à-tête avec `name`, sans ouvrir la page : la personne par la recherche de
        Teams (un seul nom identique), puis SA conversation sur le service de chat (l'id du
        tête-à-tête contient son identifiant), créée comme Teams le fait si elle n'existe pas
        encore. Rien n'est tapé. Personne introuvable, homonymes, service indisponible : la
        page, comme avant."""
        shown = " ".join((name or "").split())
        hit = self._existing_dm(shown) if shown else None
        if hit is None:
            return self._inner.start_chat(name)
        person, cid = hit
        st = self._chat
        thread_id = next((t for t, c in st.mapped.items() if c == cid), None) or f"name:{person}"
        st.started[thread_id] = cid
        st.mapped = {**st.mapped, thread_id: cid}
        st.strong.add(thread_id)
        if isinstance(getattr(self._inner, "chat_aliases", None), dict) and thread_id.startswith("name:"):
            self._inner.chat_aliases = {**self._inner.chat_aliases, thread_id: cid}
        for attr, value in (("_names", person), ("_kinds", Surface.dm)):
            table = getattr(self._inner, attr, None)
            if isinstance(table, dict):
                table[thread_id] = value
        self._route("start_chat", "api")
        return WatchEntity(thread_id=thread_id, display_name=person, surface=Surface.dm)

    def _existing_dm(self, name: str) -> Optional[tuple[str, str]]:
        res = self._people("start_chat", "search", query=name, limit=8)
        if res is None or not res.get("ok"):
            return None
        same = {str(p.get("mri")): str(p.get("name")) for p in res.get("people") or []
                if p.get("mri") and rail_label.same_name(str(p.get("name") or ""), name)}
        if len(same) != 1:
            why = "homonymes dans Teams" if same else "personne introuvable par la recherche de Teams"
            self._route("start_chat", "page", f"repli sur la page : {why}")
            return None
        mri, person = next(iter(same.items()))
        st = self._chat
        if not st.ok:
            self._refresh_chat()
        cid = next((c for c, r in st.rows.items() if r.get("kind") == "dm" and r.get("other") == mri), None)
        if cid is not None:
            return person, cid
        # Absent de la liste lue : trouvé par son id, ou créé (sans message), puis relu.
        dm = getattr(self._inner, "chat_dm", None)
        res = dm(mri) if callable(dm) else None
        if not res or not res.get("ok"):
            why = (res or {}).get("error") or "tête-à-tête introuvable sur le service"
            self._route("start_chat", "page", f"repli sur la page : {why}")
            return None
        cid = str(res["id"])
        st.rows.setdefault(cid, {"id": cid, "kind": "dm", "other": mri, "name": person})
        return person, cid

    # --- Photos de profil, lues sur le middletier ---------------------------------------
    # La page ne donne que les photos des lignes qu'elle a chargées : dans la fenêtre Teams
    # masquée de Trame, aucune (vu en direct : 0 photo, ni la sienne). Le middletier les donne
    # toutes, par l'identifiant de la personne que le service de chat a déjà rendu.
    MAX_PHOTO_CHARS = 200_000
    PHOTO_MISSING_AGAIN = 3600.0
    _PHOTO_PREFIXES = ("data:image/png;base64,", "data:image/jpeg;base64,")

    def _photos(self, mris: list[str], size: int) -> Optional[dict[str, str]]:
        if not mris:
            return {}
        call = getattr(self._inner, "teams_people", None)
        if not callable(call):
            return None
        try:
            res = call("photos", mris=mris, size=size, timeout=40.0)
        except Exception:
            return None
        if not res.get("ok"):
            return None
        got = res.get("photos") if isinstance(res.get("photos"), dict) else {}
        return {str(m): p for m, p in got.items() if m in mris and isinstance(p, str)
                and p.startswith(self._PHOTO_PREFIXES) and len(p) <= self.MAX_PHOTO_CHARS}

    # Id Teams d'un tête-à-tête : « 19:{oid}_{oid}@unq.gbl.spaces », les deux personnes.
    _ONE_TO_ONE = re.compile(r"19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces")

    def _dm_other(self, thread_id: str, mapped: dict[str, str]) -> Optional[str]:
        """L'identifiant (mri) de l'autre personne d'un tête-à-tête : celui que le service de chat
        a rendu pour la conversation reliée, sinon celui que porte l'id de la conversation."""
        st = self._chat
        other = str((st.rows.get(mapped.get(thread_id, "")) or {}).get("other") or "")
        if not other:
            m = self._ONE_TO_ONE.search(str(thread_id or ""))
            mine = st.me[len("8:orgid:"):] if st.me.startswith("8:orgid:") else ""
            if m and mine in m.groups():
                other = "8:orgid:" + (m.group(2) if m.group(1) == mine else m.group(1))
        return other if other and other != st.me else None

    def people_photos(self, known: Iterable[str] = ()) -> dict[str, str]:
        """Photos des tête-à-tête de la liste (thread_id -> data URL) ; repli sur la page quand le
        middletier ne répond pas."""
        st = self._chat
        if not st.dm_others:
            # Tête-à-tête pas encore repérés dans la liste : le tour suivant réessaie (rien n'est
            # demandé à Teams d'ici là).
            raise RuntimeError("tête-à-tête pas encore repérés")
        skip = set(known)
        now = time.time()
        others: dict[str, str] = {}
        for tid, other in st.dm_others.items():
            # Sans photo au dernier essai : redemandée seulement au tour complet (known vide).
            if tid in skip or (skip and now - st.photo_missing.get(other, 0.0) < self.PHOTO_MISSING_AGAIN):
                continue
            others[tid] = other
        want = sorted(set(others.values()))
        got = self._photos(want, 64) if want else {}
        if got is None:
            return self._inner.people_photos(known)
        for m in want:
            if m in got:
                st.photo_missing.pop(m, None)
            else:
                st.photo_missing[m] = now
        return {t: got[m] for t, m in others.items() if m in got}

    def my_photo(self) -> Optional[str]:
        # « me » : la page le résout elle-même (le moteur ne le connaît qu'après la liste).
        got = self._photos(["me"], 96)
        if got is None:
            if not self._chat.ok:
                # Session Teams pas encore prête : le tour suivant réessaie.
                raise RuntimeError("session Teams pas encore prête")
            return self._inner.my_photo()
        return got.get("me")

    # --- Présence, statut, note et recherche de personnes ------------------------------
    def _people(self, action: str, kind: str, **args: Any) -> Optional[dict]:
        call = getattr(self._inner, "teams_people", None)
        if not callable(call):
            return None
        try:
            res = call(kind, **args)
        except Exception as e:
            self._route(action, "page", f"repli sur la page : {e}")
            return None
        self._route(action, "api", res.get("error") if not res.get("ok") else None)
        return res

    def _refresh_presence(self, entities: list[WatchEntity], mapped: dict[str, str]) -> None:
        """Présence des tête-à-tête reliés, lue sur le service (toute la liste, pas seulement les
        lignes que la page dessine), au plus toutes les PRESENCE_EVERY secondes ; la page garde la
        main pour les autres."""
        st = self._chat
        others = {e.thread_id: (st.rows.get(mapped.get(e.thread_id, "")) or {}).get("other")
                  for e in entities if e.surface == Surface.dm and not e.is_self}
        others = {t: m for t, m in others.items() if m}
        if not others or time.time() - st.presence_at < self.PRESENCE_EVERY:
            return
        st.presence_at = time.time()
        res = self._people("presence", "of", mris=sorted(set(others.values())))
        people = (res or {}).get("people") or {}
        note = getattr(self._inner, "_note_presence", None)
        for e in entities:
            p = people.get(others.get(e.thread_id, ""))
            if p is None:
                continue
            e.presence = presencemod.from_service(p.get("availability"), p.get("activity"), bool(p.get("ooo")))
            if callable(note):
                note(e.thread_id, e.presence)

    def my_status(self, with_message: bool = False) -> dict:
        res = self._people("my_status", "me")
        if res is None or not res.get("ok"):
            return self._inner.my_status(with_message)
        out: dict = {"presence": presencemod.from_service(res.get("availability"), res.get("activity"), bool(res.get("ooo")))}
        if with_message:
            out["message"] = " ".join(str((res.get("note") or {}).get("message") or "").split())
            # Échéance de la note (ISO UTC) ; « 9999-… » : jamais.
            out["message_expiry"] = str((res.get("note") or {}).get("expiry") or "") or None
        return out

    # Choix de Trame -> disponibilité du service de présence (comme le menu de Teams).
    AVAILABILITY = {"available": "Available", "busy": "Busy", "dnd": "DoNotDisturb", "brb": "BeRightBack",
                    "away": "Away", "offline": "Offline"}

    @staticmethod
    def status_expiry(duration: Optional[str], until: Optional[datetime], now: Optional[datetime] = None) -> str:
        """Échéance du statut, en ISO UTC (« … Z ») ; "" : jusqu'à ce qu'on le change. Les durées
        sont comptées en heure locale : « aujourd'hui » finit ce soir à 23:59:59, « cette semaine »
        dimanche soir. Une heure de fin (« Personnalisé ») est une heure locale."""
        now = now or datetime.now().astimezone()
        if until is not None:
            end = until if until.tzinfo else until.astimezone()
        elif duration is None:
            return ""
        elif duration in ("30m", "1h", "2h"):
            end = now + {"30m": timedelta(minutes=30), "1h": timedelta(hours=1), "2h": timedelta(hours=2)}[duration]
        elif duration == "today":
            end = now.replace(hour=23, minute=59, second=59, microsecond=0)
        elif duration == "week":
            end = (now + timedelta(days=6 - now.weekday())).replace(hour=23, minute=59, second=59, microsecond=0)
        else:
            raise ValueError(f"durée impossible : {duration}")
        return end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    def set_my_status(self, choice: str, duration: Optional[str] = None,
                      until: Optional[datetime] = None) -> Optional[str]:
        """Statut choisi sur le service de présence, puis relu : le service doit garder CE choix
        (et son échéance). Rien n'est parti : le menu de la page, comme avant. Parti sans preuve :
        jamais refait par la page (le moteur dit de vérifier dans Teams)."""
        if choice not in presencemod.CHOICES:
            raise ValueError(f"statut inconnu : {choice}")
        if choice == "reset":
            if duration is not None or until is not None:
                raise ValueError("durée impossible pour « Réinitialiser »")
            res = self._people("set_status", "reset")
        else:
            res = self._people("set_status", "force", availability=self.AVAILABILITY[choice],
                               expiry=self.status_expiry(duration, until))
        if res is not None and not res.get("ok") and not res.get("uncertain"):
            # Refus net du service (rien n'a changé) : le menu de la page, comme avant.
            self._route("set_status", "page", f"repli sur la page : {res.get('error') or 'refusé'}")
            res = None
        if res is None:
            return self._inner.set_my_status(choice, duration, until)
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "statut non confirmé : vérifie dans Teams")
        if choice == "reset":
            return presencemod.from_service(res.get("availability"), res.get("activity"), bool(res.get("ooo")))
        # Prouvé : le service garde ce choix. L'activité du moment (une réunion) peut s'afficher
        # par-dessus dans Teams, mais le statut choisi est bien celui-ci.
        return choice

    def set_status_message(self, text: str) -> str:
        """Note de statut écrite sur le service puis relue. Son échéance est gardée (sinon :
        jamais, comme Teams). Rien n'est parti : la page écrit la note, comme avant."""
        current = self._people("set_note", "me")
        if current is None or not current.get("ok"):
            return self._inner.set_status_message(text)
        expiry = str((current.get("note") or {}).get("expiry") or "")
        if not expiry or expiry < datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S"):
            expiry = self.NOTE_NEVER
        res = self._people("set_note", "note", message=" ".join((text or "").split()), expiry=expiry)
        if res is None:
            return self._inner.set_status_message(text)
        if not res.get("ok"):
            # Partie sans preuve : jamais réécrite par la page (le moteur dit de vérifier).
            raise RuntimeError(res.get("error") or "message de statut non confirmé : vérifie dans Teams")
        return " ".join(str(res.get("message") or "").split())

    def set_automatic_status(self, choice: Optional[str], expiry: str, previous: Optional[dict]) -> Optional[dict]:
        # L'automatisation vérifie le choix manuel avec le service de présence.
        return self._people("automatic_status", "automatic", availability=self.AVAILABILITY[choice] if choice else "",
                            expiry=expiry, previous=previous)

    @property
    def can_search_people(self) -> bool:
        return callable(getattr(self._inner, "teams_people", None)) or bool(getattr(self._inner, "can_search_people", False))

    def search_people(self, query: str, limit: int = 8) -> list[str]:
        res = self._people("search_people", "search", query=query, limit=limit)
        if res is None or not res.get("ok"):
            return self._inner.search_people(query, limit)
        return [str(p.get("name")) for p in res.get("people") or [] if p.get("name")][:limit]

    # Actions de Trame → fonctions du contrôle de la page (teams_check.FEATURES) qu'elles
    # remplacent entièrement. L'envoi n'y est pas : brouillon et pièces jointes passent toujours
    # par la zone de saisie de la page.
    CHECK_FEATURES: dict[str, tuple[str, ...]] = {
        "read": ("read",), "react": ("react",), "delete": ("delete",), "mark_read": ("mark_read",),
        "my_status": ("own_status",), "set_note": ("status_note",),
        "set_status": ("set_status", "status_duration", "status_until")}

    def api_features(self) -> set[str]:
        """Fonctions faites aujourd'hui par le service de chat (voie « api » au dernier essai) :
        leurs repères de page ne servent plus qu'en repli. Un repli sur la page les en retire."""
        routes = self.routes()
        return {f for a, fs in self.CHECK_FEATURES.items() if routes.get(a, {}).get("via") == "api" for f in fs}

    # La carte « API Teams web » se relit toutes les 10 s : un seul diagnostic de la page pour la
    # signature et la session du service de chat (au lieu de deux), gardé HEALTH_TTL secondes.
    HEALTH_TTL = 8.0

    def health(self) -> dict:
        now = time.monotonic()
        cached = getattr(self, "_health_cache", None)
        if cached and now - cached[0] < self.HEALTH_TTL:
            return cached[1]
        try:
            page = self._inner.diagnose().get("diagnose")
        except Exception:
            page = None
        page = page if isinstance(page, dict) else {}
        sign, chat = page.get("sign_selftest"), page.get("chatsvc_selftest")
        routing = page.get("chatsvc_routing")
        if isinstance(chat, dict) and isinstance(routing, dict):
            # Adresse en service (0 régionale, 1 secours) et pause sur 429/503 : jamais de secret.
            keep = ("bases", "preferred", "throttled_s", "failovers", "last_failover", "server_errors", "throttled")
            chat = {**chat, "routing": {k: routing[k] for k in keep if k in routing}}
        # Source de jetons MSAL de la page (résumé : noms, états, comptes), revérifié ici.
        msal = clean_msal_probe(page["msal"]) if isinstance(page.get("msal"), dict) else None
        out = {"signing": sign if isinstance(sign, dict) else None, "chatsvc": chat if isinstance(chat, dict) else None,
               "msal": msal}
        # Temps réel (Trouter) : états et comptes de la page, revérifiés ici (voir realtime_health).
        object.__setattr__(self, "_health_trouter", clean_trouter_diag(page.get("trouter")))
        object.__setattr__(self, "_health_attach", clean_attach_diag(page.get("attach")))
        # Lecture enrichie (§ 23) : comptes, statuts et noms de champs, revérifiés ici (voir readside_health).
        object.__setattr__(self, "_health_readside", readsidemod.clean_readside_diag(page.get("readside")))
        object.__setattr__(self, "_health_cache", (now, out))
        return out

    def realtime_health(self) -> dict:
        """Temps réel (Trouter) : ce que dit la page (`trouter` : états et comptes par source et par
        sorte) et ce qu'en fait le moteur (`realtime`). Même diagnostic de la page que `health`."""
        self.health()
        return {"trouter": getattr(self, "_health_trouter", None), "realtime": self.realtime()}

    def readside_health(self) -> Optional[dict]:
        """Lecture enrichie (§ 23) : ce que dit la page (comptes, statuts HTTP et noms de champs
        des dernières réponses), ou None si pas mesuré. Même diagnostic de la page que `health`."""
        self.health()
        return getattr(self, "_health_readside", None)

    def signing(self) -> Optional[dict]:
        """Santé de la signature des appels API, telle que mesurée par l'auto-test du pont
        (`sign_selftest`), ou None si pas encore mesurée. Statut HTTP seulement, aucun jeton."""
        try:
            page = self._inner.diagnose().get("diagnose")
        except Exception:
            return None
        st = page.get("sign_selftest") if isinstance(page, dict) else None
        return st if isinstance(st, dict) else None

    def chatsvc(self) -> Optional[dict]:
        """Santé de la session du service de chat ouverte dans la page (`chatsvc_selftest`) :
        statut HTTP, étape (bearer / authz / chatsvc / ok) et région ; None si pas mesurée.
        Ni jeton ni contenu."""
        try:
            page = self._inner.diagnose().get("diagnose")
        except Exception:
            return None
        st = page.get("chatsvc_selftest") if isinstance(page, dict) else None
        return st if isinstance(st, dict) else None

    def diagnose(self, thread_id: Optional[str] = None) -> dict:
        out = self._inner.diagnose(thread_id) or {}
        page = out.get("diagnose") if isinstance(out, dict) else None
        signing = page.get("sign_selftest") if isinstance(page, dict) else None
        chat = page.get("chatsvc_selftest") if isinstance(page, dict) else None
        msal = page.get("msal") if isinstance(page, dict) else None
        return {**out, "teams_web": {"routes": self.routes(), "chat_map": self.chat_map(),
                                     "signing": signing if isinstance(signing, dict) else None,
                                     "chatsvc": chat if isinstance(chat, dict) else None,
                                     "msal": clean_msal_probe(msal) if isinstance(msal, dict) else None,
                                     "trouter": clean_trouter_diag(page.get("trouter")) if isinstance(page, dict) else None,
                                     "attach": {**self.attach_settings(),
                                                "page": clean_attach_diag(page.get("attach")) if isinstance(page, dict) else None},
                                     "readside": readsidemod.clean_readside_diag(page.get("readside")) if isinstance(page, dict) else None,
                                     "realtime": self.realtime()}}
