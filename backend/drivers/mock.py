from __future__ import annotations
import itertools
import os
import time
from datetime import datetime, timedelta
from typing import Callable, Iterable, Optional
from models import DELETED_TEXT, CardRef, IncomingMessage, LinkRef, MessageRef, Surface, WatchEntity
from drivers.base import TeamsDriver, _flat, same_message
import teams_check

_SEED = [
    WatchEntity(thread_id="19:aa11@thread.v2", display_name="Sofia Marino", surface=Surface.dm, watch=True, mode="auto"),
    WatchEntity(thread_id="19:bb22@thread.v2", display_name="Lucas Bernard", surface=Surface.dm, watch=True, mode="draft"),
    WatchEntity(thread_id="19:cc33@thread.v2", display_name="Équipe Interop", surface=Surface.group, watch=True, mode="draft", named_people=["Sofia Marino"]),
    WatchEntity(thread_id="19:dd44@thread.v2", display_name="#prod-incidents", surface=Surface.channel, watch=True, mode="draft"),
    WatchEntity(thread_id="19:ee55@thread.v2", display_name="Chiara Rossi", surface=Surface.dm, watch=True, mode="draft"),
    WatchEntity(thread_id="19:meeting_ff66@thread.v2", display_name="Point interop hebdo", surface=Surface.group, watch=True, mode="draft"),
]

# Conversations de réunion : le lien de la réunion, et si elle est en cours.
_MEETINGS = {
    "19:meeting_ff66@thread.v2": {
        "url": "https://teams.microsoft.com/l/meetup-join/19%3ameeting_ff66%40thread.v2/0?context=%7b%22Tid%22%3a%22demo%22%7d",
        "live": True,
    },
}


def _say(line: str) -> None:
    """Console trace of the mock. A Windows console in cp1252 cannot print an emoji
    (the 🤖 of automatic sends): never let the trace fail the send it describes."""
    try:
        print(line)
    except UnicodeEncodeError:
        print(line.encode("ascii", "backslashreplace").decode("ascii"))


_SCRIPT = [
    ("19:bb22@thread.v2", "Lucas Bernard", "Tu peux relire la PR #214 sur le mapping HL7 ? Je bloque sur le segment OBX.", []),
    ("19:cc33@thread.v2", "Sofia Marino", "@Damien dispo pour un point interop demain 10h ?", ["Damien"]),
    ("19:aa11@thread.v2", "Sofia Marino", "Le build passe de ton côté ?", []),
]

_UNREAD = {
    "19:aa11@thread.v2": ("Sofia Marino", "Tu as vu mon mail sur la recette de jeudi ?", []),
    "19:bb22@thread.v2": ("Lucas Bernard", "J'ai poussé un correctif sur la branche, tu me dis si c'est bon pour toi.", []),
    "19:cc33@thread.v2": ("Sofia Marino", "@Damien on garde le créneau de 14h pour la démo interop ?", ["Damien"]),
    "19:dd44@thread.v2": ("Alerte Prod", "Latence élevée sur le connecteur HL7 depuis 9h12.", []),
    "19:ee55@thread.v2": ("Chiara Rossi", "Bonjour Damien, tu aurais 5 minutes cet après-midi ?", []),
}

# Liens et cartes d'aperçu de certains messages, comme Teams les montre : texte de lien qui
# n'est pas l'adresse, carte Jira, aperçu d'une PR GitHub. Par (conversation, texte).
_RICH: dict[tuple[str, str], dict] = {
    ("19:ee55@thread.v2", "Les deux fiches pour la doc :\n[HL7-12] Typage OBX-2 - Jira\n[HL7-13] Unités UCUM - Jira"): {
        "links": [LinkRef(text="[HL7-12] Typage OBX-2 - Jira", url="https://example.atlassian.net/browse/HL7-12"),
                  LinkRef(text="[HL7-13] Unités UCUM - Jira", url="https://example.atlassian.net/browse/HL7-13")],
        "cards": [CardRef(source="Jira", title="HL7-12: Typage OBX-2", url="https://example.atlassian.net/browse/HL7-12",
                          fields=["Assigned to Lucas Bernard", "Medium", "OPEN"]),
                  CardRef(source="GitHub", title="Mapping HL7 des résultats de labo by lbernard · Pull Request #214",
                          url="https://github.com/example/hl7-bridge/pull/214")],
    },
}

_HISTORY: dict[str, list[tuple[str, str, str]]] = {
    "19:meeting_ff66@thread.v2": [
        ("09:58", "Sofia Marino", "Je lance la réunion, on commence par le point FHIR."),
        ("10:01", "Lucas Bernard", "J'arrive dans deux minutes."),
    ],
    "19:aa11@thread.v2": [
        ("08:52", "Sofia Marino", "Salut Damien, la CI est rouge sur main depuis ce matin."),
        ("08:54", "Damien Battistella", "Je regarde. C'est le job de tests d'intégration HL7 ?"),
        ("08:55", "Sofia Marino", "Oui, le test du parseur OBX tombe en timeout sur le runner Windows."),
        ("09:03", "Damien Battistella", "Le runner a pris la nouvelle image hier soir, le cache Maven a sauté."),
        ("09:04", "Sofia Marino", "Ok, tu relances le pipeline ou je le fais ?"),
        ("09:06", "Damien Battistella", "Je le relance avec le cache réchauffé, je te dis."),
        ("09:31", "Damien Battistella", "Build vert sur main, c'était bien le cache."),
        ("09:33", "Sofia Marino", "Top. Il faudrait épingler la version de l'image du runner pour éviter ça."),
        ("09:34", "Damien Battistella", "Je crée une issue pour l'épinglage, on en parle à la rétro."),
        ("10:12", "Sofia Marino", "Pour la recette de jeudi, on part bien sur le build d'aujourd'hui ?"),
        ("10:15", "Damien Battistella", "Oui, si la PR #214 est fusionnée avant demain midi."),
        ("10:41", "Sofia Marino", "Le build passe de ton côté ?"),
    ],
    "19:bb22@thread.v2": [
        ("14:02", "Lucas Bernard", "Damien, j'ai ouvert la PR #214 pour le mapping HL7 des résultats de labo."),
        ("14:03", "Lucas Bernard", "Elle convertit les segments OBX en Observation FHIR."),
        ("14:10", "Damien Battistella", "Je regarde. Tu gères le typage de OBX-2 ?"),
        ("14:12", "Lucas Bernard", "Pour l'instant je force ST partout, c'était plus simple."),
        ("14:15", "Damien Battistella", "Ça va casser les valeurs numériques : OBX-2 doit suivre ce que porte OBX-5 (NM, ST, CE)."),
        ("14:18", "Lucas Bernard", "D'accord. Et pour les unités en OBX-6, je mappe vers UCUM ?"),
        ("14:20", "Damien Battistella", "Oui, avec une table de correspondance, et on garde le code local si pas de correspondance."),
        ("14:26", "Lucas Bernard", "Il y a aussi des messages avec plusieurs OBX pour un même examen, je les regroupe ?"),
        ("14:29", "Damien Battistella", "Regroupe par OBR, un Observation par OBX, rattachés au même DiagnosticReport."),
        ("14:31", "Lucas Bernard", "Ok, je reprends ça. Les tests de non-régression sont dans la PR aussi."),
        ("16:47", "Lucas Bernard", "J'ai poussé le typage OBX-2, mais il reste un cas avec des valeurs CE vides."),
        ("16:50", "Lucas Bernard", "Tu peux relire la PR #214 sur le mapping HL7 ? Je bloque sur le segment OBX."),
    ],
    "19:cc33@thread.v2": [
        ("09:15", "Sofia Marino", "Bonjour à tous, on cale la démo interop pour le client la semaine prochaine."),
        ("09:17", "Chiara Rossi", "Côté client ils veulent voir le flux résultats de labo de bout en bout."),
        ("09:20", "Lucas Bernard", "Ça dépend de la PR #214, le mapping OBX n'est pas encore fusionné."),
        ("09:22", "Damien Battistella", "Je la relis aujourd'hui. Le blocage restant, c'est le typage OBX-2."),
        ("09:25", "Sofia Marino", "On peut faire la démo sur la branche si besoin ?"),
        ("09:27", "Damien Battistella", "Je préfère une version taguée, sinon on ne sait pas ce qu'on montre."),
        ("09:31", "Chiara Rossi", "Il faut aussi un jeu de messages anonymisés, je peux le préparer."),
        ("09:33", "Lucas Bernard", "J'ai des ORU^R01 de test dans le repo, il faudra juste vérifier l'anonymisation."),
        ("09:40", "Sofia Marino", "Et l'alerte de latence sur le connecteur HL7 de ce matin, ça peut gêner ?"),
        ("09:42", "Damien Battistella", "C'est la prod, pas l'environnement de démo, mais je garde un œil dessus."),
        ("11:05", "Sofia Marino", "@Damien dispo pour un point interop demain 10h ?"),
        ("11:20", "Sofia Marino", "@Damien on garde le créneau de 14h pour la démo interop ?"),
    ],
    "19:dd44@thread.v2": [
        ("09:12", "Alerte Prod", "Latence élevée sur le connecteur HL7 depuis 9h12."),
        ("09:14", "Marc Lefèvre", "Je confirme, p95 à 4,2 s au lieu de 300 ms sur la réception ORU."),
        ("09:16", "Chiara Rossi", "Ça coïncide avec le déploiement de 9h ?"),
        ("09:18", "Marc Lefèvre", "Possible, la release contient le nouveau pool de connexions MLLP."),
        ("09:21", "Damien Battistella", "Le pool est limité à 4 connexions par défaut, c'est peut-être trop bas."),
        ("09:25", "Marc Lefèvre", "Les accusés ACK partent bien mais avec du retard, la file monte."),
        ("09:30", "Chiara Rossi", "On fait un rollback ou on augmente la taille du pool ?"),
        ("09:33", "Damien Battistella", "Augmenter le pool à 16 par la config, c'est réversible sans redéployer."),
        ("09:41", "Marc Lefèvre", "Fait. La latence redescend, p95 à 900 ms."),
        ("09:44", "Chiara Rossi", "Il faudrait une issue pour revoir la valeur par défaut et ajouter une alerte sur la file."),
    ],
    "19:ee55@thread.v2": [
        ("11:02", "Chiara Rossi", "Salut Damien, je reprends la doc d'intégration du connecteur HL7."),
        ("11:04", "Damien Battistella", "Super, il y a un brouillon dans le wiki du repo."),
        ("11:06", "Chiara Rossi", "Je l'ai vu, mais il manque la partie sur les segments OBX et leur typage."),
        ("11:08", "Damien Battistella", "Lucas est en train de finaliser ça dans la PR #214, attends qu'elle soit fusionnée."),
        ("11:09", "Chiara Rossi", "Les deux fiches pour la doc :\n[HL7-12] Typage OBX-2 - Jira\n[HL7-13] Unités UCUM - Jira"),
        ("11:10", "Chiara Rossi", "D'accord. Et pour la démo interop, tu veux que je prépare les messages anonymisés ?"),
        ("11:13", "Damien Battistella", "Oui, ça aiderait beaucoup, merci."),
        ("11:15", "Chiara Rossi", "Je m'y mets cet après-midi."),
        ("15:20", "Chiara Rossi", "Bonjour Damien, tu aurais 5 minutes cet après-midi ?"),
    ],
}


# Simulated presence of the 1:1 chats, moving one step every PRESENCE_STEP seconds:
# enough variety to see every dot, slow enough to look like a real day.
_PRESENCE: dict[str, list[str]] = {
    "19:aa11@thread.v2": ["available", "available", "in_meeting", "available", "busy"],
    "19:bb22@thread.v2": ["in_meeting", "in_meeting", "available", "in_call", "away"],
    "19:ee55@thread.v2": ["away", "brb", "available", "dnd", "offline"],
}


# The people Teams' own search knows in the demo, beyond the conversations above.
_TEAMS_PEOPLE = [
    "Sofia Marino", "Lucas Bernard", "Chiara Rossi", "Marc Lefèvre", "Alice Martin",
    "Antoine Girard", "Camille Leroy", "Nadia Benali", "Thomas Petit", "Julie Moreau",
]


def _fold(text: str) -> str:
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn").casefold()


# Older messages, only reachable through Teams' own search (dates as Teams shows them).
_OLDER: dict[str, list[tuple[str, str, str]]] = {
    "19:aa11@thread.v2": [
        ("12/10 09:41", "Sofia Marino", "On avait déjà eu ce souci de cache sur le runner Windows en septembre."),
        ("12/10 09:45", "Damien Battistella", "Oui, l'épinglage de l'image avait été repoussé au trimestre suivant."),
    ],
    "19:bb22@thread.v2": [
        ("03/09 16:20", "Lucas Bernard", "Pour le premier jet du mapping HL7, je pars sur une table de correspondance UCUM ?"),
        ("03/09 16:24", "Damien Battistella", "Oui, garde le code local quand il n'y a pas de correspondance."),
    ],
    "19:dd44@thread.v2": [
        ("28/08 11:02", "Marc Lefèvre", "Incident clos : la latence du connecteur HL7 venait du pool MLLP trop petit."),
    ],
}


_RECAPS = [
    {"thread_id": "19:meeting_mock1@thread.v2", "chat": "Point interop HL7", "mid": "1700000001",
     "title": "Point interop HL7", "when": "mardi 24 novembre 2026 10:00 - 10:30", "transcript": True},
    {"thread_id": "19:meeting_mock2@thread.v2", "chat": "Rétro sprint 42", "mid": "1700000002",
     "title": "Rétro sprint 42", "when": "lundi 23 novembre 2026 16:00 - 17:00", "transcript": True},
    {"thread_id": "19:meeting_mock3@thread.v2", "chat": "Café d'équipe", "mid": "1700000003",
     "title": "Café d'équipe", "when": "vendredi 20 novembre 2026 09:00 - 09:15", "transcript": False},
]
# Le reste d'une liste réaliste, dans l'ordre des conversations (pas des dates) comme Teams
# la donne : réunions récurrentes, plusieurs périodes, une transcription refusée.
for _i, (_chat, _title, _when) in enumerate([
    ("Synchro inter-équipes", "Synchro inter-équipes", "jeudi 26 novembre 2026 11:30 - 12:00"),
    ("Revue d'architecture", "Revue d'architecture", "jeudi 26 novembre 2026 09:00 - 10:00"),
    ("Atelier parcours patient", "Atelier parcours patient", "mercredi 25 novembre 2026 15:30 - 16:30"),
    ("Point projet Atlas", "Point projet Atlas", "mercredi 25 novembre 2026 13:45 - 14:30"),
    ("Synchro inter-équipes", "Synchro inter-équipes", "jeudi 19 novembre 2026 11:30 - 12:00"),
    ("Point projet Atlas", "Point projet Atlas", "mercredi 18 novembre 2026 13:45 - 14:30"),
    ("Démo de fin de sprint", "Démo de fin de sprint", "vendredi 13 novembre 2026 14:30 - 15:00"),
    ("Synchro inter-équipes", "Synchro inter-équipes", "jeudi 12 novembre 2026 11:30 - 12:00"),
    ("Synchro inter-équipes", "Synchro inter-équipes", "jeudi 29 octobre 2026 11:30 - 12:00"),
    ("Point recette", "Point recette", "jeudi 1 octobre 2026 10:00 - 11:15"),
    ("Comité de pilotage", "Comité de pilotage", "jeudi 3 septembre 2026 14:00 - 15:30"),
], start=4):
    _RECAPS.append({"thread_id": f"19:meeting_mock{_i}@thread.v2", "chat": _chat, "mid": f"17000000{_i:02d}",
                    "title": _title, "when": _when, "transcript": True})
# Teams ne montre pas cette transcription (réunion d'une autre équipe) : refus d'accès.
_RECAP_DENIED = {"1700000010"}
# Transcription fictive, telle que l'iframe de Teams la relit (une suite du même orateur
# n'a ni nom ni horodatage).
_RECAP_TRANSCRIPTS = {
    "1700000001": [
        {"speaker": "Sofia Marino", "time": "0:03", "text": "Bonjour à tous, on fait le point sur le connecteur HL7."},
        {"speaker": "", "time": "", "text": "Les tests OBX passent depuis ce matin."},
        {"speaker": "Lucas Bernard", "time": "0:12", "text": "J'ai encore un doute sur le typage d'OBX-2 : on garde ST ?"},
        {"speaker": "Damien Battistella", "time": "0:21", "text": "Non, on suit la table 0125, et on crée une issue pour les écarts."},
        {"speaker": "Sofia Marino", "time": "0:35", "text": "Très bien, recette jeudi après la fusion de la PR #214."},
    ],
    "1700000002": [
        {"speaker": "Chiara Rossi", "time": "0:05", "text": "Ce qui a bien marché : la CI est restée verte toute la semaine."},
        {"speaker": "Damien Battistella", "time": "1:10", "text": "À améliorer : épingler l'image du runner Windows."},
    ],
}


# Équipes et canaux fictifs (aperçu de l'interface et tests) : (nom, archivée, canaux), un canal
# étant (nom, sorte, minutes depuis son dernier message, messages).
_TEAMS: list[tuple[str, bool, list[tuple[str, str, Optional[int], list[tuple[str, str, str]]]]]] = [
    ("Plateforme Interop", False, [
        ("Général", "standard", 95, [
            ("08:40", "Céline Morel", "Bienvenue à Nora, qui rejoint l'équipe aujourd'hui."),
            ("08:52", "Lucas Bernard", "Bienvenue ! Le guide d'installation est épinglé dans le canal Déploiements."),
        ]),
        ("Déploiements", "standard", 12, [
            ("09:30", "Marc Lefèvre", "Recette mise à jour en 9.4.2, les flux ORU repassent en vert."),
            ("09:41", "Sofia Marino", "Vérifié côté labo, les résultats arrivent bien."),
            ("10:05", "Marc Lefèvre", "La production suit jeudi à 7 h, sans coupure prévue."),
        ]),
        ("Incidents clients", "private", 60 * 27, [
            ("17:10", "Chiara Rossi", "Le site de Lyon a confirmé la reprise du flux ADT."),
        ]),
    ]),
    ("Communauté Développeurs", False, [
        ("Général", "standard", 60 * 50, [("11:00", "Eva Lemaire", "Le prochain atelier porte sur les tests de contrat.")]),
        ("Entraide", "standard", 60 * 3, [("14:20", "Lucas Bernard", "Quelqu'un a déjà migré un runner vers Java 21 ?")]),
        ("Partenaires", "shared", None, []),
    ]),
    ("Migration 2024", True, [
        ("Général", "standard", 60 * 24 * 200, [("16:00", "Céline Morel", "Le projet est clos, merci à toutes et à tous.")]),
    ]),
]


def _teams_seed() -> list[dict]:
    return [{"id": f"19:team{t}@thread.tacv2", "name": name, "archived": archived,
             "channels": [{"thread_id": f"19:team{t}@thread.tacv2" if c == 0 else f"19:team{t}canal{c}@thread.tacv2",
                           "name": channel, "label": f"{name} › {channel}", "general": c == 0, "kind": kind, "last_message_id": None,
                           "ago": ago, "history": history}
                          for c, (channel, kind, ago, history) in enumerate(channels)]}
            for t, (name, archived, channels) in enumerate(_TEAMS)]


class MockTeamsDriver(TeamsDriver):
    PRESENCE_STEP = 120.0
    supports_transcripts = True
    can_start_chat = True
    can_search_people = True
    can_search_messages = True
    supports_reactions = True
    supports_reply = True
    supports_mentions = True
    supports_delete = True
    supports_edit = True
    # L'utilisateur de la démo : Teams ne propose « Supprimer » que sur ses messages.
    ME = "Damien Battistella"

    def __init__(self, interval: float = 20.0):
        self.interval = interval
        self._convs = [c.model_copy() for c in _SEED]
        self._active: Optional[str] = None
        self.typed: list[tuple[str, str, bool]] = []
        self.sent_files: list[tuple[str, str, list[tuple[str, int]]]] = []
        self.opened: list[str] = []
        self.marked_read: list[str] = []
        self.cleared: list[str] = []
        # Teams resolves anyone in the organization: the entourage is part of it.
        self.allow_anyone = True
        # Gestes simulés : réponses citant un message, réactions posées (par id de message).
        self.replies: list[tuple[str, str, str, bool]] = []
        self.mentioned: list[tuple[str, str, list[str], bool]] = []
        self.reactions: dict[str, list[str]] = {}
        # Messages supprimés, par « conversation/id ».
        self.deleted: set[str] = set()
        # Messages modifiés : nouveau texte, par « conversation/id ».
        self.edited: dict[str, str] = {}
        self._teams = _teams_seed()
        self._channels = {c["thread_id"]: c for t in self._teams for c in t["channels"]}

    # Équipes et canaux : parcourus sans rejoindre la liste des conversations.
    can_browse_teams = True

    def teams_channels(self, fresh: bool = False) -> dict:
        now = datetime.now()

        def shown(c: dict) -> dict:
            at = now - timedelta(minutes=c["ago"]) if c["ago"] is not None else None
            label = None if at is None else f"{at:%H:%M}" if at.date() == now.date() else f"{at:%d/%m}"
            return {**{k: v for k, v in c.items() if k not in ("ago", "history")},
                    "last_activity": label, "last_activity_at": int(at.timestamp() * 1000) if at else None}
        return {"complete": True, "teams": [{**t, "channels": [shown(c) for c in t["channels"]]} for t in self._teams]}

    def open_channel(self, thread_id: str) -> Optional[WatchEntity]:
        channel = self._channels.get(thread_id)
        if channel is None:
            return None
        entity = WatchEntity(thread_id=thread_id, display_name=channel["label"], surface=Surface.channel)
        self._convs.append(entity)
        return entity.model_copy()

    def _thread(self, thread_id: str) -> list[tuple[str, str, str, str]]:
        """(id, heure, auteur, texte) : ids stables, à la position du message dans le fil.
        Un message supprimé ne montre plus que DELETED_TEXT, comme dans Teams ; un message
        modifié, son nouveau texte."""
        def shown(key: str, text: str) -> str:
            return DELETED_TEXT if key in self.deleted else self.edited.get(key, text)
        rows = [(f"m{i}", at, sender, shown(f"{thread_id}/m{i}", text))
                for i, (at, sender, text) in enumerate(
                    self._channels[thread_id]["history"] if thread_id in self._channels else _HISTORY.get(thread_id, []))]
        # Aperçu de l'interface (TRAME_MOCK_ECHO_SENT=1) : ce que l'utilisateur envoie d'ici apparaît
        # dans le fil, comme Teams le rend (ids « s… »). Sans cela son dernier message n'y est jamais,
        # et « Vu par … » n'a rien à montrer. Coupé par défaut : les tests gardent le fil d'exemple.
        if not os.environ.get("TRAME_MOCK_ECHO_SENT"):
            return rows
        now = datetime.now().strftime("%H:%M")
        sent = [text for tid, text, send in self.typed if tid == thread_id and send and text.strip()]
        return [*rows, *((f"s{i}", now, self.ME, shown(f"{thread_id}/s{i}", text)) for i, text in enumerate(sent))]

    def _find(self, thread_id: str, ref: MessageRef) -> Optional[str]:
        """Id of the message ref points at, None unless its author and text match."""
        rows = self._thread(thread_id)
        if ref.id:
            row = next((r for r in rows if r[0] == ref.id), None)
            # Sans texte (image ou fichier seul), l'id et l'auteur suffisent, comme sur le service de chat.
            if row and not ref.text.strip():
                return row[0] if not ref.sender.strip() or _flat(ref.sender) == _flat(row[2]) else None
            return row[0] if row and same_message(ref, row[2], row[3]) else None
        return next((r[0] for r in reversed(rows) if same_message(ref, r[2], r[3])), None)

    def selftest(self) -> bool:
        return True

    # Repères de la page Teams : tous présents, sauf ceux de TRAME_MOCK_TEAMS_MISSING
    # (clés séparées par des virgules, ex. « mention_list ») pour montrer l'alerte.
    missing_landmarks: tuple[str, ...] = tuple(
        k.strip() for k in os.environ.get("TRAME_MOCK_TEAMS_MISSING", "").split(",") if k.strip())

    def probe_page(self) -> Optional[dict]:
        now = int(time.time() * 1000)
        results = {key: key not in self.missing_landmarks for key in teams_check.LANDMARKS}
        return {"ready": True, "results": results,
                "marks": {key: {"ok": False, "at": now} for key in self.missing_landmarks}}

    def list_meetings(self, limit: Optional[int] = None) -> list[dict]:
        return [dict(m) for m in _RECAPS]

    def meeting_transcript(self, thread_id: str, mid: str, probe: bool = False) -> dict:
        meeting = next((m for m in _RECAPS if m["thread_id"] == thread_id and m["mid"] == mid), None)
        if meeting is None:
            return {"ok": False, "reason": "not_found", "error": "réunion inconnue"}
        if not meeting["transcript"]:
            return {"ok": False, "reason": "none", **meeting}
        if mid in _RECAP_DENIED:
            return {"ok": False, "reason": "denied", **meeting}
        entries = _RECAP_TRANSCRIPTS.get(mid) or [
            {"speaker": "Chiara Rossi", "time": "0:04", "text": f"On commence : {meeting['title']}."},
            {"speaker": "Lucas Bernard", "time": "0:40", "text": "Rien de bloquant de mon côté, je termine la revue demain."},
        ]
        return {"ok": True, "complete": True, "recap_when": meeting["when"], "owner": "sofia_marino_exemple_fr", **meeting,
                "entries": [dict(e) for e in entries]}

    def list_conversations(self) -> list[WatchEntity]:
        seen = self.presence()
        return [c.model_copy(update={"presence": seen.get(c.thread_id)}) for c in self._convs]

    def presence(self) -> dict[str, str]:
        step = int(time.time() // self.PRESENCE_STEP)
        return {tid: cycle[step % len(cycle)] for tid, cycle in _PRESENCE.items()}

    # Statut simulé : ce que l'utilisateur choisit, « Réinitialiser » le remet à Disponible.
    can_set_status = True
    my_presence: Optional[str] = "available"
    my_message: str = ""
    my_duration: Optional[str] = None
    my_until: Optional[datetime] = None

    def my_status(self, with_message: bool = False) -> dict:
        out: dict = {"presence": self.my_presence}
        if with_message:
            out["message"] = self.my_message
        return out

    def set_my_status(self, choice: str, duration: Optional[str] = None,
                      until: Optional[datetime] = None) -> Optional[str]:
        self.my_presence = "available" if choice == "reset" else choice
        self.my_duration = duration
        self.my_until = until
        return self.my_presence

    def set_status_message(self, text: str) -> str:
        self.my_message = " ".join((text or "").split())
        return self.my_message

    def is_screen_sharing(self) -> bool:
        return False

    def read_context(self, thread_id: str, last_n: int) -> list[IncomingMessage]:
        self._note_meeting(thread_id, _MEETINGS.get(thread_id))
        surface = next((c.surface for c in self._convs if c.thread_id == thread_id),
                       Surface.channel if thread_id in self._channels else Surface.dm)
        history = self._thread(thread_id)[-last_n:] if last_n > 0 else []
        return [
            IncomingMessage(thread_id=thread_id, sender=sender, text=text, received_at=at, surface=surface,
                            id=mid, reactions=list(self.reactions.get(f"{thread_id}/{mid}", [])),
                            deleted=f"{thread_id}/{mid}" in self.deleted,
                            edited=f"{thread_id}/{mid}" in self.edited and f"{thread_id}/{mid}" not in self.deleted,
                            **_RICH.get((thread_id, text), {}))
            for mid, at, sender, text in history
        ]

    def open_thread(self, thread_id: str) -> bool:
        if thread_id not in self._channels and not any(c.thread_id == thread_id for c in self._convs):
            return False
        self._active = thread_id
        self.opened.append(thread_id)
        return True

    def active_thread(self) -> Optional[str]:
        return self._active

    def search_people(self, query: str, limit: int = 8) -> list[str]:
        words = _fold(query).split()
        if not words:
            return []
        hits = [n for n in _TEAMS_PEOPLE if all(any(t.startswith(w) for t in _fold(n).split()) for w in words)]
        return hits[:limit]

    # Membres fictifs d'un groupe (démo et aperçu du panneau « Personnes »).
    can_read_members = True

    def conversation_members(self, thread_id: str, fresh: bool = False) -> dict:
        if "@thread." not in thread_id:
            raise RuntimeError("pas une conversation de groupe")
        people = [("Camille Martin", True, True, "dnd"), ("Sofia Marino", False, False, "available"),
                  ("Lucas Bernard", False, False, "in_meeting"), ("Nora Haddad", False, True, "busy"),
                  ("Marc Petit", False, False, "away"), ("Léa Roux", False, False, "available"),
                  ("Ana Lima", False, False, "offline")]
        members = [{"name": n, "me": me, "admin": admin, "presence": pr, "photo": None} for n, me, admin, pr in people]
        return {"members": members, "total": len(members)}

    # Appels fictifs : les personnes qu'un appel ferait sonner (démo et aperçu).
    can_call = True
    _CALL_PEOPLE = {"Lucas Bernard": "lucas.bernard@example.com", "Chiara Rossi": "chiara.rossi@example.com",
                    "Sofia Marino": "sofia.marino@example.com", "Nora Haddad": "nora.haddad@example.com"}

    def call_people(self, thread_id: Optional[str] = None, mri: Optional[str] = None, name: Optional[str] = None) -> list[dict]:
        if name:
            hits = [n for n in [*self._CALL_PEOPLE, *_TEAMS_PEOPLE] if _fold(n) == _fold(name)]
            if not hits:
                raise RuntimeError(f"« {name} » introuvable dans Teams")
            return [{"mri": "", "name": hits[0], "upn": self._CALL_PEOPLE.get(hits[0], "")}]
        if mri:
            return [{"mri": mri, "name": "", "upn": ""}]
        entity = next((w for w in _SEED if w.thread_id == thread_id), None)
        if entity is None:
            raise RuntimeError("conversation inconnue")
        if entity.surface == Surface.channel:
            raise RuntimeError("pas d'appel depuis un canal")
        if entity.thread_id.startswith("19:meeting_"):
            raise RuntimeError("conversation de réunion : rejoins la réunion")
        names = [entity.display_name] if entity.surface == Surface.dm else ["Sofia Marino", "Lucas Bernard", "Nora Haddad"]
        return [{"mri": "", "name": n, "upn": self._CALL_PEOPLE.get(n, "")} for n in names]

    # Messages enregistrés fictifs (démo et aperçu).
    can_read_saved = True

    def saved_messages(self, limit: int = 50) -> dict:
        at = (datetime.now() - timedelta(days=2)).isoformat(timespec="seconds")
        seed = [{"sender": "Sofia Marino", "text": "Le mapping PID final est dans le wiki, section 4.", "at": at,
                 "message_id": "1", "thread_id": "19:cc33@thread.v2", "conversation": "Équipe Interop"}]
        return {"saved": (self._saved_rows() + seed)[:limit], "format": ""}

    # --- Actions sur un message, simulées (démo, aperçu et tests) : enregistrer, épingler,
    # transférer, traduire, programmer un envoi. Mêmes signatures que le pilote « API Teams web ».
    supports_message_actions = True

    def _msg_state(self) -> dict:
        state = getattr(self, "_msg", None)
        if state is None:
            state = self._msg = {"saved": [], "pinned": [], "forwarded": [], "scheduled": {}, "ids": 0}
        return state

    def _msg_row(self, thread_id: str, target: MessageRef) -> tuple[str, str, str, str]:
        mid = self._find(thread_id, target)
        if mid is None:
            raise RuntimeError("message introuvable ou différent de celui choisi")
        if f"{thread_id}/{mid}" in self.deleted:
            raise RuntimeError("message supprimé")
        return next(r for r in self._thread(thread_id) if r[0] == mid)

    def _saved_rows(self) -> list[dict]:
        names = {c.thread_id: c.display_name for c in self._convs}
        now = datetime.now().isoformat(timespec="seconds")
        out = []
        for key in reversed(self._msg_state()["saved"]):
            thread_id, mid = key.rsplit("/", 1)
            row = next((r for r in self._thread(thread_id) if r[0] == mid), None)
            if row:
                out.append({"sender": row[2], "text": row[3], "at": now, "message_id": mid, "thread_id": thread_id,
                            "conversation": names.get(thread_id, "")})
        return out

    def message_actions(self, thread_id: str) -> dict:
        return {"save": True, "pin": True, "forward": True, "translate": True, "schedule": True}

    def _toggle(self, name: str, thread_id: str, target: MessageRef, on: bool) -> bool:
        key = f"{thread_id}/{self._msg_row(thread_id, target)[0]}"
        held = self._msg_state()[name]
        if on and key not in held:
            held.append(key)
        elif not on and key in held:
            held.remove(key)
        return True

    def save_message(self, thread_id: str, target: MessageRef, saved: bool) -> bool:
        _say(f"[mock] {'ENREGISTRÉ' if saved else 'RETIRÉ DES ENREGISTRÉS'} -> {thread_id}")
        return self._toggle("saved", thread_id, target, saved)

    def pin_message(self, thread_id: str, target: MessageRef, pinned: bool) -> bool:
        _say(f"[mock] {'ÉPINGLÉ' if pinned else 'DÉSÉPINGLÉ'} -> {thread_id}")
        return self._toggle("pinned", thread_id, target, pinned)

    def pinned_graph(self, thread_id: str) -> dict:
        """Les messages épinglés par la démo, dans la forme du pilote de la page."""
        day = datetime.now().strftime("%Y-%m-%dT")
        pinned = []
        for key in reversed(self._msg_state()["pinned"]):
            tid, mid = key.rsplit("/", 1)
            row = next((r for r in self._thread(tid) if r[0] == mid), None) if tid == thread_id else None
            if row:
                pinned.append({"id": mid, "sender": row[2], "at": f"{day}{row[1]}:00", "text": row[3][:500], "files": 0})
        return {"ok": True, "pinned": pinned[:20]}

    def forward_messages(self, thread_id: str, targets: list[MessageRef], to_thread_id: str, comment: str = "") -> Optional[str]:
        if not any(c.thread_id == to_thread_id for c in self._convs):
            raise RuntimeError("conversation de destination introuvable")
        rows = [self._msg_row(thread_id, t) for t in targets]
        state = self._msg_state()
        state["ids"] += 1
        state["forwarded"].append((thread_id, [r[0] for r in rows], to_thread_id, comment))
        _say(f"[mock] TRANSFÉRÉ {len(rows)} message(s) {thread_id} -> {to_thread_id}")
        return f"f{state['ids']}"

    def translate_message(self, thread_id: str, target: MessageRef, language: str = "fr") -> dict:
        row = self._msg_row(thread_id, target)
        return {"text": f"[traduction de démonstration] {row[3]}", "language": language, "same": False}

    def schedule_message(self, thread_id: str, text: str, at_ms: int) -> dict:
        state = self._msg_state()
        state["ids"] += 1
        did = f"s{state['ids']}"
        state["scheduled"][did] = {"id": did, "thread": thread_id, "at": int(at_ms), "text": text, "state": ""}
        _say(f"[mock] PROGRAMMÉ -> {thread_id} : {text[:40]}")
        return {"id": did, "at": int(at_ms)}

    def scheduled_messages(self, thread_id: str) -> list[dict]:
        rows = [d for d in self._msg_state()["scheduled"].values() if d["thread"] == thread_id]
        return sorted(rows, key=lambda d: d["at"])

    def cancel_scheduled(self, thread_id: str, draft_id: str) -> bool:
        held = self._msg_state()["scheduled"]
        if draft_id in held and held[draft_id]["thread"] != thread_id:
            raise RuntimeError("ce message programmé n'est pas dans cette conversation")
        held.pop(draft_id, None)
        return True

    # Préférences Teams fictives : épinglées et réactions récentes (démo et aperçu).
    can_read_preferences = True

    def teams_preferences(self, fresh: bool = False) -> dict:
        return {"pinned": ["19:cc33@thread.v2"], "pinned_total": 1,
                "recent_reactions": ["fire", "clap", "rocket", "yes-tone3", "100", "eyes", "pray", "tada", "thinking", "muscle"]}

    # Flux « Activité » de Teams et appels, fictifs (démo et aperçu de l'interface).
    can_read_activity = True

    def teams_activity(self, limit: int = 50, calls: bool = True) -> dict:
        now = datetime.now()
        at = lambda minutes: (now - timedelta(minutes=minutes)).isoformat(timespec="seconds")
        activity = [
            {"kind": "mention", "type": "mentionInChat", "subtype": "person", "at": at(12), "from": "Sofia Marino",
             "conversation": "Équipe Interop", "thread_id": "19:cc33@thread.v2", "message_id": "m10", "place": "group", "members": 7, "unread": True,
             "preview": "@Damien tu peux relire le mapping PID avant demain ?"},
            {"kind": "reaction", "type": "reactionInChat", "at": at(45), "from": "Lucas Bernard", "conversation": "Lucas Bernard",
             "thread_id": "19:bb22@thread.v2", "message_id": "2", "place": "chat", "reaction": "like", "emoji": "👍", "unread": True,
             "preview": "Déployé sur la recette, ça passe."},
            {"kind": "reaction", "type": "reactionInChat", "at": at(52), "from": "Chiara Rossi", "conversation": "Équipe Interop",
             "thread_id": "19:cc33@thread.v2", "message_id": "5", "place": "group", "reaction": "heart", "emoji": "❤️",
             "preview": "Je m'occupe du mapping ce soir."},
            {"kind": "reaction", "type": "reactionInChat", "at": at(58), "from": "Lucas Bernard", "conversation": "Équipe Interop",
             "thread_id": "19:cc33@thread.v2", "message_id": "5", "place": "group", "reaction": "fire", "emoji": "🔥",
             "preview": "Je m'occupe du mapping ce soir."},
            {"kind": "mention", "type": "mention", "subtype": "channel", "at": at(95), "from": "Céline Morel",
             "conversation": "Developers", "team": "Hexagone 10", "thread_id": None, "message_id": "6", "place": "channel",
             "preview": "Tout le monde : déploiement en cours sur la recette."},
            {"kind": "reply", "type": "reply", "at": at(190), "from": "Chiara Rossi", "conversation": "#prod-incidents",
             "thread_id": "19:dd44@thread.v2", "message_id": "3", "place": "channel", "private": True,
             "preview": "Le flux ADT est reparti depuis 14 h."},
            {"kind": "other", "type": "msGraph", "at": at(240), "from": "Eva Lemaire", "conversation": "", "thread_id": None,
             "message_id": None, "place": "app", "app": "Workday",
             "preview": "Workday Mobile App is now available! You can download the Workday app."},
            {"kind": "mention", "type": "mention", "subtype": "person", "at": at(60 * 26), "from": "Sofia Marino",
             "conversation": "Point interop hebdo", "thread_id": "19:meeting_ff66@thread.v2", "message_id": "4", "place": "meeting",
             "preview": "@Damien pour l'ordre du jour"},
        ]
        call_list = [
            {"direction": "incoming", "state": "missed", "missed": True, "type": "twoParty", "at": at(30), "duration_s": 0,
             "with": "Chiara Rossi", "thread_id": "19:ee55@thread.v2", "mri": "8:orgid:0c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5"},
            {"direction": "outgoing", "state": "accepted", "missed": False, "type": "twoParty", "at": at(60 * 5), "duration_s": 742,
             "with": "Lucas Bernard", "thread_id": "19:bb22@thread.v2", "mri": "8:orgid:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"},
        ] if calls else []
        for a in activity:
            a.setdefault("unread", False)
        # Lecture enrichie (§ 23) : chaque notification a son id, et ce qui a été marqué lu le reste.
        read, everything = getattr(self, "activity_read", set()), getattr(self, "activity_all_read", False)
        for i, a in enumerate(activity):
            a["id"] = f"{9000 + i}"
            a["unread"] = bool(a["unread"]) and not everything and a["id"] not in read
        return {"activity": activity[:limit], "calls": call_list[:limit], "errors": {}, "shape": {}}

    # --- Lecture enrichie simulée (docs/teams-web-api.md, § 23) : démo, aperçu et tests ---
    can_mark_activity_read = True
    can_read_receipts = True
    can_send_typing = True
    can_jump_to_message = True
    # Ce que Teams répondrait au prochain marquage (tests : refus, incertain).
    activity_read_result: Optional[dict] = None
    # Accusés de lecture coupés dans Teams (tests et aperçu) : rien n'est montré.
    receipts_enabled = True

    def mark_activity_read(self, item_id: str) -> dict:
        if self.activity_read_result is not None:
            return dict(self.activity_read_result)
        self.activity_read = getattr(self, "activity_read", set()) | {str(item_id)}
        _say(f"[mock] ACTIVITÉ LUE -> {item_id}")
        return {"ok": True}

    def mark_all_activity_read(self) -> dict:
        if self.activity_read_result is not None:
            return dict(self.activity_read_result)
        self.activity_all_read = True
        _say("[mock] ACTIVITÉ : tout marqué comme lu")
        return {"ok": True}

    def read_receipts(self, thread_id: str) -> dict:
        """Tête-à-tête : l'autre a vu tes messages ; groupe : deux membres sur trois."""
        if not self.receipts_enabled:
            return {"enabled": False, "reason": "disabled", "others": 0, "messages": []}
        entity = next((c for c in self._convs if c.thread_id == thread_id), None)
        if entity is None or entity.surface == Surface.channel:
            return {"enabled": False, "reason": "unsupported", "others": 0, "messages": []}
        rows = self._thread(thread_id)
        others = list(dict.fromkeys(sender for _, _, sender, _ in rows if sender != self.ME))
        readers = others[:2] if entity.surface != Surface.dm else others[:1]
        mine = [mid for mid, _, sender, _ in rows if sender == self.ME][-10:]
        return {"enabled": True, "reason": "", "others": len(others),
                "messages": [{"id": mid, "count": len(readers), "readers": list(readers)} for mid in reversed(mine)]}

    def send_typing(self, thread_id: str, active: bool) -> bool:
        self.typing_sent = [*getattr(self, "typing_sent", []), (thread_id, bool(active))]
        return True

    def _long_thread(self, thread_id: str) -> list[tuple[str, str, str, str]]:
        """(id, heure, auteur, texte) de tout ce que Teams garde : les anciens messages (« o… »),
        puis le fil courant (« m… »)."""
        older = [(f"o{i}", at, sender, text) for i, (at, sender, text) in enumerate(_OLDER.get(thread_id, []))]
        return [*older, *self._thread(thread_id)]

    def message_window(self, thread_id: str, anchor: str, direction: str = "around", size: int = 40) -> dict:
        """Les messages autour d'un message (4 de chaque côté dans la démo), ou la suite dans un
        sens à partir d'un repère : comme le service de chat de Teams."""
        rows = self._long_thread(thread_id)
        at = next((i for i, r in enumerate(rows) if r[0] == anchor), None)
        if at is None:
            raise RuntimeError("message introuvable dans cette conversation")
        half = max(1, min(size, 8) // 2)
        lo, hi = (max(0, at - half), min(len(rows), at + half + 1)) if direction == "around" else \
                 (max(0, at - 2 * half), at + 1) if direction == "older" else (at, min(len(rows), at + 2 * half + 1))
        surface = next((c.surface for c in self._convs if c.thread_id == thread_id), Surface.dm)
        messages = [IncomingMessage(thread_id=thread_id, sender=sender, text=text, received_at=when, surface=surface, id=mid,
                                    reactions=list(self.reactions.get(f"{thread_id}/{mid}", [])),
                                    deleted=f"{thread_id}/{mid}" in self.deleted)
                    for mid, when, sender, text in rows[lo:hi]]
        return {"messages": messages, "anchored": direction == "around",
                "older": rows[lo - 1][0] if lo > 0 and direction != "newer" else None,
                "newer": rows[hi][0] if hi < len(rows) and direction != "older" else None}

    def search_messages(self, query: str, limit: int = 25) -> list[dict]:
        """Like Teams' search: every conversation, older messages included."""
        q = _fold(" ".join((query or "").split()))
        if len(q) < 2:
            return []
        names = {c.thread_id: c.display_name for c in self._convs}
        out = []
        for thread_id, history in [*_OLDER.items(), *_HISTORY.items()]:
            for at, sender, text in reversed(history):
                if q in _fold(text):
                    mine = sender == "Damien Battistella"
                    dm = next((c.surface == Surface.dm for c in self._convs if c.thread_id == thread_id), False)
                    out.append({"conversation": names[thread_id] if not (dm and mine) else "", "sender": sender,
                                "mine": mine, "at": at, "text": text})
                    # Id du message, comme la recherche de Teams par son service : le fil s'ouvre dessus (§ 23).
                    out[-1]["message_id"] = next((r[0] for r in self._long_thread(thread_id) if r[2] == sender and r[3] == text), None)
        return out[:limit]

    def start_chat(self, name: str) -> Optional[WatchEntity]:
        name = " ".join((name or "").split())
        existing = next((c for c in self._convs if c.surface == Surface.dm and _fold(c.display_name) == _fold(name)), None)
        if existing is None:
            if not name or (_fold(name) not in {_fold(n) for n in _TEAMS_PEOPLE} and not self.allow_anyone):
                self.last_error = f"« {name} » introuvable dans Teams"
                return None
            slug = "".join(c for c in _fold(name) if c.isalnum())[:24]
            existing = WatchEntity(thread_id=f"19:new-{slug}@unq.gbl.spaces", display_name=name, surface=Surface.dm,
                                   rank=0, last_activity=datetime.now().strftime("%H:%M"))
            for c in self._convs:
                if c.rank is not None:
                    c.rank += 1
            self._convs.insert(0, existing)
        self._active = existing.thread_id
        self.opened.append(existing.thread_id)
        return existing.model_copy()

    def _type_into_active(self, thread_id: str, text: str, send: bool) -> bool:
        if self._active != thread_id:
            return False
        self.typed.append((thread_id, text, send))
        action = "ENVOYÉ" if send else "SAISI"
        _say(f"[mock] {action} -> {thread_id}: {text[:80]}")
        return True

    can_attach = True
    can_link_files = True

    def file_link(self, url: str, thread_id=None, show: bool = False, share: str = "") -> dict:
        if not url.startswith("https://") or ".sharepoint.com/" not in url:
            raise ValueError("lien hors SharePoint / OneDrive")
        return {"name": "demo.mp4", "size": 1_048_576, "mime": "video/mp4",
                "url": "https://example-my.sharepoint.com/_layouts/15/download.aspx?UniqueId=demo"}

    def _send_files_into_active(self, thread_id, text, files, reply_to=None, mentions=()) -> bool:
        if self._active != thread_id:
            return False
        self.sent_files.append((thread_id, text, [(f.name, f.size) for f in files]))
        if mentions:
            self.mentioned.append((thread_id, text, list(mentions), True))
        print(f"[mock] ENVOYÉ + {len(files)} fichier(s) -> {thread_id}: {text[:80]}")
        return True

    def _clear_active(self, thread_id: str) -> bool:
        if self._active != thread_id:
            return False
        self.cleared.append(thread_id)
        return True

    def mark_read(self, thread_id: str) -> bool:
        if not any(c.thread_id == thread_id for c in self._convs):
            self.last_error = "conversation absente de la liste"
            return False
        self.marked_read.append(thread_id)
        for c in self._convs:
            if c.thread_id == thread_id:
                c.unread = False
        return True

    def _reply_in_active(self, thread_id: str, target: MessageRef, text: str, send: bool) -> bool:
        if self._active != thread_id:
            return False
        if self._find(thread_id, target) is None:
            raise RuntimeError("message cité introuvable dans la conversation")
        self.typed.append((thread_id, text, send))
        self.replies.append((thread_id, target.text, text, send))
        action = "RÉPONSE ENVOYÉE" if send else "RÉPONSE SAISIE"
        _say(f"[mock] {action} -> {thread_id} (à « {target.text[:30]} »): {text[:80]}")
        return True

    def _type_with_mentions(self, thread_id: str, text: str, send: bool, mentions: list[str],
                            reply_to: Optional[MessageRef] = None) -> bool:
        ok = (self._reply_in_active(thread_id, reply_to, text, send) if reply_to is not None
              else self._type_into_active(thread_id, text, send))
        if ok:
            self.mentioned.append((thread_id, text, list(mentions), send))
        return ok

    def _react_in_active(self, thread_id: str, target: MessageRef, reaction: str, remove: bool = False) -> bool:
        if self._active != thread_id:
            return False
        mid = self._find(thread_id, target)
        if mid is None:
            raise RuntimeError("message introuvable dans la conversation")
        mine = self.reactions.setdefault(f"{thread_id}/{mid}", [])
        if remove:
            if reaction in mine:
                mine.remove(reaction)
            if not mine:
                self.reactions.pop(f"{thread_id}/{mid}", None)
            _say(f"[mock] RÉACTION RETIRÉE {reaction} -> {thread_id}/{mid}")
            return True
        if reaction not in mine:
            mine.append(reaction)
        _say(f"[mock] RÉACTION {reaction} -> {thread_id}/{mid}")
        return True

    def _delete_in_active(self, thread_id: str, target: MessageRef) -> bool:
        if self._active != thread_id:
            return False
        mid = self._find(thread_id, target)
        if mid is None:
            raise RuntimeError("message introuvable ou différent de celui choisi")
        sender = next(r[2] for r in self._thread(thread_id) if r[0] == mid)
        if sender != self.ME:
            raise RuntimeError("Teams ne propose pas « Supprimer » sur ce message")
        self.deleted.add(f"{thread_id}/{mid}")
        self.reactions.pop(f"{thread_id}/{mid}", None)
        _say(f"[mock] SUPPRIMÉ -> {thread_id}/{mid}")
        return True

    def _edit_in_active(self, thread_id: str, target: MessageRef, text: str) -> bool:
        if self._active != thread_id:
            return False
        mid = self._find(thread_id, target)
        if mid is None:
            raise RuntimeError("message introuvable ou différent de celui choisi")
        sender = next(r[2] for r in self._thread(thread_id) if r[0] == mid)
        if sender != self.ME:
            raise RuntimeError("Teams ne propose pas « Modifier » sur ce message")
        if f"{thread_id}/{mid}" in self.deleted:
            raise RuntimeError("message supprimé")
        self.edited[f"{thread_id}/{mid}"] = text
        _say(f"[mock] MODIFIÉ -> {thread_id}/{mid}")
        return True

    def list_unread(self, thread_ids: Optional[Iterable[str]] = None) -> list[IncomingMessage]:
        wanted = set(thread_ids) if thread_ids is not None else None
        now = datetime.now().strftime("%H:%M")
        out: list[IncomingMessage] = []
        for c in self._convs:
            if c.thread_id not in _UNREAD or c.thread_id in self.marked_read or (wanted is not None and c.thread_id not in wanted):
                continue
            sender, text, mentions = _UNREAD[c.thread_id]
            out.append(IncomingMessage(
                thread_id=c.thread_id, sender=sender, text=text,
                received_at=now, surface=c.surface, mentions=list(mentions),
            ))
        return out

    def watch(self, on_message: Callable[[IncomingMessage], None], should_stop: Callable[[], bool]) -> None:
        for thread_id, sender, text, mentions in itertools.cycle(_SCRIPT):
            for _ in range(int(self.interval * 2)):
                if should_stop():
                    return
                time.sleep(0.5)
            on_message(IncomingMessage(
                thread_id=thread_id, sender=sender, text=text,
                received_at=datetime.now().strftime("%H:%M"),
                surface=next((c.surface for c in self._convs if c.thread_id == thread_id), Surface.dm),
                mentions=mentions,
            ))
