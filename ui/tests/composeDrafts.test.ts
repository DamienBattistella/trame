// Changer de conversation ne perd plus ce que tu écrivais : texte, pièces jointes et
// citation sont rendus au retour, et sortent une fois le message parti.
import { test } from "node:test";
import assert from "node:assert/strict";
import { composeOf, keepCompose, KEPT_DRAFTS, type ComposeDraft } from "../src/lib/composeDrafts.ts";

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
