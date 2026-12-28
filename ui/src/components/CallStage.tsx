import { useEffect, useRef } from "react";
import { Columns2, Maximize2, PictureInPicture2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/IconAction";
import { HangUpButton, useCallState } from "@/components/CallControls";
import { ResizableListPane } from "@/components/ResizableListPane";
import { AGENT_PANEL_ID } from "@/components/AgentPanel";
import type { Trame } from "@/api";
import type { CallView } from "@/types";
import { callViewFloat, callViewPlace, teamsWebVisible } from "@/desktop";
import { type CallWindow, placeCall, stagedCall } from "@/lib/calls";
import { callState, dispatchCall, setPreferredCallView } from "@/lib/callStore";
import { MAX_CALL_WIDTH, MIN_CALL_WIDTH } from "@/lib/listWidths";
import { cn } from "@/lib/utils";

/** Ce qui reste à la section voisine : une liste au plus étroit et l'élément ouvert. */
const SECTION_WIDTH = 540;

/** Ce que Trame affiche par-dessus une section, et que la page d'appel, vue native, couvrirait. */
const OBSTACLES = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[data-slot$="-overlay"][data-state="open"]',
  "[data-trame-overlay]",
  "[data-sonner-toast]",
  `#${AGENT_PANEL_ID}`,
].join(", ");

/** Garde la page Teams à la place de `slot`, à chaque changement de mise en page. */
function usePlacement(slot: React.RefObject<HTMLDivElement | null>, page: CallWindow | null) {
  useEffect(() => {
    const el = slot.current;
    if (!page || !el) return;
    let last: string | null = null;
    let stopped = false;
    const sync = () => {
      if (stopped) return;
      const box = placeCall(el.getBoundingClientRect(), Array.from(document.querySelectorAll(OBSTACLES), (o) => o.getBoundingClientRect()));
      const key = JSON.stringify(box && [box.x, box.y, box.width, box.height]) + globalThis.devicePixelRatio;
      if (key === last) return;
      last = key;
      void callViewPlace(page, box).then((error) => {
        // Page fermée entre-temps : l'appel est fini, sa fin arrive par ailleurs.
        if (!error || stopped || stagedCall(callState(), "full") !== page || error.includes("n'est plus ouvert")) return;
        stopped = true;
        dispatchCall({ type: "view", view: "window" });
        toast.error("Affichage dans Trame impossible", { description: `L'appel continue dans sa fenêtre. ${error}` });
      });
    };
    sync();
    // Un toast qui glisse ou un menu qui s'ouvre ne redimensionnent rien : relecture régulière,
    // sans rien envoyer tant que la place n'a pas changé.
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    const t = setInterval(sync, 120);
    return () => {
      stopped = true;
      observer.disconnect();
      clearInterval(t);
    };
  }, [slot, page]);
}

/**
 * L'appel ou la visio du moment, dans la fenêtre de Trame : à la place de la section, ou dans une
 * colonne à côté pour écrire en parlant. Changer de disposition ne coupe pas l'appel (la page
 * Teams n'est ni rechargée ni recréée) ; le dernier choix est retenu pour les appels suivants.
 */
export function CallStage({ trame }: { trame: Trame }) {
  const call = useCallState();
  setPreferredCallView(trame.callView);
  const page = stagedCall(call, trame.callView);
  const view = call.view ?? trame.callView;
  const slot = useRef<HTMLDivElement>(null);
  usePlacement(slot, page);

  // Une page qui quitte Trame alors que son appel continue (fenêtre à part choisie, ou un autre
  // appel pris) retrouve sa fenêtre : jamais fermée, jamais laissée par-dessus l'interface.
  const shown = useRef<CallWindow | null>(null);
  useEffect(() => {
    const before = shown.current;
    shown.current = page;
    if (before && before !== page && (before === "teams-call" || callState().shownForCall)) void callViewFloat(before);
  }, [page]);

  // Appel pris dans Teams intégré sans passer par « Répondre » : il vient dans Trame, sauf si
  // l'utilisateur a déjà la fenêtre Teams sous les yeux.
  useEffect(() => {
    if (call.active !== "teams-web" || call.shownForCall) return;
    void teamsWebVisible().then((visible) => {
      const now = callState();
      if (now.active !== "teams-web" || now.shownForCall) return;
      if (visible) dispatchCall({ type: "view", view: "window" });
      else if ((now.view ?? trame.callView) !== "window") dispatchCall({ type: "shown-for-call" });
    });
  }, [call.active, call.shownForCall]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!page) return null;
  const choose = (next: CallView) => {
    trame.setCallView(next);
    dispatchCall({ type: "view", view: next });
  };
  const label = call.label || call.incoming?.caller || "";
  return (
    <ResizableListPane
      as="section"
      aria-label={label ? `Appel : ${label}` : "Appel en cours"}
      className={cn("flex min-w-0 flex-col bg-background", view === "full" ? "absolute inset-0 z-10" : "h-full w-[clamp(20rem,38vw,38rem)] shrink-0 border-l")}
      label="Largeur de l'appel"
      edge="left"
      enabled={view !== "full"}
      minWidth={MIN_CALL_WIDTH}
      maxWidth={MAX_CALL_WIDTH}
      reservedWidth={SECTION_WIDTH}
      width={trame.paneWidths.callPaneWidth}
      onResize={(width) => void trame.setPaneWidth("callPaneWidth", width)}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <span className="relative flex size-2 shrink-0" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-success" />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{label || "Appel en cours"}</h2>
        {view === "full" ? (
          <IconAction label="Mettre l'appel à côté" hint="Mettre à côté, pour écrire pendant l'appel" onClick={() => choose("side")}>
            <Columns2 />
          </IconAction>
        ) : (
          <IconAction label="Agrandir l'appel" onClick={() => choose("full")}>
            <Maximize2 />
          </IconAction>
        )}
        <IconAction label="Ouvrir dans une fenêtre" onClick={() => choose("window")}>
          <PictureInPicture2 />
        </IconAction>
        {call.active && <HangUpButton where={call.active} />}
      </header>
      {/* La marge laisse les bords de la fenêtre de Trame à la souris : ils la redimensionnent, et le bord
          gauche porte la poignée de largeur, que la page de Teams, vue native, couvrirait. */}
      <div className="min-h-0 flex-1 p-2">
        <div ref={slot} className="grid size-full place-items-center rounded-lg bg-muted px-4 text-center text-sm text-muted-foreground">
          L'appel continue. Il réapparaît ici dès que la place est libre.
        </div>
      </div>
    </ResizableListPane>
  );
}
