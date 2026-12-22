import { createElement, Fragment, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight, ImageOff, Mail, Phone } from "lucide-react";
import { ImageViewer } from "@/components/ImageViewer";
import { openExternal } from "@/desktop";
import { isTeamsRule } from "@/lib/mailMeeting";
import { centredByParent, isTrackingPixel, isZoomableImage, signatureContactIcons, splitLegal, splitQuotedHistory, tidyMail, type ContactIcon } from "@/lib/mailHtml";
import { backgroundColor, cssBorder, cssLength, cssPadding, fontSize, fontTagSize, textColor } from "@/lib/mailCss";
import { extractMarkdownFromHtmlFragment, parseMailInline, parseMailMarkdown } from "@/lib/mailMarkdown";
import { cn } from "@/lib/utils";

const ELEMENTS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "code", "col", "colgroup", "dd", "div", "dl", "dt",
  "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "li", "ol", "p", "pre", "s", "small",
  "span", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
]);
const OMIT = new Set(["button", "head", "iframe", "input", "noscript", "object", "script", "select", "style", "template", "textarea", "title"]);
/** Les éléments dont le fond déclaré est montré : tableaux, cellules, blocs, liens-boutons. */
const BACKGROUNDS = new Set(["table", "tr", "th", "td", "div", "p", "a", "span"]);
/** Les éléments dont la marge intérieure et les traits déclarés sont gardés. */
const BOXES = new Set(["table", "th", "td", "div", "p", "a", "span", "h1", "h2", "h3", "h4", "h5", "h6"]);
/** Les adresses qu'un lien du mail peut ouvrir. */
const LINKS = ["https:", "http:", "mailto:", "tel:"];
const SIDES = ["Top", "Right", "Bottom", "Left"] as const;

/** Ce qu'un tableau transmet à ses cellules : marge intérieure (cellpadding), cadre (border="1"). */
interface TableContext {
  padding?: string;
  bordered: boolean;
  contactIcons?: ReadonlyMap<Element, ContactIcon>;
}
const NO_TABLE: TableContext = { bordered: false };

function urlFor(value: string | null, protocols: string[]): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function mailStyle(element: HTMLElement, table: TableContext): CSSProperties {
  const { style, localName } = element;
  const css: CSSProperties = {};
  const align = style.textAlign || (localName === "table" ? "" : element.getAttribute("align")) || "";
  if (align === "left" || align === "right" || align === "center" || align === "justify") css.textAlign = align;
  if (style.fontWeight === "bold" || /^[6-9]00$/.test(style.fontWeight)) css.fontWeight = "bold";
  if (style.fontStyle === "italic") css.fontStyle = "italic";
  const decoration = style.textDecorationLine || style.textDecoration;
  if (decoration === "underline" || decoration === "line-through" || decoration === "none") css.textDecorationLine = decoration;
  // Couleur et taille du texte : un titre bleu en grand, un pied de mail gris en petit, comme
  // dans Outlook. Les liens gardent la couleur des liens du thème.
  if (localName !== "a") css.color = textColor(style.color || (localName === "font" ? element.getAttribute("color") : ""));
  css.fontSize = fontSize(style.fontSize) ?? (localName === "font" ? fontTagSize(element.getAttribute("size")) : undefined);

  if (BACKGROUNDS.has(localName)) css.backgroundColor = backgroundColor(style.backgroundColor || element.getAttribute("bgcolor"));
  if (BOXES.has(localName)) {
    for (const side of SIDES) {
      const border = cssBorder(style[`border${side}Width`], style[`border${side}Style`], style[`border${side}Color`]);
      if (border) css[`border${side}`] = border;
    }
    const padding = cssPadding(style.padding) ?? (localName === "td" || localName === "th" ? table.padding : undefined);
    if (padding) css.padding = padding;
  }
  if (localName === "table") {
    const width = cssLength(style.width || element.getAttribute("width"));
    if (width) css.inlineSize = width;
    // Un tableau centré (align="center", le sien ou celui de sa cellule, ou marges automatiques) :
    // le gabarit d'un mail mis en page.
    const own = element.getAttribute("align");
    const centred = (own ? own.toLowerCase() === "center" : centredByParent(element)) ||
      (style.marginLeft === "auto" && style.marginRight === "auto");
    if (centred) css.marginInline = "auto";
  }
  if (localName === "td" || localName === "th") {
    const width = cssLength(style.width || element.getAttribute("width"));
    if (width) css.inlineSize = width;
    const height = cssLength(style.height || element.getAttribute("height"), 200);
    if (height && !height.endsWith("%")) {
      css.blockSize = height;
      const heightPx = Number.parseFloat(height);
      if (heightPx > 0 && heightPx <= 12 && !(element.textContent || "").replace(/[\s\u00a0]/g, "")) {
        css.fontSize = "1px";
        css.lineHeight = height;
        css.padding = "0px";
      }
    }
    const valign = (style.verticalAlign || element.getAttribute("valign") || "").toLowerCase();
    if (valign === "top" || valign === "middle" || valign === "bottom") css.verticalAlign = valign;
  }
  if (localName === "a" && css.backgroundColor) css.display = "inline-block";
  for (const k of Object.keys(css) as (keyof CSSProperties)[]) if (css[k] === undefined) delete css[k];
  return css;
}

/** Clé d'une image `cid:` : sans le préfixe ni les chevrons, décodée, en minuscules (comme le pont). */
export function cidKey(source: string): string {
  let key = source.trim().replace(/^cid:/i, "").replace(/^<|>$/g, "");
  try {
    key = decodeURIComponent(key);
  } catch {
    // un % isolé : la clé reste telle quelle
  }
  return key.toLowerCase().slice(0, 300);
}

type InlineImages = Readonly<Record<string, string>>;

/** Une image du corps : agrandie au clic dans la visionneuse, comme dans Discussions. `linked` : elle
 *  est posée dans un lien, que le clic ouvre. */
function MailImage({ source, alt, width, height, contact, linked }: {
  source: string; alt: string; width?: number; height?: number; contact?: ContactIcon; linked: boolean;
}) {
  const [requested, setRequested] = useState(false);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  // Sans taille déclarée, la vraie taille de l'image dit si c'est une icône.
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/\s]+=*$/i.test(source);
  const remote = urlFor(source, ["https:"]);
  const label = alt || "Image du message";
  if (failed || (!embedded && !remote)) {
    if (contact) {
      const Icon = contact === "email" ? Mail : Phone;
      return <Icon className="mail-contact-icon" aria-hidden />;
    }
    const text = failed ? `${label} (indisponible)` : `${label} (Outlook)`;
    // Une petite image de taille connue (logo, icône) : un emplacement à sa taille, comme une
    // image absente dans Outlook, plutôt qu'un texte qui casserait la mise en page.
    if (width && height && width <= 160 && height <= 160) {
      return (
        <span role="img" aria-label={text} title={text} style={{ width, height }}
          className="inline-flex items-center justify-center rounded border border-dashed text-muted-foreground align-middle">
          <ImageOff className="size-4" aria-hidden />
        </span>
      );
    }
    return <span className="text-muted-foreground">{text}</span>;
  }
  if (remote && !requested) {
    return <button type="button" className="my-1 rounded-md border px-2 py-1 text-xs text-link hover:bg-muted" onClick={() => setRequested(true)}>Afficher l’image{alt ? ` · ${alt}` : ""}</button>;
  }
  const src = embedded ? source : remote!;
  const sized = width !== undefined || height !== undefined;
  const image = (
    <img src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={() => setFailed(true)}
      onLoad={sized ? undefined : ({ currentTarget: { naturalWidth, naturalHeight } }) => setNatural({ width: naturalWidth, height: naturalHeight })} />
  );
  if (!isZoomableImage({ linked, ...(sized ? { width, height } : natural) })) return image;
  return (
    <>
      <button type="button" className="mail-image" title="Agrandir l'image" aria-label={`Agrandir l'image${alt ? ` : ${alt}` : ""}`}
        onClick={() => setZoom(true)}>
        {image}
      </button>
      <ImageViewer open={zoom} onOpenChange={setZoom} src={src} width={0} height={0} alt={label} />
    </>
  );
}

/** Largeur ou hauteur déclarée par le mail (attribut ou style en px), bornée ; sinon rien. */
function dimension(element: HTMLElement, name: "width" | "height"): number | undefined {
  const raw = element.getAttribute(name) || element.style[name] || "";
  const px = /^\s*(\d{1,5})(?:\.\d+)?\s*(?:px)?\s*$/i.exec(raw);
  const n = px ? Number(px[1]) : 0;
  return n > 0 ? Math.min(n, 4000) : undefined;
}

function renderMailNode(node: Node, key: number, depth: number, images: InlineImages, table: TableContext = NO_TABLE): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
  if (!(node instanceof HTMLElement) || OMIT.has(node.localName) || depth > 80) return null;
  if (node.hidden || node.style.display === "none" || node.style.visibility === "hidden") return null;
  const tag = node.localName;
  if (tag === "img") {
    const raw = node.getAttribute("src") || "";
    // Une image insérée (`cid:`) prend le contenu que le pont a lu pour ce mail, s'il l'a lu.
    const source = /^\s*cid:/i.test(raw) ? images[cidKey(raw)] || raw : raw;
    const width = dimension(node, "width");
    const height = dimension(node, "height");
    if (width && height && isTrackingPixel(width, height)) return null;
    const linked = Boolean(urlFor(node.closest("a")?.getAttribute("href") ?? null, LINKS));
    return <MailImage key={`${key}:${raw}`} source={source} alt={node.getAttribute("alt") || ""}
      width={width} height={height} contact={table.contactIcons?.get(node)} linked={linked} />;
  }
  // Une suite de lignes vides du mail, ramenée à un seul écart (voir tidyMail).
  if (node.hasAttribute("data-trame-gap")) return <div key={key} className="mail-gap" aria-hidden />;
  // Un tableau donne à ses cellules sa marge intérieure et son cadre ; un tableau imbriqué repart de zéro.
  const inner: TableContext = tag === "table"
    ? {
        padding: cssPadding(node.getAttribute("cellpadding")),
        bordered: Number(node.getAttribute("border")) > 0,
        contactIcons: signatureContactIcons(node as HTMLTableElement),
      }
    : table;
  const children = Array.from(node.childNodes, (child, index) => renderMailNode(child, index, depth + 1, images, inner));
  // `<font>` et `<center>`, encore écrits par les gabarits de mails : leur couleur, leur taille, leur centrage.
  if (tag === "font") {
    const style = mailStyle(node, table);
    return Object.keys(style).length ? createElement("span", { key, style }, children) : createElement(Fragment, { key }, children);
  }
  if (tag === "center") return createElement("div", { key, style: { ...mailStyle(node, table), textAlign: "center" } }, children);
  if (!ELEMENTS.has(tag)) return createElement(Fragment, { key }, children);

  const props: Record<string, unknown> = { key, style: mailStyle(node, table) };
  if (node.dir === "ltr" || node.dir === "rtl" || node.dir === "auto") props.dir = node.dir;
  if (tag === "a") {
    const href = urlFor(node.getAttribute("href"), LINKS);
    if (!href) return createElement("span", props, children);
    props.href = href;
    // Une URL collée en texte du lien peut se couper n'importe où ; un mot court (« LINK ») jamais.
    if (/\S{30,}/.test(node.textContent || "")) props.className = "mail-long-link";
    props.target = "_blank";
    props.rel = "noopener noreferrer";
    props.onClick = (event: React.MouseEvent) => {
      event.preventDefault();
      void openExternal(href);
    };
    props.onAuxClick = props.onClick;
  }
  if (tag === "th" || tag === "td") {
    const cell = node as HTMLTableCellElement;
    props.colSpan = Math.min(cell.colSpan, 100);
    props.rowSpan = Math.min(cell.rowSpan, 200);
    if (tag === "th" && cell.scope) props.scope = cell.scope;
  }
  if (tag === "col" || tag === "colgroup") props.span = Math.min((node as HTMLTableColElement).span, 100);
  if (tag === "ol" && node.hasAttribute("start")) props.start = (node as HTMLOListElement).start;
  if (tag === "br" || tag === "hr" || tag === "col") return createElement(tag, props);
  if (tag === "table" && inner.bordered) props.className = "mail-table-bordered";
  const signature = tag === "table" && Boolean(inner.contactIcons?.size);
  if (signature) {
    props.role = "presentation";
    props.className = "mail-contact-layout";
  }
  const element = createElement(tag, props, children);
  if (tag !== "table") return element;
  if (signature) return <div key={key} className="mail-table-scroll">{element}</div>;
  return <div key={key} className="mail-table-scroll" tabIndex={0} role="region" aria-label="Tableau du message">{element}</div>;
}

/**
 * Détache le pied d'invitation Teams (ligne de soulignés, « Réunion Microsoft Teams », numéros,
 * code) du corps : il est rendu à part, replié. Rien n'est détaché si ce pied n'est pas trouvé.
 */
function detachTeamsFooter(content: DocumentFragment): DocumentFragment | null {
  const walker = content.ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n && texts.length < 5000; n = walker.nextNode()) texts.push(n as Text);
  for (let i = 0; i < texts.length; i++) {
    const own = texts[i].nodeValue || "";
    if (!/_{20,}/.test(own)) continue;
    let following = "";
    for (let j = i + 1; j < texts.length && following.length < 400; j++) following += `${texts[j].nodeValue || ""}\n`;
    if (!isTeamsRule(own, following)) continue;
    const range = content.ownerDocument.createRange();
    range.setStartBefore(texts[i]);
    range.setEnd(content, content.childNodes.length);
    return range.extractContents();
  }
  return null;
}

const hasContent = (nodes: ReactNode[]) => nodes.some((node) => (typeof node === "string" ? node.trim() : node != null));

/** Une balise template garde le document inerte pendant l'analyse. React reçoit uniquement
 * les éléments et attributs reconstruits ci-dessus. `meeting` : le pied d'invitation Teams est
 * replié sous un bouton (la carte de la réunion porte déjà « Rejoindre »). */

function renderMailInline(text: string, prefix = "in"): ReactNode[] {
  let segmentIndex = 0;
  return parseMailInline(text).map((segment) => {
    const key = `${prefix}-${segmentIndex++}`;
    if (segment.kind === "text") return segment.text;
    if (segment.kind === "code") return <code key={key} className="mail-md-code">{segment.text}</code>;
    if (segment.kind === "strong") return <strong key={key}>{renderMailInline(segment.text, key)}</strong>;
    if (segment.kind === "em") return <em key={key}>{renderMailInline(segment.text, key)}</em>;
    const href = urlFor(segment.href, ["https:", "http:"]);
    if (!href) return segment.text;
    return (
      <a
        key={key}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault();
          void openExternal(href);
        }}
        onAuxClick={(event) => {
          event.preventDefault();
          void openExternal(href);
        }}
      >
        {segment.text}
      </a>
    );
  });
}

function renderLinesWithBreaks(lines: string[], prefix: string): ReactNode[] {
  return lines.map((line, index) => (
    <Fragment key={`${prefix}-${index}`}>
      {index > 0 && <br />}
      {renderMailInline(line, `${prefix}-${index}`)}
    </Fragment>
  ));
}

export function renderMailMarkdown(text: string): ReactNode[] {
  return parseMailMarkdown(text).map((block, index) => {
    const key = `md-${index}`;
    switch (block.kind) {
      case "heading":
        return createElement(`h${block.level}`, { key }, renderMailInline(block.text, key));
      case "code":
        return (
          <pre key={key} className="mail-md-pre">
            <code>{block.code}</code>
          </pre>
        );
      case "hr":
        return <hr key={key} />;
      case "blockquote":
        return <blockquote key={key}>{renderLinesWithBreaks(block.lines, key)}</blockquote>;
      case "list": {
        const listTag = block.ordered ? "ol" : "ul";
        return createElement(
          listTag,
          { key, ...(block.start ? { start: block.start } : {}) },
          block.items.map((item, itemIndex) => (
            <li key={`${key}-${itemIndex}`}>
              {item.checked !== undefined ? (
                <Fragment>
                  {item.checked ? "☑ " : "☐ "}
                  {renderMailInline(item.text, `${key}-${itemIndex}`)}
                </Fragment>
              ) : (
                renderMailInline(item.text, `${key}-${itemIndex}`)
              )}
            </li>
          )),
        );
      }
      case "table":
        return (
          <div key={key} className="mail-table-scroll" tabIndex={0} role="region" aria-label="Tableau du message">
            <table className="mail-table-bordered">
              <thead>
                <tr>
                  {block.head.map((cell, cellIndex) => (
                    <th key={`${key}-h-${cellIndex}`}>{renderMailInline(cell, `${key}-h-${cellIndex}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${key}-r-${rowIndex}`}>
                    {row.map((cell, cellIndex) => (
                      <td key={`${key}-c-${rowIndex}-${cellIndex}`}>{renderMailInline(cell, `${key}-c-${rowIndex}-${cellIndex}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "paragraph":
        return <p key={key}>{renderLinesWithBreaks(block.lines, key)}</p>;
    }
  });
}

const NO_IMAGES: InlineImages = {};

export function MailRichBody({ html, images = NO_IMAGES, fallback, meeting = false }: {
  html: string; images?: InlineImages; fallback: ReactNode; meeting?: boolean;
}) {
  const [details, setDetails] = useState(false);
  const { body, footer, legal, history, gaps } = useMemo(() => {
    const template = document.createElement("template");
    template.innerHTML = html;
    const quoted = splitQuotedHistory(template.content);
    const { gaps } = tidyMail(template.content);
    if (quoted) tidyMail(quoted);
    const cut = meeting ? detachTeamsFooter(template.content) : null;
    const legal = splitLegal(template.content);
    const render = (root: ParentNode) => Array.from(root.childNodes, (node, index) => renderMailNode(node, index, 0, images));
    const markdown = extractMarkdownFromHtmlFragment(template.content);
    return {
      body: markdown ? renderMailMarkdown(markdown) : render(template.content),
      footer: cut ? render(cut) : [],
      legal: legal ? render(legal) : [],
      history: quoted ? render(quoted) : [],
      gaps: markdown ? false : gaps,
    };
  }, [html, images, meeting]);
  if (!hasContent(body) && !hasContent(footer) && !hasContent(history)) return fallback;
  return (
    <div className={cn(MAIL_TEXT, "mail-rich-body")} data-gaps={gaps || undefined}>
      {body}
      {hasContent(footer) && <TeamsDetails open={details} onToggle={() => setDetails((v) => !v)}>{footer}</TeamsDetails>}
      {hasContent(legal) && <MailLegal>{legal}</MailLegal>}
      {hasContent(history) && (
        <details open className="group mt-4 border-t pt-2">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded px-1 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className="size-3.5 group-open:rotate-90" aria-hidden />
            Historique cité
          </summary>
          <div className="mt-2 border-s-2 ps-3">{history}</div>
        </details>
      )}
    </div>
  );
}

/** Le texte d'un mail, riche ou brut : une seule taille de base, un seul interligne, à toutes les largeurs. */
export const MAIL_TEXT = "min-w-0 text-sm leading-relaxed";

/** La clause de confidentialité ou le rappel écologique en fin de mail, repliés. */
export function MailLegal({ children }: { children: ReactNode }) {
  return (
    <details className="mail-legal mt-4 border-t pt-2 text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded px-1 py-0.5 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        Mentions légales
      </summary>
      <div className="mt-2 px-1">{children}</div>
    </details>
  );
}

/** Les détails de connexion d'une réunion Teams (numéro, code, téléphone), repliés par défaut. */
export function TeamsDetails({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="mt-4 border-t pt-2 text-xs">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} aria-hidden />
        Détails de connexion Teams (numéro, code, téléphone)
      </button>
      {open && <div className="mt-2 px-1 text-sm">{children}</div>}
    </div>
  );
}
