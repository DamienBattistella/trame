import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Search, Star } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { InitialsAvatar } from "@/components/kit";
import { COMMAND_PREFIX, filterPalette, type PaletteCommand, type PaletteEntry, type PaletteSearch } from "@/lib/commandPalette";
import { ATTENTION_LABEL } from "@/lib/pending";
import { cn } from "@/lib/utils";
import type { WatchEntity } from "@/types";

/** Conversations montrées avant toute frappe : la suite de la liste reste aux commandes. */
const IDLE = 6;

const keyOf = (e: PaletteEntry<WatchEntity>) => (e.kind === "command" ? `cmd:${e.item.id}` : e.item.threadId);

/** Ctrl+K : aller à une conversation en tapant quelques lettres de son nom, ou lancer une commande. */
export function QuickSwitcher({
  open,
  onOpenChange,
  items,
  commands,
  searches,
  attention,
  favorite,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Dans l'ordre de la liste : favoris, discussions, archivées. */
  items: WatchEntity[];
  /** Actions de l'application ; celles de la conversation ouverte en tête. */
  commands: PaletteCommand[];
  /** Chercher le texte tapé dans une section (messages, mails). */
  searches: PaletteSearch[];
  /** Conversation « À traiter » (lib/pending.ts). */
  attention: (c: WatchEntity) => boolean;
  /** Les favoris passent en premier, même parmi les résultats d'une recherche. */
  favorite: (c: WatchEntity) => boolean;
  onPick: (threadId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const results = useMemo(
    () => filterPalette(query, items, commands, { name: (c) => c.displayName, favorite, idle: IDLE, searches }),
    [items, commands, query, favorite, searches]
  );
  const onlyCommands = query.trimStart().startsWith(COMMAND_PREFIX);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Après un choix, le focus va à la conversation ouverte (ou là où la commande l'envoie),
  // pas là où il était avant la palette.
  const picked = useRef(false);
  const pick = (entry: PaletteEntry<WatchEntity> | undefined) => {
    if (!entry) return;
    picked.current = true;
    onOpenChange(false);
    if (entry.kind === "conversation") onPick(entry.item.threadId);
    // Après la fermeture : une commande qui ouvre une autre fenêtre ne doit pas la voir refermée.
    else requestAnimationFrame(entry.item.run);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const n = results.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (n) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pick(results[Math.min(active, n - 1)]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          if (picked.current) e.preventDefault();
          picked.current = false;
        }}
        className="top-14 flex max-h-[min(34rem,calc(100dvh-6rem))] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Rechercher ou lancer une commande</DialogTitle>
        <DialogDescription className="sr-only">
          Tape un nom, ou « &gt; » pour les seules commandes ; flèches pour choisir, Entrée pour ouvrir.
        </DialogDescription>
        <div className="flex items-center gap-3 border-b px-4">
          {onlyCommands ? (
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          )}
          {/* Seul champ de la fenêtre, toujours actif : le curseur suffit, sans cadre de focus. */}
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            placeholder="Une conversation, une commande, un mot à chercher…"
            aria-label="Rechercher ou lancer une commande"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="quick-switcher-results"
            aria-activedescendant={results[active] ? `quick-switcher-${active}` : undefined}
            className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          />
          <Kbd>Échap</Kbd>
        </div>
        <ul id="quick-switcher-results" ref={list} role="listbox" aria-label="Conversations et commandes" className="min-h-0 flex-1 scroll-py-2 overflow-y-auto p-2">
          {results.map((entry, i) => {
            // Avant toute frappe, un titre dit où commencent les conversations et les commandes ;
            // ensuite l'ordre est celui de la pertinence, les deux mêlées.
            const heading = query.trim() ? null : i === 0 || results[i - 1].kind !== entry.kind ? (entry.kind === "conversation" ? "Conversations" : "Commandes") : null;
            return (
              <Fragment key={keyOf(entry)}>
                {heading && <li role="presentation" className={cn("px-2 pb-1 text-xs font-semibold text-muted-foreground", i > 0 && "mt-2 border-t pt-3")}>{heading}</li>}
                <li
                  id={`quick-switcher-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  onMouseMove={() => setActive(i)}
                  onClick={() => pick(entry)}
                  className={cn("flex h-10 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm", i === active && "bg-secondary")}
                >
                  {entry.kind === "conversation" ? <ConversationRow c={entry.item} todo={attention(entry.item)} fav={favorite(entry.item)} /> : <CommandRow c={entry.item} />}
                </li>
              </Fragment>
            );
          })}
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {onlyCommands ? "Aucune commande à ce nom." : "Aucune conversation ni commande à ce nom."}
            </li>
          )}
        </ul>
        <div className="flex items-center gap-3 border-t px-4 py-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> choisir</span>
          <span className="flex items-center gap-1"><Kbd>Entrée</Kbd> ouvrir</span>
          <span className="flex items-center gap-1"><Kbd>&gt;</Kbd> commandes</span>
          <span className="ml-auto flex items-center gap-1"><Kbd>Ctrl</Kbd>+<Kbd>/</Kbd> raccourcis</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ConversationRow({ c, todo, fav }: { c: WatchEntity; todo: boolean; fav: boolean }) {
  return (
    <>
      <InitialsAvatar name={c.displayName} presence={c.presence} className="size-7" />
      <span className={cn("min-w-0 flex-1 truncate", todo && "font-semibold")}>{c.displayName}</span>
      {fav && <Star className="size-3.5 shrink-0 fill-favorite text-favorite" aria-label="Favori" />}
      {todo && <span className="text-xs text-link">{ATTENTION_LABEL}</span>}
    </>
  );
}

function CommandRow({ c }: { c: PaletteCommand }) {
  const Icon = c.icon ?? ChevronRight;
  return (
    <>
      <span aria-hidden className="grid size-7 shrink-0 place-items-center text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">
        {c.label}
        {c.group && <span className="ml-2 text-xs text-muted-foreground">{c.group}</span>}
      </span>
      {c.keys && (
        <span className="flex shrink-0 items-center gap-0.5" aria-label={`Raccourci ${c.keys.join("+")}`}>
          {c.keys.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
      )}
    </>
  );
}
