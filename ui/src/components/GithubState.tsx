import { CircleCheck, CircleDot, CircleSlash, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, GitMerge } from "lucide-react";
import type { GithubIcon, GithubStatus, GithubTone } from "@/lib/githubStatus";
import { labelHex } from "@/lib/githubStatus";
import { cn } from "@/lib/utils";

/** Couleurs de GitHub par ton : pictogramme / texte, et pastille pleine (texte blanc). */
export const GH_TONE: Record<GithubTone, { text: string; pill: string }> = {
  open: { text: "text-gh-open", pill: "bg-gh-open-strong text-white" },
  done: { text: "text-gh-done", pill: "bg-gh-done-strong text-white" },
  closed: { text: "text-gh-closed", pill: "bg-gh-closed-strong text-white" },
  neutral: { text: "text-gh-neutral", pill: "bg-gh-neutral-strong text-white" },
};

export const GH_ICON: Record<GithubIcon, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  pr: GitPullRequest,
  "pr-draft": GitPullRequestDraft,
  "pr-merged": GitMerge,
  "pr-closed": GitPullRequestClosed,
  issue: CircleDot,
  "issue-done": CircleCheck,
  "issue-skipped": CircleSlash,
};

/** Pastille d'état comme sur GitHub : pleine, pictogramme et libellé (« Fusionnée »). */
export function GithubStatePill({ status, className }: { status: GithubStatus; className?: string }) {
  const Icon = GH_ICON[status.icon];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full py-0.5 pr-2 pl-1.5 text-2xs leading-4 font-semibold",
        GH_TONE[status.tone].pill,
        className
      )}
    >
      <Icon aria-hidden className="size-3" />
      <span className="inline-block first-letter:uppercase">{status.label}</span>
    </span>
  );
}

/** Étiquette GitHub dans sa couleur : fond teinté, liseré et texte assez contrastés
 *  en clair comme en sombre (mélangés à la couleur du texte). Sans couleur : neutre. */
export function GithubLabel({ name, color }: { name: string; color?: string }) {
  const hex = labelHex(color);
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-full px-2 py-px text-2xs leading-4 font-medium",
        !hex && "bg-foreground/[0.06] text-foreground/80 ring-1 ring-foreground/10 ring-inset"
      )}
      style={
        hex
          ? {
              backgroundColor: `color-mix(in oklab, ${hex} 18%, transparent)`,
              color: `color-mix(in oklab, ${hex} 62%, var(--foreground))`,
              boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${hex} 40%, transparent)`,
            }
          : undefined
      }
    >
      {name}
    </span>
  );
}
