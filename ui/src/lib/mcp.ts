// Réglages › MCP : ce que l'écran montre, calculé sans React (testé dans tests/mcp.test.ts).

export type McpValue = { enabled: boolean; token: string; allowSend: boolean; lan: boolean };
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
  const what = value.allowSend ? "lecture, préparation et envoi" : "lecture et préparation";
  return { tone: "ok", label: `Actif · ${where} · ${what}` };
}
