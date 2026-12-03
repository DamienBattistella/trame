/** Date d'un message épinglé, comme Teams l'écrit dans son bandeau : « 24/11 » (cette année),
 *  « 24/11/2025 » sinon ; vide si la date est illisible. */
export function pinnedWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return d.getFullYear() === now.getFullYear() ? `${dd}/${mm}` : `${dd}/${mm}/${d.getFullYear()}`;
}
