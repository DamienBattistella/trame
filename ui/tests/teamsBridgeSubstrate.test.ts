// La recherche dans tout l'historique par Substrate (teams-bridge.js, entre ses deux repères) :
// le module `substrate` joué seul avec une source de jetons factice, puis le pont entier pour le
// câblage de l'op. Les réponses sont fabriquées sur le modèle des relevés du projet rusty-teams
// (MIT) : rien ici n'a été vérifié sur un vrai Teams.
// Règle vérifiée partout : ni jeton, ni identifiant de compte ou de locataire dans ce qui sort.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* substrate:début */");
  const to = BRIDGE.indexOf("/* substrate:fin */");
  assert.ok(from > 0 && to > from, "repères du module substrate absents du pont");
  return BRIDGE.slice(from, to) + "\nsubstrate;";
})();

const RESOURCE = "https://substrate.office.com";
const SCOPE = "SubstrateSearch-Internal.ReadWrite";
const UID = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const CLIENT = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHANNEL = "19:channel01@thread.tacv2";
const GROUP = "19:group01@thread.v2";
const DM = `19:${UID}_${OTHER}@unq.gbl.spaces`;

const b64u = (data: string) => Buffer.from(data).toString("base64url");
const jwt = (tag: string, claims: Record<string, unknown> = {}) =>
  `${b64u('{"alg":"none"}')}.${b64u(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, aud: RESOURCE, oid: UID, tid: TENANT, name: "Zoé Élan", ...claims }))}.SIG-${tag}`;

const fakeResponse = (body: string, { status = 200, headers = {} as Record<string, string> } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? (k.toLowerCase() === "content-type" ? "application/json" : null) },
  text: async () => body,
});

// Un résultat « Message » comme Substrate le rend (modèle : fixtures/substrate_search/query.json).
const result = (over: Record<string, any> = {}, source: Record<string, any> = {}) => ({
  ReferenceId: "q.3",
  HitHighlightedSummary: "Ask <c0>Erika</c0> about the release",
  ContentSource: "Teams",
  Type: "Message",
  Source: {
    ClientThreadId: CHANNEL,
    ClientConversationId: `${CHANNEL};messageid=1760500000000`,
    InternetMessageId: "1760600000000",
    DateTimeSent: "2026-10-16T05:00:00Z",
    Preview: "Ask Erika about the release",
    HasAttachments: true,
    MentionsPreview: { IsMentioned: true },
    Sender: { EmailAddress: { Name: "Max Muster", Address: "max.muster@contoso.example" } },
    Extensions: {
      SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId: "8:orgid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      SkypeSpaces_ConversationPost_Extension_ParentMessageId: "1760500000000",
      SkypeSpaces_ConversationPost_Extension_ThreadType: "topic",
    },
    ...source,
  },
  ...over,
});
const answer = (results: any[], { total = results.length, more = false } = {}) =>
  JSON.stringify({
    ApiVersion: "v2",
    SearchTerms: ["erika"],
    EntitySets: [{ EntityType: "Message", ResultSets: [{ Total: total, MoreResultsAvailable: more, Results: results }] }],
    Instrumentation: { TraceId: "trace-opaque" },
  });

// Le module seul, dans un contexte « page » : source de jetons, horloge et fetch pilotables.
const page = ({ token = jwt("ONE") as string | null } = {}) => {
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const tokenCalls: any[] = [];
  const sleeps: number[] = [];
  let respond: (url: string, init: any, n: number) => any = (url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse(answer([result()])));
  let offset = 0;
  let current = token;
  const RealDate = Date;
  // Horloge figée : le temps n'avance que par `sleep` et `advance`. Ajouté à l'heure réelle,
  // le temps de calcul d'une machine chargée raccourcissait les pauses mesurées (< 300 ms).
  const start = RealDate.now();
  const ctx: any = {
    crypto,
    atob,
    AbortController,
    setTimeout,
    clearTimeout,
    Date: class extends RealDate {
      static now() {
        return start + offset;
      }
    },
    msal: {
      token: async (resource: string, scope: string, opts: any) => {
        tokenCalls.push({ resource, scope, force: Boolean(opts && opts.force) });
        if (opts && opts.force && current) current = jwt("RENEWED");
        return current ? { token: current, refreshError: null } : { token: "", refreshError: "interaction_required" };
      },
    },
    // Le pont attend entre deux appels : ici le temps passe d'un coup.
    sleep: async (ms: number) => {
      sleeps.push(ms);
      offset += ms;
    },
    chatMessage: { shown: (ts: number) => `le ${new RealDate(ts).toISOString().slice(0, 16)}` },
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      return respond(String(url), init, fetchCalls.length);
    },
  };
  const substrate = vm.runInNewContext(MODULE, ctx);
  const queries = () => fetchCalls.filter((c) => c.url.endsWith("/searchservice/api/v2/query"));
  return {
    substrate, fetchCalls, tokenCalls, sleeps, queries,
    bodies: () => queries().map((c) => JSON.parse(c.init.body)),
    setResponse: (fn: typeof respond) => (respond = fn),
    advance: (ms: number) => (offset += ms),
  };
};
const plainJson = (v: unknown) => JSON.parse(JSON.stringify(v));
const leaks = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const s of ["SIG-", "eyJ", UID, TENANT, "Bearer"]) assert.ok(!text.includes(s), `fuite : ${s}`);
};

test("substratesearch : ouverture puis requête, aux deux adresses exactes, sans cookies, avec les en-têtes de Teams", async () => {
  const p = page();
  const r = await p.substrate.search({ query: "  erika   release ", limit: 10 });
  assert.equal(r.ok, true);
  assert.equal(p.fetchCalls.length, 2);
  const [init, query] = p.fetchCalls;
  const cvid = new URL(init.url).searchParams.get("cvid")!;
  assert.match(cvid, GUID);
  assert.equal(init.url, `https://substrate.office.com/search/api/v2/init?cvid=${cvid}&scenario=powerbar`);
  assert.equal(init.init.method, "GET");
  assert.equal(init.init.body, undefined);
  assert.equal(query.url, "https://substrate.office.com/searchservice/api/v2/query");
  assert.equal(query.init.method, "POST");
  for (const c of p.fetchCalls) assert.equal(c.init.credentials, "omit");
  const h = query.init.headers;
  assert.match(h["client-request-id"], GUID);
  assert.deepEqual(plainJson(h), {
    Authorization: `Bearer ${jwt("ONE")}`,
    Accept: "application/json",
    "x-client-version": "1",
    "X-ClientType": "MicrosoftTeams",
    "X-ClientScenario": "TeamsSearch",
    "client-request-id": h["client-request-id"],
    "client-session-id": cvid,
    "x-anchormailbox": `Oid:${UID}@${TENANT}`,
    "x-routingparameter-sessionkey": `OID:${UID}@${TENANT}`,
    "Content-Type": "application/json",
  });
  assert.equal(init.init.headers["x-client-version"], "T2.1");
  assert.equal(init.init.headers["Content-Type"], undefined);
  // Le jeton vient de la source MSAL, pour la ressource et le droit de la recherche.
  assert.deepEqual(p.tokenCalls, [{ resource: RESOURCE, scope: SCOPE, force: false }]);
  const body = p.bodies()[0];
  assert.match(body.logicalId, GUID);
  assert.deepEqual(body, {
    EntityRequests: [
      {
        entityType: "Message",
        contentSources: ["Teams"],
        propertySet: "Optimized",
        fields: [
          "Extension_SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_FileData_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_ThreadType_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_SkypeGroupId_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_SenderTenantId_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_ParentMessageId_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_ImageSrc_String",
          "Extension_SkypeSpaces_ConversationPost_Extension_AmsReferences_StringArray",
        ],
        query: { queryString: "NOT (isClientSoftDeleted:TRUE) AND erika release", displayQueryString: "erika release" },
        from: 0,
        size: 25,
        topResultsCount: 5,
      },
    ],
    QueryAlterationOptions: { EnableAlteration: true, EnableSuggestion: true, SupportedRecourseDisplayTypes: ["Suggestion"] },
    scenario: {
      Name: "powerbar",
      Dimensions: [
        { DimensionName: "QueryType", DimensionValue: "Messages" },
        { DimensionName: "FormFactor", DimensionValue: "general.web.reactSearch" },
      ],
    },
    cvid,
    logicalId: body.logicalId,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  leaks(r);
  // Même session de recherche juste après : pas de seconde ouverture, même cvid.
  await p.substrate.search({ query: "erika" });
  assert.equal(p.fetchCalls.length, 3);
  assert.equal(p.bodies()[1].cvid, cvid);
  // Dix minutes plus tard : nouvelle session.
  p.advance(11 * 60 * 1000);
  await p.substrate.search({ query: "erika" });
  assert.equal(p.fetchCalls.length, 5);
  assert.notEqual(p.bodies()[2].cvid, cvid);
});

test("substratesearch : un résultat porte la conversation, le message, la publication d'origine, l'auteur, l'heure et l'extrait", async () => {
  const p = page();
  p.setResponse((url) =>
    url.includes("/init")
      ? fakeResponse("{}")
      : fakeResponse(
          answer(
            [
              result(),
              // Mon propre message dans un tête-à-tête, auteur donné par From.MRI, sans extrait : l'aperçu.
              result(
                { HitHighlightedSummary: null },
                { ClientThreadId: DM, ClientConversationId: DM, InternetMessageId: 1760700000000, Preview: "  Je relis\n la release  ", From: { MRI: `8:orgid:${UID.toUpperCase()}`, EmailAddress: { Name: "Zoé  Élan" } }, Extensions: null, DateTimeSent: "pas une date" },
              ),
              // Écartés : conversation d'une autre forme, résultat sans source, texte vide.
              result({}, { ClientThreadId: "https://evil.example/19:x@thread.v2" }),
              { ReferenceId: "q.9" },
              result({ HitHighlightedSummary: "" }, { Preview: "" }),
              // Doublon (même conversation, même message).
              result(),
            ],
            { total: 22770, more: false },
          ),
        ),
  );
  const r = await p.substrate.search({ query: "erika" });
  assert.deepEqual(plainJson(r), {
    ok: true,
    total: 22770,
    more: false,
    pages: 1,
    results: [
      { conversation: "", thread: CHANNEL, message: "1760600000000", root: "1760500000000", type: "topic", self: false, sender: "Max Muster", mine: false, at: "le 2026-10-16T05:00", text: "Ask Erika about the release", marks: [[4, 9]] },
      { conversation: "", thread: DM, message: "1760700000000", root: "", type: "", self: false, sender: "Zoé Élan", mine: true, at: "", text: "Je relis la release", marks: [] },
    ],
  });
  // L'adresse mail de l'auteur, la référence et la trace de Substrate ne sont pas reprises.
  assert.ok(!/contoso|q\.3|trace-opaque/.test(JSON.stringify(r)));
  // (L'id d'un tête-à-tête contient celui de l'utilisateur : c'est une donnée métier, déjà rendue par `chatsearch`.)
  for (const s of ["SIG-", "eyJ", TENANT, "Bearer"]) assert.ok(!JSON.stringify(r).includes(s), `fuite : ${s}`);
  assert.deepEqual(plainJson(p.substrate.state().last), { ok: true, stage: "ok", status: 200, pages: 1, results: 2, at: p.substrate.state().last.at });
});

test("extrait de Substrate : balises retirées, coupes en « … », positions en caractères, rien d'autre interprété", () => {
  const { substrate } = page();
  const at = (r: any) => plainJson(r.marks).map(([a, b]: number[]) => Array.from(r.text as string).slice(a, b).join(""));
  let r = substrate.plain("Grüße an <c0>Christian</c0> und <c0>Anna</c0>");
  assert.equal(r.text, "Grüße an Christian und Anna");
  assert.deepEqual(at(r), ["Christian", "Anna"]);
  // Coupe, balise jamais refermée, espaces et sauts de ligne réduits.
  r = substrate.plain("<ddd/>end of <c0>text");
  assert.deepEqual(plainJson(r), { text: "…end of text", marks: [] });
  r = substrate.plain("  the <c0>build</c0>\n\tis   green  ");
  assert.deepEqual(plainJson(r), { text: "the build is green", marks: [[4, 9]] });
  // Un émoji compte pour un caractère (les positions servent côté moteur, en points de code).
  r = substrate.plain("😀😀 <c0> ok </c0> fin");
  assert.equal(r.text, "😀😀 ok fin");
  assert.deepEqual(plainJson(r.marks), [[3, 5]]);
  assert.deepEqual(at(r), ["ok"]);
  // Toute autre balise reste du texte, tel quel : rien n'est interprété comme du HTML.
  r = substrate.plain('<img src=x onerror=alert(1)> <C0>a</C0> <c0></c0> &lt;b&gt; </c0><script>x</script>');
  assert.equal(r.text, '<img src=x onerror=alert(1)> <C0>a</C0> &lt;b&gt; <script>x</script>');
  assert.deepEqual(plainJson(r.marks), []);
  // Borné : 4000 caractères, au plus 20 positions, jamais au-delà du texte.
  r = substrate.plain("<c0>x</c0> ".repeat(3000));
  assert.equal(Array.from(r.text as string).length <= 4000, true);
  assert.equal(r.marks.length, 20);
  r = substrate.plain("a".repeat(3990) + "<c0>" + "b".repeat(50) + "</c0>");
  assert.deepEqual(plainJson(r.marks), [[3990, 4000]]);
  assert.deepEqual(plainJson(substrate.plain(null)), { text: "", marks: [] });
});

test("substratesearch : restreinte à une conversation ou à un auteur, ids vérifiés avant tout appel", async () => {
  const p = page();
  const sender = `8:orgid:${OTHER}`;
  await p.substrate.search({ query: "48217", conversation: CHANNEL });
  await p.substrate.search({ query: "x y", conversation: GROUP, sender });
  const [channel, chat] = p.bodies();
  assert.equal(channel.EntityRequests[0].query.queryString, `NOT (isClientSoftDeleted:TRUE) AND clientthreadid:${CHANNEL} AND 48217`);
  assert.equal(channel.scenario.Dimensions[0].DimensionValue, "ContextualTypeahead");
  assert.equal(
    chat.EntityRequests[0].query.queryString,
    `NOT (isClientSoftDeleted:TRUE) AND clientthreadid:${GROUP} AND NOT (Extension_SkypeSpaces_ConversationPost_Extension_ThreadType_String:(topic OR space)) AND (Extension_SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId_String:${sender}) AND x y`,
  );
  assert.equal(chat.EntityRequests[0].query.displayQueryString, "x y");
  const before = p.fetchCalls.length;
  for (const bad of [
    { query: "a" },
    { query: " " },
    { query: "ok", conversation: `${GROUP} OR *` },
    { query: "ok", conversation: "19:x@evil.example" },
    { query: "ok", sender: "8:orgid:abc) OR (x" },
    { query: "ok", sender: "28:bot" },
  ]) {
    const r = await p.substrate.search(bad);
    assert.equal(r.ok, false);
    assert.equal(r.stage, "query");
  }
  assert.equal(p.fetchCalls.length, before);
  // Une requête trop longue est coupée à 200 caractères.
  await p.substrate.search({ query: "z".repeat(500) });
  assert.equal(p.bodies()[2].EntityRequests[0].query.displayQueryString.length, 200);
});

test("substratesearch : pages de 25, au plus 4, cadencées ; les meilleurs résultats sur la première seulement", async () => {
  const p = page();
  let n = 0;
  const pageOf = () => Array.from({ length: 25 }, () => result({}, { InternetMessageId: String(1760600000000 + n++) }));
  p.setResponse((url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse(answer(pageOf(), { total: 500, more: true }))));
  const r = await p.substrate.search({ query: "erika", limit: 60 });
  assert.equal(r.ok, true);
  assert.equal(r.results.length, 60);
  assert.deepEqual([r.pages, r.total, r.more], [3, 500, true]);
  const entities = p.bodies().map((b) => b.EntityRequests[0]);
  assert.deepEqual(entities.map((e) => [e.from, e.size, e.topResultsCount]), [[0, 25, 5], [25, 25, undefined], [50, 25, undefined]]);
  // Un écart d'au moins 350 ms entre deux appels (ici le temps est simulé).
  assert.equal(p.sleeps.length, 3);
  assert.ok(p.sleeps.every((ms) => ms > 300 && ms <= 350));
  // Jamais plus de 4 pages ni de 100 résultats, quoi que demande le moteur.
  const before = p.queries().length;
  const big = await p.substrate.search({ query: "erika", limit: 100000 });
  assert.equal(p.queries().length - before, 4);
  assert.equal(big.results.length, 100);
  // Plus rien à lire : on s'arrête à la première page.
  p.setResponse(() => fakeResponse(answer([result()], { total: 1, more: false })));
  const small = await p.substrate.search({ query: "erika", limit: 100 });
  assert.deepEqual([small.pages, small.results.length, small.more], [1, 1, false]);
  // Une page suivante refusée : ce qui est déjà lu est rendu.
  let calls = 0;
  p.setResponse(() => (calls++ === 0 ? fakeResponse(answer(pageOf(), { total: 500, more: true })) : fakeResponse("{}", { status: 500 })));
  const partial = await p.substrate.search({ query: "erika", limit: 50 });
  assert.deepEqual([partial.ok, partial.pages, partial.results.length], [true, 1, 25]);
});

test("substratesearch : sur un 401, le jeton est renouvelé une seule fois", async () => {
  const p = page();
  p.setResponse((url, init) =>
    url.includes("/init") ? fakeResponse("{}") : init.headers.Authorization === `Bearer ${jwt("ONE")}` ? fakeResponse('{"error":"denied"}', { status: 401 }) : fakeResponse(answer([result()])),
  );
  const r = await p.substrate.search({ query: "erika" });
  assert.equal(r.ok, true);
  assert.deepEqual(p.tokenCalls.map((c) => c.force), [false, true]);
  assert.equal(p.queries().length, 2);
  assert.equal(p.substrate.state().refused, 1);
  // Toujours refusé après renouvellement : échec net, sans boucle.
  const q = page();
  q.setResponse((url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse("{}", { status: 401 })));
  const refused = await q.substrate.search({ query: "erika" });
  assert.deepEqual(plainJson(refused), { ok: false, stage: "http", status: 401, error: "Substrate a refusé (HTTP 401)" });
  assert.equal(q.queries().length, 2);
  leaks(refused);
});

test("substratesearch : 429 et 503 respectent Retry-After, sans nouvel appel pendant la pause", async () => {
  const p = page();
  p.setResponse((url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse("{}", { status: 429, headers: { "retry-after": "30" } })));
  const r = await p.substrate.search({ query: "erika" });
  assert.deepEqual(plainJson(r), { ok: false, stage: "http", status: 429, error: "Substrate saturé (HTTP 429)", retry_in_s: 30 });
  assert.equal(p.substrate.state().throttled_s, 30);
  const calls = p.fetchCalls.length;
  const again = await p.substrate.search({ query: "erika" });
  assert.equal(again.ok, false);
  assert.equal(again.stage, "throttled");
  assert.equal(p.fetchCalls.length, calls);
  // La pause passée, la recherche repart.
  p.advance(31 * 1000);
  p.setResponse(() => fakeResponse(answer([result()])));
  assert.equal((await p.substrate.search({ query: "erika" })).ok, true);
  // 503 sans en-tête : pas de pause ; 429 sans en-tête : 10 s ; une pause est bornée à 2 min.
  const q = page();
  q.setResponse(() => fakeResponse("{}", { status: 503 }));
  assert.equal((await q.substrate.search({ query: "erika" })).status, 503);
  assert.equal(q.substrate.state().throttled_s, 0);
  q.setResponse(() => fakeResponse("{}", { status: 429 }));
  await q.substrate.search({ query: "erika" });
  assert.equal(q.substrate.state().throttled_s, 10);
  q.advance(11 * 1000);
  q.setResponse(() => fakeResponse("{}", { status: 503, headers: { "retry-after": "86400" } }));
  await q.substrate.search({ query: "erika" });
  assert.equal(q.substrate.state().throttled_s, 120);
});

test("substratesearch : sans jeton, jeton illisible, réponse inattendue ou trop grosse : échec net pour le repli", async () => {
  const none = page({ token: null });
  assert.deepEqual(plainJson(await none.substrate.search({ query: "erika" })), { ok: false, stage: "token", status: 0, error: "aucun jeton pour la recherche de Teams (source MSAL)" });
  assert.equal(none.fetchCalls.length, 0);
  for (const token of ["opaque-token", jwt("NOOID", { oid: "" }), jwt("BADTID", { tid: "common" })]) {
    const p = page({ token });
    const r = await p.substrate.search({ query: "erika" });
    assert.deepEqual([r.ok, r.stage], [false, "identity"]);
    assert.equal(p.fetchCalls.length, 0);
    leaks(r);
  }
  for (const body of [
    "<html>",
    "[]",
    "null",
    '{"EntitySets":3}',
    '{"EntitySets":[]}',
    '{"EntitySets":[{"EntityType":"File","ResultSets":[]}]}',
    // Des résultats reçus mais aucun compris : la forme a changé.
    answer([{ Source: { ThreadId: GROUP, Id: "1" } }]),
    " ".repeat(2_000_001),
  ]) {
    const p = page();
    p.setResponse((url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse(body)));
    const r = await p.substrate.search({ query: "erika" });
    assert.deepEqual([r.ok, r.stage, r.status], [false, "shape", 200], body.slice(0, 40));
  }
  // Aucun résultat, dans la forme attendue : une réponse vide, pas une panne.
  const empty = page();
  empty.setResponse(() => fakeResponse(answer([], { total: 0 })));
  assert.deepEqual(plainJson(await empty.substrate.search({ query: "erika" })), { ok: true, total: 0, more: false, pages: 1, results: [] });
  // Réseau coupé, statut d'erreur, ouverture refusée (elle n'empêche pas la recherche).
  const down = page();
  down.setResponse(() => {
    throw new Error(`connexion perdue vers ${jwt("ONE")}`);
  });
  const lost = await down.substrate.search({ query: "erika" });
  assert.deepEqual(plainJson(lost), { ok: false, stage: "network", status: 0, error: "échec réseau vers Substrate" });
  const denied = page();
  denied.setResponse((url) => (url.includes("/init") ? fakeResponse("{}", { status: 404 }) : fakeResponse("{}", { status: 403 })));
  assert.deepEqual(plainJson(await denied.substrate.search({ query: "erika" })), { ok: false, stage: "http", status: 403, error: "Substrate a refusé (HTTP 403)" });
  const noInit = page();
  noInit.setResponse((url) => (url.includes("/init") ? fakeResponse("{}", { status: 404 }) : fakeResponse(answer([result()]))));
  assert.equal((await noInit.substrate.search({ query: "erika" })).ok, true);
  await noInit.substrate.search({ query: "erika" });
  assert.equal(noInit.fetchCalls.filter((c) => c.url.includes("/init")).length, 1); // essayée une fois par session
});

test("substrateshape : la structure de la réponse, jamais une valeur", async () => {
  const p = page();
  p.setResponse((url) => (url.includes("/init") ? fakeResponse("{}") : fakeResponse(answer([result(), result({}, { InternetMessageId: "1760600000001", Extensions: { "19:secret@thread.v2": "x" } })], { total: 2 }))));
  const r = await p.substrate.shape({ query: "erika" });
  assert.equal(r.ok, true);
  assert.deepEqual(plainJson(r.counts), { entity_sets: 1, results: 2, parsed: 2, with_message: 2, with_root: 2, with_sender: 2, with_time: 2, with_marks: 2, mine: 0, total: 2, more: false });
  assert.deepEqual([r.status, r.init, r.understood], [200, 200, true]);
  const first = r.shape.EntitySets.first.ResultSets.first.Results.first;
  assert.deepEqual(plainJson(r.shape.EntitySets.first.ResultSets.first.Results.array), 2);
  assert.equal(first.HitHighlightedSummary, "str(36;marks)");
  assert.deepEqual(plainJson(first.Source), {
    ClientThreadId: "str(25;conv)",
    ClientConversationId: "str(49)",
    InternetMessageId: "str(13;digits)",
    DateTimeSent: "str(20;date)",
    Preview: "str(27)",
    HasAttachments: "boolean",
    MentionsPreview: { IsMentioned: "boolean" },
    Sender: { EmailAddress: { Name: "str(10)", Address: "str(26)" } },
    Extensions: {
      SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId: "str(44;mri)",
      SkypeSpaces_ConversationPost_Extension_ParentMessageId: "str(13;digits)",
      SkypeSpaces_ConversationPost_Extension_ThreadType: "str(5)",
    },
  });
  const text = JSON.stringify(r);
  for (const s of ["Erika", "Max", "contoso", "release", "1760600000000", CHANNEL, "trace-opaque", "topic"]) assert.ok(!text.includes(s), `valeur sortie : ${s}`);
  leaks(r);
  // Un id utilisé comme nom de champ est masqué.
  const odd = page();
  odd.setResponse(() => fakeResponse(JSON.stringify({ EntitySets: [], "19:secret@thread.v2": { a: 1 }, "clé étrange": "x" })));
  const o = await odd.substrate.shape({ query: "erika" });
  assert.deepEqual(plainJson(o.shape), { EntitySets: { array: 0, first: null }, "<id>": { a: "number" }, "<clé>": "str(1)" });
  assert.equal(o.understood, false);
  // Refus : le statut et l'étape, rien d'autre.
  const no = page();
  no.setResponse((url) => (url.includes("/init") ? fakeResponse("{}", { status: 404 }) : fakeResponse('{"secret":"x"}', { status: 403 })));
  assert.deepEqual(plainJson(await no.substrate.shape({ query: "erika" })), { ok: false, stage: "http", status: 403, init: 404, error: "Substrate a refusé (HTTP 403)" });
  assert.equal((await no.substrate.shape({ query: "e" })).stage, "query");
});

// --- Le pont entier : l'op est câblée, hors des gestes de page, et rien de secret n'en sort ---

const storage = () => {
  const map = new Map<string, string>();
  const api = {
    get length() {
      return map.size;
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
  const home = `${UID}.${TENANT}`;
  api.setItem(`msal.${CLIENT}.active-account-filters`, JSON.stringify({ homeAccountId: home, localAccountId: UID }));
  return {
    api,
    access: (secret: string, target: string) =>
      api.setItem(
        `${home}-login.windows.net-accesstoken-${CLIENT}-${TENANT}-${map.size}`,
        JSON.stringify({ credentialType: "AccessToken", homeAccountId: home, environment: "login.windows.net", realm: TENANT, clientId: CLIENT, tokenType: "Bearer", target, secret, expiresOn: String(Math.floor(Date.now() / 1000) + 3600) }),
      ),
  };
};

const teamsPage = () => {
  const replies: any[] = [];
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const store = storage();
  let respond: (url: string, init: any) => any = () => fakeResponse("{}", { status: 404 });
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/", reload: () => {} },
    document: { title: "Chat | Microsoft Teams", cookie: "", hasFocus: () => false, visibilityState: "visible", querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, dispatchEvent: () => true },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto, btoa, atob, AbortController, Date,
    localStorage: store.api,
    sessionStorage: { getItem: () => null, setItem: () => {} },
    DOMParser: class {
      parseFromString() {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      }
    },
    setTimeout: (fn: Function, ms?: number) => {
      const t = setTimeout(fn as any, ms);
      if (ms && ms >= 10000) t.unref();
      return t;
    },
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      return respond(String(url), init);
    },
    WebSocket: class {
      addEventListener() {}
    },
    XMLHttpRequest: class {
      open() {}
      send() {}
      setRequestHeader() {}
      addEventListener() {}
      getResponseHeader() {
        return "";
      }
    },
    __TAURI_INTERNALS__: { invoke: (_name: string, { payload }: any) => replies.push(payload) },
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInNewContext(BRIDGE, ctx);
  const run = async (op: string, args: any = {}) => {
    await ctx.window.__trame.run({ id: replies.length + 1, op, args });
    return replies[replies.length - 1];
  };
  return { run, store, fetchCalls, setResponse: (fn: typeof respond) => (respond = fn) };
};

test("pont entier : substratesearch signe avec le jeton du cache MSAL de la page et ne rend que des résultats", async () => {
  const p = teamsPage();
  const token = jwt("CACHE");
  p.store.access(token, `${RESOURCE}/${SCOPE} ${RESOURCE}/.default`);
  p.setResponse((url) => (url.includes("/search/api/v2/init") ? fakeResponse("{}") : url.includes("/searchservice/") ? fakeResponse(answer([result()], { total: 1 })) : fakeResponse("{}", { status: 404 })));
  // Le moteur ne choisit ni l'hôte, ni la ressource, ni le droit : ces arguments sont ignorés.
  const reply = await p.run("substratesearch", { query: "erika", url: "https://evil.example/", resource: "https://evil.example", scope: "x", host: "evil.example" });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(plainJson(reply.result.results.map((h: any) => [h.thread, h.message, h.root, h.sender, h.text])), [[CHANNEL, "1760600000000", "1760500000000", "Max Muster", "Ask Erika about the release"]]);
  assert.ok(reply.result.results[0].at); // l'heure affichée comme dans le fil
  const hosts = new Set(p.fetchCalls.map((c) => new URL(c.url).host));
  assert.deepEqual([...hosts], ["substrate.office.com"]);
  assert.ok(p.fetchCalls.every((c) => c.init.credentials === "omit" && c.init.headers.Authorization === `Bearer ${token}`));
  const probe = await p.run("substrateshape", { query: "erika" });
  assert.equal(probe.result.counts.parsed, 1);
  const diag = (await p.run("diagnose")).result;
  assert.deepEqual(plainJson({ ...diag.substrate, last: { ...diag.substrate.last, at: 0 } }), {
    last: { ok: true, stage: "ok", status: 200, pages: 1, results: 1, at: 0 },
    throttled_s: 0,
    searches: 1,
    throttled: 0,
    refused: 0,
  });
  leaks([reply, probe, diag.substrate]);
  // Sans jeton Substrate dans la page (et sans jeton de renouvellement) : échec net, aucun appel à Substrate.
  const bare = teamsPage();
  const none = (await bare.run("substratesearch", { query: "erika" })).result;
  assert.deepEqual([none.ok, none.stage], [false, "token"]);
  assert.ok(bare.fetchCalls.every((c) => !c.url.includes("substrate.office.com")));
});

test("pont : la recherche Substrate ne touche pas à la page (permise pendant un appel, hors file des gestes)", () => {
  const blocks = /const CALL_BLOCKS = new Set\(\[([^\]]*)\]\)/.exec(BRIDGE);
  assert.ok(blocks && /"search"/.test(blocks[1]));
  assert.ok(!/substrate/.test(blocks![1]));
  const apiOnly = /const graphOnly =([\s\S]*?);/.exec(BRIDGE);
  assert.ok(apiOnly && /op === ops\.substratesearch/.test(apiOnly[1]) && /op === ops\.substrateshape/.test(apiOnly[1]));
  // Le module ne connaît que son hôte et ses deux chemins, ne lit ni le DOM ni un cookie.
  const urls = MODULE.match(/https:\/\/[^"`'\s]+/g) || [];
  assert.deepEqual([...new Set(urls)].sort(), ["https://${HOST}${ep.path}${search}", "https://substrate.office.com"]);
  assert.ok(!/document\.|localStorage|cookie\b.*=|credentials: "include"/.test(MODULE.replace(/\/\/.*$/gm, "")));
});
