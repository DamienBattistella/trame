import assert from "node:assert/strict";
import test from "node:test";
import type { Result } from "../src/api.ts";
import { containsPreviewMessage, DiscussionHistoryCache, type DiscussionHistory } from "../src/lib/discussionHistory.ts";

const history = (text: string): Result<DiscussionHistory> => ({
  ok: true,
  messages: [{ id: "1", text, sender: "Marie", at: "10:00", mine: false }],
  top: false,
  meeting: null,
});

test("the thread only catches up with the sidebar once it includes the preview message or a newer one", () => {
  const first = history("Dernier message visible");
  assert.ok(first.ok);
  assert.equal(containsPreviewMessage(first, "2"), false);
  assert.equal(containsPreviewMessage(first, "1"), true);
  assert.equal(containsPreviewMessage(first, null), true);

  const newer = { ...first, messages: [{ ...first.messages[0], id: "10" }] };
  assert.equal(containsPreviewMessage(newer, "2"), true);
  assert.equal(containsPreviewMessage(newer, "unknown"), false);
});

test("a recently opened discussion reuses its own history and loaded depth", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const cache = new DiscussionHistoryCache();
  await cache.read("a", 60, 2, false, async () => history("Premier fil"));
  await cache.read("b", 30, 0, false, async () => history("Autre fil"));

  const reopened = cache.reuse("a", 2);
  assert.equal(reopened?.messages[0].text, "Premier fil");
  assert.equal(reopened?.last, 60);
  assert.equal(cache.reuse("a", 3), undefined);
  t.mock.timers.tick(30_000);
  assert.equal(cache.reuse("a", 2), undefined);
  assert.equal(cache.peek("a")?.messages[0].text, "Premier fil");

  await cache.read("a", 60, 3, false, async () => ({ ok: false, error: "Teams indisponible" }));
  assert.equal(cache.peek("a")?.messages[0].text, "Premier fil");
});

test("a quick return shares an in-flight read and a newer refresh wins", async () => {
  const cache = new DiscussionHistoryCache();
  let resolveFirst!: (result: Result<DiscussionHistory>) => void;
  const first = cache.read("a", 30, 0, false, () => new Promise((resolve) => { resolveFirst = resolve; }));
  const second = cache.read("a", 30, 0, false, async () => assert.fail("duplicate history request"));
  assert.equal(first, second);

  await cache.read("a", 30, 0, true, async () => history("Relecture"));
  resolveFirst(history("Ancienne lecture"));
  await first;
  assert.equal(cache.reuse("a", 0)?.messages[0].text, "Relecture");
});

test("a successful local edit remains visible on return despite an older pending read", async () => {
  const cache = new DiscussionHistoryCache();
  await cache.read("a", 30, 0, false, async () => history("À modifier"));
  const pending = cache.read("a", 30, 0, false, async () => history("À modifier"));
  cache.updateMessages("a", (messages) => messages.map((message) => ({ ...message, text: "Modifié" })));
  await pending;
  assert.equal(cache.reuse("a", 0)?.messages[0].text, "Modifié");
});

test("returning to a discussion remembers that paging did not find older messages", async () => {
  const cache = new DiscussionHistoryCache();
  await cache.read("a", 30, 0, false, async () => history("Dernier message"));
  await cache.read("a", 60, 0, false, async () => history("Dernier message"));
  assert.equal(cache.reuse("a", 0)?.limited, true);
});
