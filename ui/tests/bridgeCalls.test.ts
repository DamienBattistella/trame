// Appels de teams-bridge.js, joués dans une fausse page Teams : la notification d'appel entrant
// (« Accepter avec vidéo / audio », « Refuser »), répondre, refuser, et les gestes de page
// refusés pendant un appel. Sans dépendance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");

class El {
  attrs: Record<string, string>;
  text: string;
  children: El[] = [];
  parentElement: El | null = null;
  onclick: (() => void) | null = null;
  constructor(attrs: Record<string, string> = {}, text = "") {
    this.attrs = attrs;
    this.text = text;
  }
  add(...kids: El[]) {
    for (const k of kids) {
      k.parentElement = this;
      this.children.push(k);
    }
    return this;
  }
  remove() {
    const p = this.parentElement;
    if (p) p.children = p.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  get innerText(): string {
    return [this.text, ...this.children.map((c) => c.innerText)].filter(Boolean).join("\n");
  }
  get tagName() {
    return (this.attrs.tag || "div").toUpperCase();
  }
  getAttribute(n: string) {
    return n in this.attrs ? this.attrs[n] : null;
  }
  getClientRects() {
    return [{}];
  }
  querySelectorAll(sel: string) {
    const els = this.all();
    if (sel.includes("hangup")) return els.filter((e) => /hangup/i.test(`${e.attrs.id || ""} ${e.attrs["data-tid"] || ""}`));
    if (sel.includes("button")) return els.filter((e) => e.attrs.tag === "button" || e.attrs.role === "button");
    return [];
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] || null;
  }
  click() {
    this.onclick?.();
  }
}

const button = (label: string, attrs: Record<string, string> = {}) => new El({ tag: "button", "aria-label": label, ...attrs });

function page() {
  const body = new El();
  const doc: any = {
    body,
    title: "Conversation | Microsoft Teams",
    hasFocus: () => true,
    visibilityState: "visible",
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    querySelector: (sel: string) => body.querySelector(sel),
    addEventListener: () => {},
    dispatchEvent: () => true,
  };
  const replies: any[] = [];
  const window: any = {
    document: doc,
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/v2/" },
    __TAURI_INTERNALS__: { invoke: async (cmd: string, args: any) => void (cmd === "teams_bridge_reply" && replies.push(args.payload)) },
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ overflowY: "visible" }),
    NodeFilter: { SHOW_TEXT: 4 },
  };
  window.window = window;
  window.top = window;
  vm.createContext(window);
  vm.runInContext(BRIDGE, window);
  let n = 0;
  const run = async (op: string, args: any = {}) => {
    const id = `call:${++n}`;
    await window.__trame.run({ id, op, args });
    const r = replies.find((x) => x.id === id);
    assert.ok(r, `pas de réponse à ${op}`);
    return r;
  };
  return { body, replies, run };
}

/** La notification d'appel entrant de Teams, telle que ses libellés la décrivent. */
function ring(body: El, caller = "Lucas Bernard") {
  const video = button("Accepter avec vidéo");
  const audio = button("Accepter avec audio");
  const decline = button("Refuser l'appel");
  const toast = new El({ role: "alert" }).add(new El({}, caller), new El({}, "vous appelle"), video, audio, decline);
  body.add(toast);
  const hangup = button("Raccrocher (Ctrl+Maj+H)", { id: "hangup-button" });
  hangup.onclick = () => hangup.remove();
  const take = () => {
    toast.remove();
    body.add(hangup);
  };
  video.onclick = take;
  audio.onclick = take;
  decline.onclick = () => toast.remove();
  return { toast, video, audio, decline, hangup };
}

test("un appel entrant est repéré, avec qui appelle, et annoncé à Trame", async () => {
  const p = page();
  ring(p.body);
  const r = await p.run("callstate");
  assert.equal(r.result.phase, "ringing");
  assert.equal(r.result.caller, "Lucas Bernard");
  assert.equal(r.result.video, true);
  const event = p.replies.find((x) => x.type === "call");
  assert.equal(event?.event, "ringing");
  assert.equal(event?.caller, "Lucas Bernard");
});

test("le nom reçu pendant la sonnerie actualise le même appel", async () => {
  const p = page();
  const call = ring(p.body, "");
  const initial = (await p.run("callstate")).result;
  assert.equal(initial.caller, "");

  const caller = call.toast.children[0];
  caller.text = "Lucas Bernard";
  assert.equal((await p.run("callstate")).result.caller, "Lucas Bernard");
  await p.run("callstate");
  caller.text = "";
  assert.equal((await p.run("callstate")).result.caller, "Lucas Bernard");

  const events = p.replies.filter((x) => x.type === "call");
  assert.deepEqual(events.map(({ event, id, caller }) => [event, id, caller]), [
    ["ringing", initial.id, ""],
    ["ringing", initial.id, "Lucas Bernard"],
  ]);
});

test("une invitation de réunion (Accepter / Refuser sans audio ni vidéo) n'est pas un appel", async () => {
  const p = page();
  p.body.add(new El({}).add(new El({}, "Point hebdo"), button("Accepter"), button("Refuser")));
  p.body.add(button("Quitter la conversation"));
  const r = await p.run("callstate");
  assert.equal(r.result.phase, "idle");
  assert.equal(p.replies.filter((x) => x.type === "call").length, 0);
});

test("répondre en vidéo prend l'appel ; les gestes de page attendent la fin de l'appel", async () => {
  const p = page();
  const call = ring(p.body);
  let pressed = "";
  const take = call.video.onclick!;
  call.video.onclick = () => {
    pressed = "video";
    take();
  };
  const r = await p.run("callanswer", { video: true });
  assert.equal(r.ok, true);
  assert.deepEqual({ ok: r.result.ok, phase: r.result.phase }, { ok: true, phase: "active" });
  assert.equal(pressed, "video");
  const blocked = await p.run("type", { name: "Lucas Bernard", text: "coucou", send: true });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /appel en cours/);
  // Les lectures sur les services passent pendant l'appel.
  assert.equal((await p.run("callstate")).ok, true);
  const end = await p.run("callhangup");
  assert.equal(end.result.ok, true);
  assert.equal((await p.run("callstate")).result.phase, "idle");
  assert.deepEqual(p.replies.filter((x) => x.type === "call").map((x) => x.event), ["ringing", "active", "idle"]);
});

test("répondre en audio choisit le bouton audio", async () => {
  const p = page();
  const call = ring(p.body);
  let pressed = "";
  const take = call.audio.onclick!;
  call.audio.onclick = () => {
    pressed = "audio";
    take();
  };
  assert.equal((await p.run("callanswer", { video: false })).result.ok, true);
  assert.equal(pressed, "audio");
});

test("refuser fait disparaître la notification ; plus rien à refuser ensuite", async () => {
  const p = page();
  ring(p.body);
  const r = await p.run("calldecline");
  assert.equal(r.result.ok, true);
  assert.equal(r.result.phase, "idle");
  const again = await p.run("calldecline");
  assert.equal(again.result.ok, false);
  assert.match(again.result.error, /plus d'appel/);
});
