import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");
const HOST = "https://outlook.office.com";
const TARGET = { subject: "Visite", from: "2026-12-14T00:00:00Z", to: "2026-12-15T00:00:00Z" };
const FIELDS = { subject: "Visite", start: "2026-12-14T13:10:00Z", end: "2026-12-14T13:40:00Z" };
const ID = "AAMkCALENDAR1";
const ACCOUNT = "moi@example.com";

async function page() {
  const calls: { method: string; path: string; body: any; headers: Record<string, string> }[] = [];
  const when = (value: string) => ({ DateTime: value.slice(0, -1), TimeZone: "UTC" });
  const original = {
    Id: ID, Subject: FIELDS.subject, Start: when(FIELDS.start), End: when(FIELDS.end), ChangeKey: "v1",
    "@odata.etag": 'W/"v1"', Type: "SingleInstance", IsOrganizer: true, Attendees: [],
  };
  const state = { event: null as any, candidates: null as any, writeStatus: 0, applyWrite: true, account: ACCOUNT };
  const ctx: any = {
    location: { hostname: "outlook.office.com", origin: HOST, pathname: "/mail/" },
    URL,
    Request: class {},
    XMLHttpRequest: class {},
    setTimeout: (fn: () => void, ms: number) => { if (ms < 5000) fn(); },
    setInterval: () => 0,
    fetch: async () => ({ status: 200, headers: { get: () => "" }, text: async () => "{}" }),
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInContext(BRIDGE, vm.createContext(ctx));
  await ctx.fetch(`${HOST}/api/beta/me`, { headers: { Authorization: "Bearer TOKEN" } });
  ctx.fetch = async (url: string, init: any) => {
    const { pathname: path } = new URL(url);
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ method, path, body, headers: init?.headers || {} });
    const json = (status: number, data: unknown = null) => ({
      ok: status < 300, status, text: async () => JSON.stringify(data),
    });
    assert.equal(init.headers.Authorization, "Bearer TOKEN");
    if (path.endsWith("/me")) return json(200, { EmailAddress: state.account });
    if (path.endsWith("/calendarview")) return json(200, { value: state.candidates ?? [state.event].filter(Boolean) });
    if (method !== "GET" && state.writeStatus) return json(state.writeStatus);
    if (method === "POST" && path.endsWith("/events")) {
      if (state.applyWrite) state.event = { ...original, ...body };
      return json(201, { Id: ID });
    }
    assert.equal(path, `/api/beta/me/events/${ID}`);
    if (method === "PATCH" && state.applyWrite) state.event = { ...state.event, ...body, ChangeKey: "v2" };
    if (method === "DELETE" && state.applyWrite) state.event = null;
    if (method !== "GET") return json(204);
    return state.event ? json(200, state.event) : json(404);
  };
  const apply = async (args: Record<string, unknown>, deadlineMs = Date.now() + 5000) => {
    let result: any;
    ctx.__TAURI_INTERNALS__ = { invoke: (_name: string, message: any) => { result = message.payload.result; } };
    await ctx.__trameOutlookRun({ id: 1, op: "calendarapply", args, deadline_ms: deadlineMs });
    return result;
  };
  return { ops: ctx.__trameOutlookOps, apply, calls, state, original };
}

test("crée un rendez-vous personnel en UTC sans invitation ni réunion Teams", async () => {
  const { ops, apply, calls } = await page();
  const prepared = await ops.calendarprepare();
  assert.equal(prepared.account, ACCOUNT);
  assert.ok(calls.every(({ method }) => method === "GET"));
  const result = await apply({ action: "create", account: prepared.account, fields: FIELDS });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.find(({ method }) => method === "POST")?.body, {
    Subject: "Visite", Start: { DateTime: "2026-12-14T13:10:00", TimeZone: "UTC" },
    End: { DateTime: "2026-12-14T13:40:00", TimeZone: "UTC" },
    Attendees: [], Body: { ContentType: "Text", Content: "" }, ResponseRequested: true,
  });
});

test("modifie puis supprime l’événement confirmé et vérifie chaque résultat", async () => {
  const { ops, apply, calls, state, original } = await page();
  state.event = original;
  const prepared = await ops.calendarprepare({ target: TARGET });
  assert.equal(prepared.event.id, ID);
  assert.equal((await apply({ ...prepared, action: "update", fields: { location: "Paris" } })).ok, true);
  assert.equal(state.event.Location.DisplayName, "Paris");
  assert.equal(calls.find(({ method }) => method === "PATCH")?.headers["If-Match"], 'W/"v1"');
  const updated = await ops.calendarprepare({ target: TARGET });
  assert.equal((await apply({ ...updated, action: "delete", fields: {} })).ok, true);
  assert.equal(state.event, null);
  assert.equal(calls.at(-1)?.method, "GET");
});

test("refuse un résultat ambigu, un changement de compte, une cible modifiée et une commande expirée", async () => {
  const { ops, apply, state, original, calls } = await page();
  state.event = original;
  state.candidates = [original, { ...original, Id: "AAMkCALENDAR2" }];
  assert.equal((await ops.calendarprepare({ target: TARGET })).reason, "ambiguous");
  state.candidates = null;
  const prepared = await ops.calendarprepare({ target: TARGET });
  const command = { ...prepared, action: "delete", fields: {} };
  state.account = "autre@example.com";
  assert.equal((await apply(command)).reason, "changed");
  state.account = ACCOUNT;
  state.event = { ...original, ChangeKey: "v2" };
  assert.equal((await apply(command)).reason, "changed");
  state.event = original;
  assert.equal((await apply(command, Date.now() - 1)).reason, "not_ready");
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("ne rejoue pas une création acceptée qui n’est pas relue", async () => {
  const { apply, state, calls } = await page();
  state.writeStatus = 500;
  const result = await apply({ action: "create", account: ACCOUNT, fields: FIELDS });
  assert.equal(result.reason, "uncertain");
  assert.equal(calls.filter(({ method }) => method === "POST").length, 1);
});
