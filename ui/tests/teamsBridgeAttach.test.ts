// Un message avec pièces jointes envoyé par les services, dans teams-bridge.js (bloc « attach »,
// ops `chatattach` et `chatattachtest`, § 21 de docs/teams-web-api.md) : la logique pure jouée
// seule (bloc extrait entre ses deux repères), puis le pont entier dans une mini « page Teams »
// (vm) face à de faux services (authz, service de chat, AMS, Graph, SharePoint).
// Règles vérifiées : une seule tentative par écriture, preuve par relecture, rien d'orphelin
// quand le message ne part pas, et ni jeton, ni adresse de téléversement, ni identifiant de
// lecteur ou de fichier, ni lien ne sort de la page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const between = (a: string, b: string) => {
  const from = BRIDGE.indexOf(a);
  const to = BRIDGE.indexOf(b);
  assert.ok(from > 0 && to > from, `repères ${a} … ${b} absents du pont`);
  return BRIDGE.slice(from, to);
};
const MODULE = between("/* attach:début */", "/* attach:fin */") + "\nchatAttach;";
// Le lecteur de Trame, tel quel (blocs message-parts et chat-message du pont).
const { messageParts, chatMessage } = new Function(
  `${between("// >>> message-parts", "// <<< message-parts")}\n${between("// >>> chat-message", "// <<< chat-message")}\nreturn { messageParts, chatMessage };`,
)();

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const pure = () => vm.runInNewContext(MODULE, { atob, btoa, URL, Date, setTimeout, clearTimeout, attachPorts: {} }).pure;

const ME_GUID = "11111111-2222-4333-8444-555555555555";
const ANA_GUID = "aaaaaaaa-2222-4333-8444-555555555555";
const LEO_GUID = "bbbbbbbb-2222-4333-8444-555555555555";
const ME = `8:orgid:${ME_GUID}`;
const ANA = `8:orgid:${ANA_GUID}`;
const GROUP = "19:grp@thread.v2";
const DM = `19:${ME_GUID}_${ANA_GUID}@unq.gbl.spaces`;
const NOTES = "48:notes";
const AMS = "https://eu-api.asm.skype.com";
const SITE = "https://contoso-my.sharepoint.com/personal/damien_contoso_com/";
const DRIVE = "b!DriveSecret123";
const UPLOAD = `${SITE}_api/v2.0/drive/items/01ROOT/uploadSession?guid='abc'&tempauth=UPLOAD-SECRET`;
const GRAPH_TOKEN = "AT-GRAPH-SECRET";
const MIB = 1024 * 1024;
const CHUNK = 4 * 327680;

const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;
const SKYPE = jwt({ skypeid: `orgid:${ME_GUID}`, secret: "SKYPE-SECRET" });
const SECRETS = [SKYPE, "SKYPE-SECRET", "MT-SECRET", GRAPH_TOKEN, "UPLOAD-SECRET", "tempauth", DRIVE, "01ITEM", "sharepoint.com", "asm.skype.com", "0-weu-d4-"];
const noSecret = (v: unknown) => {
  const text = JSON.stringify(v);
  for (const s of SECRETS) assert.ok(!text.includes(s), `« ${s} » est sorti de la page : ${text.slice(0, 300)}`);
};

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 3)]);
const file = (name: string, bytes: Buffer, type = "application/octet-stream") => ({ name, type, data: bytes.toString("base64") });
const pdf = (size = 5000) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(size - 9, 0x41)]);

const fakeResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => (typeof body === "string" ? body : body == null ? "" : JSON.stringify(body)),
});

// --- La page et ses faux services ---------------------------------------------------------
type Fail = Partial<{
  amsCreate: number;
  amsPut: number;
  amsDelete: number;
  lookup: number;
  session: number;
  chunk: (n: number, start: number) => number | "network" | undefined;
  item: number;
  invite: number | { code: string; status: number };
  driveDelete: number;
  post: number | "network" | "lost";
  strip: "files" | "images";
  noAms: boolean;
  noGraphToken: boolean;
  taken: string[];
  finishSilently: boolean;
}>;
const teamsPage = (fail: Fail = {}) => {
  const replies: any[] = [];
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; credentials: string; redirect: string; body: any }> = [];
  const messages: Record<string, any> = {
    "1795777000001": {
      id: "1795777000001",
      messagetype: "RichText/Html",
      imdisplayname: "Ana Martin",
      from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${ANA}`,
      originalarrivaltime: new Date(1795777000001).toISOString(),
      content: "<p>Bonjour à tous</p>",
      properties: {},
    },
  };
  const amsObjects = new Map<string, { meta: any; bytes: Buffer | null }>();
  const driveFiles = new Map<string, { id: string; bytes: Buffer; created: number }>(); // nom stocké -> fichier
  for (const name of fail.taken || []) driveFiles.set(name, { id: "01OLD", bytes: Buffer.from("x"), created: 0 });
  const sessions = new Map<string, { name: string; total: number; got: Buffer[]; next: number; chunks: number }>();
  const invites: any[] = [];
  let seq = 0;

  const chat = (url: string, method: string, body: any) => {
    const m = /\/messages\/(\d+)/.exec(url);
    if (url.includes("/v1/threads/"))
      return fakeResponse({ members: [{ id: ME, role: "Admin" }, { id: ANA, role: "User" }, { id: `8:orgid:${LEO_GUID}`, role: "User" }, { id: "28:bot-app" }] });
    if (method === "POST" && url.endsWith("/messages")) {
      if (fail.post === "network") throw new Error("socket hang up");
      if (typeof fail.post === "number") return fakeResponse({ errorCode: 201 }, fail.post);
      if (fail.post === "lost") return fakeResponse({}, 201);
      const id = String(1795777999000 + ++seq);
      const properties = { ...(body.properties || {}) };
      if (fail.strip === "files") delete properties.files;
      messages[id] = {
        id,
        clientmessageid: body.clientmessageid,
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${ME}`,
        imdisplayname: body.imdisplayname,
        messagetype: body.messagetype,
        contenttype: body.contenttype,
        amsreferences: body.amsreferences,
        originalarrivaltime: new Date(Number(id)).toISOString(),
        content: fail.strip === "images" ? String(body.content).replace(/<img[^>]*>/g, "") : body.content,
        properties,
      };
      return fakeResponse({ OriginalArrivalTime: Number(id) }, 201);
    }
    if (method === "DELETE" && m) {
      messages[m[1]].properties.deletetime = String(Date.now());
      return fakeResponse("", 200);
    }
    if (m) return messages[m[1]] ? fakeResponse(messages[m[1]]) : fakeResponse({}, 404);
    if (url.includes("/messages")) return fakeResponse({ messages: Object.values(messages).reverse() });
    return fakeResponse({ id: GROUP });
  };
  const ams = (url: string, method: string, init: any) => {
    const id = (/\/v1\/objects\/([^/]+)/.exec(url) || [])[1];
    if (method === "POST" && url === `${AMS}/v1/objects`) {
      if (fail.amsCreate) return fakeResponse("refus", fail.amsCreate);
      const made = `0-weu-d4-${++seq}`;
      amsObjects.set(made, { meta: JSON.parse(init.body), bytes: null });
      return fakeResponse({ id: made }, 201);
    }
    if (method === "PUT" && url.endsWith("/content/imgpsh")) {
      if (fail.amsPut) return fakeResponse("refus", fail.amsPut);
      amsObjects.get(id)!.bytes = Buffer.from(init.body);
      return fakeResponse("", 201);
    }
    if (method === "DELETE") {
      if (fail.amsDelete) return fakeResponse("", fail.amsDelete);
      amsObjects.delete(id);
      return fakeResponse("", 204);
    }
    return fakeResponse("", 400);
  };
  const graph = (url: string, method: string, init: any) => {
    const u = new URL(url);
    const byPath = /^\/v1\.0\/me\/drive\/root:\/Microsoft%20Teams%20Chat%20Files\/([^:]+)(:\/createUploadSession)?$/.exec(u.pathname);
    if (byPath) {
      const name = decodeURIComponent(byPath[1]);
      if (byPath[2]) {
        if (fail.session) return fakeResponse({ error: { code: "accessDenied" } }, fail.session);
        const target = `${UPLOAD}&n=${++seq}`;
        sessions.set(target, { name, total: -1, got: [], next: 0, chunks: 0 });
        return fakeResponse({ uploadUrl: target, expirationDateTime: "2026-12-18T00:00:00Z" });
      }
      if (fail.lookup) return fakeResponse({}, fail.lookup);
      const f = driveFiles.get(name);
      return f ? fakeResponse({ id: f.id, name, size: f.bytes.length, createdDateTime: new Date(f.created).toISOString() }) : fakeResponse({ error: { code: "itemNotFound" } }, 404);
    }
    const byId = /^\/v1\.0\/(?:drives\/[^/]+|me\/drive)\/items\/([^/]+)(\/invite)?$/.exec(u.pathname);
    if (byId) {
      const id = decodeURIComponent(byId[1]);
      const entry = [...driveFiles.entries()].find(([, f]) => f.id === id);
      if (byId[2]) {
        invites.push({ id, body: JSON.parse(init.body) });
        if (fail.invite) return typeof fail.invite === "number" ? fakeResponse({}, fail.invite) : fakeResponse({ error: { code: fail.invite.code } }, fail.invite.status);
        return fakeResponse({ value: [{ id: "perm-1", roles: ["read"] }] });
      }
      if (method === "DELETE") {
        if (fail.driveDelete) return fakeResponse({}, fail.driveDelete);
        if (entry) driveFiles.delete(entry[0]);
        return fakeResponse("", entry ? 204 : 404);
      }
      if (fail.item) return fakeResponse({}, fail.item);
      if (!entry) return fakeResponse({}, 404);
      const [name, f] = entry;
      return fakeResponse({
        id: f.id,
        name,
        size: f.bytes.length,
        eTag: `"{4F2A9C1E-0B7D-4C3A-9E55-${f.id.slice(-4).padStart(12, "0")}},1"`,
        webUrl: `${SITE}_layouts/15/Doc.aspx?sourcedoc=%7B4F2A%7D&file=${encodeURIComponent(name)}`,
        webDavUrl: `${SITE}Documents/Microsoft%20Teams%20Chat%20Files/${encodeURIComponent(name)}`,
        parentReference: { driveId: DRIVE },
      });
    }
    return fakeResponse({}, 400);
  };
  const sharepoint = (url: string, method: string, init: any) => {
    const s = sessions.get(url);
    if (!s) return fakeResponse({}, 404);
    if (method === "DELETE") {
      sessions.delete(url);
      return fakeResponse("", 204);
    }
    if (method === "GET") return fakeResponse({ nextExpectedRanges: [`${s.next}-`] });
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(init.headers["Content-Range"])!;
    const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const forced = fail.chunk ? fail.chunk(++s.chunks, start) : undefined;
    if (forced === "network") throw new Error("network down");
    if (typeof forced === "number") return fakeResponse({}, forced);
    assert.equal(start, s.next, "le morceau reprend là où le serveur en est");
    assert.equal(init.body.length, end - start + 1);
    s.total = total;
    s.got.push(Buffer.from(init.body));
    s.next = end + 1;
    if (s.next < total) return fakeResponse({ expirationDateTime: "x", nextExpectedRanges: [`${s.next}-`] }, 202);
    const id = `01ITEM${++seq}`;
    driveFiles.set(s.name, { id, bytes: Buffer.concat(s.got), created: Date.now() });
    sessions.delete(url);
    if (fail.finishSilently) throw new Error("réponse perdue");
    return fakeResponse({ id, name: s.name, size: total, eTag: `"{4F2A9C1E-0B7D-4C3A-9E55-${id.slice(-4).padStart(12, "0")}},1"`, parentReference: { driveId: DRIVE } }, 201);
  };
  const respond = (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const host = new URL(url).hostname;
    if (url.includes("/authsvc/"))
      return fakeResponse({
        tokens: { skypeToken: SKYPE, expiresIn: 86400 },
        region: "emea",
        regionGtms: {
          chatService: "https://emea.ng.msg.teams.microsoft.com",
          chatServiceAfd: "https://teams.microsoft.com/api/chatsvc/emea",
          ...(fail.noAms ? { ams: "https://evil.example.com" } : { ams: AMS, amsV2: "https://eu-prod.asyncgw.teams.microsoft.com" }),
        },
      });
    if (url.includes("fetchShortProfile")) return fakeResponse({ value: [{ mri: ME, displayName: "Damien B" }, { mri: ANA, displayName: "Ana Martin" }] });
    if (host === "eu-api.asm.skype.com") return ams(url, method, init);
    if (host === "graph.microsoft.com") return graph(url, method, init);
    if (host.endsWith(".sharepoint.com")) return sharepoint(url, method, init);
    if (url.includes("/v1/users/ME/") || url.includes("/v1/threads/")) return chat(url, method, init && typeof init.body === "string" ? JSON.parse(init.body) : null);
    return fakeResponse({ ok: true });
  };

  // Le cache MSAL de la page : un compte actif et un jeton Graph frais (droit Files.ReadWrite.All).
  const HOME = `${ME_GUID}.22222222-2222-4222-8222-222222222222`;
  const CLIENT = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346";
  const store = new Map<string, string>();
  store.set(`msal.${CLIENT}.active-account-filters`, JSON.stringify({ homeAccountId: HOME, localAccountId: ME_GUID }));
  if (!fail.noGraphToken)
    store.set(
      `${HOME}-login.windows.net-accesstoken-${CLIENT}-22222222-2222-4222-8222-222222222222-0`,
      JSON.stringify({
        credentialType: "AccessToken",
        homeAccountId: HOME,
        environment: "login.windows.net",
        realm: "22222222-2222-4222-8222-222222222222",
        clientId: CLIENT,
        tokenType: "Bearer",
        target: "Files.ReadWrite.All User.Read openid profile",
        secret: GRAPH_TOKEN,
        expiresOn: String(Math.floor(Date.now() / 1000) + 3600),
      }),
    );
  const doc: any = {
    title: "Chat | Microsoft Teams",
    cookie: "",
    hasFocus: () => false,
    visibilityState: "visible",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    dispatchEvent: () => true,
  };
  const FAST = new Set([400, 700, 800, 1200, 1500, 3000]); // pauses du pont : inutiles ici
  const ctx: any = {
    location: { hostname: "teams.microsoft.com", origin: "https://teams.microsoft.com", href: "https://teams.microsoft.com/" },
    document: doc,
    localStorage: {
      get length() {
        return store.size;
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    crypto,
    btoa,
    atob,
    setTimeout: (fn: Function, ms?: number) => setTimeout(fn as any, FAST.has(Number(ms)) ? 1 : ms),
    clearTimeout: (id: any) => clearTimeout(id),
    addEventListener: () => {},
    fetch: async (url: any, init: any = {}) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init && init.headers) || {})) headers[k] = String(v);
      calls.push({ method: init.method || "GET", url: String(url), headers, credentials: init.credentials, redirect: init.redirect, body: init.body });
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
    const reply = plain(replies[replies.length - 1]);
    noSecret(reply); // rien de ce qui doit rester dans la page n'est dans la réponse
    return reply;
  };
  const ready = async () => {
    // Teams pose son bearer middletier : la session du service de chat peut s'ouvrir.
    await ctx.window.fetch("https://teams.cloud.microsoft/api/mt/part/emea-03/beta/me/settings/42", { headers: { authorization: "Bearer MT-SECRET" } });
    await new Promise((r) => setImmediate(r));
    calls.length = 0;
  };
  const sent = (method: string, part: string) => calls.filter((c) => c.method === method && c.url.includes(part));
  const posted = () => sent("POST", "/messages").map((c) => JSON.parse(c.body));
  const stored = () => Object.values(messages).filter((m: any) => m.clientmessageid);
  return { run, ready, calls, sent, posted, stored, messages, amsObjects, driveFiles, sessions, invites };
};
const attach = async (p: ReturnType<typeof teamsPage>, args: any) => (await p.run("chatattach", args)).result;
const read = (raw: any) => chatMessage.convert(raw, ME, chatMessage.parseHtml, messageParts, new Date());

// --- Logique pure ----------------------------------------------------------------------------
test("vérifications locales : mêmes limites que le moteur et l'interface, noms déjà nettoyés seulement", () => {
  const p = pure();
  const ok = (files: any[]) => plain(p.checkFiles(files));
  assert.equal(ok([]).error, "aucune pièce jointe");
  assert.equal(ok("x" as any).error, "aucune pièce jointe");
  assert.match(ok([1, 2, 3, 4].map((n) => file(`a${n}.txt`, Buffer.from("x")))).error, /3 fichiers au plus/);
  assert.match(ok([{ name: "a.txt", data: "pas du base64 !" }]).error, /contenu illisible/);
  assert.match(ok([{ name: "a.txt", data: "" }]).error, /est vide/);
  assert.match(ok([{ name: "a.txt", data: "A".repeat(Math.ceil((10 * MIB) / 3) * 4 + 4) }]).error, /dépasse 10 Mo/);
  assert.equal(ok([{ name: "a.txt", data: "A".repeat(Math.floor((10 * MIB) / 3) * 4) }]).error, undefined);
  const eight = "A".repeat(((6 * MIB) / 3) * 4);
  assert.match(ok([{ name: "a.bin", data: eight }, { name: "b.bin", data: eight }, { name: "c.bin", data: eight }]).error, /15 Mo au total/);
  for (const name of ["", "a/b.txt", "..\\x.txt", "a:b.txt", "x.txt ", " x.txt", "x.", "a\u0000.txt", "n".repeat(181)])
    assert.equal(ok([{ name, data: "QUJD" }]).error, "nom de fichier refusé", JSON.stringify(name));
  assert.equal(p.b64Size("QUJD"), 3);
  assert.equal(p.b64Size("QUI="), 2);
  assert.equal(p.b64Size("QQ=="), 1);
  assert.equal(p.b64Size("QUJ"), -1);
  assert.equal(p.b64Size("QU=D"), -1);
  const big = Buffer.alloc(300000, 0).map((_, i) => i % 251);
  assert.deepEqual(Buffer.from(p.b64Bytes(Buffer.from(big).toString("base64"), big.length)), Buffer.from(big));
});

test("image dans le corps : png, jpeg ou gif par l'extension ET les premiers octets ; le reste est un fichier", () => {
  const p = pure();
  assert.equal(p.imageKind("capture.PNG", PNG.toString("base64")), "png");
  assert.equal(p.imageKind("photo.jpg", JPEG.toString("base64")), "jpeg");
  assert.equal(p.imageKind("photo.jpeg", JPEG.toString("base64")), "jpeg");
  assert.equal(p.imageKind("anim.gif", Buffer.from("GIF89a-------------").toString("base64")), "gif");
  assert.equal(p.imageKind("faux.png", pdf().toString("base64")), ""); // renommé : jamais une image
  assert.equal(p.imageKind("photo.png", JPEG.toString("base64")), "");
  assert.equal(p.imageKind("image.webp", PNG.toString("base64")), "");
  assert.equal(p.imageKind("plan.pdf", PNG.toString("base64")), "");
  const items = plain(p.checkFiles([file("a.png", PNG), file("b.pdf", pdf())])).items;
  assert.deepEqual(items.map((i: any) => [i.name, i.size, i.image]), [["a.png", PNG.length, "png"], ["b.pdf", 5000, ""]]);
});

test("morceaux multiples de 320 Kio, Content-Range, reprise, nom libre, identifiant de pièce jointe", () => {
  const p = pure();
  assert.deepEqual(plain(p.chunkRanges(0)), []);
  assert.deepEqual(plain(p.chunkRanges(1)), [[0, 0]]);
  assert.deepEqual(plain(p.chunkRanges(CHUNK)), [[0, CHUNK - 1]]);
  assert.deepEqual(plain(p.chunkRanges(2 * CHUNK + 5)), [[0, CHUNK - 1], [CHUNK, 2 * CHUNK - 1], [2 * CHUNK, 2 * CHUNK + 4]]);
  for (const [start, end] of plain(p.chunkRanges(10 * MIB)).slice(0, -1)) assert.equal((end - start + 1) % 327680, 0);
  assert.deepEqual(plain(p.chunkRangeAt(327680, 10 * MIB)), [327680, 327680 + CHUNK - 1]);
  assert.equal(p.contentRange(0, 1310719, 3000000), "bytes 0-1310719/3000000");
  assert.equal(p.nextExpectedStart({ nextExpectedRanges: ["1310720-"] }), 1310720);
  assert.equal(p.nextExpectedStart({ nextExpectedRanges: ["26-100", "200-"] }), 26);
  assert.equal(p.nextExpectedStart({ nextExpectedRanges: [] }), null);
  assert.equal(p.nextExpectedStart({ nextExpectedRanges: ["x-"] }), null);
  assert.equal(p.nextExpectedStart(null), null);
  assert.equal(p.numberedName("plan.pdf", 0), "plan.pdf");
  assert.equal(p.numberedName("plan.pdf", 1), "plan 1.pdf");
  assert.equal(p.numberedName("archive.tar.gz", 2), "archive.tar 2.gz");
  assert.equal(p.numberedName("README", 3), "README 3");
  assert.equal(p.numberedName(".env", 1), ".env 1");
  assert.equal(p.etagGuid('"{4F2A9C1E-0B7D-4C3A-9E55-1A2B3C4D5E6F},3"'), "4F2A9C1E-0B7D-4C3A-9E55-1A2B3C4D5E6F");
  assert.equal(p.etagGuid('"abc,3"'), "");
  assert.equal(p.etagGuid("{}"), "");
  assert.equal(p.etagGuid('"{a\\"b},1"'), "");
  assert.equal(p.segment("Q3 plan (1).docx"), "Q3%20plan%20%281%29.docx");
  assert.equal(p.siteUrl(`${SITE}Documents/x.pdf`), SITE);
  assert.equal(p.siteUrl("https://contoso.sharepoint.com/sites/equipe/Shared%20Documents/x.pdf"), "https://contoso.sharepoint.com/sites/equipe/");
  assert.equal(p.siteUrl("https://contoso.sharepoint.com/x.pdf"), "");
  // Adresse de téléversement ou de fichier : un site SharePoint du locataire, en https, rien d'autre.
  assert.equal(p.siteAddress(UPLOAD), UPLOAD);
  for (const bad of ["http://contoso-my.sharepoint.com/x", "https://evil.example.com/x", "https://contoso.sharepoint.com.evil.com/x", "https://a.b.sharepoint.com/x", "https://u:p@contoso.sharepoint.com/x", "https://contoso.sharepoint.com:8443/x", "", null, 3])
    assert.equal(p.siteAddress(bad), "", String(bad));
});

test("destinataires du partage : les autres membres du locataire, jamais un compte extérieur", () => {
  const p = pure();
  assert.deepEqual(plain(p.recipientsOf(NOTES, ME, null)), { list: [] });
  assert.deepEqual(plain(p.recipientsOf(DM, ME, null)), { list: [ANA_GUID] });
  assert.deepEqual(plain(p.recipientsOf(GROUP, ME, [{ id: ME }, { id: ANA }, { id: ANA }, { id: "28:bot" }])), { list: [ANA_GUID] });
  assert.match(p.recipientsOf(GROUP, ME, [{ id: ME }, { id: "8:teamsvisitor:abc" }]).error, /pas un compte du locataire/);
  assert.match(p.recipientsOf(GROUP, ME, null).error, /illisibles/);
  assert.match(p.recipientsOf(GROUP, ME, [{ id: ANA }]).error, /illisibles/); // je n'y suis pas : pas la bonne conversation
  assert.match(p.recipientsOf(GROUP, ME, [{ id: ME }]).error, /aucun autre membre/);
  assert.match(p.recipientsOf(`19:${ANA_GUID}_${LEO_GUID}@unq.gbl.spaces`, ME, null).error, /illisibles/);
  assert.match(p.recipientsOf(DM, "", null).error, /identité/);
});

test("ce que Trame écrit se relit par son propre lecteur : fichier (properties.files) et image (AMSImage)", () => {
  const p = pure();
  const url = `${SITE}Documents/Microsoft%20Teams%20Chat%20Files/Plan%20Q3.pdf`;
  const entry = plain(p.fileEntry({ name: "Plan Q3.PDF", guid: "4F2A9C1E-0B7D", url }));
  assert.deepEqual(entry, {
    "@type": "http://schema.skype.com/File",
    version: 2,
    id: "4F2A9C1E-0B7D",
    itemid: "4F2A9C1E-0B7D",
    baseUrl: SITE,
    type: "pdf",
    fileType: "pdf",
    title: "Plan Q3.PDF",
    fileName: "Plan Q3.PDF",
    state: "active",
    objectUrl: url,
    fileInfo: { itemId: null, fileUrl: url, siteUrl: SITE, serverRelativeUrl: "", shareUrl: null, shareId: null },
    fileChicletState: { serviceName: "p2p", state: "active" },
    permissionScope: "users",
  });
  const tag = p.imageTag({ id: "0-weu-d4-abc", url: `${AMS}/v1/objects/0-weu-d4-abc/views/imgo` });
  assert.equal(tag, `<p><img itemtype="http://schema.skype.com/AMSImage" itemscope="" src="${AMS}/v1/objects/0-weu-d4-abc/views/imgo" itemid="0-weu-d4-abc" alt="image"></p>`);
  const seen = read({
    id: "1",
    messagetype: "RichText/Html",
    content: `<p>Voici</p>${tag}`,
    properties: { files: JSON.stringify([entry, p.fileEntry({ name: "demo.mp4", guid: "G2", url: `${SITE}Documents/demo.mp4` })]) },
  });
  assert.equal(seen.text, "Voici");
  assert.deepEqual(seen.images, [`${AMS}/v1/objects/0-weu-d4-abc/views/imgo`]);
  assert.deepEqual(seen.files, [{ name: "Plan Q3.PDF", url }, { name: "demo.mp4", url: `${SITE}Documents/demo.mp4`, kind: "video" }]);
});

test("structure d'un message : noms de champs et types seulement, écarts entre écrit et gardé", () => {
  const p = pure();
  const written = p.messageShape({
    content: '<p>x</p><p><img itemtype="t" itemscope="" src="https://secret" itemid="0-a" alt="image"></p>',
    messagetype: "RichText/Html",
    contenttype: "text",
    amsreferences: ["0-a"],
    clientmessageid: "123",
    properties: { importance: "", subject: "", files: JSON.stringify([{ fileName: "secret.pdf", objectUrl: "https://secret", version: 2, fileInfo: { shareUrl: null } }]) },
  });
  assert.deepEqual(plain(written), {
    fields: { messagetype: "string", contenttype: "string", content: "string", clientmessageid: "string", amsreferences: { array: 1, item: "string" } },
    properties: { importance: "string", subject: "string", files: "string" },
    files_encoding: "json",
    files: { array: 1, item: { fileName: "string", objectUrl: "string", version: "number", fileInfo: { shareUrl: "null" } } },
    img: ["alt", "itemid", "itemscope", "itemtype", "src"],
  });
  assert.ok(!JSON.stringify(written).includes("secret"));
  const stored = p.messageShape({
    content: '<p>x</p><p><img src="https://secret" itemtype="t" width="250" alt="image"></p>',
    messagetype: "RichText/Html",
    contenttype: "text",
    amsreferences: [],
    clientmessageid: "123",
    properties: { importance: "", files: [{ fileName: "secret.pdf", objectUrl: 3, botFileProperties: {} }], s2spartnername: "x" },
  });
  assert.deepEqual(plain(p.shapeDiff(written, stored)), {
    missing: ["files[].fileInfo.shareUrl", "files[].version", "img@itemid", "img@itemscope", "properties.subject"],
    added: ["img@width", "properties.s2spartnername"],
    changed: ["fields.amsreferences[]", "files[].objectUrl", "files_encoding", "properties.files"],
  });
});

// --- Le pont entier ---------------------------------------------------------------------------
test("chatattach image : objet AMS créé pour la conversation seule, contenu posé, message prouvé relu", async () => {
  const p = teamsPage();
  await p.ready();
  const r = await attach(p, { thread: GROUP, text: "Regarde <ça>", files: [file("capture.png", PNG, "image/png")] });
  assert.deepEqual(r, { ok: true, id: p.stored()[0].id, images: 1, files: 0, stage: "ok" });
  // Création : exactement la requête de Teams, signée par le jeton du chat, sans cookies.
  const [create] = p.sent("POST", "/v1/objects");
  assert.equal(create.url, `${AMS}/v1/objects`);
  assert.deepEqual(JSON.parse(create.body), { type: "pish/image", permissions: { [GROUP]: ["read"] }, sharingMode: "Inline", filename: "capture.png" });
  assert.equal(create.headers.Authorization, `skype_token ${SKYPE}`);
  assert.equal(create.headers["Content-Type"], "application/json");
  assert.equal(create.credentials, "omit");
  assert.equal(create.redirect, "manual");
  const id = [...p.amsObjects.keys()][0];
  const [put] = p.sent("PUT", "/content/imgpsh");
  assert.equal(put.url, `${AMS}/v1/objects/${id}/content/imgpsh`);
  assert.equal(put.headers.Authorization, `skype_token ${SKYPE}`);
  assert.equal(put.headers["Content-Type"], "application/octet-stream");
  assert.equal(put.headers["Content-Range"], `bytes 0-${PNG.length - 1}/${PNG.length}`);
  assert.deepEqual(p.amsObjects.get(id)!.bytes, PNG);
  // Le message : un seul envoi, texte échappé, image AMS (vue imgo), référence AMS.
  const [body] = p.posted();
  assert.equal(p.posted().length, 1);
  assert.equal(body.content, `<p>Regarde &lt;ça&gt;</p><p><img itemtype="http://schema.skype.com/AMSImage" itemscope="" src="${AMS}/v1/objects/${id}/views/imgo" itemid="${id}" alt="image"></p>`);
  assert.equal(body.messagetype, "RichText/Html");
  assert.equal(body.contenttype, "text");
  assert.deepEqual(body.amsreferences, [id]);
  assert.match(body.clientmessageid, /^\d{19}$/);
  assert.equal(body.imdisplayname, "Damien B");
  assert.deepEqual(body.properties, { importance: "", subject: "" });
  // Le lecteur de Trame relit ce qui a été écrit.
  const seen = read(p.stored()[0]);
  assert.equal(seen.text, "Regarde <ça>");
  assert.deepEqual(seen.images, [`${AMS}/v1/objects/${id}/views/imgo`]);
  // Aucun appel à Graph ni à OneDrive pour une image.
  assert.equal(p.calls.filter((c) => /graph\.microsoft\.com|sharepoint\.com/.test(c.url)).length, 0);
});

test("chatattach fichier : nom libre, session, morceaux, relecture, partage en lecture, properties.files prouvé relu", async () => {
  const p = teamsPage();
  await p.ready();
  const bytes = Buffer.concat([pdf(3 * MIB - 7)]);
  const r = await attach(p, { thread: GROUP, text: "Le plan", files: [file("Plan Q3 (v2).pdf", bytes, "application/pdf")], allow_files: true });
  assert.deepEqual(r, { ok: true, id: p.stored()[0].id, images: 0, files: 1, stage: "ok" });
  const graph = p.calls.filter((c) => c.url.startsWith("https://graph.microsoft.com/"));
  const folder = "https://graph.microsoft.com/v1.0/me/drive/root:/Microsoft%20Teams%20Chat%20Files/Plan%20Q3%20%28v2%29.pdf";
  assert.deepEqual(graph.map((c) => `${c.method} ${c.url}`), [
    `GET ${folder}`,
    `POST ${folder}:/createUploadSession`,
    `GET https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(DRIVE).replace("!", "%21")}/items/01ITEM2?$select=id,name,size,eTag,webUrl,webDavUrl,parentReference`,
    `POST https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(DRIVE).replace("!", "%21")}/items/01ITEM2/invite`,
  ]);
  for (const c of graph) {
    assert.equal(c.headers.Authorization, `Bearer ${GRAPH_TOKEN}`);
    assert.equal(c.credentials, "omit");
    assert.equal(c.redirect, "manual");
  }
  assert.deepEqual(JSON.parse(graph[1].body), { item: { "@microsoft.graph.conflictBehavior": "fail" } });
  // Morceaux : multiples de 320 Kio, dans l'ordre, SANS en-tête d'autorisation ni cookies.
  const puts = p.sent("PUT", "uploadSession");
  assert.deepEqual(puts.map((c) => c.headers["Content-Range"]), [
    `bytes 0-${CHUNK - 1}/${bytes.length}`,
    `bytes ${CHUNK}-${2 * CHUNK - 1}/${bytes.length}`,
    `bytes ${2 * CHUNK}-${bytes.length - 1}/${bytes.length}`,
  ]);
  for (const c of puts) {
    assert.deepEqual(Object.keys(c.headers).sort(), ["Content-Range", "Content-Type"]);
    assert.equal(c.credentials, "omit");
  }
  assert.deepEqual(p.driveFiles.get("Plan Q3 (v2).pdf")!.bytes, bytes);
  // Partage : lecture, pour les autres membres (ni moi, ni le bot), sans mail d'invitation.
  assert.deepEqual(p.invites, [{
    id: "01ITEM2",
    body: { recipients: [{ objectId: ANA_GUID }, { objectId: LEO_GUID }], roles: ["read"], requireSignIn: true, sendInvitation: false },
  }]);
  // Le message : properties.files en JSON, relu par le lecteur de Trame.
  const [body] = p.posted();
  assert.equal(body.content, "<p>Le plan</p>");
  assert.deepEqual(body.amsreferences, []);
  const url = `${SITE}Documents/Microsoft%20Teams%20Chat%20Files/Plan%20Q3%20(v2).pdf`;
  const files = JSON.parse(body.properties.files);
  assert.equal(files.length, 1);
  assert.deepEqual([files[0]["@type"], files[0].fileName, files[0].title, files[0].fileType, files[0].objectUrl, files[0].baseUrl, files[0].fileInfo.siteUrl],
    ["http://schema.skype.com/File", "Plan Q3 (v2).pdf", "Plan Q3 (v2).pdf", "pdf", url, SITE, SITE]);
  assert.equal(files[0].id, "4F2A9C1E-0B7D-4C3A-9E55-00000000TEM2");
  assert.deepEqual(read(p.stored()[0]).files, [{ name: "Plan Q3 (v2).pdf", url }]);
});

test("chatattach : tête-à-tête partagé à l'autre personne ; conversation avec soi-même sans partage", async () => {
  const p = teamsPage();
  await p.ready();
  assert.equal((await attach(p, { thread: DM, text: "", files: [file("a.pdf", pdf())], allow_files: true })).ok, true);
  assert.deepEqual(p.invites.map((i) => i.body.recipients), [[{ objectId: ANA_GUID }]]);
  assert.equal(p.sent("GET", "/v1/threads/").length, 0); // les deux personnes se lisent dans l'id
  assert.equal(p.posted()[0].content, ""); // un fichier seul : pas de paragraphe vide
  assert.equal((await attach(p, { thread: NOTES, text: "note", files: [file("b.pdf", pdf())], allow_files: true })).ok, true);
  assert.equal(p.invites.length, 1);
});

test("chatattach : un nom déjà pris est numéroté sur OneDrive, le message garde le nom d'origine", async () => {
  const p = teamsPage({ taken: ["plan.pdf", "plan 1.pdf"] });
  await p.ready();
  const r = await attach(p, { thread: GROUP, text: "", files: [file("plan.pdf", pdf())], allow_files: true });
  assert.equal(r.ok, true);
  assert.deepEqual(p.sent("GET", "/drive/root:").map((c) => decodeURIComponent(c.url.split("/").pop()!)), ["plan.pdf", "plan 1.pdf", "plan 2.pdf"]);
  assert.ok(p.driveFiles.has("plan 2.pdf"));
  assert.deepEqual(p.driveFiles.get("plan.pdf")!.bytes, Buffer.from("x")); // jamais remplacé
  const [entry] = JSON.parse(p.posted()[0].properties.files);
  assert.equal(entry.fileName, "plan.pdf");
  assert.ok(entry.objectUrl.endsWith("/plan%202.pdf"));
});

test("chatattach : morceau perdu → reprise là où le serveur en est (nextExpectedRanges), fichier entier", async () => {
  const bytes = pdf(3 * MIB);
  const p = teamsPage({ chunk: (n) => (n === 2 ? "network" : n === 3 ? 503 : undefined) });
  await p.ready();
  const r = await attach(p, { thread: GROUP, text: "", files: [file("gros.pdf", bytes)], allow_files: true });
  assert.equal(r.ok, true);
  assert.equal(p.sent("GET", "uploadSession").length, 2); // deux reprises
  assert.deepEqual(p.driveFiles.get("gros.pdf")!.bytes, bytes);
  assert.deepEqual(p.sent("PUT", "uploadSession").map((c) => c.headers["Content-Range"].split("/")[0]), [
    `bytes 0-${CHUNK - 1}`, `bytes ${CHUNK}-${2 * CHUNK - 1}`, `bytes ${CHUNK}-${2 * CHUNK - 1}`, `bytes ${CHUNK}-${2 * CHUNK - 1}`, `bytes ${2 * CHUNK}-${bytes.length - 1}`,
  ]);
});

test("chatattach : texte, citation, mention, une image et un fichier dans UN message prouvé", async () => {
  const p = teamsPage();
  await p.ready();
  const r = await attach(p, {
    thread: GROUP,
    text: "@Ana Martin voici les deux",
    files: [file("plan.pdf", pdf()), file("photo.jpg", JPEG, "image/jpeg")],
    reply: { id: "1795777000001", sender: "Ana Martin", text: "Bonjour à tous" },
    mentions: ["Ana Martin"],
    allow_files: true,
  });
  assert.deepEqual([r.ok, r.images, r.files], [true, 1, 1]);
  assert.equal(p.posted().length, 1);
  const [body] = p.posted();
  assert.match(body.content, /^<blockquote itemscope itemtype="http:\/\/schema\.skype\.com\/Reply" itemid="1795777000001">/);
  assert.match(body.content, /<span itemscope itemtype="http:\/\/schema\.skype\.com\/Mention" itemid="0">Ana<\/span> <span[^>]*itemid="1">Martin<\/span> voici les deux<\/p><p><img /);
  assert.equal(JSON.parse(body.properties.mentions).length, 2);
  assert.equal(JSON.parse(body.properties.files)[0].fileName, "plan.pdf");
  assert.equal(body.amsreferences.length, 1);
  const seen = read(p.stored()[0]);
  assert.deepEqual([seen.text, seen.mentions, seen.images.length, seen.files.map((f: any) => f.name), seen.quote && seen.quote.sender],
    ["Ana Martin voici les deux", ["Ana Martin"], 1, ["plan.pdf"], "Ana Martin"]);
});

test("chatattach : refus locaux et vérifications avant écriture → rien ne part, aucune écriture", async () => {
  const cases: Array<[any, RegExp, Fail?]> = [
    [{ thread: "19:canal@thread.tacv2", text: "x", files: [file("a.png", PNG)] }, /canal/],
    [{ thread: "name:Ana", text: "x", files: [file("a.png", PNG)] }, /sans identifiant Teams/],
    [{ thread: GROUP, text: "x", files: [] }, /aucune pièce jointe/],
    [{ thread: GROUP, text: "x".repeat(28001), files: [file("a.png", PNG)] }, /trop long/],
    [{ thread: GROUP, text: "x", files: [file("../a.png", PNG)] }, /nom de fichier refusé/],
    // Fichiers par l'API coupés (défaut) : le message entier reste à la page, image comprise.
    [{ thread: GROUP, text: "x", files: [file("a.png", PNG), file("a.pdf", pdf())] }, /teams_web\.files_api/],
    [{ thread: GROUP, text: "x", files: [file("faux.png", pdf())] }, /teams_web\.files_api/],
    [{ thread: GROUP, text: "x", files: [file("a.pdf", pdf())], allow_files: "oui" }, /teams_web\.files_api/],
    [{ thread: GROUP, text: "@Zoé regarde", files: [file("a.png", PNG)], mentions: ["Zoé"] }, /n'est pas dans cette conversation/],
    [{ thread: GROUP, text: "", files: [file("a.png", PNG)], mentions: ["Ana Martin"] }, /mention sans texte/],
    [{ thread: GROUP, text: "x", files: [file("a.png", PNG)], reply: { id: "1795777000001", sender: "Ana Martin", text: "Autre texte" } }, /texte différent/],
    [{ thread: GROUP, text: "x", files: [file("a.png", PNG)] }, /stockage d'images de Teams inconnu/, { noAms: true }],
    [{ thread: GROUP, text: "x", files: [file("a.pdf", pdf())], allow_files: true }, /pas de jeton Graph/, { noGraphToken: true }],
  ];
  for (const [args, error, fail] of cases) {
    const p = teamsPage(fail || {});
    await p.ready();
    const r = await attach(p, args);
    assert.equal(r.ok, false, String(error));
    assert.equal(r.attempted, false, String(error));
    assert.match(r.error, error);
    assert.equal(p.calls.filter((c) => c.method !== "GET" && !c.url.includes("/authsvc/") && !c.url.includes("fetchShortProfile") && !c.url.includes("login.microsoftonline.com")).length, 0, String(error));
    assert.equal(p.stored().length, 0);
  }
});

test("chatattach : échec avant l'envoi → attempted:false, rien n'est envoyé, ce qui a été téléversé est supprimé", async () => {
  const both = () => [file("plan.pdf", pdf()), file("photo.png", PNG)];
  const cases: Array<[string, Fail, () => any[], RegExp, (p: ReturnType<typeof teamsPage>) => void]> = [
    ["création AMS refusée", { amsCreate: 403 }, () => [file("a.png", PNG)], /création refusée \(HTTP 403\)/, (p) => assert.equal(p.sent("DELETE", "/v1/objects/").length, 0)],
    ["contenu AMS refusé", { amsPut: 500 }, () => [file("a.png", PNG)], /contenu refusé \(HTTP 500\)/, (p) => {
      assert.equal(p.sent("PUT", "/content/imgpsh").length, 1); // un seul essai
      assert.equal(p.sent("DELETE", "/v1/objects/").length, 1);
      assert.equal(p.amsObjects.size, 0);
    }],
    ["recherche du nom refusée", { lookup: 500 }, () => [file("a.pdf", pdf())], /nom libre refusée \(HTTP 500\)/, (p) => assert.equal(p.sent("POST", "createUploadSession").length, 0)],
    ["session refusée", { session: 403 }, () => [file("a.pdf", pdf())], /téléversement refusé \(HTTP 403\)/, (p) => assert.equal(p.sent("PUT", "uploadSession").length, 0)],
    ["morceau refusé", { chunk: () => 403 }, () => [file("a.pdf", pdf())], /a refusé le fichier \(HTTP 403\)/, (p) => {
      assert.equal(p.sent("PUT", "uploadSession").length, 1);
      assert.equal(p.sent("DELETE", "uploadSession").length, 1); // session abandonnée
      assert.equal(p.sessions.size, 0);
    }],
    ["téléversement interrompu", { chunk: () => "network" }, () => [file("a.pdf", pdf())], /téléversement interrompu/, (p) => {
      assert.equal(p.sent("PUT", "uploadSession").length, 4); // 1 essai + 3 reprises, pas plus
      assert.equal(p.sessions.size, 0);
    }],
    ["fin de téléversement sans réponse", { finishSilently: true }, () => [file("a.pdf", pdf())], /téléversement interrompu|refusé le fichier/, (p) => {
      // Le fichier existait peut-être : retrouvé par son nom, à la même taille, il est supprimé.
      assert.equal(p.driveFiles.size, 0);
      assert.equal(p.sent("DELETE", "/me/drive/items/").length, 1);
    }],
    ["fichier illisible après téléversement", { item: 500 }, () => [file("a.pdf", pdf())], /fichier téléversé illisible \(HTTP 500\)/, (p) => assert.equal(p.driveFiles.size, 0)],
    ["partage refusé", { invite: 403 }, () => [file("a.pdf", pdf())], /partage du fichier refusé \(HTTP 403\)/, (p) => {
      assert.equal(p.invites.length, 1); // un seul essai
      assert.equal(p.driveFiles.size, 0);
    }],
    ["partage interdit par le locataire", { invite: { code: "sharingFailed", status: 400 } }, () => [file("a.pdf", pdf())], /sharingFailed/, (p) => assert.equal(p.driveFiles.size, 0)],
    ["la seconde pièce échoue", { amsCreate: 503 }, both, /création refusée \(HTTP 503\)/, (p) => {
      assert.equal(p.invites.length, 1); // le fichier était téléversé et partagé…
      assert.equal(p.driveFiles.size, 0); // …il est supprimé
    }],
    ["envoi refusé net (400) et absent à la relecture", { post: 400 }, both, /envoi refusé par le service de chat \(HTTP 400\)/, (p) => {
      assert.equal(p.sent("POST", "/messages").length, 1);
      assert.equal(p.driveFiles.size, 0);
      assert.equal(p.amsObjects.size, 0);
    }],
  ];
  for (const [label, fail, files, error, check] of cases) {
    const p = teamsPage(fail);
    await p.ready();
    const r = await attach(p, { thread: GROUP, text: "ci-joint", files: files(), allow_files: true });
    assert.equal(r.ok, false, label);
    assert.equal(r.attempted, false, label);
    assert.equal(r.uncertain, undefined, label);
    assert.match(r.error, error, label);
    assert.equal(r.orphans, undefined, label);
    assert.equal(p.stored().length, 0, label);
    if (!("post" in fail)) assert.equal(p.sent("POST", "/messages").length, 0, label);
    check(p);
  }
});

test("chatattach : suppression impossible après un échec → le reste est compté (orphans), la page prend le relais", async () => {
  const p = teamsPage({ invite: 403, driveDelete: 500 });
  await p.ready();
  const r = await attach(p, { thread: GROUP, text: "x", files: [file("a.pdf", pdf())], allow_files: true });
  assert.deepEqual([r.ok, r.attempted, r.orphans, r.stage], [false, false, 1, "share"]);
  const q = teamsPage({ post: 400, amsDelete: 405 });
  await q.ready();
  const s = await attach(q, { thread: GROUP, text: "x", files: [file("a.png", PNG)] });
  assert.deepEqual([s.ok, s.attempted, s.images_left, s.orphans], [false, false, 1, undefined]);
});

test("chatattach : envoi parti sans preuve → incertain, jamais rejoué, fichiers GARDÉS", async () => {
  for (const post of ["network", "lost", 500] as const) {
    const p = teamsPage({ post });
    await p.ready();
    const r = await attach(p, { thread: GROUP, text: "ci-joint", files: [file("plan.pdf", pdf()), file("photo.png", PNG)], allow_files: true });
    assert.deepEqual([r.ok, r.attempted, r.uncertain, r.stage], [false, true, true, "proof"], String(post));
    assert.match(r.error, /vérifie dans Teams avant de renvoyer/);
    assert.equal(p.sent("POST", "/messages").length, 1, String(post)); // un seul envoi
    assert.ok(p.sent("POST", "/messages")[0].url.startsWith("https://emea.ng.msg.teams.microsoft.com/"), "jamais l'adresse de secours");
    // Le message est peut-être parti : il ne doit pas pointer sur un fichier supprimé.
    assert.equal(p.calls.filter((c) => c.method === "DELETE").length, 0, String(post));
    assert.equal(p.driveFiles.size, 1);
    assert.equal(p.amsObjects.size, 1);
  }
});

test("chatattach : message parti mais pièce jointe absente à la relecture → incertain avec son id, rien supprimé", async () => {
  for (const strip of ["files", "images"] as const) {
    const p = teamsPage({ strip });
    await p.ready();
    const r = await attach(p, { thread: GROUP, text: "ci-joint", files: [file("plan.pdf", pdf()), file("photo.png", PNG)], allow_files: true });
    assert.deepEqual([r.ok, r.attempted, r.uncertain, r.id], [false, true, true, p.stored()[0].id], strip);
    assert.match(r.error, /pièce jointe absente à la relecture/);
    assert.equal(p.sent("POST", "/messages").length, 1);
    assert.equal(p.calls.filter((c) => c.method === "DELETE").length, 0);
  }
});

test("chatattach et son auto-test sont des opérations API pures, jamais bloquées par un appel en cours", () => {
  const blocks = /const CALL_BLOCKS = new Set\(\[([^\]]*)\]\)/.exec(BRIDGE)![1];
  assert.ok(!/chatattach/.test(blocks));
  assert.match(BRIDGE, /op === ops\.chatattach \|\| op === ops\.chatattachtest \|\|/);
  assert.ok(BRIDGE.indexOf("op === ops.chatattach ||") > BRIDGE.indexOf("const graphOnly ="));
});

test("les appels des pièces jointes échappent à la capture réseau : ni nom de fichier, ni jeton retenu", async () => {
  const p = teamsPage();
  await p.ready();
  const files = [file("secret-budget.pdf", pdf()), file("photo.png", PNG)];
  assert.equal((await attach(p, { thread: GROUP, text: "x", files, allow_files: true })).ok, true);
  assert.deepEqual(files.map((f) => f.data), [null, null]); // le contenu base64 est relâché une fois décodé
  const capture = (await p.run("diagnose")).result.api_capture;
  const seen = JSON.stringify(capture);
  for (const s of ["secret-budget", "Chat%20Files", "createUploadSession", "/invite", "/v1/objects", "uploadSession"]) assert.ok(!seen.includes(s), s);
});

test("diagnose : des comptes et le dernier essai, rien d'autre", async () => {
  const p = teamsPage({ invite: 403, driveDelete: 500 });
  await p.ready();
  await attach(p, { thread: GROUP, text: "x", files: [file("a.png", PNG)] });
  await attach(p, { thread: GROUP, text: "x", files: [file("a.pdf", pdf())], allow_files: true });
  await attach(p, { thread: GROUP, text: "x", files: [] });
  const d = (await p.run("diagnose")).result.attach;
  assert.deepEqual({ ...d, last: { ...d.last, at: 0 } }, { sent: 1, not_sent: 2, uncertain: 0, orphans: 1, last: { result: "not_sent", stage: "check", images: 0, files: 0, at: 0 } });
});

// --- Auto-test ---------------------------------------------------------------------------------
test("chatattachtest : tout le chemin dans la conversation avec soi-même seulement, puis ménage ; structure seulement", async () => {
  const p = teamsPage();
  await p.ready();
  const r = (await p.run("chatattachtest", { parts: "all", thread: GROUP })).result; // `thread` est ignoré
  assert.equal(r.ok, true);
  assert.deepEqual([r.parts, r.conversation, r.result, r.stage], ["all", "notes", "ok", "ok"]);
  assert.deepEqual(r.upload, { image: { create: 201, content: 201 }, file: { lookup: 404, session: 200, chunks: 1, item: 200, share: 0 } });
  assert.deepEqual(r.message, { status: 201, proven: true });
  assert.deepEqual(r.reader, { images: { written: 1, read: 1, same: true }, files: { written: 1, read: 1, same_name: true, same_url: true }, text: true });
  assert.deepEqual(r.diff, { missing: [], added: [], changed: [] });
  assert.equal(r.written.files_encoding, "json");
  assert.deepEqual(r.stored.img, ["alt", "itemid", "itemscope", "itemtype", "src"]);
  assert.ok("fileName" in r.stored.files.item && "objectUrl" in r.stored.files.item);
  assert.deepEqual(r.cleanup, { message: true, file: true, image: true });
  // Jamais une autre conversation que la sienne, jamais un partage.
  const writes = p.calls.filter((c) => c.method !== "GET" && c.url.includes("/v1/users/ME/conversations/"));
  assert.ok(writes.length === 2 && writes.every((c) => c.url.includes("/conversations/48%3Anotes/messages")));
  assert.deepEqual(JSON.parse(p.sent("POST", "/v1/objects")[0].body).permissions, { [NOTES]: ["read"] });
  assert.equal(p.invites.length, 0);
  // Rien ne reste : message supprimé, fichier et image supprimés.
  assert.ok(p.stored()[0].properties.deletetime);
  assert.equal(p.driveFiles.size, 0);
  assert.equal(p.amsObjects.size, 0);
  // Ni nom de fichier, ni texte du message, ni identifiant dans le rapport.
  const text = JSON.stringify(r);
  for (const s of ["trame-autotest", "auto-test des", p.stored()[0].id, p.stored()[0].clientmessageid, ME_GUID]) assert.ok(!text.includes(s), s);
});

test("chatattachtest : image seule ou fichier seul", async () => {
  const p = teamsPage({ noGraphToken: true });
  await p.ready();
  const image = (await p.run("chatattachtest", { parts: "image" })).result;
  assert.deepEqual([image.ok, image.parts, Object.keys(image.upload), image.cleanup], [true, "image", ["image"], { message: true, file: null, image: true }]);
  // Sans jeton Graph, l'essai du fichier s'arrête avant tout téléversement et le dit.
  const both = (await p.run("chatattachtest", {})).result;
  assert.deepEqual([both.ok, both.parts, both.result, both.stage, both.upload], [false, "all", "not_sent", "token", {}]);
  assert.equal(p.posted().length, 1);
  const q = teamsPage();
  await q.ready();
  const only = (await q.run("chatattachtest", { parts: "file" })).result;
  assert.deepEqual([only.ok, Object.keys(only.upload), only.cleanup], [true, ["file"], { message: true, file: true, image: null }]);
});

test("chatattachtest : le service ne garde pas properties.files → l'écart est nommé, et le ménage est fait quand même", async () => {
  const p = teamsPage({ strip: "files" });
  await p.ready();
  const r = (await p.run("chatattachtest", {})).result;
  assert.deepEqual([r.ok, r.result, r.stage], [false, "uncertain", "proof"]);
  assert.deepEqual(r.message, { status: 201, proven: false });
  assert.ok(r.diff.missing.includes("properties.files") && r.diff.missing.includes("files[].fileName"));
  assert.ok(r.diff.changed.includes("files_encoding"));
  assert.deepEqual(r.reader.files, { written: 1, read: 0, same_name: false, same_url: false });
  assert.deepEqual(r.cleanup, { message: true, file: true, image: true });
  assert.equal(p.driveFiles.size, 0);
  assert.equal(p.amsObjects.size, 0);
});

test("chatattachtest : échec avant l'envoi → étape et statut, ménage fait par l'envoi", async () => {
  const p = teamsPage({ session: 403 });
  await p.ready();
  const r = (await p.run("chatattachtest", { parts: "file" })).result;
  assert.deepEqual([r.ok, r.result, r.stage, r.upload.file.session, r.message], [false, "not_sent", "upload", 403, { status: 0, proven: false }]);
  assert.deepEqual(r.cleanup, { message: null, file: true, image: null });
  assert.equal(p.posted().length, 0);
});
