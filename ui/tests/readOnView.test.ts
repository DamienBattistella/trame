import { test } from "node:test";
import assert from "node:assert/strict";
import { READ_RETRY_MS, ReadMarker, withReading } from "../src/lib/readOnView.ts";

const seen = { latest: true, atBottom: true, focused: true };

test("message arrivé fenêtre en arrière-plan : lu en revenant sur Trame, sans autre geste", () => {
  const m = new ReadMarker();
  assert.equal(m.wait({ ...seen, focused: false }, true, "1", 0), null);
  assert.equal(m.wait(seen, true, "1", 5000), 0);
});

test("pas lu tant qu'on lit plus haut ou que le dernier message n'est pas affiché", () => {
  const m = new ReadMarker();
  assert.equal(m.wait({ ...seen, atBottom: false }, true, "1", 0), null);
  assert.equal(m.wait({ ...seen, latest: false }, true, "1", 0), null);
  assert.equal(m.wait(seen, true, "1", 0), 0);
});

test("refusé par Teams : essais espacés puis plus rien, un nouveau message ou un retour réessaie", () => {
  const m = new ReadMarker();
  m.started("1", 0);
  assert.equal(m.wait(seen, true, "1", 1000), READ_RETRY_MS[0] - 1000);
  m.started("1", READ_RETRY_MS[0]);
  assert.equal(m.wait(seen, true, "1", READ_RETRY_MS[0]), READ_RETRY_MS[1]);
  m.started("1", 200_000);
  assert.equal(m.wait(seen, true, "1", 900_000), null);
  assert.equal(m.wait(seen, true, "2", 900_000), 0);
  assert.equal(m.wait({ ...seen, focused: false }, true, "1", 900_000), null);
  assert.equal(m.wait(seen, true, "1", 900_000), 0);
});

test("lecture en cours : plus non lue tout de suite, un nouveau message se voit, un refus la ramène", () => {
  const at = (id: string) => ({ watchlist: [{ threadId: "a", unread: true, lastPreviewMessageId: id }, { threadId: "b", unread: true }] });
  const unread = (s: ReturnType<typeof at>) => s.watchlist.filter((w) => w.unread).map((w) => w.threadId);
  const reading = new Map([["a", "10"]]);
  assert.deepEqual(unread(withReading(at("10"), reading)), ["b"]);
  assert.deepEqual(unread(withReading(at("11"), reading)), ["a", "b"]);
  assert.deepEqual(unread(withReading(at("10"), new Map())), ["a", "b"]);
});
