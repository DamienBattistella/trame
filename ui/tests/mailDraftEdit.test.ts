import { test } from "node:test";
import assert from "node:assert/strict";
import { draftChanges, draftForm, keptFiles, rebaseForm, sendCheck } from "../src/lib/mailDraftEdit.ts";
import type { MailDraft } from "../src/types.ts";

const person = (address: string) => ({ name: "", address });
const file = (id: string, name: string) => ({ id, name, type: "", size: 1, kind: "file" as const });
const draft = (over: Partial<MailDraft> = {}): MailDraft => ({
  id: "d1", conversationId: "c1", revision: "v1", to: [person("ana@ex.fr")], cc: [person("seb@ex.fr")], bcc: [], subject: "Devis",
  text: "Bonjour", bodyHtml: "", files: [file("a1", "v1.pdf")], formattingLost: false, signature: true, quote: true, webLink: "", ...over,
});
const pending = (name: string) => ({ id: name, name, size: 1, type: "", data: "eA==" });

test("seuls les champs changés partent vers Outlook", () => {
  const d = draft();
  const form = draftForm(d);
  assert.deepEqual(draftChanges(d, form), { changes: {}, invalid: [], dirty: false });
  // Sébastien passe de Cc à À ; une virgule en trop n'est pas un changement d'objet ni de texte.
  assert.deepEqual(draftChanges(d, { ...form, to: "ana@ex.fr, seb@ex.fr,", cc: "" }).changes, { to: ["ana@ex.fr", "seb@ex.fr"], cc: [] });
  assert.deepEqual(draftChanges(d, { ...form, subject: "Relecture " }).changes, { subject: "Relecture" });
  assert.equal(draftChanges(d, { ...form, removed: ["a1"] }).dirty, true);
});

test("une adresse illisible bloque, sauf si elle vient d'Outlook et n'a pas été touchée", () => {
  const d = draft({ cc: [{ name: "Équipe", address: "" }] });
  assert.deepEqual(draftChanges(d, { ...draftForm(d), subject: "x" }).invalid, []);
  assert.deepEqual(draftChanges(d, { ...draftForm(d), to: "ana@" }).invalid, ["ana@"]);
});

test("brouillon changé dans Outlook : la saisie est gardée, le reste est à jour, aucun fichier en double", () => {
  const before = draft();
  const form = { ...draftForm(before), text: "Mon texte", files: [pending("v2.pdf"), pending("autre.pdf")], removed: ["a1", "parti"] };
  const fresh = draft({ revision: "v2", subject: "Objet d'Outlook", text: "Texte d'Outlook", files: [file("a1", "v1.pdf"), file("a2", "V2.pdf")] });
  const next = rebaseForm(form, before, fresh);
  assert.deepEqual([next.text, next.subject], ["Mon texte", "Objet d'Outlook"]);
  assert.deepEqual([next.files.map((f) => f.name), next.removed], [["autre.pdf"], ["a1"]]);
  assert.deepEqual(keptFiles(fresh, next).map((f) => f.name), ["V2.pdf"]);
});

test("envoi : bloqué sans destinataire lisible, averti pour le reste, Cci compris", () => {
  const me = { name: "Moi", address: "moi@ex.fr" };
  assert.deepEqual(sendCheck(draft(), me), { blocked: null, warnings: [] });
  assert.match(sendCheck(draft({ to: [], cc: [] }), me).blocked!, /Aucun destinataire/);
  assert.match(sendCheck(draft({ to: [{ name: "Équipe", address: "" }] }), me).blocked!, /Équipe/);
  const w = sendCheck(draft({ bcc: [person("eve@ailleurs.fr")], subject: "", text: "Voir ci-joint", files: [] }), me).warnings;
  assert.equal(w.length, 3);
  assert.match(w[0], /eve@ailleurs\.fr/);
  // Liste de fichiers inconnue : on n'affirme pas qu'il n'y en a pas.
  assert.equal(sendCheck(draft({ text: "Voir ci-joint", files: null }), me).warnings.length, 0);
});
