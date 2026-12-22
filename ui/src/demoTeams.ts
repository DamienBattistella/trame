/** Démo : équipes Teams et canaux de la vue « Équipes », avec quelques messages. */
import type { ThreadMessage } from "@/types";
import type { ChannelKind, TeamsListing } from "@/lib/teamsBrowse";

type Post = [at: string, sender: string, text: string, replyTo?: number];
type Channel = { name: string; kind?: ChannelKind; last?: string; posts?: Post[] };

const TEAMS: { name: string; archived?: boolean; channels: Channel[] }[] = [
  {
    name: "Plateforme Interop",
    channels: [
      { name: "Général", last: "08:52", posts: [["08:40", "Céline Morel", "Bienvenue à Nora, qui rejoint l'équipe aujourd'hui."], ["08:52", "Lucas Bernard", "Bienvenue ! Le guide d'installation est épinglé dans Déploiements.", 0]] },
      {
        name: "Déploiements",
        last: "10:05",
        posts: [
          ["09:30", "Marc Lefèvre", "Recette mise à jour en 9.4.2 : les flux ORU repassent en vert."],
          ["09:41", "Sofia Marino", "Vérifié côté labo, les résultats arrivent bien.", 0],
          ["09:44", "Chiara Rossi", "Rien à signaler non plus sur les admissions.", 0],
          ["10:05", "Marc Lefèvre", "La production suit jeudi à 7 h, sans coupure prévue."],
        ],
      },
      { name: "Incidents clients", kind: "private", last: "Hier", posts: [["Hier 17:10", "Chiara Rossi", "Le site de Lyon a confirmé la reprise du flux ADT."]] },
    ],
  },
  {
    name: "Communauté Développeurs",
    channels: [
      { name: "Général", last: "18/12", posts: [["18/12 11:00", "Eva Lemaire", "Le prochain atelier porte sur les tests de contrat."]] },
      { name: "Entraide", last: "09:20", posts: [["09:20", "Lucas Bernard", "Quelqu'un a déjà migré un runner vers Java 21 ?"]] },
      { name: "Partenaires", kind: "shared" },
    ],
  },
  { name: "Qualité et conformité", channels: [{ name: "Général", last: "12/12" }, { name: "Audits", last: "Hier" }] },
  { name: "Vie du site", channels: [{ name: "Général", last: "Hier" }] },
  { name: "Migration 2024", archived: true, channels: [{ name: "Général", last: "03/06" }] },
];

const teamId = (t: number) => `19:demoteam${t}@thread.tacv2`;
const channelId = (t: number, c: number) => (c === 0 ? teamId(t) : `19:demoteam${t}canal${c}@thread.tacv2`);

export const DEMO_TEAMS: TeamsListing = {
  supported: true,
  complete: true,
  teams: TEAMS.map((team, t) => ({
    id: teamId(t),
    name: team.name,
    archived: Boolean(team.archived),
    channels: team.channels.map((c, i) => ({
      threadId: channelId(t, i),
      name: c.name,
      label: `${team.name} › ${c.name}`,
      general: i === 0,
      kind: c.kind ?? "standard",
      lastActivity: c.last ?? null,
      lastActivityAt: null,
      lastMessageId: null,
    })),
  })),
};

/** Les messages d'un canal de la démo, null pour une autre conversation. */
export function demoChannelMessages(threadId: string): ThreadMessage[] | null {
  for (const [t, team] of TEAMS.entries()) {
    const i = team.channels.findIndex((_, c) => channelId(t, c) === threadId);
    if (i < 0) continue;
    return (team.channels[i].posts ?? []).map(([at, sender, text, replyTo], n) => ({
      id: `t${n}`, sender, text, at, mine: false, reactions: [], thread_root: replyTo === undefined ? null : `t${replyTo}`,
    }));
  }
  return null;
}
