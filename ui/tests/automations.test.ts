// Automatisations de réunion : réglages lus et envoyés, état par action, réessai optimiste.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anyRunning,
  automationsToWire,
  canRetry,
  markRetrying,
  mergeAutomations,
  mergeRuns,
  readAutomations,
  restoreRun,
  runRows,
  toneOf,
  togglePatch,
  DEFAULT_AUTOMATIONS,
  type AutomationRun,
} from "../src/lib/automations.ts";

test("sans section automations (moteur d'avant), la PR automatique suit l'ancien interrupteur", () => {
  assert.equal(readAutomations(undefined, true).reportReady.reportPr.enabled, true);
  assert.equal(readAutomations({ report_ready: { report_pr: { enabled: false } } }, true).reportReady.reportPr.enabled, false);
  const s = readAutomations({ report_ready: { teams_recap: { enabled: true }, markdown_export: { enabled: true, folder: "C:\\CR" } } });
  assert.deepEqual(s.reportReady, { reportPr: { enabled: false }, teamsRecap: { enabled: true }, markdownExport: { enabled: true, folder: "C:\\CR" } });
});

test("un interrupteur n'envoie que son action, et le dossier d'export garde son état", () => {
  assert.deepEqual(automationsToWire(togglePatch("teams_recap", true)), { report_ready: { teams_recap: { enabled: true } } });
  const s = mergeAutomations({ reportReady: { ...DEFAULT_AUTOMATIONS.reportReady, markdownExport: { enabled: false, folder: "D:\\X" } } },
    togglePatch("markdown_export", true));
  assert.deepEqual(s.reportReady.markdownExport, { enabled: true, folder: "D:\\X" });
});

const run = (over: Partial<AutomationRun> = {}): AutomationRun => ({
  meetingId: "t1#1", title: "Point hebdo", date: "2026-11-26", status: "published", message: "", at: "2026-11-26T12:00:00+01:00",
  actions: {
    markdown_export: { status: "exported", path: "C:\\CR\\x.md", at: "2026-11-26T12:00:00+01:00" },
    report_pr: { status: "published", url: "https://github.com/a/b/pull/7", at: "2026-11-26T12:00:00+01:00" },
    teams_recap: { status: "error", message: "Conversation introuvable.", at: "2026-11-26T12:00:00+01:00" },
  },
  ...over,
});

test("les actions s'affichent dans l'ordre de la chaîne et seule celle en échec se relance", () => {
  const rows = runRows(run());
  assert.deepEqual(rows.map((r) => r.kind), ["report_pr", "teams_recap", "markdown_export"]);
  assert.deepEqual(rows.map((r) => canRetry(r.run)), [false, true, false]);
  assert.equal(toneOf("review"), "waiting");
  assert.deepEqual(runRows(run({ status: "stopped", actions: {} })), []);
});

test("réessayer : en cours tout de suite, retour à l'état d'avant au refus", () => {
  const before = run();
  const after = markRetrying([before], "t1#1", "teams_recap", "2026-11-26T12:05:00.000Z");
  assert.equal(after[0].actions!.teams_recap!.status, "running");
  assert.equal(after[0].actions!.report_pr!.status, "published");
  assert.equal(anyRunning(after), true);
  assert.deepEqual(restoreRun(after, before), [before]);
});

test("une relecture plus ancienne que le clic ne rétablit pas l'échec", () => {
  const clicked = markRetrying([run()], "t1#1", "teams_recap", "2026-11-26T11:10:00.000Z");
  // Relecture partie avant le clic (12:00 +01:00 = 11:00 Z) : l'action reste « en cours ».
  assert.equal(mergeRuns(clicked, [run()])[0].actions!.teams_recap!.status, "running");
  // Réponse du nouvel essai, postérieure : elle l'emporte.
  const fresh = run({ actions: { ...run().actions, teams_recap: { status: "drafted", at: "2026-11-26T12:11:00+01:00" } } });
  assert.equal(mergeRuns(clicked, [fresh])[0].actions!.teams_recap!.status, "drafted");
});
