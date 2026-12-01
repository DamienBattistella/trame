/** Recherche d'un dépôt GitHub « organisation/dépôt » dans une liste, pour les champs à
 *  autocomplétion. Pur (testé sans navigateur). */

export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** Les dépôts qui contiennent tous les mots tapés (sans casse), les meilleurs d'abord :
 *  nom du dépôt qui commence par la saisie, puis nom qui la contient, puis organisation. */
export function searchRepos(repos: readonly string[], query: string, limit = 50): string[] {
  const seen = new Set<string>();
  const unique = repos.filter((r) => {
    const k = r.toLowerCase();
    if (!r || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const terms = query.toLowerCase().split(/[\s]+/).filter(Boolean);
  if (terms.length === 0) return unique.slice(0, limit);
  const scored: { repo: string; score: number; i: number }[] = [];
  unique.forEach((repo, i) => {
    const full = repo.toLowerCase();
    if (!terms.every((t) => full.includes(t))) return;
    const name = full.split("/").pop() ?? full;
    const q = terms.join(" ");
    const score = full === q || name === q ? 0 : name.startsWith(terms[0]) ? 1 : full.startsWith(terms[0]) ? 2 : name.includes(terms[0]) ? 3 : 4;
    scored.push({ repo, score, i });
  });
  scored.sort((a, b) => a.score - b.score || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.repo);
}
