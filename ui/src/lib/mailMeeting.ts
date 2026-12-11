import type { MailMeeting, MailMessage, MeetingAgendaItem, MeetingAnswer, MeetingResponse } from "../types.ts";

/** Une invitation à laquelle on peut encore répondre : ni annulée, ni organisée par moi. */
export const answerable = (m: MailMeeting | undefined): m is MailMeeting =>
  Boolean(m && m.kind === "request" && !m.cancelled && m.response !== "organizer");

/** Le mail du fil qui porte l'invitation (ou l'annulation) la plus récente. */
export function inviteOf(messages: readonly MailMessage[]): MailMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const k = messages[i].meeting?.kind;
    if (k === "request" || k === "cancelled") return messages[i];
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const shortDay = (d: Date, year = true) => {
  const w = d.toLocaleDateString("fr-FR", { weekday: "short" }).replace(/\.$/, "");
  return `${w.charAt(0).toUpperCase()}${w.slice(1)} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}${year ? `/${d.getFullYear()}` : ""}`;
};
const longDay = (d: Date) => {
  const s = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * Le créneau, comme Outlook l'écrit : « Ven 11/12/2026 11:00–12:00 » (court, liste) ou
 * « Vendredi 11 décembre 2026 · 11:00 – 12:00 » (long, carte). Vide si l'heure est inconnue.
 * `now` (court seulement) : l'année est omise quand c'est celle de `now`, pour tenir dans la liste.
 */
export function meetingWhen(m: Pick<MailMeeting, "start" | "end" | "allDay">, long = false, now?: Date): string {
  if (!m.start) return "";
  const thisYear = now !== undefined && m.start.getFullYear() === now.getFullYear() && (!m.end || m.end.getFullYear() === now.getFullYear());
  const day = long ? longDay : (d: Date) => shortDay(d, !thisYear);
  const dash = long ? " – " : "–";
  if (m.allDay) {
    // Une journée entière finit à minuit le lendemain : le dernier jour est la veille de `end`.
    const last = m.end ? new Date(m.end.getTime() - 1) : m.start;
    return sameDay(m.start, last) ? `${day(m.start)}${long ? " · " : " "}Toute la journée` : `${day(m.start)}${dash}${day(last)}`;
  }
  if (!m.end) return `${day(m.start)} ${hm(m.start)}`;
  if (sameDay(m.start, m.end)) return `${day(m.start)}${long ? " · " : " "}${hm(m.start)}${dash}${hm(m.end)}`;
  return `${day(m.start)} ${hm(m.start)}${dash}${day(m.end)} ${hm(m.end)}`;
}

/** « dans 9 jours », « demain », « aujourd'hui », « hier », « il y a 3 jours ». */
export function meetingWhenRelative(start: Date | null, now: Date): string {
  if (!start) return "";
  const a = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((a - b) / 86_400_000);
  if (days === 0) return "aujourd'hui";
  if (days === 1) return "demain";
  if (days === -1) return "hier";
  return days > 0 ? `dans ${days} jours` : `il y a ${-days} jours`;
}

/** Les conflits, comme Outlook : « Aucun conflit », « 1 conflit », « 3 conflits » ; vide si inconnu. */
export const conflictLine = (n: number | null) => (n === null ? "" : n === 0 ? "Aucun conflit" : `${n} conflit${n > 1 ? "s" : ""}`);

/** Ma réponse, en clair. */
export const RESPONSE_LABEL: Record<MeetingResponse, string> = {
  none: "Sans réponse",
  organizer: "Tu organises",
  accepted: "Accepté",
  tentative: "Provisoire",
  declined: "Refusé",
};

/** Les trois réponses, dans l'ordre d'Outlook. */
export const ANSWERS: readonly { answer: MeetingAnswer; label: string; done: string; response: MeetingResponse }[] = [
  { answer: "accept", label: "Accepter", done: "Invitation acceptée", response: "accepted" },
  { answer: "tentative", label: "Provisoire", done: "Acceptée provisoirement", response: "tentative" },
  { answer: "decline", label: "Refuser", done: "Invitation refusée", response: "declined" },
];

/** Ce qu'une réponse reçue (mail d'un invité, pour l'organisateur) dit, en clair. */
export const RECEIVED_LABEL: Partial<Record<MailMeeting["kind"], string>> = {
  accepted: "a accepté",
  tentative: "a accepté provisoirement",
  declined: "a refusé",
};

/** Un bloc de l'agenda du jour, placé : en % de la hauteur, et la colonne parmi les blocs qui se chevauchent. */
export type AgendaBlock = { item: MeetingAgendaItem; top: number; height: number; lane: number; lanes: number };

/**
 * L'agenda autour d'une invitation, mis en page : les heures pleines affichées (au moins trois,
 * l'invitation comprise) et chaque événement placé ; ceux qui se chevauchent côte à côte.
 */
export function agendaLayout(items: readonly MeetingAgendaItem[], focus: { start: Date; end: Date }): { hours: number[]; blocks: AgendaBlock[] } {
  const day = new Date(focus.start.getFullYear(), focus.start.getMonth(), focus.start.getDate()).getTime();
  const hourOf = (d: Date) => (d.getTime() - day) / 3_600_000;
  // Le cadre : une heure avant l'invitation, une heure après, élargi aux événements proches.
  let from = Math.floor(hourOf(focus.start)) - 1;
  let to = Math.ceil(hourOf(focus.end)) + 1;
  const visible = items.filter((e) => !e.cancelled && hourOf(e.end) > from - 2 && hourOf(e.start) < to + 2);
  for (const e of visible) {
    from = Math.min(from, Math.floor(hourOf(e.start)));
    to = Math.max(to, Math.ceil(hourOf(e.end)));
  }
  from = Math.max(0, from);
  to = Math.min(24, Math.max(to, from + 3));
  const span = to - from;
  const hours = Array.from({ length: span }, (_, i) => from + i);
  const sorted = [...visible].sort((a, b) => a.start.getTime() - b.start.getTime() || Number(b.self) - Number(a.self));
  const blocks: AgendaBlock[] = [];
  // Des groupes d'événements qui se chevauchent ; dans chacun, la première colonne libre.
  let group: AgendaBlock[] = [];
  let groupEnd = -Infinity;
  const close = () => {
    const lanes = Math.max(1, ...group.map((b) => b.lane + 1));
    for (const b of group) b.lanes = lanes;
    group = [];
  };
  for (const item of sorted) {
    const s = Math.max(from, hourOf(item.start));
    const e = Math.min(to, Math.max(hourOf(item.end), s + 0.25));
    if (s >= to || e <= from) continue;
    if (s >= groupEnd) close();
    const used = new Set(group.filter((b) => (b.top / 100) * span + from + (b.height / 100) * span > s).map((b) => b.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    const block = { item, top: ((s - from) / span) * 100, height: ((e - s) / span) * 100, lane, lanes: 1 };
    group.push(block);
    blocks.push(block);
    groupEnd = Math.max(groupEnd, e);
  }
  close();
  return { hours, blocks };
}

// Le pied d'invitation Teams : une ligne de soulignés, puis « Réunion Microsoft Teams » (ou
// l'anglais), les numéros et le code. Le texte de l'organisateur est au-dessus.
const TEAMS_HEAD = /(R[ée]union Microsoft Teams|Microsoft Teams meeting|Microsoft Teams Need help|Rejoindre la r[ée]union|Join the meeting now|Join on your computer)/i;
const RULE = /_{20,}/;

/** Le texte d'un mail d'invitation coupé avant le pied Teams : `footer` vide quand il n'y en a pas. */
export function splitTeamsFooter(text: string): { main: string; footer: string } {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!RULE.test(lines[i])) continue;
    const after = lines.slice(i + 1, i + 6).join("\n");
    if (TEAMS_HEAD.test(after)) return { main: lines.slice(0, i).join("\n").replace(/\s+$/, ""), footer: lines.slice(i).join("\n") };
  }
  return { main: text, footer: "" };
}

/** Le premier lien pour rejoindre une réunion Teams trouvé dans un texte (vide sinon). */
export function teamsJoinIn(text: string): string {
  const m = /https:\/\/teams\.(?:microsoft\.com|live\.com|cloud\.microsoft)\/(?:l\/meetup-join|meet)\/[^\s<>"')\]]+/i.exec(text);
  return m ? m[0] : "";
}

/** Un nœud de texte du HTML qui ouvre le pied Teams : la ligne de soulignés suivie de son titre. */
export const isTeamsRule = (text: string, following: string) => RULE.test(text) && TEAMS_HEAD.test(following.slice(0, 400));

/**
 * Le toast d'une réponse à une invitation, le même dans Mails et dans le Calendrier
 * (docs/design-system.md §3 et §5) : le titre dit la réponse, la description qui est prévenu.
 */
export function rsvpDone(answer: MeetingAnswer, o: { notify: boolean; requested: boolean | undefined; organizer: string; comment: string }): { title: string; description: string } {
  const said = ANSWERS.find((x) => x.answer === answer)!;
  const description = o.requested === false
    ? "L’organisateur ne demande pas de réponse."
    : o.notify ? `${o.organizer || "L’organisateur"} est prévenu${o.comment.trim() ? ", avec ton mot" : ""}.` : "Sans prévenir l’organisateur.";
  return { title: said.done, description };
}

/** L'échec d'une réponse : « non confirmée » quand Outlook n'a pas pu dire si elle est partie. */
export const rsvpFailed = (code: string | undefined) => (code === "uncertain" ? "Réponse non confirmée" : "Réponse à l’invitation impossible");

/** Une réunion en cours : commencée et pas encore finie. */
export const meetingLive = (m: { start: Date | null; end: Date | null }, now: Date) =>
  Boolean(m.start && m.end && m.start.getTime() <= now.getTime() && now.getTime() < m.end.getTime());
