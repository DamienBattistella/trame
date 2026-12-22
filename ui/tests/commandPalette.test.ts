// node --test tests/ : la palette Ctrl+K et les raccourcis clavier, sans navigateur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterPalette, type PaletteCommand } from "../src/lib/commandPalette.ts";
import { altLetter, conversationActionFromKey, isNewConversationKey, isSearchKey, sectionFromKey } from "../src/lib/shortcuts.ts";

type Conv = { name: string; fav?: boolean };
const convs: Conv[] = [{ name: "Équipe Produit", fav: true }, { name: "Lucas Bernard" }, { name: "Archive projet" }];
const cmd = (id: string, label: string, extra: Partial<PaletteCommand> = {}): PaletteCommand => ({ id, label, group: "Discussions", run: () => {}, ...extra });
const commands = [cmd("new", "Nouvelle conversation"), cmd("archive", "Archiver", { group: "Lucas Bernard" }), cmd("pause", "Mettre l'agent en pause", { keywords: ["reprise"] })];
const opts = { name: (c: Conv) => c.name, favorite: (c: Conv) => Boolean(c.fav) };
const labels = (q: string) =>
  filterPalette(q, convs, commands, opts).map((e) => (e.kind === "command" ? `> ${e.item.label}` : e.item.name));

test("sans recherche : les conversations, puis toutes les commandes", () => {
  assert.deepEqual(labels(""), ["Équipe Produit", "Lucas Bernard", "Archive projet", "> Nouvelle conversation", "> Archiver", "> Mettre l'agent en pause"]);
});

test("« > » ne garde que les commandes, et filtre sur ce qui suit", () => {
  assert.deepEqual(labels(">"), ["> Nouvelle conversation", "> Archiver", "> Mettre l'agent en pause"]);
  assert.deepEqual(labels("> nouv"), ["> Nouvelle conversation"]);
});

test("un début de mot passe avant un milieu, conversations d'abord à égalité", () => {
  // « arch » commence « Archive projet » et « Archiver » ; la conversation reste devant.
  assert.deepEqual(labels("arch"), ["Archive projet", "> Archiver"]);
  // « conv » est au milieu de rien, au début de « conversation » : la commande sort seule.
  assert.deepEqual(labels("conv"), ["> Nouvelle conversation"]);
});

test("accents, rubrique et mots-clés retrouvent une commande", () => {
  assert.deepEqual(labels("equipe"), ["Équipe Produit"]);
  assert.deepEqual(labels("reprise"), ["> Mettre l'agent en pause"]);
  // La rubrique (le nom de la conversation ouverte) retrouve aussi ses actions.
  assert.deepEqual(labels("lucas"), ["Lucas Bernard", "> Archiver"]);
});

test("une commande « à chercher » reste hors de la liste de départ et sort par ses mots-clés", () => {
  const pane = cmd("settings:safety", "Réglages › Sécurité", { keywords: ["Compte à rebours avant envoi auto"], searchOnly: true });
  const ids = (q: string) => filterPalette(q, convs, [...commands, pane], opts).flatMap((e) => (e.kind === "command" ? [e.item.id] : []));
  assert.equal(ids("").includes("settings:safety"), false);
  assert.equal(ids(">").includes("settings:safety"), false);
  assert.deepEqual(ids("rebours"), ["settings:safety"]);
});

test("les favoris passent devant à rang égal", () => {
  const two: Conv[] = [{ name: "Paul" }, { name: "Pauline", fav: true }];
  const r = filterPalette("pau", two, [], opts).map((e) => (e.kind === "conversation" ? e.item.name : ""));
  assert.deepEqual(r, ["Pauline", "Paul"]);
});

test("sans recherche, `idle` laisse les commandes à portée ; une recherche porte sur toutes les conversations", () => {
  const few = (q: string) => filterPalette(q, convs, commands, { ...opts, idle: 1 }).map((e) => (e.kind === "command" ? `> ${e.item.label}` : e.item.name));
  assert.deepEqual(few("").slice(0, 2), ["Équipe Produit", "> Nouvelle conversation"]);
  assert.deepEqual(few("archive p"), ["Archive projet"]);
});

test("chercher dans une section : proposé en dernier, avec le texte tapé, jamais parmi les seules commandes", () => {
  let asked = "";
  const searches = [{ id: "s", label: (t: string) => `Chercher « ${t} »`, run: (t: string) => void (asked = t) }];
  const find = (q: string) => filterPalette(q, convs, commands, { ...opts, searches });
  const last = find(" Lucas ").at(-1)!;
  assert.ok(last.kind === "command" && last.item.label === "Chercher « Lucas »");
  last.item.run();
  assert.equal(asked, "Lucas");
  assert.equal(find("rien à ce nom").length, 1);
  assert.equal(find("").some((e) => e.kind === "command" && e.item.id === "s"), false);
  assert.equal(find("> lucas").some((e) => e.kind === "command" && e.item.id === "s"), false);
});

const key = (k: Partial<KeyboardEvent>) => ({ key: "", code: "", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...k }) as KeyboardEvent;

test("Alt+lettre : la lettre tapée (AZERTY compris), jamais avec Ctrl (AltGr) ni Maj", () => {
  assert.equal(altLetter(key({ altKey: true, key: "a", code: "KeyQ" })), "a");
  assert.equal(altLetter(key({ altKey: true, key: "å", code: "KeyA" })), "a");
  assert.equal(altLetter(key({ altKey: true, ctrlKey: true, key: "a" })), null);
  assert.equal(altLetter(key({ altKey: true, shiftKey: true, key: "A" })), null);
  assert.equal(altLetter(key({ key: "a" })), null);
});

test("actions de conversation : Alt+F, M, A, et rien d'autre (tout est suivi : plus d'Alt+S)", () => {
  assert.equal(conversationActionFromKey(key({ altKey: true, key: "f" })), "favorite");
  assert.equal(conversationActionFromKey(key({ altKey: true, key: "s" })), null);
  assert.equal(conversationActionFromKey(key({ altKey: true, key: "m" })), "read");
  assert.equal(conversationActionFromKey(key({ altKey: true, key: "a" })), "archive");
  assert.equal(conversationActionFromKey(key({ altKey: true, key: "d" })), null);
});

test("Ctrl+N et Ctrl+F, sans Maj ni Alt", () => {
  assert.ok(isNewConversationKey(key({ ctrlKey: true, key: "n" })));
  assert.ok(isNewConversationKey(key({ metaKey: true, key: "N" })));
  assert.ok(!isNewConversationKey(key({ ctrlKey: true, shiftKey: true, key: "N" })));
  assert.ok(isSearchKey(key({ ctrlKey: true, key: "f" })));
  assert.ok(!isSearchKey(key({ ctrlKey: true, altKey: true, key: "f" })));
});

test("Ctrl+5 ouvre Organigram sur la rangée AZERTY et le pavé numérique", () => {
  assert.equal(sectionFromKey({ ctrlKey: true, code: "Digit5", key: "(" } as KeyboardEvent), "organigram");
  assert.equal(sectionFromKey({ ctrlKey: true, code: "Numpad5", key: "5" } as KeyboardEvent), "organigram");
  assert.equal(sectionFromKey({ ctrlKey: true, code: "Comma", key: "," } as KeyboardEvent), "settings");
});
