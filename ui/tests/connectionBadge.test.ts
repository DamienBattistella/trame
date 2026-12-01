// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionBadgeState } from "../src/lib/connectionBadge.ts";

test("badge : rien quand le moteur répond, ni avant la première connexion", () => {
  assert.equal(connectionBadgeState(true, false, true, false), null);
  assert.equal(connectionBadgeState(false, false, false, true), null);
});

test("badge : moteur perdu, d'abord « Hors ligne », puis la relance proposée", () => {
  assert.equal(connectionBadgeState(false, false, true, false), "offline");
  assert.equal(connectionBadgeState(false, false, true, true), "stalled");
});

test("badge : la démo reste la démo", () => {
  assert.equal(connectionBadgeState(false, true, true, true), "demo");
});
