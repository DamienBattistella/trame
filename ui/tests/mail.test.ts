// Répondre à un mail : à qui (dernier reçu, Reply-To, « à tous » sans moi), hors domaine, pièce jointe
// annoncée, mail secret, cible d'une proposition, issue d'un brouillon ou d'un envoi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { announcesAttachment, expectedAddresses, gestureFailure, gestureTarget, isSecret, lostAnswer, mailHint, mailWaiting, outsiders, replyRecipients, replyTarget, threadFor, waitingLine, confirmationHolds } from "../src/lib/mail.ts";
import type { MailMessage } from "../src/types.ts";

const me = { name: "Damien", address: "damien@dedalus.fr" };
const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [me], cc: [], replyTo: [],
  received: null, read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, body: "", ...over,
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
