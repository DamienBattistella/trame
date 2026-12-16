// La mise en page déclarée par un mail, traduite pour le volet de lecture comme Outlook la montre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundColor, cssBorder, cssColor, cssLength, cssPadding, fontSize, fontTagSize, lightness, textColor } from "../src/lib/mailCss.ts";

test("cssColor : couleurs simples seulement", () => {
  assert.equal(cssColor("#0055A5"), "#0055A5");
  assert.equal(cssColor("rgb(0, 85, 165)"), "rgb(0, 85, 165)");
  assert.equal(cssColor("steelblue"), "steelblue");
  for (const bad of ["transparent", "inherit", "windowtext", "url(x)", "var(--a)", "expression(alert(1))", "", null])
    assert.equal(cssColor(bad), null, String(bad));
});

test("lightness : clair, sombre, inconnu", () => {
  assert.equal(lightness("white"), 1);
  assert.equal(lightness("#000"), 0);
  assert.ok(lightness("#f2f2f2")! > 0.85);
  assert.ok(lightness("#555555")! < 0.5);
  assert.equal(lightness("steelblue"), null);
});

test("textColor : une teinte gardée mais lisible dans les deux thèmes, le gris atténué, le noir ignoré", () => {
  assert.equal(textColor("#0055a5"), "color-mix(in oklab, #0055a5 65%, var(--foreground))");
  assert.equal(textColor("#777777"), "var(--muted-foreground)");
  assert.equal(textColor("#000000"), undefined);
  assert.equal(textColor("#1f2937"), undefined);
  assert.equal(textColor("rgb(31, 41, 55)"), undefined);
  assert.equal(textColor("black"), undefined);
  assert.equal(textColor("#ffffff"), undefined);
  assert.equal(textColor("windowtext"), undefined);
});

test("backgroundColor : fond papier en légère teinte, fond franc (bouton, bandeau) visible", () => {
  assert.equal(backgroundColor("#f2f2f2"), "color-mix(in srgb, #f2f2f2 6%, var(--card))");
  assert.equal(backgroundColor("white"), "color-mix(in srgb, white 6%, var(--card))");
  assert.equal(backgroundColor("#555555"), "color-mix(in srgb, #555555 38%, var(--card))");
  assert.equal(backgroundColor("#7ab800"), "color-mix(in srgb, #7ab800 38%, var(--card))");
  assert.equal(backgroundColor("transparent"), undefined);
});

test("fontSize : px, pt, mots-clés en rem (jamais cumulés), relatifs en em, bornés", () => {
  assert.equal(fontSize("14px"), "0.875rem");
  assert.equal(fontSize("24px"), "1.5rem");
  assert.equal(fontSize("11px"), "0.688rem");
  assert.equal(fontSize("10.5pt"), "0.875rem");
  assert.equal(fontSize("small"), "0.744rem");
  assert.equal(fontSize("4px"), "0.656rem");
  assert.equal(fontSize("96px"), "1.75rem");
  assert.equal(fontSize("80%"), "0.8em");
  assert.equal(fontSize("0.1em"), "0.75em");
  assert.equal(fontSize("smaller"), "0.85em");
  assert.equal(fontSize("calc(1px + 2em)"), undefined);
  assert.equal(fontTagSize("2"), "0.744rem");
  assert.equal(fontTagSize("9"), undefined);
});

test("cssLength et cssPadding : px et % bornés, rien d'autre", () => {
  assert.equal(cssLength("600"), "600px");
  assert.equal(cssLength("100%"), "100%");
  assert.equal(cssLength("9999px"), "2000px");
  assert.equal(cssLength("6", 200), "6px");
  assert.equal(cssLength("auto"), undefined);
  assert.equal(cssPadding("10px 20px"), "10px 20px");
  assert.equal(cssPadding("0"), "0px");
  assert.equal(cssPadding("200px"), "40px");
  assert.equal(cssPadding("1em"), undefined);
});

test("cssBorder : un trait déclaré, au gris du thème ou à sa teinte", () => {
  assert.equal(cssBorder("1px", "solid", "#cccccc"), "1px solid var(--border)");
  assert.equal(cssBorder("1pt", "solid", "windowtext"), "1px solid var(--border)");
  assert.equal(cssBorder("2px", "dashed", "#0055a5"), "2px dashed color-mix(in oklab, #0055a5 70%, var(--border))");
  assert.equal(cssBorder("1px", "none", "#ccc"), undefined);
  assert.equal(cssBorder("0px", "solid", "#ccc"), undefined);
});
