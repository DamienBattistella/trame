// La navigation des Réglages : les rubriques rangées par thème, et la recherche d'un réglage par
// son nom (colonne des Réglages et palette Ctrl+K).
import { norm } from "./commandPalette.ts";

export type SettingsPane = "general" | "connections" | "health" | "googleCalendar" | "brain" | "persona" | "conversations" | "github" | "automations" | "brief" | "followUps" | "meetingBrief" | "safety" | "telemetry" | "skills" | "mcp" | "labs" | "advanced";

export const SETTINGS_GROUPS: { label: string; panes: SettingsPane[] }[] = [
  { label: "Application", panes: ["general", "health", "telemetry", "advanced"] },
  { label: "Comptes", panes: ["connections", "googleCalendar", "github"] },
  { label: "Rédaction", panes: ["brain", "persona", "skills", "safety"] },
  { label: "Discussions", panes: ["conversations", "brief", "followUps"] },
  { label: "Réunions", panes: ["meetingBrief", "automations"] },
  { label: "Extensions", panes: ["mcp", "labs"] },
];

/** Les rubriques, dans l'ordre de la colonne, et les réglages qu'on y trouve, tels qu'ils sont écrits à l'écran. */
export const SETTINGS_INDEX: Record<SettingsPane, { label: string; settings: string[] }> = {
  general: {
    label: "Général",
    settings: [
      "Thème clair ou sombre", "Mises à jour", "Nouveautés", "Notifications Windows", "Mode silencieux", "Messages à signaler",
      "Sons des notifications", "Heures calmes", "Rappels des événements du calendrier", "Me prévenir des nouveaux mails",
      "Répondre sur Teams avec mes mails", "Signature Outlook", "Lancer au démarrage de Windows",
    ],
  },
  health: { label: "Santé", settings: ["État de Teams", "File d'envoi", "Veille", "Espace disque"] },
  telemetry: { label: "Journaux", settings: ["Activité et logs", "Exporter les journaux OpenTelemetry", "Collecteur OTLP/HTTP"] },
  advanced: { label: "Avancé", settings: ["Reprendre la configuration", "Visite guidée", "Diagnostic", "Tout remettre à zéro"] },
  connections: { label: "Connexions & APIs", settings: ["Sessions Microsoft", "Teams", "Outlook", "SharePoint", "Clarity", "API Teams web"] },
  googleCalendar: { label: "Google Agenda", settings: ["Connexion Google Agenda"] },
  github: {
    label: "GitHub",
    settings: [
      "Consulter GitHub pour les réponses", "Chercher dans tous mes dépôts", "Dépôts lus", "Répondre avec la documentation et le code des dépôts",
      "Publier un compte-rendu", "Autoriser Trame à ouvrir des pull requests", "Dépôt par défaut", "Chemin du fichier",
      "Ouvrir les pull requests en brouillon", "Format du compte-rendu",
    ],
  },
  brain: { label: "Cerveau", settings: ["Claude ou Copilot", "Modèle", "Effort"] },
  persona: { label: "Persona", settings: ["SOUL.md", "Ton et style", "Apprentissage automatique", "Copie de secours"] },
  skills: { label: "Skills", settings: ["Dossiers de skills", "Dépôts git de skills", "Mise à jour automatique des dépôts"] },
  safety: {
    label: "Sécurité",
    settings: [
      "Pause pendant un partage d'écran", "Vérifier Teams au démarrage", "Réagir aux envois auto", "Compte à rebours avant envoi auto",
      "Mots qui bloquent l'envoi auto", "Réponses auto par heure", "Heures de silence du mode Auto", "Envois auto le week-end",
    ],
  },
  conversations: { label: "Conversations", settings: ["Archiver les conversations sans activité", "Masquer aussi dans Teams", "Mode Auto par conversation"] },
  brief: { label: "Résumé", settings: ["Résumé de conversation", "Messages lus pour le résumé"] },
  followUps: { label: "Relances", settings: ["Proposer des relances", "Sans réponse depuis"] },
  meetingBrief: { label: "Avant réunion", settings: ["Fiche avant réunion", "La préparer d'office et me prévenir"] },
  automations: { label: "Automatisations", settings: ["Publier le compte-rendu après une réunion"] },
  mcp: { label: "MCP", settings: ["Serveurs MCP", "Clé commune", "Assistants Claude Code, Copilot, Jarvis", "Depuis où les assistants accèdent à Trame"] },
  labs: { label: "Labs", settings: ["Matin", "Ma journée", "Quand joindre", "Fonctionnalités en test"] },
};

export type SettingsMatch = { pane: SettingsPane; /** Les réglages trouvés dans la rubrique ; vide si seul son nom correspond. */ settings: string[] };

/**
 * Les rubriques où se trouve ce qu'on cherche, dans l'ordre de la colonne : par leur nom, ou par un
 * de leurs réglages. Tous les mots doivent y être, sans regarder les accents ni leur ordre.
 */
export function searchSettings(query: string, available: readonly SettingsPane[]): SettingsMatch[] {
  const words = norm(query.trim()).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const has = (text: string) => {
    const n = norm(text);
    return words.every((w) => n.includes(w));
  };
  return SETTINGS_GROUPS.flatMap((g) => g.panes)
    .filter((pane) => available.includes(pane))
    .map((pane) => ({ pane, settings: SETTINGS_INDEX[pane].settings.filter(has) }))
    .filter((m) => m.settings.length > 0 || has(SETTINGS_INDEX[m.pane].label));
}
