// Logique pure de l'interface pour la lecture enrichie (docs/teams-web-api.md § 23) : activité
// marquée lue (affichage immédiat, « en cours », retour arrière), « Vu par … », cadence du
// signal « en train d'écrire », fil ouvert sur un message et prolongé dans les deux sens.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TeamsActivityItem } from "../src/api.ts";
import type { MessageHit, ThreadMessage } from "../src/types.ts";
import { type ActivityRow, groupReactions, markActivityRead, markAllActivityRead, restoreActivityUnread, rowPending, rowUnread, unreadIdsOf } from "../src/lib/teamsActivity.ts";
import { readersLabel, receiptsKey, seenLine, seenSource, type ThreadReceipts } from "../src/lib/receipts.ts";
import { OutgoingTyping, TYPING_EVERY_MS, typingAllowed } from "../src/lib/typingSignal.ts";
import { atPresent, foundIndex, hasMessage, jumpHit, liveSpan, mergeNewer, mergeOlder, needsWindow, openWindow, quotedIndex } from "../src/lib/threadWindow.ts";

const item = (id: string | null, over: Partial<TeamsActivityItem> = {}): TeamsActivityItem => ({
  kind: "mention", type: "mention", subtype: "", at: "2026-11-20T10:00:00", from: "Ana Lima", conversation: "Équipe", threadId: "19:a@thread.v2",
  messageId: "1795000000001", preview: "Tu peux regarder ?", place: "group", reaction: "", emoji: "", app: "", team: "", members: 3, privateChannel: false, unread: true, id, ...over,
});
const rowOf = (head: TeamsActivityItem, others: TeamsActivityItem[] = []): ActivityRow => ({ type: "activity", at: head.at, item: head, others });

// ---- Activité : lu tout de suite, « en cours », retour arrière --------------------------------
test("ouvrir une ligne marque lues ses notifications non lues, et seulement elles", () => {
  const items = [item("1"), item("2", { unread: false }), item("3"), item(null)];
  const { items: next, changed } = markActivityRead(items, ["1", "2", "9"]);
  assert.deepEqual(changed, ["1"]); // « 2 » était déjà lue, « 9 » n'existe pas
  assert.deepEqual(next.map((a) => a.unread), [false, false, true, true]);
  assert.equal(items[0].unread, true); // la liste d'origine n'est pas modifiée
  // Rien à changer : la même liste (pas de nouveau rendu).
  assert.equal(markActivityRead(items, ["2"]).items, items);
});

test("un refus de Teams remet non lues les seules notifications changées", () => {
  const items = [item("1"), item("2", { unread: false }), item("3")];
  const all = markAllActivityRead(items);
  assert.deepEqual(all.changed, ["1", "3"]);
  assert.ok(all.items.every((a) => !a.unread));
  const back = restoreActivityUnread(all.items, all.changed);
  assert.deepEqual(back.map((a) => a.unread), [true, false, true]); // « 2 » reste lue
  assert.equal(restoreActivityUnread(all.items, []), all.items);
  // Échec partiel : une seule revient.
  assert.deepEqual(restoreActivityUnread(all.items, ["3"]).map((a) => a.unread), [false, false, true]);
});

test("réactions regroupées : la ligne porte les ids non lus de tout le groupe ; sans id, rien à marquer", () => {
  const grouped = groupReactions([
    item("1", { kind: "reaction", messageId: "7" }), item("2", { kind: "reaction", messageId: "7", unread: false }), item("3", { kind: "reaction", messageId: "7" }),
  ]);
  assert.equal(grouped.length, 1);
  const row = rowOf(grouped[0].item, grouped[0].others);
  assert.deepEqual(unreadIdsOf(row), ["1", "3"]);
  assert.deepEqual(unreadIdsOf(rowOf(item(null))), []); // moteur plus ancien : pas d'id
  assert.deepEqual(unreadIdsOf({ type: "call", at: null, item: {} as any }), []);
  // « En cours » : la ligne n'est plus non lue, mais son marquage n'est pas encore prouvé.
  const after = markActivityRead([row.item, ...row.others], ["1", "3"]);
  const shown = rowOf(after.items[0], after.items.slice(1));
  assert.equal(rowUnread(shown), false);
  assert.equal(rowPending(shown, new Set(["3"])), true);
  assert.equal(rowPending(shown, new Set()), false);
  assert.equal(rowPending({ type: "saved", at: null, item: {} as any }, new Set(["1"])), false);
});

// ---- « Vu », « Vu par … » ---------------------------------------------------------------------
const receipts = (over: Partial<ThreadReceipts> = {}): ThreadReceipts => ({ supported: true, enabled: true, reason: "", others: 1, messages: [], ...over });
const mine = { id: "1795000000002", mine: true };

test("tête-à-tête : « Vu » dès que l'autre a vu, rien sinon", () => {
  const seen = receipts({ messages: [{ id: "1795000000002", count: 1, readers: ["Ana Lima"] }] });
  assert.equal(seenLine(seen, mine, false, null)?.label, "Vu");
  assert.equal(seenLine(receipts({ messages: [{ id: "1795000000002", count: 0, readers: [] }] }), mine, false, true), null); // les accusés font foi
  assert.equal(seenLine(seen, { id: "1795000000009", mine: true }, false, true), null); // pas encore dans les accusés
  assert.equal(seenLine(seen, { id: "1795000000002", mine: false }, false, true), null); // le dernier message n'est pas le tien
  assert.equal(seenLine(seen, { id: "1795000000002", mine: true, local: true }, false, true), null); // envoi pas encore rendu par Teams
  assert.equal(seenLine(seen, undefined, false, true), null);
});

test("groupe : qui a vu, avec le compte de ceux qu'on ne sait pas nommer", () => {
  const of = (readers: string[], count: number) => seenLine(receipts({ others: 5, messages: [{ id: mine.id, count, readers }] }), mine, true, null);
  assert.equal(of(["Ana Lima"], 1)?.label, "Vu par Ana Lima");
  assert.equal(of(["Ana Lima", "Marc Petit"], 2)?.label, "Vu par Ana Lima et Marc Petit");
  assert.equal(of(["Ana Lima", "Marc Petit", "Léa Roux"], 4)?.label, "Vu par Ana Lima, Marc Petit et 2 autres");
  assert.equal(of(["Ana Lima"], 2)?.label, "Vu par Ana Lima et 1 autre");
  assert.equal(of([], 3)?.label, "Vu par 3 personnes");
  assert.equal(of(["Ana Lima", "Marc Petit", "Léa Roux"], 3)?.title, "Vu par Ana Lima, Marc Petit, Léa Roux");
  assert.equal(of([], 0), null);
  assert.equal(readersLabel(["Ana", "Ana ", ""], 1), "Ana");
  assert.equal(readersLabel([], 1), "1 personne");
});

test("accusés coupés dans Teams : rien ; illisibles : ce que la page montrait", () => {
  for (const reason of ["own_setting", "disabled"] as const) {
    const off = receipts({ enabled: false, reason });
    assert.equal(seenSource(off), "none");
    assert.equal(seenLine(off, mine, false, true), null); // même si la page disait « Vu »
  }
  for (const r of [null, receipts({ supported: false, enabled: false, reason: "unsupported" }), receipts({ enabled: false, reason: "error" })]) {
    assert.equal(seenSource(r), "page");
    assert.equal(seenLine(r, mine, false, true)?.label, "Vu");
    assert.equal(seenLine(r, mine, false, false), null);
    assert.equal(seenLine(r, mine, false, null), null);
  }
  assert.equal(seenSource(receipts()), "receipts");
});

test("les accusés ne sont relus que sur un indice de Teams ou un nouveau message de toi", () => {
  const base = receiptsKey("t", 0, "1");
  assert.equal(receiptsKey("t", 0, "1"), base); // rien n'a changé : pas de relecture
  assert.notEqual(receiptsKey("t", 1, "1"), base); // indice « accusé de lecture »
  assert.notEqual(receiptsKey("t", 0, "2"), base); // tu as envoyé un message
  assert.notEqual(receiptsKey("u", 0, "1"), base);
});

// ---- « En train d'écrire » : cadence et garde ----------------------------------------------------
test("signal de saisie : au début, puis au plus toutes les 20 s, et une fin quand la zone se vide", () => {
  const t = new OutgoingTyping();
  assert.equal(TYPING_EVERY_MS, 20_000);
  assert.equal(t.onText(false, 0), null); // zone vide, rien n'a été signalé
  assert.equal(t.onText(true, 1_000), true);
  assert.equal(t.onText(true, 20_999), null);
  assert.equal(t.onText(true, 21_000), true);
  assert.equal(t.onText(false, 22_000), false); // zone vidée : fin de saisie, une fois
  assert.equal(t.onText(false, 22_500), null);
  assert.equal(t.onText(true, 22_600), true); // la saisie reprend : signal tout de suite
});

test("signal de saisie : quitter la conversation l'efface, envoyer le message l'oublie", () => {
  const t = new OutgoingTyping();
  assert.equal(t.stop(), false);
  t.onText(true, 0);
  assert.equal(t.stop(), true);
  assert.equal(t.stop(), false);
  t.onText(true, 0);
  t.reset(); // message envoyé : Teams efface l'indicateur à son arrivée
  assert.equal(t.onText(false, 1), null);
  assert.equal(t.stop(), false);
});

test("signal de saisie : seulement une frappe de l'utilisateur, réglage activé, moteur connecté", () => {
  assert.equal(typingAllowed({ enabled: true, connected: true, userInput: true }), true);
  assert.equal(typingAllowed({ enabled: false, connected: true, userInput: true }), false);
  assert.equal(typingAllowed({ enabled: true, connected: false, userInput: true }), false);
  assert.equal(typingAllowed({ enabled: true, connected: true, userInput: false }), false); // proposition, brouillon d'un agent
});

// ---- Fil ouvert sur un message ------------------------------------------------------------------
const msg = (id: string, text = id): ThreadMessage => ({ id, sender: "Ana Lima", text, at: "10:00", mine: false, reactions: [] }) as ThreadMessage;
const fold = (s: string) => s.toLowerCase();

test("une fenêtre n'est demandée que pour un message identifié, absent du fil, une seule fois", () => {
  const base = { messageId: "5", messages: [msg("8"), msg("9")], historyReady: true, windowed: false, tried: false };
  assert.equal(needsWindow(base), true);
  assert.equal(needsWindow({ ...base, messages: [msg("5")] }), false); // déjà dans le fil chargé
  assert.equal(needsWindow({ ...base, historyReady: false }), false);
  assert.equal(needsWindow({ ...base, windowed: true }), false);
  assert.equal(needsWindow({ ...base, tried: true }), false); // un échec n'est pas rejoué en boucle
  assert.equal(needsWindow({ ...base, messageId: null }), false); // résultat sans id : comme avant
  assert.equal(hasMessage(null, "5"), false);
  assert.equal(hasMessage([msg("5")], ""), false);
});

test("la fenêtre s'ouvre sur le message, puis se prolonge dans les deux sens sans doublon", () => {
  assert.equal(openWindow("5", { messages: [], older: null, newer: null }), null);
  const opened = openWindow("5", { messages: [msg("4"), msg("5"), msg("5"), msg("6")], older: "3", newer: "7" })!;
  assert.deepEqual(opened.messages.map((m) => m.id), ["4", "5", "6"]);
  assert.deepEqual(opened.window, { anchor: "5", older: "3", newer: "7" });
  const older = mergeOlder(opened.messages, opened.window, { messages: [msg("2"), msg("3"), msg("4")], older: "1", newer: null });
  assert.deepEqual(older.messages.map((m) => m.id), ["2", "3", "4", "5", "6"]);
  assert.deepEqual(older.window, { anchor: "5", older: "1", newer: "7" }); // l'autre côté ne bouge pas
  const newer = mergeNewer(older.messages, older.window, { messages: [msg("6"), msg("7"), msg("8")], older: null, newer: "9" });
  assert.deepEqual(newer.messages.map((m) => m.id), ["2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual(newer.window, { anchor: "5", older: "1", newer: "9" });
  assert.equal(atPresent(newer.window), false);
});

test("un côté se ferme quand il n'y a plus rien, ou qu'une page n'apporte rien", () => {
  const win = { anchor: "5", older: "3", newer: "7" };
  const shown = [msg("4"), msg("5"), msg("6")];
  assert.equal(mergeOlder(shown, win, { messages: [msg("3")], older: null, newer: null }).window.older, null); // début atteint
  assert.equal(mergeOlder(shown, win, { messages: [msg("4")], older: "2", newer: null }).window.older, null); // rien de nouveau
  assert.equal(mergeOlder(shown, win, { messages: [msg("3")], older: "3", newer: null }).window.older, null); // repère qui n'avance pas
  const end = mergeNewer(shown, win, { messages: [msg("7")], older: null, newer: null });
  assert.equal(atPresent(end.window), true); // le présent est rejoint : le fil redevient vivant
  assert.equal(atPresent(mergeNewer(shown, win, { messages: [], older: null, newer: "8" }).window), true);
  assert.equal(atPresent(null), false);
  // Le fil vivant relit assez de messages pour garder le message ouvert, dans les limites du moteur.
  assert.deepEqual([liveSpan(12, 30, 500), liveSpan(480, 30, 500), liveSpan(0, 30, 500)], [42, 500, 30]);
});

test("message cité : par son id ; sans id, par son auteur et son extrait, plus haut que la réponse", () => {
  const shown = [msg("1", "Le budget\nest validé pour 2027"), msg("2", "Autre chose"), msg("3", "D'accord"), msg("4", "Le budget est validé pour 2027")];
  const quote = { sender: "Ana Lima", text: "Le budget est validé…" };
  assert.equal(quotedIndex(shown, 2, { ...quote, id: "2" }), 1); // l'id fait foi sur le texte
  assert.equal(quotedIndex(shown, 2, { ...quote, id: "9" }), -1); // plus ancien : à ouvrir par une fenêtre
  assert.equal(quotedIndex(shown, 2, quote), 0); // extrait coupé, sur une ligne ; jamais un message plus récent
  assert.equal(quotedIndex(shown, 2, { ...quote, sender: "Paul" }), -1);
  assert.equal(quotedIndex(shown, 2, { ...quote, text: "" }), -1);
});

test("le message ouvert est retrouvé par son id, sinon par son texte, jamais par un texte vide", () => {
  const shown = [msg("1", "Bonjour"), msg("2", "Le budget"), msg("3", "Bonjour")];
  const hit = (over: Partial<MessageHit>): MessageHit => ({ threadId: "t", conversation: "", sender: "Ana Lima", at: "", mine: false, text: "", excerpt: "", match: null, ...over });
  assert.equal(foundIndex(shown, hit({ messageId: "2", text: "autre texte" }), fold), 1);
  assert.equal(foundIndex(shown, hit({ text: "bonjour" }), fold), 2); // le plus récent
  assert.equal(foundIndex(shown, hit({ messageId: "9", text: "Le budget" }), fold), 1); // id absent : le texte
  assert.equal(foundIndex([msg("1", "")], hit({ messageId: "9" }), fold), -1); // image seule : pas confondue avec un extrait vide
  assert.equal(foundIndex(shown, null, fold), -1);
});

test("activité, enregistré, épinglé : un message à ouvrir a la forme d'un résultat", () => {
  assert.equal(jumpHit({ threadId: null, messageId: "5" }), null);
  assert.equal(jumpHit({ threadId: "t", messageId: null }), null);
  const hit = jumpHit({ threadId: "t", messageId: "5", conversation: "Équipe", sender: "Ana Lima", text: "  Tu peux regarder ?  " })!;
  assert.deepEqual([hit.threadId, hit.messageId, hit.text, hit.excerpt, hit.match, hit.mine], ["t", "5", "Tu peux regarder ?", "Tu peux regarder ?", null, false]);
  assert.equal(jumpHit({ threadId: "t", messageId: "5", mine: true })!.mine, true);
});
