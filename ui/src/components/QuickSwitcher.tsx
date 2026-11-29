import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Search, Star } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { InitialsAvatar } from "@/components/kit";
import { COMMAND_PREFIX, filterPalette, type PaletteCommand, type PaletteEntry } from "@/lib/commandPalette";
import { cn } from "@/lib/utils";
import type { WatchEntity } from "@/types";

const keyOf = (e: PaletteEntry<WatchEntity>) => (e.kind === "command" ? `cmd:${e.item.id}` : e.item.threadId);

/** Ctrl+K : aller à une conversation en tapant quelques lettres de son nom, ou lancer une commande. */
export function QuickSwitcher({
  open,
  onOpenChange,
  items,
  commands,
  status,
  favorite,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Dans l'ordre de la liste : favoris, à relire, non lues, suivies, autres. */
  items: WatchEntity[];
  /** Actions de l'application ; celles de la conversation ouverte en tête. */
  commands: PaletteCommand[];
  status: (c: WatchEntity) => "review" | "unread" | null;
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
    () => filterPalette(query, items, commands, { name: (c) => c.displayName, favorite }),
    [items, commands, query, favorite]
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
        className="top-[20%] flex max-h-[min(30rem,calc(100dvh-8rem))] translate-y-0 flex-col gap-0 p-0 sm:max-w-md"
      >
        <DialogTitle className="sr-only">Aller à une conversation ou lancer une commande</DialogTitle>
        <DialogDescription className="sr-only">
          Tape un nom, ou « &gt; » pour les seules commandes ; flèches pour choisir, Entrée pour ouvrir.
        </DialogDescription>
        <div className="relative border-b p-3">
          {onlyCommands ? (
            <ChevronRight className="pointer-events-none absolute top-1/2 left-6 size-4 -translate-y-1/2 text-muted-foreground" />
          ) : (
            <Search className="pointer-events-none absolute top-1/2 left-6 size-4 -translate-y-1/2 text-muted-foreground" />
          )}
          <Input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            placeholder="Aller à une conversation, ou > pour une commande"
            aria-label="Aller à une conversation ou lancer une commande"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="quick-switcher-results"
            aria-activedescendant={results[active] ? `quick-switcher-${active}` : undefined}
            className="h-10 rounded-full pl-9"
          />
        </div>
        <ul id="quick-switcher-results" ref={list} role="listbox" aria-label="Conversations et commandes" className="min-h-0 flex-1 overflow-y-auto p-2">
          {results.map((entry, i) => {
            // Un trait sépare les conversations des commandes qui les suivent.
            const startsCommands = entry.kind === "command" && i > 0 && results[i - 1].kind === "conversation";
            return (
              <Fragment key={keyOf(entry)}>
                {startsCommands && <li role="separator" className="mx-2 my-1.5 h-px bg-border" />}
                <li
                  id={`quick-switcher-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  onMouseMove={() => setActive(i)}
                  onClick={() => pick(entry)}
                  className={cn("flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-sm", i === active && "bg-secondary")}
                >
                  {entry.kind === "conversation" ? <ConversationRow c={entry.item} s={status(entry.item)} fav={favorite(entry.item)} /> : <CommandRow c={entry.item} />}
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

function ConversationRow({ c, s, fav }: { c: WatchEntity; s: "review" | "unread" | null; fav: boolean }) {
  return (
    <>
      <InitialsAvatar name={c.displayName} presence={c.presence} className="size-7" />
      <span className={cn("min-w-0 flex-1 truncate", s && "font-semibold")}>{c.displayName}</span>
      {fav && <Star className="size-3.5 shrink-0 fill-warning text-warning" aria-label="Favori" />}
      {s === "review" ? (
        <span className="text-xs text-warning">À relire</span>
      ) : s === "unread" ? (
        <span className="text-xs text-link">Non lu</span>
      ) : null}
    </>
  );
}

function CommandRow({ c }: { c: PaletteCommand }) {
  return (
    <>
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
        <ChevronRight className="size-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">
        {c.label}
        <span className="ml-2 text-xs text-muted-foreground">{c.group}</span>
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
