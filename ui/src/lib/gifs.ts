export interface CatalogGif {
  id: string;
  title: string;
  preview: string;
  assets: { url: string; size: number }[];
}

interface GifPage {
  items: CatalogGif[];
  next: number | null;
}

interface GiphyResponse {
  data: {
    id: string;
    title: string;
    images: Record<string, { url?: string; size?: string } | undefined>;
  }[];
  pagination: { offset: number; count: number; total_count?: number };
}

const PAGE_SIZE = 18;
const request = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
} satisfies RequestInit;

function httpsUrl(value: string | undefined, host: RegExp): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && host.test(url.hostname)
      ? value
      : null;
  } catch {
    return null;
  }
}

export async function searchGifs(
  query: string, offset: number, signal: AbortSignal, giphyKey: string,
): Promise<GifPage> {
  const url = new URL(`https://api.giphy.com/v1/gifs/${query ? "search" : "trending"}`);
  url.search = new URLSearchParams({ api_key: giphyKey, limit: String(PAGE_SIZE), offset: String(offset) }).toString();
  if (query) url.searchParams.set("q", query);
  const response = await fetch(url, {
    ...request,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw new Error(`GIPHY (${response.status})`);
  const { data, pagination } = await response.json() as GiphyResponse;
  const items = data.flatMap(({ id, title, images }) => {
    const host = /^(?:i|media\d*)\.giphy\.com$/i;
    const assets = ["original", "downsized_large", "downsized_medium", "downsized", "fixed_width"].flatMap((name) => {
      const rendition = images[name];
      const url = httpsUrl(rendition?.url, host);
      return url ? [{ url, size: Number(rendition?.size) || 0 }] : [];
    });
    const preview = httpsUrl(images.fixed_width_small?.url, host) ?? assets[0]?.url;
    return preview && assets.length ? [{ id, title: title.trim() || "GIF GIPHY", preview, assets }] : [];
  });
  const next = pagination.offset + pagination.count;
  const maxOffset = query ? 4999 : 499;
  return { items, next: next > offset && next <= maxOffset && next < (pagination.total_count ?? Infinity) ? next : null };
}

/** Conserve les octets du GIF pour préserver l'animation lors de l'envoi. */
export async function downloadGif(gif: CatalogGif, maxBytes: number, signal: AbortSignal): Promise<File> {
  const tooLarge = new Error("Ce GIF dépasse la taille disponible pour les pièces jointes.");
  const asset = gif.assets.find(({ size }) => size <= maxBytes);
  if (!asset) throw tooLarge;
  const response = await fetch(asset.url, { ...request, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  const invalid = new Error("Le catalogue n'a pas renvoyé un GIF valide.");
  if (!response.ok) throw new Error(`Téléchargement impossible (${response.status}).`);
  if (!response.body || response.headers.get("content-type")?.split(";")[0].trim() !== "image/gif") throw invalid;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body.cancel().catch(() => undefined);
    throw tooLarge;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw tooLarge;
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const blob = new Blob(chunks, { type: "image/gif" });
  const signature = await blob.slice(0, 6).text();
  if (signature !== "GIF87a" && signature !== "GIF89a") throw invalid;
  const name = gif.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").trim().slice(0, 95);
  const id = gif.id.replace(/[^\w-]/g, "").slice(0, 40);
  return new File([blob], `${name || "GIF"}-${id}.gif`, { type: blob.type });
}
