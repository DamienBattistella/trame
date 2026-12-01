// node --test tests/ : le rendu d'un compte-rendu montre ce que le .md contient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inlineSegments } from "../src/lib/markdownInline.ts";

const kinds = (text: string) => inlineSegments(text).map((s) => `${s.kind}:${s.text}`);

test("un identifiant ou un nom de fichier avec des « _ » reste tel quel", () => {
  assert.deepEqual(kinds("get_meeting_transcript"), ["text:get_meeting_transcript"]);
  assert.deepEqual(kinds("voir 2026_11_30_reunion.md"), ["text:voir 2026_11_30_reunion.md"]);
  assert.deepEqual(kinds("meeting_report et list_meetings"), ["text:meeting_report et list_meetings"]);
  assert.deepEqual(kinds("été_comme_été"), ["text:été_comme_été"]);
});

test("l'italique aux bords d'un mot reste de l'italique", () => {
  assert.deepEqual(kinds("un _mot_ et *un autre*."), ["text:un ", "em:mot", "text: et ", "em:un autre", "text:."]);
  assert.deepEqual(kinds("_deux mots_"), ["em:deux mots"]);
  assert.deepEqual(kinds("(_note_)"), ["text:(", "em:note", "text:)"]);
});

test("gras, code et liens inchangés", () => {
  assert.deepEqual(kinds("**gras** et `list_meetings` ici"), ["strong:gras", "text: et ", "code:list_meetings", "text: ici"]);
  assert.deepEqual(inlineSegments("voir [le doc](https://exemple.fr/a_b_c) !"), [
    { kind: "text", text: "voir " },
    { kind: "link", text: "le doc", href: "https://exemple.fr/a_b_c" },
    { kind: "text", text: " !" },
  ]);
  assert.deepEqual(kinds("[x](javascript:alert(1))"), ["text:[x](javascript:alert(1))"]);
  assert.deepEqual(kinds("texte simple"), ["text:texte simple"]);
});
