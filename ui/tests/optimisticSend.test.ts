// Interface optimiste : un fichier joint se voit tout de suite, un message envoyé entre dans
// le fil dès le clic ; son issue (parti, refusé, incertain) se lit ensuite, jamais « envoyé »
// avant la preuve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIMITS, filledData, previewUrl, stageFiles } from "../src/lib/attachments.ts";
import { addSent, onSentChange, queueSend, sentById, sentIn, SENT_TTL_MS, updateSent, waitHold, withSent, type SentLocally } from "../src/lib/sentMessages.ts";
import type { ThreadMessage } from "../src/types.ts";

// Sous Node, pas de FileReader : le strict nécessaire à readBase64.
(globalThis as Record<string, unknown>).FileReader = class {
  result: string | null = null;
  error: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(file: File) {
    file.arrayBuffer().then(
      (buf) => {
        this.result = `data:${file.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
      },
      (e) => {
        this.error = e;
        this.onerror?.();
      }
    );
  }
};

const png = (name = "capture.png", size = 8) => new File([new Uint8Array(size).fill(7)], name, { type: "image/png" });

test("un fichier joint a sa vignette sans attendre la lecture de ses octets", async () => {
  const { staged, refused } = stageFiles([], [png()], DEFAULT_LIMITS);
  assert.deepEqual(refused, []);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].data, "");
  assert.ok(previewUrl(staged[0]).startsWith("blob:"));
  const full = await filledData(staged[0]);
  assert.equal(full.data, Buffer.from(new Uint8Array(8).fill(7)).toString("base64"));
  // Une copie gardée (changement de conversation) retrouve aussi ses octets.
  assert.equal((await filledData({ ...staged[0] })).data, full.data);
});

test("les refus sont décidés sur-le-champ, avec les mêmes règles", () => {
  const first = stageFiles([], [png("a.png")], DEFAULT_LIMITS);
  const again = stageFiles(first.staged, [png("a.png"), png("x.tiff"), png("vide.png", 0)], DEFAULT_LIMITS);
  assert.equal(again.staged.length, 0);
  assert.deepEqual(again.refused, ["« a.png » est déjà joint", "« x.tiff » : type de fichier non autorisé", "« vide.png » est vide"]);
});

test("un fichier dont les octets sont introuvables est dit illisible", async () => {
  await assert.rejects(filledData({ id: "inconnu", name: "z.png", size: 1, type: "image/png", data: "" }), /illisible/);
});

const local = (text: string): ThreadMessage => ({ sender: "Toi", text, at: "à l'instant", mine: true, local: true });
const pending = (id: string, text: string, state: SentLocally["state"], at = 1000): SentLocally => ({ id, state, message: local(text), names: [], after: null, at });
const mine = (text: string): ThreadMessage => ({ id: "m" + text, sender: "Moi", text, at: "10:00", mine: true });

test("un envoi en cours est montré « en cours », puis remplacé par celui de Teams", () => {
  const s = pending("1", "Bonjour", "sending");
  const before = withSent([], [s], 2000);
  assert.equal(before.messages.length, 1);
  assert.equal(before.messages[0].sendState, "sending");
  assert.equal(before.messages[0].sendId, "1");
  const concurrent = withSent([mine("Bonjour")], [s], 2000);
  assert.equal(concurrent.waiting.length, 1);
  const after = withSent([mine("Bonjour")], [{ ...s, state: undefined, messageId: "mBonjour" }], 2000);
  assert.equal(after.waiting.length, 0);
  assert.equal(after.messages.length, 1);
});

test("un envoi refusé ne se confond jamais avec un message du fil et ne s'efface pas avec le temps", () => {
  const s = { ...pending("2", "Bonjour", "failed"), error: "Teams occupé" };
  const res = withSent([mine("Bonjour")], [s], 1000 + SENT_TTL_MS * 3);
  assert.equal(res.waiting.length, 1);
  assert.equal(res.messages.at(-1)!.sendState, "failed");
  assert.equal(res.messages.at(-1)!.sendError, "Teams occupé");
});

test("un message parti cède la place après le délai, comme avant", () => {
  const s = pending("3", "Salut", undefined);
  assert.equal(withSent([], [s], 1000 + SENT_TTL_MS + 1).waiting.length, 0);
});

test("l'issue d'un envoi met à jour l'envoi gardé et prévient la conversation", () => {
  const seen: string[] = [];
  const stop = onSentChange((t) => seen.push(t));
  addSent("fil", pending("4", "Coucou", "sending", Date.now()));
  updateSent("fil", "4", { state: "failed", error: "refusé" });
  assert.equal(sentById("fil", "4")?.state, "failed");
  updateSent("fil", "4", { state: undefined, error: undefined });
  const back = sentById("fil", "4")!;
  assert.ok(!("state" in back) && !("error" in back));
  assert.equal(updateSent("fil", "absent", { state: "failed" }), null);
  updateSent("fil", "4", null);
  assert.equal(sentIn("fil").length, 0);
  stop();
  assert.deepEqual(seen, ["fil", "fil", "fil", "fil"]);
});

test("les envois d'une conversation partent dans l'ordre, même après un échec", async () => {
  const order: string[] = [];
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const a = queueSend("q", async () => {
    await wait(20);
    order.push("a");
    throw new Error("raté");
  });
  const b = queueSend("q", async () => void order.push("b"));
  const other = queueSend("autre", async () => void order.push("autre"));
  await Promise.all([a, b, other]);
  assert.deepEqual(order, ["autre", "a", "b"]);
});

const job = { text: "Hop", files: [], replyTo: null, mentions: [] };

test("annuler l'envoi : un message retenu attend son heure, puis part", async () => {
  let clock = 0;
  addSent("hold", { id: "h1", state: "sending", job, holdUntil: 1000, message: local("Hop"), names: [], after: null, at: 0 });
  assert.equal(withSent([], sentIn("hold"), 0).messages[0].sendHoldUntil, 1000);
  const slept: number[] = [];
  const ok = await waitHold("hold", "h1", () => clock, async (ms) => void slept.push(ms) ?? (clock += ms));
  assert.equal(ok, true);
  assert.deepEqual(slept, [250, 250, 250, 250]);
  updateSent("hold", "h1", null);
});

test("annuler l'envoi : annulé pendant l'attente, il ne part pas ; « Envoyer maintenant » l'abrège", async () => {
  let clock = 0;
  addSent("hold", { id: "h2", state: "sending", job, holdUntil: 5000, message: local("Hop"), names: [], after: null, at: 0 });
  const cancelled = await waitHold("hold", "h2", () => clock, async (ms) => {
    clock += ms;
    if (clock >= 500) updateSent("hold", "h2", null);
  });
  assert.equal(cancelled, false);
  addSent("hold", { id: "h3", state: "sending", job, holdUntil: 5000, message: local("Hop"), names: [], after: null, at: 0 });
  let naps = 0;
  const now = await waitHold("hold", "h3", () => clock, async () => {
    naps += 1;
    updateSent("hold", "h3", { holdUntil: undefined });
  });
  assert.equal(now, true);
  assert.equal(naps, 1);
});
