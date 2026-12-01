// Le pont Teams exécute plusieurs commandes à la fois (la veille relit la liste pendant un
// envoi). Chaque commande garde son délai : un envoi n'est pas écourté par une lecture plus
// brève arrivée entre-temps, et rien ne part après que le moteur a cessé d'attendre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const block = bridge.slice(bridge.indexOf("// >>> deadlines"), bridge.indexOf("// <<< deadlines"));
type Deadlines = { hold: (cmd: { op: string; deadline_ms?: number }) => () => void; due: () => number; late: () => boolean; stale: () => boolean };
const fresh = () => new Function(`${block}\nreturn { hold, due, late, stale };`)() as Deadlines;
const now = Date.now();

test("le bloc est bien extrait du pont", () => {
  assert.ok(block.includes("const due"));
});

test("aucune commande : pas de délai", () => {
  const d = fresh();
  assert.equal(d.due(), 0);
  assert.equal(d.late(), false);
});

test("une lecture brève arrivée pendant un envoi ne raccourcit pas son délai", () => {
  const d = fresh();
  const send = d.hold({ op: "type", deadline_ms: now + 90000 });
  const list = d.hold({ op: "list", deadline_ms: now + 11000 });
  assert.equal(d.due(), now + 90000);
  list();
  assert.equal(d.due(), now + 90000);
  send();
  assert.equal(d.due(), 0);
});

test("une lecture longue en cours ne prolonge pas un envoi : rien ne part après son délai", () => {
  const d = fresh();
  d.hold({ op: "read", deadline_ms: now + 90000 });
  const send = d.hold({ op: "type", deadline_ms: now - 1 });
  assert.equal(d.due(), now - 1);
  assert.equal(d.late(), true);
  send();
  assert.equal(d.late(), false);
});

test("deux lectures : la plus brève ne coupe pas la plus longue", () => {
  const d = fresh();
  d.hold({ op: "read", deadline_ms: now + 29000 });
  d.hold({ op: "list", deadline_ms: now - 5 });
  assert.equal(d.due(), now + 29000);
  assert.equal(d.late(), false);
});

test("commande sans délai : jamais en retard", () => {
  const d = fresh();
  d.hold({ op: "type" });
  assert.equal(d.late(), false);
  const e = fresh();
  e.hold({ op: "read" });
  e.hold({ op: "list", deadline_ms: now - 5 });
  assert.equal(e.late(), false);
});

test("mettre en favori (hors verrou du moteur) ne raccourcit pas un envoi", () => {
  const d = fresh();
  d.hold({ op: "favorite", deadline_ms: now + 11000 });
  d.hold({ op: "type", deadline_ms: now + 90000 });
  assert.equal(d.due(), now + 90000);
});

test("un geste en retard qui n'a pas fini est signalé : la commande suivante l'attend", () => {
  const d = fresh();
  const old = d.hold({ op: "type", deadline_ms: now - 1000 });
  assert.equal(d.stale(), true);
  old();
  assert.equal(d.stale(), false);
  d.hold({ op: "type", deadline_ms: now + 60000 });
  assert.equal(d.stale(), false);
  assert.equal(d.late(), false);
  // Une lecture en retard, elle, ne retient personne.
  const e = fresh();
  e.hold({ op: "read", deadline_ms: now - 1000 });
  assert.equal(e.stale(), false);
});
