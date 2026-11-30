// Veille des mails : quels mails comptent, ce qui est nouveau, une seule notification par arrivée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { arrivalNotice, mailWatchState, newArrivals, setMailWatch, subscribeMailWatch, unreadFocused } from "../src/lib/mailWatch.ts";
import type { MailMessage } from "../src/types.ts";

const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana Martin", address: "ana@ex.fr" }, to: [], cc: [],
  received: null, read: false, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, body: "", ...over,
});

test("compte les fils Prioritaire non lus, pas les Autres, les lus ni les brouillons", () => {
  const box = [mail({ id: "a", conversationId: "c1" }), mail({ id: "b", conversationId: "c1" }), mail({ id: "c", conversationId: "c2", focused: false }),
    mail({ id: "d", conversationId: "c3", read: true }), mail({ id: "e", conversationId: "c4", draft: true }), mail({ id: "f", conversationId: "c5" })];
  assert.equal(unreadFocused(box), 2);
});

test("rien de nouveau à la première lecture, puis seulement les Prioritaire non lus inconnus", () => {
  const box = [mail({ id: "a" }), mail({ id: "b", focused: false })];
  assert.deepEqual(newArrivals(null, box), []);
  const next = [mail({ id: "n1" }), mail({ id: "n2", focused: false }), mail({ id: "n3", read: true }), ...box];
  assert.deepEqual(newArrivals(new Set(box.map((m) => m.id)), next).map((m) => m.id), ["n1"]);
});

test("une notification : expéditeur et objet pour un mail, compte et noms pour plusieurs", () => {
  assert.equal(arrivalNotice([]), null);
  assert.deepEqual(arrivalNotice([mail({ subject: "Devis" })]), { title: "Mail de Ana Martin", body: "Devis" });
  const many = ["Ana", "Marc", "Léa", "Paul", "Ana"].map((n, i) => mail({ id: String(i), from: { name: n, address: "" } }));
  assert.deepEqual(arrivalNotice(many), { title: "5 nouveaux mails", body: "Ana, Marc, Léa et 1 autre" });
});

test("l'état partagé prévient ses abonnés", () => {
  let calls = 0;
  const off = subscribeMailWatch(() => calls++);
  setMailWatch({ unread: 4 });
  assert.equal(mailWatchState().unread, 4);
  off();
  setMailWatch({ unread: 0 });
  assert.equal(calls, 1);
});
