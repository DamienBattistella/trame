import { test } from "node:test";
import assert from "node:assert/strict";
import { centredByParent, isBlankText, isTrackingPixel, isZoomableImage, mailLinkProps } from "../src/lib/mailHtml.ts";
import { isLegalStart, mailPreview } from "../src/lib/mail.ts";

test("une ligne faite d'espaces insécables ou invisibles est vide", () => {
  assert.equal(isBlankText("  ​﻿\n"), true);
  assert.equal(isBlankText(" a"), false);
});

test("un pixel de suivi est écarté, une vraie image jamais", () => {
  assert.equal(isTrackingPixel(1, 1), true);
  assert.equal(isTrackingPixel(0, 0), true);
  assert.equal(isTrackingPixel(1, undefined), true);
  assert.equal(isTrackingPixel(undefined, 2), true);
  assert.equal(isTrackingPixel(undefined, undefined), false);
  assert.equal(isTrackingPixel(1, 40), false);
  assert.equal(isTrackingPixel(120, 40), false);
});

test("une capture s'agrandit au clic, pas une icône ni une image posée dans un lien", () => {
  assert.equal(isZoomableImage({ linked: false, width: 604, height: 298 }), true);
  assert.equal(isZoomableImage({ linked: false }), true); // taille inconnue : une image comme une autre
  assert.equal(isZoomableImage({ linked: false, width: 24, height: 24 }), false);
  assert.equal(isZoomableImage({ linked: false, width: 24 }), false);
  assert.equal(isZoomableImage({ linked: false, width: 600, height: 40 }), true); // un bandeau n'est pas une icône
  assert.equal(isZoomableImage({ linked: true, width: 604, height: 298 }), false); // le clic ouvre le lien
});

test("un tableau est centré par la cellule la plus proche qui dit son alignement", () => {
  type El = Parameters<typeof centredByParent>[0];
  const inside = (...path: [string, string?][]) =>
    path.reduce<El | null>((parentElement, [localName, align]) => ({ localName, parentElement, getAttribute: () => align ?? null }), null)!;
  assert.equal(centredByParent(inside(["table"], ["tr"], ["td", "center"], ["table"])), true);
  assert.equal(centredByParent(inside(["center"], ["div"], ["table"])), true);
  assert.equal(centredByParent(inside(["tr", "center"], ["td", "left"], ["table"])), false);
  // L'alignement d'un tableau, ou de ce qui l'entoure, ne passe pas aux tableaux imbriqués.
  assert.equal(centredByParent(inside(["td", "center"], ["table", "center"], ["tr"], ["td"], ["table"])), false);
});

test("début d'une mention légale", () => {
  assert.equal(isLegalStart("  Ce message et ses pièces jointes sont confidentiels."), true);
  assert.equal(isLegalStart("Disclaimer: this e-mail…"), true);
  assert.equal(isLegalStart("Bonjour, ce message est confidentiel."), false);
});

test("l'aperçu d'un mail ne garde pas les lignes de séparation", () => {
  assert.equal(mailPreview("Bonjour\n________________\nRéunion Microsoft Teams"), "Bonjour Réunion Microsoft Teams");
  assert.equal(mailPreview("Note -- à relire"), "Note -- à relire");
});

test("un clic sur un lien de mail ne l'ouvre qu'une fois, malgré le plugin shell de Tauri", () => {
  const opened: string[] = [];
  const link: ReturnType<typeof mailLinkProps> & { target?: string } =
    mailLinkProps("https://example.com/", (url) => void opened.push(url));
  let prevented = false;
  link.onClick({ preventDefault: () => { prevented = true; } });
  // Règle du script injecté par tauri-plugin-shell : il ouvre tout lien `_blank`, même déjà traité.
  if (link.target === "_blank") opened.push(link.href);
  assert.deepEqual(opened, ["https://example.com/"]);
  assert.equal(prevented, true);
});
