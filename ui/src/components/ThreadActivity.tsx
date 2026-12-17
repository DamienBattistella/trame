import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCheck } from "lucide-react";
import { Trame } from "@/api";
import { ThreadActivity as Activity, ThreadMessage, WatchEntity } from "@/types";
import { receiptsKey, seenLine, type ThreadReceipts } from "@/lib/receipts";

// Le moteur relit la liste de Teams toutes les 5 s : interroger plus souvent n'apporte rien.
const POLL_MS = 2000;

/** Sous le fil : « Ana est en train d'écrire… » et « Vu » / « Vu par … » sous ton dernier message.
 *  La saisie vient de ce que le moteur sait déjà (liste, temps réel). Le « Vu » vient des accusés
 *  de lecture de Teams, relus à l'ouverture, quand Teams signale une lecture et après un envoi
 *  (jamais à intervalle fixe) ; coupés dans Teams, rien n'est montré ; illisibles, ce que la page
 *  montrait reste la référence. */
export function ThreadActivity({ trame, conversation, last }: { trame: Trame; conversation: WatchEntity; last?: ThreadMessage }) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [receipts, setReceipts] = useState<ThreadReceipts | null>(null);
  const { threadId } = conversation;

  useEffect(() => {
    let alive = true;
    setActivity(null);
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const res = await trame.threadActivity(threadId);
      if (alive && res.ok) setActivity({ typing: res.typing, typingText: res.typingText, seen: res.seen, receiptsRev: res.receiptsRev });
    };
    void tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
    // trame change à chaque rendu : seul l'identifiant compte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  // Accusés de lecture : seulement quand ton message est le dernier du fil (c'est là qu'ils
  // s'affichent), relus quand le compteur d'indices de Teams ou ce message change.
  const lastMineId = last?.mine && !last.local ? last.id ?? null : null;
  const key = lastMineId ? receiptsKey(threadId, activity?.receiptsRev ?? 0, lastMineId) : "";
  useEffect(() => {
    if (!key) return;
    let alive = true;
    void trame.threadReceipts(threadId).then((res) => {
      if (alive && res.ok) setReceipts(res);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => setReceipts(null), [threadId]);

  // En direct quand la fenêtre Teams de Trame montre cette conversation, sinon tel que lu
  // avec le fil. Un message que tu viens d'envoyer n'est pas encore relu : en direct seulement.
  const justSent = last?.at === "à l'instant";
  const pageSeen = Boolean(last?.mine && (activity?.seen ?? (justSent ? null : last.seen)));
  const seen = seenLine(receipts, last, conversation.surface !== "dm", pageSeen);
  const typing = Boolean(activity?.typing);
  const who =
    activity?.typingText ||
    (conversation.surface === "dm" ? `${conversation.displayName} est en train d'écrire` : "Quelqu'un est en train d'écrire");

  return (
    <>
      {seen && (
        <span data-testid="seen-line" className="-mt-2 mr-1 flex max-w-full items-center gap-1 self-end text-xs text-muted-foreground" title={seen.title}>
          <CheckCheck className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">{seen.label}</span>
        </span>
      )}
      <AnimatePresence initial={false}>
        {typing && (
          <motion.div
            key="typing"
            role="status"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="flex items-center gap-2 self-start px-1 text-xs text-muted-foreground"
          >
            <span className="flex gap-0.5" aria-hidden>
              {[0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  className="size-1.5 rounded-full bg-muted-foreground/70"
                  animate={{ opacity: [0.3, 1, 0.3] }}
                  transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
                />
              ))}
            </span>
            {who}…
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
