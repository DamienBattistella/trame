import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Paperclip, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { MailDraft, MailMessage, MailPerson } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadState } from "@/components/LoadState";
import { MailRichBody } from "@/components/MailRichBody";
import { humanSize } from "@/lib/attachments";
import { gestureFailure, who } from "@/lib/mail";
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
  const cancel = useRef<HTMLButtonElement>(null);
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
      <Dialog open={open} onOpenChange={(o) => { if (busy === "idle" && !o) { reading.current++; setOpen(false); } }}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
          onOpenAutoFocus={(e) => { e.preventDefault(); cancel.current?.focus(); }}>
          <DialogHeader className="shrink-0 pr-6 text-left">
            <DialogTitle>Envoyer ce mail ?</DialogTitle>
            <DialogDescription>Il sera envoyé immédiatement depuis ta boîte Outlook.</DialogDescription>
          </DialogHeader>
          <div role="region" aria-label="Aperçu du mail" tabIndex={0}
            className="min-h-0 min-w-0 space-y-2 overflow-y-auto rounded-lg text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {!draft && <LoadState loading="Lecture du brouillon…" error={error} onRetry={() => void read()} className="py-6" />}
            {draft && check && (
              <>
                {([["À", draft.to], ["Cc", draft.cc], ["Cci", draft.bcc]] as const).map(([label, people]) => people.length > 0 && (
                  <p key={label}>
                    <span className="text-muted-foreground">{label} : </span>
                    {people.map((p) => (p.name && p.address ? `${p.name} <${p.address}>` : who(p))).join(", ")}
                  </p>
                ))}
                <p><span className="text-muted-foreground">Objet : </span>{draft.subject || "(sans objet)"}</p>
                {Boolean(draft.files?.length) && (
                  <p className="flex items-start gap-2">
                    <Paperclip className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    {draft.files!.map((f) => (f.size ? `${f.name} (${humanSize(f.size)})` : f.name)).join(", ")}
                  </p>
                )}
                {[...(check.blocked ? [check.blocked] : []), ...check.warnings].map((line) => (
                  <p key={line} className="flex items-start gap-2 text-destructive">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {line}
                  </p>
                ))}
                <div className="rounded-lg border bg-muted/40 px-4 py-3">
                  <MailRichBody html={draft.bodyHtml} images={message.inlineImages} fallback={<p className="whitespace-pre-wrap">{draft.text}</p>} />
                </div>
              </>
            )}
          </div>
          <DialogFooter className="shrink-0">
            <Button ref={cancel} variant="outline" disabled={busy !== "idle"} onClick={() => { reading.current++; setOpen(false); }}>Annuler</Button>
            <Button disabled={!check || Boolean(check.blocked) || busy !== "idle"} onClick={() => void send()}>
              {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} {busy === "send" ? "Envoi…" : "Envoyer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
