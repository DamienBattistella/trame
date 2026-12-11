import { useEffect, useMemo } from "react";
import { motion } from "motion/react";
import { ArrowUp, ChevronRight, Minus, Network, Plus, UserRound, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Avatar as AvatarRoot, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
  const isMe = node.kind === "me";
  const sub = subtitle(node);
  return (
    <motion.button
      layout="position"
      type="button"
      onClick={onOpen}
      className={cn(
        "group relative flex w-full items-center rounded-xl border bg-card text-left outline-none transition-[opacity,box-shadow,background-color,border-color] hover:border-foreground/20 hover:bg-accent/50 hover:shadow-sm focus-visible:ring-[3px] focus-visible:ring-ring/50",
        compact ? "min-h-12 gap-2.5 px-2.5 py-1.5" : "min-h-15 gap-3 px-3.5 py-2.5",
        isMe && "border-primary/45 bg-primary/[0.06] hover:border-primary/65 hover:bg-primary/10",
        node.kind === "ghost" && "border-dashed opacity-90",
        hit && "ring-2 ring-primary",
        dim && "opacity-40 hover:opacity-100"
      )}
    >
      <Avatar
        node={node}
        myPhoto={myPhoto}
        className={cn(compact ? "size-7 text-[10px]" : "size-9", isMe && "ring-2 ring-primary/35 ring-offset-1 ring-offset-card")}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn("truncate font-medium", compact ? "text-[13px] leading-tight" : "text-sm leading-tight")}>
            {node.name}
          </span>
          {node.person?.relation && !compact && (
            <span className="shrink-0 rounded-full bg-secondary px-1.5 py-px text-[10px] font-medium text-muted-foreground">
              {node.person.relation}
            </span>
          )}
        </span>
        {sub ? (
          <span className="truncate text-xs text-muted-foreground">{sub}</span>
        ) : isMe ? (
          <span className="truncate text-xs text-primary/80">Votre position</span>
        ) : (
          <span className="text-xs text-muted-foreground">&nbsp;</span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {node.size > 0 && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-secondary/80 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums transition-colors group-hover:bg-secondary group-hover:text-foreground"
            title={`${plural(node.size, "personne", "personnes")} en dessous`}
          >
            <Users className="size-3" aria-hidden />
            {node.size}
          </span>
        )}
        {below > 0 && (
          <span
            className="rounded-full bg-primary/15 px-1.5 py-px text-[11px] font-medium text-primary tabular-nums"
            title="Résultats de la recherche en dessous"
          >
            {plural(below, "trouvé", "trouvés")}
          </span>
        )}
      </span>
    </motion.button>
  );
}

/** Vue organigramme : la chaîne au-dessus, la personne, ce qui est en dessous. */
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
  const parentKey = chain.length > 0 ? chain[chain.length - 1] : null;
  const parentNode = parentKey ? org.nodes.get(parentKey) ?? null : null;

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

  /**
   * Arbre vertical indenté avec connecteurs en L propres pour les niveaux inférieurs (niveau ≥ 2)
   * ou sous une branche déjà placée en colonne.
   */
  const renderSubtree = (key: string, level: number): React.ReactNode => {
    const node = org.nodes.get(key)!;
    const canExpand = level < depth && node.children.length > 0;
    return (
      <div key={key} className="flex flex-col">
        {card(key, level > 1)}
        {canExpand && (
          <ul role="group" className="relative ml-4 flex flex-col pt-1.5">
            {node.children.map((childKey, idx) => {
              const last = idx === node.children.length - 1;
              return (
                <li key={childKey} className="relative pl-4 pt-1 first:pt-0">
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute top-0 left-0 w-px bg-border",
                      last ? "h-6" : "h-full"
                    )}
                  />
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-6 left-0 h-px w-4 bg-border"
                  />
                  {renderSubtree(childKey, level + 1)}
                </li>
              );
            })}
          </ul>
        )}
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
              <Avatar node={n} myPhoto={myPhoto} className="size-5 text-[9px]" />
              {n.name}
            </button>
          ))}
          {results.length > 12 && <span className="px-1 text-xs text-muted-foreground">+{results.length - 12}</span>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Chemin dans l'organigramme" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => onFocus(null)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
              current ? "text-muted-foreground" : "bg-secondary text-foreground"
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
          {current && (
            <span className="inline-flex items-center gap-1">
              <ChevronRight className="size-3.5 text-muted-foreground/60" aria-hidden />
              <span className="rounded-full bg-secondary px-2.5 py-1 font-medium text-foreground">
                {current.name}
              </span>
            </span>
          )}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {org.me && focus !== org.me && (
            <button
              type="button"
              onClick={() => onFocus(org.me)}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border bg-card px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <UserRound className="size-3.5" aria-hidden />
              Moi
            </button>
          )}
          {current && current.children.length > 0 && (
            <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Niveaux</span>
              <div className="inline-flex h-7 items-center rounded-full border bg-card p-0.5">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={depth <= 1}
                      onClick={() => onDepth(Math.max(1, depth - 1))}
                      aria-label="Afficher un niveau de moins"
                      className="grid size-6 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35"
                    >
                      <Minus className="size-3" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Un niveau de moins</TooltipContent>
                </Tooltip>
                <span className="min-w-6 text-center text-xs font-medium text-foreground tabular-nums" aria-live="polite">
                  {depth}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={depth >= ORG_DEPTH_MAX}
                      onClick={() => onDepth(Math.min(ORG_DEPTH_MAX, depth + 1))}
                      aria-label="Afficher un niveau de plus"
                      className="grid size-6 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35"
                    >
                      <Plus className="size-3" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Un niveau de plus</TooltipContent>
                </Tooltip>
              </div>
            </div>
          )}
        </div>
      </div>

      <motion.div
        key={current?.key ?? "top"}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className="max-h-[42rem] overflow-auto rounded-2xl border bg-card/30 p-5"
      >
        {current ? (
          <div className="flex flex-col items-center">
            {parentNode && (
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => onFocus(parentNode.key)}
                  className="inline-flex items-center gap-2 rounded-full border bg-card/80 py-1 pr-3 pl-1.5 text-xs text-muted-foreground outline-none transition-colors hover:border-foreground/20 hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <Avatar node={parentNode} myPhoto={myPhoto} className="size-5 text-[9px]" />
                  <span className="max-w-48 truncate font-medium text-foreground">{parentNode.name}</span>
                  <ArrowUp className="size-3 text-muted-foreground" aria-hidden />
                </button>
                <span className="h-4 w-px bg-border" aria-hidden />
              </div>
            )}

            <div
              className={cn(
                "flex w-full max-w-md flex-col items-center gap-2.5 rounded-2xl border bg-card px-5 py-4 text-center shadow-sm",
                current.kind === "me" && "border-primary/45 bg-primary/[0.06]",
                current.kind === "ghost" && "border-dashed",
                hits?.has(current.key) && "ring-2 ring-primary"
              )}
            >
              <Avatar
                node={current}
                myPhoto={myPhoto}
                className={cn(
                  "size-14 text-base",
                  current.kind === "me" && "ring-2 ring-primary/40 ring-offset-2 ring-offset-card"
                )}
              />
              <div className="flex flex-col gap-0.5">
                <span className="text-base font-semibold leading-tight">{current.name}</span>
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
              {current.person?.note && (
                <p className="max-w-[36ch] text-pretty text-xs leading-relaxed text-muted-foreground">
                  {current.person.note}
                </p>
              )}
            </div>

            {current.children.length > 0 ? (
              <div className="flex w-full flex-col items-center">
                <span className="h-6 w-px bg-border" aria-hidden />
                {current.children.length === 1 ? (
                  <div className="w-full max-w-md">
                    {renderSubtree(current.children[0], 1)}
                  </div>
                ) : (
                  <div className="flex w-full overflow-x-auto pb-1">
                    <ul role="group" className="mx-auto inline-flex">
                      {current.children.map((childKey, idx) => {
                        const first = idx === 0;
                        const last = idx === current.children.length - 1;
                        return (
                          <li
                            key={childKey}
                            className="relative flex w-64 shrink-0 flex-col px-2 pt-5"
                          >
                            {!first && (
                              <span
                                aria-hidden
                                className="pointer-events-none absolute top-0 left-0 h-px w-1/2 bg-border"
                              />
                            )}
                            {!last && (
                              <span
                                aria-hidden
                                className="pointer-events-none absolute top-0 right-0 h-px w-1/2 bg-border"
                              />
                            )}
                            <span
                              aria-hidden
                              className="pointer-events-none absolute top-0 left-1/2 h-5 w-px -translate-x-1/2 bg-border"
                            />
                            {renderSubtree(childKey, 1)}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-4 text-xs text-muted-foreground">Personne n'est rattaché à cette fiche dans l'entourage.</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {org.roots.length > 0 && (
              <section className="flex flex-col gap-2.5">
                <h3 className="ml-1 text-xs font-medium text-muted-foreground">Sommets</h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-2.5">
                  {org.roots.map((k) => card(k))}
                </div>
              </section>
            )}
            {looseGroups.length > 0 && (
              <section className="flex flex-col gap-2.5">
                <h3 className="ml-1 text-xs font-medium text-muted-foreground">Sans rattachement connu</h3>
                <div className="flex flex-col gap-3">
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
                              <Avatar node={n} myPhoto={myPhoto} className="size-5 text-[9px]" />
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
