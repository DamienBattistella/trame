// Actions sur un message par les services de Teams (teams-bridge.js, entre ses deux repères) :
// enregistrer, épingler, transférer, traduire, programmer un envoi. Le module `msgActions` est
// joué seul avec un service de chat, une source de jetons et un fetch factices, puis le pont
// entier pour le câblage des ops. Les réponses sont fabriquées sur le modèle des relevés du
// projet rusty-teams (MIT) : rien ici n'a été vérifié sur un vrai Teams.
// Règles vérifiées partout : la cible est vérifiée avant d'écrire, UN essai, preuve par
// relecture, « incertain » jamais rejoué, et aucun jeton dans ce qui sort.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const MODULE = (() => {
  const from = BRIDGE.indexOf("/* msgactions:début */");
  const to = BRIDGE.indexOf("/* msgactions:fin */");
  assert.ok(from > 0 && to > from, "repères du module msgactions absents du pont");
  return BRIDGE.slice(from, to) + "\nmsgActions;";
})();

const GROUP = "19:group01@thread.v2";
const OTHER = "19:group02@thread.v2";
const CHANNEL = "19:channel01@thread.tacv2";
const MID = "1760600000000";
const MID2 = "1760600000500";
const ROOT = "1760500000000";
const CSA = "https://chatsvcagg.teams.microsoft.com";
const IC3 = "https://ic3.teams.office.com";
const TOKEN = "eyJhbGciOiJub25lIn0.eyJzZWNyZXQiOiJ4In0.SIG-SECRET";
const enc = encodeURIComponent;
const PINBAR = `https://teams.cloud.microsoft/api/csa/emea/api/v1/chats/${enc(GROUP)}/pinbar`;
const DRAFTS = "https://teams.cloud.microsoft/api/chatsvc/emea/v1/users/ME/drafts";

const fakeResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const leaks = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const s of ["SIG-", "eyJ", "Bearer", "skypetoken"]) assert.ok(!text.includes(s), `fuite : ${s}`);
};
const message = (id: string, sender: string, text: string, over: Record<string, any> = {}) => ({ id, imdisplayname: sender, content: text, properties: {}, ...over });
const ref = (id = MID, sender = "Ana Lima", text = "Le devis est prêt") => ({ id, sender, text });

type Write = { kind: string; conv: string; mid: string | null; body: any };

// La page réduite à ce dont le module a besoin : un service de chat en mémoire (messages,
// conversations, listes des enregistrés), une source de jetons, un fetch pilotable.
const page = ({ token = TOKEN as string, region = "emea", origin = "https://teams.cloud.microsoft" } = {}) => {
  const messages = new Map<string, any>([
    [`${GROUP}/${MID}`, message(MID, "Ana Lima", "Le devis est prêt, tu valides ?")],
    [`${GROUP}/${MID2}`, message(MID2, "Marc Petit", "Voici le lien")],
    [`${CHANNEL}/${MID}`, message(MID, "Ana Lima", "Le devis est prêt", { conversationLink: `https://x/v1/users/ME/conversations/${CHANNEL};messageid=${ROOT}` })],
  ]);
  const recent = new Map<string, any[]>();
  const conversations = new Set([GROUP, OTHER, CHANNEL]);
  const starred: Array<{ thread: string; message: string }> = [];
  const savedList: any[] = [];
  const state = { starredOk: true, savedOk: false, savedStatus: 404 };
  const writes: Write[] = [];
  const fetchCalls: Array<{ url: string; init: any }> = [];
  const tokenCalls: Array<{ resource: string; scope: string }> = [];
  const sleeps: number[] = [];
  let onWrite: (w: Write) => any = () => ({ ok: true, sent: true, status: 200, json: null });
  let respond: (url: string, init: any) => any = () => fakeResponse({}, 404);
  const ctx: any = {
    crypto,
    Date,
    location: { origin },
    sleep: async (ms: number) => void sleeps.push(ms),
    bearers: {
      for: async (resource: string, { scope }: any = {}) => {
        tokenCalls.push({ resource, scope });
        return token ? `Bearer ${token}` : "";
      },
    },
    chatMessage: { parseHtml: (html: string) => html, convert: (raw: any) => ({ text: String(raw.content || "").replace(/<[^>]+>/g, "") }) },
    messageParts: (html: string) => ({ text: String(html).replace(/<[^>]+>/g, "") }),
    chatStarred: async () => (state.starredOk ? { ok: true, saved: starred.map((s) => ({ ...s })) } : { ok: false, status: 404, error: "refusé" }),
    chatsvc: {
      me: () => "8:orgid:me",
      whoami: async () => "8:orgid:me",
      people: async () => ({ "8:orgid:me": "Zoé Élan" }),
      last: () => (region ? { region } : null),
      selftest: async () => ({ region }),
      get: async ({ path }: { path: string }) => {
        const m = /^\/v1\/users\/ME\/conversations\/([^/]+)(\/messages(\/(\d+))?)?$/.exec(path);
        if (!m) return { ok: false, status: 400, error: "chemin" };
        const conv = decodeURIComponent(m[1]);
        if (conv === "48:saved") return state.savedOk ? { ok: true, status: 200, region, json: { messages: savedList } } : { ok: false, status: state.savedStatus, error: "refusé" };
        if (m[4]) {
          const hit = messages.get(`${conv}/${m[4]}`);
          return hit ? { ok: true, status: 200, region, json: hit } : { ok: false, status: 404, error: "message introuvable" };
        }
        if (m[2]) return { ok: true, status: 200, region, json: { messages: recent.get(conv) || [] } };
        return conversations.has(conv) ? { ok: true, status: 200, region, json: { id: conv } } : { ok: false, status: 404, error: "conversation introuvable" };
      },
      write: async (kind: string, conv: string, mid: string | null, body: any) => {
        const w = { kind, conv, mid, body };
        writes.push(w);
        return onWrite(w);
      },
    },
    fetch: async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), init });
      const r = respond(String(url), init);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const actions = vm.runInNewContext(MODULE, ctx);
  return {
    run: (args: any) => actions.run(args), shape: (args: any) => actions.shape(args), state: () => actions.state(),
    messages, recent, starred, savedList, flags: state, writes, fetchCalls, tokenCalls, sleeps,
    onWrite: (fn: typeof onWrite) => (onWrite = fn),
    respond: (fn: typeof respond) => (respond = fn),
    calls: (method: string) => fetchCalls.filter((c) => c.init.method === method),
  };
};

// --- 1. Enregistrer -----------------------------------------------------------------------

test("save : PUT rcmetadata {s:1, mid}, prouvé par la relecture de la liste des enregistrés", async () => {
  const p = page();
  p.onWrite((w) => {
    p.starred.push({ thread: w.conv, message: String(w.body.mid) });
    return { ok: true, sent: true, status: 200, json: null };
  });
  const r = await p.run({ kind: "save", thread: GROUP, message: ref(), saved: true });
  assert.deepEqual(plain(r), { ok: true });
  assert.deepEqual(plain(p.writes), [{ kind: "save", conv: GROUP, mid: MID, body: { s: 1, mid: Number(MID) } }]);
  // Déjà enregistré : rien n'est écrit de nouveau.
  assert.deepEqual(plain(await p.run({ kind: "save", thread: GROUP, message: ref(), saved: true })), { ok: true, already: true });
  assert.equal(p.writes.length, 1);
  // Retrait : {s:0}, prouvé quand il n'est plus dans la liste.
  p.onWrite(() => {
    p.starred.length = 0;
    return { ok: true, sent: true, status: 200, json: null };
  });
  assert.deepEqual(plain(await p.run({ kind: "save", thread: GROUP, message: ref(), saved: false })), { ok: true });
  assert.deepEqual(plain(p.writes[1].body), { s: 0, mid: Number(MID) });
  assert.equal(p.fetchCalls.length, 0); // tout passe par la session du chat, rien d'autre
});

test("save : dans un canal, la racine est la publication d'origine", async () => {
  const p = page();
  p.onWrite((w) => {
    p.starred.push({ thread: w.conv, message: String(w.body.mid) });
    return { ok: true, sent: true, status: 200, json: null };
  });
  assert.equal((await p.run({ kind: "save", thread: CHANNEL, message: ref() })).ok, true);
  assert.deepEqual([p.writes[0].conv, p.writes[0].mid, p.writes[0].body.mid], [CHANNEL, ROOT, Number(MID)]);
});

test("save : la liste se prouve aussi dans 48:saved (propriété activity) quand 48:starred ne répond pas", async () => {
  const p = page();
  p.flags.starredOk = false;
  p.flags.savedOk = true;
  p.onWrite((w) => {
    p.savedList.push({ id: "9", properties: { activity: JSON.stringify({ activityType: "savedMessage", sourceThreadId: w.conv, sourceMessageId: Number(MID) }) } });
    return { ok: true, sent: true, status: 200, json: null };
  });
  assert.deepEqual(plain(await p.run({ kind: "save", thread: GROUP, message: ref() })), { ok: true });
  const probe = await p.shape({ what: "saved" });
  assert.deepEqual(plain(probe), { ok: true, lists: { starred: { ok: false, status: 404, count: 0, linked: 0 }, saved: { ok: true, status: 200, count: 1, linked: 1 } }, reader: "saved" });
});

test("save : cible différente ou liste illisible, rien n'est écrit", async () => {
  const p = page();
  for (const message of [ref(MID, "Quelqu'un d'autre"), ref(MID, "Ana Lima", "un autre texte"), ref("pas-un-id"), ref("1760600009999")]) {
    const r = await p.run({ kind: "save", thread: GROUP, message });
    assert.deepEqual([r.ok, r.attempted], [false, false]);
  }
  p.messages.get(`${GROUP}/${MID}`).properties.deletetime = "1";
  assert.equal((await p.run({ kind: "save", thread: GROUP, message: ref() })).attempted, false);
  delete p.messages.get(`${GROUP}/${MID}`).properties.deletetime;
  p.flags.starredOk = false;
  const blind = await p.run({ kind: "save", thread: GROUP, message: ref() });
  assert.deepEqual([blind.ok, blind.attempted], [false, false]);
  assert.match(blind.error, /illisible/);
  assert.equal(p.writes.length, 0);
});

test("save : refus net, réseau coupé, écrit sans preuve : jamais rejoué", async () => {
  const p = page();
  p.onWrite(() => ({ ok: false, sent: true, status: 403, json: null }));
  const refused = await p.run({ kind: "save", thread: GROUP, message: ref() });
  assert.deepEqual([refused.ok, refused.attempted, refused.uncertain, refused.status], [false, true, undefined, 403]);
  p.onWrite(() => ({ ok: false, sent: true, unknown: true, error: "réseau" }));
  const cut = await p.run({ kind: "save", thread: GROUP, message: ref() });
  assert.deepEqual([cut.ok, cut.attempted, cut.uncertain], [false, true, true]);
  p.onWrite(() => ({ ok: true, sent: true, status: 200, json: null }));
  const unproven = await p.run({ kind: "save", thread: GROUP, message: ref() });
  assert.deepEqual([unproven.ok, unproven.uncertain], [false, true]);
  assert.equal(p.writes.length, 3, "un essai par demande");
  p.onWrite(() => ({ ok: false, sent: false, error: "session fermée" }));
  assert.equal((await p.run({ kind: "save", thread: GROUP, message: ref() })).attempted, false);
});

// --- 2. Épingler un message -----------------------------------------------------------------

const pinbar = (ids: string[], folder: string[] = []) => ({
  pinBarId: GROUP,
  children: [
    ...ids.map((id) => ({ type: "pinmsg", pinBarItemId: id, pinnedMessageProperties: { messageId: id, rootMessageId: id, pinnedDateTime: "1760600000001" } })),
    ...(folder.length ? [{ type: "folder", pinBarItemId: "default-pinmsg-folder::g1", children: folder.map((id) => ({ type: "pinmsg", pinBarItemId: id })) }] : []),
  ],
});

test("pin : POST pinbar signé pour chatsvcagg, sans cookies, prouvé par la relecture de la barre", async () => {
  const p = page();
  const pinned: string[] = [];
  p.respond((url, init) => {
    if (init.method === "POST") pinned.push(JSON.parse(init.body).pinbarItemId);
    return init.method === "GET" ? fakeResponse(pinbar(pinned)) : fakeResponse("", 204);
  });
  const r = await p.run({ kind: "pin", thread: GROUP, message: ref(), pinned: true });
  assert.deepEqual(plain(r), { ok: true });
  assert.ok(p.fetchCalls.every((c) => c.url === PINBAR && c.init.credentials === "omit" && c.init.headers.Authorization === `Bearer ${TOKEN}`));
  assert.ok(p.tokenCalls.every((c) => c.resource === CSA && c.scope === "user_impersonation"));
  assert.deepEqual(p.fetchCalls.map((c) => c.init.method), ["GET", "POST", "GET"]);
  assert.deepEqual(JSON.parse(p.calls("POST")[0].init.body), {
    pinbarId: GROUP, pinbarItemType: "pinmsg", pinbarItemId: MID, pinbarParentItemId: "", pinbarOperation: "add",
    pinnedMessageProperties: { messageId: MID, rootMessageId: MID }, pinbarItemPosition: 0,
  });
  assert.deepEqual(plain(await p.run({ kind: "pin", thread: GROUP, message: ref(), pinned: true })), { ok: true, already: true });
  assert.equal(p.calls("POST").length, 1);
  leaks([r, p.state()]);
});

test("pin : désépingler un message rangé dans un dossier, DELETE avec l'id du dossier", async () => {
  const p = page();
  let folder = [MID];
  p.respond((_url, init) => {
    if (init.method === "DELETE") folder = [];
    return init.method === "GET" ? fakeResponse(pinbar([], folder)) : fakeResponse("", 204);
  });
  assert.deepEqual(plain(await p.run({ kind: "pin", thread: GROUP, message: ref(), pinned: false })), { ok: true });
  const body = JSON.parse(p.calls("DELETE")[0].init.body);
  assert.deepEqual([body.pinbarOperation, body.pinbarParentItemId, body.pinbarItemPosition], ["remove", "default-pinmsg-folder::g1", undefined]);
});

test("pin : canal, jeton absent, région inconnue, service absent : rien ne part", async () => {
  const channel = page();
  assert.equal((await channel.run({ kind: "pin", thread: CHANNEL, message: ref() })).attempted, false);
  assert.equal(channel.fetchCalls.length, 0);
  const bare = page({ token: "" });
  const none = await bare.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.deepEqual([none.ok, none.attempted], [false, false]);
  assert.equal(bare.fetchCalls.length, 0);
  const lost = page({ region: "" });
  assert.match((await lost.run({ kind: "pin", thread: GROUP, message: ref() })).error, /région/);
  assert.equal(lost.fetchCalls.length, 0);
  const gone = page();
  gone.respond(() => fakeResponse({}, 404));
  const r = await gone.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.deepEqual([r.ok, r.attempted, r.unavailable, r.status], [false, false, true, 404]);
  assert.equal(gone.calls("POST").length, 0);
});

test("pin : écrit sans preuve ou réseau coupé = incertain, un seul POST", async () => {
  const p = page();
  p.respond((_url, init) => (init.method === "GET" ? fakeResponse(pinbar([])) : fakeResponse("", 204)));
  const r = await p.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.deepEqual([r.ok, r.attempted, r.uncertain], [false, true, true]);
  assert.equal(p.calls("POST").length, 1);
  assert.deepEqual(p.sleeps, [700, 1500]);
  const cut = page();
  cut.respond((_url, init) => (init.method === "GET" ? fakeResponse(pinbar([])) : new TypeError("Failed to fetch")));
  const c = await cut.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.deepEqual([c.ok, c.uncertain], [false, true]);
  assert.equal(cut.calls("POST").length, 1);
  const refused = page();
  refused.respond((_url, init) => (init.method === "GET" ? fakeResponse(pinbar([])) : fakeResponse({}, 403)));
  const d = await refused.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.deepEqual([d.ok, d.attempted, d.uncertain, d.status], [false, true, undefined, 403]);
});

// --- 3. Transférer -------------------------------------------------------------------------

test("forward : POST messages/forward, le plus ancien d'abord, prouvé dans la conversation de destination", async () => {
  const p = page();
  p.onWrite((w) => {
    p.messages.set(`${OTHER}/1760700000000`, message("1760700000000", "Zoé Élan", "transféré"));
    return { ok: true, sent: true, status: 200, json: [{ statusCode: 201, threadId: w.body.targetThreadIds[0], messageId: 1760700000000 }] };
  });
  const r = await p.run({ kind: "forward", thread: GROUP, to: OTHER, comment: "Pour info <b>", messages: [ref(MID2, "Marc Petit", "Voici le lien"), ref()] });
  assert.deepEqual(plain(r), { ok: true, id: "1760700000000" });
  const [w] = p.writes;
  assert.deepEqual([w.kind, w.conv, w.mid], ["forward", GROUP, null]);
  assert.deepEqual(plain(w.body.targetThreadIds), [OTHER]);
  assert.deepEqual(plain(w.body.messageIds), [MID, MID2]);
  assert.equal(w.body.templateId, "basic_forward_message_template");
  assert.match(w.body.additionalMessage.clientmessageid, /^\d{19}$/);
  assert.deepEqual(plain({ ...w.body.additionalMessage, clientmessageid: "" }), {
    clientmessageid: "", content: "<p>Pour info &lt;b&gt;</p>", messagetype: "RichText/Html", contenttype: "text", imdisplayname: "", properties: { importance: "", subject: "" },
  });
  // Sans mot : contenu vide, comme le relevé.
  await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] });
  assert.equal(p.writes[1].body.additionalMessage.content, "");
});

test("forward : cibles et destination vérifiées avant d'écrire", async () => {
  const p = page();
  const six = Array.from({ length: 6 }, () => ref());
  for (const args of [
    { messages: [] }, { messages: six }, { messages: [ref(), ref()] }, { messages: [ref(MID, "Un autre")] },
    { messages: [ref()], to: "19:inconnue@thread.v2" }, { messages: [ref()], to: "n'importe quoi" }, { messages: [ref()], comment: "x".repeat(4001) },
  ]) {
    const r = await p.run({ kind: "forward", thread: GROUP, to: OTHER, ...args });
    assert.deepEqual([r.ok, r.attempted], [false, false], JSON.stringify(args).slice(0, 60));
  }
  assert.equal(p.writes.length, 0);
});

test("forward : refusé pour la cible = rien n'est parti ; sans preuve = incertain, jamais rejoué", async () => {
  const p = page();
  p.onWrite(() => ({ ok: true, sent: true, status: 200, json: [{ statusCode: 403, threadId: OTHER }] }));
  const denied = await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] });
  assert.deepEqual([denied.ok, denied.attempted, denied.status], [false, false, 403]);
  p.onWrite(() => ({ ok: false, sent: true, status: 400, json: null }));
  assert.equal((await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] })).attempted, false);
  p.onWrite(() => ({ ok: false, sent: true, unknown: true, error: "réseau" }));
  const cut = await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] });
  assert.deepEqual([cut.ok, cut.attempted, cut.uncertain], [false, true, true]);
  p.onWrite(() => ({ ok: true, sent: true, status: 200, json: [{ statusCode: 201, threadId: OTHER, messageId: "1760700000001" }] }));
  const unproven = await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] });
  assert.deepEqual([unproven.ok, unproven.uncertain], [false, true]);
  assert.equal(p.writes.length, 4, "un essai par demande");
  // Réponse perdue, mais le message se relit par son clientmessageid : prouvé.
  p.onWrite((w) => {
    p.recent.set(OTHER, [{ id: "1760700000002", clientmessageid: w.body.additionalMessage.clientmessageid }]);
    return { ok: false, sent: true, unknown: true, error: "réseau" };
  });
  assert.deepEqual(plain(await p.run({ kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] })), { ok: true, id: "1760700000002" });
});

// --- 4. Traduire -----------------------------------------------------------------------------

test("translate : POST languages/{langue} à la demande, texte seul en sortie", async () => {
  const p = page();
  p.respond(() => fakeResponse([{ id: MID, resultCode: "Success", translatedContent: "<p>The quote is ready</p>" }]));
  const r = await p.run({ kind: "translate", thread: GROUP, message: ref(), language: "en-GB" });
  assert.deepEqual(plain(r), { ok: true, status: 200, text: "The quote is ready", language: "en" });
  const [c] = p.fetchCalls;
  assert.equal(c.url, `https://teams.cloud.microsoft/api/csa/emea/api/v1/chats/${enc(GROUP)}/messages/languages/en`);
  assert.deepEqual([c.init.method, c.init.credentials, c.init.body], ["POST", "omit", JSON.stringify([{ id: MID }])]);
  const h = c.init.headers;
  assert.deepEqual([h["x-ms-use-acs-translation"], h["x-ms-on-demand-translation"], h["Content-Type"]], ["true", "true", "application/json"]);
  assert.match(h["x-ms-request-id"], /^[0-9a-f-]{36}$/);
  assert.deepEqual(plain(p.tokenCalls), [{ resource: CSA, scope: "user_impersonation" }]);
  leaks(r);
  // Sans langue : le français, langue de l'interface.
  await p.run({ kind: "translate", thread: GROUP, message: ref() });
  assert.ok(p.fetchCalls[1].url.endsWith("/languages/fr"));
});

test("translate : déjà dans la langue, non traduit, service absent, canal", async () => {
  const p = page();
  p.respond(() => fakeResponse([{ id: MID, resultCode: "SkipTranslation" }]));
  assert.deepEqual(plain(await p.run({ kind: "translate", thread: GROUP, message: ref() })), { ok: true, status: 200, same: true, text: "", language: "fr" });
  p.respond(() => fakeResponse([{ id: MID, resultCode: "LanguageDetectionFailed" }]));
  assert.deepEqual([(await p.run({ kind: "translate", thread: GROUP, message: ref() })).reason], ["detect"]);
  p.respond(() => fakeResponse({}, 404));
  const gone = await p.run({ kind: "translate", thread: GROUP, message: ref() });
  assert.deepEqual([gone.ok, gone.unavailable, gone.status], [false, true, 404]);
  const n = p.fetchCalls.length;
  assert.equal((await p.run({ kind: "translate", thread: CHANNEL, message: ref() })).reason, "unsupported");
  assert.equal((await p.run({ kind: "translate", thread: GROUP, message: ref(MID, "Un autre") })).reason, "target");
  assert.equal((await p.run({ kind: "translate", thread: GROUP, message: ref(), language: "../x" })).reason, "language");
  assert.equal(p.fetchCalls.length, n);
});

test("languages : GET translator/languages, codes et noms vérifiés", async () => {
  const p = page();
  p.respond(() => fakeResponse([{ languageTag: "fr", languageName: "Français" }, { languageTag: "zh-Hans", languageName: "中文" }, { languageTag: "<x>", languageName: "?" }]));
  const r = await p.run({ kind: "languages", locale: "fr-FR" });
  assert.deepEqual(plain(r.languages), [{ code: "fr", name: "Français" }, { code: "zh-hans", name: "中文" }]);
  assert.equal(p.fetchCalls[0].url, "https://teams.cloud.microsoft/api/csa/emea/api/v1/translator/languages?locale=fr-FR");
  assert.equal(p.fetchCalls[0].init.method, "GET");
});

// --- 5. Envoi programmé ------------------------------------------------------------------------

const draft = (id: string, thread: string, at: number, cid: string, html = "<p>À demain</p>", over: Record<string, any> = {}) => ({
  id, draftType: "ScheduledDraft", innerThreadId: thread, clientmessageid: cid, content: html, draftDetails: { sendAt: String(at) }, properties: {}, ...over,
});
const scheduling = (p: ReturnType<typeof page>, drafts: any[] = []) => {
  p.respond((url, init) => {
    if (init.method === "POST") {
      const b = JSON.parse(init.body);
      drafts.push(draft("d-new", b.innerThreadId, Number(b.draftDetails.sendAt), b.message.clientmessageid, b.message.content));
      return fakeResponse("", 201);
    }
    if (init.method === "DELETE") {
      const id = decodeURIComponent(url.split("/").pop()!);
      drafts.splice(0, drafts.length, ...drafts.filter((d) => d.id !== id));
      return fakeResponse("", 204);
    }
    return fakeResponse({ drafts });
  });
  return drafts;
};

test("schedule : POST drafts signé pour ic3, retrouvé par son clientmessageid (la preuve)", async () => {
  const p = page();
  scheduling(p);
  const at = Date.now() + 3600_000;
  const r = await p.run({ kind: "schedule", thread: GROUP, text: "À demain\nhttps://ex.fr/a", at });
  assert.deepEqual(plain(r), { ok: true, id: "d-new", at });
  assert.ok(p.tokenCalls.every((c) => c.resource === IC3 && c.scope === "Teams.AccessAsUser.All"));
  assert.deepEqual(p.fetchCalls.map((c) => c.init.method), ["GET", "POST", "GET"]);
  const list = new URL(p.fetchCalls[0].url);
  assert.equal(list.origin + list.pathname, DRAFTS);
  assert.deepEqual([list.searchParams.get("view"), list.searchParams.get("pageSize")], ["msnp24Equivalent", "200"]);
  assert.ok(Math.abs(Number(list.searchParams.get("startTime")) - (Date.now() - 8 * 86400_000)) < 5000);
  const post = p.calls("POST")[0];
  assert.equal(post.url, DRAFTS);
  const body = JSON.parse(post.init.body);
  assert.match(body.message.clientmessageid, /^\d{19}$/);
  assert.deepEqual({ ...body, message: { ...body.message, clientmessageid: "" } }, {
    draftDetails: { sendAt: String(at) }, draftType: "ScheduledDraft", innerThreadId: GROUP,
    message: { content: '<p>À demain</p><p><a href="https://ex.fr/a" title="https://ex.fr/a" target="_blank" rel="noreferrer noopener">https://ex.fr/a</a></p>', messagetype: "RichText/Html", contenttype: "text", clientmessageid: "", imdisplayname: "Zoé Élan", properties: {} },
  });
  assert.ok(p.fetchCalls.every((c) => c.init.credentials === "omit" && c.init.headers.Authorization === `Bearer ${TOKEN}`));
  leaks([r, p.state()]);
});

test("schedule : vérifications locales et service absent (404 / 403) : aucun POST", async () => {
  const p = page();
  scheduling(p);
  const soon = Date.now() + 3600_000;
  for (const args of [{ text: " ", at: soon }, { text: "x".repeat(28001), at: soon }, { text: "ok", at: Date.now() + 30_000 }, { text: "ok", at: Date.now() + 8 * 86400_000 }, { text: "ok", at: "demain" }]) {
    const r = await p.run({ kind: "schedule", thread: GROUP, ...args });
    assert.deepEqual([r.ok, r.attempted], [false, false]);
  }
  assert.equal((await p.run({ kind: "schedule", thread: CHANNEL, text: "ok", at: soon })).attempted, false);
  assert.equal(p.fetchCalls.length, 0);
  for (const status of [404, 403]) {
    const gone = page();
    gone.respond(() => fakeResponse({}, status));
    const r = await gone.run({ kind: "schedule", thread: GROUP, text: "ok", at: soon });
    assert.deepEqual([r.ok, r.attempted, r.unavailable, r.status], [false, false, true, status]);
    assert.equal(gone.calls("POST").length, 0);
    assert.deepEqual(plain(await gone.run({ kind: "scheduled", thread: GROUP })).unavailable, true);
  }
});

test("schedule : accepté mais introuvable = incertain ; refusé net = rien n'est parti ; un seul POST", async () => {
  const p = page();
  p.respond((_url, init) => (init.method === "POST" ? fakeResponse("", 201) : fakeResponse({ drafts: [] })));
  const r = await p.run({ kind: "schedule", thread: GROUP, text: "ok", at: Date.now() + 3600_000 });
  assert.deepEqual([r.ok, r.attempted, r.uncertain], [false, true, true]);
  assert.equal(p.calls("POST").length, 1);
  const refused = page();
  refused.respond((_url, init) => (init.method === "POST" ? fakeResponse({}, 404) : fakeResponse({ drafts: [] })));
  const d = await refused.run({ kind: "schedule", thread: GROUP, text: "ok", at: Date.now() + 3600_000 });
  assert.deepEqual([d.ok, d.attempted, d.unavailable], [false, false, true]);
  assert.equal(refused.calls("POST").length, 1);
  const cut = page();
  cut.respond((_url, init) => (init.method === "POST" ? new TypeError("Failed to fetch") : fakeResponse({ drafts: [] })));
  assert.equal((await cut.run({ kind: "schedule", thread: GROUP, text: "ok", at: Date.now() + 3600_000 })).uncertain, true);
});

test("scheduled / unschedule : la liste de la conversation, DELETE prouvé par la disparition", async () => {
  const p = page();
  const at = Date.now() + 7200_000;
  scheduling(p, [
    draft("d1", GROUP, at, "111"), draft("d2", OTHER, at, "222"), draft("d3", GROUP, at - 1000, "333", "<p>Plus tôt</p>"),
    draft("d4", GROUP, at, "444", "<p>x</p>", { draftType: "Draft" }), draft("d5", GROUP, at, "555", "<p>x</p>", { properties: { deletetime: "1" } }),
  ]);
  const list = await p.run({ kind: "scheduled", thread: GROUP });
  assert.deepEqual(plain(list.scheduled), [{ id: "d3", thread: GROUP, at: at - 1000, text: "Plus tôt", state: "" }, { id: "d1", thread: GROUP, at, text: "À demain", state: "" }]);
  const wrong = await p.run({ kind: "unschedule", thread: GROUP, id: "d2" });
  assert.deepEqual([wrong.ok, wrong.attempted], [false, false]);
  assert.equal(p.calls("DELETE").length, 0);
  assert.deepEqual(plain(await p.run({ kind: "unschedule", thread: GROUP, id: "d1" })), { ok: true });
  assert.equal(p.calls("DELETE")[0].url, `${DRAFTS}/d1`);
  assert.equal(p.calls("DELETE")[0].init.body, undefined);
  assert.deepEqual(plain(await p.run({ kind: "unschedule", thread: GROUP, id: "d1" })), { ok: true, already: true });
  assert.equal((await p.run({ kind: "unschedule", thread: GROUP, id: "../x" })).attempted, false);
  assert.equal(p.calls("DELETE").length, 1);
});

test("sonde : structure des brouillons et de la barre d'épinglés, jamais une valeur", async () => {
  const p = page();
  scheduling(p, [draft("d1", GROUP, Date.now() + 7200_000, "111", "<p>Texte secret du brouillon</p>")]);
  const drafts = await p.shape({ what: "drafts" });
  assert.deepEqual([drafts.ok, drafts.status, drafts.count, drafts.scheduled], [true, 200, 1, 1]);
  assert.equal(drafts.shape.drafts.first.content, "str(32)");
  assert.equal(drafts.shape.drafts.first.draftDetails.sendAt, "str(time)");
  assert.ok(!JSON.stringify(drafts).includes("secret"));
  p.respond(() => fakeResponse(pinbar([MID])));
  const bar = await p.shape({ what: "pinbar", thread: GROUP });
  assert.equal(bar.shape.children.array, 1);
  assert.ok(!JSON.stringify(bar).includes(MID) && !JSON.stringify(bar).includes("group01"));
  assert.equal((await p.shape({ what: "autre" })).ok, false);
  leaks([drafts, bar]);
});

test("l'hôte : celui de la page quand c'est Teams, sinon celui du relevé ; jamais un autre", async () => {
  const same = page({ origin: "https://teams.microsoft.com" });
  same.respond(() => fakeResponse(pinbar([MID])));
  await same.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.ok(same.fetchCalls[0].url.startsWith("https://teams.microsoft.com/api/csa/emea/api/v1/chats/"));
  const odd = page({ origin: "https://evil.example" });
  odd.respond(() => fakeResponse(pinbar([MID])));
  await odd.run({ kind: "pin", thread: GROUP, message: ref() });
  assert.ok(odd.fetchCalls[0].url.startsWith("https://teams.cloud.microsoft/api/csa/"));
  // Une région qui n'est pas un simple nom ne passe pas dans une adresse.
  const bad = page({ region: "emea/../x" });
  assert.equal((await bad.run({ kind: "pin", thread: GROUP, message: ref() })).attempted, false);
  assert.equal(bad.fetchCalls.length, 0);
});

test("action inconnue, conversation sans id : rien ne part ; l'état ne dit que l'issue", async () => {
  const p = page();
  assert.deepEqual(plain(await p.run({ kind: "détruire", thread: GROUP })), { ok: false, attempted: false, error: "action inconnue" });
  assert.equal((await p.run({ kind: "save", thread: "n'importe", message: ref() })).attempted, false);
  await p.run({ kind: "save", thread: GROUP, message: ref(MID, "Un autre") });
  const s = p.state();
  assert.deepEqual(Object.keys(s), ["save"]);
  assert.deepEqual([s.save.ok, s.save.outcome, s.save.status], [false, "not_sent", 0]);
  assert.equal(p.writes.length + p.fetchCalls.length, 0);
});

// --- Le pont entier : les ops sont câblées, hors des gestes de page --------------------------

test("pont : msgaction et sa sonde sont câblées, API seule (permises pendant un appel, hors file des gestes)", () => {
  assert.match(BRIDGE, /msgaction: \(args\) => msgActions\.run\(args \|\| \{\}\)/);
  assert.match(BRIDGE, /msgactionshape: \(args\) => msgActions\.shape\(args \|\| \{\}\)/);
  const blocks = /const CALL_BLOCKS = new Set\(\[([^\]]*)\]\)/.exec(BRIDGE);
  assert.ok(blocks && !/msgaction/.test(blocks[1]));
  const apiOnly = /const graphOnly =([\s\S]*?);/.exec(BRIDGE);
  assert.ok(apiOnly && /op === ops\.msgaction\b/.test(apiOnly[1]) && /op === ops\.msgactionshape/.test(apiOnly[1]));
  // Les deux écritures qui passent par la session du chat sont dans sa table fermée.
  assert.match(BRIDGE, /save: \(c, m\) => \["PUT", `\/v1\/users\/ME\/conversations\/\$\{encodeURIComponent\(c\)\}\/rcmetadata\/\$\{m\}`, ""\]/);
  assert.match(BRIDGE, /forward: \(c\) => \["POST", `\/v1\/users\/ME\/conversations\/\$\{encodeURIComponent\(c\)\}\/messages\/forward`, ""\]/);
  // Le module ne connaît que son hôte de secours et deux audiences, ne lit ni le DOM ni un cookie.
  const code = MODULE.replace(/\/\/.*$/gm, "");
  assert.deepEqual([...new Set(MODULE.match(/https:\/\/[a-z0-9.-]+/g) || [])].sort(), ["https://chatsvcagg.teams.microsoft.com", "https://ic3.teams.office.com", "https://teams.cloud.microsoft"]);
  assert.ok(!/document\.|localStorage|cookie|credentials: "include"/.test(code));
  assert.match(BRIDGE, /msgactions: msgActions\.state\(\)/);
});

test("pont entier : sans session Teams, une action ne part pas et rien n'est appelé ailleurs que chez Microsoft", async () => {
  const replies: any[] = [];
  const fetchCalls: string[] = [];
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/", reload: () => {} },
    document: { title: "Chat | Microsoft Teams", cookie: "", hasFocus: () => false, visibilityState: "visible", querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, dispatchEvent: () => true },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto, btoa, atob, AbortController, Date,
    localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn: Function, ms?: number) => {
      const t = setTimeout(fn as any, ms && ms > 50 ? 1 : ms);
      t.unref();
      return t;
    },
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (url: any) => {
      fetchCalls.push(String(url));
      return { ok: false, status: 401, headers: { get: () => null }, text: async () => "{}" };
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
  for (const args of [
    { kind: "save", thread: GROUP, message: ref() }, { kind: "pin", thread: GROUP, message: ref() },
    { kind: "forward", thread: GROUP, to: OTHER, messages: [ref()] }, { kind: "schedule", thread: GROUP, text: "ok", at: Date.now() + 3600_000 },
  ]) {
    const reply = await run("msgaction", args);
    assert.equal(reply.ok, true);
    assert.deepEqual([reply.result.ok, reply.result.attempted], [false, false], args.kind);
  }
  const read = await run("msgaction", { kind: "translate", thread: GROUP, message: ref() });
  assert.equal(read.result.ok, false);
  assert.equal((await run("msgactionshape", { what: "drafts" })).result.ok, false);
  assert.ok(fetchCalls.every((u) => /^https:\/\/([a-z0-9-]+\.)*(microsoft\.com|microsoftonline\.com|teams\.cloud\.microsoft)\//.test(u)), fetchCalls.join(" "));
});
