// Raccourcis de la section Mails : muets pendant la saisie, et jamais répétés quand ils déplacent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mailActionFromKey } from "../src/lib/shortcuts.ts";

const key = (k: string, over: Record<string, unknown> = {}) =>
  ({ key: k, code: "", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, target: null, ...over }) as unknown as KeyboardEvent;

test("chaque touche a son geste", () => {
  const alt = { altKey: true };
  for (const [e, action] of [
    [key("a", alt), "archive"], [key("m", alt), "read"], [key("f", alt), "flag"], [key("r"), "reply"], [key("R", { shiftKey: true }), "replyAll"],
    [key("Delete"), "delete"], [key("z"), "undo"], [key("z", { ctrlKey: true }), "undo"], [key("ArrowDown", alt), "nextUnread"], [key("ArrowUp", alt), "previousUnread"],
    [key("ArrowDown", { ...alt, shiftKey: true }), "next"], [key("ArrowUp", { ...alt, shiftKey: true }), "previous"],
  ] as const) assert.equal(mailActionFromKey(e), action);
  for (const e of [key("a"), key("r", { ctrlKey: true }), key("r", alt), key("ArrowDown"), key("Z", { ctrlKey: true, shiftKey: true }), key("Delete", { shiftKey: true })])
    assert.equal(mailActionFromKey(e), null);
});

test("rien pendant la saisie ; une touche tenue ne vide pas la boîte", () => {
  const typing = { target: { tagName: "TEXTAREA" } };
  for (const e of [key("r", typing), key("z", typing), key("z", { ...typing, ctrlKey: true }), key("Delete", typing), key("a", { ...typing, altKey: true })])
    assert.equal(mailActionFromKey(e), null);
  assert.equal(mailActionFromKey(key("a", { altKey: true, repeat: true })), null);
  assert.equal(mailActionFromKey(key("Delete", { repeat: true })), null);
  assert.equal(mailActionFromKey(key("ArrowDown", { altKey: true, repeat: true })), "nextUnread");
});
