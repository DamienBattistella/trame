/* Fiches de l'entourage (ENTOURAGE.json exporté d'Orbite) retrouvées par le nom affiché
   dans Teams, quelle que soit son écriture : « MARTIN Ana », « Ana Martin (Externe) ». */
import type { Person } from "../types.ts";
import { photoKey } from "./photos.ts";

export type PeopleIndex = Map<string, Person>;

/** Index par nom puis par alias : un nom l'emporte sur l'alias d'une autre personne. */
export function indexPeople(list: Person[]): PeopleIndex {
  const index: PeopleIndex = new Map();
  for (const p of list) {
    const key = photoKey(p.name);
    if (key && !index.has(key)) index.set(key, p);
  }
  for (const p of list) {
    for (const alias of p.aliases) {
      const key = photoKey(alias);
      if (key && !index.has(key)) index.set(key, p);
    }
  }
  return index;
}

export function personOf(index: PeopleIndex, name: string): Person | null {
  return index.get(photoKey(name)) ?? null;
}

/** Lignes de la fiche, dans l'ordre d'affichage ; les champs vides sont sautés. */
export function personFacts(p: Person): { label: string; value: string }[] {
  const facts: [string, string | null][] = [
    ["Rattaché à", p.manager],
    ["Relation", p.relation],
    ["Ton", p.tone],
    ["Note", p.note],
    ["Aussi connu comme", p.aliases.length ? p.aliases.join(", ") : null],
  ];
  return facts.filter((f): f is [string, string] => !!f[1]).map(([label, value]) => ({ label, value }));
}
