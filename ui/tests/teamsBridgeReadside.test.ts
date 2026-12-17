// Lecture enrichie par le service de chat (teams-bridge.js, entre « readside:début » et
// « readside:fin », docs/teams-web-api.md § 23) : flux d'activité marqué lu, accusés de lecture,
// « en train d'écrire » sortant, fenêtre de messages autour d'un repère. Le pont entier est joué
// dans un mini-contexte « page Teams » pour vérifier les requêtes exactes, puis le module seul
// pour la règle de lecture et la cadence. Les réponses sont fabriquées sur le modèle des relevés
// du projet rusty-teams (MIT) : rien ici n'a été vérifié sur un vrai Teams.
// Règle vérifiée partout : ni jeton ni adresse du service dans ce qui sort de la page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* readside:début */");
  const to = BRIDGE.indexOf("/* readside:fin */");
  assert.ok(from > 0 && to > from, "repères du module readside absents du pont");
  return BRIDGE.slice(from, to) + "\nreadside;";
})();

const BASE = "https://emea.ng.msg.teams.microsoft.com";
const FEED = `${BASE}/v1/users/ME/conversations/48%3Anotifications`;
const ME = "8:orgid:00000000-0000-4000-8000-00000000000a";
const ANA = "8:orgid:00000000-0000-4000-8000-00000000000b";
const MARC = "8:orgid:00000000-0000-4000-8000-00000000000c";
const LEA = "8:orgid:00000000-0000-4000-8000-00000000000d";
const GROUP = "19:group01@thread.v2";
const GROUP_ENC = "19%3Agroup01%40thread.v2";
const CHANNEL = "19:channel01@thread.tacv2";
const SKYPE = `x.${Buffer.from(JSON.stringify({ skypeid: ME.slice(2) })).toString("base64url")}.SKYPE-SECRET`;
const AUTHZ = JSON.stringify({ tokens: { skypeToken: SKYPE, expiresIn: 86400 }, region: "emea", regionGtms: { chatService: BASE } });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

const fakeResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "application/json" : null) },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

type Call = { url: string; method: string; body: any; headers: Record<string, string> };

// Le pont entier dans un contexte « page Teams » minimal ; `route` répond aux appels du service.
const teamsPage = async (route: (call: Call, n: number) => any) => {
  const replies: any[] = [];
  const calls: Call[] = [];
  const doc: any = {
    title: "Chat | Microsoft Teams", hasFocus: () => false, visibilityState: "visible",
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, dispatchEvent: () => true,
  };
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/" },
    document: doc, URL, URLSearchParams, crypto, btoa, atob,
    setTimeout: (fn: Function, ms?: number) => setTimeout(fn as any, Math.min(Number(ms) || 0, 5)), // les attentes de preuve passent vite
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (url: any, init: any = {}) => {
      const u = String(url);
      if (u.includes("/authsvc/")) return fakeResponse(AUTHZ);
      if (u.includes("fetchShortProfile"))
        return fakeResponse({ value: [{ mri: ANA, displayName: "Ana Lima" }, { mri: MARC, displayName: "Marc Petit" }] });
      if (u.includes("/api/mt/")) return fakeResponse({});
      const call = { url: u, method: String(init.method || "GET"), body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} };
      calls.push(call);
      return route(call, calls.length);
    },
    WebSocket: class { addEventListener() {} send() {} },
    XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} addEventListener() {} getResponseHeader() { return ""; } },
    __TAURI_INTERNALS__: { invoke: (_name: string, { payload }: any) => replies.push(payload) },
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInNewContext(BRIDGE, ctx);
  // Teams pose lui-même son bearer middletier : la session du service de chat peut s'ouvrir.
  await ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/settings/42", { headers: { authorization: "Bearer MT-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const run = async (op: string, args: any = {}) => {
    await ctx.window.__trame.run({ id: replies.length + 1, op, args });
    const last = replies[replies.length - 1];
    assert.equal(last.ok, true, last.error);
    return plain(last.result);
  };
  const noSecret = () => {
    const out = JSON.stringify(replies);
    for (const secret of ["SKYPE-SECRET", "MT-SECRET", "skypetoken", BASE, "emea.ng.msg"]) assert.ok(!out.includes(secret), `« ${secret} » est sorti de la page`);
  };
  return { run, calls, replies, noSecret, writes: () => calls.filter((c) => c.method !== "GET") };
};

const notification = (id: string, over: Record<string, any> = {}, activity: Record<string, any> = {}) => ({
  id,
  version: id,
  originalarrivaltime: "2026-11-20T10:00:00Z",
  properties: {
    activity: JSON.stringify({ activityType: "mention", activityTimestamp: "2026-11-20T10:00:00Z", sourceUserImDisplayName: "Ana Lima",
      sourceThreadId: GROUP, sourceMessageId: "1795777000000", messagePreview: "Tu peux regarder ?", ...activity }),
    ...over,
  },
});

// ---- Flux d'activité : une notification marquée lue ---------------------------------------------
test("chatfeedread : la notification est retrouvée, écrite une fois comme Teams, puis prouvée", async () => {
  let read = false;
  const p = await teamsPage((c) => {
    if (c.method === "PUT") {
      read = true;
      return fakeResponse("", 200);
    }
    return fakeResponse({ messages: [notification("1795000000001", read ? { isread: "true" } : {}), notification("1795000000002")] });
  });
  const r = await p.run("chatfeedread", { id: "1795000000001" });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(p.calls.map((c) => `${c.method} ${c.url}`), [
    `GET ${FEED}/messages?view=msnp24Equivalent&pageSize=200`,
    `PUT ${FEED}/messages/1795000000001/properties?name=isread`,
    `GET ${FEED}/messages?view=msnp24Equivalent&pageSize=200`,
  ]);
  const put = p.writes()[0];
  assert.deepEqual(put.body, { isread: "true" });
  assert.equal(put.headers.Authentication, `skypetoken=${SKYPE}`); // signé dans la page…
  p.noSecret(); // …et rien n'en sort
});

test("chatfeedread : rien ne part pour une notification inconnue, déjà lue ou sans id", async () => {
  const p = await teamsPage(() => fakeResponse({ messages: [notification("1795000000001", { isread: "True" }), { id: "1795000000009", properties: {} }] }));
  assert.deepEqual(await p.run("chatfeedread", { id: "1795000000001" }), { ok: true, already: true });
  for (const id of ["1795000000002", "1795000000009", "abc", "", "1795000000001/../x"]) {
    const r = await p.run("chatfeedread", { id });
    assert.equal(r.ok, false);
    assert.equal(r.attempted, false, id);
  }
  assert.equal(p.writes().length, 0);
  p.noSecret();
});

test("chatfeedread : refus net, et envoi sans preuve jamais rejoué", async () => {
  const refused = await teamsPage((c) => (c.method === "PUT" ? fakeResponse({ errorCode: 403 }, 403) : fakeResponse({ messages: [notification("1795000000001")] })));
  const r = await refused.run("chatfeedread", { id: "1795000000001" });
  assert.equal(r.ok, false);
  assert.equal(r.attempted, true);
  assert.equal(r.refused, true);
  assert.equal(r.status, 403);
  // Le service accepte mais la relecture ne montre jamais « lu » : incertain, UN seul PUT.
  const silent = await teamsPage((c) => (c.method === "PUT" ? fakeResponse("") : fakeResponse({ messages: [notification("1795000000001")] })));
  const u = await silent.run("chatfeedread", { id: "1795000000001" });
  assert.deepEqual([u.ok, u.attempted, u.uncertain], [false, true, true]);
  assert.equal(silent.writes().length, 1);
  assert.equal(silent.calls.filter((c) => c.method === "GET").length, 4); // 1 avant, 3 relectures
});

test("chatfeedread all : le repère « tout marquer comme lu » passe à maintenant, relu pour preuve", async () => {
  let bookmark = "0;1790000000000;0";
  const before = Date.now();
  const p = await teamsPage((c) => {
    if (c.method === "PUT") {
      bookmark = c.body.consumptionHorizonBookmark;
      return fakeResponse("");
    }
    return fakeResponse({ id: "48:notifications", properties: { consumptionhorizon: "1790000000000;1790000000001;1790000000000", consumptionHorizonBookmark: bookmark } });
  });
  assert.deepEqual(await p.run("chatfeedread", { all: true }), { ok: true });
  assert.deepEqual(p.calls.map((c) => `${c.method} ${c.url}`), [`GET ${FEED}`, `PUT ${FEED}/properties?name=consumptionHorizonBookmark`, `GET ${FEED}`]);
  const body = p.writes()[0].body;
  assert.deepEqual(Object.keys(body), ["consumptionHorizonBookmark"]);
  const m = /^0;(\d{13});0$/.exec(body.consumptionHorizonBookmark);
  assert.ok(m && Number(m[1]) >= before && Number(m[1]) <= Date.now());
  p.noSecret();
  // Flux illisible : rien ne part.
  const down = await teamsPage(() => fakeResponse({}, 500));
  const r = await down.run("chatfeedread", { all: true });
  assert.equal(r.attempted, false);
  assert.equal(down.writes().length, 0);
});

test("chatactivity : lu par le drapeau, ou par le repère à la version de la notification ou après", async () => {
  const p = await teamsPage((c) => {
    if (c.url.includes("48%3Acalllogs")) return fakeResponse({ messages: [] });
    if (c.url === FEED) return fakeResponse({ properties: { consumptionhorizon: "5;6;7", consumptionHorizonBookmark: "0;1795000000002;0" } });
    return fakeResponse({ messages: [
      notification("1795000000001"),                           // avant le repère : lue
      notification("1795000000002"),                           // à la version du repère : lue
      notification("1795000000003"),                           // après le repère : non lue
      notification("1795000000004", { isread: "true" }),       // drapeau : lue
      { ...notification("1795000000005"), version: undefined }, // version inconnue : le doute reste « non lu »
    ] });
  });
  const r = await p.run("chatactivity", { limit: 20 });
  const byId = Object.fromEntries(r.activity.map((a: any) => [a.id, a.unread]));
  assert.deepEqual(byId, { "1795000000001": false, "1795000000002": false, "1795000000003": true, "1795000000004": false, "1795000000005": true });
  assert.equal(r.shape.activity_unread, 2);
  assert.ok(r.activity.every((a: any) => !("version" in a))); // la version ne sort pas de la page
  // Repère illisible : le drapeau seul décide, comme avant.
  const p2 = await teamsPage((c) => (c.url === FEED ? fakeResponse({}, 500) : c.url.includes("calllogs") ? fakeResponse({ messages: [] }) : fakeResponse({ messages: [notification("1795000000001"), notification("1795000000004", { isread: "true" })] })));
  assert.deepEqual((await p2.run("chatactivity", {})).activity.map((a: any) => a.unread), [true, false]);
});

// ---- Accusés de lecture -------------------------------------------------------------------------
const mine = (id: string, iso: string, over: Record<string, any> = {}) => ({
  id, messagetype: "RichText/Html", imdisplayname: "Moi", from: `${BASE}/v1/users/ME/contacts/${ME}`, content: "<p>Bonjour</p>", originalarrivaltime: iso, properties: {}, ...over,
});
const T1 = Date.parse("2026-11-20T10:00:00Z");
const T2 = Date.parse("2026-11-20T11:00:00Z");
const receiptsRoute = (horizons: any, status = 200, own: any = "true") => (c: Call) => {
  if (c.url.endsWith("/v1/users/ME/properties")) return fakeResponse({ readReceiptsEnabled: own });
  if (c.url.includes("/consumptionhorizons")) return fakeResponse(horizons, status);
  return fakeResponse({ messages: [
    mine("1795000000002", "2026-11-20T11:00:00Z"),
    mine("1795000000001", "2026-11-20T10:00:00Z"),
    mine("1795000000000", "2026-11-20T09:00:00Z", { properties: { deletetime: "1" } }),
    { ...mine("1795000000003", "2026-11-20T11:30:00Z"), from: `${BASE}/v1/users/ME/contacts/${ANA}`, imdisplayname: "Ana Lima" },
  ] });
};

test("chatreceipts : qui a vu mes derniers messages, par les horizons des membres", async () => {
  const p = await teamsPage(receiptsRoute({ id: GROUP, version: "1", consumptionhorizons: [
    { id: ME, consumptionhorizon: `${T2};${T2};1795000000002` },
    { id: ANA, consumptionhorizon: `${T2};${T2 + 5000};1795000000002`, messageVisibilityTime: 0 },
    { id: MARC, consumptionhorizon: `${T1};${T1 + 9000};1795000000001` },
    { id: LEA, consumptionhorizon: `${T1 - 1};;` },       // a lu avant mon premier message
    { id: "8:orgid:x", consumptionhorizon: "" },           // illisible : écarté
    { consumptionhorizon: "1;2;3" },
  ] }));
  const r = await p.run("chatreceipts", { thread: GROUP });
  assert.deepEqual(r, { ok: true, enabled: true, others: 3, messages: [
    { id: "1795000000002", count: 1, readers: ["Ana Lima"] },
    { id: "1795000000001", count: 2, readers: ["Marc Petit", "Ana Lima"] }, // du premier lecteur au dernier
  ] });
  assert.ok(p.calls.some((c) => c.url === `${BASE}/v1/threads/${GROUP_ENC}/consumptionhorizons` && c.method === "GET"));
  assert.equal(p.writes().length, 0);
  assert.ok(!JSON.stringify(r).includes("8:orgid")); // des noms, jamais un identifiant
  p.noSecret();
});

test("chatreceipts : coupés (403, 404, réglage de l'utilisateur) ou hors sujet, rien à montrer", async () => {
  for (const status of [403, 404]) {
    const p = await teamsPage(receiptsRoute({}, status));
    assert.deepEqual(await p.run("chatreceipts", { thread: GROUP }), { ok: true, enabled: false, reason: "disabled" });
  }
  // Accusés coupés par l'utilisateur dans Teams : les horizons ne sont même pas demandés.
  for (const own of ["false", false, '"false"']) {
    const off = await teamsPage(receiptsRoute({ consumptionhorizons: [] }, 200, own));
    assert.deepEqual(await off.run("chatreceipts", { thread: GROUP }), { ok: true, enabled: false, reason: "own_setting" });
    assert.ok(!off.calls.some((c) => c.url.includes("consumptionhorizons")));
  }
  // Canal, conversation avec soi-même, id fabriqué : aucun appel.
  const none = await teamsPage(() => fakeResponse({}));
  for (const thread of [CHANNEL, "48:notes", "19:x@thread.v2/../../y", ""]) assert.deepEqual(await none.run("chatreceipts", { thread }), { ok: true, enabled: false, reason: "unsupported" });
  assert.equal(none.calls.length, 0);
  // Autre refus ou réponse sans liste : un échec dit, jamais « personne n'a vu ».
  const down = await teamsPage(receiptsRoute({}, 500));
  assert.equal((await down.run("chatreceipts", { thread: GROUP })).ok, false);
  const odd = await teamsPage(receiptsRoute({ id: GROUP }));
  assert.deepEqual([(await odd.run("chatreceipts", { thread: GROUP })).ok, (await odd.run("chatreceipts", { thread: GROUP })).stage], [false, "shape"]);
});

// ---- « En train d'écrire » -----------------------------------------------------------------------
test("chattyping : le signal part comme Teams le construit, sans rien rendre", async () => {
  const p = await teamsPage(() => fakeResponse({ OriginalArrivalTime: 1 }, 201));
  assert.deepEqual(await p.run("chattyping", { thread: GROUP, active: true }), { ok: true, sent: true });
  assert.deepEqual(await p.run("chattyping", { thread: GROUP, active: true }), { ok: true, sent: false, throttled: true });
  assert.deepEqual(await p.run("chattyping", { thread: GROUP, active: false }), { ok: true, sent: true });
  assert.deepEqual(await p.run("chattyping", { thread: GROUP, active: false }), { ok: true, sent: false }); // rien à effacer
  assert.deepEqual(p.calls.map((c) => [c.method, c.url, c.body]), [
    ["POST", `${BASE}/v1/users/ME/conversations/${GROUP_ENC}/messages`, { content: "", messagetype: "Control/Typing", contenttype: "Application/Message" }],
    ["POST", `${BASE}/v1/users/ME/conversations/${GROUP_ENC}/messages`, { content: "", messagetype: "Control/ClearTyping", contenttype: "Application/Message" }],
  ]);
  // Jamais dans un canal, la conversation avec soi-même, le flux d'activité ou un id fabriqué.
  for (const thread of [CHANNEL, "48:notes", "48:notifications", "19:x@thread.v2;messageid=1", ""]) {
    const r = await p.run("chattyping", { thread, active: true });
    assert.deepEqual([r.ok, r.sent], [false, false]);
  }
  assert.equal(p.calls.length, 2);
  p.noSecret();
});

test("chattyping : un échec est silencieux et n'est jamais rejoué", async () => {
  const p = await teamsPage(() => fakeResponse({ errorCode: 403 }, 403));
  assert.deepEqual(await p.run("chattyping", { thread: GROUP, active: true }), { ok: false, sent: true });
  assert.equal(p.calls.length, 1);
  const cut = await teamsPage(() => {
    throw new TypeError("network down");
  });
  assert.deepEqual(await cut.run("chattyping", { thread: GROUP, active: true }), { ok: false, sent: true });
  assert.equal(cut.calls.length, 1);
});

// Le module seul : l'horloge est celle de node:test (minuteries factices), le service est un témoin.
const moduleWith = (now: typeof Date) => {
  const writes: any[] = [];
  const ctx: any = {
    Date: now, JSON, Number, String, Object, Array, Map, Set, Math, Promise, Boolean, RegExp,
    encodeURIComponent,
    sleep: async () => {},
    chatMessage: { isUser: () => true },
    chatThread: { convert: (raw: any) => raw, pictures: async () => {}, reactors: async () => {} },
    chatsvc: {
      me: () => ME, whoami: async () => ME, people: async () => ({}), get: async () => ({ ok: false, status: 500 }),
      write: async (kind: string, conv: string, mid: any, body: any) => {
        writes.push({ kind, conv, type: body.messagetype });
        return { ok: true, sent: true, status: 201 };
      },
    },
  };
  return { readside: vm.runInNewContext(MODULE, ctx), writes };
};

test("chattyping : cadence de Teams — un signal, puis au plus un toutes les 20 s, par conversation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { readside, writes } = moduleWith(Date);
  const other = "19:group02@thread.v2";
  const type = (thread = GROUP) => readside.typing({ thread, active: true });
  assert.equal((await type()).sent, true);
  t.mock.timers.tick(19_999);
  assert.deepEqual(plain(await type()), { ok: true, sent: false, throttled: true });
  assert.equal((await type(other)).sent, true); // une autre conversation a sa propre cadence
  t.mock.timers.tick(1);
  assert.equal((await type()).sent, true); // 20 s : le signal est répété
  t.mock.timers.tick(5_000);
  assert.equal((await readside.typing({ thread: GROUP, active: false })).sent, true); // zone vidée : fin de saisie
  assert.equal((await type()).sent, true); // la saisie reprend : nouveau signal tout de suite
  assert.deepEqual(writes.map((w) => `${w.conv === GROUP ? "A" : "B"}:${w.type}`), [
    "A:Control/Typing", "B:Control/Typing", "A:Control/Typing", "A:Control/ClearTyping", "A:Control/Typing",
  ]);
  assert.deepEqual(plain(readside.state().typing), { sent: 4, cleared: 1, throttled: 1, failed: 0, status: 201 });
});

test("règle de lecture du flux : isActivityRead et la cloche, comme Teams", () => {
  const { readside } = moduleWith(Date);
  const h = { seen: 300, bookmark: 200 };
  const item = (version: number, flag = false) => ({ version, ts: version, flag });
  assert.equal(readside.isRead(item(150), h), true);
  assert.equal(readside.isRead(item(200), h), true);
  assert.equal(readside.isRead(item(250, true), h), true);
  assert.equal(readside.isRead(item(250), h), false);
  assert.equal(readside.countsForBell(item(250), h), false); // non lue mais déjà vue par la cloche
  assert.equal(readside.countsForBell(item(350), h), true);
  assert.equal(readside.countsForBell(item(350, true), h), false);
  // Sans repère ou sans version : le drapeau seul.
  assert.equal(readside.isRead(item(150), null), false);
  assert.equal(readside.isRead(item(0), h), false);
  assert.equal(readside.isRead(item(150), { seen: 0, bookmark: 0 }), false);
  // Les deux repères de la conversation du flux ; « 0;{ms};0 » est la forme écrite par Teams.
  assert.deepEqual(plain(readside.horizonsOf({ properties: { consumptionhorizon: "1791368000000;1791368005000;1791368000000", consumptionHorizonBookmark: "0;1791000000000;0" } })), { seen: 1791368000000, bookmark: 1791000000000 });
  assert.deepEqual(plain(readside.horizonsOf({ properties: { consumptionHorizonBookmark: "1791000000009;5;0" } })), { seen: 0, bookmark: 1791000000009 });
  assert.deepEqual(plain(readside.horizonsOf({})), { seen: 0, bookmark: 0 });
  assert.deepEqual(plain(readside.horizonsOf({ properties: { consumptionhorizon: "abc;1;2", consumptionHorizonBookmark: ";1;2" } })), { seen: 0, bookmark: 0 });
  // Horodatages : nombre, chiffres en texte, date ISO.
  assert.deepEqual([readside.stamp(1795000000001), readside.stamp("1795000000001"), readside.stamp("2026-11-20T10:00:00Z"), readside.stamp("x"), readside.stamp(null)], [1795000000001, 1795000000001, T1, 0, 0]);
});

test("horizons des membres : entrées illisibles écartées, lecteurs triés par heure de lecture", () => {
  const { readside } = moduleWith(Date);
  const list = plain(readside.horizonList({ consumptionhorizons: [
    { id: ANA, consumptionhorizon: " 1791368146075 ; 1791368146999 ; 6638123456789012345" },
    { id: MARC, consumptionhorizon: "1791368146075;;" },
    { id: LEA, consumptionhorizon: "" },
    { id: LEA, consumptionhorizon: "abc;1;2" },
    { id: "pas-un-mri", consumptionhorizon: "1;2;3" },
    { id: LEA },
  ] }));
  assert.deepEqual(list, [{ mri: ANA, until: 1791368146075, at: 1791368146999 }, { mri: MARC, until: 1791368146075, at: 1791368146075 }]);
  assert.equal(readside.horizonList({ id: "x" }), null);
  assert.deepEqual(plain(readside.readersOf(list, 1791368146075)).map((o: any) => o.mri), [MARC, ANA]);
  assert.deepEqual(plain(readside.readersOf(list, 1791368146076)), []);
});

// ---- Fenêtre de messages autour d'un repère ------------------------------------------------------
const windowMsg = (id: string, text: string, over: Record<string, any> = {}) => ({
  id, messagetype: "RichText/Html", imdisplayname: "Ana Lima", from: `${BASE}/v1/users/ME/contacts/${ANA}`, content: `<p>${text}</p>`,
  originalarrivaltime: new Date(Number(id)).toISOString(), properties: {}, ...over,
});
const WINDOW = {
  messages: [
    windowMsg("1791368000030", "Après"),
    { id: "1791368000025", messagetype: "ThreadActivity/AddMember", content: "<addmember/>" },
    windowMsg("1791368000020", "Le message cherché", { from: `${BASE}/v1/users/ME/contacts/${ME}`, imdisplayname: "Moi" }),
    windowMsg("1791368000010", "Avant"),
  ],
  _metadata: {
    backwardLink: `${BASE}/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/1791368000009?pageSize=40&direction=BACKWARD&includeMetadata=true`,
    forwardLink: `https://other.host/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/1791368000031?pageSize=40&direction=FORWARD`,
  },
};

test("chatwindow : la fenêtre autour d'un message, convertie comme un fil, avec ses deux repères", async () => {
  const p = await teamsPage(() => fakeResponse(WINDOW));
  const r = await p.run("chatwindow", { thread: GROUP, anchor: "1791368000020" });
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].url, `${BASE}/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/1791368000020?pageSize=40&direction=BIDIRECTIONAL&includeMetadata=true&locationType=Primary`);
  assert.equal(p.calls[0].method, "GET");
  assert.deepEqual(r.messages.map((m: any) => [m.id, m.text, m.fromMe]), [
    ["1791368000010", "Avant", false], ["1791368000020", "Le message cherché", true], ["1791368000030", "Après", false],
  ]);
  assert.deepEqual([r.ok, r.anchored, r.older, r.newer], [true, true, "1791368000009", "1791368000031"]);
  assert.ok(!("ts" in r.messages[0]));
  p.noSecret(); // ni lien de pagination ni adresse du service
});

test("chatwindow : la suite dans un sens, et les arguments invalides ne partent pas", async () => {
  const p = await teamsPage((c) => fakeResponse(c.url.includes("direction=BACKWARD") ? { messages: [windowMsg("1791368000005", "Plus ancien")], _metadata: {} } : { messages: [], _metadata: { forwardLink: "https://h/messages/epochTimeStamp/?x=1" } }));
  const older = await p.run("chatwindow", { thread: GROUP, anchor: "1791368000009", direction: "older", size: 500 });
  assert.ok(p.calls[0].url.endsWith("/messages/epochTimeStamp/1791368000009?pageSize=100&direction=BACKWARD&includeMetadata=true&locationType=Primary"));
  assert.deepEqual([older.messages.length, older.anchored, older.older, older.newer], [1, false, null, null]); // plus de lien : début atteint
  const newer = await p.run("chatwindow", { thread: GROUP, anchor: "1791368000031", direction: "newer", size: 1 });
  assert.ok(p.calls[1].url.includes("pageSize=10&direction=FORWARD"));
  assert.deepEqual([newer.messages.length, newer.newer], [0, null]); // lien sans repère : plus rien
  const before = p.calls.length;
  for (const args of [
    { thread: GROUP, anchor: "abc" }, { thread: GROUP, anchor: "" }, { thread: GROUP, anchor: "1/../2" },
    { thread: "19:x@evil.example", anchor: "1" }, { thread: "48:notifications", anchor: "1" }, { thread: GROUP, anchor: "1", direction: "sideways" },
  ]) {
    const r = await p.run("chatwindow", args);
    assert.deepEqual([r.ok, r.stage], [false, "args"]);
  }
  assert.equal(p.calls.length, before);
  // Refus du service ou réponse sans liste : un échec dit.
  const down = await teamsPage(() => fakeResponse({}, 404));
  assert.deepEqual([(await down.run("chatwindow", { thread: GROUP, anchor: "1" })).ok, down.calls.length], [false, 1]);
  const odd = await teamsPage(() => fakeResponse({ _metadata: {} }));
  assert.equal((await odd.run("chatwindow", { thread: GROUP, anchor: "1" })).stage, "shape");
});

test("repère d'un lien de pagination : des chiffres après epochTimeStamp/, sinon rien", () => {
  const { readside } = moduleWith(Date);
  const of = (link: any) => readside.cursorOf({ backwardLink: link }, "backwardLink");
  assert.equal(of(`${BASE}/v1/users/ME/conversations/x/messages/epochTimeStamp/1791368000009?pageSize=20`), "1791368000009");
  assert.equal(of(`${BASE}/v1/users/ME/conversations/x/messages/epochTimeStamp/1791368000009`), "1791368000009");
  for (const bad of ["https://h/messages/epochTimeStamp/?x=1", "https://h/messages?startTime=5", "https://h/messages/epochTimeStamp/12ab?x", "", null, 42])
    assert.equal(of(bad), null);
});

// ---- Tables fermées du service de chat ----------------------------------------------------------
test("chatsvc : seuls les chemins et paramètres prévus passent", async () => {
  const p = await teamsPage(() => fakeResponse({ ok: 1 }));
  const get = (path: string, query: any = {}) => p.run("chatsvc", { path, query });
  assert.equal((await get(`/v1/threads/${GROUP_ENC}/consumptionhorizons`)).ok, true);
  assert.equal((await get(`/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/1791368000020`, { direction: "BIDIRECTIONAL", pageSize: 20, view: "x", startTime: 1, syncState: "s" })).ok, true);
  // La fenêtre n'emporte que SES paramètres ; les autres chemins n'emportent pas les siens.
  assert.ok(p.calls[1].url.endsWith("/messages/epochTimeStamp/1791368000020?direction=BIDIRECTIONAL&pageSize=20"));
  await get(`/v1/users/ME/conversations/${GROUP_ENC}/messages`, { pageSize: 5, direction: "FORWARD", includeMetadata: "true", locationType: "Primary" });
  assert.ok(p.calls[2].url.endsWith("/messages?pageSize=5"));
  const before = p.calls.length;
  for (const [path, query] of [
    [`/v1/threads/${GROUP_ENC}/consumptionhorizons/extra`, {}],
    [`/v1/threads/../consumptionhorizons`, {}],
    [`/v1/threads/a%2Fb/consumptionhorizons`, {}],
    [`/v1/threads/${GROUP_ENC}/members`, {}],
    [`/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/abc`, { direction: "FORWARD" }],
    [`/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/12/extra`, { direction: "FORWARD" }],
    [`/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/12`, { direction: "SIDEWAYS" }],
    [`/v1/users/ME/conversations/${GROUP_ENC}/messages/epochTimeStamp/12`, {}],
  ] as Array<[string, any]>) assert.equal((await get(path, query)).ok, false, path);
  assert.equal(p.calls.length, before);
  p.noSecret();
});

test("câblage : opérations API pures (aussi pendant un appel), bloc délimité, diagnostic sans valeur", async () => {
  // Hors de la liste des gestes refusés pendant un appel, et dans celle des opérations API pures.
  const blocks = /const CALL_BLOCKS = new Set\(\[([^\]]*)\]\)/.exec(BRIDGE)![1];
  const apiOnly = BRIDGE.slice(BRIDGE.indexOf("const graphOnly ="), BRIDGE.indexOf("if (own && !graphOnly)"));
  for (const op of ["chatfeedread", "chatreceipts", "chattyping", "chatwindow"]) {
    assert.ok(!blocks.includes(`"${op}"`), op);
    assert.ok(apiOnly.includes(`op === ops.${op}`), op);
    assert.ok(new RegExp(`\\n    ${op}: \\(args\\) => readside\\.`).test(BRIDGE), op);
  }
  // Le module ne touche ni au DOM, ni à fetch, ni aux jetons : tout passe par `chatsvc`.
  for (const word of ["document.", "fetch(", "localStorage", "msal.", "bearers.", "Authorization", "skypetoken"]) assert.ok(!MODULE.includes(word), word);
  assert.ok(MODULE.includes("rusty-teams") && MODULE.includes("MIT"));
  // `diagnose` : comptes, statuts et noms de champs ; jamais une valeur.
  const p = await teamsPage((c) => (c.url.includes("consumptionhorizons") ? fakeResponse({ id: GROUP, consumptionhorizons: [{ id: ANA, consumptionhorizon: "1;2;3", messageVisibilityTime: 0 }] }) : c.url.endsWith("/properties") ? fakeResponse({ readReceiptsEnabled: "true" }) : c.url.includes("epochTimeStamp") ? fakeResponse(WINDOW) : fakeResponse({ messages: [] })));
  await p.run("chatreceipts", { thread: GROUP });
  await p.run("chatwindow", { thread: GROUP, anchor: "1791368000020" });
  const d = (await p.run("diagnose")).readside;
  assert.deepEqual(d.receipts, { reads: 1, status: 200, disabled: 0, members: 1, parsed: 1, keys: ["consumptionhorizons", "id"], entry_keys: ["consumptionhorizon", "id", "messageVisibilityTime"], own_setting: "on" });
  assert.deepEqual(d.window, { reads: 1, status: 200, messages: 4, anchored: 1, keys: ["_metadata", "messages"], metadata_keys: ["backwardLink", "forwardLink"], older: true, newer: true });
  // (Le reste de `diagnose` nomme les hôtes des services, par construction : seul ce bloc est regardé.)
  for (const secret of ["8:orgid", "19:", "SECRET", "skypetoken", "emea", "https:"]) assert.ok(!JSON.stringify(d).includes(secret), secret);
});
