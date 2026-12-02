/* Photos des personnes des mails, par adresse (data URL), lues par Outlook web à la demande :
   chaque avatar de la boîte, du fil et de la réponse les retrouve. Une adresse est demandée une
   fois par session tant que la réponse est nette (photo ou « pas de photo ») ; une lecture ratée
   est redemandée au plus toutes les dix minutes. Gardées en mémoire seulement. */
import { useEffect, useSyncExternalStore } from "react";

type Fetch = (addresses: string[]) => Promise<{ ok: true; photos: Record<string, string | null> } | { ok: false }>;

const photos = new Map<string, string | null>();
const asked = new Map<string, number>();
const queue = new Set<string>();
const listeners = new Set<() => void>();
const RETRY_MS = 10 * 60_000;
let timer: ReturnType<typeof setTimeout> | null = null;
let fetcher: Fetch | null = null;

const key = (address: string) => address.trim().toLowerCase();

function flush() {
  timer = null;
  const batch = [...queue].slice(0, 40);
  for (const a of batch) queue.delete(a);
  if (queue.size) timer = setTimeout(flush, 0);
  if (!batch.length || !fetcher) return;
  void fetcher(batch).then((res) => {
    if (!res.ok) return;
    let changed = false;
    for (const [a, v] of Object.entries(res.photos)) {
      if (photos.get(a) !== v) changed = true;
      photos.set(a, v);
    }
    if (changed) for (const l of listeners) l();
  });
}

/** Demande les photos de ces adresses (regroupées, une fois chacune). */
export function wantMailPhotos(fetch: Fetch, addresses: string[]) {
  fetcher = fetch;
  const now = Date.now();
  for (const raw of addresses) {
    const a = key(raw);
    if (!a.includes("@") || photos.has(a)) continue;
    const at = asked.get(a);
    if (at !== undefined && now - at < RETRY_MS) continue;
    asked.set(a, now);
    queue.add(a);
  }
  if (queue.size && !timer) timer = setTimeout(flush, 50);
}

export function mailPhotoOf(address: string): string | null {
  return photos.get(key(address)) ?? null;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** La photo d'une adresse, mise à jour dès qu'Outlook web l'a rendue. */
export function useMailPhoto(address: string): string | null {
  return useSyncExternalStore(subscribe, () => mailPhotoOf(address), () => null);
}

/** Demande les photos des adresses visibles (boîte, fil) quand elles changent. */
export function useWantMailPhotos(fetch: Fetch, addresses: string[], enabled: boolean) {
  const list = [...new Set(addresses.map(key).filter(Boolean))].sort().join("\n");
  useEffect(() => {
    if (enabled && list) wantMailPhotos(fetch, list.split("\n"));
  }, [list, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Pour les tests : tout oublier. */
export function resetMailPhotos() {
  photos.clear();
  asked.clear();
  queue.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}
