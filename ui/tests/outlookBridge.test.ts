// Outlook intégré (voie B) : le relevé de la page Outlook web ne garde que la structure des appels,
// sans jamais appeler quoi que ce soit ni lire une valeur d'en-tête, un paramètre ou un contenu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");

const outlookPage = () => {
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
  const ctx: any = {
    location: { hostname: "outlook.office.com", origin: "https://outlook.office.com", pathname: "/mail/inbox/id/AAQkADAwATM0MDAAMS1iNjc0" },
    URL,
    Request: class {},
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    setTimeout: (f: Function) => timers.push(f),
    setInterval: () => 0,
    fetch: async (url: string) => {
      fetchCalls.push(String(url));
      return { status: 200, headers: { get: () => "application/json" } };
    },
    __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => sent.push({ cmd, args }) },
  };
  ctx.window = ctx;
  ctx.top = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(BRIDGE, ctx);
  return { ctx, sent, fetchCalls, flush: () => timers.forEach((f) => f()) };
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
