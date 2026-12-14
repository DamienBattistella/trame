import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const bridge = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const source = bridge.slice(bridge.indexOf("// >>> find-open-item"), bridge.indexOf("// <<< find-open-item"));

function virtualRail(id: string) {
  const target = {};
  const namesake = {};
  let top = 300;
  const box = {
    clientHeight: 125,
    scrollHeight: 425,
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.min(300, value); },
  };
  const rail = () => ({ querySelector: (selector: string) => (
    top === 200 && selector === `#title-chat-list-item_${id}, #chat-list-item_${id}`
      ? { closest: () => target } : null
  ) });
  const find = new Function("rail", "railScroller", "findItem", "CSS", "sleep", "late", `${source}\nreturn findOpenItem;`)(
    rail, () => box, () => namesake, { escape: (value: string) => value }, async () => {}, () => false,
  );
  return { find, target, namesake, box };
}

test("l'ouverture retrouve le groupe par son identifiant dans la liste virtualisée", async () => {
  const id = "19:fixture@thread.v2";
  const { find, target, box } = virtualRail(id);
  assert.equal(await find("Groupe", id), target);
  assert.equal(box.scrollTop, 200);
});

test("un identifiant absent ne sélectionne pas un homonyme et rétablit le défilement", async () => {
  const { find, namesake, box } = virtualRail("19:fixture@thread.v2");
  assert.equal(await find("Groupe", "19:other@thread.v2"), null);
  assert.equal(box.scrollTop, 300);
  assert.equal(await find("Groupe", ""), namesake);
});
