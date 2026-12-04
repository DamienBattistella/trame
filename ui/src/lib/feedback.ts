import { domToJpeg } from "modern-screenshot";
import { toast } from "sonner";
import { request, type Result } from "@/api";

/** Signaler un bug ou une idée : ouverture du panneau, capture masquée, appels au moteur. */

export const FEEDBACK_EVENT = "trame:feedback";
export type FeedbackKind = "bug" | "idea" | "unknown";
export type FeedbackOpen = { error?: string; screen?: string };

export function openFeedback(detail: FeedbackOpen = {}) {
  window.dispatchEvent(new CustomEvent<FeedbackOpen>(FEEDBACK_EVENT, { detail }));
}

/** Ctrl+Maj+S, partout, champ de saisie compris. */
export function isFeedbackKey(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === "KeyS";
}

// --- masquage ---------------------------------------------------------------------

/** Libellés d'interface gardés lisibles : un bouton, onglet ou libellé court, à texte unique et sans photo. */
const CONTROL = "button, [role=tab], [role=switch], [role=menuitem], [role=radio], label, kbd, th";
/**
 * Zones sans contenu personnel, nommées une à une : la barre de titre, le rail, les rubriques
 * des réglages, les onglets, ou ce qui est marqué exprès. Pas « nav » ni « header » en général :
 * la liste des discussions est un nav, l'en-tête d'une conversation porte son nom.
 */
const CHROME = [
  "header[data-tauri-drag-region]",
  'nav[aria-label="Navigation principale"]',
  'nav[aria-label="Rubriques des réglages"]',
  "[role=tablist]",
  "[data-capture-keep]",
].join(", ");
const MAX_LABEL = 24;
// Barre opaque et glyphes invisibles : la capture recopie -webkit-text-fill-color, qui l'emporte
// sur color ; les deux sont forcés, et le fond est plein au cas où l'un des deux céderait.
const REDACT =
  "color:transparent!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important;" +
  "background:#8a8a8a!important;border-radius:3px;text-shadow:none!important;text-decoration:none!important";

function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? "").trim()) out.push(n as Text);
  return out;
}

function keepText(node: Text): boolean {
  const el = node.parentElement;
  if (!el) return false;
  if (el.closest(CHROME)) return true;
  const control = el.closest(CONTROL);
  if (!control || control.querySelector("img, picture, video")) return false;
  const texts = textNodes(control);
  return texts.length === 1 && (control.textContent ?? "").trim().length <= MAX_LABEL;
}

/**
 * Le clone de la page, sans rien de personnel : le texte devient des barres grises (mêmes
 * dimensions, la mise en page reste lisible), photos et images deviennent des aplats,
 * les champs de saisie sont vidés. Ne restent lisibles que l'en-tête, le rail, les onglets
 * et les libellés courts des boutons. Le document affiché n'est jamais modifié.
 */
export function maskClone(root: Node) {
  for (const t of textNodes(root)) {
    if (keepText(t)) continue;
    const span = document.createElement("span");
    span.setAttribute("style", REDACT);
    span.textContent = t.textContent;
    t.replaceWith(span);
  }
  if (!(root instanceof Element || root instanceof DocumentFragment)) return;
  root.querySelectorAll<HTMLElement>("img, picture, video, canvas, image").forEach((el) => {
    if (el.closest(CHROME)) return;
    el.style.setProperty("visibility", "hidden", "important");
    el.parentElement?.style.setProperty("background", "#8a8a8a", "important");
  });
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea, [contenteditable=true]").forEach((el) => {
    el.setAttribute("style", `${el.getAttribute("style") ?? ""};${REDACT}`);
  });
}

const MAX_WIDTH = 1600;

/**
 * La fenêtre de Trame telle qu'elle est, masquée par défaut. Le panneau de signalement vit
 * hors de #root (portail Radix) : il peut être ouvert pendant la capture sans y figurer.
 */
export async function captureScreen(mask: boolean): Promise<string | null> {
  const node = document.getElementById("root") ?? document.body;
  const scale = Math.min(window.devicePixelRatio || 1, MAX_WIDTH / Math.max(1, node.clientWidth));
  // Sans polices embarquées (la police emoji pèse plusieurs Mo), vidéos ni notifications.
  const options = {
    scale,
    quality: 0.85,
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    font: false as const,
    timeout: 3000,
    fetch: { placeholderImage: "" },
    filter: (n: Node) =>
      !(n instanceof HTMLVideoElement || n instanceof HTMLIFrameElement || (n instanceof Element && n.hasAttribute("data-sonner-toaster"))),
    ...(mask ? { onCloneNode: (n: Node) => maskClone(n) } : {}),
  };
  try {
    return await domToJpeg(node, options);
  } catch {
    return null;
  }
}

/** Une image collée, déposée ou choisie, en JPEG d'au plus 1600 px de large. */
export function fileToJpeg(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(1, MAX_WIDTH / img.naturalWidth);
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * ratio);
      c.height = Math.round(img.naturalHeight * ratio);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image illisible"));
    };
    img.src = url;
  });
}

// --- annotations ----------------------------------------------------------------------

/** Un cadre (rouge, « regarde ici ») ou un cache (noir, « à ne pas montrer »), en fractions de l'image. */
export type Mark = { x: number; y: number; w: number; h: number; kind: "frame" | "hide" };

/** L'image avec ses cadres et caches dessinés dedans : ce qui part vraiment. */
export function flatten(src: string, marks: Mark[]): Promise<string> {
  if (!marks.length) return Promise.resolve(src);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const line = Math.max(3, Math.round(c.width / 400));
      for (const m of marks) {
        const [x, y, w, h] = [m.x * c.width, m.y * c.height, m.w * c.width, m.h * c.height];
        if (m.kind === "hide") {
          g.fillStyle = "#111";
          g.fillRect(x, y, w, h);
        } else {
          g.strokeStyle = "#e5484d";
          g.lineWidth = line;
          g.strokeRect(x, y, w, h);
        }
      }
      resolve(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => reject(new Error("image illisible"));
    img.src = src;
  });
}

// --- dernière erreur affichée ------------------------------------------------------------

let lastError: { text: string; at: number } | null = null;
const RECENT_MS = 2 * 60_000;

/** L'erreur affichée dans les deux dernières minutes, pour donner du contexte au signalement. */
export function recentError(): string {
  return lastError && Date.now() - lastError.at < RECENT_MS ? lastError.text : "";
}

let installed = false;
/**
 * Chaque notification d'erreur de Trame (toast.error, partout) retient son texte et, si elle
 * n'a pas déjà un bouton, en reçoit un : « Signaler ». Une seule interception, ici, plutôt
 * qu'un bouton à ajouter à chaque appel.
 */
export function installErrorCapture() {
  if (installed) return;
  installed = true;
  const original = toast.error;
  toast.error = ((message: unknown, data?: Parameters<typeof original>[1]) => {
    const desc = typeof data?.description === "string" ? data.description : "";
    const text = [typeof message === "string" ? message : "", desc].filter(Boolean).join(" : ");
    if (text) lastError = { text: text.slice(0, 500), at: Date.now() };
    const withAction = data?.action ? data : { ...data, action: { label: "Signaler", onClick: () => openFeedback({ error: text }) } };
    return original(message as Parameters<typeof original>[0], withAction);
  }) as typeof toast.error;
}

// --- moteur ---------------------------------------------------------------------------

export type FeedbackQuestion = { text: string; options: string[] };
export type FeedbackDraft = { kind: "bug" | "idea"; title: string; area: string; body: string; question: FeedbackQuestion | null };
export type SimilarIssue = { number: number; title: string; url: string; state: string };
export type DraftResult = { draft: FeedbackDraft; diagnostics: string; similar: SimilarIssue[]; ghReady: boolean; repo: string };
export type MyReport = {
  number: number;
  title: string;
  url: string;
  status: "open" | "in_progress" | "fixed" | "closed";
  kind: "bug" | "idea";
  createdAt?: string;
  closedAt?: string | null;
  pr: { number: number; url: string; state: string } | null;
};

export type DraftInput = {
  kind: FeedbackKind;
  remark: string;
  screen: string;
  error: string;
  images: string[];
  answers: { question: string; answer: string }[];
};

export type PublishInput = {
  kind: "bug" | "idea";
  title: string;
  body: string;
  area: string;
  remark: string;
  diagnostics: string;
  images: string[];
  duplicate_of: number | null;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DEMO_REPO = "DamienBattistella/trame";

export async function draftFeedback(live: boolean, input: DraftInput): Promise<Result<DraftResult>> {
  if (live) return request<DraftResult>("POST", "/api/feedback/draft", input);
  await wait(1200);
  const idea = input.kind === "idea" || /j'aimerais|il faudrait|manque/i.test(input.remark);
  const short = input.remark.trim().split(/\s+/).slice(0, 10).join(" ") || "problème signalé depuis Trame";
  return {
    ok: true,
    ghReady: true,
    repo: DEMO_REPO,
    diagnostics: "- Version de Trame : démo\n- Pilote Teams : démo\n- Cerveau : démo",
    similar: idea ? [] : [{ number: 298, title: "Envoyer sans effet après mise en veille", url: `https://github.com/${DEMO_REPO}/issues/298`, state: "open" }],
    draft: {
      kind: idea ? "idea" : "bug",
      area: "brouillons",
      title: `${idea ? "feat" : "fix"}: ${short}`,
      body: idea
        ? `## Besoin\n\n${input.remark || "non précisé"}\n\n## Proposition\n\nnon précisé\n\n## Critères d'acceptation\n\n- [ ] Le besoin décrit est couvert`
        : `## Constaté\n\n${input.remark || "non précisé"}\n\n## Attendu\n\nnon précisé\n\n## Pour reproduire\n\n1. non précisé\n\n## Pistes\n\nAucune\n\n## Critères d'acceptation\n\n- [ ] Le comportement constaté ne se reproduit plus`,
      question: input.answers.length || idea ? null : { text: "Ça arrive à chaque fois ?", options: ["Oui, à chaque fois", "Parfois", "Une seule fois"] },
    },
  };
}

export async function publishFeedback(live: boolean, input: PublishInput): Promise<Result<{ number: number; url: string; comment: boolean }>> {
  if (live) return request("POST", "/api/feedback/publish", input);
  await wait(900);
  const number = input.duplicate_of ?? 320;
  return { ok: true, number, url: `https://github.com/${DEMO_REPO}/issues/${number}`, comment: Boolean(input.duplicate_of) };
}

export async function myFeedback(live: boolean): Promise<Result<{ items: MyReport[]; ghReady: boolean; repo: string }>> {
  if (live) return request("GET", "/api/feedback/mine");
  await wait(400);
  const u = (n: number) => `https://github.com/${DEMO_REPO}/issues/${n}`;
  return {
    ok: true,
    ghReady: true,
    repo: DEMO_REPO,
    items: [
      { number: 312, title: "fix: le bouton Envoyer d'un brouillon reste sans effet", url: u(312), status: "in_progress", kind: "bug", pr: { number: 313, url: u(313), state: "open" } },
      { number: 301, title: "feat: filtrer le calendrier par salle", url: u(301), status: "open", kind: "idea", pr: null },
      { number: 287, title: "fix: pièces jointes coupées dans Mails", url: u(287), status: "fixed", kind: "bug", pr: { number: 289, url: u(289), state: "merged" } },
    ],
  };
}
