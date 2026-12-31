import type { MailAttachment, MailDraft, MailPerson, PendingFile } from "@/types";
import { announcesAttachment, forwardAddresses, outsiders, who } from "./mail.ts";

/** Ce que l'utilisateur modifie sur un brouillon Outlook, tel qu'il le voit à l'écran. */
export interface DraftForm {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  /** Fichiers choisis, joints à l'enregistrement. */
  files: PendingFile[];
  /** Pièces jointes du brouillon à retirer à l'enregistrement (identifiants). */
  removed: string[];
}
/** Seuls les champs changés : un champ absent n'est pas touché dans Outlook. */
export type DraftChanges = Partial<{ to: string[]; cc: string[]; bcc: string[]; subject: string; text: string }>;

export const RECIPIENT_FIELDS = ["to", "cc", "bcc"] as const;
export type RecipientField = (typeof RECIPIENT_FIELDS)[number];
const TYPED = [...RECIPIENT_FIELDS, "subject", "text"] as const;

export const draftForm = (d: MailDraft): DraftForm => ({
  to: d.to.map((p) => p.address || p.name).join(", "),
  cc: d.cc.map((p) => p.address || p.name).join(", "),
  bcc: d.bcc.map((p) => p.address || p.name).join(", "),
  subject: d.subject,
  text: d.text,
  files: [],
  removed: [],
});

/** Les destinataires d'un champ, un par pastille ; ce qui n'est pas une adresse reste tel quel, à corriger. */
export function recipientTokens(value: string): string[] {
  const tokens = value.split(/[,;\n]+/).flatMap((part) => {
    const { valid, invalid } = forwardAddresses(part);
    return invalid.length ? [part.trim()] : valid;
  });
  return [...new Set(tokens.filter(Boolean))];
}

/** Un destinataire glissé d'un champ à l'autre, jamais en double à l'arrivée ; null : rien à changer. */
export function moveRecipient(form: DraftForm, from: RecipientField, token: string, to: RecipientField): Partial<DraftForm> | null {
  const source = recipientTokens(form[from]);
  if (from === to || !source.includes(token)) return null;
  return {
    [from]: source.filter((t) => t !== token).join(", "),
    [to]: [...new Set([...recipientTokens(form[to]), token])].join(", "),
  };
}

export function draftChanges(d: MailDraft, form: DraftForm): { changes: DraftChanges; invalid: string[]; dirty: boolean } {
  const base = draftForm(d);
  const changes: DraftChanges = {};
  const invalid: string[] = [];
  for (const field of RECIPIENT_FIELDS) {
    const typed = forwardAddresses(form[field]);
    const before = forwardAddresses(base[field]);
    // Un destinataire déjà illisible dans Outlook ne bloque pas les autres champs.
    if (form[field].trim() === base[field] || (!typed.invalid.length && !before.invalid.length && typed.valid.join() === before.valid.join())) continue;
    invalid.push(...typed.invalid);
    changes[field] = typed.valid;
  }
  if (form.subject.trim() !== base.subject) changes.subject = form.subject.trim();
  if (form.text.trim() !== base.text) changes.text = form.text.trim();
  return { changes, invalid, dirty: Object.keys(changes).length > 0 || form.files.length > 0 || form.removed.length > 0 };
}

/** Les pièces jointes déjà sur le brouillon et gardées. */
export const keptFiles = (d: MailDraft, form: DraftForm): MailAttachment[] => (d.files ?? []).filter((f) => !form.removed.includes(f.id));

/**
 * Le brouillon a été relu dans Outlook (il y avait changé, ou un enregistrement n'a pas abouti en
 * entier) : ce que l'utilisateur a modifié reste, le reste prend la version d'Outlook. Un fichier
 * déjà joint n'est pas joint deux fois.
 */
export function rebaseForm(form: DraftForm, before: MailDraft, fresh: MailDraft): DraftForm {
  const base = draftForm(before);
  const next = draftForm(fresh);
  for (const field of TYPED) if (form[field] !== base[field]) next[field] = form[field];
  const had = new Set((before.files ?? []).map((f) => f.id));
  const arrived = new Set((fresh.files ?? []).filter((f) => !had.has(f.id)).map((f) => f.name.toLowerCase()));
  next.files = form.files.filter((f) => !arrived.has(f.name.toLowerCase()));
  next.removed = form.removed.filter((id) => (fresh.files ?? []).some((f) => f.id === id));
  return next;
}

/** Avant d'envoyer un brouillon : ce qui l'empêche, et ce qu'il faut vérifier. */
export function sendCheck(d: MailDraft, me: MailPerson | null): { blocked: string | null; warnings: string[] } {
  const people = [...d.to, ...d.cc, ...d.bcc];
  const unreadable = people.filter((p) => forwardAddresses(p.address).valid.length !== 1);
  const outside = outsiders(people, me);
  return {
    blocked: !people.length ? "Aucun destinataire : ajoute-en un avec Modifier."
      : unreadable.length ? `Sans adresse lisible : ${unreadable.map(who).join(", ")}. Corrige avec Modifier.` : null,
    warnings: [
      ...(outside.length ? [`Hors de ton domaine : ${outside.map(who).join(", ")}`] : []),
      ...(d.subject.trim() ? [] : ["Ce mail n'a pas d'objet."]),
      ...(d.files && !d.files.length && announcesAttachment(d.text) ? ["Le texte annonce une pièce jointe, mais aucune n'est jointe."] : []),
    ],
  };
}
