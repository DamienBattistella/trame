import { useRef } from "react";
import { AlertTriangle, Loader2, Paperclip, Send } from "lucide-react";
import type { MailMessage, MailPerson } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadState } from "@/components/LoadState";
import { MailRichBody } from "@/components/MailRichBody";
import { humanSize } from "@/lib/attachments";
import { who } from "@/lib/mail";

export interface MailSendPreview {
  to: MailPerson[];
  cc: MailPerson[];
  bcc?: MailPerson[];
  subject?: string;
  html: string;
  images?: MailMessage["inlineImages"];
  /** Sans HTML : le texte simple. */
  text?: string;
}

/** La confirmation avant tout envoi de mail (réponse, transfert, brouillon) : à qui, quoi, et ce qui mérite un regard. */
export function MailSendDialog({ open, title, preview, files, warnings, blocked, loading, error = null, sending, onRetry, onCancel, onSend }: {
  open: boolean;
  title: string;
  /** null : pas encore lu, rien ne peut partir. */
  preview: MailSendPreview | null;
  files: { name: string; size: number }[];
  warnings: string[];
  /** Ce qui empêche l'envoi. */
  blocked?: string | null;
  loading: string;
  error?: string | null;
  sending: boolean;
  onRetry?: () => void;
  onCancel: () => void;
  onSend: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const lines = [...(blocked ? [blocked] : []), ...warnings];
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!sending && !o) onCancel(); }}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
        onOpenAutoFocus={(e) => { e.preventDefault(); cancel.current?.focus(); }}>
        <DialogHeader className="shrink-0 pr-6 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Le message sera envoyé immédiatement depuis ta boîte Outlook.</DialogDescription>
        </DialogHeader>
        <div role="region" aria-label="Aperçu du message" tabIndex={0}
          className="min-h-0 min-w-0 space-y-2 overflow-y-auto rounded-lg text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          {preview && ([["À", preview.to], ["Cc", preview.cc], ["Cci", preview.bcc ?? []]] as const).map(([label, people]) => people.length > 0 && (
            <p key={label}>
              <span className="text-muted-foreground">{label} : </span>
              {people.map((p) => (p.name && p.address ? `${p.name} <${p.address}>` : who(p))).join(", ")}
            </p>
          ))}
          {preview?.subject !== undefined && (
            <p><span className="text-muted-foreground">Objet : </span>{preview.subject || "(sans objet)"}</p>
          )}
          {files.length > 0 && (
            <p className="flex items-start gap-2">
              <Paperclip className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              {files.map((f) => (f.size ? `${f.name} (${humanSize(f.size)})` : f.name)).join(", ")}
            </p>
          )}
          {lines.map((line) => (
            <p key={line} className="flex items-start gap-2 text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {line}
            </p>
          ))}
          {preview ? (
            <div className="rounded-lg border bg-muted/40 px-4 py-3">
              <MailRichBody html={preview.html} images={preview.images} fallback={preview.text ? <p className="whitespace-pre-wrap">{preview.text}</p> : null} />
            </div>
          ) : <LoadState loading={loading} error={error} onRetry={onRetry} className="py-6" />}
        </div>
        <DialogFooter className="shrink-0">
          <Button ref={cancel} variant="outline" disabled={sending} onClick={onCancel}>Annuler</Button>
          <Button disabled={!preview || Boolean(blocked) || sending} onClick={onSend}>
            {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Envoyer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
