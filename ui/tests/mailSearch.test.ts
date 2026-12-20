// Recherche dans toute la boîte : ce qui part à Outlook, ce qui s'affiche, ce qui est gardé.
import { test } from "node:test";
import assert from "node:assert/strict";
import { outlookQuery, outlookRows, searchMemory } from "../src/lib/mailSearch.ts";
import type { MailMessage } from "../src/types.ts";

const mail = (id: string, conversationId: string, day: number, over: Partial<MailMessage> = {}): MailMessage => ({
  id, conversationId, subject: "Devis", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [], cc: [], replyTo: [],
  received: new Date(2026, 0, day), read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, flagged: false, webLink: "", body: "", ...over,
});

test("Outlook n'est interrogé qu'à partir de trois caractères, sur un texte nettoyé", () => {
  for (const short of ["", "  ", "de", '  "a" ']) assert.equal(outlookQuery(short), null, short);
  assert.equal(outlookQuery('  devis   "allée" '), "devis allée");
  assert.equal(outlookQuery("x".repeat(300))!.length, 200);
});

test("un fil trouvé n'a qu'une ligne, son mail le plus récent d'abord, et n'est jamais montré deux fois", () => {
  const found = [mail("1", "a", 1), mail("2", "b", 5), mail("3", "a", 9), mail("4", "affiché", 10), mail("5", "", 11), mail("6", "c", 12, { draft: true })];
  const copy = [...found];
  assert.deepEqual(outlookRows(found, [mail("9", "affiché", 10)]).map((m) => m.id), ["3", "2"]);
  assert.deepEqual(found, copy);
});

test("une recherche est gardée une minute, et les plus anciennes partent", () => {
  let now = 0;
  const memory = searchMemory(() => now);
  memory.set("devis", [mail("1", "a", 1)]);
  assert.equal(memory.get("devis")?.length, 1);
  assert.equal(memory.get("autre"), null);
  memory.change((l) => l.map((m) => ({ ...m, read: false })));
  assert.equal(memory.get("devis")?.[0].read, false);
  now = 60_000;
  assert.equal(memory.get("devis"), null);
  for (let i = 0; i < 21; i++) memory.set(`q${i}`, []);
  assert.equal(memory.get("q0"), null);
  assert.deepEqual(memory.get("q20"), []);
});

test("une recherche vidée par un geste est oubliée : Outlook sera interrogé à nouveau", () => {
  const memory = searchMemory();
  memory.set("a", [{ id: "1" } as any]);
  memory.set("b", []);
  memory.change(() => []);
  assert.equal(memory.get("a"), null);
  assert.deepEqual(memory.get("b"), []);
});
