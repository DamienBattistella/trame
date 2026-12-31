from __future__ import annotations
import base64
import binascii
import re
import threading
from typing import Any, Optional


def _one_line(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


class MailOps:
    """Opérations mail communes aux deux fenêtres : « Teams intégré » (voie A, jeton Graph posé
    par Teams) et « Outlook intégré » (voie B, jeton posé par Outlook web). Le nettoyage des mails
    et les gestes sont identiques ; seule la fenêtre qui exécute l'op (via self._rpc) diffère.
    La classe hôte fournit self._rpc(op, timeout=..., **args)."""

    class ApiError(RuntimeError):
        def __init__(self, message: str, status: Optional[int] = None) -> None:
            super().__init__(message)
            self.status = status

    MAIL_REASONS = ("no_graph_token", "forbidden", "expired", "uncertain", "recipients_changed", "throttled")
    MAIL_ACTIONS = ("read", "archive", "delete", "restore", "flag", "draft", "preview", "cancel_preview", "send", "respond", "react")
    # Réponse à une invitation : accepter, provisoire, refuser.
    MAIL_RESPONSES = ("accept", "tentative", "decline")
    # Réactions emoji d'Outlook sur un mail.
    MAIL_REACTIONS = ("like", "heart", "celebrate", "laugh", "surprised", "sad")
    MAIL_REACTION_EMOJI = {"like": "👍", "heart": "❤️", "celebrate": "🎉", "laugh": "😆", "surprised": "😮", "sad": "😢"}
    # Une adresse de destinataire saisie (transfert) : même règle que la page.
    MAIL_ADDRESS = re.compile(r"[^@\s<>\"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+")
    MAIL_PHOTO = re.compile(r"data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}")
    MAIL_PHOTO_MAX = 300_000
    MAIL_SENSITIVITIES = ("normal", "personal", "private", "confidential")
    MAIL_EXPECT_MAX = 60
    _mail_me: Optional[dict] = None
    _mail_can_send: bool = False
    _mail_truncated: bool = False
    _mail_truncated_local: Optional[threading.local] = None

    @staticmethod
    def _mail_who(v: Any) -> dict:
        v = v if isinstance(v, dict) else {}
        return {"name": _one_line(v.get("name"), 120), "address": _one_line(v.get("address"), 200)}

    def _mail_item(self, m: dict) -> dict:
        def people(v: Any) -> list[dict]:
            return [self._mail_who(x) for x in (v if isinstance(v, list) else [])[:30]]
        received = _one_line(m.get("received"), 25)
        return {
            "id": _one_line(m.get("id"), 400),
            "conversation_id": _one_line(m.get("conversation_id"), 400),
            "subject": _one_line(m.get("subject"), 300),
            "from": self._mail_who(m.get("from")),
            "to": people(m.get("to")),
            "cc": people(m.get("cc")),
            "reply_to": people(m.get("reply_to")),
            "received": received if re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", received) else "",
            "read": m.get("read") is True,
            "preview": _one_line(m.get("preview"), 300),
            "attachments": m.get("attachments") is True,
            "importance": imp if (imp := _one_line(m.get("importance"), 10)) in ("low", "normal", "high") else "normal",
            "focused": m.get("focused") is not False,
            # Une valeur absente ou inattendue n'est pas « normal » : le moteur la traite en secret.
            "sensitivity": s if (s := _one_line(m.get("sensitivity"), 20)) in self.MAIL_SENSITIVITIES else "unknown",
            "draft": m.get("draft") is True,
            "flagged": m.get("flagged") is True,
            "web_link": link if re.match(r"^https://outlook\.(office365\.com|office\.com|cloud\.microsoft)/", link := str(m.get("web_link") or "")[:2000]) else "",
            **({"meeting": meeting} if (meeting := self._mail_meeting(m.get("meeting"))) else {}),
        }

    MEETING_KINDS = ("request", "cancelled", "accepted", "tentative", "declined", "other")
    MEETING_RESPONSES = ("none", "organizer", "accepted", "tentative", "declined")
    MEETING_SHOW_AS = ("free", "tentative", "busy", "oof", "workingelsewhere")
    MEETING_JOIN = re.compile(r"https://(teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)/\S*")
    MEETING_AT = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
    OUTLOOK_LINK = re.compile(r"https://outlook\.(office365\.com|office\.com|cloud\.microsoft)/\S*")

    def _mail_meeting(self, v: Any) -> Optional[dict]:
        """Une invitation telle que la page la rend (genre, créneau en UTC, lieu, organisateur, ma
        réponse, conflits, agenda autour), nettoyée ; None pour un mail ordinaire."""
        if not isinstance(v, dict) or (kind := _one_line(v.get("kind"), 20)) not in self.MEETING_KINDS:
            return None
        at = lambda x: s if self.MEETING_AT.fullmatch(s := _one_line(x, 25)) else ""  # noqa: E731
        out: dict = {"kind": kind}
        if "start" not in v and "response" not in v:
            return out  # le genre seulement : l'événement lié n'a pas pu être lu
        conflicts = v.get("conflicts")
        out.update({
            "start": at(v.get("start")),
            "end": at(v.get("end")),
            "all_day": v.get("all_day") is True,
            "location": _one_line(v.get("location"), 200),
            "organizer": self._mail_who(v.get("organizer")),
            "response": r if (r := _one_line(v.get("response"), 20)) in self.MEETING_RESPONSES else "none",
            "response_requested": v.get("response_requested") is not False,
            "cancelled": v.get("cancelled") is True,
            "show_as": sa if (sa := _one_line(v.get("show_as"), 20)) in self.MEETING_SHOW_AS else "busy",
            "recurring": v.get("recurring") is True,
            "join_url": j if self.MEETING_JOIN.fullmatch(j := str(v.get("join_url") or "")[:2000]) else "",
            "event_web_link": w if self.OUTLOOK_LINK.fullmatch(w := str(v.get("event_web_link") or "")[:2000]) else "",
            "conflicts": int(conflicts) if isinstance(conflicts, int) and not isinstance(conflicts, bool) and 0 <= conflicts < 1000 else None,
        })
        if isinstance(v.get("agenda"), list):
            out["agenda"] = [
                {"subject": _one_line(e.get("subject"), 120), "start": at(e.get("start")), "end": at(e.get("end")),
                 "show_as": sa if (sa := _one_line(e.get("show_as"), 20)) in self.MEETING_SHOW_AS else "busy",
                 "cancelled": e.get("cancelled") is True, "self": e.get("self") is True}
                for e in v["agenda"][:12] if isinstance(e, dict) and at(e.get("start")) and at(e.get("end"))
            ]
        return out

    CALENDAR_EVENT_ID = re.compile(r"[A-Za-z0-9+/=_-]{8,600}")

    def calendar_respond_api(self, event_id: str, response: str, send_response: bool = True, text: str = "") -> dict:
        """Répondre à une invitation depuis le calendrier : l'événement par son id d'agenda, relu
        dans la page avant la réponse, la réponse relue après. Lève ApiError comme mail_gesture_api."""
        if not self.CALENDAR_EVENT_ID.fullmatch(str(event_id or "")):
            raise ValueError("événement illisible : rien n'est fait")
        if response not in self.MAIL_RESPONSES:
            raise ValueError("réponse à l'invitation inconnue : rien n'est fait")
        res = self._mail_call("calendarrespond", timeout=60, eventId=str(event_id), response=response,
                              sendResponse=bool(send_response), text=str(text or "")[:2000])
        out: dict = {"ok": True, "response": r if (r := _one_line(res.get("response"), 20)) in ("accepted", "tentative", "declined") else ""}
        if isinstance(res.get("response_requested"), bool):
            out["response_requested"] = res["response_requested"]
        return out

    CALENDAR_AT = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
    CALENDAR_ADDRESS = re.compile(r"[^@\s<>\"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+")

    def calendar_create_api(self, subject: str, start: str, end: str, attendees: list, online: bool = True,
                            place: str = "", text: str = "", private: bool = False, categories=()) -> dict:
        """Créer un événement (« Nouvelle réunion ») dans l'agenda par Outlook web : une seule
        écriture, une réponse perdue cherchée dans l'agenda, jamais rejouée. Lève ApiError."""
        subject = _one_line(subject, 255)
        if not subject:
            raise ValueError("titre manquant : rien n'est créé")
        if not (self.CALENDAR_AT.fullmatch(str(start or "")) and self.CALENDAR_AT.fullmatch(str(end or ""))):
            raise ValueError("créneau illisible : rien n'est créé")
        people = []
        for a in attendees or []:
            address = str((a or {}).get("address") or "").strip()
            if not self.CALENDAR_ADDRESS.fullmatch(address):
                raise ValueError(f"adresse illisible : {address[:80]}")
            people.append({"address": address, "name": _one_line((a or {}).get("name"), 120),
                           "optional": (a or {}).get("optional") is True})
        if len(people) > 50:
            raise ValueError("50 participants au plus")
        res = self._mail_call("calendarcreate", timeout=60, subject=subject, start=start, end=end, attendees=people,
                              online=bool(online), place=_one_line(place, 200), text=str(text or "")[:4000],
                              private=private, categories=list(categories))
        event_id = str(res.get("event_id") or "")
        join = str(res.get("join_url") or "")
        return {"ok": True, "event_id": event_id if self.CALENDAR_EVENT_ID.fullmatch(event_id) else "",
                "join_url": join[:2000] if join.startswith("https://") else "",
                "invited": len(people)}

    def calendar_update_api(self, event_id: str, subject=None, start=None, end=None, place=None,
                            add_attendees=None, remove_attendees=None) -> dict:
        """Modifier une réunion que j'organise (titre, créneau, lieu, participants) par Outlook web :
        seuls les champs qui changent partent, en une écriture prouvée par relecture. Lève ApiError."""
        if not self.CALENDAR_EVENT_ID.fullmatch(str(event_id or "")):
            raise ValueError("événement illisible : rien n'est modifié")
        args: dict = {"eventId": str(event_id)}
        if subject is not None:
            if not (title := _one_line(subject, 255)):
                raise ValueError("titre manquant : rien n'est modifié")
            args["subject"] = title
        for key, v in (("start", start), ("end", end)):
            if v is not None:
                if not self.CALENDAR_AT.fullmatch(str(v)):
                    raise ValueError("créneau illisible : rien n'est modifié")
                args[key] = str(v)
        if place is not None:
            args["place"] = _one_line(place, 200)
        people = []
        for a in add_attendees or []:
            address = str((a or {}).get("address") or "").strip()
            if not self.CALENDAR_ADDRESS.fullmatch(address):
                raise ValueError(f"adresse illisible : {address[:80]}")
            people.append({"address": address, "name": _one_line((a or {}).get("name"), 120),
                           "optional": (a or {}).get("optional") is True})
        if len(people) > 50:
            raise ValueError("50 participants au plus")
        args["addAttendees"] = people
        args["removeAttendees"] = [n for n in (_one_line(x, 120) for x in (remove_attendees or [])[:50]) if n]
        res = self._mail_call("calendarupdate", timeout=60, **args)
        changed = [c for c in (res.get("changed") or []) if c in ("subject", "start", "end", "location", "attendees")]
        return {"ok": True, "changed": changed, "notified": max(0, int(res.get("notified") or 0))}

    def calendar_cancel_api(self, event_id: str, text: str = "", scope: str = "this") -> dict:
        """Annuler une réunion que j'organise : les participants reçoivent l'annulation (avec un mot),
        un événement sans participant est supprimé. `scope` étend le geste aux occurrences suivantes
        (`following`) ou à toute la série (`all`). Une écriture, prouvée par relecture. Lève ApiError."""
        if not self.CALENDAR_EVENT_ID.fullmatch(str(event_id or "")):
            raise ValueError("événement illisible : rien n'est annulé")
        if scope not in ("this", "following", "all"):
            raise ValueError("portée de l'annulation inconnue : rien n'est annulé")
        res = self._mail_call("calendarcancel", timeout=60, eventId=str(event_id), text=str(text or "")[:2000], scope=scope)
        return {"ok": True, "notified": max(0, int(res.get("notified") or 0)), "deleted": res.get("deleted") is True}

    SCHEDULE_STATUS = ("free", "tentative", "busy", "oof", "workingElsewhere")
    WEEKDAYS = ("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday")

    def calendar_schedule_api(self, addresses: list, start: str, end: str, interval: int = 30) -> dict:
        """Les disponibilités (assistant de planification) : l'occupation de chaque personne entre
        `start` et `end` (UTC), moi en premier. Lecture seule ; ni sujet ni lieu. Lève ApiError."""
        if not (self.CALENDAR_AT.fullmatch(str(start or "")) and self.CALENDAR_AT.fullmatch(str(end or ""))):
            raise ValueError("plage illisible")
        wanted = [str(a or "").strip() for a in addresses or []]
        if len(wanted) > 20:
            raise ValueError("20 personnes au plus")
        for a in wanted:
            if not self.CALENDAR_ADDRESS.fullmatch(a):
                raise ValueError(f"adresse illisible : {a[:80]}")
        res = self._mail_call("calendarschedule", timeout=30, addresses=wanted, start=start, end=end, interval=int(interval))
        at = self.CALENDAR_AT
        people = []
        for p in (res.get("people") or [])[:25]:
            if not isinstance(p, dict) or not self.CALENDAR_ADDRESS.fullmatch(str(p.get("address") or "")):
                continue
            wh = p.get("working_hours")
            hm = re.compile(r"\d{2}:\d{2}")
            working = None
            if isinstance(wh, dict) and hm.fullmatch(str(wh.get("start") or "")) and hm.fullmatch(str(wh.get("end") or "")):
                days = [d for d in (wh.get("days") or [])[:7] if d in self.WEEKDAYS]
                if days:
                    working = {"days": days, "start": wh["start"], "end": wh["end"],
                               "time_zone": re.sub(r"[^A-Za-z0-9 ()+/_.-]", "", str(wh.get("time_zone") or ""))[:80]}
            people.append({
                "address": str(p["address"]),
                "me": p.get("me") is True,
                "working_hours": working,
                "error": _one_line(p.get("error"), 160),
                "view": [v for v in (p.get("view") or [])[:1400] if v in self.SCHEDULE_STATUS],
                "items": [
                    {"status": i["status"], "start": i["start"], "end": i["end"]}
                    for i in (p.get("items") or [])[:500]
                    if isinstance(i, dict) and i.get("status") in self.SCHEDULE_STATUS
                    and at.fullmatch(str(i.get("start") or "")) and at.fullmatch(str(i.get("end") or ""))
                ],
            })
        step = res.get("interval")
        return {"ok": True, "interval": step if step in (15, 30, 60) else 30, "people": people}

    def _mail_call(self, op: str, timeout: float = 30, **args: Any) -> dict:
        res = self._rpc(op, timeout=timeout, **args)
        if not isinstance(res, dict) or not res.get("ok"):
            err = self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
            reason = res.get("reason") if isinstance(res, dict) else None
            err.reason = reason if reason in self.MAIL_REASONS else "error"
            err.draft_left = isinstance(res, dict) and res.get("draft_left") is True
            raise err
        return res

    def _set_mail_truncated(self, value: bool) -> None:
        self._mail_truncated = value
        loc = self._mail_truncated_local
        if loc is None:
            loc = threading.local()
            self._mail_truncated_local = loc
        loc.value = value

    def _mail_rpc(self, op: str, **args: Any) -> list[dict]:
        if op == "mailthread":
            # Jusqu'à preuve du contraire : un fil dont la lecture échoue n'est pas « complet ».
            self._set_mail_truncated(True)
        res = self._mail_call(op, **args)
        # Un /me en échec ne doit pas effacer une adresse déjà connue.
        if isinstance(res.get("me"), dict) and (me := self._mail_who(res["me"]))["address"]:
            self._mail_me = me
        if "can_send" in res:
            self._mail_can_send = res.get("can_send") is True
        if op == "mailthread":
            self._set_mail_truncated(res.get("truncated") is True)
        return [m for m in res.get("messages") or [] if isinstance(m, dict)]

    def mail_ready_api(self) -> dict:
        """La boîte est-elle lisible maintenant, et l'envoi possible ? Lu dans la page, sans appel réseau."""
        res = self._rpc("mailready", timeout=5)
        if not isinstance(res, dict):
            return {"ready": False, "can_send": False}
        self._mail_can_send = res.get("can_send") is True
        return {"ready": res.get("ready") is True, "can_send": self._mail_can_send}

    def mail_can_send_api(self) -> bool:
        """Le jeton Graph de Teams porte-t-il Mail.Send (vu à la dernière lecture de la boîte) ?"""
        return self._mail_can_send

    def mail_me_api(self) -> dict:
        """Mon nom et mon adresse côté Outlook, tels que la dernière lecture de la boîte les a donnés."""
        return dict(self._mail_me or {"name": "", "address": ""})

    def mail_thread_truncated_api(self) -> bool:
        """Le DERNIER fil lu par ce thread était-il incomplet (plus de mails que la page n'en lit) ?"""
        loc = self._mail_truncated_local
        if loc is not None and hasattr(loc, "value"):
            return bool(loc.value)
        return self._mail_truncated

    def mail_gesture_api(self, action: str, message_id: str, conversation_id: str, text: str = "",
                         reply_all: bool = False, read: bool = True, expect: Optional[list] = None,
                         files: Optional[list] = None, forward_to: Optional[list] = None, flagged: bool = True,
                         response: str = "", send_response: bool = True, reply_html: str = "", preview_id: str = "",
                         signature: str = "", reaction: str = "", remove: bool = False, folder_id: str = "") -> dict:
        """Un geste sur un mail, fait DANS la page : le mail est vérifié (même conversation) avant,
        le résultat relu après. Lève ApiError (`reason` « uncertain » quand on ne peut pas prouver).
        expect : pour un envoi, les adresses que l'utilisateur a confirmées ; la page n'envoie
        que si le brouillon créé par Outlook est adressé exactement à elles.
        files : pour un brouillon ou un envoi, les pièces jointes déjà validées (attachments.Attachment) ;
        la page les ajoute au brouillon et les relit dessus avant tout envoi.
        forward_to : pour un brouillon ou un envoi, un transfert à ces adresses au lieu d'une réponse.
        flagged : pour « flag », poser (True) ou retirer l'indicateur de suivi.
        response, send_response : pour « respond », la réponse à l'invitation (accept, tentative,
        decline) et si l'organisateur en est prévenu ; `text` porte alors le mot facultatif."""
        if action not in self.MAIL_ACTIONS:
            raise ValueError(f"geste inconnu : {action}")
        args: dict = {"action": action, "id": str(message_id), "conversationId": str(conversation_id),
                      "text": str(text or ""), "all": bool(reply_all), "read": bool(read)}
        if action in ("draft", "preview") and reply_html:
            args["renderedHtml"] = reply_html
        if signature and not preview_id and action in ("draft", "preview", "send"):
            args["signature"] = signature
        if action == "flag":
            args["flagged"] = bool(flagged)
        if action == "restore":
            if not self.MAIL_REF.fullmatch(str(folder_id or "")):
                raise ValueError("dossier d'origine illisible : rien n'est fait")
            args["folder"] = folder_id
        if action == "react":
            if reaction not in self.MAIL_REACTIONS:
                raise ValueError("réaction inconnue : rien n'est fait")
            args["reaction"] = reaction
            args["remove"] = bool(remove)
        if action == "respond":
            if response not in self.MAIL_RESPONSES:
                raise ValueError("réponse à l'invitation inconnue : rien n'est fait")
            args["response"] = response
            args["sendResponse"] = bool(send_response)
            args["text"] = str(text or "")[:2000]
        if forward_to is not None:
            to = sorted({str(a or "").strip().lower() for a in forward_to} - {""})
            if action not in ("draft", "preview", "send") or not to or len(to) > 30 or not all(self.MAIL_ADDRESS.fullmatch(a) for a in to):
                raise ValueError("destinataires du transfert absents ou illisibles : rien n'est fait")
            args["forward"] = True
            args["to"] = to
        if preview_id:
            args["previewId"] = preview_id
        if action in ("preview", "send"):
            wanted = sorted({str(a or "").strip().lower() for a in (expect or [])} - {""})
            if not wanted or len(wanted) > self.MAIL_EXPECT_MAX or any(len(a) > 200 for a in wanted):
                raise ValueError("destinataires confirmés absents ou illisibles : rien n'est envoyé")
            args["expect"] = wanted
        if files and action in ("draft", "preview", "send"):
            args["files"] = [f.wire() for f in files]
        # Des fichiers à monter : jusqu'à 15 Mo, en morceaux pour les plus lourds.
        res = self._mail_call("mailgesture", timeout=180 if args.get("files") else 60, **args)
        out: dict = {"ok": True}
        if action == "read":
            out["read"] = res.get("read") is True
        if action == "flag":
            out["flagged"] = res.get("flagged") is True
        if action in ("archive", "delete", "restore"):
            # De quoi annuler : le nouvel identifiant du mail et le dossier d'où il vient.
            for key in ("moved_to", "moved_from"):
                if self.MAIL_REF.fullmatch(ref := str(res.get(key) or "")):
                    out[key] = ref
        if action == "react":
            out["reaction"] = r if (r := _one_line(res.get("reaction"), 20).lower()) in self.MAIL_REACTIONS else reaction
            out["removed"] = res.get("removed") is True
            if (counts := self._mail_reactions(res.get("reaction_counts"))) is not None:
                out["reaction_counts"] = counts
        if action == "respond":
            out["response"] = r if (r := _one_line(res.get("response"), 20)) in ("accepted", "tentative", "declined") else ""
            if isinstance(res.get("response_requested"), bool):
                out["response_requested"] = res["response_requested"]
        if action in ("draft", "preview", "send"):
            out["to"] = [self._mail_who(p) for p in (res.get("to") if isinstance(res.get("to"), list) else [])[:30]]
            out["cc"] = [self._mail_who(p) for p in (res.get("cc") if isinstance(res.get("cc"), list) else [])[:30]]
        if action == "preview":
            out["body_html"] = res.get("body_html")
            out["images"] = self._mail_inline_images(res.get("images"))
        if action in ("draft", "preview"):
            did = _one_line(res.get("draft_id"), 400)
            if did:
                out["draft_id"] = did
            link = str(res.get("web_link") or "")
            out["web_link"] = link[:2000] if re.match(r"^https://outlook\.(office365\.com|office\.com|cloud\.microsoft)/", link) else ""
        if action == "send":
            out["sent"] = res.get("sent") is True
        if args.get("files"):
            out["files"] = [_one_line(n, 255) for n in (res.get("files") if isinstance(res.get("files"), list) else [])[:3]]
        return out

    def mail_draft_attachment_api(self, action: str, message_id: str, conversation_id: str,
                                  files: Optional[list] = None, attachment_id: str = "", name: str = "") -> dict:
        """Ajoute, retire ou remplace une pièce jointe sur un brouillon existant (vérifié isDraft dans
        la page). « replace » sans fichier : seul le nom change (`name`), le contenu est gardé."""
        if action not in ("add", "remove", "replace"):
            raise ValueError(f"geste de pièce jointe inconnu : {action}")
        args: dict = {"action": action, "id": str(message_id), "conversationId": str(conversation_id)}
        if action == "add":
            if not files:
                raise ValueError("aucun fichier à joindre")
            args["files"] = [f.wire() for f in files]
        else:
            if action == "replace":
                args.update({"files": [f.wire() for f in files]} if files else {"name": name})
            aid = str(attachment_id or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9+/=_-]{8,600}", aid):
                raise ValueError("pièce jointe illisible")
            args["attachmentId"] = aid
        res = self._mail_call("maildraftattachment", timeout=60 if action == "remove" else 180, **args)
        out: dict = {"ok": True, "draft_id": _one_line(res.get("draft_id") or message_id, 400)}
        if action != "add":
            out["removed"] = _one_line(res.get("removed") or attachment_id, 400)
        if (parsed_files := self._mail_files(res.get("files"))) is not None:
            out["files"] = parsed_files
        return out

    # Vider : Indésirables (vers Éléments supprimés) ou Éléments supprimés (effacé, comme dans Outlook).
    MAIL_EMPTYABLE = ("junkemail", "deleteditems")
    MAIL_EMPTY_ROUNDS = 40

    def mail_empty_api(self, folder: str, limit: int) -> dict:
        """Vide un dossier dans la page, au plus `limit` mails (le nombre que l'utilisateur a
        confirmé). La page rend la main régulièrement ; on la relance tant qu'il reste des mails et
        que ça avance. Rend {done, failed, remaining} (remaining relu sur le dossier, None si illisible)."""
        if folder not in self.MAIL_EMPTYABLE:
            raise ValueError(f"dossier qui ne se vide pas : {folder}")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 0 < limit <= 100_000:
            raise ValueError("nombre de mails à vider illisible : rien n'est fait")
        done = failed = 0
        remaining: Optional[int] = None
        for _ in range(self.MAIL_EMPTY_ROUNDS):
            try:
                res = self._mail_call("mailempty", timeout=130, folder=folder, limit=limit - done, budgetMs=100_000)
            except Exception as e:
                # Une partie est déjà faite : on le dit plutôt que de faire croire que rien n'a bougé.
                if done:
                    e.partial = {"done": done, "failed": failed, "remaining": remaining}
                raise
            step = res.get("done")
            step = step if isinstance(step, int) and not isinstance(step, bool) and step >= 0 else 0
            fail = res.get("failed")
            failed += fail if isinstance(fail, int) and not isinstance(fail, bool) and fail >= 0 else 0
            left = res.get("remaining")
            remaining = left if isinstance(left, int) and not isinstance(left, bool) and left >= 0 else None
            done += step
            if not step or done >= limit or remaining == 0:
                break
        return {"done": done, "failed": failed, "remaining": remaining}

    MAIL_ATTACHMENT_KINDS = ("file", "item", "reference")
    MAIL_ATTACHMENT_MAX = 10 * 1024 * 1024

    def _mail_reactions(self, v: Any) -> Optional[list[dict]]:
        """Les réactions emoji d'un mail telles que la page les résume (key, emoji, count, mine, people)."""
        if not isinstance(v, list):
            return None
        out = []
        seen: set[str] = set()
        for r in v[:12]:
            if not isinstance(r, dict):
                continue
            key = _one_line(r.get("key"), 20).lower()
            if key not in self.MAIL_REACTIONS or key in seen:
                continue
            count = r.get("count")
            if not isinstance(count, int) or isinstance(count, bool) or not 0 < count < 1000:
                continue
            seen.add(key)
            people = [_one_line(x, 120) for x in (r.get("people") if isinstance(r.get("people"), list) else [])[:30]]
            people = [x for x in people if x]
            out.append({
                "key": key,
                "emoji": self.MAIL_REACTION_EMOJI[key],
                "count": count,
                "mine": r.get("mine") is True,
                "people": people,
            })
        return out

    def _mail_files(self, v: Any) -> Optional[list[dict]]:
        """Les pièces jointes d'un mail telles que la page les liste (jamais leur contenu) ;
        None quand la page ne les a pas données (l'interface renvoie alors à Outlook)."""
        if not isinstance(v, list):
            return None
        out = []
        for a in v[:50]:
            if not isinstance(a, dict) or not re.fullmatch(r"[A-Za-z0-9+/=_-]{8,600}", str(a.get("id") or "")):
                continue
            size = a.get("size")
            out.append({
                "id": str(a["id"]),
                "name": _one_line(a.get("name"), 255) or "(sans nom)",
                "type": _one_line(a.get("type"), 120),
                "size": int(size) if isinstance(size, (int, float)) and 0 < size < 2**40 else 0,
                "kind": k if (k := _one_line(a.get("kind"), 20)) in self.MAIL_ATTACHMENT_KINDS else "other",
            })
        return out

    def mail_analysis_files_api(self, messages: list[tuple[str, str]]) -> dict[str, list[dict]]:
        res = self._mail_call("mailanalysisfiles", timeout=45, messages=[
            {"id": mid, "conversationId": conv} for mid, conv in messages[:12]
        ])
        result = res.get("files")
        if not isinstance(result, dict):
            return {}
        return {mid: files for mid, _ in messages[:12] if (files := self._mail_files(result.get(mid))) is not None}

    def mail_attachment_api(self, message_id: str, conversation_id: str, attachment_id: str, *,
                            analysis: bool = False) -> dict:
        """Le contenu d'une pièce jointe (10 Mo au plus), lu DANS la page sur Graph : le mail est
        vérifié (même conversation) avant. Rend {name, type, size, data (base64)}."""
        res = self._mail_call("mailattachment", timeout=90, id=str(message_id), conversationId=str(conversation_id),
                              attachmentId=str(attachment_id), **({"analysis": True} if analysis else {}))
        data = str(res.get("data") or "")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise self.ApiError("pièce jointe illisible") from None
        if not raw or len(raw) > self.MAIL_ATTACHMENT_MAX:
            raise self.ApiError("pièce jointe vide ou trop lourde")
        return {"name": _one_line(res.get("name"), 255) or "piece-jointe", "type": _one_line(res.get("type"), 120),
                "size": len(raw), "data": data}

    MAIL_MIME_MAX = 25 * 1024 * 1024

    def mail_mime_api(self, message_id: str, conversation_id: str) -> dict:
        """Le mail entier tel qu'Outlook le garde (MIME, pièces jointes comprises, 25 Mo au plus),
        lu DANS la page : le mail est vérifié (même conversation) avant. Rend {subject, size, data (base64)}."""
        res = self._mail_call("mailmime", timeout=120, id=str(message_id), conversationId=str(conversation_id))
        data = str(res.get("data") or "")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise self.ApiError("mail illisible") from None
        if not raw or len(raw) > self.MAIL_MIME_MAX:
            raise self.ApiError("mail vide ou trop lourd")
        return {"subject": _one_line(res.get("subject"), 200), "size": len(raw), "data": data}

    def mail_photos_api(self, addresses: list) -> dict[str, Optional[str]]:
        """Les photos de profil des adresses (data URL JPEG/PNG), lues DANS la page. None : pas de
        photo ; une adresse absente du résultat n'a pas pu être lue (à redemander plus tard)."""
        want = sorted({str(a or "").strip().lower() for a in addresses or []} - {""})
        want = [a for a in want if self.MAIL_ADDRESS.fullmatch(a)][:40]
        if not want:
            return {}
        res = self._mail_call("mailphotos", timeout=60, addresses=want)
        photos = res.get("photos") if isinstance(res.get("photos"), dict) else {}
        out: dict[str, Optional[str]] = {}
        for a in want:
            if a not in photos:
                continue
            v = photos[a]
            if v is None:
                out[a] = None
            elif isinstance(v, str) and len(v) <= self.MAIL_PHOTO_MAX and self.MAIL_PHOTO.fullmatch(v):
                out[a] = v
        return out

    # Les dossiers lisibles : noms bien connus de Graph, sous-dossiers de la réception (`id:<Id>`),
    # plus « starred » (mails avec indicateur, tous dossiers) et « all » (toute la boîte).
    MAIL_FOLDERS = ("inbox", "starred", "drafts", "sentitems", "all", "junkemail", "archive", "deleteditems")
    MAIL_COUNTED = ("inbox", "drafts", "sentitems", "junkemail", "archive", "deleteditems")
    MAIL_FOLDER_ID_RE = re.compile(r"^id:[A-Za-z0-9+/=_.-]{8,400}$")

    @classmethod
    def valid_mail_folder(cls, folder: str) -> bool:
        return isinstance(folder, str) and (folder in cls.MAIL_FOLDERS or bool(cls.MAIL_FOLDER_ID_RE.match(folder)))

    def mail_folders_api(self) -> dict[str, Any]:
        """Non lus et total de chaque dossier, plus les sous-dossiers de la boîte de réception."""
        res = self._mail_call("mailfolders", timeout=20)
        raw = res.get("folders")
        out: dict[str, Any] = {}
        count = lambda v: v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 10_000_000 else None  # noqa: E731
        for name in self.MAIL_COUNTED:
            v = raw.get(name) if isinstance(raw, dict) else None
            if isinstance(v, dict) and (unread := count(v.get("unread"))) is not None and (total := count(v.get("total"))) is not None:
                out[name] = {"unread": unread, "total": total}
        raw_children = res.get("children")
        if isinstance(raw_children, list):
            children = []
            seen: set[str] = set()
            for c in raw_children[:50]:
                if not isinstance(c, dict):
                    continue
                cid = c.get("id")
                name = _one_line(c.get("name"), 120)
                unread = count(c.get("unread"))
                total = count(c.get("total"))
                if (
                    isinstance(cid, str)
                    and self.MAIL_FOLDER_ID_RE.match(cid)
                    and cid not in seen
                    and name
                    and unread is not None
                    and total is not None
                ):
                    seen.add(cid)
                    children.append({"id": cid, "name": name, "unread": unread, "total": total})
            if children:
                out["children"] = children
        return out

    MAIL_FILES_MAX = 30

    def mail_list_files_api(self, ids: list) -> dict[str, list[dict]]:
        """Les pièces jointes (noms, types, tailles ; jamais le contenu) de quelques mails de la
        liste, pour les pastilles sous l'objet. Un mail sans liste lisible est absent."""
        wanted = list(dict.fromkeys(str(i) for i in ids if isinstance(i, str) and 0 < len(i) <= 400))[: self.MAIL_FILES_MAX]
        if not wanted:
            return {}
        res = self._mail_call("mailfiles", timeout=45, ids=wanted)
        result = res.get("files")
        if not isinstance(result, dict):
            return {}
        return {mid: files for mid in wanted if (files := self._mail_files(result.get(mid))) is not None}

    def mail_list_api(self, top: int = 50, folder: str = "inbox") -> list[dict]:
        """Les derniers mails d'un dossier (la boîte de réception par défaut), lus DANS la page sur
        Graph. Lève ApiError (avec `reason`) si Graph n'est pas joignable ou refuse."""
        if not self.valid_mail_folder(folder):
            raise ValueError(f"dossier de mails inconnu : {folder}")
        if folder == "inbox":
            return [self._mail_item(m) for m in self._mail_rpc("maillist", top=int(top))]
        return [self._mail_item(m) for m in self._mail_rpc("maillist", top=int(top), folder=folder)]

    def mail_count_api(self, start: str, end: str) -> dict:
        result = self._mail_call("mailcount", timeout=30, start=start, end=end)
        count, complete = result.get("count"), result.get("complete")
        if type(count) is not int or count < 0 or type(complete) is not bool:
            raise self.ApiError("décompte illisible")
        return {"count": count, "complete": complete}

    MAIL_REF = re.compile(r"[A-Za-z0-9+/=_-]{8,400}")
    MAIL_SEARCH_MAX = 15
    MAIL_SEARCH_LIST_MAX = 50  # sans texte de mail : la recherche de la section Mails

    def mail_search_api(self, query: str, top: int = 10, bodies: int = 4) -> list[dict]:
        """Les mails de TOUTE la boîte (reçus, envoyés, archivés) que la recherche d'Outlook trouve
        pour `query`, lus dans la page. Le texte propre (sans citation) n'est rendu que pour
        quelques mails ouverts (normal, personnel). Brouillons écartés. Lève ApiError."""
        q = _one_line(query, 200)
        if not q:
            return []
        out = []
        bodies = max(0, min(6, int(bodies)))
        most = self.MAIL_SEARCH_MAX if bodies else self.MAIL_SEARCH_LIST_MAX
        for m in self._mail_rpc("mailsearch", query=q, top=max(1, min(most, int(top))), bodies=bodies):
            item = self._mail_item(m)
            if item["draft"]:
                continue
            body = m.get("body")
            if isinstance(body, str) and body.strip() and item["sensitivity"] in ("normal", "personal"):
                item["body"] = body[:6000]
            out.append(item)
        return out

    # Images insérées d'un mail HTML (`cid:`), rendues par la page en data URL : 12 par mail,
    # 1 Mo chacune (en base64, un peu plus), seulement des formats que le volet affiche.
    MAIL_INLINE_IMAGE = re.compile(r"data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}")
    MAIL_INLINE_IMAGE_CHARS = 1_400_000

    def _mail_inline_images(self, raw: Any) -> dict[str, str]:
        out: dict[str, str] = {}
        for cid, data in (raw.items() if isinstance(raw, dict) else []):
            if len(out) >= 12:
                break
            if (isinstance(cid, str) and 0 < len(cid) <= 300 and not any(c.isspace() for c in cid)
                    and isinstance(data, str) and len(data) <= self.MAIL_INLINE_IMAGE_CHARS
                    and self.MAIL_INLINE_IMAGE.fullmatch(data)):
                out[cid.lower()] = data
        return out

    def mail_thread_api(self, conversation_id: str, *, rich: bool = False, calm: bool = False) -> list[dict]:
        """Les mails d'une conversation, du plus ancien au plus récent.
        La lecture riche affiche le corps complet, citations comprises."""
        out = []
        # En lecture riche, la page lit aussi les images insérées : un peu plus de temps.
        options: dict[str, Any] = {"rich": True, "timeout": 60} if rich else {}
        if calm:
            options["calm"] = True
        for m in self._mail_rpc("mailthread", conversationId=str(conversation_id), **options):
            item = self._mail_item(m)
            item["body"] = str(m.get("body") or "")[:20000]
            html = m.get("body_html")
            if rich and isinstance(html, str) and 0 < len(html) <= 250_000:
                item["body_html"] = html
                images = self._mail_inline_images(m.get("images"))
                if images:
                    item["images"] = images
            files = self._mail_files(m.get("files"))
            if files is not None:
                item["files"] = files
            reactions = self._mail_reactions(m.get("reaction_counts"))
            if reactions:
                item["reaction_counts"] = reactions
            out.append(item)
        return out
