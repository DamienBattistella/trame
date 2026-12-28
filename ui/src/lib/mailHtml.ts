import { isLegalStart, unwrapSafeLink } from "./mail.ts";

/**
 * Mise en ordre du HTML d'un mail avant son rendu : Outlook, Word, Gmail et les lettres
 * d'information écrivent le même texte de manières très différentes (paragraphes vides en guise
 * d'interligne, `<br>` empilés, pixels de suivi, liens Safe Links).
 * Les tableaux, eux, sont déjà rendus comme Outlook (voir mailCss). Le nettoyage travaille sur
 * le fragment inerte d'une balise template ; le rendu React n'en
 * reprend ensuite que les éléments et attributs admis (voir MailRichBody).
 */

/** Espaces invisibles qu'Outlook et Word glissent dans les lignes « vides ». */
const INVISIBLE = /[\s ​-‍⁠﻿]/g;
export const isBlankText = (text: string): boolean => !text.replace(INVISIBLE, "");

/** Une image d'1 ou 2 px (ou de taille nulle) : un pixel de suivi, jamais du contenu. */
export const isTrackingPixel = (width?: number, height?: number): boolean =>
  (width !== undefined && width <= 2 && (height === undefined || height <= 2)) ||
  (height !== undefined && height <= 2 && width === undefined);

/** Côté maximal d'une icône (réseau social, téléphone de signature), en pixels. */
const ICON_MAX = 48;
/** Une image s'agrandit au clic, sauf une icône (toutes ses dimensions connues sous 48 px) et
 *  une image posée dans un lien : là, le clic ouvre le lien, comme dans Outlook. */
export const isZoomableImage = ({ linked, width, height }: { linked: boolean; width?: number; height?: number }): boolean => {
  const sides = [width, height].filter((side) => side !== undefined);
  return !linked && !(sides.length > 0 && sides.every((side) => side <= ICON_MAX));
};

/** Attributs d'un lien de mail : `open` est seul à l'ouvrir. Jamais de `target="_blank"` : le plugin
 *  shell de Tauri ouvre lui-même ces liens-là, même après `preventDefault`, donc une deuxième fois. */
export function mailLinkProps(href: string, open: (url: string) => void) {
  const onClick = (event: { preventDefault(): void }) => {
    event.preventDefault();
    open(href);
  };
  return { href, rel: "noopener noreferrer", onClick, onAuxClick: onClick };
}

interface Aligned {
  localName: string;
  parentElement: Aligned | null;
  getAttribute(name: string): string | null;
}
/** Un tableau centré par ce qui le contient (`<td align="center">`, `<center>`), comme dans Outlook :
 *  l'attribut `align` centre aussi les blocs, contrairement à `text-align`. Le plus proche décide,
 *  sans sortir du tableau englobant. */
export function centredByParent(table: Aligned): boolean {
  for (let el = table.parentElement; el && el.localName !== "table"; el = el.parentElement) {
    if (el.localName === "center") return true;
    const align = el.getAttribute("align");
    if (align) return align.toLowerCase() === "center";
  }
  return false;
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

export type ContactIcon = "email" | "phone";

/** Une icône de signature accompagne un lien de contact déjà lisible dans la cellule voisine. */
export function signatureContactIcons(table: HTMLTableElement): ReadonlyMap<Element, ContactIcon> {
  const icons = new Map<Element, ContactIcon>();
  const rows = Array.from(table.rows);
  if (Number(table.getAttribute("border")) > 0 || table.caption ||
      rows.some((row) => Array.from(row.cells).some((cell) => cell.localName === "th"))) return icons;

  for (const row of rows) {
    if (row.cells.length !== 2) continue;
    const [icon, details] = Array.from(row.cells);
    if (!isBlankText(icon.textContent || "") || icon.querySelector("table") || details.querySelector("table")) continue;
    const images = icon.querySelectorAll("img");
    if (images.length !== 1) continue;
    const [image] = images;
    if ((dimension(image, "width") ?? 0) > ICON_MAX || (dimension(image, "height") ?? 0) > ICON_MAX) continue;
    const links = Array.from(details.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
      (link) => !isBlankText(link.textContent || "") && (link.protocol === "mailto:" || link.protocol === "tel:"),
    );
    if (links.length === 1) icons.set(image, links[0].protocol === "mailto:" ? "email" : "phone");
  }
  return icons;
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

/** Plus de deux `<br>` de suite : deux suffisent (une ligne vide). Un `<br>` seul en fin de bloc ne sert à rien. */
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
    const ending = last && count === 0 && parent && BLOCKS.has(parent.localName) && !isBlankText(parent.textContent || "");
    if (count >= 2 || ending) br.remove();
  }
}

const UNREAD = "style, script, title, head, noscript, template, xml";

/** Détache la citation Outlook, y compris les réponses dont l'original est absent de la boîte. */
export function splitQuotedHistory(root: DocumentFragment): DocumentFragment | null {
  const marker = root.querySelector('[id="divRplyFwdMsg" i], blockquote[type="cite"], .gmail_quote');
  // Outlook bureau peut écrire l'en-tête sans identifiant, avec ses libellés en gras.
  const header = marker ?? Array.from(root.querySelectorAll("b, strong")).find((label) => {
    if (!/^(de|from)\s*:\s*$/i.test(label.textContent || "")) return false;
    const block = label.closest("p, div");
    const labels = Array.from(block?.querySelectorAll("b, strong") ?? [], (node) => (node.textContent || "").trim());
    return labels.some((name) => /^(envoyé|sent)\s*:$/i.test(name))
      && labels.some((name) => /^(objet|subject)\s*:$/i.test(name));
  })?.closest("p, div");
  if (!header) return null;

  const range = root.ownerDocument.createRange();
  range.setStartBefore(header);
  range.setEnd(root, root.childNodes.length);
  return range.extractContents();
}

/** Le premier bloc qui commence par une mention légale, s'il est en fin de mail : détaché du
 *  fragment et rendu, pour être montré replié ; rien si elle n'est pas trouvée. */
export function splitLegal(root: DocumentFragment): DocumentFragment | null {
  const doc = root.ownerDocument;
  // Seul compte le texte lu : ni les espaces entre balises, ni le contenu de <style> ou <title>
  // qu'un document Outlook complet garde. Sinon une mention en tête de mail passerait pour finale.
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n && texts.length < 5000; n = walker.nextNode()) {
    if (!isBlankText(n.nodeValue || "") && !n.parentElement?.closest(UNREAD)) texts.push(n as Text);
  }
  const total = texts.reduce((sum, t) => sum + (t.nodeValue || "").length, 0);
  let before = 0;
  for (const n of texts) {
    const text = n.nodeValue || "";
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
      return cut;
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
 * Nettoie le fragment en place : pixels de suivi, liens Safe Links déballés, `<br>` empilés,
 * lignes vides ramenées à un seul écart (`data-trame-gap`).
 */
export function tidyMail(root: DocumentFragment): TidyResult {
  const doc = root.ownerDocument;
  // Le repère d'écart est posé par Trame seul : un mail qui l'écrirait lui-même ne masque rien.
  for (const el of Array.from(root.querySelectorAll("[data-trame-gap]"))) el.removeAttribute("data-trame-gap");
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
  collapseBreaks(root);
  const gaps = collapseSpacers(root, doc);
  return { gaps };
}
