// Consigne de format des comptes-rendus : quand enregistrer, et quoi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPORT_FORMAT_MAX, reportFormatChange } from "../src/lib/reportFormat.ts";

test("une consigne modifiée est enregistrée sans les espaces autour", () => {
  assert.equal(reportFormatChange("  Décisions d'abord.\n", ""), "Décisions d'abord.");
  assert.equal(reportFormatChange("Actions en tableau.", "Décisions d'abord."), "Actions en tableau.");
});

test("rien n'est enregistré quand la consigne ne change pas", () => {
  assert.equal(reportFormatChange("Décisions d'abord.", "Décisions d'abord."), null);
  assert.equal(reportFormatChange("  Décisions d'abord. ", "Décisions d'abord."), null);
  assert.equal(reportFormatChange("", ""), null);
  assert.equal(reportFormatChange("   ", ""), null);
});

test("vider le champ revient au format par défaut", () => {
  assert.equal(reportFormatChange("", "Décisions d'abord."), "");
  assert.equal(reportFormatChange("  \n", "Décisions d'abord."), "");
});

test("une consigne trop longue est coupée au plafond du moteur", () => {
  assert.equal(reportFormatChange("x".repeat(REPORT_FORMAT_MAX + 50), "")?.length, REPORT_FORMAT_MAX);
});
