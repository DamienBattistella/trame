// Équipes et canaux (teams-bridge.js, op `teamslist`, docs/teams-web-api.md § 24) : le pont entier
// joué dans une page factice, avec les jetons du cache de Teams et un fetch piloté. La réponse est
// fabriquée sur le modèle du projet rusty-teams (MIT) : rien ici n'a été vérifié sur un vrai Teams.
// Règle vérifiée partout : seuls des ids, des noms et des états sortent ; jamais un jeton.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const SPACES = "https://api.spaces.skype.com";
const CSA = "https://chatsvcagg.teams.microsoft.com";
const UID = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346";
const HOME = `${UID}.${TENANT}`;
const CHAT = "https://emea.ng.msg.teams.microsoft.com";
const TEAMS_URL = "https://teams.microsoft.com/api/csa/emea/api/v1/teams/users/me?isPrefetch=false&enableMembershipSummary=true";

const TEAM = "19:interop@thread.tacv2";
const channel = (id: string, displayName: string, over: Record<string, unknown> = {}) => ({ id, displayName, channelType: 0, isFavorite: true, ...over });
const BODY = {
  teams: [
    {
      id: TEAM, displayName: "Plateforme  Interop", isFavorite: true, isArchived: false,
      channels: [
        channel(TEAM, "General", { isGeneral: true }),
        channel("19:priv@thread.tacv2", "Incidents", { channelType: 1, lastMessage: { content: "CONTENU-SECRET" } }),
        channel("19:shared@thread.tacv2", "Partenaires", { channelType: 2 }),
        channel("19:gone@thread.tacv2", "Supprimé", { isDeleted: true }),
        channel("https://evil.example.com/x", "Faux canal"),
        channel("19:noname@thread.tacv2", ""),
      ],
    },
    { id: "19:clos@thread.skype", displayName: "Projet clos", isArchived: true, isFavorite: false, channels: [] },
    { id: "19:morte@thread.tacv2", displayName: "Équipe supprimée", isDeleted: true, channels: [] },
  ],
  chats: [{ id: "19:x@thread.v2", title: "TITRE-SECRET" }],
};

const answer = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

const teamsPage = ({ csaToken = true, csa = () => answer(BODY) }: { csaToken?: boolean; csa?: () => any } = {}) => {
  const map = new Map<string, string>();
  const store = {
    get length() {
      return map.size;
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
  store.setItem(`msal.${CLIENT}.active-account-filters`, JSON.stringify({ homeAccountId: HOME, localAccountId: UID }));
  const access = (secret: string, target: string) =>
    store.setItem(`${HOME}-login.windows.net-accesstoken-${CLIENT}-${TENANT}-${secret}`, JSON.stringify({
      credentialType: "AccessToken", homeAccountId: HOME, environment: "login.windows.net", realm: TENANT, clientId: CLIENT,
      tokenType: "Bearer", target, secret, expiresOn: String(Math.floor(Date.now() / 1000) + 3600),
    }));
  access("AT-SPACES-SECRET", `${SPACES}/user_impersonation`);
  if (csaToken) access("AT-CSA-SECRET", `${CSA}/user_impersonation`);
  const replies: any[] = [];
  const calls: Array<{ url: string; init: any }> = [];
  let sessions = 0;
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/", reload: () => {} },
    document: { title: "Chat | Microsoft Teams", cookie: "", hasFocus: () => false, visibilityState: "visible", querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, dispatchEvent: () => true },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto, btoa, atob, AbortController, Date,
    localStorage: store,
    sessionStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn: Function, ms?: number) => {
      const t = setTimeout(fn as any, ms && ms > 50 ? 1 : ms);
      t.unref();
      return t;
    },
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (input: any, init: any) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/authsvc/"))
        return answer({ tokens: { skypeToken: `SKYPE-SECRET-${++sessions}`, expiresIn: 86400 }, region: "emea", regionGtms: { chatService: CHAT } });
      return url.includes("/api/csa/") ? csa() : answer({ conversations: [] });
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
  const run = async (op: string) => {
    await ctx.window.__trame.run({ id: replies.length + 1, op, args: {} });
    return JSON.parse(JSON.stringify(replies[replies.length - 1].result));
  };
  return { run, calls, csaCalls: () => calls.filter((c) => c.url.includes("/api/csa/")) };
};
const noLeak = (value: unknown) => assert.ok(!/SECRET|Bearer/.test(JSON.stringify(value)), JSON.stringify(value));

test("teamslist : une lecture signée, et seulement les ids, noms et états des équipes et canaux", async () => {
  const p = teamsPage();
  const r = await p.run("teamslist");
  assert.deepEqual(r, {
    ok: true,
    status: 200,
    teams: [
      {
        id: TEAM, name: "Plateforme Interop", archived: false, hidden: false,
        channels: [
          { id: TEAM, name: "Général", general: true, kind: "standard" },
          { id: "19:priv@thread.tacv2", name: "Incidents", general: false, kind: "private" },
          { id: "19:shared@thread.tacv2", name: "Partenaires", general: false, kind: "shared" },
        ],
      },
      { id: "19:clos@thread.skype", name: "Projet clos", archived: true, hidden: true, channels: [] },
    ],
  });
  const [call, ...more] = p.csaCalls();
  assert.equal(more.length, 0);
  assert.equal(call.url, TEAMS_URL);
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.credentials, "omit"); // jamais les cookies de la page
  assert.deepEqual({ ...call.init.headers }, {
    Authorization: "Bearer AT-CSA-SECRET", "x-skypetoken": "SKYPE-SECRET-1", "x-csendpoint": CHAT, Accept: "application/json",
  });
  // Le diagnostic ne dit que des comptes.
  const { at, ...state } = (await p.run("diagnose")).teamslist;
  assert.ok(at > 0);
  assert.deepEqual(state, { ok: true, status: 200, teams: 2, channels: 3 });
});

test("teamslist : jeton du chat révoqué, une nouvelle session et un seul nouvel essai", async () => {
  let n = 0;
  const back = teamsPage({ csa: () => (++n === 1 ? answer("", 401) : answer(BODY)) });
  assert.equal((await back.run("teamslist")).teams.length, 2);
  assert.deepEqual(back.csaCalls().map((c) => c.init.headers["x-skypetoken"]), ["SKYPE-SECRET-1", "SKYPE-SECRET-2"]);

  const refused = teamsPage({ csa: () => answer({ message: "corps SECRET du refus" }, 401) });
  const r = await refused.run("teamslist");
  assert.deepEqual([r.ok, r.status, refused.csaCalls().length], [false, 401, 2]);
  noLeak(r);
});

test("teamslist : sans jeton pour l'agrégateur, ou réponse inattendue, un refus dit et aucune équipe inventée", async () => {
  const none = teamsPage({ csaToken: false });
  const r = await none.run("teamslist");
  assert.equal(r.ok, false);
  assert.match(r.error, /jeton/);
  assert.equal(none.csaCalls().length, 0);

  for (const body of ["<html>SECRET</html>", { chats: [] }]) {
    const odd = await teamsPage({ csa: () => answer(body) }).run("teamslist");
    assert.equal(odd.ok, false);
    assert.equal(odd.teams, undefined);
    noLeak(odd);
  }
});
