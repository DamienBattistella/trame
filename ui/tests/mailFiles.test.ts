// Pièces jointes d'un mail côté interface : une image s'affiche avec le bon type, un autre
// fichier s'enregistre tel quel (octets intacts, nom gardé).
import { test } from "node:test";
import assert from "node:assert/strict";
import { downloadBase64, imageMime } from "../src/lib/attachments.ts";

test("type d'image : celui annoncé s'il est une image, sinon d'après l'extension", () => {
  assert.equal(imageMime("plan.JPG", "image/jpeg"), "image/jpeg");
  assert.equal(imageMime("plan.webp", "application/octet-stream"), "image/webp");
  assert.equal(imageMime("sans-extension", ""), "image/png");
});

test("enregistrer : un lien de téléchargement au nom du fichier, octets intacts", async () => {
  const clicked: { href: string; download: string }[] = [];
  const blobs = new Map<string, Blob>();
  const realCreate = URL.createObjectURL;
  URL.createObjectURL = ((b: Blob) => {
    const url = `blob:test/${blobs.size}`;
    blobs.set(url, b);
    return url;
  }) as typeof URL.createObjectURL;
  const doc = {
    createElement: () => {
      const a: any = { href: "", download: "", rel: "", click: () => clicked.push({ href: a.href, download: a.download }), remove: () => {} };
      return a;
    },
    body: { appendChild: () => {} },
  } as unknown as Document;
  try {
    const bytes = Uint8Array.from([0, 255, 37, 80, 68, 70]);
    downloadBase64("Devis v3.pdf", "application/pdf", Buffer.from(bytes).toString("base64"), doc);
    assert.equal(clicked.length, 1);
    assert.equal(clicked[0].download, "Devis v3.pdf");
    const blob = blobs.get(clicked[0].href)!;
    assert.equal(blob.type, "application/pdf");
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
  } finally {
    URL.createObjectURL = realCreate;
  }
});
