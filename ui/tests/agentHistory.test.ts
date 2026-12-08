import { strict as assert } from "node:assert";
import { test } from "node:test";
import { agentHistory } from "../src/lib/agentHistory.ts";

test("l’agent conserve les quatre derniers tours et l’action Outlook confirmée", () => {
  const questions = ["Ancien tour", "Mail", "Réunion", "Calendrier", "Nouvelle heure"];
  const history = agentHistory(questions.map((question) => ({ question, answer: "x".repeat(2100),
    calendarState: { status: question === "Calendrier" ? "done" : "failed", message: "Rendez-vous créé" } })));
  assert.deepEqual(history.map(({ question }) => question), questions.slice(1));
  assert.ok(history.every(({ answer }) => answer.length === 2000));
  assert.ok(history[2].answer.startsWith("Rendez-vous créé\n"));
  assert.ok(!history[3].answer.includes("Rendez-vous créé"));
});
