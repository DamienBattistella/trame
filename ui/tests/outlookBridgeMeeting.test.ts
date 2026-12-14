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

const page = async (opts: { derived400?: boolean; expandStatus?: number; after?: string; status?: number; responseRequested?: boolean; rejectNotification?: boolean; create?: "ok" | "lost" | "lost-found" | 400; createMetadata?: "reload" | "ignored"; schedule?: 403; write?: "lost" | "stuck" | 400; mineAlone?: boolean } = {}) => {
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
  let mine: any = { Id: "AAMkMINE00001", Subject: "Point projet", IsOrganizer: true, ResponseStatus: { Response: "Organizer" },
    Start: { DateTime: "2099-12-11T14:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T14:30:00", TimeZone: "UTC" },
    Location: { DisplayName: "Salle 3" },
    Attendees: opts.mineAlone ? [] : [
      { EmailAddress: { Name: "Hugo Lefèvre", Address: "hugo@ex.fr" }, Type: "Required" },
      { EmailAddress: { Name: "Léa Roux", Address: "lea@ex.fr" }, Type: "Optional" },
      { EmailAddress: { Name: "Salle 3", Address: "salle3@ex.fr" }, Type: "Resource" },
    ] };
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
    if (method === "POST" && /\/api\/beta\/me\/events$/.test(u)) {
      if (opts.create === "lost" || opts.create === "lost-found") throw new Error("réseau coupé");
      if (opts.create === 400) return json({ error: { message: "bad attendee" } }, 400);
      return json({ Id: "AAMkNEWEVENT01", OnlineMeetingUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_new%40thread.v2/0" }, 201);
    }
    if (u.includes("/events/AAMkNEWEVENT01?")) return json(opts.createMetadata === "reload"
      ? { Sensitivity: 2, Categories: ["Client", "Projet R&D"] }
      : { Sensitivity: "Normal", Categories: [] });
    if (u.includes("/masterCategories?")) return u.includes("$skip=")
      ? json({ value: [{ DisplayName: "Personnel", Color: "None" }], "@odata.nextLink": "https://example.test/masterCategories" })
      : json({
        value: [{ DisplayName: "Projet R&D", Color: "Preset7" }, { DisplayName: "Client", Color: 1 }, { DisplayName: "", Color: "Preset2" }],
        "@odata.nextLink": "/api/beta/me/masterCategories?$skip=3",
      });
    if (u.includes("/calendarview?") && u.includes("$select=Id,Sensitivity,Categories"))
      return json({ value: [{ Id: EID, Sensitivity: "Private", Categories: ["Projet R&D"], Subject: "Non demandé" }] });
    if (method === "POST" && u.endsWith("/calendar/getschedule")) {
      if (opts.schedule === 403) return json({ error: { message: "denied" } }, 403);
      return json({ value: [
        { scheduleId: "moi@ex.fr", availabilityView: "0220",
          workingHours: { daysOfWeek: ["monday", "tuesday", "Funday"], startTime: "08:30:00.0000000", endTime: "17:30:00.0000000", timeZone: { name: "Romance Standard Time<script>" } },
          scheduleItems: [
          { status: "busy", subject: "Secret RH", location: "Salle 9", start: { dateTime: "2099-12-11T08:30:00", timeZone: "UTC" }, end: { dateTime: "2099-12-11T09:30:00", timeZone: "UTC" } }] },
        { ScheduleId: "hugo@ex.fr", AvailabilityView: "0x31", ScheduleItems: [
          { Status: "Oof", Start: { DateTime: "2099-12-11T09:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T09:30:00", TimeZone: "UTC" } },
          { Status: "Free", Start: { DateTime: "2099-12-11T09:30:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T10:00:00", TimeZone: "UTC" } }] },
        { scheduleId: "ext@autre.fr", error: { message: "The user's free/busy information is not available.", responseCode: "ErrorFreeBusy" } },
        { scheduleId: "intrus@ex.fr", availabilityView: "2222" },
      ] });
    }
    if (u.includes("/calendarview?"))
      return json({ value: [
        ...(opts.create === "lost-found"
          ? [{ Id: "AAMkNEWEVENT01", Subject: "Point projet", Start: { DateTime: "2099-12-11T14:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T14:30:00", TimeZone: "UTC" }, ShowAs: "Busy" }]
          : []),
        { Id: EID, Subject: "Partage IA", Start: { DateTime: "2099-12-11T10:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T11:00:00", TimeZone: "UTC" }, ShowAs: "Tentative" },
        { Id: "EV-B", Subject: "Suivi migration", Start: { DateTime: "2099-12-11T10:30:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T11:30:00", TimeZone: "UTC" }, ShowAs: "Busy" },
        { Id: "EV-F", Subject: "Bloc libre", Start: { DateTime: "2099-12-11T10:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T10:30:00", TimeZone: "UTC" }, ShowAs: "Free" },
        { Id: "EV-C", Subject: "Café", Start: { DateTime: "2099-12-11T12:00:00", TimeZone: "UTC" }, End: { DateTime: "2099-12-11T12:30:00", TimeZone: "UTC" }, ShowAs: "Busy" },
      ] });
    if (method === "POST" && u.includes(`/events/${EID}/`)) {
      const body = calls.at(-1)?.body;
      if (body?.SendResponse === false && body.Comment != null) {
        return json({ error: { message: "'SendResponse' must be true when 'Comment' is not null." } }, 400);
      }
      if (opts.rejectNotification && body?.SendResponse) {
        return json({ error: { message: "Your request can't be completed. The meeting organizer hasn't requested a response." } }, 400);
      }
      if ((opts.status ?? 202) < 300) response = opts.after ?? ({ accept: "Accepted", tentativelyaccept: "TentativelyAccepted", decline: "Declined" } as any)[u.split("/").pop()!];
      return json(null, opts.status ?? 202);
    }
    if (u.includes(`/events/${EID}?$select=Id,ResponseStatus`)) return json({ Id: EID, ResponseStatus: { Response: response } });
    if (u.includes(`/events/${EID}?$select=Body,Sensitivity`))
      return json({ Body: { ContentType: "Text", Content: "Bonjour,\nVoici l’ordre du jour." }, Sensitivity: "Normal" });
    if (u.includes(`/events/${EID}?$select=Id,Start`)) return json(event(response, opts.responseRequested));
    if (u.includes(`/events/${EID}?$select=Id,Subject`)) return json(event(response, opts.responseRequested));
    if (u.includes("/events/AAMkMYMEETING?$select=")) return json({ ...event("Organizer"), Id: "AAMkMYMEETING" });
    // Une réunion que j'organise : modifiée (PATCH), annulée (POST /cancel) ou supprimée (DELETE).
    if (u.includes("/events/AAMkMINE00001")) {
      if (method === "GET") return mine ? json(mine) : json({ error: { message: "not found" } }, 404);
      if (opts.write === 400) return json({ error: { message: "bad request" } }, 400);
      if (opts.write !== "stuck") {
        if (method === "PATCH") mine = { ...mine, ...(init.body ? JSON.parse(init.body) : {}) };
        if (method === "POST" && u.endsWith("/cancel")) mine = null;
        if (method === "DELETE") mine = null;
      }
      if (opts.write === "lost") throw new Error("réseau coupé");
      return json(null, method === "PATCH" ? 200 : 204);
    }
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
    { Comment: null, SendResponse: false },
  ]);
});

test("répondre : Outlook refuse explicitement la notification malgré ResponseRequested", async () => {
  const p = await page({ rejectNotification: true });
  const r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "tentative", text: "Avec plaisir" });
  assert.equal(r.response, "tentative", JSON.stringify(r));
  assert.equal(r.response_requested, false);
  assert.deepEqual(p.calls.filter((c) => c.method === "POST").map((c) => c.body), [
    { Comment: "Avec plaisir", SendResponse: true },
    { Comment: null, SendResponse: false },
  ]);
});

test("répondre : provisoire sans prévenir, refuser ; une réponse non relue est « uncertain », jamais rejouée", async () => {
  let p = await page();
  let r = await p.ops.mailgesture({ action: "respond", id: MID, conversationId: CONV, response: "tentative", sendResponse: false });
  assert.equal(r.response, "tentative");
  assert.deepEqual(p.calls.find((c) => c.method === "POST")!.body, { Comment: null, SendResponse: false });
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
  assert.deepEqual(p.calls.find((c) => c.method === "POST")!.body, { Comment: null, SendResponse: false });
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

const NEW = { subject: "Point projet", start: "2099-12-11T14:00:00Z", end: "2099-12-11T14:30:00Z",
  attendees: [{ address: "hugo@ex.fr", name: "Hugo Lefèvre" }, { address: "lea@ex.fr", name: "Léa Roux", optional: true }],
  online: true, place: "Salle 3", text: "Ordre du jour :\n- budget" };

test("calendrier : créer un événement, une seule écriture, invitation Teams et participants", async () => {
  const p = await page({ create: "ok" });
  const r = await p.ops.calendarcreate(NEW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.event_id, "AAMkNEWEVENT01");
  assert.equal(r.invited, 2);
  assert.match(r.join_url, /^https:\/\/teams\.microsoft\.com\//);
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1);
  assert.match(post[0].url, /\/api\/beta\/me\/events$/);
  const b = post[0].body;
  assert.equal(b.Subject, "Point projet");
  assert.deepEqual(b.Start, { DateTime: "2099-12-11T14:00:00", TimeZone: "UTC" });
  assert.deepEqual(b.End, { DateTime: "2099-12-11T14:30:00", TimeZone: "UTC" });
  assert.deepEqual(b.Attendees, [
    { EmailAddress: { Address: "hugo@ex.fr", Name: "Hugo Lefèvre" }, Type: "Required" },
    { EmailAddress: { Address: "lea@ex.fr", Name: "Léa Roux" }, Type: "Optional" },
  ]);
  assert.equal(b.IsOnlineMeeting, true);
  assert.equal(b.OnlineMeetingProvider, "TeamsForBusiness");
  assert.deepEqual(b.Location, { DisplayName: "Salle 3" });
  assert.equal(b.Body.Content, "Ordre du jour :\n- budget");
  const offline = await page({ create: "ok" });
  await offline.ops.calendarcreate({ ...NEW, online: false, place: "", attendees: [] });
  const ob = offline.calls.find((c) => c.method === "POST")!.body;
  assert.ok(!("IsOnlineMeeting" in ob) && !("Location" in ob));
  assert.equal(ob.Attendees.length, 0);
  assert.ok(!("Sensitivity" in ob) && !("Categories" in ob));
});

test("calendrier : privé et catégories font partie de l'unique création, puis sont vérifiés", async () => {
  for (const createMetadata of ["reload", "ignored"] as const) {
    const p = await page({ create: "ok", createMetadata });
    const r = await p.ops.calendarcreate({ ...NEW, private: true, categories: ["Projet R&D", "Client"] });
    const writes = p.calls.filter((c) => c.method === "POST");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.Sensitivity, "Private");
    assert.deepEqual(writes[0].body.Categories, ["Projet R&D", "Client"]);
    assert.equal(r.ok, createMetadata === "reload");
    if (!r.ok) assert.equal(r.reason, "uncertain");
  }
});

test("calendrier : charge les catégories Outlook et relit les libellés d'événement", async () => {
  const p = await page();
  const categories = await p.ops.calendarcategories();
  assert.deepEqual(JSON.parse(JSON.stringify(categories)), { ok: true, categories: [
    { name: "Projet R&D", color: "preset7" },
    { name: "Client", color: "preset1" },
    { name: "Personnel", color: "none" },
  ] });
  const metadata = await p.ops.calendarmetadata({ start: NEW.start, end: NEW.end });
  assert.deepEqual(JSON.parse(JSON.stringify(metadata)), {
    ok: true, events: { [EID]: { categories: ["Projet R&D"], private: true } },
  });
  assert.equal(p.calls.filter((c) => c.url.includes("/masterCategories?")).length, 2);
  assert.ok(p.calls.every((c) => c.method === "GET" && !c.url.includes("example.test")));
});

test("calendrier : lit le texte de l'événement Outlook sans modifier l'invitation", async () => {
  const p = await page();
  const r = await p.ops.calendareventbody({ eventId: EID });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), {
    ok: true, body: "Bonjour,\nVoici l’ordre du jour.", format: "text",
  });
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].method, "GET");
  assert.ok(p.calls[0].url.endsWith(`/events/${EID}?$select=Body,Sensitivity`));
});

test("calendrier : création perdue, cherchée dans l'agenda, jamais rejouée", async () => {
  let p = await page({ create: "lost-found" });
  let r = await p.ops.calendarcreate(NEW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.event_id, "AAMkNEWEVENT01");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  p = await page({ create: "lost" });
  r = await p.ops.calendarcreate(NEW);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  p = await page({ create: 400 });
  r = await p.ops.calendarcreate(NEW);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1);
  assert.equal(p.calls.filter((c) => c.url.includes("/calendarview?")).length, 0, "un refus net n'est pas cherché");
});

test("calendrier : rien n'est créé sans titre, avec un créneau invalide ou une adresse illisible", async () => {
  for (const [args, error] of [
    [{ ...NEW, subject: "  " }, /titre/],
    [{ ...NEW, start: "demain" }, /illisible/],
    [{ ...NEW, end: NEW.start }, /invalide/],
    [{ ...NEW, end: "2099-12-13T14:00:00Z" }, /invalide/],
    [{ ...NEW, attendees: [{ address: "pas une adresse" }] }, /adresse/],
    [{ ...NEW, attendees: Array.from({ length: 51 }, (_, i) => ({ address: `p${i}@ex.fr` })) }, /50/],
  ] as const) {
    const p = await page({ create: "ok" });
    const r = await p.ops.calendarcreate(args);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, error);
    assert.equal(p.calls.filter((c) => c.method === "POST").length, 0);
  }
});

const DAY = { start: "2099-12-11T08:00:00Z", end: "2099-12-11T10:00:00Z" };

test("disponibilités : moi d'abord, l'état et les horaires seulement, agenda illisible dit", async () => {
  const p = await page();
  const r = await p.ops.calendarschedule({ ...DAY, addresses: ["hugo@ex.fr", "ext@autre.fr", "MOI@ex.fr"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1);
  assert.match(post[0].url, /\/api\/beta\/me\/calendar\/getschedule$/);
  assert.deepEqual(post[0].body.Schedules, ["moi@ex.fr", "hugo@ex.fr", "ext@autre.fr"], "moi en premier, sans doublon");
  assert.deepEqual(post[0].body.StartTime, { DateTime: "2099-12-11T08:00:00", TimeZone: "UTC" });
  assert.equal(post[0].body.AvailabilityViewInterval, 30);
  const [me, hugo, ext] = r.people;
  assert.equal(r.people.length, 3, "une personne non demandée est écartée");
  assert.equal(me.me, true);
  assert.deepEqual(JSON.parse(JSON.stringify(me.view)), ["free", "busy", "busy", "free"]);
  assert.deepEqual(JSON.parse(JSON.stringify(me.items)), [{ status: "busy", start: "2099-12-11T08:30:00Z", end: "2099-12-11T09:30:00Z" }]);
  assert.ok(!/Secret RH|Salle 9/.test(JSON.stringify(r)), "ni sujet ni lieu");
  assert.deepEqual(JSON.parse(JSON.stringify(hugo.view)), ["free", "oof", "tentative"], "chiffres seulement");
  assert.deepEqual(JSON.parse(JSON.stringify(hugo.items)), [{ status: "oof", start: "2099-12-11T09:00:00Z", end: "2099-12-11T09:30:00Z" }]);
  assert.match(ext.error, /not available/);
  assert.deepEqual(JSON.parse(JSON.stringify(me.working_hours)), { days: ["monday", "tuesday"], start: "08:30", end: "17:30", time_zone: "Romance Standard Timescript" });
  assert.equal(hugo.working_hours, null, "sans horaires déclarés : null");
  assert.equal(ext.view.length, 0);
});

test("disponibilités : rien ne part pour une plage ou une adresse illisible ; un refus remonte", async () => {
  for (const [args, error] of [
    [{ ...DAY, start: "x" }, /illisible/],
    [{ ...DAY, end: "2099-12-26T08:00:00Z" }, /14 jours/],
    [{ ...DAY, addresses: ["pas une adresse"] }, /adresse/],
    [{ ...DAY, addresses: Array.from({ length: 21 }, (_, i) => `p${i}@ex.fr`) }, /20/],
  ] as const) {
    const p = await page();
    const r = await p.ops.calendarschedule(args);
    assert.equal(r.ok, false);
    assert.match(r.error, error);
    assert.equal(p.calls.filter((c) => c.method === "POST").length, 0);
  }
  const p = await page({ schedule: 403 });
  const r = await p.ops.calendarschedule({ ...DAY, addresses: ["hugo@ex.fr"] });
  assert.equal(r.reason, "forbidden");
});

test("disponibilités : deux semaines lues d'un coup pour la recherche sur plusieurs jours", async () => {
  const p = await page();
  const r = await p.ops.calendarschedule({ start: "2099-12-11T06:00:00Z", end: "2099-12-24T19:00:00Z", addresses: ["hugo@ex.fr"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1);
  assert.deepEqual(post[0].body.EndTime, { DateTime: "2099-12-24T19:00:00", TimeZone: "UTC" });
});

const MINE = "AAMkMINE00001";

test("modifier : je dois organiser, seul ce qui change part, prouvé par une relecture", async () => {
  let p = await page();
  let r = await p.ops.calendarupdate({ eventId: MINE, subject: "Point projet (déplacé)", start: "2099-12-11T15:00:00Z", end: "2099-12-11T15:30:00Z", place: "Salle 3",
    addAttendees: [{ address: "nora@ex.fr", name: "Nora Petit" }], removeAttendees: ["Léa Roux"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.notified, 2, "Hugo et Nora, pas la salle");
  const patch = p.calls.filter((c) => c.method === "PATCH");
  assert.equal(patch.length, 1);
  const b = patch[0].body;
  assert.equal(b.Subject, "Point projet (déplacé)");
  assert.deepEqual(b.Start, { DateTime: "2099-12-11T15:00:00", TimeZone: "UTC" });
  assert.ok(!("Location" in b), "le lieu n'a pas changé : pas envoyé");
  assert.deepEqual(b.Attendees.map((a: any) => a.EmailAddress.Address), ["hugo@ex.fr", "salle3@ex.fr", "nora@ex.fr"]);
  // Rien ne change : rien ne part.
  p = await page();
  r = await p.ops.calendarupdate({ eventId: MINE, subject: "Point projet", start: "2099-12-11T14:00:00Z", end: "2099-12-11T14:30:00Z" });
  assert.equal(r.ok, true);
  assert.equal(p.calls.filter((c) => c.method === "PATCH").length, 0);
  // Réponse perdue mais modification faite : prouvée ; jamais appliquée : « uncertain », un seul PATCH.
  p = await page({ write: "lost" });
  r = await p.ops.calendarupdate({ eventId: MINE, subject: "Autre titre" });
  assert.equal(r.ok, true, JSON.stringify(r));
  p = await page({ write: "stuck" });
  r = await p.ops.calendarupdate({ eventId: MINE, subject: "Autre titre" });
  assert.equal(r.reason, "uncertain");
  assert.equal(p.calls.filter((c) => c.method === "PATCH").length, 1);
  p = await page({ write: 400 });
  r = await p.ops.calendarupdate({ eventId: MINE, subject: "Autre titre" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
});

test("modifier ou annuler : rien ne part pour une réunion d'un autre, un id ou un créneau illisible", async () => {
  for (const [op, args, error] of [
    ["calendarupdate", { eventId: EID, subject: "x" }, /organisateur/],
    ["calendarcancel", { eventId: EID }, /organisateur/],
    ["calendarupdate", { eventId: "../me", subject: "x" }, /illisible/],
    ["calendarupdate", { eventId: MINE, start: "demain" }, /illisible/],
    ["calendarupdate", { eventId: MINE, start: "2099-12-11T16:00:00Z" }, /invalide/],
    ["calendarupdate", { eventId: MINE, subject: " " }, /titre/],
    ["calendarupdate", { eventId: MINE, addAttendees: [{ address: "Nora" }] }, /adresse/],
  ] as const) {
    const p = await page();
    const r = await p.ops[op](args);
    assert.equal(r.ok, false, `${op} ${JSON.stringify(args)}`);
    assert.match(r.error, error);
    assert.equal(p.calls.filter((c) => c.method !== "GET").length, 0);
  }
});

test("annuler : avec participants, l'annulation part avec le mot ; seul, l'événement est supprimé", async () => {
  let p = await page();
  let r = await p.ops.calendarcancel({ eventId: MINE, text: "Reporté à janvier" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.notified, 2);
  const post = p.calls.filter((c) => c.method === "POST");
  assert.equal(post.length, 1);
  assert.match(post[0].url, /\/events\/AAMkMINE00001\/cancel$/);
  assert.deepEqual(post[0].body, { Comment: "Reporté à janvier" });
  p = await page({ mineAlone: true });
  r = await p.ops.calendarcancel({ eventId: MINE });
  assert.equal(r.ok, true);
  assert.equal(r.deleted, true);
  assert.equal(p.calls.filter((c) => c.method === "DELETE").length, 1);
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 0);
  p = await page({ write: "stuck" });
  r = await p.ops.calendarcancel({ eventId: MINE });
  assert.equal(r.reason, "uncertain");
  assert.equal(p.calls.filter((c) => c.method === "POST").length, 1, "jamais rejouée");
});
