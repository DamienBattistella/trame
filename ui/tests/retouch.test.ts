// Coyote time : ↑ juste après l'envoi retouche le message encore en route.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addSent, retouchable, retouchSent, sentById, updateSent, withSent, sentIn, type SentLocally } from "../src/lib/sentMessages.ts";
import type { ThreadMessage } from "../src/types.ts";

const local = (text: string): ThreadMessage => ({ sender: "Toi", text, at: "à l'instant", mine: true, local: true });
const job = (text: string, extra = {}) => ({ text, files: [], replyTo: null, mentions: [], ...extra });
const entry = (id: string, text: string, extra: Partial<SentLocally> = {}): SentLocally => ({ id, state: "sending", job: job(text), message: local(text), names: [], after: null, at: Date.now(), ...extra });

test("pas encore remis à Teams : la retouche change le message lui-même", () => {
  addSent("r1", entry("a", "Je regarde demain"));
  assert.equal(retouchSent("r1", "a", "Je regarde ce soir"), "changed");
  const s = sentById("r1", "a")!;
  assert.equal(s.job!.text, "Je regarde ce soir");
  assert.equal(s.message.text, "Je regarde ce soir");
  assert.equal(s.pendingEdit, undefined);
  updateSent("r1", "a", null);
});

test("déjà remis : la retouche attend le message rendu, montrée tout de suite", () => {
  addSent("r2", entry("b", "Je regarde demain", { sentText: "Je regarde demain" }));
  assert.equal(retouchSent("r2", "b", "Je regarde ce soir"), "pending");
  const shown = withSent([], sentIn("r2"), Date.now()).messages.at(-1)!;
  assert.equal(shown.text, "Je regarde ce soir");
  assert.equal(shown.edited, true);
  // Teams rend le message avec son premier texte : il est retrouvé, la retouche part avec lui.
  const real: ThreadMessage = { id: "42", sender: "Moi", text: "Je regarde demain", at: "10:00", mine: true };
  const other = { ...real, id: "41" };
  assert.equal(withSent([other], sentIn("r2"), Date.now()).matched.length, 0);
  updateSent("r2", "b", { state: undefined, messageId: "42" });
  assert.equal(withSent([other], sentIn("r2"), Date.now()).matched.length, 0);
  const res = withSent([other, real], sentIn("r2"), Date.now());
  assert.equal(res.waiting.length, 0);
  assert.equal(res.matched.length, 1);
  assert.equal(res.matched[0].real.id, "42");
  assert.equal(res.matched[0].sent.pendingEdit, "Je regarde ce soir");
  updateSent("r2", "b", null);
});

test("↑ ne retouche que le dernier envoi d'ici, en texte simple, pas refusé", () => {
  assert.equal(retouchable("r3"), null);
  addSent("r3", entry("c", "Coucou"));
  assert.equal(retouchable("r3")?.id, "c");
  updateSent("r3", "c", { state: "failed" });
  assert.equal(retouchable("r3"), null);
  addSent("r3", entry("d", "Voir capture", { job: job("Voir capture", { mentions: ["Ana"] }) }));
  assert.equal(retouchable("r3"), null);
  assert.equal(retouchSent("r3", "absent", "x"), false);
});
