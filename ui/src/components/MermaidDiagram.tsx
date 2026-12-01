import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { Code2, GitBranch } from "lucide-react";
import { cn } from "@/lib/utils";

type MermaidApi = typeof import("mermaid").default;

// Chargé à la demande : mermaid pèse lourd et seuls certains comptes-rendus en contiennent.
let loader: Promise<MermaidApi> | null = null;
const loadMermaid = () => (loader ??= import("mermaid").then((m) => m.default));

// Les rendus sont mis en file : mermaid.initialize est global, deux rendus simultanés
// avec des thèmes différents se marcheraient dessus.
let queue: Promise<unknown> = Promise.resolve();

async function renderSvg(id: string, code: string, dark: boolean): Promise<string> {
  const mermaid = await loadMermaid();
  const job = queue.then(async () => {
    // securityLevel "strict" : pas de clic/script, libellés passés par DOMPurify.
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default", fontFamily: "inherit" });
    try {
      const { svg } = await mermaid.render(id, code);
      return svg;
    } finally {
      // En cas d'erreur mermaid laisse un nœud temporaire dans <body>.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

function subscribeTheme(cb: () => void) {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => obs.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

/**
 * Bloc ```mermaid d'un compte-rendu rendu en diagramme (comme GitHub le fera une fois publié).
 * Si le code est invalide, on retombe sur le texte brut avec l'erreur ; le bouton permet
 * toujours de basculer vers le code source.
 */
export function MermaidDiagram({ code }: { code: string }) {
  const dark = useSyncExternalStore(subscribeTheme, isDark, () => false);
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);

  useEffect(() => {
    let alive = true;
    renderSvg(id, code, dark).then(
      (s) => alive && (setSvg(s), setError(null)),
      (e: unknown) => alive && (setSvg(null), setError(e instanceof Error ? e.message.split("\n")[0] : String(e)))
    );
    return () => {
      alive = false;
    };
  }, [id, code, dark]);

  const source = <pre className="overflow-x-auto px-3 py-2 font-mono text-xs">{code}</pre>;
  return (
    <div className="group relative my-2 rounded-lg bg-muted" data-testid="mermaid">
      {error ? (
        <>
          <p className="px-3 pt-2 text-xs text-muted-foreground">Diagramme Mermaid non affichable : {error}</p>
          {source}
        </>
      ) : showCode ? (
        source
      ) : svg ? (
        <div
          className="flex justify-center overflow-x-auto px-3 py-3 [&_svg]:h-auto [&_svg]:max-w-full"
          role="img"
          aria-label="Diagramme"
          // SVG produit par mermaid en securityLevel strict (assaini par DOMPurify).
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">Diagramme en cours de rendu…</p>
      )}
      {!error && svg && (
        <button
          type="button"
          onClick={() => setShowCode((v) => !v)}
          title={showCode ? "Voir le diagramme" : "Voir le code Mermaid"}
          aria-label={showCode ? "Voir le diagramme" : "Voir le code Mermaid"}
          className={cn(
            "absolute top-1.5 right-1.5 rounded-md p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          )}
        >
          {showCode ? <GitBranch className="size-3.5" /> : <Code2 className="size-3.5" />}
        </button>
      )}
    </div>
  );
}
