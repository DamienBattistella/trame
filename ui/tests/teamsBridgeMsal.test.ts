// La source de jetons MSAL de teams-bridge.js : le module `msal` joué seul (extrait du pont entre
// ses deux repères), puis le pont entier pour le repli du bearer middletier et la sonde.
// Règle vérifiée partout : un jeton ne sort jamais de la page ; la sonde ne rend que des noms et
// des états.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* msal:début */");
  const to = BRIDGE.indexOf("/* msal:fin */");
  assert.ok(from > 0 && to > from, "repères du module msal absents du pont");
  return BRIDGE.slice(from, to) + "\nmsal;";
})();

const SPACES = "https://api.spaces.skype.com";
const GRAPH = "https://graph.microsoft.com";
const UID = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const OTHER_UID = "33333333-3333-4333-8333-333333333333";
const GUEST_TENANT = "44444444-4444-4444-8444-444444444444";
const CLIENT = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346";
const HOME = `${UID}.${TENANT}`;
const KEY_ID = "sealing-key-1";

const b64u = (data: ArrayBuffer | Uint8Array | string) => Buffer.from(data as any).toString("base64url");
// Un jeton en forme de JWT (le pont lit `exp` et `aud` des bearers qu'il voit passer).
const jwt = (ttlS: number, aud: string, tag: string) =>
  `${b64u('{"alg":"none"}')}.${b64u(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + ttlS, aud }))}.SIG-${tag}`;

const fakeResponse = (body: string, { status = 200, contentType = "application/json" } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? contentType : null) },
  text: async () => body,
});

// Un localStorage minimal et ses entrées MSAL.
const storage = () => {
  const map = new Map<string, string>();
  let n = 0;
  const api = {
    get length() {
      return map.size;
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
  const accessEntry = (secret: string, target: string, ttlS: number, over: Record<string, unknown> = {}) => ({
    credentialType: "AccessToken",
    homeAccountId: HOME,
    environment: "login.windows.net",
    realm: TENANT,
    clientId: CLIENT,
    tokenType: "Bearer",
    target,
    secret,
    expiresOn: String(Math.floor(Date.now() / 1000) + ttlS),
    ...over,
  });
  const refreshEntry = (secret: string, over: Record<string, unknown> = {}) => ({
    credentialType: "RefreshToken",
    homeAccountId: HOME,
    environment: "login.windows.net",
    clientId: CLIENT,
    secret,
    lastUpdatedAt: String(Date.now()),
    ...over,
  });
  return {
    api,
    map,
    accessEntry,
    refreshEntry,
    active: (home = HOME) => api.setItem(`msal.${CLIENT}.active-account-filters`, JSON.stringify({ homeAccountId: home, localAccountId: home.split(".")[0] })),
    access: (secret: string, target: string, ttlS: number, over: Record<string, unknown> = {}) =>
      api.setItem(`${HOME}-login.windows.net-accesstoken-${CLIENT}-${TENANT}-${n++}`, JSON.stringify(accessEntry(secret, target, ttlS, over))),
    refresh: (secret: string, over: Record<string, unknown> = {}) =>
      api.setItem(`${HOME}-login.windows.net-refreshtoken-${CLIENT}--${n++}`, JSON.stringify(refreshEntry(secret, over))),
  };
};

// Le module `msal` seul, dans un contexte « page » : localStorage, cookie, fetch pilotables.
const msalPage = () => {
  const store = storage();
  const fetchCalls: Array<{ url: string; init: any }> = [];
  let respond: (url: string, init: any) => any = () => fakeResponse("{}", { status: 400 });
  let offset = 0;
  const RealDate = Date;
  const ctx: any = {
    localStorage: store.api,
    document: { cookie: "" },
    crypto,
    atob,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Date: class extends RealDate {
      static now() {
        return RealDate.now() + offset;
      }
    },
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      return respond(String(url), init);
    },
  };
  const msal = vm.runInNewContext(MODULE, ctx);
  return { msal, store, ctx, fetchCalls, setResponse: (fn: typeof respond) => (respond = fn), advance: (ms: number) => (offset += ms) };
};

const tokenAnswer = (token: string, scope: string, expiresIn = 3600) =>
  fakeResponse(JSON.stringify({ access_token: token, scope, expires_in: expiresIn, refresh_token: "RT-ROTATED-SECRET" }));

test("msal.token : le jeton frais du cache pour la ressource et le droit, sans appel réseau", async () => {
  const p = msalPage();
  p.store.active();
  p.store.access("AT-SPACES-SOON", `${SPACES}/user_impersonation`, 1200);
  p.store.access("AT-SPACES-LATE", `${SPACES}/user_impersonation ${SPACES}/Authorization.ReadWrite`, 3600);
  p.store.access("AT-GRAPH", "User.Read Chat.Read.All openid profile", 3600);
  p.store.access("AT-POP", `${SPACES}/user_impersonation`, 7200, { tokenType: "pop" });
  p.store.refresh("RT-SECRET");
  // Celui qui expire le plus tard, jamais un jeton lié à une clé (pop).
  assert.deepEqual({ ...(await p.msal.token(SPACES, "user_impersonation")) }, { token: "AT-SPACES-LATE", refreshError: null });
  assert.equal((await p.msal.token(SPACES + "/", "authorization.readwrite")).token, "AT-SPACES-LATE");
  assert.equal((await p.msal.token(SPACES)).token, "AT-SPACES-LATE"); // « .default » : tout droit de la ressource
  // Graph : noms courts, et « Chat.Read.All » couvre « Chat.Read ».
  assert.equal((await p.msal.token(GRAPH, "Chat.Read")).token, "AT-GRAPH");
  assert.equal((await p.msal.token(GRAPH, "User.Read")).token, "AT-GRAPH");
  assert.equal((await p.msal.token(GRAPH)).token, "AT-GRAPH");
  assert.equal(p.fetchCalls.length, 0);
});

test("msal.token : autre compte, autre locataire et jeton expiré ignorés ; renouvellement à login.microsoftonline.com", async () => {
  const p = msalPage();
  p.store.active();
  p.store.access("AT-OTHER-ACCOUNT", `${SPACES}/user_impersonation`, 3600, { homeAccountId: `${OTHER_UID}.${TENANT}` });
  p.store.access("AT-GUEST-TENANT", `${SPACES}/user_impersonation`, 3600, { realm: GUEST_TENANT });
  p.store.access("AT-EXPIRED", `${SPACES}/user_impersonation`, -60);
  p.store.access("AT-ALMOST", `${SPACES}/user_impersonation`, 120); // sous la marge de 5 min
  p.store.refresh("RT-OTHER-ACCOUNT", { homeAccountId: `${OTHER_UID}.${TENANT}`, lastUpdatedAt: String(Date.now() + 5000) });
  p.store.refresh("RT-EXPIRED", { expiresOn: String(Math.floor(Date.now() / 1000) - 10), lastUpdatedAt: String(Date.now() + 9000) });
  p.store.refresh("RT-OLD", { lastUpdatedAt: String(Date.now() - 60000) });
  p.store.refresh("RT-NEW");
  p.setResponse(() => tokenAnswer("AT-MINTED", `${SPACES}/user_impersonation ${SPACES}/.default`));
  const r = await p.msal.token(SPACES, "user_impersonation");
  assert.equal(r.token, "AT-MINTED");
  assert.equal(p.fetchCalls.length, 1);
  const { url, init } = p.fetchCalls[0];
  assert.equal(url, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "omit"); // jamais les cookies de la page
  assert.equal(init.headers, undefined);
  const form = new URLSearchParams(String(init.body));
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.equal(form.get("refresh_token"), "RT-NEW"); // le plus récent du compte actif, non expiré
  assert.equal(form.get("client_id"), CLIENT);
  assert.equal(form.get("scope"), `${SPACES}/.default openid profile offline_access`);
  // Gardé en mémoire de la page : pas de second renouvellement.
  assert.equal((await p.msal.token(SPACES, "user_impersonation")).token, "AT-MINTED");
  assert.equal((await p.msal.token(SPACES)).token, "AT-MINTED");
  assert.equal(p.fetchCalls.length, 1);
  // Un droit que le jeton obtenu ne porte pas : dit sans nouvel appel.
  const missing = await p.msal.token(SPACES, "Other.Scope");
  assert.equal(missing.token, null);
  assert.match(missing.refreshError, /non accordé/);
  assert.equal(p.fetchCalls.length, 1);
  // `force` : le cache est ignoré, un nouveau jeton est demandé.
  p.setResponse(() => tokenAnswer("AT-FORCED", `${SPACES}/user_impersonation`));
  assert.equal((await p.msal.token(SPACES, "user_impersonation", { force: true })).token, "AT-FORCED");
  assert.equal(p.fetchCalls.length, 2);
});

test("msal.token : jamais un jeton expiré ; à défaut de renouvellement, un jeton encore valide sert", async () => {
  const p = msalPage();
  p.store.active();
  p.store.access("AT-EXPIRED", `${SPACES}/user_impersonation`, -5);
  p.store.access("AT-30S", `${SPACES}/user_impersonation`, 30);
  // Aucun jeton de renouvellement : rien, sans appel réseau.
  const none = await p.msal.token(SPACES, "user_impersonation");
  assert.equal(none.token, null);
  assert.match(none.refreshError, /aucun jeton de renouvellement/);
  assert.equal(p.fetchCalls.length, 0);
  // Renouvellement refusé, mais un jeton valide encore 3 min : il sert.
  p.store.access("AT-3MIN", `${SPACES}/user_impersonation`, 180);
  p.store.refresh("RT-SECRET");
  p.setResponse(() => fakeResponse('{"error":"temporarily_unavailable"}', { status: 503 }));
  assert.equal((await p.msal.token(SPACES, "user_impersonation")).token, "AT-3MIN");
  assert.equal(p.fetchCalls.length, 1);
  // Tous les jetons de renouvellement expirés : interaction_required, sans appel réseau.
  const q = msalPage();
  q.store.active();
  q.store.refresh("RT-EXPIRED", { expiresOn: String(Math.floor(Date.now() / 1000) - 10) });
  assert.match((await q.msal.token(SPACES)).refreshError, /^interaction_required : tous les jetons/);
  q.store.api.setItem("tmp.auth.v1.x.UserAuthState.UserAuthState", '{"state":"InteractionRequired"}');
  assert.match((await q.msal.token(SPACES)).refreshError, /^interaction_required : Teams web demande/);
  assert.equal(q.fetchCalls.length, 0);
  // Une ressource qui n'est pas une adresse https : refus net.
  assert.equal((await q.msal.token("javascript:alert(1)")).token, null);
  assert.equal((await q.msal.token("https://evil.example/x?y=1")).token, null);
});

// Une entrée chiffrée comme MSAL.js : AES-GCM, clé dérivée (HKDF) de la clé du cookie.
const seal = async (keyBytes: Uint8Array, entry: unknown, context: string) => {
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey("raw", keyBytes, "HKDF", false, ["deriveKey"]);
  const derived = await crypto.subtle.deriveKey(
    { name: "HKDF", salt: nonce, hash: "SHA-256", info: new TextEncoder().encode(context) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, derived, new TextEncoder().encode(JSON.stringify(entry)));
  return JSON.stringify({ id: KEY_ID, nonce: b64u(nonce), data: b64u(data), lastUpdatedAt: String(Date.now()) });
};

test("msal : entrées chiffrées ouvertes avec la clé du cookie de session", async () => {
  const p = msalPage();
  const key = crypto.getRandomValues(new Uint8Array(32));
  const cookieKey = b64u(key);
  p.ctx.document.cookie = `autre=1; msal.cache.encryption=${encodeURIComponent(JSON.stringify({ id: KEY_ID, key: cookieKey }))}; x=y`;
  p.store.active();
  // Contexte = l'identifiant d'application présent dans la clé ; ou vide quand la clé n'en a pas.
  p.store.api.setItem(`${HOME}-login.windows.net-accesstoken-${CLIENT}-${TENANT}-a`, await seal(key, p.store.accessEntry("AT-SEALED-SPACES", `${SPACES}/user_impersonation`, 3600), CLIENT));
  p.store.api.setItem("msal.token.sans-identifiant", await seal(key, p.store.accessEntry("AT-SEALED-GRAPH", `${GRAPH}/User.Read`, 3600), ""));
  // Scellée avec une autre clé, ou sous un autre identifiant de clé : laissée fermée.
  p.store.api.setItem(`x-accesstoken-${CLIENT}-b`, await seal(crypto.getRandomValues(new Uint8Array(32)), p.store.accessEntry("AT-WRONG-KEY", `${SPACES}/user_impersonation`, 9000), CLIENT));
  p.store.api.setItem(`x-accesstoken-${CLIENT}-c`, JSON.stringify({ id: "autre-cle", nonce: "AAAA", data: "AAAA" }));
  assert.equal((await p.msal.token(SPACES, "user_impersonation")).token, "AT-SEALED-SPACES");
  assert.equal((await p.msal.token(GRAPH, "User.Read")).token, "AT-SEALED-GRAPH");
  const probe = await p.msal.probe();
  assert.deepEqual({ ...probe.entries }, { plain: 0, sealed: 4, opened: 2 });
  assert.equal(p.fetchCalls.length, 0);
  const out = JSON.stringify(probe);
  for (const secret of ["AT-SEALED", "AT-WRONG", cookieKey, KEY_ID, UID, TENANT]) assert.ok(!out.includes(secret), `fuite : ${secret}`);
  // Sans cookie (session fermée) : rien ne s'ouvre, rien ne plante.
  const q = msalPage();
  q.store.api.setItem(`k-${CLIENT}`, await seal(key, q.store.accessEntry("AT-SEALED-SPACES", `${SPACES}/user_impersonation`, 3600), CLIENT));
  assert.equal((await q.msal.token(SPACES)).token, null);
  assert.deepEqual({ ...(await q.msal.probe()).entries }, { plain: 0, sealed: 1, opened: 0 });
});

test("msal : frein des renouvellements refusés, levé par un nouveau jeton de renouvellement", async () => {
  const p = msalPage();
  p.store.active();
  p.store.refresh("RT-REVOKED-SECRET", { lastUpdatedAt: "1000" });
  let accept = false;
  p.setResponse(() =>
    accept
      ? tokenAnswer("AT-MINTED", `${SPACES}/user_impersonation`)
      : fakeResponse(
          JSON.stringify({
            error: "invalid_grant",
            error_description: `AADSTS50173: The grant of user.name@contoso.example in tenant '${TENANT}' was revoked.\r\nTrace ID: ${UID}\r\nCorrelation ID: ${OTHER_UID}`,
          }),
          { status: 400 },
        ),
  );
  for (let i = 0; i < 5; i++) {
    const r = await p.msal.token(SPACES, "user_impersonation");
    assert.equal(r.token, null);
    // Première ligne de l'erreur seulement, sans identifiant ni adresse.
    assert.equal(r.refreshError, "invalid_grant : AADSTS50173: The grant of {adresse} in tenant '{guid}' was revoked.");
  }
  assert.equal(p.fetchCalls.length, 1); // un seul appel refusé, pas cinq
  // Le frein est par ressource : une autre ressource est essayée une fois.
  await p.msal.token(GRAPH, "User.Read");
  await p.msal.token(GRAPH, "User.Read");
  assert.equal(p.fetchCalls.length, 2);
  // Après 30 s, un nouvel essai ; refusé encore, le délai double (60 s).
  p.advance(31000);
  await p.msal.token(SPACES, "user_impersonation");
  assert.equal(p.fetchCalls.length, 3);
  p.advance(31000);
  await p.msal.token(SPACES, "user_impersonation", { force: true }); // `force` ne passe pas le frein
  assert.equal(p.fetchCalls.length, 3);
  // Teams obtient un nouveau jeton de renouvellement : on réessaie aussitôt.
  accept = true;
  p.store.refresh("RT-FRESH-SECRET", { lastUpdatedAt: "2000" });
  assert.equal((await p.msal.token(SPACES, "user_impersonation")).token, "AT-MINTED");
  assert.equal(p.fetchCalls.length, 4);
  assert.equal(new URLSearchParams(String(p.fetchCalls[3].init.body)).get("refresh_token"), "RT-FRESH-SECRET");
});

test("msal : deux demandes simultanées ne renouvellent qu'une fois", async () => {
  const p = msalPage();
  p.store.active();
  p.store.refresh("RT-SECRET");
  p.setResponse(() => tokenAnswer("AT-MINTED", `${SPACES}/user_impersonation`));
  const [a, b] = await Promise.all([p.msal.token(SPACES), p.msal.token(SPACES)]);
  assert.equal(a.token, "AT-MINTED");
  assert.equal(b.token, "AT-MINTED");
  assert.equal(p.fetchCalls.length, 1);
});

test("msal.probe : des noms et des états, aucun secret, et aucun appel réseau sans `mint`", async () => {
  const p = msalPage();
  const secrets = ["AT-SPACES-SECRET", "AT-GRAPH-SECRET", "AT-OLD-SECRET", "AT-MINTED-SECRET", "RT-SECRET-VALUE", "RT-ROTATED-SECRET", UID, TENANT, OTHER_UID, CLIENT, HOME];
  p.store.active();
  p.store.access("AT-SPACES-SECRET", `${SPACES}/user_impersonation ${SPACES}/Authorization.ReadWrite`, 3000);
  p.store.access("AT-GRAPH-SECRET", "User.Read Files.ReadWrite.All openid profile", 1500);
  p.store.access("AT-OLD-SECRET", "https://presence.teams.microsoft.com/presence.readwrite", -600);
  p.store.access("AT-OTHER-SECRET", "https://ic3.teams.office.com/Teams.AccessAsUser.All", 3000, { homeAccountId: `${OTHER_UID}.${TENANT}` });
  p.store.access("AT-APP-SECRET", `api://${OTHER_UID}/access_as_user`, 3000);
  p.store.refresh("RT-SECRET-VALUE");
  const cold = await p.msal.probe();
  assert.equal(p.fetchCalls.length, 0);
  assert.equal(cold.ok, true);
  assert.equal(cold.minted, false);
  assert.equal(cold.account, true);
  assert.deepEqual({ ...cold.entries }, { plain: 6, sealed: 0, opened: 0 });
  assert.deepEqual({ ...cold.refresh }, { count: 1, valid: 1 });
  const audiences = JSON.parse(JSON.stringify(cold.audiences));
  assert.deepEqual(audiences, [
    { aud: SPACES, scopes: ["Authorization.ReadWrite", "user_impersonation"], valid: true, expires_in_s: 3000 },
    { aud: GRAPH, scopes: ["Files.ReadWrite.All", "User.Read"], valid: true, expires_in_s: 1500 },
    { aud: "https://presence.teams.microsoft.com", scopes: ["presence.readwrite"], valid: false, expires_in_s: 0 },
  ]);
  const wanted = Object.fromEntries(JSON.parse(JSON.stringify(cold.wanted)).map((w: any) => [w.aud, w]));
  assert.deepEqual(Object.keys(wanted), [SPACES, "https://ic3.teams.office.com", "https://chatsvcagg.teams.microsoft.com",
    "https://presence.teams.microsoft.com", "https://substrate.office.com", GRAPH]);
  assert.deepEqual(wanted[SPACES], { aud: SPACES, ok: true, source: "cache", expires_in_s: 3000, scopes: ["Authorization.ReadWrite", "user_impersonation"] });
  assert.deepEqual(wanted["https://ic3.teams.office.com"], { aud: "https://ic3.teams.office.com", ok: false, error: "aucun jeton valide en cache", refreshable: true });
  for (const s of secrets) assert.ok(!JSON.stringify(cold).includes(s), `fuite : ${s}`);
  // `mint` : un jeton est demandé pour chaque audience sans jeton frais ; seuls ses droits sortent.
  p.setResponse((_url, init) => {
    const resource = String(new URLSearchParams(String(init.body)).get("scope")).split("/.default")[0];
    return resource.includes("substrate")
      ? fakeResponse(JSON.stringify({ error: "invalid_resource", error_description: `AADSTS500011: resource not found in tenant ${TENANT}.\nTrace ID: ${UID}` }), { status: 400 })
      : tokenAnswer("AT-MINTED-SECRET", `${resource}/Minted.Scope ${resource}/.default`);
  });
  const hot = await p.msal.probe({ mint: true });
  assert.equal(hot.minted, true);
  assert.equal(p.fetchCalls.length, 4); // ic3, chatsvcagg, presence, substrate ; pas spaces ni graph (cache frais)
  const minted = Object.fromEntries(JSON.parse(JSON.stringify(hot.wanted)).map((w: any) => [w.aud, w]));
  assert.deepEqual(minted["https://ic3.teams.office.com"], { aud: "https://ic3.teams.office.com", ok: true, source: "refresh", expires_in_s: 3600, scopes: [".default", "Minted.Scope"] });
  assert.equal(minted[GRAPH].source, "cache");
  assert.deepEqual(minted["https://substrate.office.com"], { aud: "https://substrate.office.com", ok: false, error: "invalid_resource : AADSTS500011: resource not found in tenant {guid}.", refreshable: true });
  for (const s of secrets) assert.ok(!JSON.stringify(hot).includes(s), `fuite : ${s}`);
  // Résumé (celui de `diagnose`) : un compte d'audiences, pas de noms de droits.
  const compact = JSON.parse(JSON.stringify(await p.msal.probe({ compact: true })));
  assert.equal(compact.audiences, 3);
  assert.ok(compact.wanted.every((w: any) => !("scopes" in w)));
  // Stockage illisible : la sonde le dit, sans lever.
  const broken = msalPage();
  broken.ctx.localStorage.getItem = () => {
    throw new Error("SecurityError RT-SECRET-VALUE");
  };
  broken.store.map.set("k", "{}");
  assert.deepEqual({ ...(await broken.msal.probe()) }, { ok: false, error: "cache MSAL illisible" });
  assert.deepEqual({ ...(await broken.msal.token(SPACES)) }, { token: null, refreshError: "source MSAL indisponible" });
});

// --- Le pont entier : repli du bearer middletier, sonde et diagnostic ----------------------
const AUTHZ_BODY = JSON.stringify({
  tokens: { skypeToken: "CHAT-TOKEN-SECRET", expiresIn: 3600 },
  region: "emea",
  regionGtms: { chatService: "https://emea.ng.msg.teams.microsoft.com", chatServiceAfd: "https://teams.microsoft.com/api/chatsvc/emea" },
});

const teamsPage = ({ withStorage = true } = {}) => {
  const replies: any[] = [];
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const ticks: Function[] = [];
  const store = storage();
  const session = new Map<string, string>();
  let reloads = 0;
  let offset = 0;
  let listVisible = false;
  const RealDate = Date;
  let respond: (url: string, init: any) => any = (url) =>
    url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"conversations":[]}');
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/", reload: () => reloads++ },
    document: {
      title: "Chat | Microsoft Teams",
      cookie: "",
      hasFocus: () => false,
      visibilityState: "visible",
      querySelector: (sel: string) => (listVisible && sel === '[role="tree"]' ? {} : null),
      querySelectorAll: () => [],
      addEventListener: () => {},
      dispatchEvent: () => true,
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    crypto,
    btoa,
    atob,
    Date: class extends RealDate {
      static now() {
        return RealDate.now() + offset;
      }
    },
    sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, String(v)) },
    DOMParser: class {
      parseFromString() {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      }
    },
    setTimeout: (fn: Function, ms?: number) => {
      if (ms === 20000) ticks.push(fn);
      return setTimeout(fn as any, ms);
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
  if (withStorage) ctx.localStorage = store.api;
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInNewContext(BRIDGE, ctx);
  const run = async (op: string, args: any = {}) => {
    await ctx.window.__trame.run({ id: replies.length + 1, op, args });
    return replies[replies.length - 1];
  };
  // Teams pose lui-même un bearer sur un appel middletier (vu par le hook de la fenêtre).
  const teamsCall = async (authorization: string) => {
    await ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/users/tenantsv2", { headers: { authorization } });
    await new Promise((r) => setImmediate(r));
  };
  return {
    ctx, run, store, fetchCalls, teamsCall,
    setResponse: (fn: typeof respond) => (respond = fn),
    advance: (ms: number) => (offset += ms),
    // La page au repos, liste visible : la minuterie de relance du jeton est jouée à la main.
    idleTick: () => {
      offset += 16000;
      listVisible = true;
      ticks.splice(0).forEach((fn) => fn());
      listVisible = false;
    },
    reloads: () => reloads,
  };
};
const authzCalls = (p: any) => p.fetchCalls.filter((c: any) => c.url.includes("/authsvc/"));
const loginCalls = (p: any) => p.fetchCalls.filter((c: any) => c.url.startsWith("https://login.microsoftonline.com/"));

test("bearer middletier : sans jeton capturé, MSAL le fournit (jamais d'étape « bearer »)", async () => {
  const p = teamsPage();
  const at = jwt(3600, SPACES, "MSAL");
  p.store.active();
  p.store.access(at, `${SPACES}/user_impersonation`, 3600);
  const t0 = Date.now();
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.ok(Date.now() - t0 < 2000, "attente inutile d'un jeton capturé");
  assert.equal(r.result.ok, true);
  const [authz] = authzCalls(p);
  assert.equal(authz.init.headers.Authorization, `Bearer ${at}`);
  assert.equal(authz.init.credentials, "omit");
  assert.equal(loginCalls(p).length, 0);
  // La présence passe par le même repli.
  const presence = await p.run("teamspeople", { kind: "me" });
  assert.equal(presence.ok, true);
  const call = p.fetchCalls.find((c: any) => c.url.startsWith("https://presence.teams.microsoft.com/"));
  assert.equal(call.init.headers.Authorization, `Bearer ${at}`);
  // Rien du jeton dans ce qui part vers le moteur.
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.mt_token.msal, true); // MSAL fournit le jeton middletier en ce moment
  assert.ok(!JSON.stringify([r, presence, diag]).includes("SIG-MSAL"), "jeton rendu au moteur");
});

test("bearer middletier : le jeton capturé reste le premier choix, MSAL n'est pas consulté", async () => {
  const p = teamsPage();
  const captured = "Bearer " + jwt(3600, SPACES, "CAPTURED");
  p.store.active();
  p.store.access(jwt(7200, SPACES, "MSAL"), `${SPACES}/user_impersonation`, 7200);
  let reads = 0;
  const getItem = p.store.api.getItem;
  p.store.api.getItem = (k: string) => (reads++, getItem(k));
  await p.teamsCall(captured);
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, true);
  assert.equal(authzCalls(p)[0].init.headers.Authorization, captured);
  assert.equal(reads, 0); // le cache MSAL n'a pas été lu
  assert.equal((await p.run("diagnose")).result.mt_token.msal, false);
});

test("jeton capturé expiré : MSAL renouvelle, la page ne se recharge pas", async () => {
  const p = teamsPage();
  await p.teamsCall("Bearer " + jwt(-60, SPACES, "OLD"));
  p.store.active();
  p.store.refresh("RT-SECRET-VALUE");
  const minted = jwt(3600, SPACES, "MINTED");
  p.setResponse((url) =>
    url.startsWith("https://login.microsoftonline.com/")
      ? tokenAnswer(minted, `${SPACES}/user_impersonation`)
      : url.includes("/authsvc/") ? fakeResponse(AUTHZ_BODY) : fakeResponse('{"conversations":[]}'));
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.ok, true);
  assert.equal(loginCalls(p).length, 1);
  assert.equal(loginCalls(p)[0].init.credentials, "omit");
  assert.equal(authzCalls(p)[0].init.headers.Authorization, `Bearer ${minted}`);
  p.idleTick();
  assert.equal(p.reloads(), 0);
  // La capture réseau ne retient rien de l'appel à login.microsoftonline.com.
  const diag = (await p.run("diagnose")).result;
  const out = JSON.stringify(diag);
  assert.ok(!diag.api_capture.endpoints.some((e: any) => /login/.test(e.host)), "appel de connexion capturé");
  for (const s of ["RT-SECRET-VALUE", "RT-ROTATED-SECRET", "SIG-MINTED", "SIG-OLD", "CHAT-TOKEN-SECRET", UID, TENANT]) assert.ok(!out.includes(s), `fuite : ${s}`);
});

test("jeton capturé expiré et MSAL sans réponse : étape « bearer » et rechargement au repos, comme avant", async () => {
  for (const setup of [
    (_p: any) => {}, // cache MSAL vide
    (p: any) => {
      // renouvellement refusé
      p.store.active();
      p.store.refresh("RT-SECRET-VALUE");
      p.setResponse((url: string) => (url.startsWith("https://login.") ? fakeResponse('{"error":"invalid_grant"}', { status: 400 }) : fakeResponse("{}")));
    },
    (p: any) => {
      // cache illisible : toute panne de MSAL ramène au comportement d'avant
      p.store.api.setItem("k", "{}");
      p.store.api.getItem = () => {
        throw new Error("SecurityError");
      };
    },
  ]) {
    const p = teamsPage();
    await p.teamsCall("Bearer " + jwt(-60, SPACES, "OLD"));
    setup(p);
    const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
    assert.equal(r.result.ok, false);
    assert.equal(r.result.stage, "bearer");
    assert.match(r.result.error, /expiré/);
    assert.equal(authzCalls(p).length, 0);
    p.idleTick();
    assert.equal(p.reloads(), 1);
  }
});

test("page sans localStorage : le pont se comporte comme avant", async () => {
  const p = teamsPage({ withStorage: false });
  await p.teamsCall("Bearer " + jwt(-60, SPACES, "OLD"));
  const r = await p.run("chatsvc", { path: "/v1/users/ME/conversations" });
  assert.equal(r.result.stage, "bearer");
  const probe = (await p.run("msalprobe")).result;
  assert.equal(probe.ok, true);
  assert.equal(probe.storage, false);
  assert.deepEqual(JSON.parse(JSON.stringify(probe.entries)), { plain: 0, sealed: 0, opened: 0 });
});

test("op msalprobe et diagnose.msal : noms et états seulement", async () => {
  const p = teamsPage();
  const at = jwt(3600, SPACES, "MSAL");
  p.store.active();
  p.store.access(at, `${SPACES}/user_impersonation`, 3600);
  p.store.refresh("RT-SECRET-VALUE");
  const cold = await p.run("msalprobe");
  assert.equal(cold.ok, true);
  assert.equal(cold.result.minted, false);
  assert.equal(p.fetchCalls.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(cold.result.audiences)), [{ aud: SPACES, scopes: ["user_impersonation"], valid: true, expires_in_s: 3600 }]);
  // Le moteur ne choisit ni la ressource ni le droit : seul `mint` est lu.
  p.setResponse(() => fakeResponse('{"error":"invalid_grant"}', { status: 400 }));
  const hot = await p.run("msalprobe", { mint: true, resource: "https://evil.example", scope: "x" });
  assert.equal(hot.result.minted, true);
  assert.ok(loginCalls(p).length === 5 && p.fetchCalls.length === 5);
  assert.ok(loginCalls(p).every((c: any) => c.init.credentials === "omit"));
  const diag = (await p.run("diagnose")).result;
  assert.equal(diag.msal.ok, true);
  assert.equal(diag.msal.audiences, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(diag.msal.refresh)), { count: 1, valid: 1 });
  assert.equal(diag.msal.wanted.find((w: any) => w.aud === SPACES).ok, true);
  assert.equal(loginCalls(p).length, 5); // diagnose ne demande aucun jeton
  for (const s of ["SIG-MSAL", "RT-SECRET-VALUE", UID, TENANT, CLIENT]) assert.ok(!JSON.stringify([cold, hot, diag]).includes(s), `fuite : ${s}`);
});
