// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionOf, handledItems, toInboxFilter, withoutHandled } from "../src/lib/pending.ts";

const none = { watchlist: [], drafts: [], followUps: [], archived: {} };

test("à traiter : non-lu, réponse à relire et relance forment une seule catégorie", () => {
  const map = attentionOf({
    ...none,
    watchlist: [{ threadId: "a", unread: true }, { threadId: "b" }, { threadId: "c" }, { threadId: "d" }],
    drafts: [{ threadId: "b" }],
    followUps: [{ threadId: "c" }],
  });
  assert.deepEqual([...map.keys()].sort(), ["a", "b", "c"]);
});

test("à traiter : une conversation compte une fois, la réponse prête l'emporte", () => {
  const map = attentionOf({
    ...none,
    watchlist: [{ threadId: "a", unread: true }],
    drafts: [{ threadId: "a" }, { threadId: "a" }],
    followUps: [{ threadId: "a" }],
  });
  assert.deepEqual([...map], [["a", "draft"]]);
});

test("à traiter : un non-lu en sourdine ou archivé ne compte pas, une réponse prête si", () => {
  const watchlist = [
    { threadId: "sourdine", unread: true, muted: true },
    { threadId: "archivée", unread: true },
  ];
  const archived = { archivée: {} };
  assert.equal(attentionOf({ ...none, watchlist, archived }).size, 0);
  assert.equal(attentionOf({ ...none, watchlist, archived, drafts: [{ threadId: "sourdine" }, { threadId: "archivée" }] }).size, 2);
});

test("filtre enregistré : « Non lus » devient « À traiter », jamais « Tout »", () => {
  assert.equal(toInboxFilter("unread"), "pending");
  assert.equal(toInboxFilter("pending"), "pending");
  assert.equal(toInboxFilter(null), "all");
});

test("traité : disparaît au geste, revient à l'annulation, une nouvelle réponse reste visible", () => {
  const state = {
    ...none,
    drafts: [{ id: "d1", threadId: "a" }, { id: "d2", threadId: "b" }],
    followUps: [{ id: "f1", threadId: "a" }],
  };
  const items = handledItems(state, "a");
  assert.deepEqual(items, { drafts: ["d1"], followUps: ["f1"] });
  const ids = new Set([...items.drafts, ...items.followUps]);
  assert.deepEqual([...attentionOf(withoutHandled(state, ids)).keys()], ["b"]);
  const refreshed = { ...state, drafts: [...state.drafts, { id: "d3", threadId: "a" }] };
  assert.equal(attentionOf(withoutHandled(refreshed, ids)).get("a"), "draft");
  assert.equal(attentionOf(withoutHandled(state, new Set())).get("a"), "draft");
});

test("à traiter : une réponse préparée vue ne signale plus sa conversation, un nouveau message si", () => {
  const drafts = [{ threadId: "a", seen: true }];
  assert.equal(attentionOf({ ...none, watchlist: [{ threadId: "a" }], drafts }).size, 0);
  assert.equal(attentionOf({ ...none, watchlist: [{ threadId: "a", unread: true }], drafts }).get("a"), "unread");
  assert.equal(attentionOf({ ...none, drafts, followUps: [{ threadId: "a" }] }).get("a"), "followUp");
});
