// node --test tests/ : l'infobulle d'une réaction, avec les noms quand Teams les donne.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reactionPeople } from "../src/types.ts";

test("avec les noms : une personne par ligne, le reste compté", () => {
  const t = { key: "surprised", emoji: "😮", count: 5, mine: false, people: ["Santiago Monteagudo", "Gilles Hortion", "Marion Guernoté"] };
  assert.deepEqual(reactionPeople(t), ["Santiago Monteagudo", "Gilles Hortion", "Marion Guernoté", "et 2 autres"]);
});

test("la tienne en tête", () => {
  const t = { key: "like", emoji: "👍", count: 2, mine: true, people: ["Ana Lima"] };
  assert.deepEqual(reactionPeople(t), ["Toi", "Ana Lima"]);
});

test("sans les noms : un décompte", () => {
  assert.deepEqual(reactionPeople({ key: "like", emoji: "👍", count: 3, mine: true }), ["Toi et 2 autres"]);
  assert.deepEqual(reactionPeople({ key: "like", emoji: "👍", count: 1, mine: false, people: [] }), ["1 personne"]);
});
