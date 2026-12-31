// L'op `webfetch` et la capture réseau de teams-bridge.js, jouées dans un mini-contexte
// « page Teams » (vm). On vérifie la règle de sécurité : l'appel se fait avec les credentials
// de la page, aucun en-tête d'auth ne part vers le moteur, et la capture ne retient que la
// structure (chemins masqués, NOMS d'en-têtes d'auth, jamais leur valeur, jamais de contenu).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");

// Réponse façon fetch(), pilotable.
const fakeResponse = (body: string, { status = 200, contentType = "application/json" } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? contentType : null) },
  text: async () => body,
});

// Un contexte « page Teams » minimal : DOM vide, fetch pilotable, invoke() qui capte les
// réponses que la page renvoie au moteur.
const teamsPage = () => {
  const replies: any[] = [];
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const wsCreated: string[] = [];
  const ticks: Function[] = [];
  let nextResponse = fakeResponse('{"ok":true}');
  class FakeWS {
    url: string;
    sent: any[] = [];
    listeners: Record<string, Function[]> = {};
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url: string) {
      this.url = url;
      wsCreated.push(url);
    }
    send(data: any) {
      this.sent.push(data);
    }
    addEventListener(type: string, fn: Function) {
      (this.listeners[type] ||= []).push(fn);
    }
    emit(type: string, ev: any) {
      (this.listeners[type] || []).forEach((fn) => fn(ev));
    }
  }
  const doc: any = {
    title: "Chat | Microsoft Teams",
    hasFocus: () => false,
    visibilityState: "visible",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    dispatchEvent: () => true,
  };
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/" },
    document: doc,
    URL,
    URLSearchParams,
    crypto,
    btoa, // API du navigateur (filelink encode le lien de partage pour Graph)
    atob,
    // Comme la vraie page Teams (Trusted Types) : DOMParser refuse une chaîne HTML brute.
    DOMParser: class {
      parseFromString() {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      }
    },
    // Les minuteries de 20 s (relance du jeton) sont aussi notées, pour être jouées à la main.
    setTimeout: (fn: Function, ms?: number) => {
      if (ms === 20000) ticks.push(fn);
      return setTimeout(fn as any, ms);
    },
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      // Une fonction route la réponse selon l'URL (session chatsvc : authz puis service de chat).
      return typeof nextResponse === "function" ? nextResponse(String(url), init) : nextResponse;
    },
    WebSocket: FakeWS,
    // Stub XHR : présent sur la vraie page, il doit l'être ici pour que le bloc d'install
    // n'échoue pas avant la pose du hook WebSocket.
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
  ctx.top = ctx; // frame principale (pas l'iframe de transcription)
  vm.runInNewContext(BRIDGE, ctx);
  const run = async (op: string, args: any = {}, id = replies.length + 1) => {
    await ctx.window.__trame.run({ id, op, args });
    return replies[replies.length - 1];
  };
  return {
    ctx,
    run,
    fetchCalls,
    wsCreated,
    setResponse: (r: any) => (nextResponse = r),
    ticks,
  };
};

test("webfetch refuse les hôtes hors Teams et exige https — sans jamais appeler fetch", async () => {
  const p = teamsPage();
  for (const url of ["https://evil.example.com/steal", "http://teams.microsoft.com/api/x", "https://teams.microsoft.com.evil.com/x"]) {
    const r = await p.run("webfetch", { url });
    assert.equal(r.ok, true); // l'op s'exécute…
    assert.equal(r.result.ok, false); // …mais le résultat dit « refusé »
  }
  assert.equal(p.fetchCalls.length, 0); // aucun appel réseau pour un hôte/scheme refusé
});

test("webfetch appelle avec les credentials de la page et ne pose aucun en-tête d'auth", async () => {
  const p = teamsPage();
  p.setResponse(fakeResponse('{"conversations":[]}'));
  const r = await p.run("webfetch", {
    url: "https://teams.microsoft.com/api/csa/v1/conversations",
    headers: { Authorization: "Bearer SECRET", "x-skypetoken": "SECRET2", "X-Trame": "ok" },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(r.result.json)), { conversations: [] });
  assert.equal(p.fetchCalls.length, 1);
  const { init } = p.fetchCalls[0];
  assert.equal(init.credentials, "include"); // la session de la page
  // Aucun en-tête d'auth transmis ; seul l'en-tête métier survit.
  const keys = Object.keys(init.headers).map((k) => k.toLowerCase());
  assert.ok(!keys.includes("authorization") && !keys.includes("x-skypetoken"));
  assert.equal(init.headers["X-Trame"], "ok");
});

test("webfetch ne renvoie que le corps (statut + type), jamais d'en-tête de réponse", async () => {
  const p = teamsPage();
  p.setResponse(fakeResponse("non-json ici", { status: 403, contentType: "text/plain" }));
  const r = await p.run("webfetch", { url: "https://presence.teams.microsoft.com/v1/x" });
  assert.deepEqual(Object.keys(r.result).sort(), ["contentType", "ok", "status", "text"]);
  assert.equal(r.result.status, 403);
  assert.equal(r.result.contentType, "text/plain");
  assert.equal(r.result.text, "non-json ici");
});

test("diagnose rapporte l'empreinte du pont injecté par l'hôte (sinon null)", async () => {
  const absent = teamsPage();
  assert.equal((await absent.run("diagnose")).result.bridge, null);
  const p = teamsPage();
  p.ctx.__trameBridge = "deadbeefcafe0001"; // posée par l'hôte à l'injection
  assert.equal((await p.run("diagnose")).result.bridge, "deadbeefcafe0001");
});

test("webfetch resigne avec l'auth que Teams a posée — mais ne la renvoie jamais au moteur", async () => {
  const p = teamsPage();
  // Teams fait lui-même un appel authentifié vers un hôte d'API (bearer + skypetoken).
  await p.ctx.window.fetch("https://eu-prod.asyncgw.teams.microsoft.com/v1/objects/abc/views/imgo", {
    headers: { authorization: "Bearer SECRET-TOK-123", "x-skypetoken": "SKYPE-SECRET-456" },
  });
  await new Promise((r) => setImmediate(r));
  p.setResponse(fakeResponse('{"ok":true}'));
  const before = p.fetchCalls.length;
  const r = await p.run("webfetch", { url: "https://eu-prod.asyncgw.teams.microsoft.com/v1/objects/abc/views/imgo" });
  // L'appel sortant de la page porte l'auth rejouée.
  const out = p.fetchCalls[before];
  assert.equal(out.init.headers["Authorization"], "Bearer SECRET-TOK-123");
  assert.equal(out.init.headers["X-Skypetoken"], "SKYPE-SECRET-456");
  // Mais la réponse renvoyée au moteur ne contient aucun credential.
  assert.ok(!/SECRET-TOK-123|SKYPE-SECRET-456/.test(JSON.stringify(r)), JSON.stringify(r));
  // Et le diagnostic (capture structure) ne contient jamais la valeur du jeton.
  const diag = await p.run("diagnose");
  assert.ok(!/SECRET-TOK-123|SKYPE-SECRET-456/.test(JSON.stringify(diag)), "token dans diagnose");
});

test("webfetch rejoue le jeton de l'ENDPOINT exact, pas le dernier jeton de l'hôte", async () => {
  // Deux endpoints du même hôte ont des jetons d'audience différents (cas réel : tenantsv2
  // vs me/settings sur teams.cloud.microsoft). Le dernier vu par hôte ne doit pas écraser.
  const p = teamsPage();
  await p.ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/tenantsv2", {
    headers: { authorization: "Bearer TOK-TENANTS" },
  });
  await p.ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/settings/42", {
    headers: { authorization: "Bearer TOK-SETTINGS" },
  });
  await new Promise((r) => setImmediate(r));
  const before = p.fetchCalls.length;
  await p.run("webfetch", { url: "https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/tenantsv2" });
  // On resigne avec le jeton de tenantsv2, pas celui de me/settings (dernier vu pour l'hôte).
  assert.equal(p.fetchCalls[before].init.headers["Authorization"], "Bearer TOK-TENANTS");
});

test("webfetch avec sign:false n'attache aucune auth, même si un credential est connu", async () => {
  const p = teamsPage();
  await p.ctx.window.fetch("https://eu-prod.asyncgw.teams.microsoft.com/v1/x", {
    headers: { authorization: "Bearer SECRET-TOK-789" },
  });
  await new Promise((r) => setImmediate(r));
  const before = p.fetchCalls.length;
  await p.run("webfetch", { url: "https://eu-prod.asyncgw.teams.microsoft.com/v1/x", sign: false });
  const out = p.fetchCalls[before];
  assert.ok(!("Authorization" in out.init.headers), "auth posée malgré sign:false");
});

test("diagnose rejoue une sonde signée et rapporte le statut (jamais le corps)", async () => {
  const p = teamsPage();
  p.setResponse(fakeResponse('{"tenants":[{"secret":"TENANT-DATA"}]}', { status: 200 }));
  // Teams appelle lui-même un GET authentifié, sûr et idempotent (sonde de signature).
  await p.ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/tenantsv2", {
    headers: { authorization: "Bearer TOK" },
  });
  await new Promise((r) => setImmediate(r));
  const before = p.fetchCalls.length;
  const diag = (await p.run("diagnose")).result;
  // L'auto-test a rejoué la sonde, signée, et ne rapporte que le statut.
  assert.equal(diag.sign_selftest.status, 200);
  assert.equal(diag.sign_selftest.ok, true);
  assert.equal(p.fetchCalls[before].init.headers["Authorization"], "Bearer TOK");
  // Jamais le corps de la sonde dans le diagnostic.
  assert.ok(!/TENANT-DATA/.test(JSON.stringify(diag)), "corps de la sonde exposé");
});

test("l'auto-test de signature révèle un 401 (signature KO) sans exposer de corps", async () => {
  const p = teamsPage();
  p.setResponse(fakeResponse("{}", { status: 200 }));
  await p.ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/tenantsv2", {
    headers: { authorization: "Bearer TOK" },
  });
  await new Promise((r) => setImmediate(r));
  p.setResponse(fakeResponse("Unauthorized", { status: 401, contentType: "text/plain" }));
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.sign_selftest.status, 401);
  assert.equal(diag.sign_selftest.ok, false);
});

test("la capture WebSocket ne retient que l'URL de connexion (hôte + chemin masqué)", async () => {
  const p = teamsPage();
  // La page ouvre un canal trouter (où passent les messages en v2).
  const ws = new p.ctx.window.WebSocket(
    "wss://go-eu.trouter.teams.microsoft.com/socket.io/1/websocket/F9c2aLongSessionToken1234567890?v=v4&tc=1",
  );
  // La vraie WebSocket est bien renvoyée, inchangée.
  assert.equal(ws.url.startsWith("wss://go-eu.trouter"), true);
  assert.equal(p.wsCreated.length, 1);
  const cap = (await p.run("diagnose")).result.api_capture;
  assert.equal(cap.sockets.length, 1);
  const s = cap.sockets[0];
  assert.equal(s.scheme, "wss");
  assert.equal(s.host, "go-eu.trouter.teams.microsoft.com");
  // Le jeton de session dans le chemin est masqué, la requête n'est pas conservée.
  assert.ok(s.path.includes("{id}") && !/F9c2aLong/.test(s.path), s.path);
  assert.equal(s.hasQuery, true);
  // Aucune valeur sensible nulle part dans la capture.
  assert.ok(!/F9c2aLongSessionToken/.test(JSON.stringify(cap)));
});

test("les frames WebSocket sont capturées en STRUCTURE seule (noms de clés, jamais le contenu)", async () => {
  const p = teamsPage();
  const ws: any = new p.ctx.window.WebSocket("wss://go-eu.trouter.teams.microsoft.com/v4/c?sr=abc");
  // Frame entrante avec du contenu de message réel (ne doit jamais être retenu).
  ws.emit("message", {
    data: JSON.stringify({
      type: "message",
      from: "19:abc0123@thread.v2",
      id: "1795600000001",
      body: "TEXTE SECRET DU MESSAGE",
      props: { importance: "high" },
    }),
  });
  // Frame sortante.
  ws.send(JSON.stringify({ sub: "presence", id: "222222222" }));
  const cap = (await p.run("diagnose")).result.api_capture;
  assert.ok(Array.isArray(cap.frames) && cap.frames.length >= 2, JSON.stringify(cap.frames));
  const dirs = cap.frames.map((f: any) => f.dir).sort();
  assert.deepEqual([...new Set(dirs)].sort(), ["in", "out"]);
  const inFrame = cap.frames.find((f: any) => f.dir === "in");
  // La forme garde les NOMS de clés (type, from, body, props.importance)…
  assert.ok(/type/.test(inFrame.shape) && /body/.test(inFrame.shape) && /props\.importance/.test(inFrame.shape), inFrame.shape);
  // …mais AUCUNE valeur : ni le texte du message, ni l'id, ni l'expéditeur.
  const dump = JSON.stringify(cap);
  assert.ok(!/TEXTE SECRET DU MESSAGE/.test(dump), "contenu de message capturé");
  assert.ok(!/19:abc0123@thread\.v2/.test(dump) && !/1795600000001|222222222/.test(dump), "valeur/id capturé");
});

test("la capture ne retient que la structure : chemin masqué, NOMS d'auth, aucune valeur", async () => {
  const p = teamsPage();
  // Teams émet une requête authentifiée (jeton en en-tête) vers une conversation précise.
  await p.ctx.window.fetch("https://teams.microsoft.com/api/csa/v1/teams/19:abcdef0123456789@thread.v2/messages?token=zzz", {
    method: "GET",
    headers: { authorization: "Bearer TRES-SECRET", "x-skypetoken": "AUSSI-SECRET" },
  });
  await new Promise((r) => setImmediate(r)); // laisse le then() de capture s'exécuter
  const diag = await p.run("diagnose");
  const cap = diag.result.api_capture;
  assert.ok(cap && cap.count >= 1, JSON.stringify(cap));
  const ep = cap.endpoints.find((e: any) => e.service === "chatsvc" || /messages/.test(e.path));
  assert.ok(ep, JSON.stringify(cap.endpoints));
  // L'id de conversation et le jeton de l'URL sont masqués.
  assert.ok(ep.path.includes("{thread}") && ep.path.endsWith("/messages"), ep.path);
  assert.equal(ep.hasQuery, true);
  // Les en-têtes d'auth sont listés par leur NOM seulement.
  assert.deepEqual([...ep.auth].sort(), ["authorization", "x-skypetoken"]);
  // Aucune valeur de jeton nulle part dans la capture.
  const dump = JSON.stringify(cap);
  assert.ok(!/TRES-SECRET|AUSSI-SECRET|token=zzz|zzz/.test(dump), dump);
});


// --- Session du service de chat (chatsvc) ---------------------------------------------
const AUTHZ_BODY = JSON.stringify({
  tokens: { skypeToken: "SKYPE-CHAT-SECRET", expiresIn: 86400 },
  region: "emea",
  regionGtms: { chatService: "https://emea.ng.msg.teams.microsoft.com", chatServiceAfd: "https://teams.microsoft.com/api/chatsvc/emea" },
});
// Teams pose lui-même son bearer middletier (audience api.spaces.skype.com).
const withTeamsBearer = async (p: any, token = "Bearer MT-SECRET") => {
  await p.ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/settings/42", {
    headers: { authorization: token },
  });
  await new Promise((r) => setImmediate(r));
};

test("chatsvc ouvre la session dans la page et ne renvoie que le corps métier", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) =>
    url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"conversations":[{"id":"19:a@thread.v2"}]}'),
  );
  const before = p.fetchCalls.length;
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations", query: { view: "msnp24Equivalent", pageSize: 1, evil: "x" } });
  assert.equal(r.result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.result.json)), { conversations: [{ id: "19:a@thread.v2" }] });
  // 1) authz avec le bearer de Teams, sans cookies ; 2) service de chat avec le jeton du chat.
  const [authz, call] = p.fetchCalls.slice(before);
  assert.equal(authz.url, "https://teams.microsoft.com/api/authsvc/v1.0/authz");
  assert.equal(authz.init.method, "POST");
  assert.equal(authz.init.headers.Authorization, "Bearer MT-SECRET");
  assert.equal(authz.init.credentials, "omit");
  assert.equal(call.url, "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=1");
  assert.equal(call.init.headers.Authentication, "skypetoken=SKYPE-CHAT-SECRET");
  // Aucun jeton dans ce qui revient au moteur, ni dans le diagnostic.
  assert.ok(!/SKYPE-CHAT-SECRET|MT-SECRET/.test(JSON.stringify(r)), JSON.stringify(r));
  const diag = (await p.run("diagnose")).result;
  assert.ok(!/SKYPE-CHAT-SECRET|MT-SECRET/.test(JSON.stringify(diag)), "jeton dans diagnose");
  assert.equal(diag.chatsvc_selftest.ok, true);
  assert.equal(diag.chatsvc_selftest.region, "emea");
  // L'adresse de secours est essayée aussi, statut seulement.
  assert.deepEqual(JSON.parse(JSON.stringify(diag.chatsvc_selftest.backup)), { index: 1, ok: true, status: 200 });
  assert.ok(p.fetchCalls.some((c: any) => c.url.startsWith("https://teams.microsoft.com/api/chatsvc/emea/v1/users/ME/conversations")));
});

test("chatsvc réutilise la session : un seul authz pour plusieurs lectures", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"messages":[]}')));
  const before = p.fetchCalls.length;
  await p.run("chatsvc", { path: "/v1/users/ME/conversations/19%3Aa%40thread.v2/messages", query: { pageSize: 20 } });
  await p.run("chatsvc", { path: "/v1/users/ME/conversations/19%3Aa%40thread.v2" });
  const urls = p.fetchCalls.slice(before).map((c) => c.url);
  assert.equal(urls.filter((u) => u.includes("/authsvc/")).length, 1);
  assert.equal(urls.length, 3);
});

test("chatsvc refuse un chemin hors liste blanche sans aucun appel réseau", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const before = p.fetchCalls.length;
  for (const path of ["/v1/users/ME/endpoints", "/v1/users/ME/conversations/x/properties", "/v1/users/ME/conversations/../../x", "/v1/users/ME/conversations/..", "/v1/users/ME/conversations/a%2f..%2fb", "https://evil.example.com/x"]) {
    const r = await p.run("chatsvc", { path });
    assert.equal(r.result.ok, false, path);
  }
  assert.equal(p.fetchCalls.length, before);
});

test("chatsvc rouvre la session une fois sur un 401 puis rend la main", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  let chatCalls = 0;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    chatCalls++;
    return chatCalls === 1 ? fakeResponse("{}", { status: 401 }) : fakeResponse('{"conversations":[]}');
  });
  const before = p.fetchCalls.length;
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, true);
  const urls = p.fetchCalls.slice(before).map((c) => c.url);
  assert.equal(urls.filter((u) => u.includes("/authsvc/")).length, 2); // session rouverte une fois
  assert.equal(chatCalls, 2);
});

const withRetryAfter = (status: number, retryAfter: string | null) => ({
  ok: false,
  status,
  headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? retryAfter : null) },
  text: async () => "{}",
});

test("chatsvc : un 503 à l'adresse régionale passe par l'adresse de secours, qui reste la première ensuite", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.startsWith("https://emea.ng.msg.teams.microsoft.com")) return withRetryAfter(503, null);
    return fakeResponse('{"conversations":[]}');
  });
  const before = p.fetchCalls.length;
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, true);
  const urls = p.fetchCalls.slice(before).map((c) => c.url).filter((u) => !u.includes("/authsvc/"));
  assert.deepEqual(urls, [
    "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations",
    "https://teams.microsoft.com/api/chatsvc/emea/v1/users/ME/conversations",
  ]);
  // La lecture suivante commence par l'adresse qui a répondu.
  const mark = p.fetchCalls.length;
  await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(p.fetchCalls[mark].url, "https://teams.microsoft.com/api/chatsvc/emea/v1/users/ME/conversations");
  assert.equal((await p.run("diagnose")).result.chatsvc_routing.preferred, 1);
  // La bascule se voit : une, causée par le 503, vers l'adresse de secours ; puis plus rien.
  const routing = (await p.run("diagnose")).result.chatsvc_routing;
  assert.equal(routing.failovers, 1);
  assert.equal(routing.last_failover.to, 1);
  assert.equal(routing.last_failover.cause, 503);
  assert.equal(routing.server_errors, 1);
});

test("chatsvc : un 429 partout avec Retry-After met les lectures en pause, sans appel réseau", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : withRetryAfter(429, "30")));
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.status, 429);
  const before = p.fetchCalls.length;
  const again = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(again.result.stage, "throttled");
  assert.ok(again.result.retry_in_s > 20 && again.result.retry_in_s <= 30, String(again.result.retry_in_s));
  assert.equal(p.fetchCalls.length, before); // rien n'est reparti
  assert.ok((await p.run("diagnose")).result.chatsvc_routing.throttled_s > 0);
  assert.equal((await p.run("diagnose")).result.chatsvc_routing.throttled, 2); // les deux adresses ont répondu 429
});

test("chatshape drafts : sur un 404, les deux options de Teams lues dans sa configuration", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const CFG = "https://config.teams.microsoft.com/config/v1/MicrosoftTeams/1415?agents=TeamsBuilds";
  p.ctx.performance = { getEntriesByType: () => [{ name: CFG }, { name: "https://evil.example.com/config/v1/x" }] };
  const asked: string[] = [];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/drafts")) return fakeResponse("{}", { status: 404 });
    if (url.startsWith("https://config.teams.microsoft.com/")) {
      asked.push(url);
      return fakeResponse(JSON.stringify({ Messaging: { roamDraftToServerUIConfig: { enabled: false, other: "x" }, enableRoamMessageDraft: true, secret: "PRIVE" } }));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatshape", { what: "drafts" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
  assert.deepEqual(JSON.parse(JSON.stringify(r.flags)), { sources: 1, read: 1, seen_by_page: 0, roamDraftToServerUIConfig: { enabled: false }, enableRoamMessageDraft: true });
  assert.deepEqual(asked, [CFG]); // seulement l'adresse de configuration de Teams
  assert.ok(!JSON.stringify(r).includes("PRIVE"));
});

test("brouillons : les options lues au passage quand Teams charge sa configuration", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/drafts")) return fakeResponse("{}", { status: 404 });
    if (url.startsWith("https://config.teams.microsoft.com/"))
      return { ...fakeResponse(JSON.stringify({ Messaging: { roamDraftToServerUIConfig: { enabled: true }, enableRoamMessageDraft: false } })),
        clone() { return this; } };
    return fakeResponse("{}", { status: 404 });
  });
  // Teams charge sa configuration (par le fetch de la page, que le pont observe).
  await p.ctx.window.fetch("https://config.teams.microsoft.com/config/v1/MicrosoftTeams/1415?agents=TeamsBuilds");
  await new Promise((r) => setImmediate(r));
  const r = (await p.run("chatshape", { what: "drafts" })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(r.flags)), { sources: 1, read: 1, via: "page", roamDraftToServerUIConfig: { enabled: true }, enableRoamMessageDraft: false });
});

test("chatpin : épingle en dernier comme Teams, réécrit « favorites » entier, prouve par relecture", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  let favorites: Record<string, number> = { "19:a@thread.v2": 3, "19:b@thread.v2": 7 };
  const puts: any[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/properties")) {
      if (init && init.method === "PUT") {
        puts.push({ url, body: JSON.parse(init.body) });
        favorites = JSON.parse(JSON.parse(init.body).favorites);
        return fakeResponse("", { status: 200 });
      }
      return fakeResponse(JSON.stringify({ favorites: JSON.stringify(favorites), theme: "x" }));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatpin", { thread: "19:c@thread.v2", pinned: true })).result;
  assert.equal(r.ok, true);
  assert.equal(puts.length, 1);
  assert.ok(puts[0].url.endsWith("/v1/users/ME/properties?name=favorites"), puts[0].url);
  assert.deepEqual(Object.keys(puts[0].body), ["favorites"]); // une seule propriété écrite
  assert.deepEqual(favorites, { "19:a@thread.v2": 3, "19:b@thread.v2": 7, "19:c@thread.v2": 8 });
  // Déjà épinglée : rien n'est écrit.
  assert.equal((await p.run("chatpin", { thread: "19:c@thread.v2", pinned: true })).result.already, true);
  assert.equal(puts.length, 1);
  // Désépingler : retirée, les autres gardent leur ordre.
  assert.equal((await p.run("chatpin", { thread: "19:a@thread.v2", pinned: false })).result.ok, true);
  assert.deepEqual(favorites, { "19:b@thread.v2": 7, "19:c@thread.v2": 8 });
  // Id inattendu, notes, limite de 15 : rien ne part.
  for (const thread of ["javascript:x", "48:notes"]) assert.equal((await p.run("chatpin", { thread, pinned: true })).result.attempted, false);
  favorites = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`19:f${i}@thread.v2`, i]));
  const full = (await p.run("chatpin", { thread: "19:z@thread.v2", pinned: true })).result;
  assert.equal(full.attempted, false);
  assert.equal(full.limitReached, true);
  assert.match(full.error, /15/);
  assert.equal(puts.length, 2);
});

test("chatlist : un canal d'équipe est un « channel », avec son équipe (spaceId, spaceThreadTopic)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/conversations"))
      return fakeResponse(JSON.stringify({ _metadata: {}, conversations: [
        { id: "19:gen@thread.tacv2", threadProperties: { topic: "", spaceId: "19:gen@thread.tacv2", spaceThreadTopic: "Interop H10" }, properties: {} },
        { id: "19:rec@thread.tacv2", threadProperties: { topic: "Recette", spaceId: "19:gen@thread.tacv2" }, properties: {} },
        { id: "19:bad@thread.tacv2", threadProperties: { topic: "X", spaceId: "javascript:x" }, properties: {} },
      ] }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatlist", {})).result;
  const rows = JSON.parse(JSON.stringify(r.rows)).map((x: any) => [x.id, x.kind, x.space, x.team]);
  assert.deepEqual(rows, [
    ["19:gen@thread.tacv2", "channel", "19:gen@thread.tacv2", "Interop H10"],
    ["19:rec@thread.tacv2", "channel", "19:gen@thread.tacv2", ""],
    ["19:bad@thread.tacv2", "channel", "", ""],
  ]);
});

test("chatlist : la lecture complète dit où reprendre, et « back » lit la suite sans toucher au syncState", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const asked: string[] = [];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/conversations")) {
      asked.push(new URL(url).search);
      const n = asked.length;
      return fakeResponse(JSON.stringify({ conversations: [{ id: `19:c${n}@thread.v2`, threadProperties: { topic: `T${n}` }, properties: {} }],
        _metadata: { syncState: "https://x/conversations?syncState=SYNC", backwardLink: `https://x/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=100&startTime=${n}` } }));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const full = (await p.run("chatlist", {})).result;
  assert.equal(full.rows.length, 3); // FULL_PAGES
  assert.deepEqual(JSON.parse(JSON.stringify(full.back)), { view: "msnp24Equivalent", pageSize: "100", startTime: "3" });
  assert.equal(full.sync, "SYNC");
  const more = (await p.run("chatlist", { back: full.back, pages: 2 })).result;
  assert.equal(more.rows.length, 2);
  assert.equal(more.full, false);
  assert.equal(more.sync, ""); // la suite ne change pas le point de synchro
  assert.ok(asked[3].includes("startTime=3"), asked[3]);
  // Paramètre inattendu ignoré ; sans startTime ni syncState : lecture normale.
  const bad = (await p.run("chatlist", { back: { evil: "x" } })).result;
  assert.equal(bad.full, true);
});

test("chatstarred : messages enregistrés, conversation d'origine retrouvée, format masqué", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("48%3Astarred"))
      return fakeResponse(JSON.stringify({ messages: [
        { id: "1795777000001", messagetype: "RichText/Html", content: "<p>Le mapping final</p>", imdisplayname: "Ana Lima",
          originalarrivaltime: "2026-11-20T10:00:00Z", properties: { starred: JSON.stringify({ conversationId: "19:abc@thread.v2", messageId: "1795777000000" }) } },
        { id: "1795777000002", messagetype: "RichText/Html", content: "<p>Plus récent</p>", imdisplayname: "Marc",
          originalarrivaltime: "2026-11-21T10:00:00Z", properties: { starred: "conversationid=19%3Ax_y%40unq.gbl.spaces;messageid=1795777000009" } },
        { id: "3", content: "<p>supprimé</p>", properties: { deletetime: "1" } },
      ] }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatstarred", { limit: 10 })).result;
  assert.equal(r.ok, true);
  const saved = JSON.parse(JSON.stringify(r.saved));
  assert.deepEqual(saved.map((m: any) => [m.sender, m.thread, m.message]), [
    ["Marc", "19:x_y@unq.gbl.spaces", "1795777000009"],
    ["Ana Lima", "19:abc@thread.v2", "1795777000000"],
  ]);
  assert.equal(saved[1].text, "Le mapping final");
  assert.ok(!/abc|1795/.test(r.format), r.format); // gabarit : aucune valeur
});

test("chatprefs : épinglées dans l'ordre de Teams et réactions récentes, rien d'autre", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/properties"))
      return fakeResponse(JSON.stringify({
        favorites: JSON.stringify({ "19:b@thread.v2": 2, "19:a@thread.v2": 1, "javascript:x": 0 }),
        recentReactions: JSON.stringify(["heart", "yes-tone2", "BAD KEY", "heart"]),
        userDetails: JSON.stringify({ upn: "PRIVE@example.com" }),
      }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatprefs")).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, pinned: ["19:a@thread.v2", "19:b@thread.v2"], recent: ["heart", "yes-tone2"] });
});

test("chatshape : la structure des propriétés, jamais une valeur ni un id", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/users/ME/properties"))
      return fakeResponse(JSON.stringify({
        userPinnedChats: JSON.stringify(["19:secret-a@thread.v2", "19:secret-b@thread.v2"]),
        "19:secret-c@thread.v2": { note: "TEXTE-PRIVE" },
        theme: "TEXTE-PRIVE",
        isOn: "true",
      }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatshape", { what: "properties" })).result;
  assert.equal(r.ok, true);
  const dump = JSON.stringify(r);
  assert.ok(!/secret|TEXTE-PRIVE/.test(dump), dump);
  assert.equal(r.shape.userPinnedChats.json.array, 2);
  assert.equal(r.shape.isOn, "str(bool)");
  assert.equal(r.shape["<id>"].n, 1);
  assert.equal((await p.run("chatshape", { what: "conversations" })).result.ok, false);
  // Les deux chemins utilisateur seuls ; pas d'écriture ni de sous-chemin.
  assert.equal((await p.run("chatsvc", { path: "/v1/users/ME/properties/x" })).result.ok, false);
});

test("chatmembers : un groupe sans sujet nommé par ses membres, comme Teams, puis gardé en mémoire", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const g = (i: number) => `8:orgid:00000000-0000-0000-0000-00000000000${i}`;
  let threadCalls = 0;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/threads/")) {
      threadCalls++;
      return fakeResponse(JSON.stringify({ id: "19:grp@thread.v2", members: [1, 2, 3, 4, 5].map((i) => ({ id: g(i), role: "User" })).concat([{ id: "28:bot", role: "User" }]) }));
    }
    if (url.includes("fetchShortProfile"))
      return fakeResponse(JSON.stringify({ value: [1, 2, 3, 4].map((i) => ({ mri: g(i), displayName: `Membre ${i}` })) }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmembers", { ids: ["19:grp@thread.v2", "javascript:x", "48:notes"] })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.names)), { "19:grp@thread.v2": { name: "Membre 1, Membre 2, Membre 3 +2", count: 5 } });
  assert.equal(threadCalls, 1);
  const urls = p.fetchCalls.map((c) => c.url).filter((u) => u.includes("/v1/threads/"));
  assert.equal(urls[0], "https://emea.ng.msg.teams.microsoft.com/v1/threads/19%3Agrp%40thread.v2?view=msnp24Equivalent");
  // Deuxième demande : de la mémoire de la page, sans appel.
  await p.run("chatmembers", { ids: ["19:grp@thread.v2"] });
  assert.equal(threadCalls, 1);
  // Le chemin d'un fil n'ouvre rien d'autre (pas de sous-ressource ni d'id encodé avec un « / »).
  for (const path of ["/v1/threads/19%3Agrp%40thread.v2/members", "/v1/threads/a%2fb", "/v1/threads/.."]) {
    assert.equal((await p.run("chatsvc", { path })).result.ok, false, path);
  }
});

test("chatroster : tous les membres d'un groupe (pas les bots), « moi » et propriétaires, en mémoire 5 min", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const g = (i: number) => `8:orgid:00000000-0000-0000-0000-00000000000${i}`;
  let threadCalls = 0;
  p.setResponse((url: string, init?: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("/v1/threads/")) {
      threadCalls++;
      assert.ok(!init || !init.method || init.method === "GET", "lecture seule");
      return fakeResponse(JSON.stringify({ members: [
        { id: g(1), role: "Admin" }, { id: g(2), role: "User" }, { id: g(2), role: "User" }, { id: "28:bot", role: "User" }, { id: "javascript:x" },
      ] }));
    }
    if (url.includes("fetchShortProfile")) return fakeResponse(JSON.stringify({ value: [1, 2].map((i) => ({ mri: g(i), displayName: `Membre ${i}` })) }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatroster", { thread: "19:grp@thread.v2" })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.members.map((m: any) => [m.mri, m.name, m.admin]))), [[g(1), "Membre 1", true], [g(2), "Membre 2", false]]);
  assert.equal(threadCalls, 1);
  await p.run("chatroster", { thread: "19:grp@thread.v2" });
  assert.equal(threadCalls, 1);
  await p.run("chatroster", { thread: "19:grp@thread.v2", fresh: true });
  assert.equal(threadCalls, 2);
  // Un tête-à-tête ou un id forgé : rien n'est demandé au service.
  for (const thread of ["19:a_b@unq.gbl.spaces", "javascript:x", "19:x@thread.v2/../y"]) {
    assert.equal((await p.run("chatroster", { thread })).result.ok, false, thread);
  }
  assert.equal(threadCalls, 2);
});

test("chatactivity : le journal paginé avance même sur une page vide et permet un réessai", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const call = (id: string) => ({ id, properties: { "call-log": { callType: "twoParty" } } });
  const back = (time: number) => `https://other.invalid/ignored?startTime=${time}&syncState=fixture&unexpected=x`;
  let blocked = true;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    const u = new URL(url);
    assert.equal(u.hostname, "emea.ng.msg.teams.microsoft.com");
    assert.equal(decodeURIComponent(u.pathname), "/v1/users/ME/conversations/48:calllogs/messages");
    assert.equal(u.searchParams.get("pageSize"), "2");
    assert.equal(u.searchParams.has("unexpected"), false);
    const start = u.searchParams.get("startTime");
    if (start) assert.equal(u.searchParams.get("syncState"), "fixture");
    if (start === "20" && blocked) return fakeResponse("{}", { status: 403 });
    const body = start === "10" ? { messages: [call("3")] }
      : start === "20" ? { messages: [], _metadata: { backwardLink: back(10) } }
      : { messages: [call("5"), call("4")], _metadata: { backwardLink: back(20) } };
    return fakeResponse(JSON.stringify(body));
  });
  const read = async (args: object) => (await p.run("chatactivity", { history: true, ...args })).result;
  const first = await read({ limit: 2 });
  assert.equal(first.calls.length, 2);
  assert.match(first.next_cursor, /^[a-f0-9-]{36}$/);
  assert.equal((await read({ cursor: first.next_cursor })).ok, false);
  blocked = false;
  const second = await read({ cursor: first.next_cursor, limit: 100 });
  assert.equal(second.calls.length, 0);
  const last = await read({ cursor: second.next_cursor });
  assert.equal(last.calls[0].id, "3");
  assert.equal(last.next_cursor, null);
  assert.match((await read({ cursor: crypto.randomUUID() })).error, /inconnu ou expiré/);
});

test("chatactivity : mentions, réactions et appels lus dans 48:notifications et 48:calllogs", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const asked: string[] = [];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    asked.push(decodeURIComponent(new URL(url).pathname));
    if (url.includes("48%3Anotifications"))
      return fakeResponse(JSON.stringify({ messages: [
        // Charge en texte JSON, comme Teams l'envoie souvent.
        { id: "1", originalarrivaltime: "2026-11-20T10:00:00Z", properties: { activity: JSON.stringify({
          activityType: "mention", activityTimestamp: "2026-11-20T10:00:00Z", sourceUserImDisplayName: "Ana Lima",
          sourceThreadId: "19:abc@thread.v2", sourceThreadTopic: "Équipe", sourceMessageId: "1795777000000",
          activitySubtype: "person", sourceThreadRosterNonBotMemberCount: 6,
          messagePreview: "<p>@Toi tu peux &amp; regarder ?</p>" }) } },
        // Charge en objet, plus récente.
        { id: "2", properties: { activity: { activityType: "reactionInChat", activityTimestamp: "2026-11-21T09:00:00Z",
          sourceUserImDisplayName: "Marc", sourceThreadId: "javascript:alert(1)", sourceMessageId: "x1",
          activityContext: JSON.stringify({ reactionKey: "Heart", teamName: "<b>Interop</b>" }) } } },
        // Notification d'application (Graph) : pas de conversation, le nom de l'app.
        { id: "4", properties: { isread: "true", activity: { activityType: "msGraph", activityTimestamp: "2026-11-19T09:00:00Z",
          sourceUserImDisplayName: "Eva", activityContext: { appName: "Workday", reactionKey: "<img>" } } } },
        // Réaction comme Teams l'envoie : la clé est un nom de champ du contexte.
        { id: "5", properties: { isread: "True", activity: { activityType: "reactionInChat", activityTimestamp: "2026-11-18T09:00:00Z",
          sourceUserImDisplayName: "Zoé", activityContext: { ClumpType: "x", activityVersion: 2, location: "y", "yes-tone1": "1" } } } },
        { id: "3", properties: {} }, // sans charge : ignoré
      ] }));
    if (url.includes("48%3Acalllogs"))
      return fakeResponse(JSON.stringify({ messages: [
        { id: "9", properties: { "call-log": JSON.stringify({ callDirection: "incoming", callState: "missed", callType: "twoParty",
          startTime: "2026-11-21T08:00:00Z", originatorParticipant: { displayName: "Ana Lima" }, threadId: "19:x_y@unq.gbl.spaces" }) } },
        { id: "8", properties: { "call-log": { callDirection: "outgoing", callState: "accepted", startTime: "2026-11-19T08:00:00Z",
          connectTime: "2026-11-19T08:00:05Z", endTime: "2026-11-19T08:10:05Z", targetParticipant: { displayName: "Marc" } } } },
        // Sans nom dans la charge : demandé par l'identifiant de l'appelant.
        { id: "7", properties: { "call-log": { callDirection: "incoming", callState: "accepted", startTime: "2026-11-18T08:00:00Z",
          originator: "8:orgid:00000000-0000-0000-0000-000000000007" } } },
      ] }));
    if (url.includes("fetchShortProfile"))
      return fakeResponse(JSON.stringify({ value: [{ mri: "8:orgid:00000000-0000-0000-0000-000000000007", displayName: "Léa Roux" }] }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatactivity", { limit: 20 })).result;
  assert.equal(r.ok, true);
  // La conversation du flux est lue en plus, pour ses repères de lecture (§ 23).
  assert.deepEqual(asked.filter((u) => u.includes("/conversations/")).sort(), ["/v1/users/ME/conversations/48:calllogs/messages", "/v1/users/ME/conversations/48:notifications", "/v1/users/ME/conversations/48:notifications/messages"]);
  assert.deepEqual(JSON.parse(JSON.stringify(r.activity.map((a: any) => a.kind))), ["reaction", "mention", "other", "reaction"]); // plus récent d’abord
  const [reaction, mention, app, keyed] = r.activity;
  // La clé de réaction lue dans les noms de champs du contexte ; « isread » fait le lu / non lu.
  assert.equal(keyed.reaction, "yes-tone1");
  assert.deepEqual(JSON.parse(JSON.stringify(r.activity.map((a: any) => a.unread))), [true, true, false, false]);
  assert.equal(r.shape.activity_unread, 2);
  // Détails : sous-type, lieu lu dans l'id, membres, réaction et équipe du contexte, application.
  assert.equal(mention.subtype, "person");
  assert.equal(mention.place, "group");
  assert.equal(mention.members, 6);
  assert.equal(reaction.reaction, "heart");
  assert.equal(reaction.team, "Interop");
  assert.equal(reaction.place, "");
  assert.equal(app.place, "app");
  assert.equal(app.app, "Workday");
  assert.equal(app.reaction, "");
  assert.ok(r.shape.context_keys.includes("reactionKey"));
  assert.ok(!r.shape.context_keys.includes("Workday"));
  assert.equal(mention.from, "Ana Lima");
  assert.equal(mention.thread, "19:abc@thread.v2");
  assert.equal(mention.message, "1795777000000");
  assert.equal(mention.preview, "@Toi tu peux & regarder ?");
  assert.equal(reaction.thread, ""); // id inattendu : écarté
  assert.equal(reaction.message, "");
  assert.equal(r.calls[0].state, "missed");
  assert.equal(r.calls[0].id, "9");
  assert.equal(r.calls[0].with, "Ana Lima");
  assert.equal(r.calls[1].direction, "outgoing");
  assert.equal(r.calls[1].duration_s, 600);
  assert.equal(r.calls[2].with, "Léa Roux");
  assert.equal(r.calls[2].other, undefined); // l'identifiant ne sort pas
  // La forme ne donne que des noms de champs.
  assert.ok(r.shape.activity_keys.includes("activityType"));
  assert.ok(!JSON.stringify(r.shape).includes("Ana"));
});

test("chatsvc sans jeton Teams observé : étape « bearer », aucun appel réseau", async () => {
  const p = teamsPage();
  const before = p.fetchCalls.length;
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.stage, "bearer");
  assert.equal(p.fetchCalls.length, before);
});

test("chatsvc : authz refusé remonte l'étape et le statut, sans corps", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse(fakeResponse('{"error":"SECRET-DETAIL"}', { status: 403 }));
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.stage, "authz");
  assert.equal(r.result.status, 403);
  assert.ok(!/SECRET-DETAIL/.test(JSON.stringify(r)));
});


// --- Jeton middletier : échéance, et frein des réessais authz --------------------------
// Un bearer JWT factice : seule la charge (exp, aud) compte, la signature est fausse.
const mtJwt = (expSeconds: number, aud = "https://api.spaces.skype.com", tag = "X") => {
  const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `Bearer ${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + expSeconds, aud, tag })}.SIG-${tag}`;
};
const teamsCall = async (p: any, path: string, token: string) => {
  await p.ctx.window.fetch(`https://teams.cloud.microsoft${path}`, { headers: { authorization: token } });
  await new Promise((r) => setImmediate(r));
};

test("jeton middletier : un jeton expiré n'est jamais rejoué, même capturé en dernier", async () => {
  const p = teamsPage();
  const fresh = mtJwt(3600, undefined, "FRESH");
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", fresh);
  // Nos propres appels (ou un vieux) repassent par le hook avec un jeton expiré, PLUS récemment.
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/fetchShortProfile", mtJwt(-600, undefined, "STALE"));
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"conversations":[]}')));
  const before = p.fetchCalls.length;
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, true);
  assert.equal(p.fetchCalls[before].init.headers.Authorization, fresh);
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.mt_token.state, "valid");
  assert.ok(diag.mt_token.expires_in_s > 3000 && diag.mt_token.expires_in_s <= 3600, String(diag.mt_token.expires_in_s));
  assert.ok(!/FRESH|STALE|SIG-/.test(JSON.stringify(diag)), "jeton dans diagnose");
});

test("jeton middletier : l'audience du service de chat passe avant une autre, plus tardive", async () => {
  const p = teamsPage();
  const chat = mtJwt(1800, "https://api.spaces.skype.com", "CHAT");
  await teamsCall(p, "/api/mt/part/emea-03/beta/sharepoint/sites/validSites", mtJwt(7200, "https://other.example", "OTHER"));
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", chat);
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"conversations":[]}')));
  const before = p.fetchCalls.length;
  await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(p.fetchCalls[before].init.headers.Authorization, chat);
});

test("jeton middletier tous expirés : aucun appel authz, réponse immédiate, état « expired »", async () => {
  const p = teamsPage();
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(-60, undefined, "OLD"));
  const before = p.fetchCalls.length;
  const t0 = Date.now();
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.ok(Date.now() - t0 < 1000, "attente inutile d'un jeton");
  assert.equal(r.result.ok, false);
  assert.equal(r.result.stage, "bearer");
  assert.match(r.result.error, /expiré/);
  assert.equal(p.fetchCalls.length, before);
  assert.equal((await p.run("diagnose")).result.mt_token.state, "expired");
});

test("authz refusé : pas de nouvel échange tant que le jeton est le même, un nouveau jeton lève le frein", async () => {
  const p = teamsPage();
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(3600, undefined, "A"));
  let authz = 0;
  let accept = false;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) {
      authz++;
      return accept ? fakeResponse(AUTHZ_BODY) : fakeResponse("{}", { status: 401 });
    }
    return fakeResponse('{"conversations":[]}');
  });
  for (let i = 0; i < 5; i++) {
    const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
    assert.equal(r.result.ok, false);
    assert.equal(r.result.stage, "authz");
  }
  assert.equal(authz, 1); // un seul échange refusé, pas cinq
  // Teams pose un nouveau jeton : on réessaie aussitôt.
  accept = true;
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(3700, undefined, "B"));
  const ok = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(ok.result.ok, true);
  assert.equal(authz, 2);
});

// La page au repos, jeton expiré : horloge avancée, liste visible, sessionStorage et reload simulés.
const idlePage = async () => {
  const p = teamsPage();
  let offset = 0;
  const RealDate = Date;
  p.ctx.Date = class extends RealDate {
    static now() {
      return RealDate.now() + offset;
    }
  };
  const store = new Map<string, string>();
  p.ctx.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)) };
  let reloads = 0;
  p.ctx.location.reload = () => reloads++;
  p.ctx.document.querySelector = (sel: string) => (sel === '[role="tree"]' ? {} : null);
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(-60, undefined, "OLD"));
  return {
    p,
    store,
    reloads: () => reloads,
    advance: (ms: number) => (offset += ms),
    tick: () => p.ticks.splice(0).forEach((fn) => fn()),
  };
};

test("jeton expiré et voulu : la page se recharge au repos, une fois par 30 min au plus", async () => {
  const page = await idlePage();
  await page.p.run("chatsvc", { path: "/v1/users/ME/conversations" }); // un appel en a voulu un
  page.tick(); // fin d'opération à l'instant : pas encore
  assert.equal(page.reloads(), 0);
  page.advance(16000);
  page.tick();
  assert.equal(page.reloads(), 1);
  assert.ok(page.store.get("trame.tokenReload"));
  // Après le rechargement (même sessionStorage), pas de nouveau rechargement avant 30 min.
  const again = await idlePage();
  again.store.set("trame.tokenReload", String(Date.now()));
  await again.p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  again.advance(16000);
  again.tick();
  assert.equal(again.reloads(), 0);
});

test("jeton expiré mais personne ne l'a voulu, ou liste absente : aucun rechargement", async () => {
  const idle = await idlePage();
  idle.advance(16000);
  idle.tick();
  assert.equal(idle.reloads(), 0); // aucun appel n'a demandé le jeton
  const login = await idlePage();
  await login.p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  login.p.ctx.document.querySelector = () => null; // écran de connexion : pas de liste
  login.advance(16000);
  login.tick();
  assert.equal(login.reloads(), 0);
});

test("webfetch signé : un jeton expiré de l'endpoint cède la place au jeton valide de l'hôte", async () => {
  const p = teamsPage();
  const fresh = mtJwt(3600, undefined, "HOSTFRESH");
  await teamsCall(p, "/api/mt/part/emea-03/beta/me/settings/42", mtJwt(-600, undefined, "PATHOLD"));
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", fresh);
  const before = p.fetchCalls.length;
  await p.run("webfetch", { url: "https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/settings/42", method: "GET", sign: true });
  assert.equal(p.fetchCalls[before].init.headers.Authorization, fresh);
});

// --- Lecture d'un fil par le service de chat (op chatread) -----------------------------
const msg = (id: number, text: string, extra: any = {}) => ({
  id: String(id),
  messagetype: "RichText/Html",
  imdisplayname: "Ana Martin",
  originalarrivaltime: new Date(id).toISOString(),
  content: `<p>${text}</p>`,
  properties: {},
  ...extra,
});

test("chatread lit le fil page par page, du plus ancien au plus récent, sans jeton dans la réponse", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const T = Date.UTC(2026, 10, 27, 9, 0);
  const pages = [
    { messages: [msg(T + 5000, "cinq"), msg(T + 4000, "quatre"), msg(T + 3500, "", { messagetype: "ThreadActivity/AddMember" })],
      _metadata: { backwardLink: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/19%3Aa%40thread.v2/messages?startTime=1&syncState=abc&pageSize=50&view=msnp24Equivalent&evil=1" } },
    { messages: [msg(T + 3000, "trois"), msg(T + 2000, "deux")], _metadata: {} },
  ];
  let n = 0;
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse(JSON.stringify(pages[n++]))));
  const before = p.fetchCalls.length;
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 3 });
  assert.equal(r.result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.result.messages.map((m: any) => m.text))), ["trois", "quatre", "cinq"]);
  assert.equal(r.result.top, false); // « deux » existe encore plus haut
  const urls = p.fetchCalls.slice(before).map((c) => c.url).filter((u) => !u.includes("/authsvc/"));
  assert.equal(urls.length, 2);
  // Page précédente : seuls les paramètres permis du lien de Teams sont repris.
  assert.ok(urls[1].includes("syncState=abc") && !urls[1].includes("evil"), urls[1]);
  assert.ok(!/SKYPE-CHAT-SECRET|MT-SECRET/.test(JSON.stringify(r)));
});

test("chatread avec since : s'arrête au premier message plus ancien et ne garde que les plus récents", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const T = Date.UTC(2026, 10, 27, 9, 0);
  const page = { messages: [msg(T + 3000, "après"), msg(T + 1000, "avant")],
    _metadata: { backwardLink: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/x/messages?syncState=z" } };
  let chatCalls = 0;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    chatCalls++;
    return fakeResponse(JSON.stringify(page));
  });
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 30, since: T + 2000 });
  assert.deepEqual(JSON.parse(JSON.stringify(r.result.messages.map((m: any) => m.text))), ["après"]);
  assert.equal(chatCalls, 1); // pas besoin de remonter plus loin
});

// Teams sert une image depuis la région de son auteur : `de-prod` alors que Teams n'a signé
// ici que `eu-prod`. Demandée sans jeton, elle revenait en 401 et le fil montrait une puce « Image ».
const IMG_EU = "https://eu-prod.asyncgw.teams.microsoft.com/v1/objects/0-weu-1/views/imgo";
const IMG_DE = "https://de-prod.asyncgw.teams.microsoft.com/v1/objects/0-dec-2/views/imgpsh_fullsize";
const readImage = async (accept: (authorization: string) => number, euToken: string | null = "Bearer EU-SECRET") => {
  const p = teamsPage();
  await withTeamsBearer(p);
  if (euToken) await p.ctx.window.fetch(IMG_EU, { headers: { authorization: euToken } });
  await new Promise((r) => setImmediate(r));
  p.ctx.createImageBitmap = async () => ({ width: 1600, height: 400 });
  p.ctx.document.createElement = () => ({ getContext: () => ({ drawImage: () => {} }), toDataURL: () => "data:image/jpeg;base64,AAAA" });
  const T = Date.UTC(2026, 11, 22, 9, 25);
  const content = `<p>deux captures</p><p><img itemtype="http://schema.skype.com/AMSImage" src="${IMG_DE}"></p>`;
  const tried: string[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url !== IMG_DE) return fakeResponse(JSON.stringify({ messages: [msg(T, "", { content })], _metadata: {} }));
    const authorization = String(init?.headers?.Authorization || "");
    tried.push(authorization);
    const status = accept(authorization);
    return { ...fakeResponse("", { status, contentType: "image/png" }), blob: async () => ({ type: "image/png", size: 10 }) };
  });
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 5 });
  const diag = await p.run("diagnose");
  assert.ok(!/EU-SECRET|SKYPE-CHAT-SECRET/.test(JSON.stringify([r, diag])), "jeton dans une réponse au moteur");
  return { image: r.result.messages[0].images[0], tried };
};

test("chatread : l'image d'une autre région est signée avec le jeton que Teams pose sur le même service", async () => {
  const { image, tried } = await readImage((a) => (a === "Bearer EU-SECRET" ? 200 : 401));
  assert.deepEqual(tried, ["Bearer EU-SECRET"]);
  assert.equal(image.data, "data:image/jpeg;base64,AAAA");
});

test("chatread : jeton de l'autre région refusé, expiré ou absent, le jeton du chat prend le relais", async () => {
  const chat = "skype_token SKYPE-CHAT-SECRET";
  const accept = (a: string) => (a === chat ? 200 : 401);
  const refused = await readImage(accept);
  assert.deepEqual(refused.tried, ["Bearer EU-SECRET", chat]);
  assert.ok(refused.image.data);
  assert.deepEqual((await readImage(accept, mtJwt(-600, undefined, "EU-SECRET"))).tried, [chat]);
  assert.deepEqual((await readImage(accept, null)).tried, [chat]);
});

test("chatread : une image introuvable n'est pas redemandée avec d'autres jetons et reste une puce", async () => {
  const { image, tried } = await readImage(() => 404);
  assert.equal(tried.length, 1);
  assert.equal(image.data, null);
});

test("chatread remonte l'échec du service pour que le moteur lise la page", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse("{}", { status: 403 })));
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 10 });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.status, 403);
});

test("chatread : qui a réagi, nommé par les auteurs du fil puis le middletier, sans mri en sortie", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const T = Date.UTC(2026, 10, 30, 8, 0);
  const u = (i: number) => `8:orgid:00000000-0000-0000-0000-0000000000a${i}`;
  const emotions = JSON.stringify([
    { key: "surprised", users: [1, 2, 3].map((i) => ({ mri: u(i), time: T })) },
    { key: "like", users: [{ mri: u(9), time: T }] },
  ]);
  const page = { messages: [
    msg(T + 2000, "off today", { properties: { emotions } }),
    msg(T + 1000, "bonjour", { imdisplayname: "Gilles Hortion", from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${u(2)}` }),
  ], _metadata: {} };
  const asked: string[][] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_BODY);
    if (url.includes("fetchShortProfile")) {
      asked.push(JSON.parse(init.body));
      return fakeResponse(JSON.stringify({ value: [{ mri: u(1), displayName: "Santiago Monteagudo" }, { mri: u(3), displayName: "Marion Guernoté" }] }));
    }
    return fakeResponse(JSON.stringify(page));
  });
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 10 });
  const off = r.result.messages.find((m: any) => m.text === "off today");
  assert.deepEqual(JSON.parse(JSON.stringify(off.reactionCounts)), [
    { key: "surprised", count: 3, mine: false, people: ["Santiago Monteagudo", "Gilles Hortion", "Marion Guernoté"] },
    { key: "like", count: 1, mine: false, people: [] },
  ]);
  // Gilles est connu par son message : seuls les autres sont demandés au middletier.
  assert.ok(asked.length >= 1 && !asked.flat().includes(u(2)), JSON.stringify(asked));
  assert.ok(!JSON.stringify(r.result).includes("0000000000a"));
});

test("chatread : une vidéo jointe porte kind « video », un document non", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const T = Date.UTC(2026, 10, 27, 9, 0);
  const files = JSON.stringify([
    { fileName: "demo.mp4", fileType: "mp4", objectUrl: "https://example-my.sharepoint.com/personal/a/Documents/demo.mp4" },
    { fileName: "notes.pdf", fileType: "pdf", objectUrl: "https://example-my.sharepoint.com/personal/a/Documents/notes.pdf" },
  ]);
  const page = { messages: [msg(T, "", { properties: { files } })], _metadata: {} };
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse(JSON.stringify(page))));
  const r = await p.run("chatread", { thread: "19:a@thread.v2", last: 5 });
  assert.deepEqual(JSON.parse(JSON.stringify(r.result.messages[0].files)), [
    { name: "demo.mp4", url: "https://example-my.sharepoint.com/personal/a/Documents/demo.mp4", kind: "video" },
    { name: "notes.pdf", url: "https://example-my.sharepoint.com/personal/a/Documents/notes.pdf" },
  ]);
});

// --- Lien de téléchargement d'un fichier joint (op filelink) ---------------------------
const SHARE = "https://example-my.sharepoint.com/:v:/g/personal/a/IQAxDemo";
// Teams appelle lui-même Graph pour l'aperçu d'un fichier : c'est là que la page apprend l'auth.
const withGraphBearer = async (p: any) => {
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/shares/u!x/driveItem/preview", {
    method: "POST",
    headers: { authorization: "Bearer GRAPH-SECRET" },
  });
  await new Promise((r) => setImmediate(r));
};

test("filelink sans auth Graph : no_auth, sans appeler Graph", async () => {
  const p = teamsPage();
  const before = p.fetchCalls.length;
  const r = await p.run("filelink", { url: SHARE });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.reason, "no_auth");
  assert.equal(p.fetchCalls.length, before);
});

test("filelink : le jeton MSAL de la page suffit, Teams n'a jamais appelé Graph", async () => {
  const p = teamsPage();
  const home = "u.t";
  const entry = { credentialType: "AccessToken", homeAccountId: home, realm: "t", tokenType: "Bearer", secret: "MSAL-SECRET",
    target: "https://graph.microsoft.com/Files.ReadWrite.All", expiresOn: String(Math.floor(Date.now() / 1000) + 3600) };
  p.ctx.localStorage = { length: 1, key: () => "at", getItem: () => JSON.stringify(entry) };
  const download = "https://example-my.sharepoint.com/personal/a/_layouts/15/download.aspx?UniqueId=1&tempauth=T";
  p.setResponse(fakeResponse(JSON.stringify({ name: "proto.html", size: 9, "@microsoft.graph.downloadUrl": download })));
  const r = await p.run("filelink", { url: SHARE });
  assert.equal(r.result.url, download);
  const call = p.fetchCalls.at(-1)!;
  assert.equal(call.init.headers.Authorization, "Bearer MSAL-SECRET");
  assert.equal(call.init.credentials, "omit");
  assert.ok(!JSON.stringify(r).includes("MSAL-SECRET"));
});

test("filelink refuse un lien hors SharePoint / OneDrive sans appel réseau", async () => {
  const p = teamsPage();
  await withGraphBearer(p);
  const before = p.fetchCalls.length;
  for (const url of ["https://evil.example.com/x.mp4", "http://example-my.sharepoint.com/x", "https://sharepoint.com.evil.com/x"]) {
    const r = await p.run("filelink", { url });
    assert.equal(r.result.ok, false, url);
  }
  assert.equal(p.fetchCalls.length, before);
});

test("filelink : Graph signé sans cookies, seule l'adresse pré-signée sort de la page", async () => {
  const p = teamsPage();
  await withGraphBearer(p);
  const download = "https://example-my.sharepoint.com/personal/a/_layouts/15/download.aspx?UniqueId=1&tempauth=T";
  p.setResponse(fakeResponse(JSON.stringify({ name: "demo.mp4", size: 2048, file: { mimeType: "video/mp4" }, "@microsoft.graph.downloadUrl": download })));
  const before = p.fetchCalls.length;
  const r = await p.run("filelink", { url: SHARE });
  assert.deepEqual(JSON.parse(JSON.stringify(r.result)), { ok: true, name: "demo.mp4", size: 2048, mime: "video/mp4", url: download });
  const call = p.fetchCalls.slice(before)[0];
  const share = "u!" + Buffer.from(SHARE).toString("base64").replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
  assert.equal(call.url, `https://graph.microsoft.com/v1.0/shares/${share}/driveItem`);
  assert.equal(call.init.credentials, "omit"); // Graph refuse un appel avec cookies (CORS)
  assert.equal(call.init.headers.Authorization, "Bearer GRAPH-SECRET");
  assert.ok(!JSON.stringify(r).includes("GRAPH-SECRET"));
});

test("chatread puis filelink : adresse directe refusée, le lien de partage du message prend le relais", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await withGraphBearer(p);
  const direct = "https://example-my.sharepoint.com/personal/a/Documents/proto.html";
  const files = JSON.stringify([{ fileName: "proto.html", fileType: "html", objectUrl: direct, fileInfo: { shareUrl: SHARE } }]);
  const page = { messages: [msg(Date.UTC(2026, 10, 27, 9, 0), "", { properties: { files } })], _metadata: {} };
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse(JSON.stringify(page))));
  const read = await p.run("chatread", { thread: "19:a@thread.v2", last: 5 });
  const [file] = JSON.parse(JSON.stringify(read.result.messages[0].files));
  assert.deepEqual(file, { name: "proto.html", url: direct, share: SHARE });

  const id = (u: string) => "u!" + Buffer.from(u).toString("base64url");
  const download = "https://example-my.sharepoint.com/personal/a/_layouts/15/download.aspx?UniqueId=1&tempauth=T";
  p.setResponse((url: string) =>
    url.includes(id(SHARE)) ? fakeResponse(JSON.stringify({ name: "proto.html", size: 9, "@microsoft.graph.downloadUrl": download })) : fakeResponse("{}", { status: 403 })
  );
  const r = await p.run("filelink", { url: file.url, share: file.share });
  assert.equal(r.result.url, download);
  assert.equal(p.fetchCalls.at(-1).init.headers.Prefer, "redeemSharingLinkIfNecessary");
});

test("filelink refuse une adresse de téléchargement hors SharePoint", async () => {
  const p = teamsPage();
  await withGraphBearer(p);
  p.setResponse(fakeResponse(JSON.stringify({ name: "x.mp4", "@microsoft.graph.downloadUrl": "https://evil.example.com/x.mp4" })));
  const r = await p.run("filelink", { url: SHARE });
  assert.equal(r.result.ok, false);
  assert.ok(!JSON.stringify(r).includes("evil.example.com"));
});

// --- Liste des conversations par le service de chat (op chatlist) ------------------------
const ME_GUID = "11111111-2222-3333-4444-555555555555";
const OTHER_GUID = "99999999-8888-7777-6666-555555555555";
// Jeton du chat au format JWT : la page y lit seulement l'identifiant (skypeid).
const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;
const AUTHZ_ME = JSON.stringify({
  tokens: { skypeToken: jwt({ skypeid: `orgid:${ME_GUID}` }), expiresIn: 86400 },
  region: "emea",
  regionGtms: { chatService: "https://emea.ng.msg.teams.microsoft.com" },
});
const conv = (id: string, extra: any = {}) => ({ id, properties: {}, threadProperties: {}, ...extra });

test("chatlist : une ligne par conversation, nom du tête-à-tête demandé au middletier, sans jeton", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const dm = `19:${ME_GUID}_${OTHER_GUID}@unq.gbl.spaces`;
  const list = {
    conversations: [
      conv("19:grp@thread.v2", {
        threadProperties: { topic: "Projet X" },
        properties: { consumptionhorizon: "1795777000000;1795777000001;abc" },
        lastMessage: { id: "1795777000500", messagetype: "RichText/Html", imdisplayname: "Paul Durand",
          from: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:paul",
          originalarrivaltime: new Date(1795777000500).toISOString(), content: "<p>On décale à <b>15 h</b></p>" },
      }),
      conv(dm, { lastMessage: { id: "1795777000600", messagetype: "Text", imdisplayname: "Ana", content: "salut",
        from: `8:orgid:${OTHER_GUID}`, originalarrivaltime: new Date(1795777000600).toISOString() } }),
      conv("48:notes"),
      conv("19:meeting_abc@thread.v2", { threadProperties: { topic: "Point hebdo", productThreadType: "Meeting" } }),
    ],
    _metadata: { syncState: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations?syncState=NEXT123&view=msnp24Equivalent" },
  };
  const profileCalls: any[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_ME);
    if (url.includes("fetchShortProfile")) {
      profileCalls.push({ url, init });
      return fakeResponse(JSON.stringify({ value: [{ mri: `8:orgid:${OTHER_GUID}`, displayName: "Ana Martin" }] }));
    }
    return fakeResponse(JSON.stringify(list));
  });
  const r = (await p.run("chatlist", {})).result;
  assert.equal(r.ok, true);
  assert.equal(r.sync, "NEXT123");
  assert.equal(r.me, `8:orgid:${ME_GUID}`);
  const by = Object.fromEntries(r.rows.map((x: any) => [x.id, x]));
  assert.equal(by["19:grp@thread.v2"].kind, "group");
  assert.equal(by["19:grp@thread.v2"].name, "Projet X");
  assert.equal(by["19:grp@thread.v2"].horizon, 1795777000000);
  assert.equal(by["19:grp@thread.v2"].last.text, "On décale à 15 h");
  assert.equal(by["19:grp@thread.v2"].last.from, "8:orgid:paul");
  assert.equal(by[dm].kind, "dm");
  assert.equal(by[dm].other, `8:orgid:${OTHER_GUID}`);
  assert.equal(by[dm].name, "Ana Martin");
  assert.equal(by["48:notes"].kind, "self");
  assert.equal(by["19:meeting_abc@thread.v2"].kind, "meeting");
  // Profils : middletier du locataire, bearer de Teams, seulement l'autre personne.
  assert.equal(profileCalls.length, 1);
  assert.ok(profileCalls[0].url.startsWith("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/fetchShortProfile?"));
  assert.equal(profileCalls[0].init.headers.Authorization, "Bearer MT-SECRET");
  assert.deepEqual(JSON.parse(profileCalls[0].init.body), [`8:orgid:${OTHER_GUID}`]);
  assert.ok(!/MT-SECRET|skypeid|x\.ey/.test(JSON.stringify(r)), "jeton renvoyé au moteur");
});

test("chatlist incrémental : seulement le syncState, une seule page, noms déjà connus non redemandés", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls: string[] = [];
  p.setResponse((url: string) => {
    calls.push(url);
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_ME);
    return fakeResponse(JSON.stringify({ conversations: [conv("19:grp@thread.v2")], _metadata: { syncState: "https://x.teams.microsoft.com/v1?syncState=N2" } }));
  });
  const r = (await p.run("chatlist", { sync: "NEXT123" })).result;
  assert.equal(r.full, false);
  assert.equal(r.sync, "N2");
  const chat = calls.filter((u) => u.includes("/conversations"));
  assert.equal(chat.length, 1);
  assert.ok(chat[0].includes("syncState=NEXT123") && !chat[0].includes("pageSize"), chat[0]);
  assert.equal(calls.filter((u) => u.includes("fetchShortProfile")).length, 0);
});


// --- Gestes sur le service de chat (op chatgesture) ----------------------------------------
const GROUP_ID = "19:grp@thread.v2";
const MY_MRI = `8:orgid:${ME_GUID}`;
const AUTHZ_TWO = JSON.stringify({
  tokens: { skypeToken: jwt({ skypeid: `orgid:${ME_GUID}` }), expiresIn: 86400 },
  region: "emea",
  regionGtms: { chatService: "https://emea.ng.msg.teams.microsoft.com", chatServiceAfd: "https://teams.microsoft.com/api/chatsvc/emea" },
});
const msgRaw = (id: string, extra: any = {}) => ({
  id,
  messagetype: "RichText/Html",
  imdisplayname: "Ana Martin",
  from: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:ana",
  originalarrivaltime: new Date(Number(id)).toISOString(),
  content: "<p>Bonjour à tous</p>",
  properties: {},
  ...extra,
});
// Un faux service de chat : messages en mémoire, écritures appliquées, appels notés.
const chatServer = (p: any, messages: Record<string, any>, conv: any = {}) => {
  const writes: Array<{ url: string; method: string; body: any }> = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes("fetchShortProfile")) return fakeResponse(JSON.stringify({ value: [{ mri: MY_MRI, displayName: "Damien B" }] }));
    const method = (init && init.method) || "GET";
    const body = init && init.body ? JSON.parse(init.body) : null;
    if (method !== "GET") writes.push({ url, method, body });
    const m = /\/messages\/(\d+)/.exec(url);
    if (method === "PUT" && url.includes("name=emotions") && m) {
      const raw = messages[m[1]];
      raw.properties.emotions = [{ key: body.emotions.key, users: [{ mri: MY_MRI, time: body.emotions.value }] }];
      return fakeResponse("", { status: 200 });
    }
    if (method === "DELETE" && url.includes("name=emotions") && m) {
      const raw = messages[m[1]];
      raw.properties.emotions = (raw.properties.emotions || []).filter((e: any) => e.key !== body.emotions.key);
      return fakeResponse("", { status: 200 });
    }
    if (method === "PUT" && m && !url.includes("?")) {
      if (!conv.ignoreEdits) {
        messages[m[1]].content = conv.dropEditQuote ? body.content.replace(/<blockquote[\s\S]*?<\/blockquote>/i, "") : body.content;
        Object.assign(messages[m[1]].properties, body.properties, { edittime: String(Date.now()) });
      }
      return fakeResponse("", { status: 200 });
    }
    if (method === "DELETE" && m) {
      if (!conv.ignoreDeletes) messages[m[1]].properties.deletetime = String(Date.now());
      return fakeResponse("", { status: 200 });
    }
    if (method === "PUT" && url.includes("name=consumptionhorizon")) {
      conv.properties = { consumptionhorizon: body.consumptionhorizon };
      return fakeResponse("", { status: 200 });
    }
    if (method === "POST" && url.endsWith("/messages")) {
      const id = String(1795777999000 + Object.keys(messages).length);
      messages[id] = msgRaw(id, { clientmessageid: body.clientmessageid, from: MY_MRI, content: conv.replaceSendText || body.content, properties: { ...(body.properties || {}) } });
      return fakeResponse(JSON.stringify({ OriginalArrivalTime: Number(id) }), { status: 201 });
    }
    if (m) return messages[m[1]] ? fakeResponse(JSON.stringify(messages[m[1]])) : fakeResponse("{}", { status: 404 });
    if (url.includes("/messages")) return fakeResponse(JSON.stringify({ messages: Object.values(messages).reverse() }));
    return fakeResponse(JSON.stringify({ id: GROUP_ID, ...conv }));
  });
  return writes;
};

test("chatgesture react : vérifie le message vu, pose la réaction, la prouve en relisant", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = { "1795777000001": msgRaw("1795777000001") };
  const writes = chatServer(p, messages);
  const ref = { id: "1795777000001", sender: "Ana Martin", text: "Bonjour à tous" };
  const r = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like" })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, "PUT");
  assert.ok(writes[0].url.endsWith(`/v1/users/ME/conversations/${encodeURIComponent(GROUP_ID)}/messages/1795777000001/properties?name=emotions`));
  assert.equal(writes[0].body.emotions.key, "like");
  // Déjà posée : rien n'est réécrit.
  const again = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like" })).result;
  assert.equal(again.already, true);
  assert.equal(writes.length, 1);
});

test("chatgesture react remove : retire MA réaction, prouvé à la relecture, jamais une bascule", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = { "1795777000001": msgRaw("1795777000001") };
  const writes = chatServer(p, messages);
  const ref = { id: "1795777000001", sender: "Ana Martin", text: "Bonjour à tous" };
  // Pas encore posée : rien à retirer, aucun appel.
  const none = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like", remove: true })).result;
  assert.equal(none.already, true);
  assert.equal(writes.length, 0);
  await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like" });
  const r = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like", remove: true })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].method, "DELETE");
  assert.ok(writes[1].url.endsWith(`/v1/users/ME/conversations/${encodeURIComponent(GROUP_ID)}/messages/1795777000001/properties?name=emotions`));
  assert.deepEqual(writes[1].body, { emotions: { key: "like" } });
  assert.equal(messages["1795777000001"].properties.deletetime, undefined); // le message, lui, reste
  // Retirer à nouveau : déjà fait, rien n'est réécrit (et surtout pas reposé).
  const again = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "like", remove: true })).result;
  assert.equal(again.already, true);
  assert.equal(writes.length, 2);
});

test("chatgesture : un message différent de celui affiché n'est jamais touché", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const writes = chatServer(p, { "1795777000001": msgRaw("1795777000001") });
  for (const ref of [
    { id: "1795777000001", sender: "Paul Durand", text: "Bonjour à tous" },
    { id: "1795777000001", sender: "Ana Martin", text: "Autre chose" },
    { id: "", sender: "Ana Martin", text: "Bonjour à tous" },
  ]) {
    const r = (await p.run("chatgesture", { kind: "react", thread: GROUP_ID, message: ref, reaction: "heart" })).result;
    assert.equal(r.ok, false);
    assert.equal(r.attempted, false); // la page peut refaire le geste en vérifiant à son tour
  }
  assert.equal(writes.length, 0);
});

test("chatgesture delete : seulement un de MES messages, prouvé supprimé", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001"),
    "1795777000002": msgRaw("1795777000002", { from: MY_MRI, imdisplayname: "Damien B", content: "<p>Je regarde</p>" }),
  };
  const writes = chatServer(p, messages);
  const notMine = (await p.run("chatgesture", { kind: "delete", thread: GROUP_ID, message: { id: "1795777000001", sender: "Ana Martin", text: "Bonjour à tous" } })).result;
  assert.equal(notMine.ok, false);
  assert.equal(notMine.attempted, false);
  assert.equal(writes.length, 0);
  const mine = (await p.run("chatgesture", { kind: "delete", thread: GROUP_ID, message: { id: "1795777000002", sender: "Damien B", text: "Je regarde" } })).result;
  assert.equal(mine.ok, true);
  assert.equal(writes[0].method, "DELETE");
  assert.ok(writes[0].url.endsWith("/messages/1795777000002?behavior=softDelete"));
});

test("chatgesture edit : seulement un de MES messages, nouveau texte prouvé et marqué modifié", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001"),
    "1795777000002": msgRaw("1795777000002", { from: MY_MRI, imdisplayname: "Alex Moreau", content: "<p>Je regarde</p>" }),
  };
  const writes = chatServer(p, messages);
  const theirs = { id: "1795777000001", sender: "Ana Martin", text: "Bonjour" };
  const notMine = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: theirs, text: "Salut" })).result;
  assert.equal(notMine.ok, false);
  assert.equal(writes.length, 0);
  const ref = { id: "1795777000002", sender: "Alex Moreau", text: "Je regarde" };
  const mine = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: ref, text: "Je regarde <ça>\nhttps://ex.test/a" })).result;
  assert.equal(mine.ok, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, "PUT");
  assert.ok(writes[0].url.endsWith(`/conversations/${encodeURIComponent(GROUP_ID)}/messages/1795777000002`));
  // HTML du composeur : échappé, une ligne par paragraphe, lien cliquable.
  assert.match(writes[0].body.content, /^<p>Je regarde &lt;ça&gt;<\/p><p><a href="https:\/\/ex.test\/a"/);
  assert.equal(writes[0].body.messagetype, "RichText/Html");
  // Même texte qu'affiché : rien n'est réécrit.
  const same = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: { ...ref, text: "Je regarde <ça>\nhttps://ex.test/a" }, text: "Je regarde <ça>\nhttps://ex.test/a" })).result;
  assert.equal(same.already, true);
  assert.equal(writes.length, 1);
});

test("chatgesture edit : message avec aperçu de lien modifiable, l'aperçu gardé tant que l'adresse reste", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const url = "https://www.githubstatus.com/";
  const links = JSON.stringify([{ url, preview: { title: "GitHub Status" }, previewenabled: true }]);
  const messages: any = {
    "1795777000002": msgRaw("1795777000002", {
      from: MY_MRI,
      imdisplayname: "Alex Moreau",
      content: `<p><a href="${url}">${url}</a></p>`,
      properties: { links, custom: "gardé" },
    }),
  };
  const writes = chatServer(p, messages);
  const ref = { id: "1795777000002", sender: "Alex Moreau", text: url };
  const kept = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: ref, text: `Panne en cours : ${url}` })).result;
  assert.equal(kept.ok, true);
  assert.deepEqual(JSON.parse(writes[0].body.properties.links), JSON.parse(links));
  const gone = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: { ...ref, text: `Panne en cours : ${url}` }, text: "C'est réglé" })).result;
  assert.equal(gone.ok, true);
  assert.deepEqual(JSON.parse(writes[1].body.properties.links), []);
});

test("chatgesture edit : conserve le bloc de citation d'origine, même si le message cité est absent", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const id = "1795777000002";
  const quote = [
    '<blockquote itemscope itemid="1795777000001" itemtype="http://schema.skype.com/Reply">',
    '<strong itemprop="mri" itemid="8:orgid:ana">Ana &amp; Luc</strong>',
    '<span itemprop="time" itemid="1795777000001"></span>',
    '<p itemprop="preview">Tu confirmes ? &gt; 2</p></blockquote>',
  ].join("\r\n");
  const messages = { [id]: msgRaw(id, { from: MY_MRI, imdisplayname: "Alex Moreau", content: `<div>${quote}<p>Desole</p></div>` }) };
  const service = { dropEditQuote: false };
  const writes = chatServer(p, messages, service);
  const message = { id, sender: "Alex Moreau", text: "Desole" };
  const edit = (text: string) => p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message, text });
  assert.equal((await edit("Désolé")).result.ok, true);
  assert.equal(writes[0].body.content, `${quote}<p>Désolé</p>`);
  assert.equal(messages[id].content, writes[0].body.content);

  // Si la relecture voit uniquement le nouveau texte, le service n'a pas confirmé la citation.
  service.dropEditQuote = true;
  message.text = "Désolé";
  const lost = (await edit("Je confirme")).result;
  assert.equal(lost.ok, false);
  assert.equal(lost.uncertain, true);
  assert.equal(writes.length, 2);
});

test("chatgesture edit : message riche ou texte vide refusés pour de bon, sans repli sur la page", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const files = JSON.stringify([{ fileName: "plan.pdf", objectUrl: "https://ex.sharepoint.com/plan.pdf" }]);
  const messages: any = {
    "1795777000002": msgRaw("1795777000002", { from: MY_MRI, imdisplayname: "Alex Moreau", content: "<p>Le plan</p>", properties: { files } }),
  };
  const writes = chatServer(p, messages);
  const ref = { id: "1795777000002", sender: "Alex Moreau", text: "Le plan" };
  const rich = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: ref, text: "Le nouveau plan" })).result;
  assert.equal(rich.ok, false);
  assert.equal(rich.attempted, true);
  assert.equal(rich.refused, true);
  const empty = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: ref, text: "   " })).result;
  assert.equal(empty.ok, false);
  assert.equal(empty.refused, true);
  assert.equal(writes.length, 0);
});

test("chatgesture edit : accepté mais pas relu modifié → incertain, jamais refait", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000002": msgRaw("1795777000002", { from: MY_MRI, imdisplayname: "Alex Moreau", content: "<p>Je regarde</p>" }),
  };
  const writes = chatServer(p, messages, { ignoreEdits: true });
  const r = (await p.run("chatgesture", { kind: "edit", thread: GROUP_ID, message: { id: "1795777000002", sender: "Alex Moreau", text: "Je regarde" }, text: "Vu" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true);
  assert.equal(writes.length, 1);
});

test("chatgesture markread : horizon = arrivée du dernier message, prouvé à la relecture", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const last = msgRaw("1795777000009", { clientmessageid: "123456" });
  const conv: any = { lastMessage: last, properties: { consumptionhorizon: "1795777000000;1;0" } };
  const writes = chatServer(p, {}, conv);
  const r = (await p.run("chatgesture", { kind: "markread", thread: GROUP_ID })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.endsWith("/properties?name=consumptionhorizon"));
  const [arrived, , cid] = writes[0].body.consumptionhorizon.split(";");
  assert.equal(Number(arrived), 1795777000009);
  assert.equal(cid, "123456");
  // Déjà lu : rien n'est écrit.
  const again = (await p.run("chatgesture", { kind: "markread", thread: GROUP_ID })).result;
  assert.equal(again.already, true);
  assert.equal(writes.length, 1);
});

test("chatgesture send : HTML du composeur (échappé, liens), prouvé par son clientmessageid", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = {};
  const writes = chatServer(p, messages);
  const text = "Voir <script>x</script> & https://github.com/o/r/pull/1.\n\nMerci";
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 1);
  const b = writes[0].body;
  assert.equal(writes[0].method, "POST");
  assert.equal(b.messagetype, "RichText/Html");
  assert.equal(b.imdisplayname, "Damien B");
  assert.match(b.clientmessageid, /^\d{19}$/);
  assert.equal(
    b.content,
    '<p>Voir &lt;script&gt;x&lt;/script&gt; &amp; <a href="https://github.com/o/r/pull/1" title="https://github.com/o/r/pull/1" target="_blank" rel="noreferrer noopener">https://github.com/o/r/pull/1</a>.</p><p>&nbsp;</p><p>Merci</p>',
  );
  assert.equal(r.id, Object.keys(messages)[0]);
  // Uniquement la première adresse du service : jamais de second envoi.
  assert.ok(writes[0].url.startsWith("https://emea.ng.msg.teams.microsoft.com/"));
});

test("chatgesture send en réponse : citation écrite comme Teams (id, auteur, heure, extrait), prouvée relue", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001", { imdisplayname: "Ana Martin", content: "<p>On livre <b>vendredi</b> ?</p>" }),
  };
  const writes = chatServer(p, messages);
  const reply = { id: "1795777000001", sender: "Ana Martin", text: "On livre vendredi ?" };
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "Oui", reply })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 1);
  const html = writes[0].body.content;
  assert.match(html, /^<blockquote itemscope itemtype="http:\/\/schema\.skype\.com\/Reply" itemid="1795777000001">/);
  assert.match(html, /<strong itemprop="mri" itemid="8:orgid:[^"]+">Ana Martin<\/strong>/);
  assert.match(html, /<span itemprop="time" itemid="\d{13}"><\/span>/);
  assert.match(html, /<p itemprop="preview">On livre vendredi \?<\/p><\/blockquote><p>Oui<\/p>$/);
});

test("chatgesture send en réponse : message cité différent de celui affiché → rien ne part", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = { "1795777000001": msgRaw("1795777000001", { imdisplayname: "Ana Martin", content: "<p>Autre chose</p>" }) };
  const writes = chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "Oui", reply: { id: "1795777000001", sender: "Ana Martin", text: "On livre vendredi ?" } })).result;
  assert.equal(r.ok, false);
  assert.equal(r.attempted, false);
  assert.equal(writes.length, 0);
});

test("chatgesture send avec mention : un élément par mot, liste properties.mentions, prouvée relue", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = { "1795777000001": msgRaw("1795777000001") }; // Ana Martin a écrit dans le fil
  const writes = chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "@Ana Martin tu valides <ça> ?", mentions: ["Ana Martin"] })).result;
  assert.equal(r.ok, true);
  assert.equal(writes.length, 1);
  const b = writes[0].body;
  assert.equal(
    b.content,
    '<p><span itemscope itemtype="http://schema.skype.com/Mention" itemid="0">Ana</span> <span itemscope itemtype="http://schema.skype.com/Mention" itemid="1">Martin</span> tu valides &lt;ça&gt; ?</p>',
  );
  assert.deepEqual(JSON.parse(b.properties.mentions), [
    { "@type": "http://schema.skype.com/Mention", itemid: 0, mri: "8:orgid:ana", mentionType: "person", displayName: "Ana" },
    { "@type": "http://schema.skype.com/Mention", itemid: 1, mri: "8:orgid:ana", mentionType: "person", displayName: "Martin" },
  ]);
});

test("chatgesture send avec mention : personne absente du fil ou homonymes → rien ne part", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001"),
    "1795777000002": msgRaw("1795777000002", { from: "https://x/v1/users/ME/contacts/8:orgid:ana2" }),
  };
  const writes = chatServer(p, messages);
  const absent = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "@Marc oui", mentions: ["Marc"] })).result;
  assert.equal(absent.ok, false);
  assert.equal(absent.attempted, false);
  const twins = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "@Ana Martin oui", mentions: ["Ana Martin"] })).result;
  assert.equal(twins.attempted, false);
  assert.match(twins.error, /plusieurs/);
  assert.equal(writes.length, 0);
});

test("chatgesture send : réseau coupé pendant l'envoi → incertain, aucun second envoi", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const posts: string[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes("fetchShortProfile")) return fakeResponse(JSON.stringify({ value: [] }));
    if (init && init.method === "POST") {
      posts.push(url);
      throw new TypeError("Failed to fetch");
    }
    return fakeResponse(JSON.stringify({ messages: [] }));
  });
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "Bonjour" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true);
  assert.equal(posts.length, 1);
});

test("chatgesture : conversation sans id Teams, rien ne part", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const before = p.fetchCalls.length;
  const r = (await p.run("chatgesture", { kind: "send", thread: "name:Ana", text: "x" })).result;
  assert.equal(r.attempted, false);
  assert.equal(p.fetchCalls.length, before);
});

// --- Présence, note de statut, recherche de personnes (op teamspeople) -------------------
const presenceServer = (p: any, state: any) => {
  const calls: Array<{ url: string; method: string; body: any; auth: string }> = [];
  p.setResponse((url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body, auth: (init && init.headers && init.headers.Authorization) || "" });
    if (url.endsWith("/v1/me/presence")) return fakeResponse(JSON.stringify(state.me));
    if (url.endsWith("/v1/me/publishnote")) {
      state.me.note = { message: body.message, expiry: body.expiry };
      return fakeResponse("", { status: 200 });
    }
    if (url.endsWith("/v1/me/forceavailability/")) {
      if (state.refuse) return fakeResponse("{}", { status: state.refuse });
      if (!state.ignore) state.me.forcedAvailability = body ? { availability: body.availability, expiry: body.desiredExpirationTime } : undefined;
      if (body) state.me.availability = body.availability;
      return fakeResponse("", { status: 200 });
    }
    if (url.endsWith("/presence/getpresence/")) return fakeResponse(JSON.stringify(body.map((x: any) => ({ mri: x.mri, presence: { availability: "Busy", activity: "InAMeeting" } }))));
    if (url.includes("/users/searchV2")) return fakeResponse(JSON.stringify({ value: [{ displayName: "Ana Martin", mri: "8:orgid:ana", email: "ana@x" }, { displayName: "" }] }));
    return fakeResponse("{}", { status: 404 });
  });
  return calls;
};

test("teamspeople : présence et note lues avec le bearer de Teams, rien d'autre ne sort", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls = presenceServer(p, { me: { availability: "Busy", activity: "InAMeeting", note: { message: "<p>Atelier &amp; démo</p><p>&nbsp;</p>", expiry: "2099-01-01T10:00:00.000Z" } } });
  const r = (await p.run("teamspeople", { kind: "me" })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, availability: "Busy", activity: "InAMeeting", ooo: false, note: { message: "Atelier & démo", expiry: "2099-01-01T10:00:00.000Z" }, forced: { availability: "", expiry: "" } });
  assert.equal(calls[0].url, "https://presence.teams.microsoft.com/v1/me/presence");
  assert.equal(calls[0].auth, "Bearer MT-SECRET");
  assert.ok(!/MT-SECRET/.test(JSON.stringify(r)));
  const of = (await p.run("teamspeople", { kind: "of", mris: ["8:orgid:ana", "pas-un-mri", "8:orgid:ana"] })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].body)), [{ mri: "8:orgid:ana" }]);
  assert.equal(of.people["8:orgid:ana"].activity, "InAMeeting");
});

test("teamspeople note : écrite avec l'échéance donnée, prouvée en relisant", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const state = { me: { availability: "Busy", note: { message: "Atelier", expiry: "2099-01-01T10:00:00.000Z" } } };
  const calls = presenceServer(p, state);
  const r = (await p.run("teamspeople", { kind: "note", message: "  Retour   lundi ", expiry: "2099-01-01T10:00:00.000Z" })).result;
  assert.equal(r.ok, true);
  assert.equal(r.message, "Retour lundi");
  const put = calls.find((c) => c.method === "PUT")!;
  assert.equal(put.url, "https://presence.teams.microsoft.com/v1/me/publishnote");
  // Écrite comme Teams : un paragraphe HTML, texte échappé.
  assert.deepEqual(put.body, { message: "<p>Retour lundi</p>", expiry: "2099-01-01T10:00:00.000Z" });
  // Échéance invalide : rien ne part.
  const before = calls.length;
  const bad = (await p.run("teamspeople", { kind: "note", message: "x", expiry: "demain" })).result;
  assert.equal(bad.ok, false);
  assert.equal(bad.attempted, false);
  assert.equal(calls.length, before);
});

test("teamspeople force : le statut choisi part comme le menu de Teams et se prouve en relisant", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const state: any = { me: { availability: "Available", activity: "Available" } };
  const calls = presenceServer(p, state);
  const r = (await p.run("teamspeople", { kind: "force", availability: "DoNotDisturb", expiry: "2099-01-01T10:00:00.000Z" })).result;
  assert.equal(r.ok, true);
  assert.equal(r.forced.availability, "DoNotDisturb");
  const put = calls.find((c) => c.method === "PUT")!;
  assert.equal(put.url, "https://presence.teams.microsoft.com/v1/me/forceavailability/");
  assert.equal(put.auth, "Bearer MT-SECRET");
  assert.deepEqual(put.body, { availability: "DoNotDisturb", desiredExpirationTime: "2099-01-01T10:00:00.000Z" });
  assert.ok(!/MT-SECRET/.test(JSON.stringify(r)));
  // Hors ligne : l'activité « OffWork », comme Teams ; sans échéance : pas de desiredExpirationTime.
  await p.run("teamspeople", { kind: "force", availability: "Offline", expiry: "" });
  assert.deepEqual(calls.filter((c) => c.method === "PUT").pop()!.body, { availability: "Offline", activity: "OffWork" });
});

test("teamspeople reset : PUT sans corps, prouvé quand plus aucun statut n'est choisi", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const state: any = { me: { availability: "Busy", forcedAvailability: { availability: "Busy", expiry: "2099-01-01T10:00:00.000Z" } } };
  const calls = presenceServer(p, state);
  const r = (await p.run("teamspeople", { kind: "reset" })).result;
  assert.equal(r.ok, true);
  const put = calls.find((c) => c.method === "PUT")!;
  assert.equal(put.body, null);
});

test("teamspeople automatic : applique et retire son statut, préserve les choix manuels et la présentation", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const me: { availability: string; activity: string; forcedAvailability?: { availability: string; expiry: string } } =
    { availability: "Available", activity: "" };
  const calls = presenceServer(p, { me });
  const expiry = new Date(Date.now() + 90000).toISOString();
  const automatic = async (availability: string, previous: unknown = null) =>
    (await p.run("teamspeople", { kind: "automatic", availability, expiry, previous })).result;
  const puts = () => calls.filter((c) => c.method === "PUT");

  const busy = await automatic("Busy");
  assert.equal(busy.owned.availability, "Busy");
  assert.equal(busy.owned.expiry, expiry);
  me.activity = "Presenting";
  await automatic("Away", busy.owned);
  me.activity = "InAMeeting";
  await automatic("Away", busy.owned);
  assert.equal(puts().length, 1);
  me.activity = "";
  const away = await automatic("Away", busy.owned);
  assert.equal(away.owned.availability, "Away");
  assert.equal((await automatic("", away.owned)).owned, null);
  assert.equal(puts().length, 3);

  me.forcedAvailability = { availability: "Away", expiry: "2099-01-01T10:00:00.000Z" };
  assert.equal((await automatic("", away.owned)).owned, null);
  assert.equal((await automatic("Busy")).owned, null);
  assert.equal(puts().length, 3);
});

test("teamspeople force : statut inconnu ou échéance invalide, rien ne part ; refus net, attempted sans doute", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const state: any = { me: { availability: "Available" } };
  const calls = presenceServer(p, state);
  for (const args of [{ availability: "Lunch" }, { availability: "Busy", expiry: "ce soir" }]) {
    const bad = (await p.run("teamspeople", { kind: "force", ...args })).result;
    assert.equal(bad.ok, false);
    assert.equal(bad.attempted, false);
  }
  assert.equal(calls.length, 0);
  state.refuse = 403;
  const refused = (await p.run("teamspeople", { kind: "force", availability: "Busy" })).result;
  assert.equal(refused.ok, false);
  assert.equal(refused.attempted, true);
  assert.ok(!refused.uncertain);
});

test("teamspeople force : parti mais jamais relu tel quel, incertain (jamais refait)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const state: any = { me: { availability: "Available" }, ignore: true };
  presenceServer(p, state);
  const r = (await p.run("teamspeople", { kind: "force", availability: "Away" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true);
});

test("teamspeople search : requête en chaîne JSON sur le middletier du locataire, noms seulement", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls = presenceServer(p, { me: {} });
  const r = (await p.run("teamspeople", { kind: "search", query: "  ana ", limit: 5 })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.people)), [{ name: "Ana Martin", mri: "8:orgid:ana", email: "ana@x" }]);
  assert.ok(calls[0].url.startsWith("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/searchV2?"));
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body, "ana");
});

test("teamspeople sans jeton Teams observé : refus sans appel réseau", async () => {
  const p = teamsPage();
  const before = p.fetchCalls.length;
  const r = (await p.run("teamspeople", { kind: "me" })).result;
  assert.equal(r.ok, false);
  assert.equal(p.fetchCalls.length, before);
});

// --- Tête-à-tête trouvé ou créé sur le service (op chatdm) ---------------------------------
const dmServer = (p: any, state: { exists: boolean; refuse?: number }) => {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    const method = (init && init.method) || "GET";
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (method === "POST" && url.endsWith("/v1/threads")) {
      if (state.refuse) return fakeResponse("{}", { status: state.refuse });
      state.exists = true;
      return fakeResponse("", { status: 201 });
    }
    if (url.includes("/v1/users/ME/conversations/")) {
      const id = decodeURIComponent(url.split("/conversations/")[1].split("?")[0]);
      return state.exists ? fakeResponse(JSON.stringify({ id })) : fakeResponse("{}", { status: 404 });
    }
    return fakeResponse("{}", { status: 404 });
  });
  return calls;
};
const DM_ID = `19:${ME_GUID}_${OTHER_GUID}@unq.gbl.spaces`; // guids triés, comme Teams

test("chatdm : tête-à-tête existant trouvé par son id calculé comme Teams, rien n'est écrit", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls = dmServer(p, { exists: true });
  const r = (await p.run("chatdm", { mri: `8:orgid:${OTHER_GUID}` })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, id: DM_ID, created: false });
  assert.ok(!calls.some((c) => c.method !== "GET"));
});

test("chatdm : tête-à-tête absent créé comme Teams (uniquerosterthread), puis relu", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls = dmServer(p, { exists: false });
  const r = (await p.run("chatdm", { mri: `8:orgid:${OTHER_GUID}` })).result;
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(r.id, DM_ID);
  const post = calls.find((c) => c.method === "POST")!;
  assert.ok(post.url.endsWith("/v1/threads"));
  assert.deepEqual(post.body, {
    members: [{ id: `8:orgid:${ME_GUID}`, role: "Admin" }, { id: `8:orgid:${OTHER_GUID}`, role: "Admin" }],
    properties: { threadType: "chat", chatFilesIndexId: "2", fixedRoster: true, uniquerosterthread: true },
  });
});

test("chatdm : identifiant inattendu, soi-même ou création refusée → la page", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const calls = dmServer(p, { exists: false, refuse: 403 });
  for (const mri of ["pas-un-mri", `8:orgid:${ME_GUID}`]) {
    const r = (await p.run("chatdm", { mri })).result;
    assert.equal(r.ok, false);
    assert.equal(r.attempted, false);
  }
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  const refused = (await p.run("chatdm", { mri: `8:orgid:${OTHER_GUID}` })).result;
  assert.equal(refused.ok, false);
  assert.equal(refused.attempted, false);
  assert.match(refused.error, /403/);
});

test("meetingshapes : structure des conversations de réunion seulement, jamais de texte", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_abc@thread.v2";
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`))
      return fakeResponse(JSON.stringify({ messages: [
        { id: "1795777000001", messagetype: "Event/Call", content: '<partlist type="ended"><part identity="x"><name>Ana Secret</name></part></partlist>', properties: { callId: "c1" } },
        { id: "1795777000002", messagetype: "RichText/Html", content: "<p>texte secret</p>", properties: {} },
      ] }));
    if (url.includes("/v1/users/ME/conversations"))
      return fakeResponse(JSON.stringify({ conversations: [
        { id: MEET, threadProperties: { productThreadType: "Meeting", topic: "Sujet secret", meeting: JSON.stringify({ subject: "Sujet secret", organizerId: "o" }) } },
        { id: "19:grp@thread.v2", threadProperties: { topic: "Groupe" } },
      ] }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("meetingshapes", {})).result;
  assert.equal(r.ok, true);
  assert.equal(r.chats.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(r.chats[0].messages[0])), { id: "1795777000001", type: "Event/Call", root: "partlist", tags: ["partlist", "part", "name"], props: ["callId"], startShape: "", endShape: "" });
  assert.deepEqual(JSON.parse(JSON.stringify(r.chats[0].meetingKeys)), ["subject", "organizerId"]);
  assert.ok(!/secret/i.test(JSON.stringify(r)));
});

test("chatsearch : chaque mot présent (casse et accents ignorés), fils récents d'abord, sans jeton", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const DM = `19:${ME_GUID}_${OTHER_GUID}@unq.gbl.spaces`;
  const GRP = "19:grp@thread.v2";
  const msgs: Record<string, any[]> = {
    [GRP]: [
      { id: "1795777000003", messagetype: "RichText/Html", imdisplayname: "Ana Martin", from: "https://x/v1/users/ME/contacts/8:orgid:ana", originalarrivaltime: new Date(1795777000003).toISOString(), content: "<p>La PR #214 est prête pour la RÉVISION</p>", properties: {} },
      { id: "1795777000002", messagetype: "RichText/Html", imdisplayname: "Ana Martin", from: "https://x/v1/users/ME/contacts/8:orgid:ana", originalarrivaltime: new Date(1795777000002).toISOString(), content: "<p>Supprimé</p>", properties: { deletetime: "1" } },
      { id: "1795777000001", messagetype: "Event/Call", content: "<partlist/>", properties: {} },
    ],
    [DM]: [
      { id: "1795777000005", messagetype: "RichText/Html", imdisplayname: "Damien B", from: `https://x/v1/users/ME/contacts/8:orgid:${ME_GUID}`, originalarrivaltime: new Date(1795777000005).toISOString(), content: "<p>Je fais la revision de la PR ce soir</p>", properties: {} },
    ],
  };
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes("fetchShortProfile")) return fakeResponse(JSON.stringify({ value: [{ mri: `8:orgid:${OTHER_GUID}`, displayName: "Marc Petit" }] }));
    for (const id of Object.keys(msgs)) if (url.includes(`/conversations/${encodeURIComponent(id)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs[id] }));
    if (url.includes("/v1/users/ME/conversations"))
      return fakeResponse(JSON.stringify({ conversations: [
        { id: GRP, threadProperties: { topic: "Équipe Interop" }, lastMessage: { id: "1795777000003", originalarrivaltime: new Date(1795777000003).toISOString() } },
        { id: DM, threadProperties: {}, lastMessage: { id: "1795777000005", originalarrivaltime: new Date(1795777000005).toISOString() } },
      ] }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatsearch", { query: "pr revision" })).result;
  assert.equal(r.ok, true);
  assert.equal(r.scanned, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(r.results.map((h: any) => [h.conversation, h.sender, h.mine, h.text]))), [
    ["Marc Petit", "Damien B", true, "Je fais la revision de la PR ce soir"],
    ["Équipe Interop", "Ana Martin", false, "La PR #214 est prête pour la RÉVISION"],
  ]);
  assert.ok(!/MT-SECRET|skypetoken/i.test(JSON.stringify(r)));
  const short = (await p.run("chatsearch", { query: "a" })).result;
  assert.equal(short.ok, false);
});

test("chatsearch : lectures en parallèle (4 au plus), cadencées à 8 par seconde, cache tant que rien ne bouge", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const ids = Array.from({ length: 8 }, (_, i) => `19:c${i}@thread.v2`);
  const last: Record<string, string> = Object.fromEntries(ids.map((id, i) => [id, String(1795777000000 + i)]));
  let inFlight = 0;
  let peak = 0;
  const starts: number[] = [];
  const reads: string[] = [];
  p.setResponse(async (url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    const hit = ids.find((id) => url.includes(`/conversations/${encodeURIComponent(id)}/messages`));
    if (hit) {
      reads.push(hit);
      starts.push(Date.now());
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 300)); // latence réseau
      inFlight--;
      return fakeResponse(JSON.stringify({ messages: [
        { id: last[hit], messagetype: "RichText/Html", imdisplayname: "Ana Martin", from: "https://x/v1/users/ME/contacts/8:orgid:ana", originalarrivaltime: new Date(Number(last[hit])).toISOString(), content: `<p>bilan ${hit}</p>`, properties: {} },
      ] }));
    }
    if (url.includes("/v1/users/ME/conversations"))
      return fakeResponse(JSON.stringify({ conversations: ids.map((id) => ({ id, threadProperties: { topic: id }, lastMessage: { id: last[id], originalarrivaltime: new Date(Number(last[id])).toISOString() } })) }));
    return fakeResponse("{}", { status: 404 });
  });
  const t0 = Date.now();
  const r = (await p.run("chatsearch", { query: "bilan" })).result;
  const took = Date.now() - t0;
  assert.equal(r.ok, true);
  assert.equal(r.results.length, 8);
  assert.equal(reads.length, 8);
  assert.ok(peak > 1 && peak <= 4, `en parallèle : ${peak}`);
  // Une par une, 8 lectures de 300 ms prenaient plus de 2,4 s.
  assert.ok(took < 1800, `durée ${took} ms`);
  // Au plus 8 départs par seconde : le k-ième appel part au moins k × 125 ms après le j-ième.
  // Mesuré à l'appel réseau, après les attentes propres à chaque lecture : un départ retardé
  // de quelques dizaines de ms par une machine chargée rapproche le suivant sans que la
  // cadence change. La marge de 40 ms couvre ce décalage.
  const early = starts.flatMap((t, k) => starts.slice(0, k).map((u, j) => (k - j) * 125 - 40 - (t - u))).filter((d) => d > 0);
  assert.deepEqual(early, [], `départs trop rapprochés : ${starts.slice(1).map((t, i) => t - starts[i])}`);
  // Même recherche, rien n'a bougé : aucune relecture des messages.
  reads.length = 0;
  const again = (await p.run("chatsearch", { query: "bilan c3" })).result;
  assert.equal(reads.length, 0);
  assert.equal(again.results.length, 1);
  // Un nouveau message dans une conversation : seule celle-là est relue.
  last[ids[5]] = "1795777009999";
  await p.run("chatsearch", { query: "bilan" });
  assert.deepEqual(reads, [ids[5]]);
});

test("chatmeetings : conversations lues en parallèle, résultats dans l'ordre demandé", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const ids = Array.from({ length: 6 }, (_, i) => `19:meeting_m${i}@thread.v2`);
  let inFlight = 0;
  let peak = 0;
  p.setResponse(async (url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    const i = ids.findIndex((id) => url.includes(`/conversations/${encodeURIComponent(id)}/messages`));
    if (i >= 0) {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 50 * (6 - i))); // les premières répondent le plus tard
      inFlight--;
      return fakeResponse(JSON.stringify({ messages: [] }));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: ids })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.chats.map((c: any) => c.thread))), ids);
  assert.ok(peak > 1 && peak <= 4, `en parallèle : ${peak}`);
});

test("chatlist : noms des tête-à-tête par lots de 100 (au-delà de 100), sinon le nom du dernier message de l'autre", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const me = "8:orgid:00000000-0000-0000-0000-000000000000";
  const guid = (i: number) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`;
  const convs = Array.from({ length: 150 }, (_, i) => ({
    id: `19:${guid(0)}_${guid(i + 1)}@unq.gbl.spaces`,
    threadProperties: {},
    properties: {},
    lastMessage: { id: String(1795777000000 + i), messagetype: "RichText/Html", content: "<p>x</p>", imdisplayname: `Expéditeur ${i + 1}`, from: `https://x/v1/users/ME/contacts/8:orgid:${guid(i + 1)}`, originalarrivaltime: new Date(1795777000000 + i).toISOString() },
  }));
  const batches: number[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(JSON.stringify({ tokens: { skypeToken: `x.${Buffer.from(JSON.stringify({ skypeid: me.slice(2) })).toString("base64url")}.y`, expiresIn: 86400 }, region: "emea", regionGtms: { chatService: "https://emea.ng.msg.teams.microsoft.com" } }));
    if (url.includes("fetchShortProfile")) {
      const want: string[] = JSON.parse(init.body);
      batches.push(want.length);
      // Teams ne nomme pas la personne n° 150 (compte supprimé, par exemple).
      return fakeResponse(JSON.stringify({ value: want.filter((m) => !m.endsWith(guid(150))).map((m) => ({ mri: m, displayName: `Nom ${Number(m.slice(-12))}` })) }));
    }
    if (url.includes("/v1/users/ME/conversations")) return fakeResponse(JSON.stringify({ conversations: convs, _metadata: {} }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatlist", {})).result;
  assert.equal(r.ok, true);
  assert.deepEqual(batches, [100, 50]);
  const byOther = Object.fromEntries(r.rows.map((x: any) => [x.other, x.name]));
  assert.equal(byOther[`8:orgid:${guid(120)}`], "Nom 120"); // au-delà des 100 premiers
  assert.equal(byOther[`8:orgid:${guid(150)}`], "Expéditeur 150"); // repli : son dernier message
  // Une personne que Teams ne nomme pas n'est pas redemandée tout de suite.
  batches.length = 0;
  await p.run("chatlist", {});
  assert.deepEqual(batches, []);
});

test("chatgesture mute : propriété « alerts » (\"false\" coupe, comme Teams), prouvée relue ; déjà dans l'état voulu, rien n'est écrit", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const conv: any = { properties: {}, threadProperties: {}, lastMessage: {} };
  const writes: any[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    const method = (init && init.method) || "GET";
    if (method === "PUT" && url.includes("/properties?name=alerts")) {
      const body = JSON.parse(init.body);
      writes.push(body);
      conv.properties.alerts = body.alerts;
      return fakeResponse("", { status: 200 });
    }
    if (url.includes(`/conversations/${encodeURIComponent(GROUP_ID)}`)) return fakeResponse(JSON.stringify(conv));
    return fakeResponse("{}", { status: 404 });
  });
  assert.equal((await p.run("chatgesture", { kind: "mute", thread: GROUP_ID, muted: true })).result.ok, true);
  assert.deepEqual(writes, [{ alerts: "false" }]);
  assert.equal((await p.run("chatgesture", { kind: "mute", thread: GROUP_ID, muted: true })).result.already, true);
  assert.equal((await p.run("chatgesture", { kind: "mute", thread: GROUP_ID, muted: false })).result.ok, true);
  assert.deepEqual(writes, [{ alerts: "false" }, { alerts: "true" }]);
});

test("chatgesture hide : propriété « unpinnedTime » de la conversation (comme Teams), prouvée relue ; déjà dans l'état voulu, rien n'est écrit", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  // Comme Teams : masquée = `unpinnedTime` plus récent que le dernier message.
  const conv: any = { properties: {}, threadProperties: {}, lastMessage: { originalarrivaltime: new Date(Date.now() - 3600000).toISOString() } };
  const writes: any[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    const method = (init && init.method) || "GET";
    if (method === "PUT" && url.includes("/properties?name=hidden")) return fakeResponse("{}", { status: 400 }); // vu en direct
    if (method === "PUT" && url.includes("/properties?name=unpinnedTime")) {
      const body = JSON.parse(init.body);
      writes.push({ url, body });
      if (!("unpinnedTime" in body)) return fakeResponse("{}", { status: 400 });
      conv.properties.unpinnedTime = body.unpinnedTime == null ? null : String(body.unpinnedTime);
      return fakeResponse("", { status: 200 });
    }
    if (url.includes(`/conversations/${encodeURIComponent(GROUP_ID)}`)) return fakeResponse(JSON.stringify(conv));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatgesture", { kind: "hide", thread: GROUP_ID, hidden: true })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(writes[0].body), ["unpinnedTime"]);
  assert.ok(Math.abs(writes[0].body.unpinnedTime - Date.now()) < 5000);
  const again = (await p.run("chatgesture", { kind: "hide", thread: GROUP_ID, hidden: true })).result;
  assert.equal(again.already, true);
  const back = (await p.run("chatgesture", { kind: "hide", thread: GROUP_ID, hidden: false })).result;
  assert.equal(back.ok, true);
  assert.equal(conv.properties.unpinnedTime, null);
  assert.equal(writes[1].body.unpinnedTime, null);
  // Un message arrivé après le masquage : Teams la réaffiche, Trame la voit visible.
  conv.properties.unpinnedTime = String(Date.now() - 7200000);
  const shown = (await p.run("chatgesture", { kind: "hide", thread: GROUP_ID, hidden: false })).result;
  assert.equal(shown.already, true);
  assert.equal(writes.length, 2);
  // Sa conversation avec soi-même : refusée avant tout appel.
  const before = p.fetchCalls.length;
  const notes = (await p.run("chatgesture", { kind: "hide", thread: "48:notes", hidden: true })).result;
  assert.equal(notes.ok, false);
  assert.equal(notes.attempted, false);
  assert.equal(p.fetchCalls.length, before);
});

test("les ops du pont ont des noms uniques : une clé en double écraserait silencieusement la première", () => {
  const start = BRIDGE.indexOf("const ops = {");
  assert.ok(start > 0);
  const names = [...BRIDGE.slice(start).matchAll(/^    ([a-z]+): (?:async )?\(/gm)].map((m) => m[1]);
  const seen = new Set<string>();
  const twice = names.filter((n) => (seen.has(n) ? true : (seen.add(n), false)));
  assert.deepEqual(twice, []);
  assert.ok(names.includes("react") && names.includes("reactlast"));
});

test("chatgesture send : deux personnes mentionnées côte à côte, relues séparément, envoi prouvé", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001"),
    "1795777000002": msgRaw("1795777000002", { imdisplayname: "Marc Dupont", from: "https://x/v1/users/ME/contacts/8:orgid:marc" }),
  };
  chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "@Ana Martin @Marc Dupont on se voit ?", mentions: ["Ana Martin", "Marc Dupont"] })).result;
  assert.equal(r.ok, true, r.error);
  const sent = Object.values(messages).find((m: any) => m.clientmessageid) as any;
  const back = (await p.run("chatread", { thread: GROUP_ID, last: 10 })).result;
  const mine = back.messages.find((m: any) => m.id === String(sent.id));
  assert.deepEqual(JSON.parse(JSON.stringify(mine.mentions)), ["Ana Martin", "Marc Dupont"]);
});

test("chatread : toutes les réactions du message, avec leur nombre et la mienne, quelle que soit la clé", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001", {
      properties: {
        emotions: JSON.stringify([
          { key: "like", users: [{ mri: MY_MRI, time: 1 }, { mri: "8:orgid:ana", time: 2 }] },
          { key: "1f44f_clappinghands", users: [{ mri: "8:orgid:ana", time: 3 }] },
          { key: "Pas une clé!", users: [{ mri: "8:orgid:ana", time: 4 }] },
          { key: "sad", users: [] },
        ]),
      },
    }),
  };
  chatServer(p, messages);
  const r = (await p.run("chatread", { thread: GROUP_ID, last: 5 })).result;
  const m = r.messages[0];
  assert.deepEqual(JSON.parse(JSON.stringify(m.reactions)), ["like"]);
  assert.deepEqual(JSON.parse(JSON.stringify(m.reactionCounts)), [
    // people : les autres, nommés d'après le fil (toi jamais, « mine » le dit).
    { key: "like", count: 2, mine: true, people: ["Ana Martin"] },
    { key: "1f44f_clappinghands", count: 1, mine: false, people: ["Ana Martin"] },
  ]);
});

test("chatmeetings : une carte par fin d'appel (mid = message de fin), créneau prévu, transcription détectée", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_YTM1abc@thread.v2";
  const iso = (s: string) => new Date(s).toISOString();
  const start = new Date("2026-11-27T11:00:48").getTime();
  const end = new Date("2026-11-27T11:20:16").getTime();
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: `<partlist type="started"><meetingdetails><starttime>${iso("2026-11-27T11:00:00")}</starttime><endtime>${iso("2026-11-27T11:20:00")}</endtime></meetingdetails></partlist>` },
    { id: String(start + 2070), messagetype: "RichText/Media_CallTranscript", content: "" },
    { id: String(start + 9000), messagetype: "RichText/Html", content: "<p>Bonjour</p>" },
    { id: String(end), messagetype: "Event/Call", content: "<ended/><partlist type=\"ended\"><part><name>x</name><duration>1168</duration></part></partlist>" },
    // Une occurrence sans transcription et sans créneau prévu : heures réelles.
    { id: String(end + 86400000), messagetype: "Event/Call", content: "<partlist type=\"started\"></partlist>" },
    { id: String(end + 86400000 + 600000), messagetype: "Event/Call", content: "<ended/>" },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs.slice().reverse() }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET, "pas-un-id-teams", "19:x@thread.tacv2"] })).result;
  assert.equal(r.ok, true);
  assert.equal(r.chats.length, 1);
  const [later, first] = r.chats[0].recaps;
  assert.equal(first.mid, String(end));
  assert.equal(first.when, "vendredi 27 novembre 2026 11:00 - 11:20");
  assert.equal(first.transcript, true);
  assert.equal(later.transcript, false);
  assert.equal(later.when, "samedi 28 novembre 2026 11:20 - 11:30");
  // Sans jeton Graph posé par Teams, l'agenda n'est pas interrogé : jamais d'appel non signé.
  assert.ok(!p.fetchCalls.some((c: any) => c.url.startsWith("https://graph.microsoft.com/")), "appel à Graph sans jeton");
});

test("chatmeetings : appels transcrits d'un groupe et d'un tête-à-tête aussi (seuls les transcrits)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const GROUP = "19:abc123def@thread.v2";
  const DM = "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces";
  const t0 = new Date("2026-11-26T14:00:05").getTime();
  // Un appel transcrit (« Réunion maintenant »), puis un appel sans transcription : seul le premier compte.
  const calls = (base: number) => [
    { id: String(base), messagetype: "Event/Call", content: '<partlist type="started" alt=""></partlist>' },
    { id: String(base + 60000), messagetype: "RichText/Media_CallTranscript", content: "" },
    { id: String(base + 1800000), messagetype: "Event/Call", content: "<ended/><partlist type=\"ended\"></partlist>" },
    { id: String(base + 7200000), messagetype: "Event/Call", content: '<partlist type="started"></partlist>' },
    { id: String(base + 7500000), messagetype: "Event/Call", content: "<ended/>" },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(GROUP)}/messages`)) return fakeResponse(JSON.stringify({ messages: calls(t0).reverse() }));
    if (url.includes(`/conversations/${encodeURIComponent(DM)}/messages`)) return fakeResponse(JSON.stringify({ messages: calls(t0 + 86400000).reverse() }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [GROUP, DM], topics: { [GROUP]: "Projet X" } })).result;
  assert.equal(r.ok, true);
  const [g, d] = r.chats;
  assert.equal(g.thread, GROUP);
  assert.equal(g.recaps.length, 1);
  assert.equal(g.recaps[0].mid, String(t0 + 1800000));
  assert.equal(g.recaps[0].transcript, true);
  assert.equal(g.recaps[0].when, "jeudi 26 novembre 2026 14:00 - 14:30");
  assert.equal(d.thread, DM);
  assert.equal(d.recaps.length, 1);
  assert.equal(d.recaps[0].when, "vendredi 27 novembre 2026 14:00 - 14:30");
});

test("chatmeetings : remonte les pages précédentes (au plus 3) pour un appel plus ancien", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const GROUP = "19:busy@thread.v2";
  const t0 = new Date("2026-11-20T10:00:00").getTime();
  const older = [
    { id: String(t0), messagetype: "Event/Call", content: '<partlist type="started"></partlist>' },
    { id: String(t0 + 1000), messagetype: "RichText/Media_CallTranscript", content: "" },
    { id: String(t0 + 600000), messagetype: "Event/Call", content: "<ended/>" },
  ];
  const recent = Array.from({ length: 5 }, (_, i) => ({ id: String(t0 + 86400000 + i), messagetype: "RichText/Html", content: "<p>x</p>" }));
  const seen: string[] = [];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(GROUP)}/messages`)) {
      seen.push(url);
      const back = `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/${encodeURIComponent(GROUP)}/messages?view=msnp24Equivalent&pageSize=200&startTime=${t0 + 86400000}`;
      if (url.includes("startTime=")) return fakeResponse(JSON.stringify({ messages: older.slice().reverse(), _metadata: {} }));
      return fakeResponse(JSON.stringify({ messages: recent.slice().reverse(), _metadata: { backwardLink: back } }));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [GROUP] })).result;
  assert.equal(seen.length, 2);
  assert.equal(r.chats[0].recaps.length, 1);
  assert.equal(r.chats[0].recaps[0].mid, String(t0 + 600000));
});

test("chatmeetings : heures prévues en UTC sans « Z » (relevé en direct), réunion récurrente au jour de l'appel", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_serie@thread.v2";
  // L'appel du 26/11 à 09:01 (heure locale), d'une série commencée le 15/10 à 09:00 - 09:20 locales.
  const start = new Date("2026-11-26T09:01:10").getTime();
  const end = new Date("2026-11-26T09:24:00").getTime();
  const utc = (local: string) => new Date(local).toISOString().replace(/\.\d{3}Z$/, ""); // sans « Z »
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: `<partlist><meetingdetails><starttime>${utc("2026-10-15T09:00:00")}</starttime><endtime>${utc("2026-10-15T09:20:00")}</endtime></meetingdetails></partlist>` },
    { id: String(end), messagetype: "Event/Call", content: "<ended/>" },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET] })).result;
  assert.equal(r.chats[0].recaps[0].when, "jeudi 26 novembre 2026 09:00 - 09:20");
});

test("chatmeetings : heure prévue sans fuseau au format américain lue en UTC aussi", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_format@thread.v2";
  const start = new Date("2026-11-26T09:00:30").getTime();
  const end = new Date("2026-11-26T10:00:10").getTime();
  const us = (local: string) => {
    const d = new Date(local);
    const z = (n: number) => String(n).padStart(2, "0");
    return `${z(d.getUTCMonth() + 1)}/${z(d.getUTCDate())}/${d.getUTCFullYear()} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:00`;
  };
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: `<partlist><meetingdetails><starttime>${us("2026-11-26T09:00:00")}</starttime><endtime>${us("2026-11-26T10:00:00")}</endtime></meetingdetails></partlist>` },
    { id: String(end), messagetype: "Event/Call", content: "<ended/>" },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET] })).result;
  assert.equal(r.chats[0].recaps[0].when, "jeudi 26 novembre 2026 09:00 - 10:00");
});

test("chatmeetings : une occurrence déplacée garde le créneau porté par son message de fin", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_deplacee@thread.v2";
  const start = new Date("2026-11-24T11:01:05").getTime();
  const end = new Date("2026-11-24T12:11:22").getTime();
  const us = (local: string) => {
    const d = new Date(local);
    const z = (n: number) => String(n).padStart(2, "0");
    return `${z(d.getUTCMonth() + 1)}/${z(d.getUTCDate())}/${d.getUTCFullYear()} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:00`;
  };
  const slot = (a: string, b: string) => `<meetingdetails><starttime>${us(a)}</starttime><endtime>${us(b)}</endtime></meetingdetails>`;
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: `<partlist>${slot("2026-10-15T11:00:00", "2026-10-15T11:20:00")}</partlist>` },
    { id: String(end), messagetype: "Event/Call", content: `<ended/><partlist>${slot("2026-11-24T11:00:00", "2026-11-24T11:45:00")}</partlist>` },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET] })).result;
  assert.equal(r.chats[0].recaps[0].when, "mardi 24 novembre 2026 11:00 - 11:45");
});

test("chatmeetings : l'agenda (Graph) donne le créneau d'une occurrence déplacée, seulement sans ambiguïté", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  // Teams a déjà appelé Graph : son jeton est connu de la page.
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const MEET = "19:meeting_deplacee2@thread.v2";
  const start = new Date("2026-11-24T11:01:05").getTime();
  const end = new Date("2026-11-24T12:11:22").getTime();
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: "<partlist></partlist>" },
    { id: String(end), messagetype: "Event/Call", content: "<ended/>" },
  ];
  const utc = (local: string) => new Date(local).toISOString().replace(/Z$/, "0000");
  let events: any[] = [
    { subject: "Point hebdo", start: { dateTime: utc("2026-11-24T11:00:00") }, end: { dateTime: utc("2026-11-24T11:45:00") } },
    { subject: "Autre réunion", start: { dateTime: utc("2026-11-24T11:00:00") }, end: { dateTime: utc("2026-11-24T12:00:00") } },
  ];
  const graphAuth: string[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) {
      graphAuth.push((init && init.headers && init.headers.Authorization) || "");
      return fakeResponse(JSON.stringify({ value: events }));
    }
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET], topics: { [MEET]: "Point hebdo" } })).result;
  assert.equal(r.chats[0].recaps[0].when, "mardi 24 novembre 2026 11:00 - 11:45");
  assert.equal(r.chats[0].recaps[0].calendar, true);
  assert.equal(graphAuth[0], "Bearer GRAPH-SECRET");
  assert.ok(!/GRAPH-SECRET/.test(JSON.stringify(r)));
  // Deux événements du même sujet : ambigu, le créneau de l'appel reste.
  events = [events[0], { ...events[0] }];
  const twice = (await p.run("chatmeetings", { threads: [MEET], topics: { [MEET]: "Point hebdo" } })).result;
  assert.equal(twice.chats[0].recaps[0].calendar, false);
  assert.equal(twice.chats[0].recaps[0].when, "mardi 24 novembre 2026 11:01 - 12:11");
});

test("chatmeetings : l'agenda reconnaît la réunion par sa conversation, même quand le sujet diffère", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const MEET = "19:meeting_migration@thread.v2";
  const start = new Date("2026-11-24T11:02:00").getTime();
  const end = new Date("2026-11-24T11:40:00").getTime();
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: "<partlist></partlist>" },
    { id: String(end), messagetype: "Event/Call", content: "<ended/>" },
  ];
  const utc = (local: string) => new Date(local).toISOString().replace(/Z$/, "0000");
  const join = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(MEET)}/0?context=x`;
  const events = [
    // Sujet de l'agenda différent du nom de la conversation : reconnue par le lien.
    { subject: "Suivi : Migration weekly", onlineMeeting: { joinUrl: join }, start: { dateTime: utc("2026-11-24T11:00:00") }, end: { dateTime: utc("2026-11-24T11:30:00") } },
    { subject: "Migration weekly", start: { dateTime: utc("2026-11-24T11:00:00") }, end: { dateTime: utc("2026-11-24T12:00:00") } },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) return fakeResponse(JSON.stringify({ value: events }));
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET], topics: { [MEET]: "Migration weekly" } })).result;
  assert.equal(r.chats[0].recaps[0].calendar, true);
  assert.equal(r.chats[0].recaps[0].when, "mardi 24 novembre 2026 11:00 - 11:30");
});

test("chatmeetings : un appel coupé puis relancé ne donne qu'une réunion (celle qui a la transcription)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_coupee@thread.v2";
  const iso = (s: string) => new Date(s).toISOString();
  const details = `<meetingdetails><starttime>${iso("2026-11-25T15:00:00")}</starttime><endtime>${iso("2026-11-25T15:30:00")}</endtime></meetingdetails>`;
  const t = (s: string) => new Date(s).getTime();
  const msgs = [
    { id: String(t("2026-11-25T15:00:20")), messagetype: "Event/Call", content: `<partlist>${details}</partlist>` },
    { id: String(t("2026-11-25T15:03:00")), messagetype: "Event/Call", content: "<ended/>" },
    { id: String(t("2026-11-25T15:04:00")), messagetype: "Event/Call", content: `<partlist>${details}</partlist>` },
    { id: String(t("2026-11-25T15:05:00")), messagetype: "RichText/Media_CallTranscript", content: "" },
    { id: String(t("2026-11-25T15:29:00")), messagetype: "Event/Call", content: "<ended/>" },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET] })).result;
  assert.equal(r.chats[0].recaps.length, 1);
  assert.equal(r.chats[0].recaps[0].mid, String(t("2026-11-25T15:29:00")));
  assert.equal(r.chats[0].recaps[0].transcript, true);
  assert.equal(r.chats[0].recaps[0].when, "mercredi 25 novembre 2026 15:00 - 15:30");
});

test("calendarevents : l'agenda de la période, signé avec le jeton Graph de Teams, pages suivies, rien d'autre que l'agenda", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const MEET = "19:meeting_abc@thread.v2";
  const CHANNEL = "19:canal42@thread.tacv2";
  const urls: string[] = [];
  const first = {
    value: [
      { id: "e1", subject: "Weekly Hexaflux", start: { dateTime: "2026-11-25T08:45:00.0000000" }, end: { dateTime: "2026-11-25T09:15:00.0000000" },
        isOnlineMeeting: true, onlineMeeting: { joinUrl: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(MEET)}/0?context=%7b%7d` },
        organizer: { emailAddress: { name: "Ana Martin", address: "ana@x.test" } }, showAs: "busy", sensitivity: "normal", categories: ["Client"], type: "occurrence", body: { content: "secret" },
        attendees: [
          { type: "required", status: { response: "accepted" }, emailAddress: { name: "Hugo Lefèvre", address: "hugo@x.test" } },
          { type: "optional", status: { response: "none" }, emailAddress: { name: "Léa Roux", address: "lea@x.test" } },
          { type: "resource", status: { response: "accepted" }, emailAddress: { name: "Salle 3", address: "salle3@x.test" } },
          { type: "required", status: { response: "declined" }, emailAddress: { name: "", address: "sans-nom@x.test" } },
        ] },
      { id: "e2", subject: "Out of the office", start: { dateTime: "2026-11-25T18:00:00.0000000" }, end: { dateTime: "2026-11-26T07:00:00.0000000" }, showAs: "oof", sensitivity: "normal" },
    ],
    "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?$skip=2",
  };
  const second = {
    value: [
      { id: "e3", subject: "Revue d'équipe", start: { dateTime: "2026-11-26T10:00:00.0000000" }, end: { dateTime: "2026-11-26T11:00:00.0000000" },
        onlineMeeting: { joinUrl: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(CHANNEL)}/1700000000000?context=x` } },
      { id: "e4", subject: "Unsubscribe", isAllDay: true, start: { dateTime: "2026-11-25T00:00:00.0000000" }, end: { dateTime: "2026-11-26T00:00:00.0000000" }, sensitivity: "private" },
    ],
  };
  const auth: string[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) {
      urls.push(url);
      auth.push((init && init.headers && init.headers.Authorization) || "");
      return fakeResponse(JSON.stringify(url.includes("$skip=2") ? second : first));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(r.ok, true, r.error);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes("isAllDay") && urls[0].includes("onlineMeeting") && urls[0].includes("attendees"));
  assert.equal(auth[0], "Bearer GRAPH-SECRET");
  const text = JSON.stringify(r);
  assert.ok(!/GRAPH-SECRET|secret|@x\.test/.test(text), "ni jeton, ni corps, ni adresse");
  const [weekly, away, channel, allDay] = r.events;
  assert.equal(weekly.thread, MEET);
  assert.equal(weekly.start, "2026-11-25T08:45:00Z");
  assert.equal(weekly.organizer, "Ana Martin");
  assert.equal(weekly.online, true);
  assert.equal(weekly.recurring, true);
  assert.equal(weekly.categories.join(","), "Client");
  // Les participants : nom, réponse, facultatif ; ni la salle (c'est le lieu) ni une adresse sans nom.
  assert.deepEqual(JSON.parse(JSON.stringify(weekly.attendees)), [
    { name: "Hugo Lefèvre", response: "accepted", optional: false },
    { name: "Léa Roux", response: "none", optional: true },
  ]);
  assert.equal(weekly.attendees_total, 2);
  assert.equal(away.attendees.length, 0);
  assert.equal(away.show_as, "oof");
  assert.equal(away.online, false);
  assert.equal(channel.thread, CHANNEL);
  assert.equal(allDay.all_day, true);
  assert.equal(allDay.start_day, "2026-11-25");
  assert.equal(allDay.private, true);
  // Période illisible ou trop longue : refusée sans appel.
  assert.equal((await p.run("calendarevents", { start: "2026-11-23", end: "x" })).result.ok, false);
  assert.equal((await p.run("calendarevents", { start: "2026-01-01", end: "2026-12-31" })).result.ok, false);
  assert.equal(urls.length, 2);
});

test("calendareventbody : lit le corps de l'occurrence sélectionnée par son id et masque celui d'un événement privé", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  const calls: string[] = [];
  p.setResponse((url: string, init: any) => {
    calls.push(url);
    assert.equal(init?.method, "GET");
    const sensitivity = url.includes("AAMkPRIVATE") ? "private" : "normal";
    return fakeResponse(JSON.stringify({ sensitivity, body: { contentType: "html", content: "<p>Ordre du jour</p>" } }));
  });
  const read = async (eventId: string) => (await p.run("calendareventbody", { eventId, day: "2026-11-25" })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(await read("AAMkEVENT+/="))), {
    ok: true, body: "<p>Ordre du jour</p>", format: "html",
  });
  assert.equal((await read("AAMkPRIVATE")).body, "");
  assert.equal((await read("../events")).ok, false);
  assert.deepEqual(calls, [
    "https://graph.microsoft.com/v1.0/me/events/AAMkEVENT%2B%2F%3D?$select=body,sensitivity",
    "https://graph.microsoft.com/v1.0/me/events/AAMkPRIVATE?$select=body,sensitivity",
  ]);
});

test("calendareventbody : dans l'agenda Teams, seul l'identifiant de l'occurrence détermine le corps", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  p.setResponse((url: string) => {
    assert.ok(url.includes("/beta/me/calendarEvents?"));
    return fakeResponse(JSON.stringify([
      { objectId: "AAMkFIRST01", subject: "Revue", body: { content: "Autre occurrence" } },
      { objectId: "AAMkSECOND1", subject: "Revue", body: { contentType: "text", content: "Ordre du jour\nDécisions" } },
    ]));
  });
  const r = (await p.run("calendareventbody", { eventId: "AAMkSECOND1", day: "2026-11-25" })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, body: "Ordre du jour\nDécisions", format: "text" });
});

// Agenda tel que le middletier de Teams le rend (beta/me/calendarEvents).
const MT_AGENDA = (meet: string) => [
  { objectId: "m1", subject: "Point hebdo", startTime: "2026-11-25T08:45:00Z", endTime: "2026-11-25T09:15:00Z",
    isOnlineMeeting: true, skypeTeamsMeetingUrl: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(meet)}/0?context=%7b%7d`,
    organizerName: "Ana Martin", organizerAddress: "ana@x.test", showAs: "Busy", eventType: "Occurrence", myResponseType: "Accepted", location: "Salle 3" },
  { objectId: "m2", subject: "Congés", startTime: "2026-11-24T23:00:00Z", endTime: "2026-11-25T23:00:00Z", isAllDayEvent: true, showAs: 3, sensitivity: 2, categories: ["Congés"] },
  { objectId: "m0", subject: "Annulée", startTime: "2026-11-24T08:00:00Z", endTime: "2026-11-24T09:00:00Z", isCancelled: true, showAs: "Free", myResponseType: 4 },
];

test("calendarevents : sans jeton Graph dans la page, l'agenda passe par le middletier de Teams, signé du jeton middletier", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const MEET = "19:meeting_abc@thread.v2";
  const calls: { url: string; auth: string }[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.startsWith("https://graph.microsoft.com/")) calls.push({ url, auth: "graph" });
    if (url.includes("/beta/me/calendarEvents")) {
      calls.push({ url, auth: (init && init.headers && init.headers.Authorization) || "" });
      return fakeResponse(JSON.stringify(MT_AGENDA(MEET)));
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(r.ok, true);
  // Graph n'est pas appelé sans jeton (il répondrait 401) ; le middletier l'est, une fois.
  assert.equal(calls.map((c) => c.auth).join(","), "Bearer MT-SECRET");
  assert.ok(calls[0].url.startsWith("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/calendarEvents?StartDate="));
  assert.ok(!/MT-SECRET/.test(JSON.stringify(r)));
  // Triés par début, au vocabulaire de Graph.
  assert.equal(r.events.map((e: any) => e.id).join(","), "m0,m2,m1");
  const [cancelled, off, weekly] = r.events;
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.show_as, "free");
  assert.equal(cancelled.response, "declined");
  assert.equal(weekly.start, "2026-11-25T08:45:00Z");
  assert.equal(weekly.thread, MEET);
  assert.equal(weekly.online, true);
  assert.equal(weekly.show_as, "busy");
  assert.equal(weekly.organizer, "Ana Martin");
  assert.equal(weekly.location, "Salle 3");
  assert.equal(weekly.recurring, true);
  assert.equal(weekly.response, "accepted");
  assert.ok(!("organizerAddress" in weekly) && !/ana@x\.test/.test(JSON.stringify(r)));
  assert.equal(off.all_day, true);
  assert.equal(off.show_as, "oof");
  assert.equal(off.private, true);
  assert.equal(off.categories.join(","), "Congés");
  assert.match(off.start_day, /^2026-11-2[45]$/);
});

test("calendarreminderprobe : relève les champs bruts de Teams et masque les autres données", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const calls: string[] = [];
  p.setResponse((url: string) => {
    calls.push(url);
    return fakeResponse(JSON.stringify({ value: [
      { subject: "Sujet privé", objectId: "event-private", isReminderOn: true, reminderMinutesBeforeStart: 30,
        settings: { alarm: { fireTime: "2026-12-08T09:30:00Z", message: "Texte privé" } } },
      { reminder: { enabled: false, offset: 0 }, reminderMessage: "Autre texte privé" },
      { subject: "Événement sans rappel", startTime: "2026-12-08T10:00:00Z" },
    ] }));
  });
  const { result } = await p.run("calendarreminderprobe", { date: "2026-12-08" });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/beta\/me\/calendarEvents\?StartDate=/);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    ok: true, date: "2026-12-08", total_events: 3, scanned_events: 3, matching_events: 2,
    events: [
      { row: 1, fields: [
        { path: "isReminderOn", type: "boolean", value: true },
        { path: "reminderMinutesBeforeStart", type: "number", value: 30 },
        { path: "settings.alarm", type: "object" },
        { path: "settings.alarm.fireTime", type: "string", value: "2026-12-08T09:30:00Z" },
      ] },
      { row: 2, fields: [
        { path: "reminder", type: "object" },
        { path: "reminder.enabled", type: "boolean", value: false },
        { path: "reminder.offset", type: "number", value: 0 },
        { path: "reminderMessage", type: "string" },
      ] },
    ],
  });
});

test("calendarevents : Graph refuse (jeton révoqué) → l'agenda du middletier ; les deux refusent → l'erreur de Graph", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  let mt = 200;
  p.setResponse((url: string) => {
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) return fakeResponse("{}", { status: 401 });
    if (url.includes("/beta/me/calendarEvents")) return mt === 200 ? fakeResponse(JSON.stringify({ value: MT_AGENDA("19:meeting_abc@thread.v2") })) : fakeResponse("{}", { status: mt });
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(r.ok, true);
  assert.equal(r.events.length, 3);
  mt = 403;
  // Le jeton refusé est écarté (test suivant) : Teams en pose un autre, que Graph refuse aussi.
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET-2" } });
  await new Promise((r) => setImmediate(r));
  const both = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(JSON.stringify(both), JSON.stringify({ ok: false, error: "HTTP 401" }));
});

test("calendarevents : un 401 de Graph écarte le jeton, la lecture suivante ne rappelle pas Graph", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const graphAuth: string[] = [];
  let graph = 401;
  p.setResponse((url: string, init: any) => {
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) {
      graphAuth.push((init && init.headers && init.headers.Authorization) || "");
      return graph === 200 ? fakeResponse(JSON.stringify({ value: [] })) : fakeResponse("{}", { status: graph });
    }
    if (url.includes("/beta/me/calendarEvents")) return fakeResponse(JSON.stringify({ value: MT_AGENDA("19:meeting_abc@thread.v2") }));
    return fakeResponse("{}", { status: 404 });
  });
  const first = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(first.ok, true);
  assert.equal(graphAuth.length, 1);
  // Même jeton, toujours loin de son échéance : Graph n'est plus appelé, le middletier sert.
  const second = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(second.ok, true);
  assert.equal(second.events.length, 3);
  assert.equal(graphAuth.length, 1);
  // Un autre jeton posé par Teams sert aussitôt.
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-NEUF" } });
  await new Promise((r) => setImmediate(r));
  graph = 200;
  const third = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(third.ok, true);
  assert.equal(graphAuth[1], "Bearer GRAPH-NEUF");
});

test("chatmeetings : un 401 de Graph sur l'agenda du jour écarte le jeton (plus d'appel Graph ensuite)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const MEET = "19:meeting_refus401@thread.v2";
  const start = new Date("2026-11-24T11:01:05").getTime();
  const end = new Date("2026-11-24T12:11:22").getTime();
  const msgs = [
    { id: String(start), messagetype: "Event/Call", content: "<partlist></partlist>" },
    { id: String(end), messagetype: "Event/Call", content: "<ended/>" },
  ];
  let graphCalls = 0;
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/")) {
      graphCalls++;
      return fakeResponse("{}", { status: 401 });
    }
    if (url.includes("/beta/me/calendarEvents")) return fakeResponse(JSON.stringify({ value: [] }));
    if (url.includes(`/conversations/${encodeURIComponent(MEET)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("chatmeetings", { threads: [MEET], topics: { [MEET]: "Point hebdo" } })).result;
  // Le créneau de l'appel reste, la lecture n'échoue pas.
  assert.equal(r.chats[0].recaps[0].when, "mardi 24 novembre 2026 11:01 - 12:11");
  assert.equal(graphCalls, 1);
  // L'agenda, lu ensuite avec le même jeton : Graph n'est pas rappelé.
  const cal = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(cal.ok, true);
  assert.equal(graphCalls, 1);
});

test("chatmeetings : réunion de canal, lue dans le fil de sa publication (« canal;messageid=… »)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const CHAN = "19:canal42@thread.tacv2;messageid=1795000000000";
  const iso = (s: string) => new Date(s).toISOString();
  const t = (s: string) => new Date(s).getTime();
  const msgs = [
    { id: "1795000000000", messagetype: "RichText/Html", content: "<p>Revue d'équipe</p>" },
    { id: String(t("2026-11-26T10:00:30")), messagetype: "Event/Call", content: `<partlist><meetingdetails><starttime>${iso("2026-11-26T10:00:00")}</starttime><endtime>${iso("2026-11-26T11:00:00")}</endtime></meetingdetails></partlist>` },
    { id: String(t("2026-11-26T10:58:00")), messagetype: "Event/Call", content: "<ended/>" },
  ];
  const seen: string[] = [];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.includes("/messages")) seen.push(url);
    if (url.includes(`/conversations/${encodeURIComponent(CHAN)}/messages`)) return fakeResponse(JSON.stringify({ messages: msgs }));
    return fakeResponse("{}", { status: 404 });
  });
  // Le canal seul (sans publication) n'est pas lu : ce n'est pas le fil d'une réunion.
  const r = (await p.run("chatmeetings", { threads: [CHAN, "19:canal42@thread.tacv2"] })).result;
  assert.equal(r.chats.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(r.chats[0].thread, CHAN);
  assert.equal(r.chats[0].recaps.length, 1);
  assert.equal(r.chats[0].recaps[0].when, "jeudi 26 novembre 2026 10:00 - 11:00");
  // Une réunion de canal sans transcription est gardée, comme une conversation de réunion.
  assert.equal(r.chats[0].recaps[0].transcript, false);
});

test("calendarevents : une réunion de canal donne le canal ET l'id de sa publication", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const join = (t: string, n: string) => `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(t)}/${n}?context=x`;
  const value = [
    { id: "c", subject: "Revue", start: { dateTime: "2026-11-26T09:00:00" }, end: { dateTime: "2026-11-26T10:00:00" }, onlineMeeting: { joinUrl: join("19:canal42@thread.tacv2", "1795000000000") } },
    { id: "m", subject: "Point", start: { dateTime: "2026-11-26T11:00:00" }, end: { dateTime: "2026-11-26T12:00:00" }, onlineMeeting: { joinUrl: join("19:meeting_x@thread.v2", "0") } },
  ];
  p.setResponse((url: string) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView")) return fakeResponse(JSON.stringify({ value }));
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("calendarevents", { start: "2026-11-23", end: "2026-11-29" })).result;
  assert.equal(r.events[0].thread, "19:canal42@thread.tacv2");
  assert.equal(r.events[0].root, "1795000000000");
  assert.equal(r.events[1].thread, "19:meeting_x@thread.v2");
  assert.equal(r.events[1].root, "");
});

test("graphtranscript : la réunion par son lien, la transcription de CETTE occurrence, seul le .vtt sort", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const JOIN = "https://teams.microsoft.com/l/meetup-join/19%3acanal42%40thread.tacv2/1795000000000?context=%7b%22Tid%22%3a%22t%22%7d";
  // Sans jeton Graph vu dans la page : rien n'est demandé.
  const none = (await p.run("graphtranscript", { joinUrl: JOIN, at: 1 })).result;
  assert.equal(none.ok, false);
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const urls: string[] = [];
  const at = new Date("2026-11-26T10:58:00Z").getTime();
  let transcripts: any[] = [
    { id: "old", createdDateTime: "2026-11-19T10:01:00Z", endDateTime: "2026-11-19T10:59:00Z" },
    { id: "this", createdDateTime: "2026-11-26T10:01:00Z", endDateTime: "2026-11-26T10:58:30Z" },
  ];
  let meetings = 200;
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/")) {
      urls.push(url);
      assert.equal(init.headers.Authorization, "Bearer GRAPH-SECRET");
      if (url.includes("/me/onlineMeetings?")) return fakeResponse(JSON.stringify({ value: [{ id: "MSo1N2Y5" }] }), { status: meetings });
      if (url.endsWith("/transcripts")) return fakeResponse(JSON.stringify({ value: transcripts }));
      if (url.includes("/transcripts/this/content")) return fakeResponse("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Ana Martin>Bonjour</v>\n", { contentType: "text/vtt" });
    }
    return fakeResponse("{}", { status: 404 });
  });
  const r = (await p.run("graphtranscript", { joinUrl: JOIN, at })).result;
  assert.equal(r.ok, true, r.error);
  assert.ok(r.vtt.startsWith("WEBVTT") && r.vtt.includes("<v Ana Martin>Bonjour</v>"));
  assert.ok(decodeURIComponent(urls[0]).includes(`JoinWebUrl eq '${JOIN}'`));
  assert.ok(urls[1].endsWith("/me/onlineMeetings/MSo1N2Y5/transcripts"));
  assert.ok(urls[2].includes("/transcripts/this/content?$format=text/vtt"));
  assert.ok(!/GRAPH-SECRET/.test(JSON.stringify(r)));
  // Pas de transcription près de cette occurrence : « none », pas celle d'une autre semaine.
  transcripts = [transcripts[0]];
  assert.equal((await p.run("graphtranscript", { joinUrl: JOIN, at })).result.reason, "none");
  // Droit absent du jeton : « denied ».
  meetings = 403;
  assert.equal((await p.run("graphtranscript", { joinUrl: JOIN, at })).result.reason, "denied");
  // Lien qui n'est pas une réunion Teams : refusé sans appel.
  const n = urls.length;
  assert.equal((await p.run("graphtranscript", { joinUrl: "https://evil.test/l/meetup-join/x", at })).result.ok, false);
  assert.equal(urls.length, n);
});

test("graphtranscript : jeton Graph refusé (401) → « error » à réessayer, jeton écarté, un nouveau jeton sert aussitôt", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const JOIN = "https://teams.microsoft.com/l/meetup-join/19%3acanal42%40thread.tacv2/1795000000000?context=%7b%22Tid%22%3a%22t%22%7d";
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-SECRET" } });
  await new Promise((r) => setImmediate(r));
  const auth: string[] = [];
  p.setResponse((url: string, init: any) => {
    if (url.includes("/authsvc/")) return fakeResponse(AUTHZ_TWO);
    if (url.startsWith("https://graph.microsoft.com/") && !url.endsWith("/me/events")) {
      const a = (init && init.headers && init.headers.Authorization) || "";
      auth.push(a);
      if (a !== "Bearer GRAPH-NEUF") return fakeResponse("{}", { status: 401 });
      if (url.includes("/me/onlineMeetings?")) return fakeResponse(JSON.stringify({ value: [{ id: "MSo1N2Y5" }] }));
      if (url.endsWith("/transcripts")) return fakeResponse(JSON.stringify({ value: [{ id: "this", createdDateTime: "2026-11-26T10:01:00Z", endDateTime: "2026-11-26T10:58:30Z" }] }));
      if (url.includes("/transcripts/this/content")) return fakeResponse("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Ana Martin>Bonjour</v>\n", { contentType: "text/vtt" });
    }
    return fakeResponse("{}", { status: 404 });
  });
  const at = new Date("2026-11-26T10:58:00Z").getTime();
  // Un 401 n'est pas un droit absent : pas « denied » (qui retire le bouton pour réessayer).
  const first = (await p.run("graphtranscript", { joinUrl: JOIN, at })).result;
  assert.equal(first.ok, false);
  assert.equal(first.reason, "error");
  assert.match(first.error, /réessaie/);
  assert.equal(auth.length, 1);
  // Même jeton : plus aucun appel Graph.
  const again = (await p.run("graphtranscript", { joinUrl: JOIN, at })).result;
  assert.equal(again.reason, "error");
  assert.equal(auth.length, 1);
  // Teams pose un autre jeton : la lecture passe.
  await p.ctx.window.fetch("https://graph.microsoft.com/v1.0/me/events", { headers: { authorization: "Bearer GRAPH-NEUF" } });
  await new Promise((r) => setImmediate(r));
  const ok = (await p.run("graphtranscript", { joinUrl: JOIN, at })).result;
  assert.equal(ok.ok, true, ok.error);
  assert.ok(auth.length > 1 && auth.slice(1).every((a) => a === "Bearer GRAPH-NEUF"), JSON.stringify(auth));
});


// --- Exploration Outlook : droits des jetons et sonde de la boîte mail ------------------
const graphJwt = (scp: string, expSeconds = 3600, tag = "G") => {
  const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `Bearer ${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + expSeconds, aud: "https://graph.microsoft.com", scp, tag })}.SIG-${tag}`;
};
const graphCall = async (p: any, path: string, token: string) => {
  await p.ctx.window.fetch(`https://graph.microsoft.com${path}`, { headers: { authorization: token } });
  await new Promise((r) => setImmediate(r));
};

test("diagnose : droits des jetons par audience, des noms seulement, jamais le jeton", async () => {
  const p = teamsPage();
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(3600, undefined, "MT"));
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Calendars.ReadWrite Mail.ReadWrite Mail.Send", 3600, "GRAPH"));
  p.setResponse(() => fakeResponse("{}", { status: 403 }));
  const diag = (await p.run("diagnose")).result;
  const graph = diag.token_grants.find((g: any) => g.aud === "https://graph.microsoft.com");
  assert.equal(JSON.stringify(graph.scopes), JSON.stringify(["Calendars.ReadWrite", "Mail.ReadWrite", "Mail.Send"]));
  assert.equal(graph.state, "valid");
  assert.ok(diag.token_grants.some((g: any) => g.aud === "https://api.spaces.skype.com"));
  assert.ok(!/GRAPH|SIG-|Bearer/.test(JSON.stringify(diag.token_grants)), "jeton dans token_grants");
});

test("diagnose : la sonde mail rend le statut de Graph, sans corps", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse((url: string) => (url.includes("/mailFolders/inbox") ? fakeResponse('{"id":"SECRET-INBOX"}') : fakeResponse("{}")));
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.mail_probe.ok, true);
  assert.equal(diag.mail_probe.status, 200);
  assert.ok(!/SECRET-INBOX/.test(JSON.stringify(diag)), "corps de la boîte dans diagnose");
  const call = p.fetchCalls.find((c: any) => c.url.includes("/mailFolders/inbox"));
  assert.ok(call && /GRAPH/.test(call.init.headers.Authorization));
});

test("diagnose : sans jeton Graph, la sonde mail n'appelle rien", async () => {
  const p = teamsPage();
  await teamsCall(p, "/api/mt/part/emea-03/beta/users/tenantsv2", mtJwt(3600, undefined, "MT"));
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.mail_probe.reason, "no_graph_token");
  assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("/mailFolders/")));
});


// --- Mails Outlook : boîte de réception et fil, lus sur Graph dans la page -----------------
const MAIL_CONV = "AAQkADAwATM0MDAAMS1iNjc0LTVjZjQtMDACLTAwCgAQAJk3pE8dGk1Nqz8";
const graphMail = (over: any = {}) => ({
  id: "m1",
  conversationId: MAIL_CONV,
  subject: "Devis allée",
  from: { emailAddress: { name: "Ana Martin", address: "ana@ex.fr" } },
  toRecipients: [{ emailAddress: { name: "Moi", address: "moi@ex.fr" } }],
  ccRecipients: [],
  receivedDateTime: "2026-11-30T08:12:00Z",
  isRead: false,
  bodyPreview: "Bonjour, voici le devis",
  hasAttachments: true,
  importance: "high",
  inferenceClassification: "focused",
  isDraft: false,
  "@odata.etag": "SECRET-ETAG",
  ...over,
});

test("maillist : la boîte de réception lue sur Graph avec le jeton de Teams, champs bornés", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse(() => fakeResponse(JSON.stringify({ value: [graphMail(), graphMail({ id: "m2", inferenceClassification: "other", isRead: true })] })));
  const before = p.fetchCalls.length;
  const r = (await p.run("maillist", { top: 500 })).result;
  assert.equal(r.ok, true);
  const call = p.fetchCalls[before];
  assert.match(call.url, /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/mailFolders\/inbox\/messages\?/);
  assert.match(call.url, /\$top=100\b/);
  assert.match(call.init.headers.Authorization, /GRAPH/);
  assert.equal(r.messages.length, 2);
  assert.equal(r.messages[0].from.name, "Ana Martin");
  assert.equal(r.messages[0].focused, true);
  assert.equal(r.messages[1].focused, false);
  assert.ok(!/SECRET-ETAG|Bearer|SIG-/.test(JSON.stringify(r)));
});

test("mailthread : un fil en texte, du plus ancien au plus récent, sans la citation", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse(() =>
    fakeResponse(JSON.stringify({ value: [
      graphMail({ id: "m2", receivedDateTime: "2026-11-30T10:00:00Z", uniqueBody: { content: "Merci !\r\n\r\n\r\n\r\nDamien" } }),
      graphMail({ id: "m1", uniqueBody: { content: "Bonjour,\r\nvoici le devis." } }),
      graphMail({ id: "intrus", conversationId: "AUTRECONVERSATION" }),
    ] })),
  );
  const before = p.fetchCalls.length;
  const r = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  const call = p.fetchCalls[before];
  assert.match(decodeURIComponent(call.url), new RegExp(`conversationId eq '${MAIL_CONV}'`));
  assert.equal(call.init.headers.Prefer, 'outlook.body-content-type="text"');
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.id)), JSON.stringify(["m1", "m2"]));
  assert.equal(r.messages[0].body, "Bonjour,\nvoici le devis.");
  assert.equal(r.messages[1].body, "Merci !\n\nDamien");
});

test("mailthread : conserve le tableau HTML et relit en texte un corps HTML trop volumineux", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const table = '<table><tr><td>Version actuelle</td><td>Fabric</td></tr></table><div id="divRplyFwdMsg">Message précédent</div>';
  p.setResponse((url, init) => {
    if (!url.includes("/messages?")) return fakeResponse("{}");
    const text = init.headers.Prefer === 'outlook.body-content-type="text"';
    assert.match(new URL(url).searchParams.get("$select") ?? "", /,body$/);
    const body = (content: string) => ({ contentType: text ? "text" : "html", content });
    return fakeResponse(JSON.stringify({ value: [
      graphMail({ id: "m1", body: body(text ? "Version actuelle Fabric" : table) }),
      graphMail({ id: "m2", body: body(text ? "Texte complet" : "a".repeat(250_001)) }),
    ] }));
  });
  const before = p.fetchCalls.length;
  const result = (await p.run("mailthread", { conversationId: MAIL_CONV, rich: true })).result;
  assert.equal(p.fetchCalls[before].init.headers.Prefer, 'outlook.body-content-type="html"');
  assert.equal(p.fetchCalls[before + 1].init.headers.Prefer, 'outlook.body-content-type="text"');
  assert.equal(result.messages[0].body_html, table);
  assert.equal(result.messages[1].body_html, undefined);
  assert.equal(result.messages[1].body, "Texte complet");
});

test("mailthread : un id de conversation qui n'en est pas un n'appelle rien", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const before = p.fetchCalls.length;
  const r = (await p.run("mailthread", { conversationId: "x' or 1 eq 1" })).result;
  assert.equal(r.ok, false);
  assert.equal(p.fetchCalls.length, before);
});

test("maillist : sans jeton Graph, rien n'est appelé ; Graph 403, la raison remonte", async () => {
  const p = teamsPage();
  const r = (await p.run("maillist")).result;
  assert.equal(r.reason, "no_graph_token");
  assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("/mailFolders/")));
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Calendars.Read", 3600, "GRAPH"));
  p.setResponse(() => fakeResponse('{"error":{"code":"ErrorAccessDenied"}}', { status: 403 }));
  const denied = (await p.run("maillist")).result;
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "forbidden");
});


// --- Mails Outlook : gestes (lu, archive, brouillon, envoi), vérifiés puis prouvés ----------
const MAIL_ID = "AAMkADAwATM0MDAAMS1iNjc0LTVjZjQtMDACLTAwCgBGAAAD";
const DRAFT_ID = "AAMkADAwATM0MDAAMS1iNjc0LTVjZjQtMDACLTAwDRAFT01";
const mailPage = async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.ReadWrite Mail.Send", 3600, "GRAPH"));
  return p;
};
const jsonRes = (o: any, status = 200) => fakeResponse(JSON.stringify(o), { status });
// Une boîte Outlook factice : le mail visé, un brouillon, Éléments envoyés.
//   send       : ce que répond /send ("throw" = réponse perdue, ou un statut HTTP) ;
//   delivered  : le mail part-il quand /send ne répond pas 2xx ?
//   sentBefore : ids déjà dans Éléments envoyés avant l'envoi ; sentFails : ce relevé échoue ;
//   gone       : après l'envoi, le brouillon n'existe plus ; to : destinataires du brouillon.
type OutlookOver = { conv?: string; preview?: string; send?: "throw" | number; delivered?: boolean; sentBefore?: string[]; sentFails?: boolean; gone?: boolean; to?: string[]; denyMove?: boolean };
const outlook = (over: OutlookOver = {}) => {
  const state = { isRead: false, draftBody: "", sent: false, sendTried: false, patched: [] as any[] };
  // L'aperçu que Graph tire du corps posé : paragraphes séparés, balises ôtées, entités décodées.
  const previewOf = (html: string) =>
    html.replace(/<\/p>|<br>/g, "\r\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").slice(0, 255);
  return {
    state,
    route: (url: string, init: any) => {
      const method = (init && init.method) || "GET";
      const body = init && init.body ? JSON.parse(init.body) : null;
      if (url.includes(`/messages/${DRAFT_ID}/send`)) {
        state.sendTried = true;
        if (over.send === "throw") {
          state.sent = over.delivered === true;
          throw new Error("connexion coupée");
        }
        if (typeof over.send === "number") {
          state.sent = over.delivered === true;
          return jsonRes({ error: { code: "ErrorSendRefused", message: "refus" } }, over.send);
        }
        state.sent = true;
        return fakeResponse("", { status: 202, contentType: "" });
      }
      if (url.includes(`/messages/${DRAFT_ID}`) && method === "PATCH") {
        state.draftBody = body.body.content;
        return jsonRes({ id: DRAFT_ID });
      }
      if (url.includes(`/messages/${DRAFT_ID}`)) {
        if (state.sendTried && over.gone) return jsonRes({ error: { code: "ErrorItemNotFound" } }, 404);
        return jsonRes({ id: DRAFT_ID, isDraft: true, conversationId: MAIL_CONV, changeKey: "v1", bccRecipients: [],
          body: { content: state.draftBody }, bodyPreview: over.preview ?? previewOf(state.draftBody),
          webLink: "https://outlook.office365.com/owa/?ItemID=x",
          toRecipients: (over.to ?? ["ana@ex.fr"]).map((address) => ({ emailAddress: { name: "Ana Martin", address } })), ccRecipients: [] });
      }
      if (url.includes("/createReply"))
        return jsonRes({ id: DRAFT_ID, body: { contentType: "html", content: "<html><body><p>Signature</p><blockquote>origine</blockquote></body></html>" } }, 201);
      if (url.includes(`/messages/${MAIL_ID}/move`))
        return over.denyMove ? jsonRes({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }, 403) : jsonRes({ id: "NEWID", parentFolderId: "archive" }, 201);
      if (url.includes(`/messages/${MAIL_ID}`) && method === "PATCH") {
        state.isRead = body.isRead;
        state.patched.push(body);
        return jsonRes({ id: MAIL_ID });
      }
      if (url.includes(`/messages/${MAIL_ID}`)) return jsonRes({ id: MAIL_ID, conversationId: over.conv ?? MAIL_CONV, isRead: state.isRead, subject: "Devis" });
      if (url.includes("/sentitems/")) {
        if (over.sentFails) return jsonRes({ error: { code: "ServiceUnavailable" } }, 503);
        const ids = new Set(over.sentBefore ?? []);
        if (state.sent) ids.add("S1");
        return jsonRes({ value: [...ids].map((id) => ({ id })) });
      }
      return jsonRes({});
    },
  };
};
const SEND = { action: "send", id: MAIL_ID, conversationId: MAIL_CONV, text: "Merci Ana, je valide le lot 2.", expect: ["ana@ex.fr"] };
const sends = (p: any) => p.fetchCalls.filter((c: any) => c.url.endsWith("/send")).length;

test("mailgesture read : marque lu, puis relit pour le prouver", async () => {
  const p = await mailPage();
  const o = outlook();
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "read", id: MAIL_ID, conversationId: MAIL_CONV, read: true })).result;
  assert.equal(r.ok, true);
  assert.equal(o.state.isRead, true);
});

test("mailgesture : un mail qui n'est plus dans la conversation n'est pas touché", async () => {
  const p = await mailPage();
  const o = outlook({ conv: "AUTRECONVERSATIONXX" });
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "read", id: MAIL_ID, conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, false);
  assert.equal(o.state.patched.length, 0);
  assert.ok(!p.fetchCalls.some((c: any) => c.init && c.init.method === "PATCH"));
});

test("mailgesture draft : le texte en tête du corps préparé, échappé, signature et citation gardées", async () => {
  const p = await mailPage();
  const o = outlook();
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Merci Ana, je valide le lot 2.\n\n<b>Damien</b>" })).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.draft_id, DRAFT_ID);
  assert.match(r.web_link, /^https:\/\/outlook\.office365\.com\//);
  assert.match(o.state.draftBody, /<body><div><p>Merci Ana, je valide le lot 2\.<\/p><p>&lt;b&gt;Damien&lt;\/b&gt;<\/p><\/div><p>Signature<\/p><blockquote>origine<\/blockquote>/);
  assert.equal(o.state.sent, false);
  assert.ok(p.fetchCalls.some((c: any) => c.url.endsWith(`/messages/${MAIL_ID}/createReply`)));
});

test("mailgesture draft : le HTML Dedalus précède le corps préparé par Graph", async () => {
  const p = await mailPage();
  const o = outlook({ preview: "Point confirmé Signature origine" });
  p.setResponse(o.route);
  const rich = '<h2 style="color:#1d4f91;">Point confirmé</h2>';
  const r = (await p.run("mailgesture", {
    action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Point confirmé", renderedHtml: rich,
    signature: "Camille\nSupport",
  })).result;
  assert.equal(r.ok, true, r.error);
  assert.ok(o.state.draftBody.includes(`<body>${rich}<div><p>Camille<br>Support</p></div><p>Signature</p><blockquote>origine</blockquote>`));
  assert.equal(o.state.sendTried, false);
});

test("mailgesture preview : Graph relit le corps avec la signature puis envoie ce brouillon", async () => {
  const p = await mailPage();
  const o = outlook();
  p.setResponse(o.route);
  const rich = "<p><strong>Merci Ana</strong></p>";
  const preview = (await p.run("mailgesture", { ...SEND, action: "preview", text: "Merci Ana", renderedHtml: rich })).result;
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.body_html, o.state.draftBody);
  assert.ok(preview.body_html.includes(`${rich}<p>Signature</p>`));
  assert.equal(sends(p), 0);
  const sent = (await p.run("mailgesture", { ...SEND, text: "", previewId: preview.draft_id })).result;
  assert.equal(sent.sent, true, sent.error);
  assert.equal(sends(p), 1);
  assert.equal(p.fetchCalls.filter((c: any) => c.url.endsWith("/createReply")).length, 1);
});

test("mailgesture draft all : répondre à tous passe par createReplyAll", async () => {
  const p = await mailPage();
  const o = outlook();
  p.setResponse(o.route);
  await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Merci Ana, je valide le lot 2.", all: true });
  assert.ok(p.fetchCalls.some((c: any) => c.url.endsWith(`/messages/${MAIL_ID}/createReplyAll`)));
});

test("mailgesture send : envoyé une fois, prouvé dans Éléments envoyés", async () => {
  const p = await mailPage();
  const o = outlook({ sentBefore: ["S0"] });
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sent, true);
  assert.equal(sends(p), 1);
  // Le relevé d'Éléments envoyés précède l'envoi, par id, sans horloge.
  const calls = p.fetchCalls.map((c: any) => c.url);
  const snap = calls.findIndex((u: string) => u.includes("/sentitems/"));
  assert.ok(snap >= 0 && snap < calls.findIndex((u: string) => u.endsWith("/send")));
  assert.ok(!/sentDateTime/.test(calls[snap]));
});

test("mailgesture send : un mail déjà dans Éléments envoyés ne prouve rien, « uncertain » et jamais renvoyé", async () => {
  const p = await mailPage();
  const o = outlook({ sentBefore: ["S1"] });
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(r.draft_left, undefined);
  assert.equal(sends(p), 1);
});

test("mailgesture send : sans destinataires confirmés, rien n'est créé ni envoyé", async () => {
  for (const expect of [undefined, [], [""], Array(61).fill("a@ex.fr"), ["x".repeat(201)]]) {
    const p = await mailPage();
    p.setResponse(outlook().route);
    const r = (await p.run("mailgesture", { ...SEND, expect })).result;
    assert.equal(r.ok, false);
    assert.equal(r.reason, "error");
    assert.ok(!p.fetchCalls.some((c: any) => /createReply|\/send$/.test(c.url)));
  }
});

test("mailgesture send : Outlook vise d'autres destinataires que ceux confirmés, rien ne part", async () => {
  for (const to of [["support@vendeur.com"], ["ana@ex.fr", "liste@ex.fr"], []]) {
    const p = await mailPage();
    const o = outlook({ to });
    p.setResponse(o.route);
    const r = (await p.run("mailgesture", SEND)).result;
    assert.equal(r.ok, false);
    assert.equal(r.reason, "recipients_changed");
    assert.equal(r.draft_left, true);
    assert.match(r.web_link, /^https:\/\/outlook\.office365\.com\//);
    assert.equal(JSON.stringify(r.to.map((w: any) => w.address)), JSON.stringify(to));
    assert.equal(sends(p), 0);
    assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("/sentitems/")));
  }
});

test("mailgesture send : la casse des adresses ne compte pas", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ to: ["Ana@Ex.fr"] }).route);
  const r = (await p.run("mailgesture", { ...SEND, expect: ["ANA@ex.fr"] })).result;
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("mailgesture send : brouillon non relu avant l'envoi, « pas envoyé » et non « uncertain »", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ preview: "Autre chose" }).route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
  assert.equal(r.draft_left, true);
  assert.match(r.error, /rien n'a été envoyé/);
  assert.equal(sends(p), 0);
});

test("mailgesture send : Éléments envoyés illisible avant l'envoi, rien ne part", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ sentFails: true }).route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
  assert.equal(r.draft_left, true);
  assert.equal(sends(p), 0);
});

test("mailgesture send : réponse de /send perdue ou 503 mais mail parti, prouvé donc envoyé", async () => {
  for (const send of ["throw", 503] as const) {
    const p = await mailPage();
    p.setResponse(outlook({ send, delivered: true }).route);
    const r = (await p.run("mailgesture", SEND)).result;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.sent, true);
    assert.equal(sends(p), 1);
  }
});

test("mailgesture send : réponse perdue, rien dans Éléments envoyés, brouillon disparu : « uncertain »", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ send: "throw", gone: true }).route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(r.draft_left, undefined);
  assert.equal(sends(p), 1);
});

test("mailgesture send : 503 et le brouillon est toujours là : pas envoyé, brouillon gardé", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ send: 503 }).route);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
  assert.equal(r.draft_left, true);
  assert.equal(sends(p), 1);
});

test("mailgesture send : un 400 ou un 403 de /send est un refus net, dit comme un envoi refusé", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ send: 400 }).route);
  const bad = (await p.run("mailgesture", SEND)).result;
  assert.equal(bad.reason, "error");
  assert.equal(bad.draft_left, true);
  // Pas de boucle de preuve : seul le relevé d'avant l'envoi a lu Éléments envoyés.
  assert.equal(p.fetchCalls.filter((c: any) => c.url.includes("/sentitems/")).length, 1);
  const q = await mailPage();
  q.setResponse(outlook({ send: 403 }).route);
  const denied = (await q.run("mailgesture", SEND)).result;
  assert.equal(denied.reason, "forbidden");
  assert.equal(denied.draft_left, true);
  assert.match(denied.error, /mail non envoyé/);
  assert.ok(!/lire/.test(denied.error), denied.error);
  assert.equal(sends(q), 1);
});

test("mailgesture send : le droit d'envoyer est lu sur le jeton qui signera l'envoi", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.ReadWrite Mail.Send", 7200, "AVEC"));
  // Le dernier jeton posé sur l'hôte signe /messages/{id}/send : il n'a pas Mail.Send.
  await graphCall(p, "/v1.0/me/drive", graphJwt("Mail.ReadWrite", 3600, "SANS"));
  p.setResponse(outlook().route);
  assert.equal((await p.run("mailready")).result.can_send, false);
  const r = (await p.run("mailgesture", SEND)).result;
  assert.equal(r.reason, "forbidden");
  assert.ok(!p.fetchCalls.some((c: any) => /createReply|\/send$/.test(c.url)));
});

test("mailgesture draft : plusieurs paragraphes, « & » et chevrons, relus dans l'aperçu du brouillon", async () => {
  const p = await mailPage();
  const o = outlook();
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Bonjour Ana,\n\nJe valide le lot 2 & le <lot 3>.\n\nDamien" })).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(o.state.draftBody, /<p>Bonjour Ana,<\/p><p>Je valide le lot 2 &amp; le &lt;lot 3&gt;\.<\/p>/);
});

test("mailgesture archive : un 403 sur le déplacement parle d'archiver, pas de lire la boîte", async () => {
  const p = await mailPage();
  p.setResponse(outlook({ denyMove: true }).route);
  const r = (await p.run("mailgesture", { action: "archive", id: MAIL_ID, conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "forbidden");
  assert.match(r.error, /mail non archivé/);
  assert.match(r.error, /ErrorAccessDenied/);
  assert.ok(!/lire/.test(r.error), r.error);
});

test("mailgesture draft : un brouillon qui ne relit pas le texte n'est pas déclaré prêt", async () => {
  const p = await mailPage();
  const o = outlook({ preview: "Autre chose" });
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Merci Ana, je valide le lot 2." })).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(r.draft_left, true);
});

test("mailgesture archive : déplacé dans Archive", async () => {
  const p = await mailPage();
  p.setResponse(outlook().route);
  const r = (await p.run("mailgesture", { action: "archive", id: MAIL_ID, conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, true);
  const move = p.fetchCalls.find((c: any) => c.url.endsWith("/move"));
  assert.equal(JSON.parse(move.init.body).destinationId, "archive");
});


// --- Mails : la sensibilité en propriété étendue, le détail des refus, l'envoi sans Mail.Send -----
test("maillist : jamais `sensitivity` dans $select (Graph rend 400), la sensibilité vient de 0x0036", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.ReadWrite", 3600, "GRAPH"));
  p.setResponse((url: string) =>
    url.includes("/mailFolders/inbox/messages")
      ? fakeResponse(JSON.stringify({ value: [
          graphMail({ singleValueExtendedProperties: [{ id: "Integer 0x36", value: "3" }] }),
          graphMail({ id: "m2", singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }] }),
          graphMail({ id: "m3" }),
          graphMail({ id: "m4", singleValueExtendedProperties: [{ id: "Integer 0x36", value: "7" }] }),
          graphMail({ id: "m5", singleValueExtendedProperties: [{ id: "Integer 0x36", value: "abc" }] }),
          graphMail({ id: "m6", singleValueExtendedProperties: [{ id: "Integer 0x36", value: null }] }),
          graphMail({ id: "m7", singleValueExtendedProperties: [{ id: "Integer 0x36", value: 1 }] }),
        ] }))
      : fakeResponse(JSON.stringify({ displayName: "Damien", mail: "damien@ex.fr" })),
  );
  const before = p.fetchCalls.length;
  const r = (await p.run("maillist")).result;
  const url = decodeURIComponent(p.fetchCalls[before].url);
  const select = /\$select=([^&]*)/.exec(url)![1].split(",");
  assert.ok(!select.includes("sensitivity"), url);
  assert.match(url, /\$expand=singleValueExtendedProperties\(\$filter=id eq 'Integer 0x0036'\)/);
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.sensitivity)), JSON.stringify(["confidential", "private", "normal", "unknown", "unknown", "unknown", "personal"]));
  assert.equal(r.can_send, false);
});

test("maillist : un 400 de Graph remonte avec son code et son message", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse(() => fakeResponse(JSON.stringify({ error: { code: "RequestBroker--ParseUri", message: "Could not find a property named 'x'." } }), { status: 400 }));
  const r = (await p.run("maillist")).result;
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 400 \(RequestBroker--ParseUri : Could not find a property named 'x'\.\)/);
});

test("mailgesture send : sans Mail.Send, refusé avant de créer le moindre brouillon", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.ReadWrite", 3600, "GRAPH"));
  const o = outlook();
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { ...SEND, text: "Merci Ana" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "forbidden");
  assert.match(r.error, /Mail\.Send/);
  assert.ok(!p.fetchCalls.some((c: any) => /createReply|\/send$/.test(c.url)));
});


// --- Mails : fil paginé, Reply-To, jeton refusé par Graph, sondage passif -------------------
const threadPage = (ids: string[], next = "", over: any = {}) =>
  fakeResponse(JSON.stringify({ value: ids.map((id, i) => graphMail({ id, receivedDateTime: `2026-11-30T08:${String(10 + i)}:00Z`, ...over })), ...(next ? { "@odata.nextLink": next } : {}) }));
const ME_RES = () => fakeResponse(JSON.stringify({ displayName: "Damien", mail: "damien@ex.fr" }));
const isMe = (url: string) => /\/v1\.0\/me\?/.test(url);

test("mailthread : les pages suivantes sont lues (Prefer renvoyé), le fil entier et `me` sortent", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const NEXT = "https://graph.microsoft.com/v1.0/me/messages?$skip=50";
  p.setResponse((url: string) =>
    isMe(url) ? ME_RES()
      : url === NEXT ? threadPage(["m3"], "", { receivedDateTime: "2026-11-30T09:00:00Z", singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }] })
        : threadPage(["m1", "m2"], NEXT));
  const before = p.fetchCalls.length;
  const r = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, true);
  assert.equal(r.truncated, false);
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.id)), JSON.stringify(["m1", "m2", "m3"]));
  assert.equal(r.messages[2].sensitivity, "private");
  assert.equal(JSON.stringify(r.me), JSON.stringify({ name: "Damien", address: "damien@ex.fr" }));
  const pages = p.fetchCalls.slice(before).filter((c: any) => !isMe(c.url));
  assert.equal(pages.length, 2);
  assert.equal(pages[1].url, NEXT);
  for (const c of pages) {
    assert.equal(c.init.headers.Prefer, 'outlook.body-content-type="text"');
    assert.match(c.init.headers.Authorization, /GRAPH/);
  }
});

test("mailthread : au plus 4 pages, puis `truncated` ; un lien hors Graph n'est pas suivi", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  let n = 0;
  p.setResponse((url: string) => (isMe(url) ? ME_RES() : threadPage([`p${++n}`], `https://graph.microsoft.com/v1.0/me/messages?$skip=${n * 50}`)));
  let before = p.fetchCalls.length;
  const capped = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  assert.equal(capped.ok, true);
  assert.equal(capped.truncated, true);
  assert.equal(capped.messages.length, 4);
  assert.equal(p.fetchCalls.slice(before).filter((c: any) => !isMe(c.url)).length, 4);

  p.setResponse((url: string) => (isMe(url) ? ME_RES() : threadPage(["m1"], "https://evil.example.com/v1.0/me/messages?$skip=50")));
  before = p.fetchCalls.length;
  const foreign = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  assert.equal(foreign.truncated, true);
  assert.equal(p.fetchCalls.slice(before).filter((c: any) => !isMe(c.url)).length, 1);
  assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("evil.example.com")));
});

test("mailthread : une page suivante en échec fait échouer tout le fil, jamais un fil partiel", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const NEXT = "https://graph.microsoft.com/v1.0/me/messages?$skip=50";
  p.setResponse((url: string) => (url === NEXT ? fakeResponse('{"error":{"code":"ServiceUnavailable"}}', { status: 503 }) : threadPage(["m1"], NEXT)));
  const r = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "error");
  assert.equal(r.messages, undefined);
});

test("mailthread : la sensibilité vient de 0x0036, jamais de $select", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse((url: string) =>
    isMe(url) ? ME_RES()
      : fakeResponse(JSON.stringify({ value: [
          graphMail({ id: "m1", receivedDateTime: "2026-11-30T08:00:00Z", singleValueExtendedProperties: [{ id: "Integer 0x36", value: "3" }] }),
          graphMail({ id: "m2", receivedDateTime: "2026-11-30T09:00:00Z", singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }] }),
          graphMail({ id: "m3", receivedDateTime: "2026-11-30T10:00:00Z" }),
        ] })));
  const before = p.fetchCalls.length;
  const r = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  const url = decodeURIComponent(p.fetchCalls[before].url);
  const select = /\$select=([^&]*)/.exec(url)![1].split(",");
  assert.ok(!select.includes("sensitivity"), url);
  assert.match(url, /\$expand=singleValueExtendedProperties\(\$filter=id eq 'Integer 0x0036'\)/);
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.sensitivity)), JSON.stringify(["confidential", "private", "normal"]));
});

test("maillist : Reply-To demandé à Graph et rendu borné dans `reply_to`", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const many = Array.from({ length: 40 }, (_, i) => ({ emailAddress: { name: `Liste ${i}`, address: `l${i}@vendeur.com` } }));
  p.setResponse((url: string) => (isMe(url) ? ME_RES() : fakeResponse(JSON.stringify({ value: [graphMail({ replyTo: many }), graphMail({ id: "m2" })] }))));
  const before = p.fetchCalls.length;
  const r = (await p.run("maillist")).result;
  assert.ok(/\$select=([^&]*)/.exec(decodeURIComponent(p.fetchCalls[before].url))![1].split(",").includes("replyTo"));
  assert.equal(r.messages[0].reply_to.length, 30);
  assert.equal(JSON.stringify(r.messages[0].reply_to[0]), JSON.stringify({ name: "Liste 0", address: "l0@vendeur.com" }));
  assert.equal(JSON.stringify(r.messages[1].reply_to), "[]");
});

test("mails : un 401 de Graph écarte le jeton (mailready faux, plus d'appel), un nouveau jeton sert aussitôt", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "VIEUX"));
  assert.equal((await p.run("mailready")).result.ready, true);
  p.setResponse(() => fakeResponse('{"error":{"code":"InvalidAuthenticationToken"}}', { status: 401 }));
  const refused = (await p.run("maillist")).result;
  assert.equal(refused.reason, "expired");
  assert.equal((await p.run("mailready")).result.ready, false);
  const before = p.fetchCalls.length;
  assert.equal((await p.run("maillist")).result.reason, "no_graph_token");
  assert.equal((await p.run("mailthread", { conversationId: MAIL_CONV })).result.reason, "no_graph_token");
  assert.equal(p.fetchCalls.length, before);
  // Teams pose un autre jeton Graph, sur un autre chemin : la boîte est relue avec lui.
  await graphCall(p, "/v1.0/me/drive", graphJwt("Mail.Read", 3600, "NEUF"));
  p.setResponse((url: string) => (isMe(url) ? ME_RES() : fakeResponse(JSON.stringify({ value: [graphMail()] }))));
  assert.equal((await p.run("mailready")).result.ready, true);
  const at = p.fetchCalls.length;
  const r = (await p.run("maillist")).result;
  assert.equal(r.ok, true);
  assert.match(p.fetchCalls[at].init.headers.Authorization, /NEUF/);
  assert.ok(!/VIEUX|NEUF|Bearer|SIG-/.test(JSON.stringify(r)));
});

test("mailready : un sondage passif, qui ne repousse pas le rechargement au repos", async () => {
  const page = await idlePage();
  await page.p.run("chatsvc", { path: "/v1/users/ME/conversations" }); // un appel a voulu le jeton
  page.advance(16000);
  // Le sondage de la section Mails tombe juste avant le contrôle : il ne compte pas comme activité.
  assert.equal((await page.p.run("mailready")).result.ok, true);
  page.tick();
  assert.equal(page.reloads(), 1);
  // Une vraie lecture, elle, compte.
  const busy = await idlePage();
  await busy.p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  busy.advance(16000);
  await busy.p.run("maillist");
  busy.tick();
  assert.equal(busy.reloads(), 0);
});

test("chatlist : les mentions du dernier message suivent la ligne (règle « mention » des groupes et canaux)", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const last = (id: string, content: string, extra: any = {}) => ({
    id, messagetype: "RichText/Html", imdisplayname: "Paul Durand", from: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:paul",
    originalarrivaltime: new Date(Number(id)).toISOString(), content, ...extra,
  });
  const list = {
    conversations: [
      conv("19:grp@thread.v2", {
        threadProperties: { topic: "Projet X" },
        lastMessage: last("1795777000500",
          '<p><span itemscope itemtype="http://schema.skype.com/Mention" itemid="0">Damien</span> <span itemscope itemtype="http://schema.skype.com/Mention" itemid="1">Battistella</span> tu peux valider ?</p>',
          { properties: { mentions: JSON.stringify([
            { "@type": "http://schema.skype.com/Mention", itemid: 0, mri: "8:orgid:damien", mentionType: "person", displayName: "Damien" },
            { "@type": "http://schema.skype.com/Mention", itemid: 1, mri: "8:orgid:damien", mentionType: "person", displayName: "Battistella" },
          ]) } }),
      }),
      conv("19:autre@thread.v2", { threadProperties: { topic: "Projet Y" }, lastMessage: last("1795777000600", "<p>Sans mention</p>") }),
    ],
  };
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_ME) : fakeResponse(JSON.stringify(list))));
  const r = (await p.run("chatlist", {})).result;
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.rows.map((x: any) => [x.id, x]));
  assert.deepEqual(JSON.parse(JSON.stringify(by["19:grp@thread.v2"].last.mentions)), ["Damien Battistella"]);
  assert.equal(by["19:grp@thread.v2"].last.text, "Damien Battistella tu peux valider ?");
  assert.deepEqual(JSON.parse(JSON.stringify(by["19:autre@thread.v2"].last.mentions)), []);
});

// --- Recherche native de Teams (op search) : jouée sur un DOM minimal --------------------
test("search : la recherche de Teams lit ses cartes (une fois chacune) et note le repère de l'onglet Messages", async () => {
  const p = teamsPage();
  p.ctx.HTMLInputElement = class {
    _v = "";
    set value(v: string) {
      this._v = v;
    }
    get value() {
      return this._v;
    }
  };
  p.ctx.Event = class {};
  p.ctx.KeyboardEvent = class {};
  const events: string[] = [];
  const input: any = { getClientRects: () => [{}], focus: () => {}, closest: () => null, dispatchEvent: () => events.push("event") };
  let selected = false;
  const tab = { click: () => (selected = true), getAttribute: (k: string) => (k === "aria-selected" && selected ? "true" : null) };
  const card = (text: string) => {
    const meta = { firstElementChild: { textContent: "Ana Martin" }, lastElementChild: { textContent: "14:02" } };
    const header = { querySelector: () => ({ getAttribute: () => "Projet X" }) };
    const rowEl: any = {
      querySelector: (sel: string) => (sel.includes("message-app-card-header") ? header : sel.includes("serp-message-card-content") ? meta : null),
      querySelectorAll: () => [{ contains: () => false, textContent: text }],
    };
    return { closest: () => rowEl };
  };
  // Teams dessine parfois deux fois la même carte.
  const cards = [card("La PR #214 est prête"), card("La PR #214 est prête"), card("Autre message")];
  p.ctx.document.querySelector = (sel: string) => (sel === '[data-tid="messages-tab"]' ? tab : null);
  p.ctx.document.querySelectorAll = (sel: string) =>
    sel.includes("ms-searchux-input") ? [input] : sel === '[data-tid="search-message-card"]' ? cards : [];
  const reply = await p.run("search", { query: "PR 214" });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.ok, true);
  assert.equal(input._v, "PR 214");
  assert.ok(events.length >= 1 && selected);
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.results)), [
    { conversation: "Projet X", sender: "Ana Martin", mine: false, at: "14:02", text: "La PR #214 est prête" },
    { conversation: "Projet X", sender: "Ana Martin", mine: false, at: "14:02", text: "Autre message" },
  ]);
  const marks = (await p.run("probe", {})).result.marks;
  assert.equal(marks.search_tab.ok, true);
});

test("le relevé des repères « seen » n'est masqué par aucune variable locale du même nom dans une opération qui l'appelle", () => {
  // Une déclaration `const seen` dans le bloc d'un appel `seen("repère", …)` le rend inutilisable
  // (zone morte temporelle) : l'opération lève avant d'avoir rien lu.
  const lines = BRIDGE.split("\n");
  const indent = (l: string) => l.length - l.trimStart().length;
  lines.forEach((line, i) => {
    if (!/^\s*(const|let|var) seen\b/.test(line) || /const seen = \(key, ok\) =>/.test(line)) return;
    // Le bloc de la déclaration : les lignes voisines au moins aussi indentées.
    const depth = indent(line);
    let from = i;
    while (from > 0 && (lines[from - 1].trim() === "" || indent(lines[from - 1]) >= depth)) from--;
    let to = i;
    while (to < lines.length - 1 && (lines[to + 1].trim() === "" || indent(lines[to + 1]) >= depth)) to++;
    const block = lines.slice(from, to + 1).join("\n");
    assert.ok(!/\bseen\("[a-z_]+",/.test(block), `ligne ${i + 1} : « seen » local dans un bloc qui note un repère`);
  });
});

test("chatlist : masquée dans Teams (unpinnedTime plus récent que le dernier message), réaffichée par un message plus récent", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const at = 1795777000000;
  const last = (ts: number) => ({ id: String(ts), messagetype: "Text", imdisplayname: "Paul", content: "salut",
    from: "8:orgid:paul", originalarrivaltime: new Date(ts).toISOString() });
  const list = {
    conversations: [
      conv("19:masquee@thread.v2", { threadProperties: { topic: "Masquée" }, properties: { unpinnedTime: String(at + 1000) }, lastMessage: last(at) }),
      conv("19:revenue@thread.v2", { threadProperties: { topic: "Revenue" }, properties: { unpinnedTime: at - 1000 }, lastMessage: last(at) }),
      conv("19:jamais@thread.v2", { threadProperties: { topic: "Jamais" }, properties: { unpinnedTime: null }, lastMessage: last(at) }),
      conv("19:sans@thread.v2", { threadProperties: { topic: "Sans" }, lastMessage: last(at) }),
      conv("19:ancien@thread.v2", { threadProperties: { topic: "Ancien drapeau", hidden: "true" }, lastMessage: last(at) }),
    ],
    _metadata: { syncState: "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations?syncState=N&view=msnp24Equivalent" },
  };
  p.setResponse((url: string) => (url.includes("/authsvc/") ? fakeResponse(AUTHZ_ME) : fakeResponse(JSON.stringify(list))));
  const r = (await p.run("chatlist", {})).result;
  assert.equal(r.ok, true);
  const hidden = Object.fromEntries(r.rows.map((x: any) => [x.id, x.hidden]));
  assert.deepEqual(hidden, {
    "19:masquee@thread.v2": true,
    "19:revenue@thread.v2": false,
    "19:jamais@thread.v2": false,
    "19:sans@thread.v2": false,
    "19:ancien@thread.v2": true,
  });
});

test("chatgesture send : un nom qui en commence un autre (« Lou », « Louis Martin ») mentionne la bonne personne", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const messages: any = {
    "1795777000001": msgRaw("1795777000001", { imdisplayname: "Lou", from: "https://x/v1/users/ME/contacts/8:orgid:lou" }),
    "1795777000002": msgRaw("1795777000002", { imdisplayname: "Louis Martin", from: "https://x/v1/users/ME/contacts/8:orgid:louis" }),
  };
  const writes = chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "@Louis Martin tu valides ? cc @Lou", mentions: ["Lou", "Louis Martin"] })).result;
  assert.equal(r.ok, true, r.error);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    JSON.parse(writes[0].body.properties.mentions).map((m: any) => [m.displayName, m.mri]),
    [["Louis", "8:orgid:louis"], ["Martin", "8:orgid:louis"], ["Lou", "8:orgid:lou"]],
  );
  assert.match(writes[0].body.content, /Martin<\/span> tu valides \? cc <span[^>]*>Lou<\/span><\/p>$/);
});

test("saisie dans Teams : à position égale, le nom le plus long est la mention (« Lou » / « Louis Martin »)", () => {
  // splitMentions est interne au pont : sa source est jouée telle quelle.
  const start = BRIDGE.indexOf("const splitMentions = (text, names) => {");
  const end = BRIDGE.indexOf("\n  };", start);
  assert.ok(start > 0 && end > start);
  const splitMentions = vm.runInNewContext(`(() => { ${BRIDGE.slice(start, end + 5)} return splitMentions; })()`);
  const parts = (text: string, names: string[]) => JSON.parse(JSON.stringify(splitMentions(text, names)));
  assert.deepEqual(parts("@Louis Martin tu valides ?", ["Lou", "Louis Martin"]), [{ mention: "Louis Martin" }, { text: " tu valides ?" }]);
  assert.deepEqual(parts("@Lou et @Louis Martin", ["Lou", "Louis Martin"]), [{ mention: "Lou" }, { text: " et " }, { mention: "Louis Martin" }]);
  assert.deepEqual(parts("Salut @Ana Lopez, tu vois avec @Marc ?", ["Marc", "Ana Lopez"]), [
    { text: "Salut " },
    { mention: "Ana Lopez" },
    { text: ", tu vois avec " },
    { mention: "Marc" },
    { text: " ?" },
  ]);
});
test("chatgesture reactmine : le 🤖 va sur MON message qui vient de partir, jamais sur un autre", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const now = Date.now();
  const mineId = String(now - 2000);
  const theirsId = String(now - 1000);
  const messages: any = {
    [mineId]: msgRaw(mineId, { from: MY_MRI, imdisplayname: "Damien B", content: "<p>Au moins lui, il répond vite :D</p>", originalarrivaltime: new Date(now - 2000).toISOString() }),
    [theirsId]: msgRaw(theirsId, { content: "<p>Il me taunt en plus</p>", originalarrivaltime: new Date(now - 1000).toISOString() }),
  };
  const writes = chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "reactmine", thread: GROUP_ID, text: "Au moins lui, il répond vite :D", reaction: "smilerobot" })).result;
  assert.equal(r.ok, true);
  assert.equal(r.id, mineId);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.endsWith(`/messages/${mineId}/properties?name=emotions`));
  assert.equal(writes[0].body.emotions.key, "smilerobot");
  // Déjà posée : rien n'est réécrit.
  const again = (await p.run("chatgesture", { kind: "reactmine", thread: GROUP_ID, text: "Au moins lui, il répond vite :D", reaction: "smilerobot" })).result;
  assert.equal(again.already, true);
  assert.equal(writes.length, 1);
});

test("chatgesture reactmine : mon dernier message n'est pas celui envoyé, ou trop ancien → rien n'est posé", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const now = Date.now();
  const otherId = String(now - 1000);
  const oldId = "1795777000001";
  const messages: any = {
    [oldId]: msgRaw(oldId, { from: MY_MRI, content: "<p>Vieux message</p>" }),
    [otherId]: msgRaw(otherId, { from: MY_MRI, content: "<p>Autre chose</p>", originalarrivaltime: new Date(now - 1000).toISOString() }),
  };
  const writes = chatServer(p, messages);
  const r = (await p.run("chatgesture", { kind: "reactmine", thread: GROUP_ID, text: "Vieux message", reaction: "smilerobot" })).result;
  assert.equal(r.ok, false);
  assert.equal(r.attempted, false);
  assert.equal(writes.length, 0);
});

// --- Mails Outlook : pièces jointes (liste, ouverture, ajout au brouillon) -------------------
const ATT_ID = "AAMkADAwATM0MDAAMS1iNjc0LTVjZjQtMDACLTAwATTACH01";
const PDF_B64 = Buffer.from("%PDF-1.4 devis").toString("base64");

test("mailthread : les pièces jointes listées par nom et taille, sans contenu ni image du texte", async () => {
  const p = await mailPage();
  p.setResponse((url: string) => {
    if (url.includes("/messages/AAMkMAIL0001/attachments"))
      return jsonRes({ value: [
        { "@odata.type": "#microsoft.graph.fileAttachment", id: ATT_ID, name: "Devis.pdf", contentType: "application/pdf", size: 1234, isInline: false, contentBytes: "SECRET-BYTES" },
        { "@odata.type": "#microsoft.graph.fileAttachment", id: `${ATT_ID}2`, name: "logo.png", contentType: "image/png", size: 900, isInline: true },
        { "@odata.type": "#microsoft.graph.itemAttachment", id: `${ATT_ID}3`, name: "RE: lot 2", size: 5000, isInline: false },
      ] });
    if (url.includes("/messages/AAMkMAIL0002/attachments")) return jsonRes({ error: { code: "ErrorAccessDenied" } }, 403);
    return jsonRes({ value: [graphMail({ id: "AAMkMAIL0001", uniqueBody: { content: "a" } }), graphMail({ id: "AAMkMAIL0002", receivedDateTime: "2026-11-30T10:00:00Z", uniqueBody: { content: "b" } }), graphMail({ id: "AAMkMAIL0003", hasAttachments: false, receivedDateTime: "2026-11-30T11:00:00Z" })] });
  });
  const r = (await p.run("mailthread", { conversationId: MAIL_CONV })).result;
  assert.equal(r.ok, true);
  const [m1, m2, m3] = r.messages;
  assert.deepEqual(JSON.parse(JSON.stringify(m1.files)), [
    { id: ATT_ID, name: "Devis.pdf", type: "application/pdf", size: 1234, kind: "file" },
    { id: `${ATT_ID}3`, name: "RE: lot 2", type: "", size: 5000, kind: "item" },
  ]);
  // Liste refusée : le fil reste lisible, le mail sans `files`. Sans pièce jointe : rien n'est demandé.
  assert.equal(m2.files, undefined);
  assert.equal(m3.files, undefined);
  assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("/messages/AAMkMAIL0003/attachments")));
  const list = p.fetchCalls.find((c: any) => c.url.includes("/messages/AAMkMAIL0001/attachments"));
  assert.match(decodeURIComponent(list.url), /\$select=id,name,contentType,size,isInline/);
  assert.ok(!JSON.stringify(r).includes("SECRET-BYTES"));
});

const attachmentRoute = (over: { conv?: string; kind?: string; size?: number } = {}) => (url: string) => {
  if (url.includes(`/attachments/${ATT_ID}?`))
    return jsonRes({ "@odata.type": over.kind ?? "#microsoft.graph.fileAttachment", id: ATT_ID, name: "Devis.pdf", contentType: "application/pdf", size: over.size ?? 14, isInline: false });
  if (url.includes(`/attachments/${ATT_ID}`))
    return jsonRes({ "@odata.type": "#microsoft.graph.fileAttachment", id: ATT_ID, name: "Devis.pdf", contentType: "application/pdf", size: 14, contentBytes: PDF_B64 });
  if (url.includes(`/messages/${MAIL_ID}`)) return jsonRes({ id: MAIL_ID, conversationId: over.conv ?? MAIL_CONV });
  return jsonRes({});
};
const contentCalls = (p: any) => p.fetchCalls.filter((c: any) => c.url.endsWith(`/attachments/${ATT_ID}`)).length;

test("mailattachment : le mail vérifié, la taille lue avant, le contenu rendu en base64", async () => {
  const p = await mailPage();
  p.setResponse(attachmentRoute());
  const r = (await p.run("mailattachment", { id: MAIL_ID, conversationId: MAIL_CONV, attachmentId: ATT_ID })).result;
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, name: "Devis.pdf", type: "application/pdf", size: 14, data: PDF_B64 });
  assert.equal(contentCalls(p), 1);
  assert.match(p.fetchCalls[p.fetchCalls.length - 1].init.headers.Authorization, /GRAPH/);
});

test("mailanalysisfiles : inclut les images insérées et revérifie la sensibilité avant le téléchargement", async () => {
  const p = await mailPage();
  let sensitivity = "0";
  p.setResponse((url: string) => {
    if (url.includes("/attachments?"))
      return jsonRes({ value: [{ "@odata.type": "#microsoft.graph.fileAttachment", id: ATT_ID, name: "image001.png", isInline: true }] });
    if (url.includes("isDraft&"))
      return jsonRes({ id: MAIL_ID, conversationId: MAIL_CONV, isDraft: false, singleValueExtendedProperties: [
        { id: "Integer 0x0036", value: sensitivity },
      ] });
    return attachmentRoute()(url);
  });
  const target = { id: MAIL_ID, conversationId: MAIL_CONV };
  const listed = (await p.run("mailanalysisfiles", { messages: [target] })).result;
  assert.equal(listed.files[MAIL_ID][0].name, "image001.png");
  sensitivity = "3";
  const refused = (await p.run("mailattachment", { ...target, attachmentId: ATT_ID, analysis: true })).result;
  assert.equal(refused.reason, "forbidden");
  assert.equal(contentCalls(p), 0);
});

test("mailattachment : autre conversation, mail joint ou fichier trop lourd, le contenu n'est jamais lu", async () => {
  for (const [over, why] of [
    [{ conv: "AUTRECONVERSATION" }, /plus dans cette conversation/],
    [{ kind: "#microsoft.graph.itemAttachment" }, /mail joint.*Outlook/],
    [{ kind: "#microsoft.graph.referenceAttachment" }, /fichier partagé.*Outlook/],
    [{ size: 40 * 1024 * 1024 }, /trop lourd/],
  ] as const) {
    const p = await mailPage();
    p.setResponse(attachmentRoute(over));
    const r = (await p.run("mailattachment", { id: MAIL_ID, conversationId: MAIL_CONV, attachmentId: ATT_ID })).result;
    assert.equal(r.ok, false);
    assert.match(r.error, why);
    assert.equal(contentCalls(p), 0);
  }
  const p = await mailPage();
  const bad = (await p.run("mailattachment", { id: MAIL_ID, conversationId: MAIL_CONV, attachmentId: "x' or 1" })).result;
  assert.equal(bad.ok, false);
  assert.equal(p.fetchCalls.filter((c: any) => c.url.includes("/attachments")).length, 0);
});

// La boîte factice, avec des pièces jointes sur le brouillon.
//   keep : la relecture du brouillon montre-t-elle les fichiers ajoutés ?
const outlookWithFiles = (over: OutlookOver & { keep?: boolean } = {}) => {
  const o = outlook(over);
  const files: string[] = [];
  const posted: any[] = [];
  const puts: any[] = [];
  const UPLOAD = "https://outlook.office.com/api/v2.0/Users('x')/Messages('y')/AttachmentSessions('z')?authtoken=UPLOAD-TOKEN";
  const route = (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    if (url === UPLOAD) {
      puts.push(init);
      const [, , end, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(init.headers["Content-Range"])!.map(Number);
      if (end + 1 === total) files.push("Gros.pdf");
      return fakeResponse(end + 1 === total ? "" : '{"nextExpectedRanges":[]}', { status: end + 1 === total ? 201 : 200 });
    }
    if (url.includes(`/messages/${DRAFT_ID}/attachments/createUploadSession`)) {
      posted.push(JSON.parse(init.body));
      return jsonRes({ uploadUrl: UPLOAD });
    }
    if (url.includes(`/messages/${DRAFT_ID}/attachments`) && method === "POST") {
      const body = JSON.parse(init.body);
      posted.push(body);
      files.push(body.name);
      return jsonRes({ id: "A1" }, 201);
    }
    if (url.includes(`/messages/${DRAFT_ID}/attachments`)) return jsonRes({ value: (over.keep === false ? [] : files).map((name) => ({ name, size: 1, isInline: false })) });
    return o.route(url, init);
  };
  return { ...o, route, posted, puts };
};

test("mailgesture draft : un petit fichier joint au brouillon, relu dessus, nommé dans la réponse", async () => {
  const p = await mailPage();
  const o = outlookWithFiles();
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Ci-joint le devis.", files: [{ name: "Devis.pdf", type: "application/pdf", data: PDF_B64 }] })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.files)), ["Devis.pdf"]);
  assert.deepEqual(o.posted[0], { "@odata.type": "#microsoft.graph.fileAttachment", name: "Devis.pdf", contentType: "application/pdf", contentBytes: PDF_B64 });
});

test("mailgesture draft : un fichier de plus de 3 Mo part par morceaux, sans jeton ni cookie", async () => {
  const p = await mailPage();
  const o = outlookWithFiles();
  p.setResponse(o.route);
  const big = Buffer.alloc(5 * 1024 * 1024, 7).toString("base64");
  const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "Ci-joint.", files: [{ name: "Gros.pdf", type: "application/pdf", data: big }] })).result;
  assert.equal(r.ok, true);
  assert.deepEqual(o.posted[0], { AttachmentItem: { attachmentType: "file", name: "Gros.pdf", size: 5 * 1024 * 1024, contentType: "application/pdf" } });
  assert.equal(o.puts.length, 2);
  for (const init of o.puts) {
    assert.equal(init.credentials, "omit");
    assert.ok(!Object.keys(init.headers).some((k) => /authorization|skypetoken/i.test(k)));
  }
  assert.equal(o.puts[0].headers["Content-Range"], `bytes 0-${320 * 1024 * 12 - 1}/${5 * 1024 * 1024}`);
  assert.equal(o.puts[0].body.length, 320 * 1024 * 12);
});

test("mailgesture send : une pièce jointe absente du brouillon relu, rien ne part", async () => {
  const p = await mailPage();
  const o = outlookWithFiles({ keep: false });
  p.setResponse(o.route);
  const r = (await p.run("mailgesture", { ...SEND, files: [{ name: "Devis.pdf", type: "application/pdf", data: PDF_B64 }] })).result;
  assert.equal(r.ok, false);
  assert.equal(r.draft_left, true);
  assert.match(r.error, /rien n'a été envoyé/);
  assert.equal(sends(p), 0);
});

test("mailgesture : des fichiers illisibles ou en trop, rien n'est créé", async () => {
  for (const files of [[{ name: "a.pdf", data: "pas du base64 !" }], Array(4).fill({ name: "a.pdf", data: PDF_B64 }), "pas une liste"]) {
    const p = await mailPage();
    const o = outlookWithFiles();
    p.setResponse(o.route);
    const r = (await p.run("mailgesture", { action: "draft", id: MAIL_ID, conversationId: MAIL_CONV, text: "x", files })).result;
    assert.equal(r.ok, false);
    assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("/createReply")));
  }
});


test("mailsearch : toute la boîte sur Graph ($search), texte lu pour les mails ouverts seulement", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  p.setResponse((url: string) => {
    if (url.includes("/messages?$search"))
      return fakeResponse(JSON.stringify({ value: [
        graphMail({ id: "m1xxxxxx" }),
        graphMail({ id: "m2xxxxxx", singleValueExtendedProperties: [{ id: "Integer 0x36", value: "2" }] }),
        graphMail({ id: "m3xxxxxx", isDraft: true }),
      ] }));
    if (url.includes("/messages/m1xxxxxx?")) return fakeResponse(JSON.stringify({ uniqueBody: { contentType: "text", content: "Le devis est parti." } }));
    if (url.includes("/messages/m2xxxxxx")) throw new Error("corps d'un mail privé demandé");
    return fakeResponse(JSON.stringify({ displayName: "Moi", mail: "moi@ex.fr" }));
  });
  const before = p.fetchCalls.length;
  const r = (await p.run("mailsearch", { query: 'devis "allée"', top: 3 })).result;
  assert.equal(r.ok, true);
  const call = p.fetchCalls[before];
  assert.match(decodeURIComponent(call.url), /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\?\$search="devis allée"&/);
  assert.match(call.url, /\$top=3\b/);
  assert.match(call.init.headers.Authorization, /GRAPH/);
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.id)), JSON.stringify(["m1xxxxxx", "m2xxxxxx"]));
  assert.equal(r.messages[0].body, "Le devis est parti.");
  assert.equal(r.messages[1].sensitivity, "private");
  assert.equal(r.messages[1].body, undefined);
  assert.ok(!/SECRET-ETAG|Bearer/.test(JSON.stringify(r)));
});

test("mailsearch : sans jeton Graph, rien n'est appelé", async () => {
  const p = teamsPage();
  const r = (await p.run("mailsearch", { query: "devis" })).result;
  assert.equal(r.reason, "no_graph_token");
  assert.ok(!p.fetchCalls.some((c: any) => c.url.includes("$search")));
});

test("chatgesture send : le même identifiant client avec un texte différent reste incertain", async () => {
  const p = teamsPage();
  p.ctx.crypto = globalThis.crypto;
  await withTeamsBearer(p);
  const writes = chatServer(p, {}, { replaceSendText: "<p>Texte différent</p>" });
  const { result } = await p.run("chatgesture", { kind: "send", thread: GROUP_ID, text: "Texte demandé" });
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.equal(writes.length, 1);
});

test("chatgesture edit et delete : une révision externe avec le même début bloque l’écriture", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const id = "1795777000002";
  const common = "Ce préfixe reste identique sur plus de quarante caractères.";
  const writes = chatServer(p, { [id]: msgRaw(id, { from: MY_MRI, imdisplayname: "Alex Moreau", content: `<p>${common} Révision externe.</p>` }) });
  const message = { id, sender: "Alex Moreau", text: `${common} Version initiale.` };
  for (const kind of ["delete", "edit"]) {
    const { result } = await p.run("chatgesture", { kind, thread: GROUP_ID, message, text: "Ma correction" });
    assert.equal(result.ok, false);
    assert.equal(result.refused, true);
  }
  assert.equal(writes.length, 0);
});

test("chatgesture delete : le succès réseau sans marque de suppression reste incertain", async () => {
  const p = teamsPage();
  await withTeamsBearer(p);
  const id = "1795777000002";
  const writes = chatServer(p, { [id]: msgRaw(id, { from: MY_MRI, imdisplayname: "Alex Moreau", content: "<p>À retirer</p>" }) }, { ignoreDeletes: true });
  const message = { id, sender: "Alex Moreau", text: "À retirer" };
  const { result } = await p.run("chatgesture", { kind: "delete", thread: GROUP_ID, message });
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.equal(writes.length, 1);
});

test("mailcount via Teams signale un décompte partiel quand la pagination sort de la boîte", async () => {
  const p = teamsPage();
  await graphCall(p, "/v1.0/me/calendarView", graphJwt("Mail.Read", 3600, "GRAPH"));
  const inbox = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages";
  const before = p.fetchCalls.length;
  p.setResponse((url: string) => fakeResponse(JSON.stringify(url.includes("$skip=")
    ? { value: [{ id: "three" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/messages?$skip=3" }
    : { value: [{ id: "one" }, { id: "two" }], "@odata.nextLink": inbox + "?$skip=2" })));
  const { result } = await p.run("mailcount", { start: "2026-12-07T23:00:00Z", end: "2026-12-08T23:00:00Z" });
  assert.equal(result.count, 3);
  assert.equal(result.complete, false);
  const calls = p.fetchCalls.slice(before);
  assert.equal(calls.length, 2);
  const parameters = new URL(calls[0].url).searchParams;
  assert.equal(parameters.get("$select"), "id");
  assert.equal(parameters.get("$filter"),
    "receivedDateTime ge 2026-12-07T23:00:00Z and receivedDateTime lt 2026-12-08T23:00:00Z");
});
