// Accusés de lecture de Teams (« Vu », « Vu par … ») sous ton dernier message : ce que dit la
// ligne, d'après les horizons de lecture des membres (docs/teams-web-api.md § 23). Fonctions
// pures, testées dans tests/receipts.test.ts.

/** Qui a vu un de tes messages : combien, et les noms connus (un inconnu compte sans être nommé). */
export type MessageReceipt = { id: string; count: number; readers: string[] };

/** Accusés d'une conversation. `enabled: false` : Teams n'en montre pas (coupés par toi, par
 *  l'organisation, ou conversation sans accusés) ; `reason` dit pourquoi. */
export type ThreadReceipts = {
  supported: boolean;
  enabled: boolean;
  reason: "" | "own_setting" | "disabled" | "unsupported" | "error";
  others: number;
  messages: MessageReceipt[];
};

export type SeenLine = { label: string; title: string };

/** « Ana », « Ana et Marc », « Ana, Marc et 2 autres » ; `count` compte aussi ceux sans nom. */
export function readersLabel(readers: readonly string[], count: number): string {
  const names = Array.from(new Set(readers.map((n) => n.trim()).filter(Boolean)));
  const total = Math.max(count, names.length);
  if (!names.length) return total === 1 ? "1 personne" : `${total} personnes`;
  if (total === 1) return names[0];
  if (total === 2 && names.length === 2) return `${names[0]} et ${names[1]}`;
  const shown = names.slice(0, 2);
  const rest = total - shown.length;
  return rest > 0 ? `${shown.join(", ")} et ${rest} autre${rest > 1 ? "s" : ""}` : shown.join(" et ");
}

/** D'où vient le « Vu » : les accusés de Teams quand ils sont lisibles, sinon ce que montrait la page. */
export type SeenSource = "receipts" | "page" | "none";

/** Les accusés de Teams font-ils foi pour cette conversation ?
 *  - lisibles : oui ;
 *  - coupés dans Teams (par toi ou l'organisation) : oui, et ils disent « rien » ;
 *  - pas encore lus, illisibles ou pilote sans accusés : non, la page garde la main. */
export function seenSource(receipts: ThreadReceipts | null): SeenSource {
  if (!receipts || !receipts.supported) return "page";
  if (receipts.enabled) return "receipts";
  return receipts.reason === "own_setting" || receipts.reason === "disabled" ? "none" : "page";
}

/**
 * La ligne à afficher sous ton dernier message, ou null.
 * Tête-à-tête : « Vu » dès que l'autre l'a vu. Groupe : « Vu par Ana et Marc ».
 * `pageSeen` : ce que la page de Teams montrait (true / false / null), utilisé seulement quand
 * les accusés ne sont pas lisibles.
 */
export function seenLine(
  receipts: ThreadReceipts | null,
  last: { id?: string | null; mine: boolean; local?: boolean } | undefined,
  group: boolean,
  pageSeen: boolean | null,
): SeenLine | null {
  if (!last?.mine || last.local) return null;
  const source = seenSource(receipts);
  if (source === "none") return null;
  if (source === "page") return pageSeen ? { label: "Vu", title: "Teams indique que ton dernier message a été lu" } : null;
  const hit = last.id ? receipts!.messages.find((m) => m.id === last.id) : undefined;
  if (!hit || hit.count <= 0) return null;
  if (!group && receipts!.others <= 1) return { label: "Vu", title: "Teams indique que ton dernier message a été lu" };
  const who = readersLabel(hit.readers, hit.count);
  return { label: `Vu par ${who}`, title: hit.readers.length ? `Vu par ${hit.readers.join(", ")}` : `Vu par ${who}` };
}

/** Faut-il relire les accusés ? À l'ouverture, quand Teams signale une lecture (compteur
 *  d'indices temps réel), ou quand ton dernier message a changé. Jamais à intervalle fixe. */
export function receiptsKey(threadId: string, rev: number, lastMineId: string | null): string {
  return `${threadId}|${rev}|${lastMineId ?? ""}`;
}
