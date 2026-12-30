import { test } from "node:test";
import assert from "node:assert/strict";
import { tidyText } from "../src/lib/tidyText.ts";

const cases: [string, string, string][] = [
  ["citation qui couvre tout le texte", "> Bonjour Christopher,\n>\n> 1. L'état des services :\n>    - Nginx\n",
    "Bonjour Christopher,\n\n1. L'état des services :\n   - Nginx"],
  ["citation partielle gardée", "Tu écrivais :\n> On livre lundi\nC'est confirmé.", "Tu écrivais :\n> On livre lundi\nC'est confirmé."],
  ["décalage d'une copie de terminal", "Bonjour,\n\n  Voici le point :\n  - un\n    - deux", "Bonjour,\n\nVoici le point :\n- un\n  - deux"],
  ["liste imbriquée gardée", "- un\n  - deux\n  - trois", "- un\n  - deux\n  - trois"],
  ["puces et lignes vides", "Points :\r\n• un  \r\n• deux\r\n\r\n\r\n\r\nMerci", "Points :\n- un\n- deux\n\nMerci"],
  ["phrase coupée par la fenêtre", "Elle empêche PM2 de remonter le processeur et la mémoire du serveur,\nmais ne devrait pas bloquer les microservices.\nMerci",
    "Elle empêche PM2 de remonter le processeur et la mémoire du serveur, mais ne devrait pas bloquer les microservices.\nMerci"],
  ["lignes courtes voulues", "un\ndeux\ntrois", "un\ndeux\ntrois"],
  ["bloc de code intact", "Lance :\n```\n• a\n\n\n  b\n```", "Lance :\n```\n• a\n\n\n  b\n```"],
];

for (const [name, before, after] of cases)
  test(`mettre en forme : ${name}`, () => {
    assert.equal(tidyText(before), after);
    assert.equal(tidyText(after), after);
  });
