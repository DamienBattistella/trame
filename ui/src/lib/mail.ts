import type { MailMessage, MailPerson } from "../types.ts";

/** Ce qu'on peut faire quand Graph n'a pas répondu, selon la raison donnée par la page. */
export function mailHint(f: { status?: number; code?: string }): string {
  if (f.status === 501) return "Le pilote Teams actif ne sait pas lire les mails : il faut « Teams intégré ».";
  if (f.code === "not_ready") return "La fenêtre Teams de Trame démarre encore.";
  if (f.code === "no_graph_token" || f.code === "expired")
    return "Trame ne lit les mails qu'avec un jeton Graph que Teams a lui-même obtenu dans sa fenêtre, et il n'y en a pas pour l'instant. Le diagnostic (Réglages › Avancé › Diagnostic Teams, token_grants) montre les jetons que Teams a posés.";
  if (f.code === "forbidden")
    return "Le jeton que Teams obtient ne donne pas ce droit sur ce compte. Il faudra passer par Outlook web (voir docs/outlook-mails.md).";
  return "Réessaie dans un instant.";
}

/** La boîte n'est pas lisible pour l'instant mais le sera sans rien faire : on attend, puis on relit. */
export const mailWaiting = (code?: string) => code === "no_graph_token" || code === "expired" || code === "not_ready";
/** Ce qu'on attend, dit à l'utilisateur pendant cette attente. */
export const waitingLine = (code?: string) =>
  code === "not_ready"
    ? "Trame relira la boîte dès que la fenêtre Teams sera prête."
    : "Trame relira la boîte dès que Teams aura posé un jeton Graph.";

export const domainOf = (address: string) => address.split("@")[1]?.toLowerCase() ?? "";
export const samePerson = (a: MailPerson, b: MailPerson | null) =>
  Boolean(b?.address) && a.address.toLowerCase() === b!.address.toLowerCase();
/**
 * Confidentiel ou privé : même règle que le moteur (mail_secret). Tout ce qui n'est pas
 * explicitement normal ou personnel compte comme secret, une valeur inconnue ou absente aussi.
 */
export const isSecret = (m: MailMessage) => m.sensitivity !== "normal" && m.sensitivity !== "personal";

/** Le mail auquel on répond : le dernier reçu de quelqu'un d'autre (ni brouillon, ni de moi). */
export function replyTarget(thread: MailMessage[], me: MailPerson | null): MailMessage | null {
  const theirs = thread.filter((m) => !m.draft && !samePerson(m.from, me));
  return theirs[theirs.length - 1] ?? null;
}

/**
 * La cible du brouillon ou de l'envoi : le mail auquel le moteur a répondu quand une proposition
 * est en cours (sinon le texte répondrait à un mail et partirait en réponse à un autre), à
 * défaut le dernier reçu.
 */
export function gestureTarget(thread: MailMessage[], me: MailPerson | null, proposedId: string | null): MailMessage | null {
  const proposed = proposedId ? thread.find((m) => m.id === proposedId && !m.draft) : undefined;
  return proposed ?? replyTarget(thread, me);
}

/**
 * Le fil chargé n'est montré que s'il est celui de la conversation ouverte : une lecture lente
 * qui aboutit après un changement de fil ne s'affiche pas sous le fil choisi ensuite.
 */
export const threadFor = <T extends { id: string }>(open: string | null, loaded: T | null): T | null =>
  loaded && open !== null && loaded.id === open ? loaded : null;

/**
 * Les destinataires de la réponse, comme Outlook les mettra : l'adresse de réponse (Reply-To)
 * quand le mail en porte une, sinon l'expéditeur ; avec « à tous », les autres sauf moi.
 */
export function replyRecipients(target: MailMessage, all: boolean, me: MailPerson | null): MailPerson[] {
  const seed = target.replyTo?.length ? target.replyTo : [target.from];
  const out: MailPerson[] = [];
  for (const p of seed) if (!out.some((q) => samePerson(q, p))) out.push(p);
  if (all) for (const p of [...target.to, ...target.cc]) if (!samePerson(p, me) && !out.some((q) => samePerson(q, p))) out.push(p);
  return out.filter((p) => p.address || p.name);
}

/** Les adresses confirmées avant un envoi, en minuscules et sans doublon : la page n'envoie à personne d'autre. */
export const expectedAddresses = (recipients: MailPerson[]): string[] => [
  ...new Set(recipients.map((p) => p.address.trim().toLowerCase()).filter(Boolean)),
];

/** Les destinataires hors de mon domaine (vide si mon adresse est inconnue). */
export function outsiders(recipients: MailPerson[], me: MailPerson | null): MailPerson[] {
  const mine = me?.address ? domainOf(me.address) : "";
  return mine ? recipients.filter((p) => p.address && domainOf(p.address) !== mine) : [];
}

/** Ce que l'utilisateur a confirmé dans la fenêtre d'envoi vaut-il toujours ? Même mail visé,
 *  mêmes adresses : sinon le fil a bougé sous la fenêtre et rien ne part. */
export function confirmationHolds(
  confirmed: { targetId: string; expect: string[] },
  targetId: string,
  expect: string[]
): boolean {
  if (confirmed.targetId !== targetId || confirmed.expect.length !== expect.length) return false;
  const now = new Set(expect);
  return confirmed.expect.every((a) => now.has(a));
}

/**
 * La demande de brouillon ou d'envoi est partie vers le moteur et sa réponse s'est perdue (pas de
 * statut, pas de code) : le mail existe peut-être. On le dit incertain, jamais « pas envoyé ».
 */
export function lostAnswer<R extends { ok: boolean; error?: string; status?: number; code?: string }>(
  action: string,
  res: R
): R | { ok: false; error: string; code: "uncertain" } {
  if (res.ok || (action !== "draft" && action !== "send") || res.status !== undefined || res.code) return res;
  return { ok: false, code: "uncertain", error: "Le moteur n'a pas répondu : vérifie Éléments envoyés et Brouillons avant de recommencer." };
}

/** Une pièce jointe annoncée dans le texte : Trame n'en joint pas, on prévient avant d'envoyer. */
export const announcesAttachment = (text: string) => /pi[eè]ces? jointes?|ci-joint|en pj\b|attached/i.test(text);

/**
 * Ce que l'interface dit et fait quand un brouillon ou un envoi échoue. `disarm` : l'envoi n'est
 * pas prouvé, il est peut-être parti, donc on ne laisse pas renvoyer le même texte avant d'avoir
 * relu le fil. Un envoi n'est jamais rejoué, et rien n'invite à réessayer à l'aveugle quand un
 * brouillon est resté dans Outlook ou que les destinataires ne sont pas ceux confirmés.
 */
export function gestureFailure(
  action: "draft" | "send",
  f: { error: string; status?: number; code?: string }
): { title: string; description: string; disarm: boolean } {
  if (f.code === "uncertain")
    return { title: action === "send" ? "Envoi non confirmé" : "Brouillon non confirmé", description: f.error, disarm: true };
  const title = action === "send" ? "Pas envoyé" : "Brouillon non déposé";
  // Un refus net (destinataires changés, brouillon resté dans Outlook) dit déjà quoi faire :
  // pas de « réessaie » à la suite, qui inviterait à empiler des brouillons.
  if (f.code === "recipients_changed" || f.code === "error") return { title, description: f.error, disarm: false };
  return { title, description: f.code ? `${f.error} ${mailHint(f)}` : f.error, disarm: false };
}
