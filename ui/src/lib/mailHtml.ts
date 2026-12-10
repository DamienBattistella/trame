import { isLegalStart, unwrapSafeLink } from "./mail.ts";

/**
 * Mise en ordre du HTML d'un mail avant son rendu : Outlook, Word, Gmail et les lettres
 * d'information écrivent le même texte de manières très différentes (paragraphes vides en guise
 * d'interligne, `<br>` empilés, tableaux de mise en page, pixels de suivi, liens Safe Links).
 * Le nettoyage travaille sur le fragment inerte d'une balise template ; le rendu React n'en
 * reprend ensuite que les éléments et attributs admis (voir MailRichBody).
 */

/** Espaces invisibles qu'Outlook et Word glissent dans les lignes « vides ». */
const INVISIBLE = /[\s ​-‍⁠﻿]/g;
export const isBlankText = (text: string): boolean => !text.replace(INVISIBLE, "");

/** Une image d'1 ou 2 px (ou de taille nulle) : un pixel de suivi, jamais du contenu. */
export const isTrackingPixel = (width?: number, height?: number): boolean =>
  (width !== undefined && width <= 2 && (height === undefined || height <= 2)) ||
  (height !== undefined && height <= 2 && width === undefined);

/** Ce que l'on sait d'un tableau pour décider s'il sert à la mise en page ou porte des données. */
export interface TableShape {
  role: string;
  border: string;
  headers: boolean;
  rows: number;
  columns: number;
  nested: boolean;
  contactIcons?: boolean;
}

/**
 * Un tableau de mise en page (signature, lettre d'information, mise en forme Word) : rendu sans
 * bordure. Un tableau de données garde sa grille.
 */
export function isLayoutTable(t: TableShape): boolean {
  if (/^(?:presentation|none)$/i.test(t.role)) return true;
  if (t.headers || (Number(t.border) || 0) > 0) return false;
  return t.contactIcons === true || t.nested || t.rows <= 1 || t.columns <= 1;
}

/** Longueur au-delà de laquelle une fin de mail n'est plus une mention légale qu'on replie. */
const LEGAL_MAX = 3000;
const BLOCKS = new Set(["address", "blockquote", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ol", "p", "pre", "table", "td", "th", "tr", "ul"]);
const SOLID = "img, table, hr, iframe, video, svg, object";

/** Un bloc sans texte ni image : la ligne vide d'Outlook (`<p>&nbsp;</p>`, `<div><br></div>`). */
function isSpacer(node: Node): node is HTMLElement {
  if (node.nodeType !== 1) return false;
  const el = node as HTMLElement;
  if (el.localName !== "p" && el.localName !== "div") return false;
  return isBlankText(el.textContent || "") && !el.querySelector(SOLID);
}

const isWhitespace = (node: Node | null) => node?.nodeType === 3 && isBlankText(node.nodeValue || "");
const isBr = (node: Node | null): node is HTMLElement => node?.nodeType === 1 && (node as Element).localName === "br";

function dimension(el: Element, name: "width" | "height"): number | undefined {
  const raw = el.getAttribute(name) || (el as HTMLElement).style?.[name] || "";
  const px = /^\s*(\d{1,5})(?:\.\d+)?\s*(?:px)?\s*$/i.exec(raw);
  return px ? Number(px[1]) : undefined;
}

function markLayoutTable(table: HTMLTableElement) {
  const rows = Array.from(table.rows);
  const iconRows: { image: HTMLImageElement; kind: "email" | "phone" }[] = [];
  for (const row of rows) {
    const cells = Array.from(row.cells);
    if (cells.length !== 2 || cells.some((cell) => cell.querySelector("table"))) continue;
    const [icon, details] = cells;
    const images = icon.querySelectorAll("img");
    if (images.length !== 1 || !isBlankText(icon.textContent || "")) continue;
    const links = Array.from(details.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
      (link) => /^(?:mailto|tel):/i.test(link.getAttribute("href")?.trim() || "") && !isBlankText(link.textContent || ""),
    );
    if (links.length !== 1) continue;
    iconRows.push({ image: images[0], kind: links[0].protocol === "mailto:" ? "email" : "phone" });
  }
  if (isLayoutTable({
    role: table.getAttribute("role") || "",
    border: table.getAttribute("border") || "",
    headers: rows.some((row) => Array.from(row.cells).some((cell) => cell.localName === "th")),
    rows: rows.length,
    columns: Math.max(0, ...rows.map((r) => r.cells.length)),
    nested: Boolean(table.querySelector("table")),
    contactIcons: iconRows.length > 0,
  })) {
    table.setAttribute("data-trame-layout", "");
    if (iconRows.length) table.setAttribute("data-trame-contact-layout", "");
    for (const { image, kind } of iconRows) image.setAttribute("data-trame-contact-icon", kind);
  }
}

/** Suite de lignes vides ramenée à un seul écart ; aucune en début ni en fin de conteneur. */
function collapseSpacers(parent: ParentNode, doc: Document): boolean {
  let found = false;
  const children = Array.from(parent.childNodes);
  let run: HTMLElement[] = [];
  const flush = (atEdge: boolean) => {
    if (!run.length) return;
    found ||= !atEdge;
    const keep = atEdge ? null : doc.createElement("div");
    if (keep) {
      keep.setAttribute("data-trame-gap", "");
      run[0].before(keep);
    }
    for (const el of run) el.remove();
    run = [];
  };
  let seenContent = false;
  for (const child of children) {
    if (isWhitespace(child)) continue;
    if (isSpacer(child)) {
      run.push(child);
      continue;
    }
    flush(!seenContent);
    seenContent = true;
    if (child.nodeType === 1) found = collapseSpacers(child as Element, doc) || found;
  }
  flush(true);
  return found;
}

/** Plus de deux `<br>` de suite : deux suffisent (une ligne vide). Un `<br>` en fin de bloc ne sert à rien. */
function collapseBreaks(root: DocumentFragment) {
  for (const br of Array.from(root.querySelectorAll("br"))) {
    if (!br.parentNode) continue;
    let count = 0;
    for (let n: Node | null = br.previousSibling; n; n = n.previousSibling) {
      if (isWhitespace(n)) continue;
      if (isBr(n)) count++;
      else break;
    }
    let last = true;
    for (let n: Node | null = br.nextSibling; n; n = n.nextSibling) {
      if (isWhitespace(n)) continue;
      last = false;
      break;
    }
    const parent = br.parentElement;
    if (count >= 2 || (last && parent && BLOCKS.has(parent.localName) && !isBlankText(parent.textContent || ""))) br.remove();
  }
}

/** Le premier bloc qui commence par une mention légale, s'il est en fin de mail : détaché du
 *  fragment et rendu, pour être montré replié ; rien si elle n'est pas trouvée. */
export function splitLegal(root: DocumentFragment): DocumentFragment | null {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const total = (root.textContent || "").length;
  let before = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue || "";
    if (isBlankText(text)) {
      before += text.length;
      continue;
    }
    // Le bloc qui porte ce texte, s'il commence bien par lui (pas une phrase au milieu d'un paragraphe).
    let block: Node = n;
    while (block.parentNode && block.parentNode !== root && !BLOCKS.has((block as Element).localName ?? "")) block = block.parentNode;
    const blockText = (block.textContent || "").replace(INVISIBLE, " ").trim();
    if (before > 0 && isLegalStart(blockText) && total - before < LEGAL_MAX) {
      const range = doc.createRange();
      range.setStartBefore(block);
      range.setEnd(root, root.childNodes.length);
      const cut = range.extractContents();
      // L'écart qui séparait le texte de la mention ne sert plus à rien en fin de corps.
      for (let last = root.lastChild; last && (isWhitespace(last) || (last as Element).hasAttribute?.("data-trame-gap")); last = root.lastChild) last.remove();
      return isBlankText(cut.textContent || "") ? null : cut;
    }
    before += text.length;
  }
  return null;
}

export interface TidyResult {
  /** Le mail espaçait ses paragraphes par des lignes vides : les marges des paragraphes sont retirées. */
  gaps: boolean;
}

/**
 * Nettoie le fragment en place : pixels de suivi, liens Safe Links déballés, tableaux de mise en
 * page marqués (`data-trame-layout`), `<br>` empilés, lignes vides ramenées à un seul écart
 * (`data-trame-gap`).
 */
export function tidyMail(root: DocumentFragment): TidyResult {
  const doc = root.ownerDocument;
  for (const img of Array.from(root.querySelectorAll("img"))) {
    if (isTrackingPixel(dimension(img, "width"), dimension(img, "height"))) img.remove();
  }
  for (const a of Array.from(root.querySelectorAll("a[href]"))) {
    const href = a.getAttribute("href") || "";
    const plain = unwrapSafeLink(href);
    if (plain === href) continue;
    a.setAttribute("href", plain);
    // Le lien écrit en clair dans le texte montre l'adresse protégée, pas celle d'Outlook.
    if ((a.textContent || "").trim() === href && !a.querySelector("*")) a.textContent = plain;
  }
  for (const table of root.querySelectorAll("table")) markLayoutTable(table);
  collapseBreaks(root);
  const gaps = collapseSpacers(root, doc);
  return { gaps };
}
