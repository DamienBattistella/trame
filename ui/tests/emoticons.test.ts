import { test } from "node:test";
import assert from "node:assert/strict";
import { emojiQuery, expandFinalEmoticon, expandTypedEmoticon, insertSuggestedEmoji } from "../src/lib/emoticons.ts";

test("une espace ou un saut de ligne déclenche la conversion", () => {
  assert.deepEqual(expandTypedEmoticon("Salut ;D ", 9), { text: "Salut 😄 ", caret: 9 });
  assert.deepEqual(expandTypedEmoticon(":p\n", 3), { text: "😛\n", caret: 3 });
  assert.equal(expandTypedEmoticon(":P", 2), null);
});

test("le curseur suit l'emoji au milieu d'un brouillon quelle que soit sa longueur", () => {
  assert.deepEqual(expandTypedEmoticon("🙂 :-) suite", 7), { text: "🙂 🙂 suite", caret: 6 });
  assert.deepEqual(expandTypedEmoticon("<3 suite", 3), { text: "❤️ suite", caret: 3 });
});

test("seuls les raccourcis isolés sont convertis", () => {
  for (const text of [":Paris ", "https://exemple.fr/:P ", "x;D ", "@Alice:P ", "12:30 ", "mot "]) {
    assert.equal(expandTypedEmoticon(text, text.length), null, text);
  }
});

test("la validation reconnaît le raccourci final et conserve les espaces du brouillon", () => {
  assert.equal(expandFinalEmoticon("Merci :P"), "Merci 😛");
  assert.equal(expandFinalEmoticon("Merci ;-)  \n"), "Merci 😉  \n");
  assert.equal(expandFinalEmoticon("https://exemple.fr/:P"), "https://exemple.fr/:P");
  assert.equal(expandFinalEmoticon("Merci :P pour le retour"), "Merci :P pour le retour");
});

test("le deux-points ouvre les suggestions, avec un nom ou une émoticône", () => {
  assert.deepEqual(emojiQuery(":", 1), { start: 0, query: "", emoji: undefined });
  assert.deepEqual(emojiQuery("Salut :cœur_rouge:", 18), { start: 6, query: "cœur rouge", emoji: undefined });
  assert.equal(emojiQuery(":P", 2)?.emoji, "😛");
  assert.equal(emojiQuery(":-)", 3)?.emoji, "🙂");
});

test("les deux-points d'un lien, d'une heure ou d'un mot ne déclenchent rien", () => {
  for (const text of ["https:", "12:", "Bonjour:", "::", "mot : ", " ://"]) {
    assert.equal(emojiQuery(text, text.length), null, text);
  }
  assert.equal(emojiQuery(":fusee", 3), null);
});

test("choisir une suggestion garde la suite du texte et place le curseur après l'emoji", () => {
  const value = "Salut :coeur, à demain";
  const caret = value.indexOf(",");
  const query = emojiQuery(value, caret)!;
  assert.deepEqual(insertSuggestedEmoji(value, query.start, caret, "❤️"), { text: "Salut ❤️, à demain", caret: 8 });
});
