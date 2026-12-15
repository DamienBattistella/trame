// Voie B (Outlook web) : déposer et envoyer une réponse par l'API REST d'Outlook, avec le jeton
// qu'Outlook a posé. Même contrat que la voie A : cible vérifiée, brouillon relu, destinataires
// comparés à ceux confirmés, envoi prouvé dans Éléments envoyés, jamais rejoué.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../src-tauri/outlook-bridge.js", import.meta.url), "utf8");
const MID = "AAMk00001";
const CONV = "AAQkCONV0001";
const DRAFT = "AAMkDRAFT01";

const b64url = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (scp: string) => `${b64url({ alg: "none" })}.${b64url({ scp, upn: "SECRET-UPN" })}.SIG`;

type Call = { url: string; method: string; body: any; hasBody: boolean; auth: string };

/** Une page Outlook web où Outlook a déjà posé son jeton, et un faux serveur REST. */
const page = async (token: string, opts: { to?: string[]; sentAfter?: boolean; sendStatus?: number } = {}) => {
  const timers: Function[] = [];
  const ctx: any = {
    location: { hostname: "outlook.cloud.microsoft", origin: "https://outlook.cloud.microsoft", pathname: "/mail/" },
    URL,
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    Request: class {},
    XMLHttpRequest: class {},
    // Les attentes de la preuve d'envoi passent tout de suite ; le relevé périodique jamais.
    setTimeout: (f: Function, ms: number) => (ms >= 5000 ? timers.push(f) : f()),
    setInterval: () => 0,
    fetch: async () => ({ status: 200, headers: { get: () => "" }, text: async () => "{}" }),
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.createContext(ctx);
  vm.runInContext(BRIDGE, ctx);
  await ctx.window.fetch("https://outlook.cloud.microsoft/api/beta/me/mailFolders/inbox", {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "x-anchormailbox": "SMTP:moi@ex.fr" },
  });
  const calls: Call[] = [];
  let body = "";
  let isDraft = true;
  const files: string[] = [];
  const to = (opts.to ?? ["ana@ex.fr"]).map((a) => ({ EmailAddress: { Name: a.split("@")[0], Address: a } }));
  ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    calls.push({ url: u, method, body: init && init.body ? JSON.parse(init.body) : null, hasBody: Boolean(init && "body" in init), auth: init?.headers?.Authorization });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => (o == null ? "" : JSON.stringify(o)) });
    if (u.endsWith(`/messages/${MID}?$select=Id,ConversationId,IsRead`)) return json({ Id: MID, ConversationId: CONV, IsRead: true });
    if (u.endsWith(`/messages/${DRAFT}?$select=Id,ConversationId,IsDraft`)) return json({ Id: DRAFT, ConversationId: CONV, IsDraft: isDraft });
    if (u.endsWith(`/messages/${MID}?$select=Id,ConversationId,IsDraft`)) return json({ Id: MID, ConversationId: CONV, IsDraft: false });
    if (method === "DELETE" && u.includes(`/messages/${DRAFT}/attachments/`)) {
      const aid = u.split("/attachments/")[1];
      const idx = files.findIndex((f) => f === aid || aid === "ATT000001");
      if (idx >= 0) files.splice(idx, 1);
      return json(null, 204);
    }
    if (/\/messages\/AAMk00001\/createreply(all)?$/.test(u)) return json({ Id: DRAFT, Body: { ContentType: "HTML", Content: "<html><body><div>Signature</div><hr>Citation</body></html>" } }, 201);
    if (method === "PATCH" && u.endsWith(`/messages/${DRAFT}`)) {
      body = JSON.parse(init.body).Body.Content;
      return json({});
    }
    if (method === "POST" && u.endsWith(`/messages/${DRAFT}/attachments`)) {
      files.push(JSON.parse(init.body).Name);
      return json({ Id: "ATT1" }, 201);
    }
    if (u.includes(`/messages/${DRAFT}/attachments?`)) return json({ value: files.map((n, i) => ({ Id: `ATT00000${i + 1}`, Name: n, ContentType: "application/pdf", Size: 10, IsInline: false })) });
    if (u.includes(`/messages/${DRAFT}?$select=Id,IsDraft,BodyPreview`))
      return json({ Id: DRAFT, IsDraft: isDraft, BodyPreview: body.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), WebLink: "https://outlook.office365.com/owa/?ItemID=X", ToRecipients: to, CcRecipients: [] });
    if (u.includes("/mailFolders/sentitems/messages")) return json({ value: isDraft || !opts.sentAfter ? [{ Id: "OLD" }] : [{ Id: "OLD" }, { Id: "NEW" }] });
    if (method === "POST" && u.endsWith(`/messages/${DRAFT}/send`)) {
      if ((opts.sendStatus ?? 202) < 300) isDraft = false;
      return json(null, opts.sendStatus ?? 202);
    }
    return json({ value: [] });
  };
  return { ops: ctx.window.__trameOutlookOps, calls, draftBody: () => body };
};

const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");

test("voie B, brouillon : createreply, texte échappé en tête du corps préparé, citation gardée, signé Outlook", async () => {
  const p = await page(jwt("Mail.ReadWrite"));
  const r = await p.ops.mailgesture({ action: "draft", id: MID, conversationId: CONV, text: "Merci Ana,\n\n<b>Damien</b>" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(p.calls.find((c) => c.method === "POST")!.url, /\/api\/beta\/me\/messages\/AAMk00001\/createreply$/);
  assert.equal(p.draftBody(), "<html><body><div><p>Merci Ana,</p><p>&lt;b&gt;Damien&lt;/b&gt;</p></div><div>Signature</div><hr>Citation</body></html>");
  assert.equal(r.web_link, "https://outlook.office365.com/owa/?ItemID=X");
  assert.equal(r.to[0].address, "ana@ex.fr");
  assert.ok(p.calls.every((c) => c.auth === `Bearer ${jwt("Mail.ReadWrite")}`));
  assert.ok(!p.calls.some((c) => c.url.endsWith("/send")), "un brouillon ne part jamais");
  assert.ok(!/SECRET|Bearer/.test(JSON.stringify(r)), "le jeton a fuité");
});

test("voie B, brouillon à tous avec fichier : createreplyall, fichier joint puis relu sur le brouillon", async () => {
  const p = await page(jwt("Mail.ReadWrite"));
  const data = Buffer.from("%PDF-1.4 devis").toString("base64");
  const r = await p.ops.mailgesture({ action: "draft", id: MID, conversationId: CONV, text: "Ci-joint", all: true, files: [{ name: "Devis.pdf", type: "application/pdf", data }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(p.calls.some((c) => c.url.endsWith("/createreplyall")));
  const att = p.calls.find((c) => c.method === "POST" && c.url.endsWith("/attachments"))!;
  assert.equal(att.body["@odata.type"], "#Microsoft.OutlookServices.FileAttachment");
  assert.equal(att.body.Name, "Devis.pdf");
  assert.equal(att.body.ContentBytes, data);
  assert.equal(JSON.stringify(r.files), JSON.stringify(["Devis.pdf"]));
});

test("voie B, fichier de plus de 3 Mo : refusé avant tout appel", async () => {
  const p = await page(jwt("Mail.ReadWrite Mail.Send"));
  const data = Buffer.alloc(3 * 1024 * 1024 + 1, 1).toString("base64");
  const r = await p.ops.mailgesture({ action: "draft", id: MID, conversationId: CONV, text: "Ci-joint", files: [{ name: "Gros.pdf", type: "application/pdf", data }] });
  assert.equal(r.ok, false);
  assert.match(r.error, /Gros\.pdf.*3 Mo/);
  assert.equal(p.calls.length, 0);
});

test("voie B, envoi : sans Mail.Send dans le jeton (ou jeton opaque), refus net et rien d'écrit", async () => {
  for (const token of [jwt("Mail.ReadWrite"), "OPAQUE-TOKEN"]) {
    const p = await page(token);
    const r = await p.ops.mailgesture({ action: "send", id: MID, conversationId: CONV, text: "Ok", expect: ["ana@ex.fr"] });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "forbidden");
    assert.equal(p.calls.length, 0);
    assert.equal(p.ops.mailready().can_send, false);
  }
});

test("voie B, envoi : destinataires confirmés, /send sans corps, prouvé par un nouveau mail dans Éléments envoyés", async () => {
  const p = await page(jwt("Mail.ReadWrite Mail.Send"), { sentAfter: true });
  assert.equal(p.ops.mailready().can_send, true);
  const r = await p.ops.mailgesture({ action: "send", id: MID, conversationId: CONV, text: "Ok pour moi", expect: ["ana@ex.fr"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sent, true);
  const send = p.calls.filter((c) => c.url.endsWith("/send"));
  assert.equal(send.length, 1, "envoyé une seule fois");
  assert.equal(send[0].hasBody, false);
  // Le relevé d'Éléments envoyés est fait AVANT l'envoi, filtré sur la conversation.
  const i = p.calls.indexOf(send[0]);
  assert.ok(p.calls.slice(0, i).some((c) => c.url.includes(`/mailFolders/sentitems/messages?$filter=ConversationId eq '${CONV}'`)));
});

test("voie B, envoi : Outlook vise d'autres destinataires que ceux confirmés, rien ne part", async () => {
  const p = await page(jwt("Mail.Send"), { to: ["ana@ex.fr", "liste@ex.fr"] });
  const r = await p.ops.mailgesture({ action: "send", id: MID, conversationId: CONV, text: "Ok", expect: ["ana@ex.fr"] });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "recipients_changed");
  assert.equal(r.draft_left, true);
  assert.ok(!p.calls.some((c) => c.url.endsWith("/send")));
});

test("voie B, envoi : envoyé mais pas vu dans Éléments envoyés, « incertain », jamais rejoué", async () => {
  const p = await page(jwt("Mail.Send"), { sentAfter: false });
  const r = await p.ops.mailgesture({ action: "send", id: MID, conversationId: CONV, text: "Ok", expect: ["ana@ex.fr"] });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "uncertain");
  assert.equal(p.calls.filter((c) => c.url.endsWith("/send")).length, 1);
});

test("voie B, envoi refusé (4xx) : rien n'est parti, le brouillon reste", async () => {
  const p = await page(jwt("Mail.Send"), { sendStatus: 403 });
  const r = await p.ops.mailgesture({ action: "send", id: MID, conversationId: CONV, text: "Ok", expect: ["ana@ex.fr"] });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "forbidden");
  assert.equal(r.draft_left, true);
});

test("voie B : un mail d'une autre conversation n'est pas touché", async () => {
  const p = await page(jwt("Mail.Send"));
  const r = await p.ops.mailgesture({ action: "draft", id: MID, conversationId: "AAQkOTHER001", text: "Ok" });
  assert.equal(r.ok, false);
  assert.equal(writes(p.calls).length, 0);
});

test("voie B, maildraftattachment : ajoute puis retire une pièce jointe sur un brouillon vérifié", async () => {
  const p = await page(jwt("Mail.ReadWrite"));
  const data = Buffer.from("%PDF-1.4 annexe").toString("base64");
  const added = await p.ops.maildraftattachment({ action: "add", id: DRAFT, conversationId: CONV, files: [{ name: "Annexe.pdf", type: "application/pdf", data }] });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.draft_id, DRAFT);
  assert.equal(added.files.length, 1);
  assert.equal(added.files[0].name, "Annexe.pdf");
  const removed = await p.ops.maildraftattachment({ action: "remove", id: DRAFT, conversationId: CONV, attachmentId: "ATT000001" });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.removed, "ATT000001");
  assert.equal(removed.files.length, 0);
});

test("voie B, maildraftattachment : refusé si le message n'est pas un brouillon", async () => {
  const p = await page(jwt("Mail.ReadWrite"));
  const data = Buffer.from("abc").toString("base64");
  const res = await p.ops.maildraftattachment({ action: "add", id: MID, conversationId: CONV, files: [{ name: "Note.txt", type: "text/plain", data }] });
  assert.equal(res.ok, false);
  assert.match(res.error, /pas un brouillon/);
  assert.equal(writes(p.calls).length, 0);
});
