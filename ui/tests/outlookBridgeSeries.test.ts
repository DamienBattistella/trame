// Supprimer dans une série Outlook : la bonne occurrence, la bonne date de fin, rien d'autre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");
const HOST = "https://outlook.office.com";
const ZONE = "Romance Standard Time";
const OCCURRENCE = "AAMkOCCURRENCE1";
const SERIES = "AAMkSERIES0001";
const at = (DateTime: string, TimeZone = "UTC") => ({ DateTime, TimeZone });

/** Une série quotidienne à 00:30, heure de Paris : en UTC, l'occurrence du 29 est encore le 28. */
async function page(over: { occurrence?: object; startDate?: string; applyWrite?: boolean; writeStatus?: number; guests?: object[] } = {}) {
  const writes: { method: string; path: string; body: any }[] = [];
  const mine = { IsOrganizer: true, IsCancelled: false, Attendees: over.guests ?? [], IsAllDay: false };
  const events: Record<string, any> = {
    [OCCURRENCE]: { ...mine, Id: OCCURRENCE, Type: "Occurrence", SeriesMasterId: SERIES, Start: at("2026-12-28T23:30:00"), End: at("2026-12-29T00:00:00"),
      local: at("2026-12-29T00:30:00", ZONE), ...over.occurrence },
    [SERIES]: { ...mine, Id: SERIES, Type: "SeriesMaster", Start: at("2026-11-30T23:30:00"), End: at("2026-12-01T00:00:00"), OriginalStartTimeZone: ZONE,
      Recurrence: { Pattern: { Type: "Daily", Interval: 1 },
        Range: { Type: "Numbered", StartDate: over.startDate ?? "2026-12-01", EndDate: "0001-01-01", NumberOfOccurrences: 90, RecurrenceTimeZone: ZONE } } },
  };
  const ctx: any = {
    location: { hostname: "outlook.office.com", origin: HOST, pathname: "/mail/" }, URL, Request: class {}, XMLHttpRequest: class {},
    setTimeout: (fn: () => void, ms: number) => { if (ms < 5000) fn(); }, setInterval: () => 0,
    fetch: async () => ({ status: 200, headers: { get: () => "" }, text: async () => "{}" }),
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInContext(BRIDGE, vm.createContext(ctx));
  await ctx.fetch(`${HOST}/api/beta/me`, { headers: { Authorization: "Bearer TOKEN" } });
  ctx.fetch = async (url: string, init: any) => {
    const path = new URL(url).pathname;
    const [, id, action] = /\/me\/events\/([^/]+)(\/cancel)?$/.exec(path) ?? [];
    const method = init?.method || "GET";
    const json = (status: number, data: unknown = null) => ({ ok: status < 300, status, text: async () => JSON.stringify(data) });
    const event = events[id];
    if (method === "GET") {
      if (!event) return json(404);
      return json(200, String(init.headers.Prefer).includes(ZONE) ? { ...event, Start: event.local } : event);
    }
    const body = init.body ? JSON.parse(init.body) : null;
    writes.push({ method, path: `${id}${action ?? ""}`, body });
    if (over.writeStatus) return json(over.writeStatus);
    if (over.applyWrite !== false) {
      if (method === "PATCH") Object.assign(event, body);
      else delete events[id];
    }
    return json(204);
  };
  return { cancel: (scope: string) => ctx.__trameOutlookOps.calendarcancel({ eventId: OCCURRENCE, scope }), writes, events };
}

test("chaque portée écrit une fois, au bon endroit", async () => {
  for (const [scope, target] of [["this", OCCURRENCE], ["all", SERIES]]) {
    const { cancel, writes } = await page();
    assert.equal((await cancel(scope)).ok, true);
    assert.deepEqual(writes.map(({ method, path }) => [method, path]), [["DELETE", target]]);
  }
  const invited = await page({ guests: [{ Type: "Required", EmailAddress: { Address: "lea@ex.fr" } }] });
  assert.equal((await invited.cancel("all")).notified, 1);
  assert.deepEqual(invited.writes.map(({ method, path }) => [method, path]), [["POST", `${SERIES}/cancel`]]);
});

test("« et les suivants » arrête la série la veille, dans son fuseau", async () => {
  const { cancel, writes } = await page();
  assert.equal((await cancel("following")).ok, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, SERIES);
  assert.deepEqual(writes[0].body, { Recurrence: { Pattern: { Type: "Daily", Interval: 1 },
    Range: { Type: "EndDate", StartDate: "2026-12-01", EndDate: "2026-12-28", RecurrenceTimeZone: ZONE } } });
});

test("une occurrence déplacée coupe à sa date d'origine", async () => {
  const { cancel, writes } = await page({ occurrence: { Type: "Exception", OriginalStart: "2026-12-26T23:30:00Z" } });
  assert.equal((await cancel("following")).ok, true);
  assert.equal(writes[0].body.Recurrence.Range.EndDate, "2026-12-26");
});

test("depuis la première occurrence, toute la série part", async () => {
  const { cancel, writes } = await page({ startDate: "2026-12-29" });
  assert.equal((await cancel("following")).ok, true);
  assert.deepEqual(writes.map(({ method, path }) => [method, path]), [["DELETE", SERIES]]);
});

test("refus net, événement sans série et résultat incertain ne sont jamais annoncés faits", async () => {
  const refused = await page({ writeStatus: 403 });
  assert.equal((await refused.cancel("following")).reason, "forbidden");
  const single = await page({ occurrence: { SeriesMasterId: null } });
  assert.equal((await single.cancel("all")).ok, false);
  assert.equal(single.writes.length, 0);
  const lost = await page({ applyWrite: false });
  assert.equal((await lost.cancel("following")).reason, "uncertain");
  assert.equal(lost.writes.length, 1);
});
