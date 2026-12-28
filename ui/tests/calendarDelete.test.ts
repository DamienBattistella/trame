// Supprimer depuis le calendrier : ce qui est refusé avant d'ouvrir la confirmation, et la touche Suppr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutFrom, deleteRefusal, guestCount } from "../src/lib/calendarDelete.ts";
import { isDeleteEventKey } from "../src/lib/shortcuts.ts";
import type { CalendarEvent } from "../src/types.ts";

const event = (over: Partial<CalendarEvent> = {}) =>
  ({ eventId: "AAMk1", source: "outlook", response: "organizer", cancelled: false, ended: false, recurring: false,
    date: "2026-12-29", attendees: [], attendeesTotal: 0, ...over }) as CalendarEvent;
const guests = { attendees: [{ name: "Moi", response: "organizer", optional: false }, { name: "Léa", response: "accepted", optional: false }], attendeesTotal: 2 };

test("on supprime ses événements, pas la réunion d'un autre", () => {
  for (const e of [event(), event(guests), event({ response: "" }), event({ ended: true }), event({ source: "google", response: "", ended: true })])
    assert.equal(deleteRefusal(e), null);
  for (const e of [event({ eventId: "" }), event({ cancelled: true }), event({ response: "accepted" }), event({ ...guests, response: "" }), event({ ...guests, ended: true })])
    assert.ok(deleteRefusal(e));
});

test("l'organisateur ne compte pas parmi les personnes prévenues", () => {
  assert.equal(guestCount(event(guests)), 1);
  assert.equal(guestCount(event({ ...guests, attendeesTotal: 40 })), 39);
});

test("la portée choisie décide de ce qui quitte la série", () => {
  const e = event({ recurring: true });
  assert.equal(cutFrom(e, "this"), null);
  assert.equal(cutFrom(e, "following"), "2026-12-29");
  assert.equal(cutFrom(e, "all"), "");
  assert.equal(cutFrom(event(), "all"), null);
});

test("Suppr se tait pendant la saisie et quand la touche est tenue", () => {
  const key = (over: Record<string, unknown> = {}) =>
    ({ key: "Delete", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, target: null, ...over }) as unknown as KeyboardEvent;
  assert.equal(isDeleteEventKey(key()), true);
  for (const over of [{ key: "Backspace" }, { ctrlKey: true }, { repeat: true }, { target: { tagName: "TEXTAREA" } }])
    assert.equal(isDeleteEventKey(key(over)), false);
});
