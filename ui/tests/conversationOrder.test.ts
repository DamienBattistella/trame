import assert from "node:assert/strict";
import test from "node:test";
import { compareConversationActivity, paletteOrder } from "../src/lib/conversationOrder.ts";
import type { WatchEntity } from "../src/types.ts";

function conversation(displayName: string, rank: number, at?: string): WatchEntity {
  return {
    threadId: displayName, displayName, rank,
    surface: "dm", watch: true, mode: "draft", namedPeople: [],
    lastActivityAt: at ? Date.parse(at) : null,
  };
}

test("discussions sort by latest message across Teams sections, with rank breaking ties", () => {
  const discussions = [
    conversation("Groupe", 0, "2026-12-04T17:00:00Z"),
    conversation("Sans activité", 1),
    conversation("Hugo", 2, "2026-12-07T10:36:00Z"),
    conversation("Anthony", 3, "2026-12-07T11:11:00Z"),
    conversation("Réunion", 4, "2026-12-04T17:00:00Z"),
  ];

  assert.deepEqual(discussions.sort(compareConversationActivity).map((c) => c.displayName), [
    "Anthony", "Hugo", "Groupe", "Réunion", "Sans activité",
  ]);
});

test("palette : favoris dans l'ordre choisi, discussions par activité, archivées en dernier (même favorites)", () => {
  const list = [
    conversation("Archivée", 0, "2026-12-08T09:00:00Z"),
    conversation("Ancienne", 1, "2026-12-01T09:00:00Z"),
    conversation("Récente", 2, "2026-12-07T09:00:00Z"),
    conversation("Favori 1", 3),
    conversation("Favori 2", 4, "2026-12-08T09:00:00Z"),
  ];
  assert.deepEqual(paletteOrder(list, ["Favori 1", "Favori 2", "Archivée"], { Archivée: {} }).map((c) => c.displayName), [
    "Favori 1", "Favori 2", "Récente", "Ancienne", "Archivée",
  ]);
});
