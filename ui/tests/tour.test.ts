// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOUR_STEPS, nextStep, placeCard } from "../src/lib/tour.ts";

const steps = [
  { id: "a", title: "", body: "" },
  { id: "b", title: "", body: "", target: "#b", optional: true },
  { id: "c", title: "", body: "", target: "#c" },
];

test("visite : une étape optionnelle sans cible à l'écran est sautée, dans les deux sens", () => {
  const none = () => false;
  assert.equal(nextStep(steps, 0, 1, none), 2);
  assert.equal(nextStep(steps, 2, -1, none), 0);
  assert.equal(nextStep(steps, 0, 1, () => true), 1);
});

test("visite : une étape obligatoire sans cible reste (carte au centre) ; au-delà des bornes, null", () => {
  assert.equal(nextStep(steps, 1, 1, () => false), 2);
  assert.equal(nextStep(steps, 2, 1, () => true), null);
  assert.equal(nextStep(steps, 0, -1, () => true), null);
  assert.equal(nextStep(steps, -1, 1, () => true), 0);
});

test("visite : identifiants uniques, première et dernière étape sans cible", () => {
  assert.equal(new Set(TOUR_STEPS.map((s) => s.id)).size, TOUR_STEPS.length);
  assert.equal(TOUR_STEPS[0].target, undefined);
  assert.equal(TOUR_STEPS.at(-1)!.target, undefined);
  for (const s of TOUR_STEPS) assert.ok(s.title && s.body, s.id);
});

test("carte : à droite d'une icône du rail, centrée sur elle verticalement", () => {
  const p = placeCard({ top: 100, left: 8, width: 56, height: 56 }, 320, 180, 1280, 800);
  assert.deepEqual(p, { side: "right", left: 78, top: 38 });
});

test("carte : jamais hors de la fenêtre, collée à la marge en haut", () => {
  const p = placeCard({ top: 0, left: 8, width: 56, height: 40 }, 320, 180, 1280, 800);
  assert.equal(p.top, 12);
});

test("carte : côté préféré si la place y est, sinon le suivant qui tient", () => {
  const field = { top: 60, left: 80, width: 260, height: 36 };
  assert.equal(placeCard(field, 320, 180, 1280, 800, "bottom").side, "bottom");
  // Zone de réponse en bas d'un écran étroit : dessus.
  const composer = { top: 700, left: 300, width: 900, height: 80 };
  const p = placeCard(composer, 320, 180, 1280, 800, "top");
  assert.equal(p.side, "top");
  assert.equal(p.top, 700 - 14 - 180);
});

test("carte : sans cible ou sans place nulle part, au centre", () => {
  assert.deepEqual(placeCard(null, 320, 200, 1000, 800), { side: "center", top: 300, left: 340 });
  assert.equal(placeCard({ top: 0, left: 0, width: 1000, height: 800 }, 320, 200, 1000, 800).side, "center");
});
