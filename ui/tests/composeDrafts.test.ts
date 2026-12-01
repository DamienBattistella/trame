// Changer de conversation ne perd plus ce que tu écrivais : texte, pièces jointes et
// citation sont rendus au retour, et sortent une fois le message parti.
import { test } from "node:test";
import assert from "node:assert/strict";
import { composeOf, keepCompose, KEPT_DRAFTS, quoteKey, quoteToAdopt, sameQuote, type ComposeDraft } from "../src/lib/composeDrafts.ts";

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({ text: "", files: [], replyTo: null, chosen: [], base: "", ...over });
const file = { id: "1", name: "capture.png", size: 4, type: "image/png", data: "AAAA" };

test("texte et capture en attente sont rendus au retour dans la conversation", () => {
  keepCompose("a", draft({ text: "Je regarde", files: [file] }));
  keepCompose("b", draft({ text: "autre" }));
  assert.deepEqual(composeOf("a"), draft({ text: "Je regarde", files: [file] }));
  assert.equal(composeOf("b")?.text, "autre");
  assert.equal(composeOf("c"), null);
});

test("une capture seule, sans texte, est gardée aussi", () => {
  keepCompose("img", draft({ files: [file] }));
  assert.equal(composeOf("img")?.files.length, 1);
});

test("zone vidée (message parti) : plus rien n'est gardé", () => {
  keepCompose("a", draft({ text: "  " }));
  assert.equal(composeOf("a"), null);
});

test("bornée : la conversation la plus ancienne sort, la dernière touchée reste", () => {
  for (let i = 0; i < KEPT_DRAFTS; i++) keepCompose(`t${i}`, draft({ text: `m${i}` }));
  keepCompose("t0", draft({ text: "repris" }));
  keepCompose("neuf", draft({ text: "x" }));
  assert.equal(composeOf("t0")?.text, "repris");
  assert.equal(composeOf("t1"), null);
  assert.equal(composeOf("neuf")?.text, "x");
});

test("envoi en cours : connu par conversation, jusqu'à son issue", async () => {
  const { markSending, sendingIn } = await import("../src/lib/composeDrafts.ts");
  assert.equal(sendingIn("a"), null);
  const end = markSending("a");
  const going = sendingIn("a");
  assert.ok(going);
  assert.equal(sendingIn("b"), null);
  end(true);
  assert.equal(await going, true);
  assert.equal(sendingIn("a"), null);
});

const ref = (id: string | null, text = "Tu valides ?", sender = "Ana") => ({ id, sender, text, at: "" });

test("citation d'une réponse proposée : même message par id, sinon par auteur et texte", () => {
  assert.equal(sameQuote(ref("7"), ref("7", "autre texte")), true);
  assert.equal(sameQuote(ref("7"), ref("8")), false);
  assert.equal(sameQuote(ref(null), ref("8")), true);
  assert.equal(sameQuote(ref(null), ref(null, "Autre")), false);
  assert.equal(sameQuote(null, ref("7")), false);
  assert.equal(sameQuote(ref("7"), undefined), false);
});

test("réponse proposée avec citation arrivée conversation ouverte : la citation suit, sans écraser la tienne", () => {
  // Aucune citation jusque-là : celle de la proposition est posée.
  assert.deepEqual(quoteToAdopt("", ref("7"), null, true), ref("7"));
  // Tu en as choisi une : elle reste.
  assert.equal(quoteToAdopt("", ref("7"), ref("3"), true), null);
  // Même message visé qu'avant (proposition recalculée) : une citation retirée ne revient pas.
  assert.equal(quoteToAdopt(quoteKey(ref("7")), ref("7"), null, true), null);
  // Autre message visé : la nouvelle citation est posée.
  assert.deepEqual(quoteToAdopt(quoteKey(ref("7")), ref("9"), null, true), ref("9"));
  // Conversation qui ne sait pas citer, ou proposition sans citation : rien.
  assert.equal(quoteToAdopt("", ref("7"), null, false), null);
  assert.equal(quoteToAdopt(quoteKey(ref("7")), null, null, true), null);
  assert.equal(quoteKey(null), "");
  assert.equal(quoteKey(ref(null)), "Ana|Tu valides ?");
});
