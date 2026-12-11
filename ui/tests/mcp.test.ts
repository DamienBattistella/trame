// node --test tests/ : Réglages › MCP, ce que l'écran affiche.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeCommand, lanUrls, masked, mcpStatus, mcpUrl, restartNeeded, TOKEN_MASK, vscodeConfig } from "../src/lib/mcp.ts";

const on = { enabled: true, token: "secret-123", allowSend: false, lan: false };
const url = mcpUrl("127.0.0.1", "8731");

test("la commande Claude Code et le bloc VS Code portent l'adresse et le jeton", () => {
  assert.equal(url, "http://127.0.0.1:8731/mcp");
  assert.equal(claudeCommand(url, "t"), `claude mcp add --transport http trame ${url} --header "Authorization: Bearer t"`);
  const cfg = JSON.parse(vscodeConfig(url, "t"));
  assert.deepEqual(cfg.servers.trame, { type: "http", url, headers: { Authorization: "Bearer t" } });
});

test("le jeton est masqué partout à l'affichage, sauf demande", () => {
  const cmd = claudeCommand(url, on.token);
  assert.ok(!masked(cmd, on.token, false).includes(on.token));
  assert.ok(masked(cmd, on.token, false).includes(TOKEN_MASK));
  assert.equal(masked(cmd, on.token, true), cmd);
  assert.equal(masked("abc", "", false), "abc");
});

test("adresses réseau : seulement quand le moteur écoute vraiment sur le réseau", () => {
  const net = { listening: true, addresses: ["192.168.0.10", "10.0.0.2"] };
  assert.deepEqual(lanUrls({ ...on, lan: true }, net, "8731"), ["http://192.168.0.10:8731/mcp", "http://10.0.0.2:8731/mcp"]);
  assert.deepEqual(lanUrls(on, net, "8731"), []);
  assert.deepEqual(lanUrls({ ...on, lan: true }, { listening: false, addresses: ["192.168.0.10"] }, "8731"), []);
  assert.deepEqual(lanUrls({ ...on, lan: true }, null, "8731"), []);
});

test("redémarrage à faire quand l'écoute diffère du réglage", () => {
  assert.equal(restartNeeded({ ...on, lan: true }, { listening: false, addresses: [] }), true);
  assert.equal(restartNeeded(on, { listening: true, addresses: [] }), true);
  assert.equal(restartNeeded(on, { listening: false, addresses: [] }), false);
  assert.equal(restartNeeded({ ...on, lan: true }, null), false);
});

test("état en une phrase", () => {
  assert.equal(mcpStatus({ ...on, enabled: false }, null).tone, "off");
  assert.deepEqual(mcpStatus(on, null), { tone: "ok", label: "Actif · ce poste seulement · lecture et préparation" });
  assert.deepEqual(mcpStatus({ ...on, lan: true, allowSend: true }, { listening: true, addresses: [] }), {
    tone: "ok",
    label: "Actif · ce poste et le réseau local · lecture, préparation et envoi",
  });
  assert.equal(mcpStatus({ ...on, lan: true }, { listening: false, addresses: [] }).tone, "warn");
});

test("le bloc VS Code compact (affiché) et indenté (copié) disent la même chose", () => {
  assert.deepEqual(JSON.parse(vscodeConfig(url, "t", true)), JSON.parse(vscodeConfig(url, "t")));
  assert.ok(!vscodeConfig(url, "t", true).includes("\n"));
});
