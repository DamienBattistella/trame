import assert from "node:assert/strict";
import test from "node:test";
import { ListWidthPreferences } from "../src/lib/listWidths.ts";

const initial = { conversationListWidth: 290, mailListWidth: 320, callPaneWidth: null };

test("une largeur s’affiche immédiatement et reprend la dernière largeur enregistrée au refus", async () => {
  const preferences = new ListWidthPreferences(initial);
  const displayed: (number | null)[] = [];
  const started: number[] = [];
  const show = (value: number | null) => displayed.push(value);
  const first = Promise.withResolvers<boolean>();
  const accepted = preferences.save("conversationListWidth", 400, () => {
    started.push(400);
    return first.promise;
  }, show);
  const refused = preferences.save("conversationListWidth", 500, async () => {
    started.push(500);
    return false;
  }, show);
  assert.deepEqual(displayed, [400, 500]);
  await Promise.resolve();
  assert.deepEqual(started, [400]);
  first.resolve(true);
  await accepted;
  await refused;
  assert.deepEqual(started, [400, 500]);
  assert.deepEqual(displayed, [400, 500, 400]);
});

test("une lecture en cours ne remplace pas une largeur modifiée entre-temps", async () => {
  const preferences = new ListWidthPreferences(initial);
  const beforeRead = preferences.pending;
  const saved = preferences.save("mailListWidth", 450, async () => true, () => {});
  assert.deepEqual(preferences.load(initial, beforeRead), { conversationListWidth: 290, callPaneWidth: null });
  await saved;
  assert.deepEqual(preferences.load({ ...initial, mailListWidth: 450 }, preferences.pending), {
    ...initial, mailListWidth: 450,
  });
});
