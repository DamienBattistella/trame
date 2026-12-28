import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { CalendarDays, Captions, Check, Minus, Square, X, WifiOff, Loader2, FlaskConical, Keyboard, Mail, MessageCircle, MessageSquareWarning, MessagesSquare, Network, Pause, Phone, Play, Activity, Search, Settings, Sun, SunMoon, Signpost } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { Logo } from "@/Logo";
import { useTrame } from "@/api";
import { TeamsWebRelay } from "@/components/TeamsWebRelay";
import { CallOverlay } from "@/components/CallControls";
import { CallStage } from "@/components/CallStage";
import { makeRoomForSection } from "@/lib/callStore";
import { WhatsNew } from "@/components/Changelog";
import { UpdateLed } from "@/components/UpdateLed";
import { AppRail } from "@/components/AppRail";
import { ShortcutsHelp } from "@/components/ShortcutsHelp";
import { FeedbackDialog } from "@/components/FeedbackDialog";
import { installErrorCapture, openFeedback } from "@/lib/feedback";
import { altLetter, isSwitcherKey, openShortcutsHelp, overlayOpen, requestConversation, requestMail, sectionFromKey } from "@/lib/shortcuts";
import type { PaletteCommand } from "@/lib/commandPalette";
import { paletteOrder } from "@/lib/conversationOrder";
import { askSection, type SectionRequest } from "@/lib/sectionRequest";
import { QuickSwitcher } from "@/components/QuickSwitcher";
import { inboxCommands, sectionSearches } from "@/components/paletteCommands";
import { Kbd } from "@/components/ui/kbd";
import type { PanelTab } from "@/panel/Panel";
import { SETTINGS_GROUPS, SETTINGS_INDEX, type SettingsPane } from "@/lib/settingsNav";
import { toast } from "sonner";
import {
  checkUpdate,
  isDesktop,
  notify,
  onDesktopEvent,
  onTrayTogglePause,
  restartBackend,
  setAutostart,
  setAvailableUpdate,
  setTrayBadge,
  setTrayStatus,
} from "@/desktop";
import type { StatusChoice } from "@/types";
import { cn } from "@/lib/utils";
import { ENGINE_LOST_MS, connectionBadgeState } from "@/lib/connectionBadge";
import { UndoAutoToasts } from "@/components/UndoAuto";
import { EventAlerts } from "@/components/EventAlerts";
import { MailWatch } from "@/components/MailWatch";
import { OutlookWebRelay } from "@/components/OutlookWebRelay";
import { Tour, tourDone } from "@/components/Tour";
import { startTour } from "@/lib/tour";
import { AGENT_PANEL_ID, AgentPanel } from "@/components/AgentPanel";
import { AgentScreenProvider } from "@/lib/agentContext";

// Chargés à part : le wizard ne sert qu'au premier lancement. Les deux téléchargements
// partent dès le démarrage, pendant l'écran de chargement, pour ne jamais faire attendre.
const loadWizard = () => import("@/wizard/Wizard");
const loadPanel = () => import("@/panel/Panel");
const Wizard = lazy(() => loadWizard().then((m) => ({ default: m.Wizard })));
const Panel = lazy(() => loadPanel().then((m) => ({ default: m.Panel })));
loadPanel();
loadWizard();
// Chaque erreur affichée propose « Signaler » et sert de contexte au signalement.
installErrorCapture();

/** Nom de l'écran ouvert, joint au signalement. */
const SCREEN_LABEL: Record<PanelTab, string> = {
  morning: "Matin",
  inbox: "Discussions",
  mail: "Mails",
  meetings: "Réunions",
  calendar: "Calendrier",
  organigram: "Organigram",
  calls: "Appels",
  presence: "Présence",
  settings: "Réglages",
};

/** Ce que le sous-menu « Statut » de la zone de notification peut demander. */
const TRAY_STATUS_CHOICES: StatusChoice[] = ["available", "busy", "dnd", "brb", "away", "offline", "reset"];

function tauriWindow() {
  const w = (window as unknown as { __TAURI__?: any }).__TAURI__?.window;
  return w?.getCurrentWindow?.() ?? w?.getCurrent?.() ?? null;
}

function WindowControls() {
  const win = tauriWindow();
  const base = "flex h-full w-12 items-center justify-center text-muted-foreground transition-colors";
  return (
    <div className="flex h-full" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
      <button className={`${base} hover:bg-accent hover:text-foreground`} onClick={() => win?.minimize?.()} aria-label="Réduire">
        <Minus className="size-4" />
      </button>
      <button className={`${base} hover:bg-accent hover:text-foreground`} onClick={() => win?.toggleMaximize?.()} aria-label="Agrandir">
        <Square className="size-3.5" />
      </button>
      <button className={`${base} hover:bg-destructive hover:text-destructive-foreground`} onClick={() => win?.close?.()} aria-label="Réduire dans la barre des tâches">
        <X className="size-4" />
      </button>
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<"wizard" | "panel" | null>(null);
  const trame = useTrame();
  const [selectedTab, setPanelTab] = useState<PanelTab>("inbox");
  const presenceAvailable = trame.labs.myDay || trame.labs.reachTimes;
  const morningAvailable = trame.labs.morningBrief;
  const sectionAvailable = (tab: PanelTab) =>
    (tab !== "presence" || presenceAvailable) && (tab !== "morning" || morningAvailable);
  const panelTab = sectionAvailable(selectedTab) ? selectedTab : "inbox";
  useEffect(() => {
    if (selectedTab !== panelTab) setPanelTab(panelTab);
  }, [selectedTab, panelTab]);
  // Changer de section pendant un appel en grand le met à côté : la section demandée se voit.
  useEffect(makeRoomForSection, [panelTab]);
  const [settingsPane, setSettingsPane] = useState<SettingsPane>("general");
  const configured = view === "panel";
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentFocus, setAgentFocus] = useState(0);
  const [attachScreen, setAttachScreen] = useState(true);
  const agentButton = useRef<HTMLButtonElement>(null);
  const focusAgent = useCallback(() => {
    setAgentOpen(true);
    setAgentFocus((value) => value + 1);
  }, []);
  const openContext = useCallback(() => {
    setAttachScreen(true);
    focusAgent();
  }, [focusAgent]);
  const closeAgent = () => {
    setAgentOpen(false);
    agentButton.current?.focus();
  };

  // Une fois le moteur joint, c'est lui qui dit si le wizard a déjà été fait ; hors ligne, wizard d'abord.
  // L'activation du wizard fige le choix, pour qu'un onboarded=true reçu en cours de route ne l'interrompe pas.
  useEffect(() => {
    if (view === null && trame.connected && trame.state.onboarded) setView("panel");
  }, [view, trame.connected, trame.state.onboarded]);
  const paused = trame.state.paused;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const togglePause = async (next: boolean) => {
    const res = await trame.setPaused(next);
    if (!res.ok) toast.error(next ? "Pause impossible" : "Reprise impossible", { description: res.error });
  };
  const togglePauseRef = useRef(togglePause);
  togglePauseRef.current = togglePause;
  useEffect(() => onTrayTogglePause(() => togglePauseRef.current(!pausedRef.current)), []);
  // Pastille de l'icône de la zone de notification : les conversations à traiter, comme le
  // rail Discussions. Moteur injoignable : éteinte.
  const pending = trame.connected ? trame.attention.size : 0;
  useEffect(() => void setTrayBadge(pending), [pending]);
  // Statut Teams dans la zone de notification, comme Teams : pastille sur l'icône et
  // sous-menu « Statut ». Le choix passe par le moteur, qui le vérifie dans Teams.
  const myPresence = trame.state.myPresence;
  const canSetStatus = trame.connected && trame.state.capabilities.ownStatus;
  const trayStatusRef = useRef({ myPresence, canSetStatus, setMyStatus: trame.setMyStatus });
  trayStatusRef.current = { myPresence, canSetStatus, setMyStatus: trame.setMyStatus };
  useEffect(() => void setTrayStatus(myPresence, canSetStatus), [myPresence, canSetStatus]);
  useEffect(
    () =>
      onDesktopEvent<string>("tray-set-status", async (choice) => {
        const cur = trayStatusRef.current;
        if (!cur.canSetStatus || !TRAY_STATUS_CHOICES.includes(choice as StatusChoice)) return;
        const res = await cur.setMyStatus(choice as StatusChoice);
        if (!res.ok) {
          // Fenêtre souvent cachée : la notification Windows dit pourquoi rien n'a changé.
          toast.error("Statut non changé", { description: res.error });
          void notify("Statut non changé", res.error);
        }
        // Teams peut afficher autre chose que le choix : le menu reflète ce qu'il montre.
        const after = trayStatusRef.current;
        void setTrayStatus(res.ok ? (res.presence ?? null) : after.myPresence, after.canSetStatus);
      }),
    []
  );
  useEffect(
    () =>
      onDesktopEvent("tray-check-update", async () => {
        const res = await checkUpdate();
        if (!res.ok) return void toast.error("Recherche impossible", { description: res.error });
        setAvailableUpdate(res.update);
        if (res.update) toast.info(`Version ${res.update.version} disponible`, { description: "Installe-la depuis Réglages › Général." });
        else toast.success("Trame est à jour");
      }),
    []
  );
  // « Signaler un problème » du menu de la zone de notification : le panneau de signalement.
  useEffect(() => onDesktopEvent("tray-report-issue", () => openFeedback()), []);
  // Mise à jour au lancement (faite par l'application de bureau) : on prévient, sans rien demander.
  // Celles trouvées ensuite (toutes les 15 min) allument l'icône de mise à jour de l'en-tête (UpdateLed).
  useEffect(() => {
    const offAvailable = onDesktopEvent<string>("update-available", (version) =>
      toast.info(`Mise à jour vers la version ${version}`, { description: "Téléchargement en cours. Trame redémarrera tout seul." })
    );
    const offFailed = onDesktopEvent("update-failed", () =>
      toast.error("Mise à jour impossible", { description: "Trame continue avec la version actuelle et réessaiera au prochain lancement." })
    );
    return () => {
      offAvailable();
      offFailed();
    };
  }, []);
  // Démarrage avec Windows activé au premier onboarding seulement, jamais en relançant le wizard.
  const firstRun = useRef(true);

  // Application installée dont le moteur ne répond toujours pas après 15 s : on le dit
  // franchement au lieu de dérouler un wizard qui ne peut rien faire.
  const [engineLate, setEngineLate] = useState(false);
  useEffect(() => {
    if (!isDesktop()) return;
    const t = setTimeout(() => setEngineLate(true), 15000);
    return () => clearTimeout(t);
  }, []);
  const engineDown = engineLate && !trame.everConnected;

  const mountedAt = useRef(Date.now());
  const [booting, setBooting] = useState(true);
  useEffect(() => {
    const max = setTimeout(() => setBooting(false), 4000);
    return () => clearTimeout(max);
  }, []);
  useEffect(() => {
    if (!trame.connected) return;
    // Juste le temps que le logo s'anime, sans retenir une interface déjà prête.
    const t = setTimeout(() => setBooting(false), Math.max(0, 600 - (Date.now() - mountedAt.current)));
    return () => clearTimeout(t);
  }, [trame.connected]);

  const openSection = (tab: PanelTab) => {
    if (!sectionAvailable(tab)) return false;
    makeRoomForSection();
    if (tab === "settings" && panelTab !== "settings") setSettingsPane("general");
    setPanelTab(tab);
    return true;
  };

  // La palette s'ouvre sur place, quelle que soit la section. Dans Discussions, c'est la liste qui
  // la tient : elle y ajoute les actions de la conversation ouverte.
  const [palette, setPalette] = useState(false);
  const openPalette = () => {
    if (panelTab === "inbox") askSection({ to: "inbox", do: "palette" });
    else setPalette(true);
  };
  const ask = (request: SectionRequest) => {
    askSection(request);
    setPanelTab(request.to);
  };
  const paletteKey = useRef<() => boolean>(() => false);
  // Ctrl+1 à 7 et Ctrl+, ouvrent les sections disponibles du rail.
  const goToSection = useRef<(t: PanelTab) => boolean>(() => false);
  goToSection.current = (t) => {
    if (!configured || overlayOpen()) return false;
    return openSection(t);
  };
  paletteKey.current = () => {
    if (!configured || panelTab === "inbox" || (overlayOpen() && !palette)) return false;
    setPalette((o) => !o);
    return true;
  };
  const openConversation = (threadId: string) => {
    requestConversation(threadId);
    makeRoomForSection();
    setPanelTab("inbox");
  };

  // Alt+D bascule le thème de n'importe où, wizard compris ; le choix se règle aussi dans Réglages › Général.
  const toggleTheme = useRef(trame.toggleTheme);
  toggleTheme.current = trame.toggleTheme;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.shiftKey && (e.key === "d" || e.key === "D")) {
        e.preventDefault();
        toggleTheme.current();
      } else if (altLetter(e) === "p" && !e.defaultPrevented && configuredRef.current) {
        // Alt+P : pause ou reprise de l'agent, comme l'icône de la zone de notification.
        e.preventDefault();
        togglePauseRef.current(!pausedRef.current);
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyJ"
        && !e.defaultPrevented && !e.isComposing && !overlayOpen() && configuredRef.current) {
        e.preventDefault();
        focusAgent();
      } else if (isSwitcherKey(e) && !e.defaultPrevented && paletteKey.current()) {
        e.preventDefault();
      } else {
        const section = e.defaultPrevented ? null : sectionFromKey(e);
        if (section && goToSection.current(section)) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusAgent]);

  const configuredRef = useRef(configured);
  configuredRef.current = configured;

  // Ce que la palette Ctrl+K sait faire hors des discussions : sections, agent, affichage.
  const appCommands: PaletteCommand[] = [
    ...(morningAvailable ? [{
      id: "go:morning", group: "Aller à", label: "Matin (résumé du jour)", icon: Sun, keys: ["Ctrl", "7"],
      keywords: ["matin", "résumé", "briefing", "journée", "tâches"],
      run: () => openSection("morning"),
    }] : []),
    { id: "go:inbox", group: "Aller à", label: "Discussions", icon: MessagesSquare, keys: ["Ctrl", "1"], keywords: ["conversations", "teams"], run: () => setPanelTab("inbox") },
    { id: "go:mail", group: "Aller à", label: "Mails", icon: Mail, keys: ["Ctrl", "2"], keywords: ["outlook", "courriel", "boîte"], run: () => setPanelTab("mail") },
    { id: "go:meetings", group: "Aller à", label: "Réunions", icon: Captions, keys: ["Ctrl", "3"], keywords: ["comptes-rendus", "transcriptions"], run: () => setPanelTab("meetings") },
    { id: "go:calendar", group: "Aller à", label: "Calendrier", icon: CalendarDays, keys: ["Ctrl", "4"], keywords: ["agenda"], run: () => setPanelTab("calendar") },
    { id: "go:organigram", group: "Aller à", label: "Organigram", icon: Network, keys: ["Ctrl", "5"], keywords: ["organigramme", "entourage", "annuaire", "équipes"], run: () => setPanelTab("organigram") },
    { id: "go:calls", group: "Aller à", label: "Appels", icon: Phone, keys: ["Ctrl", "6"], keywords: ["appeler", "téléphone", "visio", "manqués", "historique"], run: () => setPanelTab("calls") },
    ...(presenceAvailable ? [{
      id: "go:presence", group: "Aller à", label: "Présence", icon: Activity,
      keywords: ["statut", "disponibilité", ...(trame.labs.myDay ? ["ma journée"] : []), ...(trame.labs.reachTimes ? ["quand joindre"] : [])],
      run: () => openSection("presence"),
    }] : []),
    { id: "go:settings", group: "Aller à", label: "Réglages", icon: Settings, keys: ["Ctrl", ","], keywords: ["paramètres", "options"], run: () => openSection("settings") },
    ...SETTINGS_GROUPS.flatMap((g) => g.panes).map((pane) => ({
      id: `settings:${pane}`, group: "Réglages", label: SETTINGS_INDEX[pane].label, icon: Settings, keywords: SETTINGS_INDEX[pane].settings, searchOnly: true,
      run: () => {
        setSettingsPane(pane);
        setPanelTab("settings");
      },
    })),
    { id: "agent:chat", group: "Agent", label: "Discuter avec l’agent", icon: MessageCircle, keys: ["Ctrl", "J"], keywords: ["question", "contexte"], run: focusAgent },
    { id: "agent:pause", group: "Agent", label: paused ? "Reprendre l'agent" : "Mettre l'agent en pause", icon: paused ? Play : Pause, keys: ["Alt", "P"], keywords: ["pause", "reprise"], run: () => void togglePause(!paused) },
    { id: "ui:theme", group: "Affichage", label: "Thème clair / sombre", icon: SunMoon, keys: ["Alt", "D"], keywords: ["mode sombre", "dark"], run: () => trame.toggleTheme() },
    { id: "ui:help", group: "Aide", label: "Raccourcis clavier", icon: Keyboard, keys: ["Ctrl", "/"], run: openShortcutsHelp },
    { id: "help:tour", group: "Aide", label: "Visite guidée de Trame", icon: Signpost, keywords: ["tour", "découvrir", "présentation", "aide", "prise en main"], run: startTour },
    { id: "help:feedback", group: "Aide", label: "Signaler un problème ou une idée", icon: MessageSquareWarning, keys: ["Ctrl", "Maj", "S"], keywords: ["bug", "issue", "suggestion", "retour"], run: () => openFeedback() },
  ];

  const railShown = configured && !booting && !engineDown;
  const noDrag = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

  return (
    <MotionConfig reducedMotion="user">
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen flex-col gap-0 overflow-hidden rounded-xl border bg-background text-foreground">
        {/* La barre de titre garde l’accès à l’agent visible dans toutes les sections. */}
        <header
          data-tauri-drag-region
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
          className="relative flex h-12 shrink-0 select-none items-center gap-2 border-b bg-sidebar pr-0"
        >
          <span className="grid w-(--rail-width) shrink-0 place-items-center">
            <Logo size={30} />
          </span>
          <div className="flex min-w-0 flex-1 basis-0 items-center">
            <span className="-ml-2 hidden text-sm font-semibold lg:inline">Trame</span>
          </div>

          {/* Au centre, comme dans Slack ou Teams : chercher et agir depuis n'importe quelle section. */}
          {railShown && (
            <button
              type="button"
              data-tour="palette"
              onClick={openPalette}
              aria-label="Rechercher ou lancer une commande"
              aria-keyshortcuts="Control+K Meta+K"
              aria-haspopup="dialog"
              style={noDrag}
              className="flex h-8 w-full max-w-md min-w-9 shrink items-center gap-2 rounded-full border bg-background px-3 text-sm text-muted-foreground transition-colors outline-none hover:border-ring/40 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
            >
              <Search className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-left">Rechercher ou lancer une commande</span>
              <span className="hidden shrink-0 items-center gap-0.5 md:flex" aria-hidden><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span>
            </button>
          )}

          <div className="flex min-w-fit flex-1 basis-0 items-center justify-end gap-1.5" style={noDrag}>
            <ConnectionBadge connected={trame.connected} demo={trame.demoMode} lost={trame.everConnected} />
            {!railShown && <UpdateLed />}
            {railShown && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button ref={agentButton} size="sm" variant="outline" className="rounded-full aria-expanded:border-primary/40 aria-expanded:bg-primary/10 aria-expanded:text-link" aria-expanded={agentOpen}
                    aria-controls={agentOpen ? AGENT_PANEL_ID : undefined} aria-keyshortcuts="Control+J Meta+J"
                    aria-label="Discuter avec l’agent"
                    onClick={agentOpen ? closeAgent : focusAgent}>
                    <MessageCircle className="size-4" aria-hidden />
                    <span className="lg:hidden">Agent</span>
                    <span className="hidden lg:inline">Discuter avec l’agent</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="flex items-center gap-2">Discuter avec l’agent <span className="flex gap-0.5"><Kbd>Ctrl</Kbd><Kbd>J</Kbd></span></TooltipContent>
              </Tooltip>
            )}
          </div>

          <WindowControls />
        </header>

        <AgentScreenProvider open={openContext} visible={agentOpen && railShown}>
        <main className="relative flex min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait">
            {booting ? (
              <Splash key="splash" connected={trame.connected} />
            ) : engineDown ? (
              <EngineDown key="down" />
            ) : (
              <motion.div key="app" className="flex h-full min-w-0 flex-1" initial={{ opacity: 0, scale: 0.99 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3 }}>
                {configured && <MailWatch trame={trame} />}
                <EventAlerts trame={trame} />
                {railShown && (
                  <AppRail
                    trame={trame}
                    tab={panelTab}
                    onTab={openSection}
                    isSectionAvailable={sectionAvailable}
                  />
                )}
                <div className="relative flex h-full min-w-0 flex-1">
                {/* isolate : les en-têtes collants de la section restent sous l'appel affiché en grand. */}
                <div className="isolate h-full min-w-0 flex-1">
                <Suspense fallback={null}>
                  {configured ? (
                    <Panel
                      trame={trame}
                      tab={panelTab}
                      settingsPane={settingsPane}
                      onSettingsPaneChange={setSettingsPane}
                      onGoogleCalendarSettings={() => {
                        setSettingsPane("googleCalendar");
                        setPanelTab("settings");
                      }}
                      appCommands={appCommands}
                      onSection={setPanelTab}
                      onOpenConversation={openConversation}
                      onOpenMail={(conversationId) => {
                        requestMail(conversationId);
                        setPanelTab("mail");
                      }}
                      onOpenCalendar={() => setPanelTab("calendar")}
                      onRestartSetup={() => {
                        firstRun.current = false;
                        setPanelTab("inbox");
                        setView("wizard");
                      }}
                    />
                  ) : <Wizard trame={trame} onStart={() => setView((v) => v ?? "wizard")} onFinish={() => {
                    setView("panel");
                    if (!firstRun.current) return;
                    setAutostart(true);
                    // Premier lancement : la visite guidée, une seule fois par poste.
                    if (!tourDone()) startTour();
                  }} />}
                </Suspense>
                </div>
                {configured && <CallStage trame={trame} />}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {configured && <AgentPanel trame={trame} tab={panelTab} open={agentOpen && railShown} focusRequest={agentFocus}
            attach={attachScreen} onAttach={setAttachScreen} onClose={closeAgent} />}
        </main>
        </AgentScreenProvider>
      </div>
      <TeamsWebRelay />
      {configured && <CallOverlay trame={trame} />}
      <OutlookWebRelay />
      <WhatsNew />
      {configured && (
        <QuickSwitcher
          open={palette && panelTab !== "inbox"}
          onOpenChange={setPalette}
          items={palette ? paletteOrder(trame.state.watchlist, trame.state.favorites, trame.state.archived) : []}
          commands={[...appCommands.filter((c) => c.group !== "Aide"), ...inboxCommands(ask), ...appCommands.filter((c) => c.group === "Aide")]}
          searches={sectionSearches(ask)}
          attention={(c) => trame.attention.has(c.threadId)}
          favorite={(c) => trame.state.favorites.includes(c.threadId)}
          onPick={openConversation}
        />
      )}
      {/* À côté du rail quand il est là (sa largeur change à 1024 px), jamais sur la zone de saisie. */}
      <Toaster offset={{ bottom: 16, left: railShown ? "calc(var(--rail-width) + 0.5rem)" : 16 }} />
      <UndoAutoToasts trame={trame} />
      <ShortcutsHelp morningAvailable={morningAvailable} />
      <Tour ready={railShown} onTab={setPanelTab} />
      <FeedbackDialog trame={trame} screen={configured ? SCREEN_LABEL[panelTab] ?? panelTab : "Assistant de démarrage"} />
    </TooltipProvider>
    </MotionConfig>
  );
}

/**
 * Rien quand tout va bien : l'en-tête ne parle de la connexion que si elle manque.
 * « Hors ligne » quand le moteur a été joint puis perdu (avant la première connexion,
 * le démarrage et l'écran « moteur injoignable » s'en chargent) ; « Données d'exemple »
 * en démo navigateur. Teams déconnecté ou modifié a son propre bandeau dans le panneau.
 */
function ConnectionBadge({ connected, demo, lost }: { connected: boolean; demo: boolean; lost: boolean }) {
  // Moteur perdu depuis plus de 15 s (plantage, arrêt) : la reconnexion seule ne le
  // ramènera pas, le badge devient un bouton qui le relance.
  const [lostLate, setLostLate] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    setLostLate(false);
    if (connected || !lost || !isDesktop()) return;
    const t = setTimeout(() => setLostLate(true), ENGINE_LOST_MS);
    return () => clearTimeout(t);
  }, [connected, lost]);
  const retry = async () => {
    setRetrying(true);
    await restartBackend();
    // Le moteur met quelques secondes à démarrer ; la connexion fera disparaître le badge.
    setTimeout(() => setRetrying(false), 12000);
  };
  const badge = connectionBadgeState(connected, demo, lost, lostLate);
  const state = badge === "stalled" ? "offline" : badge;
  const stalled = badge === "stalled";
  const Tag = stalled ? "button" : "div";
  return (
    <AnimatePresence initial={false}>
      {state && (
        <motion.div
          key={state}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.2 }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Tag
                role={stalled ? undefined : "status"}
                tabIndex={0}
                {...(stalled ? { type: "button" as const, disabled: retrying, onClick: retry } : {})}
                className={cn(
                  "flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  state === "offline" ? "bg-destructive/10 text-destructive" : "bg-secondary text-muted-foreground",
                  stalled && "cursor-pointer hover:bg-destructive/20 disabled:cursor-default disabled:opacity-70"
                )}
              >
                {retrying && stalled ? <Loader2 className="size-3.5 animate-spin" /> : state === "offline" ? <WifiOff className="size-3.5" /> : <FlaskConical className="size-3.5" />}
                {/* Sous 1024 px, l'en-tête n'a pas la place : icône seule, libellé en infobulle et pour les lecteurs d'écran. */}
                <span className="sr-only lg:not-sr-only">
                  {stalled ? (retrying ? "Redémarrage…" : "Relancer le moteur") : state === "offline" ? "Hors ligne" : "Données d'exemple"}
                </span>
              </Tag>
            </TooltipTrigger>
            <TooltipContent>
              {stalled
                ? "Le moteur de Trame ne répond plus : clique pour le relancer"
                : state === "offline"
                  ? "Moteur injoignable : reconnexion en cours"
                  : "Moteur injoignable : données d'exemple"}
            </TooltipContent>
          </Tooltip>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function EngineDown() {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await restartBackend();
    // Le moteur met quelques secondes à démarrer ; la connexion fermera cet écran.
    setTimeout(() => setRetrying(false), 12000);
  };
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <Logo size={56} />
      <h1 className="text-2xl font-semibold tracking-tight">Le moteur de Trame ne démarre pas</h1>
      <p className="max-w-md text-balance text-muted-foreground">
        Sans lui, Trame ne peut ni lire Teams ni préparer de réponse. Le détail de l'erreur est dans le fichier
        <span className="mx-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">%APPDATA%\Trame\backend.log</span>.
      </p>
      <Button className="mt-2 h-11 rounded-full px-8" disabled={retrying} onClick={retry}>
        {retrying ? <><Loader2 className="size-4 animate-spin" /> Redémarrage…</> : "Relancer le moteur"}
      </Button>
    </motion.div>
  );
}

function Splash({ connected }: { connected: boolean }) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    // Le moteur peut mettre plusieurs secondes à démarrer : « hors ligne » seulement s'il tarde vraiment.
    const t = setTimeout(() => setWaited(true), 12000);
    return () => clearTimeout(t);
  }, []);
  const status = connected ? "ok" : waited ? "offline" : "boot";
  return (
    <motion.div
      className="absolute inset-0 flex flex-col items-center justify-center gap-5"
      exit={{ opacity: 0, scale: 1.03 }}
      transition={{ duration: 0.35 }}
    >
      <Logo size={96} animated />
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1.25, duration: 0.4 }}
        className="flex flex-col items-center gap-1"
      >
        <span className="text-2xl font-semibold tracking-tight">Trame</span>
        <span className="text-sm text-muted-foreground">la trame de tes conversations</span>
      </motion.div>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 1.5 }}
        className="h-5 text-xs text-muted-foreground"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={status}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="flex items-center gap-1.5"
          >
            {status === "boot" && <><Loader2 className="size-3.5 animate-spin" /> Démarrage du moteur…</>}
            {status === "ok" && <><Check className="size-3.5 text-success" strokeWidth={3} /> Connecté</>}
            {status === "offline" && <><WifiOff className="size-3.5" /> Mode hors ligne</>}
          </motion.span>
        </AnimatePresence>
      </motion.div>
    </motion.div>
  );
}
