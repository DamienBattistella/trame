// node --test tests/ : organigramme déduit de l'entourage (noms fictifs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrg, hitsBelow, ME, pathTo, teamLead } from "../src/lib/orgChart.ts";
import type { Person } from "../src/types.ts";

const p = (name: string, extra: Partial<Person> = {}): Person => ({
  name,
  aliases: [],
  role: null,
  team: null,
  manager: null,
  relation: null,
  tone: null,
  note: null,
  ...extra,
});
const names = (org: ReturnType<typeof buildOrg>, keys: string[]) => keys.map((k) => org.nodes.get(k)!.name);

test("responsable cité dans le nom d'équipe", () => {
  assert.equal(teamLead("Geofac — Alice Martin"), "Alice Martin");
  assert.equal(teamLead("Test & qualif (Bruno Petit)"), "Bruno Petit");
  assert.equal(teamLead("Connected Care / Box – Chen Li"), "Chen Li");
  assert.equal(teamLead("PAS/ERP"), null);
  assert.equal(teamLead("Anne-Marie"), null);
  assert.equal(teamLead(null), null);
});

test("chaîne N+k, ton équipe, tes pairs et leurs équipes", () => {
  const org = buildOrg([
    p("Dana Roy", { relation: "N+2", role: "Directrice" }),
    p("Eli Morel", { relation: "N+1" }),
    p("Fanny Blanc", { relation: "dans mon équipe" }),
    p("Gaël Noir", { relation: "pair" }),
    p("Hugo Vert", { relation: "collègue", team: "ERP — Gaël Noir" }),
    p("Ines Rose", { relation: "collègue", team: "ERP (Gael Noir)" }),
  ]);
  assert.equal(org.me, ME);
  assert.deepEqual(names(org, pathTo(org, "fanny blanc")), ["Dana Roy", "Eli Morel", "Toi", "Fanny Blanc"]);
  assert.deepEqual(names(org, org.nodes.get("gael noir")!.children), ["Hugo Vert", "Ines Rose"]);
  assert.deepEqual(names(org, org.nodes.get("eli morel")!.children), ["Toi", "Gaël Noir"]);
  assert.deepEqual(names(org, org.roots), ["Dana Roy"]);
  assert.equal(org.nodes.get("dana roy")!.size, 6);
});

test("le champ manager l'emporte ; un responsable absent devient une fiche hors entourage", () => {
  const org = buildOrg([
    p("Jade Lune", { manager: "Kim Sol", team: "Box — Léo Mars" }),
    p("Kim Sol"),
    p("Lou Ciel", { team: "Box — Léo Mars" }),
    p("Max Terre", { relation: "interlocuteur" }),
  ]);
  assert.equal(org.me, null);
  assert.equal(org.nodes.get("jade lune")!.parent, "kim sol");
  const ghost = org.nodes.get("lou ciel")!.parent!;
  assert.equal(org.nodes.get(ghost)!.kind, "ghost");
  assert.equal(org.nodes.get(ghost)!.name, "Léo Mars");
  assert.deepEqual(names(org, org.loose), ["Max Terre"]);
});

test("une boucle de responsables ne fige pas l'arbre", () => {
  const org = buildOrg([p("Ana Un", { manager: "Bob Deux" }), p("Bob Deux", { manager: "Ana Un" })]);
  assert.equal(org.roots.length, 1);
  assert.equal(org.nodes.get(org.roots[0])!.size, 1);
});

test("résultats de recherche comptés sous chaque responsable", () => {
  const org = buildOrg([p("Cara Haut"), p("Dom Bas", { manager: "Cara Haut" }), p("Eva Bas", { manager: "Dom Bas" })]);
  const below = hitsBelow(org, new Set(["eva bas"]));
  assert.equal(below.get("cara haut"), 1);
  assert.equal(below.get("dom bas"), 1);
  assert.equal(below.get("eva bas"), undefined);
});

test("un nom vide ne casse pas l'organigramme", () => {
  const org = buildOrg([
    p(" ", { relation: "dans mon équipe" }),
    p("   ", { manager: "Eli Morel" }),
    p("Eli Morel", { relation: "N+1" }),
    p("Fanny Blanc", { relation: "dans mon équipe" }),
  ]);
  assert.equal(org.nodes.has(""), false);
  assert.deepEqual(names(org, pathTo(org, "fanny blanc")), ["Eli Morel", "Toi", "Fanny Blanc"]);
});
