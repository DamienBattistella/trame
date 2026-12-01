/** Après ce délai sans moteur, le badge « Hors ligne » propose de le relancer. Il couvre
 * les redémarrages voulus (Réglages › MCP, installation d'une mise à jour). */
export const ENGINE_LOST_MS = 15000;

/**
 * État du badge de connexion de l'en-tête. « stalled » : le moteur a été joint puis perdu
 * depuis plus de ENGINE_LOST_MS, la reconnexion seule ne suffira pas, on propose de le relancer.
 */
export function connectionBadgeState(
  connected: boolean,
  demo: boolean,
  everConnected: boolean,
  lostLate: boolean
): "demo" | "offline" | "stalled" | null {
  if (demo) return "demo";
  if (connected || !everConnected) return null;
  return lostLate ? "stalled" : "offline";
}
