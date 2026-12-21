// node --test tests/ : réponse à relire périmée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { staleDraftShown } from "../src/lib/draftStale.ts";

test("le signal suit la proposition tant qu'elle n'est pas retouchée", () => {
  const draft = { stale: true, proposal: "Je regarde." };
  assert.equal(staleDraftShown(draft, ""), true);
  assert.equal(staleDraftShown(draft, " Je regarde. "), true);
  assert.equal(staleDraftShown(draft, "Je regarde, et je reviens vers toi."), false);
  assert.equal(staleDraftShown({ ...draft, stale: false }, ""), false);
  assert.equal(staleDraftShown(null, ""), false);
});
