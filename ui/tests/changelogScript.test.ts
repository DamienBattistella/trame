// Le script de nouveautés de la release (.github/scripts/changelog.mjs), lancé dans un
// dépôt git jetable : il doit garder les mêmes commits que next-version.sh publie.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "../../.github/scripts/changelog.mjs");
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
};

function changelog(subjects: string[], tagFirst = false) {
  const dir = mkdtempSync(join(tmpdir(), "trame-changelog-"));
  try {
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, env: ENV, stdio: "pipe" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "feat: première version");
    if (tagFirst) git("tag", "v0.1.0");
    for (const s of subjects) git("commit", "-q", "--allow-empty", "-m", s);
    execFileSync("node", [SCRIPT, "--next", "0.2.0", "--out", "out.json"], { cwd: dir, env: ENV, stdio: "pipe" });
    return JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as {
      version: string; feat: { title: string }[]; fix: { title: string }[]; perf: { title: string }[];
    }[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("changelog : un chore! publie une version, il y figure", () => {
  const [next] = changelog(["chore: ménage", "chore!: retire l'ancien pilote"], true);
  assert.equal(next.version, "0.2.0");
  assert.deepEqual(next.fix.map((e) => e.title), ["Retire l'ancien pilote"]);
});

test("changelog : une release forcée sur des chore seuls n'est pas vide", () => {
  const [next] = changelog(["chore: ménage", "docs: README"], true);
  assert.equal(next.version, "0.2.0");
  assert.deepEqual(next.fix.map((e) => e.title).sort(), ["Ménage", "README"]);
});

test("changelog : le reste ne change pas", () => {
  const [next, first] = changelog(["chore: ménage", "fix: un vrai correctif", "feat(panel): du neuf"], true);
  assert.deepEqual(next.fix.map((e) => e.title), ["Un vrai correctif"]);
  assert.deepEqual(next.feat.map((e) => e.title), ["Du neuf"]);
  assert.equal(first.version, "0.1.0");
});
