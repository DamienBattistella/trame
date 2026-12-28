// Raccourcis clavier globaux : les règles communes à tous les écouteurs de la fenêtre.

/** Vrai si la frappe vise un champ de saisie : les raccourcis à une touche s'y taisent. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** Vrai si une fenêtre, un tiroir ou un menu est ouvert : il garde le clavier pour lui. */
export function overlayOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"]'));
}

/** Ctrl+K (ou Cmd+K) : aller à une conversation. */
export const isSwitcherKey = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K");

/** Alt+F : épingler (ou retirer) la conversation dans les favoris. */
export const isFavoriteKey = (e: KeyboardEvent) =>
  e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "f" || e.key === "F" || e.code === "KeyF");

/**
 * Lettre d'un raccourci Alt+lettre (sans Ctrl, Maj ni Cmd), en minuscule ; null sinon.
 * La lettre tapée compte, pas la position : en AZERTY, Alt+A est bien la touche A. Sur macOS,
 * Option change le caractère : on retombe alors sur le code de la touche.
 */
export function altLetter(e: KeyboardEvent): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  const m = /^Key([A-Z])$/.exec(e.code);
  return m ? m[1].toLowerCase() : null;
}

/** Ctrl (ou Cmd) + une lettre, sans autre modificateur. */
const ctrlLetter = (e: KeyboardEvent, letter: string) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === letter;

/** Ctrl+N : nouvelle conversation. */
export const isNewConversationKey = (e: KeyboardEvent) => ctrlLetter(e, "n");

/** Ctrl+F : rechercher dans la section ouverte (un éditeur qui a son propre Ctrl+F le garde). */
export const isSearchKey = (e: KeyboardEvent) => ctrlLetter(e, "f");

/** Alt+lettre sur la conversation visée (celle qui a le focus dans la liste, sinon l'ouverte). */
export const CONVERSATION_KEYS = { f: "favorite", m: "read", a: "archive" } as const;
export type ConversationAction = (typeof CONVERSATION_KEYS)[keyof typeof CONVERSATION_KEYS];
export function conversationActionFromKey(e: KeyboardEvent): ConversationAction | null {
  const l = altLetter(e);
  return l && l in CONVERSATION_KEYS ? CONVERSATION_KEYS[l as keyof typeof CONVERSATION_KEYS] : null;
}

export type MailAction = "archive" | "read" | "flag" | "reply" | "replyAll" | "delete" | "undo" | "next" | "previous" | "nextUnread" | "previousUnread";
const MAIL_ALT: Record<string, MailAction> = { a: "archive", m: "read", f: "flag" };
/**
 * Le geste demandé dans Mails ; null pendant la saisie. Mêmes touches que dans Discussions pour les
 * mêmes gestes. Une touche tenue ne répète que le passage d'un fil à l'autre : jamais un déplacement.
 */
export function mailActionFromKey(e: KeyboardEvent): MailAction | null {
  if (isTyping(e)) return null;
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.altKey && !ctrl && (e.key === "ArrowDown" || e.key === "ArrowUp"))
    return e.key === "ArrowDown" ? (e.shiftKey ? "next" : "nextUnread") : e.shiftKey ? "previous" : "previousUnread";
  if (e.repeat) return null;
  if (e.altKey) return MAIL_ALT[altLetter(e) ?? ""] ?? null;
  const k = e.key.toLowerCase();
  if (k === "z" && !e.shiftKey) return "undo";
  if (ctrl) return null;
  if (k === "r") return e.shiftKey ? "replyAll" : "reply";
  return e.key === "Delete" && !e.shiftKey ? "delete" : null;
}

/** Suppr : supprimer l'événement sélectionné dans le calendrier (jamais pendant la saisie). */
export const isDeleteEventKey = (e: KeyboardEvent) =>
  e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat && !isTyping(e);

/** Ouvre l'aide des raccourcis depuis ailleurs que le clavier (la palette, par exemple). */
export const SHORTCUTS_HELP_EVENT = "trame:shortcuts-help";
export const openShortcutsHelp = () => window.dispatchEvent(new Event(SHORTCUTS_HELP_EVENT));

/** Ctrl+/ (pavé numérique ou Maj+: en AZERTY), ou ? hors d'un champ : l'aide des raccourcis. */
export const isHelpKey = (e: KeyboardEvent) =>
  ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "/" || e.code === "Slash" || e.code === "NumpadDivide")) ||
  (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e));

/** Sections du rail : Ctrl+1 à 7 (rangée du haut ou pavé, par le code de la touche : en AZERTY, Ctrl+1 donne « & »). */
const SECTION_KEYS = ["inbox", "mail", "meetings", "calendar", "organigram", "calls", "morning"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number] | "presence" | "settings";

/** Ctrl+1 à 7 : Discussions, Mails, Réunions, Calendrier, Organigram, Appels, Matin ; Ctrl+, : Réglages. Null pour toute autre frappe. */
export function sectionFromKey(e: KeyboardEvent): SectionKey | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;
  if (e.key === "," || e.code === "Comma") return "settings";
  const m = /^(?:Digit|Numpad)([1-7])$/.exec(e.code);
  return m ? SECTION_KEYS[Number(m[1]) - 1] : null;
}

// Une conversation demandée depuis un autre onglet (Calendrier) : Discussions s'ouvre dessus.
let conversationPending: string | null = null;
export function requestConversation(threadId: string) {
  conversationPending = threadId;
}
/** La conversation demandée, sans l'effacer : lue à l'initialisation de l'état (appelée deux fois en mode strict). */
export function pendingConversation(): string | null {
  return conversationPending;
}
export function clearConversationRequest() {
  conversationPending = null;
}

// Un fil de mail demandé depuis un autre onglet (Matin) : Mails s'ouvre dessus.
let mailPending: string | null = null;
export function requestMail(conversationId: string) {
  mailPending = conversationId;
}
export function pendingMail(): string | null {
  return mailPending;
}
export function clearMailRequest() {
  mailPending = null;
}

export type ShortcutGroup = { title: string; items: { keys: string[][]; label: string; section?: SectionKey }[] };

/** Tout ce que l'aide affiche : une touche par case, plusieurs combinaisons séparées par « ou ». */
export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: "Navigation",
    items: [
      { keys: [["Ctrl", "1"]], label: "Discussions" },
      { keys: [["Ctrl", "2"]], label: "Mails" },
      { keys: [["Ctrl", "3"]], label: "Réunions" },
      { keys: [["Ctrl", "4"]], label: "Calendrier" },
      { keys: [["Ctrl", "5"]], label: "Organigram" },
      { keys: [["Ctrl", "6"]], label: "Appels" },
      { keys: [["Ctrl", "7"]], label: "Matin", section: "morning" },
      { keys: [["Ctrl", ","]], label: "Réglages" },
      { keys: [["Ctrl", "K"]], label: "Rechercher ou lancer une commande (« > » : commandes seules)" },
      { keys: [["Ctrl", "F"]], label: "Rechercher dans la section ouverte" },
      { keys: [["Ctrl", "N"]], label: "Nouvelle conversation" },
      { keys: [["Alt", "↓"], ["Alt", "↑"]], label: "Conversation à traiter suivante / précédente" },
      { keys: [["Alt", "Maj", "↓"], ["Alt", "Maj", "↑"]], label: "Conversation suivante / précédente dans la liste" },
      { keys: [["↓"], ["↑"]], label: "Parcourir la liste (une fois dedans)" },
      { keys: [["Échap"]], label: "Revenir de la discussion à la liste" },
    ],
  },
  {
    title: "Conversation",
    items: [
      { keys: [["Alt", "F"]], label: "Épingler ou retirer la conversation des favoris" },
      { keys: [["Alt", "M"]], label: "Marquer la conversation comme traitée" },
      { keys: [["Alt", "A"]], label: "Archiver ou désarchiver la conversation" },
      { keys: [["Ctrl", "Maj", "↑"], ["Ctrl", "Maj", "↓"]], label: "Monter / descendre le favori (dans la liste)" },
      { keys: [["Maj", "F10"]], label: "Menu de la conversation : favoris, marquer comme traité, archiver" },
    ],
  },
  {
    title: "Mails",
    items: [
      { keys: [["Alt", "↓"], ["Alt", "↑"]], label: "Fil non lu suivant / précédent" },
      { keys: [["Alt", "Maj", "↓"], ["Alt", "Maj", "↑"]], label: "Fil suivant / précédent dans la liste" },
      { keys: [["R"], ["Maj", "R"]], label: "Répondre / Répondre à tous" },
      { keys: [["Alt", "A"]], label: "Archiver" },
      { keys: [["Suppr"]], label: "Supprimer" },
      { keys: [["Z"], ["Ctrl", "Z"]], label: "Annuler le dernier archivage ou la dernière suppression" },
      { keys: [["Alt", "M"]], label: "Marquer comme lu / non lu" },
      { keys: [["Alt", "F"]], label: "Assurer ou retirer un suivi" },
    ],
  },
  {
    title: "Calendrier",
    items: [{ keys: [["Suppr"]], label: "Supprimer l'événement sélectionné (avec confirmation)" }],
  },
  {
    title: "Zone de réponse",
    items: [
      { keys: [["Entrée"]], label: "Envoyer" },
      { keys: [["Maj", "Entrée"]], label: "Aller à la ligne" },
      { keys: [["Tab"]], label: "Utiliser la réponse proposée" },
      { keys: [["@"]], label: "Mentionner quelqu'un" },
      { keys: [["Ctrl", "V"]], label: "Joindre une capture copiée" },
      { keys: [["Échap"]], label: "Fermer la mention, la citation ou la proposition" },
    ],
  },
  {
    title: "Général",
    items: [
      { keys: [["Ctrl", "/"], ["?"]], label: "Afficher cette aide" },
      { keys: [["Ctrl", "Maj", "S"]], label: "Signaler un problème ou une idée (capture de l'écran)" },
      { keys: [["Alt", "R"]], label: "Rattraper les non-lus" },
      { keys: [["Ctrl", "J"]], label: "Discuter avec l’agent" },
      { keys: [["Alt", "P"]], label: "Mettre l'agent en pause / le reprendre" },
      { keys: [["Alt", "D"]], label: "Thème clair / sombre" },
    ],
  },
];
