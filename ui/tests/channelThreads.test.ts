// node --test tests/ : les réponses d'un canal sous leur publication.
import { test } from "node:test";
import assert from "node:assert/strict";
import { threadOrder } from "../src/lib/channelThreads.ts";

const msg = (id: string, root: string | null = null) => ({ id, sender: "X", text: id, at: "", mine: false, thread_root: root });

test("chaque réponse vient sous sa publication, dans son ordre ; une orpheline reste à sa place", () => {
  const { messages, reply } = threadOrder([msg("1"), msg("2"), msg("3", "1"), msg("4", "2"), msg("5", "1"), msg("6", "999")]);
  assert.deepEqual(messages.map((m) => m.id), ["1", "3", "5", "2", "4", "6"]);
  assert.deepEqual(reply, [false, true, true, false, true, false]);
});

test("sans fil de réponses : rien ne bouge", () => {
  const { messages, reply } = threadOrder([msg("1"), msg("2")]);
  assert.deepEqual(messages.map((m) => m.id), ["1", "2"]);
  assert.deepEqual(reply, [false, false]);
});
