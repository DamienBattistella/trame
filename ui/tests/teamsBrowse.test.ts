import { test } from "node:test";
import assert from "node:assert/strict";
import { browseTeams, channelEntity, findChannel, mapTeams, pendingChannels, toggleTeam, toInboxView, toTeamsOpen } from "../src/lib/teamsBrowse.ts";

const raw = {
  supported: true,
  complete: true,
  teams: [
    { id: "19:interop@thread.tacv2", name: "Plateforme Interop", archived: false, channels: [
      { thread_id: "19:interop@thread.tacv2", name: "Général", label: "Plateforme Interop › Général", general: true, kind: "standard", last_activity: "08:52", last_activity_at: 5, last_message_id: "1760" },
      { thread_id: "19:deploy@thread.tacv2", name: "Déploiements", label: "Plateforme Interop › Déploiements", general: false, kind: "private", last_activity: null, last_activity_at: null, last_message_id: null },
    ] },
    { id: "19:dev@thread.tacv2", name: "Développeurs", archived: true, channels: [
      { thread_id: "19:dev@thread.tacv2", name: "Général", label: "Développeurs › Général", general: true, kind: "mystère" },
    ] },
  ],
};
const { teams } = mapTeams(raw);
const shown = (query: string, opened: string[] = []) => browseTeams(teams, query, opened).map((t) => [t.name, t.open, t.channels.map((c) => c.name)]);

test("sans recherche, toutes les équipes, dépliées selon le choix de l'utilisateur", () => {
  assert.deepEqual(shown("  ", ["19:dev@thread.tacv2"]), [
    ["Plateforme Interop", false, ["Général", "Déploiements"]],
    ["Développeurs", true, ["Général"]],
  ]);
});

test("une recherche trouve une équipe entière par son nom, ou ses seuls canaux qui répondent", () => {
  assert.deepEqual(shown("developpeurs"), [["Développeurs", true, ["Général"]]]);
  assert.deepEqual(shown("DEPLOIEMENTS"), [["Plateforme Interop", true, ["Déploiements"]]]);
  // Les mots se répartissent entre l'équipe et le canal.
  assert.deepEqual(shown("interop general"), [["Plateforme Interop", true, ["Général"]]]);
  assert.deepEqual(shown("absent"), []);
});

test("replier une équipe garde les autres choix, même ceux d'une équipe absente de la liste", () => {
  const opened = toggleTeam(["19:absente@thread.tacv2"], "19:dev@thread.tacv2");
  assert.deepEqual(opened, ["19:absente@thread.tacv2", "19:dev@thread.tacv2"]);
  assert.deepEqual(toggleTeam(opened, "19:dev@thread.tacv2"), ["19:absente@thread.tacv2"]);
});

test("un canal s'ouvre comme une conversation qui n'est pas suivie, et se relit au message suivant", () => {
  const channel = findChannel(teams, "19:interop@thread.tacv2")!;
  const entity = channelEntity(channel);
  assert.deepEqual([entity.displayName, entity.surface, entity.watch, entity.lastPreviewMessageId], ["Plateforme Interop › Général", "channel", false, "1760"]);
  assert.equal(findChannel(teams, "19:autre@thread.tacv2"), null);
  assert.equal(findChannel(teams, null), null);
});

test("un canal mis en favori se montre tout de suite, et une seule fois quand le moteur l'a ajouté", () => {
  const id = "19:deploy@thread.tacv2";
  assert.deepEqual(pendingChannels(teams, ["19:chat@thread.v2", id], new Set()).map((c) => c.threadId), [id]);
  assert.deepEqual(pendingChannels(teams, [id], new Set([id])), []);
  assert.deepEqual(pendingChannels(teams, [], new Set()), []); // refusé ou retiré : la ligne disparaît
});

test("réglages et réponse du moteur : une valeur inconnue retombe sur le défaut", () => {
  assert.deepEqual([toInboxView("teams"), toInboxView("x"), toInboxView(undefined)], ["teams", "chats", "chats"]);
  assert.deepEqual(toTeamsOpen(["19:dev@thread.tacv2", 3, "nope", "other", "19:dev@thread.tacv2"]), ["19:dev@thread.tacv2", "other"]);
  assert.deepEqual(toTeamsOpen(undefined), []);
  assert.equal(teams[1].channels[0].kind, "standard");
  assert.deepEqual(mapTeams({}), { supported: false, complete: false, teams: [] });
});
