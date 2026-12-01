// Veille des mails : quels mails comptent, ce qui est nouveau, une seule notification par arrivée,
// et la boîte partagée entre la veille et la section Mails.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arrivalNotice, changeMailInbox, mailWatchState, newArrivals, newestReceived, setMailInbox, setMailWatch, staleThreads, subscribeMailWatch,
  unreadFocused,
} from "../src/lib/mailWatch.ts";
import type { MailMessage } from "../src/types.ts";

const mail = (over: Partial<MailMessage>): MailMessage => ({
  id: "m", conversationId: "c", subject: "Devis", from: { name: "Ana Martin", address: "ana@ex.fr" }, to: [], cc: [], replyTo: [],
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

test("un vieux mail non lu qui rentre dans la fenêtre des 50 n'est pas une arrivée", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 30, h));
  const since = at(10).getTime();
  const box = [mail({ id: "vieux", received: at(2) }), mail({ id: "pile", received: at(10) }), mail({ id: "neuf", received: at(11) }), mail({ id: "connu", received: at(12) })];
  assert.deepEqual(newArrivals(new Set(["connu"]), box, since).map((m) => m.id), ["pile", "neuf"]);
  assert.equal(newestReceived(box), at(12).getTime());
  assert.equal(newestReceived([mail({})]), 0);
});

test("une boîte lue est publiée : liste, compteur, heure ; un moi vide ne remplace pas le moi connu", () => {
  const ana = { name: "Ana", address: "ana@ex.fr" };
  let calls = 0;
  const off = subscribeMailWatch(() => calls++);
  assert.ok(setMailInbox([mail({ id: "a", conversationId: "c1" }), mail({ id: "b", conversationId: "c2", read: true })], ana, true, undefined, 1000));
  off();
  const s = mailWatchState();
  assert.equal(calls, 1);
  assert.deepEqual([s.inbox?.length, s.unread, s.readAt, s.ready, s.canSend, s.me?.address], [2, 1, 1000, true, true, "ana@ex.fr"]);
  setMailInbox([], { name: "", address: "" }, false, undefined, 2000);
  assert.deepEqual([mailWatchState().me?.address, mailWatchState().unread, mailWatchState().canSend, mailWatchState().readAt], ["ana@ex.fr", 0, false, 2000]);
});

test("un geste part de la boîte du moment sans modifier les mails, et périme la lecture partie avant lui", () => {
  const a = mail({ id: "a", conversationId: "c1" });
  const b = mail({ id: "b", conversationId: "c2" });
  setMailInbox([a, b], null, true, undefined, 1000);
  const gen = mailWatchState().gen;
  // Marqué lu : une copie, le mail d'origine n'est pas touché, le compteur du rail suit.
  const next = changeMailInbox((list) => list.map((m) => (m.id === "a" ? { ...m, read: true } : m)));
  assert.equal(a.read, false);
  assert.deepEqual([next?.[0].read, mailWatchState().unread, mailWatchState().gen], [true, 1, gen + 1]);
  // Une lecture partie avant le geste ramènerait l'ancien état : elle est abandonnée.
  assert.equal(setMailInbox([a, b], null, true, gen, 3000), false);
  assert.deepEqual([mailWatchState().inbox?.[0].read, mailWatchState().readAt], [true, 1000]);
  // Archive partielle : seul le mail déplacé quitte la liste, à partir de la liste du moment.
  setMailInbox([mail({ id: "n" }), ...(mailWatchState().inbox ?? [])], null, true, mailWatchState().gen, 4000);
  changeMailInbox((list) => list.filter((m) => m.id !== "a"));
  assert.deepEqual(mailWatchState().inbox?.map((m) => m.id), ["n", "b"]);
  // Une lecture partie après le geste est acceptée.
  assert.ok(setMailInbox([b], null, true, mailWatchState().gen, 5000));
});

test("sans boîte lue, un geste ne publie rien", () => {
  setMailWatch({ inbox: null });
  assert.equal(changeMailInbox((list) => list), null);
  assert.equal(mailWatchState().inbox, null);
});

test("seuls les fils où la boîte montre un mail qu'ils n'ont pas sont à relire", () => {
  const cached = new Map([
    ["c1", { messages: [mail({ id: "a", conversationId: "c1" })] }],
    ["c2", { messages: [mail({ id: "b", conversationId: "c2" }), mail({ id: "moi", conversationId: "c2" })] }],
    ["c3", { messages: [mail({ id: "z", conversationId: "c3" })] }],
  ]);
  // c1 a reçu « neuf » ; c2 n'a rien de nouveau ; c3 n'est plus dans la boîte (archivé) : il reste.
  const box = [mail({ id: "neuf", conversationId: "c1" }), mail({ id: "a", conversationId: "c1" }), mail({ id: "b", conversationId: "c2" }), mail({ id: "x", conversationId: "c9" })];
  assert.deepEqual(staleThreads(box, cached), ["c1"]);
  assert.deepEqual(staleThreads([], cached), []);
});
