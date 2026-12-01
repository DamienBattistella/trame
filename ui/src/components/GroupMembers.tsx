import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Loader2, RotateCcw, Search, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BadgedAvatar, PRESENCE, PresenceLabel } from "@/components/kit";
import { fold } from "@/lib/textSearch";
import { cn } from "@/lib/utils";
import type { GroupMember, Trame } from "@/api";

// Au-delà, un champ de recherche apparaît en tête de la liste.
const SEARCH_FROM = 9;

/** Les personnes d'une conversation de groupe, comme le bouton « Personnes » de Teams : nombre
 *  dans l'en-tête, liste avec photo et présence au clic. Cliquer une personne la mentionne
 *  dans la réponse en cours (quand Trame sait mentionner). Lecture seule côté Teams. */
export function GroupMembers({ trame, threadId, onMention }: { trame: Trame; threadId: string; onMention?: (name: string) => void }) {
  const [members, setMembers] = useState<GroupMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const asked = useRef(0);

  const load = (fresh: boolean) => {
    const n = ++asked.current;
    setLoading(true);
    trame.threadMembers(threadId, fresh).then((r) => {
      if (n !== asked.current) return;
      setLoading(false);
      if (!r.ok) return setError(r.error);
      if (!r.supported) return setError("Liste des membres indisponible avec ce pilote Teams.");
      setError(null);
      setMembers(r.members);
    });
  };
  // Lue à l'ouverture de la conversation : le nombre s'affiche tout de suite dans l'en-tête.
  useEffect(() => {
    setMembers(null);
    setError(null);
    setQuery("");
    load(false);
    return () => void asked.current++;
  }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Relue (cache de la page) à chaque ouverture du panneau : présence à jour.
  useEffect(() => {
    if (open && members) load(false);
    if (!open) setQuery("");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const q = fold(query.trim());
    return q ? (members ?? []).filter((m) => fold(m.name).includes(q)) : (members ?? []);
  }, [members, query]);
  const count = members?.length ?? 0;
  const label = members ? `Personnes (${count})` : "Personnes";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 rounded-full px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
              aria-label={members ? `${count} personnes dans la conversation` : "Personnes de la conversation"}
            >
              <Users className="size-4" />
              {members ? <span className="text-sm font-medium tabular-nums">{count}</span> : loading ? <Loader2 className="size-3 animate-spin" /> : null}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Personnes de la conversation</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="flex w-80 flex-col p-0" onOpenAutoFocus={(e) => count < SEARCH_FROM && e.preventDefault()}>
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <span className="flex-1 text-sm font-semibold">{label}</span>
          <Button variant="ghost" size="icon" className="size-7 rounded-full text-muted-foreground" aria-label="Relire depuis Teams" disabled={loading} onClick={() => load(true)}>
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
          </Button>
        </div>
        {count >= SEARCH_FROM && (
          <label className="flex items-center gap-2 border-b px-4 py-2 text-sm">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher une personne"
              aria-label="Rechercher une personne"
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </label>
        )}
        <div className="max-h-[min(60vh,28rem)] overflow-y-auto p-1.5" role="list" aria-label={label}>
          {!members && error && <p className="px-3 py-4 text-sm text-muted-foreground">{error}</p>}
          {!members && !error && (
            <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Lecture des membres…
            </p>
          )}
          {members && shown.length === 0 && <p className="px-3 py-4 text-sm text-muted-foreground">{query ? "Personne de ce nom." : "Aucun membre lu."}</p>}
          {shown.map((m, i) => {
            const can = !!onMention && !m.me && !m.unknown;
            const sub = m.me ? "Toi" : m.presence && PRESENCE[m.presence] ? <PresenceLabel presence={m.presence} /> : null;
            const row = (
              <>
                <BadgedAvatar name={m.name} photo={m.photo} presence={m.presence} className="size-9" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("truncate text-sm font-medium", m.unknown && "text-muted-foreground italic")}>{m.name}</span>
                  {(sub || m.admin) && (
                    <span className="truncate text-xs text-muted-foreground">
                      {sub}
                      {sub && m.admin ? " · " : null}
                      {m.admin ? "Propriétaire" : null}
                    </span>
                  )}
                </span>
                {can && <AtSign className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />}
              </>
            );
            return can ? (
              <button
                key={`${m.name}-${i}`}
                type="button"
                role="listitem"
                title={`Mentionner ${m.name}`}
                className="group flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  onMention?.(m.name);
                  setOpen(false);
                }}
              >
                {row}
              </button>
            ) : (
              <div key={`${m.name}-${i}`} role="listitem" className="flex items-center gap-3 rounded-lg px-2.5 py-2">
                {row}
              </div>
            );
          })}
        </div>
        {members && onMention && count > 1 && (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">Clique une personne pour la mentionner dans ta réponse.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
