import { test } from "node:test";
import assert from "node:assert/strict";
import { railLayout, togglePinned, toRailPinned } from "../src/lib/rail.ts";

const all = () => true;
const base = { available: all, active: "inbox", pinned: [], alerts: [] };

test("rail : seules les sections de tous les jours se montrent, les autres restent dans « Plus »", () => {
  const r = railLayout(base);
  assert.deepEqual(r.shown, ["morning", "inbox", "mail", "calendar"]);
  assert.deepEqual(r.more, ["calls", "meetings", "organigram", "presence"]);
});

test("rail : une section sort de « Plus » si elle est ouverte, épinglée ou en alerte", () => {
  const open = railLayout({ ...base, active: "meetings" });
  assert.ok(open.shown.includes("meetings") && !open.more.includes("meetings"));
  assert.ok(railLayout({ ...base, pinned: ["organigram"] }).shown.includes("organigram"));
  assert.ok(railLayout({ ...base, alerts: ["calls"] }).shown.includes("calls"));
});

test("rail : une section indisponible (Labs) n'est nulle part, même épinglée", () => {
  const r = railLayout({ ...base, available: (s) => s !== "presence", pinned: ["presence"] });
  assert.ok(!r.shown.includes("presence") && !r.secondary.includes("presence"));
});

test("rail : épingler et retirer ne touchent pas aux autres choix ; une valeur inconnue est ignorée", () => {
  assert.deepEqual(togglePinned(["organigram"], "calls"), ["calls", "organigram"]);
  assert.deepEqual(togglePinned(["calls", "organigram"], "calls"), ["organigram"]);
  assert.deepEqual(toRailPinned(["presence", "x", "calls", "calls"]), ["calls", "presence"]);
  assert.deepEqual(toRailPinned(null), []);
});
