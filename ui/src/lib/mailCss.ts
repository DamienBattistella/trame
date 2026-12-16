// La mise en page qu'un mail déclare (couleurs, tailles, largeurs, bordures, marges intérieures),
// traduite en valeurs sûres pour le volet de lecture, comme Outlook la montre. Fonctions pures :
// elles reçoivent les valeurs brutes du style ou des attributs, jamais un élément.

const COLOR = /^(?:#[\da-f]{3,8}|[a-z]{3,30}|rgba?\([\d.,%\s]+\))$/i;
const LIGHT_NAMES = new Set([
  "white", "whitesmoke", "snow", "ivory", "ghostwhite", "floralwhite", "seashell", "mintcream", "azure",
  "aliceblue", "honeydew", "linen", "oldlace", "lavenderblush", "beige", "cornsilk", "lightyellow",
  "lightcyan", "lightgray", "lightgrey", "gainsboro", "lemonchiffon", "papayawhip", "mistyrose",
]);

/** Une couleur CSS simple (hexadécimale, nommée, rgb/rgba), sinon rien (url(), var(), expression…). */
export function cssColor(raw: string | null | undefined): string | null {
  const value = (raw || "").trim();
  if (!value || !COLOR.test(value)) return null;
  const lower = value.toLowerCase();
  if (lower === "transparent" || lower === "inherit" || lower === "initial" || lower === "currentcolor" || lower === "windowtext") return null;
  return value;
}

/** Luminance approchée (0 noir, 1 blanc) d'une couleur hexadécimale ou rgb ; null si inconnue. */
export function lightness(color: string): number | null {
  const lower = color.toLowerCase();
  if (LIGHT_NAMES.has(lower)) return 1;
  if (lower === "black") return 0;
  let rgb: number[] | null = null;
  const hex = /^#([\da-f]{3,8})$/i.exec(lower)?.[1];
  if (hex && (hex.length === 3 || hex.length === 4)) rgb = [0, 1, 2].map((i) => parseInt(hex[i] + hex[i], 16));
  else if (hex && (hex.length === 6 || hex.length === 8)) rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const fn = /^rgba?\(\s*([\d.]+)%?[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/.exec(lower);
  if (fn) rgb = [fn[1], fn[2], fn[3]].map(Number);
  if (!rgb || rgb.some((n) => !Number.isFinite(n))) return null;
  const [r, g, b] = rgb.map((n) => Math.min(n, 255) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * La couleur d'un texte, gardée mais tirée vers la couleur du thème : un titre bleu reste bleu
 * et lisible en clair comme en sombre (un bleu marine sur fond sombre serait illisible tel quel).
 */
export function textColor(raw: string | null | undefined): string | undefined {
  const color = cssColor(raw);
  if (!color) return undefined;
  if (isNeutral(color)) {
    // Noir, ardoise/anthracite ou blanc écrit par l'éditeur : le texte normal du thème ; un gris
    // moyen (pied de mail, mentions) : le texte atténué du thème.
    const l = lightness(color);
    return l === null || l < 0.25 || l > 0.92 ? undefined : "var(--muted-foreground)";
  }
  return `color-mix(in oklab, ${color} 65%, var(--foreground))`;
}

/** Un gris ou une encre neutre (ardoise, anthracite) : rendu dans les teintes du thème. */
function isNeutral(color: string): boolean {
  const lower = color.toLowerCase();
  if (/^(?:gr[ae]y|dimgr[ae]y|darkgr[ae]y|silver|lightgr[ae]y|gainsboro|black|white|whitesmoke|slategray|slategrey|darkslategray|darkslategrey)$/.test(lower)) return true;
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(lower)?.[1];
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(lower);
  const rgb = hex
    ? hex.length === 3 ? [0, 1, 2].map((i) => parseInt(hex[i] + hex[i], 16)) : [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
    : fn ? [fn[1], fn[2], fn[3]].map(Number) : null;
  if (!rgb) return false;
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  const spread = max - min;
  if (spread <= 12) return true;
  const l = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return l < 0.25 && spread <= 32;
}

/**
 * Le fond d'une cellule ou d'un tableau. Un fond très clair (blanc, gris perle, pastel : le
 * « papier » du mail) reste une légère teinte, pour que les tableaux imbriqués ne s'additionnent
 * pas et que le texte du thème reste lisible ; un fond franc (bouton, bandeau de couleur) se voit,
 * comme dans Outlook, mais mêlé au fond de la carte pour que le texte du thème y reste lisible.
 */
export function backgroundColor(raw: string | null | undefined): string | undefined {
  const color = cssColor(raw);
  if (!color) return undefined;
  const l = lightness(color);
  const share = l !== null && l >= 0.85 ? 6 : 38;
  return `color-mix(in srgb, ${color} ${share}%, var(--card))`;
}

/** Le corps du volet de lecture : 14 px, soit 0.875rem (text-sm). */
const BODY_REM = 0.875;
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Une taille de police déclarée. Une taille absolue (px, pt, mot-clé) est rendue en rem, à
 * l'échelle du corps du volet (14 px) : « 11px » devient 0.688rem, un titre en 24px 1.5rem.
 * Jamais en em : les gabarits de lettres d'information répètent leur taille sur chaque tableau,
 * cellule et span imbriqués, et des em se multiplieraient d'un niveau à l'autre (11px dans 11px
 * dans 11px : 6 px, illisible). Une taille relative (%, em, smaller) reste relative à son parent,
 * comme le mail l'écrit. Bornée pour qu'un mail ne rende rien d'illisible ni d'envahissant.
 */
export function fontSize(raw: string | null | undefined): string | undefined {
  const value = (raw || "").trim().toLowerCase();
  if (value === "smaller") return "0.85em";
  if (value === "larger") return "1.15em";
  const keyword: Record<string, number> = { "xx-small": 0.75, "x-small": 0.75, small: 0.85, medium: 1, large: 1.15, "x-large": 1.4, "xx-large": 1.7 };
  if (value in keyword) return `${round(keyword[value] * BODY_REM)}rem`;
  const m = /^(\d{1,3}(?:\.\d+)?)(px|pt|em|rem|%)$/.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (m[2] === "em" || m[2] === "%") {
    const ratio = m[2] === "%" ? n / 100 : n;
    return `${Math.round(Math.min(Math.max(ratio, 0.75), 2) * 100) / 100}em`;
  }
  const px = m[2] === "px" ? n : m[2] === "pt" ? (n * 4) / 3 : n * 16;
  const scale = Math.min(Math.max(px / 14, 0.75), 2);
  return `${round(scale * BODY_REM)}rem`;
}

/** Taille d'un ancien `<font size="1..7">`, comme les navigateurs la lisent. */
export function fontTagSize(raw: string | null | undefined): string | undefined {
  const n = Number((raw || "").trim());
  const sizes = [0, 0.75, 0.85, 1, 1.15, 1.4, 1.7, 2];
  return Number.isInteger(n) && n >= 1 && n <= 7 ? `${round(sizes[n] * BODY_REM)}rem` : undefined;
}

/** Une largeur ou une hauteur déclarée : pixels bornés, ou pourcentage ; sinon rien. */
export function cssLength(raw: string | null | undefined, maxPx = 2000): string | undefined {
  const value = (raw || "").trim().toLowerCase();
  const pct = /^(\d{1,3}(?:\.\d+)?)%$/.exec(value);
  if (pct) return `${Math.min(Number(pct[1]), 100)}%`;
  const px = /^(\d{1,5})(?:\.\d+)?(?:px)?$/.exec(value);
  if (px && Number(px[1]) > 0) return `${Math.min(Number(px[1]), maxPx)}px`;
  return undefined;
}

/** Une marge intérieure en pixels (1 à 4 valeurs), bornée à 40 px par côté ; sinon rien. */
export function cssPadding(raw: string | null | undefined): string | undefined {
  const parts = (raw || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 4) return undefined;
  const px = parts.map((p) => /^(\d{1,4})(?:\.\d+)?(px)?$/.exec(p) ?? (p === "0" ? ["0", "0"] : null));
  if (px.some((m) => !m)) return undefined;
  return px.map((m) => `${Math.min(Number(m![1]), 40)}px`).join(" ");
}

/**
 * Un trait déclaré (`border`, `border-top`…) : visible si sa largeur et son style le sont. Il
 * prend la couleur des traits du thème quand le mail ne donne qu'un gris, sa teinte sinon.
 */
export function cssBorder(width: string, style: string, color: string): string | undefined {
  const s = (style || "").trim().toLowerCase();
  if (!s || s === "none" || s === "hidden") return undefined;
  const w = (width || "").trim().toLowerCase();
  const n = w === "" || w === "medium" ? 2 : w === "thin" ? 1 : w === "thick" ? 3 : pxOf(w);
  if (!(n > 0)) return undefined;
  const kind = s === "dashed" || s === "dotted" || s === "double" ? s : "solid";
  const c = cssColor(color);
  const tint = c && !isNeutral(c) ? `color-mix(in oklab, ${c} 70%, var(--border))` : "var(--border)";
  return `${Math.min(Math.max(Math.round(n), 1), 4)}px ${kind} ${tint}`;
}

/** « 1px », « 1.0pt », « 2 » en pixels ; NaN sinon. */
function pxOf(value: string): number {
  const m = /^(\d+(?:\.\d+)?)(px|pt)?$/.exec(value);
  if (!m) return NaN;
  const n = Number(m[1]);
  return m[2] === "pt" ? (n * 4) / 3 : n;
}
