import { test } from "node:test";
import assert from "node:assert/strict";
import { arrivals, jumpLabel, unseenCount } from "../src/lib/threadScroll.ts";

const m = (mine = false) => ({ mine });

test("arrivals : messages ajoutés après le dernier connu", () => {
  const msgs = [m(), m(true), m(), m()];
  assert.deepEqual(arrivals(["a", "b"], ["a", "b", "c", "d"], msgs), [m(), m()]);
});

test("arrivals : rien de neuf, ou historique chargé en tête", () => {
  assert.deepEqual(arrivals(["b", "c"], ["a", "b", "c"], [m(), m(), m()]), []);
});

test("arrivals : sans repère commun ou premier affichage → null", () => {
  assert.equal(arrivals([], ["a"], [m()]), null);
  assert.equal(arrivals(["x"], ["a", "b"], [m(), m()]), null);
});

test("unseenCount ignore tes propres messages", () => {
  assert.equal(unseenCount([m(), m(true), m()]), 2);
  assert.equal(unseenCount([]), 0);
});

test("jumpLabel", () => {
  assert.equal(jumpLabel(0), "Aller au dernier message");
  assert.equal(jumpLabel(1), "1 nouveau message");
  assert.equal(jumpLabel(3), "3 nouveaux messages");
  assert.equal(jumpLabel(150), "99+ nouveaux messages");
});
