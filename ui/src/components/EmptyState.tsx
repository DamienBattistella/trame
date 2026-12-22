import type * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Un écran ou une liste vide (docs/design-system.md §4) : ce qui manque, pourquoi, et l'action qui
 * suit s'il y en a une. `compact` dans une liste ou une carte ; sinon centré dans la place libre.
 */
export function EmptyState({ icon: Icon, title, children, action, compact, className }: {
  icon: LucideIcon;
  title: string;
  /** Une phrase d'explication. */
  children?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 text-center", compact ? "gap-2 py-10" : "h-full gap-3 py-16", className)}>
      <span aria-hidden className="grid size-10 place-items-center rounded-full bg-secondary text-muted-foreground">
        <Icon className="size-4.5" />
      </span>
      <p className="text-sm font-semibold">{title}</p>
      {children && <p className="max-w-sm text-sm text-balance text-muted-foreground">{children}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
