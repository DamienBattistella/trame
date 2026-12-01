from __future__ import annotations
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
    MAIL_ACTIONS = ("read", "archive", "draft", "send")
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
        }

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
                         reply_all: bool = False, read: bool = True, expect: Optional[list] = None) -> dict:
        """Un geste sur un mail, fait DANS la page : le mail est vérifié (même conversation) avant,
        le résultat relu après. Lève ApiError (`reason` « uncertain » quand on ne peut pas prouver).
        expect : pour un envoi, les adresses que l'utilisateur a confirmées ; la page n'envoie
        que si le brouillon créé par Outlook est adressé exactement à elles."""
        if action not in self.MAIL_ACTIONS:
            raise ValueError(f"geste inconnu : {action}")
        args: dict = {"action": action, "id": str(message_id), "conversationId": str(conversation_id),
                      "text": str(text or ""), "all": bool(reply_all), "read": bool(read)}
        if action == "send":
            wanted = sorted({str(a or "").strip().lower() for a in (expect or [])} - {""})
            if not wanted or len(wanted) > self.MAIL_EXPECT_MAX or any(len(a) > 200 for a in wanted):
                raise ValueError("destinataires confirmés absents ou illisibles : rien n'est envoyé")
            args["expect"] = wanted
        res = self._mail_call("mailgesture", timeout=60, **args)
        out: dict = {"ok": True}
        if action == "read":
            out["read"] = res.get("read") is True
        if action in ("draft", "send"):
            out["to"] = [self._mail_who(p) for p in (res.get("to") if isinstance(res.get("to"), list) else [])[:30]]
            out["cc"] = [self._mail_who(p) for p in (res.get("cc") if isinstance(res.get("cc"), list) else [])[:30]]
        if action == "draft":
            link = str(res.get("web_link") or "")
            out["web_link"] = link[:2000] if re.match(r"^https://outlook\.(office365|office)\.com/", link) else ""
        if action == "send":
            out["sent"] = res.get("sent") is True
        return out

    def mail_list_api(self, top: int = 50) -> list[dict]:
        """Les derniers mails de la boîte de réception, lus DANS la page sur Graph avec le jeton
        que Teams a posé. Lève ApiError (avec `reason`) si Graph n'est pas joignable ou refuse."""
        return [self._mail_item(m) for m in self._mail_rpc("maillist", top=int(top))]

    def mail_thread_api(self, conversation_id: str) -> list[dict]:
        """Les mails d'une conversation, du plus ancien au plus récent, chacun avec sa propre
        partie en texte (sans la citation des précédents)."""
        out = []
        for m in self._mail_rpc("mailthread", conversationId=str(conversation_id)):
            item = self._mail_item(m)
            item["body"] = str(m.get("body") or "")[:20000]
            out.append(item)
        return out
