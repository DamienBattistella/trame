import { test } from "node:test";
import assert from "node:assert/strict";
import { isBackground, makeLane } from "../src/lib/requestLane.ts";

test("file d'ambiance : les clics de l'utilisateur n'y passent jamais", () => {
  assert.ok(isBackground("GET", "/api/threads/19%3Aa%40thread.v2/members?fresh=true"));
  assert.ok(isBackground("POST", "/api/mail/photos"));
  assert.ok(isBackground("GET", "/api/mail/thread?id=1&rich=true&calm=true"));
  for (const [m, p] of [["GET", "/api/threads/x/messages?limit=30"], ["POST", "/api/threads/x/send"], ["GET", "/api/mail/thread?id=1"], ["POST", "/api/mail/gesture"], ["GET", "/api/mail"]])
    assert.equal(isBackground(m, p), false, `${m} ${p}`);
});

test("file d'ambiance : deux à la fois, dans l'ordre, et un échec libère sa place", async () => {
  const lane = makeLane(2);
  const started: number[] = [];
  const ends: Array<{ ok: () => void; ko: (e: Error) => void }> = [];
  const jobs = [0, 1, 2, 3].map((i) => lane(() => (started.push(i), new Promise<void>((ok, ko) => ends.push({ ok, ko })))));
  const settled = Promise.allSettled(jobs);
  const tick = () => new Promise((r) => setImmediate(r));
  await tick();
  assert.deepEqual(started, [0, 1]);
  ends[0].ko(new Error("non"));
  await tick();
  assert.deepEqual(started, [0, 1, 2]);
  ends[1].ok();
  await tick();
  assert.deepEqual(started, [0, 1, 2, 3]);
  ends[2].ok();
  ends[3].ok();
  assert.deepEqual((await settled).map((r) => r.status), ["rejected", "fulfilled", "fulfilled", "fulfilled"]);
  assert.equal(await lane(async () => 7), 7);
});
