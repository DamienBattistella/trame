// La transcription d'une réunion lue sur SharePoint / Stream dans teams-bridge.js : le module
// `spTranscript` joué seul (extrait du pont entre ses deux repères), avec un service de chat, une
// source de jetons et un `fetch` fabriqués. Messages modelés sur le § 9 de docs/teams-web-api.md
// et sur les jeux d'essai du projet rusty-teams (MIT).
// Règle vérifiée partout : ni jeton, ni lien, ni identifiant de lecteur ou de fichier ne sort.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* sptranscript:début */");
  const to = BRIDGE.indexOf("/* sptranscript:fin */");
  assert.ok(from > 0 && to > from, "repères du module sptranscript absents du pont");
  return BRIDGE.slice(from, to) + "\nspTranscript;";
})();

const SITE = "https://contoso-my.sharepoint.com";
const REC = `${SITE}/personal/alex_example_contoso_com/Documents/Recordings/Weekly%20sync.mp4`;
const THREAD = "19:meeting_weekly@thread.v2";
const TOKEN = "AT-SHAREPOINT-SECRET";
const TOKEN2 = "AT-SHAREPOINT-RENEWED";
const DRIVE = "b!DriveSecret123";
const ITEM = "01ITEMSECRET456";
const H = 3600000;
const T0 = 1795000000000; // début de l'occurrence

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const esc = (s: string) => s.replace(/&/g, "&amp;");
const recording = (id: number, { status = "Success", url = REC, callId = "", item = false } = {}) => ({
  id: String(id),
  messagetype: "RichText/Media_CallRecording",
  content:
    `<URIObject type="Video.2/CallRecording.1"><RecordingStatus status="${status}" code="200"></RecordingStatus>` +
    (item
      ? `<RecordingContent contentTypes="Recording+Transcript"><item type="video" uri="" videoContent="CurtainOnly" /><item type="onedriveForBusinessVideo" uri="${esc(url)}" driveId="drive-1" driveItemId="item-2" /></RecordingContent>`
      : `<a href="${esc(url)}">Play</a>`) +
    `<OriginalName v="Weekly sync-Meeting Recording.mp4" /><Identifiers>${callId ? `<Id type="callId" value="${callId}" />` : ""}</Identifiers></URIObject>`,
});
const started = (id: number, callId = "") => ({
  id: String(id),
  messagetype: "Event/Call",
  content: `<partlist type="started" alt=""><meetingdetails><starttime>2026-11-25T08:00:00</starttime></meetingdetails>${callId ? `<callId>${callId}</callId>` : ""}</partlist>`,
});
const ended = (id: number, callId = "") => ({
  id: String(id),
  messagetype: "Event/Call",
  content: `<ended/><partlist type="ended" alt="">${callId ? `<callId>${callId}</callId>` : ""}</partlist>`,
});
const text = (id: number) => ({ id: String(id), messagetype: "RichText/Html", content: "<p>bonjour</p>" });

const CONTENT = {
  entries: [
    { speakerDisplayName: "Alex Example", startOffset: "00:00:01.5000000", endOffset: "00:00:04.0000000", text: "Welcome everyone." },
    { speakerDisplayName: "Alex Example", startOffset: "00:00:04.2000000", endOffset: "00:00:07.0000000", text: " Let us start. " },
    { speakerDisplayName: "Sam Sample", startOffset: "00:00:07.5000000", endOffset: "00:01:09.2500000", text: "Sounds good." },
    { speakerDisplayName: "Sam Sample", startOffset: "00:01:10.0000000", endOffset: "00:01:11.0000000", text: "   " },
    { startOffset: "01:00:00.0000000", endOffset: "01:00:02.0000000", text: "Who is this?" },
    { speakerDisplayName: "Alex Example", startOffset: "01:00:03.0000000", endOffset: "01:00:04.0000000", text: "Back again." },
  ],
};
const LIST = {
  value: [
    { id: "t-old", createdDateTime: "2026-03-02T10:31:00Z", isVisible: true },
    { id: "t-new", createdDateTime: "2026-03-02T11:05:00Z", isVisible: true },
    { id: "t-hidden", createdDateTime: "2026-03-02T12:00:00Z", isVisible: false },
    { createdDateTime: "2026-03-02T13:00:00Z" },
  ],
};

const fakeResponse = (body: unknown, { status = 200, headers = {} as Record<string, string>, type = "basic" } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  type,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

// La page : un service de chat qui rend `messages`, une source MSAL, un fetch SharePoint.
const page = (messages: any[], { pages = null as any[][] | null } = {}) => {
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const tokenCalls: Array<{ resource: string; scope: string; force: boolean }> = [];
  const chatCalls: any[] = [];
  const sleeps: number[] = [];
  let respond: (url: string, init: any) => any = (url) =>
    url.includes("/shares/")
      ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } })
      : url.endsWith("/media/transcripts")
        ? fakeResponse(LIST)
        : fakeResponse(CONTENT);
  let tokens: (force: boolean) => any = (force) => ({ token: force ? TOKEN2 : TOKEN, refreshError: null });
  const ctx: any = {
    URL,
    TextEncoder,
    btoa,
    Date,
    setTimeout: (fn: Function, ms: number) => {
      sleeps.push(ms);
      fn();
      return 0;
    },
    chatsvc: {
      get: async (args: any) => {
        chatCalls.push(args);
        const n = chatCalls.length - 1;
        const list = pages ? pages[n] || [] : messages;
        const more = pages && n + 1 < pages.length;
        return {
          ok: true,
          status: 200,
          json: { messages: list, _metadata: more ? { backwardLink: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/x/messages?view=msnp24Equivalent&pageSize=200&startTime=1&syncState=page${n + 1}` } : {} },
        };
      },
    },
    msal: {
      token: async (resource: string, scope = ".default", { force = false } = {}) => {
        tokenCalls.push({ resource, scope, force });
        return tokens(force);
      },
    },
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      return respond(String(url), init);
    },
  };
  const sp = vm.runInNewContext(MODULE, ctx);
  return {
    sp, ctx, fetchCalls, tokenCalls, chatCalls, sleeps,
    setResponse: (fn: typeof respond) => (respond = fn),
    setTokens: (fn: typeof tokens) => (tokens = fn),
  };
};
const meeting = (more: any[] = []) => [text(T0 - 5000), started(T0), text(T0 + 1000), ended(T0 + H), recording(T0 + H + 60000), ...more];
const END = String(T0 + H);
const SECRETS = [TOKEN, TOKEN2, DRIVE, ITEM, "sharepoint.com", "t-new", "Bearer", "Recordings"];
const noLeak = (value: unknown) => {
  const s = JSON.stringify(value);
  for (const secret of SECRETS) assert.ok(!s.includes(secret), `fuite : ${secret} dans ${s.slice(0, 300)}`);
};

test("sptranscript : la transcription de l'occurrence, par trois lectures signées sans cookies", async () => {
  const p = page(meeting());
  const r = plain(await p.sp.run({ thread: THREAD, mid: END }));
  assert.deepEqual(r, {
    ok: true,
    recordings: 1,
    entries: [
      { speaker: "Alex Example", time: "00:00:01", text: "Welcome everyone. Let us start." },
      { speaker: "Sam Sample", time: "00:00:07", text: "Sounds good." },
      { speaker: "Intervenant inconnu", time: "01:00:00", text: "Who is this?" },
      { speaker: "Alex Example", time: "01:00:03", text: "Back again." },
    ],
  });
  // Service de chat : la conversation demandée, par le chemin permis.
  assert.equal(p.chatCalls[0].path, `/v1/users/ME/conversations/${encodeURIComponent(THREAD)}/messages`);
  // Jeton : l'origine du site, « .default », sans renouvellement forcé.
  assert.deepEqual(plain(p.tokenCalls), [0, 1, 2].map(() => ({ resource: SITE, scope: ".default", force: false })));
  const share = "u!" + Buffer.from(REC).toString("base64url");
  const base = `${SITE}/_api/v2.1/drives/${encodeURIComponent(DRIVE)}/items/${ITEM}/media/transcripts`;
  assert.deepEqual(p.fetchCalls.map((c) => c.url), [
    `${SITE}/_api/v2.1/shares/${share}/driveItem?$select=id,parentReference`,
    base,
    `${base}/t-new/streamContent?format=json`,
  ]);
  for (const c of p.fetchCalls) {
    assert.equal(c.init.method, "GET");
    assert.equal(c.init.credentials, "omit");
    assert.equal(c.init.redirect, "manual");
    assert.equal(c.init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(new URL(c.url).origin, SITE);
  }
  noLeak(r);
});

test("recordingOf : statut, lien <a> ou <item>, identifiant d'appel ; un site SharePoint seulement", () => {
  const { pure } = page([]).sp;
  const ok = pure.recordingOf(recording(1, { url: `${SITE}/a.mp4?x=1&y=2`, callId: "call-1" }).content);
  assert.deepEqual(plain(ok), { status: "success", url: `${SITE}/a.mp4?x=1&y=2`, via: "href", callId: "call-1", site: SITE });
  assert.equal(pure.recordingOf(recording(1, { status: "ChunkFinished" }).content).status, "chunkfinished");
  const item = pure.recordingOf(recording(1, { item: true }).content);
  assert.equal(item.via, "item");
  assert.equal(item.url, REC);
  assert.equal(pure.recordingOf("<p>bonjour</p>"), null);
  assert.equal(pure.recordingOf(""), null);
});

test("siteOf : https et *.sharepoint.com uniquement", () => {
  const { pure } = page([]).sp;
  assert.equal(pure.siteOf(REC), SITE);
  assert.equal(pure.siteOf("https://contoso.sharepoint.com/:v:/r/x"), "https://contoso.sharepoint.com");
  for (const bad of [
    "http://contoso.sharepoint.com/x.mp4",
    "https://evil.example/x.mp4",
    "https://sharepoint.com/x.mp4",
    "https://contoso.sharepoint.com.evil.example/x.mp4",
    "https://evilsharepoint.com/x.mp4",
    "https://a.b.sharepoint.com/x.mp4",
    "https://contoso.sharepoint.com:8443/x.mp4",
    "https://user:pw@contoso.sharepoint.com/x.mp4",
    "https://contoso.sharepoint.com@evil.example/x.mp4",
    "https://contoso.sharepoint.com\\@evil.example/x.mp4",
    "https://onedrive.live.com/x.mp4",
    "https://contoso.sharepoint.us/x.mp4",
    "javascript:alert(1)",
    "//contoso.sharepoint.com/x",
    "",
    `https://contoso.sharepoint.com/${"a".repeat(2100)}`,
  ])
    assert.equal(pure.siteOf(bad), "", bad);
});

test("shareId : « u! » + base64url sans remplissage, UTF-8", () => {
  const { pure } = page([]).sp;
  assert.equal(pure.shareId("https://a.example/x?y=>>"), "u!aHR0cHM6Ly9hLmV4YW1wbGUveD95PT4-");
  assert.ok(!pure.shareId("https://a.example/ab").includes("="));
  assert.equal(pure.shareId("https://a.example/réunion"), "u!" + Buffer.from("https://a.example/réunion", "utf8").toString("base64url"));
});

test("recordingsFor : l'enregistrement terminé de CETTE occurrence, jamais celui d'une autre", () => {
  const { pure } = page([]).sp;
  const other = `${SITE}/other.mp4`;
  const D = 24 * H;
  const msgs = [
    started(T0 - D), ended(T0 - D + H), recording(T0 - D + H + 1000, { url: other }),
    started(T0), recording(T0 + 1000, { status: "Started" }), recording(T0 + 2000, { status: "ChunkFinished", url: `${SITE}/chunk` }),
    ended(T0 + H), recording(T0 + H + 1000),
    started(T0 + D), ended(T0 + D + H),
  ];
  assert.deepEqual(plain(pure.recordingsFor(msgs, String(T0 + H)).urls), [REC]);
  assert.deepEqual(plain(pure.recordingsFor(msgs, String(T0 - D + H)).urls), [other]);
  // Occurrence sans enregistrement : rien, même si les voisines en ont.
  const none = pure.recordingsFor(msgs, String(T0 + D + H));
  assert.equal(none.found, true);
  assert.deepEqual(plain(none.urls), []);
  // Fin d'appel inconnue (ou message qui n'est pas une fin d'appel) : on ne devine pas.
  assert.equal(pure.recordingsFor(msgs, "1795000000001").found, false);
  assert.equal(pure.recordingsFor(msgs, String(T0)).found, false);
  // Un enregistrement arrivé plus de 3 h après la fin, ou après le début de l'appel suivant : écarté.
  const late = [started(T0), ended(T0 + H), recording(T0 + 5 * H)];
  assert.deepEqual(plain(pure.recordingsFor(late, String(T0 + H)).urls), []);
  const nextCall = [started(T0), ended(T0 + H), started(T0 + H + 60000), recording(T0 + H + 120000), ended(T0 + 2 * H)];
  assert.deepEqual(plain(pure.recordingsFor(nextCall, String(T0 + H)).urls), []);
  assert.deepEqual(plain(pure.recordingsFor(nextCall, String(T0 + 2 * H)).urls), [REC]);
  // Sans message de début : seulement ce qui suit la fin (un enregistrement plus ancien peut
  // être celui de l'occurrence d'avant).
  const noStart = [ended(T0 - H), recording(T0 - H + 1000, { url: other }), ended(T0 + H), recording(T0 + H + 1000)];
  assert.deepEqual(plain(pure.recordingsFor(noStart, String(T0 + H)).urls), [REC]);
  assert.deepEqual(plain(pure.recordingsFor(noStart.slice(0, 3), String(T0 + H)).urls), []);
});

test("recordingsFor : l'identifiant d'appel prime sur la fenêtre ; même lien compté une fois ; lien hors SharePoint refusé", () => {
  const { pure } = page([]).sp;
  const mine = `${SITE}/mine.mp4`;
  const msgs = [
    started(T0, "call-A"), ended(T0 + H, "call-A"),
    recording(T0 + H + 1000, { callId: "call-B", url: `${SITE}/b.mp4` }), // dans la fenêtre, mais d'un autre appel
    recording(T0 + 6 * H, { callId: "call-A", url: mine }), // tardif, mais du bon appel
    recording(T0 + 6 * H + 1, { callId: "call-A", url: mine }),
  ];
  const byCall = pure.recordingsFor(msgs, String(T0 + H));
  assert.deepEqual(plain(byCall.urls), [mine]);
  assert.equal(byCall.byCall, true);
  // Aucun enregistrement du même appel : la fenêtre, sans ceux d'un AUTRE appel connu.
  const window = pure.recordingsFor([started(T0, "call-A"), ended(T0 + H, "call-A"), recording(T0 + H + 1000, { callId: "call-B" }), recording(T0 + H + 2000, { url: mine })], String(T0 + H));
  assert.deepEqual(plain(window.urls), [mine]);
  const evil = pure.recordingsFor([started(T0), ended(T0 + H), recording(T0 + H + 1000, { url: "https://evil.example/x.mp4" })], String(T0 + H));
  assert.deepEqual(plain({ urls: evil.urls, refused: evil.refused }), { urls: [], refused: 1 });
});

test("newestVisible, turnsOf, seconds : la plus récente visible ; prises de parole regroupées et bornées", () => {
  const { pure } = page([]).sp;
  assert.equal(pure.newestVisible(LIST).id, "t-new");
  assert.equal(pure.newestVisible({ value: [] }), null);
  assert.equal(pure.newestVisible({}), null);
  assert.equal(pure.newestVisible({ value: [{ id: "a" }, { id: 7 }, null] }).id, "a"); // isVisible absent : visible
  assert.equal(pure.seconds("01:00:03.5000000"), 3603.5);
  assert.equal(pure.seconds("2:03"), 123);
  assert.equal(pure.seconds("PT1H2M3.5S"), 3723.5);
  for (const bad of ["", "abc", 12, null, "1:2:3:4", "PT"]) assert.equal(pure.seconds(bad), null, String(bad));
  const t = pure.turnsOf(CONTENT);
  assert.equal(t.turns.length, 4);
  assert.equal(t.seen, 5);
  assert.equal(t.timed, 5);
  assert.deepEqual(plain(pure.turnsOf({}).turns), []);
  // Une longue prise de parole n'est pas fusionnée au-delà de 500 caractères (rien n'est tronqué).
  const long = { entries: Array.from({ length: 10 }, (_, i) => ({ speakerDisplayName: "Ana", startOffset: `00:00:${String(i).padStart(2, "0")}`, text: "x".repeat(200) })) };
  const turns = pure.turnsOf(long).turns;
  assert.equal(turns.length, 5);
  assert.ok(turns.every((x: any) => x.text.length <= 500));
  assert.equal(turns[1].time, "00:00:02");
  // Entrées de forme inattendue ignorées, texte ramené sur une ligne.
  const odd = pure.turnsOf({ entries: [null, 3, { text: 5 }, { speakerDisplayName: 9, startOffset: 4, text: "a\n b" }] });
  assert.deepEqual(plain(odd.turns), [{ speaker: "Intervenant inconnu", time: "", text: "a b" }]);
});

test("sptranscript : codes de raison quand il n'y a rien, sans appel à SharePoint", async () => {
  const none = page([started(T0), ended(T0 + H), recording(T0 + 1000, { status: "ChunkFinished" })]);
  assert.equal((await none.sp.run({ thread: THREAD, mid: END })).reason, "no_recording");
  const evil = page([started(T0), ended(T0 + H), recording(T0 + H + 1000, { url: "https://evil.example/x.mp4" })]);
  const refused = await evil.sp.run({ thread: THREAD, mid: END });
  assert.equal(refused.reason, "no_recording");
  assert.match(refused.error, /hors SharePoint/);
  const unknown = page(meeting());
  assert.equal((await unknown.sp.run({ thread: THREAD, mid: String(T0 + 7) })).reason, "not_found");
  for (const p of [none, evil, unknown]) {
    assert.equal(p.fetchCalls.length, 0);
    assert.equal(p.tokenCalls.length, 0);
  }
  // Conversation ou fin d'appel de forme inattendue : même le service de chat n'est pas appelé.
  const bad = page(meeting());
  for (const args of [{ thread: "19:x@evil", mid: END }, { thread: THREAD, mid: "abc" }, { thread: "48:notes", mid: END }, {}, { thread: `${THREAD}/../x`, mid: END }])
    assert.equal((await bad.sp.run(args)).reason, "not_found");
  assert.equal(bad.chatCalls.length, 0);
  // Fil d'une réunion de canal : accepté.
  const chan = page(meeting());
  assert.equal((await chan.sp.run({ thread: "19:canal@thread.tacv2;messageid=1795000000000", mid: END })).ok, true);
});

test("sptranscript : service de chat refusé", async () => {
  const p = page([]);
  p.ctx.chatsvc.get = async () => ({ ok: false, status: 403, error: "service de chat refusé (HTTP 403)" });
  assert.equal((await p.sp.run({ thread: THREAD, mid: END })).reason, "denied");
  p.ctx.chatsvc.get = async () => ({ ok: false, status: 0, stage: "bearer", error: "aucun jeton Teams observé" });
  assert.equal((await p.sp.run({ thread: THREAD, mid: END })).reason, "error");
  assert.equal(p.fetchCalls.length, 0);
});

test("sptranscript : remonte les pages du fil jusqu'à l'occurrence, puis s'arrête", async () => {
  const p = page([], { pages: [[text(T0 + 50 * H)], [ended(T0 + H), recording(T0 + H + 1000), text(T0 + 2 * H)], [started(T0), text(T0 - 20 * H)], [text(T0 - 40 * H)]] });
  const r = await p.sp.run({ thread: THREAD, mid: END });
  assert.equal(r.ok, true);
  assert.equal(p.chatCalls.length, 3); // la 3e page dépasse de 12 h la fin d'appel : pas de 4e
  assert.equal(p.chatCalls[1].query.syncState, "page1");
});

test("sptranscript : 401 → un seul renouvellement forcé, puis on renonce", async () => {
  const p = page(meeting());
  p.setResponse((url, init) => {
    if (init.headers.Authorization === `Bearer ${TOKEN}`) return fakeResponse("", { status: 401 });
    return url.includes("/shares/") ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } }) : url.endsWith("/media/transcripts") ? fakeResponse(LIST) : fakeResponse(CONTENT);
  });
  // Comme `msal` : après un renouvellement forcé, le nouveau jeton est celui qui est rendu ensuite.
  let current = TOKEN;
  p.setTokens((force) => {
    if (force) current = TOKEN2;
    return { token: current, refreshError: null };
  });
  const ok = await p.sp.run({ thread: THREAD, mid: END });
  assert.equal(ok.ok, true);
  assert.deepEqual(p.tokenCalls.map((c) => c.force), [false, true, false, false]);
  assert.equal(p.fetchCalls.length, 4);

  const still = page(meeting());
  still.setResponse(() => fakeResponse("", { status: 401 }));
  const r = await still.sp.run({ thread: THREAD, mid: END });
  assert.deepEqual(plain({ ok: r.ok, reason: r.reason, status: r.status }), { ok: false, reason: "token", status: 401 });
  assert.deepEqual(still.tokenCalls.map((c) => c.force), [false, true]);
  assert.equal(still.fetchCalls.length, 2);
  noLeak(r);

  // Renouvellement forcé impossible : « token », sans troisième appel.
  const dry = page(meeting());
  dry.setResponse(() => fakeResponse("", { status: 401 }));
  dry.setTokens((force) => (force ? { token: null, refreshError: "invalid_grant : session expirée" } : { token: TOKEN, refreshError: null }));
  const d = await dry.sp.run({ thread: THREAD, mid: END });
  assert.equal(d.reason, "token");
  assert.match(d.error, /invalid_grant/);
  assert.equal(dry.fetchCalls.length, 1);
});

test("sptranscript : sans jeton pour le site, aucun appel à SharePoint", async () => {
  const p = page(meeting());
  p.setTokens(() => ({ token: null, refreshError: "aucun jeton de renouvellement dans le cache MSAL de la page" }));
  const r = await p.sp.run({ thread: THREAD, mid: END });
  assert.equal(r.reason, "token");
  assert.equal(p.fetchCalls.length, 0);
});

test("sptranscript : 403, 404 et formes inattendues → codes de raison", async () => {
  const at = (step: number, answer: any) => {
    const p = page(meeting());
    p.setResponse((url) => {
      const i = url.includes("/shares/") ? 0 : url.endsWith("/media/transcripts") ? 1 : 2;
      if (i === step) return answer;
      return i === 0 ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } }) : i === 1 ? fakeResponse(LIST) : fakeResponse(CONTENT);
    });
    return p;
  };
  const reason = async (step: number, answer: any) => {
    const r = await at(step, answer).sp.run({ thread: THREAD, mid: END });
    noLeak(r);
    return r.reason;
  };
  for (const step of [0, 1, 2]) assert.equal(await reason(step, fakeResponse("{}", { status: 403 })), "denied");
  assert.equal(await reason(0, fakeResponse("{}", { status: 404 })), "no_recording"); // enregistrement supprimé ou expiré
  assert.equal(await reason(1, fakeResponse("{}", { status: 404 })), "no_transcript");
  assert.equal(await reason(2, fakeResponse("{}", { status: 404 })), "no_transcript");
  assert.equal(await reason(1, fakeResponse({ value: [{ id: "h", isVisible: false }] })), "no_transcript");
  assert.equal(await reason(0, fakeResponse({ id: ITEM })), "shape");
  assert.equal(await reason(0, fakeResponse({ id: "a/../b", parentReference: { driveId: DRIVE } })), "shape");
  assert.equal(await reason(1, fakeResponse({ items: [] })), "shape");
  assert.equal(await reason(2, fakeResponse({ lines: [] })), "shape");
  assert.equal(await reason(2, fakeResponse("WEBVTT\n\n00:00.000 --> 00:01.000\nx")), "shape");
  assert.equal(await reason(2, fakeResponse({ entries: [] })), "empty");
  assert.equal(await reason(2, fakeResponse({ entries: [{ text: "a", startOffset: 12 }, { text: "b", speakerDisplayName: "X" }, { text: "c", speakerDisplayName: "Y", startOffset: "00:00:01" }] })), "shape");
  assert.equal(await reason(0, fakeResponse("", { status: 0, type: "opaqueredirect" })), "shape"); // redirection : jamais suivie
  assert.equal(await reason(1, fakeResponse("{}", { status: 500 })), "error");
  assert.equal(await reason(2, fakeResponse("x".repeat(10), { headers: { "content-length": "30000000" } })), "shape");
  const net = page(meeting());
  net.setResponse(() => {
    throw new TypeError(`Failed to fetch ${REC}`);
  });
  const r = await net.sp.run({ thread: THREAD, mid: END });
  assert.equal(r.reason, "error");
  noLeak(r);
});

test("sptranscript : 429 / 503 et Retry-After", async () => {
  // Attente courte : un seul nouvel essai, après le délai demandé.
  const short = page(meeting());
  let n = 0;
  short.setResponse((url) => {
    if (n++ === 0) return fakeResponse("", { status: 429, headers: { "retry-after": "2" } });
    return url.includes("/shares/") ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } }) : url.endsWith("/media/transcripts") ? fakeResponse(LIST) : fakeResponse(CONTENT);
  });
  assert.equal((await short.sp.run({ thread: THREAD, mid: END })).ok, true);
  assert.deepEqual(short.sleeps, [2000]);
  assert.ok(short.tokenCalls.every((c) => !c.force));
  // Attente longue : on rend la main, et plus aucun appel vers le site avant l'échéance.
  const long = page(meeting());
  long.setResponse(() => fakeResponse("", { status: 503, headers: { "retry-after": "120" } }));
  const r = await long.sp.run({ thread: THREAD, mid: END });
  assert.deepEqual(plain({ reason: r.reason, status: r.status, retry_in_s: r.retry_in_s }), { reason: "throttled", status: 503, retry_in_s: 120 });
  assert.equal(long.fetchCalls.length, 1);
  assert.deepEqual(long.sleeps, []);
  const again = await long.sp.run({ thread: THREAD, mid: END });
  assert.equal(again.reason, "throttled");
  assert.equal(long.fetchCalls.length, 1);
  // Deux refus de suite malgré une attente courte : on renonce.
  const twice = page(meeting());
  twice.setResponse(() => fakeResponse("", { status: 429, headers: { "retry-after": "1" } }));
  assert.equal((await twice.sp.run({ thread: THREAD, mid: END })).reason, "throttled");
  assert.equal(twice.fetchCalls.length, 2);
});

test("sptranscript : plusieurs enregistrements pour l'occurrence → le plus récent qui a une transcription, et leur nombre", async () => {
  const first = `${SITE}/first.mp4`;
  const p = page(meeting([recording(T0 + H + 120000, { url: first })]));
  const share = (u: string) => "u!" + Buffer.from(u).toString("base64url");
  p.setResponse((url) => {
    if (url.includes(share(first))) return fakeResponse({ id: "NEWER", parentReference: { driveId: DRIVE } });
    if (url.includes("/shares/")) return fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } });
    if (url.includes("/items/NEWER/")) return fakeResponse({ value: [] });
    return url.endsWith("/media/transcripts") ? fakeResponse(LIST) : fakeResponse(CONTENT);
  });
  const r = await p.sp.run({ thread: THREAD, mid: END });
  assert.equal(r.ok, true);
  assert.equal(r.recordings, 2);
  assert.equal(p.fetchCalls.length, 5);
  noLeak(r);
});

test("sptranscriptshape : la structure des messages et des trois réponses, jamais une valeur", async () => {
  const p = page(meeting().map((m) => (m.messagetype === "RichText/Media_CallRecording" ? recording(Number(m.id), { callId: "call-secret-1" }) : m)));
  p.setResponse((url) =>
    url.includes("/shares/")
      ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE, path: "/drive/root:/Recordings" }, video: { duration: 53120, width: 1920 }, file: { mimeType: "video/mp4" } })
      : url.endsWith("/media/transcripts")
        ? fakeResponse(LIST)
        : fakeResponse(CONTENT),
  );
  const r = plain(await p.sp.shape({ thread: THREAD, mid: END }));
  assert.equal(r.ok, true);
  assert.equal(r.turns, 4);
  assert.deepEqual(r.chat.occurrence, { end: true, start: true, call_id: false, by_call: false, recordings: 1, refused: 0 });
  assert.deepEqual(r.chat.recordings[0].tags, ["URIObject", "RecordingStatus", "a", "OriginalName", "Identifiers", "Id"]);
  assert.deepEqual(r.chat.recordings[0].attrs.Id, ["type", "value"]);
  assert.deepEqual(
    { status: r.chat.recordings[0].status, link: r.chat.recordings[0].link, sharepoint: r.chat.recordings[0].sharepoint, call_id: r.chat.recordings[0].call_id },
    { status: "success", link: "href", sharepoint: true, call_id: true },
  );
  assert.deepEqual(r.item, {
    status: 200,
    shape: { id: `str(${ITEM.length})`, parentReference: { driveId: `str(${DRIVE.length})`, path: "str(23)" }, video: { duration: "number", width: "number" }, file: { mimeType: "str(9)" } },
  });
  assert.deepEqual(r.list, {
    status: 200, total: 4, visible: 3,
    shape: { value: { array: 4, item: { id: "str(5)", createdDateTime: "str:9999-99-99T99:99:99Z", isVisible: "boolean" }, optional: ["id", "isVisible"] } },
  });
  assert.deepEqual(r.content, {
    status: 200, entries: 6, turns: 4, timed: 5,
    shape: { entries: { array: 6, item: { speakerDisplayName: "str(12)", startOffset: "str:99:99:99.9999999", endOffset: "str:99:99:99.9999999", text: "str(17)" }, optional: ["speakerDisplayName"] } },
  });
  // La sonde demande en plus la forme vidéo du fichier ; même site, même signature.
  assert.match(p.fetchCalls[0].url, /\$select=id,parentReference,video,file,media$/);
  noLeak(r);
  for (const secret of ["Alex", "Sam", "Welcome", "call-secret-1", "Weekly", "video/mp4", "2026-03"]) assert.ok(!JSON.stringify(r).includes(secret), `fuite : ${secret}`);
});

test("sptranscriptshape : dit où la lecture s'arrête", async () => {
  const none = page([started(T0), ended(T0 + H)]);
  const a = plain(await none.sp.shape({ thread: THREAD, mid: END }));
  assert.equal(a.reason, "no_recording");
  assert.deepEqual(a.chat.recordings, []);
  assert.equal(a.item, undefined);
  const denied = page(meeting());
  denied.setResponse((url) => (url.includes("/shares/") ? fakeResponse({ id: ITEM, parentReference: { driveId: DRIVE } }) : fakeResponse("{}", { status: 403 })));
  const b = plain(await denied.sp.shape({ thread: THREAD, mid: END }));
  assert.equal(b.reason, "denied");
  assert.equal(b.list.status, 403);
  assert.equal(b.list.reason, "denied");
  assert.equal(b.content, undefined);
  noLeak(b);
});

test("pont : les deux ops sont des lectures API pures, permises pendant un appel", () => {
  assert.match(BRIDGE, /sptranscript: \(args\) => spTranscript\.run\(args \|\| \{\}\)/);
  assert.match(BRIDGE, /sptranscriptshape: \(args\) => spTranscript\.shape\(args \|\| \{\}\)/);
  assert.match(BRIDGE, /op === ops\.sptranscript \|\| op === ops\.sptranscriptshape;/);
  const blocks = /const CALL_BLOCKS = new Set\(\[([^\]]*)\]\)/.exec(BRIDGE);
  assert.ok(blocks && blocks[1].includes('"transcript"') && !blocks[1].includes("sptranscript"));
  // Le module ne touche ni au DOM ni aux cookies de la page.
  assert.ok(!/document\.|credentials: "include"|localStorage|late\(\)/.test(MODULE));
});
