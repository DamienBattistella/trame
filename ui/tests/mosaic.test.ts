// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mosaicTiles } from "../src/lib/mosaic.ts";

test("mosaïque : rien sous deux visages, puis 2 moitiés, 1 + 2, 4 quarts", () => {
  assert.deepEqual(mosaicTiles(0), []);
  assert.deepEqual(mosaicTiles(1), []);
  assert.equal(mosaicTiles(2).length, 2);
  assert.deepEqual(mosaicTiles(3)[0], [1, 1, 1, 2]);
  assert.equal(mosaicTiles(4).length, 4);
  assert.equal(mosaicTiles(9).length, 4);
  // Chaque mosaïque couvre exactement la grille 2×2.
  for (const n of [2, 3, 4]) assert.equal(mosaicTiles(n).reduce((a, [, , w, h]) => a + w * h, 0), 4);
});
