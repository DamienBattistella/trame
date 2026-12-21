// node --test tests/ : Réglages › MCP, ce que l'écran affiche.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentNameError, agentPatchToWire, agentSummary, applyAgentPatch, claudeCommand, scopeCandidates, lanUrls, masked, mcpStatus, mcpUrl, restartNeeded, toAgents, TOKEN_MASK, vscodeConfig } from "../src/lib/mcp.ts";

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

const bot = { id: "a1", name: "Copilot", token: "cle-copilot", access: "read" as const, scope: null };

test("un assistant ajouté se voit tout de suite, sans clé tant que le moteur n'a pas répondu", () => {
  const out = applyAgentPatch([bot], { addAgent: { name: "Jarvis", access: "read" } });
  assert.deepEqual(out.map((a) => [a.name, a.token]), [["Copilot", "cle-copilot"], ["Jarvis", ""]]);
});

test("droits, nouvelle clé et suppression ne touchent que l'assistant visé", () => {
  const two = [bot, { ...bot, id: "a2", name: "Jarvis", token: "cle-jarvis" }];
  assert.deepEqual(applyAgentPatch(two, { updateAgent: { id: "a2", access: "send" } }), [bot, { ...two[1], access: "send" }]);
  assert.equal(applyAgentPatch(two, { updateAgent: { id: "a1", regenerateToken: true } })[0].token, "");
  assert.deepEqual(applyAgentPatch(two, { removeAgent: "a1" }), [two[1]]);
  assert.equal(applyAgentPatch(two, {}), two);
});

test("ce qui part au moteur : seulement le geste", () => {
  assert.deepEqual(agentPatchToWire({ updateAgent: { id: "a1", access: "prepare" } }), { update_agent: { id: "a1", access: "prepare" } });
  assert.deepEqual(agentPatchToWire({ updateAgent: { id: "a1", regenerateToken: true } }), { update_agent: { id: "a1", regenerate_token: true } });
  assert.deepEqual(agentPatchToWire({ removeAgent: "a1" }), { remove_agent: "a1" });
  assert.deepEqual(agentPatchToWire({}), {});
});

test("assistants lus du moteur : un droit inconnu vaut lecture seule, une entrée sans clé est ignorée", () => {
  assert.deepEqual(toAgents([{ id: "a1", name: "Copilot", token: "cle-copilot", access: "admin" }, { id: "x" }, null]), [bot]);
  assert.deepEqual(toAgents(undefined), []);
});

test("nom déjà pris refusé sur place, sans casse ni espaces", () => {
  assert.ok(agentNameError("  copilot ", [bot]));
  assert.equal(agentNameError("Jarvis", [bot]), null);
});

test("l'état compte les assistants qui ont leur clé", () => {
  assert.equal(mcpStatus({ ...on, agents: [bot] }, null).label, "Actif · ce poste seulement · 1 assistant avec sa clé");
});

const chat = { kind: "conversation" as const, id: "19:aa11@thread.v2", label: "Chiara Rossi" };

test("portée : vue tout de suite, sans toucher à la clé ni aux autres, et retour à tout Trame", () => {
  const two = [bot, { ...bot, id: "a2", name: "Jarvis", token: "cle-jarvis" }];
  const scoped = applyAgentPatch(two, { updateAgent: { id: "a1", scope: chat } });
  assert.deepEqual(scoped, [{ ...bot, scope: chat }, two[1]]);
  assert.deepEqual(applyAgentPatch(scoped, { updateAgent: { id: "a1", access: "send" } })[0].scope, chat);
  assert.equal(applyAgentPatch(scoped, { updateAgent: { id: "a1", scope: null } })[0].scope, null);
  assert.equal(agentSummary(scoped[0]), "Lire · Chiara Rossi");
  assert.equal(agentSummary(bot), "Lire");
});

test("portée envoyée au moteur : la portée choisie, ou clear_scope pour tout Trame", () => {
  assert.deepEqual(agentPatchToWire({ updateAgent: { id: "a1", scope: chat } }), { update_agent: { id: "a1", scope: chat } });
  assert.deepEqual(agentPatchToWire({ updateAgent: { id: "a1", scope: null } }), { update_agent: { id: "a1", clear_scope: true } });
});

test("portée lue du moteur : une portée illisible n'est pas montrée comme une portée", () => {
  const raw = { ...bot, scope: { kind: "conversation", id: chat.id, label: chat.label } };
  assert.deepEqual(toAgents([raw])[0].scope, chat);
  assert.equal(toAgents([{ ...bot, scope: { kind: "projet", id: "p" } }])[0].scope, null);
});

test("choisir une portée : recherche sans accents ni casse, sur le nom et le détail", () => {
  const items = [{ id: "1", label: "Point Atlas", detail: "2026-12-14" }, { id: "2", label: "Rétro sprint", detail: "2026-12-07" }];
  assert.deepEqual(scopeCandidates(items, "retro").map((c) => c.id), ["2"]);
  assert.deepEqual(scopeCandidates(items, "atlas 12-14").map((c) => c.id), ["1"]);
  assert.equal(scopeCandidates(items, "").length, 2);
});
