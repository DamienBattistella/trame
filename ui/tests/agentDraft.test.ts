import assert from "node:assert/strict";
import test from "node:test";
import { failedAgentDraft } from "../src/lib/agentDraft.ts";

const file = { id: "capture", name: "capture.png", type: "image/png", size: 12, data: "" };
const submitted = { question: "Analyse la capture", files: [file] };

test("un refus remet la question et ses fichiers dans une saisie vide", () => {
  const restored = failedAgentDraft({ question: "", files: [] }, submitted, "Image illisible");
  assert.equal(restored.draft, submitted);
  assert.deepEqual(restored.error, { message: "Image illisible" });
});

test("le fichier refusé et le nouveau brouillon restent disponibles", () => {
  const next = { question: "", files: [{ ...file, id: "notes", name: "notes.txt" }] };
  const restored = failedAgentDraft(next, submitted, "Image illisible");
  assert.equal(restored.draft, next);
  assert.equal(restored.error?.previous, submitted);
});
