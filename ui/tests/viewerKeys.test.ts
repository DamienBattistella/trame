// node --test tests/ : les touches de la visionneuse d'image, clavier AZERTY compris.
import { test } from "node:test";
import assert from "node:assert/strict";
import { viewerKey } from "../src/lib/viewerKeys.ts";

test("« 1 » et « 0 » de la rangée du haut en AZERTY (« & » et « à ») et du pavé numérique", () => {
  assert.equal(viewerKey({ key: "&", code: "Digit1" }), "actual");
  assert.equal(viewerKey({ key: "à", code: "Digit0" }), "fit");
  assert.equal(viewerKey({ key: "1", code: "Numpad1" }), "actual");
  assert.equal(viewerKey({ key: "0", code: "Digit0" }), "fit");
});

test("zoom avant et arrière inchangés ; les autres touches ne font rien", () => {
  assert.equal(viewerKey({ key: "+", code: "Equal" }), "in");
  assert.equal(viewerKey({ key: "=", code: "Equal" }), "in");
  assert.equal(viewerKey({ key: "-", code: "Digit6" }), "out");
  assert.equal(viewerKey({ key: "_", code: "Digit8" }), "out");
  assert.equal(viewerKey({ key: "é", code: "Digit2" }), null);
  assert.equal(viewerKey({ key: "a", code: "KeyQ" }), null);
});
