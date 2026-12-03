// Voie B (Outlook web) : une invitation de réunion lue avec son événement (créneau en UTC, lieu,
// organisateur, ma réponse, conflits, agenda autour), et la réponse (accepter, provisoire,
// refuser) prouvée en relisant l'événement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");
const MID = "AAMkINVITE01";
const CONV = "AAQkCONVINV1";
const EID = "AAMkEVENT0001";

type Call = { url: string; method: string; body: any; prefer: string };

const event = (response = "NotResponded", responseRequested = true) => ({
  Id: EID,
  Start: { DateTime: "2099-12-11T10:00:00.0000000", TimeZone: "UTC" },
  End: { DateTime: "2099-12-11T11:00:00.0000000", TimeZone: "UTC" },
  IsAllDay: false,
  Location: { DisplayName: "Réunion Microsoft Teams" },
  Organizer: { EmailAddress: { Name: "Edouard", Address: "edouard@ex.fr" } },
  ResponseStatus: { Response: response },
  ResponseRequested: responseRequested,
  IsCancelled: false,
  ShowAs: "Tentative",
  Type: "SingleInstance",
  OnlineMeetingUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_X",
  WebLink: "https://outlook.office365.com/owa/?itemid=EV",
});

const page = async (opts: { derived400?: boolean; expandStatus?: number; after?: string; status?: number; responseRequested?: boolean; rejectNotification?: boolean } = {}) => {
  const ctx: any = {
    location: { hostname: "outlook.cloud.microsoft", origin: "https://outlook.cloud.microsoft", pathname: "/mail/" },
    URL,
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    Request: class {},
    XMLHttpRequest: class {},
    setTimeout: (f: Function, ms: number) => (ms >= 5000 ? 0 : f()),
    setInterval: () => 0,
    fetch: async () => ({ status: 200, headers: { get: () => "" }, text: async () => "{}" }),
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.createContext(ctx);
  vm.runInContext(BRIDGE, ctx);
  await ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET",
    headers: { authorization: "Bearer TOKEN", "x-anchormailbox": "SMTP:moi@ex.fr" },
  });
  const calls: Call[] = [];
  let response = "NotResponded";
  const mail = (id: string, extra: any) => ({ Id: id, ConversationId: CONV, Subject: "Partage IA", From: { EmailAddress: { Name: "Edouard", Address: "edouard@ex.fr" } },
    ReceivedDateTime: "2099-12-02T16:49:30Z", IsRead: false, ...extra });
  ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    calls.push({ url: u, method, body: init && init.body ? JSON.parse(init.body) : null, prefer: init?.headers?.Prefer || "" });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => (o == null ? "" : JSON.stringify(o)) });
    if (u.includes("/mailFolders/inbox/messages?")) {
      if (opts.derived400 && u.includes("EventMessage/MeetingMessageType")) return json({ error: { message: "bad select" } }, 400);
      return json({ value: [
        mail(MID, { "@odata.type": "#Microsoft.OutlookServices.EventMessage", ...(opts.derived400 ? {} : { MeetingMessageType: "MeetingRequest" }) }),
        mail("AAMkPLAIN001", { ConversationId: "AAQkOTHER01" }),
        mail("AAMkCANCEL01", { ConversationId: "AAQkOTHER02", "@odata.type": "#Microsoft.OutlookServices.EventMessage", Subject: "Annulé : Revue" }),
      ] });
    }
    if (u.includes(`/messages?$filter=ConversationId eq '${CONV}'`)) return json({ value: [mail(MID, { "@odata.type": "#Microsoft.OutlookServices.EventMessage", MeetingMessageType: "MeetingRequest", UniqueBody: { ContentType: "text", Content: "Hello" } })] });
    if (u.includes(`/messages/${MID}?$select=Id,ConversationId,IsRead`)) return json({ Id: MID, ConversationId: CONV, IsRead: false });
    if (u.includes(`/messages/${MID}?$select=Id&$expand=`)) return opts.expandStatus ? json({}, opts.expandStatus) : json({ Id: MID, Event: event(response, opts.responseRequested) });
    if (u.includes(`/messages/${MID}?$expand=`)) return json({ Id: MID, Event: event(response, opts.responseRequested) });
    if (u.includes("/messages/AAMkCANCEL01")) return json({ Id: "AAMkCANCEL01", Event: { ...event(), Id: "AAMkEVENT0002", IsCancelled: true } });
    if (u.includes("/calendarview?"))
      return json({ value: [
        { Id: EID, Subject: "Partage IA", Start: { DateTime: "2099-12-11T10:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T11:00:00", TimeZone: "UTC" }, ShowAs: "Tentative" },
        { Id: "EV-B", Subject: "Suivi migration", Start: { DateTime: "2099-12-11T10:30:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T11:30:00", TimeZone: "UTC" }, ShowAs: "Busy" },
        { Id: "EV-F", Subject: "Bloc libre", Start: { DateTime: "2099-12-11T10:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T10:30:00", TimeZone: "UTC" }, ShowAs: "Free" },
        { Id: "EV-C", Subject: "Café", Start: { DateTime: "2099-12-11T12:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T12:30:00", TimeZone: "UTC" }, ShowAs: "Busy" },
      ] });
    if (method === "POST" && u.includes(`/events/${EID}/`)) {
      if (opts.rejectNotification && calls.at(-1)?.body?.SendResponse) {
        return json({ error: { message: "Your request can't be completed. The meeting organizer hasn't requested a response." } }, 400);
      }
      if ((opts.status ?? 202) < 300) response = opts.after ?? ({ accept: "Accepted", tentativelyaccept: "TentativelyAccepted", decline: "Declined" } as any)[u.split("/").pop()!];
      return json(null, opts.status ?? 202);
    }
    if (u.includes(`/events/${EID}?$select=Id,ResponseStatus`)) return json({ Id: EID, ResponseStatus: { Response: response } });
    if (u.includes(`/events/${EID}?$select=Id,Start`)) return json(event(response, opts.responseRequested));
    if (u.includes("/events/AAMkMYMEETING?$select=")) return json({ ...event("Organizer"), Id: "AAMkMYMEETING" });
    if (u.includes("/events/AAMkGONE00001?$select=")) return json({ error: { message: "not found" } }, 404);
    return json({ value: [] });
  };
  return { ops: ctx.window.__trameOutlookOps, calls };
};

test("liste : l'invitation porte son créneau UTC, son lieu, l'organisateur, ma réponse et ses conflits", async () => {
  const p = await page();
  const r = await p.ops.maillist({ top: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const m = r.messages.find((x: any) => x.id === MID).meeting;
  assert.equal(m.kind, "request");
  assert.equal(m.start, "2099-12-11T10:00:00Z");
  assert.equal(m.end, "2099-12-11T11:00:00Z");
  assert.equal(m.location, "Réunion Microsoft Teams");
  assert.equal(m.organizer.address, "edouard@ex.fr");
  assert.equal(m.response, "none");
  assert.equal(m.join_url, "https://teams.microsoft.com/l/meetup-join/19%3ameeting_X");
  // Lui-même et un créneau « libre » ne comptent pas ; le café d'après non plus.
  assert.equal(m.conflicts, 1);
  assert.equal(m.agenda, undefined, "l'agenda autour est réservé au volet de lecture");
  assert.equal(r.messages.find((x: any) => x.id === "AAMkPLAIN001").meeting, undefined);
  assert.equal(r.messages.find((x: any) => x.id === "AAMkCANCEL01").meeting.kind, "cancelled");
  assert.equal(r.messages.find((x: any) => x.id === "AAMkCANCEL01").meeting.conflicts, null);
  // Les heures sont demandées en UTC, et rien n'est écrit.
  assert.ok(p.calls.filter((c) => c.url.includes("calendarview") || c.url.includes("$expand=Microsoft")).every((c) => /outlook\.timezone="UTC"/.test(c.prefer)));
  assert.ok(p.calls.every((c) => c.method === "GET"));
});

test("liste : Outlook refuse le champ d'invitation (400), la boîte est relue sans lui et l'invitation reconnue par son type", async () => {
  const p = await page({ derived400: true });
  const r = await p.ops.maillist({ top: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.messages.find((x: any) => x.id === MID).meeting.kind, "request");
  await p.ops.maillist({ top: 10 });
  assert.equal(p.calls.filter((c) => c.url.includes("EventMessage/MeetingMessageType")).length, 1, "le champ refusé n'est plus demandé");
});

test("liste : l'événement illisible par le premier chemin est lu par le suivant", async () => {
  const p = await page({ expandStatus: 400 });
  const r = await p.ops.maillist({ top: 10 });
  assert.equal(r.messages.find((x: any) => x.id === MID).meeting.start, "2099-12-11T10:00:00Z");
});

test("fil : l'agenda du jour autour du créneau, l'invitation marquée", async () => {
  const p = await page();
  const r = await p.ops.mailthread({ conversationId: CONV });
  const m = r.messages[0].meeting;
  assert.equal(JSON.stringify(m.agenda.map((e: any) => [e.subject, e.self])), JSON.stringify([["Partage IA", true], ["Suivi migration", false], ["Bloc libre", false], ["Café", false]]));
  assert.equal(m.conflicts, 1);
});

test("répondre : accepter, prévenir l'organisateur avec un mot, prouvé sur l'événement", async () => {
  const p = await page();
  const r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "accept", text: "Avec plaisir" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.response, "accepted");
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1, "une seule réponse");
  assert.match(post[0].url, /\/api\/beta\/me\/events\/AAMkEVENT0001\/accept$/);
  assert.deepEqual(post[0].body, { Comment: "Avec plaisir", SendResponse: true });
});

test("répondre : Outlook indique sur l'événement que l'organisateur ne demande pas de réponse", async () => {
  const p = await page({ responseRequested: false, rejectNotification: true });
  const thread = await p.ops.mailthread({ conversationId: CONV });
  assert.equal(thread.messages[0].meeting.response_requested, false);
  const r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "accept", text: "Avec plaisir" });
  assert.equal(r.response, "accepted", JSON.stringify(r));
  assert.equal(r.response_requested, false);
  assert.deepEqual(p.calls.filter((c) => c.method === "POST").map((c) => c.body), [
    { Comment: "", SendResponse: false },
  ]);
});

test("répondre : Outlook refuse explicitement la notification malgré ResponseRequested", async () => {
  const p = await page({ rejectNotification: true });
  const r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "tentative", text: "Avec plaisir" });
  assert.equal(r.response, "tentative", JSON.stringify(r));
  assert.equal(r.response_requested, false);
  assert.deepEqual(p.calls.filter((c) => c.method === "POST").map((c) => c.body), [
    { Comment: "Avec plaisir", SendResponse: true },
    { Comment: "", SendResponse: false },
  ]);
});

test("répondre : provisoire sans prévenir, refuser ; une réponse non relue est « uncertain », jamais rejouée", async () => {
  let p = await page();
  let r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "tentative", sendResponse: false });
  assert.equal(r.response, "tentative");
  assert.deepEqual(p.calls.find((c) => c.method === "POST")!.body, { Comment: "", SendResponse: false });
  p = await page({ after: "NotResponded" });
  r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "decline" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  p = await page({ status: 403 });
  r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "accept" });
  assert.equal(r.reason, "forbidden");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  p = await page({ status: 400 });
  r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "accept" });
  assert.equal(r.ok, false);
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  p = await page();
  r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "maybe" });
  assert.equal(r.ok, false);
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 0);
});

test("calendrier : répondre par l'id de l'événement, relu avant, prouvé après", async () => {
  let p = await page();
  let r = await p.ops.calendarrespond({ eventId: EID, response: "accept", text: "Avec plaisir" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.response, "accepted");
  assert.ok(p.calls.findIndex((c) => c.url.includes(`/events/${EID}?$select=Id,Start`)) < p.calls.findIndex((c) => c.method === "POST"), "l'événement est relu avant la réponse");
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1);
  assert.match(post[0].url, /\/api\/beta\/me\/events\/AAMkEVENT0001\/accept$/);
  assert.deepEqual(post[0].body, { Comment: "Avec plaisir", SendResponse: true });
  p = await page();
  r = await p.ops.calendarrespond({ eventId: EID, response: "decline", sendResponse: false, text: "ignoré" });
  assert.equal(r.response, "declined");
  assert.deepEqual(p.calls.find((c) => c.method === "POST")!.body, { Comment: "", SendResponse: false });
});

test("calendrier : rien ne part pour un id illisible, une réponse inconnue, un événement absent ou que j'organise", async () => {
  for (const [args, error] of [
    [{ eventId: "../me/messages", response: "accept" }, /illisible/],
    [{ eventId: EID, response: "maybe" }, /inconnue/],
    [{ eventId: "AAMkGONE00001", response: "accept" }, /ne trouve pas/],
    [{ eventId: "AAMkMYMEETING", response: "accept" }, /organises/],
  ] as const) {
    const p = await page();
    const r = await p.ops.calendarrespond(args);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, error);
    assert.equal(p.calls.filter((c) => c.method === "POST").length, 0);
  }
});
