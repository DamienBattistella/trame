import { useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openExternal } from "@/desktop";
import { searchGifs, type CatalogGif } from "@/lib/gifs";
import giphyDark from "./giphy-attribution-dark.png";
import giphyLight from "./giphy-attribution-light.png";

const giphyKey = import.meta.env.VITE_TRAME_GIPHY_API_KEY?.trim();

function GifResults({ apiKey, query, selecting, onPick }: {
  apiKey: string;
  query: string;
  selecting: string | null;
  onPick: (gif: CatalogGif) => void;
}) {
  const [items, setItems] = useState<CatalogGif[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [page, setPage] = useState({ offset: 0 });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await searchGifs(query, page.offset, controller.signal, apiKey);
        if (controller.signal.aborted) return;
        setItems((previous) => {
          const known = new Set(previous.map((gif) => gif.id));
          return [...previous, ...result.items.filter((gif) => !known.has(gif.id))];
        });
        setNext(result.next);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("error");
      }
    }, query && !page.offset ? 300 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [apiKey, query, page]);

  const load = (offset: number) => {
    setStatus("loading");
    setPage({ offset });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
      {items.length > 0 && (
        <ul aria-label={query ? "Résultats GIF" : "GIF tendance"} className="grid grid-cols-3 gap-1.5 p-0.5">
          {items.map((gif) => (
            <li key={gif.id} className="min-w-0">
              <button
                type="button"
                aria-label={`Joindre ${gif.title}`}
                title={gif.title}
                disabled={selecting !== null}
                onClick={() => onPick(gif)}
                className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-md bg-muted text-xs text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary"
              >
                <img src={gif.preview} alt={gif.title} loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" />
                {selecting === gif.id && (
                  <span className="absolute inset-0 grid place-items-center bg-background/70">
                    <Loader2 className="size-5 animate-spin" aria-hidden />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {status === "loading" && (
        <div role="status" className="flex justify-center gap-2 py-3 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {query ? "Recherche de GIF…" : "Chargement des tendances…"}
        </div>
      )}
      {status === "error" && (
        <div className="flex flex-wrap items-center justify-center gap-2 py-2 text-sm">
          <span role="status">Le catalogue GIPHY est indisponible.</span>
          <Button variant="outline" size="sm" onClick={() => load(page.offset)}>Réessayer</Button>
        </div>
      )}
      {status === "ready" && (
        <div className="flex flex-col items-center gap-2 py-2">
          {!items.length && <p role="status" className="text-sm text-muted-foreground">Aucun GIF trouvé.</p>}
          {next !== null && <Button variant="outline" size="sm" onClick={() => load(next)}>Plus de GIF</Button>}
        </div>
      )}
    </div>
  );
}

function GifCatalog({ apiKey, onPick, onAdded }: {
  apiKey: string;
  onPick: (gif: CatalogGif, signal: AbortSignal) => Promise<boolean>;
  onAdded: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);

  const select = async (gif: CatalogGif) => {
    if (download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setSelecting(gif.id);
    setError(null);
    try {
      if (await onPick(gif, controller.signal) && !controller.signal.aborted) onAdded();
    } catch (error) {
      if (!controller.signal.aborted) {
        const detail = error instanceof Error && error.name === "Error" ? error.message : "Le GIF n'a pas pu être téléchargé.";
        setError(detail);
      }
    } finally {
      download.current = null;
      if (!controller.signal.aborted) setSelecting(null);
    }
  };

  return (
    <>
      <div className="relative shrink-0">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden />
        <Input
          type="search"
          aria-label="Rechercher des GIF"
          placeholder="Rechercher des GIF"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setError(null); }}
          disabled={selecting !== null}
          className="pl-8"
        />
      </div>
      {!query.trim() && <p className="shrink-0 text-xs font-medium text-muted-foreground">GIF tendance</p>}
      <GifResults key={query.trim()} apiKey={apiKey} query={query.trim()} selecting={selecting} onPick={select} />
      {selecting && <p role="status" className="text-xs text-muted-foreground">Ajout du GIF au brouillon…</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex shrink-0 justify-between gap-2 border-t pt-2 text-xs text-muted-foreground">
        <img src={giphyLight} alt="Powered by GIPHY" className="w-28 self-center dark:hidden" />
        <img src={giphyDark} alt="Powered by GIPHY" className="hidden w-28 self-center dark:block" />
        <button type="button" className="text-link hover:underline" onClick={() => void openExternal("https://giphy.com/terms")}>
          Conditions
        </button>
      </div>
    </>
  );
}

export function GifPicker({ disabled, onPick, onAdded }: {
  disabled: boolean;
  onPick: (gif: CatalogGif, signal: AbortSignal) => Promise<boolean>;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const added = useRef(false);
  return (
    <Popover open={open} onOpenChange={(next) => {
      if (next) added.current = false;
      setOpen(next);
    }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground hover:text-foreground" aria-label="Ajouter un GIF" disabled={disabled}>
              <span aria-hidden className="rounded-sm border px-0.5 text-[9px] leading-3 font-bold">GIF</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>Ajouter un GIF</TooltipContent>}
      </Tooltip>
      <PopoverContent
        side="top"
        align="start"
        aria-label="Catalogue de GIF"
        className={`flex ${giphyKey ? "h-96" : ""} max-h-(--radix-popover-content-available-height) w-[22rem] max-w-[calc(100vw-1rem)] flex-col gap-2 p-2.5`}
        onCloseAutoFocus={(event) => {
          if (!added.current) return;
          event.preventDefault();
          onAdded();
        }}
      >
        {open && (giphyKey ? (
          <GifCatalog apiKey={giphyKey} onPick={onPick} onAdded={() => { added.current = true; setOpen(false); }} />
        ) : (
          <p className="text-sm text-muted-foreground">La clé GIPHY manque dans cette version de Trame.</p>
        ))}
      </PopoverContent>
    </Popover>
  );
}
