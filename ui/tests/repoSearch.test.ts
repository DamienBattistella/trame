// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPO_RE, searchRepos } from "../src/lib/repoSearch.ts";

const repos = [
  "DamienBattistella/trame",
  "DamienBattistella/radar-kpi",
  "Dedalus-ERP-PAS/hexaflux",
  "Dedalus-ERP-PAS/alliage",
  "Dedalus-ERP-PAS/alliage-docs",
  "dedalus-erp-pas/ALLIAGE",
];

test("sans saisie : la liste entière, sans doublon de casse", () => {
  assert.deepEqual(searchRepos(repos, ""), repos.slice(0, 5));
});

test("le nom du dépôt qui commence par la saisie passe devant", () => {
  assert.deepEqual(searchRepos(repos, "all"), ["Dedalus-ERP-PAS/alliage", "Dedalus-ERP-PAS/alliage-docs"]);
  assert.deepEqual(searchRepos(repos, "ALLIAGE")[0], "Dedalus-ERP-PAS/alliage");
});

test("plusieurs mots : tous doivent y être, organisation comprise", () => {
  assert.deepEqual(searchRepos(repos, "damien kpi"), ["DamienBattistella/radar-kpi"]);
  assert.deepEqual(searchRepos(repos, "dedalus flux"), ["Dedalus-ERP-PAS/hexaflux"]);
  assert.deepEqual(searchRepos(repos, "introuvable"), []);
});

test("format organisation/dépôt", () => {
  assert.ok(REPO_RE.test("Dedalus-ERP-PAS/alliage"));
  assert.ok(!REPO_RE.test("alliage"));
  assert.ok(!REPO_RE.test("a/b/c"));
});
