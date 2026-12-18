// Ctrl+V d'une capture dans la zone de réponse : le fichier rejoint les pièces jointes, se
// montre en vignette, puis en image dans le fil dès l'envoi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addFiles, DEFAULT_LIMITS, isPendingImage, pastedFiles, previewUrl, rememberSentPreviews, sentMessage, sentPreview } from "../src/lib/attachments.ts";

const at = new Date(2026, 11, 1, 10, 15, 0);
const png = (name = "image.png", size = 8) => new File([new Uint8Array(size).fill(7)], name, { type: "image/png" });
const clip = (files: File[], text = "", items?: File[]) =>
  ({
    getData: (kind: string) => (kind === "text/plain" ? text : ""),
    files,
    items: (items ?? files).map((f) => ({ kind: "file", getAsFile: () => f })),
  }) as unknown as DataTransfer;

// Sous Node, pas de FileReader : le strict nécessaire à readBase64.
(globalThis as Record<string, unknown>).FileReader = class {
  result: string | null = null;
  error: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(file: File) {
    file.arrayBuffer().then(
      (buf) => {
        this.result = `data:${file.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
      },
      (e) => {
        this.error = e;
        this.onerror?.();
      }
    );
  }
};

test("une capture collée est renommée par l'heure", () => {
  assert.deepEqual(pastedFiles(clip([png()]), at).map((f) => f.name), ["capture-20261201-101500.png"]);
  assert.deepEqual(pastedFiles(clip([png(), png()]), at).map((f) => f.name), ["capture-20261201-101500-1.png", "capture-20261201-101500-2.png"]);
});

test("un fichier copié dans l'Explorateur garde son nom", () => {
  assert.deepEqual(pastedFiles(clip([png("Schéma réseau.png")]), at).map((f) => f.name), ["Schéma réseau.png"]);
});

test("un texte collé reste un texte, même accompagné d'une image", () => {
  assert.deepEqual(pastedFiles(clip([png()], "Bonjour"), at), []);
  assert.deepEqual(pastedFiles(null, at), []);
});

test("la discussion avec l’agent peut joindre une image collée avec du texte", () => {
  const files = pastedFiles(clip([png()], "Voici la capture"), at, true);
  assert.deepEqual(files.map((file) => file.name), ["capture-20261201-101500.png"]);
});

test("presse-papiers qui ne remplit que items : la capture est prise quand même", () => {
  assert.deepEqual(pastedFiles(clip([], "", [png()]), at).map((f) => f.name), ["capture-20261201-101500.png"]);
});

test("la capture jointe porte de quoi s'afficher en vignette", async () => {
  const { files, refused } = await addFiles([], pastedFiles(clip([png()]), at), DEFAULT_LIMITS);
  assert.deepEqual(refused, []);
  assert.equal(files.length, 1);
  assert.ok(isPendingImage(files[0]));
  assert.equal(previewUrl(files[0]), `data:image/png;base64,${Buffer.from(new Uint8Array(8).fill(7)).toString("base64")}`);
});

test("un type absent se déduit de l'extension", () => {
  assert.ok(previewUrl({ name: "photo.JPG", type: "", data: "AAAA" }).startsWith("data:image/jpeg;base64,"));
  assert.ok(!isPendingImage({ name: "rapport.pdf", type: "application/pdf" }));
});

test("recoller le même fichier le dit, au lieu de ne rien faire", async () => {
  const first = await addFiles([], [png("a.png")], DEFAULT_LIMITS);
  const again = await addFiles(first.files, [png("a.png")], DEFAULT_LIMITS);
  assert.equal(again.files.length, 1);
  assert.deepEqual(again.refused, ["« a.png » est déjà joint"]);
});

test("refus : vide, trop gros, trop nombreux", async () => {
  const small = { ...DEFAULT_LIMITS, maxFiles: 1, maxFileBytes: 10 };
  const transcript = new File(["WEBVTT\n"], "transcription.vtt", { type: "text/vtt" });
  const res = await addFiles([], [png("vide.png", 0), png("gros.png", 11), transcript, png("b.png")], small);
  assert.deepEqual(res.files.map((f) => f.name), ["transcription.vtt"]);
  assert.equal(res.refused.length, 3);
  assert.match(res.refused[0], /est vide/);
  assert.match(res.refused[1], /dépasse/);
  assert.match(res.refused[2], /1 fichiers au plus/);
});

test("le message envoyé montre l'image, pas son nom", async () => {
  const { files } = await addFiles([], [png("capture-20261201-101500.png"), new File(["%PDF"], "rapport.pdf", { type: "application/pdf" })], DEFAULT_LIMITS);
  const m = sentMessage("", files);
  assert.equal(m.text, "");
  assert.equal(m.mine, true);
  assert.equal(m.local, true);
  assert.equal(m.images?.length, 1);
  assert.ok(m.images?.[0].data?.startsWith("data:image/png;base64,"));
  assert.deepEqual(m.files, [{ name: "rapport.pdf", url: "" }]);
  assert.equal(sentMessage("Voilà", []).images, undefined);
});

test("l'image envoyée reste connue par conversation et par nom", async () => {
  const { files } = await addFiles([], [png("capture-20261201-101500.png")], DEFAULT_LIMITS);
  rememberSentPreviews("fil-a", files);
  assert.equal(sentPreview("fil-a", " Capture-20261201-101500.PNG "), previewUrl(files[0]));
  assert.equal(sentPreview("fil-b", "capture-20261201-101500.png"), null);
  // Bornée : les plus anciennes sortent.
  for (let i = 0; i < 30; i++) rememberSentPreviews("fil-c", [{ ...files[0], name: `n${i}.png` }]);
  assert.equal(sentPreview("fil-a", "capture-20261201-101500.png"), null);
  assert.ok(sentPreview("fil-c", "n29.png"));
});
