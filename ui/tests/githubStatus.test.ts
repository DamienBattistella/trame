// node --test tests/ : couleurs et libellés de l'état d'une PR / issue, comme sur GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubStatus, labelHex } from "../src/lib/githubStatus.ts";

test("une PR suit GitHub : ouverte verte, brouillon grise, fusionnée violette, fermée rouge", () => {
  assert.deepEqual(githubStatus("pr", { state: "open" }), { label: "ouverte", tone: "open", icon: "pr" });
  assert.deepEqual(githubStatus("pr", { state: "open", draft: true }), { label: "brouillon", tone: "neutral", icon: "pr-draft" });
  assert.deepEqual(githubStatus("pr", { state: "merged" }), { label: "fusionnée", tone: "done", icon: "pr-merged" });
  assert.deepEqual(githubStatus("pr", { state: "closed" }), { label: "fermée", tone: "closed", icon: "pr-closed" });
});

test("une issue fermée est violette si terminée, grise si non planifiée ou en double", () => {
  assert.equal(githubStatus("issue", { state: "open" })?.tone, "open");
  assert.deepEqual(githubStatus("issue", { state: "closed", stateReason: "completed" }), { label: "terminée", tone: "done", icon: "issue-done" });
  assert.deepEqual(githubStatus("issue", { state: "closed" }), { label: "terminée", tone: "done", icon: "issue-done" });
  assert.equal(githubStatus("issue", { state: "closed", stateReason: "not_planned" })?.label, "non planifiée");
  assert.equal(githubStatus("issue", { state: "closed", stateReason: "duplicate" })?.tone, "neutral");
});

test("sans état connu, ni pastille ni couleur", () => {
  assert.equal(githubStatus("pr", null), null);
  assert.equal(githubStatus("pr", { state: null }), null);
  assert.equal(githubStatus("commit", { state: "open" }), null);
});

test("une couleur d'étiquette n'est gardée que si c'est un hex à six chiffres", () => {
  assert.equal(labelHex("D73A4A"), "#d73a4a");
  assert.equal(labelHex("red"), null);
  assert.equal(labelHex("fff"), null);
  assert.equal(labelHex(""), null);
  assert.equal(labelHex(undefined), null);
});
