from __future__ import annotations
import base64
import binascii
import re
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

    MAIL_REASONS = ("no_graph_token", "forbidden", "expired", "uncertain", "recipients_changed")
    MAIL_ACTIONS = ("read", "archive", "delete", "flag", "draft", "send", "respond")
    # Réponse à une invitation : accepter, provisoire, refuser.
    MAIL_RESPONSES = ("accept", "tentative", "decline")
    # Une adresse de destinataire saisie (transfert) : même règle que la page.
    MAIL_ADDRESS = re.compile(r"[^@\s<>\"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+")
    MAIL_PHOTO = re.compile(r"data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}")
    MAIL_PHOTO_MAX = 300_000
    MAIL_SENSITIVITIES = ("normal", "personal", "private", "confidential")
    MAIL_EXPECT_MAX = 60
    _mail_me: Optional[dict] = None
    _mail_can_send: bool = False
    _mail_truncated: bool = False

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

    def _mail_call(self, op: str, timeout: float = 30, **args: Any) -> dict:
        res = self._rpc(op, timeout=timeout, **args)
        if not isinstance(res, dict) or not res.get("ok"):
            err = self.ApiError((res or {}).get("error") if isinstance(res, dict) else "réponse illisible de la page")
            reason = res.get("reason") if isinstance(res, dict) else None
            err.reason = reason if reason in self.MAIL_REASONS else "error"
            err.draft_left = isinstance(res, dict) and res.get("draft_left") is True
            raise err
        return res

    def _mail_rpc(self, op: str, **args: Any) -> list[dict]:
        if op == "mailthread":
            # Jusqu'à preuve du contraire : un fil dont la lecture échoue n'est pas « complet ».
            self._mail_truncated = True
        res = self._mail_call(op, **args)
        # Un /me en échec ne doit pas effacer une adresse déjà connue.
        if isinstance(res.get("me"), dict) and (me := self._mail_who(res["me"]))["address"]:
            self._mail_me = me
        if "can_send" in res:
            self._mail_can_send = res.get("can_send") is True
        if op == "mailthread":
            self._mail_truncated = res.get("truncated") is True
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
        """Le DERNIER fil lu était-il incomplet (plus de mails que la page n'en lit) ?"""
        return self._mail_truncated

    def mail_gesture_api(self, action: str, message_id: str, conversation_id: str, text: str = "",
                         reply_all: bool = False, read: bool = True, expect: Optional[list] = None,
                         files: Optional[list] = None, forward_to: Optional[list] = None, flagged: bool = True,
                         response: str = "", send_response: bool = True) -> dict:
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
        if action == "flag":
            args["flagged"] = bool(flagged)
        if action == "respond":
            if response not in self.MAIL_RESPONSES:
                raise ValueError("réponse à l'invitation inconnue : rien n'est fait")
            args["response"] = response
            args["sendResponse"] = bool(send_response)
            args["text"] = str(text or "")[:2000]
        if forward_to is not None:
            to = sorted({str(a or "").strip().lower() for a in forward_to} - {""})
            if action not in ("draft", "send") or not to or len(to) > 30 or not all(self.MAIL_ADDRESS.fullmatch(a) for a in to):
                raise ValueError("destinataires du transfert absents ou illisibles : rien n'est fait")
            args["forward"] = True
            args["to"] = to
        if action == "send":
            wanted = sorted({str(a or "").strip().lower() for a in (expect or [])} - {""})
            if not wanted or len(wanted) > self.MAIL_EXPECT_MAX or any(len(a) > 200 for a in wanted):
                raise ValueError("destinataires confirmés absents ou illisibles : rien n'est envoyé")
            args["expect"] = wanted
        if files and action in ("draft", "send"):
            args["files"] = [f.wire() for f in files]
        # Des fichiers à monter : jusqu'à 15 Mo, en morceaux pour les plus lourds.
        res = self._mail_call("mailgesture", timeout=180 if args.get("files") else 60, **args)
        out: dict = {"ok": True}
        if action == "read":
            out["read"] = res.get("read") is True
        if action == "flag":
            out["flagged"] = res.get("flagged") is True
        if action == "respond":
            out["response"] = r if (r := _one_line(res.get("response"), 20)) in ("accepted", "tentative", "declined") else ""
            if isinstance(res.get("response_requested"), bool):
                out["response_requested"] = res["response_requested"]
        if action in ("draft", "send"):
            out["to"] = [self._mail_who(p) for p in (res.get("to") if isinstance(res.get("to"), list) else [])[:30]]
            out["cc"] = [self._mail_who(p) for p in (res.get("cc") if isinstance(res.get("cc"), list) else [])[:30]]
        if action == "draft":
            link = str(res.get("web_link") or "")
            out["web_link"] = link[:2000] if re.match(r"^https://outlook\.(office365\.com|office\.com|cloud\.microsoft)/", link) else ""
        if action == "send":
            out["sent"] = res.get("sent") is True
        if args.get("files"):
            out["files"] = [_one_line(n, 255) for n in (res.get("files") if isinstance(res.get("files"), list) else [])[:3]]
        return out

    MAIL_ATTACHMENT_KINDS = ("file", "item", "reference")
    MAIL_ATTACHMENT_MAX = 10 * 1024 * 1024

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

    # Les dossiers lisibles : noms bien connus de Graph, plus « starred » (mails avec indicateur,
    # tous dossiers) et « all » (toute la boîte). Les compteurs ne portent que sur les vrais dossiers.
    MAIL_FOLDERS = ("inbox", "starred", "drafts", "sentitems", "all", "junkemail", "archive", "deleteditems")
    MAIL_COUNTED = ("inbox", "drafts", "sentitems", "junkemail", "archive", "deleteditems")

    def mail_list_api(self, top: int = 50, folder: str = "inbox") -> list[dict]:
        """Les derniers mails d'un dossier (la boîte de réception par défaut), lus DANS la page sur
        Graph. Lève ApiError (avec `reason`) si Graph n'est pas joignable ou refuse."""
        if folder not in self.MAIL_FOLDERS:
            raise ValueError(f"dossier de mails inconnu : {folder}")
        if folder == "inbox":
            return [self._mail_item(m) for m in self._mail_rpc("maillist", top=int(top))]
        return [self._mail_item(m) for m in self._mail_rpc("maillist", top=int(top), folder=folder)]

    def mail_folders_api(self) -> dict[str, dict]:
        """Non lus et total de chaque dossier, lus dans la page. Un dossier illisible est absent."""
        res = self._mail_call("mailfolders", timeout=20)
        raw = res.get("folders")
        out: dict[str, dict] = {}
        count = lambda v: v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 10_000_000 else None  # noqa: E731
        for name in self.MAIL_COUNTED:
            v = raw.get(name) if isinstance(raw, dict) else None
            if isinstance(v, dict) and (unread := count(v.get("unread"))) is not None and (total := count(v.get("total"))) is not None:
                out[name] = {"unread": unread, "total": total}
        return out

    MAIL_SEARCH_MAX = 15

    def mail_search_api(self, query: str, top: int = 10, bodies: int = 4) -> list[dict]:
        """Les mails de TOUTE la boîte (reçus, envoyés, archivés) que la recherche d'Outlook trouve
        pour `query`, lus dans la page. Le texte propre (sans citation) n'est rendu que pour
        quelques mails ouverts (normal, personnel). Brouillons écartés. Lève ApiError."""
        q = _one_line(query, 200)
        if not q:
            return []
        out = []
        for m in self._mail_rpc("mailsearch", query=q, top=max(1, min(self.MAIL_SEARCH_MAX, int(top))),
                                bodies=max(0, min(6, int(bodies)))):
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

    def mail_thread_api(self, conversation_id: str, *, rich: bool = False) -> list[dict]:
        """Les mails d'une conversation, du plus ancien au plus récent, sans la citation
        des précédents. Le HTML est réservé aux lectures avec rich=True."""
        out = []
        # En lecture riche, la page lit aussi les images insérées : un peu plus de temps.
        options: dict[str, Any] = {"rich": True, "timeout": 60} if rich else {}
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
            out.append(item)
        return out
