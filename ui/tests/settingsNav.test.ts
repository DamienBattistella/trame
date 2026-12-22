// node --test tests/ : trouver un réglage par son nom, et ne perdre aucune rubrique dans la colonne.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SETTINGS_GROUPS, SETTINGS_INDEX, searchSettings, type SettingsPane } from "../src/lib/settingsNav.ts";

const all = Object.keys(SETTINGS_INDEX) as SettingsPane[];

test("chaque rubrique est rangée dans un groupe, et un seul", () => {
  assert.deepEqual(SETTINGS_GROUPS.flatMap((g) => g.panes).sort(), [...all].sort());
});

test("un réglage se trouve sans accents et dans le désordre, avec sa rubrique", () => {
  assert.deepEqual(searchSettings("ecran pause", all), [{ pane: "safety", settings: ["Pause pendant un partage d'écran"] }]);
});

test("le nom d'une rubrique suffit, sans réglage à montrer", () => {
  assert.deepEqual(searchSettings("persona", all), [{ pane: "persona", settings: [] }]);
});

test("une rubrique absente (moteur qui n'a pas encore répondu) ne sort pas", () => {
  assert.deepEqual(searchSettings("skills", ["general", "telemetry"]), []);
});

test("rien de tapé, rien de trouvé", () => {
  assert.deepEqual(searchSettings("  ", all), []);
});
