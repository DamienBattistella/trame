import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Une première lecture en cours ou refusée (docs/design-system.md §4). En cours : ce qui est lu, en
 * toutes lettres. Refusée : la raison et **Réessayer**, toujours là.
 */
export function LoadState({ loading, error, onRetry, className }: {
  /** « Lecture de la boîte… » */
  loading: string;
  error?: string | null;
  onRetry?: () => void;
  className?: string;
}) {
  if (error) {
    return (
      <div role="alert" className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)}>
        <span aria-hidden className="grid size-10 place-items-center rounded-full bg-warning/10 text-warning">
          <AlertTriangle className="size-4.5" />
        </span>
        <p className="max-w-sm text-sm text-balance text-muted-foreground">{error}</p>
        {onRetry && (
          <Button variant="outline" size="sm" className="rounded-full" onClick={onRetry}>
            <RefreshCw /> Réessayer
          </Button>
        )}
      </div>
    );
  }
  return (
    <p role="status" className={cn("flex items-center justify-center gap-2 px-6 py-12 text-sm text-muted-foreground", className)}>
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> {loading}
    </p>
  );
}

/** Lignes fantômes d'une liste qui se charge : la mise en page est déjà là, rien ne saute à l'arrivée. */
export function ListSkeleton({ label, rows = 6, className }: { label: string; rows?: number; className?: string }) {
  return (
    <div role="status" className={cn("flex flex-col", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className="flex items-center gap-3 px-3 py-2.5 motion-safe:animate-pulse" style={{ opacity: 1 - i / (rows + 1) }}>
          <span className="size-8 shrink-0 rounded-full bg-muted" />
          <span className="flex flex-1 flex-col gap-2">
            <span className="h-2.5 rounded-full bg-muted" style={{ width: `${45 + ((i * 17) % 30)}%` }} />
            <span className="h-2 rounded-full bg-muted/70" style={{ width: `${65 + ((i * 11) % 25)}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}
