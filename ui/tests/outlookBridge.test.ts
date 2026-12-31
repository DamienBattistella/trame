// Outlook intégré (voie B) : le relevé de la page Outlook web ne garde que la structure des appels,
// sans jamais appeler quoi que ce soit ni lire une valeur d'en-tête, un paramètre ou un contenu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");

const outlookPage = (hostname = "outlook.office.com") => {
  const sent: any[] = [];
  const fetchCalls: string[] = [];
  const timers: Function[] = [];
  class FakeXHR {
    status = 200;
    listeners: Record<string, Function[]> = {};
    open() {}
    setRequestHeader() {}
    send() {
      (this.listeners.loadend || []).forEach((f) => f());
    }
    addEventListener(t: string, f: Function) {
      (this.listeners[t] ||= []).push(f);
    }
    getResponseHeader() {
      return "application/json; charset=utf-8";
    }
  }
  class FakeWS {
    url: string;
    constructor(url: string) {
      this.url = url;
    }
  }
  class FakeWorker {
    script: string;
    constructor(script: string) {
      this.script = script;
    }
  }
  const ctx: any = {
    location: { hostname, origin: `https://${hostname}`, pathname: "/mail/inbox/id/AAQkADAwATM0MDAAMS1iNjc0" },
    URL,
    Request: class {},
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    Worker: FakeWorker,
    setTimeout: (f: Function) => timers.push(f),
    setInterval: () => 0,
    fetch: async (url: string, init: any) => {
      fetchCalls.push(String(url));
      (ctx as any).__lastInit = init;
      return {
        status: 200,
        headers: { get: () => "application/json" },
        text: () => { throw new Error("corps lu"); },
        json: () => { throw new Error("corps lu"); },
      };
    },
    __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => sent.push({ cmd, args }) },
  };
  ctx.window = ctx;
  ctx.top = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(BRIDGE, ctx);
  return { ctx, sent, fetchCalls, FakeWS, FakeWorker, flush: () => timers.forEach((f) => f()) };
};

test("relevé : méthode, hôte, chemin masqué, action OWA, noms d'en-têtes ; jamais une valeur", async () => {
  const p = outlookPage();
  await p.ctx.window.fetch("https://outlook.office.com/owa/service.svc?action=FindItem&app=Mail&token=SECRET-Q", {
    method: "POST",
    headers: { authorization: "Bearer SECRET-T", "x-owa-canary": "SECRET-C", "content-type": "application/json" },
    body: JSON.stringify({ secret: "SECRET-B" }),
  });
  await p.ctx.window.fetch("https://outlook.office.com/owa/damien@ex.fr/service.svc", { method: "POST", headers: { "x-owa-actionname": "GetItem" } });
  const x = new p.ctx.XMLHttpRequest();
  x.open("POST", "https://outlook.office.com/owa/service.svc?action=CreateItem");
  x.setRequestHeader("Authorization", "Bearer SECRET-X");
  x.send("SECRET-XB");
  new p.ctx.WebSocket("wss://outlook.office.com/owa/notificationhub/AAQkADAwATM0MDAAMS1iNjc0LTVjZjQ?token=SECRET-W");
  await new Promise((r) => setImmediate(r));
  p.flush();
  assert.equal(p.sent.length, 1);
  assert.equal(p.sent[0].cmd, "outlook_bridge_reply");
  const s = p.sent[0].args.payload.summary;
  const actions = s.endpoints.map((e: any) => e.action).sort();
  assert.equal(JSON.stringify(actions), JSON.stringify(["CreateItem", "FindItem", "GetItem"]));
  const find = s.endpoints.find((e: any) => e.action === "FindItem");
  assert.equal(find.path, "/owa/service.svc");
  assert.equal(JSON.stringify(find.auth.sort()), JSON.stringify(["authorization", "x-owa-canary"]));
  assert.ok(s.endpoints.some((e: any) => e.path === "/owa/{address}/service.svc"));
  assert.equal(s.page, "outlook.office.com/mail/inbox");
  assert.equal(s.sockets[0].path, "/owa/notificationhub/{id}");
  assert.ok(!/SECRET|damien@ex\.fr|AAQkADAwATM0MDAAMS1iNjc0LTVjZjQ/.test(JSON.stringify(p.sent)), "une valeur a fuité");
  assert.equal(p.fetchCalls.length, 2, "le relevé ne doit faire aucun appel lui-même");
});

test("relevé : un segment hors du moule ($batch, Users('…')) est masqué, pas jeté par le moteur", async () => {
  const p = outlookPage();
  await p.ctx.window.fetch("https://outlook.office.com/v1.0/$batch", { method: "POST" });
  await p.ctx.window.fetch("https://outlook.office.com/api/v2.0/Users('abcdefghijklmnopqrstu')/messages");
  await p.ctx.window.fetch("https://outlook.office.com/api/v2.0/me/messages/short/$value");
  const paths = p.ctx.__trameOutlookSummary().endpoints.map((e: any) => e.path).sort();
  assert.equal(JSON.stringify(paths), JSON.stringify(["/api/v2.0/me/messages/short/{x}", "/api/v2.0/{id}/messages", "/v1.0/{x}"]));
  // Le moule du moteur (backend/outlook_capture.py, PATH) : tout chemin relevé doit y entrer.
  for (const path of paths) assert.match(path, /^\/[A-Za-z0-9_{}./%+=-]{0,300}$/);
});

test("WebSocket : une sous-classe garde son prototype, et la socket est toujours relevée", () => {
  const p = outlookPage();
  class X extends p.ctx.WebSocket {
    own() {
      return 1;
    }
  }
  const x = new X("wss://outlook.office.com/owa/notificationhub?token=SECRET-W");
  assert.equal(x.own(), 1);
  assert.ok(x instanceof X);
  assert.ok(x instanceof p.FakeWS);
  assert.ok(new p.ctx.WebSocket("wss://outlook.office.com/owa/notificationhub") instanceof p.FakeWS);
  const s = p.ctx.__trameOutlookSummary();
  assert.equal(s.sockets.length, 1);
  assert.equal(s.sockets[0].path, "/owa/notificationhub");
  assert.equal(s.sockets[0].count, 2);
  assert.ok(!/SECRET/.test(JSON.stringify(s)), "une valeur a fuité");
});

test("workers : seulement un compte, pour dire que le relevé ne voit pas leurs appels", () => {
  const p = outlookPage();
  assert.equal(p.ctx.__trameOutlookSummary().workers, 0);
  const w = new p.ctx.Worker("https://res.cdn.office.net/owa/worker-SECRET.js");
  assert.ok(w instanceof p.FakeWorker);
  assert.ok(w instanceof p.ctx.Worker);
  class W extends p.ctx.Worker {}
  assert.ok(new W("x.js") instanceof W);
  const s = p.ctx.__trameOutlookSummary();
  assert.equal(s.workers, 2);
  assert.equal(s.service_worker, false);
  p.ctx.navigator = { serviceWorker: { controller: {} } };
  assert.equal(p.ctx.__trameOutlookSummary().service_worker, true);
  assert.ok(!/SECRET|worker-/.test(JSON.stringify(s)), "l'URL d'un worker a fuité");
});

test("page de connexion Microsoft : aucun relevé envoyé", () => {
  const p = outlookPage("login.microsoftonline.com");
  p.flush();
  assert.equal(p.sent.length, 0);
});

test("relevé refusé par l'application : pas de rejet non géré dans la page", async () => {
  const p = outlookPage();
  let handled = false;
  p.ctx.__TAURI_INTERNALS__.invoke = () => ({
    catch: (f: Function) => {
      handled = true;
      f(new Error("not allowed"));
    },
  });
  p.flush();
  assert.ok(handled);
});

test("sonde : lectures GET même origine, session de la page, code de réponse seul, jamais le corps", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  const before = p.fetchCalls.length;
  const results = await p.ctx.window.__trameOutlookProbe();
  // Chaque sonde est un GET vers l'origine de la page, avec la session (cookies).
  const calls = p.fetchCalls.slice(before);
  assert.ok(calls.length >= 1 && calls.every((u: string) => u.startsWith("https://outlook.cloud.microsoft/")), JSON.stringify(calls));
  assert.equal((p.ctx as any).__lastInit.method, "GET");
  assert.equal((p.ctx as any).__lastInit.credentials, "include");
  // Ce qui remonte : étiquette et statut seulement.
  const sent = p.sent.find((m: any) => m.args?.payload?.kind === "probe");
  assert.ok(sent, "le résultat de la sonde doit remonter");
  for (const r of sent.args.payload.results) assert.deepEqual(Object.keys(r).sort(), ["label", "signed", "status"]);
  assert.ok(results.every((r: any) => typeof r.status === "number"));
});

test("sonde signée : resigne avec le jeton qu'Outlook a posé, jamais rendu ; corps jamais lu", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  // Outlook fait d'abord son propre appel, avec son jeton : la page le retient (privé).
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/messages?$top=1", {
    method: "GET",
    headers: { authorization: "Bearer OWA-SECRET-T", "x-anchormailbox": "SMTP:damien@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const before = p.fetchCalls.length;
  const results = await p.ctx.window.__trameOutlookProbe();
  // La sonde a bien repris le jeton d'Outlook.
  assert.equal((p.ctx as any).__lastInit.headers.Authorization, "Bearer OWA-SECRET-T");
  assert.equal((p.ctx as any).__lastInit.headers["X-AnchorMailbox"], "SMTP:damien@ex.fr");
  assert.equal((p.ctx as any).__lastInit.credentials, "include");
  assert.ok(results.every((r: any) => r.signed === true && typeof r.status === "number"));
  // Ce qui remonte au moteur : étiquette, statut, signed — jamais le jeton.
  const sent = p.sent.find((m: any) => m.args?.payload?.kind === "probe");
  for (const r of sent.args.payload.results) assert.deepEqual(Object.keys(r).sort(), ["label", "signed", "status"]);
  assert.ok(!/OWA-SECRET-T|damien@ex\.fr/.test(JSON.stringify(p.sent)), "un jeton a fuité");
  // Sans jeton retenu (autre hôte), la sonde le dit.
  const q = outlookPage("outlook.office.com");
  const r2 = await q.ctx.window.__trameOutlookProbe();
  assert.ok(r2.every((r: any) => r.signed === false));
});

test("forme : rend le NOM des champs d'un mail, jamais leur valeur", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/messages?$top=1", {
    method: "GET",
    headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  // La réponse de forme : une enveloppe {value:[un mail]} avec des valeurs secrètes.
  (p.ctx as any).fetch = async (_url: string, init: any) => {
    (p.ctx as any).__lastInit = init;
    return {
      status: 200, ok: true, headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ value: [{ id: "SECRET-ID", conversationId: "SECRET-C", subject: "SECRET-SUBJECT",
        from: { emailAddress: { name: "SECRET-NAME", address: "secret@ex.fr" } }, isRead: false }] }),
    };
  };
  const shapes = await p.ctx.window.__trameOutlookShape();
  const msg = shapes.find((x: any) => x.label === "messages");
  assert.ok(msg.item_keys.includes("subject") && msg.item_keys.includes("conversationId"));
  assert.ok(msg.from_keys.includes("name") && msg.from_keys.includes("address"));
  assert.equal(msg.signed, true);
  // Aucune valeur de mail ne remonte, ni ici ni vers le moteur.
  assert.ok(!/SECRET-ID|SECRET-C|SECRET-SUBJECT|SECRET-NAME|secret@ex\.fr/.test(JSON.stringify(shapes)), "une valeur a fuité");
  const sent = p.sent.find((m: any) => m.args?.payload?.kind === "shape");
  assert.ok(sent && !/SECRET/.test(JSON.stringify(sent)), "une valeur a fuité vers le moteur");
});

test("voie B : la boîte et le fil lus par l'API REST d'Outlook, PascalCase ramené au format commun", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  // Outlook pose son jeton (retenu par la page).
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:damien@dedalus.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const msg = (over: any) => ({
    Id: "AAMk1", ConversationId: "AAQkCONV0001", Subject: "Devis", IsRead: false, HasAttachments: true, Importance: "High",
    From: { EmailAddress: { Name: "Ana Martin", Address: "ana@dedalus.fr" } },
    ToRecipients: [{ EmailAddress: { Name: "Damien", Address: "damien@dedalus.fr" } }],
    ReceivedDateTime: "2026-12-01T08:00:00Z", InferenceClassification: "Focused",
    SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "2" }], IsDraft: false, ...over,
  });
  p.ctx.fetch = async (url: string, init: any) => {
    (p.ctx as any).__lastInit = init;
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.includes("/mailFolders/inbox/messages")) return json({ value: [msg({}), msg({ Id: "AAMk2", SingleValueExtendedProperties: [] })] });
    if (url.includes("/messages?$filter")) {
      (p.ctx as any).__threadPrefer = (init && init.headers && init.headers.Prefer) || "";
      const txt = init && init.headers && /text/.test(String(init.headers.Prefer || ""));
      return json({ value: [{ ...msg({}), UniqueBody: { Content: txt ? "Bonjour,\r\nle devis." : "<html><body><div>Bonjour,<br>le devis.</div></body></html>" } }] });
    }
    if (url.endsWith("/api/beta/me?$select=DisplayName,EmailAddress")) return json({ DisplayName: "Damien B", EmailAddress: "damien@dedalus.fr" });
    return json({ value: [] });
  };
  const list = await p.ctx.window.__trameOutlookOps.maillist({ top: 10 });
  assert.equal(list.ok, true);
  assert.equal(list.messages[0].conversation_id, "AAQkCONV0001");
  assert.equal(JSON.stringify(list.messages[0].from), JSON.stringify({ name: "Ana Martin", address: "ana@dedalus.fr" }));
  assert.equal(list.messages[0].sensitivity, "private");
  assert.equal(list.messages[1].sensitivity, "normal"); // propriété absente = Normal (défaut MAPI)
  assert.equal(list.messages[0].importance, "high");
  assert.equal(list.messages[0].attachments, true);
  assert.equal(list.messages[0].focused, true);
  assert.equal(list.me.address, "damien@dedalus.fr");
  assert.equal(list.can_send, false);
  const th = await p.ctx.window.__trameOutlookOps.mailthread({ conversationId: "AAQkCONV0001" });
  assert.equal(th.messages[0].body, "Bonjour,\nle devis."); // corps en texte, pas en HTML
  assert.match(String((p.ctx as any).__threadPrefer || ""), /outlook\.body-content-type="text"/);
  assert.equal(th.truncated, false);
  // Jeton jamais rendu ; chaque lecture signée avec le jeton d'Outlook.
  assert.equal((p.ctx as any).__lastInit.headers.Authorization, "Bearer OWA-T");
  assert.ok(!/OWA-T/.test(JSON.stringify(list) + JSON.stringify(th)));
});

test("voie B : l'auto-test ne rend que la structure, aucune valeur de mail", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:damien@dedalus.fr" },
  });
  await new Promise((r) => setImmediate(r));
  p.ctx.fetch = async (url: string) => {
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    const m = { Id: "SECRET-ID", ConversationId: "SECRET-CONV", Subject: "SECRET-SUBJECT", IsRead: false,
      From: { EmailAddress: { Name: "SECRET-NAME", Address: "secret@x.fr" } }, ReceivedDateTime: "2026-12-01T08:00:00Z",
      SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "3" }] };
    if (url.includes("/mailFolders/inbox/messages")) return json({ value: [m] });
    if (url.includes("/messages?$filter")) return json({ value: [{ ...m, UniqueBody: { Content: "SECRET-BODY" } }] });
    return json({ DisplayName: "SECRET-NAME", EmailAddress: "secret@x.fr" });
  };
  const out = await p.ctx.window.__trameOutlookSelftest();
  assert.equal(out.me, true);
  assert.equal(out.list.ok, true);
  assert.equal(out.list.count, 1);
  assert.equal(out.list.first_fields.subject, true);
  assert.equal(out.list.first_fields.sensitivity, true); // reconnue (un booleen, jamais l etiquette)
  assert.equal(out.thread.any_body, true);
  assert.ok(!/SECRET-ID|SECRET-CONV|SECRET-SUBJECT|SECRET-NAME|SECRET-BODY|secret@x\.fr/.test(JSON.stringify(p.sent)), "une valeur a fuité");
});

test("voie B : la sensibilité vient de la propriété étendue (absente=normal, illisible=secret)", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const base = { Id: "I", ConversationId: "AAQkCONV0001", ReceivedDateTime: "2026-12-01T08:00:00Z", From: { EmailAddress: {} } };
  const rows = [
    { ...base, Id: "a", SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "0" }] },
    { ...base, Id: "b", SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "3" }] },
    { ...base, Id: "c" }, // propriété absente
    { ...base, Id: "d", SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "x" }] },
  ];
  p.ctx.fetch = async (url: string) => {
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.includes("/mailFolders/inbox/messages")) { (globalThis as any).__listUrl = decodeURIComponent(url); return json({ value: rows }); }
    return json({ DisplayName: "D", EmailAddress: "d@ex.fr" });
  };
  const list = await p.ctx.window.__trameOutlookOps.maillist({ top: 10 });
  assert.equal(JSON.stringify(list.messages.map((m: any) => m.sensitivity)), JSON.stringify(["normal", "confidential", "normal", "unknown"]));
  // Le $select ne demande pas Sensitivity (400), mais le $expand de la propriété étendue est là.
  const call = (globalThis as any).__listUrl as string;
  assert.ok(!call.includes("Sensitivity"), call);
  assert.ok(call.includes("SingleValueExtendedProperties($filter=PropertyId eq 'Integer 0x36')"), call);
});

test("voie B : le repartiteur d'op execute une lecture et rend son resultat, sans jeton", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  p.ctx.fetch = async (url: string) => {
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.includes("/mailFolders/inbox/messages")) return json({ value: [{ Id: "I", ConversationId: "AAQkCONV0001", ReceivedDateTime: "2026-12-01T08:00:00Z", From: { EmailAddress: { Name: "Ana", Address: "ana@x.fr" } } }] });
    return json({ DisplayName: "D", EmailAddress: "d@x.fr" });
  };
  await p.ctx.window.__trameOutlookRun({ id: 7, op: "maillist", args: { top: 5 } });
  const op = p.sent.find((m: any) => m.args?.payload?.kind === "op");
  assert.ok(op && op.args.payload.id === 7 && op.args.payload.ok === true);
  assert.equal(op.args.payload.result.messages[0].conversation_id, "AAQkCONV0001");
  await p.ctx.window.__trameOutlookRun({ id: 8, op: "mailsend", args: {} });
  const bad = p.sent.reverse().find((m: any) => m.args?.payload?.kind === "op" && m.args.payload.id === 8);
  assert.equal(bad.args.payload.ok, false);
  assert.match(bad.args.payload.error, /op inconnue/);
  assert.ok(!/OWA-T/.test(JSON.stringify(p.sent)));
});

test("voie B : archiver et marquer lu, cible vérifiée puis résultat prouvé", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: { url: string; method: string; body: any; auth: string }[] = [];
  let isRead = false;
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    calls.push({ url: decodeURIComponent(url), method, body: init && init.body ? JSON.parse(init.body) : null, auth: init?.headers?.Authorization });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.endsWith("/mailFolders/archive?$select=Id")) return json({ Id: "FOLDER-ARCHIVE" });
    if (url.includes("/move")) return json({ Id: "AAMkMOVED1" }, 201);
    if (method === "PATCH") { isRead = JSON.parse(init.body).IsRead; return json({}); }
    if (url.includes("$select=IsRead") && !url.includes("ConversationId")) return json({ IsRead: isRead });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", IsRead: isRead });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const arch = await ops.mailgesture({ action: "archive", id: "AAMk00001", conversationId: "AAQkCONV0001" });
  assert.equal(arch.ok, true);
  const move = calls.find((c) => c.method === "POST")!;
  assert.match(move.url, /\/api\/beta\/me\/messages\/AAMk00001\/move$/);
  assert.equal(move.body.DestinationId, "FOLDER-ARCHIVE");
  assert.equal(move.auth, "Bearer OWA-T");
  const rd = await ops.mailgesture({ action: "read", id: "AAMk00001", conversationId: "AAQkCONV0001", read: true });
  assert.equal(rd.ok, true);
  assert.equal(rd.read, true);
  // Autre conversation : rien n'est déplacé.
  calls.length = 0;
  const wrong = await ops.mailgesture({ action: "archive", id: "AAMk00001", conversationId: "AAQkOTHER001" });
  assert.equal(wrong.ok, false);
  assert.ok(!calls.some((c) => c.method !== "GET"));
  assert.ok(!/OWA-T/.test(JSON.stringify([arch, rd, wrong])));
});

test("voie B : images insérées (cid:) lues en lecture riche, bornées, jamais listées comme fichiers", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: string[] = [];
  const PNG = "iVBORw0KGgo=";
  p.ctx.fetch = async (url: string, init: any) => {
    const u = decodeURIComponent(url);
    calls.push(u);
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.includes("/messages?$filter")) {
      const html = /html/.test(String(init?.headers?.Prefer || ""));
      // Un mail qui n'a que des images insérées : Outlook dit HasAttachments=false.
      return json({ value: [{ Id: "AAMk00001", ConversationId: "AAQkCONV0001", HasAttachments: false, ReceivedDateTime: "2026-12-01T08:00:00Z",
        From: { EmailAddress: { Name: "Ana", Address: "ana@x.fr" } },
        [new URL(url).searchParams.get("$select")?.split(",").includes("Body") ? "Body" : "UniqueBody"]: { ContentType: html ? "HTML" : "Text", Content: html
          ? '<p>Bonjour</p><div id="divRplyFwdMsg">Message précédent</div><img src="cid:image001.png@01DB" alt="logo"><img src=cid:Image002.JPG@01DB><img src="cid:big.png@01DB"><img src="cid:doc.svg@01DB">'
          : "Bonjour" } }] });
    }
    if (u.endsWith("/attachments?$select=Id,Name,ContentType,Size,IsInline,Microsoft.OutlookServices.FileAttachment/ContentId&$top=50"))
      return json({ value: [
        { Id: "AAMkATT00001", Name: "image001.png", ContentType: "image/png", Size: 8, IsInline: true, ContentId: "<image001.png@01DB>" },
        { Id: "AAMkATT00002", Name: "image002.jpg", ContentType: "image/jpeg", Size: 8, IsInline: false, ContentId: "image002.jpg@01DB" },
        { Id: "AAMkATT00003", Name: "big.png", ContentType: "image/png", Size: 9_000_000, IsInline: true, ContentId: "big.png@01DB" },
        { Id: "AAMkATT00004", Name: "doc.svg", ContentType: "image/svg+xml", Size: 8, IsInline: true, ContentId: "doc.svg@01DB" },
      ] });
    if (/\/attachments\/AAMkATT0000[12]$/.test(u)) return json({ ContentBytes: PNG });
    return json({ DisplayName: "D", EmailAddress: "d@x.fr" });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  // Lecture en texte : aucune pièce jointe lue.
  await ops.mailthread({ conversationId: "AAQkCONV0001" });
  assert.ok(!calls.some((c) => /\/attachments/.test(c)));
  calls.length = 0;
  const th = await ops.mailthread({ conversationId: "AAQkCONV0001", rich: true });
  const m = th.messages[0];
  assert.match(m.body_html, /Message précédent/);
  assert.equal(JSON.stringify(m.images), JSON.stringify({
    "image001.png@01db": `data:image/png;base64,${PNG}`,
    "image002.jpg@01db": `data:image/jpeg;base64,${PNG}`,
  }));
  assert.equal(m.files, undefined); // HasAttachments=false : pas de liste de fichiers
  // Trop lourde ou d'un format non affiché : jamais téléchargée.
  assert.ok(!calls.some((c) => /\/attachments\/AAMkATT0000[34]$/.test(c)));
});

test("voie B : liste des pièces jointes refusée avec ContentId, relue sans lui, le logo (cid:) s'affiche quand même", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: string[] = [];
  const PNG = "iVBORw0KGgo=";
  p.ctx.fetch = async (url: string, init: any) => {
    const u = decodeURIComponent(url);
    calls.push(u);
    const json = (o: any, status = 200) => ({ status, ok: status === 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.includes("/messages?$filter")) {
      const html = /html/.test(String(init?.headers?.Prefer || ""));
      // Le récapitulatif du Portail des utilisateurs : MJML, logo joint en ligne `cid:portail-mark`.
      return json({ value: [{ Id: "AAMk00001", ConversationId: "AAQkCONV0001", HasAttachments: false, ReceivedDateTime: "2026-12-03T17:00:00Z",
        From: { EmailAddress: { Name: "Customer Portal Service Account", Address: "svc@x.fr" } },
        [new URL(url).searchParams.get("$select")?.split(",").includes("Body") ? "Body" : "UniqueBody"]: { ContentType: html ? "HTML" : "Text", Content: html
          ? '<img alt="Portail des utilisateurs" src="cid:portail-mark" width="64"><p>Récapitulatif</p>' : "Récapitulatif" } }] });
    }
    if (/\/attachments\?\$select=.*ContentId/.test(u)) return json({ error: { code: "RequestBroker--ParseUri" } }, 400);
    if (u.endsWith("/attachments?$select=Id,Name,ContentType,Size,IsInline&$top=50"))
      return json({ value: [
        { Id: "AAMkATT00001", Name: "portail-mark.png", ContentType: "image/png", Size: 6522, IsInline: true },
        { Id: "AAMkATT00002", Name: "photo.png", ContentType: "image/png", Size: 900, IsInline: false },
      ] });
    if (u.endsWith("/attachments/AAMkATT00001")) return json({ ContentId: "portail-mark", ContentBytes: PNG });
    return json({ DisplayName: "D", EmailAddress: "d@x.fr" });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const th = await ops.mailthread({ conversationId: "AAQkCONV0001", rich: true });
  assert.equal(JSON.stringify(th.messages[0].images), JSON.stringify({ "portail-mark": `data:image/png;base64,${PNG}` }));
  // Jamais de ContentId nu (refusé par OData), et une pièce jointe non insérée n'est pas téléchargée.
  assert.ok(!calls.some((c) => /\$select=[^&]*(?<!\/)ContentId/.test(c)));
  assert.ok(!calls.some((c) => c.endsWith("/attachments/AAMkATT00002")));
  // Le refus est retenu : la lecture suivante ne redemande pas ContentId.
  calls.length = 0;
  await ops.mailthread({ conversationId: "AAQkCONV0001", rich: true });
  assert.ok(!calls.some((c) => /ContentId/.test(c)));
});

test("voie B : pièces jointes reçues, listées dans le fil puis ouvertes à la demande (mail vérifié, 10 Mo)", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: string[] = [];
  let big = false;
  p.ctx.fetch = async (url: string) => {
    const u = decodeURIComponent(url);
    calls.push(u);
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.includes("/messages?$filter"))
      return json({ value: [{ Id: "AAMk00001", ConversationId: "AAQkCONV0001", HasAttachments: true, ReceivedDateTime: "2026-12-01T08:00:00Z",
        From: { EmailAddress: { Name: "Ana", Address: "ana@x.fr" } }, UniqueBody: { Content: "Ci-joint" } }] });
    if (u.endsWith("/attachments?$select=Id,Name,ContentType,Size,IsInline,Microsoft.OutlookServices.FileAttachment/ContentId&$top=50"))
      return json({ value: [
        { "@odata.type": "#Microsoft.OutlookServices.FileAttachment", Id: "AAMkATT00001", Name: "Devis.pdf", ContentType: "application/pdf", Size: 14, IsInline: false },
        { "@odata.type": "#Microsoft.OutlookServices.FileAttachment", Id: "AAMkATT00002", Name: "logo.png", ContentType: "image/png", Size: 9, IsInline: true },
        { "@odata.type": "#Microsoft.OutlookServices.ItemAttachment", Id: "AAMkATT00003", Name: "Re: devis", Size: 900 },
      ] });
    if (u.endsWith("/messages/AAMk00001?$select=Id,ConversationId")) return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001" });
    if (u.endsWith("/attachments/AAMkATT00001?$select=Id,Name,ContentType,Size,IsInline"))
      return json({ "@odata.type": "#Microsoft.OutlookServices.FileAttachment", Name: "Devis.pdf", ContentType: "application/pdf", Size: big ? 40_000_000 : 14 });
    if (u.endsWith("/attachments/AAMkATT00003?$select=Id,Name,ContentType,Size,IsInline"))
      return json({ "@odata.type": "#Microsoft.OutlookServices.ItemAttachment", Name: "Re: devis", Size: 900 });
    if (u.endsWith("/attachments/AAMkATT00001")) return json({ ContentBytes: "JVBERi0xLjQgZGV2aXM=" });
    return json({ DisplayName: "D", EmailAddress: "d@x.fr" });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const th = await ops.mailthread({ conversationId: "AAQkCONV0001" });
  assert.equal(JSON.stringify(th.messages[0].files), JSON.stringify([
    { id: "AAMkATT00001", name: "Devis.pdf", type: "application/pdf", size: 14, kind: "file" },
    { id: "AAMkATT00003", name: "Re: devis", type: "", size: 900, kind: "item" },
  ])); // l'image insérée dans le texte n'est pas listée ; aucun contenu lu à la lecture du fil
  assert.ok(!calls.some((c) => /\/attachments\/AAMkATT/.test(c)));
  const got = await ops.mailattachment({ id: "AAMk00001", conversationId: "AAQkCONV0001", attachmentId: "AAMkATT00001" });
  assert.equal(got.ok, true);
  assert.equal(got.name, "Devis.pdf");
  assert.equal(got.size, 14);
  assert.equal(got.data, "JVBERi0xLjQgZGV2aXM=");
  // Un mail joint s'ouvre dans Outlook ; un fichier trop lourd n'est jamais téléchargé.
  const item = await ops.mailattachment({ id: "AAMk00001", conversationId: "AAQkCONV0001", attachmentId: "AAMkATT00003" });
  assert.equal(item.ok, false);
  assert.match(item.error, /mail joint/);
  big = true;
  calls.length = 0;
  const heavy = await ops.mailattachment({ id: "AAMk00001", conversationId: "AAQkCONV0001", attachmentId: "AAMkATT00001" });
  assert.equal(heavy.ok, false);
  assert.ok(!calls.some((c) => c.endsWith("/attachments/AAMkATT00001")));
  // Autre conversation : rien n'est lu.
  calls.length = 0;
  const wrong = await ops.mailattachment({ id: "AAMk00001", conversationId: "AAQkOTHER001", attachmentId: "AAMkATT00001" });
  assert.equal(wrong.ok, false);
  assert.ok(!calls.some((c) => /\/attachments/.test(c)));
});

test("voie B : les fichiers pour la discussion incluent les images insérées des seuls mails ouverts", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const id = "AAMk00001", conversationId = "AAQkCONV0001", attachmentId = "AAMkATT00001";
  const requests: string[] = [];
  let sensitivity = "0";
  p.ctx.fetch = async (url: string) => {
    requests.push(decodeURIComponent(url));
    const data = url.includes("/attachments?")
      ? { value: [{ "@odata.type": "#Microsoft.OutlookServices.FileAttachment", Id: attachmentId, Name: "capture.png", IsInline: true }] }
      : { Id: id, ConversationId: conversationId, IsDraft: false, SingleValueExtendedProperties: [
        { PropertyId: "Integer 0x0036", Value: sensitivity },
      ] };
    return { status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(data) };
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const opened = await ops.mailanalysisfiles({ messages: [{ id, conversationId }] });
  assert.equal(opened.files[id][0].name, "capture.png");
  sensitivity = "2";
  requests.length = 0;
  const refused = await ops.mailattachment({ id, conversationId, attachmentId, analysis: true });
  assert.equal(refused.reason, "forbidden");
  assert.ok(requests.every((url) => !url.includes("/attachments")));
});

test("voie B : supprimer déplace dans Éléments supprimés (jamais de DELETE), cible vérifiée", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: { url: string; method: string; body: any }[] = [];
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    calls.push({ url: decodeURIComponent(url), method, body: init && init.body ? JSON.parse(init.body) : null });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.endsWith("/mailFolders/deleteditems?$select=Id")) return json({ Id: "FOLDER-TRASH" });
    if (url.includes("/move")) return json({ Id: "AAMkMOVED1" }, 201);
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001" });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const del = await ops.mailgesture({ action: "delete", id: "AAMk00001", conversationId: "AAQkCONV0001" });
  assert.equal(del.ok, true);
  const move = calls.find((c) => c.method === "POST")!;
  assert.match(move.url, /\/api\/beta\/me\/messages\/AAMk00001\/move$/);
  assert.equal(move.body.DestinationId, "FOLDER-TRASH");
  assert.ok(!calls.some((c) => c.method === "DELETE"));
  calls.length = 0;
  const wrong = await ops.mailgesture({ action: "delete", id: "AAMk00001", conversationId: "AAQkOTHER001" });
  assert.equal(wrong.ok, false);
  assert.ok(!calls.some((c) => c.method !== "GET"));
});

const signedPage = async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  return p;
};

test("voie B : supprimer (Éléments supprimés) et indicateur de suivi, cible vérifiée puis résultat relu", async () => {
  const p = await signedPage();
  const calls: { url: string; method: string; body: any }[] = [];
  let flag = "NotFlagged";
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    calls.push({ url: decodeURIComponent(url), method, body: init && init.body ? JSON.parse(init.body) : null });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.endsWith("/mailFolders/deleteditems?$select=Id")) return json({ Id: "FOLDER-DELETED" });
    if (url.includes("/move")) return json({ Id: "AAMkMOVED1" }, 201);
    if (method === "PATCH") { flag = JSON.parse(init.body).Flag.FlagStatus; return json({}); }
    if (url.endsWith("$select=Flag")) return json({ Flag: { FlagStatus: flag } });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", IsRead: true });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const del = await ops.mailgesture({ action: "delete", id: "AAMk00001", conversationId: "AAQkCONV0001" });
  assert.equal(del.ok, true);
  const move = calls.find((c) => c.method === "POST")!;
  assert.match(move.url, /\/messages\/AAMk00001\/move$/);
  assert.equal(move.body.DestinationId, "FOLDER-DELETED"); // jamais une suppression définitive
  assert.ok(!calls.some((c) => c.method === "DELETE"));
  const on = await ops.mailgesture({ action: "flag", id: "AAMk00001", conversationId: "AAQkCONV0001", flagged: true });
  assert.equal(on.ok, true);
  assert.equal(on.flagged, true);
  assert.equal(calls.find((c) => c.method === "PATCH")!.body.Flag.FlagStatus, "Flagged");
  const off = await ops.mailgesture({ action: "flag", id: "AAMk00001", conversationId: "AAQkCONV0001", flagged: false });
  assert.equal(off.flagged, false);
  // Outlook ne montre pas le changement : « incertain », pas « fait ».
  p.ctx.fetch = async (url: string, init: any) => {
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (init && init.method === "PATCH") return json({});
    if (url.endsWith("$select=Flag")) return json({ Flag: { FlagStatus: "NotFlagged" } });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001" });
  };
  const doubt = await ops.mailgesture({ action: "flag", id: "AAMk00001", conversationId: "AAQkCONV0001", flagged: true });
  assert.equal(doubt.ok, false);
  assert.equal(doubt.reason, "uncertain");
});

test("voie B : le brouillon Dedalus conserve le HTML mis en forme et la citation Outlook", async () => {
  const p = await signedPage();
  const writes: string[] = [];
  let patched = "";
  p.ctx.fetch = async (url: string, init: any) => {
    const method = init?.method || "GET";
    if (method !== "GET") writes.push(method);
    const json = (body: any) => ({
      status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(body),
    });
    if (url.endsWith("/createreplyall"))
      return json({ Id: "AAMkDRAFT01", Body: { Content: "<html><body><p>Signature</p><blockquote>Origine</blockquote></body></html>" } });
    if (method === "PATCH") {
      patched = JSON.parse(init.body).Body.Content;
      return json({});
    }
    if (url.includes("/messages/AAMkDRAFT01?"))
      return json({ Id: "AAMkDRAFT01", IsDraft: true, BodyPreview: "• Point confirmé Signature Origine" });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001" });
  };
  const rich = '<ul><li style="color:#1d4f91;">Point confirmé</li></ul>';
  const result = await p.ctx.window.__trameOutlookOps.mailgesture({
    action: "draft", id: "AAMk00001", conversationId: "AAQkCONV0001",
    all: true, text: "Point confirmé", renderedHtml: rich,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(patched, `<html><body>${rich}<p>Signature</p><blockquote>Origine</blockquote></body></html>`);
  assert.deepEqual(writes, ["POST", "PATCH"]);
});

test("voie B : transférer, brouillon adressé aux seules adresses saisies ; un écart n'envoie rien", async () => {
  const p = await signedPage();
  const calls: { url: string; method: string; body: any }[] = [];
  let onDraft: string[] = [];
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method, body });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.endsWith("/createforward")) return json({ Id: "AAMkDRAFT01", Body: { Content: "<html><body><p>---- Message transféré ----</p></body></html>" } }, 201);
    if (method === "PATCH") { onDraft = (body.ToRecipients || []).map((r: any) => r.EmailAddress.Address); return json({}); }
    if (u.includes("/messages/AAMkDRAFT01?$select=Id,IsDraft"))
      return json({ Id: "AAMkDRAFT01", IsDraft: true, BodyPreview: "Pour info, voir plus bas",
        WebLink: "https://outlook.cloud.microsoft/mail/deeplink/AAMkDRAFT01", ToRecipients: onDraft.map((a) => ({ EmailAddress: { Name: "", Address: a } })), CcRecipients: [] });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", IsRead: true });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const draft = await ops.mailgesture({ action: "draft", id: "AAMk00001", conversationId: "AAQkCONV0001", text: "Pour info, voir plus bas",
    forward: true, to: ["Bob@Ex.fr", "eve@ex.fr"], signature: "Camille" });
  assert.equal(draft.ok, true, draft.error);
  assert.ok(calls.some((c) => c.method === "POST" && /\/messages\/AAMk00001\/createforward$/.test(c.url)));
  assert.ok(!calls.some((c) => /createreply/.test(c.url)));
  const patch = calls.find((c) => c.method === "PATCH")!;
  assert.deepEqual(patch.body.ToRecipients.map((r: any) => r.EmailAddress.Address), ["bob@ex.fr", "eve@ex.fr"]);
  assert.equal(patch.body.Body.Content,
    "<html><body><div><p>Pour info, voir plus bas</p></div><div id=\"Signature\"><p>Camille</p></div><p>---- Message transféré ----</p></body></html>");
  // Adresse illisible : rien n'est créé.
  calls.length = 0;
  const bad = await ops.mailgesture({ action: "draft", id: "AAMk00001", conversationId: "AAQkCONV0001", text: "x", forward: true, to: ["pas une adresse"] });
  assert.equal(bad.ok, false);
  assert.equal(calls.length, 0);
  // Outlook garde un autre destinataire sur le brouillon : l'envoi ne part pas.
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    calls.push({ url: u, method, body: null });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.endsWith("/createforward")) return json({ Id: "AAMkDRAFT02", Body: { Content: "" } }, 201);
    if (method === "PATCH") return json({});
    if (u.includes("/messages/AAMkDRAFT02?$select=Id,IsDraft"))
      return json({ Id: "AAMkDRAFT02", IsDraft: true, BodyPreview: "Pour info", ToRecipients: [{ EmailAddress: { Address: "bob@ex.fr" } }, { EmailAddress: { Address: "x@ex.fr" } }], CcRecipients: [] });
    return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001" });
  };
  // Le jeton n'a pas Mail.Send : on contrôle d'abord le refus net, puis l'écart sur un brouillon.
  const noSend = await ops.mailgesture({ action: "send", id: "AAMk00001", conversationId: "AAQkCONV0001", text: "Pour info", forward: true, to: ["bob@ex.fr"], expect: ["bob@ex.fr"] });
  assert.equal(noSend.ok, false);
  assert.equal(noSend.reason, "forbidden");
  const drift = await ops.mailgesture({ action: "draft", id: "AAMk00001", conversationId: "AAQkCONV0001", text: "Pour info", forward: true, to: ["bob@ex.fr"] });
  assert.equal(drift.ok, false);
  assert.equal(drift.draft_left, true);
  assert.ok(!calls.some((c) => /\/send$/.test(c.url)));
});

test("voie B : photos des personnes, JPEG/PNG en data URL, absence retenue, rien d'autre rendu", async () => {
  const p = await signedPage();
  const asked: { url: string; auth?: string }[] = [];
  const img = (type: string, bytes: number[], status = 200) => ({
    status, ok: status === 200, headers: { get: (h: string) => (/content-type/i.test(h) ? type : "") },
    arrayBuffer: async () => new Uint8Array(bytes).buffer, text: async () => "",
  });
  p.ctx.btoa = (s: string) => Buffer.from(s, "binary").toString("base64");
  p.ctx.fetch = async (url: string, init: any) => {
    const u = decodeURIComponent(url);
    asked.push({ url: u, auth: init?.headers?.Authorization });
    if (u.endsWith("/api/beta/me?$select=DisplayName,EmailAddress"))
      return { status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ DisplayName: "D", EmailAddress: "d@ex.fr" }) };
    if (u.includes("/me/photos('64x64')/$value")) return img("image/png", [137, 80, 78, 71]);
    if (u.includes("Users('ana@ex.fr')")) return img("image/jpeg", [255, 216, 255]);
    if (u.includes("Users('bob@ex.fr')")) return img("", [], 404);
    if (u.includes("Users('eve@ex.fr')")) return img("text/html", [60, 104]);
    if (u.includes("Users('zoe@ex.fr')")) return img("", [], 403);
    if (u.includes("userphoto?email=zoe@ex.fr")) return img("image/jpeg", [255, 216]);
    return img("", [], 500);
  };
  const res = await p.ctx.window.__trameOutlookOps.mailphotos({ addresses: ["Ana@ex.fr", "bob@ex.fr", "eve@ex.fr", "zoe@ex.fr", "d@ex.fr", "kim@ex.fr", "nope"] });
  assert.equal(res.ok, true);
  assert.deepEqual({ ...res.photos }, {
    "ana@ex.fr": "data:image/jpeg;base64,/9j/",
    "bob@ex.fr": null,
    "eve@ex.fr": null,
    "zoe@ex.fr": "data:image/jpeg;base64,/9g=",
    "d@ex.fr": "data:image/png;base64,iVBORw==",
  }); // kim : lecture ratée, pas rendue (à redemander) ; « nope » n'est pas une adresse
  assert.ok(!asked.some((a) => /nope/.test(a.url)));
  assert.equal(asked.find((a) => a.url.includes("Users('ana@ex.fr')"))!.auth, "Bearer OWA-T");
  assert.equal(asked.find((a) => a.url.includes("userphoto"))!.auth, undefined); // service photo : session de la page seule
  assert.ok(!/OWA-T/.test(JSON.stringify(res)));
});


test("voie B : recherche dans toute la boîte ; texte lu pour les seuls mails ouverts, brouillons écartés", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:damien@dedalus.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const urls: string[] = [];
  const prefers: string[] = [];
  const msg = (over: any) => ({
    Id: "AAMk0001", ConversationId: "AAQkCONV0001", Subject: "Devis allée", IsDraft: false,
    From: { EmailAddress: { Name: "Damien", Address: "damien@dedalus.fr" } },
    ToRecipients: [{ EmailAddress: { Name: "Ana", Address: "ana@client.fr" } }],
    ReceivedDateTime: "2026-11-28T09:30:00Z", ...over,
  });
  p.ctx.fetch = async (url: string, init: any) => {
    urls.push(url);
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.includes("/messages?$search")) return json({ value: [
      msg({}),
      msg({ Id: "AAMk0002", SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "3" }] }),
      msg({ Id: "AAMk0003", IsDraft: true }),
    ] });
    if (url.includes("/messages/AAMk0001?")) {
      prefers.push(String(init.headers.Prefer || ""));
      return json({ UniqueBody: { ContentType: "Text", Content: "Le devis est parti.\r\n" } });
    }
    if (url.includes("/messages/AAMk0002")) throw new Error("corps d'un mail confidentiel demandé");
    if (url.includes("$select=DisplayName,EmailAddress")) return json({ DisplayName: "Damien", EmailAddress: "damien@dedalus.fr" });
    return json({ value: [] });
  };
  const r = await p.ctx.window.__trameOutlookOps.mailsearch({ query: 'devis "allée" \\ ana', top: 99, bodies: 4 });
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(r.messages.map((m: any) => m.id)), JSON.stringify(["AAMk0001", "AAMk0002"]));
  assert.equal(r.messages[0].body, "Le devis est parti.");
  assert.equal(r.messages[1].sensitivity, "confidential");
  assert.equal(r.messages[1].body, undefined);
  const search = decodeURIComponent(urls.find((u) => u.includes("$search")) || "");
  assert.match(search, /\/api\/beta\/me\/messages\?\$search="devis allée ana"&/);
  assert.match(search, /\$top=15\b/);
  assert.match(prefers[0], /outlook\.body-content-type="text"/);
  assert.ok(!/OWA-T/.test(JSON.stringify(r)));
});

test("voie B : recherche refusée avec la sensibilité (400), relue sans elle : tout devient secret, aucun texte lu", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:damien@dedalus.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const urls: string[] = [];
  p.ctx.fetch = async (url: string) => {
    urls.push(url);
    const res = (status: number, o: any) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (url.includes("$search") && url.includes("SingleValueExtendedProperties")) return res(400, {});
    if (url.includes("$search")) return res(200, { value: [{ Id: "AAMk0001", ConversationId: "AAQkCONV0001", Subject: "Devis" }] });
    if (url.includes("/messages/AAMk0001")) throw new Error("texte lu sans sensibilité connue");
    return res(200, {});
  };
  const r = await p.ctx.window.__trameOutlookOps.mailsearch({ query: "devis" });
  assert.equal(r.ok, true);
  assert.equal(r.messages[0].sensitivity, "unknown");
  assert.equal(r.messages[0].body, undefined);
  assert.equal(urls.filter((u) => u.includes("$search")).length, 2);
  const empty = await p.ctx.window.__trameOutlookOps.mailsearch({ query: '  "" ' });
  assert.equal(empty.ok, false);
});

test("voie B : mail entier en .eml, lu à la demande (mail vérifié, octets intacts, 25 Mo)", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:d@ex.fr" },
  });
  await new Promise((r) => setImmediate(r));
  const calls: { url: string; init: any }[] = [];
  // Un octet hors ASCII (0xE9, « é » en Latin-1) : il doit ressortir tel quel, sans décodage UTF-8.
  const mime = new Uint8Array([...Buffer.from("Subject: Caf"), 0xe9, ...Buffer.from("\r\n\r\nbonjour")]);
  let size: number | null = null;
  p.ctx.fetch = async (url: string, init: any) => {
    const u = decodeURIComponent(url);
    calls.push({ url: u, init });
    const json = (o: any) => ({ status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify(o) });
    if (u.endsWith("/messages/AAMk00001?$select=Id,ConversationId,Subject")) return json({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", Subject: "Récap" });
    if (u.endsWith("/messages/AAMk00001/$value"))
      return { status: 200, ok: true, headers: { get: (h: string) => (h === "content-length" && size !== null ? String(size) : null) },
        arrayBuffer: async () => mime.buffer.slice(0) };
    return json({});
  };
  p.ctx.btoa = (s: string) => Buffer.from(s, "latin1").toString("base64");
  const ops = p.ctx.window.__trameOutlookOps;
  const got = await ops.mailmime({ id: "AAMk00001", conversationId: "AAQkCONV0001" });
  assert.equal(got.ok, true);
  assert.equal(got.subject, "Récap");
  assert.equal(got.size, mime.length);
  assert.deepEqual([...Buffer.from(got.data, "base64")], [...mime]);
  const read = calls.find((c) => c.url.endsWith("/$value"))!;
  assert.equal(read.init.headers.Authorization, "Bearer OWA-T");
  // Trop lourd (taille annoncée) : refusé sans lire le contenu.
  size = 40_000_000;
  const heavy = await ops.mailmime({ id: "AAMk00001", conversationId: "AAQkCONV0001" });
  assert.equal(heavy.ok, false);
  assert.match(heavy.error, /trop lourd/);
  // Autre conversation : le contenu n'est jamais lu.
  calls.length = 0;
  const wrong = await ops.mailmime({ id: "AAMk00001", conversationId: "AAQkOTHER001" });
  assert.equal(wrong.ok, false);
  assert.ok(!calls.some((c) => c.url.endsWith("/$value")));
  const bad = await ops.mailmime({ id: "x' or 1", conversationId: "AAQkCONV0001" });
  assert.equal(bad.ok, false);
});

test("mailcount Outlook compte les identifiants de toutes les pages dans la période", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  const inbox = "/api/beta/me/mailFolders/inbox/messages";
  await p.ctx.window.fetch("https://outlook.cloud.microsoft" + inbox, {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:test@example.com" },
  });
  const requested: URL[] = [];
  p.ctx.fetch = async (url: string) => {
    requested.push(new URL(url));
    const payload = requested.length === 1
      ? { value: [{ Id: "one" }, { Id: "two" }], "@odata.nextLink": inbox + "?$skip=2" }
      : { value: [{ Id: "two" }, { Id: "three" }] };
    return { status: 200, ok: true, headers: { get: () => "application/json" },
      text: async () => JSON.stringify(payload) };
  };
  const result = await p.ctx.window.__trameOutlookOps.mailcount({
    start: "2026-12-07T23:00:00Z", end: "2026-12-08T23:00:00Z",
  });
  assert.equal(result.count, 3);
  assert.equal(result.complete, true);
  assert.equal(requested.length, 2);
  assert.equal(requested[0].searchParams.get("$select"), "Id");
  assert.equal(requested[0].searchParams.get("$filter"),
    "ReceivedDateTime ge 2026-12-07T23:00:00Z and ReceivedDateTime lt 2026-12-08T23:00:00Z");
  assert.equal(requested[1].searchParams.get("$skip"), "2");
});

test("voie B : vider la Corbeille efface (DELETE) au plus le nombre confirmé ; Indésirables part à la Corbeille, jamais de DELETE", async () => {
  const p = await signedPage();
  const calls: { url: string; method: string; body: any }[] = [];
  let trash = ["AAMkTRASH001", "AAMkTRASH002", "AAMkTRASH003"];
  let junk = ["AAMkJUNK0001", "AAMkJUNK0002"];
  p.ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    calls.push({ url: u, method, body: init && init.body ? JSON.parse(init.body) : null });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => (o === null ? "" : JSON.stringify(o)) });
    if (u.endsWith("/mailFolders/deleteditems?$select=Id")) return json({ Id: "FOLDER-TRASH" });
    if (u.includes("/mailFolders/deleteditems/messages")) return json({ value: trash.map((Id) => ({ Id })) });
    if (u.includes("/mailFolders/junkemail/messages")) return json({ value: junk.map((Id) => ({ Id })) });
    if (u.endsWith("/mailFolders/deleteditems?$select=TotalItemCount")) return json({ TotalItemCount: trash.length });
    if (u.endsWith("/mailFolders/junkemail?$select=TotalItemCount")) return json({ TotalItemCount: junk.length });
    const id = /\/messages\/([^/?]+)/.exec(u)?.[1] ?? "";
    if (method === "DELETE") {
      trash = trash.filter((x) => x !== id);
      return json(null, 204);
    }
    if (method === "POST" && u.endsWith("/move")) {
      junk = junk.filter((x) => x !== id);
      return json({ Id: `MOVED-${id}` }, 201);
    }
    return json({}, 404);
  };
  const ops = p.ctx.window.__trameOutlookOps;

  // Corbeille : deux mails confirmés sur trois, le troisième (arrivé depuis) reste.
  const emptied = await ops.mailempty({ folder: "deleteditems", limit: 2 });
  assert.equal(emptied.ok, true);
  assert.equal(emptied.done, 2);
  assert.equal(emptied.remaining, 1);
  const deletes = calls.filter((c) => c.method === "DELETE");
  assert.equal(deletes.length, 2);
  assert.ok(deletes.every((c) => /\/messages\/AAMkTRASH00[12]$/.test(c.url)));

  // Indésirables : tout part dans Éléments supprimés, aucun DELETE.
  calls.length = 0;
  const junked = await ops.mailempty({ folder: "junkemail", limit: 10 });
  assert.equal(junked.ok, true);
  assert.equal(junked.done, 2);
  assert.equal(junked.remaining, 0);
  assert.ok(!calls.some((c) => c.method === "DELETE"));
  assert.ok(calls.filter((c) => c.method === "POST").every((c) => c.url.endsWith("/move") && c.body.DestinationId === "FOLDER-TRASH"));

  // Un autre dossier, ou un nombre illisible : rien n'est écrit.
  calls.length = 0;
  for (const args of [{ folder: "inbox", limit: 5 }, { folder: "archive", limit: 5 }, { folder: "deleteditems", limit: 0 }, { folder: "deleteditems" }]) {
    assert.equal((await ops.mailempty(args)).ok, false);
  }
  assert.ok(!calls.some((c) => c.method !== "GET"));
});

test("voie B : mailfolders renvoie les sous-dossiers de la réception et maillist lit un sous-dossier par id", async () => {
  const p = outlookPage("outlook.cloud.microsoft");
  await p.ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET", headers: { authorization: "Bearer OWA-T", "x-anchormailbox": "SMTP:test@example.com" },
  });
  const requested: string[] = [];
  p.ctx.fetch = async (url: string) => {
    requested.push(url);
    if (url.includes("/mailFolders/inbox/childFolders")) {
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({
          value: [
            { Id: "AAMkSUBFOLDER01", DisplayName: "Hexagone - ERP", UnreadItemCount: 5, TotalItemCount: 12 },
            { Id: "bad id", DisplayName: "Ignore", UnreadItemCount: 1, TotalItemCount: 1 },
          ],
        }),
      };
    }
    if (url.includes("/mailFolders/AAMkSUBFOLDER01/messages")) {
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({
          value: [{ Id: "M1", ConversationId: "AAQkCONV0001", Subject: "Build OK", ReceivedDateTime: "2026-12-10T07:48:00Z", IsRead: false, From: { EmailAddress: { Name: "CI", Address: "ci@dedalus.eu" } } }],
        }),
      };
    }
    return {
      status: 200, ok: true, headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ UnreadItemCount: 5, TotalItemCount: 40 }),
    };
  };
  const foldersRes = await p.ctx.window.__trameOutlookOps.mailfolders();
  assert.equal(foldersRes.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(foldersRes.children)), [{ id: "id:AAMkSUBFOLDER01", name: "Hexagone - ERP", unread: 5, total: 12 }]);
  const listRes = await p.ctx.window.__trameOutlookOps.maillist({ folder: "id:AAMkSUBFOLDER01", top: 20 });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.messages.length, 1);
  assert.equal(listRes.messages[0].subject, "Build OK");
  assert.ok(requested.some((u) => u.includes("/mailFolders/AAMkSUBFOLDER01/messages")));
  const badRes = await p.ctx.window.__trameOutlookOps.maillist({ folder: "id:bad id" });
  assert.equal(badRes.ok, false);
});

test("voie B : réactions emoji lues dans le fil, posées et retirées avec vérification", async () => {
  const p = outlookPage("outlook.office.com");
  await p.ctx.window.fetch("https://outlook.office.com/api/beta/me/messages", {
    method: "GET",
    headers: { authorization: "Bearer tok-react", "x-anchormailbox": "SMTP:moi@dedalus.eu" },
  });
  let mineLike = false;
  const writes: { url: string; method: string; body: any }[] = [];
  p.ctx.fetch = async (rawUrl: string, init?: any) => {
    const url = String(rawUrl);
    const method = String(init?.method || "GET").toUpperCase();
    if (url.includes("/api/beta/me?$select=DisplayName")) {
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ DisplayName: "Moi", EmailAddress: "moi@dedalus.eu" }),
      };
    }
    if (url.includes("/messages?$filter=ConversationId")) {
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({
          value: [{
            Id: "AAMkMSG00001",
            ConversationId: "AAQkCONV0001",
            Subject: "Bonjour",
            ReceivedDateTime: "2026-12-10T09:00:00Z",
            IsRead: true,
            IsDraft: false,
            From: { EmailAddress: { Name: "Ana", Address: "ana@dedalus.eu" } },
            UniqueBody: { ContentType: "Text", Content: "Merci !" },
          }],
        }),
      };
    }
    if (url.includes("/messages/AAMkMSG00001?$select=Id,ConversationId,IsRead")) {
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ Id: "AAMkMSG00001", ConversationId: "AAQkCONV0001", IsRead: true }),
      };
    }
    if (url.includes("/messages/AAMkMSG00001/SetReaction") && method === "POST") {
      const parsed = JSON.parse(String(init?.body || "{}"));
      writes.push({ url, method, body: parsed });
      mineLike = Boolean(parsed.IsAdded);
      return { status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
    }
    if (url.includes("/messages/AAMkMSG00001/Reactions")) {
      const rows: any[] = [
        { ReactionType: "Heart", Count: 1, IsCurrentUserReacted: false, Reactors: [{ Name: "Ana", Address: "ana@dedalus.eu" }] },
      ];
      if (mineLike) {
        rows.push({ ReactionType: "Like", Count: 1, IsCurrentUserReacted: true, Reactors: [{ Name: "Moi", Address: "moi@dedalus.eu" }] });
      }
      return {
        status: 200, ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ value: rows }),
      };
    }
    return { status: 404, ok: false, headers: { get: () => "application/json" }, text: async () => "{}" };
  };

  await p.ctx.fetch("https://outlook.office.com/api/beta/me/messages", {
    headers: { Authorization: "Bearer tok-react", "X-AnchorMailbox": "SMTP:moi@dedalus.eu" },
  });
  // Lecture du fil : expose reaction_counts
  const thread = await p.ctx.window.__trameOutlookOps.mailthread({ conversationId: "AAQkCONV0001" });
  assert.equal(thread.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(thread.messages[0].reaction_counts)), [
    { key: "heart", emoji: "❤️", count: 1, mine: false, people: ["Ana"] },
  ]);

  // Pose d'une réaction like
  const add = await p.ctx.window.__trameOutlookOps.mailgesture({
    action: "react", id: "AAMkMSG00001", conversationId: "AAQkCONV0001", reaction: "like", remove: false,
  });
  assert.equal(add.ok, true);
  assert.equal(add.reaction, "like");
  assert.equal(add.removed, false);
  assert.equal(writes[0].body.ReactionType, "Like");
  assert.equal(writes[0].body.IsAdded, true);
  assert.ok(add.reaction_counts.some((r: any) => r.key === "like" && r.mine === true));

  // Retrait de la réaction like
  const rem = await p.ctx.window.__trameOutlookOps.mailgesture({
    action: "react", id: "AAMkMSG00001", conversationId: "AAQkCONV0001", reaction: "like", remove: true,
  });
  assert.equal(rem.ok, true);
  assert.equal(rem.removed, true);
  assert.equal(writes[1].body.IsAdded, false);
  assert.ok(!rem.reaction_counts.some((r: any) => r.key === "like"));

  // Réaction inconnue refusée avant tout appel
  const bad = await p.ctx.window.__trameOutlookOps.mailgesture({
    action: "react", id: "AAMkMSG00001", conversationId: "AAQkCONV0001", reaction: "unknown", remove: false,
  });
  assert.equal(bad.ok, false);
});

const reply = (o: any, status = 200, retryAfter: string | null = null) => ({
  status, ok: status < 300,
  headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? retryAfter : "application/json") },
  text: async () => JSON.stringify(o),
});

test("voie B : les lectures de fond passent trois à la fois au plus, toutes aboutissent", async () => {
  const p = await signedPage();
  let running = 0, peak = 0;
  p.ctx.fetch = async (url: string) => {
    peak = Math.max(peak, ++running);
    await new Promise((r) => setImmediate(r));
    running--;
    return reply(url.includes("childFolders") ? { value: [] } : { UnreadItemCount: 1, TotalItemCount: 2 });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const [a, b] = await Promise.all([ops.mailfolders({}), ops.mailfolders({})]);
  assert.equal(Object.keys(a.folders).length, 6);
  assert.equal(Object.keys(b.folders).length, 6);
  assert.equal(peak, 3);
});

test("voie B : un 429 bref est relu une fois sans échec", async () => {
  const p = await signedPage();
  p.ctx.setTimeout = (f: Function, ms: number) => (ms >= 5000 ? 0 : f());
  let refused = 0;
  p.ctx.fetch = async (url: string) => (url.includes("/messages?") && !refused++ ? reply({}, 429) : reply({ value: [] }));
  const r = await p.ctx.window.__trameOutlookOps.maillist({ folder: "archive" });
  assert.equal(r.ok, true, r.error);
  assert.equal(refused, 2);
});

test("voie B : un 429 avec Retry-After met les lectures de fond en pause, pas un geste ; compteurs jamais partiels", async () => {
  const p = await signedPage();
  let calls = 0;
  p.ctx.fetch = async () => (calls++, reply({}, 429, "60"));
  const ops = p.ctx.window.__trameOutlookOps;
  const list = await ops.maillist({ folder: "archive" });
  assert.equal(list.reason, "throttled");
  assert.equal(calls, 1);
  const counts = await ops.mailfolders({});
  assert.equal(counts.ok, false);
  assert.equal(counts.reason, "throttled");
  assert.equal(calls, 1, "aucun appel pendant la pause");
  await ops.mailgesture({ action: "read", id: "AAMk00001", conversationId: "AAQkCONV0001", read: true });
  assert.ok(calls > 1, "un geste n'attend pas la fin de la pause");
});

test("voie B : un fil lu d'avance passe par la file de fond et cède pendant la pause, un fil ouvert non", async () => {
  const p = await signedPage();
  const mails = Array.from({ length: 12 }, (_, i) => ({ Id: `AAMkMSG000${10 + i}`, ConversationId: "AAQkCONV0001", Subject: "s", Body: { ContentType: "Text", Content: "x" } }));
  let running = 0, peak = 0, calls = 0, limited = false;
  p.ctx.fetch = async (url: string) => {
    calls++;
    peak = Math.max(peak, ++running);
    await new Promise((r) => setImmediate(r));
    running--;
    if (limited) return reply({}, 429, "60");
    return reply({ value: url.includes("ConversationId") ? mails : [] });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const ask = { conversationId: "AAQkCONV0001", rich: true };
  const early = await ops.mailthread({ ...ask, calm: true });
  assert.equal(early.ok, true, early.error);
  assert.equal(early.messages.length, 12);
  assert.ok(peak <= 3, `${peak} lectures à la fois`);
  limited = true;
  assert.equal((await ops.mailthread({ ...ask, calm: true })).reason, "throttled");
  limited = false;
  calls = 0;
  assert.equal((await ops.mailthread({ ...ask, calm: true })).reason, "throttled");
  assert.equal(calls, 0, "aucun appel pendant la pause");
  assert.equal((await ops.mailthread(ask)).ok, true);
});

test("voie B : la recherche de la section Mails rend 50 lignes au plus, sans lire un seul corps", async () => {
  const p = await signedPage();
  const urls: string[] = [];
  p.ctx.fetch = async (url: string) => (urls.push(url), reply({ value: url.includes("$search") ? [{ Id: "AAMkMSG00001", ConversationId: "AAQkCONV0001", Subject: "Devis" }] : [] }));
  const r = await p.ctx.window.__trameOutlookOps.mailsearch({ query: "devis", top: 99, bodies: 0 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.messages.length, 1);
  assert.match(decodeURIComponent(urls.find((u) => u.includes("$search")) || ""), /\$top=50\b/);
  assert.ok(!urls.some((u) => u.includes("UniqueBody")));
});

test("voie B : annuler un archivage remet le mail dans son dossier d'origine, prouvé", async () => {
  const p = await signedPage();
  const moves: any[] = [];
  let parent = "FOLDER-CLIENTS";
  p.ctx.fetch = async (url: string, init: any) => {
    if (url.endsWith("/mailFolders/archive?$select=Id")) return reply({ Id: "FOLDER-ARCHIVE" });
    if (url.includes("/move")) {
      moves.push(JSON.parse(init.body).DestinationId);
      parent = moves[moves.length - 1];
      return reply({ Id: `AAMkMOVED${moves.length}`, ParentFolderId: parent }, 201);
    }
    return reply({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", IsRead: true, ParentFolderId: parent });
  };
  const ops = p.ctx.window.__trameOutlookOps;
  const mail = { id: "AAMk00001", conversationId: "AAQkCONV0001" };
  const gone = await ops.mailgesture({ ...mail, action: "archive" });
  assert.equal(gone.moved_to, "AAMkMOVED1");
  assert.equal(gone.moved_from, "FOLDER-CLIENTS");
  // Déjà dans Archive : rien à déplacer, donc rien à annuler.
  const again = await ops.mailgesture({ ...mail, action: "archive" });
  assert.equal(again.ok, true);
  assert.equal(again.moved_from, undefined);
  assert.equal(moves.length, 1);
  const back = await ops.mailgesture({ ...mail, id: gone.moved_to, action: "restore", folder: gone.moved_from });
  assert.equal(back.ok, true, back.error);
  assert.equal(back.moved_to, "AAMkMOVED2");
  assert.deepEqual(moves, ["FOLDER-ARCHIVE", "FOLDER-CLIENTS"]);
  for (const folder of [undefined, "", "../x"]) assert.equal((await ops.mailgesture({ ...mail, action: "restore", folder })).ok, false);
  assert.equal((await ops.mailgesture({ ...mail, conversationId: "AAQkOTHER001", action: "restore", folder: "FOLDER-CLIENTS" })).ok, false);
  assert.equal(moves.length, 2);
});

test("voie B : une annulation qu'Outlook ne montre pas reste incertaine", async () => {
  const p = await signedPage();
  p.ctx.fetch = async (url: string) => (url.includes("/move") ? reply({ Id: "AAMkMOVED2" }, 201) : reply({ Id: "AAMk00001", ConversationId: "AAQkCONV0001", ParentFolderId: "FOLDER-ARCHIVE" }));
  const r = await p.ctx.window.__trameOutlookOps.mailgesture({ action: "restore", id: "AAMk00001", conversationId: "AAQkCONV0001", folder: "FOLDER-CLIENTS" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
});
