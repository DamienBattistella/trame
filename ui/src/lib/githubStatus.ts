// État d'une PR / issue GitHub avec les couleurs de GitHub : vert ouverte, violet fusionnée
// (ou issue terminée), rouge PR fermée, gris brouillon ou issue non planifiée.
// Pur (aucun import à l'exécution) : testé tel quel par `node --test` (ui/tests/githubStatus.test.ts).
import type { GithubKind, GithubState } from "../types.ts";

/** Ton de GitHub ; jamais seul : toujours avec un pictogramme et un libellé. */
export type GithubTone = "open" | "done" | "closed" | "neutral";
export type GithubIcon = "pr" | "pr-draft" | "pr-merged" | "pr-closed" | "issue" | "issue-done" | "issue-skipped";

export interface GithubStatus {
  label: string;
  tone: GithubTone;
  icon: GithubIcon;
}

export function githubStatus(
  kind: GithubKind,
  item: { state: GithubState | null; draft?: boolean; stateReason?: string } | null
): GithubStatus | null {
  if (!item?.state || (kind !== "pr" && kind !== "issue")) return null;
  if (kind === "pr") {
    if (item.state === "merged") return { label: "fusionnée", tone: "done", icon: "pr-merged" };
    if (item.state === "closed") return { label: "fermée", tone: "closed", icon: "pr-closed" };
    return item.draft ? { label: "brouillon", tone: "neutral", icon: "pr-draft" } : { label: "ouverte", tone: "open", icon: "pr" };
  }
  if (item.state === "open") return { label: "ouverte", tone: "open", icon: "issue" };
  if (item.stateReason === "not_planned") return { label: "non planifiée", tone: "neutral", icon: "issue-skipped" };
  if (item.stateReason === "duplicate") return { label: "doublon", tone: "neutral", icon: "issue-skipped" };
  return { label: "terminée", tone: "done", icon: "issue-done" };
}

/** Couleur d'étiquette lue sur GitHub (hex sans #) ou null si absente ou douteuse. */
export function labelHex(color: string | undefined | null): string | null {
  return color && /^[0-9a-f]{6}$/i.test(color) ? `#${color.toLowerCase()}` : null;
}
