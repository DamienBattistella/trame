// node --test tests/ : l'image d'une émoticône Teams sans équivalent Unicode.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reactionGlyph, teamsEmoticonUrl } from "../src/types.ts";
import { reactOn, withOwnReaction } from "../src/lib/reactions.ts";
import { threadOrder } from "../src/lib/channelThreads.ts";

test("une émoticône Teams sans emoji pointe vers l'image servie par Teams", () => {
  assert.equal(reactionGlyph("faceinclouds", ""), ":faceinclouds:");
  assert.equal(
    teamsEmoticonUrl("faceinclouds"),
    "https://statics.teams.cdn.office.net/evergreen-assets/personal-expressions/v2/assets/emoticons/faceinclouds/default/30_f.png",
  );
});

test("une clé de réaction ne sort pas du chemin de l'émoticône", () => {
  assert.ok(teamsEmoticonUrl("a/../b").includes("/emoticons/a%2F..%2Fb/default/"));
});

const post = (id: string, root: string | null = null, over: Record<string, unknown> = {}) => ({ id, sender: "X", text: "ok", at: "", mine: false, thread_root: root, ...over });

test("canal : la réaction va au message cliqué, pas à celui qui occupe sa place dans la liste lue", () => {
  // Liste lue : 1, 2, 3 (réponse à 1). Affichée : 1, 3, 2. Le clic vise le 2e affiché (id 3).
  const list = [post("1"), post("2"), post("3", "1")];
  const shown = threadOrder(list).messages;
  assert.equal(shown[1].id, "3");
  const next = reactOn(list, shown[1], "like", false, "👍");
  assert.deepEqual(next.map((m) => m.reactions ?? []), [[], [], ["like"]]);
  // Un second clic la retire : l'état du message cliqué a bien suivi.
  const back = reactOn(next, next[2], "like", true, "👍");
  assert.deepEqual(back[2].reactions, []);
});

test("liste relue pendant l'appel : le même message est retrouvé (id, sinon auteur et texte), un seul touché", () => {
  const clicked = post("3", "1");
  const reloaded = [post("1"), post("2"), post("3", "1")];
  assert.deepEqual(reactOn(reloaded, clicked, "heart", false, "❤️").map((m) => (m.reactions ?? []).length), [0, 0, 1]);
  const twins = [post("", null, { id: null }), post("", null, { id: null })];
  assert.deepEqual(reactOn(twins, { ...twins[0] }, "heart", false, "❤️").map((m) => (m.reactions ?? []).length), [1, 0]);
});

test("le décompte suit ta réaction : en plus, en moins, les autres inchangés", () => {
  const m = post("1", null, { reactions: [], reaction_counts: [{ key: "like", emoji: "👍", count: 2, mine: false }] });
  const liked = withOwnReaction(m as any, "like", false, "👍");
  assert.deepEqual(liked.reaction_counts, [{ key: "like", emoji: "👍", count: 3, mine: true }]);
  const hearted = withOwnReaction(liked, "heart", false, "❤️");
  assert.deepEqual(hearted.reaction_counts?.map((r) => [r.key, r.count, r.mine]), [["like", 3, true], ["heart", 1, true]]);
  const removed = withOwnReaction(hearted, "heart", true, "❤️");
  assert.deepEqual(removed.reactions, ["like"]);
  assert.deepEqual(removed.reaction_counts?.map((r) => r.key), ["like"]);
});
