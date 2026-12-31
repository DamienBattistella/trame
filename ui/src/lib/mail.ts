import { MAIL_REACTIONS, type MailFocus, type MailFolder, type MailFolderCounts, type MailMessage, type MailPerson, type MailReactionKey, type MailSource, type ReactionCount } from "../types.ts";
import type { TextLink } from "./linkify.ts";

export const mailNeedsOutlookSignIn = (code?: string) => code === "no_graph_token" || code === "expired";

/** Ce qu'on peut faire selon la réponse de la source des mails. */
export function mailHint(f: { status?: number; code?: string }, source: MailSource = "teams"): string {
  if (f.code === "throttled") return "Outlook reçoit trop de demandes : réessaie dans un instant.";
  if (source === "outlook") {
    if (mailNeedsOutlookSignIn(f.code)) return "Connecte-toi dans la fenêtre Outlook de Trame.";
    if (f.code === "not_ready") return "Outlook démarre dans Trame.";
    if (f.code === "forbidden") return "Outlook refuse cette action pour ton compte.";
  }
  // Un geste que la voie B (Outlook web) n'a pas encore : le message du moteur dit déjà quoi faire.
  if (f.code === "voie_b_read_only") return "";
  if (f.status === 501) return "Le pilote Teams actif ne sait pas lire les mails : il faut « Teams intégré ».";
  if (f.code === "not_ready") return "La fenêtre Teams de Trame démarre encore.";
  if (f.code === "no_graph_token" || f.code === "expired")
    return "Trame ne lit les mails qu'avec un jeton Graph que Teams a lui-même obtenu dans sa fenêtre, et il n'y en a pas pour l'instant. Le diagnostic (Réglages › Avancé › Diagnostic Teams, token_grants) montre les jetons que Teams a posés.";
  if (f.code === "forbidden")
    return "Le jeton que Teams obtient ne donne pas ce droit sur ce compte. Il faudra passer par Outlook web (voir docs/outlook-mails.md).";
  return "Réessaie dans un instant.";
}

/** La boîte n'est pas lisible pour l'instant mais le sera sans rien faire : on attend, puis on relit. */
export const mailWaiting = (code?: string) => mailNeedsOutlookSignIn(code) || code === "not_ready";
/**
 * Une lecture ratée qui passera sans rien faire (Outlook saturé, réseau, délai dépassé) : Trame la
 * refait seule. Un refus net (droit, dossier inconnu, pilote) reste affiché tout de suite.
 */
export const mailTransient = (f: { status?: number; code?: string }) =>
  f.code === "throttled" || ((!f.code || f.code === "error") && (f.status === undefined || [502, 503, 504].includes(f.status)));
/** Échecs de suite avant d'en parler. */
export const MAIL_QUIET_TRIES = 3;
const MAIL_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
/** L'attente avant de refaire une lecture ratée `attempts` fois de suite. */
export const mailRetryDelay = (attempts: number) => MAIL_RETRY_MS[Math.min(Math.max(attempts, 1), MAIL_RETRY_MS.length) - 1];
/**
 * Ce que l'écran dit d'une lecture ratée : `quiet` rien (la liste reste, ou « Lecture… »), `note`
 * une ligne discrète (Outlook saturé, la liste affichée date), `alert` le bandeau.
 */
export function mailFailureView(f: { status?: number; code?: string; attempts?: number }, shown: boolean): "quiet" | "note" | "alert" {
  if (!mailTransient(f)) return "alert";
  if ((f.attempts ?? 1) < MAIL_QUIET_TRIES) return "quiet";
  return f.code === "throttled" && shown ? "note" : "alert";
}
/** Ce qu'on attend, dit à l'utilisateur pendant cette attente. */
export const waitingLine = (code?: string, source: MailSource = "teams") =>
  source === "outlook"
    ? "Trame relira la boîte dès qu’Outlook sera disponible."
    : code === "not_ready"
    ? "Trame relira la boîte dès que la fenêtre Teams sera prête."
    : "Trame relira la boîte dès que Teams aura posé un jeton Graph.";

export const domainOf = (address: string) => address.split("@")[1]?.toLowerCase() ?? "";
export const samePerson = (a: MailPerson, b: MailPerson | null) =>
  Boolean(b?.address) && a.address.toLowerCase() === b!.address.toLowerCase();
export const fullDate = (date: Date | null) =>
  date ? date.toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
export const who = (person: MailPerson) => person.name || person.address || "Inconnu";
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

/** Ordre de lecture d'un fil de mails : le dernier mail en haut, puis l'historique en descendant. */
export const mailThreadNewestFirst = <T>(messages: readonly T[]): T[] => [...messages].reverse();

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

/** Une adresse de destinataire saisie : même règle que le moteur et la page Outlook. */
const ADDRESS = /^[^@\s<>"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;

/**
 * Les destinataires d'un transfert, tels que saisis : séparés par virgule, point-virgule ou
 * espace, « Nom <adresse> » accepté. `valid` en minuscules et sans doublon ; `invalid` : ce qui
 * n'est pas une adresse (rien ne part tant qu'il en reste).
 */
export function forwardAddresses(input: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const bare = input.replace(/[^<>,;]*<([^<>]*)>/g, " $1 ");
  for (const part of bare.split(/[\s,;]+/)) {
    const a = part.trim().toLowerCase();
    if (!a) continue;
    if (!ADDRESS.test(a)) invalid.push(part.trim());
    else if (!valid.includes(a)) valid.push(a);
  }
  return { valid, invalid };
}

/** Le mail à transférer : le dernier du fil qui n'est pas un brouillon (le mien compris). */
export const forwardTarget = (thread: MailMessage[]): MailMessage | null =>
  [...thread].reverse().find((m) => !m.draft) ?? null;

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
  f: { error: string; status?: number; code?: string },
  source: MailSource = "teams"
): { title: string; description: string; disarm: boolean } {
  if (f.code === "uncertain")
    return { title: action === "send" ? "Envoi non confirmé" : "Brouillon non confirmé", description: f.error, disarm: true };
  const title = action === "send" ? "Pas envoyé" : "Brouillon non déposé";
  // Un refus net (destinataires changés, brouillon resté dans Outlook) dit déjà quoi faire :
  // pas de « réessaie » à la suite, qui inviterait à empiler des brouillons.
  if (f.code === "recipients_changed" || f.code === "error") return { title, description: f.error, disarm: false };
  return { title, description: f.code ? `${f.error} ${mailHint(f, source)}` : f.error, disarm: false };
}

/**
 * Le corps d'un mail tel qu'Exchange le convertit en texte, rendu lisible. La conversion écrit
 * chaque image `[https://…]`, `[cid:…]` ou `[texte-alternatif]`, chaque lien `texte<https://…>`
 * ou `[texte](https://…)<https://…>` : on retire les images, le texte d'un lien devient cliquable
 * quand il est distinct, sinon l'adresse devient une pastille courte (le domaine). Une adresse en
 * clair très longue est raccourcie de même ; un lien Safe Links mène à l'adresse qu'il protège.
 * `legal` : la clause de confidentialité en fin de mail, à montrer repliée.
 */
export function mailBody(raw: string): { text: string; links: TextLink[]; legal: string } {
  const links: TextLink[] = [];
  const target = (url: string): string | null => {
    const u = unwrapSafeLink(url);
    try {
      const p = new URL(u);
      return p.protocol === "http:" || p.protocol === "https:" ? u : null;
    } catch {
      return null;
    }
  };
  const chip = (url: string): string => {
    const t = target(url);
    if (!t) return "";
    const host = new URL(t).hostname.replace(/^www\./, "");
    links.push({ text: host, url: t });
    return host;
  };
  const same = (a: string, b: string) => a.replace(/\/$/, "").toLowerCase() === b.replace(/\/$/, "").toLowerCase();
  const all = raw
    .replace(/\r\n?/g, "\n")
    // Images : retirées, y compris quand elles sont elles-mêmes un lien (`[https://img]<https://…>`),
    // avec les espaces qui les séparaient du texte (signatures : « [cid:…]  +33 6… »).
    .replace(/\[(?:https?:\/\/|cid:)[^\]\s]*\](?:<[^>\s]+>)?[ \t]*/gi, "")
    // Image sans adresse, nommée par son texte alternatif : « [dont-print-email-small-green] ».
    // Minuscules et au moins trois mots liés : « [Jira] » ou « [ALL-156] » restent.
    .replace(/\[[a-z0-9]+(?:[-_][a-z0-9]+){2,}\][ \t]*/g, "")
    // Liens, en une seule passe pour qu'ils restent dans l'ordre du texte (linkify les retrouve
    // dans cet ordre) : `[texte](adresse)<suivi>`, `texte<adresse>` (adresse identique au texte qui
    // la précède, ou mailto : disparaît), adresse en clair interminable.
    .replace(
      /\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]+)\)(?:<[^>\s]+>)?|(\S*?)[ \t]?<((?:https?|mailto):[^>\s]+)>|(?<![\p{L}\p{N}_])https?:\/\/[^\s<>"]{80,}/giu,
      (whole: string, label?: string, labelUrl?: string, before?: string, url?: string) => {
        if (label !== undefined && labelUrl !== undefined) {
          const t = target(labelUrl);
          if (t && !same(label, t)) links.push({ text: label, url: t });
          return t && same(label, t) ? t : label;
        }
        if (url === undefined) return chip(whole) || whole;
        const b = before ?? "";
        if (/^mailto:/i.test(url)) return b;
        const t = target(url);
        if (!t || same(b, t) || same(b, url)) return b;
        return `${b} ${chip(t)}`;
      }
    )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Clause de confidentialité ou rappel écologique en fin de mail : un dernier paragraphe qui commence ainsi.
  const legalAt = all.search(LEGAL_RE);
  if (legalAt > 0 && all.length - legalAt < 3000)
    return { text: all.slice(0, legalAt).trim(), links, legal: all.slice(legalAt).trim() };
  return { text: all, links, legal: "" };
}

const LEGAL_START =
  "(?:Clause de non-responsabilit|Avertissement de confidentialit|Ce (?:courrier|courriel|message|mail|e-mail)[^\n]{0,60}(?:confidenti|pi[eè]ces? jointes?)|Disclaimer|Confidentiality notice|This (?:e-?mail|message)[^\n]{0,60}(?:confidential|attachments)|Veuillez tenir compte de l.environnement|Please consider the environment)";
const LEGAL_RE = new RegExp(`(?<=^|\\n\\n)${LEGAL_START}`, "i");
const LEGAL_HEAD = new RegExp(`^${LEGAL_START}`, "i");
/** Le texte commence-t-il comme une clause de confidentialité ou un rappel écologique ? */
export const isLegalStart = (text: string): boolean => LEGAL_HEAD.test(text.trim());

/** Lien Safe Links (`*.safelinks.protection.outlook.com/?url=…`) : l'adresse qu'il protège. */
export function unwrapSafeLink(url: string): string {
  try {
    const u = new URL(url);
    if (/\.safelinks\.protection\.outlook\.com$/i.test(u.hostname)) {
      const inner = u.searchParams.get("url");
      if (inner && /^https?:\/\//i.test(inner)) return inner;
    }
  } catch {}
  return url;
}

/** Aperçu d'un mail dans la liste : le corps nettoyé sur une ligne, sans image coupée en fin
 *  d'aperçu (« … [https://img.ex ») ni ligne de séparation. */
export const mailPreview = (preview: string): string =>
  mailBody(preview.replace(/\[(?:https?:\/\/|cid:)[^\]\s]*$/i, "")).text
    // Lignes de séparation (« ______ », « ------ ») : du bruit dans une ligne d'aperçu.
    .replace(/[_=\-–—*~]{5,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Minuscules, sans accents : « Réunion » se trouve en tapant « reunion ». */
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/**
 * Le mail répond-il à la recherche ? Chaque mot tapé doit se trouver dans l'objet, l'expéditeur
 * (nom ou adresse) ou l'aperçu. Une recherche vide garde tout. Rien n'est demandé à Outlook :
 * on filtre la boîte déjà lue.
 */
export function mailMatches(m: MailMessage, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(`${m.subject} ${m.from.name} ${m.from.address} ${m.preview}`);
  return words.every((w) => hay.includes(w));
}

/**
 * Le nom du fichier .eml d'un mail : « 2026-12-04 Objet du mail.eml ». Les caractères que
 * Windows refuse dans un nom de fichier sont remplacés, la longueur est bornée.
 */
export function emlFileName(subject: string, received: Date | null): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = received && !Number.isNaN(received.getTime())
    ? `${received.getFullYear()}-${pad(received.getMonth() + 1)}-${pad(received.getDate())} `
    : "";
  const clean = subject
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 120)
    .trim();
  return `${day}${clean || "mail"}.eml`;
}

export const mailConversation = (m: MailMessage): string => m.conversationId || m.id;

/** La liste affiche le premier mail de chaque fil qui correspond aux filtres. */
export function mailRows(inbox: readonly MailMessage[], focus: MailFocus, query: string): MailMessage[] {
  const seen = new Set<string>();
  return inbox.filter((m) => {
    if (focus !== "all" && m.focused !== (focus === "focused")) return false;
    const conv = mailConversation(m);
    if (seen.has(conv) || !mailMatches(m, query)) return false;
    seen.add(conv);
    return true;
  });
}

/** Nombre de fils visibles dans chaque onglet de la boîte de réception (Prioritaire, Autres, Tous). */
export function mailFocusCounts(inbox: readonly MailMessage[], query = ""): Record<MailFocus, number> {
  return {
    focused: mailRows(inbox, "focused", query).length,
    other: mailRows(inbox, "other", query).length,
    all: mailRows(inbox, "all", query).length,
  };
}

/** Après le déplacement, préfère le fil suivant encore visible, puis remonte la liste. */
export function mailConversationAfterMove(
  rows: readonly MailMessage[], remaining: readonly MailMessage[], moved: string,
): string | null {
  const order = rows.map(mailConversation);
  const index = order.indexOf(moved);
  if (index === -1) return null;
  const visible = new Set(remaining.map(mailConversation));
  const neighbors = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
  return neighbors.find((conv) => visible.has(conv)) ?? null;
}

/** « Marquer tout comme lu » sur un dossier : ses mails non lus déjà lus par Trame (jamais un brouillon). */
export const folderUnread = (messages: readonly MailMessage[] | null | undefined): MailMessage[] =>
  (messages ?? []).filter((m) => !m.read && !m.draft);

/**
 * Le compteur d'un dossier, au geste : ses non lus baissent tout de suite du nombre de mails
 * marqués ; la prochaine lecture des compteurs (après la preuve ou le refus) le remet d'aplomb.
 */
export function countsAfterRead(counts: MailFolderCounts, folder: MailFolder, marked: number): MailFolderCounts {
  const c = counts[folder];
  if (!c || marked <= 0) return counts;
  return { ...counts, [folder]: { ...c, unread: Math.max(0, c.unread - marked) } };
}

/** Les dossiers qu'Outlook web sait ouvrir par une adresse (Suivis et Tous les mails n'en ont pas). */
const OUTLOOK_FOLDER_PATH: Partial<Record<MailFolder, string>> = {
  inbox: "inbox", drafts: "drafts", sentitems: "sentitems", junkemail: "junkemail", archive: "archive", deleteditems: "deleteditems",
};

const OUTLOOK_HOSTS = new Set(["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]);

/**
 * L'adresse d'un dossier dans Outlook web, sur le même hôte que les liens des mails déjà lus
 * (Outlook de l'entreprise) ; à défaut, outlook.office.com. Null : dossier sans adresse.
 */
export function outlookFolderUrl(folder: MailFolder, webLinks: readonly string[] = []): string | null {
  const path = OUTLOOK_FOLDER_PATH[folder];
  if (!path) return null;
  let origin = "https://outlook.office.com";
  for (const link of webLinks) {
    try {
      const u = new URL(link);
      if (u.protocol === "https:" && OUTLOOK_HOSTS.has(u.hostname)) {
        origin = u.origin;
        break;
      }
    } catch {
      // Lien illisible : on garde l'hôte par défaut.
    }
  }
  return `${origin}/mail/${path}`;
}

/** Les dossiers qu'on peut vider : Indésirables (vers la Corbeille) et la Corbeille elle-même. */
export type EmptyableFolder = "junkemail" | "deleteditems";
export const isEmptyable = (f: MailFolder): f is EmptyableFolder => f === "junkemail" || f === "deleteditems";

const mails = (n: number) => `${n} mail${n > 1 ? "s" : ""}`;

/**
 * La confirmation avant de vider, avec le nombre de mails : Indésirables part dans la Corbeille
 * (récupérable), la Corbeille est effacée comme dans Outlook (seuls les éléments récupérables
 * d'Outlook la gardent un temps).
 */
export function emptyConfirm(folder: EmptyableFolder, count: number): { title: string; description: string; action: string } {
  if (folder === "junkemail") {
    return {
      title: "Vider Indésirables ?",
      description: `${count > 1 ? `Les ${count} mails` : "Le mail"} d'Indésirables ${count > 1 ? "iront" : "ira"} dans la Corbeille, d'où tu pourras encore ${count > 1 ? "les" : "le"} récupérer.`,
      action: "Tout mettre à la corbeille",
    };
  }
  return {
    title: "Vider la Corbeille ?",
    description: `${count > 1 ? `Les ${count} mails` : "Le mail"} de la Corbeille ${count > 1 ? "seront supprimés" : "sera supprimé"}. Outlook ${count > 1 ? "les" : "le"} garde encore un temps dans « Récupérer les éléments supprimés », puis ${count > 1 ? "ils disparaissent" : "il disparaît"} pour de bon.`,
    action: `Supprimer ${mails(count)}`,
  };
}

/** Ce que dit Trame une fois le dossier vidé (prouvé par la relecture du dossier), ou vidé en partie. */
export function emptyOutcome(
  folder: EmptyableFolder,
  res: { done: number; failed: number; remaining: number | null },
): { complete: boolean; title: string; description: string } {
  const name = folder === "junkemail" ? "Indésirables" : "Corbeille";
  const what = folder === "junkemail" ? `${mails(res.done)} mis à la corbeille` : `${mails(res.done)} supprimé${res.done > 1 ? "s" : ""}`;
  const left = res.remaining ?? 0;
  if (!res.failed && left === 0 && res.remaining !== null) return { complete: true, title: `${name} vidé${folder === "deleteditems" ? "e" : "s"}`, description: `${what}.` };
  const rest = res.remaining === null ? "Le dossier n'a pas pu être relu." : left ? `Il en reste ${left} (arrivés depuis la confirmation ou refusés).` : "";
  const refused = res.failed ? ` Outlook en a refusé ${res.failed}.` : "";
  return { complete: false, title: res.done ? `${name} vidé${folder === "deleteditems" ? "e" : "s"} en partie` : `${name} non vidé${folder === "deleteditems" ? "e" : "s"}`, description: `${what}.${refused} ${rest}`.trim() };
}

/** Applique (ou retire) ta réaction emoji sur un mail du fil, de façon pure et réversible. */
export function withOwnMailReaction(message: MailMessage, key: MailReactionKey, remove: boolean): MailMessage {
  const emoji = MAIL_REACTIONS.find((r) => r.key === key)?.emoji ?? "";
  const prev = message.reaction_counts ?? [];
  const next: ReactionCount[] = prev
    .map((r) => {
      if (r.key !== key) return r;
      if (remove) return { ...r, mine: false, count: r.mine ? Math.max(0, r.count - 1) : r.count };
      return { ...r, mine: true, count: r.mine ? r.count : r.count + 1 };
    })
    .filter((r) => r.count > 0);
  if (!remove && !next.some((r) => r.key === key)) {
    next.push({ key, emoji, count: 1, mine: true, people: [] });
  }
  return { ...message, reaction_counts: next.length ? next : undefined };
}

/** Met à jour un seul mail d'un fil par son identifiant avec ta réaction (ou un retour arrière). */
export function reactOnMail(messages: MailMessage[], messageId: string, key: MailReactionKey, remove: boolean): MailMessage[] {
  let touched = false;
  const out = messages.map((m) => {
    if (touched || m.id !== messageId) return m;
    touched = true;
    return withOwnMailReaction(m, key, remove);
  });
  return touched ? out : messages;
}

/** Remplace les réactions d'un mail par celles confirmées par Outlook. */
export function applyConfirmedMailReactions(messages: MailMessage[], messageId: string, counts: ReactionCount[]): MailMessage[] {
  let touched = false;
  const out = messages.map((m) => {
    if (touched || m.id !== messageId) return m;
    touched = true;
    return { ...m, reaction_counts: counts.length ? counts : undefined };
  });
  return touched ? out : messages;
}

/** Ce qui mérite un regard avant d'envoyer un mail, quel qu'il soit. */
export const sendWarnings = (outside: MailPerson[], files: number, text: string): string[] => [
  ...(outside.length ? [`Hors de ton domaine : ${outside.map(who).join(", ")}`] : []),
  ...(!files && announcesAttachment(text) ? ["Le texte annonce une pièce jointe, mais aucune n'est jointe."] : []),
];
