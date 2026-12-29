import { AnimatePresence, motion } from "motion/react";
import { Activity, CalendarDays, Captions, Ellipsis, Keyboard, Mail, MessageSquareWarning, MessagesSquare, Network, Phone, Pin, Settings, Sun } from "lucide-react";
import { openFeedback } from "@/lib/feedback";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Kbd } from "@/components/ui/kbd";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openShortcutsHelp } from "@/lib/shortcuts";
import { railLayout, togglePinned, type RailSection } from "@/lib/rail";
import { OwnStatus } from "@/components/OwnStatus";
import { UpdateLed } from "@/components/UpdateLed";
import { spring } from "@/components/kit";
import type { Trame } from "@/api";
import type { PanelTab } from "@/panel/Panel";
import { cn } from "@/lib/utils";
import { useSyncExternalStore } from "react";
import { mailWatchState, subscribeMailWatch } from "@/lib/mailWatch";
import { callState, subscribeCalls } from "@/lib/callStore";
import { missedNoticesSince } from "@/lib/calls";

const SECTIONS: { id: Exclude<PanelTab, "settings">; label: string; icon: React.ElementType; key?: string }[] = [
  { id: "morning", label: "Matin", icon: Sun, key: "7" },
  { id: "inbox", label: "Discussions", icon: MessagesSquare, key: "1" },
  { id: "mail", label: "Mails", icon: Mail, key: "2" },
  { id: "calendar", label: "Calendrier", icon: CalendarDays, key: "4" },
  { id: "calls", label: "Appels", icon: Phone, key: "6" },
  { id: "meetings", label: "Réunions", icon: Captions, key: "3" },
  { id: "organigram", label: "Organigram", icon: Network, key: "5" },
  { id: "presence", label: "Présence", icon: Activity },
];

const iconButton =
  "relative grid size-10 place-items-center rounded-xl text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60";

/** Infobulle du rail : à droite, avec le raccourci en touches. */
function Tip({ label, keys, children }: { label: string; keys?: string[]; children: React.ReactElement }) {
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

/** Même gabarit pour une section et pour « Plus ». */
const railItem =
  "group relative flex h-11 w-full flex-col items-center justify-center gap-1 rounded-xl outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 lg:h-14";

/**
 * Navigation principale, toujours à gauche, sur tous les écrans. En haut les sections de tous les
 * jours (icône et libellé, libellé en infobulle sous 1024 px), puis « Plus » pour les autres
 * (lib/rail.ts) ; en bas, comme la zone de profil
 * de Teams ou Slack, ce qui règle l'application : mise à jour, Réglages et
 * ton statut Teams. Les sections portent aria-current, jamais un rôle d'onglet.
 */
export function AppRail({
  trame,
  tab,
  onTab,
  isSectionAvailable,
}: {
  trame: Trame;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  isSectionAvailable: (t: PanelTab) => boolean;
}) {
  // Conversations à traiter : le même compte que le filtre de la liste et la zone de notification.
  const pending = trame.connected || trame.demoMode ? trame.attention.size : 0;
  // Fils Prioritaire non lus, à la dernière lecture de la boîte (veille ou section Mails).
  const mailUnread = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().unread);
  // Appels manqués depuis la dernière visite de la section Appels ; une LED pendant un appel.
  const missedCalls = tab === "calls" ? 0 : missedNoticesSince(trame.state.missedCallNotices, trame.callsSeenAt);
  const inCall = useSyncExternalStore(subscribeCalls, () => Boolean(callState().active || callState().incoming));
  const { shown, more, secondary } = railLayout({
    available: isSectionAvailable,
    active: tab,
    pinned: trame.railPinned,
    alerts: missedCalls > 0 || inCall ? ["calls"] : [],
  });
  const section = (id: string) => SECTIONS.find((s) => s.id === id)!;
  return (
    <nav aria-label="Navigation principale" className="flex w-(--rail-width) shrink-0 flex-col items-center gap-1 pb-2">
      <ul className="flex min-h-0 w-full flex-col items-center gap-1 overflow-y-auto px-1.5 py-0.5 [scrollbar-width:none]">
        {shown.map((id) => {
          const s = section(id);
          const Icon = s.icon;
          const active = tab === s.id;
          const count = s.id === "inbox" ? pending : s.id === "mail" ? mailUnread : s.id === "calls" ? missedCalls : 0;
          const led = s.id === "calls" && count === 0 && inCall;
          const label = [
            s.label,
            count && s.id === "inbox" ? `${count} conversation${count > 1 ? "s" : ""} à traiter` : null,
            count && s.id === "mail" ? `${count} fil${count > 1 ? "s" : ""} non lu${count > 1 ? "s" : ""}` : null,
            count && s.id === "calls" ? `${count} appel${count > 1 ? "s" : ""} manqué${count > 1 ? "s" : ""}` : null,
            s.id === "calls" && inCall ? "appel en cours" : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <li key={s.id} className="w-full">
              <Tip label={s.label} keys={s.key ? ["Ctrl", s.key] : undefined}>
                <button
                  type="button"
                  data-nav={s.id}
                  aria-current={active ? "page" : undefined}
                  aria-label={label}
                  onClick={() => onTab(s.id)}
                  className={cn(
                    railItem,
                    active ? "text-foreground" : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                  )}
                >
                  {active && <motion.span layoutId="rail-active" transition={spring} className="absolute inset-0 rounded-xl bg-sidebar-accent" />}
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
                          className={cn(
                            "absolute -top-1.5 -right-2.5 grid h-4 min-w-4 place-items-center rounded-full px-1 text-3xs font-semibold tabular-nums ring-2 ring-sidebar",
                            s.id === "calls" ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground"
                          )}
                        >
                          {count > 99 ? "99+" : count}
                        </motion.span>
                      )}
                      {led && (
                        <motion.span
                          key="led"
                          data-testid="rail-call-led"
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          exit={{ scale: 0 }}
                          transition={spring}
                          aria-hidden
                          className="absolute -top-0.5 -right-1 size-2.5 animate-pulse rounded-full bg-success shadow-[0_0_6px_var(--color-success)] ring-2 ring-sidebar"
                        />
                      )}
                    </AnimatePresence>
                  </span>
                  <span aria-hidden className={cn("relative hidden text-2xs leading-none lg:block", active && "font-semibold")}>
                    {s.label}
                  </span>
                </button>
              </Tip>
            </li>
          );
        })}
        <li className="w-full">
          <DropdownMenu>
            <Tip label="Plus">
              <DropdownMenuTrigger asChild>
                <button type="button" data-nav="more" aria-label="Plus" className={cn(railItem, "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground")}>
                  <Ellipsis className="size-5" strokeWidth={1.75} aria-hidden />
                  <span aria-hidden className="hidden text-2xs leading-none lg:block">Plus</span>
                </button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent side="right" align="start" sideOffset={8} className="min-w-64">
              {more.map((id) => {
                const s = section(id);
                return (
                  <DropdownMenuItem key={id} onSelect={() => onTab(s.id)}>
                    <s.icon /> {s.label}
                    {s.key && <DropdownMenuShortcut>Ctrl+{s.key}</DropdownMenuShortcut>}
                  </DropdownMenuItem>
                );
              })}
              {more.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuSub>
                <DropdownMenuSubTrigger className="gap-2 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground">
                  <Pin /> Toujours afficher
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="min-w-48">
                  {secondary.map((id: RailSection) => (
                    <DropdownMenuCheckboxItem
                      key={id}
                      checked={trame.railPinned.includes(id)}
                      // Le menu reste ouvert : on règle le rail d'un trait, en le voyant changer.
                      onSelect={(e) => e.preventDefault()}
                      onCheckedChange={() => trame.setRailPinned(togglePinned(trame.railPinned, id))}
                    >
                      {section(id).label}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={openShortcutsHelp}>
                <Keyboard /> Raccourcis clavier <DropdownMenuShortcut>Ctrl+/</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openFeedback()}>
                <MessageSquareWarning /> Signaler un problème ou une idée <DropdownMenuShortcut>Ctrl+Maj+S</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </ul>

      <div className="flex-1" />

      <div className="flex w-full shrink-0 flex-col items-center gap-1 px-1.5">
        <UpdateLed side="right" />
        <Tip label="Réglages" keys={["Ctrl", ","]}>
          <button
            type="button"
            data-nav="settings"
            aria-current={tab === "settings" ? "page" : undefined}
            aria-label="Réglages"
            onClick={() => onTab("settings")}
            className={cn(iconButton, tab === "settings" && "bg-sidebar-accent text-foreground")}
          >
            <Settings className={cn("size-4", tab === "settings" && "text-link")} />
          </button>
        </Tip>
        {trame.state.capabilities.ownStatus && (
          <div className="flex w-full justify-center">
            <OwnStatus trame={trame} />
          </div>
        )}
      </div>
    </nav>
  );
}
