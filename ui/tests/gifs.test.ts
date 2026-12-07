import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadGif, searchGifs } from "../src/lib/gifs.ts";

const signal = new AbortController().signal;

test("GIPHY reçoit la recherche exacte, une position de pagination et aucun filtre de classification", async (t) => {
  const asset = "https://media4.giphy.com/media/example/giphy.gif";
  const fetch = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({
    data: [{ id: "example", title: "Salut", images: { original: { url: asset, size: "123" } } }],
    pagination: { offset: 18, count: 18, total_count: 100 },
  }));

  const result = await searchGifs("déjà vu + ?", 18, signal, "test-key");
  const [input, init] = fetch.mock.calls[0].arguments;
  const url = new URL(String(input));
  assert.equal(url.pathname, "/v1/gifs/search");
  assert.equal(url.searchParams.get("q"), "déjà vu + ?");
  assert.equal(url.searchParams.get("offset"), "18");
  assert.equal(url.searchParams.has("rating"), false);
  assert.equal(init?.credentials, "omit");
  assert.equal(result.next, 36);
  assert.deepEqual(result.items[0].assets, [{ url: asset, size: 123 }]);
});

test("sans mot-clé, GIPHY fournit les tendances sans cache ni filtre de classification", async (t) => {
  const original = "https://media4.giphy.com/media/example/giphy.gif";
  const fetch = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({
    data: [
      { id: "first", title: "Premier", images: { original: { url: original } } },
      { id: "foreign", title: "Externe", images: { original: { url: "https://media4.giphy.com.example.com/giphy.gif" } } },
      { id: "second", title: "Deuxième", images: { original: { url: original } } },
    ],
    pagination: { offset: 0, count: 3, total_count: 100 },
  }));

  const result = await searchGifs("", 0, signal, "test-key");
  const [input, init] = fetch.mock.calls[0].arguments;
  const url = new URL(String(input));
  assert.equal(url.pathname, "/v1/gifs/trending");
  assert.equal(url.searchParams.has("q"), false);
  assert.equal(url.searchParams.has("rating"), false);
  assert.equal(init?.cache, "no-store");
  assert.deepEqual(result.items.map(({ id }) => id), ["first", "second"]);
  assert.equal(result.next, 3);
});

test("le téléchargement choisit un format qui tient dans le brouillon et conserve les octets", async (t) => {
  const url = "https://media4.giphy.com/media/example/giphy-downsized.gif";
  const bytes = Uint8Array.of(71, 73, 70, 56, 57, 97, 0, 1, 2, 3);
  const fetch = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL) => new Response(bytes, { headers: { "content-type": "image/gif" } }));
  const file = await downloadGif({
    id: "example", title: "Un / GIF", preview: url,
    assets: [{ url: "https://media4.giphy.com/media/example/giphy.gif", size: 200 }, { url, size: bytes.length }],
  }, bytes.length, signal);

  assert.equal(fetch.mock.calls[0].arguments[0], url);
  assert.equal(file.name, "Un   GIF-example.gif");
  assert.equal(file.type, "image/gif");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
});

test("le téléchargement refuse un flux trop volumineux, même sans taille annoncée", async (t) => {
  const url = "https://media4.giphy.com/media/example/giphy.gif";
  t.mock.method(globalThis, "fetch", async () => new Response("GIF89a0123456", { headers: { "content-type": "image/gif" } }));
  const gif = { id: "1", title: "Chat", preview: url, assets: [{ url, size: 0 }] };
  await assert.rejects(downloadGif(gif, 10, signal), /dépasse la taille/);
});
