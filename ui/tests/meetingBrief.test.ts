// Fiche avant réunion (#469) : cible d'une réunion, préparation optimiste, origine des éléments,
// notifications.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  briefTargetOf, briefToasts, emptyView, loaded, mapMeetingBrief, prepareDone, prepareFailed, startPrepare,
} from "../src/lib/meetingBrief.ts";
import type { CalendarEvent, Meeting } from "../src/types.ts";

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1|2026-12-21", eventId: "e1", title: "Point hebdo", date: "2026-12-21", start: "10:00", end: "11:00", allDay: false,
  showAs: "busy", private: false, categories: [], online: true, chatId: "19:meeting_x@thread.v2", threadId: "title-19:meeting_x@thread.v2",
  joinUrl: "", organizer: "Alice Martin", location: "", recurring: true, response: "accepted", cancelled: false, started: false,
  ended: false, attendees: [{ name: "Bruno", response: "accepted", optional: false }], attendeesTotal: 2, ...over,
});
const meeting = (over: Partial<Meeting> = {}): Meeting => ({
  meetingId: "title-19:meeting_y@thread.v2#7", threadId: "title-19:meeting_y@thread.v2", mid: "7", title: "Point hebdo",
  when: "", date: "2026-12-21", start: "10:00", end: "11:00", chat: "", organizer: "", transcript: false, saved: null, ...over,
});
const item = (e: CalendarEvent | null, m: Meeting | null = null) => ({ event: e, meeting: m, title: "Point hebdo", date: "2026-12-21", start: "10:00" });

test("cible : l'agenda donne la série et les participants, la liste des réunions la complète", () => {
  const t = briefTargetOf(item(event()))!;
  assert.equal(t.threadId, "title-19:meeting_x@thread.v2");
  assert.deepEqual(t.attendees.map((a) => a.name), ["Bruno"]);
  const fromList = briefTargetOf(item(null, meeting()))!;
  assert.equal(fromList.threadId, "title-19:meeting_y@thread.v2");
  assert.equal(fromList.meetingId, "title-19:meeting_y@thread.v2#7");
  // Un événement Google sans conversation : le titre suffit.
  assert.equal(briefTargetOf(item(event({ threadId: "", source: "google" })))!.threadId, "");
});

test("cible : pas de fiche pour un événement annulé, privé, terminé ou sur la journée", () => {
  for (const over of [{ cancelled: true }, { private: true }, { ended: true }, { allDay: true }]) {
    assert.equal(briefTargetOf(item(event(over))), null, JSON.stringify(over));
  }
});

test("préparation optimiste : « en cours » au clic, fiche d'avant gardée au refus", () => {
  const old = mapMeetingBrief({ key: "k", summary: "Ancienne fiche", decisions: [{ text: "Livrer le 15", source: "report" }] });
  let v = prepareDone(emptyView(), old);
  v = startPrepare(v);
  assert.equal(v.state, "preparing");
  assert.equal(v.brief?.summary, "Ancienne fiche", "la fiche d'avant reste affichée, atténuée");
  // Une relecture qui arrive pendant la préparation ne l'interrompt pas.
  assert.equal(loaded(v, null).state, "preparing");
  const failed = prepareFailed(v, "Le modèle n'a pas répondu.");
  assert.equal(failed.state, "idle");
  assert.equal(failed.brief?.summary, "Ancienne fiche");
  assert.equal(failed.error, "Le modèle n'a pas répondu.");
  const done = prepareDone(startPrepare(failed), mapMeetingBrief({ key: "k", summary: "Nouvelle" }));
  assert.equal(done.brief?.summary, "Nouvelle");
  assert.equal(done.error, null);
});

test("origine : seul « report » se lit comme écrit dans le compte-rendu", () => {
  const b = mapMeetingBrief({ topics: [{ text: "a", source: "report" }, { text: "b", source: "devine" }, { text: "c" }, { text: "" }] });
  assert.deepEqual(b.topics.map((i) => [i.text, i.source]), [["a", "report"], ["b", "inferred"], ["c", "inferred"]]);
});

test("notifications : rien en silence ou en heures calmes, titre caché pendant un partage d'écran", () => {
  const n = { id: "1", title: "Fiche avant réunion prête", body: "Point hebdo à 10:00", key: "k", date: "2026-12-21", at: "" };
  const prefs = { scope: "all" as const, silent: false, quiet: { on: true, from: "19:00", to: "08:00" } };
  const day = new Date(2026, 11, 21, 9, 0);
  assert.deepEqual(briefToasts([n], prefs, day), [{ title: n.title, body: n.body }]);
  assert.deepEqual(briefToasts([n], { ...prefs, silent: true }, day), []);
  assert.deepEqual(briefToasts([n], prefs, new Date(2026, 11, 21, 7, 0)), []);
  assert.ok(!briefToasts([n], prefs, day, true)[0].body.includes("Point hebdo"));
  assert.equal(briefToasts([n, n, n], prefs, day).length, 1);
});
