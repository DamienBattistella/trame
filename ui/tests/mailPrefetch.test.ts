// Lecture d'avance des fils : lesquels, dans quel ordre, et quand s'arrêter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PREFETCH_UNREAD, prefetchTargets, runPrefetch } from "../src/lib/mailPrefetch.ts";
import type { MailMessage } from "../src/types.ts";

const row = (conversationId: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id: `m-${conversationId}`, conversationId, subject: "", from: { name: "Ana", address: "ana@dedalus.fr" }, to: [], cc: [], replyTo: [],
  received: null, read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal",
  draft: false, flagged: false, webLink: "", body: "", ...over,
});
const convs = (rows: MailMessage[], open: string | null = null, cached = new Set<string>(), tried = new Set<string>()) =>
  prefetchTargets(rows, open, cached, tried).map((t) => t.conversationId);

test("le fil suivant passe d'abord, puis les premiers non lus, sans doublon ni fil ouvert", () => {
  const rows = [row("a", { read: false }), row("b", { read: false }), row("c"), row("d", { read: false })];
  assert.deepEqual(convs(rows, "b"), ["c", "a", "d"]);
  assert.deepEqual(convs(rows, "c"), ["d", "a", "b"]);
  assert.deepEqual(convs(rows), ["a", "b", "d"]);
});

test("rien pour un fil déjà gardé, un brouillon ou un mail sans conversation ; le nombre est borné", () => {
  assert.deepEqual(convs([row("a", { read: false }), row("b", { read: false, draft: true }), row("", { read: false })], null, new Set(["a"])), []);
  const many = Array.from({ length: 20 }, (_, i) => row(`c${i}`, { read: false }));
  assert.equal(convs(many).length, PREFETCH_UNREAD);
  // Les fils déjà gardés comptent : la lecture d'avance ne descend pas toute la boîte.
  assert.deepEqual(convs(many, null, new Set(many.slice(0, PREFETCH_UNREAD).map((m) => m.conversationId))), []);
});

test("un fil déjà demandé ne l'est plus, sauf si un nouveau mail y arrive", () => {
  const tried = new Set(prefetchTargets([row("a", { read: false })], null, new Set(), new Set()).map((t) => t.key));
  assert.deepEqual(convs([row("a", { read: false })], null, new Set(), tried), []);
  assert.deepEqual(convs([row("a", { read: false, id: "nouveau" })], null, new Set(), tried), ["a"]);
});

const targets = ["a", "b", "c"].map((c) => ({ conversationId: c, key: c }));

test("les fils sont lus un par un et la lecture s'arrête quand l'utilisateur ouvre un fil", async () => {
  const read: string[] = [];
  let running = 0;
  const tried = new Set<string>();
  const ok = await runPrefetch(targets, tried, () => read.length === 2, async (c) => {
    assert.equal(++running, 1);
    await new Promise((r) => setTimeout(r, 1));
    running -= 1;
    read.push(c);
    return true;
  });
  assert.equal(ok, true);
  assert.deepEqual(read, ["a", "b"]);
  assert.deepEqual([...tried], ["a", "b"]);
});

test("un refus arrête tout, et le fil refusé reste à redemander", async () => {
  for (const fail of [async () => false, async () => { throw new Error("coupé"); }]) {
    const tried = new Set<string>();
    let calls = 0;
    const ok = await runPrefetch(targets, tried, () => false, async () => { calls += 1; return calls === 1 ? true : fail(); });
    assert.equal(ok, false);
    assert.equal(calls, 2);
    assert.deepEqual([...tried], ["a"]);
  }
});
