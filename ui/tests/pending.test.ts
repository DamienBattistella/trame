// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingCount } from "../src/lib/pending.ts";

test("pastille : une conversation en sourdine non lue ne compte pas", () => {
  assert.equal(pendingCount([{ threadId: "a", unread: true, muted: true }], []), 0);
  assert.equal(pendingCount([{ threadId: "a", unread: true }], []), 1);
});

test("pastille : un brouillon compte, même en sourdine, et une conversation une seule fois", () => {
  const watchlist = [
    { threadId: "a", unread: true, muted: true },
    { threadId: "b", unread: true },
    { threadId: "c", unread: false },
  ];
  assert.equal(pendingCount(watchlist, [{ threadId: "a" }, { threadId: "b" }]), 2);
});
