// Le message que tu viens d'envoyer reste dans le fil tant que Teams ne l'a pas rendu, et
// n'y paraît jamais deux fois.
import { test } from "node:test";
import assert from "node:assert/strict";
import { anchorOf, beginSendRetry, keepSent, lastRead, latestFailedSend, sentById, sentIn, SENT_TTL_MS, trailingRun, updateSent, withSent, type SentLocally } from "../src/lib/sentMessages.ts";
import type { ThreadMessage } from "../src/types.ts";

const msg = (text: string, mine = false, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ sender: mine ? "Moi" : "Lucas", text, at: "10:00", mine, ...extra });
const local = (text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ sender: "Toi", text, at: "à l'instant", mine: true, local: true, ...extra });
const NAME = "capture-20261201-101500.png";
const sent = (read: ThreadMessage[] | null, text: string, names: string[] = [], at = 1000): SentLocally => ({
  message: local(text, names.length ? { images: [{ data: "data:image/png;base64,AAAA", width: 0, height: 0 }] } : {}),
  names,
  after: lastRead(read),
  afterRun: trailingRun(read, lastRead(read)),
  at,
});

test("le raccourci reprend le dernier envoi refusé du fil, une seule fois par échec", () => {
  const thread = "fil-renvoi";
  const job = { text: "Bien reçu", files: [], replyTo: null, mentions: [], draftId: "proposition" };
  const older = { ...sent([], job.text), id: "ancien", state: "failed", job } as const;
  const latest = { ...older, id: "dernier", error: "Envoi refusé" };
  const uncertain = { ...latest, id: "incertain", state: "uncertain" } as const;
  keepSent(thread, [older, latest, uncertain]);
  assert.equal(latestFailedSend(thread), latest);
  assert.equal(latestFailedSend("autre-fil"), null);
  assert.equal(beginSendRetry(thread, uncertain.id, false), false);
  assert.equal(beginSendRetry(thread, latest.id, false), true);
  assert.equal(beginSendRetry(thread, latest.id, false), false);
  assert.deepEqual(sentById(thread, latest.id)?.job, job);
  assert.equal(sentById(thread, latest.id)?.error, undefined);
  assert.equal(latestFailedSend(thread), older);
  assert.equal(beginSendRetry(thread, uncertain.id, true), true);
  updateSent(thread, uncertain.id, { state: undefined });
  assert.equal(beginSendRetry(thread, uncertain.id, true), false);
});

test("une relecture qui n'a pas encore le message ne l'efface pas", () => {
  const read = [msg("Tu as la capture ?", false, { id: "1" })];
  const s = sent(read, "", [NAME]);
  const res = withSent(read, [s], 2000);
  assert.equal(res.messages.length, 2);
  assert.equal(res.messages[1].images?.length, 1);
  assert.deepEqual(res.waiting, [s]);
});

test("le message rendu par Teams remplace le local, sans doublon", () => {
  const before = [msg("Tu as la capture ?", false, { id: "1" })];
  const s = sent(before, "", [NAME]);
  const after = [...before, msg("", true, { id: "2", files: [{ name: NAME, url: "https://x.sharepoint.com/f" }] })];
  const res = withSent(after, [s], 2000);
  assert.deepEqual(res.messages, after);
  assert.deepEqual(res.waiting, []);
});

test("déjà dans le fil au retour de l'envoi : pas ajouté une seconde fois", () => {
  const before = [msg("Salut", false, { id: "1" })];
  const s = sent(before, "Bien reçu");
  const res = withSent([...before, msg("Bien  reçu ", true, { id: "2" }), local("ancien affichage")], [s], 2000);
  assert.deepEqual(res.messages.map((m) => m.text), ["Salut", "Bien  reçu "]);
});

test("un ancien message identique ne compte pas pour le nouveau", () => {
  const read = [msg("ok", true, { id: "1" }), msg("Tu confirmes ?", false, { id: "2" })];
  const s = sent(read, "ok");
  assert.equal(withSent(read, [s], 2000).waiting.length, 1);
  // Historique remonté : plus de messages en tête, le repère tient toujours.
  const older = [msg("ok", true, { id: "0" }), ...read];
  assert.equal(withSent(older, [s], 2000).waiting.length, 1);
  assert.equal(withSent([...older, msg("ok", true, { id: "3" })], [s], 2000).waiting.length, 0);
});

test("texte réécrit par Teams (mention, lien) : le message à toi arrivé après le repère est celui-ci", () => {
  const read = [msg("Qui s'en occupe ?", false, { id: "1" })];
  const s = sent(read, "Je regarde https://exemple.fr");
  const res = withSent([...read, msg("Je regarde exemple.fr", true, { id: "2" })], [s], 2000);
  assert.equal(res.waiting.length, 0);
  assert.equal(res.messages.length, 2);
});

test("deux envois de suite : chacun retrouve le sien", () => {
  const read = [msg("Salut", false, { id: "1" })];
  const a = sent(read, "", [NAME]);
  const b = sent(read, "et voilà", [], 1500);
  const one = withSent([...read, msg("", true, { id: "2", files: [{ name: NAME, url: "u" }] })], [a, b], 2000);
  assert.deepEqual(one.waiting, [b]);
  assert.equal(one.messages.length, 3);
  const realA = msg("", true, { id: "2", files: [{ name: NAME, url: "u" }] });
  const both = withSent([...read, realA, msg("et voilà", true, { id: "3" })], [a, b], 2000);
  assert.deepEqual(both.waiting, []);
  assert.equal(both.messages.length, 3);
  // Rendus dans l'autre ordre : chacun retrouve quand même le sien.
  const swapped = withSent([...read, msg("et voilà", true, { id: "3" }), realA], [a, b], 2000);
  assert.deepEqual(swapped.waiting, []);
});

test("un autre de tes messages arrivé après le repère ne passe pas pour la capture", () => {
  const read = [msg("Tu as la capture ?", false, { id: "1" })];
  const s = sent(read, "", [NAME]);
  // Réponse du mode Auto, ou tapée dans Teams, relue avant que la capture ne soit rendue.
  const res = withSent([...read, msg("Je te l'envoie", true, { id: "2" })], [s], 2000);
  assert.deepEqual(res.waiting, [s]);
  assert.equal(res.messages.length, 3);
});

test("sans identifiant, renvoyer le même texte ne laisse pas de doublon", () => {
  const read = [msg("Tu confirmes ?"), msg("ok", true)];
  const s = sent(read, "ok");
  assert.equal(s.afterRun, 1);
  assert.equal(withSent(read, [s], 2000).waiting.length, 1);
  const res = withSent([...read, msg("ok", true)], [s], 2000);
  assert.deepEqual(res.waiting, []);
  assert.equal(res.messages.length, 3);
});

test("les envois jamais relus d'une autre conversation finissent par sortir de la mémoire", () => {
  const s = sent([], "", [NAME], 1000);
  keepSent("fil-a", [s], 1500);
  assert.equal(sentIn("fil-a").length, 1);
  keepSent("fil-b", [], 1000 + SENT_TTL_MS + 1);
  assert.equal(sentIn("fil-a").length, 0);
});

test("fil pas encore lu à l'envoi : seul un message identique récent fait foi", () => {
  const s = sent(null, "Bien reçu");
  assert.equal(withSent([msg("autre chose", true, { id: "1" })], [s], 2000).waiting.length, 1);
  assert.equal(withSent([msg("Bien reçu", true, { id: "1" })], [s], 2000).waiting.length, 0);
});

test("fil vide à l'envoi : le premier message à toi est celui-ci, même réécrit", () => {
  const s = sent([], "Voir https://exemple.fr");
  assert.equal(s.after, null);
  assert.equal(withSent([msg("Voir exemple.fr", true)], [s], 2000).waiting.length, 0);
  const shot = sent([], "", [NAME]);
  assert.equal(withSent([msg("", true, { images: [{ data: null, width: 0, height: 0 }] })], [shot], 2000).waiting.length, 0);
});

test("jamais retrouvé : le local finit par sortir", () => {
  const read = [msg("Salut", false, { id: "1" })];
  const s = sent(read, "perdu");
  assert.equal(withSent(read, [s], 1000 + SENT_TTL_MS + 1).messages.length, 1);
});

test("le repère ignore les messages locaux et préfère l'identifiant", () => {
  assert.equal(lastRead([msg("a", false, { id: "7" }), local("b")]), "id:7");
  assert.equal(lastRead([local("b")]), null);
  assert.equal(lastRead(null), undefined);
  assert.equal(anchorOf(msg("  deux   mots ")), "Lucas|deux mots");
});
