// Ce qu'on demande à une section depuis ailleurs (barre de titre, palette Ctrl+K) : « cherche ça »,
// « ouvre une nouvelle conversation ». Section ouverte, elle le fait tout de suite ; sinon la
// demande l'attend et elle la fait en s'ouvrant, une seule fois.

export type SectionRequest =
  | { to: "inbox"; do: "palette" | "new" | "catchup" | "teams" | "older" | "activity" }
  | { to: "inbox" | "mail"; do: "search"; query: string };

type Section = SectionRequest["to"];

const waiting = new Map<Section, SectionRequest>();
const open = new Map<Section, (r: SectionRequest) => void>();

export function askSection(request: SectionRequest) {
  const handler = open.get(request.to);
  if (handler) handler(request);
  // La dernière demande l'emporte : deux clics avant l'ouverture ne s'enchaînent pas.
  else waiting.set(request.to, request);
}

/** La section est ouverte et sait répondre. Rend de quoi se retirer à sa fermeture. */
export function onSectionRequest(section: Section, handler: (r: SectionRequest) => void): () => void {
  open.set(section, handler);
  const kept = waiting.get(section);
  waiting.delete(section);
  if (kept) handler(kept);
  return () => {
    if (open.get(section) === handler) open.delete(section);
  };
}
