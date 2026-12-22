import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * L'en-tête d'une page (docs/design-system.md §6) : le titre toujours au même endroit et à la même
 * taille d'une section à l'autre, ses actions à droite. `meta` est une information courte à côté du
 * titre (une période, un compteur) ; `description`, une phrase dessous.
 */
export function PageHeader({ title, meta, description, actions, className }: {
  title: string;
  meta?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-start gap-x-4 gap-y-2", className)}>
      {/* Sans description, le titre et `meta` restent sur une ligne : s'il manque de la place, ce sont les actions qui passent dessous. */}
      <div className={cn("min-w-0 flex-1", description ? "basis-64" : "basis-auto")}>
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {meta}
        </div>
        {description && <p className="max-w-2xl text-sm text-pretty text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="ml-auto flex min-h-9 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Le titre d'une colonne de liste (Discussions, Mails) : une ligne, le titre à gauche, ses boutons icônes à droite. */
export function PaneHeader({ title, meta, children, className }: {
  title: string;
  meta?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex h-12 shrink-0 items-center gap-0.5 pr-2 pl-4", className)}>
      <h1 className="truncate text-base font-semibold">{title}</h1>
      {meta && <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground tabular-nums">{meta}</span>}
      <span className="flex-1" />
      {children}
    </div>
  );
}
