// Répondre à un mail : à qui (dernier reçu, Reply-To, « à tous » sans moi), hors domaine, pièce jointe
// annoncée, mail secret, cible d'une proposition, issue d'un brouillon ou d'un envoi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { announcesAttachment, expectedAddresses, gestureFailure, gestureTarget, isSecret, lostAnswer, mailBody, mailConversationAfterMove, mailMatches, mailFocusCounts, mailPreview, mailRows, mailThreadNewestFirst, unwrapSafeLink, mailHint, mailNeedsOutlookSignIn, mailWaiting, mailTransient, mailFailureView, mailRetryDelay, outsiders, replyRecipients, replyTarget, threadFor, waitingLine, confirmationHolds, forwardAddresses, forwardTarget, emlFileName, folderUnread, countsAfterRead, outlookFolderUrl, isEmptyable, emptyConfirm, emptyOutcome, reactOnMail, applyConfirmedMailReactions, withOwnMailReaction } from "../src/lib/mail.ts";
import type { MailFolder, MailMessage } from "../src/types.ts";

const me = { name: "Damien", address: "damien@dedalus.fr" };
const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [me], cc: [], replyTo: [],
  received: null, read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, flagged: false, webLink: "", body: "", ...over,
});

test("après un déplacement, le fil suivant respecte la boîte, la recherche et le regroupement", () => {
  const inbox = [
    mail({ id: "older", conversationId: "older" }),
    mail({ id: "open-1", conversationId: "open" }),
    mail({ id: "open-2", conversationId: "open" }),
    mail({ id: "other", conversationId: "other", focused: false }),
    mail({ id: "outside-search", conversationId: "outside-search", subject: "Facture" }),
    mail({ id: "next", conversationId: "next" }),
  ];
  const rows = mailRows(inbox, "focused", "devis");
  const remaining = mailRows(inbox.filter((m) => m.conversationId !== "open"), "focused", "devis");
  assert.deepEqual(rows.map((m) => m.id), ["older", "open-1", "next"]);
  assert.equal(mailConversationAfterMove(rows, remaining, "open"), "next");
  assert.equal(mailConversationAfterMove(rows, remaining.slice(0, 1), "open"), "older");
  assert.equal(mailConversationAfterMove(rows, [], "open"), null);
});

test("on répond au dernier mail reçu, jamais au mien ni à un brouillon", () => {
  const thread = [mail({ id: "a" }), mail({ id: "b", from: { name: "Marc", address: "marc@client.com" } }), mail({ id: "mine", from: me }), mail({ id: "d", draft: true })];
  assert.equal(replyTarget(thread, me)?.id, "b");
  assert.equal(replyTarget([mail({ id: "mine", from: me })], me), null);
});

test("répondre à tous : l'expéditeur, puis À et Cc, sans moi ni doublon", () => {
  const target = mail({ to: [me, { name: "Ana", address: "ANA@dedalus.fr" }, { name: "Léa", address: "lea@dedalus.fr" }], cc: [{ name: "Marc", address: "marc@client.com" }] });
  assert.deepEqual(replyRecipients(target, false, me).map((p) => p.name), ["Ana"]);
  assert.deepEqual(replyRecipients(target, true, me).map((p) => p.name), ["Ana", "Léa", "Marc"]);
  assert.deepEqual(outsiders(replyRecipients(target, true, me), me).map((p) => p.name), ["Marc"]);
  assert.deepEqual(outsiders(replyRecipients(target, true, me), null), []);
});

test("pièce jointe annoncée et conseils selon le refus de Graph", () => {
  assert.ok(announcesAttachment("Tu trouveras ci-joint le devis"));
  assert.ok(announcesAttachment("voir la pièce jointe"));
  assert.ok(!announcesAttachment("Je joins mes forces aux tiennes"));
  assert.match(mailHint({ code: "no_graph_token" }), /token_grants/);
  assert.doesNotMatch(mailHint({ code: "no_graph_token" }), /Calendrier/);
  assert.match(mailHint({ code: "forbidden" }), /Outlook web/);
  assert.match(mailHint({ status: 501 }), /Teams intégré/);
  // Refus de la voie B : pas de « pilote Teams » trompeur, le message du moteur suffit.
  assert.equal(mailHint({ status: 501, code: "voie_b_read_only" }), "");
});

test("un Reply-To remplace l'expéditeur : la réponse part là, et un Reply-To externe est signalé", () => {
  const target = mail({ replyTo: [{ name: "Support", address: "support@vendor.com" }, { name: "Support bis", address: "SUPPORT@vendor.com" }], to: [me, { name: "Léa", address: "lea@dedalus.fr" }] });
  assert.deepEqual(replyRecipients(target, false, me).map((p) => p.address), ["support@vendor.com"]);
  assert.deepEqual(outsiders(replyRecipients(target, false, me), me).map((p) => p.name), ["Support"]);
  assert.deepEqual(replyRecipients(target, true, me).map((p) => p.name), ["Support", "Léa"]);
  // Sans Reply-To, rien ne change : l'expéditeur.
  assert.deepEqual(replyRecipients(mail({}), false, me).map((p) => p.address), ["ana@dedalus.fr"]);
});

test("les adresses confirmées avant un envoi : minuscules, sans doublon ni adresse vide", () => {
  const people = [{ name: "Ana", address: " Ana@Dedalus.fr " }, { name: "Ana bis", address: "ana@dedalus.fr" }, { name: "Sans adresse", address: "" }, { name: "Marc", address: "marc@client.com" }];
  assert.deepEqual(expectedAddresses(people), ["ana@dedalus.fr", "marc@client.com"]);
  assert.deepEqual(expectedAddresses([{ name: "Sans adresse", address: "" }]), []);
});

test("secret : tout ce qui n'est pas normal ou personnel, une valeur inconnue ou vide aussi", () => {
  assert.ok(!isSecret(mail({ sensitivity: "normal" })));
  assert.ok(!isSecret(mail({ sensitivity: "personal" })));
  for (const s of ["private", "confidential", "unknown", "", "Normal"]) assert.ok(isSecret(mail({ sensitivity: s })), s);
});

test("la cible du geste est le mail auquel le moteur a répondu, sinon le dernier reçu", () => {
  const sofia = mail({ id: "sofia", from: { name: "Sofia", address: "sofia@dedalus.fr" } });
  const marc = mail({ id: "marc", from: { name: "Marc", address: "marc@client.com" } });
  // Fil relu après la proposition : le moteur a répondu à Marc, le geste vise Marc.
  assert.equal(gestureTarget([sofia, marc], me, "marc")?.id, "marc");
  // Le moteur a répondu à Sofia et Marc est arrivé ensuite : le texte reste une réponse à Sofia.
  assert.equal(gestureTarget([sofia, marc], me, "sofia")?.id, "sofia");
  // Sans proposition, ou si son mail n'est plus dans le fil (ou n'est qu'un brouillon) : le dernier reçu.
  assert.equal(gestureTarget([sofia, marc], me, null)?.id, "marc");
  assert.equal(gestureTarget([sofia, marc], me, "disparu")?.id, "marc");
  assert.equal(gestureTarget([sofia, mail({ id: "d", draft: true })], me, "d")?.id, "sofia");
});

test("un fil lu en retard ne s'affiche pas sous la conversation choisie ensuite", () => {
  const a = { id: "conv-a", messages: [mail({ id: "a1" })] };
  assert.equal(threadFor("conv-a", a), a);
  assert.equal(threadFor("conv-b", a), null);
  assert.equal(threadFor(null, a), null);
  assert.equal(threadFor("conv-a", null), null);
});

test("échec d'un brouillon ou d'un envoi : non confirmé désarme, destinataires changés sans invitation à réessayer", () => {
  const unsure = gestureFailure("send", { error: "Envoi non prouvé.", status: 409, code: "uncertain" });
  assert.deepEqual(unsure, { title: "Envoi non confirmé", description: "Envoi non prouvé.", disarm: true });
  assert.equal(gestureFailure("draft", { error: "x", code: "uncertain" }).title, "Brouillon non confirmé");
  const changed = gestureFailure("send", { error: "Outlook adresse cette réponse à d'autres destinataires que ceux confirmés : relis le brouillon dans Outlook.", status: 409, code: "recipients_changed" });
  assert.equal(changed.title, "Pas envoyé");
  assert.equal(changed.disarm, false);
  assert.doesNotMatch(changed.description, /Réessaie/);
  const refused = gestureFailure("send", { error: "Refusé.", status: 403, code: "forbidden" });
  assert.equal(refused.title, "Pas envoyé");
  assert.match(refused.description, /^Refusé\. .*Outlook web/);
  assert.equal(refused.disarm, false);
  assert.deepEqual(gestureFailure("draft", { error: "Réponse vide.", status: 422 }), { title: "Brouillon non déposé", description: "Réponse vide.", disarm: false });
});

test("réponse du moteur perdue sur un brouillon ou un envoi : incertain, jamais « pas envoyé »", () => {
  const lost = lostAnswer("send", { ok: false, error: "Le moteur Trame est injoignable." });
  assert.equal(lost.ok, false);
  assert.equal((lost as any).code, "uncertain");
  assert.deepEqual(
    { ...gestureFailure("send", lost as any), description: "" },
    { title: "Envoi non confirmé", description: "", disarm: true },
  );
  assert.match((lost as any).error, /Éléments envoyés et Brouillons/);
  assert.equal(gestureFailure("draft", lostAnswer("draft", { ok: false, error: "x" }) as any).disarm, true);
  const refused = { ok: false as const, error: "Réponse vide.", status: 422 };
  assert.equal(lostAnswer("send", refused), refused);
  const coded = { ok: false as const, error: "x", code: "not_ready" };
  assert.equal(lostAnswer("send", coded), coded);
  const read = { ok: false as const, error: "Le moteur Trame est injoignable." };
  assert.equal(lostAnswer("read", read), read);
  assert.equal(lostAnswer("archive", read), read);
  const fine = { ok: true as const };
  assert.equal(lostAnswer("send", fine), fine);
});

test("on attend sans rien faire un jeton Graph ou la fenêtre Teams, pas une erreur quelconque", () => {
  for (const code of ["no_graph_token", "expired", "not_ready"]) assert.ok(mailWaiting(code), code);
  for (const code of ["error", "forbidden", "uncertain", undefined]) assert.ok(!mailWaiting(code), String(code));
  assert.match(waitingLine("not_ready"), /fenêtre Teams/);
  assert.match(waitingLine("no_graph_token"), /jeton Graph/);
  assert.match(mailHint({ code: "not_ready" }), /démarre/);
});

test("Outlook propose la reconnexion uniquement si la session manque ou a expiré", () => {
  for (const code of ["no_graph_token", "expired"]) {
    assert.ok(mailNeedsOutlookSignIn(code));
    assert.match(mailHint({ code }, "outlook"), /Connecte-toi .* Outlook/);
  }
  for (const code of ["not_ready", "forbidden", "uncertain", undefined]) {
    assert.ok(!mailNeedsOutlookSignIn(code));
  }
  assert.match(waitingLine("expired", "outlook"), /Outlook sera disponible/);
});

test("un refus net ne propose pas de réessayer ; un fil qui bouge annule la confirmation", () => {
  const left = gestureFailure("send", { error: "Mail non envoyé : Graph refuse. Le brouillon reste dans Outlook.", status: 502, code: "error" });
  assert.equal(left.title, "Pas envoyé");
  assert.ok(!/Réessaie/.test(left.description));
  assert.equal(left.disarm, false);
  const confirmed = { targetId: "m1", expect: ["ana@ex.fr", "marc@client.com"] };
  assert.equal(confirmationHolds(confirmed, "m1", ["marc@client.com", "ana@ex.fr"]), true);
  assert.equal(confirmationHolds(confirmed, "m2", ["ana@ex.fr", "marc@client.com"]), false);
  assert.equal(confirmationHolds(confirmed, "m1", ["ana@ex.fr"]), false);
  assert.equal(confirmationHolds(confirmed, "m1", ["ana@ex.fr", "autre@ex.fr"]), false);
});

test("corps de mail : images retirées, liens en pastille de domaine, mailto et doublons effacés", () => {
  const raw = [
    "Décembre est là !",
    "",
    "[https://6jjm.mjt.lu/img2/6jjm/d90c3d92-bea3/content]",
    "",
    "Un petit air de fêtes [cid:image001.png@01DB]",
    "Je télécharge un fond d'écran<https://dedalusspa.sharepoint.com/:f:/r/sites/marcom?d=w40&csf=1&e=2uoZi9>",
    "Écris à Ana<mailto:ana@dedalus.com> ou va sur https://dedalus.com<https://dedalus.com/>",
    "[Jira] reste tel quel",
  ].join("\r\n");
  const { text, links } = mailBody(raw);
  assert.equal(
    text,
    "Décembre est là !\n\nUn petit air de fêtes\nJe télécharge un fond d'écran dedalusspa.sharepoint.com\nÉcris à Ana ou va sur https://dedalus.com\n[Jira] reste tel quel"
  );
  assert.deepEqual(links, [{ text: "dedalusspa.sharepoint.com", url: "https://dedalusspa.sharepoint.com/:f:/r/sites/marcom?d=w40&csf=1&e=2uoZi9" }]);
});

test("corps de mail : image cliquable retirée, adresse en clair interminable raccourcie, Safe Links déballé", () => {
  const long = "https://dedalusspa.sharepoint.com/" + "x".repeat(120);
  const safe = "https://eur03.safelinks.protection.outlook.com/?url=" + encodeURIComponent("https://jira.dedalus.com/browse/ALL-156") + "&data=05";
  const { text, links } = mailBody(`[https://img.example/a.png]<https://example.com/promo>\nVoir ${long}\nTicket<${safe}>`);
  assert.equal(text, "Voir dedalusspa.sharepoint.com\nTicket jira.dedalus.com");
  assert.deepEqual(links.map((l) => l.url), [long, "https://jira.dedalus.com/browse/ALL-156"]);
  assert.equal(unwrapSafeLink("https://a.b/c"), "https://a.b/c");
  assert.deepEqual(mailBody("Bonjour,\n\nmerci <3"), { text: "Bonjour,\n\nmerci <3", links: [], legal: "" });
});

test("corps de mail : signature Dedalus réelle (images cid, lien [texte](adresse), Safe Links, mentions légales)", () => {
  const safe = (u: string) => `https://eur02.safelinks.protection.outlook.com/?url=${encodeURIComponent(u)}&data=05%7C02&reserved=0`;
  const raw = [
    "Bonjour,", "", "PPTX dans le répertoire du projet.", "", "Bertrand GAUTHIER", "",
    "[cid:image003.png@01DD81B1.30C19390]  4,  Avenue de l'église romane", "",
    "[cid:image005.jpg@01DD81B1.30C19390]  bertrand.gauthier@dedalus.com<mailto:bertrand.gauthier@dedalus.com>", "",
    `[www.dedalus.com](https://www.dedalus.com)<${safe("https://www.dedalus.com/")}>`, "",
    `Suivez-nous sur LinkedIn<${safe("https://www.linkedin.com/company/dedalus-group/posts/?feedView=all")}>`, "",
    "[cid:image006.png@01DD81B1.30C19390]", "",
    `Dedalus | 92350 Le Plessis-Robinson| France | https://www.dedalus.com/fr/fr/<${safe("https://www.dedalus.com/fr/fr/")}>`, "",
    "Clause de non-responsabilité du courrier : Ce courrier électronique peut contenir des informations confidentielles.", "",
    "[dont-print-email-small-green] Veuillez tenir compte de l’environnement avant d’imprimer cet e-mail",
  ].join("\r\n");
  const { text, links, legal } = mailBody(raw);
  assert.equal(
    text,
    "Bonjour,\n\nPPTX dans le répertoire du projet.\n\nBertrand GAUTHIER\n\n4,  Avenue de l'église romane\n\nbertrand.gauthier@dedalus.com\n\n" +
      "www.dedalus.com\n\nSuivez-nous sur LinkedIn linkedin.com\n\nDedalus | 92350 Le Plessis-Robinson| France | https://www.dedalus.com/fr/fr/"
  );
  assert.deepEqual(links, [{ text: "www.dedalus.com", url: "https://www.dedalus.com" }, { text: "linkedin.com", url: "https://www.linkedin.com/company/dedalus-group/posts/?feedView=all" }]);
  assert.match(legal, /^Clause de non-responsabilité/);
  assert.match(legal, /Veuillez tenir compte de l’environnement/);
  assert.doesNotMatch(legal, /dont-print/);
  // Un lien nommé distinct de son adresse : le texte devient cliquable.
  assert.deepEqual(mailBody("[le guide](https://a.example/g.pdf)<https://track.example/x>").links, [{ text: "le guide", url: "https://a.example/g.pdf" }]);
});

test("aperçu de la liste : sans images, sur une ligne, image coupée en fin retirée", () => {
  assert.equal(mailPreview("Au sommaire.\r\n\r\n[https://img.ex/a.png]\r\n\r\nLire<https://a.ex/b> [https://img.lettre-"), "Au sommaire. Lire a.ex");
});

test("recherche dans la boîte : objet, expéditeur ou aperçu, chaque mot, sans casse ni accents", () => {
  const m = mail({ subject: "Réunion budget", preview: "Voici l'ordre du jour", from: { name: "Ana Martin", address: "ana@dedalus.fr" } });
  assert.equal(mailMatches(m, ""), true);
  assert.equal(mailMatches(m, "   "), true);
  assert.equal(mailMatches(m, "reunion"), true);
  assert.equal(mailMatches(m, "MARTIN budget"), true);
  assert.equal(mailMatches(m, "ana@dedalus"), true);
  assert.equal(mailMatches(m, "ordre jour"), true);
  assert.equal(mailMatches(m, "budget facture"), false);
});

test("transfert : adresses saisies (virgule, point-virgule, « Nom <adresse> »), minuscules, sans doublon", () => {
  assert.deepEqual(forwardAddresses("Bob@Ex.fr; ana@dedalus.fr, Eve Martin <eve@ex.fr>  bob@ex.fr"), {
    valid: ["bob@ex.fr", "ana@dedalus.fr", "eve@ex.fr"],
    invalid: [],
  });
  assert.deepEqual(forwardAddresses("bob@ex.fr, bob, @ex.fr"), { valid: ["bob@ex.fr"], invalid: ["bob", "@ex.fr"] });
  assert.deepEqual(forwardAddresses("   "), { valid: [], invalid: [] });
});

test("transfert : le dernier mail du fil qui n'est pas un brouillon, le mien compris", () => {
  const thread = [mail({ id: "a" }), mail({ id: "b", from: me }), mail({ id: "c", draft: true })];
  assert.equal(forwardTarget(thread)?.id, "b");
  assert.equal(forwardTarget([mail({ id: "d", draft: true })]), null);
});

test("emlFileName : date du mail, objet sans caractères interdits, borné, jamais vide", () => {
  const d = new Date(2026, 11, 4, 18, 0);
  assert.equal(emlFileName("Récapitulatif quotidien de votre activité - Portail des utilisateurs", d),
    "2026-12-04 Récapitulatif quotidien de votre activité - Portail des utilisateurs.eml");
  assert.equal(emlFileName('RE: devis "lot 2" <final>/v3?', d), "2026-12-04 RE devis lot 2 final v3.eml");
  assert.equal(emlFileName("  ...  ", null), "mail.eml");
  assert.equal(emlFileName("Fin.", null), "Fin.eml");
  assert.ok(emlFileName("x".repeat(400), d).length <= 11 + 120 + 4);
});

test("tout marquer comme lu vise les non lus du dossier, jamais un brouillon", () => {
  const list = [mail({ id: "a", read: false }), mail({ id: "b", read: true }), mail({ id: "c", read: false, draft: true })];
  assert.deepEqual(folderUnread(list).map((m) => m.id), ["a"]);
  assert.deepEqual(folderUnread(null), []);
});

test("le compteur des non lus baisse au geste, sans passer sous zéro ni toucher aux autres dossiers", () => {
  const counts = { inbox: { unread: 5, total: 40 }, junkemail: { unread: 2, total: 9 } };
  assert.deepEqual(countsAfterRead(counts, "junkemail", 3), { inbox: { unread: 5, total: 40 }, junkemail: { unread: 0, total: 9 } });
  assert.deepEqual(countsAfterRead(counts, "inbox", 2).inbox, { unread: 3, total: 40 });
  assert.equal(countsAfterRead(counts, "archive", 2), counts);
  assert.equal(countsAfterRead(counts, "inbox", 0), counts);
});

test("le dossier s'ouvre dans Outlook web sur l'hôte des mails lus", () => {
  assert.equal(outlookFolderUrl("junkemail"), "https://outlook.office.com/mail/junkemail");
  assert.equal(outlookFolderUrl("inbox", ["", "pas un lien", "https://outlook.office365.com/owa/?ItemID=x"]), "https://outlook.office365.com/mail/inbox");
  assert.equal(outlookFolderUrl("archive", ["https://evil.example/owa/?ItemID=x"]), "https://outlook.office.com/mail/archive");
  assert.equal(outlookFolderUrl("starred"), null);
  assert.equal(outlookFolderUrl("all"), null);
});

test("vider : seuls Indésirables et la Corbeille, avec le nombre de mails dans la confirmation", () => {
  assert.deepEqual(["inbox", "junkemail", "archive", "deleteditems", "drafts"].filter((f) => isEmptyable(f as MailFolder)), ["junkemail", "deleteditems"]);
  const junk = emptyConfirm("junkemail", 3);
  assert.match(junk.description, /Les 3 mails d'Indésirables iront dans la Corbeille/);
  const trash = emptyConfirm("deleteditems", 1);
  assert.equal(trash.action, "Supprimer 1 mail");
  assert.match(trash.description, /Le mail de la Corbeille sera supprimé/);
  assert.match(emptyConfirm("deleteditems", 12).action, /Supprimer 12 mails/);
});

test("vider : le résultat ne dit « vidé » que si le dossier relu est vide", () => {
  assert.deepEqual(emptyOutcome("deleteditems", { done: 4, failed: 0, remaining: 0 }), { complete: true, title: "Corbeille vidée", description: "4 mails supprimés." });
  assert.equal(emptyOutcome("junkemail", { done: 2, failed: 0, remaining: 0 }).title, "Indésirables vidés");
  const partial = emptyOutcome("deleteditems", { done: 3, failed: 1, remaining: 2 });
  assert.equal(partial.complete, false);
  assert.match(partial.description, /3 mails supprimés\. Outlook en a refusé 1\. Il en reste 2/);
  // Dossier non relu : jamais « vidé ».
  assert.equal(emptyOutcome("deleteditems", { done: 3, failed: 0, remaining: null }).complete, false);
});

test("mailFocusCounts compte les fils par catégorie (Prioritaire, Autres, Tous) en respectant la recherche", () => {
  const list = [
    mail({ id: "1", conversationId: "c1", focused: true, subject: "Projet Alpha" }),
    mail({ id: "2", conversationId: "c1", focused: true, subject: "Re: Projet Alpha" }),
    mail({ id: "3", conversationId: "c2", focused: false, subject: "Build Alpha" }),
    mail({ id: "4", conversationId: "c3", focused: false, subject: "Newsletter" }),
  ];
  assert.deepEqual(mailFocusCounts(list), { focused: 1, other: 2, all: 3 });
  assert.deepEqual(mailFocusCounts(list, "alpha"), { focused: 1, other: 1, all: 2 });
});

test("mailThreadNewestFirst affiche le dernier mail en haut sans muter le fil", () => {
  const thread = [mail({ id: "ancien" }), mail({ id: "milieu" }), mail({ id: "dernier" })];
  assert.deepEqual(mailThreadNewestFirst(thread).map((m) => m.id), ["dernier", "milieu", "ancien"]);
  assert.deepEqual(thread.map((m) => m.id), ["ancien", "milieu", "dernier"]);
});

test("réactions sur un mail : ajout optimiste, retrait, retour arrière et confirmation Outlook", () => {
  const m1 = mail({ id: "m1", conversationId: "c1" });
  const m2 = mail({ id: "m2", conversationId: "c1", reaction_counts: [{ key: "heart", emoji: "❤️", count: 2, mine: false, people: ["Ana", "Marc"] }] });

  // Ajout optimiste sur un mail sans réaction
  const added = reactOnMail([m1, m2], "m1", "like", false);
  assert.deepEqual(added[0].reaction_counts, [{ key: "like", emoji: "👍", count: 1, mine: true, people: [] }]);
  assert.equal(added[1], m2);

  // Ajout optimiste sur une réaction déjà présente d'autres personnes
  const joined = withOwnMailReaction(m2, "heart", false);
  assert.deepEqual(joined.reaction_counts, [{ key: "heart", emoji: "❤️", count: 3, mine: true, people: ["Ana", "Marc"] }]);

  // Retrait (ou retour arrière après refus)
  const reverted = withOwnMailReaction(joined, "heart", true);
  assert.deepEqual(reverted.reaction_counts, [{ key: "heart", emoji: "❤️", count: 2, mine: false, people: ["Ana", "Marc"] }]);

  const cleared = reactOnMail(added, "m1", "like", true);
  assert.equal(cleared[0].reaction_counts, undefined);

  // Confirmation serveur remplace les comptes
  const confirmed = applyConfirmedMailReactions(added, "m1", [{ key: "like", emoji: "👍", count: 2, mine: true, people: ["Ana"] }]);
  assert.deepEqual(confirmed[0].reaction_counts, [{ key: "like", emoji: "👍", count: 2, mine: true, people: ["Ana"] }]);
});

test("une lecture ratée pour un temps reste silencieuse, puis discrète ; un refus net s'affiche tout de suite", () => {
  const busy = { status: 429, code: "throttled" };
  assert.ok(mailTransient(busy));
  assert.ok(mailTransient({ status: 502, code: "error" }));
  assert.ok(mailTransient({})); // moteur injoignable
  for (const f of [{ status: 403, code: "forbidden" }, { status: 501 }, { status: 422 }, { status: 503, code: "expired" }, { status: 503, code: "not_ready" }]) {
    assert.ok(!mailTransient(f), JSON.stringify(f));
    assert.equal(mailFailureView({ ...f, attempts: 1 }, true), "alert");
  }
  assert.equal(mailFailureView({ ...busy, attempts: 1 }, true), "quiet");
  assert.equal(mailFailureView({ ...busy, attempts: 2 }, false), "quiet");
  assert.equal(mailFailureView({ ...busy, attempts: 3 }, true), "note");
  assert.equal(mailFailureView({ ...busy, attempts: 3 }, false), "alert");
  assert.equal(mailFailureView({ status: 502, code: "error", attempts: 3 }, true), "alert");
  assert.deepEqual([1, 2, 3, 4, 5, 50].map(mailRetryDelay), [15_000, 30_000, 60_000, 120_000, 300_000, 300_000]);
});
