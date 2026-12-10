import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlankText, isLayoutTable, isTrackingPixel } from "../src/lib/mailHtml.ts";
import { isLegalStart, mailPreview } from "../src/lib/mail.ts";

test("une ligne faite d'espaces insécables ou invisibles est vide", () => {
  assert.equal(isBlankText("  ​﻿\n"), true);
  assert.equal(isBlankText(" a"), false);
});

test("un pixel de suivi est écarté, une vraie image jamais", () => {
  assert.equal(isTrackingPixel(1, 1), true);
  assert.equal(isTrackingPixel(0, 0), true);
  assert.equal(isTrackingPixel(1, undefined), true);
  assert.equal(isTrackingPixel(undefined, 2), true);
  assert.equal(isTrackingPixel(undefined, undefined), false);
  assert.equal(isTrackingPixel(1, 40), false);
  assert.equal(isTrackingPixel(120, 40), false);
});

const shape = { role: "", border: "", headers: false, rows: 3, columns: 3, nested: false };

test("tableau de mise en page ou tableau de données", () => {
  assert.equal(isLayoutTable({ ...shape, role: "presentation" }), true);
  assert.equal(isLayoutTable({ ...shape, rows: 1 }), true, "une seule ligne : signature, bandeau");
  assert.equal(isLayoutTable({ ...shape, columns: 1 }), true, "une seule colonne : lettre d'information");
  assert.equal(isLayoutTable({ ...shape, nested: true }), true);
  assert.equal(isLayoutTable({ ...shape, rows: 4, columns: 2, contactIcons: true }), true, "signature à plusieurs lignes");
  assert.equal(isLayoutTable({ ...shape, contactIcons: true, headers: true }), false);
  assert.equal(isLayoutTable({ ...shape, contactIcons: true, border: "1" }), false);
  assert.equal(isLayoutTable(shape), false, "3 × 3 sans en-tête : des données");
  assert.equal(isLayoutTable({ ...shape, rows: 1, headers: true }), false);
  assert.equal(isLayoutTable({ ...shape, columns: 1, border: "1" }), false);
});

test("début d'une mention légale", () => {
  assert.equal(isLegalStart("  Ce message et ses pièces jointes sont confidentiels."), true);
  assert.equal(isLegalStart("Disclaimer: this e-mail…"), true);
  assert.equal(isLegalStart("Bonjour, ce message est confidentiel."), false);
});

test("l'aperçu d'un mail ne garde pas les lignes de séparation", () => {
  assert.equal(mailPreview("Bonjour\n________________\nRéunion Microsoft Teams"), "Bonjour Réunion Microsoft Teams");
  assert.equal(mailPreview("Note -- à relire"), "Note -- à relire");
});
