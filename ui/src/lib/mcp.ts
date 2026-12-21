// Réglages › MCP : ce que l'écran montre, calculé sans React (testé dans tests/mcp.test.ts).

export type McpValue = { enabled: boolean; token: string; allowSend: boolean; lan: boolean; agents?: unknown[] };
export type McpNetworkState = { listening: boolean; addresses: string[] } | null;

/** Ce qui remplace le jeton tant qu'il est masqué. */
export const TOKEN_MASK = "••••••••";

export const mcpUrl = (host: string, port: string) => `http://${host}:${port}/mcp`;

/** Commande à coller dans un terminal pour brancher Claude Code. */
export const claudeCommand = (url: string, token: string) =>
  `claude mcp add --transport http trame ${url} --header "Authorization: Bearer ${token}"`;

/** Bloc à coller (compact : sur une ligne, pour l'affichage) dans .vscode/mcp.json (Copilot dans VS Code). */
export const vscodeConfig = (url: string, token: string, compact = false) =>
  JSON.stringify({ servers: { trame: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, compact ? 0 : 2);

/** Le texte affiché : le jeton masqué, sauf demande explicite. La copie garde toujours le vrai jeton. */
export function masked(text: string, token: string, shown: boolean): string {
  return shown || !token ? text : text.split(token).join(TOKEN_MASK);
}

/** Adresses joignables depuis le réseau local, une fois que le moteur y écoute vraiment. */
export function lanUrls(value: McpValue, network: McpNetworkState, port: string): string[] {
  if (!value.enabled || !value.lan || !network?.listening) return [];
  return network.addresses.map((a) => mcpUrl(a, port));
}

/** Le moteur choisit ses interfaces au démarrage : vrai quand l'écoute diffère du réglage. */
export function restartNeeded(value: McpValue, network: McpNetworkState): boolean {
  return network !== null && network.listening !== (value.enabled && value.lan);
}

export type McpStatus = { tone: "off" | "ok" | "warn"; label: string };

/** Une phrase d'état, en tête de l'écran. */
export function mcpStatus(value: McpValue, network: McpNetworkState): McpStatus {
  if (!value.enabled) return { tone: "off", label: "Désactivé : aucun assistant n'a accès à Trame." };
  if (restartNeeded(value, network)) return { tone: "warn", label: "Actif · redémarrage du moteur à faire pour appliquer l'accès réseau" };
  const where = value.lan ? "ce poste et le réseau local" : "ce poste seulement";
  // Chaque assistant a ses droits : une phrase unique sur ce qu'ils peuvent faire serait fausse.
  const n = value.agents?.length ?? 0;
  const what = n ? `${n} assistant${n > 1 ? "s" : ""} avec ${n > 1 ? "leur" : "sa"} clé` : value.allowSend ? "lecture, préparation et envoi" : "lecture et préparation";
  return { tone: "ok", label: `Actif · ${where} · ${what}` };
}

// --- un assistant, une clé ---

export type McpAccess = "read" | "prepare" | "send";
/** La portée d'une clé : une discussion (thread_id) ou une réunion (meeting_id) ; null : tout Trame. */
export type McpScopeKind = "conversation" | "meeting";
export type McpScope = { kind: McpScopeKind; id: string; label: string };
/** `token` vide : le moteur n'a pas encore créé la clé. */
export type McpAgent = { id: string; name: string; token: string; access: McpAccess; scope: McpScope | null };
export type McpAgentPatch = {
  addAgent?: { name: string; access: McpAccess };
  /** `scope: null` : retour à tout Trame ; absent : portée inchangée. */
  updateAgent?: { id: string; access?: McpAccess; regenerateToken?: boolean; scope?: McpScope | null };
  removeAgent?: string;
};
/** Un appel passé : l'outil, jamais son contenu. */
export type McpCall = { at: string; tool: string; ok: boolean };

export const ACCESS: Record<McpAccess, { label: string; can: string }> = {
  read: { label: "Lire", can: "Lit tes discussions, tes mails et ton agenda, sans rien changer." },
  prepare: { label: "Lire et préparer", can: "Prépare aussi des réponses et des brouillons, range, change ton statut. Il n'envoie rien." },
  send: { label: "Aussi envoyer", can: "Envoie aussi en ton nom, réagit, répond aux invitations, peut passer une discussion en Auto." },
};

export function toAgents(raw: unknown): McpAgent[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => a && typeof a === "object" && a.id && a.token)
    .map((a) => ({ id: String(a.id), name: String(a.name ?? ""), token: String(a.token), access: a.access === "send" || a.access === "prepare" ? a.access : "read", scope: toScope(a.scope) }));
}

export function toScope(raw: unknown): McpScope | null {
  const r = raw as { kind?: unknown; id?: unknown; label?: unknown } | null;
  if (!r || typeof r !== "object" || (r.kind !== "conversation" && r.kind !== "meeting") || typeof r.id !== "string" || !r.id) return null;
  return { kind: r.kind, id: r.id, label: typeof r.label === "string" ? r.label : "" };
}

export const SCOPE_OPTIONS: { value: "all" | McpScopeKind; label: string }[] = [
  { value: "all", label: "Tout Trame" },
  { value: "conversation", label: "Une discussion" },
  { value: "meeting", label: "Une réunion" },
];

/** Ce que la portée permet, en une phrase. */
export function scopeHint(scope: McpScope | null): string {
  if (!scope) return "Toutes les discussions, les mails, l'agenda et les réunions, selon ses droits.";
  const what = scope.label ? `« ${scope.label} »` : "l'élément choisi";
  return scope.kind === "conversation"
    ? `Seulement la discussion ${what} : toute autre discussion lui est inconnue.`
    : `Seulement la réunion ${what} et l'historique de sa série : toute autre réunion lui est inconnue.`;
}

/** Le résumé sur la ligne repliée : les droits, puis la portée s'il y en a une. */
export function agentSummary(agent: McpAgent): string {
  const access = ACCESS[agent.access].label;
  return agent.scope ? `${access} · ${agent.scope.label || (agent.scope.kind === "conversation" ? "une discussion" : "une réunion")}` : access;
}

export type ScopeCandidate = { id: string; label: string; detail?: string };

/** Les discussions ou réunions qu'on peut choisir, filtrées par la recherche (sans accents ni casse), 30 au plus. */
export function scopeCandidates(items: ScopeCandidate[], query: string): ScopeCandidate[] {
  const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  return items.filter((c) => words.every((w) => fold(`${c.label} ${c.detail ?? ""}`).includes(w))).slice(0, 30);
}

/** Le geste vu tout de suite, avant la réponse du moteur ; une clé à créer ou à changer reste vide. */
export function applyAgentPatch(agents: McpAgent[], p: McpAgentPatch): McpAgent[] {
  let out = agents;
  if (p.addAgent) out = [...out, { id: `pending-${p.addAgent.name}`, name: p.addAgent.name, access: p.addAgent.access, token: "", scope: null }];
  const u = p.updateAgent;
  if (u)
    out = out.map((a) =>
      a.id === u.id ? { ...a, access: u.access ?? a.access, token: u.regenerateToken ? "" : a.token, scope: u.scope === undefined ? a.scope : u.scope } : a,
    );
  if (p.removeAgent) out = out.filter((a) => a.id !== p.removeAgent);
  return out;
}

export function agentPatchToWire(p: McpAgentPatch): Record<string, unknown> {
  return {
    ...(p.addAgent && { add_agent: p.addAgent }),
    ...(p.updateAgent && {
      update_agent: {
        id: p.updateAgent.id,
        ...(p.updateAgent.access && { access: p.updateAgent.access }),
        ...(p.updateAgent.regenerateToken && { regenerate_token: true }),
        ...(p.updateAgent.scope && { scope: p.updateAgent.scope }),
        ...(p.updateAgent.scope === null && { clear_scope: true }),
      },
    }),
    ...(p.removeAgent && { remove_agent: p.removeAgent }),
  };
}

/** Pourquoi ce nom ne convient pas, ou null : vérifié ici, sans attendre le moteur. */
export function agentNameError(name: string, agents: McpAgent[]): string | null {
  const clean = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  if (agents.some((a) => clean(a.name) === clean(name))) return "Un assistant porte déjà ce nom.";
  if (agents.length >= 20) return "20 assistants au plus : retires-en un d'abord.";
  return null;
}
