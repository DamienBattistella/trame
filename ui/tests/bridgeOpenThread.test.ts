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

// Groupe sans sujet : la ligne dit « Anthony et Maxime », la fenêtre « Anthony MARTIN +2 ».
const block = (from: string, to: string) => {
  const a = bridge.indexOf(from);
  const b = bridge.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `bloc ${from} introuvable`);
  return bridge.slice(a, b);
};
const openGroup = async ({ drawn, service }: { drawn: string[]; service: string[] | null }) => {
  let now = 0;
  const item = { querySelector: () => null, scrollIntoView: () => {}, click: () => {}, dispatchEvent: () => true };
  class FakeEvent {}
  const deps = {
    Date: { now: () => now },
    // Le délai de garde du service (3 s) ne tombe jamais : seules les relectures font avancer l'heure.
    sleep: (ms: number) => (ms >= 1000 ? new Promise<void>(() => {}) : Promise.resolve().then(() => { now += ms; })),
    document: { title: "Conversation | Anthony MARTIN +2 | Microsoft Teams", querySelectorAll: () => drawn },
    MSGS: "", window: {}, PointerEvent: FakeEvent, MouseEvent: FakeEvent, CSS: { escape: (v: string) => v },
    msgId: (id: string) => id,
    titleName: () => "Anthony MARTIN +2",
    isOpen: (name: string) => name === "Anthony MARTIN +2",
    late: () => false,
    waitFor: async (check: () => boolean) => check(),
    flat: (s?: string) => s || "",
    label: () => "Anthony et Maxime 15:28",
    items: () => [item],
    findOpenItem: async () => item,
    chatsvc: { get: async () => (service ? { ok: true, json: { messages: service.map((id) => ({ id })) } } : { ok: false }) },
  };
  const code = `${block("// >>> shows-thread", "// <<< shows-thread")}
    return ({ ${block("    open: async ({ name, id }) => {", "    // Nouvelle conversation privée")} }).open;`;
  const open = new Function(...Object.keys(deps), code)(...Object.values(deps));
  return open({ name: "Anthony et Maxime", id: "19:fixture@thread.v2" }) as Promise<{ ok: boolean; titled?: boolean }>;
};
const M = ["1795777000001", "1795777000002", "1795777000003"];

test("titre différent de la ligne : ouverte quand les messages affichés sont ceux du groupe", async () => {
  const r = await openGroup({ drawn: M.slice(1), service: M });
  assert.equal(r.ok, true);
  assert.equal(r.titled, true);
});

test("titre différent sans preuve : jamais annoncée ouverte", async () => {
  // Un autre fil, un fil à moitié remplacé, un fil vide, le service de chat muet.
  for (const page of [
    { drawn: ["1795777000009"], service: M },
    { drawn: [M[2], "1795777000009"], service: M },
    { drawn: [], service: M },
    { drawn: M, service: null },
  ]) assert.equal((await openGroup(page)).ok, false);
});
