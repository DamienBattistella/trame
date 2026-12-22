import { useMemo } from "react";
import { motion } from "motion/react";
import { ChevronRight, Hash, Loader2, Lock, RefreshCw, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { spring } from "@/components/kit";
import { browseTeams, toggleTeam, type ChannelKind, type TeamsListing } from "@/lib/teamsBrowse";
import { cn } from "@/lib/utils";

const CHANNEL_ICON: Record<ChannelKind, typeof Hash> = { standard: Hash, private: Lock, shared: Share2 };
const CHANNEL_KIND: Record<ChannelKind, string | null> = { standard: null, private: "canal privé", shared: "canal partagé" };

/**
 * Vue « Équipes » de Discussions : les équipes Teams, chacune avec ses canaux. Choisir un canal
 * l'ouvre à droite sans l'ajouter à la liste ; il la rejoint quand tu y écris ou le mets en favori.
 */
export function TeamsBrowser({
  listing,
  error,
  loading,
  query,
  opened,
  active,
  onToggle,
  onOpen,
  onRetry,
}: {
  listing: TeamsListing | null;
  error: string | null;
  loading: boolean;
  query: string;
  /** Équipes dépliées (sans effet pendant une recherche : tout est déplié). */
  opened: string[];
  active: string | null;
  onToggle: (opened: string[]) => void;
  onOpen: (threadId: string) => void;
  onRetry: () => void;
}) {
  const teams = useMemo(() => browseTeams(listing?.teams ?? [], query, opened), [listing, query, opened]);

  if (!listing) {
    return error ? (
      <Notice text={error} loading={loading} onRetry={onRetry} />
    ) : (
      <p role="status" className="flex items-center justify-center gap-2 px-3 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Lecture des équipes…
      </p>
    );
  }
  if (!listing.supported) return <p className="px-3 py-8 text-center text-sm text-muted-foreground">Le pilote Teams actuel ne sait pas lister les équipes.</p>;

  return (
    <>
      {!listing.complete && <Notice text="Teams n'a pas donné toutes tes équipes : seuls les canaux déjà vus par Trame sont là." loading={loading} onRetry={onRetry} />}
      <ul className="mt-1 mb-2 flex flex-col gap-0.5" aria-label="Équipes">
        {teams.map((team) => (
          <li key={team.id}>
            <button
              type="button"
              data-team={team.id}
              aria-expanded={team.open}
              onClick={() => onToggle(toggleTeam(opened, team.id))}
              onKeyDown={(e) => {
                if (query || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                if ((e.key === "ArrowRight" && !team.open) || (e.key === "ArrowLeft" && team.open)) onToggle(toggleTeam(opened, team.id));
              }}
              className="flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
            >
              <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", team.open && "rotate-90")} aria-hidden />
              <span className={cn("min-w-0 flex-1 truncate text-sm font-medium", team.archived && "text-muted-foreground")}>{team.name}</span>
              {team.archived && <span className="shrink-0 text-xs text-muted-foreground">Archivée</span>}
            </button>
            {team.open && (
              <ul className="flex flex-col" aria-label={`Canaux de ${team.name}`}>
                {team.channels.map((c) => {
                  const Icon = CHANNEL_ICON[c.kind];
                  const current = c.threadId === active;
                  return (
                    <li key={c.threadId}>
                      <button
                        type="button"
                        data-conv={c.threadId}
                        aria-current={current ? "true" : undefined}
                        onClick={() => {
                          onOpen(c.threadId);
                          // Trouvé par une recherche : son équipe reste dépliée une fois la recherche effacée.
                          if (query && !opened.includes(team.id)) onToggle(toggleTeam(opened, team.id));
                        }}
                        className={cn("relative flex w-full items-center gap-2 rounded-xl py-1.5 pr-2 pl-7 text-left transition-colors", !current && "hover:bg-accent/60")}
                      >
                        {current && <motion.span layoutId="inbox-active" transition={spring} className="absolute inset-0 rounded-xl bg-secondary" />}
                        <Icon className="relative size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="relative min-w-0 flex-1 truncate text-sm">
                          {c.name}
                          {CHANNEL_KIND[c.kind] && <span className="sr-only">, {CHANNEL_KIND[c.kind]}</span>}
                        </span>
                        {c.lastActivity && <span className="relative shrink-0 text-xs text-muted-foreground tabular-nums">{c.lastActivity}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {teams.length === 0 && (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">{query.trim() ? "Aucune équipe ni canal à ce nom." : "Aucune équipe."}</p>
      )}
    </>
  );
}

function Notice({ text, loading, onRetry }: { text: string; loading: boolean; onRetry: () => void }) {
  return (
    <div role="status" className="mx-1 mb-2 flex flex-col items-start gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      {text}
      <Button variant="outline" size="sm" className="h-7 rounded-full" disabled={loading} onClick={onRetry}>
        <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Réessayer
      </Button>
    </div>
  );
}
