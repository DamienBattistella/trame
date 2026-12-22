// Vue « Équipes » de Discussions : les équipes Teams et leurs canaux, parcourus sans être suivis.
import type { WatchEntity } from "../types.ts";
import { fold } from "./textSearch.ts";

export type InboxView = "chats" | "teams";
export type ChannelKind = "standard" | "private" | "shared";

export interface TeamChannel {
  threadId: string;
  name: string;
  /** « Équipe › Canal » : son nom hors de cette vue. */
  label: string;
  general: boolean;
  kind: ChannelKind;
  lastActivity: string | null;
  lastActivityAt: number | null;
  /** Dernier message connu : le fil ouvert se relit quand il change. */
  lastMessageId: string | null;
}
export interface TeamGroup {
  id: string;
  name: string;
  archived: boolean;
  channels: TeamChannel[];
}
export interface TeamsListing {
  supported: boolean;
  /** Faux : Teams n'a pas rendu ses équipes, seuls les canaux déjà vus par Trame sont là. */
  complete: boolean;
  teams: TeamGroup[];
}

const TEAM_ID = /^(other|19:[A-Za-z0-9_.:=-]{1,200}@thread\.(tacv2|skype))$/;
export const toInboxView = (v: unknown): InboxView => (v === "teams" ? "teams" : "chats");
export const toTeamsOpen = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((id): id is string => typeof id === "string" && TEAM_ID.test(id)))] : [];

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** La réponse du moteur (snake_case) pour l'interface. */
export function mapTeams(raw: any): TeamsListing {
  const teams: any[] = Array.isArray(raw?.teams) ? raw.teams : [];
  return {
    supported: raw?.supported === true,
    complete: raw?.complete === true,
    teams: teams.map((t) => ({
      id: String(t.id),
      name: String(t.name),
      archived: t.archived === true,
      channels: (Array.isArray(t.channels) ? (t.channels as any[]) : []).map((c) => ({
        threadId: String(c.thread_id),
        name: String(c.name),
        label: text(c.label) ?? String(c.name),
        general: c.general === true,
        kind: c.kind === "private" || c.kind === "shared" ? c.kind : "standard",
        lastActivity: text(c.last_activity),
        lastActivityAt: typeof c.last_activity_at === "number" ? c.last_activity_at : null,
        lastMessageId: text(c.last_message_id),
      })),
    })),
  };
}

export type ShownTeam = TeamGroup & { open: boolean };

/**
 * L'arbre affiché. Sans recherche : toutes les équipes, dépliées selon ton choix. Avec : chaque mot
 * se trouve dans le nom de l'équipe ou du canal (casse et accents ignorés) ; une équipe trouvée par
 * son nom montre tous ses canaux, une autre seulement ceux qui répondent, et tout est déplié.
 */
export function browseTeams(teams: TeamGroup[], query: string, opened: readonly string[]): ShownTeam[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return teams.map((t) => ({ ...t, open: opened.includes(t.id) }));
  const matches = (name: string) => {
    const folded = fold(name);
    return words.every((w) => folded.includes(w));
  };
  return teams.flatMap((t) => {
    const channels = matches(t.name) ? t.channels : t.channels.filter((c) => matches(`${t.name} ${c.name}`));
    return channels.length || matches(t.name) ? [{ ...t, channels, open: true }] : [];
  });
}

/** Déplie ou replie une équipe, sans toucher aux autres (même absentes de la liste du moment). */
export const toggleTeam = (opened: readonly string[], id: string): string[] =>
  opened.includes(id) ? opened.filter((t) => t !== id) : [...opened, id];

export const findChannel = (teams: TeamGroup[], threadId: string | null): TeamChannel | null =>
  (threadId && teams.flatMap((t) => t.channels).find((c) => c.threadId === threadId)) || null;

/** Le canal comme une conversation, pour l'ouvrir à droite sans qu'il soit dans la liste. */
export const channelEntity = (c: TeamChannel): WatchEntity => ({
  threadId: c.threadId,
  displayName: c.label,
  surface: "channel",
  watch: false,
  mode: "draft",
  namedPeople: [],
  lastActivity: c.lastActivity,
  lastActivityAt: c.lastActivityAt,
  lastPreviewMessageId: c.lastMessageId,
});

/** Favoris choisis dans « Équipes » et pas encore dans la liste du moteur : montrés tout de suite. */
export const pendingChannels = (teams: TeamGroup[], favorites: readonly string[], listed: ReadonlySet<string>): WatchEntity[] =>
  favorites.filter((id) => !listed.has(id)).flatMap((id) => {
    const channel = findChannel(teams, id);
    return channel ? [channelEntity(channel)] : [];
  });
