// node --test tests/ : un document partagé dans une discussion, ce qu'un clic en fait et
// l'adresse qui part dans le navigateur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserUrl, fileKind } from "../src/lib/attachments.ts";

test("le navigateur reçoit le lien de partage, pas l'adresse directe que SharePoint refuse", () => {
  const url = "https://example-my.sharepoint.com/personal/a/Documents/proto.html";
  const share = "https://example-my.sharepoint.com/:u:/g/personal/a/IQProto";
  assert.equal(browserUrl({ url, share }), share);
  assert.equal(browserUrl({ url, share: "" }), url);
});

test("un clic ouvre ce que SharePoint sait montrer, télécharge le reste", () => {
  for (const [name, viewable] of [
    ["Budget.XLSX", true],
    ["notes.txt", true],
    ["Prototype - Régie de dépôt.html", false],
    ["livraison.zip", false],
    ["sans-extension", false],
  ] as const) assert.equal(fileKind(name).viewable, viewable, name);
});
