import { AnimatePresence, motion } from "motion/react";
import { CalendarDays, Captions, Mail, MessageSquareWarning, MessagesSquare, ScrollText, Settings } from "lucide-react";
import { openFeedback } from "@/lib/feedback";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Kbd } from "@/components/ui/kbd";
import { OwnStatus } from "@/components/OwnStatus";
import { UpdateLed } from "@/components/UpdateLed";
import { spring } from "@/components/kit";
import type { Trame } from "@/api";
import type { PanelTab } from "@/panel/Panel";
import { cn } from "@/lib/utils";
import { useSyncExternalStore } from "react";
import { mailWatchState, subscribeMailWatch } from "@/lib/mailWatch";

/** Étiquette d'une section encore expérimentale (« Alpha »), visible dans le rail et l'infobulle. */
const SECTIONS: { id: Exclude<PanelTab, "settings">; label: string; icon: React.ElementType; key: string; tag?: string }[] = [
  { id: "inbox", label: "Discussions", icon: MessagesSquare, key: "1" },
  { id: "mail", label: "Mails", icon: Mail, key: "2", tag: "Alpha" },
  { id: "meetings", label: "Réunions", icon: Captions, key: "3" },
  { id: "calendar", label: "Calendrier", icon: CalendarDays, key: "4" },
  { id: "logs", label: "Journal", icon: ScrollText, key: "5" },
];

const iconButton =
  "relative grid size-10 place-items-center rounded-xl text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60";

/** Petite étiquette « Alpha » : une section qui marche mais n'est pas encore éprouvée. */
function StageTag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      aria-hidden
      data-testid="rail-stage-tag"
      className={cn(
        "rounded-full bg-warning px-1 py-px text-[0.5rem] font-semibold uppercase leading-none tracking-wide text-warning-foreground",
        className
      )}
    >
      {children}
    </span>
  );
}

/** Infobulle du rail : à droite, avec le raccourci en touches. */
function Tip({ label, keys, children }: { label: React.ReactNode; keys?: string[]; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" className="flex items-center gap-2">
        {label}
        {keys && (
          <span className="flex items-center gap-0.5">
            {keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Navigation principale, toujours à gauche, sur tous les écrans. En haut les sections
 * (icône et libellé, libellé en infobulle sous 1024 px) ; en bas, comme la zone de profil
 * de Teams ou Slack, ce qui règle l'application : mise à jour, Réglages et
 * ton statut Teams. Les sections portent aria-current, jamais un rôle d'onglet.
 */
export function AppRail({
  trame,
  tab,
  onTab,
}: {
  trame: Trame;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
}) {
  const drafts = trame.state.drafts.length;
  // Fils Prioritaire non lus, à la dernière lecture de la boîte (veille ou section Mails) : une LED
  // sur Mails, comme sur Discussions ; le nombre est dans le libellé et l'infobulle.
  const mailUnread = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().unread);
  // Conversations non lues (hors sourdines, comme Teams) : une LED sur Discussions quand aucun
  // brouillon n'attend ; s'il y en a, le compteur des réponses à relire suffit.
  const unread = trame.connected || trame.demoMode ? trame.state.watchlist.filter((c) => c.unread && !c.muted).length : 0;
  return (
    <nav aria-label="Navigation principale" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-2 lg:w-[4.5rem]">
      <ul className="flex w-full flex-col items-center gap-1 px-1.5">
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          const active = tab === s.id;
          const count = s.id === "inbox" ? drafts : 0;
          const led = (s.id === "inbox" && count === 0 && unread > 0) || (s.id === "mail" && mailUnread > 0);
          const label = [
            s.tag ? `${s.label} (${s.tag.toLowerCase()})` : s.label,
            count && s.id === "inbox" ? `${count} réponse${count > 1 ? "s" : ""} à relire` : null,
            s.id === "mail" && mailUnread ? `${mailUnread} fil${mailUnread > 1 ? "s" : ""} non lu${mailUnread > 1 ? "s" : ""}` : null,
            s.id === "inbox" && unread ? `${unread} conversation${unread > 1 ? "s" : ""} non lue${unread > 1 ? "s" : ""}` : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <li key={s.id} className="w-full">
              <Tip
                label={
                  s.tag ? (
                    <span className="flex items-center gap-1.5">
                      {s.label}
                      <StageTag>{s.tag}</StageTag>
                      {s.id === "mail" && mailUnread > 0 && (
                        <span className="opacity-70">
                          · {mailUnread} non lu{mailUnread > 1 ? "s" : ""}
                        </span>
                      )}
                    </span>
                  ) : (
                    s.label
                  )
                }
                keys={["Ctrl", s.key]}
              >
                <button
                  type="button"
                  data-nav={s.id}
                  aria-current={active ? "page" : undefined}
                  aria-label={label}
                  onClick={() => onTab(s.id)}
                  className={cn(
                    "group relative flex h-11 w-full flex-col items-center justify-center gap-1 rounded-xl outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 lg:h-14",
                    active ? "text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  {active && <motion.span layoutId="rail-active" transition={spring} className="absolute inset-0 rounded-xl bg-secondary" />}
                  <span className="relative">
                    <Icon className={cn("size-5 transition-colors", active && "text-link")} strokeWidth={active ? 2.25 : 1.75} />
                    <AnimatePresence initial={false}>
                      {count > 0 && (
                        <motion.span
                          key="count"
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          exit={{ scale: 0 }}
                          transition={spring}
                          aria-hidden
                          className="absolute -top-1.5 -right-2.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-3xs font-semibold tabular-nums text-primary-foreground ring-2 ring-sidebar"
                        >
                          {count > 99 ? "99+" : count}
                        </motion.span>
                      )}
                      {led && (
                        <motion.span
                          key="led"
                          data-testid={`rail-unread-led-${s.id}`}
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          exit={{ scale: 0 }}
                          transition={spring}
                          aria-hidden
                          className="absolute -top-0.5 -right-1 size-2.5 rounded-full bg-link shadow-[0_0_6px_var(--color-link)] ring-2 ring-sidebar"
                        />
                      )}
                    </AnimatePresence>
                    {/* Rail étroit, sans libellé : l'étiquette chevauche le bas de l'icône. */}
                    {s.tag && <StageTag className="absolute -bottom-2 left-1/2 -translate-x-1/2 ring-2 ring-sidebar lg:hidden">{s.tag}</StageTag>}
                  </span>
                  <span aria-hidden className={cn("relative hidden text-2xs leading-none lg:block", active && "font-medium")}>
                    {s.label}
                  </span>
                  {s.tag && <StageTag className="relative hidden lg:block">{s.tag}</StageTag>}
                </button>
              </Tip>
            </li>
          );
        })}
      </ul>

      <div className="flex-1" />

      <div className="flex w-full flex-col items-center gap-1 px-1.5">
        <UpdateLed side="right" />
        <Tip label="Signaler un problème ou une idée" keys={["Ctrl", "Maj", "S"]}>
          <button type="button" data-nav="feedback" aria-label="Signaler un problème ou une idée" onClick={() => openFeedback()} className={iconButton}>
            <MessageSquareWarning className="size-4" />
          </button>
        </Tip>
        <Tip label="Réglages" keys={["Ctrl", ","]}>
          <button
            type="button"
            data-nav="settings"
            aria-current={tab === "settings" ? "page" : undefined}
            aria-label="Réglages"
            onClick={() => onTab("settings")}
            className={cn(iconButton, tab === "settings" && "bg-secondary text-foreground hover:bg-secondary")}
          >
            <Settings className={cn("size-4", tab === "settings" && "text-link")} />
          </button>
        </Tip>
        {trame.state.capabilities.ownStatus && (
          <div className="mt-1 flex w-full justify-center border-t pt-2">
            <OwnStatus trame={trame} />
          </div>
        )}
      </div>
    </nav>
  );
}
