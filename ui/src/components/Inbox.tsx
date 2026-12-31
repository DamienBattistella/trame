import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { useHeldList, useListHold } from "@/lib/useHeldList";
import { AnimatePresence, motion } from "motion/react";
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from "@dnd-kit/core";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, AtSign, Bell, BellOff, Bot, Brain, CheckCheck, BookOpenText, ChevronRight, Clock, EllipsisVertical, History, Inbox as InboxIcon, Loader2, MessagesSquare, SquarePen, Star, StarOff } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/IconAction";
import { MoreMenu } from "@/components/MoreMenu";
import { DropdownMenuItem, DropdownMenuShortcut } from "@/components/ui/dropdown-menu";
import { ListSearch } from "@/components/ListSearch";
import { EmptyState } from "@/components/EmptyState";
import { PaneHeader } from "@/components/PageHeader";
import { inboxCommands, sectionSearches } from "@/components/paletteCommands";
import { askSection, onSectionRequest, type SectionRequest } from "@/lib/sectionRequest";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { AUTO_HINT, GroupAvatar, InitialsAvatar, Segment, spring } from "@/components/kit";
import { DiscussionView } from "@/components/DiscussionView";
import { NewConversation } from "@/components/NewConversation";
import { OlderConversations } from "@/components/OlderConversations";
import { TeamsActivity } from "@/components/TeamsActivity";
import { MessageSearchResults } from "@/components/MessageSearchResults";
import { TeamsBrowser } from "@/components/TeamsBrowser";
import { channelEntity, findChannel, pendingChannels } from "@/lib/teamsBrowse";
import { useTeamsListing } from "@/lib/useTeamsListing";
import { ReflectionPanel } from "@/components/ReflectionPanel";
import { ResizableListPane } from "@/components/ResizableListPane";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { doneFlashes } from "@/lib/doneFlash";
import { DoneBadge } from "@/components/ui/done-check";
import { compareConversationActivity, compareConversationRank, paletteOrder } from "@/lib/conversationOrder";
import { useMedia } from "@/lib/useMedia";
import { useAgentContext } from "@/lib/agentContext";
import { Trame } from "@/api";
import { MessageText } from "@/components/MessageText";
import { QuickSwitcher } from "@/components/QuickSwitcher";
import { conversationActionFromKey, isNewConversationKey, isSearchKey, isSwitcherKey, isTyping, overlayOpen, pendingConversation, clearConversationRequest, altLetter, type ConversationAction } from "@/lib/shortcuts";
import type { PaletteCommand } from "@/lib/commandPalette";
import { ATTENTION_LABEL, ATTENTION_TIP, toInboxFilter, type AttentionReason, type InboxFilter } from "@/lib/pending";
import { DraftItem, MessageHit, WatchEntity } from "@/types";
import type { BriefTarget } from "@/components/BriefSheet";

const BriefSheet = lazy(() => import("@/components/BriefSheet").then((m) => ({ default: m.BriefSheet })));
const BRIEF_WIDTH = 420;

/**
 * Trois sections, et une conversation n'en change que si TU la déplaces : épinglée
 * (Favoris), archivée (Archivées), sinon dans « Discussions », la plus récente en haut
 * comme dans Teams. Non lu, réponse à relire et relance ne font qu'un état, « À traiter »
 * (lib/pending.ts) : un point sur la ligne et un filtre, pas une section. Rien n'apparaît ni ne disparaît tout seul. Toutes sont
 * suivies : Trame prépare tes réponses partout, c'est son cœur.
 */
type GroupId = "favorites" | "recent" | "archived";
const GROUPS: { id: GroupId; label: string }[] = [
  { id: "favorites", label: "Favoris" },
  { id: "recent", label: "Discussions" },
  { id: "archived", label: "Archivées" },
];
const OPEN_ALL: Record<GroupId, boolean> = { favorites: false, recent: false, archived: false };
/** Ce que montre la liste : les discussions (favoris compris ; le compteur est celui de la pastille
 *  du rail), ou les équipes Teams et leurs canaux. */
const VIEWS: { value: InboxFilter | "teams"; label: string; tip: string }[] = [
  { value: "all", label: "Tout", tip: "Toutes les discussions" },
  { value: "pending", label: ATTENTION_LABEL, tip: "Messages non lus, réponses à relire et relances" },
  { value: "teams", label: "Équipes", tip: "Équipes et canaux de Teams, à parcourir" },
];
const FILTER_KEY = "trame.inboxFilter";
const savedFilter = (): InboxFilter => {
  try {
    return toInboxFilter(localStorage.getItem(FILTER_KEY));
  } catch {
    return "all";
  }
};
const KIND = { dm: "Conversation privée", group: "Groupe", channel: "Canal" } as const;
/** La conversation ouverte, gardée pendant la session : passer par Mails ou Calendrier ne la ferme pas. */
let lastOpened: string | null = null;
const CHANNEL_ID = /@thread\.(tacv2|skype)$/;

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Discussions : barre latérale regroupée par statut, discussion choisie à droite. */
export function Inbox({
  trame,
  onBrief,
  appCommands = [],
  onSection,
}: {
  trame: Trame;
  onBrief: (t: BriefTarget) => void;
  /** Commandes de l'application (sections, thème, pause…) ajoutées à la palette Ctrl+K. */
  appCommands?: PaletteCommand[];
  /** Aller à une autre section (chercher dans les mails depuis la palette). */
  onSection?: (section: "mail") => void;
}) {
  const { watchlist, drafts, followUps, favorites, archived } = trame.state;
  const browsing = trame.inboxView === "teams";
  const attention = trame.attention;
  const favIndex = useMemo(() => new Map(favorites.map((t, i) => [t, i])), [favorites]);
  const isFavorite = (threadId: string) => favIndex.has(threadId);
  const [query, setQuery] = useState("");
  // Une conversation demandée depuis un autre onglet (Calendrier) s'ouvre d'emblée.
  const [selected, setSelected] = useState<string | null>(() => pendingConversation() ?? lastOpened);
  useEffect(() => {
    lastOpened = selected;
  }, [selected]);
  // Message trouvé par la recherche : la discussion s'ouvre dessus.
  const [found, setFound] = useState<MessageHit | null>(null);
  const select = (threadId: string, hit: MessageHit | null = null) => {
    setSelected(threadId);
    setFound(hit);
  };
  const [collapsed, setCollapsed] = useState<Record<GroupId, boolean>>({ favorites: false, recent: false, archived: true });
  const [filter, setFilterState] = useState<InboxFilter>(savedFilter);
  const setFilter = (f: InboxFilter) => {
    setFilterState(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      /* préférence non retenue : rien de grave */
    }
  };
  const [catching, setCatching] = useState(false);
  // Panneau ancré à droite : le résumé, ou la réflexion du modèle pendant une action.
  const [dock, setDock] = useState<"brief" | "reflection" | null>(null);
  const [starting, setStarting] = useState(false);
  const [browsingOlder, setBrowsingOlder] = useState(false);
  const [browsingActivity, setBrowsingActivity] = useState(false);
  // Fenêtre assez large pour le panneau de résumé à côté de la discussion.
  const wide = useMedia(useAgentContext()?.docked ? "(min-width: 95rem)" : "(min-width: 64rem)");

  // The engine lists the newest draft first: keep that one per conversation.
  const draftOf = useMemo(() => {
    const m = new Map<string, (typeof drafts)[number]>();
    for (const d of drafts) if (!m.has(d.threadId)) m.set(d.threadId, d);
    return m;
  }, [drafts]);
  // Relances proposées : la plus ancienne question par conversation.
  const followUpOf = useMemo(() => {
    const m = new Map<string, (typeof followUps)[number]>();
    for (const f of followUps) if (!m.has(f.threadId)) m.set(f.threadId, f);
    return m;
  }, [followUps]);

  // Équipes et canaux : lus quand la vue est ouverte, ou quand un canal hors de la liste est ouvert.
  const readingChannel = selected !== null && CHANNEL_ID.test(selected) && !watchlist.some((w) => w.threadId === selected);
  const teams = useTeamsListing(trame, browsing || readingChannel);

  const items = useMemo<WatchEntity[]>(() => {
    const known = new Set(watchlist.map((w) => w.threadId));
    const base: WatchEntity[] = [
      ...watchlist,
      ...[...draftOf.values()]
        .filter((d) => !known.has(d.threadId))
        .map((d) => ({ threadId: d.threadId, displayName: d.from, surface: d.surface, watch: true, mode: d.mode, namedPeople: [], rank: -1 })),
    ];
    // Un canal mis en favori depuis « Équipes » : le moteur l'ajoute à la liste, montré sans l'attendre.
    base.push(...pendingChannels(teams.listing?.teams ?? [], favorites, known));
    const listed = new Set(base.map((c) => c.threadId));
    return [
      ...base,
      ...[...followUpOf.values()]
        .filter((f) => !listed.has(f.threadId))
        .map((f) => ({ threadId: f.threadId, displayName: f.conversation, surface: "dm" as const, watch: false, mode: "draft" as const, namedPeople: [] })),
    ];
  }, [watchlist, draftOf, followUpOf, teams.listing, favorites]);

  // La section ne dépend que de tes choix (épingler, archiver) : un message reçu fait
  // monter la conversation dans sa section, il ne la change pas de section.
  // Archivée : seulement dans « Archivées », jusqu'au prochain message reçu (le moteur la ramène).
  const groupOf = (c: WatchEntity): GroupId => (c.threadId in archived ? "archived" : favIndex.has(c.threadId) ? "favorites" : "recent");
  const grouped = useMemo(() => {
    const out: Record<GroupId, WatchEntity[]> = { favorites: [], recent: [], archived: [] };
    for (const c of items) out[groupOf(c)].push(c);
    out.recent.sort(compareConversationActivity);
    out.archived.sort(compareConversationRank);
    // Les favoris gardent l'ordre choisi par l'utilisateur, pas l'activité.
    out.favorites.sort((a, b) => (favIndex.get(a.threadId) ?? 0) - (favIndex.get(b.threadId) ?? 0));
    return out;
  }, [items, draftOf, followUpOf, favIndex, archived]);

  const groups = useMemo(() => {
    const q = norm(query);
    // Une recherche porte sur toutes les conversations, quel que soit le filtre.
    const keep = (list: WatchEntity[]) =>
      query ? list.filter((c) => norm(c.displayName).includes(q)) : filter === "pending" ? list.filter((c) => attention.has(c.threadId)) : list;
    return { favorites: keep(grouped.favorites), recent: keep(grouped.recent), archived: keep(grouped.archived) };
  }, [grouped, attention, query, filter]);
  // Première réponse à relire, dans l'ordre de la liste.
  const firstReview = useMemo(() => GROUPS.flatMap((g) => grouped[g.id]).find((c) => draftOf.has(c.threadId)) ?? null, [grouped, draftOf]);

  // Coyote time : la liste ne bouge pas sous la souris (lib/heldList.ts).
  const listHold = useListHold();
  const holdKey = `${query}\n${filter}\n${favorites.join(",")}\n${Object.keys(archived).join(",")}`;
  const convKey = (c: WatchEntity) => c.threadId;
  const shownGroups: Record<GroupId, WatchEntity[]> = {
    favorites: useHeldList(groups.favorites, convKey, listHold.frozen, holdKey),
    recent: useHeldList(groups.recent, convKey, listHold.frozen, holdKey),
    archived: useHeldList(groups.archived, convKey, listHold.frozen, holdKey),
  };
  const all = GROUPS.flatMap((g) => shownGroups[g.id]);
  // Pour Ctrl+K : toutes les conversations, même celles qu'une recherche cache ; favoris d'abord.
  const everything = useMemo(() => paletteOrder(items, favorites, archived), [items, favorites, archived]);
  // From every conversation, not the filtered ones: searching must not close the
  // open discussion and lose a reply being written.
  const listedCurrent = items.find((c) => c.threadId === selected) ?? null;
  // Canal ouvert depuis « Équipes » (ou une recherche) : lu à droite sans être dans la liste.
  const channel = listedCurrent ? null : findChannel(teams.listing?.teams ?? [], selected);
  const current = listedCurrent ?? (channel ? channelEntity(channel) : null);

  // Première ouverture : la première réponse à relire, sinon rien de choisi.
  useEffect(() => {
    if (!selected && firstReview && !browsing) select(firstReview.threadId);
  }, [firstReview?.threadId, browsing]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Clavier ────────────────────────────────────────────────────────────
  const [switching, setSwitching] = useState(false);
  const sidebar = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const discussion = useRef<HTMLElement>(null);
  const itemButton = (threadId: string) =>
    sidebar.current?.querySelector<HTMLButtonElement>(`[data-conv="${CSS.escape(threadId)}"]`) ?? null;

  /** Ouvre une conversation au clavier ; son groupe se déplie s'il était replié. */
  const goTo = (threadId: string, focus: "keep" | "composer") => {
    const target = items.find((c) => c.threadId === threadId);
    if (!target) return;
    const inList = sidebar.current?.contains(document.activeElement) ?? false;
    if (browsing) trame.setInboxView("chats");
    setCollapsed((s) => ({ ...s, [groupOf(target)]: false }));
    // Un filtre pourrait la cacher : on revient à « Tout ».
    if (filter === "pending" && !attention.has(threadId)) setFilter("all");
    select(threadId);
    // Le focus suit : sur la conversation dans la liste si on y était, sinon dans la zone de réponse.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (focus === "composer") discussion.current?.querySelector<HTMLTextAreaElement>("textarea:not([disabled])")?.focus();
        else if (inList) itemButton(threadId)?.focus();
      })
    );
  };

  // Arrivée depuis le Calendrier : le groupe de la conversation se déplie, le focus va à la réponse.
  useEffect(() => {
    const asked = pendingConversation();
    clearConversationRequest();
    if (asked) goTo(asked, "composer");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Une conversation ouverte d'ailleurs (anciennes, activité, nouvelle) : la liste la montre, son
   *  groupe déplié (elle peut tomber dans un groupe replié). */
  const revealInList = () => {
    setQuery("");
    setCollapsed(OPEN_ALL);
    setFilter("all");
    if (browsing) trame.setInboxView("chats");
  };

  /** Alt+↓/↑ : conversation à traiter suivante ; Alt+Maj+↓/↑ : suivante dans la liste. */
  const step = (dir: 1 | -1, anyConversation: boolean) => {
    const pool = anyConversation ? all : all.filter((c) => attention.has(c.threadId));
    if (!pool.length) {
      if (!anyConversation) toast.info("Aucune conversation à traiter");
      return;
    }
    const here = current ? all.findIndex((c) => c.threadId === current.threadId) : -1;
    let next: WatchEntity | undefined;
    if (here < 0) next = dir === 1 ? pool[0] : pool[pool.length - 1];
    else {
      // Première de la réserve après (ou avant) la conversation ouverte, en bouclant.
      const pos = (c: WatchEntity) => all.indexOf(c);
      const after = pool.filter((c) => (dir === 1 ? pos(c) > here : pos(c) < here));
      next = after.length ? (dir === 1 ? after[0] : after[after.length - 1]) : dir === 1 ? pool[0] : pool[pool.length - 1];
    }
    if (next && next.threadId !== current?.threadId) goTo(next.threadId, "keep");
  };

  // ── Favoris ────────────────────────────────────────────────────────────
  const toggleFavorite = (c: WatchEntity) => {
    const adding = !isFavorite(c.threadId);
    trame.toggleFavorite(c.threadId).then((r) => {
      if (!r.ok) return toast.error("Modification impossible", { description: r.error });
      if (adding) setCollapsed((s) => ({ ...s, favorites: false }));
      doneFlashes.flash(rowDone(c.threadId), adding ? `${c.displayName} épinglée dans les favoris` : `${c.displayName} retirée des favoris`);
    });
  };
  /** Déplace un favori d'un cran (menu contextuel, Ctrl+Maj+↑/↓) ; le focus le suit. */
  const moveFavorite = (threadId: string, dir: 1 | -1) => {
    const order = [...favorites];
    const at = order.indexOf(threadId);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= order.length) return;
    [order[at], order[to]] = [order[to], order[at]];
    const hadFocus = document.activeElement === itemButton(threadId);
    trame.reorderFavorites(order).then((r) => !r.ok && toast.error("Déplacement impossible", { description: r.error }));
    if (hadFocus) requestAnimationFrame(() => requestAnimationFrame(() => itemButton(threadId)?.focus()));
  };
  /** Conversation visée par un raccourci : celle qui a le focus dans la liste, sinon l'ouverte. */
  const targeted = () => {
    const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-conv]")?.dataset.conv;
    return (id && items.find((c) => c.threadId === id)) || current;
  };
  /** Ce que font Alt+F, Alt+M et Alt+A, et leurs commandes dans la palette. */
  const runOn = (c: WatchEntity, action: ConversationAction) => {
    if (action === "favorite") toggleFavorite(c);
    else if (c.threadId === channel?.threadId) return; // canal parcouru : ni à traiter, ni à archiver
    else if (action === "read") void markHandled(c);
    else void archive(c, !(c.threadId in archived));
  };
  const focusSearch = () => {
    searchInput.current?.focus();
    searchInput.current?.select();
  };

  // ── Palette Ctrl+K ─────────────────────────────────────────────────────
  /** Ce que la barre de titre et la palette demandent à Discussions, ouvert ou non au moment du geste. */
  const ask = (request: SectionRequest) => {
    askSection(request);
    if (request.to !== "inbox") onSection?.(request.to);
  };
  const onRequest = useRef<(r: SectionRequest) => void>(() => {});
  onRequest.current = (r) => {
    if (r.do === "search") {
      if (r.query) setQuery(r.query);
      requestAnimationFrame(focusSearch);
    } else if (r.do === "palette") setSwitching(true);
    else if (r.do === "new") setStarting(true);
    else if (r.do === "catchup") void catchUp();
    else if (r.do === "teams") trame.setInboxView("teams");
    else if (r.do === "older") setBrowsingOlder(true);
    else setBrowsingActivity(true);
  };
  useEffect(() => onSectionRequest("inbox", (r) => onRequest.current(r)), []);
  const searches = useMemo(() => sectionSearches((r) => ask(r)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const commands: PaletteCommand[] = [];
  if (current) {
    const c = current;
    const g = c.displayName;
    commands.push(
      { id: "conv:favorite", group: g, label: isFavorite(c.threadId) ? "Retirer des favoris" : "Ajouter aux favoris", icon: isFavorite(c.threadId) ? StarOff : Star, keys: ["Alt", "F"], keywords: ["épingler"], run: () => runOn(c, "favorite") },
      ...(channel
        ? []
        : [
            { id: "conv:read", group: g, label: "Marquer comme traité", icon: CheckCheck, keys: ["Alt", "M"], keywords: ["lu"], run: () => runOn(c, "read") },
            { id: "conv:auto", group: g, label: c.mode === "auto" ? "Désactiver le mode Auto" : "Activer le mode Auto", icon: Bot, keywords: ["automatique", "répondre"], run: () => void trame.setAuto(c.threadId, c.mode !== "auto").then((r) => !r.ok && toast.error("Modification impossible", { description: r.error })) },
            { id: "conv:mute", group: g, label: c.muted ? "Réactiver les notifications Teams" : "Couper les notifications Teams", icon: c.muted ? Bell : BellOff, keywords: ["sourdine", "silence", "muet"], run: () => void mute(c, !c.muted) },
            { id: "conv:archive", group: g, label: c.threadId in archived ? "Désarchiver" : "Archiver", icon: c.threadId in archived ? ArchiveRestore : Archive, keys: ["Alt", "A"], run: () => runOn(c, "archive") },
          ]),
      { id: "conv:reflection", group: g, label: "Réflexion du modèle", icon: Brain, keywords: ["raisonnement", "pourquoi"], run: () => setDock("reflection") },
      ...(trame.briefPrefs.enabled
        ? [{ id: "conv:brief", group: g, label: "Résumé de la conversation", icon: BookOpenText, keywords: ["brief", "synthèse"], run: () => (wide ? setDock("brief") : onBrief({ threadId: c.threadId, displayName: c.displayName })) }]
        : []),
    );
  }
  commands.push(...inboxCommands(ask), ...appCommands.filter((c) => c.id !== "go:inbox"));

  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e) => {
    if (e.defaultPrevented) return;
    if (isSwitcherKey(e)) {
      if (overlayOpen() && !switching) return;
      e.preventDefault();
      setSwitching((o) => !o);
      return;
    }
    if (overlayOpen()) return;
    if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      // Échap dans la discussion : retour à la liste, sur la conversation ouverte.
      // La discussion reste ouverte : un brouillon en cours n'est jamais perdu.
      if (!current || sidebar.current?.contains(document.activeElement)) return;
      const button = itemButton(current.threadId) ?? sidebar.current?.querySelector<HTMLButtonElement>("[data-conv], [data-team]");
      if (!button) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      button.focus();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && !isTyping(e)) {
      e.preventDefault();
      step(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
      return;
    }
    if (isNewConversationKey(e)) {
      e.preventDefault();
      setStarting(true);
      return;
    }
    if (isSearchKey(e)) {
      e.preventDefault();
      focusSearch();
      return;
    }
    if (isTyping(e)) return;
    if (altLetter(e) === "r") {
      e.preventDefault();
      if (!catching) void catchUp();
      return;
    }
    const action = conversationActionFromKey(e);
    const target = action && targeted();
    if (action && target) {
      e.preventDefault();
      runOn(target, action);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** ↑/↓ dans la liste : d'une conversation à l'autre, sans l'ouvrir (Entrée l'ouvre). */
  const onListKey = (e: React.KeyboardEvent) => {
    // Ctrl+Maj+↑/↓ sur un favori : le monter ou le descendre.
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const id = (document.activeElement as HTMLElement | null)?.dataset.conv;
      if (id && isFavorite(id) && !query) {
        e.preventDefault();
        moveFavorite(id, e.key === "ArrowDown" ? 1 : -1);
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const buttons = [...(sidebar.current?.querySelectorAll<HTMLButtonElement>("[data-conv], [data-team]") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || !buttons.length) return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), buttons.length - 1);
    buttons[to].focus();
    buttons[to].scrollIntoView({ block: "nearest" });
  };

  // ── Glisser-déposer entre sections ─────────────────────────────────────
  /**
   * Range une conversation dans Favoris (à une place donnée), Discussions (hors des favoris
   * et des archives) ou Archivées. Toutes sont suivies.
   * Un toast propose d'annuler.
   */
  const moveTo = async (c: WatchEntity, target: DropTarget, index?: number) => {
    const id = c.threadId;
    const prevFavs = [...favorites];
    const wasFav = prevFavs.includes(id);
    const wasArchived = id in archived;
    const fail = (r: { ok: boolean; error?: string }) => {
      if (!r.ok) toast.error("Déplacement impossible", { description: r.error });
      return !r.ok;
    };
    if (target === "archived") return archive(c, true);
    // Ranger une conversation archivée ailleurs la sort d'abord des archives.
    if (wasArchived && fail(await trame.setArchived(id, false))) return;
    if (target === "favorites") {
      const order = prevFavs.filter((t) => t !== id);
      const at = index === undefined ? order.length : Math.max(0, Math.min(index, order.length));
      order.splice(at, 0, id);
      if (wasFav) {
        if (order.join("\n") !== prevFavs.join("\n") && fail(await trame.reorderFavorites(order))) return;
        return;
      }
      if (fail(await trame.toggleFavorite(id))) return;
      if (at < order.length - 1 && fail(await trame.reorderFavorites(order))) return;
      setCollapsed((st) => ({ ...st, favorites: false }));
    } else {
      if (!wasFav && !wasArchived) return;
      if (wasFav && fail(await trame.toggleFavorite(id))) return;
      setCollapsed((st) => ({ ...st, recent: false }));
    }
    // Annuler défait exactement ce qui vient d'être fait, avec les mêmes actions.
    const undo = async () => {
      if (wasArchived) await trame.setArchived(id, true);
      if (target === "favorites") return void (await trame.toggleFavorite(id));
      if (wasFav) {
        await trame.toggleFavorite(id);
        await trame.reorderFavorites(prevFavs);
      }
    };
    const text = target === "favorites" ? `${c.displayName} ajoutée aux favoris` : wasFav ? `${c.displayName} retirée des favoris` : `${c.displayName} désarchivée`;
    toast.success(text, { action: { label: "Annuler", onClick: () => void undo() } });
  };

  /** Archiver (ou désarchiver) : la conversation quitte les sections, rien n'est supprimé. */
  const archive = async (c: WatchEntity, on: boolean) => {
    const res = await trame.setArchived(c.threadId, on);
    if (!res.ok) return void toast.error(on ? "Archivage impossible" : "Désarchivage impossible", { description: res.error });
    if (!on) return void doneFlashes.flash(rowDone(c.threadId), `${c.displayName} désarchivée`);
    if (c.threadId === selected) setSelected(null);
    toast.success(`${c.displayName} archivée`, {
      description: "Elle revient d'elle-même au prochain message reçu.",
      action: { label: "Annuler", onClick: () => void trame.setArchived(c.threadId, false) },
    });
  };
  /** Notifications de Teams coupées (ou rétablies) pour cette conversation, dans Teams même. */
  const mute = async (c: WatchEntity, on: boolean) => {
    const res = await trame.setMuted(c.threadId, on);
    if (!res.ok) return void toast.error(on ? "Notifications non coupées" : "Notifications non rétablies", { description: res.error });
    doneFlashes.flash(rowDone(c.threadId), on ? `Notifications coupées dans Teams : ${c.displayName}` : `Notifications rétablies dans Teams : ${c.displayName}`);
  };
  const markHandled = async (c: WatchEntity) => {
    listHold.thaw();
    const { discards, undo, settled } = trame.markHandled(c.threadId);
    // Le toast vit exactement le temps où l'on peut annuler.
    const id = discards
      ? toast.success(`${c.displayName} marquée comme traitée`, {
          description: "La réponse ou la relance préparée est écartée.",
          duration: Infinity,
          action: { label: "Annuler", onClick: undo },
        })
      : null;
    const res = await settled;
    if (id !== null) toast.dismiss(id);
    if (!res.ok) return void toast.error("Marquer comme traité impossible", { description: res.error });
    if (!discards) doneFlashes.flash(rowDone(c.threadId), `${c.displayName} marquée comme traitée`);
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [dragging, setDragging] = useState<WatchEntity | null>(null);
  const [overGroup, setOverGroup] = useState<GroupId | null>(null);
  // Place d'insertion dans Favoris (avant le favori d'indice n), pendant le survol.
  const [insertAt, setInsertAt] = useState<number | null>(null);
  // Le clic qui termine un glisser-déposer n'ouvre pas la conversation.
  const dragged = useRef(false);

  // Position réelle du pointeur pendant le glisser (voir livePointer).
  useEffect(() => {
    if (!dragging) return;
    const track = (e: PointerEvent) => (livePointer = { x: e.clientX, y: e.clientY });
    window.addEventListener("pointermove", track, true);
    return () => {
      window.removeEventListener("pointermove", track, true);
      livePointer = null;
    };
  }, [dragging]);

  const onDragStart = (e: DragStartEvent) => {
    dragged.current = true;
    const start = e.activatorEvent as PointerEvent;
    livePointer = { x: start.clientX, y: start.clientY };
    setDragging(items.find((c) => c.threadId === e.active.id) ?? null);
  };
  const onDragMove = (e: DragMoveEvent) => {
    const over = e.over;
    const group = (over?.data.current?.group as GroupId | undefined) ?? null;
    setOverGroup(group);
    if (group !== "favorites" || !over) return setInsertAt(null);
    const favId = over.data.current?.favId as string | undefined;
    if (!favId) return setInsertAt(grouped.favorites.length);
    const y = livePointer?.y ?? (e.activatorEvent as PointerEvent).clientY + e.delta.y;
    const i = grouped.favorites.findIndex((c) => c.threadId === favId);
    const rect = document.querySelector(`[data-drop="fav:${CSS.escape(favId)}"]`)?.getBoundingClientRect();
    if (!rect) return setInsertAt(null);
    setInsertAt(y < rect.top + rect.height / 2 ? i : i + 1);
  };
  const endDrag = () => {
    setDragging(null);
    setOverGroup(null);
    setInsertAt(null);
    requestAnimationFrame(() => (dragged.current = false));
  };
  const onDragEnd = (e: DragEndEvent) => {
    const c = dragging;
    const group = overGroup;
    const at = insertAt;
    endDrag();
    if (!c || !group || !e.over || !isDropTarget(group)) return;
    if (group === "favorites") {
      // L'indice compte la conversation déplacée elle-même : on la retire avant d'insérer.
      const from = favorites.indexOf(c.threadId);
      const index = at === null ? undefined : from >= 0 && from < at ? at - 1 : at;
      if (from >= 0 && index === from) return;
      return void moveTo(c, "favorites", index);
    }
    if (group === groupOf(c)) return;
    void moveTo(c, group);
  };

  /** Une ligne de la liste : la conversation, son étoile au survol et son menu contextuel. */
  const row = (c: WatchEntity) => {
    const fav = isFavorite(c.threadId);
    const at = favorites.indexOf(c.threadId);
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <DraggableRow id={c.threadId} name={c.displayName} group={groupOf(c)} favId={fav && !query && filter === "all" ? c.threadId : undefined}>
            <SidebarItem
              c={c}
              draft={draftOf.get(c.threadId) ?? null}
              followUp={followUpOf.get(c.threadId)?.question ?? null}
              attention={attention.get(c.threadId) ?? null}
              active={c.threadId === current?.threadId}
              onClick={() => !dragged.current && select(c.threadId)}
            />
            <span className="absolute top-1 right-1 flex opacity-0 linger group-hover/row:opacity-100 group-hover/row:delay-0 group-has-[button:focus-visible]/row:opacity-100">
              <FavoriteStar favorite={fav} name={c.displayName} onToggle={() => toggleFavorite(c)} />
              <RowMenuButton name={c.displayName} />
            </span>
            <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center">
              <DoneBadge flashKey={rowDone(c.threadId)} className="size-5 rounded-full bg-background p-0.5 shadow-xs" />
            </span>
          </DraggableRow>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          <ContextMenuItem onSelect={() => toggleFavorite(c)}>
            {fav ? <StarOff /> : <Star />}
            {fav ? "Retirer des favoris" : "Ajouter aux favoris"}
            <ContextMenuShortcut>Alt+F</ContextMenuShortcut>
          </ContextMenuItem>
          {fav && favorites.length > 1 && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem disabled={at <= 0} onSelect={() => moveFavorite(c.threadId, -1)}>
                <ArrowUp />
                Monter
                <ContextMenuShortcut>Ctrl+Maj+↑</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={at >= favorites.length - 1} onSelect={() => moveFavorite(c.threadId, 1)}>
                <ArrowDown />
                Descendre
                <ContextMenuShortcut>Ctrl+Maj+↓</ContextMenuShortcut>
              </ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => runOn(c, "read")}>
            <CheckCheck />
            Marquer comme traité
            <ContextMenuShortcut>Alt+M</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void mute(c, !c.muted)}>
            {c.muted ? <Bell /> : <BellOff />}
            {c.muted ? "Réactiver les notifications Teams" : "Couper les notifications Teams"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          {c.threadId in archived ? (
            <ContextMenuItem onSelect={() => void archive(c, false)}>
              <ArchiveRestore />
              Désarchiver
              <ContextMenuShortcut>Alt+A</ContextMenuShortcut>
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onSelect={() => void archive(c, true)}>
              <Archive />
              Archiver
              <ContextMenuShortcut>Alt+A</ContextMenuShortcut>
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  const catchUp = async () => {
    setCatching(true);
    const res = await trame.catchUp();
    setCatching(false);
    if (!res.ok) return toast.error("Rattrapage impossible", { description: `${res.error} Aucun message n'a été perdu.` });
    const n = res.queued ?? 0;
    const unread = res.unread ?? 0;
    // Des non-lus, mais aucune réponse préparée (rédaction impossible, groupe sans mention…) :
    // ne pas dire « aucun message non lu ».
    if (n === 0 && unread > 0) {
      return void toast.warning(`Aucune réponse préparée pour ${unread} non-lu${unread > 1 ? "s" : ""}`, { description: "Messages de groupe sans mention ou les tiens : Trame n'y répond pas. Une rédaction impossible est notée dans le Journal." });
    }
    toast[n > 0 ? "success" : "info"](n > 0 ? `${n} réponse${n > 1 ? "s" : ""} à relire` : "Aucun message non lu");
  };

  const shownView = browsing ? "teams" : filter;

  return (
    <div className="flex h-full min-h-0">
      <QuickSwitcher
        open={switching}
        onOpenChange={setSwitching}
        items={everything}
        commands={commands}
        searches={searches}
        attention={(c) => attention.has(c.threadId)}
        favorite={(c) => isFavorite(c.threadId)}
        onPick={(threadId) => {
          // Une recherche en cours pourrait cacher la conversation choisie dans la liste.
          if (query && !all.some((c) => c.threadId === threadId)) setQuery("");
          goTo(threadId, "composer");
        }}
      />
      <ResizableListPane
        as="aside"
        paneRef={sidebar}
        data-tour="sidebar"
        label="Largeur de la liste des discussions"
        className="flex w-64 shrink-0 flex-col border-r lg:w-72 3xl:w-80"
        reservedWidth={300 + (wide && dock ? BRIEF_WIDTH : 0)}
        width={trame.paneWidths.conversationListWidth}
        onResize={(width) => trame.setPaneWidth("conversationListWidth", width)}
      >
        <PaneHeader title="Discussions">
          <MoreMenu busy={catching}>
            <DropdownMenuItem disabled={catching} onSelect={() => void catchUp()}>
              <History /> Rattraper les non-lus <DropdownMenuShortcut>Alt+R</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setBrowsingActivity(true)}>
              <AtSign /> Activité Teams
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setBrowsingOlder(true)}>
              <Clock /> Anciennes conversations
            </DropdownMenuItem>
          </MoreMenu>
          <IconAction label="Nouvelle conversation" hint="Nouvelle conversation · Ctrl+N" onClick={() => setStarting(true)}>
            <SquarePen />
          </IconAction>
          <OlderConversations
            trame={trame}
            open={browsingOlder}
            onOpenChange={setBrowsingOlder}
            onOpened={(threadId) => {
              revealInList();
              setSelected(threadId);
            }}
          />
          <TeamsActivity
            trame={trame}
            open={browsingActivity}
            onOpenChange={setBrowsingActivity}
            onOpened={(threadId, hit) => {
              revealInList();
              // Sur le message concerné quand la ligne en désigne un (mention, réaction, enregistré).
              select(threadId, hit ?? null);
            }}
          />
          <NewConversation
            trame={trame}
            open={starting}
            onOpenChange={setStarting}
            onOpened={(threadId) => {
              revealInList();
              setSelected(threadId);
            }}
          />
        </PaneHeader>
        <div data-tour="search" className="px-3 pb-2">
          <ListSearch
            ref={searchInput}
            value={query}
            onChange={setQuery}
            placeholder="Rechercher"
            label={browsing ? "Rechercher une équipe, un canal ou un message" : "Rechercher une discussion ou un message"}
          />
        </div>
        {trame.connected && trame.state.readiness.page === "waiting" && (
          // Teams se charge dans sa fenêtre : rien n'est en erreur, les actions attendent leur tour.
          <p role="status" className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
            Teams se connecte… les nouveaux messages et les envois arrivent dans un instant.
          </p>
        )}
        <ScrollArea className="min-h-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
          <DndContext
            sensors={sensors}
            collisionDetection={innermost}
            onDragStart={onDragStart}
            onDragMove={onDragMove}
            // onDragMove part avant que dnd-kit ne change de cible : onDragOver donne la cible à jour.
            onDragOver={onDragMove}
            onDragEnd={onDragEnd}
            onDragCancel={endDrag}
            accessibility={{ announcements, screenReaderInstructions: { draggable: "" } }}
          >
          <nav aria-label={browsing ? "Équipes et canaux" : "Discussions"} onKeyDown={onListKey} {...listHold.handlers} className="flex flex-col px-2 pb-3">
            {(!query || browsing) && (
              <Segment
                variant="tabs"
                className="mx-1 mb-1"
                label="Ce que montre la liste"
                value={shownView}
                onChange={(v) => {
                  if (v !== "teams") setFilter(v);
                  trame.setInboxView(v === "teams" ? "teams" : "chats");
                }}
                options={VIEWS.map((v) => (v.value === "pending" && attention.size > 0 ? { ...v, count: attention.size } : v))}
              />
            )}
            {browsing && (
              <TeamsBrowser
                {...teams}
                query={query}
                opened={trame.teamsOpen}
                active={current?.threadId ?? null}
                onToggle={trame.setTeamsOpen}
                onOpen={select}
                onRetry={teams.reload}
              />
            )}
            {!browsing && GROUPS.map((g) => {
              const list = shownGroups[g.id];
              // Pendant un glisser, chaque section s'affiche même vide : on peut y déposer.
              const empty = list.length === 0;
              if (empty && !(dragging && !query)) return null;
              const closed = collapsed[g.id] && !query;
              const state = !dragging ? "idle" : overGroup !== g.id ? (isDropTarget(g.id) ? "target" : "idle") : isDropTarget(g.id) ? "over" : "refused";
              return (
                <DropSection key={g.id} group={g.id} state={state} label={g.label}>
                  <button
                    type="button"
                    aria-expanded={!closed}
                    onClick={() => setCollapsed((s) => ({ ...s, [g.id]: !s[g.id] }))}
                    className="flex w-full items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <ChevronRight className={cn("size-3.5 transition-transform", !closed && "rotate-90")} />
                    {g.label}
                    <span className="ml-auto font-normal tabular-nums">{list.length}</span>
                  </button>
                  <AnimatePresence initial={false}>
                    {!closed && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        className="overflow-hidden"
                      >
                        {empty ? (
                          <p className="mx-2 mb-1 rounded-xl border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">Déposer ici</p>
                        ) : (
                          <ul className="flex flex-col" aria-label={g.id === "favorites" ? "Favoris, dans l'ordre choisi" : undefined}>
                            {list.map((c, i) => (
                              <li key={c.threadId} className="relative [content-visibility:auto] [contain-intrinsic-size:auto_56px]">
                                {g.id === "favorites" && insertAt === i && <InsertLine edge="top" />}
                                {row(c)}
                                {g.id === "favorites" && insertAt === list.length && i === list.length - 1 && <InsertLine edge="bottom" />}
                              </li>
                            ))}
                          </ul>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </DropSection>
              );
            })}
            {!browsing && all.length === 0 && (
              query ? (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">Aucune discussion à ce nom.</p>
              ) : filter === "pending" ? (
                <EmptyState compact icon={CheckCheck} title="Rien à traiter">Les messages non lus et les réponses à relire arrivent ici.</EmptyState>
              ) : (
                <EmptyState compact icon={MessagesSquare} title="Aucune discussion">Tes conversations Teams s'affichent ici dès qu'elles sont lues.</EmptyState>
              )
            )}
            <MessageSearchResults trame={trame} query={query} onOpen={(h) => h.threadId && select(h.threadId, h)} />
          </nav>
          <DragOverlay dropAnimation={null}>
            {dragging && <DragPreview c={dragging} group={overGroup} />}
          </DragOverlay>
          </DndContext>
        </ScrollArea>
      </ResizableListPane>

      <main ref={discussion} className="min-w-0 flex-1">
        {current ? (
          <DiscussionView
            key={current.threadId}
            trame={trame}
            conversation={current}
            draft={draftOf.get(current.threadId) ?? null}
            found={found?.threadId === current.threadId ? found : null}
            browsed={channel !== null}
            favorite={isFavorite(current.threadId)}
            onFavorite={() => toggleFavorite(current)}
            onBrief={(t) => (wide ? setDock((d) => (d === "brief" ? null : "brief")) : onBrief(t))}
            reflectionOpen={dock === "reflection"}
            onReflection={(open) => setDock((d) => (open ? "reflection" : d === "reflection" ? null : d))}
            autoReflection={wide}
            onOpenMessage={(hit) => hit.threadId && select(hit.threadId, hit)}
            canOpen={(threadId) => items.some((c) => c.threadId === threadId) || findChannel(teams.listing?.teams ?? [], threadId) !== null}
          />
        ) : (
          <EmptyState icon={attention.size > 0 ? InboxIcon : CheckCheck} title={attention.size > 0 ? "Choisis une discussion" : "Rien à traiter"}>
            Quand on t'écrit, la discussion remonte en haut avec la réponse proposée.
          </EmptyState>
        )}
      </main>

      {/* Résumé ancré à droite : il pousse la discussion au lieu de la recouvrir, et suit
          la discussion choisie dans la barre latérale. */}
      <AnimatePresence initial={false}>
        {dock === "reflection" && wide && (
          <motion.aside
            key="reflection"
            aria-label="Réflexion du modèle"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: BRIEF_WIDTH, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={spring}
            className="shrink-0 overflow-hidden border-l bg-sidebar"
          >
            <div className="h-full" style={{ width: BRIEF_WIDTH }}>
              <ReflectionPanel trame={trame} onClose={() => setDock(null)} />
            </div>
          </motion.aside>
        )}
        {dock === "brief" && wide && current && trame.briefPrefs.enabled && (
          <motion.aside
            key="brief"
            aria-label="Résumé de la discussion"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: BRIEF_WIDTH, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={spring}
            className="shrink-0 overflow-hidden border-l bg-sidebar"
          >
            <div className="h-full" style={{ width: BRIEF_WIDTH }}>
              <Suspense fallback={null}>
                <BriefSheet
                  dock
                  trame={trame}
                  target={{ threadId: current.threadId, displayName: current.displayName }}
                  onClose={() => setDock(null)}
                />
              </Suspense>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
      {/* Fenêtre étroite : la réflexion s'ouvre en tiroir, seulement à la demande. */}
      <Sheet open={dock === "reflection" && !wide} onOpenChange={(o) => !o && setDock(null)}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-[420px] [&>button]:hidden" onOpenAutoFocus={(e) => e.preventDefault()}>
          <SheetTitle className="sr-only">Réflexion du modèle</SheetTitle>
          <ReflectionPanel trame={trame} onClose={() => setDock(null)} />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function SidebarItem({ c, draft, followUp, attention, active, onClick }: { c: WatchEntity; draft: DraftItem | null; followUp: string | null; attention: AttentionReason | null; active: boolean; onClick: () => void }) {
  // Comme Teams : le dernier message ; à défaut, la règle de la conversation ou sa sorte.
  const preview = draft && !draft.stale ? draft.incoming : followUp ? `Toi : ${followUp}` : c.lastPreview || (c.namedPeople.length ? `réagit à ${c.namedPeople.join(", ")}` : KIND[c.surface]);
  // Ouverte au clavier (Alt+↓, Ctrl+K), la conversation peut être hors de vue : on l'y ramène.
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const markers = rowMarkers(c, attention);
  const descId = useId();
  // Au clavier, la ligne ouvre l'infobulle de ses repères, comme le survol.
  const [keyboard, setKeyboard] = useState(false);
  return (
    <>
    <button
      ref={ref}
      type="button"
      data-conv={c.threadId}
      onClick={onClick}
      onFocus={(e) => setKeyboard(e.currentTarget.matches(":focus-visible"))}
      onBlur={() => setKeyboard(false)}
      aria-current={active ? "true" : undefined}
      aria-describedby={markers.length ? descId : undefined}
      className={cn(
        "relative flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors",
        active ? "text-foreground" : "hover:bg-accent/60"
      )}
    >
      {active && <motion.span layoutId="inbox-active" transition={spring} className="absolute inset-0 rounded-xl bg-secondary" />}
      {c.surface === "group" && (c.faces?.length ?? 0) >= 2 ? (
        <GroupAvatar name={c.displayName} faces={c.faces} className="relative size-8" />
      ) : (
        <InitialsAvatar name={c.displayName} presence={c.presence} className="relative size-8" />
      )}
      <span className="relative flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-sm", attention && "font-semibold")}>
            {c.displayName}
          </span>
          {/* Au survol, l'étoile et ⋮ prennent la place de l'heure : ils ne la recouvrent pas. */}
          <span className={cn("shrink-0 text-xs text-muted-foreground tabular-nums group-hover/row:invisible group-hover/row:w-12 group-has-[button:focus-visible]/row:invisible group-has-[button:focus-visible]/row:w-12", !c.lastActivity && "w-0")}>{c.lastActivity}</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            <MessageText text={preview} interactive={false} markdown />
          </span>
          {markers.length > 0 && <RowMarkers markers={markers} forceOpen={keyboard} onClose={() => setKeyboard(false)} />}
        </span>
      </span>
    </button>
    {markers.length > 0 && (
      <span id={descId} hidden>
        {markers.map((m) => m.tip).join(". ")}
      </span>
    )}
    </>
  );
}

type Marker = { id: "auto" | "attention" | "quiet"; tip: string };

/**
 * Repères d'une ligne, dans un ordre fixe : le mode Auto (un réglage, en neutre), puis le point
 * « À traiter », le même quelle que soit la raison (l'infobulle la dit). Un non-lu en sourdine
 * ou archivé n'est pas à traiter : point neutre.
 */
function rowMarkers(c: WatchEntity, attention: AttentionReason | null): Marker[] {
  const out: Marker[] = [];
  if (c.mode === "auto") out.push({ id: "auto", tip: AUTO_HINT });
  if (attention) out.push({ id: "attention", tip: ATTENTION_TIP[attention] });
  else if (c.unread) out.push({ id: "quiet", tip: c.muted ? "Message non lu, notifications coupées" : "Message non lu, conversation archivée" });
  return out;
}

function RowMarkers({ markers, forceOpen, onClose }: { markers: Marker[]; forceOpen: boolean; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <Tooltip
      open={forceOpen || hover}
      onOpenChange={(o) => {
        setHover(o);
        // Échap la ferme vraiment : restée ouverte, elle gardait la touche et une fenêtre ouverte par-dessus ne se fermait plus.
        if (!o) onClose();
      }}
    >
      <TooltipTrigger asChild>
        <span aria-hidden className="flex shrink-0 items-center gap-1.5">
          {markers.map((m) =>
            m.id === "auto" ? (
              <Bot key={m.id} className="size-3.5 text-muted-foreground" />
            ) : (
              <span key={m.id} className={cn("size-2 rounded-full", m.id === "attention" ? "bg-link" : "bg-muted-foreground/50")} />
            )
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="flex max-w-64 flex-col items-start gap-0.5">
        {markers.map((m) => (
          <span key={m.id}>{m.tip}</span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

/** Étoile au survol d'une ligne (ou au focus) : épingle la conversation dans « Favoris ».
 *  Hors de l'ordre de tabulation : au clavier, Alt+F ou le menu contextuel. */
/** Clé de la coche d'une ligne : un geste sur cette conversation vient d'être confirmé. */
const rowDone = (threadId: string) => `row:${threadId}`;

function FavoriteStar({ favorite, name, onToggle }: { favorite: boolean; name: string; onToggle: () => void }) {
  const label = favorite ? `Retirer ${name} des favoris` : `Ajouter ${name} aux favoris`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          tabIndex={-1}
          aria-label={label}
          aria-pressed={favorite}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <Star className={cn("size-4", favorite && "fill-favorite text-favorite")} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{favorite ? "Retirer des favoris" : "Ajouter aux favoris"} · Alt+F</TooltipContent>
    </Tooltip>
  );
}


// ── Glisser-déposer ─────────────────────────────────────────────────────────

type DropTarget = GroupId;
/** Chaque section reçoit une conversation : Favoris l'épingle, Discussions la désépingle, Archivées l'archive. */
const isDropTarget = (g: GroupId | null): g is DropTarget => g !== null;

/**
 * Position du pointeur à l'écran pendant un glisser. Les coordonnées de dnd-kit ajoutent
 * le défilement de la liste : une fois la liste défilée, elles visent une autre section.
 */
let livePointer: { x: number; y: number } | null = null;

/**
 * Cible sous le pointeur, lue dans la page telle qu'elle est : les sections vides qui paraissent
 * au début du glisser (et s'animent) décalent les autres, et les mesures de dnd-kit prises au
 * départ ne le voient pas. Le favori survolé l'emporte sur sa section (ligne d'insertion).
 */
const innermost: CollisionDetection = ({ pointerCoordinates, droppableContainers }) => {
  const at = livePointer ?? pointerCoordinates;
  if (!at) return [];
  const live = new Set(droppableContainers.filter((d) => !d.disabled).map((d) => String(d.id)));
  const hits = document
    .elementsFromPoint(at.x, at.y)
    .map((el) => (el as HTMLElement).dataset?.drop)
    .filter((id): id is string => !!id && live.has(id));
  return [...new Set(hits)]
    .sort((a, b) => Number(b.startsWith("fav:")) - Number(a.startsWith("fav:")))
    .map((id) => ({ id }));
};

const nameOf = (data: unknown) => (data as { name?: string } | undefined)?.name ?? "la conversation";
const announcements = {
  onDragStart: ({ active }: { active: { data: { current?: unknown } } }) => `${nameOf(active.data.current)} saisie.`,
  onDragOver: ({ over }: { over: { data: { current?: unknown } } | null }) => {
    const g = (over?.data.current as { group?: GroupId } | undefined)?.group;
    if (!g) return undefined;
    const label = GROUPS.find((x) => x.id === g)?.label;
    return isDropTarget(g) ? `Au-dessus de ${label}.` : `${label} : dépôt impossible.`;
  },
  onDragEnd: () => undefined,
  onDragCancel: () => "Déplacement annulé.",
};

/** Ligne déplaçable à la souris (au-delà de 6 px, pour qu'un clic reste un clic) ; au clavier, le menu contextuel. */
function DraggableRow({
  id,
  name,
  group,
  favId,
  children,
  ref,
  onPointerDown,
  ...rest
}: { id: string; name: string; group: GroupId; favId?: string; children: React.ReactNode } & React.ComponentProps<"div">) {
  const drag = useDraggable({ id, data: { group, name } });
  // Un favori est aussi une cible : il place la ligne d'insertion avant ou après lui.
  const drop = useDroppable({ id: `fav:${id}`, data: { group: "favorites", favId }, disabled: !favId });
  return (
    <div
      {...rest}
      data-drop={favId ? `fav:${id}` : undefined}
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      // Le menu contextuel (appui long au toucher) et le glisser écoutent tous deux le pointeur.
      onPointerDown={(e) => {
        onPointerDown?.(e);
        drag.listeners?.onPointerDown?.(e);
      }}
      className={cn("group/row relative touch-none", drag.isDragging && "opacity-40", rest.className)}
    >
      {children}
    </div>
  );
}

/** Section de la liste, cible de dépôt (Favoris, Discussions, Archivées). */
function DropSection({ group, state, label, children }: { group: GroupId; state: "idle" | "target" | "over" | "refused"; label: string; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `group:${group}`, data: { group } });
  return (
    <section
      ref={setNodeRef}
      data-drop={`group:${group}`}
      aria-label={label}
      className={cn(
        // Sections jointives (marge intérieure, pas d'espace entre elles) : aucun trou où le dépôt se perdrait.
        "relative -mx-1 rounded-2xl px-1 py-1.5 transition-colors duration-150",
        state === "target" && "bg-accent/30",
        state === "over" && "bg-primary/10 ring-1 ring-primary/40",
        state === "refused" && "bg-muted/60 opacity-60"
      )}
    >
      {children}
    </section>
  );
}

function InsertLine({ edge }: { edge: "top" | "bottom" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute right-2 left-2 z-10 h-0.5 rounded-full bg-primary",
        // Dans la ligne : content-visibility rogne tout ce qui dépasse.
        edge === "top" ? "top-0" : "bottom-0"
      )}
    />
  );
}

/** Aperçu sous le pointeur : la conversation, et ce que le dépôt va faire (ou pourquoi il est refusé). */
function DragPreview({ c, group }: { c: WatchEntity; group: GroupId | null }) {
  const hint = group === "favorites" ? "Favoris" : group === "recent" ? "Discussions" : group === "archived" ? "Archiver" : null;
  return (
    <div className="flex w-72 cursor-grabbing items-center gap-3 rounded-xl border bg-popover px-2 py-2 shadow-lg">
      <InitialsAvatar name={c.displayName} className="size-8" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{c.displayName}</span>
        {hint && <span className="truncate text-xs text-link">{hint}</span>}
      </span>
    </div>
  );
}

/**
 * « … » au survol d'une ligne : ouvre le même menu que le clic droit, là où est le bouton.
 * Hors de l'ordre de tabulation comme l'étoile : au clavier, touche Menu ou Maj+F10.
 */
function RowMenuButton({ name }: { name: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Actions pour ${name}`}
          aria-haspopup="menu"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.left, clientY: r.bottom + 2 }));
          }}
          className="grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <EllipsisVertical className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>Actions · Maj+F10</TooltipContent>
    </Tooltip>
  );
}
