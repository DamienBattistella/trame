// node --test tests/ : différences entre deux versions du SOUL.md, resserrées autour des changements.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diffLines, foldDiff, mapSoulDetails, soulTimeline } from "../src/lib/persona.ts";

test("lignes ajoutées et retirées", () => {
  const d = diffLines("a\nb\nc", "a\nB\nc\nd");
  assert.deepEqual(
    d.map((x) => `${x.kind}:${x.text}`),
    ["same:a", "del:b", "add:B", "same:c", "add:d"],
  );
});

test("les lignes identiques loin des changements sont repliées", () => {
  const before = Array.from({ length: 10 }, (_, i) => `l${i}`).join("\n");
  const after = before.replace("l8", "L8");
  const rows = foldDiff(diffLines(before, after), 1);
  assert.deepEqual(rows[0], { kind: "skip", count: 7 });
  assert.deepEqual(
    rows.slice(1).map((r) => ("text" in r ? `${r.kind}:${r.text}` : r.kind)),
    ["same:l7", "del:l8", "add:L8", "same:l9"],
  );
});

test("aucune différence : tout est replié", () => {
  assert.deepEqual(foldDiff(diffLines("a\nb", "a\nb")), [{ kind: "skip", count: 2 }]);
});

test("historique : la leçon remplace sa version apprise et passe avant ses échanges", () => {
  const raw = {
    content: "# SOUL\n",
    parsed: { title: "SOUL", sections: [] },
    history: [
      { id: "20261129-100000-000", at: "2026-11-29T10:00:00", source: "appris", note: "", size: 1 },
      { id: "20261128-090000-000", at: "2026-11-28T09:00:00", source: "manuel", note: "", size: 1 },
    ],
    learning: {
      recent: [{ at: "2026-11-29T10:00:00", kind: "écrit", conversation: "A", proposal: "", final: "Ok" }],
    },
    journal: [
      { at: "2026-11-29T10:00:00", kind: "leçon", text: "", added: ["Bref."], version: "20261129-100000-000" },
    ],
    backup: { enabled: true, dir: "D:/sauvegarde", last_at: null },
  };
  const d = mapSoulDetails(raw);
  assert.equal(d.backup.dir, "D:/sauvegarde");
  assert.equal(d.learning.learnAfterHours, 24);
  const kinds = soulTimeline(d).map((e) => e.type);
  assert.deepEqual(kinds, ["journal", "signal", "version"]);
  const version = soulTimeline(d).find((e) => e.type === "version");
  assert.ok(version && version.type === "version" && !version.current);
});
