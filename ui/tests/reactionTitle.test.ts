// node --test tests/ : l'infobulle d'une réaction, avec les noms quand Teams les donne.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reactionTitle } from "../src/types.ts";

test("avec les noms : l'emoji puis une personne par ligne, le reste compté", () => {
  const t = { key: "surprised", emoji: "😮", count: 5, mine: false, people: ["Santiago Monteagudo", "Gilles Hortion", "Marion Guernoté"] };
  assert.equal(reactionTitle(t, "Surpris"), "Surpris\nSantiago Monteagudo\nGilles Hortion\nMarion Guernoté\net 2 autres");
});

test("la tienne en tête, et l'action possible à la fin", () => {
  const t = { key: "like", emoji: "👍", count: 2, mine: true, people: ["Ana Lima"] };
  assert.equal(reactionTitle(t, "J'aime", "cliquer pour retirer"), "J'aime\nToi\nAna Lima\ncliquer pour retirer");
});

test("sans les noms : le compte comme avant", () => {
  assert.equal(reactionTitle({ key: "like", emoji: "👍", count: 3, mine: true }, "J'aime"), "Toi et 2 autres : J'aime");
  assert.equal(reactionTitle({ key: "like", emoji: "👍", count: 1, mine: false, people: [] }, "J'aime", "x"), "1 personne : J'aime · x");
});
