import { useEffect, useRef, useState } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { inView, ReadMarker } from "@/lib/readOnView";

/** La fenêtre de Trame est au premier plan. Relu sur le document : le focus peut passer dans un
 *  cadre de la page (l'événement « blur » part) sans quitter Trame. */
function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const read = () => setFocused(document.hasFocus());
    window.addEventListener("focus", read);
    window.addEventListener("blur", read);
    document.addEventListener("visibilitychange", read);
    read();
    return () => {
      window.removeEventListener("focus", read);
      window.removeEventListener("blur", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  return focused;
}

/** Marque la conversation comme lue dès que son dernier message est sous les yeux
 *  (`lib/readOnView.ts`). À placer dans <StickToBottom>, qui sait si le fil est en bas. */
export function ReadOnView({ latest, unread, lastId, draftKey, onRead, onDraftSeen }: {
  latest: boolean;
  unread: boolean;
  lastId: string;
  /** La réponse préparée pas encore vue ; null : aucune. */
  draftKey: string | null;
  onRead: () => void;
  onDraftSeen: () => void;
}) {
  const { isAtBottom: atBottom } = useStickToBottomContext();
  const focused = useWindowFocused();
  const [marker] = useState(() => new ReadMarker());
  const act = useRef({ onRead, onDraftSeen });
  act.current = { onRead, onDraftSeen };

  useEffect(() => {
    const wait = marker.wait({ latest, atBottom, focused }, unread, lastId, Date.now());
    if (wait === null) return;
    const timer = window.setTimeout(() => {
      marker.started(lastId, Date.now());
      act.current.onRead();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [marker, latest, atBottom, focused, unread, lastId]);

  const viewed = inView({ latest, atBottom, focused });
  useEffect(() => {
    if (viewed && draftKey !== null) act.current.onDraftSeen();
  }, [viewed, draftKey]);
  return null;
}
