import type { MailMessage, MailPerson } from "../types.ts";

/** Ce qu'on peut faire quand Graph n'a pas répondu, selon la raison donnée par la page. */
export function mailHint(f: { status?: number; code?: string }): string {
  if (f.status === 501) return "Le pilote Teams actif ne sait pas lire les mails : il faut « Teams intégré ».";
  if (f.code === "no_graph_token" || f.code === "expired")
    return "Trame ne lit les mails qu'avec un jeton Graph que Teams a lui-même obtenu dans sa fenêtre, et il n'y en a pas pour l'instant. Le diagnostic (Réglages › Avancé › Diagnostic Teams, token_grants) montre les jetons que Teams a posés.";
  if (f.code === "forbidden")
    return "Le jeton que Teams obtient ne donne pas ce droit sur ce compte. Il faudra passer par Outlook web (voir docs/outlook-mails.md).";
  return "Réessaie dans un instant.";
}

export const domainOf = (address: string) => address.split("@")[1]?.toLowerCase() ?? "";
export const samePerson = (a: MailPerson, b: MailPerson | null) =>
  Boolean(b?.address) && a.address.toLowerCase() === b!.address.toLowerCase();
export const isSecret = (m: MailMessage) => m.sensitivity === "confidential" || m.sensitivity === "private";

/** Le mail auquel on répond : le dernier reçu de quelqu'un d'autre (ni brouillon, ni de moi). */
export function replyTarget(thread: MailMessage[], me: MailPerson | null): MailMessage | null {
  const theirs = thread.filter((m) => !m.draft && !samePerson(m.from, me));
  return theirs[theirs.length - 1] ?? null;
}

/** Les destinataires de la réponse, comme Outlook les mettra : l'expéditeur, et avec « à tous » les autres sauf moi. */
export function replyRecipients(target: MailMessage, all: boolean, me: MailPerson | null): MailPerson[] {
  const out: MailPerson[] = [target.from];
  if (all) for (const p of [...target.to, ...target.cc]) if (!samePerson(p, me) && !out.some((q) => samePerson(q, p))) out.push(p);
  return out.filter((p) => p.address || p.name);
}

/** Les destinataires hors de mon domaine (vide si mon adresse est inconnue). */
export function outsiders(recipients: MailPerson[], me: MailPerson | null): MailPerson[] {
  const mine = me?.address ? domainOf(me.address) : "";
  return mine ? recipients.filter((p) => p.address && domainOf(p.address) !== mine) : [];
}

/** Une pièce jointe annoncée dans le texte : Trame n'en joint pas, on prévient avant d'envoyer. */
export const announcesAttachment = (text: string) => /pi[eè]ces? jointes?|ci-joint|en pj\b|attached/i.test(text);
