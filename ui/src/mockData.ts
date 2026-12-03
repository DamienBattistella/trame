import { Brief, BriefGithubItem, BriefRange, WatchEntity, DraftItem, LogItem, Presence } from "./types";

const TIMES = ["04:49", "04:12", "Hier", "25/11", "25/11", "24/11", "24/11", "22/11", "21/11", "20/11"];

/** Démo : aperçu du dernier message, comme la liste de Teams. */
const PREVIEWS: Record<string, string> = {
  "19:aa11@thread.v2": "Toi : Je traite les remarques ce matin.",
  "19:bb22@thread.v2": "Je regarde HL7-10 cet après-midi",
  "19:cc33@thread.v2": "Sofia : on cale la recette jeudi ?",
  "19:dd44@thread.v2": "Nora : incident clos, post-mortem demain",
  "19:ee55@thread.v2": "Ce message a été supprimé.",
  "19:ff66@thread.v2": "Toi : https://github.com/Wifsimster/passerelle/pull/214",
};

/** Démo : membres montrés dans la mosaïque de quelques groupes (sans photo : initiales). */
const FACES: Record<string, string[]> = {
  "19:cc33@thread.v2": ["Sofia Marino", "Lucas Bernard", "Nora Haddad", "Marc Petit"],
  "19:ff66@thread.v2": ["Lucas Bernard", "Chiara Rossi", "Léa Roux"],
  "19:dd44@thread.v2": ["Nora Haddad", "Ana Lima"],
};

const FILLER = ["Merci, je regarde ça", "Toi : ok pour demain", "Tu as vu le ticket ?", "Toi : https://example.atlassian.net/browse/HL7-12", "Fichier joint", "À tout à l'heure"];

export const mockConversations: WatchEntity[] = withRecency([
  { threadId: "19:aa11@thread.v2", displayName: "Sofia Marino", surface: "dm", watch: true, mode: "auto", namedPeople: [] },
  { threadId: "19:bb22@thread.v2", displayName: "Lucas Bernard", surface: "dm", watch: true, mode: "draft", namedPeople: [] },
  { threadId: "19:cc33@thread.v2", displayName: "Équipe Interop", surface: "group", watch: true, mode: "draft", namedPeople: ["Sofia Marino"] },
  { threadId: "19:dd44@thread.v2", displayName: "#prod-incidents", surface: "channel", watch: true, mode: "draft", namedPeople: [] },
  { threadId: "19:ee55@thread.v2", displayName: "Chiara Rossi", surface: "dm", watch: true, mode: "draft", namedPeople: [] },
  { threadId: "19:ff66@thread.v2", displayName: "Projet FHIR Passerelle", surface: "group", watch: true, mode: "draft", namedPeople: ["Lucas Bernard"] },
  ...extraConversations(),
]).map(withPresence).map((c, i) => ({ ...c, lastPreview: PREVIEWS[c.threadId] ?? FILLER[i % FILLER.length], faces: FACES[c.threadId] ?? [] }));

/** Démo : trois favoris, avec leurs indicateurs (réponse à relire, relance, envoi auto),
 *  toutes suivies, comme dans Trame. */
export const mockFavorites: string[] = ["19:cc33@thread.v2", "19:ee55@thread.v2", "19:aa11@thread.v2"];

/** Démo : un statut Teams varié pour chaque conversation privée, quelques-unes sans
 *  statut connu (comme quand Teams ne le dit pas). */
function withPresence(c: WatchEntity, i: number): WatchEntity {
  if (c.surface !== "dm") return c;
  const fixed: Record<string, Presence> = {
    "19:aa11@thread.v2": "available",
    "19:bb22@thread.v2": "in_meeting",
    "19:ee55@thread.v2": "away",
  };
  const cycle: (Presence | null)[] = ["available", "busy", "offline", "dnd", "brb", "in_call", null, "ooo", "presenting", "available", "offline"];
  return { ...c, presence: fixed[c.threadId] ?? cycle[i % cycle.length] };
}

/** Démo : ordre et heures façon Teams, deux conversations non lues. */
function withRecency(list: WatchEntity[]): WatchEntity[] {
  const order = [1, 0, 2, 5, 3, 4];
  const ranked = list.map((c, i) => ({ c, r: order.indexOf(i) >= 0 ? order.indexOf(i) : i }));
  return ranked.map(({ c, r }) => ({ ...c, rank: r, lastActivity: TIMES[Math.min(r, TIMES.length - 1)], unread: r === 0 || r === 2 }));
}

/** Volume réaliste d'exemple (~60 conversations) pour éprouver recherche et filtres. */
function extraConversations(): WatchEntity[] {
  const people = [
    "Amélie Durand", "Hugo Lefèvre", "Inès Moreau", "Julien Petit", "Léa Garnier", "Mathis Roux",
    "Nora Fontaine", "Omar Benali", "Pauline Girard", "Quentin Faure", "Rania Haddad", "Sacha Lambert",
    "Théo Mercier", "Ugo Conti", "Valentina Ricci", "William Chevalier", "Yasmine Robin", "Zoé Marchand",
    "Bastien Colin", "Camille Vidal", "Diane Perrin", "Elias Morin", "Fanny Gauthier", "Gabriel Dupuis",
    "Hélène Brun", "Ismaël Noël", "Jade Fournier", "Kevin Masson", "Lina Blanc", "Marco Bianchi",
  ];
  const groups = [
    "Équipe Plateforme", "Squad Facturation", "Comité d'architecture", "Support N2", "Projet DPI Urgences",
    "Release train Q1", "Guilde Front-end", "Équipe Sécurité", "Onboarding nouveaux", "Projet HL7 Labo",
    "Revue de code hebdo", "Daily Interop", "Projet Imagerie", "Équipe Data", "Pilotage DSI",
  ];
  // Conversations de réunion : Teams les range avec les groupes.
  const meetings = ["Point interop hebdo", "Comité produit mensuel"];
  const channels = [
    "#général", "#annonces", "#deploiements", "#ci-alertes", "#support-clients", "#veille-techno",
    "#architecture", "#qualite", "#rh-infos", "#random", "#incidents-p1", "#hl7-fhir",
  ];
  const mk = (displayName: string, surface: WatchEntity["surface"], i: number): WatchEntity => ({
    threadId: `19:x${surface}${i}@thread.v2`,
    displayName,
    surface,
    watch: true,
    mode: "draft",
    namedPeople: [],
  });
  return [
    ...people.map((n, i) => mk(n, "dm", i)),
    ...groups.map((n, i) => mk(n, "group", i)),
    ...meetings.map((n, i) => ({ ...mk(n, "group", i), threadId: `19:meeting_x${i}@thread.v2` })),
    ...channels.map((n, i) => mk(n, "channel", i)),
  ];
}

export const mockDrafts: DraftItem[] = [
  {
    id: "d1",
    threadId: "19:bb22@thread.v2",
    from: "Lucas Bernard",
    senderLabel: "Développeur interop · Hexagone",
    surface: "dm",
    incoming: "Tu peux relire la PR #214 sur le mapping HL7 ? Je bloque sur le segment OBX.",
    proposal:
      "Oui je regarde — pour OBX le souci vient du type de valeur (OBX-2), on force NM alors que c'est du ST. Je te mets un commentaire sur la PR dans la journée.",
    receivedAt: "il y a 4 min",
    mode: "draft",
    usedGithub: "Wifsimster/passerelle • PR #214",
  },
  {
    id: "d2",
    threadId: "19:cc33@thread.v2",
    from: "Sofia Marino",
    senderLabel: "Cheffe de projet · Interop",
    surface: "group",
    incoming: "@Damien dispo pour un point interop demain 10h ?",
    proposal: "Ça marche pour moi demain 10h, j'envoie l'invit.",
    receivedAt: "il y a 12 min",
    mode: "draft",
  },
];

const today = (time: string) => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${time}`;
};

export const mockLogs: LogItem[] = [
  { at: "20:14:02", ts: today("20:14:02"), level: "sent", text: "Envoyé à Sofia Marino : « Ça marche, je regarde. »" },
  { at: "20:11:40", ts: today("20:11:40"), level: "draft", text: "Réponse à relire pour Lucas Bernard" },
  { at: "20:09:18", ts: today("20:09:18"), level: "info", text: "GitHub consulté : Wifsimster/passerelle PR #214" },
  { at: "20:02:55", ts: today("20:02:55"), level: "warn", text: "Partage d'écran : Trame se met en pause" },
  { at: "20:00:01", ts: today("20:00:01"), level: "info", text: "Vérification de Teams : OK" },
];

type BriefSeed = {
  length: number;
  summary: string;
  openPoints: string[];
  topics: string[];
  github: BriefGithubItem[];
  repos: number;
};

const PASSERELLE = "Wifsimster/passerelle";

const BRIEF_SEEDS: Record<string, BriefSeed> = {
  "19:bb22@thread.v2": {
    length: 42,
    summary:
      "Lucas te demande une relecture de la PR #214 sur le mapping HL7 → FHIR. Il bloque sur le segment OBX : le type de valeur (OBX-2) est forcé à NM alors que les résultats du labo arrivent en ST. Vous aviez convenu de corriger avant la démo interop de jeudi.",
    openPoints: [
      "Relire la PR #214 et commenter le mapping OBX-2",
      "Décider si les valeurs ST non numériques deviennent valueString ou une Observation à part",
      "Confirmer à Lucas que la correction tient avant jeudi",
    ],
    topics: ["HL7 v2", "Segment OBX", "Mapping FHIR", "PR #214", "Démo interop"],
    github: [
      {
        kind: "pr",
        repo: PASSERELLE,
        number: 214,
        title: "Mapping HL7 ORU^R01 → Observation FHIR",
        state: "open",
        url: "https://github.com/Wifsimster/passerelle/pull/214",
        why: "La PR dont Lucas parle, en attente de ta relecture.",
      },
      {
        kind: "issue",
        repo: PASSERELLE,
        number: 198,
        title: "OBX-2 ST mal converti en valueQuantity",
        state: "open",
        url: "https://github.com/Wifsimster/passerelle/issues/198",
        why: "Le bug d'origine, cité dans la description de la PR.",
      },
      {
        kind: "commit",
        repo: PASSERELLE,
        number: null,
        title: "fix(hl7): garder OBX-5 brut quand OBX-2 vaut ST",
        state: null,
        url: "https://github.com/Wifsimster/passerelle/commit/3f9c2e1",
        why: "Correctif partiel poussé hier par Lucas sur la branche de la PR.",
      },
      {
        kind: "pr",
        repo: PASSERELLE,
        number: 187,
        title: "Parser HL7 : segments répétés OBX",
        state: "merged",
        url: "https://github.com/Wifsimster/passerelle/pull/187",
        why: "Base du parser OBX actuel, utile pour comprendre le choix NM.",
      },
    ],
    repos: 3,
  },
  "19:cc33@thread.v2": {
    length: 64,
    summary:
      "L'équipe prépare la démo interop de jeudi avec le labo. Sofia propose un point demain 10h pour caler le scénario : réception d'un ORU^R01, conversion en Observation FHIR, affichage côté DPI. Le mapping OBX reste le seul point bloquant identifié.",
    openPoints: [
      "Répondre à Sofia pour le point de demain 10h",
      "Valider le scénario de démo avec le labo",
      "Vérifier que la PR #214 est fusionnée avant jeudi",
    ],
    topics: ["Démo interop", "ORU^R01", "FHIR Observation", "Planning"],
    github: [
      {
        kind: "pr",
        repo: PASSERELLE,
        number: 214,
        title: "Mapping HL7 ORU^R01 → Observation FHIR",
        state: "open",
        url: "https://github.com/Wifsimster/passerelle/pull/214",
        why: "Point bloquant cité pour la démo.",
      },
      {
        kind: "issue",
        repo: PASSERELLE,
        number: 205,
        title: "Jeu de messages de test pour la démo labo",
        state: "closed",
        url: "https://github.com/Wifsimster/passerelle/issues/205",
        why: "Les messages d'exemple que la démo réutilise.",
      },
    ],
    repos: 2,
  },
};

/** Brief d'exemple, réaliste, pour le mode hors ligne. */
export function mockBrief(
  threadId: string,
  displayName: string,
  opts: { lastMessages: number; range: BriefRange; github: boolean }
): Brief {
  const seed: BriefSeed = BRIEF_SEEDS[threadId] ?? {
    length: 18,
    summary: `Échanges récents avec ${displayName} : surtout de la coordination, sans décision en attente de ta part. Le dernier message propose de faire le point en fin de semaine.`,
    openPoints: ["Proposer un créneau pour le point de fin de semaine"],
    topics: ["Coordination", "Planning"],
    github: [],
    repos: 2,
  };
  const now = new Date();
  return {
    threadId,
    displayName,
    generatedAt: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
    summary: seed.summary,
    openPoints: seed.openPoints,
    topics: seed.topics,
    githubEnabled: opts.github,
    github: opts.github ? seed.github : [],
    sources: {
      messages: opts.range === "messages" ? Math.min(opts.lastMessages, seed.length) : seed.length,
      reposSearched: opts.github ? seed.repos : 0,
      range: opts.range,
    },
  };
}

/** Démo : deux questions restées sans réponse, avec la relance proposée. */
function daysAgo(days: number, hour: number, minute = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, minute, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:${pad(minute)}`;
}

export const mockFollowUps = [
  {
    id: "fu-demo-1",
    threadId: "19:ee55@thread.v2",
    conversation: "Chiara Rossi",
    question: "Tu peux me confirmer la date de recette du connecteur HPRIM ? Je dois caler la démo client.",
    askedAt: daysAgo(2, 9, 40),
    proposal: "Je me permets de relancer pour la date de recette HPRIM : tu as pu avoir une confirmation ? C'est pour caler la démo client.",
  },
  {
    id: "fu-demo-2",
    threadId: "19:ff66@thread.v2",
    conversation: "Projet FHIR Passerelle",
    question: "Qui reprend le mapping des ressources Encounter pendant mes congés ?",
    askedAt: daysAgo(1, 16, 5),
    proposal: "Petite relance sur le mapping Encounter : quelqu'un peut le reprendre pendant mes congés ?",
  },
];
