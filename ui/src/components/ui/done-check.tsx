import { useSyncExternalStore } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { doneFlashes } from "@/lib/doneFlash"
import { cn } from "@/lib/utils"

// Coche de confirmation : un rond qui apparaît, une coche qui se trace, puis tout s'efface.
// Elle remplace le toast « c'est fait » quand le résultat se voit déjà à l'endroit du geste.

const EASE_OUT = [0.23, 1, 0.32, 1] as const

/** Le mot dit aux lecteurs d'écran ; la coche elle-même est décorative. */
function Announce({ label }: { label: string }) {
  return (
    <span role="status" className="sr-only">
      {label}
    </span>
  )
}

/** La coche seule, tracée à l'apparition. `label` est annoncé aux lecteurs d'écran. */
function DoneCheck({ label, className }: { label?: string; className?: string }) {
  const still = useReducedMotion()
  return (
    <span data-slot="done-check" className={cn("inline-grid size-4 shrink-0 place-items-center text-success", className)}>
      <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-full">
        <motion.circle
          cx="8"
          cy="8"
          r="8"
          className="fill-success/15"
          initial={still ? false : { scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.18, ease: EASE_OUT }}
          style={{ transformOrigin: "50% 50%" }}
        />
        <motion.path
          d="M4.75 8.25 7 10.5l4.25-4.75"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={still ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.26, delay: 0.08, ease: EASE_OUT }}
        />
      </svg>
      {label && <Announce label={label} />}
    </span>
  )
}

/** La coche de `key` est-elle visible ? Seul le composant qui la montre re-rend. */
function useDone(key: string | null | undefined): boolean {
  return useSyncExternalStore(doneFlashes.subscribe, () => (key ? doneFlashes.active(key) : false))
}

/** Une icône qui cède la place à la coche le temps de la confirmation, puis revient. */
function DoneSwap({ done, label, children, className }: { done: boolean; label?: string; children: React.ReactNode; className?: string }) {
  const still = useReducedMotion()
  const enter = still ? false : { opacity: 0, scale: 0.6 }
  const leave = still ? { opacity: 0 } : { opacity: 0, scale: 0.6 }
  return (
    <span data-slot="done-swap" className={cn("relative inline-grid shrink-0 place-items-center [&>*]:col-start-1 [&>*]:row-start-1", className)}>
      <AnimatePresence initial={false} mode="popLayout">
        {done ? (
          <motion.span key="done" className="inline-grid size-full place-items-center" initial={enter} animate={{ opacity: 1, scale: 1 }} exit={leave} transition={{ duration: 0.16, ease: EASE_OUT }}>
            <DoneCheck label={label} className="size-full" />
          </motion.span>
        ) : (
          <motion.span key="idle" className="inline-grid size-full place-items-center" initial={enter} animate={{ opacity: 1, scale: 1 }} exit={leave} transition={{ duration: 0.16, ease: EASE_OUT }}>
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}

/** L'icône d'un bouton ou d'un dossier, remplacée par la coche tant que `flashKey` est confirmé. */
function DoneIcon({ flashKey, children, className }: { flashKey: string; children: React.ReactNode; className?: string }) {
  const done = useDone(flashKey)
  return (
    <DoneSwap done={done} label={done ? doneFlashes.label(flashKey) : undefined} className={cn("size-4", className)}>
      {children}
    </DoneSwap>
  )
}

/** Coche posée sur une ligne (liste, message) : visible tant que `key` est confirmé, puis fondue. */
function DoneBadge({ flashKey, label, className }: { flashKey: string; label?: string; className?: string }) {
  const done = useDone(flashKey)
  const still = useReducedMotion()
  return (
    <AnimatePresence>
      {done && (
        <motion.span
          key="done"
          className={cn("pointer-events-none inline-grid place-items-center", className)}
          initial={still ? false : { opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.3 } }}
          transition={{ duration: 0.16, ease: EASE_OUT }}
        >
          <DoneCheck label={label ?? doneFlashes.label(flashKey)} className="size-full" />
        </motion.span>
      )}
    </AnimatePresence>
  )
}

export { DoneCheck, DoneSwap, DoneIcon, DoneBadge, useDone }
