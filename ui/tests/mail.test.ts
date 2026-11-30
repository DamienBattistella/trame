// Répondre à un mail : à qui (dernier reçu, « à tous » sans moi), hors domaine, pièce jointe annoncée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { announcesAttachment, mailHint, outsiders, replyRecipients, replyTarget } from "../src/lib/mail.ts";
import type { MailMessage } from "../src/types.ts";

const me = { name: "Damien", address: "damien@dedalus.fr" };
const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [me], cc: [],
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
