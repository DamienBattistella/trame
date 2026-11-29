// Infobulle d'un lien (PR / issue GitHub, ticket, document) : petits libellés.
// Pur (aucun import) : testé tel quel par `node --test` (ui/tests/linkPreview.test.ts).

const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** « mis à jour il y a 3 h », « … hier », « … le 27 nov. » ; "" si la date est illisible. */
export function updatedLabel(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const min = Math.floor((now.getTime() - at.getTime()) / 60000);
  if (min < 1) return "mis à jour à l'instant";
  if (min < 60) return `mis à jour il y a ${min} min`;
  if (min < 24 * 60) return `mis à jour il y a ${Math.floor(min / 60)} h`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86400000);
  if (days === 1) return "mis à jour hier";
  const year = at.getFullYear() === now.getFullYear() ? "" : ` ${at.getFullYear()}`;
  return `mis à jour le ${at.getDate()} ${MONTHS[at.getMonth()]}${year}`;
}

/** Adresse courte pour le pied de l'infobulle : sans protocole, « www. », requête ni barre finale. */
export function shortUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/[?#].*$/, "").replace(/\/$/, "");
}
