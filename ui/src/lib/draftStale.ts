// Réponse à relire périmée : des messages sont arrivés depuis qu'elle a été proposée.

/** Le signal s'affiche tant que la proposition est encore celle qu'on lirait ou enverrait :
 *  fantôme dans la zone de saisie, ou reprise telle quelle. Un texte retouché ou écrit à la
 *  main n'est plus la proposition : le signal disparaît. */
export function staleDraftShown(draft: { stale?: boolean; proposal: string } | null | undefined, text: string): boolean {
  if (!draft?.stale) return false;
  const typed = text.trim();
  return typed === "" || typed === draft.proposal.trim();
}

export const STALE_DRAFT_LABEL = "Nouveaux messages depuis cette proposition";
