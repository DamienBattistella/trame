// Coyote time sur les listes : rien ne bouge sous la souris, le contenu se met à jour sur place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOLD_MS, MAX_HOLD_MS, holdEnd, holdOrder } from "../src/lib/heldList.ts";

type Row = { id: string; unread?: boolean };
const key = (r: Row) => r.id;
const ids = (rows: Row[]) => rows.map(key);

test("pendant le gel, une conversation qui remonte garde sa place, son contenu suit", () => {
  const shown = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const next = [{ id: "c", unread: true }, { id: "a" }, { id: "b" }];
  const held = holdOrder(shown, next, key);
  assert.deepEqual(ids(held), ["a", "b", "c"]);
  assert.equal(held[2].unread, true);
});

test("pendant le gel, une nouvelle ligne attend et une ligne partie reste", () => {
  const shown = [{ id: "a" }, { id: "b" }];
  const held = holdOrder(shown, [{ id: "n" }, { id: "b" }], key);
  assert.deepEqual(ids(held), ["a", "b"]);
  assert.equal(held[0], shown[0]);
});

test("fin du gel : après le dernier mouvement, jamais plus de MAX_HOLD_MS d'affilée", () => {
  assert.equal(holdEnd(1000, 0), 1000 + HOLD_MS);
  assert.equal(holdEnd(5000, 1000), 5000 + HOLD_MS);
  assert.equal(holdEnd(1000 + MAX_HOLD_MS, 1000), 0);
});
