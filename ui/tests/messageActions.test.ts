// Interface optimiste des actions sur un message (enregistrer, épingler, transférer, traduire,
// programmer un envoi) : effet au clic, état « en cours », retour arrière au refus.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_MARKS, NO_MESSAGE_ACTIONS, addScheduling, defaultScheduleTime, endCancel, endMark, forwardTargets, fromLocalInput, isMarkPending, isMarked,
  languageName, offerOf, scheduleProblem, scheduledWhen, settleScheduling, startCancel, startMark, toLocalInput, withMarksRead, withScheduledRead,
  type ScheduledMessage,
} from "../src/lib/messageActions.ts";

test("offre : seul un « true » du moteur montre une action (jamais de bouton mort)", () => {
  assert.deepEqual(offerOf(null), NO_MESSAGE_ACTIONS);
  assert.deepEqual(offerOf({ save: true, pin: 1, forward: "oui", translate: true, autre: true }), { ...NO_MESSAGE_ACTIONS, save: true, translate: true });
});

test("marque : affichée au clic, en cours jusqu'à la preuve, puis prouvée", () => {
  let m = withMarksRead(NO_MARKS, ["a"]);
  assert.equal(isMarked(m, "b"), false);
  m = startMark(m, "b", true, 1);
  assert.deepEqual([isMarked(m, "b"), isMarkPending(m, "b")], [true, true]);
  m = endMark(m, "b", 1, true);
  assert.deepEqual([isMarked(m, "b"), isMarkPending(m, "b"), isMarked(m, "a")], [true, false, true]);
});

test("marque : un refus ramène l'écran à l'état d'avant", () => {
  let m = withMarksRead(NO_MARKS, ["a"]);
  m = startMark(m, "a", false, 1);
  assert.equal(isMarked(m, "a"), false);
  m = endMark(m, "a", 1, false);
  assert.deepEqual([isMarked(m, "a"), isMarkPending(m, "a")], [true, false]);
  m = endMark(startMark(m, "b", true, 2), "b", 2, false);
  assert.equal(isMarked(m, "b"), false);
});

test("marque : un clic plus récent garde la main, une relecture ne défait pas un clic en route", () => {
  let m = startMark(NO_MARKS, "a", true, 1);
  m = startMark(m, "a", false, 2);
  m = endMark(m, "a", 1, true); // l'issue du premier clic ne touche pas au second
  assert.deepEqual([isMarked(m, "a"), isMarkPending(m, "a")], [false, true]);
  m = withMarksRead(m, ["a"]);
  assert.equal(isMarked(m, "a"), false, "le clic en route prime sur la relecture");
  m = endMark(m, "a", 2, false);
  assert.equal(isMarked(m, "a"), true, "refusé : la relecture fait foi");
});

test("transfert : conversations de Trame filtrées par nom, sans accents ni casse, débuts d'abord", () => {
  const convs = [
    { threadId: "1", displayName: "Équipe Interop" }, { threadId: "2", displayName: "Sofia Marino" }, { threadId: "3", displayName: "Point équipe" },
    { threadId: "2", displayName: "Sofia Marino" }, { threadId: "", displayName: "Sans id" },
  ];
  assert.deepEqual(forwardTargets(convs, "").map((c) => c.threadId), ["1", "2", "3"]);
  assert.deepEqual(forwardTargets(convs, "EQUIPE").map((c) => c.threadId), ["1", "3"]);
  assert.deepEqual(forwardTargets(convs, "mar").map((c) => c.threadId), ["2"]);
  assert.deepEqual(forwardTargets(convs, "zzz"), []);
  assert.equal(forwardTargets(convs, "", 2).length, 2);
});

test("programmer : l'heure est vérifiée ici, sans appel réseau", () => {
  const now = new Date(2026, 11, 17, 10, 0, 0);
  const plus = (ms: number) => new Date(now.getTime() + ms);
  assert.match(scheduleProblem(null, now)!, /Choisis/);
  assert.match(scheduleProblem(new Date("x"), now)!, /Choisis/);
  assert.match(scheduleProblem(plus(-60_000), now)!, /Trop proche/);
  assert.match(scheduleProblem(plus(2.5 * 60_000), now)!, /Trop proche/);
  assert.equal(scheduleProblem(plus(4 * 60_000), now), null);
  assert.equal(scheduleProblem(plus(7 * 86_400_000 - 1000), now), null);
  assert.match(scheduleProblem(plus(7 * 86_400_000 + 60_000), now)!, /7 jours/);
});

test("programmer : heure proposée et champ date-heure", () => {
  assert.equal(toLocalInput(defaultScheduleTime(new Date(2026, 11, 17, 10, 7))), "2026-12-17T11:15");
  assert.equal(toLocalInput(defaultScheduleTime(new Date(2026, 11, 17, 10, 50))), "2026-12-17T12:00");
  assert.equal(toLocalInput(defaultScheduleTime(new Date(2026, 11, 31, 18, 30))), "2027-01-01T09:00");
  assert.equal(toLocalInput(fromLocalInput("2026-12-18T09:05")!), "2026-12-18T09:05");
  assert.equal(fromLocalInput("demain"), null);
  const now = new Date(2026, 11, 17, 10, 0);
  assert.equal(scheduledWhen(new Date(2026, 11, 17, 14, 30).toISOString(), now), "aujourd'hui à 14:30");
  assert.equal(scheduledWhen(new Date(2026, 11, 18, 9, 0).toISOString(), now), "demain à 09:00");
  assert.equal(scheduledWhen(new Date(2026, 11, 24, 9, 0).toISOString(), now), "le 24/12 à 09:00");
  assert.equal(scheduledWhen("x", now), "");
});

const at = (h: number) => new Date(2026, 11, 18, h, 0);
const row = (id: string, h: number, text = "Bonjour", state?: ScheduledMessage["state"]): ScheduledMessage => ({ id, at: at(h).toISOString(), text, ...(state ? { state } : {}) });

test("programmer : visible au clic, « en cours », puis prouvé avec l'id de Teams", () => {
  let list = addScheduling([row("d1", 15)], "tmp", "À demain", at(9));
  assert.deepEqual(list.map((s) => [s.id, s.state]), [["tmp", "scheduling"], ["d1", undefined]]);
  list = settleScheduling(list, "tmp", { ok: true, id: "d2" });
  assert.deepEqual(list.map((s) => [s.id, s.state, s.text]), [["d2", undefined, "À demain"], ["d1", undefined, "Bonjour"]]);
});

test("programmer : refusé, il disparaît ; incertain, il reste marqué et n'est jamais renvoyé seul", () => {
  const list = addScheduling([], "tmp", "À demain", at(9));
  assert.deepEqual(settleScheduling(list, "tmp", { ok: false, uncertain: false }), []);
  const unsure = settleScheduling(list, "tmp", { ok: false, uncertain: true });
  assert.deepEqual(unsure.map((s) => [s.id, s.state]), [["tmp", "uncertain"]]);
  // Une relecture qui ne le montre pas le garde ; une relecture qui le montre le remplace.
  assert.deepEqual(withScheduledRead(unsure, []).map((s) => s.state), ["uncertain"]);
  assert.deepEqual(withScheduledRead(unsure, [row("d9", 9, "À demain")]).map((s) => [s.id, s.state]), [["d9", undefined]]);
});

test("annuler : atténué au clic, retiré à la preuve, rendu au refus", () => {
  const list = [row("d1", 9), row("d2", 15)];
  const going = startCancel(list, "d1");
  assert.deepEqual(going.map((s) => s.state), ["cancelling", undefined]);
  assert.deepEqual(endCancel(going, "d1", true).map((s) => s.id), ["d2"]);
  assert.deepEqual(endCancel(going, "d1", false), list);
  // Une relecture pendant l'annulation ne la défait pas.
  assert.deepEqual(withScheduledRead(going, list).map((s) => s.state), ["cancelling", undefined]);
  // Un message encore en route ne s'annule pas.
  assert.deepEqual(startCancel([row("tmp", 9, "x", "scheduling")], "tmp").map((s) => s.state), ["scheduling"]);
});

test("relecture : ce qui est en route reste par-dessus la liste de Teams, dans l'ordre d'envoi", () => {
  const local = addScheduling([row("d1", 15)], "tmp", "Tôt", at(8));
  const read = withScheduledRead(local, [row("d1", 15), row("d3", 12)]);
  assert.deepEqual(read.map((s) => [s.id, s.state]), [["tmp", "scheduling"], ["d3", undefined], ["d1", undefined]]);
});

test("langue : nom en clair quand il est connu", () => {
  assert.deepEqual([languageName("fr"), languageName("en-GB"), languageName("xx")], ["français", "anglais", "xx"]);
});
