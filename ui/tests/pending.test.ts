// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionOf, toInboxFilter } from "../src/lib/pending.ts";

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
