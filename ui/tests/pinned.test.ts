// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pinnedWhen } from "../src/lib/pinned.ts";

test("épinglé : jour/mois cette année, avec l'année sinon, rien si illisible", () => {
  const now = new Date(2026, 11, 3, 12);
  assert.equal(pinnedWhen(new Date(2026, 10, 24, 9).toISOString(), now), "24/11");
  assert.equal(pinnedWhen(new Date(2025, 0, 5, 9).toISOString(), now), "05/01/2025");
  assert.equal(pinnedWhen("", now), "");
  assert.equal(pinnedWhen("hier", now), "");
});
