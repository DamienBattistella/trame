export type GifProvider = "commons" | "giphy";

export interface CatalogGif {
  id: string;
  title: string;
  preview: string;
  source?: string;
  assets: { url: string; size: number }[];
}

interface GifPage {
  items: CatalogGif[];
  next: number | null;
}

interface CommonsResponse {
  error?: object;
  continue?: { gsroffset: number };
  query?: {
    pages: {
      pageid: number;
      index: number;
      title: string;
      imageinfo?: { url: string; thumburl?: string; descriptionurl: string; size: number; mime: string }[];
    }[];
  };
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
  provider: GifProvider, query: string, offset: number, signal: AbortSignal, giphyKey?: string,
): Promise<GifPage> {
  const options = { ...request, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) };
  if (provider === "giphy") {
    const url = new URL(`https://api.giphy.com/v1/gifs/${query ? "search" : "trending"}`);
    url.search = new URLSearchParams({ api_key: giphyKey ?? "", limit: String(PAGE_SIZE), offset: String(offset) }).toString();
    if (query) url.searchParams.set("q", query);
    const response = await fetch(url, options);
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

  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query", generator: "search", gsrnamespace: "6",
    gsrsearch: `${query || 'incategory:"Animated GIF files"'} filemime:image/gif`,
    gsrlimit: String(PAGE_SIZE), gsroffset: String(offset),
    prop: "imageinfo", iiprop: "url|size|mime", iiurlwidth: "200",
    format: "json", formatversion: "2", origin: "*",
  }).toString();
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Wikimedia Commons (${response.status})`);
  const data = await response.json() as CommonsResponse;
  if (data.error) throw new Error("Wikimedia Commons");
  const items = (data.query?.pages ?? []).sort((a, b) => a.index - b.index).flatMap((page) => {
    const image = page.imageinfo?.[0];
    const url = httpsUrl(image?.url, /^upload\.wikimedia\.org$/i);
    if (!image || image.mime !== "image/gif" || !url) return [];
    return [{
      id: String(page.pageid),
      title: page.title.replace(/^File:/, "").replace(/\.gif$/i, ""),
      preview: httpsUrl(image.thumburl, /^(?:thumb|upload)\.wikimedia\.org$/i) ?? url,
      source: httpsUrl(image.descriptionurl, /^commons\.wikimedia\.org$/i) ?? undefined,
      assets: [{ url, size: image.size }],
    }];
  });
  const next = data.continue?.gsroffset;
  return { items, next: typeof next === "number" && next > offset ? next : null };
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
