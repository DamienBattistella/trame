import { useEffect, useState } from "react";
import { ChevronDown, Pin } from "lucide-react";
import type { PinnedMessage, Trame } from "@/api";
import { pinnedWhen } from "@/lib/pinned";

/**
 * Message épinglé en haut du fil, comme le bandeau de Teams : auteur, extrait, date. Plusieurs
 * épinglés : la flèche passe au suivant. Un clic amène au message quand il est dans le fil
 * chargé. Rien d'épinglé, ou Graph indisponible : rien n'est affiché.
 */
export function PinnedBar({ trame, threadId, onJump }: { trame: Trame; threadId: string; onJump: (id: string) => boolean }) {
  const [pinned, setPinned] = useState<PinnedMessage[]>([]);
  const [index, setIndex] = useState(0);
  const [missed, setMissed] = useState(false);
  useEffect(() => {
    setPinned([]);
    setIndex(0);
    let alive = true;
    void trame.threadPinned(threadId).then((r) => {
      if (alive && r.ok) setPinned(r.pinned);
    });
    return () => {
      alive = false;
    };
  }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setMissed(false), [index, threadId]);

  if (!pinned.length) return null;
  const p = pinned[index % pinned.length];
  const excerpt = p.text || (p.files > 1 ? `${p.files} fichiers joints` : "Fichier joint");
  return (
    <div className="flex items-center gap-2 border-b bg-muted/30 px-5 py-1.5 text-xs">
      <Pin className="size-3.5 shrink-0 -rotate-45 text-muted-foreground" aria-hidden />
      <button
        type="button"
        className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left hover:underline"
        title={missed ? "Message plus ancien que ceux affichés : ouvre-le dans Teams" : "Aller au message épinglé"}
        onClick={() => setMissed(!onJump(p.id))}
      >
        <span className="sr-only">Message épinglé : </span>
        {p.sender && <span className="shrink-0 font-medium">{p.sender}</span>}
        <span className="min-w-0 truncate text-muted-foreground">{excerpt}</span>
        {pinnedWhen(p.at) && <span className="shrink-0 text-muted-foreground tabular-nums">{pinnedWhen(p.at)}</span>}
      </button>
      {missed && <span className="shrink-0 text-muted-foreground">plus ancien que le fil affiché</span>}
      {pinned.length > 1 && (
        <button
          type="button"
          className="flex shrink-0 items-center gap-0.5 rounded px-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={`Épinglé suivant (${(index % pinned.length) + 1} sur ${pinned.length})`}
          onClick={() => setIndex((i) => (i + 1) % pinned.length)}
        >
          <span className="tabular-nums">
            {(index % pinned.length) + 1}/{pinned.length}
          </span>
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
