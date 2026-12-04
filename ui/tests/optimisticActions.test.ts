// Interface optimiste, au-delà de l'envoi : gestes sur les mails (lu, indicateur, archive,
// suppression) appliqués au clic et défaits au refus, réactions gardées par-dessus les relectures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { endMailGesture, mailWatchState, setMailInbox, startMailGesture } from "../src/lib/mailWatch.ts";
import { ensureReaction } from "../src/lib/reactions.ts";
import type { MailMessage, ThreadMessage } from "../src/types.ts";

const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana Martin", address: "ana@ex.fr" }, to: [], cc: [], replyTo: [],
  received: null, read: false, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, flagged: false, webLink: "", body: "", ...over,
} as MailMessage);
const at = (h: number) => new Date(Date.UTC(2026, 11, 4, h));
const box = () => [mail({ id: "a", conversationId: "c1", received: at(10) }), mail({ id: "b", conversationId: "c1", received: at(9) }), mail({ id: "c", conversationId: "c2", received: at(8) })];
const ids = () => (mailWatchState().inbox ?? []).map((m) => m.id);
const byId = (id: string) => mailWatchState().inbox!.find((m) => m.id === id)!;

test("lu : appliqué au clic, gardé si la boîte est relue avant la réponse d'Outlook", () => {
  setMailInbox(box(), null, true);
  const t = startMailGesture(["a", "b"], { read: true });
  assert.equal(byId("a").read, true);
  assert.equal(mailWatchState().unread, 1);
  setMailInbox(box(), null, true);
  assert.equal(byId("a").read, true, "une relecture ne défait pas un geste en cours");
  endMailGesture(t);
  setMailInbox(box(), null, true);
  assert.equal(byId("a").read, false, "fini, le geste ne s'impose plus à la boîte relue");
});

test("un refus remet comme avant seulement les mails non traités", () => {
  setMailInbox(box(), null, true);
  const t = startMailGesture(["a", "b"], { read: true });
  endMailGesture(t, ["b"]);
  assert.equal(byId("a").read, true);
  assert.equal(byId("b").read, false);
});

test("un refus ne défait pas un geste plus récent sur le même champ", () => {
  setMailInbox(box(), null, true);
  const first = startMailGesture(["a"], { read: true });
  const second = startMailGesture(["a"], { read: false });
  endMailGesture(first, ["a"]);
  assert.equal(byId("a").read, false);
  endMailGesture(second);
});

test("archive : le fil quitte la liste au clic, un mail refusé revient à sa place", () => {
  setMailInbox(box(), null, true);
  const t = startMailGesture(["a", "b"], null);
  assert.deepEqual(ids(), ["c"]);
  setMailInbox(box(), null, true);
  assert.deepEqual(ids(), ["c"], "une relecture ne fait pas revenir un mail en cours d'archivage");
  endMailGesture(t, ["b"]);
  assert.deepEqual(ids(), ["b", "c"]);
});

test("un mail absent de la boîte n'est pas touché", () => {
  setMailInbox(box(), null, true);
  const t = startMailGesture(["zz"], { flagged: true });
  endMailGesture(t, ["zz"]);
  assert.deepEqual(ids(), ["a", "b", "c"]);
});

const msg = (over: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: "1", sender: "Ana", text: "Salut", at: "10:00", mine: false, reactions: [], reaction_counts: [], ...over });

test("une réaction en route reste montrée sur une relecture, sans être comptée deux fois", () => {
  const read = [msg()];
  const once = ensureReaction(read, read[0], "like", false, "👍");
  assert.deepEqual(once[0].reactions, ["like"]);
  assert.equal(once[0].reaction_counts![0].count, 1);
  const again = ensureReaction(once, msg(), "like", false, "👍");
  assert.equal(again, once);
  // Teams la montre déjà (relue) : rien n'est ajouté.
  const shown = [msg({ reactions: ["like"], reaction_counts: [{ key: "like", emoji: "👍", count: 2, mine: true }] })];
  assert.equal(ensureReaction(shown, msg(), "like", false, "👍"), shown);
});

test("un refus défait la réaction : retirée si elle avait été mise", () => {
  const list = [msg({ reactions: ["like"], reaction_counts: [{ key: "like", emoji: "👍", count: 1, mine: true }] })];
  const back = ensureReaction(list, list[0], "like", true, "👍");
  assert.deepEqual(back[0].reactions, []);
  assert.deepEqual(back[0].reaction_counts, []);
});
