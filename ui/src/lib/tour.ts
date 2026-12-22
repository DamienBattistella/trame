// Visite guidée : les étapes, l'ordre de passage et la place de la carte, sans React
// (testés par node --test). Le composant Tour.tsx s'occupe de l'affichage.

/** Onglet à ouvrir avant de montrer une étape (mêmes valeurs que PanelTab). */
import type { SectionKey } from "./shortcuts";

export type TourTab = SectionKey;

export type TourStep = {
  id: string;
  title: string;
  body: string;
  /** Élément à éclairer ; sans cible, la carte s'affiche au centre. */
  target?: string;
  /** Onglet à ouvrir d'abord. */
  tab?: TourTab;
  /** Raccourci rappelé sous le texte, une touche par case. */
  keys?: string[];
  /** Côté préféré de la carte par rapport à la cible. */
  side?: Side;
  /** Étape sautée si la cible n'est pas à l'écran (une discussion fermée, par exemple). */
  optional?: boolean;
};

export type Side = "right" | "bottom" | "top" | "left";

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    title: "Bienvenue dans Trame",
    body: "Trame suit tes conversations Teams et te prépare des réponses à ta façon. Un petit tour d'une minute pour t'y retrouver ; Échap pour le quitter à tout moment.",
    tab: "inbox",
  },
  {
    id: "inbox",
    title: "Discussions",
    body: "Tes conversations Teams, toutes suivies par Trame. Le compteur sur l'icône dit combien de réponses préparées attendent ta relecture.",
    target: '[data-nav="inbox"]',
    tab: "inbox",
    keys: ["Ctrl", "1"],
  },
  {
    id: "sidebar",
    title: "Tes conversations",
    body: "Favoris en haut, puis les discussions dans l'ordre de Teams, les archivées en bas. Un point signale une conversation à traiter ; clic droit pour épingler, marquer comme traité ou archiver.",
    target: '[data-tour="sidebar"]',
    tab: "inbox",
    side: "right",
  },
  {
    id: "search",
    title: "Rechercher",
    body: "Une discussion ou un message, par nom ou par mot. Ctrl+K ouvre la palette : une conversation, ou « > » pour toutes les commandes.",
    target: '[data-tour="search"]',
    tab: "inbox",
    keys: ["Ctrl", "F"],
    side: "bottom",
  },
  {
    id: "composer",
    title: "Zone de réponse",
    body: "Quand Trame propose une réponse, elle apparaît ici en grisé. Tab pour la reprendre, retouche-la si besoin, puis Entrée pour l'envoyer.",
    target: '[data-testid="composer"]',
    tab: "inbox",
    keys: ["Tab"],
    side: "top",
    optional: true,
  },
  {
    id: "mail",
    title: "Mails",
    body: "Ta boîte Outlook, lue avec Trame, qui peut aussi te proposer une réponse. Encore en alpha.",
    target: '[data-nav="mail"]',
    keys: ["Ctrl", "2"],
  },
  {
    id: "meetings",
    title: "Réunions",
    body: "Tes réunions qui ont une transcription : Trame en rédige le compte-rendu avec toi.",
    target: '[data-nav="meetings"]',
    keys: ["Ctrl", "3"],
  },
  {
    id: "calendar",
    title: "Calendrier",
    body: "Ta semaine d'un coup d'œil, et de quoi préparer une réunion à venir.",
    target: '[data-nav="calendar"]',
    keys: ["Ctrl", "4"],
  },
  {
    id: "organigram",
    title: "Organigram",
    body: "L’annuaire de tes collègues et leur organigramme. Importe le fichier ENTOURAGE.json exporté d’Orbite pour retrouver les équipes et leurs responsables.",
    target: '[data-nav="organigram"]',
    keys: ["Ctrl", "5"],
  },
  {
    id: "calls",
    title: "Appels",
    body: "Appelle en audio ou en vidéo, sans quitter Trame, et retrouve tes appels manqués. Un appel reçu s'annonce ici avec Répondre et Refuser.",
    target: '[data-nav="calls"]',
    keys: ["Ctrl", "6"],
  },
  {
    id: "feedback",
    title: "Un souci, une idée ?",
    body: "Signale-le d'ici : Trame joint une capture de l'écran et rédige le ticket pour toi.",
    target: '[data-nav="feedback"]',
    keys: ["Ctrl", "Maj", "S"],
  },
  {
    id: "settings",
    title: "Réglages",
    body: "Le cerveau qui rédige, ta façon d'écrire, les notifications et les Journaux d’activité. Cette visite se relance depuis Réglages › Avancé ou la palette.",
    target: '[data-nav="settings"]',
    keys: ["Ctrl", ","],
  },
  {
    id: "done",
    title: "À toi de jouer",
    body: "Ctrl+/ affiche tous les raccourcis. Alt+P met l'agent en pause à tout moment.",
    keys: ["Ctrl", "/"],
  },
];

/**
 * Étape suivante (dir = 1) ou précédente (dir = -1) à partir de `from`, en sautant celles
 * dont la cible manque. Null au-delà des bornes : la visite se termine (ou ne recule plus).
 * Une étape non optionnelle dont la cible manque est montrée au centre plutôt que sautée.
 */
export function nextStep(steps: TourStep[], from: number, dir: 1 | -1, present: (s: TourStep) => boolean): number | null {
  for (let i = from + dir; i >= 0 && i < steps.length; i += dir) {
    const s = steps[i];
    if (!s.optional || !s.target || present(s)) return i;
  }
  return null;
}

export type Rect = { top: number; left: number; width: number; height: number };
export type Placement = { top: number; left: number; side: Side | "center" };

/**
 * Place la carte (w × h) près de la cible, dans la fenêtre (vw × vh), à `gap` px d'elle et
 * jamais à moins de `margin` px d'un bord. Essaie le côté préféré, puis droite, dessous,
 * dessus, gauche ; si aucun ne tient, la carte se met au centre.
 */
export function placeCard(target: Rect | null, w: number, h: number, vw: number, vh: number, prefer?: Side, gap = 14, margin = 12): Placement {
  const center = { top: Math.max(margin, (vh - h) / 2), left: Math.max(margin, (vw - w) / 2), side: "center" as const };
  if (!target) return center;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const order: Side[] = [...new Set<Side>([...(prefer ? [prefer] : []), "right", "bottom", "top", "left"])];
  for (const side of order) {
    if (side === "right" && target.left + target.width + gap + w + margin <= vw)
      return { side, left: target.left + target.width + gap, top: clamp(target.top + target.height / 2 - h / 2, margin, vh - h - margin) };
    if (side === "left" && target.left - gap - w >= margin)
      return { side, left: target.left - gap - w, top: clamp(target.top + target.height / 2 - h / 2, margin, vh - h - margin) };
    if (side === "bottom" && target.top + target.height + gap + h + margin <= vh)
      return { side, top: target.top + target.height + gap, left: clamp(target.left + target.width / 2 - w / 2, margin, vw - w - margin) };
    if (side === "top" && target.top - gap - h >= margin)
      return { side, top: target.top - gap - h, left: clamp(target.left + target.width / 2 - w / 2, margin, vw - w - margin) };
  }
  return center;
}

/** Visite vue (ou quittée) : on ne la relance plus d'elle-même. */
export const TOUR_DONE_KEY = "trame.tourDone";
export const TOUR_EVENT = "trame:tour";
/** Lance la visite depuis n'importe où (palette, Réglages, fin du premier lancement). */
export const startTour = () => window.dispatchEvent(new Event(TOUR_EVENT));
