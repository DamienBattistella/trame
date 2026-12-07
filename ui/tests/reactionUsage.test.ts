import { test } from "node:test";
import assert from "node:assert/strict";
import { REACTIONS } from "../src/types.ts";
import { countReaction, parseReactionUsage, quickReactionsByUsage } from "../src/lib/reactionUsage.ts";

test("la barre trie par fréquence et garde l'ordre par défaut pour les ex æquo", () => {
  const defaults = ["like", "heart", "laugh", "surprised", "sad", "angry"];
  assert.deepEqual(quickReactionsByUsage({}).map(({ key }) => key), defaults);
  const usage = { sad: 1, heart: 3, angry: 3 };
  assert.deepEqual(quickReactionsByUsage(usage).map(({ key }) => key), [
    "heart", "angry", "sad", "like", "laugh", "surprised",
  ]);
  assert.deepEqual(REACTIONS.map(({ key }) => key), defaults);
});

test("le pouce avec une teinte compte avec les autres pouces et le classement se recharge", () => {
  const first = countReaction({}, "yes-tone3");
  const second = countReaction(first, "yes");
  assert.deepEqual(first, { like: 1 });
  assert.deepEqual(second, { like: 2 });
  assert.equal(countReaction(second, "fire"), second);
  assert.deepEqual(parseReactionUsage(JSON.stringify(second)), second);
});

test("un stockage absent ou invalide revient à l'ordre par défaut", () => {
  assert.deepEqual(parseReactionUsage(null), {});
  assert.deepEqual(parseReactionUsage("{"), {});
  assert.deepEqual(parseReactionUsage('{"sad":2,"like":"3","laugh":-1,"heart":1.5,"fire":8}'), { sad: 2 });
});
