import { useEffect, useImperativeHandle, useRef, type ComponentProps, type Ref } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { isSearchKey, overlayOpen } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/**
 * La recherche d'une liste, la même partout (docs/design-system.md §4) : toujours visible, Échap ou la
 * croix l'efface. Échap sur un champ déjà vide suit son cours (retour à l'écran précédent…).
 * `hotkey` : Ctrl+F y mène, pour la recherche principale d'une section.
 */
export function ListSearch({ value, onChange, label, placeholder = label, className, ref, hotkey, onKeyDown, ...props }:
  Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "ref"> & {
    value: string;
    onChange: (value: string) => void;
    /** Ce qui est cherché, en entier : le nom du champ pour les lecteurs d'écran. */
    label: string;
    ref?: Ref<HTMLInputElement>;
    hotkey?: boolean;
  }) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSearchKey(e) || overlayOpen()) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey]);
  return (
    <div className={cn("relative min-w-0", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        {...props}
        ref={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented || e.key !== "Escape" || !value) return;
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }}
        placeholder={placeholder}
        aria-label={label}
        className="h-9 rounded-full bg-background pr-8 pl-9"
      />
      {value && (
        <button
          type="button"
          aria-label="Effacer la recherche"
          onClick={() => onChange("")}
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
