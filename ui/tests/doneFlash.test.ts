// Coche de confirmation : montrée au geste prouvé, effacée seule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDoneFlashes } from "../src/lib/doneFlash.ts";

function clock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, wait: number) => {
      const id = next++;
      timers.set(id, { at: now + wait, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (t: ReturnType<typeof setTimeout>) => void timers.delete(t as unknown as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    },
  };
}

test("une coche s'affiche au geste puis s'efface seule", () => {
  const c = clock();
  const done = createDoneFlashes({ ms: 1000, ...c });
  let changes = 0;
  done.subscribe(() => changes++);
  done.flash("mail:archive", "Archivé dans Outlook");
  assert.equal(done.active("mail:archive"), true);
  assert.equal(done.label("mail:archive"), "Archivé dans Outlook");
  assert.equal(done.active("mail:deleteditems"), false);
  c.advance(999);
  assert.equal(done.active("mail:archive"), true);
  c.advance(1);
  assert.equal(done.active("mail:archive"), false);
  assert.equal(done.label("mail:archive"), undefined);
  assert.equal(changes, 2);
});

test("un second geste relance la coche au lieu de l'éteindre trop tôt", () => {
  const c = clock();
  const done = createDoneFlashes({ ms: 1000, ...c });
  done.flash("row:a");
  c.advance(800);
  done.flash("row:a");
  c.advance(800);
  assert.equal(done.active("row:a"), true);
  c.advance(200);
  assert.equal(done.active("row:a"), false);
});

test("se désabonner coupe les notifications", () => {
  const c = clock();
  const done = createDoneFlashes({ ...c });
  let changes = 0;
  const off = done.subscribe(() => changes++);
  off();
  done.flash("x");
  assert.equal(changes, 0);
});
