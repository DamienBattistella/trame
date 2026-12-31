import { useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { MailDraft, MailMessage, MailPerson } from "@/types";
import { Button } from "@/components/ui/button";
import { MailSendDialog } from "@/components/MailSendDialog";
import { gestureFailure } from "@/lib/mail";
import { sendCheck } from "@/lib/mailDraftEdit";

/** Envois que rien n'a prouvés : le brouillon est peut-être parti, il faut relire le fil avant de recommencer. */
const unproven = new Set<string>();

/**
 * Envoyer un brouillon Outlook. La fenêtre montre le brouillon relu à l'instant dans Outlook, et
 * seule cette version part : changé entre-temps, rien n'est envoyé. Jamais rejoué.
 */
export function MailDraftSend({ trame, message, conversationId, me, canSend, onReread, onSent }: {
  trame: Trame;
  message: MailMessage;
  conversationId: string;
  me: MailPerson | null;
  canSend: boolean;
  /** Relit le fil ; null si la lecture a échoué. */
  onReread: () => Promise<MailMessage[] | null>;
  onSent: (draft: MailDraft) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<MailDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"idle" | "send" | "reread">("idle");
  const [doubtful, setDoubtful] = useState(() => unproven.has(message.id));
  const reading = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const read = async () => {
    const mine = ++reading.current;
    setDraft(null);
    setError(null);
    const res = await trame.mailDraftOpen(message.id, conversationId);
    if (!mounted.current || mine !== reading.current) return;
    if (res.ok) setDraft(res.draft);
    else setError(res.error);
  };
  const send = async () => {
    if (!draft || busy !== "idle") return;
    setBusy("send");
    const res = await trame.mailDraftSend(draft);
    if (res.ok) {
      onSent(draft);
    } else {
      const f = gestureFailure("send", res, trame.mailSource);
      toast.error(f.title, { description: f.description, duration: 12000 });
      if (f.disarm) unproven.add(message.id);
    }
    if (!mounted.current) return;
    setBusy("idle");
    setOpen(false);
    if (!res.ok) setDoubtful(unproven.has(message.id));
  };
  const reread = async () => {
    setBusy("reread");
    const fresh = await onReread();
    if (fresh) unproven.delete(message.id);
    else toast.error("Relecture impossible", { description: "Réessaie dans un instant, ou vérifie dans Outlook." });
    if (!mounted.current) return;
    setBusy("idle");
    setDoubtful(!fresh);
  };

  if (doubtful)
    return (
      <Button size="sm" variant="outline" className="rounded-full" disabled={busy !== "idle"} onClick={() => void reread()}
        title="Envoi non confirmé : le mail est peut-être parti. Vérifie Éléments envoyés dans Outlook.">
        {busy === "reread" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Envoi non confirmé · Relire
      </Button>
    );
  const check = draft && sendCheck(draft, me);
  return (
    <>
      <Button size="sm" className="shrink-0 rounded-full" disabled={!canSend}
        title={canSend ? undefined : "Le jeton d'Outlook web n'a pas le droit d'envoyer un mail : envoie ce brouillon depuis Outlook."}
        onClick={() => { setOpen(true); void read(); }}>
        <Send className="size-4" /> Envoyer…
      </Button>
      <MailSendDialog
        open={open}
        title="Envoyer ce brouillon ?"
        preview={draft && { ...draft, html: draft.bodyHtml, images: message.inlineImages }}
        files={draft?.files ?? []}
        warnings={check?.warnings ?? []}
        blocked={check?.blocked}
        loading="Lecture du brouillon…"
        error={error}
        sending={busy === "send"}
        onRetry={() => void read()}
        onCancel={() => { reading.current++; setOpen(false); }}
        onSend={() => void send()}
      />
    </>
  );
}
