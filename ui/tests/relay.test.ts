import { test } from "node:test";
import assert from "node:assert/strict";
import { openRelay, RELAY_OFF, whenPageIsThere, type RelayOptions } from "../src/lib/relay.ts";

const tick = () => new Promise((r) => setImmediate(r));

function setup(over: Partial<RelayOptions> = {}) {
  const sockets: any[] = [];
  const waits: Array<{ fn: () => void; ms: number }> = [];
  const posted: string[] = [];
  const ran: unknown[] = [];
  let ready = 0;
  const relay = openRelay({
    url: "ws://x",
    onReady: () => void ready++,
    run: (c) => ran.push(c),
    restart: async () => null,
    post: (b) => posted.push(b),
    connect: () => {
      const s: any = { readyState: 1, sent: [], send: (t: string) => s.sent.push(JSON.parse(t)), close: () => void (s.readyState = 3) };
      sockets.push(s);
      return s;
    },
    wait: (fn, ms) => waits.push({ fn, ms }),
    ...over,
  });
  const say = (s: any, data: unknown) => s.onmessage({ data: JSON.stringify(data) });
  const drop = (s: any, code = 1006) => ((s.readyState = 3), s.onclose({ code }));
  return { relay, sockets, waits, posted, ran, say, drop, ready: () => ready };
}

test("relais : les ordres arrivent et les réponses repartent par la même connexion", () => {
  const t = setup();
  t.say(t.sockets[0], { hello: "teams" });
  t.say(t.sockets[0], { commands: [{ id: 1 }, { id: 2 }] });
  t.relay.reply({ id: 1, ok: true });
  assert.equal(t.ready(), 1);
  assert.deepEqual(t.ran, [[{ id: 1 }, { id: 2 }]]);
  assert.deepEqual(t.sockets[0].sent, [{ id: 1, ok: true }]);
  assert.deepEqual(t.posted, []);
});

test("relais : connexion coupée ou réponse trop lourde, la réponse part en HTTP", () => {
  const t = setup();
  t.relay.reply({ id: 1, ok: true, result: "x".repeat(1_000_001) });
  t.drop(t.sockets[0]);
  t.relay.reply({ id: 2, ok: true });
  assert.deepEqual(t.posted.map((b) => JSON.parse(b).id), [1, 2]);
  assert.equal(t.sockets[0].sent.length, 0);
});

test("relais : reconnexion de plus en plus calme, rare sans fenêtre à relayer, finie à la fermeture", () => {
  const t = setup();
  t.drop(t.sockets[0]);
  t.waits[0].fn();
  t.drop(t.sockets[1]);
  t.waits[1].fn();
  t.drop(t.sockets[2], RELAY_OFF);
  assert.deepEqual(t.waits.map((w) => w.ms), [250, 500, 15_000]);
  t.waits[2].fn();
  t.say(t.sockets[3], { hello: "teams" });
  t.drop(t.sockets[3]);
  assert.equal(t.waits[3].ms, 250);
  t.relay.close();
  t.waits[3].fn();
  assert.equal(t.sockets.length, 4);
});

test("relais : la relance rend son résultat, et une seule court à la fois", async () => {
  let calls = 0;
  let end: (v: string | null) => void = () => undefined;
  const t = setup({ restart: () => (calls++, new Promise((r) => (end = r))) });
  t.say(t.sockets[0], { control: "restart" });
  t.say(t.sockets[0], { control: "restart" });
  end("un appel est en cours");
  await tick();
  assert.equal(calls, 1);
  assert.deepEqual(t.sockets[0].sent, [{ control: "restart", done: false, why: "un appel est en cours" }]);
  t.say(t.sockets[0], { control: "restart" });
  end(null);
  await tick();
  assert.equal(t.sockets[0].sent[1].done, true);
});

test("fenêtre qui s'ouvre : l'ordre est retenté, puis l'erreur rendue", async () => {
  let n = 0;
  assert.equal(await whenPageIsThere(async () => (++n < 3 ? "pas encore" : null), 8, async () => undefined), null);
  assert.equal(n, 3);
  n = 0;
  assert.equal(await whenPageIsThere(async () => (n++, "connexion ?"), 4, async () => undefined), "connexion ?");
  assert.equal(n, 4);
});
