import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FileText, Loader2, Paperclip, Save, X } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { MailDraft } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ComposerTextarea } from "@/components/ComposerTextarea";
import { IconAction } from "@/components/IconAction";
import { LoadState } from "@/components/LoadState";
import { PendingFiles } from "@/components/PendingFiles";
import { replyComposerSurface, replyProposalTextarea } from "@/components/ReplyProposal";
import { addFiles, humanSize, limitsText, OUTLOOK_WEB_LIMITS, pastedFiles } from "@/lib/attachments";
import { draftChanges, draftForm, keptFiles, rebaseForm, type DraftForm } from "@/lib/mailDraftEdit";
import { cn } from "@/lib/utils";

type Editing = { draft: MailDraft; form: DraftForm };
/** Les brouillons en cours de modification : gardés quand on change de fil ou de section ; null, pas encore lu. */
const editing = new Map<string, Editing | null>();
export const isEditingDraft = (id: string) => editing.has(id);

const FIELDS = [
  { key: "to", label: "À" },
  { key: "cc", label: "Cc" },
  { key: "bcc", label: "Cci" },
  { key: "subject", label: "Objet" },
] as const;

/**
 * Modifier un brouillon Outlook sur place. Le texte seul se modifie : la signature et l'échange cité
 * restent tels quels. L'enregistrement attend la preuve d'Outlook ; un refus garde la saisie.
 */
export function MailDraftEditor({ trame, messageId, conversationId, onClose, onSaved }: {
  trame: Trame;
  messageId: string;
  conversationId: string;
  onClose: () => void;
  onSaved: (draft: MailDraft) => void;
}) {
  const [state, setStateOnly] = useState<Editing | null>(() => editing.get(messageId) ?? null);
  const current = useRef(state);
  const mounted = useRef(true);
  const setState = (next: Editing) => {
    current.current = next;
    editing.set(messageId, next);
    if (mounted.current) setStateOnly(next);
  };
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const open = async () => {
    setError(null);
    const res = await trame.mailDraftOpen(messageId, conversationId);
    if (!editing.has(messageId)) return; // abandonné pendant la lecture
    if (res.ok) setState({ draft: res.draft, form: draftForm(res.draft) });
    else if (mounted.current) setError(res.error);
  };
  useEffect(() => {
    mounted.current = true;
    if (!editing.has(messageId)) editing.set(messageId, null);
    if (!current.current) void open();
    return () => { mounted.current = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    editing.delete(messageId);
    onClose();
  };
  if (!state) return <LoadState loading="Lecture du brouillon…" error={error} onRetry={() => void open()} className="py-6" />;

  const { draft, form } = state;
  const { changes, invalid, dirty } = draftChanges(draft, form);
  const set = (patch: Partial<DraftForm>) => {
    const now = current.current;
    if (now) setState({ ...now, form: { ...now.form, ...patch } });
  };
  const attach = async (picked: File[]) => {
    if (!picked.length || saving) return;
    const res = await addFiles(current.current?.form.files ?? [], picked, OUTLOOK_WEB_LIMITS);
    if (!editing.has(messageId)) return;
    set({ files: res.files });
    if (res.refused.length) toast.error("Fichier refusé", { description: `${res.refused.join(" ; ")}. Accepté : ${limitsText(OUTLOOK_WEB_LIMITS)}.` });
  };
  const save = async () => {
    if (!dirty || invalid.length || saving) return;
    setSaving(true);
    const res = await trame.mailDraftSave(draft, changes, form.files, form.removed);
    if (res.ok) {
      editing.delete(messageId);
      if (mounted.current) onClose();
      onSaved(res.draft);
      return;
    }
    // Changé dans Outlook, ou enregistré en partie : relu, la saisie reste par-dessus.
    const fresh = await trame.mailDraftOpen(messageId, draft.conversationId);
    if (fresh.ok) setState({ draft: fresh.draft, form: rebaseForm(form, draft, fresh.draft) });
    if (mounted.current) setSaving(false);
    toast.error("Enregistrement impossible", { description: `${res.error} Ta saisie est gardée.`, duration: 12000 });
  };
  const kept = keptFiles(draft, form);

  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault(); }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void attach(Array.from(e.dataTransfer.files));
      }}
    >
      {FIELDS.map(({ key, label }) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <span className="w-10 shrink-0 text-muted-foreground">{label}</span>
          <Input value={form[key]} onChange={(e) => set({ [key]: e.target.value })} disabled={saving} className="h-8"
            placeholder={key === "subject" ? undefined : "adresse@exemple.fr, autre@exemple.fr"} maxLength={key === "subject" ? 255 : undefined} />
        </label>
      ))}
      {invalid.length > 0 && <p role="alert" className="text-xs text-destructive">Pas une adresse : {invalid.join(", ")}</p>}
      <div className={replyComposerSurface}>
        <ComposerTextarea
          value={form.text}
          emojiTone={trame.emojiTone}
          rows={6}
          autoFocus
          maxLength={20000}
          readOnly={saving}
          aria-label="Texte du brouillon"
          className={cn(replyProposalTextarea, "max-h-[60dvh]")}
          onValueChange={(text) => set({ text })}
          onPaste={(e) => {
            const picked = pastedFiles(e.clipboardData);
            if (!picked.length) return;
            e.preventDefault();
            void attach(picked);
          }}
        />
        {kept.length > 0 && (
          <ul aria-label="Pièces jointes du brouillon" className="flex flex-wrap gap-1.5 px-2.5 pb-1.5">
            {kept.map((f) => (
              <li key={f.id} className="flex max-w-64 items-center gap-1.5 rounded-full border bg-muted/50 py-0.5 pr-0.5 pl-2.5 text-xs">
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate" title={f.name}>{f.name}</span>
                {f.size > 0 && <span className="shrink-0 text-muted-foreground tabular-nums">{humanSize(f.size)}</span>}
                <IconAction size="sm" label={`Retirer ${f.name}`} disabled={saving} onClick={() => set({ removed: [...form.removed, f.id] })}><X /></IconAction>
              </li>
            ))}
          </ul>
        )}
        <PendingFiles files={form.files} disabled={saving} onRemove={(id) => set({ files: form.files.filter((f) => f.id !== id) })} />
        <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
          <input ref={picker} type="file" multiple hidden onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            void attach(picked);
          }} />
          <IconAction label="Joindre un fichier" hint={`Joindre un fichier, ou Ctrl+V d'une capture. ${limitsText(OUTLOOK_WEB_LIMITS)}`}
            disabled={saving} onClick={() => picker.current?.click()}><Paperclip /></IconAction>
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" className="rounded-full" disabled={saving} onClick={close}>Annuler</Button>
            <Button size="sm" className="rounded-full" disabled={!dirty || invalid.length > 0 || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} {saving ? "Enregistrement…" : "Enregistrer"}
            </Button>
          </div>
        </div>
      </div>
      {draft.formattingLost && changes.text !== undefined && (
        <p role="status" className="flex items-start gap-2 text-xs text-muted-foreground">
          <AlertTriangle className="mt-px size-3.5 shrink-0 text-warning" aria-hidden /> Ce texte contient une image ou un tableau : enregistrer ta modification les retire. Pour les garder, modifie-le dans Outlook.
        </p>
      )}
      {(draft.signature || draft.quote) && (
        <p className="text-xs text-muted-foreground">
          {draft.signature && draft.quote ? "La signature et l'échange cité restent" : draft.signature ? "La signature reste" : "L'échange cité reste"} sous ton texte.
        </p>
      )}
    </div>
  );
}
