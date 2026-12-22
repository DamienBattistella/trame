import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { TOUR_DONE_KEY, TOUR_EVENT, TOUR_STEPS, nextStep, placeCard, type Rect, type TourStep, type TourTab } from "@/lib/tour";
import { overlayOpen } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/** Marge autour de l'élément éclairé. */
const PAD = 6;
/** Largeur de la carte (w-80). */
const CARD_W = 320;

const find = (s: TourStep) => (s.target ? document.querySelector<HTMLElement>(s.target) : null);
const shown = (el: HTMLElement | null) => Boolean(el && el.getClientRects().length > 0);

function rectOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  return { top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
}

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

function markDone() {
  try {
    localStorage.setItem(TOUR_DONE_KEY, "1");
  } catch {
    /* stockage indisponible : la visite ne se relancera de toute façon pas seule */
  }
}

/**
 * Visite guidée : un voile sur l'application, l'élément présenté éclairé, et une carte
 * à côté (titre, explication, raccourci, Précédent / Suivant). Lancée une fois à la fin
 * du premier lancement, puis à la demande (palette, Réglages › Avancé). Clavier :
 * → ou Entrée pour avancer, ← pour reculer, Échap pour quitter. Le voile porte
 * role="dialog" et data-state="open" : les raccourcis globaux se taisent pendant la visite.
 */
export function Tour({ ready, onTab }: { ready: boolean; onTab: (t: TourTab) => void }) {
  const [index, setIndex] = useState<number | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [card, setCard] = useState({ w: CARD_W, h: 200 });
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const cardRef = useRef<HTMLDivElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const onTabRef = useRef(onTab);
  onTabRef.current = onTab;
  const pending = useRef(false);

  const open = index !== null;
  const step = open ? TOUR_STEPS[index] : null;

  const close = useCallback(() => {
    markDone();
    setIndex(null);
    setRect(null);
    restoreFocus.current?.focus?.();
  }, []);

  const indexRef = useRef(index);
  indexRef.current = index;
  const go = useCallback(
    (dir: 1 | -1) => {
      const i = indexRef.current;
      if (i === null) return;
      const n = nextStep(TOUR_STEPS, i, dir, (s) => shown(find(s)));
      if (n === null && dir === 1) close();
      else if (n !== null) setIndex(n);
    },
    [close]
  );

  // Demandes de lancement : gardées jusqu'à ce que l'application soit prête et
  // qu'aucune fenêtre (nouveautés, signalement…) ne soit ouverte.
  useEffect(() => {
    const ask = () => {
      pending.current = true;
    };
    window.addEventListener(TOUR_EVENT, ask);
    return () => window.removeEventListener(TOUR_EVENT, ask);
  }, []);
  useEffect(() => {
    if (open || !ready) return;
    const t = setInterval(() => {
      if (!pending.current || overlayOpen()) return;
      pending.current = false;
      restoreFocus.current = document.activeElement as HTMLElement | null;
      setIndex(0);
    }, 200);
    return () => clearInterval(t);
  }, [open, ready]);

  // L'onglet de l'étape d'abord ; puis la cible suivie à chaque image (elle peut
  // apparaître après le changement d'onglet, bouger au redimensionnement ou au défilement).
  useEffect(() => {
    if (!step) return;
    if (step.tab) onTabRef.current(step.tab);
    let frame = 0;
    let scrolled = false;
    const tick = () => {
      const el = find(step);
      if (el && shown(el)) {
        if (!scrolled) {
          scrolled = true;
          el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        const r = rectOf(el);
        setRect((old) => (sameRect(old, r) ? old : r));
      } else setRect(null);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [step]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => setView({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  // Taille réelle de la carte (le texte varie d'une étape à l'autre).
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const measure = () => setCard((c) => (c.w === el.offsetWidth && c.h === el.offsetHeight ? c : { w: el.offsetWidth, h: el.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  useEffect(() => {
    if (open) nextButton.current?.focus({ preventScroll: true });
  }, [index, open]);

  // Clavier pris en premier (phase de capture) : rien n'atteint l'application dessous.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const inCard = cardRef.current?.contains(e.target as Node);
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight" || (e.key === "Enter" && !(inCard && (e.target as HTMLElement).tagName === "BUTTON"))) go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Tab") {
        // Le focus reste dans la carte.
        const items = [...(cardRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
        if (!items.length) return;
        const at = items.indexOf(document.activeElement as HTMLElement);
        const n = (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
        items[n].focus();
      } else if (inCard && (e.key === "Enter" || e.key === " ")) return;
      else if (!e.ctrlKey && !e.metaKey && !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, go, close]);

  if (!step || index === null) return null;
  const place = placeCard(step.target ? rect : null, card.w, card.h, view.w, view.h, step.side);
  const total = TOUR_STEPS.length;
  const last = nextStep(TOUR_STEPS, index, 1, (s) => shown(find(s))) === null;
  const first = index === 0;
  const titleId = `tour-title-${step.id}`;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-body`}
      data-state="open"
      data-testid="tour"
      data-trame-overlay
      className="fixed inset-0 z-[60]"
    >
      {/* Voile : le trou autour de la cible est une ombre géante, sans masque SVG. Sans cible, voile plein. */}
      {step.target && rect ? (
        <motion.div
          aria-hidden
          className="pointer-events-none absolute rounded-xl ring-2 ring-link/70"
          style={{ boxShadow: "0 0 0 200vmax rgb(0 0 0 / 0.55)" }}
          initial={false}
          animate={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
          transition={{ type: "spring", stiffness: 420, damping: 38 }}
        />
      ) : (
        <motion.div aria-hidden className="absolute inset-0 bg-black/55" initial={{ opacity: 0 }} animate={{ opacity: 1 }} />
      )}
      {/* Un clic hors de la carte ne fait rien : la visite se quitte par la croix ou Échap. */}
      <div className="absolute inset-0" onMouseDown={(e) => e.preventDefault()} />

      <motion.div
        ref={cardRef}
        className="absolute flex w-80 flex-col gap-3 rounded-2xl border bg-popover p-4 text-popover-foreground shadow-xl"
        initial={false}
        animate={{ top: place.top, left: place.left }}
        transition={{ type: "spring", stiffness: 420, damping: 38 }}
      >
        <div className="flex items-start gap-2">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step.id}
              className="flex min-w-0 flex-1 flex-col gap-1.5"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.15 }}
            >
              <h2 id={titleId} className="text-base font-semibold leading-snug">
                {step.title}
              </h2>
              <p id={`${titleId}-body`} className="text-sm leading-relaxed text-muted-foreground">
                {step.body}
              </p>
              {step.keys && (
                <span className="mt-0.5 flex items-center gap-1" aria-label={`Raccourci ${step.keys.join(" + ")}`}>
                  {step.keys.map((k, i) => (
                    <Fragment key={k}>
                      {i > 0 && <span className="text-xs text-muted-foreground">+</span>}
                      <Kbd>{k}</Kbd>
                    </Fragment>
                  ))}
                </span>
              )}
            </motion.div>
          </AnimatePresence>
          <button
            type="button"
            onClick={close}
            aria-label="Quitter la visite"
            className="-mt-1 -mr-1 grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1" aria-label={`Étape ${index + 1} sur ${total}`} role="img">
            {TOUR_STEPS.map((s, i) => (
              <span key={s.id} className={cn("h-1.5 rounded-full transition-all", i === index ? "w-4 bg-link" : "w-1.5 bg-muted-foreground/30")} />
            ))}
          </span>
          <span aria-hidden className="text-xs tabular-nums text-muted-foreground">
            {index + 1}/{total}
          </span>
        </div>
        <div className="flex items-center justify-end gap-2">
          {!first && (
            <Button variant="ghost" size="sm" className="rounded-full" onClick={() => go(-1)}>
              <ArrowLeft className="size-3.5" /> Précédent
            </Button>
          )}
          <Button ref={nextButton} size="sm" className="rounded-full" onClick={() => go(1)}>
            {last ? "Terminer" : first ? "C'est parti" : "Suivant"}
            {!last && <ArrowRight className="size-3.5" />}
          </Button>
        </div>
      </motion.div>
    </div>,
    document.body
  );
}

/** Vrai si la visite a déjà été vue (ou quittée) sur ce poste. */
export function tourDone(): boolean {
  try {
    return localStorage.getItem(TOUR_DONE_KEY) === "1";
  } catch {
    return true;
  }
}
