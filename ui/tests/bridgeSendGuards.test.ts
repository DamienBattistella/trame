// node --test tests/ : gardes d'envoi du pont Teams (teams-bridge.js). Une pièce jointe en
// attente bloque un envoi de texte (bloc compose-state), un message jumeau n'est jamais pris
// pour celui choisi (bloc find-message), et de deux noms au même « @ » le plus long gagne
// (bloc split-mentions).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const between = (name: string) => {
  const a = bridge.indexOf(`// >>> ${name}`);
  const b = bridge.indexOf(`// <<< ${name}`);
  assert.ok(a >= 0 && b > a, `bloc ${name} introuvable`);
  return bridge.slice(a, b);
};

// --- compose-state ---
type Box = { innerText: string; model: { name?: string; data?: string }[]; buttons: string[] };
const compose = (box: Box) => {
  // Le modèle CKEditor, réduit à ce que lit composeState : textes et débuts d'éléments.
  const cke = (b: Box) => ({
    model: {
      document: { getRoot: () => null },
      createRangeIn: () => b.model.map((item) => (item.data !== undefined ? { type: "text", item } : { type: "elementStart", item })),
    },
  });
  const removeButtons = (root: Box) => root.buttons.map((label) => ({ getAttribute: () => label }));
  const composeRoot = (b: Box) => b;
  const flat = (s: string) => (s || "").replace(/\s+/g, " ").trim();
  const REMOVE = /^(remove|supprimer|retirer|delete)\b/i;
  const api = new Function("cke", "removeButtons", "composeRoot", "flat", "REMOVE", `${between("compose-state")}\nreturn { occupied, notEmpty };`)(
    cke, removeButtons, composeRoot, flat, REMOVE);
  return { occupied: api.occupied(box) as boolean, refusal: api.notEmpty(box) as { ok: boolean; busy: boolean; error: string } };
};

test("pièce jointe en attente, éditeur vide : la zone est occupée et le refus la nomme", () => {
  const r = compose({ innerText: "\n", model: [{ name: "paragraph" }], buttons: ["Supprimer plan.pdf"] });
  assert.equal(r.occupied, true);
  assert.equal(r.refusal.ok, false);
  assert.equal(r.refusal.busy, true);
  assert.match(r.refusal.error, /zone de saisie non vide : une pièce jointe \(plan\.pdf\) attend dans Teams/);
});

test("éditeur vide sans pièce jointe : rien ne bloque l'envoi", () => {
  assert.equal(compose({ innerText: "\n", model: [{ name: "paragraph" }], buttons: [] }).occupied, false);
});

test("du texte déjà tapé bloque toujours", () => {
  const r = compose({ innerText: "brouillon", model: [{ name: "paragraph" }, { data: "brouillon" }], buttons: [] });
  assert.equal(r.occupied, true);
  assert.match(r.refusal.error, /du texte/);
});

// --- find-message ---
type Drawn = { id: string; sender: string; text: string };
const finder = (drawn: Drawn[]) => {
  const norm = (s: string) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const thread = () => drawn.map((m) => ({ ...m, el: {} }));
  return new Function("norm", "thread", `${between("find-message")}\nreturn findMessage;`)(norm, thread) as (
    ref: { id?: string; sender?: string; text: string }) => Drawn | null;
};
const OLD = "1795777000001";
const NEW = "1795777000002";

test("id demandé absent de l'écran : le jumeau plus récent n'est pas pris à sa place", () => {
  const find = finder([{ id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "ok" }), null);
});

test("id demandé à l'écran : c'est lui, même avec un jumeau plus récent", () => {
  const find = finder([{ id: OLD, sender: "Ana Martin", text: "ok" }, { id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "ok" })?.id, OLD);
  // Le bon id mais un autre texte : refusé.
  assert.equal(find({ id: OLD, sender: "Ana Martin", text: "autre chose" }), null);
});

test("sans id (ou id qui n'est pas un id de message Teams) : le plus récent de même auteur et texte", () => {
  const find = finder([{ id: OLD, sender: "Ana Martin", text: "ok" }, { id: NEW, sender: "Ana Martin", text: "ok" }]);
  assert.equal(find({ sender: "Ana Martin", text: "ok" })?.id, NEW);
  assert.equal(find({ id: "local-7", sender: "Ana Martin", text: "ok" })?.id, NEW);
  // Message dessiné sans id lisible : la recherche par texte reste possible.
  assert.equal(finder([{ id: "", sender: "Ana Martin", text: "ok" }])({ id: OLD, sender: "Ana Martin", text: "ok" })?.id, "");
});

// --- split-mentions ---
const splitMentions = new Function(`${between("split-mentions")}\nreturn splitMentions;`)() as (
  text: string, names: string[]) => { text?: string; mention?: string }[];

test("un nom préfixe d'un autre ne capture pas son « @ » : le plus long l'emporte", () => {
  const want = [{ mention: "Marc Dupont" }, { text: " et " }, { mention: "Marc" }, { text: " ?" }];
  assert.deepEqual(splitMentions("@Marc Dupont et @Marc ?", ["Marc", "Marc Dupont"]), want);
  assert.deepEqual(splitMentions("@Marc Dupont et @Marc ?", ["Marc Dupont", "Marc"]), want);
});

test("découpage simple inchangé", () => {
  assert.deepEqual(splitMentions("Salut @Ana Lopez, tu vois avec @Marc ?", ["Marc", "Ana Lopez"]), [
    { text: "Salut " }, { mention: "Ana Lopez" }, { text: ", tu vois avec " }, { mention: "Marc" }, { text: " ?" },
  ]);
});

type DrawnSend = { text: string; files: string[] };

const sendWithFileAndMention = async (afterClick: DrawnSend[], mentionError?: string) => {
  const start = bridge.indexOf("    type: async ({ name, text, send, quote, mentions, files }) => {");
  const end = bridge.indexOf("    react: async", start);
  const mentionsStart = bridge.indexOf("  const insertWithMentions = async ");
  const mentionsEnd = bridge.indexOf("  // --- Un message précis", mentionsStart);
  assert.ok(start >= 0 && end > start);
  assert.ok(mentionsStart >= 0 && mentionsEnd > mentionsStart);
  const calls: string[] = [];
  const box = { innerText: "" };
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const dependencies = {
    isOpen: () => true,
    editor: () => box,
    occupied: () => false,
    splitMentions,
    quoteMessage: async () => { calls.push("quote"); },
    attach: async () => { calls.push("attach"); return { how: "menu" }; },
    addMention: async () => {
      calls.push("mention");
      return mentionError;
    },
    mentionsIn: () => Number(calls.includes("mention")),
    endsWithSpace: () => true,
    caretAtEnd: () => {},
    insert: async (_box: unknown, text: string) => {
      assert.equal(text, "voici");
      calls.push("text");
      return "ckeditor";
    },
    hasCode: () => false,
    shownOf: (text: string) => text,
    late: () => false,
    waitFor: async (check: () => boolean) => check(),
    sendReady: () => true,
    sendButton: () => ({ click: () => calls.push("send") }),
    newMessages: () => () => calls.includes("send") ? afterClick : [],
    withoutFileNames: (text: string) => text,
    filesOf: (m: DrawnSend) => m.files.map((name) => ({ name })),
    partsOf: (m: DrawnSend) => ({ text: m.text, quote: { text: "Tu as le rapport ?" }, mentions: ["Ana Lopez"] }),
    messageFiles: {
      missing: (names: string[], messages: DrawnSend[]) =>
        names.filter((name) => !messages.some((m) => m.files.includes(name))),
    },
    flat,
    norm: (s: string) => flat(s).toLowerCase(),
    unquote: () => { calls.push("unquote"); },
    clear: () => { calls.push("clear"); },
    dropLateAttachments: async () => { calls.push("dropFiles"); },
  };
  const type = new Function(
    ...Object.keys(dependencies),
    `${bridge.slice(mentionsStart, mentionsEnd)}\nreturn ({ ${bridge.slice(start, end)} }).type;`,
  )(...Object.values(dependencies));
  const result = await type({
    name: "Discussion",
    text: "@Ana Lopez voici",
    send: true,
    quote: { text: "Tu as le rapport ?" },
    mentions: ["Ana Lopez"],
    files: [{ name: "rapport.pdf" }],
  });
  return { calls, result };
};

test("fichier, mention et citation partent en un clic et se confirment sur le même message", async () => {
  const { calls, result } = await sendWithFileAndMention([{ text: "Ana Lopez voici", files: ["rapport.pdf"] }]);
  assert.deepEqual(calls, ["quote", "attach", "mention", "text", "send"]);
  assert.deepEqual(result, { ok: true });
});

test("voir le texte et le fichier sur deux messages différents ne confirme pas l'envoi", async () => {
  const { calls, result } = await sendWithFileAndMention([
    { text: "Ana Lopez voici", files: [] },
    { text: "Autre message", files: ["rapport.pdf"] },
  ]);
  assert.deepEqual(calls, ["quote", "attach", "mention", "text", "send"]);
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.match(result.error, /rapport\.pdf/);
});

test("mention refusée : la zone est nettoyée et aucun envoi n'est déclenché", async () => {
  const { calls, result } = await sendWithFileAndMention([], "mention non créée");
  assert.deepEqual(calls, ["quote", "attach", "mention", "unquote", "clear", "dropFiles"]);
  assert.deepEqual(result, { ok: false, error: "mention non créée" });
});

for (const quoteInEditor of [false, true]) {
  test(`édition par la page : citation conservée ${quoteInEditor ? "dans le modèle" : "à côté du champ"}`, async () => {
    const start = bridge.indexOf("    edit: async ({ name, message, text }) => {");
    const end = bridge.indexOf("    myphoto:", start);
    assert.ok(start >= 0 && end > start);
    const citation = { sender: "Ana Martin", at: "08:50", text: "En staging ?" };
    const quoteHtml = '<blockquote itemtype="http://schema.skype.com/Reply">En staging ?</blockquote>';
    const quoteSource = (value: string) => value.startsWith(quoteHtml) ? quoteHtml : "";
    let data = quoteHtml + "<p>Je regarde</p>";
    let text = "Je regarde";
    let editing = false;
    const editor = { text, querySelector: () => quoteInEditor ? citation : null };
    const editButton = {};
    const saveButton = {};
    const el = {
      querySelector: () => null,
      querySelectorAll: (selector: string) => selector === '[contenteditable="true"]' ? (editing ? [editor] : []) : [saveButton],
      contains: (node: unknown) => editing && node === editor,
    };
    const partsOf = () => ({ text, quote: citation, mentions: [], cards: [] });
    const dependencies = {
      isOpen: () => true,
      lookup: async () => ({ id: OLD, el }),
      findMessage: () => ({ id: OLD, text }),
      SERVER_ID: /^\d+$/,
      isDeleted: () => false,
      escape: () => { editing = false; },
      unhover: () => {},
      toBottom: () => {},
      partsOf,
      QUOTE_SEL: "blockquote",
      filesOf: () => [],
      imagesOf: () => [],
      barAction: async () => editButton,
      isEdit: () => true,
      late: () => false,
      press: (button: unknown) => {
        editing = button === editButton;
        if (button === saveButton) text = editor.text;
      },
      byId: () => el,
      visible: () => true,
      waitFor: async (check: () => unknown) => check(),
      clear: () => { editor.text = ""; },
      insert: async (_field: unknown, value: string) => { editor.text = value; return "ckeditor"; },
      messageRevision: (value: string) => value.trim(),
      messageParts: (input: unknown) => {
        if (input === el) return partsOf();
        if (input === editor) return { text: editor.text, quote: quoteInEditor ? citation : null };
        return { text: String(input).replace(/<[^>]+>/g, "") };
      },
      chatMessage: { quoteSource, parseHtml: (html: string) => html },
      cke: () => quoteInEditor ? {
        getData: () => data,
        setData: (html: string) => { data = html; editor.text = html.slice(quoteHtml.length).replace(/<[^>]+>/g, ""); },
      } : null,
      esc: (value: string) => value,
      ACTIONABLE: "button",
      norm: (value: string) => value.toLowerCase(),
      label: () => "Enregistrer",
    };
    const edit = new Function(...Object.keys(dependencies), `return ({${bridge.slice(start, end)}}).edit;`)(...Object.values(dependencies));
    const result = await edit({ name: "Groupe", message: { id: OLD, text }, text: "Je vérifie" });
    assert.equal(result.ok, true);
    assert.equal(text, "Je vérifie");
    if (quoteInEditor) assert.equal(data, quoteHtml + "<p>Je vérifie</p>");
  });
}
