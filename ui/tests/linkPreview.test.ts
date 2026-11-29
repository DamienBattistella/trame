// node --test tests/ : libellés de l'infobulle d'un lien.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shortUrl, updatedLabel } from "../src/lib/linkPreview.ts";

const NOW = new Date(2026, 10, 29, 10, 0);
const ago = (min: number) => new Date(NOW.getTime() - min * 60000).toISOString();

test("la mise à jour se lit en minutes, en heures, hier puis à la date", () => {
  assert.equal(updatedLabel(ago(0), NOW), "mis à jour à l'instant");
  assert.equal(updatedLabel(ago(12), NOW), "mis à jour il y a 12 min");
  assert.equal(updatedLabel(ago(5 * 60), NOW), "mis à jour il y a 5 h");
  assert.equal(updatedLabel(new Date(2026, 10, 28, 8, 0).toISOString(), NOW), "mis à jour hier");
  assert.equal(updatedLabel(new Date(2026, 10, 27, 17, 55).toISOString(), NOW), "mis à jour le 27 nov.");
  assert.equal(updatedLabel(new Date(2025, 1, 3).toISOString(), NOW), "mis à jour le 3 févr. 2025");
});

test("une date absente ou illisible ne donne aucun libellé", () => {
  assert.equal(updatedLabel(null, NOW), "");
  assert.equal(updatedLabel("pas une date", NOW), "");
});

test("l'adresse courte garde l'hôte et le chemin", () => {
  assert.equal(shortUrl("https://www.github.com/acme/portail/issues/12?x=1#c"), "github.com/acme/portail/issues/12");
  assert.equal(shortUrl("http://example.com/doc/"), "example.com/doc");
});
