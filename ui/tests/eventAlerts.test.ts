import assert from "node:assert/strict";
import { test } from "node:test";
import { alertChannel, alertText, freshAlerts, type EventNotice } from "../src/lib/eventAlerts.ts";

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 22, h, m, s);
const notice = (kind: "soon" | "start"): EventNotice => ({
  id: kind, kind, title: "Point hebdo", start: at(10, 0).toISOString(), end: at(10, 30).toISOString(), location: "Salle A", joinUrl: "",
});
const soon = notice("soon"), start = notice("start");

test("un rappel est montré une fois, et seulement tant qu'il est vrai", () => {
  assert.deepEqual(freshAlerts([soon], new Set(), at(9, 45)), [soon]);
  assert.deepEqual(freshAlerts([soon], new Set(["soon"]), at(9, 45)), []);
  assert.deepEqual(freshAlerts([start, soon], new Set(), at(10, 0)), [start]);
  assert.deepEqual(freshAlerts([start, soon], new Set(), at(10, 6)), []);
});

test("dans Trame au premier plan, par Windows sinon ; silence et heures calmes respectés", () => {
  const prefs = { scope: "mentions" as const, silent: false, quiet: { on: true, from: "19:00", to: "08:00" } };
  assert.equal(alertChannel(true, false, prefs, at(7, 0)), "app");
  assert.equal(alertChannel(false, true, prefs, at(10, 0)), "windows");
  assert.equal(alertChannel(false, true, prefs, at(7, 0)), null);
  assert.equal(alertChannel(false, false, prefs, at(10, 0)), null);
  assert.equal(alertChannel(true, true, { ...prefs, silent: true }, at(10, 0)), null);
});

test("le temps restant est le vrai ; rien de l'événement pendant un partage d'écran", () => {
  assert.match(alertText(soon, at(9, 45, 2)).title, /15 min.*Point hebdo/);
  assert.match(alertText(soon, at(9, 52)).title, /8 min/);
  const hidden = JSON.stringify(alertText(start, at(10, 0), true));
  assert.ok(!hidden.includes("Point hebdo") && !hidden.includes("Salle A"));
});
