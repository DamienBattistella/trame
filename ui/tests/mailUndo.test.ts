// Annuler un déplacement, gestes sur un fil trouvé, passage d'un fil à l'autre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foundTargets, insertMails, mailIds, neighborConversation, reopensMoved, replaceMail, undoGroup, undoNotice, undoStack, type MovedThread } from "../src/lib/mailUndo.ts";
import type { MailMessage } from "../src/types.ts";

const me = { name: "Damien", address: "damien@dedalus.fr" };
const mail = (id: string, day: number, over: Partial<MailMessage> = {}): MailMessage => ({
  id, conversationId: "c", subject: "Devis", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [me], cc: [], replyTo: [],
  received: new Date(2026, 0, day), read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, flagged: false, webLink: "", body: "", ...over,
});
const entry = (conv: string): MovedThread => ({ conv, action: "archive", folder: "inbox", targets: [], inInbox: new Set(), inFolder: new Set(), inFound: new Set(), moved: new Map(), settled: false, cancelled: false });
const ids = (l: MailMessage[]) => l.map((m) => m.id);

test("le dernier déplacement s'annule d'abord, une seule fois, et les plus anciens sont oubliés", () => {
  const stack = undoStack(2);
  const [a, b, c] = ["a", "b", "c"].map(entry);
  [a, b, c].forEach(stack.push);
  assert.equal(stack.last(), c);
  assert.equal(stack.take(c), true);
  assert.equal(stack.take(c), false);
  assert.equal(stack.take(a), false);
  assert.equal(stack.last(), b);
  stack.clear();
  assert.equal(stack.last(), null);
});

test("les fils archivés à la suite partagent un toast, qui suit ce qui reste à annuler", () => {
  const group = undoGroup();
  const [a, b, c] = ["a", "b", "c"].map(entry);
  group.add(a);
  const first = group.id();
  group.add(b);
  assert.equal(group.id(), first);
  assert.equal(group.remove(b), true);
  assert.equal(group.remove(b), false);
  assert.deepEqual(group.entries(), [a]);
  group.close(first);
  assert.deepEqual(group.entries(), []);
  // Le toast d'avant finit de se fermer après l'ouverture du suivant : il ne l'efface pas.
  group.add(c);
  assert.notEqual(group.id(), first);
  group.close(first);
  assert.deepEqual(group.entries(), [c]);
});

test("le toast compte les fils, montre les derniers et n'annonce « Tout annuler » qu'à plusieurs", () => {
  const moved = (subject: string, action: MovedThread["action"] = "archive"): MovedThread => ({ ...entry(subject), action, targets: [mail(subject, 1, { subject })] });
  assert.deepEqual(undoNotice([moved("")]), { title: "Archivé", subjects: ["(sans objet)"], more: 0, label: "Annuler" });
  assert.deepEqual(undoNotice(["1", "2", "3", "4", "5"].map((s) => moved(s))), { title: "5 fils archivés", subjects: ["5", "4", "3"], more: 2, label: "Tout annuler" });
  assert.deepEqual(undoNotice(["1", "2", "3", "4"].map((s) => moved(s))).subjects, ["4", "3", "2", "1"]);
  assert.equal(undoNotice([moved("1"), moved("2", "delete"), moved("3", "delete")]).title, "1 fil archivé, 2 supprimés");
});

test("un geste en attente suit le mail à travers ses identifiants, sans tourner en rond", () => {
  const known = mailIds();
  known.moved("1", "2");
  known.moved("2", "3");
  assert.equal(known.current("1"), "3");
  known.moved("3", "1"); // Outlook rend l'identifiant d'origine
  assert.equal(known.current("1"), "1");
  assert.equal(known.current("2"), "1");
  assert.equal(known.current("autre"), "autre");
});

test("un mail revenu reprend sa place, une seule fois, avec son nouvel identifiant", () => {
  const list = [mail("3", 3), mail("1", 1)];
  assert.deepEqual(ids(insertMails(list, [mail("2", 2), mail("1", 1)])), ["3", "2", "1"]);
  assert.deepEqual(ids(replaceMail(insertMails(list, [mail("2", 2)]), mail("2", 2), "2b")), ["3", "2b", "1"]);
  assert.deepEqual(ids(replaceMail(list, mail("2", 2), "2b")), ["3", "2b", "1"]);
  assert.deepEqual(ids(replaceMail([...list, mail("2b", 2)], mail("2", 2), "2b")), ["3", "2b", "1"]);
  assert.deepEqual(ids(list), ["3", "1"]);
});

test("un geste sur un fil trouvé laisse mes envois en place, sauf s'il n'y a qu'eux", () => {
  const sent = mail("envoyé", 9, { from: { name: "Moi", address: "Damien@dedalus.fr" } });
  const found = [mail("1", 1), sent, mail("2", 2), mail("autre", 3, { conversationId: "x" }), mail("brouillon", 4, { draft: true })];
  assert.deepEqual(ids(foundTargets(found, "c", me)), ["2", "1"]);
  assert.deepEqual(ids(foundTargets([sent], "c", me)), ["envoyé"]);
});

test("fil suivant, précédent, ou non lu seulement", () => {
  const order = ["a", "b", "c", "d"];
  assert.equal(neighborConversation(order, "b", 1), "c");
  assert.equal(neighborConversation(order, "b", -1), "a");
  assert.equal(neighborConversation(order, "d", 1), null);
  assert.equal(neighborConversation(order, null, 1), "a");
  assert.equal(neighborConversation(order, null, -1), "d");
  assert.equal(neighborConversation(order, "a", 1, (c) => c === "d"), "d");
});

test("un déplacement refusé ou annulé rouvre le fil, sans arracher l'utilisateur à ce qu'il fait", () => {
  const moved = { ...entry("a"), advancedTo: 4 };
  assert.equal(reopensMoved(moved, 4, false), true);
  assert.equal(reopensMoved(moved, 5, false), false);
  assert.equal(reopensMoved(moved, 4, true), false);
  assert.equal(reopensMoved(entry("a"), 4, false), false);
});
