import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { REPO_RE, searchRepos } from "@/lib/repoSearch";

/**
 * Champ de recherche d'un dépôt GitHub avec autocomplétion : on tape quelques lettres
 * (« all », « dedalus flux »), la liste se filtre, ↑/↓ puis Entrée choisit. La liste
 * s'affiche sous le champ, dans le flux (pas de calque coupé par un panneau qui défile).
 * `allowCustom` accepte aussi un « organisation/dépôt » tapé qui n'est pas dans la liste.
 */
export function RepoCombobox({
  repos,
  value,
  onChange,
  allowCustom = false,
  clearable = false,
  disabled,
  placeholder = "Rechercher un dépôt…",
  className,
  testId,
}: {
  repos: readonly string[];
  value: string;
  onChange: (repo: string) => void;
  allowCustom?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  testId?: string;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const matches = useMemo(() => searchRepos(repos, query), [repos, query]);
  const typed = query.trim();
  const custom = allowCustom && REPO_RE.test(typed) && !repos.some((r) => r.toLowerCase() === typed.toLowerCase()) ? typed : null;
  const options = custom ? [...matches, custom] : matches;

  useEffect(() => setActive(0), [query, open]);

  const pick = (repo: string) => {
    onChange(repo);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  };

  return (
    <div className={cn("flex w-full flex-col gap-1", className)} data-testid={testId}>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          value={open ? query : value}
          placeholder={value || placeholder}
          onFocus={() => {
            setQuery("");
            setOpen(true);
          }}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((i) => Math.min(i + 1, Math.max(options.length - 1, 0)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              const choice = options[active];
              if (open && choice) pick(choice);
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              setQuery("");
            }
          }}
          className={cn("h-8 rounded-full pl-8 font-mono text-xs md:text-xs", clearable && value && "pr-8")}
        />
        {clearable && value && !open && !disabled && (
          <button
            type="button"
            aria-label="Aucun dépôt par défaut"
            onClick={() => onChange("")}
            className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      {open && (
        <ul
          id={listId}
          role="listbox"
          className="max-h-56 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-sm"
          // Garder le focus dans le champ pendant le clic (sinon le blur ferme la liste avant le choix).
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.length === 0 ? (
            <li className="px-2.5 py-1.5 text-xs text-muted-foreground">
              {repos.length === 0 ? "Aucun dépôt disponible." : allowCustom ? "Aucun dépôt trouvé : tape organisation/dépôt." : "Aucun dépôt trouvé."}
            </li>
          ) : (
            options.map((r, i) => (
              <li
                key={r}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(r)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 font-mono text-xs",
                  i === active && "bg-accent text-accent-foreground",
                )}
              >
                <Check className={cn("size-3.5 shrink-0", r.toLowerCase() === value.toLowerCase() ? "opacity-100" : "opacity-0")} />
                <span className="truncate">{r === custom ? <>Utiliser « {r} »</> : r}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
