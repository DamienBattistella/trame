// node --test tests/ : le catalogue d'emoji (src/data/emoji.json) et ses outils.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeCatalog, drawable, emojiOfReaction, reactionKey, recentReactions, searchEmoji, setRecentReactions, withTone, type EmojiCatalogData } from "../src/lib/emoji.ts";

const raw = JSON.parse(readFileSync(new URL("../src/data/emoji.json", import.meta.url), "utf8")) as EmojiCatalogData;
const { groups, emoji } = decodeCatalog(raw);
const find = (e: string) => emoji.find((x) => x.emoji === e)!;

test("le catalogue couvre toute la bibliothèque Unicode, par groupe", () => {
  assert.equal(groups.length, 9);
  assert.equal(groups[0], "Smileys et émotions");
  assert.ok(emoji.length > 1800, `${emoji.length} emoji`);
  assert.equal(new Set(emoji.map((e) => e.emoji)).size, emoji.length);
  for (const e of ["😀", "🇫🇷", "👨‍💻", "🏳️‍🌈", "1️⃣", "🫡"]) assert.ok(find(e), e);
});

test("chaque emoji que Teams connaît porte sa clé de réaction Teams", () => {
  assert.equal(find("👍").teamsKey, "like");
  assert.equal(find("❤️").teamsKey, "heart");
  assert.equal(find("🚀").teamsKey, "launch");
  assert.equal(find("😶‍🌫️").teamsKey, "faceinclouds");
  assert.equal(find("🫰").teamsKey, "fingerheart");
  assert.equal(find("💯").teamsKey, "1f4af_hundredpointssymbol");
  // Teams n'a pas de drapeaux : insérable dans un message, pas en réaction.
  assert.equal(find("🇫🇷").teamsKey, "");
  for (const e of emoji) if (e.teamsKey) assert.match(e.teamsKey, /^[a-z0-9][a-z0-9_-]{0,63}$/);
});

test("la teinte de peau s'applique au caractère et à la clé Teams quand ils la prennent", () => {
  const wave = find("👋");
  assert.equal(withTone(wave, 0), "👋");
  assert.equal(withTone(wave, 3), "👋🏽");
  assert.equal(reactionKey(wave, 0), "hi");
  assert.equal(reactionKey(wave, 2), "1f44b_wavinghand-tone2");
  assert.equal(reactionKey(find("👍"), 1), "yes-tone1");
  const rocket = find("🚀");
  assert.equal(withTone(rocket, 4), "🚀");
  assert.equal(reactionKey(rocket, 4), "launch");
  assert.equal(reactionKey(find("🇫🇷"), 0), null);
});

test("la recherche se fait en français, sans accents ni casse, par début de mot", () => {
  const names = (q: string) => searchEmoji(emoji, q).map((e) => e.emoji);
  assert.equal(names("fusee")[0], "🚀");
  assert.equal(names("pouce vers le haut")[0], "👍");
  assert.ok(names("Cœur").includes("❤️"));
  assert.ok(names("pouce haut").includes("👍"));
  assert.ok(names("france").includes("🇫🇷"));
  assert.deepEqual(names("zzzz"), []);
  assert.equal(searchEmoji(emoji, "  ").length, emoji.length);
});

test("les emoji que la police ne sait pas dessiner sont écartés, sauf les drapeaux", () => {
  const flags = groups.length - 1;
  const kept = drawable(emoji, flags, () => false);
  assert.ok(kept.some((e) => e.emoji === "🇫🇷"));
  assert.ok(kept.some((e) => e.emoji === "😀"));
  assert.ok(!kept.some((e) => e.emoji === "🫡"));
  assert.equal(drawable(emoji, flags, () => true).length, emoji.length);
});


test("réactions récentes de Teams : clé simple, clé avec teinte, clé inconnue ignorée", () => {
  assert.deepEqual(emojiOfReaction(emoji, "like"), { emoji: "👍", key: "like" });
  const toned = emojiOfReaction(emoji, "yes-tone3");
  assert.ok(toned && toned.emoji === find("👍").skins![2], JSON.stringify(toned));
  // « yes » : la clé de 👍 qui prend une teinte, sans teinte.
  assert.equal(emojiOfReaction(emoji, "yes")?.emoji, "👍");
  // Clé par code Unicode.
  assert.equal(emojiOfReaction(emoji, "1f44b_wavinghand")?.emoji, "👋");
  assert.equal(emojiOfReaction(emoji, "1f918_signofthehorns")?.emoji, "🤘");
  // Réaction propre à Teams : une image, pas un emoji.
  assert.deepEqual(emojiOfReaction(emoji, "coolrobot"), { emoji: "", key: "coolrobot", image: true });
  assert.equal(emojiOfReaction(emoji, "BAD KEY"), null);
  setRecentReactions(["heart", "BAD KEY", "<script>", "like"]);
  assert.deepEqual(recentReactions(), ["heart", "like"]);
  setRecentReactions([]);
});
