import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractMarkdownFromHtmlFragment,
  looksLikeMarkdown,
  parseMailInline,
  parseMailMarkdown,
} from "../src/lib/mailMarkdown.ts";

interface FakeNode {
  nodeType: number;
  nodeValue?: string;
  localName?: string;
  childNodes: FakeNode[];
  attrs?: Record<string, string>;
  hasAttribute: (name: string) => boolean;
  querySelector: (selector: string) => FakeNode | null;
  querySelectorAll: (selector: string) => FakeNode[];
}

function makeText(value: string): FakeNode {
  return {
    nodeType: 3,
    nodeValue: value,
    childNodes: [],
    hasAttribute: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function makeEl(tag: string, children: FakeNode[] = [], attrs: Record<string, string> = {}): FakeNode {
  const localName = tag.toLowerCase();
  const walk = (node: FakeNode, out: FakeNode[]) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        out.push(child);
        walk(child, out);
      }
    }
  };
  const self: FakeNode = {
    nodeType: 1,
    localName,
    childNodes: children,
    attrs,
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
    querySelector: (selector: string) => self.querySelectorAll(selector)[0] ?? null,
    querySelectorAll: (selector: string) => {
      const all: FakeNode[] = [];
      walk(self, all);
      if (selector === "*") return all;
      const tags = new Set(selector.split(",").map((part) => part.trim().toLowerCase()));
      return all.filter((node) => node.localName !== undefined && tags.has(node.localName));
    },
  };
  return self;
}

test("looksLikeMarkdown détecte le Markdown courant et ignore le texte simple", () => {
  assert.equal(looksLikeMarkdown("Bonjour,\n\nMerci pour ton retour.\nCordialement"), false);
  assert.equal(looksLikeMarkdown("Prix : 5 * 10 = 50 euros"), false);
  assert.equal(looksLikeMarkdown("Fichier get_meeting_transcript.ts"), false);

  assert.equal(looksLikeMarkdown("Voir `core-dematerialization` (v3.6.0)"), true);
  assert.equal(looksLikeMarkdown("1. **Emplacement** : `50mb`"), true);
  assert.equal(looksLikeMarkdown("## Diagnostic\n- Point 1\n- Point 2"), true);
  assert.equal(looksLikeMarkdown("Voir [la doc](https://exemple.fr/doc)"), true);
  assert.equal(looksLikeMarkdown("```ts\nconst x = 1;\n```"), true);
});

test("parseMailMarkdown parse le mail réel de diagnostic avec liste numérotée, gras et code", () => {
  const sample = [
    "J'ai vérifié dans le code de `core-dematerialization` (v3.6.0) : le diagnostic est bien exact sur la cause, avec deux précisions importantes :",
    "",
    "1. **Emplacement de la limite** : la limite de `50mb` n'est pas dans `clean-architecture-utils`.",
    "2. **Seuil réel** : la route legacy `POST /legacy/dump-demat` rejette au-delà de **~37 Mo**.",
    "",
    "C'est bien ce rejet qui explique la seconde erreur : `ARCHMODE = 'N'`.",
  ].join("\n");

  const blocks = parseMailMarkdown(sample);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, "paragraph");
  assert.equal(blocks[1].kind, "list");
  if (blocks[1].kind === "list") {
    assert.equal(blocks[1].ordered, true);
    assert.equal(blocks[1].start, undefined);
    assert.equal(blocks[1].items.length, 2);
    assert.equal(
      blocks[1].items[0].text,
      "**Emplacement de la limite** : la limite de `50mb` n'est pas dans `clean-architecture-utils`.",
    );
  }
  assert.equal(blocks[2].kind, "paragraph");

  const segments = parseMailInline("**Emplacement** : `50mb`");
  assert.deepEqual(segments, [
    { kind: "strong", text: "Emplacement" },
    { kind: "text", text: " : " },
    { kind: "code", text: "50mb" },
  ]);
});

test("parseMailMarkdown supporte titres, listes à puces/cases, citations, blocs de code, séparateurs et tableaux", () => {
  const md = [
    "## Résumé",
    "",
    "- [x] Vérifier `express.json`",
    "- [ ] Augmenter la limite",
    "",
    "> Citation importante",
    "> Deuxième ligne",
    "",
    "```json",
    '{"limit": "100mb"}',
    "```",
    "",
    "---",
    "",
    "| Route | Limite |",
    "| --- | --- |",
    "| `/dump-demat` | `50mb` |",
  ].join("\n");

  const blocks = parseMailMarkdown(md);
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "list", "blockquote", "code", "hr", "table"],
  );
  if (blocks[0].kind === "heading") {
    assert.equal(blocks[0].level, 2);
    assert.equal(blocks[0].text, "Résumé");
  }
  if (blocks[1].kind === "list") {
    assert.equal(blocks[1].ordered, false);
    assert.deepEqual(blocks[1].items, [
      { text: "Vérifier `express.json`", checked: true },
      { text: "Augmenter la limite", checked: false },
    ]);
  }
  if (blocks[2].kind === "blockquote") {
    assert.deepEqual(blocks[2].lines, ["Citation importante", "Deuxième ligne"]);
  }
  if (blocks[3].kind === "code") {
    assert.equal(blocks[3].lang, "json");
    assert.equal(blocks[3].code, '{"limit": "100mb"}');
  }
  if (blocks[5].kind === "table") {
    assert.deepEqual(blocks[5].head, ["Route", "Limite"]);
    assert.deepEqual(blocks[5].rows, [["`/dump-demat`", "`50mb`"]]);
  }
});

test("extractMarkdownFromHtmlFragment extrait le Markdown d'un fragment HTML simple (Outlook/Trame)", () => {
  const fragment = makeEl("fragment", [
    makeEl("div", [
      makeEl("p", [makeText("J'ai vérifié `core-dematerialization` :")]),
      makeEl("p", [
        makeText("1. **Premier point**"),
        makeEl("br"),
        makeText("2. **Second point**"),
      ]),
    ]),
  ]);

  const extracted = extractMarkdownFromHtmlFragment(fragment as unknown as ParentNode);
  assert.equal(
    extracted,
    "J'ai vérifié `core-dematerialization` :\n\n1. **Premier point**\n2. **Second point**",
  );
});

test("extractMarkdownFromHtmlFragment ignore un mail déjà mis en forme en HTML riche ou sans Markdown", () => {
  const richHtml = makeEl("fragment", [
    makeEl("p", [makeText("Bonjour "), makeEl("strong", [makeText("Damien")]), makeText(" `code`")]),
  ]);
  assert.equal(extractMarkdownFromHtmlFragment(richHtml as unknown as ParentNode), null);

  const plainWithoutMarkdown = makeEl("fragment", [
    makeEl("p", [makeText("Bonjour, merci pour ton message.")]),
  ]);
  assert.equal(extractMarkdownFromHtmlFragment(plainWithoutMarkdown as unknown as ParentNode), null);
});
