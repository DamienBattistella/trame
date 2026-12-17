// Le temps réel de teams-bridge.js (Trouter) : le module `trouter` joué seul (extrait du pont
// entre ses deux repères) avec des sockets, un réseau et une horloge fabriqués, puis le pont
// entier pour l'op `chatevents`, l'écoute passive et le diagnostic.
// Règles vérifiées partout : un indice ne porte jamais de contenu ; rien d'authentifiant ne sort
// de la page ; `user.activity` n'est jamais envoyé ; l'écoute passive n'envoie rien.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* trouter:début */");
  const to = BRIDGE.indexOf("/* trouter:fin */");
  assert.ok(from > 0 && to > from, "repères du module trouter absents du pont");
  return BRIDGE.slice(from, to) + "\ntrouter;";
})();

const HOST = "go-eu.trouter.teams.microsoft.com";
const TOKEN = "IC3-ACCESS-TOKEN-SECRET";
const MT = "Bearer MT-BEARER-SECRET";
const SURL = `https://pub-ent-euwe-05-t.trouter.teams.microsoft.com:3443/v4/f/SURL-SECRET-PATH/`;
const GROUP = "19:abcdef0123456789@thread.v2";
const DM = "19:aaaaaaaa-0000-0000-0000-000000000001_bbbbbbbb-0000-0000-0000-000000000002@unq.gbl.spaces";
const ANA = "8:orgid:aaaaaaaa-0000-0000-0000-000000000001";
const SECRET_TEXT = "CONTENU-SECRET-DU-MESSAGE";
const START = 1_800_000_000_000;

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const settle = async (turns = 8) => {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
};

// Une horloge et des minuteries pilotées à la main.
const clock = () => {
  let now = START;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: Function; every: number }>();
  const add = (fn: Function, ms: number, every: number) => {
    timers.set(++seq, { at: now + (Number(ms) || 0), fn, every });
    return seq;
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      let next: [number, { at: number; fn: Function; every: number }] | null = null;
      for (const entry of timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      now = Math.max(now, next[1].at);
      if (next[1].every) next[1].at = now + next[1].every;
      else timers.delete(next[0]);
      next[1].fn();
      await settle(4);
    }
    now = end;
    await settle();
  };
  return {
    now: () => now,
    advance,
    pending: () => timers.size,
    setTimeout: (fn: Function, ms: number) => add(fn, ms, 0),
    clearTimeout: (id: number) => void timers.delete(id),
    setInterval: (fn: Function, ms: number) => add(fn, ms, ms),
    clearInterval: (id: number) => void timers.delete(id),
  };
};

// Une WebSocket fabriquée : ce que le module y envoie est gardé dans `sent`.
const sockets = () => {
  const created: any[] = [];
  class FakeWS {
    url: string;
    readyState = 0;
    sent: string[] = [];
    onmessage: any = null;
    onclose: any = null;
    onerror: any = null;
    listeners: Record<string, Function[]> = {};
    constructor(url: string) {
      this.url = String(url);
      created.push(this);
    }
    send(data: string) {
      this.sent.push(String(data));
    }
    addEventListener(type: string, fn: Function) {
      (this.listeners[type] ||= []).push(fn);
    }
    open() {
      this.readyState = 1;
    }
    receive(data: any) {
      if (this.onmessage) this.onmessage({ data });
      (this.listeners.message || []).forEach((fn) => fn({ data }));
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (this.onclose) this.onclose({});
      (this.listeners.close || []).forEach((fn) => fn({}));
    }
  }
  return { FakeWS, created };
};

const fakeResponse = (body: string, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

// Le module `trouter` seul, dans un contexte « page ».
const page = ({ token = TOKEN as string, mt = MT, authzHost = HOST as string | null, registrar = 200 } = {}) => {
  const c = clock();
  const ws = sockets();
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const state = { token, mt, registrar, authzHost, authzStatus: 200 };
  const session = new Map<string, string>();
  const RealDate = Date;
  const ctx: any = {
    URL,
    crypto,
    WebSocket: ws.FakeWS,
    setTimeout: c.setTimeout,
    clearTimeout: c.clearTimeout,
    setInterval: c.setInterval,
    clearInterval: c.clearInterval,
    Date: class extends RealDate {
      static now() {
        return c.now();
      }
    },
    sessionStorage: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => void session.set(k, String(v)),
      removeItem: (k: string) => void session.delete(k),
    },
    msal: { token: async () => ({ token: state.token, refreshError: null }) },
    bearers: { mt: async () => state.mt },
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      if (String(url).includes("/authsvc/")) {
        return fakeResponse(JSON.stringify({ regionGtms: { calling_trouterUrl: state.authzHost ? `https://${state.authzHost}/` : "" } }), state.authzStatus);
      }
      return fakeResponse("{}", state.registrar);
    },
  };
  const trouter = vm.runInNewContext(MODULE, ctx);
  // Une socket Trouter que Teams ouvre lui-même, vue par l'écoute passive.
  const teamsSocket = (url = `wss://${HOST}/v4/c?epid=TEAMS-OWN-EPID`) => {
    const sock: any = new ws.FakeWS(url);
    ws.created.pop(); // ce n'est pas une socket du module
    sock.open();
    return { sock, tapped: trouter.tap(sock, url) as boolean };
  };
  // Le client « own » amené jusqu'à l'état prêt.
  const ready = async () => {
    await trouter.events({ wait: 0, own: true });
    await settle();
    const sock = ws.created[ws.created.length - 1];
    sock.open();
    sock.receive("1::");
    await settle();
    sock.receive("5:::" + JSON.stringify({ name: "trouter.connected", args: [{ surl: SURL }] }));
    await settle();
    return sock;
  };
  return { trouter, ctx, clock: c, created: ws.created, fetchCalls, state, session, teamsSocket, ready };
};

// Une notification de messagerie telle que Trouter la pousse (trame de type 3).
const messaging = (resource: Record<string, unknown>, resourceType = "NewMessage", id = 7) =>
  "3:::" +
  JSON.stringify({
    id,
    method: "POST",
    url: "/v4/f/SURL-SECRET-PATH/messaging",
    headers: { "MS-CV": "x" },
    body: JSON.stringify({ resourceType, resource }),
  });
const message = (conv = GROUP, id = "1795000000001", resourceType = "NewMessage") =>
  messaging(
    {
      id,
      messagetype: "RichText/Html",
      conversationLink: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/${encodeURIComponent(conv)}`,
      from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${ANA}`,
      imdisplayname: "Ana Martin",
      content: `<p>${SECRET_TEXT}</p>`,
    },
    resourceType,
  );

test("trames : le cadrage « type:id:point:données » est lu, le reste est ignoré", () => {
  const { trouter } = page();
  assert.deepEqual(plain(trouter.parseFrame("1::")), { type: "1", data: "" });
  assert.deepEqual(plain(trouter.parseFrame("2::")), { type: "2", data: "" });
  assert.deepEqual(plain(trouter.parseFrame('5:3+::{"name":"ping","args":[]}')), { type: "5", data: '{"name":"ping","args":[]}' });
  // Les « : » des données (une URL dans le JSON) restent dans les données.
  assert.equal(trouter.parseFrame('3:::{"url":"https://x/y"}').data, '{"url":"https://x/y"}');
  for (const bad of ["", "bonjour", "x::", null, undefined, 12, { a: 1 }, new ArrayBuffer(4)]) assert.equal(trouter.parseFrame(bad), null);
  assert.equal(trouter.parseFrame("3:::" + "x".repeat(1_000_001)), null);
});

test("classement : les sortes de notification, comme le client de référence", () => {
  const { trouter } = page();
  const k = trouter.classify;
  assert.equal(k("NewMessage", "RichText/Html"), "new_message");
  assert.equal(k("NewMessage", "Text"), "new_message");
  assert.equal(k("NewMessage", "Control/Typing"), "typing");
  assert.equal(k("NewMessage", "Control/ClearTyping"), "typing");
  assert.equal(k("NewMessage", "Control/LiveState"), "control");
  assert.equal(k("NewMessage", "ThreadActivity/MemberConsumptionHorizonUpdate"), "read_receipt");
  assert.equal(k("NewMessage", "ThreadActivity/PinnedItemsUpdate"), "pins_changed");
  assert.equal(k("NewMessage", "ThreadActivity/AddMember"), "thread_activity");
  assert.equal(k("MessageUpdate", "RichText/Html"), "message_update");
  assert.equal(k("ThreadUpdate", ""), "thread_update");
  assert.equal(k("ConversationUpdate", ""), "other");
});

test("indice : sorte, conversation, message, saisie ; jamais le contenu", () => {
  const { trouter } = page();
  const body = (resource: any, resourceType = "NewMessage") => ({ resourceType, resource });
  const link = (conv: string) => `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/${encodeURIComponent(conv)}`;
  const msg = plain(trouter.interpret("messaging", body({ id: "1795000000001", messagetype: "Text", conversationLink: link(GROUP), content: SECRET_TEXT })));
  assert.deepEqual(msg, { kind: "new_message", messaging: true, conv: GROUP, mid: "1795000000001" });
  // Réponse dans un canal : l'id de la conversation, sans le « ;messageid= ».
  const chan = trouter.interpret("messaging", body({ id: "5", messagetype: "Text", conversationLink: link("19:canal@thread.tacv2") + ";messageid=1795" }));
  assert.equal(chan.conv, "19:canal@thread.tacv2");
  // Les notes à soi-même arrivent sous l'id de leur flux.
  assert.equal(trouter.interpret("messaging", body({ id: "5", messagetype: "Text", conversationLink: link("19:teamsstream_notes_f74e@thread.v2") })).conv, "48:notes");
  // Sans lien : `to`.
  assert.equal(trouter.interpret("messaging", body({ id: "5", messagetype: "Text", to: DM })).conv, DM);
  // Un id qui n'a pas la forme d'une conversation Teams n'est pas gardé, un id de message non plus.
  const odd = plain(trouter.interpret("messaging", body({ id: "abc<script>", messagetype: "Text", conversationLink: link("../../etc") })));
  assert.deepEqual(odd, { kind: "new_message", messaging: true, conv: "" });
  const typing = plain(
    trouter.interpret("messaging", body({ messagetype: "Control/Typing", conversationLink: link(DM), from: `https://x/v1/users/ME/contacts/${ANA}`, imdisplayname: " Ana   Martin " })),
  );
  assert.deepEqual(typing, { kind: "typing", messaging: true, conv: DM, typing: "start", mri: ANA, name: "Ana Martin" });
  assert.equal(trouter.interpret("messaging", body({ messagetype: "Control/ClearTyping", conversationLink: link(DM) })).typing, "clear");
  assert.equal(trouter.interpret("unifiedPresenceService", { presence: [{ mri: ANA }] }).kind, "presence");
  assert.deepEqual(plain(trouter.interpret("messaging", null)), { kind: "other", messaging: true, conv: "" });
  assert.deepEqual(plain(trouter.interpret("callAgent/x", {})), { kind: "other", messaging: false, conv: "" });
});

test("hôte : seuls les noms Trouter de Microsoft passent", () => {
  const { trouter } = page();
  for (const ok of [HOST, "go-eu2.trouter.teams.microsoft.com", "pub-ent-euwe-05-t.trouter.teams.microsoft.com", "a.b.trouter.teams.microsoft.com"]) assert.equal(trouter.isHost(ok), true, ok);
  for (const bad of [
    "trouter.teams.microsoft.com",
    ".trouter.teams.microsoft.com",
    "evil.com",
    "go-eu.trouter.teams.microsoft.com.evil.com",
    "go-eu.trouter.teams.microsoft.com:8443",
    "a@go-eu.trouter.teams.microsoft.com",
    "x/..trouter.teams.microsoft.com",
    "a..trouter.teams.microsoft.com",
    "Go-EU.trouter.teams.microsoft.com",
    "go-eu.trouter.teams.microsoft.com/x",
    "",
    null,
    42,
  ])
    assert.equal(trouter.isHost(bad), false, String(bad));
});

test("écoute passive : une socket Trouter de Teams donne des indices, sans rien envoyer", async () => {
  const p = page();
  const { sock, tapped } = p.teamsSocket();
  assert.equal(tapped, true);
  sock.receive("1::");
  sock.receive("2::");
  sock.receive(message());
  sock.receive('5:::{"name":"trouter.connected","args":[{"surl":"' + SURL + '"}]}');
  const out = plain(await p.trouter.events({ wait: 0 }));
  assert.deepEqual(out.events, [{ kind: "new_message", conv: GROUP, at: START, n: 1, source: "tap", mid: "1795000000001" }]);
  assert.equal(out.lost, 0);
  assert.deepEqual(out.state.tap, { open: 1, age_ms: 0 });
  // Rien n'est envoyé, acquitté ni modifié sur la socket de Teams.
  assert.deepEqual(sock.sent, []);
  assert.equal(sock.onmessage, null);
  assert.equal(sock.onclose, null);
  // Le client de Trame n'a pas démarré (personne ne l'a demandé) : aucun appel réseau.
  assert.equal(p.fetchCalls.length, 0);
  assert.equal(p.created.length, 0);
  // Une socket fermée n'est plus une source prouvée.
  sock.close();
  assert.deepEqual(plain((await p.trouter.events({ wait: 0 })).state.tap), { open: 0, age_ms: null });
  // Une autre socket (hôte quelconque, ou en clair) n'est pas écoutée.
  for (const url of ["wss://evil.example.com/v4/c", "ws://go-eu.trouter.teams.microsoft.com/v4/c", "wss://go-eu.trouter.teams.microsoft.com.evil.com/v4/c", "pas une url"]) {
    const other = p.teamsSocket(url);
    assert.equal(other.tapped, false, url);
    other.sock.receive(message());
  }
  assert.deepEqual(plain((await p.trouter.events({ wait: 0 })).events), []);
  assert.equal(p.trouter.diag().tap.sockets_seen, 1);
});

test("écoute passive : une perte signalée par Trouter remonte, sans accusé de notre part", async () => {
  const p = page();
  const { sock } = p.teamsSocket();
  sock.receive('5:::{"name":"trouter.message_loss","args":[{"droppedIndicators":[{"tag":"messaging"}]}]}');
  const out = plain(await p.trouter.events({ wait: 0 }));
  assert.equal(out.lost, 1);
  assert.deepEqual(out.events, []);
  assert.deepEqual(sock.sent, []);
  assert.equal(p.trouter.diag().tap.losses, 1);
  assert.equal(plain(await p.trouter.events({ wait: 0 })).lost, 0); // remis une seule fois
});

test("file : regroupée par conversation et par sorte, le plus récent gardé", async () => {
  const p = page();
  const { sock } = p.teamsSocket();
  for (let i = 1; i <= 10; i++) {
    sock.receive(message(GROUP, String(1795000000000 + i)));
    await p.clock.advance(100);
  }
  sock.receive(message(DM, "1795000000099"));
  sock.receive(message(GROUP, "1795000000005", "MessageUpdate"));
  sock.receive(messaging({ messagetype: "Control/Typing", conversationLink: `https://x/v1/users/ME/conversations/${DM}`, from: `https://x/v1/users/ME/contacts/${ANA}`, imdisplayname: "Ana Martin" }));
  sock.receive(messaging({ messagetype: "Control/ClearTyping", conversationLink: `https://x/v1/users/ME/conversations/${DM}`, from: `https://x/v1/users/ME/contacts/${ANA}` }));
  const { events } = plain(await p.trouter.events({ wait: 0 }));
  assert.deepEqual(
    events.map((e: any) => [e.kind, e.conv, e.n, e.mid ?? e.typing]),
    [
      ["new_message", GROUP, 10, "1795000000010"],
      ["new_message", DM, 1, "1795000000099"],
      ["message_update", GROUP, 1, "1795000000005"],
      ["typing", DM, 2, "clear"], // la fin de saisie remplace le début
    ],
  );
  assert.equal(events[3].mri, ANA);
  // Une présence, un contrôle ou une saisie sans conversation sont comptés, jamais remis.
  sock.receive("3:::" + JSON.stringify({ id: 1, url: "/v4/f/x/unifiedPresenceService", body: JSON.stringify({ presence: [{ mri: ANA, presence: { availability: "Busy" } }] }) }));
  sock.receive(messaging({ messagetype: "Control/LiveState", conversationLink: `https://x/v1/users/ME/conversations/${DM}` }));
  sock.receive(messaging({ messagetype: "Control/Typing" }));
  assert.deepEqual(plain(await p.trouter.events({ wait: 0 })).events, []);
  assert.deepEqual(plain(p.trouter.diag().tap.events), { new_message: 11, message_update: 1, typing: 3, control: 1, presence: 1 });
  // Une notification de messagerie illisible : un indice sans conversation (« relis la liste »).
  sock.receive("3:::" + JSON.stringify({ id: 2, url: "/v4/f/x/messaging", body: "H4sIAAAA-pas-du-json" }));
  assert.deepEqual(plain(await p.trouter.events({ wait: 0 })).events, [{ kind: "other", conv: "", at: p.clock.now(), n: 1, source: "tap" }]);
});

test("file : bornée à 200 indices, le débordement est signalé au moteur", async () => {
  const p = page();
  const { sock } = p.teamsSocket();
  for (let i = 0; i < 250; i++) sock.receive(message(`19:conv${i}@thread.v2`, String(1795000000000 + i)));
  assert.deepEqual(plain(p.trouter.diag().queue), { size: 200, dropped: 50, delivered: 0 });
  const out = plain(await p.trouter.events({ wait: 0 }));
  assert.equal(out.events.length, 200);
  assert.equal(out.lost, 50);
  // Les plus anciens sont tombés, les plus récents restent.
  assert.equal(out.events[0].conv, "19:conv50@thread.v2");
  assert.equal(out.events[199].conv, "19:conv249@thread.v2");
  assert.deepEqual(plain(p.trouter.diag().queue), { size: 0, dropped: 50, delivered: 200 });
});

test("attente longue : rend l'indice dès qu'il arrive, sinon rien au bout du délai", async () => {
  const p = page();
  const { sock } = p.teamsSocket();
  let done: any = null;
  p.trouter.events({ wait: 20 }).then((r: any) => (done = plain(r)));
  await settle();
  assert.equal(done, null);
  assert.equal(p.trouter.diag().poll.waiting, true);
  await p.clock.advance(5000);
  assert.equal(done, null);
  sock.receive(message());
  await settle();
  assert.equal(done.events.length, 1); // sans attendre la fin du délai
  assert.equal(p.trouter.diag().poll.waiting, false);
  // Rien n'arrive : la réponse part au bout du délai, vide.
  done = null;
  p.trouter.events({ wait: 20 }).then((r: any) => (done = plain(r)));
  await p.clock.advance(19000);
  assert.equal(done, null);
  await p.clock.advance(1000);
  assert.deepEqual(done.events, []);
  // Le délai est borné à 25 s, quoi que demande le moteur.
  done = null;
  p.trouter.events({ wait: 3600 }).then((r: any) => (done = plain(r)));
  await p.clock.advance(25000);
  assert.deepEqual(done.events, []);
  // Un seul appel attend à la fois : un nouvel appel libère le précédent.
  let first: any = null;
  let second: any = null;
  p.trouter.events({ wait: 20 }).then((r: any) => (first = plain(r)));
  await settle();
  p.trouter.events({ wait: 20 }).then((r: any) => (second = plain(r)));
  await settle();
  assert.deepEqual(first.events, []);
  assert.equal(second, null);
  // La perte d'une source libère l'attente tout de suite (le moteur revient à son rythme d'avant).
  sock.close();
  await settle();
  assert.deepEqual(second.state.tap, { open: 0, age_ms: null });
  assert.equal(p.clock.pending(), 0); // aucune minuterie oubliée
});

test("client de Trame : hôte par authz, authentification, enregistrement « TeamsCDLWebWorker », 200 à chaque notification", async () => {
  const p = page();
  // Sans `own`, rien ne démarre.
  await p.trouter.events({ wait: 0 });
  await settle();
  assert.equal(p.created.length, 0);
  assert.equal(p.fetchCalls.length, 0);
  await p.trouter.events({ wait: 0, own: true });
  await settle();
  // L'hôte vient de authz, demandé avec le bearer middletier, sans cookies.
  assert.equal(p.fetchCalls.length, 1);
  assert.equal(p.fetchCalls[0].url, "https://teams.microsoft.com/api/authsvc/v1.0/authz");
  assert.equal(p.fetchCalls[0].init.headers.Authorization, MT);
  assert.equal(p.fetchCalls[0].init.credentials, "omit");
  assert.equal(p.created.length, 1);
  const sock = p.created[0];
  const url = new URL(sock.url);
  assert.equal(url.protocol + "//" + url.host + url.pathname, `wss://${HOST}/v4/c`);
  const epid = url.searchParams.get("epid")!;
  assert.match(epid, /^[0-9a-f-]{36}$/);
  assert.ok(!sock.url.includes(TOKEN)); // le jeton ne passe jamais par l'adresse
  assert.equal(plain(p.trouter.diag()).own.state, "connecting");
  sock.open();
  sock.receive("1::");
  await settle();
  assert.equal(sock.sent.length, 1);
  assert.deepEqual(JSON.parse(sock.sent[0].slice("5:::".length)), {
    name: "user.authenticate",
    args: [{ headers: { "X-Ms-Test-User": "False", Authorization: "Bearer " + TOKEN, "X-MS-Migration": "True" } }],
  });
  sock.receive("5:::" + JSON.stringify({ name: "trouter.connected", args: [{ surl: SURL }] }));
  await settle();
  // Enregistrement auprès du registraire : celui du Web Worker, jamais celui des appels.
  const reg = p.fetchCalls[1];
  assert.equal(reg.url, "https://teams.cloud.microsoft/registrar/prod/V2/registrations");
  assert.equal(reg.init.method, "POST");
  assert.equal(reg.init.headers.Authorization, "Bearer " + TOKEN);
  const body = JSON.parse(reg.init.body);
  assert.deepEqual(body.clientDescription, { appId: "TeamsCDLWebWorker", aesKey: "", languageId: "en-US", platform: "chrome", templateKey: "TeamsCDLWebWorker_2.6", platformUIVersion: body.clientDescription.platformUIVersion });
  assert.equal(body.registrationId, epid);
  assert.deepEqual(body.transports, { TROUTER: [{ context: "", path: SURL, ttl: 3600 }] });
  assert.ok(!reg.init.body.includes("SkypeSpacesWeb") && !("productContext" in body.clientDescription));
  const d = plain(p.trouter.diag());
  assert.equal(d.own.state, "ready");
  assert.equal(d.own.ready, true);
  assert.equal(d.own.registrar_status, 200);
  assert.equal(d.own.host_source, "authz");
  // Battement : rendu tel quel.
  sock.receive("2::");
  assert.equal(sock.sent[1], "2::");
  // Une notification : toujours 200, sans corps ni en-tête ; l'indice part vers le moteur.
  sock.receive(message(GROUP, "1795000000001"));
  await settle();
  assert.deepEqual(JSON.parse(sock.sent[2].slice("3:::".length)), { id: 7, status: 200, headers: {}, body: "" });
  // Un rappel d'appel reçoit 200 lui aussi, et n'est transmis nulle part.
  sock.receive("3:::" + JSON.stringify({ id: 8, url: "/v4/f/x/callAgent/abc/conversation", body: '{"evt":1}' }));
  await settle();
  assert.deepEqual(JSON.parse(sock.sent[3].slice("3:::".length)), { id: 8, status: 200, headers: {}, body: "" });
  const out = plain(await p.trouter.events({ wait: 0, own: true }));
  assert.deepEqual(out.events, [{ kind: "new_message", conv: GROUP, at: START, n: 1, source: "own", mid: "1795000000001" }]);
  assert.deepEqual(out.state.own, { on: true, ready: true, age_ms: 0 });
  assert.equal(p.created.length, 1); // un seul client, quel que soit le nombre d'appels
});

test("client de Trame : ping toutes les 30 s, réenregistrement après 40 min, jamais « user.activity »", async () => {
  const p = page();
  const sock = await p.ready();
  const before = sock.sent.length;
  await p.clock.advance(30000);
  assert.equal(sock.sent.length, before + 1);
  assert.match(sock.sent[before], /^5:1\+::\{"name":"ping","args":\[\]\}$/);
  // Le moteur continue de demander, la socket continue de parler : 45 minutes.
  const registrations = () => p.fetchCalls.filter((c) => c.init.method === "POST" && c.url.includes("/registrar/")).length;
  assert.equal(registrations(), 1);
  for (let i = 0; i < 90; i++) {
    await p.clock.advance(30000);
    sock.receive("2::");
    sock.receive(message(GROUP, String(1795000000100 + i)));
    await p.trouter.events({ wait: 0, own: true });
  }
  assert.equal(registrations(), 2);
  assert.equal(p.created.length, 1);
  // Une perte signalée : accusée comme le client de référence, et remontée au moteur.
  sock.receive('5:::{"name":"trouter.message_loss","args":[{"droppedIndicators":[{"tag":"messaging"}]}]}');
  await settle();
  assert.match(sock.sent[sock.sent.length - 1], /^5:\d+\+::\{"name":"trouter\.processed_message_loss","args":\[\{"droppedIndicators":\[\{"tag":"messaging"\}\]\}\]\}$/);
  assert.equal(plain(await p.trouter.events({ wait: 0, own: true })).lost, 1);
  // Tout ce qui est parti sur la socket : authentification, battements, pings, 200, accusé de perte.
  const names = new Set<string>();
  for (const frame of sock.sent) {
    assert.ok(!frame.includes("user.activity"), frame);
    const m = /^5:[^:]*::(.*)$/s.exec(frame);
    if (m) names.add(JSON.parse(m[1]).name);
    else assert.ok(frame === "2::" || frame.startsWith('3:::{"id":'), frame);
  }
  assert.deepEqual([...names].sort(), ["ping", "trouter.processed_message_loss", "user.authenticate"]);
});

test("client de Trame : reconnexion avec attente doublée, bornée à 30 s", async () => {
  const p = page();
  let sock = await p.ready();
  assert.equal(p.created.length, 1);
  const delays: number[] = [];
  for (let i = 0; i < 6; i++) {
    sock.close();
    await settle();
    // Pendant l'attente, plus rien n'est prouvé et aucune socket n'est ouverte.
    assert.equal(plain(p.trouter.diag()).own.ready, false);
    const count = p.created.length;
    let waited = 0;
    while (p.created.length === count && waited < 60000) {
      await p.clock.advance(500);
      waited += 500;
      await p.trouter.events({ wait: 0, own: true }); // le moteur continue de demander
    }
    delays.push(waited);
    sock = p.created[p.created.length - 1];
  }
  assert.deepEqual(delays, [2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(plain(p.trouter.diag()).own.reconnects, 6);
  // Reconnecté et enregistré : l'attente repart de zéro.
  sock.open();
  sock.receive("1::");
  await settle();
  sock.receive("5:::" + JSON.stringify({ name: "trouter.connected", args: [{ surl: SURL }] }));
  await settle();
  assert.equal(plain(p.trouter.diag()).own.ready, true);
  sock.close();
  await settle();
  const count = p.created.length;
  await p.clock.advance(1500);
  assert.equal(p.created.length, count);
  await p.clock.advance(500);
  assert.equal(p.created.length, count + 1);
});

test("client de Trame : sans connexion établie en 20 s, ou muet 100 s, la socket est fermée", async () => {
  const p = page();
  await p.trouter.events({ wait: 0, own: true });
  await settle();
  const first = p.created[0];
  first.open();
  await p.clock.advance(20000);
  assert.equal(first.readyState, 3);
  assert.equal(plain(p.trouter.diag()).own.error, "connect_timeout");
  // Reconnecté, puis plus aucune trame : fermé au bout de 100 s.
  await p.clock.advance(2000);
  const sock = p.created[1];
  sock.open();
  sock.receive("1::");
  await settle();
  sock.receive("5:::" + JSON.stringify({ name: "trouter.connected", args: [{ surl: SURL }] }));
  await settle();
  assert.equal(plain(p.trouter.diag()).own.ready, true);
  for (let i = 0; i < 5 && sock.readyState !== 3; i++) {
    await p.clock.advance(30000);
    await p.trouter.events({ wait: 0, own: true });
  }
  assert.equal(sock.readyState, 3);
  assert.equal(plain(p.trouter.diag()).own.ready, false);
});

test("client de Trame : sans jeton ou sans hôte Trouter valide, aucune socket", async () => {
  // Pas de jeton ic3 : ni authz, ni socket.
  const a = page({ token: "" });
  await a.trouter.events({ wait: 0, own: true });
  await settle();
  assert.equal(a.created.length, 0);
  assert.equal(a.fetchCalls.length, 0);
  assert.equal(plain(a.trouter.diag()).own.error, "no_token");
  // Réessais espacés : 30 s, puis 60 s.
  a.state.token = TOKEN;
  await a.clock.advance(29000);
  assert.equal(a.created.length, 0);
  await a.clock.advance(1000);
  assert.equal(a.created.length, 1);
  // authz rend un hôte qui n'est pas Trouter : le jeton n'y part pas.
  for (const host of ["evil.example.com", "go-eu.trouter.teams.microsoft.com.evil.com", "go-eu.trouter.teams.microsoft.com:8443", "Go-EU.trouter.teams.microsoft.com@evil.com", null]) {
    const b = page({ authzHost: host });
    await b.trouter.events({ wait: 0, own: true });
    await settle();
    assert.equal(b.created.length, 0, String(host));
    assert.equal(plain(b.trouter.diag()).own.error, "no_host");
  }
  // À défaut de authz : l'hôte de la socket que Teams a ouverte lui-même.
  const c = page({ authzHost: null });
  c.teamsSocket("wss://pub-ent-euwe-05-t.trouter.teams.microsoft.com/v4/c");
  await c.trouter.events({ wait: 0, own: true });
  await settle();
  assert.equal(c.created.length, 1);
  assert.equal(new URL(c.created[0].url).host, "pub-ent-euwe-05-t.trouter.teams.microsoft.com");
  assert.equal(plain(c.trouter.diag()).own.host_source, "tap");
});

test("client de Trame : registraire refusé ou adresse de rappel hors Trouter, la socket est fermée", async () => {
  const a = page({ registrar: 403 });
  const sa = await a.ready();
  assert.equal(sa.readyState, 3);
  assert.deepEqual([plain(a.trouter.diag()).own.ready, plain(a.trouter.diag()).own.registrar_status, plain(a.trouter.diag()).own.error], [false, 403, "registrar"]);
  const b = page();
  await b.trouter.events({ wait: 0, own: true });
  await settle();
  const sb = b.created[0];
  sb.open();
  sb.receive("1::");
  await settle();
  sb.receive("5:::" + JSON.stringify({ name: "trouter.connected", args: [{ surl: "https://evil.example.com/v4/f/x/" }] }));
  await settle();
  assert.equal(sb.readyState, 3);
  assert.equal(b.fetchCalls.filter((c) => c.url.includes("/registrar/")).length, 0); // rien n'est enregistré
  assert.equal(plain(b.trouter.diag()).own.error, "surl");
});

test("interrupteur : `own: false` ferme le client et retire son enregistrement ; l'écoute passive reste", async () => {
  const p = page();
  const sock = await p.ready();
  const epid = new URL(sock.url).searchParams.get("epid")!;
  const tap = p.teamsSocket();
  await p.trouter.events({ wait: 0, own: false });
  await settle();
  assert.equal(sock.readyState, 3);
  const del = p.fetchCalls[p.fetchCalls.length - 1];
  assert.equal(del.init.method, "DELETE");
  assert.equal(del.url, `https://teams.cloud.microsoft/registrar/prod/V2/registrations/${epid}`);
  assert.equal(del.init.headers.Authorization, "Bearer " + TOKEN);
  const d = plain(p.trouter.diag());
  assert.deepEqual([d.own.enabled, d.own.state, d.own.ready, d.own.unregister_status], [false, "off", false, 200]);
  // Pas de reconnexion ensuite, et plus de ping.
  const created = p.created.length;
  await p.clock.advance(120000);
  assert.equal(p.created.length, created);
  assert.equal(p.clock.pending(), 0);
  // L'écoute passive continue de donner des indices.
  tap.sock.receive(message());
  const out = plain(await p.trouter.events({ wait: 0, own: false }));
  assert.equal(out.events.length, 1);
  assert.deepEqual(out.state.own, { on: false, ready: false, age_ms: null });
});

test("moteur absent 3 minutes : le client de Trame se désenregistre de lui-même", async () => {
  const p = page();
  const sock = await p.ready();
  for (let i = 0; i < 7 && sock.readyState !== 3; i++) {
    await p.clock.advance(30000);
    sock.receive("2::"); // la socket, elle, va bien
  }
  assert.equal(sock.readyState, 3);
  assert.equal(p.fetchCalls[p.fetchCalls.length - 1].init.method, "DELETE");
  assert.equal(plain(p.trouter.diag()).own.enabled, false);
  // Le moteur revient : le client repart.
  await p.trouter.events({ wait: 0, own: true });
  await settle();
  assert.equal(p.created.length, 2);
});

test("les deux sources voient la même notification : un seul indice, deux comptes", async () => {
  const p = page();
  const own = await p.ready();
  const tap = p.teamsSocket();
  tap.sock.receive(message(GROUP, "1795000000001"));
  const first = plain(await p.trouter.events({ wait: 0, own: true }));
  assert.deepEqual(first.events.map((e: any) => e.source), ["tap"]);
  own.receive(message(GROUP, "1795000000001"));
  await settle();
  assert.deepEqual(plain(await p.trouter.events({ wait: 0, own: true })).events, []);
  // Arrivées avant le relevé : un indice, marqué des deux sources.
  tap.sock.receive(message(GROUP, "1795000000002"));
  own.receive(message(DM, "1795000000003"));
  tap.sock.receive(message(DM, "1795000000003"));
  await settle();
  const second = plain(await p.trouter.events({ wait: 0, own: true }));
  assert.deepEqual(
    second.events.map((e: any) => [e.conv, e.n, e.source]),
    [
      [GROUP, 1, "tap"],
      [DM, 1, "own"],
    ],
  );
  const d = plain(p.trouter.diag());
  assert.deepEqual([d.own.events.new_message, d.tap.events.new_message], [2, 3]);
});

test("rien de secret ne sort : ni le diagnostic ni les indices ne portent jeton, epid, adresse ou contenu", async () => {
  const p = page();
  const own = await p.ready();
  const epid = new URL(own.url).searchParams.get("epid")!;
  const tap = p.teamsSocket();
  own.receive(message(GROUP, "1795000000001"));
  tap.sock.receive(message(DM, "1795000000002"));
  tap.sock.receive(messaging({ messagetype: "Control/Typing", conversationLink: `https://x/v1/users/ME/conversations/${DM}`, from: `https://x/v1/users/ME/contacts/${ANA}`, imdisplayname: "Ana Martin" }));
  await settle();
  const diag = JSON.stringify(p.trouter.diag());
  const events = JSON.stringify(await p.trouter.events({ wait: 0, own: true }));
  for (const secret of [TOKEN, "MT-BEARER-SECRET", "Bearer", epid, "SURL-SECRET-PATH", SECRET_TEXT, "TEAMS-OWN-EPID"]) {
    assert.ok(!diag.includes(secret), `diagnostic : ${secret}`);
    assert.ok(!events.includes(secret), `indices : ${secret}`);
  }
  // Le diagnostic ne nomme ni hôte, ni conversation, ni personne.
  for (const private_ of ["trouter.teams.microsoft.com", GROUP, DM, ANA, "Ana Martin"]) assert.ok(!diag.includes(private_), `diagnostic : ${private_}`);
  // L'identifiant du point de terminaison ne reste que dans le stockage de l'onglet.
  assert.deepEqual([...p.session.keys()], ["trame.trouterEpid"]);
  assert.equal(p.session.get("trame.trouterEpid"), epid);
  // Forme du diagnostic : des états et des comptes.
  const d = plain(p.trouter.diag());
  assert.deepEqual(Object.keys(d).sort(), ["own", "poll", "queue", "tap"]);
  assert.deepEqual(d.own.events, { new_message: 1 });
  assert.deepEqual(d.tap.events, { new_message: 1, typing: 1 });
});

// --- Le pont entier : op `chatevents`, écoute passive posée sur le hook WebSocket, diagnostic ---
const teamsPage = () => {
  const replies: any[] = [];
  const fetchCalls: string[] = [];
  const made: any[] = [];
  class FakeWS {
    url: string;
    sent: any[] = [];
    readyState = 1;
    listeners: Record<string, Function[]> = {};
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url: string) {
      this.url = url;
      made.push(this);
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
  const doc: any = { title: "Chat | Microsoft Teams", hasFocus: () => false, visibilityState: "visible", querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, dispatchEvent: () => true };
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/" },
    document: doc,
    URL,
    URLSearchParams,
    crypto,
    btoa,
    atob,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: () => {},
    fetch: async (url: any) => {
      fetchCalls.push(String(url));
      return { ok: false, status: 401, headers: { get: () => null }, text: async () => "{}" };
    },
    WebSocket: FakeWS,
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
  const run = async (op: string, args: any = {}, id = replies.length + 1) => {
    await ctx.window.__trame.run({ id, op, args });
    return replies[replies.length - 1];
  };
  return { ctx, run, replies, fetchCalls, made };
};

test("pont entier : une socket Trouter ouverte par Teams est écoutée, `chatevents` rend l'indice, `diagnose` les comptes", async () => {
  const p = teamsPage();
  // Teams ouvre sa socket par le constructeur enveloppé : elle lui revient inchangée.
  const sock = new p.ctx.WebSocket(`wss://${HOST}/v4/c?epid=TEAMS-OWN-EPID`);
  assert.equal(p.made.length, 1);
  sock.emit("message", { data: message() });
  // Sans `own`, le client de Trame ne démarre pas : aucune socket de plus, aucun appel réseau.
  const r = await p.run("chatevents", { wait: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.result.ok, true);
  assert.deepEqual(
    plain(r.result.events).map((e: any) => [e.kind, e.conv, e.mid, e.source]),
    [["new_message", GROUP, "1795000000001", "tap"]],
  );
  assert.ok(!JSON.stringify(r).includes(SECRET_TEXT));
  assert.deepEqual(sock.sent, []);
  assert.equal(p.made.length, 1);
  assert.equal(p.fetchCalls.length, 0);
  const d = await p.run("diagnose");
  const t = plain(d.result.trouter);
  assert.deepEqual([t.tap.sockets_seen, t.tap.sockets_open, t.tap.frames, t.tap.events.new_message], [1, 1, 1, 1]);
  assert.deepEqual([t.own.enabled, t.own.state, t.own.connects], [false, "off", 0]);
  const text = JSON.stringify(d.result.trouter);
  for (const secret of ["TEAMS-OWN-EPID", SECRET_TEXT, GROUP, HOST]) assert.ok(!text.includes(secret), secret);
});

test("pont entier : `chatevents` attend hors file, sans retenir les autres opérations ni compter comme activité", async () => {
  const p = teamsPage();
  const sock = new p.ctx.WebSocket(`wss://${HOST}/v4/c`);
  // Une attente longue est en cours…
  const waiting = p.ctx.window.__trame.run({ id: 901, op: "chatevents", args: { wait: 20 } });
  await settle();
  assert.equal(p.replies.find((x) => x.id === 901), undefined);
  // …les autres opérations répondent quand même tout de suite.
  const ping = await p.run("ping", {}, 902);
  assert.equal(ping.id, 902);
  assert.equal(ping.ok, true);
  assert.equal(p.replies.find((x) => x.id === 901), undefined);
  // Un indice arrive : l'attente se termine aussitôt.
  sock.emit("message", { data: message(DM, "1795000000042") });
  await waiting;
  const got = p.replies.find((x) => x.id === 901);
  assert.equal(got.ok, true);
  assert.deepEqual(plain(got.result.events).map((e: any) => e.conv), [DM]);
  // Une commande que le moteur n'attend plus n'est pas exécutée.
  await p.ctx.window.__trame.run({ id: 903, op: "chatevents", args: { wait: 20 }, deadline_ms: Date.now() - 1 });
  assert.deepEqual([p.replies[p.replies.length - 1].id, p.replies[p.replies.length - 1].ok], [903, false]);
});
