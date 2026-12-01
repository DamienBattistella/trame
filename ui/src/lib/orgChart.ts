// Organigramme de l'entourage : la hiérarchie se déduit de ce que l'export sait dire.
//
// Par ordre de confiance :
//  1. `manager`, quand l'export le donne ;
//  2. la relation à soi : N+1 … N+k forment la chaîne au-dessus de toi, « dans mon équipe »
//     te répond, un « pair » répond au même N+1 que toi ;
//  3. le responsable cité dans le nom d'équipe : « Équipe — Prénom Nom » ou « Équipe (Prénom Nom) ».
// Un responsable cité mais absent du fichier devient une fiche « hors entourage » pour garder
// son équipe groupée. Le reste n'a pas de rattachement connu.
import type { Person } from "../types.ts";

export const ME = "\u0000moi";

export interface OrgNode {
  key: string;
  name: string;
  person: Person | null;
  /** Fiche ajoutée : toi, ou un responsable cité dans un nom d'équipe. */
  kind: "person" | "me" | "ghost";
  parent: string | null;
  children: string[];
  /** Toutes les personnes en dessous, à tous les niveaux. */
  size: number;
}

export interface Org {
  nodes: Map<string, OrgNode>;
  /** Sommets qui ont au moins une personne en dessous, les plus grands d'abord. */
  roots: string[];
  /** Personnes sans rattachement ni équipe en dessous. */
  loose: string[];
  me: string | null;
}

export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const looksLikeName = (s: string) => /^\p{Lu}[\p{L}'’.-]*(\s+\p{Lu}[\p{L}'’.-]*)+$/u.test(s.trim());

/** Responsable cité dans un nom d'équipe : « Geofac — Prénom Nom », « Test (Prénom Nom) ». */
export function teamLead(team: string | null): string | null {
  if (!team) return null;
  const paren = team.match(/\(([^()]+)\)\s*$/);
  if (paren) return paren[1].trim();
  const dash = team.split(/\s[—–]\s/);
  return dash.length > 1 ? dash[dash.length - 1].trim() : null;
}

const rank = (relation: string | null) => {
  const m = relation?.match(/^N\s*\+\s*(\d+)$/i);
  return m ? Number(m[1]) : null;
};

export function buildOrg(people: Person[]): Org {
  const nodes = new Map<string, OrgNode>();
  const index = new Map<string, string>();
  const add = (key: string, name: string, person: Person | null, kind: OrgNode["kind"]) => {
    nodes.set(key, { key, name, person, kind, parent: null, children: [], size: 0 });
  };
  for (const p of people) {
    const key = fold(p.name);
    if (!key || nodes.has(key)) continue;
    add(key, p.name, p, "person");
    index.set(key, key);
  }
  for (const p of people) for (const a of p.aliases) if (!index.has(fold(a))) index.set(fold(a), fold(p.name));
  const find = (name: string | null) => (name ? index.get(fold(name)) ?? null : null);

  // La relation à soi : la chaîne N+k, ton équipe et tes pairs.
  const chain = people
    .map((p) => ({ key: fold(p.name), n: rank(p.relation) }))
    .filter((x): x is { key: string; n: number } => x.n !== null && nodes.has(x.key))
    .sort((a, b) => a.n - b.n);
  const relational = people.some((p) => rank(p.relation) !== null || /^(dans mon équipe|pair)$/i.test(p.relation ?? ""));
  const me = relational ? ME : null;
  if (me) add(ME, "Toi", null, "me");

  const parentOf = new Map<string, string>();
  const ghosts = new Map<string, string>();
  for (const p of people) {
    const key = fold(p.name);
    if (!nodes.has(key)) continue; // nom vide : pas de fiche à rattacher
    const n = rank(p.relation);
    const rel = fold(p.relation ?? "");
    let parent = find(p.manager);
    if (!parent && me && n !== null) parent = chain.find((c) => c.n > n)?.key ?? null;
    if (!parent && me && rel === "dans mon equipe") parent = ME;
    if (!parent && me && rel === "pair") parent = chain[0]?.key ?? null;
    if (!parent) {
      const lead = teamLead(p.team) ?? (p.manager && looksLikeName(p.manager) ? p.manager : null);
      parent = find(lead);
      if (!parent && lead && looksLikeName(lead)) {
        const g = `\u0000${fold(lead)}`;
        if (!ghosts.has(g)) ghosts.set(g, lead);
        parent = g;
      }
    }
    if (parent && parent !== key) parentOf.set(key, parent);
  }
  if (me && chain.length) parentOf.set(ME, chain[0].key);
  for (const [key, name] of ghosts) add(key, name, null, "ghost");

  // Rattache en refusant les boucles : un lien qui en ferait une est ignoré.
  const climbsTo = (from: string, target: string) => {
    for (let k: string | undefined = from, i = 0; k && i <= nodes.size; k = nodes.get(k)?.parent ?? undefined, i++) {
      if (k === target) return true;
    }
    return false;
  };
  for (const [key, parent] of parentOf) {
    if (!nodes.has(parent) || climbsTo(parent, key)) continue;
    nodes.get(key)!.parent = parent;
    nodes.get(parent)!.children.push(key);
  }

  const size = (key: string): number => {
    const node = nodes.get(key)!;
    node.size = node.children.reduce((sum, c) => sum + 1 + size(c), 0);
    return node.size;
  };
  const tops = [...nodes.values()].filter((n) => !n.parent);
  tops.forEach((n) => size(n.key));
  const byName = (a: string, b: string) => nodes.get(a)!.name.localeCompare(nodes.get(b)!.name, "fr");
  // Les responsables d'abord, puis l'ordre alphabétique : toi en tête de ton équipe.
  for (const n of nodes.values())
    n.children.sort((a, b) => (a === ME ? -1 : b === ME ? 1 : Math.sign(nodes.get(b)!.size - nodes.get(a)!.size) || byName(a, b)));
  return {
    nodes,
    roots: tops.filter((n) => n.size > 0).sort((a, b) => b.size - a.size || byName(a.key, b.key)).map((n) => n.key),
    loose: tops.filter((n) => n.size === 0).map((n) => n.key).sort(byName),
    me,
  };
}

/** Du sommet jusqu'à la fiche, elle comprise. */
export function pathTo(org: Org, key: string): string[] {
  const path: string[] = [];
  for (let k: string | null = key; k && path.length <= org.nodes.size; k = org.nodes.get(k)?.parent ?? null) path.unshift(k);
  return path;
}

/** Nombre de fiches trouvées par la recherche sous chaque fiche (elle non comprise). */
export function hitsBelow(org: Org, hits: Set<string>): Map<string, number> {
  const below = new Map<string, number>();
  for (const key of hits) {
    const path = pathTo(org, key);
    for (const k of path.slice(0, -1)) below.set(k, (below.get(k) ?? 0) + 1);
  }
  return below;
}
