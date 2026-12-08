import assert from "node:assert/strict";
import test from "node:test";
import { displayedPresencePreferences } from "../src/lib/presencePreferences.ts";

test("le profil affiche la désactivation avant la réponse et reprend le réglage enregistré au refus", () => {
  const saved = { presenceCalendar: true, presenceIdleMinutes: 5 } as const;
  assert.deepEqual(displayedPresencePreferences(saved, { presenceCalendar: false }), {
    presenceCalendar: false,
    presenceIdleMinutes: 5,
  });
  const pending = { presenceIdleMinutes: 0 } as const;
  assert.deepEqual(displayedPresencePreferences(saved, pending), { presenceCalendar: true, presenceIdleMinutes: 0 });
  assert.deepEqual(displayedPresencePreferences(saved, null), saved);
  const confirmed = { ...saved, ...pending };
  assert.deepEqual(displayedPresencePreferences(confirmed, null), confirmed);
});
