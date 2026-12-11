import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  confirmTask,
  demoMorningBrief,
  formatGeneratedTime,
  mapMorningBrief,
  optimisticToggleTask,
  removeTask,
  sortMorningMails,
  sortTasks,
  taskCounts,
} from "../src/lib/morningBrief.ts";

describe("morningBrief", () => {
  it("mappe la réponse du moteur en structure typée", () => {
    const mapped = mapMorningBrief({
      day: "2026-12-11",
      generated_at: "2026-12-11T08:05:00",
      brain: "claude",
      summary: "Matinée dense.",
      focus_advice: "Répondre à Claire d'abord.",
      agenda: [{ event_id: "ev1", title: "Point", start: "09:30", end: "09:45", join_url: "https://teams.microsoft.com/1" }],
      invitations: [],
      messages: [{ thread_id: "t1", name: "Lucas", kind: "draft", at: "08:00", preview: "PR ?", draft_text: "OK" }],
      mails: [{ id: "m1", conversation_id: "c1", subject: "Lot 2", sender_name: "Claire", received: "2026-12-11T07:45:00", read: false, flagged: true, why: "Attend accord", priority: "urgent" }],
      tasks: [{ id: "k1", title: "Valider lot 2", done: false, source: "mail", source_ref: "c1", priority: "urgent", origin: "agent", created_at: "2026-12-11T08:05:00" }],
      sources: { calendar: "ok", teams: "ok", mail: "ok" },
      errors: [],
    });
    assert.equal(mapped.day, "2026-12-11");
    assert.equal(mapped.agenda[0].eventId, "ev1");
    assert.equal(mapped.mails[0].conversationId, "c1");
    assert.equal(mapped.mails[0].priority, "urgent");
    assert.equal(mapped.tasks[0].sourceRef, "c1");
    assert.equal(formatGeneratedTime(mapped.generatedAt), "8 h 05");
  });

  it("trie les tâches : ouvertes puis terminées, urgentes en tête", () => {
    const brief = demoMorningBrief("2026-12-11");
    const sorted = sortTasks(brief.tasks);
    assert.equal(sorted[0].priority, "urgent");
    assert.equal(sorted[0].done, false);
    assert.equal(sorted[sorted.length - 1].done, true);
    assert.deepEqual(taskCounts(brief.tasks), { done: 1, open: 3, total: 4 });
  });

  it("trie les mails en attente : urgents d'abord puis non lus", () => {
    const sorted = sortMorningMails([
      { id: "1", conversationId: "c1", subject: "A", senderName: "A", senderAddress: "", received: "2026-12-11T09:00:00", read: true, flagged: false, why: "", priority: "normal", preview: "" },
      { id: "2", conversationId: "c2", subject: "B", senderName: "B", senderAddress: "", received: "2026-12-11T08:00:00", read: false, flagged: false, why: "", priority: "normal", preview: "" },
      { id: "3", conversationId: "c3", subject: "C", senderName: "C", senderAddress: "", received: "2026-12-11T07:00:00", read: true, flagged: true, why: "", priority: "urgent", preview: "" },
    ]);
    assert.deepEqual(sorted.map((m) => m.conversationId), ["c3", "c2", "c1"]);
  });

  it("gère la bascule optimiste, la confirmation et la suppression de tâche", () => {
    const brief = demoMorningBrief("2026-12-11");
    const toggled = optimisticToggleTask(brief.tasks, "demo-t-1", true);
    const t1 = toggled.find((t) => t.id === "demo-t-1")!;
    assert.equal(t1.done, true);
    assert.equal(t1.pending, true);

    const confirmed = confirmTask(toggled, { ...t1, pending: false });
    assert.equal(confirmed.find((t) => t.id === "demo-t-1")?.pending, false);

    const afterDel = removeTask(confirmed, "demo-t-1");
    assert.equal(afterDel.some((t) => t.id === "demo-t-1"), false);
  });
});
