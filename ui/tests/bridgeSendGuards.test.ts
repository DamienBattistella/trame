// node --test tests/ : gardes d'envoi du pont Teams (teams-bridge.js). Une pièce jointe en
// attente bloque un envoi de texte (bloc compose-state), un message jumeau n'est jamais pris
// pour celui choisi (bloc find-message), et de deux noms au même « @ » le plus long gagne
// (bloc split-mentions).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const between = (name: string) => {
  const a = bridge.indexOf(`// >>> ${name}`);
  const b = bridge.indexOf(`// <<< ${name}`);
  assert.ok(a >= 0 && b > a, `bloc ${name} introuvable`);
  return bridge.slice(a, b);
};

// --- compose-state ---
type Box = { innerText: string; model: { name?: string; data?: string }[]; buttons: string[] };
const compose = (box: Box) => {
  // Le modèle CKEditor, réduit à ce que lit composeState : textes et débuts d'éléments.
  const cke = (b: Box) => ({
    model: {
      document: { getRoot: () => null },
      createRangeIn: () => b.model.map((item) => (item.data !== undefined ? { type: "text", item } : { type: "elementStart", item })),
    },
  });
  const removeButtons = (root: Box) => root.buttons.map((label) => ({ getAttribute: () => label }));
  const composeRoot = (b: Box) => b;
  const flat = (s: string) => (s || "").replace(/\s+/g, " ").trim();
  const REMOVE = /^(remove|supprimer|retirer|delete)\b/i;
  const api = new Function("cke", "removeButtons", "composeRoot", "flat", "REMOVE", `${between("compose-state")}\nreturn { occupied, notEmpty };`)(
    cke, removeButtons, composeRoot, flat, REMOVE);
  return { occupied: api.occupied(box) as boolean, refusal: api.notEmpty(box) as { ok: boolean; busy: boolean; error: string } };
};

test("pièce jointe en attente, éditeur vide : la zone est occupée et le refus la nomme", () => {
  const r = compose({ innerText: "\n", model: [{ name: "paragraph" }], buttons: ["Supprimer plan.pdf"] });
  assert.equal(r.occupied, true);
  assert.equal(r.refusal.ok, false);
  assert.equal(r.refusal.busy, true);
  assert.match(r.refusal.error, /zone de saisie non vide : une pièce jointe \(plan\.pdf\) attend dans Teams/);
});

test("éditeur vide sans pièce jointe : rien ne bloque l'envoi", () => {
  assert.equal(compose({ innerText: "\n", model: [{ name: "paragraph" }], buttons: [] }).occupied, false);
});

test("du texte déjà tapé bloque toujours", () => {
  const r = compose({ innerText: "brouillon", model: [{ name: "paragraph" }, { data: "brouillon" }], buttons: [] });
  assert.equal(r.occupied, true);
  assert.match(r.refusal.error, /du texte/);
});

// --- find-message ---
type Drawn = { id: string; sender: string; text: string };
const finder = (drawn: Drawn[]) => {
  const norm = (s: string) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const thread = () => drawn.map((m) => ({ ...m, el: {} }));
  return new Function("norm", "thread", `${between("find-message")}\nreturn findMessage;`)(norm, thread) as (
    ref: { id?: string; sender?: string; text: string }) => Drawn | null;
};
const OLD = "1795777000001";
const NEW = "1795777000002";

test("id demandé absent de l'écran : le jumeau plus récent n'est pas pris à sa place", () => {
  const find = finder([{ id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "ok" }), null);
});

test("id demandé à l'écran : c'est lui, même avec un jumeau plus récent", () => {
  const find = finder([{ id: OLD, sender: "Ana Martin", text: "ok" }, { id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "ok" })?.id, OLD);
  // Le bon id mais un autre texte : refusé.
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "autre chose" }), null);
});

test("sans id (ou id qui n'est pas un id de message Teams) : le plus récent de même auteur et texte", () => {
  const find = finder([{ id: OLD, sender: "Ana Martin", text: "ok" }, { id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ sender: "Ana Martin", text: "ok" })?.id, NEW);
  assert.equal(find({ id: "local-7", sender: "Ana Martin", text: "ok" })?.id, NEW);
  // Message dessiné sans id lisible : la recherche par texte reste possible.
  assert.equal(finder([{ id: "", sender: "Ana Martin", text: "ok" }])({ id: OLD, sender: "Ana Martin", text: "ok" })?.id, "");
});

// --- split-mentions ---
const splitMentions = new Function(`${between("split-mentions")}\nreturn splitMentions;`)() as (
  text: string, names: string[]) => { text?: string; mention?: string }[];

test("un nom préfixe d'un autre ne capture pas son « @ » : le plus long l'emporte", () => {
  const want = [{ mention: "Marc Dupont" }, { text: " et " }, { mention: "Marc" }, { text: " ?" }];
  assert.deepEqual(splitMentions("@Marc Dupont et @Marc ?", ["Marc", "Marc Dupont"]), want);
  assert.deepEqual(splitMentions("@Marc Dupont et @Marc ?", ["Marc Dupont", "Marc"]), want);
});

test("découpage simple inchangé", () => {
  assert.deepEqual(splitMentions("Salut @Ana Lopez, tu vois avec @Marc ?", ["Marc", "Ana Lopez"]), [
    { text: "Salut " }, { mention: "Ana Lopez" }, { text: ", tu vois avec " }, { mention: "Marc" }, { text: " ?" },
  ]);
});
