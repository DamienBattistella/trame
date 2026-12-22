import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PaletteCommand } from "@/lib/commandPalette";
import { startTour } from "@/lib/tour";
import type { SectionKey } from "@/lib/shortcuts";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import { Brain, Compass, HeartPulse, AlertTriangle, BellRing, BookOpenText, ClipboardList, CalendarDays, Check, Fingerprint, GitBranch, History, Loader2, MoreHorizontal, Network, RotateCcw, Pencil, Plus, Send, Settings2, ShieldCheck, MessagesSquare, Activity, FlaskConical, Plug, Puzzle, SlidersHorizontal, Trash2, Workflow, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { GithubLogo } from "@/brands";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { REPORT_FORMAT_EXAMPLE, REPORT_FORMAT_MAX, reportFormatChange } from "@/lib/reportFormat";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { BrainChoice } from "@/components/BrainConnect";
import { ConversationList, ConversationMeta } from "@/components/ConversationList";
import type { BriefTarget } from "@/components/BriefSheet";

const BriefSheet = lazy(() => import("@/components/BriefSheet").then((m) => ({ default: m.BriefSheet })));
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GithubConnect } from "@/components/GithubConnect";
import { GoogleCalendarSettings } from "@/components/GoogleCalendarSettings";
import { RepoCombobox } from "@/components/RepoCombobox";
import { EntourageSection } from "@/components/EntourageSection";
import { SoulSettings } from "@/components/SoulSettings";
import { UpdateFrequencyRow, UpdatesRow } from "@/components/UpdatesRow";
import { DiagnosticRow } from "@/components/DiagnosticRow";
import { ConversationSheet } from "@/components/ConversationSheet";
import { LogExportButtons } from "@/components/LogExportButtons";
import { ActivityLog } from "@/components/ActivityLog";
import { McpSettings } from "@/components/McpSettings";
import { SkillsSettings } from "@/components/SkillsSettings";
import { LabsSettings } from "@/components/LabsSettings";
import { AutomationsSettings } from "@/components/AutomationsSettings";
import { PresencePage } from "@/components/PresencePage";
import { forgetReachTimes } from "@/components/ThreadPresence";
import { ConnectionsSettings } from "@/components/ConnectionsSettings";
import { TeamsCheckBanner } from "@/components/TeamsCheck";
import { ChangelogRow } from "@/components/Changelog";
import { ListSearch } from "@/components/ListSearch";
import { NativeSelect } from "@/components/ui/select";
import { ModelPicker } from "@/components/ModelPicker";
import { Inbox } from "@/components/Inbox";
import { Meetings } from "@/components/Meetings";
import { Calls } from "@/components/Calls";
import { Calendar } from "@/components/Calendar";
import { MailBox } from "@/components/MailBox";
import { MorningBrief } from "@/components/MorningBrief";
import { AutoToggle, CountBadge, GroupList, InitialsAvatar, SectionLabel, Segment, pop, shake, spring } from "@/components/kit";
import { BranchIcon } from "@/icons";
import { SETTINGS_GROUPS, SETTINGS_INDEX, searchSettings, type SettingsPane } from "@/lib/settingsNav";
import { cn } from "@/lib/utils";
import { mergeSettings, Result, Trame } from "@/api";
import { HealthPane } from "@/components/HealthPane";
import { autostartEnabled, isDesktop, notify, setAutostart } from "@/desktop";
import { type NotifyScope } from "@/lib/notifyPrefs";
import { DraftItem, RepoAnswer, Settings, SettingsPatch, Surface, NotificationSound, UpdateNotificationSound, Theme, WatchEntity } from "@/types";


type OpenBrief = (t: BriefTarget) => void;

const MotionCard = motion.create(Card);

/** Point d'entrée du brief ; grisé avec explication quand la fonction est coupée. */
function ContextButton({ trame, target, onBrief, compact }: { trame: Trame; target: BriefTarget; onBrief: OpenBrief; compact?: boolean }) {
  const enabled = trame.briefPrefs.enabled;
  const button = compact ? (
    <Button variant="ghost" size="icon" className="size-8 rounded-full" disabled={!enabled} aria-label="Résumé" onClick={() => onBrief(target)}>
      <BookOpenText className="size-4" />
    </Button>
  ) : (
    <Button variant="secondary" className="rounded-full" disabled={!enabled} onClick={() => onBrief(target)}>
      <BookOpenText className="size-4" /> Résumé
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* span : un bouton désactivé ne déclenche pas l'infobulle */}
        <span className="inline-flex">{button}</span>
      </TooltipTrigger>
      <TooltipContent>
        {enabled ? "Résumé de la conversation et liens GitHub" : "Résumé désactivé dans les réglages"}
      </TooltipContent>
    </Tooltip>
  );
}

export type PanelTab = SectionKey;

export function Panel({
  trame,
  tab,
  settingsPane,
  onSettingsPaneChange,
  appCommands,
  onRestartSetup,
  onOpenConversation,
  onOpenMail,
  onOpenCalendar,
  onGoogleCalendarSettings,
  onSection,
}: {
  trame: Trame;
  tab: PanelTab;
  settingsPane: SettingsPane;
  onSettingsPaneChange: (pane: SettingsPane) => void;
  /** Commandes de l'application pour la palette Ctrl+K des discussions. */
  appCommands?: PaletteCommand[];
  onRestartSetup: () => void;
  /** Ouvre une conversation de la liste dans Discussions, depuis une autre section. */
  onOpenConversation: (threadId: string) => void;
  onOpenMail: (conversationId: string) => void;
  onOpenCalendar: () => void;
  onGoogleCalendarSettings: () => void;
  onSection: (tab: PanelTab) => void;
}) {
  const { state } = trame;
  const [briefFor, setBriefFor] = useState<BriefTarget | null>(null);
  // Le brief n'est chargé qu'à la première ouverture, puis reste monté pour ses animations.
  const [briefUsed, setBriefUsed] = useState(false);
  useEffect(() => {
    if (briefFor) setBriefUsed(true);
  }, [briefFor]);

  return (
    <div
      className={cn(
        "mx-auto flex h-full flex-col overflow-hidden",
        tab === "inbox" || tab === "mail"
          ? "w-full"
          : cn("w-full px-4 pt-5 sm:px-6 xl:px-8", tab !== "calendar" && "max-w-[100rem]")
      )}
    >
      <AnimatePresence initial={false}>
        {state.paused && (
          <motion.div
            key="paused"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="shrink-0 overflow-hidden"
          >
            <div className={cn("mb-4 flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-2 text-sm", tab === "mail" && "mx-3 mt-3 mb-0")}>
              <AlertTriangle className="size-4 text-warning" /> Trame est en pause : aucun message n'est lu.
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-7"
                onClick={async () => {
                  const res = await trame.setPaused(false);
                  if (!res.ok) toast.error("Reprise impossible", { description: res.error });
                }}
              >
                Reprendre
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {!trame.connected && !trame.demoMode && (
          <motion.div
            key="offline"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="shrink-0 overflow-hidden"
          >
            <div role="status" className={cn("mb-4 flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm", tab === "mail" && "mx-3 mt-3 mb-0")}>
              <Loader2 className="size-4 animate-spin text-destructive" /> Moteur injoignable. Reconnexion… Rien ne peut partir pour l'instant.
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-h-0 flex-1 flex-col">

        {/* Une section à la fois, choisie dans le rail (App) ; les autres ne sont pas montées. */}
        {tab === "morning" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <MorningBrief
              trame={trame}
              onOpenConversation={onOpenConversation}
              onOpenMail={onOpenMail}
              onOpenCalendar={onOpenCalendar}
            />
          </div>
        )}
        {tab === "inbox" && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <Inbox trame={trame} onBrief={setBriefFor} appCommands={appCommands} onSection={onSection} />
          </div>
        )}
        {tab === "mail" && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <MailBox trame={trame} />
          </div>
        )}
        {tab === "meetings" && (
          <div className="flex-1 overflow-auto">
            <Meetings trame={trame} />
          </div>
        )}
        {tab === "calendar" && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <Calendar trame={trame} onOpenConversation={onOpenConversation} onGoogleSettings={onGoogleCalendarSettings} />
          </div>
        )}
        {tab === "organigram" && (
          <ScrollArea className="min-h-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
            <div className="pr-3 pb-6">
              <EntourageSection trame={trame} />
            </div>
          </ScrollArea>
        )}
        {tab === "calls" && (
          <div className="min-h-0 flex-1 overflow-auto">
            <Calls trame={trame} onOpenConversation={onOpenConversation} />
          </div>
        )}
        {tab === "presence" && <PresencePage trame={trame} />}
        {tab === "settings" && (
          <div className="min-h-0 flex-1">
            <SettingsView trame={trame} pane={settingsPane} onPaneChange={onSettingsPaneChange} onRestartSetup={onRestartSetup} onBrief={setBriefFor} />
          </div>
        )}
      </div>
      {briefUsed && (
        <Suspense fallback={null}>
          <BriefSheet trame={trame} target={briefFor} onClose={() => setBriefFor(null)} />
        </Suspense>
      )}
    </div>
  );
}

function Watchlist({ trame, onBrief }: { trame: Trame; onBrief: OpenBrief }) {
  const [open, setOpen] = useState<WatchEntity | null>(null);
  const report = (what: string) => (res: Result) => {
    if (!res.ok) toast.error(what, { description: `${res.error} Rien n'a été modifié.` });
  };
  return (
    <div className="flex flex-col gap-3">
      <ConversationList
        attention={trame.attention}
        items={trame.state.watchlist}
        sort={trame.conversationSort}
        onSortChange={trame.setConversationSort}
        onRefresh={() =>
          trame.refreshConversations().then((res) => {
            if (!res.ok) toast.error("Actualisation impossible", { description: res.error });
            else toast.success(`${res.count} conversation${res.count > 1 ? "s" : ""} dans Teams`);
          })
        }
        className="h-[max(16rem,calc(100dvh-15rem))]"
        renderRow={(c) => (
          <div className="group flex min-h-14 items-center gap-3 px-4 py-2">
            <button
              type="button"
              onClick={() => setOpen(c)}
              title="Ouvrir la conversation"
              className="-my-1 -ml-1 flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 pl-1 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <InitialsAvatar name={c.displayName} presence={c.presence} className="size-8" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn("truncate transition-colors duration-200", trame.attention.has(c.threadId) && "font-semibold text-foreground")}>{c.displayName}</span>
                {c.namedPeople.length > 0 && (
                  <span className="truncate text-xs text-muted-foreground">réagit à {c.namedPeople.join(", ")}</span>
                )}
              </span>
            </button>
            <span className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <ContextButton trame={trame} onBrief={onBrief} compact target={{ threadId: c.threadId, displayName: c.displayName }} />
            </span>
            <span className="flex w-16 justify-end">
              <ConversationMeta c={c} attention={trame.attention.has(c.threadId)} />
            </span>
            <AutoToggle
              name={c.displayName}
              mode={c.mode}
              onChange={(v) => trame.setAuto(c.threadId, v === "auto").then(report(`Impossible de changer le mode de « ${c.displayName} »`))}
            />
          </div>
        )}
      />
      <ConversationSheet key={open?.threadId ?? "none"} trame={trame} conversation={open} onClose={() => setOpen(null)} />
    </div>
  );
}

type Section = "brain" | "github" | "automations" | "safety" | "brief" | "followUps" | "meetingBrief" | "archive" | "telemetry" | "mcp" | "labs" | "mailSignature";
type SaveState = "idle" | "saving" | "saved";

const COUNTDOWNS = [0, 3, 5, 10];
const BRIEF_DEPTHS = [20, 30, 50];
// Délai avant de proposer une relance, en heures ouvrées.
const FOLLOW_UP_DELAYS = [4, 24, 48];
const BRIEF_LEADS = [30, 60, 120];

/** Libellé de section + pastille d'état d'enregistrement (en cours → coche). */
function SaveIndicator({ state }: { state: SaveState }) {
  return (
    <span className="grid size-4 place-items-center">
        <AnimatePresence mode="popLayout" initial={false}>
          {state === "saving" && (
            <motion.span key="saving" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            </motion.span>
          )}
          {state === "saved" && (
            <motion.span
              key="saved"
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0, opacity: 0 }}
              transition={pop}
              className="grid size-4 place-items-center rounded-full bg-success text-success-foreground"
              aria-label="Enregistré"
            >
              <Check className="size-2.5" strokeWidth={3.5} />
            </motion.span>
          )}
        </AnimatePresence>
    </span>
  );
}

type SettingsPaneContent = {
  id: SettingsPane;
  icon: React.ElementType;
  desc: string;
  state?: SaveState;
  wide?: boolean;
  body: React.ReactNode;
};

function SettingsView({ trame, pane, onPaneChange, onRestartSetup, onBrief }: {
  trame: Trame;
  pane: SettingsPane;
  onPaneChange: (pane: SettingsPane) => void;
  onRestartSetup: () => void;
  onBrief: OpenBrief;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [copilotSetupCount, setCopilotSetupCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [signatureDraft, setSignatureDraft] = useState<string | null>(null);
  // Réglages › MCP › Assistants : les discussions et réunions déjà connues, pour choisir une portée.
  const { watchlist } = trame.state;
  const { knownMeetings } = trame;
  const scopeSources = useMemo(() => ({
    conversations: watchlist.map((w) => ({ id: w.threadId, label: w.displayName })),
    loadMeetings: async () => {
      const r = await knownMeetings();
      return r.ok ? r.meetings.map((m) => ({ id: m.meetingId, label: m.title, detail: m.date ?? "" })) : null;
    },
  }), [watchlist, knownMeetings]);
  const [save, setSave] = useState<Record<Section, SaveState>>({ brain: "idle", github: "idle", automations: "idle", safety: "idle", brief: "idle", followUps: "idle", meetingBrief: "idle", archive: "idle", telemetry: "idle", mcp: "idle", labs: "idle", mailSignature: "idle" });
  const seq = useRef<Record<Section, number>>({ brain: 0, github: 0, automations: 0, safety: 0, brief: 0, followUps: 0, meetingBrief: 0, archive: 0, telemetry: 0, mcp: 0, labs: 0, mailSignature: 0 });
  const timers = useRef<Partial<Record<Section, ReturnType<typeof setTimeout>>>>({});
  const brainCtl = useAnimationControls();
  const githubCtl = useAnimationControls();
  const automationsCtl = useAnimationControls();
  const safetyCtl = useAnimationControls();
  const briefCtl = useAnimationControls();
  const followUpsCtl = useAnimationControls();
  const meetingBriefCtl = useAnimationControls();
  const archiveCtl = useAnimationControls();
  const telemetryCtl = useAnimationControls();
  const mcpCtl = useAnimationControls();
  const labsCtl = useAnimationControls();
  const signatureCtl = useAnimationControls();
  const ctl = { brain: brainCtl, github: githubCtl, automations: automationsCtl, safety: safetyCtl, brief: briefCtl, followUps: followUpsCtl, meetingBrief: meetingBriefCtl, archive: archiveCtl, telemetry: telemetryCtl, mcp: mcpCtl, labs: labsCtl, mailSignature: signatureCtl };

  const load = async () => {
    setLoadError(null);
    const res = await trame.getSettings();
    if (res.ok) setSettings(res.settings);
    else setLoadError(res.error);
  };
  useEffect(() => {
    load();
  }, [trame.connected]);
  useEffect(() => () => Object.values(timers.current).forEach((t) => t && clearTimeout(t)), []);

  const mark = (section: Section, v: SaveState) => setSave((s) => ({ ...s, [section]: v }));

  /** Optimiste : on applique tout de suite, on annule si le moteur refuse. */
  const update = async (section: Section, patch: SettingsPatch) => {
    if (!settings) return false;
    // Only the patched keys move: a late answer or rollback for one section must not
    // undo another section saved in the meantime.
    const keys = Object.keys(patch) as (keyof Settings)[];
    const slice = (from: Settings, onto: Settings): Settings => {
      const out = { ...onto } as Record<keyof Settings, unknown>;
      for (const k of keys) out[k] = from[k];
      return out as Settings;
    };
    const prev = settings;
    setSettings((cur) => (cur ? mergeSettings(cur, patch) : cur));
    const n = ++seq.current[section];
    if (timers.current[section]) clearTimeout(timers.current[section]);
    mark(section, "saving");
    const res = await trame.updateSettings(patch);
    if (res.ok && patch.labs?.reachTimes === false) forgetReachTimes();
    if (n !== seq.current[section]) return false;
    if (!res.ok) {
      setSettings((cur) => (cur ? slice(prev, cur) : cur));
      mark(section, "idle");
      ctl[section].start(shake);
      toast.error("Réglage non enregistré", { description: `${res.error} Ton ancien réglage est conservé.` });
      return false;
    }
    setSettings((cur) => (cur ? slice(res.settings, cur) : res.settings));
    mark(section, "saved");
    timers.current[section] = setTimeout(() => mark(section, "idle"), 1600);
    return true;
  };

  const settingsStatus = !settings && (
    <div className="flex max-w-xl flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
      {loadError ? (
        <>
          <span>Impossible de charger les réglages. {loadError}</span>
          <Button variant="outline" size="sm" className="rounded-full" onClick={load}>
            Réessayer
          </Button>
        </>
      ) : (
        <span className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Chargement des réglages…
        </span>
      )}
    </div>
  );

  const journals: SettingsPaneContent = {
    id: "telemetry",
    wide: true,
    icon: Activity,
    desc: "Consulte l’activité de Trame et règle l’export des journaux et des traces.",
    state: save.telemetry,
    body: (
      <>
        <ActivityLog logs={trame.state.logs} trame={trame} />
        <motion.div animate={telemetryCtl} className="max-w-3xl">
          <SectionLabel>Paramètres d’export</SectionLabel>
          {settings ? (
            <TelemetrySettingsBody
              trame={trame}
              value={settings.telemetry}
              onChange={(telemetry) => update("telemetry", { telemetry: { ...settings.telemetry, ...telemetry } })}
            />
          ) : settingsStatus}
        </motion.div>
      </>
    ),
  };

  if (!settings) {
    const general: SettingsPaneContent = {
      id: "general",
      icon: Settings2,
      desc: "Apparence, notifications, mails et mises à jour.",
      body: settingsStatus,
    };
    return <SettingsLayout panes={[general, journals]} pane={pane} onPaneChange={onPaneChange} />;
  }

  const { github, safety, brief, followUps, meetingBrief } = settings;
  const signature = signatureDraft ?? settings.ui.mailSignature;
  const countdowns = Array.from(new Set([...COUNTDOWNS, safety.countdownSeconds])).sort((a, b) => a - b);
  const depths = Array.from(new Set([...BRIEF_DEPTHS, brief.lastMessages])).sort((a, b) => a - b);
  const delays = Array.from(new Set([...FOLLOW_UP_DELAYS, followUps.delayHours])).sort((a, b) => a - b);
  const leads = Array.from(new Set([...BRIEF_LEADS, meetingBrief.leadMinutes])).sort((a, b) => a - b);

  // wide : un volet fait d'une liste prend toute la largeur ; les autres, des réglages à lire, gardent une colonne de lecture.
  const panes: SettingsPaneContent[] = [
    {
      id: "general",
      icon: Settings2,
      desc: "Apparence, notifications, mails et mises à jour.",
      body: (
      <div className="flex flex-col gap-6">
        <TeamsCheckBanner check={trame.state.teamsCheck} />
        <GroupList>
          <ThemeRow value={trame.theme} onChange={trame.setTheme} />
          <AutostartRow />
        </GroupList>
        <div>
          <SectionLabel>Notifications</SectionLabel>
          <GroupList>
            <NotificationsRows trame={trame} />
            <ToggleRow
              label="Me rappeler les événements du calendrier"
              hint="15 minutes avant, puis à l'heure où l'événement commence."
              checked={trame.eventAlerts}
              onChange={(on) => void trame.setEventAlerts(on)}
            />
            <ToggleRow
              label="Me prévenir des nouveaux mails"
              hint="Pour les nouveaux mails non lus de la boîte Prioritaire."
              checked={trame.mailWatch}
              onChange={trame.setMailWatch}
            />
          </GroupList>
        </div>
        <div>
          <SectionLabel>Mails</SectionLabel>
          <GroupList>
            <ToggleRow
              label="Répondre sur Teams avec mes mails"
              hint="Recherche dans Outlook les mails utiles aux brouillons de réponse Teams."
              checked={trame.mailKnowledge}
              onChange={trame.setMailKnowledge}
            />
            <motion.div animate={signatureCtl} className="flex flex-col gap-2 px-4 py-3">
              <Label htmlFor="mail-signature">Signature Outlook</Label>
              <p id="mail-signature-hint" className="text-xs text-muted-foreground">
                Trame ajoute ce texte sous les réponses et les transferts, avant la signature et les citations fournies par Outlook.
                Laisse le champ vide pour désactiver la signature de Trame.
              </p>
              <Textarea
                id="mail-signature"
                aria-describedby="mail-signature-hint"
                rows={4}
                value={signature}
                onChange={(event) => setSignatureDraft(event.target.value)}
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={signature === settings.ui.mailSignature || save.mailSignature === "saving"}
                  onClick={async () => {
                    if (await update("mailSignature", { ui: { mailSignature: signature.trim() ? signature : "" } })) {
                      setSignatureDraft((current) => current === signature ? null : current);
                    }
                  }}
                >
                  {save.mailSignature === "saving" ? "Enregistrement…" : "Enregistrer la signature"}
                </Button>
                {save.mailSignature === "saved" && <SaveIndicator state="saved" />}
              </div>
            </motion.div>
          </GroupList>
        </div>
        <div>
          <SectionLabel>Mises à jour</SectionLabel>
          <GroupList>
            <UpdatesRow checkMinutes={trame.updateCheckMinutes} />
            <UpdateFrequencyRow value={trame.updateCheckMinutes} onChange={trame.setUpdateCheckMinutes} />
            <ChangelogRow />
          </GroupList>
        </div>
      </div>
      ),
    },
    {
      id: "connections",
      icon: Network,
      desc: "Sessions Microsoft (Teams, Outlook, SharePoint, Clarity), API Teams web et diagnostic.",
      body: <ConnectionsSettings trame={trame} remoteServers={settings.mcp.remoteServers} onOpenMcp={() => onPaneChange("mcp")} />,
    },
    {
      id: "googleCalendar",
      icon: CalendarDays,
      desc: "Connecte ton agenda Google pour l’afficher dans le calendrier de Trame.",
      body: <GoogleCalendarSettings trame={trame} />,
    },
    {
      id: "health",
      wide: true,
      icon: HeartPulse,
      desc: "L'état de Trame en un coup d'œil : Teams, page Teams, file d'envoi, cerveau, veille, espace disque.",
      body: <HealthPane trame={trame} />,
    },
    {
      id: "brain",
      icon: Brain,
      desc: "Qui rédige tes réponses, et son état de connexion.",
      state: save.brain,
      body: (
      <motion.div animate={brainCtl} className="flex flex-col gap-6">
        <BrainChoice
          trame={trame}
          value={settings.brain}
          onChange={(brain) => brain !== settings.brain && update("brain", { brain })}
          onCopilotChanged={() => setCopilotSetupCount((count) => count + 1)}
          size="md"
        />
        <div>
          <SectionLabel>Modèle et effort</SectionLabel>
          <ModelPicker
            brain={settings.brain}
            copilotConnection={`${trame.connected}:${trame.githubStatus?.loggedIn}:${trame.githubStatus?.account ?? ""}:${copilotSetupCount}`}
            value={settings.models}
            onChange={(models) => update("brain", { models: { ...settings.models, ...models } })}
          />
        </div>
      </motion.div>
      ),
    },
    {
      id: "persona",
      wide: true,
      icon: Fingerprint,
      desc: "Ton SOUL.md : ce que Trame en lit, ce qu'il apprend tout seul de tes réponses, et l'historique de tout ce qui change.",
      body: <SoulSettings trame={trame} />,
    },
    {
      id: "conversations",
      wide: true,
      icon: MessagesSquare,
      desc: "Quelles conversations Trame suit, qui envoie (toi ou Trame), et quand elles s'archivent.",
      state: save.archive,
      body: (
        <div className="flex flex-col gap-6">
          <motion.div animate={archiveCtl} className="max-w-3xl">
            <ArchiveSettingsBody trame={trame} value={settings.archive} onChange={(archive) => update("archive", { archive: { ...settings.archive, ...archive } })} />
          </motion.div>
          <Watchlist trame={trame} onBrief={onBrief} />
        </div>
      ),
    },
    {
      id: "github",
      icon: GitBranch,
      desc: "Retrouver les PR et issues dont on te parle, et publier un compte-rendu en pull request.",
      state: save.github,
      body: (
      <motion.div animate={githubCtl}>
        <GithubConnect trame={trame} />
        <AnimatePresence initial={false}>
          {trame.githubStatus?.loggedIn && (
            <motion.div
              key="github-options"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <GroupList className="mt-3">
                <ToggleRow
                  label="Consulter GitHub pour les réponses"
                  checked={github.enabled}
                  onChange={(enabled) => update("github", { github: { ...github, enabled } })}
                />
                <ToggleRow
                  label="Chercher dans tous mes dépôts"
                  hint="Les tiens, ceux de tes organisations et ceux partagés avec toi. Sinon, seulement la liste ci-dessous."
                  checked={github.allRepos}
                  disabled={!github.enabled}
                  onChange={(allRepos) => update("github", { github: { ...github, allRepos } })}
                />
                <AnimatePresence initial={false}>
                  {github.enabled && !github.allRepos && (
                    <motion.div
                      key="github-read-repos"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <RepoAllowlist
                        label="Dépôts lus"
                        repos={github.reposAllowlist}
                        onChange={(repos) => update("github", { github: { ...github, reposAllowlist: repos } })}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
                <ToggleRow
                  label="Répondre avec la documentation et le code des dépôts"
                  hint="Trame choisit les dépôts et les fichiers utiles à la question, les lit et s'appuie dessus. Lecture seule."
                  checked={github.knowledge}
                  disabled={!github.enabled}
                  onChange={(knowledge) => update("github", { github: { ...github, knowledge } })}
                />
                {github.enabled && <AskRepos trame={trame} />}
                <div className="px-4 py-2.5 text-xs text-muted-foreground">Consulté seulement quand le message le justifie.</div>
              </GroupList>

              <div className="mt-4">
                <SectionLabel>Publier un compte-rendu</SectionLabel>
              </div>
              <GroupList className="mt-1">
                <ToggleRow
                  label="Autoriser Trame à ouvrir des pull requests"
                  hint="Coupé : Trame ne fait que lire GitHub. Le bouton « Publier » reste désactivé."
                  checked={github.write.enabled}
                  onChange={(enabled) => update("github", { github: { ...github, write: { ...github.write, enabled } } })}
                />
                <AnimatePresence initial={false}>
                  {github.write.enabled && (
                    <motion.div
                      key="github-write-options"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="divide-y divide-border overflow-hidden"
                    >
                      <ToggleRow
                        label="Publier dans tous mes dépôts accessibles"
                        hint="Sinon, seulement les dépôts de la liste ci-dessous."
                        checked={github.write.allRepos}
                        onChange={(allRepos) => update("github", { github: { ...github, write: { ...github.write, allRepos } } })}
                      />
                      <RepoAllowlist
                        repos={github.write.reposAllowlist}
                        onChange={(repos) => update("github", { github: { ...github, write: { ...github.write, reposAllowlist: repos } } })}
                      />
                      <DefaultReportRepo
                        trame={trame}
                        value={github.write.defaultRepo}
                        allowlist={github.write.allRepos ? null : github.write.reposAllowlist}
                        onChange={(defaultRepo) => {
                          const list = github.write.reposAllowlist;
                          // En mode liste, choisir un dépôt par défaut l'autorise aussi (sinon il serait ignoré).
                          const reposAllowlist =
                            defaultRepo && !github.write.allRepos && !list.some((r) => r.toLowerCase() === defaultRepo.toLowerCase())
                              ? [...list, defaultRepo]
                              : list;
                          update("github", { github: { ...github, write: { ...github.write, defaultRepo, reposAllowlist } } });
                        }}
                      />
                      <PathTemplate
                        value={github.write.pathTemplate}
                        onChange={(pathTemplate) => update("github", { github: { ...github, write: { ...github.write, pathTemplate } } })}
                      />
                      <ToggleRow
                        label="Ouvrir les pull requests en brouillon"
                        checked={github.write.draft}
                        onChange={(draft) => update("github", { github: { ...github, write: { ...github.write, draft } } })}
                      />
                      <ReportFormat
                        value={settings.reports.format}
                        onChange={(format) => update("github", { reports: { format } })}
                      />
                      <div className="px-4 py-2.5 text-xs text-muted-foreground">
                        Publication automatique après chaque réunion : Réglages › Automatisations. Sinon, seulement sur
                        ton clic, après confirmation. Branche + fichier + PR ; jamais de push sur la branche par défaut, jamais d'écrasement, jamais de
                        fusion. Le jeton GitHub doit avoir l'accès « repo » (reconnecte-toi si besoin).
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </GroupList>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
      ),
    },
    {
      id: "automations",
      icon: Workflow,
      desc: "Ce que Trame fait seul quand le compte-rendu d'une réunion est prêt.",
      state: save.automations,
      body: (
        <motion.div animate={automationsCtl}>
          <AutomationsSettings
            trame={trame}
            value={settings.automations}
            githubWrite={github.enabled && github.write.enabled}
            onChange={(automations) => update("automations", { automations })}
          />
        </motion.div>
      ),
    },
    {
      id: "brief",
      icon: BookOpenText,
      desc: "Résumé d'une conversation à la demande.",
      state: save.brief,
      body: (
      <motion.div animate={briefCtl}>
        <GroupList>
          <ToggleRow
            label="Résumé de conversation"
            checked={brief.enabled}
            onChange={(enabled) => update("brief", { brief: { ...brief, enabled } })}
          />
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className={cn("text-sm transition-colors", !brief.enabled && "text-muted-foreground")}>Messages lus pour le résumé</span>
            <Segment
              value={String(brief.lastMessages)}
              disabled={!brief.enabled}
              options={depths.map((n) => ({ value: String(n), label: String(n) }))}
              onChange={(v) => update("brief", { brief: { ...brief, lastMessages: Number(v) } })}
            />
          </div>
          <div className="px-4 py-2.5 text-xs text-muted-foreground">
            Depuis une réponse à relire (menu …) ou une conversation. GitHub en lecture seule.
          </div>
        </GroupList>
      </motion.div>
      ),
    },
    {
      id: "followUps",
      icon: BellRing,
      desc: "Ne plus oublier une question restée sans réponse.",
      state: save.followUps,
      body: (
      <motion.div animate={followUpsCtl}>
        <GroupList>
          <ToggleRow
            label="Proposer des relances"
            checked={followUps.enabled}
            onChange={(enabled) => update("followUps", { followUps: { ...followUps, enabled } })}
          />
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className={cn("text-sm transition-colors", !followUps.enabled && "text-muted-foreground")}>Sans réponse depuis</span>
            <Segment
              value={String(followUps.delayHours)}
              disabled={!followUps.enabled}
              options={delays.map((n) => ({ value: String(n), label: `${n} h` }))}
              onChange={(v) => update("followUps", { followUps: { ...followUps, delayHours: Number(v) } })}
            />
          </div>
          <div className="px-4 py-2.5 text-xs text-muted-foreground">
            Heures ouvrées : le week-end ne compte pas, rien n'est proposé la nuit. Trame s'appuie sur les messages
            qu'il a déjà lus. La relance reste un brouillon : elle ne part que sur ton clic.
          </div>
        </GroupList>
      </motion.div>
      ),
    },
    {
      id: "meetingBrief",
      icon: ClipboardList,
      desc: "Une fiche pour reprendre une réunion récurrente là où elle s'était arrêtée.",
      state: save.meetingBrief,
      body: (
      <motion.div animate={meetingBriefCtl}>
        <GroupList>
          <ToggleRow
            label="Fiche avant réunion"
            checked={meetingBrief.enabled}
            onChange={(enabled) => update("meetingBrief", { meetingBrief: { ...meetingBrief, enabled } })}
          />
          <ToggleRow
            label="La préparer d'office et me prévenir"
            checked={meetingBrief.enabled && meetingBrief.auto}
            disabled={!meetingBrief.enabled}
            onChange={(auto) => update("meetingBrief", { meetingBrief: { ...meetingBrief, auto } })}
          />
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className={cn("text-sm transition-colors", !(meetingBrief.enabled && meetingBrief.auto) && "text-muted-foreground")}>Avant la réunion</span>
            <Segment
              value={String(meetingBrief.leadMinutes)}
              disabled={!(meetingBrief.enabled && meetingBrief.auto)}
              options={leads.map((n) => ({ value: String(n), label: n % 60 === 0 ? `${n / 60} h` : `${n} min` }))}
              onChange={(v) => update("meetingBrief", { meetingBrief: { ...meetingBrief, leadMinutes: Number(v) } })}
            />
          </div>
          <div className="px-4 py-2.5 text-xs text-muted-foreground">
            Tirée du dernier compte-rendu de la série (dépôts GitHub autorisés, sinon le .md enregistré) ou de sa
            dernière transcription : actions ouvertes, décisions, sujets à aborder, participants. D'office, seulement
            pour une réunion Teams à plusieurs qui a déjà eu lieu. Rien n'est écrit dans Teams ni dans GitHub.
          </div>
        </GroupList>
      </motion.div>
      ),
    },
    {
      id: "safety",
      icon: ShieldCheck,
      desc: "Garde-fous avant tout envoi automatique.",
      state: save.safety,
      body: (
      <motion.div animate={safetyCtl}>
        <GroupList>
          <ToggleRow
            label="Pause pendant un partage d'écran"
            checked={safety.autoPauseOnScreenShare}
            onChange={(v) => update("safety", { safety: { ...safety, autoPauseOnScreenShare: v } })}
          />
          <ToggleRow
            label="Vérifier Teams au démarrage"
            checked={safety.selftestGate}
            onChange={(v) => update("safety", { safety: { ...safety, selftestGate: v } })}
          />
          <ToggleRow
            label="Réagir aux envois auto d'un 🤖"
            hint="Tes interlocuteurs savent qu'une réponse est partie seule grâce à une réaction 🤖 sur le message. Rien n'est ajouté quand tu cliques sur « Envoyer »."
            checked={safety.markAutoReplies}
            onChange={(v) => update("safety", { safety: { ...safety, markAutoReplies: v } })}
          />
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm">Compte à rebours avant envoi auto</span>
              {safety.countdownSeconds === 0 && (
                <span className="text-xs text-muted-foreground">Envoi immédiat : plus le temps de mettre en pause.</span>
              )}
            </span>
            <Segment
              value={String(safety.countdownSeconds)}
              options={countdowns.map((n) => ({ value: String(n), label: `${n} s` }))}
              onChange={(v) => update("safety", { safety: { ...safety, countdownSeconds: Number(v) } })}
            />
          </div>
          <BlockedWords
            words={safety.neverAutoSendIfMessageContains}
            onChange={(words) => update("safety", { safety: { ...safety, neverAutoSendIfMessageContains: words } })}
          />
          {/* Garde-fous : au-delà, la réponse reste en brouillon et le Journal dit pourquoi. */}
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm">Réponses auto par heure, par conversation</span>
              <span className="text-xs text-muted-foreground">Au-delà, la réponse attend en brouillon.</span>
            </span>
            <Segment
              value={String(safety.autoMaxPerHour)}
              options={[
                { value: "3", label: "3" },
                { value: "5", label: "5" },
                { value: "10", label: "10" },
                { value: "0", label: "Sans limite" },
              ]}
              onChange={(v) => update("safety", { safety: { ...safety, autoMaxPerHour: Number(v) } })}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <label className="flex items-center gap-2 text-sm">
              <Switch
                aria-label="Heures de silence du mode Auto"
                checked={safety.autoQuietHours}
                onCheckedChange={(v) => update("safety", { safety: { ...safety, autoQuietHours: v } })}
              />
              Pas d'envoi auto
            </label>
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              de
              <input
                type="time"
                aria-label="Début des heures de silence"
                value={safety.autoQuietFrom}
                disabled={!safety.autoQuietHours}
                onChange={(e) => e.target.value && update("safety", { safety: { ...safety, autoQuietFrom: e.target.value } })}
                className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
              />
              à
              <input
                type="time"
                aria-label="Fin des heures de silence"
                value={safety.autoQuietTo}
                disabled={!safety.autoQuietHours}
                onChange={(e) => e.target.value && update("safety", { safety: { ...safety, autoQuietTo: e.target.value } })}
                className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
              />
            </span>
          </div>
          <ToggleRow
            label="Envois auto le week-end"
            hint="Désactivé : le samedi et le dimanche, les réponses attendent en brouillon."
            checked={safety.autoWeekends}
            onChange={(v) => update("safety", { safety: { ...safety, autoWeekends: v } })}
          />
          <AutoToday trame={trame} />
        </GroupList>
      </motion.div>
      ),
    },
    journals,
    {
      id: "skills",
      icon: Puzzle,
      desc: "Des guides de méthode (SKILL.md) que le cerveau peut suivre quand il rédige.",
      body: <SkillsSettings trame={trame} />,
    },
    {
      id: "mcp",
      icon: Plug,
      desc: "Laisser Claude Code, Copilot ou Jarvis lire tes discussions et te proposer des réponses.",
      state: save.mcp,
      body: (
        <motion.div animate={mcpCtl}>
          <McpSettings value={settings.mcp} view={settings.ui.mcpServersView} onViewChange={(mcpServersView) => update("mcp", { ui: { mcpServersView } })} onChange={(mcp) => update("mcp", { mcp })} scopeSources={scopeSources} />
        </motion.div>
      ),
    },
    {
      id: "labs",
      icon: FlaskConical,
      desc: "Des fonctionnalités en test, désactivées par défaut.",
      state: save.labs,
      body: (
        <motion.div animate={labsCtl}>
          <LabsSettings value={settings.labs} saving={save.labs === "saving"} onChange={(labs) => update("labs", { labs })} />
        </motion.div>
      ),
    },
    {
      id: "advanced",
      icon: SlidersHorizontal,
      desc: "Configuration et réinitialisation.",
      body: (
        <div className="flex flex-col gap-6">
      <div className="pb-4">
        <GroupList>
          <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
              <RotateCcw className="size-4" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">Reprendre la configuration</span>
              <span className="text-xs text-muted-foreground">Repasser par les étapes du premier lancement, réglages gardés.</span>
            </div>
            <Button variant="outline" size="sm" className="rounded-full" onClick={onRestartSetup}>
              Reprendre
            </Button>
          </div>
          <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
              <Compass className="size-4" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">Visite guidée</span>
              <span className="text-xs text-muted-foreground">Refaire le tour de Trame : les sections, la recherche, la zone de réponse.</span>
            </div>
            <Button variant="outline" size="sm" className="rounded-full" onClick={startTour}>
              Lancer
            </Button>
          </div>
          <DiagnosticRow trame={trame} />
        </GroupList>
      </div>
          <DangerZone trame={trame} onReset={onRestartSetup} />
        </div>
      ),
    },
  ];
  return <SettingsLayout panes={panes} pane={pane} onPaneChange={onPaneChange} />;
}

function SettingsLayout({ panes, pane, onPaneChange }: {
  panes: SettingsPaneContent[];
  pane: SettingsPane;
  onPaneChange: (pane: SettingsPane) => void;
}) {
  const current = panes.find((p) => p.id === pane) ?? panes[0];
  const [query, setQuery] = useState("");
  const byId = new Map(panes.map((p) => [p.id, p]));
  const found = query.trim() ? searchSettings(query, panes.map((p) => p.id)) : null;
  // La rubrique ouverte reste en vue dans la colonne, même quand on y arrive par la palette.
  const currentLink = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    currentLink.current?.scrollIntoView({ block: "nearest" });
  }, [current.id]);
  const open = (id: SettingsPane) => {
    onPaneChange(id);
    setQuery("");
  };
  const link = (id: SettingsPane, settings: string[] = []) => {
    const p = byId.get(id);
    if (!p) return null;
    const Icon = p.icon;
    const active = id === current.id;
    return (
      <button
        key={id}
        ref={active ? currentLink : undefined}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => open(id)}
        className={cn(
          "flex w-full shrink-0 items-start gap-2.5 rounded-lg px-2.5 py-[5px] text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
          active ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"
        )}
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{SETTINGS_INDEX[id].label}</span>
          {settings.slice(0, 3).map((name) => <span key={name} className="text-xs font-normal text-muted-foreground">{name}</span>)}
        </span>
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0 gap-6 lg:gap-10">
      <div className="flex w-48 shrink-0 flex-col gap-3 lg:w-56">
        <h1 className="flex min-h-9 items-center text-xl font-semibold tracking-tight">Réglages</h1>
        <ListSearch
          hotkey
          value={query}
          onChange={setQuery}
          placeholder="Rechercher"
          label="Rechercher un réglage"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !found?.length) return;
            e.preventDefault();
            open(found[0].pane);
          }}
        />
        <nav aria-label="Rubriques des réglages" className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 pt-1 pb-5 [scrollbar-width:thin]">
          {found ? (
            found.length > 0 ? (
              <div className="flex flex-col gap-0.5">{found.map((m) => link(m.pane, m.settings))}</div>
            ) : (
              <p role="status" className="px-2.5 text-sm text-muted-foreground">Aucun réglage ne correspond à « {query.trim()} ».</p>
            )
          ) : (
            SETTINGS_GROUPS.filter((g) => g.panes.some((id) => byId.has(id))).map((g) => (
              <div key={g.label} role="group" aria-label={g.label} className="flex flex-col">
                <span aria-hidden className="px-2.5 pb-0.5 text-xs text-muted-foreground">{g.label}</span>
                {g.panes.map((id) => link(id))}
              </div>
            ))
          )}
        </nav>
      </div>

      <ScrollArea className="min-w-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
        <AnimatePresence mode="wait" initial={false}>
          <motion.section
            key={current.id}
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.15 }}
            aria-labelledby={`pane-${current.id}`}
            className={cn("flex flex-col gap-4 pr-3 pb-6", !current.wide && "max-w-3xl")}
          >
            <header className="flex flex-col">
              <div className="flex min-h-9 items-center gap-2">
                <h2 id={`pane-${current.id}`} className="text-lg font-semibold tracking-tight">
                  {SETTINGS_INDEX[current.id].label}
                </h2>
                {current.state && <SaveIndicator state={current.state} />}
              </div>
              <p className="text-sm text-muted-foreground">{current.desc}</p>
            </header>
            {current.body}
          </motion.section>
        </AnimatePresence>
      </ScrollArea>
    </div>
  );
}

const ARCHIVE_AFTER = [0, 7, 14, 30, 90];

/**
 * Archivage automatique, désactivé par défaut : une conversation qui disparaît seule
 * surprendrait (Teams lui-même ne masque rien tout seul). Masquer aussi dans Teams passe
 * par le service de chat de Teams ; sans lui, l'option reste grisée et le dit.
 */
function ArchiveSettingsBody({ trame, value, onChange }: { trame: Trame; value: Settings["archive"]; onChange: (a: Partial<Settings["archive"]>) => void }) {
  const [canHide, setCanHide] = useState<boolean | null>(null);
  useEffect(() => {
    trame.archiveStatus().then((r) => setCanHide(r.ok ? r.canHideInTeams : false));
  }, [trame.connected]);
  const days = Array.from(new Set([...ARCHIVE_AFTER, value.afterDays])).sort((a, b) => a - b);
  return (
    <div>
      <SectionLabel>Archivage</SectionLabel>
      <GroupList>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="flex min-w-0 flex-col">
            <span className="text-sm">Archiver les conversations sans activité depuis</span>
            <span className="text-xs text-muted-foreground">Jamais un favori, une réponse à relire, une relance en cours ni une conversation en mode Auto.</span>
          </span>
          <Segment
            label="Archiver après"
            value={String(value.afterDays)}
            options={days.map((n) => ({ value: String(n), label: n === 0 ? "Jamais" : `${n} j` }))}
            onChange={(v) => onChange({ afterDays: Number(v) })}
          />
        </div>
        <ToggleRow
          label="Masquer aussi dans Teams"
          hint={
            canHide
              ? "Par le service de chat de Teams : la conversation disparaît aussi de ta liste Teams, et y revient quand tu la désarchives ou au prochain message."
              : "Demande le service de chat de Teams (Réglages › Connexions & APIs › API Teams web). Sans lui, l'archivage reste dans Trame."
          }
          checked={value.hideInTeams && Boolean(canHide)}
          disabled={!canHide}
          onChange={(hideInTeams) => onChange({ hideInTeams })}
        />
        <div className="px-4 py-2.5 text-xs text-muted-foreground">
          Une conversation archivée quitte les sections de Discussions pour « Archivées », en bas de la liste. Rien n'est
          supprimé ; elle revient d'elle-même au prochain message reçu. Pour en archiver une à la main : clic droit sur la
          conversation, ou glisser-déposer sur « Archivées ».
        </div>
      </GroupList>
    </div>
  );
}

function TelemetrySettingsBody({
  trame,
  value,
  onChange,
}: {
  trame: Trame;
  value: Settings["telemetry"];
  onChange: (t: Partial<Settings["telemetry"]>) => void;
}) {
  const [endpoint, setEndpoint] = useState(value.endpoint);
  useEffect(() => setEndpoint(value.endpoint), [value.endpoint]);
  const commit = () => endpoint.trim() !== value.endpoint && onChange({ endpoint: endpoint.trim() });
  return (
    <div className="flex flex-col gap-3">
      <GroupList>
        <ToggleRow label="Exporter les journaux OpenTelemetry" checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />
        <div className="flex flex-col gap-1.5 px-4 py-3">
          <Label htmlFor="otel-endpoint" className={cn("font-normal", !value.enabled && "text-muted-foreground")}>
            Collecteur OTLP/HTTP
          </Label>
          <Input
            id="otel-endpoint"
            value={endpoint}
            disabled={!value.enabled}
            placeholder="http://localhost:4318"
            onChange={(e) => setEndpoint(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            className="rounded-full font-mono text-sm"
            spellCheck={false}
          />
          <span className="text-xs text-muted-foreground">
            Vide : fichier local %APPDATA%\Trame\otel.jsonl (10 Mo, puis rotation).
          </span>
        </div>
        <ToggleRow
          label="Inclure le texte des messages"
          checked={value.includeContent}
          disabled={!value.enabled}
          onChange={(includeContent) => onChange({ includeContent })}
        />
        <div className="px-4 py-2.5 text-xs text-muted-foreground">
          Service « trame » : une trace par message traité (rédaction, recherche GitHub, lecture et saisie dans Teams) et
          chaque ligne du Journal. Sans cette option, le texte des messages n'est jamais exporté.
        </div>
      </GroupList>
      <GroupList>
        <div className="flex min-h-14 flex-wrap items-center gap-3 px-4 py-2.5">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium">Export manuel</span>
            <span className="text-xs text-muted-foreground">Journal, erreurs du moteur et dernières traces, en un seul texte.</span>
          </div>
          <LogExportButtons trame={trame} />
        </div>
      </GroupList>
    </div>
  );
}

function DangerZone({ trame, onReset }: { trame: Trame; onReset: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm" | "run">("idle");
  const controls = useAnimationControls();
  const reset = async () => {
    setStep("run");
    const res = await trame.factoryReset();
    if (!res.ok) {
      setStep("confirm");
      controls.start(shake);
      toast.error("Réinitialisation impossible", { description: `${res.error} Rien n'a été effacé.` });
      return;
    }
    toast.success("Trame réinitialisé", { description: "On reprend la configuration depuis le début." });
    onReset();
  };
  return (
    <motion.div animate={controls}>
      <SectionLabel>Zone de danger</SectionLabel>
      <div className="overflow-hidden rounded-2xl border border-destructive/40 bg-destructive/5">
        <div className="flex min-h-14 flex-wrap items-center gap-3 px-4 py-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-destructive/15 text-destructive">
            <Trash2 className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium">Réinitialiser Trame</span>
            <span className="text-xs text-muted-foreground">
              Réglages par défaut ; mode Auto, brouillons, SOUL.md effacés, données d’Organigram remises à celles livrées avec Trame. Tes connexions Claude et GitHub sont gardées.
            </span>
          </div>
          <AnimatePresence mode="popLayout" initial={false}>
            {step === "idle" ? (
              <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setStep("confirm")}
                >
                  Réinitialiser
                </Button>
              </motion.div>
            ) : (
              <motion.div key="confirm" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="flex items-center gap-2">
                <Button variant="ghost" size="sm" className="rounded-full" disabled={step === "run"} onClick={() => setStep("idle")}>
                  Annuler
                </Button>
                <Button
                  size="sm"
                  className="rounded-full bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  disabled={step === "run"}
                  onClick={reset}
                >
                  {step === "run" && <Loader2 className="size-4 animate-spin" />}
                  Tout effacer
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
}

function BlockedWords({ words, onChange }: { words: string[]; onChange: (w: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const controls = useAnimationControls();

  const add = () => {
    const w = draft.trim();
    if (!w) return;
    if (words.some((x) => x.toLowerCase() === w.toLowerCase())) {
      controls.start(shake);
      toast.info(`« ${w} » est déjà dans la liste`);
      return;
    }
    onChange([...words, w]);
    setDraft("");
  };

  return (
    <div className="flex flex-col gap-2.5 px-4 py-3">
      <span className="text-sm">Jamais d'envoi auto si le message contient…</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <AnimatePresence initial={false} mode="popLayout">
          {words.map((w) => (
            <motion.span
              key={w}
              layout
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={pop}
              className="flex items-center gap-1 rounded-full bg-secondary py-0.5 pl-2.5 pr-1 text-xs"
            >
              {w}
              <button
                onClick={() => onChange(words.filter((x) => x !== w))}
                aria-label={`Retirer « ${w} »`}
                className="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        <motion.form
          layout
          animate={controls}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
          className="flex items-center gap-1"
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ajouter un mot…"
            className="h-7 w-36 rounded-full px-3 text-xs md:text-xs"
          />
          <AnimatePresence initial={false}>
            {draft.trim() && (
              <motion.button
                type="submit"
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                exit={{ scale: 0 }}
                transition={pop}
                aria-label="Ajouter"
                className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground"
              >
                <Plus className="size-3.5" />
              </motion.button>
            )}
          </AnimatePresence>
        </motion.form>
      </div>
    </div>
  );
}

/** Pose une question aux dépôts, comme Trame le fait avant de répondre : on voit quels fichiers il lit. */
function AskRepos({ trame }: { trame: Trame }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<RepoAnswer | null>(null);
  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    const res = await trame.askRepos(q);
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setAnswer(res);
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <span className="text-sm">Tester la base de connaissance</span>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
        className="flex items-center gap-2"
      >
        <Input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Une question qu'un collègue pourrait te poser"
          aria-label="Question aux dépôts"
          className="h-8 text-sm"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !question.trim()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : "Chercher"}
        </Button>
      </form>
      {answer && (
        <div className="text-xs text-muted-foreground">
          {answer.sources.length === 0 ? (
            <p>Rien trouvé dans les dépôts pour cette question.</p>
          ) : (
            <>
              <p>Fichiers lus :</p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {answer.sources.map((s) => (
                  <li key={`${s.repo}/${s.path}`} className="font-mono">
                    <a
                      href={`https://github.com/${s.repo}/blob/HEAD/${s.path}`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-foreground hover:underline"
                    >
                      {s.repo} — {s.path}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RepoAllowlist({ repos, onChange, label = "Dépôts autorisés" }: { repos: string[]; onChange: (r: string[]) => void; label?: string }) {
  const [draft, setDraft] = useState("");
  const controls = useAnimationControls();
  const add = () => {
    const r = draft.trim();
    if (!r) return;
    if (!/^[\w.-]+\/[\w.-]+$/.test(r)) {
      controls.start(shake);
      toast.info("Format attendu : organisation/dépôt");
      return;
    }
    if (repos.some((x) => x.toLowerCase() === r.toLowerCase())) {
      controls.start(shake);
      toast.info(`« ${r} » est déjà dans la liste`);
      return;
    }
    onChange([...repos, r]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3">
      <span className="text-sm">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <AnimatePresence initial={false} mode="popLayout">
          {repos.map((r) => (
            <motion.span
              key={r}
              layout
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={pop}
              className="flex items-center gap-1 rounded-full bg-secondary py-0.5 pr-1 pl-2.5 font-mono text-xs"
            >
              {r}
              <button
                onClick={() => onChange(repos.filter((x) => x !== r))}
                aria-label={`Retirer « ${r} »`}
                className="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        <motion.form
          layout
          animate={controls}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
          className="flex items-center gap-1"
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="organisation/dépôt"
            className="h-7 w-48 rounded-full px-3 font-mono text-xs md:text-xs"
          />
        </motion.form>
      </div>
    </div>
  );
}

/** Dépôt présélectionné à la publication d'un compte-rendu, choisi par recherche. */
function DefaultReportRepo({
  trame,
  value,
  allowlist,
  onChange,
}: {
  trame: Trame;
  value: string;
  allowlist: string[] | null;
  onChange: (repo: string) => void;
}) {
  const [repos, setRepos] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void trame.githubWritableRepos().then((res) => {
      if (live && res.ok) setRepos(res.repos);
    });
    return () => {
      live = false;
    };
  }, [trame]);
  const choices = Array.from(new Set([...(value ? [value] : []), ...repos, ...(allowlist ?? [])]));
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="text-sm">Dépôt par défaut des comptes-rendus</span>
      <RepoCombobox repos={choices} value={value} onChange={onChange} allowCustom clearable placeholder="Aucun : Trame devine le dépôt" testId="default-report-repo" />
      <span className="text-xs text-muted-foreground">
        Présélectionné dans « Publier sur GitHub ». Un dépôt déjà associé à la réunion ou cité par un lien dans la transcription passe devant.
        {allowlist && value && !allowlist.some((r) => r.toLowerCase() === value.toLowerCase()) && " Ajoute-le aux dépôts autorisés pour qu'il serve."}
      </span>
    </div>
  );
}

/** Où le compte-rendu est déposé dans le dépôt. {date} = jour de la réunion, {slug} = titre. */
/** Consigne de format des comptes-rendus : ajoutée au skill dans chaque prompt, interactif ou
 *  automatique. Enregistrée en quittant le champ ; vide, le skill s'applique seul. */
function ReportFormat({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (next: string) => {
    const change = reportFormatChange(next, value);
    if (change === null) setDraft(value);
    else onChange(change);
  };
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="text-sm font-normal">Format du compte-rendu</Label>
        {value && (
          <Button variant="ghost" size="sm" className="h-7 rounded-full text-muted-foreground" onClick={() => { setDraft(""); commit(""); }}>
            <RotateCcw className="size-3.5" /> Revenir au format par défaut
          </Button>
        )}
      </div>
      <Textarea
        id={id}
        value={draft}
        maxLength={REPORT_FORMAT_MAX}
        placeholder={REPORT_FORMAT_EXAMPLE}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        className="min-h-20 text-xs"
      />
      <span className="text-xs text-muted-foreground">
        Ordre des sections, sections à ajouter, longueur : ajouté au skill meeting-report, pour chaque compte-rendu.
        La transcription et les participants sont toujours envoyés à part. Le compte-rendu automatique n'est publié
        qu'avec des décisions ou des actions : garde-les. Un compte-rendu déjà écrit ne change pas, régénère-le.
      </span>
    </div>
  );
}

function PathTemplate({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (v && v !== value) onChange(v);
    else setDraft(value);
  };
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="text-sm">Chemin du fichier</span>
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
        }}
        spellCheck={false}
        className="h-8 font-mono text-xs"
      />
      <span className="text-xs text-muted-foreground">
        <span className="font-mono">{"{date}"}</span> = jour de la réunion, <span className="font-mono">{"{slug}"}</span> = titre. Doit finir par <span className="font-mono">.md</span>.
      </span>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <Label htmlFor={id} className={cn("font-normal transition-colors", disabled && "text-muted-foreground")}>{label}</Label>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** Ce que le mode Auto a envoyé seul aujourd'hui : de quoi relire d'un coup d'œil. */
function AutoToday({ trame }: { trame: Trame }) {
  const list = trame.state.autoToday;
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="text-sm">
        {list.length ? (
          <>
            Aujourd'hui, Trame a envoyé seul{" "}
            <span className="font-medium">{`${list.length} réponse${list.length > 1 ? "s" : ""}`}</span>
          </>
        ) : (
          "Aujourd'hui, Trame n'a rien envoyé seul"
        )}
      </span>
      {list.length > 0 && (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto text-xs text-muted-foreground">
          {[...list].reverse().map((a, i) => (
            <li key={`${a.at}-${i}`} className="flex gap-2">
              <span className="shrink-0 tabular-nums">{a.at}</span>
              <span className="shrink-0 font-medium text-foreground">{a.conversation}</span>
              <span className="truncate">{a.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const SCOPES: { value: NotifyScope; label: string }[] = [
  { value: "all", label: "Tous les messages" },
  { value: "direct", label: "Messages privés et mentions" },
  { value: "mentions", label: "Seulement quand on me mentionne" },
];

const THEMES = [
  { value: "dark", label: "Sombre" },
  { value: "light", label: "Clair" },
] as const;

/** Réglages › Général › Thème. Alt+D bascule aussi, de n'importe où dans Trame. */
function ThemeRow({ value, onChange }: { value: Theme; onChange: (t: Theme) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm">Thème</span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          Bascule de n'importe où avec <Kbd>Alt</Kbd> <Kbd>D</Kbd>
        </span>
      </div>
      <Segment label="Thème de l'interface" value={value} options={THEMES} onChange={onChange} />
    </div>
  );
}

const SOUNDS: { value: NotificationSound; label: string }[] = [
  { value: "off", label: "Aucun son" },
  { value: "Default", label: "Son par défaut de Windows" },
  { value: "IM", label: "Message instantané" },
  { value: "Mail", label: "Courrier" },
  { value: "Reminder", label: "Rappel" },
  { value: "SMS", label: "SMS" },
];

const SOUND_SETTINGS = [
  { key: "conversationNotificationSound", label: "Nouveaux messages de conversation" },
  { key: "mailNotificationSound", label: "Nouveaux mails" },
  { key: "eventNotificationSound", label: "Rappels du calendrier" },
  { key: "updateNotificationSound", label: "Nouvelle mise à jour" },
] as const;

/** Réglages › Général › Notifications. Tout est enregistré dans config.json (section ui). */
function NotificationsRows({ trame }: { trame: Trame }) {
  const [pendingSound, setPendingSound] = useState<{ key: (typeof SOUND_SETTINGS)[number]["key"]; sound: UpdateNotificationSound } | null>(null);
  const { notifyPrefs: prefs, setNotifyPrefs: update } = trame;
  const active = trame.notifications && isDesktop();
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <Label htmlFor="notify-silent" className="font-normal">Mode silencieux</Label>
          <span id="notify-silent-help" className="text-xs text-muted-foreground">
            Coupe les alertes de messages, de mails, de comptes-rendus et du calendrier. Les appels restent signalés,
            même aux heures calmes. Choisis « Occupé » dans Teams pour recevoir les appels de tout le monde.
          </span>
        </div>
        <Switch
          id="notify-silent"
          className="shrink-0"
          aria-describedby="notify-silent-help"
          aria-busy={trame.notifySilentPending || undefined}
          checked={prefs.silent}
          disabled={trame.notifySilentPending}
          onCheckedChange={(on) => void trame.setNotifySilent(on)}
        />
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <Label htmlFor="notifications" className="font-normal">Notifications Windows</Label>
          <span className="text-xs text-muted-foreground">
            Les messages de conversation sont regroupés et signalés quand Trame est en arrière-plan.
          </span>
        </div>
        <Switch
          id="notifications"
          checked={active}
          disabled={!isDesktop()}
          onCheckedChange={async (v) => {
            trame.setNotifications(v);
            if (v && !(await notify("Trame", "Les notifications sont activées."))) {
              toast.error("Notification non affichée", { description: "Windows a refusé la notification. Vérifie Paramètres › Système › Notifications." });
            }
          }}
        />
      </div>
      <div className={cn("flex flex-col gap-2 px-4 py-3 text-sm", !active && "opacity-60")}>
        <label className="flex items-center justify-between gap-3">
          <span>Messages à signaler</span>
          <NativeSelect
            aria-label="Messages qui donnent une notification"
            value={prefs.scope}
            disabled={!active}
            onChange={(e) => update({ ...prefs, scope: e.target.value as NotifyScope })}
            className="w-72 shrink"
          >
            {SCOPES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mt-2 mb-2 text-sm">Sons des notifications</legend>
          {SOUND_SETTINGS.map(({ key, label }) => (
            <label key={key} className="flex items-center justify-between gap-3">
              <span className="pl-3 text-muted-foreground">{label}</span>
              <NativeSelect
                value={pendingSound?.key === key ? pendingSound.sound : trame[key]}
                aria-busy={pendingSound?.key === key || undefined}
                disabled={!active || pendingSound !== null}
                onChange={async (e) => {
                  const sound = e.target.value as UpdateNotificationSound;
                  if (sound === "UpdateChime" && key !== "updateNotificationSound") return;
                  setPendingSound({ key, sound });
                  try {
                    const res = await trame.updateSettings({ ui: { [key]: sound } });
                    if (!res.ok) {
                      toast.error("Son non enregistré", { description: res.error });
                      return;
                    }
                    if (sound !== "off") void notify("Trame", label, sound);
                  } finally {
                    setPendingSound(null);
                  }
                }}
                className="w-72 shrink"
              >
                {SOUNDS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                {key === "updateNotificationSound" && <option value="UpdateChime">Carillon Trame</option>}
              </NativeSelect>
            </label>
          ))}
        </fieldset>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2">
            <Switch
              aria-label="Heures calmes"
              checked={prefs.quiet.on}
              disabled={!active}
              onCheckedChange={(v) => update({ ...prefs, quiet: { ...prefs.quiet, on: v } })}
            />
            Heures calmes pour les notifications Windows
          </label>
          <span className="flex items-center gap-1.5">
            de
            <input
              type="time"
              aria-label="Début des heures calmes"
              value={prefs.quiet.from}
              disabled={!active || !prefs.quiet.on}
              onChange={(e) => update({ ...prefs, quiet: { ...prefs.quiet, from: e.target.value } })}
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
            />
            à
            <input
              type="time"
              aria-label="Fin des heures calmes"
              value={prefs.quiet.to}
              disabled={!active || !prefs.quiet.on}
              onChange={(e) => update({ ...prefs, quiet: { ...prefs.quiet, to: e.target.value } })}
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
            />
          </span>
        </div>
      </div>
    </>
  );
}

function AutostartRow() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    autostartEnabled().then(setOn);
  }, []);
  return (
    <div className="flex items-center justify-between px-4 py-3">
      <Label htmlFor="autostart" className="font-normal">Lancer au démarrage de Windows</Label>
      <Switch
        id="autostart"
        checked={on}
        disabled={!isDesktop()}
        onCheckedChange={async (v) => {
          setOn(v);
          if (!(await setAutostart(v))) {
            setOn(!v);
            toast.error("Réglage non appliqué", { description: "Windows a refusé de modifier le démarrage automatique." });
          }
        }}
      />
    </div>
  );
}
