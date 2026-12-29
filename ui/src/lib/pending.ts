/** Pourquoi une conversation attend : réponse préparée à relire, relance proposée, ou message non lu. */
export type AttentionReason = "draft" | "followUp" | "unread";

export const ATTENTION_LABEL = "À traiter";
/** Une seule catégorie à l'écran ; la raison ne se lit que dans l'infobulle. */
export const ATTENTION_TIP: Record<AttentionReason, string> = {
  draft: "À traiter : une réponse est prête à relire",
  followUp: "À traiter : ta question est restée sans réponse, une relance est prête",
  unread: "À traiter : message non lu",
};

/**
 * Les conversations « À traiter », chacune une seule fois. L'unique définition pour le filtre,
 * le point d'une ligne, la pastille du rail, celle de la zone de notification, Alt+↓/↑ et Ctrl+K :
 * les compteurs disent partout la même chose. Un non-lu en sourdine ou archivé ne compte pas ;
 * une réponse préparée compte jusqu'à ce qu'elle ait été vue dans sa conversation (elle y reste
 * proposée) ; une relance, jusqu'à ce qu'elle soit envoyée, reportée ou ignorée.
 */
export function attentionOf(s: {
  watchlist: { threadId: string; unread?: boolean; muted?: boolean }[];
  drafts: { threadId: string; seen?: boolean }[];
  followUps: { threadId: string }[];
  archived: Record<string, unknown>;
}): Map<string, AttentionReason> {
  const out = new Map<string, AttentionReason>();
  for (const c of s.watchlist) if (c.unread && !c.muted && !(c.threadId in s.archived)) out.set(c.threadId, "unread");
  for (const f of s.followUps) out.set(f.threadId, "followUp");
  for (const d of s.drafts) if (!d.seen) out.set(d.threadId, "draft");
  return out;
}

export type InboxFilter = "all" | "pending";
/** Le filtre retenu ; l'ancien « Non lus » est désormais dans « À traiter ». */
export const toInboxFilter = (saved: string | null): InboxFilter => (saved === "pending" || saved === "unread" ? "pending" : "all");

/** Temps pour annuler « Marquer comme traité » avant que la réponse et la relance soient écartées. */
export const UNDO_HANDLED_MS = 8000;

type Items = { drafts: { id: string; threadId: string }[]; followUps: { id: string; threadId: string }[] };
/** Ce que « Marquer comme traité » écarte dans une conversation. */
export const handledItems = (s: Items, threadId: string): { drafts: string[]; followUps: string[] } => ({
  drafts: s.drafts.filter((d) => d.threadId === threadId).map((d) => d.id),
  followUps: s.followUps.filter((f) => f.threadId === threadId).map((f) => f.id),
});
/** L'état sans les réponses et relances traitées. Par id : une nouvelle proposition reste visible. */
export function withoutHandled<S extends Items>(s: S, ids: ReadonlySet<string>): S {
  if (!ids.size) return s;
  return { ...s, drafts: s.drafts.filter((d) => !ids.has(d.id)), followUps: s.followUps.filter((f) => !ids.has(f.id)) };
}
