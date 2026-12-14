// Présence : mise en forme de « Ma journée » et « Quand joindre ».
import { test } from "node:test";
import assert from "node:assert/strict";
import { bestText, categoryOf, reachHint, categoryShares, clock, filterReach, duration, mapMyDay, mapReachPerson, reachSentence, sortReach, timelineBox } from "../src/lib/labs.ts";

test("durées et heures lisibles", () => {
  assert.equal(duration(0), "0 min");
  assert.equal(duration(45 * 60), "45 min");
  assert.equal(duration(3600), "1 h");
  assert.equal(duration(3900), "1 h 05");
  assert.equal(clock("09:30"), "9 h 30");
  assert.equal(clock("14:00"), "14 h");
});

test("les parts font toujours 100 %", () => {
  const shares = categoryShares({ meeting: 1, working: 1, pause: 1, offline: 0 });
  assert.equal(shares.meeting + shares.working + shares.pause + shares.offline, 100);
  assert.deepEqual(categoryShares({ meeting: 0, working: 0, pause: 0, offline: 0 }), { meeting: 0, working: 0, pause: 0, offline: 0 });
});

test("frise : une plage hors de 7 h – 20 h est rognée ou absente", () => {
  assert.deepEqual(timelineBox("07:00", "20:00"), { left: 0, width: 100 });
  assert.equal(timelineBox("05:00", "06:30"), null);
  const box = timelineBox("06:00", "08:18")!;
  assert.equal(box.left, 0);
  assert.equal(Math.round(box.width), 10);
});

test("une réponse du moteur incomplète ou fausse ne casse rien", () => {
  const s = mapMyDay({ first_at: "8h", by_category: { meeting: -3, working: 60 }, timeline: [{ start: "09:00", end: "10:00", presence: "lunch" }, { start: "10:00", end: "11:00", presence: "busy" }] });
  assert.equal(s.firstAt, null);
  assert.equal(s.byCategory.meeting, 0);
  assert.equal(s.byCategory.working, 60);
  assert.deepEqual(s.timeline, [{ start: "10:00", end: "11:00", presence: "busy" }]);
  assert.deepEqual(mapMyDay(null).focus, []);
});

test("quand joindre : phrase, plages et ordre", () => {
  const lucas = mapReachPerson({ thread_id: "a", name: "Lucas", hours: [{ hour: 9, ratio: 1.4 }], best: [[9, 11], [14, 15]], known_hours: 8 });
  const sofia = mapReachPerson({ thread_id: "b", name: "Sofia", hours: [], best: [], known_hours: 6 });
  const ines = mapReachPerson({ thread_id: "c", name: "Inès", best: [[9, 10]], known_hours: 1 });
  assert.equal(lucas.hours[0].ratio, 1);
  assert.equal(bestText(lucas.best), "9 h – 11 h, 14 h – 15 h");
  assert.equal(reachSentence(lucas), "Souvent disponible 9 h – 11 h, 14 h – 15 h.");
  assert.equal(reachSentence(sofia), "Rarement disponible aux heures observées.");
  assert.equal(reachSentence(ines), "Pas encore assez d'observations.");
  assert.deepEqual(sortReach([ines, sofia, lucas]).map((p) => p.name), ["Lucas", "Sofia", "Inès"]);
});

test("frise et légende rangent les statuts comme le moteur", () => {
  assert.equal(categoryOf("busy"), "working");
  assert.equal(categoryOf("dnd"), "working");
  assert.equal(categoryOf("presenting"), "meeting");
  assert.equal(categoryOf("brb"), "pause");
  assert.equal(categoryOf("ooo"), "offline");
});

test("en-tête : une tendance seulement quand elle est sûre", () => {
  const sure = mapReachPerson({ thread_id: "a", name: "Lucas", best: [[9, 11]], known_hours: 8 });
  assert.equal(reachHint(sure), "Souvent disponible 9–11 h");
  assert.equal(reachHint({ ...sure, knownHours: 2 }), null);
  assert.equal(reachHint({ ...sure, best: [] }), null);
  assert.equal(reachHint(undefined), null);
});

test("recherche d'une personne dans Quand joindre", () => {
  const p = (name: string) => ({ name }) as Parameters<typeof filterReach>[0][number];
  const people = [p("Chloé Julenon"), p("Christian Reichmann [C]"), p("Didier Bertaux")];
  assert.deepEqual(filterReach(people, "").map((x) => x.name), people.map((x) => x.name));
  assert.deepEqual(filterReach(people, "  chloe ").map((x) => x.name), ["Chloé Julenon"]);
  assert.deepEqual(filterReach(people, "CHRI").map((x) => x.name), ["Christian Reichmann [C]"]);
  assert.deepEqual(filterReach(people, "bertaux didier").map((x) => x.name), ["Didier Bertaux"]);
  assert.deepEqual(filterReach(people, "zoé"), []);
});
