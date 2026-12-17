// Volet « Activité Teams » : ce que dit chaque ligne (action, lieu, application), réactions
// regroupées par message et jours. Fonctions pures, testées dans tests/teamsActivity.test.ts.
import type { SavedMessage, TeamsActivityItem, TeamsActivityPlace, TeamsCall } from "../api.ts";

/** Ton d'une action : couleur de la pastille posée sur l'avatar. */
export type ActionTone = "mention" | "reply" | "reaction" | "app" | "missed" | "call" | "saved" | "other";

export type ActivityAction = {
  /** Verbe de la ligne (« t'a mentionné », « a réagi à ton message »). */
  verb: string;
  /** Étiquette courte de l'action (« Mention », « Mention du canal », « Réaction »). */
  label: string;
  tone: ActionTone;
};

// Types Teams vus ou connus hors mention / réponse / réaction : libellés lisibles.
const OTHER_TYPES: Array<[RegExp, string, string]> = [
  [/^msgraph$|graph/i, "t'a envoyé une notification", "Application"],
  [/teammembership|addedtoteam|addmember|memberadded/i, "t'a ajouté à une équipe", "Équipe"],
  [/channelcreated|newchannel/i, "a créé un canal", "Canal"],
  [/meeting.*(start|begin)|callstarted/i, "a démarré une réunion", "Réunion"],
  [/meeting|calendar|invite/i, "t'a invité à une réunion", "Réunion"],
  [/missedcall|callmissed/i, "a essayé de t'appeler", "Appel manqué"],
  [/voicemail/i, "t'a laissé un message vocal", "Messagerie vocale"],
  [/approval/i, "a demandé ton approbation", "Approbation"],
  [/task|planner/i, "t'a assigné une tâche", "Tâche"],
  [/follow|trending/i, "a publié dans une équipe suivie", "Suivi"],
  [/file|document|sharepoint/i, "a partagé un fichier", "Fichier"],
  [/bot|app|workflow|connector/i, "t'a envoyé une notification", "Application"],
];

/** L'action d'une ligne d'activité, précise selon le sous-type de Teams. */
export function describeAction(item: Pick<TeamsActivityItem, "kind" | "type" | "subtype" | "place">): ActivityAction {
  const sub = `${item.subtype} ${item.type}`.toLowerCase();
  if (item.kind === "mention") {
    if (/channel/.test(sub)) return { verb: "a mentionné le canal", label: "Mention du canal", tone: "mention" };
    if (/team/.test(sub)) return { verb: "a mentionné l'équipe", label: "Mention d'équipe", tone: "mention" };
    if (/tag/.test(sub)) return { verb: "a mentionné un de tes tags", label: "Mention de tag", tone: "mention" };
    if (/everyone|allmembers/.test(sub)) return { verb: "a mentionné tout le monde", label: "Mention de tous", tone: "mention" };
    return { verb: "t'a mentionné", label: "Mention", tone: "mention" };
  }
  if (item.kind === "reply") {
    return item.place === "channel"
      ? { verb: "a répondu dans un fil que tu suis", label: "Réponse", tone: "reply" }
      : { verb: "a répondu", label: "Réponse", tone: "reply" };
  }
  if (item.kind === "reaction") return { verb: "a réagi à ton message", label: "Réaction", tone: "reaction" };
  const hit = OTHER_TYPES.find(([re]) => re.test(item.type));
  if (hit) return { verb: hit[1], label: hit[2], tone: hit[2] === "Application" ? "app" : "other" };
  if (item.place === "app") return { verb: "t'a envoyé une notification", label: "Application", tone: "app" };
  return { verb: item.type ? `· ${item.type}` : "", label: item.type || "Activité", tone: "other" };
}

/** Libellé du lieu : « Canal », « Réunion », « Conversation », « Groupe · 7 membres », « Application ». */
export function placeLabel(place: TeamsActivityPlace, members = 0): string {
  switch (place) {
    case "channel":
      return "Canal";
    case "meeting":
      return "Réunion";
    case "chat":
      return "Tête-à-tête";
    case "group":
      return members > 1 ? `Groupe · ${members} membres` : "Groupe";
    case "app":
      return "Application";
    default:
      return "";
  }
}

/** Où : « Hexagone 10 › Developers » pour un canal dont l'équipe est connue, sinon le sujet. */
export function whereOf(item: Pick<TeamsActivityItem, "conversation" | "team" | "app" | "place" | "from">): string {
  if (item.place === "app") return item.app || item.conversation;
  // Un tête-à-tête porte le nom de la personne : déjà dit en tête de ligne.
  if (item.place === "chat" && item.conversation === item.from) return "";
  if (item.team && item.conversation && item.team !== item.conversation) return `${item.team} › ${item.conversation}`;
  return item.conversation || item.team;
}

/** Une ligne du volet : activité (réactions au même message regroupées), appel ou enregistré. */
export type ActivityRow =
  | { type: "activity"; at: string | null; item: TeamsActivityItem; others: TeamsActivityItem[] }
  | { type: "call"; at: string | null; item: TeamsCall }
  | { type: "saved"; at: string | null; item: SavedMessage };

/** Non lue dans Teams : la ligne, ou une des réactions regroupées derrière elle. Les appels et
 *  les messages enregistrés n'ont pas d'état de lecture. */
export function rowUnread(row: ActivityRow): boolean {
  return row.type === "activity" && (row.item.unread || row.others.some((o) => o.unread));
}

/** Réactions au même message (même conversation et même id) : une seule ligne, la plus récente
 *  en tête et les autres derrière. Le reste garde son ordre. */
export function groupReactions(items: TeamsActivityItem[]): Array<{ item: TeamsActivityItem; others: TeamsActivityItem[] }> {
  const out: Array<{ item: TeamsActivityItem; others: TeamsActivityItem[] }> = [];
  const byMessage = new Map<string, { item: TeamsActivityItem; others: TeamsActivityItem[] }>();
  for (const item of items) {
    const key = item.kind === "reaction" && item.messageId ? `${item.threadId ?? item.conversation}#${item.messageId}` : "";
    const head = key ? byMessage.get(key) : undefined;
    if (head) {
      head.others.push(item);
      continue;
    }
    const row = { item, others: [] as TeamsActivityItem[] };
    if (key) byMessage.set(key, row);
    out.push(row);
  }
  return out;
}

/** « Maxime », « Maxime et Céline », « Maxime, Céline et 2 autres » : personnes distinctes. */
export function peopleLabel(names: string[]): string {
  const uniq = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  if (!uniq.length) return "Quelqu'un";
  if (uniq.length === 1) return uniq[0];
  if (uniq.length === 2) return `${uniq[0]} et ${uniq[1]}`;
  const rest = uniq.length - 2;
  return `${uniq[0]}, ${uniq[1]} et ${rest} autre${rest > 1 ? "s" : ""}`;
}

/** Titre du jour d'une ligne : « Aujourd'hui », « Hier », « Lundi 24 novembre ». */
export function dayLabel(iso: string | null, now = new Date()): string {
  if (!iso) return "Plus ancien";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Plus ancien";
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days <= 0) return "Aujourd'hui";
  if (days === 1) return "Hier";
  const label = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** « à l'instant », « il y a 5 min », « il y a 2 h », puis l'heure (« hier 14:05 »…) pour plus vieux. */
export function relativeTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 6 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

/** Type d'appel lisible : tête-à-tête, groupe, réunion, PSTN. "" si inconnu. */
export function callKind(type: string): string {
  const t = type.toLowerCase();
  if (!t) return "";
  if (/twoparty|peer|oneonone/.test(t)) return "Tête-à-tête";
  if (/group/.test(t)) return "Appel de groupe";
  if (/meet|conference/.test(t)) return "Réunion";
  if (/pstn|phone/.test(t)) return "Téléphone";
  return "";
}

/** Texte plié (sans accents ni casse) pour la recherche dans le volet. */
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** La ligne répond-elle à la recherche (personne, conversation, équipe, application, aperçu) ? */
export function rowMatches(row: ActivityRow, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  const hay =
    row.type === "activity"
      ? [row.item.from, ...row.others.map((o) => o.from), row.item.conversation, row.item.team, row.item.app, row.item.preview, describeAction(row.item).label]
      : row.type === "call"
        ? [row.item.with, "appel"]
        : [row.item.sender, row.item.conversation, row.item.text];
  return hay.some((h) => fold(h || "").includes(q));
}

/** Compte des personnes les plus actives (mentions, réponses, réactions) : « qui te sollicite ». */
export function topPeople(items: TeamsActivityItem[], n = 3): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const a of items) if (a.from && a.place !== "app") counts.set(a.from, (counts.get(a.from) ?? 0) + 1);
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, n);
}

/** Lecture ratée d'une seule des deux sources (flux d'activité, appels) : une ligne par source illisible. */
export function sourceWarnings(errors: { activity?: string | null; calls?: string | null } | null | undefined): string[] {
  const out: string[] = [];
  const line = (what: string, why: string) => `${what} : ${why.trim().replace(/[.\s]+$/, "")}.`;
  if (errors?.activity) out.push(line("Flux d'activité illisible", errors.activity));
  if (errors?.calls) out.push(line("Appels illisibles", errors.calls));
  return out;
}

// ---- Lu dans Trame, lu dans Teams (docs/teams-web-api.md § 23) --------------------------------
// Ouvrir une ligne la marque lue dans Teams, comme Teams le fait. L'affichage change au clic
// (« en cours » tant que Teams n'a pas confirmé) et revient en arrière sur un refus.

/** Ids des notifications non lues derrière une ligne : elle, et les réactions regroupées. */
export function unreadIdsOf(row: ActivityRow): string[] {
  if (row.type !== "activity") return [];
  return [row.item, ...row.others].filter((a) => a.unread && a.id).map((a) => a.id as string);
}

/** Ces notifications passent à « lu ». `changed` : celles qui étaient non lues, pour un retour
 *  arrière exact (une ligne déjà lue ne redevient jamais non lue). */
export function markActivityRead(items: TeamsActivityItem[], ids: readonly string[]): { items: TeamsActivityItem[]; changed: string[] } {
  const want = new Set(ids);
  const changed: string[] = [];
  const next = items.map((a) => {
    if (!a.unread || !a.id || !want.has(a.id)) return a;
    changed.push(a.id);
    return { ...a, unread: false };
  });
  return { items: changed.length ? next : items, changed };
}

/** « Tout marquer comme lu » : toutes les notifications non lues qui ont un id. */
export function markAllActivityRead(items: TeamsActivityItem[]): { items: TeamsActivityItem[]; changed: string[] } {
  return markActivityRead(items, items.filter((a) => a.unread && a.id).map((a) => a.id as string));
}

/** Refus de Teams : les notifications changées redeviennent non lues, rien d'autre ne bouge. */
export function restoreActivityUnread(items: TeamsActivityItem[], changed: readonly string[]): TeamsActivityItem[] {
  if (!changed.length) return items;
  const back = new Set(changed);
  return items.map((a) => (a.id && back.has(a.id) ? { ...a, unread: true } : a));
}

/** La ligne a-t-elle un marquage en cours (pas encore confirmé par Teams) ? */
export function rowPending(row: ActivityRow, pending: ReadonlySet<string>): boolean {
  return row.type === "activity" && [row.item, ...row.others].some((a) => Boolean(a.id) && pending.has(a.id as string));
}
