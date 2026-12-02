import { createElement, Fragment, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { openExternal } from "@/desktop";

const ELEMENTS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "code", "col", "colgroup", "dd", "div", "dl", "dt",
  "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "li", "ol", "p", "pre", "s", "small",
  "span", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
]);
const OMIT = new Set(["button", "head", "iframe", "input", "noscript", "object", "script", "select", "style", "template", "textarea", "title"]);
const TABLE_COLORS = new Set(["table", "tr", "th", "td"]);

function urlFor(value: string | null, protocols: string[]): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function mailStyle(element: HTMLElement): CSSProperties {
  const { style, localName } = element;
  const css: CSSProperties = {};
  const align = style.textAlign || element.getAttribute("align") || "";
  if (align === "left" || align === "right" || align === "center" || align === "justify") css.textAlign = align;
  if (style.fontWeight === "bold" || /^[6-9]00$/.test(style.fontWeight)) css.fontWeight = "bold";
  if (style.fontStyle === "italic") css.fontStyle = "italic";
  const decoration = style.textDecorationLine || style.textDecoration;
  if (decoration === "underline" || decoration === "line-through") css.textDecorationLine = decoration;

  const color = style.backgroundColor || element.getAttribute("bgcolor") || "";
  if (TABLE_COLORS.has(localName) && /^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(color)) {
    css.backgroundColor = `color-mix(in srgb, ${color} 28%, transparent)`;
  }
  return css;
}

function MailImage({ source, alt }: { source: string; alt: string }) {
  const [requested, setRequested] = useState(false);
  const [failed, setFailed] = useState(false);
  const embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/\s]+=*$/i.test(source);
  const remote = urlFor(source, ["https:"]);
  const label = alt || "Image du message";
  if (failed || (!embedded && !remote)) {
    return <span className="text-muted-foreground">{failed ? `${label} (indisponible)` : `${label} (Outlook)`}</span>;
  }
  if (remote && !requested) {
    return <button type="button" className="rounded border px-2 py-1 text-link" onClick={() => setRequested(true)}>Afficher l’image{alt ? ` · ${alt}` : ""}</button>;
  }
  return <img src={embedded ? source : remote!} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

function renderMailNode(node: Node, key: number, depth: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
  if (!(node instanceof HTMLElement) || OMIT.has(node.localName) || depth > 80) return null;
  if (node.hidden || node.style.display === "none" || node.style.visibility === "hidden") return null;
  const tag = node.localName;
  if (tag === "img") {
    const source = node.getAttribute("src") || "";
    return <MailImage key={`${key}:${source}`} source={source} alt={node.getAttribute("alt") || ""} />;
  }
  const children = Array.from(node.childNodes, (child, index) => renderMailNode(child, index, depth + 1));
  if (!ELEMENTS.has(tag)) return createElement(Fragment, { key }, children);

  const props: Record<string, unknown> = { key, style: mailStyle(node) };
  if (node.dir === "ltr" || node.dir === "rtl" || node.dir === "auto") props.dir = node.dir;
  if (tag === "a") {
    const href = urlFor(node.getAttribute("href"), ["https:", "http:", "mailto:", "tel:"]);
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
  const element = createElement(tag, props, children);
  if (tag !== "table") return element;
  return <div key={key} className="mail-table-scroll" tabIndex={0} role="region" aria-label="Tableau du message">{element}</div>;
}

/** Une balise template garde le document inerte pendant l'analyse. React reçoit uniquement
 * les éléments et attributs reconstruits ci-dessus. */
export function MailRichBody({ html, fallback }: { html: string; fallback: ReactNode }) {
  const body = useMemo(() => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return Array.from(template.content.childNodes, (node, index) => renderMailNode(node, index, 0));
  }, [html]);
  return body.some((node) => typeof node === "string" ? node.trim() : node != null)
    ? <div className="mail-rich-body min-w-0 text-sm leading-relaxed 3xl:text-base">{body}</div>
    : fallback;
}
