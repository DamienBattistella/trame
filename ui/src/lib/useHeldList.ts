import { useEffect, useRef, useState } from "react";
import { HOLD_MS, LEAVE_MS, holdEnd, holdOrder } from "@/lib/heldList";

/** Le gel d'une liste sous la souris (voir lib/heldList.ts) : à poser sur son conteneur.
 *  Le clic dégèle juste après avoir été traité : la ligne cliquée est celle qui était visée,
 *  puis la liste se remet à jour. */
export function useListHold() {
  const [frozen, setFrozen] = useState(false);
  const timer = useRef<number | null>(null);
  const since = useRef(0);
  const thaw = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    since.current = 0;
    setFrozen(false);
  };
  const hold = (ms: number) => {
    const now = Date.now();
    const end = holdEnd(now, since.current, ms);
    if (!end) return thaw();
    if (!since.current) since.current = now;
    setFrozen(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(thaw, end - now);
  };
  useEffect(() => () => void (timer.current !== null && window.clearTimeout(timer.current)), []);
  return {
    frozen,
    thaw,
    handlers: {
      onPointerMove: (e: React.PointerEvent) => e.pointerType === "mouse" && hold(HOLD_MS),
      onWheel: () => hold(HOLD_MS),
      onPointerLeave: (e: React.PointerEvent) => e.pointerType === "mouse" && hold(LEAVE_MS),
      // Après le clic (et ses gestionnaires) : la liste reprend son ordre réel.
      onPointerUp: () => void window.setTimeout(thaw, 0),
    },
  };
}

/** `list` telle qu'affichée : figée pendant le gel. Une recherche ou un filtre qui change
 *  (`reset`) s'applique tout de suite. */
export function useHeldList<T>(list: T[], key: (t: T) => string, frozen: boolean, reset: unknown): T[] {
  const shown = useRef<T[]>(list);
  const lastReset = useRef(reset);
  const out = frozen && lastReset.current === reset ? holdOrder(shown.current, list, key) : list;
  lastReset.current = reset;
  shown.current = out;
  return out;
}
