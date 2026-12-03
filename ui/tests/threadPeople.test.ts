// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { awayMembers, awayText, nameKey } from "../src/lib/threadPeople.ts";

const member = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, me: false, admin: false, presence: null, photo: null, unknown: false, ooo: false, note: "", ...extra }) as any;

test("absents : hors toi et hors inconnus, par l'absence du calendrier ou le statut", () => {
  const got = awayMembers([
    member("Moi", { me: true, ooo: true }),
    member("Personne inconnue", { unknown: true, ooo: true }),
    member("Estelle Guillard", { ooo: true, note: "En congés" }),
    member("Sébastien Hug", { presence: "ooo" }),
    member("Céline Meignant", { presence: "away" }),
  ]);
  assert.deepEqual(got, [{ name: "Estelle Guillard", note: "En congés" }, { name: "Sébastien Hug", note: "" }]);
});

test("bandeau : une, deux, puis beaucoup de personnes", () => {
  assert.equal(awayText([]), "");
  assert.equal(awayText([{ name: "Estelle" }]), "Estelle est absent·e du bureau");
  assert.equal(awayText([{ name: "Estelle" }, { name: "Sébastien" }]), "Estelle et Sébastien sont absent·es du bureau");
  assert.equal(
    awayText([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }, { name: "E" }]),
    "A, B et 3 autres personnes sont absent·es du bureau"
  );
});

test("nom : casse, espaces et forme Unicode ignorés", () => {
  assert.equal(nameKey("  Céline Meignant "), nameKey("céline meignant"));
  assert.equal(nameKey("Céline"), nameKey("Céline"));
});
