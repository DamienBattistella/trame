import { useEffect, useRef, useState } from "react";
import type { Trame } from "@/api";
import type { TeamsListing } from "@/lib/teamsBrowse";

// Le moteur garde la liste des équipes ; ces relectures ne ramènent que l'heure des derniers messages.
const REFRESH_MS = 30_000;
// Dernière liste reçue, en mémoire : revenir dans « Équipes » la montre sans attendre.
let kept: TeamsListing | null = null;

/** Les équipes et leurs canaux, relus tant que `active` (vue ouverte, ou canal lu à droite). */
export function useTeamsListing(trame: Trame, active: boolean) {
  const [listing, setListing] = useState(kept);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const last = useRef(0);
  const load = async (fresh = false) => {
    const mine = ++last.current;
    setLoading(true);
    const res = await trame.teamsChannels(fresh);
    if (mine !== last.current) return;
    setLoading(false);
    setError(res.ok ? null : res.error);
    if (!res.ok) return;
    kept = res.listing;
    setListing(res.listing);
  };
  const run = useRef(load);
  run.current = load;
  const online = trame.connected || trame.demoMode;
  useEffect(() => {
    if (!active || !online) return;
    void run.current();
    const timer = setInterval(() => void run.current(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, online]);
  return { listing, error, loading, reload: () => void load(true) };
}
