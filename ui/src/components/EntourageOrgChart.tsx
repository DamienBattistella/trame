import { useEffect, useMemo } from "react";
import { motion } from "motion/react";
import { ChevronRight, Network, UserRound, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Avatar as AvatarRoot, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { InitialsAvatar } from "@/components/kit";
import { ORG_DEPTH_MAX } from "@/api";
import { cn } from "@/lib/utils";
import { hitsBelow, Org, OrgNode, pathTo } from "@/lib/orgChart";

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

function Avatar({ node, className, myPhoto }: { node: OrgNode; className?: string; myPhoto?: string | null }) {
  if (node.kind === "me")
    return (
      <AvatarRoot className={cn("size-9 shrink-0", className)} aria-hidden>
        {myPhoto ? <AvatarImage src={myPhoto} alt="" className="object-cover" /> : null}
        <AvatarFallback className="bg-primary text-primary-foreground">
          <UserRound className="size-1/2" aria-hidden />
        </AvatarFallback>
      </AvatarRoot>
    );
  return <InitialsAvatar name={node.name} className={cn(node.kind === "ghost" && "opacity-60", className)} />;
}

const subtitle = (node: OrgNode) =>
  node.kind === "me"
    ? ""
    : node.kind === "ghost"
      ? "Hors entourage"
      : [node.person?.role, node.person?.team].filter(Boolean).join(" · ");

/** Une fiche cliquable : ouvre la personne et ce qui est en dessous. */
function NodeCard({
  node,
  hit,
  below,
  dim,
  compact,
  myPhoto,
  onOpen,
}: {
  node: OrgNode;
  hit: boolean;
  below: number;
  dim: boolean;
  /** Fiche d'un niveau plus bas : plus resserrée. */
  compact?: boolean;
  myPhoto?: string | null;
  onOpen: () => void;
}) {
  return (
    <motion.button
      layout="position"
      type="button"
      onClick={onOpen}
      className={cn(
        "group flex w-full items-center rounded-2xl border bg-card text-left outline-none transition-[opacity,box-shadow,background-color] hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        compact ? "min-h-12 gap-2.5 px-2.5 py-1.5" : "min-h-16 gap-3 px-3 py-2.5",
        node.kind === "ghost" && "border-dashed",
        hit && "ring-2 ring-primary",
        dim && "opacity-40 hover:opacity-100"
      )}
    >
      <Avatar node={node} myPhoto={myPhoto} className={compact ? "size-7 text-[10px]" : "size-9"} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{node.name}</span>
        <span className="truncate text-xs text-muted-foreground">{subtitle(node) || " "}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {node.size > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums" title={`${plural(node.size, "personne", "personnes")} en dessous`}>
            <Users className="size-3.5" aria-hidden />
            {node.size}
          </span>
        )}
        {below > 0 && (
          <span className="rounded-full bg-primary/15 px-1.5 text-[11px] font-medium text-primary tabular-nums" title="Résultats de la recherche en dessous">
            {plural(below, "trouvé", "trouvés")}
          </span>
        )}
      </span>
    </motion.button>
  );
}

/** Réglages › Entourage, vue organigramme : la chaîne au-dessus, la personne, ce qui est en dessous. */
export function EntourageOrgChart({
  org,
  hits,
  focus,
  onFocus,
  depth,
  onDepth,
  myPhoto,
}: {
  org: Org;
  /** Fiches trouvées par la recherche ; null quand rien n'est cherché. */
  hits: Set<string> | null;
  focus: string | null;
  onFocus: (key: string | null) => void;
  /** Niveaux affichés sous la personne ouverte. */
  depth: number;
  onDepth: (depth: number) => void;
  /** Ta photo Teams, pour ta fiche. */
  myPhoto: string | null;
}) {
  const below = useMemo(() => (hits ? hitsBelow(org, hits) : new Map<string, number>()), [org, hits]);
  const current = focus ? org.nodes.get(focus) ?? null : null;
  const chain = current ? pathTo(org, current.key).slice(0, -1) : [];

  // Un seul résultat : l'organigramme s'y rend tout seul.
  const only = hits?.size === 1 ? [...hits][0] : null;
  useEffect(() => {
    if (only) onFocus(only);
  }, [only]);

  const card = (key: string, compact = false) => {
    const node = org.nodes.get(key)!;
    const hit = Boolean(hits?.has(key));
    const n = below.get(key) ?? 0;
    return (
      <NodeCard
        key={key}
        node={node}
        hit={hit}
        below={n}
        dim={Boolean(hits) && !hit && n === 0}
        compact={compact}
        myPhoto={myPhoto}
        onOpen={() => onFocus(key)}
      />
    );
  };

  /** Une fiche et ce qui est en dessous, jusqu'au niveau choisi ; au-delà, la fiche s'ouvre. */
  const branch = (key: string, level: number): React.ReactNode => {
    const node = org.nodes.get(key)!;
    if (level >= depth || node.children.length === 0) return <div key={key}>{card(key, level > 1)}</div>;
    return (
      <div key={key} className="flex flex-col">
        {card(key, level > 1)}
        <div className="mt-1.5 ml-3.5 flex flex-col gap-1.5 border-l border-border/70 pl-2.5">
          {node.children.map((c) => branch(c, level + 1))}
        </div>
      </div>
    );
  };

  const looseGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const key of org.loose) {
      const p = org.nodes.get(key)!.person;
      const label = p?.team ?? p?.relation ?? "Autres";
      groups.set(label, [...(groups.get(label) ?? []), key]);
    }
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [org]);

  const results = hits
    ? [...hits]
        .map((k) => org.nodes.get(k))
        .filter((n): n is OrgNode => Boolean(n))
        .sort((a, b) => a.name.localeCompare(b.name, "fr"))
    : [];

  return (
    <div className="flex flex-col gap-3">
      {hits && results.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Résultats de la recherche">
          {results.slice(0, 12).map((n) => (
            <button
              key={n.key}
              type="button"
              onClick={() => onFocus(n.key)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                focus === n.key && "border-primary bg-primary/10"
              )}
            >
              <Avatar node={n} className="size-5 text-[9px]" />
              {n.name}
            </button>
          ))}
          {results.length > 12 && <span className="px-1 text-xs text-muted-foreground">+{results.length - 12}</span>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Chemin dans l'organigramme" className="flex flex-1 flex-wrap items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => onFocus(null)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
              current ? "text-muted-foreground" : "bg-secondary"
            )}
          >
            <Network className="size-3.5" aria-hidden />
            Sommet
          </button>
          {chain.map((key) => (
            <span key={key} className="inline-flex items-center gap-1">
              <ChevronRight className="size-3.5 text-muted-foreground/60" aria-hidden />
              <button
                type="button"
                onClick={() => onFocus(key)}
                className={cn(
                  "rounded-full px-2.5 py-1 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  hits?.has(key) && "text-primary"
                )}
              >
                {org.nodes.get(key)!.name}
              </button>
            </span>
          ))}
        </nav>
        {current && current.children.length > 0 && (
          <label className="ml-auto inline-flex items-center gap-2 text-xs text-muted-foreground">
            Niveaux
            <Input
              type="number"
              min={1}
              max={ORG_DEPTH_MAX}
              step={1}
              value={depth}
              onChange={(e) => {
                const n = e.target.valueAsNumber;
                if (Number.isInteger(n)) onDepth(Math.min(ORG_DEPTH_MAX, Math.max(1, n)));
              }}
              aria-label="Niveaux affichés sous la personne"
              className="h-7 w-16 rounded-full px-3 text-xs tabular-nums"
            />
          </label>
        )}
      </div>

      <motion.div
        key={current?.key ?? "top"}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className="max-h-[30rem] overflow-y-auto rounded-2xl border bg-card/40 p-3"
      >
        {current ? (
          <div className="flex flex-col items-center">
            <div
              className={cn(
                "flex w-full max-w-md flex-col items-center gap-2 rounded-2xl border bg-card px-5 py-4 text-center shadow-sm",
                current.kind === "ghost" && "border-dashed",
                hits?.has(current.key) && "ring-2 ring-primary"
              )}
            >
              <Avatar node={current} myPhoto={myPhoto} className="size-12 text-base" />
              <div className="flex flex-col">
                <span className="text-base font-semibold">{current.name}</span>
                {subtitle(current) && <span className="text-sm text-muted-foreground">{subtitle(current)}</span>}
              </div>
              <div className="flex flex-wrap justify-center gap-1.5">
                {current.person?.relation && <Badge variant="secondary">{current.person.relation}</Badge>}
                {current.size > 0 && (
                  <Badge variant="outline" className="tabular-nums">
                    {plural(current.children.length, "direct", "directs")}
                    {current.size > current.children.length && ` · ${current.size} au total`}
                  </Badge>
                )}
              </div>
              {current.person?.note && <p className="text-xs text-muted-foreground">{current.person.note}</p>}
            </div>
            {current.children.length > 0 ? (
              <>
                <span className="h-5 w-px bg-border" aria-hidden />
                <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] items-start gap-2 border-t border-border/70 pt-3">
                  {current.children.map((c) => branch(c, 1))}
                </div>
              </>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">Personne n'est rattaché à cette fiche dans l'entourage.</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {org.roots.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="ml-1 text-xs font-medium text-muted-foreground">Sommets</h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">{org.roots.map((k) => card(k))}</div>
              </section>
            )}
            {looseGroups.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="ml-1 text-xs font-medium text-muted-foreground">Sans rattachement connu</h3>
                <div className="flex flex-col gap-2.5">
                  {looseGroups.map(([label, keys]) => (
                    <div key={label} className="flex flex-col gap-1.5">
                      <span className="ml-1 text-[11px] tracking-wide text-muted-foreground/80 uppercase">
                        {label} · {keys.length}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {keys.map((key) => {
                          const n = org.nodes.get(key)!;
                          const hit = Boolean(hits?.has(key));
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => onFocus(key)}
                              title={subtitle(n) || undefined}
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-full border bg-card py-0.5 pr-2.5 pl-0.5 text-xs outline-none transition-[opacity,background-color] hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                                hit && "ring-2 ring-primary",
                                hits && !hit && "opacity-40 hover:opacity-100"
                              )}
                            >
                              <Avatar node={n} className="size-5 text-[9px]" />
                              {n.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
