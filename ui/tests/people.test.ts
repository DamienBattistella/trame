// node --test tests/ : fiche de l'entourage retrouvée par le nom affiché (noms fictifs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexPeople, personFacts, personOf } from "../src/lib/people.ts";
import type { Person } from "../src/types.ts";

const person = (p: Partial<Person> & { name: string }): Person => ({
  aliases: [], role: null, team: null, manager: null, relation: null, tone: null, note: null, ...p,
});

const ana = person({ name: "Ana Martin", role: "Architecte", team: "Interop", manager: "Paul Roux", aliases: ["Nana"] });
const paul = person({ name: "Paul Roux", aliases: ["Ana Martin"] });

test("une personne est retrouvée quelle que soit l'écriture de son nom", () => {
  const index = indexPeople([ana, paul]);
  assert.equal(personOf(index, "MARTIN Ana"), ana);
  assert.equal(personOf(index, "Ana Martin (Externe)"), ana);
  assert.equal(personOf(index, "nana"), ana);
  assert.equal(personOf(index, "Inconnu"), null);
  assert.equal(personOf(index, ""), null);
});

test("un nom l'emporte sur l'alias d'une autre personne", () => {
  assert.equal(personOf(indexPeople([paul, ana]), "Ana Martin"), ana);
});

test("la fiche ne garde que les champs renseignés, dans l'ordre", () => {
  assert.deepEqual(personFacts(ana), [
    { label: "Rattaché à", value: "Paul Roux" },
    { label: "Aussi connu comme", value: "Nana" },
  ]);
  assert.deepEqual(personFacts(person({ name: "Vide" })), []);
});
