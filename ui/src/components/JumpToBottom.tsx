import { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowDown } from "lucide-react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { jumpLabel } from "@/lib/threadScroll";
import { cn } from "@/lib/utils";

/** Bouton flottant de retour en bas du fil, comme dans Teams ou Slack : il apparaît dès
 *  qu'on remonte, compte les messages arrivés pendant la lecture, et disparaît en bas.
 *  À placer dans <StickToBottom>, à côté de <StickToBottom.Content>. */
export function JumpToBottom({ unseen, onSeen }: { unseen: number; onSeen: () => void }) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  // Revenu en bas (bouton, molette, Fin) : les nouveaux messages sont vus.
  useEffect(() => {
    if (isAtBottom && unseen) onSeen();
  }, [isAtBottom, unseen]);
  const label = jumpLabel(unseen);
  return (
    <AnimatePresence>
      {!isAtBottom && (
        <motion.button
          type="button"
          data-testid="jump-to-bottom"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.15 }}
          aria-label={label}
          title={unseen ? `${label} — aller en bas` : label}
          onClick={() => void scrollToBottom("smooth")}
          className={cn(
            "absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border shadow-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            unseen ? "bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90" : "size-9 justify-center bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
        >
          <ArrowDown className="size-4" />
          {unseen > 0 && <span aria-hidden>{label}</span>}
        </motion.button>
      )}
    </AnimatePresence>
  );
}
