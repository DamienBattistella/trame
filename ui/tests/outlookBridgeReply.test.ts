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

type Call = { url: string; method: string; body: any; hasBody: boolean; auth: string; etag?: string };

/** Une page Outlook web où Outlook a déjà posé son jeton, et un faux serveur REST. */
const page = async (token: string, opts: { to?: string[]; sentAfter?: boolean; sendStatus?: number; existing?: Record<string, any>; signature?: string } = {}) => {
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
  let changeKey = "v1";
  const files: { id: string; name: string }[] = [];
  let attached = 0;
  const to = (opts.to ?? ["ana@ex.fr"]).map((a) => ({ EmailAddress: { Name: a.split("@")[0], Address: a } }));
  const existing = opts.existing;
  let moved = false;
  ctx.fetch = async (url: string, init: any) => {
    const method = (init && init.method) || "GET";
    const u = decodeURIComponent(url);
    calls.push({ url: u, method, body: init && init.body ? JSON.parse(init.body) : null, hasBody: Boolean(init && "body" in init), auth: init?.headers?.Authorization, etag: init?.headers?.["If-Match"] });
    const json = (o: any, status = 200) => ({ status, ok: status < 300, headers: { get: () => "application/json" }, text: async () => (o == null ? "" : JSON.stringify(o)) });
    if (existing) {
      if (u.endsWith("/mailFolders/drafts?$select=Id")) return json({ Id: "DraftFolder" });
      if (u.endsWith("/mailFolders/deleteditems?$select=Id")) return json({ Id: "TrashFolder" });
      if (u.includes(`/messages/${DRAFT}?$select=Id,ConversationId,ParentFolderId`)) return json(existing);
      if (u.endsWith(`/messages/${DRAFT}?$select=Id,IsDraft`) && !existing.IsDraft) return json({}, 404);
      if (method === "POST" && u.endsWith("/me/messages")) {
        Object.assign(existing, JSON.parse(init.body));
        return json(existing, 201);
      }
      if (method === "GET" && u.includes(`/messages/${DRAFT}/attachments/`))
        return json({ "@odata.type": "#Microsoft.OutlookServices.FileAttachment", ContentType: "application/pdf", ContentBytes: "JVBERg==" });
      if (method === "PATCH" && u.endsWith(`/messages/${DRAFT}`)) {
        if (JSON.parse(init.body).Subject) existing.ConversationId = "AAQkCONV0002"; // un autre objet, une autre conversation
        Object.assign(existing, JSON.parse(init.body));
        existing["@odata.etag"] = 'W/"v2"';
        return json(existing);
      }
      if (method === "POST" && u.endsWith(`/messages/${DRAFT}/move`)) {
        moved = true;
        existing.ParentFolderId = JSON.parse(init.body).DestinationId;
        return json({ Id: "AAMkMOVED01", ParentFolderId: existing.ParentFolderId });
      }
      if (method === "POST" && u.endsWith(`/messages/${DRAFT}/send`)) {
        if ((opts.sendStatus ?? 202) < 300) existing.IsDraft = false;
        return json(null, opts.sendStatus ?? 202);
      }
      if (u.includes("/mailFolders/sentitems/messages"))
        return json({ value: existing.IsDraft || moved || !opts.sentAfter ? [] : [{ ...existing, Id: "AAMkSENT01" }] });
    }
    if (u.endsWith(`/messages/${MID}?$select=Id,ConversationId,IsRead`)) return json({ Id: MID, ConversationId: CONV, IsRead: true });
    if (u.endsWith(`/messages/${DRAFT}?$select=Id,ConversationId,IsDraft,ChangeKey`))
      return json({ Id: DRAFT, ConversationId: CONV, IsDraft: isDraft, ChangeKey: changeKey, "@odata.etag": `W/"${changeKey}"` });
    if (method === "DELETE" && u.endsWith(`/messages/${DRAFT}`)) {
      isDraft = false;
      return json(null, 204);
    }
    if (u.endsWith(`/messages/${DRAFT}?$select=Id,ConversationId,IsDraft`)) return json({ Id: DRAFT, ConversationId: CONV, IsDraft: isDraft });
    if (u.endsWith(`/messages/${MID}?$select=Id,ConversationId,IsDraft`)) return json({ Id: MID, ConversationId: CONV, IsDraft: false });
    if (method === "DELETE" && u.includes(`/messages/${DRAFT}/attachments/`)) {
      const aid = u.split("/attachments/")[1];
      const idx = files.findIndex((f) => f.id === aid);
      if (idx >= 0) files.splice(idx, 1);
      return json(null, 204);
    }
    if (/\/messages\/AAMk00001\/createreply(all)?$/.test(u)) return json({ Id: DRAFT, Body: { ContentType: "HTML", Content: `<html><body>${opts.signature ?? "<div>Signature</div>"}<hr>Citation</body></html>` } }, 201);
    if (method === "PATCH" && u.endsWith(`/messages/${DRAFT}`)) {
      body = JSON.parse(init.body).Body.Content;
      return json({});
    }
    if (method === "POST" && u.endsWith(`/messages/${DRAFT}/attachments`)) {
      files.push({ id: `ATT00000${++attached}`, name: JSON.parse(init.body).Name });
      return json({ Id: "ATT1" }, 201);
    }
    if (opts.signature && u.endsWith(`/messages/${DRAFT}/attachments/LOGO00001`))
      return json({ ContentBytes: "aW1hZ2U=" });
    if (opts.signature && u.includes(`/messages/${DRAFT}/attachments?`))
      return json({ value: [{ Id: "LOGO00001", ContentId: "logo@ex.fr", ContentType: "image/png", Size: 5, IsInline: true }] });
    if (u.includes(`/messages/${DRAFT}/attachments?`)) return json({ value: files.map((f) => ({ Id: f.id, Name: f.name, ContentType: "application/pdf", Size: 10, IsInline: false })) });
    if (u.includes(`/messages/${DRAFT}?$select=Id,IsDraft,BodyPreview`))
      return json({ Id: DRAFT, IsDraft: isDraft, ConversationId: CONV, ChangeKey: changeKey, "@odata.etag": `W/"${changeKey}"`, BccRecipients: [], Body: { Content: body }, BodyPreview: body.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), WebLink: "https://outlook.office365.com/owa/?ItemID=X", ToRecipients: to, CcRecipients: [] });
    if (u.includes("/mailFolders/sentitems/messages")) return json({ value: isDraft || !opts.sentAfter ? [{ Id: "OLD" }] : [{ Id: "OLD" }, { Id: "NEW" }] });
    if (method === "POST" && u.endsWith(`/messages/${DRAFT}/send`)) {
      if ((opts.sendStatus ?? 202) < 300) isDraft = false;
      return json(null, opts.sendStatus ?? 202);
    }
    return json({ value: [] });
  };
  return { ops: ctx.window.__trameOutlookOps, calls, draftBody: () => body, changeDraft: () => { changeKey = "v2"; } };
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

const previewArgs = { id: MID, conversationId: CONV, expect: ["ana@ex.fr"] };

test("voie B : le HTML relu avec la signature est celui du seul brouillon envoyé", async () => {
  const signature = '<div>Signature <img src="cid:logo@ex.fr"></div>';
  const p = await page(jwt("Mail.ReadWrite Mail.Send"), { sentAfter: true, signature });
  const rich = "<p><strong>Bonjour Ana</strong></p>";
  const preview = await p.ops.mailgesture({
    ...previewArgs, action: "preview", text: "Bonjour Ana", renderedHtml: rich, signature: "Camille\r\nR&D <Support>",
  });
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.body_html, p.draftBody());
  assert.ok(preview.body_html.includes(`${rich}<div id="Signature"><p>Camille<br>R&amp;D &lt;Support&gt;</p></div>${signature}<hr>Citation`));
  assert.equal(preview.images["logo@ex.fr"], "data:image/png;base64,aW1hZ2U=");
  assert.ok(!p.calls.some((c) => c.url.endsWith("/send")));

  const sent = await p.ops.mailgesture({ ...previewArgs, action: "send", previewId: preview.draft_id });
  assert.equal(sent.sent, true, sent.error);
  assert.equal(p.calls.filter((c) => c.url.endsWith("/createreply")).length, 1);
  assert.equal(p.calls.filter((c) => c.method === "PATCH").length, 1);
  assert.equal(p.calls.find((c) => c.url.endsWith("/send"))?.etag, 'W/"v1"');
});

test("voie B : un brouillon modifié depuis l’aperçu ne part pas", async () => {
  const p = await page(jwt("Mail.ReadWrite Mail.Send"));
  const preview = await p.ops.mailgesture({ ...previewArgs, action: "preview", text: "Bonjour Ana" });
  assert.equal(preview.ok, true, preview.error);
  p.changeDraft();
  const result = await p.ops.mailgesture({ ...previewArgs, action: "send", previewId: preview.draft_id });
  assert.equal(result.reason, "preview_changed");
  assert.ok(!p.calls.some((c) => c.url.endsWith("/send")));
});

test("voie B : annuler retire le brouillon préparé et invalide l’aperçu", async () => {
  const p = await page(jwt("Mail.ReadWrite Mail.Send"));
  const preview = await p.ops.mailgesture({ ...previewArgs, action: "preview", text: "Bonjour Ana" });
  assert.equal(preview.ok, true, preview.error);
  const cancel = await p.ops.mailgesture({ ...previewArgs, action: "cancel_preview", previewId: preview.draft_id });
  assert.equal(cancel.ok, true, cancel.error);
  assert.equal(p.calls.find((c) => c.method === "DELETE")?.etag, 'W/"v1"');
  const sent = await p.ops.mailgesture({ ...previewArgs, action: "send", previewId: preview.draft_id });
  assert.equal(sent.reason, "preview_changed");
  assert.ok(!p.calls.some((c) => c.url.endsWith("/send")));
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

const draftPerson = (address: string) => ({ EmailAddress: { Address: address } });
const savedDraft = (overrides = {}) => ({
  Id: DRAFT, ConversationId: CONV, ParentFolderId: "DraftFolder", IsDraft: true, "@odata.etag": 'W/"v1"',
  Subject: "Devis", BodyPreview: "Merci Ana", ToRecipients: [draftPerson("ana@ex.fr")],
  CcRecipients: [draftPerson("leo@ex.fr")], BccRecipients: [draftPerson("inconnu@ex.fr")],
  InternetMessageId: "<draft@ex.fr>", HasAttachments: true, ...overrides,
});
const draftTarget = { id: DRAFT, conversationId: CONV };

test("brouillon existant : l’ajout en copie est vérifié et préserve le reste du message", async () => {
  const p = await page(jwt("Mail.ReadWrite"), { existing: savedDraft() });
  const result = await p.ops.maildraft({ ...draftTarget, action: "add_cc", cc: ["Gilles@ex.fr", "gilles@ex.fr", "ANA@ex.fr"] });
  assert.equal(result.added, 1);
  assert.deepEqual(writes(p.calls).map((w) => [w.method, w.etag, w.body]), [
    ["PATCH", 'W/"v1"', { CcRecipients: [draftPerson("leo@ex.fr"), draftPerson("Gilles@ex.fr")] }],
  ]);
  assert.equal((await p.ops.maildraft({ ...draftTarget, action: "add_cc", cc: ["gilles@ex.fr"] })).added, 0);
  assert.equal(writes(p.calls).length, 1);
});

test("suppression : seul un brouillon du fil dans le dossier Brouillons peut être déplacé", async () => {
  const p = await page(jwt("Mail.ReadWrite"), { existing: savedDraft() });
  assert.equal((await p.ops.maildraft({ ...draftTarget, conversationId: "autreConv000", action: "delete" })).ok, false);
  assert.equal(writes(p.calls).length, 0);
  assert.equal((await p.ops.maildraft({ ...draftTarget, action: "delete" })).deleted, true);
  assert.deepEqual(writes(p.calls).map((w) => [w.method, w.body]), [["POST", { DestinationId: "TrashFolder" }]]);
  assert.equal((await p.ops.maildraft({ ...draftTarget, action: "delete" })).ok, false);
  assert.equal(writes(p.calls).length, 1);
});

test("un message envoyé ou privé ne peut pas être modifié comme un brouillon", async () => {
  for (const existing of [
    savedDraft({ IsDraft: false }),
    savedDraft({ SingleValueExtendedProperties: [{ PropertyId: "Integer 0x36", Value: "2" }] }),
  ]) {
    const p = await page(jwt("Mail.ReadWrite Mail.Send"), { existing });
    assert.equal((await p.ops.maildraft({ ...draftTarget, action: "delete" })).ok, false);
    assert.deepEqual(writes(p.calls), []);
  }
});

test("envoi du brouillon existant : version vérifiée et une seule tentative pour le bon identifiant", async () => {
  const existing = savedDraft();
  const p = await page(jwt("Mail.ReadWrite Mail.Send"), { existing, sentAfter: true });
  const snapshot = await p.ops.maildraft({ ...draftTarget, action: "read" });
  assert.equal(snapshot.bcc[0].address, "inconnu@ex.fr");
  existing["@odata.etag"] = 'W/"v2"';
  assert.equal((await p.ops.maildraft({ ...draftTarget, action: "send", revision: snapshot.revision })).ok, false);
  assert.equal(writes(p.calls).length, 0);
  const updated = await p.ops.maildraft({ ...draftTarget, action: "read" });
  assert.equal((await p.ops.maildraft({ ...draftTarget, action: "send", revision: updated.revision })).sent, true);
  assert.deepEqual(writes(p.calls).map((w) => [w.method, w.etag, w.url.split("/").slice(-2)]), [
    ["POST", 'W/"v2"', [DRAFT, "send"]],
  ]);
});

test("envoi du brouillon existant : droit manquant ou preuve d’envoi absente", async () => {
  const blocked = await page(jwt("Mail.ReadWrite"), { existing: savedDraft() });
  const send = { ...draftTarget, action: "send", revision: 'W/"v1"' };
  assert.equal((await blocked.ops.maildraft(send)).reason, "forbidden");
  assert.deepEqual(writes(blocked.calls), []);

  const unknown = await page(jwt("Mail.ReadWrite Mail.Send"), { existing: savedDraft(), sendStatus: 500 });
  assert.equal((await unknown.ops.maildraft(send)).reason, "uncertain");
  assert.equal(writes(unknown.calls).length, 1);
});

test("brouillon existant : destinataires et objet remplacés, le reste intact, version vérifiée", async () => {
  const existing: any = savedDraft();
  const p = await page(jwt("Mail.ReadWrite"), { existing });
  const update = { ...draftTarget, action: "update", revision: 'W/"v1"' };
  const r = await p.ops.maildraft({ ...update, to: ["ana@ex.fr", "LEO@ex.fr", "neuf@ex.fr"], cc: [], subject: "Relecture" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.conversation_id, r.subject, r.revision], ["AAQkCONV0002", "Relecture", 'W/"v2"']);
  assert.deepEqual(writes(p.calls).map((w) => [w.method, w.etag, w.body]), [["PATCH", 'W/"v1"', {
    Subject: "Relecture", CcRecipients: [], ToRecipients: [draftPerson("ana@ex.fr"), draftPerson("leo@ex.fr"), draftPerson("neuf@ex.fr")],
  }]]);
  const stale = await p.ops.maildraft({ ...update, conversationId: "AAQkCONV0002", bodyHtml: "<p>x</p>" });
  assert.equal(stale.reason, "recipients_changed");
  assert.equal((await p.ops.maildraft({ ...update, conversationId: "AAQkCONV0002", revision: "", to: ["illisible"] })).ok, false);
  assert.equal(writes(p.calls).length, 1);
});

test("brouillon existant : ouvert avec son corps entier, sans droit d'envoi", async () => {
  const p = await page(jwt("Mail.ReadWrite"), { existing: savedDraft({ Body: { ContentType: "HTML", Content: "<p>Merci</p>" } }) });
  const r = await p.ops.maildraft({ ...draftTarget, action: "open" });
  assert.deepEqual([r.ok, r.body_html, r.bcc[0].address, r.revision], [true, "<p>Merci</p>", "inconnu@ex.fr", 'W/"v1"']);
  assert.equal(writes(p.calls).length, 0);
});

test("nouveau mail : déposé dans Brouillons avec ses fichiers, jamais envoyé", async () => {
  const p = await page(jwt("Mail.ReadWrite"), { existing: savedDraft() });
  const file = { name: "Doc.pdf", type: "application/pdf", data: "JVBERg==" };
  const mail = { action: "create", to: ["ana@ex.fr"], cc: ["leo@ex.fr"], subject: "Relecture", bodyHtml: "<p>Bonjour</p>" };
  const r = await p.ops.maildraft({ ...mail, files: [file] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.draft_id, r.files[0].name], [DRAFT, "Doc.pdf"]);
  assert.deepEqual(writes(p.calls).map((w) => w.url.split("/me/")[1]), ["messages", `messages/${DRAFT}/attachments`]);
  assert.equal((await p.ops.maildraft({ ...mail, to: ["illisible"] })).ok, false);
  assert.equal(writes(p.calls).length, 2);
});

test("pièce jointe : renommée en gardant son contenu, l'ancienne retirée après la nouvelle", async () => {
  const p = await page(jwt("Mail.ReadWrite"), { existing: savedDraft() });
  await p.ops.maildraftattachment({ ...draftTarget, action: "add", files: [{ name: "v1.pdf", type: "application/pdf", data: "JVBERg==" }] });
  const r = await p.ops.maildraftattachment({ ...draftTarget, action: "replace", attachmentId: "ATT000001", name: "Final.pdf" });
  assert.equal(r.removed, "ATT000001", JSON.stringify(r));
  const [, added, removed] = writes(p.calls);
  assert.deepEqual([added.method, added.body.Name, added.body.ContentBytes, removed.method], ["POST", "Final.pdf", "JVBERg==", "DELETE"]);
});
