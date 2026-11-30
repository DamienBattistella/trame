// Une image jointe en fichier (capture collée) se montre en aperçu dans le fil, comme dans
// Teams : seulement les formats que le navigateur affiche, reconnus à l'extension.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isImageFile } from "../src/lib/attachments.ts";

test("capture collée et photos : des images", () => {
  for (const name of ["capture-20261130-150327.png", "Photo.JPG", "schema 1.jpeg", "anim.gif", "x.webp", "plan.bmp "]) assert.ok(isImageFile(name), name);
});

test("documents, vidéos et formats non affichables : des fichiers", () => {
  for (const name of ["Recette-OBX.pdf", "demo.mp4", "photo.heic", "png", "capture.png.zip", ""]) assert.ok(!isImageFile(name), name);
});
