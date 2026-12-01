// node --test tests/ : les mentions « @Nom » du composeur, dont celles qui partent vraiment dans Teams.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMention, matchPeople, mentionQuery, mentionsUsed } from "../src/lib/mentions.ts";

test("mention en cours de frappe : en début de texte ou après une espace, deux mots au plus", () => {
  assert.deepEqual(mentionQuery("@An", 3), { at: 0, query: "An" });
  assert.deepEqual(mentionQuery("Salut @Ana Lo", 13), { at: 6, query: "Ana Lo" });
  assert.deepEqual(mentionQuery("Salut @", 7), { at: 6, query: "" });
  assert.equal(mentionQuery("Salut @Ana Lopez tu", 19), null);
  assert.equal(mentionQuery("mail@exemple", 12), null);
  // Seul ce qui précède le curseur compte.
  assert.deepEqual(mentionQuery("@Ana et la suite", 4), { at: 0, query: "Ana" });
});

test("personnes proposées : un mot du nom commence par la frappe, sans accents ni casse, liste bornée", () => {
  const people = ["Ana Lopez", "Éric Martin", "Marc Petit", "Louis Martin"];
  assert.deepEqual(matchPeople("eri", people), ["Éric Martin"]);
  assert.deepEqual(matchPeople("MART", people), ["Éric Martin", "Louis Martin"]);
  assert.deepEqual(matchPeople("ana lo", people), ["Ana Lopez"]);
  assert.deepEqual(matchPeople("", people, 2), ["Ana Lopez", "Éric Martin"]);
  assert.deepEqual(matchPeople("zz", people), []);
});

test("choisir une personne remplace la frappe, une seule espace après, curseur juste derrière", () => {
  assert.deepEqual(applyMention("Salut @An tu vois ?", 9, 6, "Ana Lopez"), { text: "Salut @Ana Lopez tu vois ?", caret: 17 });
  assert.deepEqual(applyMention("@An", 3, 0, "Ana Lopez"), { text: "@Ana Lopez ", caret: 11 });
});

test("mentions envoyées : seulement celles encore dans le texte, une fois chacune", () => {
  assert.deepEqual(mentionsUsed("Salut @Ana Lopez, vu avec @marc petit ?", ["Ana Lopez", "Marc Petit", "Louis Martin"]), ["Ana Lopez", "Marc Petit"]);
  assert.deepEqual(mentionsUsed("Salut Ana Lopez", ["Ana Lopez"]), []);
  assert.deepEqual(mentionsUsed("@Ana Lopez et @Ana Lopez", ["Ana Lopez", "ana lopez"]), ["Ana Lopez"]);
  assert.deepEqual(mentionsUsed("@Ana Lopez.", ["Ana Lopez"]), ["Ana Lopez"]);
  assert.deepEqual(mentionsUsed("@C++ (x) ok", ["C++ (x)"]), ["C++ (x)"]);
});

test("un nom effacé qui commence un autre nom n'est plus compté (« Lou » dans « Louis Martin »)", () => {
  assert.deepEqual(mentionsUsed("@Louis Martin tu valides ?", ["Lou", "Louis Martin"]), ["Louis Martin"]);
  assert.deepEqual(mentionsUsed("@Marc Petitjean ok", ["Marc Petit", "Marc Petitjean"]), ["Marc Petitjean"]);
  // Les deux vraiment présents : les deux partent.
  assert.deepEqual(mentionsUsed("@Lou et @Louis Martin", ["Lou", "Louis Martin"]), ["Lou", "Louis Martin"]);
});
