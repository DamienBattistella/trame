// node --test tests/ : volet « Activité Teams » — actions précises, lieux, réactions regroupées.
import { test } from "node:test";
import assert from "node:assert/strict";
import { callKind, dayLabel, describeAction, groupReactions, peopleLabel, placeLabel, relativeTime, rowMatches, rowUnread, sourceWarnings, topPeople, whereOf } from "../src/lib/teamsActivity.ts";
import type { TeamsActivityItem } from "../src/api.ts";

const item = (o: Partial<TeamsActivityItem>): TeamsActivityItem => ({
  kind: "mention", type: "", subtype: "", at: null, from: "", conversation: "", threadId: null, messageId: null, preview: "",
  place: "", reaction: "", emoji: "", app: "", team: "", members: 0, privateChannel: false, unread: false, ...o,
});

test("l'action suit le sous-type de Teams : mention perso, de canal, d'équipe, de tag", () => {
  assert.equal(describeAction(item({ subtype: "person" })).verb, "t'a mentionné");
  assert.equal(describeAction(item({ subtype: "channelMention" })).label, "Mention du canal");
  assert.equal(describeAction(item({ subtype: "teamMention" })).label, "Mention d'équipe");
  assert.equal(describeAction(item({ subtype: "tagMention" })).label, "Mention de tag");
  assert.equal(describeAction(item({ kind: "reply", place: "channel" })).verb, "a répondu dans un fil que tu suis");
  assert.equal(describeAction(item({ kind: "reaction" })).tone, "reaction");
});

test("les notifications d'application et les types inconnus restent lisibles", () => {
  assert.deepEqual(describeAction(item({ kind: "other", type: "msGraph" })), { verb: "t'a envoyé une notification", label: "Application", tone: "app" });
  assert.equal(describeAction(item({ kind: "other", type: "teamMembershipChange" })).label, "Équipe");
  assert.equal(describeAction(item({ kind: "other", type: "zzz" })).label, "zzz");
  assert.equal(describeAction(item({ kind: "other", type: "", place: "app" })).tone, "app");
});

test("lieu : canal, groupe avec ses membres, application ; équipe › canal", () => {
  assert.equal(placeLabel("channel"), "Canal");
  assert.equal(placeLabel("group", 7), "Groupe · 7 membres");
  assert.equal(placeLabel("group", 0), "Groupe");
  assert.equal(placeLabel(""), "");
  assert.equal(whereOf(item({ team: "Hexagone 10", conversation: "Developers", place: "channel" })), "Hexagone 10 › Developers");
  assert.equal(whereOf(item({ conversation: "Équipe", team: "Équipe" })), "Équipe");
  assert.equal(whereOf(item({ place: "app", app: "Workday" })), "Workday");
  assert.equal(whereOf(item({ place: "chat", from: "Ana", conversation: "Ana" })), "");
  assert.equal(placeLabel("chat"), "Tête-à-tête");
});

test("les réactions au même message tiennent sur une ligne, les autres gardent leur ordre", () => {
  const rows = groupReactions([
    item({ kind: "reaction", from: "Ana", threadId: "t1", messageId: "5" }),
    item({ kind: "mention", from: "Léa", threadId: "t1", messageId: "5" }),
    item({ kind: "reaction", from: "Marc", threadId: "t1", messageId: "5" }),
    item({ kind: "reaction", from: "Zoé", threadId: "t1", messageId: "6" }),
    item({ kind: "reaction", from: "Sans id", threadId: "t1" }),
    item({ kind: "reaction", from: "Sans id 2", threadId: "t1" }),
  ]);
  assert.deepEqual(rows.map((r) => [r.item.from, r.others.map((o) => o.from)]), [
    ["Ana", ["Marc"]], ["Léa", []], ["Zoé", []], ["Sans id", []], ["Sans id 2", []],
  ]);
});

test("non lu : la ligne ou une réaction regroupée derrière elle ; jamais un appel", () => {
  assert.ok(rowUnread({ type: "activity", at: null, item: item({ unread: true }), others: [] }));
  assert.ok(rowUnread({ type: "activity", at: null, item: item({ kind: "reaction" }), others: [item({ kind: "reaction", unread: true })] }));
  assert.ok(!rowUnread({ type: "activity", at: null, item: item({}), others: [item({})] }));
  assert.ok(!rowUnread({ type: "call", at: null, item: { direction: "incoming", missed: true, at: null, durationS: 0, with: "Ana", threadId: null, callType: "" } }));
});

test("personnes : une, deux, plusieurs (distinctes)", () => {
  assert.equal(peopleLabel([]), "Quelqu'un");
  assert.equal(peopleLabel(["Ana", "Ana"]), "Ana");
  assert.equal(peopleLabel(["Ana", "Marc"]), "Ana et Marc");
  assert.equal(peopleLabel(["Ana", "Marc", "Léa", "Zoé"]), "Ana, Marc et 2 autres");
  assert.equal(peopleLabel(["Ana", "Marc", "Léa"]), "Ana, Marc et 1 autre");
});

test("jours et heures relatives", () => {
  const now = new Date(2026, 10, 30, 15, 0);
  assert.equal(dayLabel(new Date(2026, 10, 30, 9).toISOString(), now), "Aujourd'hui");
  assert.equal(dayLabel(new Date(2026, 10, 29, 23).toISOString(), now), "Hier");
  assert.match(dayLabel(new Date(2026, 10, 24, 9).toISOString(), now), /^Mardi 24 novembre$/);
  assert.equal(dayLabel(null, now), "Plus ancien");
  assert.equal(relativeTime(new Date(2026, 10, 30, 14, 59, 40).toISOString(), now), "à l'instant");
  assert.equal(relativeTime(new Date(2026, 10, 30, 14, 55).toISOString(), now), "il y a 5 min");
  assert.equal(relativeTime(new Date(2026, 10, 30, 12, 30).toISOString(), now), "il y a 2 h");
  assert.equal(relativeTime(new Date(2026, 10, 30, 8, 5).toISOString(), now), "08:05");
});

test("appels, recherche et personnes les plus actives", () => {
  assert.equal(callKind("twoParty"), "Tête-à-tête");
  assert.equal(callKind("groupCall"), "Appel de groupe");
  assert.equal(callKind(""), "");
  const r = { type: "activity" as const, at: null, item: item({ from: "Céline", conversation: "Hexagone 10", preview: "Déploiement" }), others: [item({ from: "Maxime" })] };
  assert.ok(rowMatches(r, "celine"));
  assert.ok(rowMatches(r, "maxime"));
  assert.ok(rowMatches(r, "DEPLOIEMENT"));
  assert.ok(!rowMatches(r, "workday"));
  assert.ok(rowMatches({ type: "call", at: null, item: { direction: "incoming", missed: true, at: null, durationS: 0, with: "Ana", threadId: null, callType: "" } }, "ana"));
  assert.deepEqual(topPeople([item({ from: "Ana" }), item({ from: "Marc" }), item({ from: "Ana" }), item({ from: "Bot", place: "app" })], 2), [
    { name: "Ana", count: 2 }, { name: "Marc", count: 1 },
  ]);
});

test("une source illisible est dite, l'autre reste affichée", () => {
  assert.deepEqual(sourceWarnings({ activity: null, calls: null }), []);
  assert.deepEqual(sourceWarnings(undefined), []);
  assert.deepEqual(sourceWarnings({ activity: "HTTP 429", calls: null }), ["Flux d'activité illisible : HTTP 429."]);
  assert.deepEqual(sourceWarnings({ activity: null, calls: "accès refusé. " }), ["Appels illisibles : accès refusé."]);
  assert.equal(sourceWarnings({ activity: "HTTP 403", calls: "HTTP 500" }).length, 2);
});
