#!/usr/bin/env node
// Nouveautés de Trame, tirées des commits Conventional Commits entre tags vX.Y.Z.
// Usage : node .github/scripts/changelog.mjs [--next 1.2.3] [--out ui/src/changelog.json]
// --next : version en cours de publication (commits depuis le dernier tag).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const next = arg("--next");
const out = arg("--out") ?? "ui/src/changelog.json";
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();

// Même règle que next-version.sh : tout commit qui publie une version y figure, sinon la
// version paraît vide dans l'appli (« détail non disponible »). feat et perf ont leur
// rubrique ; le reste, préfixé ou non (fix, refactor, titre libre), fait un correctif.
const SKIPPED = new Set(["docs", "chore", "ci", "test", "style", "build"]);
const kindOf = (type) => (type === "feat" || type === "perf" ? type : "fix");
const SEP = "\u001e";
const FIELD = "\u001f";

// keepSkipped : release forcée (« Run workflow ») sur des commits docs/chore seuls, ils
// font alors le détail de la version plutôt que de la laisser vide.
function entries(range, keepSkipped = false) {
  const raw = git("log", "--no-merges", `--format=%s${FIELD}%b${SEP}`, ...(range ? [range] : []));
  const items = { feat: [], fix: [], perf: [] };
  for (const chunk of raw.split(SEP)) {
    const [subject = "", body = ""] = chunk.trim().split(FIELD);
    if (!subject || subject.startsWith("Merge ")) continue;
    const m = subject.match(/^(\w+)(\([^)]*\))?(!)?:\s*(.+)$/);
    // Exactement ce que next-version.sh ne publie pas : « type: » ou « type(portée): », sans « ! ».
    if (!keepSkipped && m && SKIPPED.has(m[1]) && !m[3] && /^\w+(\([^)]*\))?: /.test(subject)) continue;
    const text = m ? m[4] : subject;
    const title = text.charAt(0).toUpperCase() + text.slice(1);
    const details = [];
    for (const line of body.split("\n")) {
      if (/^co-authored-by:/i.test(line.trim())) continue;
      if (/^\s*[-*]\s+/.test(line)) details.push(line.replace(/^\s*[-*]\s+/, "").trim());
      else if (/^\s{2,}\S/.test(line) && details.length) details[details.length - 1] += " " + line.trim();
    }
    items[kindOf(m?.[1])].push({ title, details });
  }
  return items;
}

const tags = git("tag", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=v:refname").split("\n").filter(Boolean);
const releases = [];
let prev;
for (const tag of tags) {
  releases.push({ version: tag.slice(1), date: git("log", "-1", "--format=%cs", tag), ...entries(prev ? `${prev}..${tag}` : tag) });
  prev = tag;
}
if (next && !tags.includes(`v${next}`)) {
  const range = prev ? `${prev}..HEAD` : "HEAD";
  let items = entries(range);
  if (items.feat.length + items.fix.length + items.perf.length === 0) items = entries(range, true);
  releases.push({ version: next, date: new Date().toISOString().slice(0, 10), ...items });
}
const kept = releases.reverse().filter((r) => r.feat.length + r.fix.length + r.perf.length > 0);
writeFileSync(out, JSON.stringify(kept, null, 2) + "\n");
console.log(`${out} : ${kept.length} versions`);
