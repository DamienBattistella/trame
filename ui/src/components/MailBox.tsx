import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { AlertTriangle, Archive, ArrowLeft, Brain, CalendarDays, Check, Download, EllipsisVertical, ExternalLink, FilePen, FileText, Flag, FlagOff, Folder, Forward, ImageIcon, Inbox, Loader2, Lock, Mail, MailCheck, MailOpen, Mails, Maximize2, MessageCircle, Minimize2, Paperclip, Pencil, RefreshCw, Reply, ReplyAll, SearchX, Send, SendHorizontal, ShieldAlert, SmilePlus, Trash2, Video, WandSparkles, X } from "lucide-react";
import { toast } from "sonner";
import { CANCELLED, type Result, type Trame } from "@/api";
import { MAIL_REACTIONS, reactionPeople, type MailAttachment, type MailDraft, type MailFocus, type MailFolder, type MailFolderCounts, type MailMessage, type MailPerson, type MailReactionKey, type MailSubFolder, type MeetingAnswer, type PendingFile, type ReactionCount } from "@/types";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { MeetingCard, MeetingStrip, type Answer } from "@/components/MailMeeting";
import { useAgentContext, useAgentScreen } from "@/lib/agentContext";
import { ANSWERS, answerable, inviteOf, RECEIVED_LABEL, rsvpDone, rsvpFailed, splitTeamsFooter, teamsJoinIn } from "@/lib/mailMeeting";
import { ANSWER_ICON } from "@/components/Rsvp";
import { joinMeeting } from "@/components/CallControls";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/IconAction";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ComposerTextarea } from "@/components/ComposerTextarea";
import { expandFinalEmoticon } from "@/lib/emoticons";
import { tidyText } from "@/lib/tidyText";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { expandedProposalTextarea, isReplyProposalShortcut, ProposeReplyButton, ReplyProposal, replyComposerSurface, replyProposalTextarea } from "@/components/ReplyProposal";
import { ReflectionPanel } from "@/components/ReflectionPanel";
import { BadgedAvatar, Segment } from "@/components/kit";
import { PersonPopover, usePeopleIndex } from "@/components/PersonCard";
import type { PeopleIndex } from "@/lib/people";
import { ImageViewer } from "@/components/ImageViewer";
import { PendingFiles } from "@/components/PendingFiles";
import { isEditingDraft, MailDraftEditor } from "@/components/MailDraftEditor";
import { MailDraftSend } from "@/components/MailDraftSend";
import { ResizableListPane } from "@/components/ResizableListPane";
import { isDesktop, openExternal, outlookWebOpen, saveMailEml } from "@/desktop";
import { cn } from "@/lib/utils";
import { doneFlashes } from "@/lib/doneFlash";
import { DoneIcon } from "@/components/ui/done-check";
import { addFiles, DEFAULT_LIMITS, downloadBase64, OUTLOOK_WEB_LIMITS, humanSize, imageMime, isImageFile, limitsText, pastedFiles } from "@/lib/attachments";
import { useMedia } from "@/lib/useMedia";
import { onSectionRequest } from "@/lib/sectionRequest";
import { ListSearch } from "@/components/ListSearch";
import { EmptyState } from "@/components/EmptyState";
import { ListSkeleton } from "@/components/LoadState";
import { PaneHeader } from "@/components/PageHeader";
import { clearMailRequest, mailActionFromKey, overlayOpen, pendingMail, type MailAction } from "@/lib/shortcuts";
import { useHeldList, useListHold } from "@/lib/useHeldList";
import { changeMailInbox, endMailGesture, mailWatchState, READ_MS, setMailWatch, setMailInbox, staleThreads, startMailGesture, subscribeMailWatch } from "@/lib/mailWatch";
import { announcesAttachment, applyConfirmedMailReactions, reactOnMail, confirmationHolds, expectedAddresses, forwardAddresses, forwardTarget, fullDate, gestureFailure, gestureTarget, isSecret, mailBody, mailConversation, mailConversationAfterMove, mailHint, mailNeedsOutlookSignIn, mailFocusCounts, mailPreview, mailRows, mailThreadNewestFirst, mailWaiting, mailTransient, mailFailureView, mailRetryDelay, MAIL_QUIET_TRIES, outsiders, replyRecipients, replyTarget, samePerson, threadFor, waitingLine, who, emlFileName, folderUnread, countsAfterRead, outlookFolderUrl, isEmptyable, emptyConfirm, emptyOutcome, type EmptyableFolder } from "@/lib/mail";
import { outlookRows, SEARCH_MAX } from "@/lib/mailSearch";
import { foundTargets, insertMails, mailIds, neighborConversation, reopensMoved, replaceMail, undoGroup, undoNotice, undoStack, type MovedThread } from "@/lib/mailUndo";
import { useMailSearch } from "@/lib/useMailSearch";
import { PREFETCH_DELAY_MS, PREFETCH_PAUSE_MS, prefetchTargets, runPrefetch } from "@/lib/mailPrefetch";
import { useMailPhoto, useWantMailPhotos } from "@/lib/mailPhotos";
import { MessageText } from "@/components/MessageText";
import { MAIL_TEXT, MailLegal, MailRichBody, renderMailMarkdown, TeamsDetails } from "@/components/MailRichBody";
import { looksLikeMarkdown } from "@/lib/mailMarkdown";

const FOCUS: readonly { value: MailFocus; label: string }[] = [
  { value: "focused", label: "Prioritaire" },
  { value: "other", label: "Autres" },
  { value: "all", label: "Tous" },
];

/** Les dossiers de la colonne, dans l'ordre de Proton Mail : les principaux, puis les autres. */
const FOLDERS: readonly { value: MailFolder; label: string; icon: typeof Inbox; more?: boolean }[] = [
  { value: "inbox", label: "Réception", icon: Inbox },
  { value: "starred", label: "Suivis", icon: Flag },
  { value: "drafts", label: "Brouillons", icon: FilePen },
  { value: "sentitems", label: "Envoyés", icon: SendHorizontal },
  { value: "all", label: "Tous les mails", icon: Mails, more: true },
  { value: "junkemail", label: "Indésirables", icon: ShieldAlert, more: true },
  { value: "archive", label: "Archive", icon: Archive, more: true },
  { value: "deleteditems", label: "Corbeille", icon: Trash2, more: true },
];
const folderLabel = (f: MailFolder, children: readonly MailSubFolder[] = []) => FOLDERS.find((x) => x.value === f)?.label ?? children.find((c) => c.id === f)?.name ?? "Réception";
/** Dossiers où mes propres mails dominent : la ligne montre le destinataire, pas l'expéditeur. */
const OUTGOING: ReadonlySet<MailFolder> = new Set(["sentitems", "drafts"]);

/** Ce que la zone de réponse prépare : une réponse, une réponse à tous, ou un transfert. */
type ComposeMode = "reply" | "all" | "forward";

/** Un fil lu, rangé avec sa conversation : il ne s'affiche que sous elle. */
type Thread = { id: string; messages: MailMessage[]; truncated: boolean };
type MailProposal = { text: string; messageId: string };
const mailProposals = new Map<string, Promise<Result<MailProposal>> | null>();

/**
 * Les fils ouverts et les réponses en cours pendant la session. La boîte elle-même vit dans
 * lib/mailWatch (une seule, partagée avec la veille et le rail).
 */
const memory: {
  threads: Map<string, Thread>;
  drafts: Map<string, { text: string; accepted: MailProposal | null }>;
  /** Les fichiers choisis pour la réponse, par conversation : gardés avec le texte. */
  files: Map<string, PendingFile[]>;
  /** Envoi ou brouillon non prouvé, par conversation : survit au changement de fil ou de section. */
  unproven: Map<string, "draft" | "send">;
  /** Les destinataires saisis pour un transfert, par conversation. */
  forwardTo: Map<string, string>;
  /** Les dossiers autres que la réception, lus pendant la session (la réception vit dans lib/mailWatch). */
  folders: Map<MailFolder, { messages: MailMessage[]; readAt: number }>;
  /** Non lus et total par dossier, de la dernière lecture. */
  counts: MailFolderCounts;
  /** Sous-dossiers de la boîte de réception, de la dernière lecture. */
  children: MailSubFolder[];
  /** Les pièces jointes des lignes (pastilles), par mail ; null : lecture en cours. */
  rowFiles: Map<string, MailAttachment[] | null>;
  /** Le fil ouvert : passer par une autre section ne le ferme pas. */
  open: string | null;
} = {
  open: null,
  folders: new Map(),
  counts: {},
  children: [],
  rowFiles: new Map(),
  unproven: new Map(),
  forwardTo: new Map(),
  threads: new Map(),
  drafts: new Map(),
  files: new Map(),
};

/** Lecture d'avance des fils : ce qui a déjà été demandé, et jusqu'à quand attendre après un refus. */
const prefetch = { tried: new Set<string>(), pausedUntil: 0 };

/** Les déplacements qui peuvent encore être annulés, et les identifiants qu'ils ont changés. */
const undos = undoStack();
const knownIds = mailIds();
/** Ceux que le toast affiché annonce : plusieurs à la suite n'en font qu'un, qui les annule tous. */
const announced = undoGroup();

/** `attempts` : lectures ratées de suite. */
type Failure = { message: string; status?: number; code?: string; attempts?: number };

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
function when(d: Date | null, now: Date): string {
  if (!d) return "";
  if (sameDay(d, now)) return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Hier";
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days > 0 && days < 6) {
    const day = d.toLocaleDateString("fr-FR", { weekday: "long" });
    return day.charAt(0).toUpperCase() + day.slice(1);
  }
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", ...(d.getFullYear() !== now.getFullYear() ? { year: "2-digit" } : {}) });
}

/**
 * L'avatar d'une personne d'un mail : sa photo Outlook (par son adresse), la mienne pour mes
 * mails, sinon sa photo Teams (par son nom), sinon ses initiales.
 */
function MailAvatar({ person, me, myPhoto, className }: { person: MailPerson; me: MailPerson | null; myPhoto: string | null; className?: string }) {
  const byAddress = useMailPhoto(person.address);
  const photo = (samePerson(person, me) && myPhoto) || byAddress;
  return <BadgedAvatar name={who(person)} photo={photo} className={className} aria-hidden />;
}

/** Une personne de l'en-tête d'un mail, cliquable : sa fiche en pop-over. */
function MailPersonName({ person, me, myPhoto, people, label, className }: { person: MailPerson; me: MailPerson | null; myPhoto: string | null; people: PeopleIndex; label?: string; className?: string }) {
  const byAddress = useMailPhoto(person.address);
  const photo = (samePerson(person, me) && myPhoto) || byAddress;
  return (
    <PersonPopover name={who(person)} address={person.address} photo={photo} people={people} className={className}>
      {label ?? who(person)}
    </PersonPopover>
  );
}

/** « À : Alice, Bob » avec chaque nom cliquable. */
function MailPeopleLine({ label, persons: list, me, myPhoto, people }: { label: string; persons: MailPerson[]; me: MailPerson | null; myPhoto: string | null; people: PeopleIndex }) {
  return (
    <span>
      {label} :{" "}
      {list.map((p, i) => (
        <span key={`${p.address}:${i}`}>
          {i > 0 && ", "}
          <MailPersonName person={p} me={me} myPhoto={myPhoto} people={people} />
        </span>
      ))}
    </span>
  );
}

/** ↑ / ↓ : passer au fil voisin et l'ouvrir, comme dans Outlook, d'une partie de la liste à l'autre. */
function stepRow(e: KeyboardEvent<HTMLButtonElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const all = [...(e.currentTarget.closest("ul")?.querySelectorAll<HTMLButtonElement>("button[data-conv]") ?? [])];
  const next = all[all.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.click();
}

/**
 * Boîte de réception Outlook, lue à la demande. Liste à gauche (Prioritaire, Autres, Tous), fil à droite.
 */
export function MailBox({ trame }: { trame: Trame }) {
  // La boîte, mon adresse et le droit d'envoyer : ceux de la dernière lecture, la mienne ou celle de la veille.
  const inbox = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().inbox);
  const me = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().me);
  const canSend = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().canSend);
  const readAt = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().readAt);
  // Le dossier ouvert : la réception vient de lib/mailWatch, les autres sont lus ici, à la demande.
  const folder = trame.mailFolder;
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const [folderMail, setFolderMail] = useState<MailMessage[] | null>(() => memory.folders.get(folder)?.messages ?? null);
  const [counts, setCountsState] = useState<MailFolderCounts>(memory.counts);
  const setCounts = (next: MailFolderCounts) => {
    memory.counts = next;
    setCountsState(next);
  };
  const [children, setChildrenState] = useState<MailSubFolder[]>(memory.children);
  const setChildren = (next: MailSubFolder[]) => {
    memory.children = next;
    setChildrenState(next);
  };
  const labelOf = (f: MailFolder) => folderLabel(f, children);
  const list = folder === "inbox" ? inbox : folderMail;
  const outgoing = OUTGOING.has(folder);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [open, setOpenState] = useState<string | null>(() => pendingMail() ?? memory.open);
  const { index: peopleIndex } = usePeopleIndex(trame, open ?? "");
  const [discussion, setDiscussion] = useState<{ source: Trame["mailSource"]; messageId: string } | null>(null);
  const [reflectionOpen, setReflectionOpen] = useState(false);
  useEffect(() => setReflectionOpen(false), [trame.mailSource]);
  const agent = useAgentContext();
  // Le fil voulu maintenant : une lecture lente qui aboutit après un changement de fil ne s'affiche pas.
  const wanted = useRef<string | null>(null);
  const inflightThreads = useRef<Map<string, ReturnType<Trame["mailThread"]>>>(new Map());
  const earlyThreads = useRef<Set<string>>(new Set());
  const selection = useRef(0);
  const setOpen = (conversationId: string | null) => {
    if (conversationId !== wanted.current) {
      setDiscussion(null);
      setReflectionOpen(false);
      setFocusKey(0);
    }
    selection.current += 1;
    wanted.current = conversationId;
    memory.open = conversationId;
    setOpenState(conversationId);
  };
  const [loaded, setLoaded] = useState<Thread | null>(null);
  const [threadState, setThreadState] = useState<"idle" | "loading" | "error">("idle");
  const [threadError, setThreadError] = useState<Failure | null>(null);
  // Répondre, répondre à tous ou transférer : choisi dans la zone de réponse (ou le menu de la liste).
  const [mode, setMode] = useState<ComposeMode>("reply");
  // Choisir Répondre / Transférer amène la zone de réponse et y met le curseur.
  const [focusKey, setFocusKey] = useState(0);
  const compose = (next: ComposeMode) => {
    setMode(next);
    setFocusKey((k) => k + 1);
  };
  // Une réponse à une invitation à la fois (jamais rejouée) : elle seule attend Outlook.
  const actingRef = useRef(false);
  // Le fil suivant peut finir de charger pendant que le précédent attend encore Outlook.
  const automaticRead = useRef(Promise.resolve());
  // Recherche dans la boîte déjà lue (objet, expéditeur, aperçu) : rien n'est demandé à Outlook.
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  // « Chercher … dans les mails », depuis la palette.
  useEffect(() => onSectionRequest("mail", (r) => {
    if (r.do !== "search") return;
    setQuery(r.query);
    requestAnimationFrame(() => searchInput.current?.focus());
  }), []);
  const wide = useMedia(agent?.docked ? "(min-width: 92rem)" : "(min-width: 64rem)");
  const now = new Date();
  const focus = trame.mailFocus;
  const thread = threadFor(open, loaded);
  const discussionBlocked = thread?.truncated
    ? "Fil non joint : Outlook n’a fourni qu’une partie des messages."
    : thread?.messages.some(isSecret) ? "Fil non joint en raison de sa sensibilité." : "";
  const received = thread?.messages.filter((message) => !message.draft) ?? [];
  const chosen = discussion?.source === trame.mailSource
    ? received.find((message) => message.id === discussion.messageId)
    : undefined;
  const discussionMail = chosen ?? received[received.length - 1];
  const proposalRuns = reflectionOpen ? trame.reflections.filter((run) => run.action === "mail" && run.threadId === open) : [];
  useAgentScreen({
    section: "mail",
    label: discussionBlocked ? "Fil Outlook" : discussionMail?.subject || (open ? "Fil de mails" : "Boîte de réception"),
    mail: discussionBlocked ? undefined : discussionMail,
    unavailable: discussionBlocked || (open && !discussionMail ? "Le fil Outlook sélectionné n’est pas disponible." : undefined),
  });
  const [openingOutlook, setOpeningOutlook] = useState(false);
  const reconnectOutlook = async () => {
    setOpeningOutlook(true);
    const error = await outlookWebOpen(true, true);
    setOpeningOutlook(false);
    if (error) toast.error("Impossible d’ouvrir Outlook", { description: error });
  };

  // Les compteurs des dossiers : relus avec chaque lecture, sans bloquer la liste ; un échec garde les anciens.
  const loadCounts = async () => {
    const res = await trame.mailFolders();
    if (res.ok) {
      setCounts(res.folders);
      setChildren(res.children);
    }
  };
  // `asked` : l'utilisateur a demandé la relecture, un échec lui est dit sans attendre.
  const load = async (again = true, asked = false): Promise<void> => {
    const target = folderRef.current;
    const failed = (res: { error: string; status?: number; code?: string }) =>
      setFailure((prev) => ({
        message: res.error, status: res.status, code: res.code,
        attempts: Math.max((prev?.attempts ?? 0) + 1, asked ? MAIL_QUIET_TRIES : 1),
      }));
    setLoading(true);
    void loadCounts();
    if (target !== "inbox") {
      const gen = mailWatchState().gen;
      const res = await trame.mailInbox(target);
      // Un geste fait pendant la lecture la rend périmée : relue une fois.
      if (res.ok && gen !== mailWatchState().gen && again) return load(false, asked);
      if (res.ok) {
        memory.folders.set(target, { messages: res.messages, readAt: Date.now() });
        if (!mailWatchState().me && res.me.address) setMailWatch({ me: res.me, canSend: res.canSend });
      }
      // Un autre dossier choisi pendant la lecture : celle-ci ne s'affiche pas.
      if (folderRef.current !== target) return;
      setLoading(false);
      if (res.ok) {
        setFolderMail(res.messages);
        setFailure(null);
      } else failed(res);
      return;
    }
    const gen = mailWatchState().gen;
    const res = await trame.mailInbox();
    // Un geste fait pendant la lecture : elle est périmée (elle ferait revenir un mail archivé), on relit une fois.
    if (res.ok && !setMailInbox(res.messages, res.me, res.canSend, gen) && again) return load(false, asked);
    if (folderRef.current !== "inbox") return;
    setLoading(false);
    if (res.ok) setFailure(null);
    else failed(res);
  };
  const freshFolder = (f: MailFolder) => {
    const s = mailWatchState();
    const kept = memory.folders.get(f);
    return f === "inbox" ? Boolean(s.inbox) && Date.now() - s.readAt < READ_MS : Boolean(kept) && Date.now() - kept!.readAt < READ_MS;
  };
  // Revenir sur Mails ne relit pas Graph tant que la dernière lecture (la mienne ou celle de la veille) est récente.
  useEffect(() => {
    if (!freshFolder(folder)) void load();
    else void loadCounts();
    return () => { selection.current += 1; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Changer de dossier : le fil ouvert se ferme, la recherche s'efface, le dossier s'affiche tout
  // de suite s'il a déjà été lu, et il est relu quand sa lecture date. Le dossier ouvert : relu.
  const chooseFolder = (next: MailFolder) => {
    if (next === folder) {
      void load(true, true);
      return;
    }
    folderRef.current = next;
    trame.setMailFolder(next);
    setOpen(null);
    setQuery("");
    setFailure(null);
    setLoading(false);
    setFolderMail(memory.folders.get(next)?.messages ?? null);
    if (!freshFolder(next)) void load();
  };
  // Changer de source (Teams / Outlook web) relit la boîte par la nouvelle voie et efface
  // lerreur de lancienne : sans ça, le message « pas de jeton » resterait affiché à tort.
  const sourceSeen = useRef(trame.mailSource);
  useEffect(() => {
    if (sourceSeen.current === trame.mailSource) return;
    sourceSeen.current = trame.mailSource;
    setDiscussion(null);
    undos.clear();
    toast.dismiss(announced.id());
    announced.close();
    selection.current += 1;
    setFailure(null);
    memory.folders.clear();
    memory.rowFiles.clear();
    setFolderMail(null);
    void load();
  }, [trame.mailSource]); // eslint-disable-line react-hooks/exhaustive-deps
  // Une boîte vient d'être lue (par la veille aussi) : l'échec affiché n'a plus cours.
  useEffect(() => {
    // La réception relue ne dit rien d'un autre dossier, que Trame relit de son côté.
    if (readAt) setFailure((f) => (f && folderRef.current !== "inbox" && mailTransient(f) ? f : null));
  }, [readAt]);

  /** Demande un fil à Outlook ; une lecture déjà en route est partagée. `early` : lecture d'avance. */
  const requestThread = (conversationId: string, early = false) => {
    let req = inflightThreads.current.get(conversationId);
    if (!req) {
      req = trame.mailThread(conversationId, early).finally(() => {
        if (inflightThreads.current.get(conversationId) === req) inflightThreads.current.delete(conversationId);
        earlyThreads.current.delete(conversationId);
      });
      inflightThreads.current.set(conversationId, req);
      if (early) earlyThreads.current.add(conversationId);
    }
    return req;
  };

  /**
   * Lit un fil et rend ses mails (null si la lecture a échoué ou si un autre fil a été choisi
   * entre-temps). Un fil déjà lu s'affiche tout de suite, puis est relu en fond : un mail arrivé
   * depuis change la cible de la réponse. `fresh` : relire sans vider l'affichage.
   */
  const readThread = async (conversationId: string, fresh = false): Promise<MailMessage[] | null> => {
    const known = fresh ? undefined : memory.threads.get(conversationId);
    if (known) {
      setLoaded(known);
      setThreadState("idle");
    } else {
      if (!fresh) setLoaded(null);
      if (!fresh || threadState !== "error") setThreadState("loading");
    }
    const early = earlyThreads.current.has(conversationId);
    let res = await requestThread(conversationId);
    // La lecture d'avance cède devant un Outlook saturé ; un fil ouvert est alors demandé pour de bon.
    if (!res.ok && early && wanted.current === conversationId) res = await requestThread(conversationId);
    if (!res.ok) {
      if (wanted.current !== conversationId) return null;
      // Le fil en cache reste lisible, même quand Outlook demande une reconnexion.
      if (known && (trame.mailSource !== "outlook" || !mailNeedsOutlookSignIn(res.code))) return null;
      setThreadState("error");
      setThreadError((prev) => ({ message: res.error, status: res.status, code: res.code, attempts: fresh ? (prev?.attempts ?? 0) + 1 : 1 }));
      return null;
    }
    const next: Thread = { id: conversationId, messages: res.messages, truncated: res.truncated };
    memory.threads.set(conversationId, next);
    if (wanted.current !== conversationId) return null;
    setLoaded(next);
    setThreadState("idle");
    setThreadError(null);
    return res.messages;
  };
  const outlookSource = trame.mailSource === "outlook";
  const reportMailFailure = (res: { error: string; status?: number; code?: string }) => {
    if (outlookSource && mailNeedsOutlookSignIn(res.code)) {
      setFailure({ message: res.error, status: res.status, code: res.code });
    }
  };
  const waiting = mailWaiting(failure?.code);
  const threadNeedsSignIn = threadState === "error" && mailNeedsOutlookSignIn(threadError?.code);
  const canReconnect = isDesktop() && outlookSource && (mailNeedsOutlookSignIn(failure?.code) || threadNeedsSignIn);

  // Après reconnexion, reprendre les lectures. Les gestes sur les messages restent à relancer.
  useEffect(() => {
    if (!waiting && !canReconnect) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const ready = await trame.mailReady();
      if (stopped || !ready.ok || !ready.ready) return;
      if (waiting) void load();
      if (outlookSource && threadNeedsSignIn && wanted.current) void readThread(wanted.current, true);
    }, 15_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waiting, canReconnect, outlookSource, threadNeedsSignIn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Une lecture ratée pour un temps (Outlook saturé, réseau) est refaite seule, de plus en plus
  // espacée : la liste et le fil affichés restent en place pendant ce temps.
  useEffect(() => {
    if (!failure || !mailTransient(failure)) return;
    const timer = window.setTimeout(() => void load(), mailRetryDelay(failure.attempts ?? 1));
    return () => window.clearTimeout(timer);
  }, [failure]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (threadState !== "error" || !open || !threadError || !mailTransient(threadError)) return;
    const timer = window.setTimeout(() => {
      if (wanted.current === open) void readThread(open, true);
    }, mailRetryDelay(threadError.attempts ?? 1));
    return () => window.clearTimeout(timer);
  }, [threadState, threadError, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const failureView = failure ? mailFailureView(failure, Boolean(list)) : null;
  const threadFailureView = threadState === "error" && threadError ? mailFailureView(threadError, Boolean(thread)) : null;
  const listReadAt = folder === "inbox" ? readAt : memory.folders.get(folder)?.readAt ?? 0;

  // La boîte a changé (ma lecture, celle de la veille) : seuls les fils où elle montre un mail
  // qu'ils n'ont pas sont oubliés ; le fil ouvert est relu sans toucher à la réponse en cours.
  useEffect(() => {
    if (!list) return;
    const stale = staleThreads(list, memory.threads);
    for (const conv of stale) memory.threads.delete(conv);
    if (wanted.current && stale.includes(wanted.current)) void readThread(wanted.current, true);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  // Un fil = une conversation : la ligne montre son dernier mail reçu.
  // Prioritaire / Autres ne vaut que pour la réception, comme dans Outlook.
  const listFocus: MailFocus = folder === "inbox" ? focus : "all";
  const rows = useMemo(() => mailRows(list ?? [], listFocus, query), [list, listFocus, query]);
  const focusCounts = useMemo(() => (folder === "inbox" && list ? mailFocusCounts(list, query) : null), [folder, list, query]);
  const focusOptions = useMemo(
    () => FOCUS.map((o) => (focusCounts ? { ...o, count: focusCounts[o.value] } : o)),
    [focusCounts]
  );
  const listHold = useListHold();
  const shownRows = useHeldList(rows, mailConversation, listHold.frozen, `${folder}\n${listFocus}\n${query}`);
  // Sous les fils déjà lus, ceux qu'Outlook trouve dans toute la boîte (autres dossiers, plus anciens).
  const { search, change: changeFound, found } = useMailSearch(trame, query);
  const foundRows = useMemo(() => (search.status === "done" ? outlookRows(search.messages, shownRows) : []), [search, shownRows]);
  // Les filtres peuvent changer pendant qu'Outlook déplace le fil.
  const mailView = useRef({ focus: listFocus, query, source: trame.mailSource, folder });
  useLayoutEffect(() => {
    mailView.current = { focus: listFocus, query, source: trame.mailSource, folder };
  }, [listFocus, query, trame.mailSource, folder]);
  // Le fil suivant et les premiers non lus sont lus d'avance, en silence et un par un : ils s'ouvrent
  // alors tout de suite. Rien n'est marqué comme lu, et l'ouverture relit toujours le fil. Un fil que
  // l'utilisateur attend passe d'abord ; un refus met la lecture d'avance en pause, sans rien afficher.
  useEffect(() => {
    if (!outlookSource || failure || threadState !== "idle") return;
    let stopped = false;
    const timer = window.setTimeout(async () => {
      await Promise.allSettled([...inflightThreads.current.values()]);
      if (stopped || Date.now() < prefetch.pausedUntil) return;
      const ok = await runPrefetch(prefetchTargets(rows, open, memory.threads, prefetch.tried), prefetch.tried, () => stopped, async (conv) => {
        const res = await requestThread(conv, true);
        if (!res.ok) return false;
        // Gardé seulement s'il est encore à jour : même source, pas déjà relu, aucun mail arrivé depuis.
        const next: Thread = { id: conv, messages: res.messages, truncated: res.truncated };
        if (sourceSeen.current === "outlook" && !memory.threads.has(conv) && !staleThreads(liveList(), [[conv, next]]).length) memory.threads.set(conv, next);
        return true;
      });
      if (!ok) prefetch.pausedUntil = Date.now() + PREFETCH_PAUSE_MS;
    }, PREFETCH_DELAY_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [rows, open, threadState, failure, outlookSource]); // eslint-disable-line react-hooks/exhaustive-deps
  // Les pastilles des pièces jointes : les noms des fichiers des lignes visibles, lus une fois par
  // mail (30 au plus par lecture), jamais leur contenu.
  const [rowFiles, setRowFiles] = useState(() => new Map(memory.rowFiles));
  useEffect(() => {
    const ids = rows.filter((m) => m.attachments && !memory.rowFiles.has(m.id)).map((m) => m.id).slice(0, 30);
    if (!ids.length) return;
    for (const id of ids) memory.rowFiles.set(id, null);
    void trame.mailListFiles(ids).then((res) => {
      for (const id of ids) {
        if (res.ok && res.files[id]) memory.rowFiles.set(id, res.files[id]);
        // Pas de liste : réessayée à la prochaine lecture de la boîte, pas en boucle.
        else memory.rowFiles.delete(id);
      }
      setRowFiles(new Map(memory.rowFiles));
    });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const { unread, unreadConvs, convCounts } = useMemo(() => {
    const unreadConvs = new Set<string>();
    const convCounts = new Map<string, number>();
    let unread = 0;
    for (const m of list ?? []) {
      const conv = mailConversation(m);
      convCounts.set(conv, (convCounts.get(conv) ?? 0) + 1);
      if (!m.read) {
        if (m.conversationId) unreadConvs.add(m.conversationId);
        if (listFocus === "all" || m.focused === (listFocus === "focused")) unread += 1;
      }
    }
    return { unread, unreadConvs, convCounts };
  }, [list, listFocus]);
  // Le nombre de mails d'un fil dans le dossier : « [2] » devant l'objet, comme Proton Mail.
  const countOf = (conv: string) => convCounts.get(conv) ?? 0;

  // Lu / non lu et archive portent sur les mails du dossier de ce fil (pas sur mes envoyés).
  // Un fil que seule la recherche montre : les mails qu'elle a trouvés.
  const ofThread = (mails: readonly MailMessage[], conv: string) => {
    const own = mails.filter((m) => m.conversationId === conv);
    return own.length ? own : foundTargets(found(), conv, me);
  };
  const inboxOf = (conv: string) => ofThread(list ?? [], conv);
  const unreadOf = (conv: string) => unreadConvs.has(conv) || inboxOf(conv).some((m) => !m.read);
  // Le dossier du moment, pas celui du dernier rendu : la réception partagée, ou le dossier lu ici.
  const liveList = () => (folderRef.current === "inbox" ? mailWatchState().inbox : memory.folders.get(folderRef.current)?.messages) ?? [];
  // Les cibles d'un geste se prennent dans la boîte du moment, pas dans celle du dernier rendu.
  const liveOf = (conv: string) => ofThread(liveList(), conv);
  // Un dossier autre que la réception change au clic comme elle (gestes optimistes) : `undo` remet
  // comme avant les mails dont le geste a échoué. Un déplacement rend les autres dossiers périmés.
  const setFolderList = (f: MailFolder, change: (list: MailMessage[]) => MailMessage[]) => {
    const kept = memory.folders.get(f);
    if (!kept) return;
    memory.folders.set(f, { ...kept, messages: change(kept.messages) });
    if (folderRef.current === f) setFolderMail(memory.folders.get(f)!.messages);
  };
  const beginGesture = (ids: string[], patch: Partial<MailMessage> | null, f: MailFolder = folderRef.current) => {
    const token = startMailGesture(ids, patch);
    const wanted = new Set(ids);
    const before = new Map((memory.folders.get(f)?.messages ?? []).filter((m) => wanted.has(m.id)).map((m) => [m.id, m]));
    const apply = (l: MailMessage[]) => (patch === null ? l.filter((m) => !wanted.has(m.id)) : l.map((m) => (wanted.has(m.id) ? { ...m, ...patch } : m)));
    if (f !== "inbox") setFolderList(f, apply);
    // Les mails trouvés par la recherche changent avec les autres.
    const foundBefore = new Map(found().filter((m) => wanted.has(m.id)).map((m) => [m.id, m]));
    changeFound(apply);
    const undo = (failed: Set<string>) => {
      const back = [...foundBefore.values()].filter((m) => failed.has(m.id));
      if (back.length) changeFound((l) => insertMails(l.filter((m) => !back.some((b) => b.id === m.id)), back));
      if (f !== "inbox" && failed.size) {
        setFolderList(f, (l) => {
          const out = l.map((m) => (failed.has(m.id) && before.has(m.id) ? before.get(m.id)! : m));
          for (const [id, m] of before) if (failed.has(id) && !out.some((x) => x.id === id)) out.push(m);
          return out.sort((a, b) => (b.received?.getTime() ?? 0) - (a.received?.getTime() ?? 0));
        });
      }
      // Lu, suivi ou déplacé : les compteurs changent ; un déplacement périme les autres dossiers.
      if (patch === null) for (const k of [...memory.folders.keys()]) if (k !== f) memory.folders.delete(k);
      void loadCounts();
    };
    return { token, undo };
  };
  // Gestes optimistes : la boîte change au clic (startMailGesture) ; Outlook traite ensuite un mail
  // à la fois, chacun vérifié puis prouvé par la page, et les gestes passent l'un après l'autre.
  // Ce qui échoue revient comme avant (endMailGesture), en le disant ; ce qui a réussi reste.
  type Refusal = { ok: false; error: string; status?: number; code?: string };
  const gestures = useRef<Promise<unknown>>(Promise.resolve());
  const runGestures = (
    gesture: { token: number; undo: (failed: Set<string>) => void },
    targets: MailMessage[],
    call: (m: MailMessage) => Promise<{ ok: true } | Refusal>,
    onFail: (res: Refusal, done: number) => void,
    still: () => boolean = () => true
  ): Promise<boolean> => {
    const run = gestures.current.then(async () => {
      const failed = new Set<string>();
      let refused: Refusal | null = null;
      let done = 0;
      try {
        for (const m of targets) {
          if (refused || failed.size || !still()) {
            failed.add(m.id);
            continue;
          }
          const res = await call(m);
          if (res.ok) done += 1;
          else {
            failed.add(m.id);
            refused = res;
            reportMailFailure(res);
          }
        }
      } catch {
        for (const m of targets) failed.add(m.id);
      }
      endMailGesture(gesture.token, failed);
      gesture.undo(failed);
      if (refused) onFail(refused, done);
      return failed.size === 0;
    });
    gestures.current = run.catch(() => {});
    return run;
  };
  const setRead = (conv: string, read: boolean, opened?: { selection: number; ids: Set<string> }) => {
    const targets = liveOf(conv).filter((m) => m.read !== read && (!opened || (!m.draft && opened.ids.has(m.id))));
    if (!targets.length) return Promise.resolve(true);
    return runGestures(
      beginGesture(targets.map((m) => m.id), { read }),
      targets,
      (m) => trame.mailGesture({ action: "read", messageId: knownIds.current(m.id), conversationId: conv, read, subject: m.subject }),
      (res) => void toast.error(read ? "Pas marqué comme lu" : "Pas marqué comme non lu", { description: `${res.error} ${mailHint(res, trame.mailSource)}` }),
      // Lecture automatique à l'ouverture : abandonnée si tu es passé à un autre fil.
      () => !opened || selection.current === opened.selection
    );
  };
  useEffect(() => {
    const asked = pendingMail() ?? memory.open;
    clearMailRequest();
    if (asked) {
      setOpen(asked);
      void readThread(asked);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openThread = (conversationId: string) => {
    if (conversationId !== wanted.current) setMode("reply");
    setOpen(conversationId);
    const opened = selection.current;
    const unreadIds = new Set(liveOf(conversationId).filter((m) => !m.read && !m.draft).map((m) => m.id));
    void readThread(conversationId).then((messages) => {
      if (!messages || !unreadIds.size || selection.current !== opened) return;
      const ids = new Set(messages.filter((m) => !m.draft && unreadIds.has(m.id)).map((m) => m.id));
      automaticRead.current = automaticRead.current.then(async () => {
        if (selection.current === opened) await setRead(conversationId, true, { selection: opened, ids });
      });
    });
  };
  // L'indicateur de suivi du fil : posé sur son dernier mail reçu, retiré de tous ceux qui l'ont.
  const setFlag = (conv: string, flagged: boolean) => {
    const live = liveOf(conv);
    const targets = flagged ? live.slice(0, 1) : live.filter((m) => m.flagged);
    if (!targets.length) return;
    void runGestures(
      beginGesture(targets.map((m) => m.id), { flagged }),
      targets,
      (m) => trame.mailGesture({ action: "flag", messageId: knownIds.current(m.id), conversationId: conv, flagged, subject: m.subject }),
      (res) => void toast.error(flagged ? "Suivi impossible" : "Retrait du suivi impossible", { description: `${res.error} ${mailHint(res, trame.mailSource)}` })
    );
  };
  // Clic droit sur un dossier, « Marquer tout comme lu » : ses non lus déjà lus par Trame passent en
  // lus au geste (lignes et pastille), puis Outlook les traite un à un ; un refus remet le reste.
  // Un dossier pas encore ouvert est d'abord lu (sa pastille ne montre pas de non lus).
  const folderList = (f: MailFolder) => (f === "inbox" ? mailWatchState().inbox : memory.folders.get(f)?.messages) ?? null;
  const markFolderRead = async (f: MailFolder) => {
    if (!folderList(f) && f !== "inbox") {
      const res = await trame.mailInbox(f);
      if (!res.ok) {
        toast.error("Pas marqué comme lu", { description: `${res.error} ${mailHint(res, trame.mailSource)}` });
        return;
      }
      memory.folders.set(f, { messages: res.messages, readAt: Date.now() });
    }
    const targets = folderUnread(folderList(f));
    if (!targets.length) return;
    setCounts(countsAfterRead(memory.counts, f, targets.length));
    const n = targets.length;
    const ok = await runGestures(
      beginGesture(targets.map((m) => m.id), { read: true }, f),
      targets,
      (m) => trame.mailGesture({ action: "read", messageId: knownIds.current(m.id), conversationId: mailConversation(m), read: true, subject: m.subject }),
      (res, done) => void toast.error("Pas tout marqué comme lu", {
        description: `${res.error} ${mailHint(res, trame.mailSource)}${done ? ` ${done} sur ${n} ${done > 1 ? "sont" : "est"} lu${done > 1 ? "s" : ""} dans Outlook.` : ""} Les autres sont revenus en non lus.`,
      })
    );
    if (ok) doneFlashes.flash(folderDone(f), `${labelOf(f)} : ${n} mail${n > 1 ? "s" : ""} marqué${n > 1 ? "s" : ""} comme lu${n > 1 ? "s" : ""}`);
  };
  // Actualiser depuis le clic droit : le dossier ouvert est relu, un autre s'ouvre et se relit.
  const refreshFolder = (f: MailFolder) => {
    if (f !== folderRef.current) memory.folders.delete(f);
    chooseFolder(f);
  };
  // Vider Indésirables ou la Corbeille : jamais optimiste (la Corbeille s'efface pour de bon).
  // Une confirmation montre le nombre de mails ; le bouton attend la preuve (le dossier relu).
  const [emptyAsk, setEmptyAsk] = useState<{ folder: EmptyableFolder; count: number } | null>(null);
  const [emptying, setEmptying] = useState<EmptyableFolder | null>(null);
  const emptyFolder = async (f: EmptyableFolder, count: number) => {
    if (emptying) return;
    setEmptying(f);
    try {
      const res = await trame.mailEmpty(f, count);
      // Fait ou non, le dossier a peut-être bougé : il est relu, la Corbeille aussi (Indésirables y part).
      for (const k of [f, "deleteditems", "all"] as MailFolder[]) memory.folders.delete(k);
      void loadCounts();
      if (folderRef.current === f || folderRef.current === "deleteditems") void load();
      setEmptyAsk(null);
      if (!res.ok) {
        reportMailFailure(res);
        toast.error(res.code === "uncertain" ? "Vidage non confirmé" : `${folderLabel(f)} non vidé`, { description: `${res.error} ${mailHint(res, trame.mailSource)}` });
        return;
      }
      const said = emptyOutcome(f, res);
      if (said.complete) doneFlashes.flash(folderDone(f), `${said.title} : ${said.description}`);
      else toast.warning(said.title, { description: said.description });
    } finally {
      setEmptying(null);
    }
  };
  const folderMenu = (f: MailFolder) => {
    const known = folderList(f);
    const links = [...(known ?? []), ...(mailWatchState().inbox ?? [])].map((m) => m.webLink);
    return {
      // Vider : Indésirables et la Corbeille, par Outlook web seulement ; null : pas proposé.
      empty: voieB && isEmptyable(f) ? (counts[f]?.total ?? known?.length ?? 0) : null,
      // Non lus que le geste peut viser ; null : dossier pas encore lu (il le sera au clic).
      unread: known ? folderUnread(known).length : f === "inbox" || (counts[f] && !counts[f]!.unread) ? 0 : null,
      total: counts[f]?.unread ?? 0,
      url: outlookFolderUrl(f, links),
    };
  };

  // Archiver ou supprimer : le fil quitte la liste au clic, et s'il était ouvert le fil suivant
  // s'ouvre aussitôt, sans attendre Outlook ; chaque mail est ensuite déplacé
  // (Archive, ou Éléments supprimés, récupérable depuis Outlook), vérifié puis prouvé par la page.
  // Un mail qui n'a pas pu l'être revient dans la liste, à réessayer.
  const MOVES = {
    archive: { failed: "Pas archivé", moved: "archivé", done: "Archivé dans Outlook" },
    delete: { failed: "Pas supprimé", moved: "supprimé", done: "Mis dans Éléments supprimés" },
  } as const;
  const move = (conv: string, action: "archive" | "delete") => {
    const targets = liveOf(conv);
    if (!targets.length) return;
    const words = MOVES[action];
    const before = [...shownRows, ...foundRows];
    const ids = new Set(targets.map((m) => m.id));
    const seenIn = (l: readonly MailMessage[] | null | undefined) => new Set((l ?? []).filter((m) => ids.has(m.id)).map((m) => m.id));
    const entry: MovedThread = {
      conv, action, folder: folderRef.current, targets, inInbox: seenIn(mailWatchState().inbox),
      inFolder: folderRef.current === "inbox" ? new Set() : seenIn(liveList()), inFound: seenIn(found()),
      moved: new Map(), settled: false, cancelled: false,
    };
    const gesture = beginGesture([...ids], null);
    if (voieB) {
      undos.push(entry);
      pendingMoves.current.set(entry, gesture);
    }
    if (wanted.current === conv) {
      const view = mailView.current;
      const remaining = mailRows(liveList(), view.focus, view.query);
      const next = mailConversationAfterMove(before, [...remaining, ...outlookRows(found(), remaining)], conv);
      if (next) openThread(next);
      else setOpen(null);
      entry.advancedTo = selection.current;
    }
    void runGestures(
      gesture,
      targets,
      async (m) => {
        const res = await trame.mailGesture({ action, messageId: knownIds.current(m.id), conversationId: conv, subject: m.subject });
        if (res.ok && res.movedTo) {
          knownIds.moved(m.id, res.movedTo);
          if (res.movedFrom) entry.moved.set(m.id, { id: res.movedTo, from: res.movedFrom });
        }
        return res;
      },
      (res, n) => {
        const already = n ? ` ${n} mail${n > 1 ? "s" : ""} du fil ${n > 1 ? "sont" : "est"} déjà ${words.moved}${n > 1 ? "s" : ""}.` : "";
        toast.error(words.failed, { description: `${res.error} ${mailHint(res, trame.mailSource)}${already} Le reste du fil est revenu dans la liste.` });
      },
      () => !entry.cancelled
    ).then((ok) => {
      entry.settled = true;
      pendingMoves.current.delete(entry);
      if (entry.cancelled) return;
      // Annulable seulement si Outlook a dit d'où vient chaque mail.
      if (!ok || entry.moved.size < targets.length) undos.take(entry);
      if (!ok) {
        reopenMoved(entry);
        return;
      }
      // Prouvé : le dossier de destination montre une coche ; le toast ne sert qu'à annuler.
      doneFlashes.flash(folderDone(action === "archive" ? "archive" : "deleteditems"), words.done + (action === "delete" ? ", récupérable depuis Outlook" : ""));
      if (entry.moved.size === targets.length && voieB) {
        announced.add(entry);
        announceMoves();
      }
    });
  };

  // Un seul toast pour les déplacements qui se suivent : il compte les fils et les annule tous.
  // Ctrl+Z les reprend un par un, le dernier d'abord, et le toast suit.
  const announceMoves = () => {
    const id = announced.id();
    const entries = announced.entries();
    if (!entries.length) return void toast.dismiss(id);
    const { title, subjects, more, label } = undoNotice(entries);
    const over = () => announced.close(id);
    toast.success(title, {
      id,
      // Un objet long se coupe (w-0 : il ne compte pas dans la largeur) et laisse l'action sur la ligne.
      description: (
        <>
          {subjects.map((s, i) => <span key={i} className="block w-0 min-w-full truncate">{s}</span>)}
          {more > 0 && <span className="block">et {more} autres</span>}
        </>
      ),
      // Une durée qui change relance le compte à rebours : chaque fil ajouté laisse le temps d'annuler.
      duration: 6000 + 200 * (entries.length - 1),
      action: { label, onClick: () => { over(); [...entries].reverse().forEach(undoMove); } },
      onAutoClose: over,
      onDismiss: over,
    });
  };

  // Refusé ou annulé : le fil se rouvre si tu es resté sur celui que Trame a ouvert à sa place.
  const reopenMoved = (entry: MovedThread) => {
    const el = document.activeElement as HTMLElement | null;
    const writing = Boolean(el && (el.isContentEditable || el.matches("input, textarea, select")));
    if (reopensMoved(entry, selection.current, writing)) openThread(entry.conv);
  };

  // Annuler un déplacement : le fil revient à l'écran au geste, là où il était ; Outlook le remet
  // ensuite dans son dossier d'origine. Demandé avant la fin du déplacement, ce qui n'est pas encore
  // parti ne part pas. Un refus retire de nouveau les mails concernés, en le disant.
  const pendingMoves = useRef(new Map<MovedThread, ReturnType<typeof beginGesture>>());
  const eachList = (entry: MovedThread, mails: MailMessage[], change: (l: MailMessage[], mails: MailMessage[]) => MailMessage[]) => {
    const there = (where: ReadonlySet<string>) => mails.filter((m) => where.has(m.id));
    const [inbox, inFolder, inFound] = [there(entry.inInbox), there(entry.inFolder), there(entry.inFound)];
    if (inbox.length) changeMailInbox((l) => change(l, inbox));
    if (inFolder.length) setFolderList(entry.folder, (l) => change(l, inFolder));
    if (inFound.length) changeFound((l) => change(l, inFound));
  };
  const undoMove = (entry: MovedThread) => {
    if (!undos.take(entry)) return;
    if (announced.remove(entry)) announceMoves();
    const pending = pendingMoves.current.get(entry);
    if (pending) {
      entry.cancelled = true;
      const all = new Set(entry.targets.map((m) => m.id));
      endMailGesture(pending.token, all);
      pending.undo(all);
    }
    eachList(entry, entry.targets, insertMails);
    const run = gestures.current.then(async () => {
      const left = entry.targets.filter((m) => entry.moved.has(m.id));
      while (left.length) {
        const m = left[0];
        const at = entry.moved.get(m.id)!;
        const res = await trame.mailGesture({ action: "restore", messageId: at.id, conversationId: entry.conv, folderId: at.from, subject: m.subject });
        if (!res.ok) {
          reportMailFailure(res);
          const gone = new Set(left.map((x) => x.id));
          eachList(entry, left, (l) => l.filter((x) => !gone.has(x.id)));
          toast.error("Annulation impossible", { description: `${res.error} ${mailHint(res, trame.mailSource)} Le mail reste où tu l'avais mis.` });
          break;
        }
        const id = res.movedTo ?? at.id;
        knownIds.moved(at.id, id);
        eachList(entry, [m], (l) => replaceMail(l, m, id));
        left.shift();
      }
      // Les identifiants ont changé : le fil gardé est à relire, les autres dossiers aussi.
      memory.threads.delete(entry.conv);
      for (const k of [...memory.folders.keys()]) if (k !== entry.folder) memory.folders.delete(k);
      void loadCounts();
      if (wanted.current === entry.conv) void readThread(entry.conv, true);
    });
    gestures.current = run.catch(() => {});
    reopenMoved(entry);
  };

  // Répondre à une invitation (accepter, provisoire, refuser) : une seule réponse à la fois, jamais
  // renvoyée si le résultat est incertain. Réussie, ma réponse est reportée dans la boîte et le fil.
  const [answering, setAnswering] = useState<{ conv: string; answer: MeetingAnswer } | null>(null);
  const respond = async (conv: string, m: MailMessage, a: Answer) => {
    if (actingRef.current) return;
    actingRef.current = true;
    setAnswering({ conv, answer: a.answer });
    const said = ANSWERS.find((x) => x.answer === a.answer)!;
    const notify = a.send && m.meeting?.responseRequested !== false;
    try {
      const res = await trame.mailGesture({ action: "respond", messageId: m.id, conversationId: conv, response: a.answer, sendResponse: notify,
        text: notify && a.comment ? a.comment : undefined, subject: m.subject });
      if (!res.ok) {
        reportMailFailure(res);
        toast.error(rsvpFailed(res.code), { description: `${res.error} ${mailHint(res, trame.mailSource)}` });
        return;
      }
      const showAs = a.answer === "accept" ? "busy" : a.answer === "tentative" ? "tentative" : "free";
      const patch = (x: MailMessage): MailMessage => (x.id === m.id && x.meeting ? {
        ...x, meeting: { ...x.meeting, response: said.response, showAs, responseRequested: res.responseRequested ?? x.meeting.responseRequested },
      } : x);
      changeMailInbox((list) => list.map(patch));
      if (folderRef.current !== "inbox") setFolderList(folderRef.current, (l) => l.map(patch));
      const known = memory.threads.get(conv);
      if (known) {
        const next = { ...known, messages: known.messages.map(patch) };
        memory.threads.set(conv, next);
        if (wanted.current === conv) setLoaded(next);
      }
      const organizer = m.meeting?.organizer ?? m.from;
      const responseRequested = res.responseRequested ?? m.meeting?.responseRequested;
      const done = rsvpDone(a.answer, { notify, requested: responseRequested, organizer: who(organizer), comment: a.comment });
      toast.success(done.title, { description: done.description });
    } finally {
      actingRef.current = false;
      setAnswering(null);
    }
  };
  // Réactions emoji Outlook : optimiste (pastille immédiate en opacité réduite), prouvée ou annulée au refus.
  const [pendingReactions, setPendingReactions] = useState<Set<string>>(() => new Set());
  const reactToMail = async (conv: string, m: MailMessage, key: MailReactionKey) => {
    const token = `${m.id}:${key}`;
    if (pendingReactions.has(token)) return;
    const remove = Boolean(m.reaction_counts?.some((r) => r.key === key && r.mine));
    const applyThread = (fn: (msgs: MailMessage[]) => MailMessage[]) => {
      const known = memory.threads.get(conv);
      if (known) {
        const next = { ...known, messages: fn(known.messages) };
        memory.threads.set(conv, next);
        if (wanted.current === conv) setLoaded(next);
      } else {
        setLoaded((cur) => (cur && cur.id === conv ? { ...cur, messages: fn(cur.messages) } : cur));
      }
    };
    setPendingReactions((prev) => new Set(prev).add(token));
    applyThread((msgs) => reactOnMail(msgs, m.id, key, remove));
    try {
      const res = await trame.mailGesture({ action: "react", messageId: m.id, conversationId: conv, reaction: key, remove, subject: m.subject });
      if (!res.ok) {
        applyThread((msgs) => reactOnMail(msgs, m.id, key, !remove));
        reportMailFailure(res);
        toast.error(remove ? "Réaction non retirée" : "Réaction non posée", {
          description: `${res.error} ${mailHint(res, trame.mailSource)}`.trim(),
        });
        return;
      }
      if (res.reactionCounts) {
        applyThread((msgs) => applyConfirmedMailReactions(msgs, m.id, res.reactionCounts!));
      }
    } finally {
      setPendingReactions((prev) => {
        if (!prev.has(token)) return prev;
        const next = new Set(prev);
        next.delete(token);
        return next;
      });
    }
  };
  // L'invitation d'un fil dans la boîte (la plus récente), pour la ligne et le menu contextuel.
  const inviteInInbox = (conv: string) => inboxOf(conv).find((x) => x.meeting?.kind === "request" || x.meeting?.kind === "cancelled") ?? null;
  // Répondre, répondre à tous ou transférer depuis la liste : le fil s'ouvre, la zone de réponse aussi.
  const composeFrom = (conv: string, next: ComposeMode) => {
    openThread(conv);
    compose(next);
  };

  const showList = wide || !open;
  const showThread = wide || Boolean(open);
  const myPhoto = trame.state.myPhoto;
  // Les photos des personnes visibles (expéditeurs de la liste, du fil, moi), lues par Outlook web.
  useWantMailPhotos(
    trame.mailPhotos,
    [...rows.map((m) => m.from.address), ...foundRows.map((m) => m.from.address), ...(thread?.messages ?? []).map((m) => m.from.address), me?.address ?? ""],
    trame.mailSource === "outlook"
  );
  const voieB = trame.mailSource === "outlook";
  const flaggedOf = (conv: string) => inboxOf(conv).some((m) => m.flagged);
  // Ni archiver ce qui est dans Archive, ni mettre à la corbeille ce qui y est déjà.
  // Un fil que seule la recherche montre n'est pas dans le dossier affiché.
  const inList = (conv: string) => (list ?? []).some((m) => m.conversationId === conv);
  const canArchive = (conv: string) => (folder !== "archive" || !inList(conv)) && inboxOf(conv).length > 0;
  const canDelete = (conv: string) => voieB && (folder !== "deleteditems" || !inList(conv)) && inboxOf(conv).length > 0;
  const archiveInList = wide && open !== null && canArchive(open) && [...shownRows, ...foundRows].some((m) => mailConversation(m) === open);
  const lastLink = thread ? [...thread.messages].reverse().find((m) => m.webLink)?.webLink ?? "" : "";
  const lastMessage = thread?.messages[thread.messages.length - 1];
  // L'invitation du fil ouvert : sa carte se montre sur ce mail-là seulement.
  const threadInvite = thread ? inviteOf(thread.messages) : null;

  // Les raccourcis de la section (voir lib/shortcuts) visent la ligne qui a le focus, sinon le fil ouvert.
  const onKeyRef = useRef<(e: globalThis.KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e) => {
    const action = e.defaultPrevented || overlayOpen() ? null : mailActionFromKey(e);
    if (action && runMailAction(action)) e.preventDefault();
  };
  // Modifier un brouillon : la saisie en cours vit dans MailDraftEditor, ici seulement ce qui est ouvert.
  const [editor, setEditor] = useState<{ id: string | null }>({ id: null });
  const editsDraft = (m: MailMessage) => voieB && m.draft && (editor.id === m.id || isEditingDraft(m.id));
  const draftSaved = (from: string, draft: MailDraft) => {
    doneFlashes.flash(folderDone("drafts"), "Brouillon enregistré dans Outlook");
    for (const f of ["drafts", "all"] as MailFolder[]) memory.folders.delete(f);
    memory.threads.delete(from);
    memory.threads.delete(draft.conversationId);
    if (draft.files) memory.rowFiles.set(draft.id, draft.files);
    else memory.rowFiles.delete(draft.id);
    setRowFiles(new Map(memory.rowFiles));
    if (folderRef.current !== "inbox") void load();
    if (wanted.current !== from) return;
    // Un nouvel objet peut avoir changé la conversation du brouillon.
    if (draft.conversationId && draft.conversationId !== from) setOpen(draft.conversationId);
    else void readThread(from, true);
  };
  const draftSent = (from: string, draft: MailDraft) => {
    doneFlashes.flash(folderDone("sentitems"), `Mail envoyé à ${[...draft.to, ...draft.cc, ...draft.bcc].map(who).join(", ")}`);
    for (const f of ["drafts", "sentitems", "all"] as MailFolder[]) memory.folders.delete(f);
    memory.threads.delete(from);
    if (folderRef.current !== "inbox") void load();
    if (wanted.current === from) void readThread(from, true);
  };
  const runMailAction = (action: MailAction): boolean => {
    if (action === "undo") {
      const last = undos.last();
      if (last) undoMove(last);
      return last !== null;
    }
    const conv = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("button[data-conv]")?.dataset.conv ?? open;
    if (action === "next" || action === "previous" || action === "nextUnread" || action === "previousUnread") {
      const order = [...shownRows, ...foundRows].map(mailConversation);
      const to = neighborConversation(order, conv, action.startsWith("next") ? 1 : -1, action.endsWith("Unread") ? unreadOf : undefined);
      if (!to) return true;
      openThread(to);
      const row = document.querySelector<HTMLElement>(`button[data-conv="${CSS.escape(to)}"]`);
      row?.focus();
      row?.scrollIntoView({ block: "nearest" });
      return true;
    }
    if (!conv || answering) return false;
    if (action === "reply") composeFrom(conv, "reply");
    else if (action === "replyAll") composeFrom(conv, "all");
    else if (action === "archive" && canArchive(conv)) move(conv, "archive");
    else if (action === "delete" && canDelete(conv)) move(conv, "delete");
    else if (action === "read") void setRead(conv, unreadOf(conv));
    else if (action === "flag" && voieB) setFlag(conv, !flaggedOf(conv));
    else return false;
    return true;
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Une ligne de la liste : un fil du dossier, ou (`elsewhere`) un fil que la recherche a trouvé ailleurs.
  const mailRow = (m: MailMessage, elsewhere = false) => {
      const conv = mailConversation(m);
      const isOpen = open === conv;
      const canArchiveRow = canArchive(conv);
      const isUnread = unreadOf(conv);
      const invite = inviteInInbox(conv);
      const busy = answering !== null;
      const several = m.to.length + m.cc.length > 1;
      const flagged = flaggedOf(conv);
      const count = countOf(conv);
      // Envoyés, Brouillons (et mes mails ailleurs) : la ligne montre à qui, comme Proton Mail.
      const outgoingRow = (outgoing && !elsewhere) || m.draft || ((elsewhere || folder === "all") && samePerson(m.from, me));
      const recipients = m.to.filter((p) => p.name || p.address);
      const shown = outgoingRow && recipients[0] ? recipients[0] : m.from;
      return (
        <ContextMenu key={m.id}>
        <ContextMenuTrigger asChild>
        <li className={cn(
          "group/row relative border-b border-border/70 transition-colors hover:bg-accent/60 has-[button:focus-visible]:bg-accent/60",
          isOpen && "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary",
        )}>
          <button
            type="button"
            onClick={() => openThread(conv)}
            onKeyDown={stepRow}
            data-conv={conv}
            aria-current={isOpen ? "true" : undefined}
            className="flex w-full gap-3 py-2.5 pr-3 pl-3 text-left outline-none"
          >
            <MailAvatar person={shown} me={me} myPhoto={myPhoto} className="mt-0.5 size-8 shrink-0" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-baseline gap-2">
                {/* Un non lu ressort (gras, point bleu) ; un lu s'efface sans devenir gris sur gris. */}
                <span className={cn("truncate text-sm", isUnread && "font-semibold")}>
                  {outgoingRow ? (recipients.length ? `À : ${recipients.map(who).join(", ")}` : "(Aucun destinataire)") : who(m.from)}
                </span>
                {m.draft && folder !== "drafts" && <span className="shrink-0 text-xs font-medium text-destructive">Brouillon</span>}
                <span className={cn(
                  "ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground",
                  // Les actions de survol prennent la place de la date le temps du survol.
                  !isOpen && "group-focus-within/row:invisible group-hover/row:invisible",
                  isOpen && canArchiveRow && "pr-6",
                )}>
                  {invite?.meeting && <CalendarDays className="size-3.5" aria-label="Invitation" />}
                  {m.attachments && <Paperclip className="size-3.5" aria-label="Pièce jointe" />}
                  {flagged && <Flag className="size-3.5 fill-current text-warning" aria-label="Suivi" />}
                  <span className={cn(isUnread && "font-semibold text-foreground")}>{when(m.received, now)}</span>
                </span>
              </span>
              <span className={cn("flex items-center gap-1.5 truncate text-sm", isUnread ? "font-semibold" : "text-muted-foreground")}>
                {isUnread && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Non lu" />}
                {m.importance === "high" && <span className="shrink-0 font-semibold text-destructive" aria-label="Importance haute">!</span>}
                {count > 1 && <span className="shrink-0 tabular-nums" aria-label={`${count} mails dans le fil`}>[{count}]</span>}
                <span className="truncate">{m.subject || "(sans objet)"}</span>
                {isSecret(m) && !(elsewhere && m.sensitivity === "unknown") && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Confidentiel" />}
              </span>
              <span className="truncate text-xs text-muted-foreground">{mailPreview(m.preview)}</span>
            </span>
          </button>
          {/* L'archivage reste visible sur le fil ouvert ; les autres lignes affichent leurs actions au survol. */}
          {(!isOpen || canArchiveRow) && (
            <div
              role="toolbar"
              aria-label={`Actions rapides sur « ${m.subject || "(sans objet)"} »`}
              className={cn(
                "absolute top-1.5 right-2 items-center rounded-full",
                isOpen ? "flex" : [
                  "hidden opacity-0 linger",
                  "group-focus-within/row:flex group-focus-within/row:opacity-100 group-focus-within/row:delay-0 group-hover/row:flex group-hover/row:opacity-100 group-hover/row:delay-0",
                ],
              )}
            >
              {/* Le suivi d'Outlook (drapeau) ; sur le fil ouvert, il se règle dans l'en-tête. */}
              {!isOpen && voieB && (
                <IconAction label={flagged ? "Retirer le suivi" : "Assurer un suivi"} hint={`${flagged ? "Retirer le suivi" : "Assurer un suivi"} · Alt+F`} size="sm" className="hover:bg-background" disabled={busy} onClick={() => void setFlag(conv, !flagged)}>
                  {flagged ? <FlagOff /> : <Flag />}
                </IconAction>
              )}
              {canArchive(conv) && (
                <IconAction label="Archiver" hint="Archiver · Alt+A" aria-keyshortcuts="Alt+A" size="sm" className="hover:bg-background" disabled={busy} onClick={() => void move(conv, "archive")}><Archive /></IconAction>
              )}
              {!isOpen && (
                <IconAction label="Plus d'actions" size="sm" className="hover:bg-background" aria-haspopup="menu" onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.left, clientY: r.bottom + 2 }));
                }}><EllipsisVertical /></IconAction>
              )}
            </div>
          )}
          {m.attachments && rowFiles.get(m.id) && (
            <MailRowFiles trame={trame} message={{ ...m, files: rowFiles.get(m.id)! }} conversationId={conv} onOpenThread={() => openThread(conv)} />
          )}
          {invite?.meeting && (
            // Un clic sur le bandeau ouvre le fil, comme la ligne ; le bouton RSVP garde le sien.
            <div className="-mt-1 cursor-pointer pr-3 pb-3 pl-14" onClick={() => openThread(conv)}>
              <MeetingStrip meeting={invite.meeting} now={now} busy={busy} answerHere={!(wide && open === conv)}
                onAnswer={(a) => void respond(conv, invite, a)} />
            </div>
          )}
        </li>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-56" aria-label={`Actions sur « ${m.subject || "(sans objet)"} »`}>
          {invite?.meeting && answerable(invite.meeting) && !(invite.meeting.end && invite.meeting.end < now) && (
            <>
              {ANSWERS.map((a) => (
                <ContextMenuItem key={a.answer} disabled={busy || invite.meeting!.response === a.response}
                  onSelect={() => void respond(conv, invite, { answer: a.answer, send: invite.meeting!.responseRequested, comment: "" })}>
                  {ANSWER_ICON[a.answer]}
                  {a.label}
                </ContextMenuItem>
              ))}
              <ContextMenuSeparator />
            </>
          )}
          {invite?.meeting?.joinUrl && !invite.meeting.cancelled && (
            <>
              <ContextMenuItem onSelect={() => void joinMeeting(invite.meeting!.joinUrl)}>
                <Video /> Rejoindre
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem onSelect={() => composeFrom(conv, "reply")}>
            <Reply /> Répondre
          </ContextMenuItem>
          {several && (
            <ContextMenuItem onSelect={() => composeFrom(conv, "all")}>
              <ReplyAll /> Répondre à tous
            </ContextMenuItem>
          )}
          {voieB && (
            <ContextMenuItem onSelect={() => composeFrom(conv, "forward")}>
              <Forward /> Transférer
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          {voieB && (
            <ContextMenuItem disabled={busy} onSelect={() => void setFlag(conv, !flagged)}>
              {flagged ? <FlagOff /> : <Flag />} {flagged ? "Retirer le suivi" : "Assurer un suivi"}
            </ContextMenuItem>
          )}
          <ContextMenuItem disabled={busy} onSelect={() => void setRead(conv, isUnread)}>
            {isUnread ? <MailCheck /> : <MailOpen />} {isUnread ? "Marquer comme lu" : "Marquer comme non lu"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          {canArchive(conv) && (
            <ContextMenuItem disabled={busy} onSelect={() => void move(conv, "archive")}>
              <Archive /> Archiver
              <ContextMenuShortcut>Alt+A</ContextMenuShortcut>
            </ContextMenuItem>
          )}
          {canDelete(conv) && (
            <ContextMenuItem disabled={busy} onSelect={() => void move(conv, "delete")}>
              <Trash2 /> Supprimer
            </ContextMenuItem>
          )}
          {m.webLink && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => void openExternal(m.webLink)}>
                <ExternalLink /> Ouvrir dans Outlook
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
        </ContextMenu>
      );
  };

  // Coyote time : les lignes ne bougent pas sous la souris (un mail arrivé attend la fin du geste).

  const relire = (
    <IconAction
      label="Relire"
      hint={`Relire ${folder === "inbox" ? "la boîte de réception" : `le dossier ${labelOf(folder)}`}`}
      onClick={() => void load(true, true)}
      disabled={loading}
    >
      {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
    </IconAction>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {failure && failureView === "alert" && (
        <div role={waiting ? "status" : "alert"} className={cn("m-4 flex gap-3 rounded-xl px-4 py-3 text-sm", waiting ? "bg-muted/60" : "border border-destructive/40 bg-destructive/10")}>
          {waiting ? <Mail className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
          <div className="flex flex-col gap-1">
            <span className="font-medium">{failure.message}</span>
            <span className="text-muted-foreground">{mailHint(failure, trame.mailSource)}</span>
            {waiting && (
              <span className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> {waitingLine(failure.code, trame.mailSource)}
              </span>
            )}
          </div>
        </div>
      )}

      <div className={cn("flex min-h-0 flex-1", !wide && "flex-col")}>
        {showList && !wide && <PaneHeader title="Mails">{relire}</PaneHeader>}
        {showList && (
          <MailFolders folder={folder} counts={counts} childrenFolders={children} loading={loading} wide={wide} onChoose={chooseFolder}
            menuFor={folderMenu} onRefresh={refreshFolder} onMarkRead={(f) => void markFolderRead(f)}
            busy={emptying} onEmpty={(f, count) => isEmptyable(f) && setEmptyAsk({ folder: f, count })} />
        )}
        {emptyAsk && (
          <EmptyFolderDialog ask={emptyAsk} busy={emptying === emptyAsk.folder} onCancel={() => setEmptyAsk(null)}
            onConfirm={() => void emptyFolder(emptyAsk.folder, emptyAsk.count)} />
        )}
        {showList && (
          <ResizableListPane
            label="Largeur de la liste des mails"
            className={cn("flex min-h-0 min-w-0 flex-col", wide ? "w-[clamp(16rem,24vw,36rem)] shrink-0 border-r" : "flex-1")}
            enabled={wide}
            width={trame.paneWidths.mailListWidth}
            onResize={(width) => trame.setPaneWidth("mailListWidth", width)}
          >
          {wide && (
            <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-4">
              <h2 className="truncate text-sm font-semibold">{labelOf(folder)}</h2>
              {unread > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{unread} non lu{unread > 1 ? "s" : ""}</span>}
              <span className="flex-1" />
              {relire}
            </div>
          )}
          <div className={cn("flex shrink-0 flex-col gap-2 border-b px-3 pb-2", !wide && "pt-2")}>
            <ListSearch
              hotkey
              ref={searchInput}
              value={query}
              onChange={setQuery}
              disabled={!list}
              placeholder={folder === "inbox" ? "Rechercher dans la boîte" : `Rechercher dans ${labelOf(folder)} et toute la boîte`}
              label="Rechercher dans toute la boîte"
            />
            {folder === "inbox" && <Segment variant="tabs" className="-mx-1" value={focus} onChange={trame.setMailFocus} label="Boîte" options={focusOptions} />}
            {canReconnect && (
              <Button variant="outline" size="sm" className="rounded-full" onClick={() => void reconnectOutlook()} disabled={openingOutlook}>
                {openingOutlook ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
                Se reconnecter à Outlook
              </Button>
            )}
            {failureView === "note" && (
              <p role="status" className="px-1 text-xs text-muted-foreground">
                Outlook est très sollicité{listReadAt ? ` : liste lue à ${new Date(listReadAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : ""}, nouvel essai automatique
              </p>
            )}
          </div>
          <ul aria-label={labelOf(folder)} {...listHold.handlers} className="min-h-0 flex-1 overflow-auto">
            {!list && (loading || failureView === "quiet") && (
              <li>
                <ListSkeleton label={`Lecture ${folder === "inbox" ? "de la boîte" : `du dossier ${labelOf(folder)}`}…`} rows={8} />
              </li>
            )}
            {list && rows.length === 0 && (search.status === "off" || (search.status === "done" && !foundRows.length)) && (
              <li>
                {query.trim() ? (
                  <EmptyState compact icon={SearchX} title={search.status === "done" && search.emptied ? "Tout est rangé" : "Aucun résultat"}>
                    {search.status === "done" && search.emptied
                      ? `Tous les mails trouvés pour « ${query.trim()} » sont rangés.`
                      : `Aucun mail ne correspond à « ${query.trim()} » dans ${search.status === "done" ? "toute la boîte" : `les ${list.length} derniers`}.`}
                  </EmptyState>
                ) : (
                  <EmptyState compact icon={Inbox} title={list.length ? "Rien ici" : "Aucun mail"}>
                    {list.length ? `Rien ici dans les ${list.length} derniers mails.` : `${labelOf(folder)} est vide.`}
                  </EmptyState>
                )}
              </li>
            )}
            {shownRows.map((m) => mailRow(m))}
            {list && search.status === "loading" && (
              <li role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Recherche dans toute la boîte…
              </li>
            )}
            {list && search.status === "error" && (
              <li role="alert" className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
                <span>Recherche dans toute la boîte impossible : {search.error} {mailHint({ status: search.httpStatus, code: search.code }, trame.mailSource)}</span>
                <Button variant="outline" size="sm" onClick={search.retry}><RefreshCw className="size-4" /> Réessayer</Button>
              </li>
            )}
            {list && foundRows.length > 0 && (
              <li className="border-b px-4 py-2 text-xs font-medium text-muted-foreground">Dans toute la boîte</li>
            )}
            {list && foundRows.map((m) => mailRow(m, true))}
            {list && search.status === "done" && search.messages.length >= SEARCH_MAX && (
              <li className="p-4 text-xs text-muted-foreground">Outlook rend {SEARCH_MAX} mails au plus : précise la recherche pour en voir d’autres.</li>
            )}
          </ul>
          </ResizableListPane>
        )}

        {showThread && (
          <section aria-label="Fil de mails" className="@container/reader flex min-h-0 min-w-0 flex-1 flex-col bg-muted/25">
            {!open && (
              <EmptyState icon={Mail} title="Aucun mail ouvert">Choisis un mail dans la liste pour lire le fil et y répondre.</EmptyState>
            )}
            {open && (
              <>
                <header className="hidden shrink-0 flex-col items-start gap-2 border-b p-3 has-[button,h2]:flex @sm/reader:px-4 @3xl/reader:flex-row @3xl/reader:items-center @3xl/reader:gap-4 @3xl/reader:px-6">
                  {!wide && (
                    <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => setOpen(null)}>
                      <ArrowLeft className="size-4" /> {labelOf(folder)}
                    </Button>
                  )}
                  {lastMessage && (
                    <h2 className="min-w-0 flex-1 text-xl leading-snug font-semibold tracking-tight text-balance wrap-anywhere">{lastMessage.subject || "(sans objet)"}</h2>
                  )}
                  <div role="group" aria-label="Actions sur le fil" className="flex max-w-full shrink-0 flex-wrap items-center gap-1 empty:hidden @3xl/reader:ml-auto">
                    {inboxOf(open).length > 0 && (
                      <>
                        {voieB && (
                          <IconAction label={flaggedOf(open) ? "Retirer le suivi" : "Assurer un suivi"} onClick={() => void setFlag(open, !flaggedOf(open))}>
                            {flaggedOf(open) ? <FlagOff /> : <Flag />}
                          </IconAction>
                        )}
                        {unreadOf(open) ? (
                          <IconAction label="Marquer comme lu" onClick={() => void setRead(open, true)}><MailCheck /></IconAction>
                        ) : (
                          <IconAction label="Marquer comme non lu" onClick={() => void setRead(open, false)}><MailOpen /></IconAction>
                        )}
                        {!archiveInList && canArchive(open) && (
                          <IconAction label="Archiver" hint="Archiver · Alt+A" aria-keyshortcuts="Alt+A" onClick={() => void move(open, "archive")}><Archive /></IconAction>
                        )}
                        {canDelete(open) && (
                          <IconAction label="Supprimer" danger onClick={() => void move(open, "delete")}><Trash2 /></IconAction>
                        )}
                      </>
                    )}
                    {thread && <IconAction label="Réflexion du modèle" pressed={reflectionOpen}
                      onClick={() => setReflectionOpen((visible) => !visible)}><Brain /></IconAction>}
                    {lastLink && <IconAction label="Ouvrir dans Outlook" onClick={() => void openExternal(lastLink)}><ExternalLink /></IconAction>}
                  </div>
                </header>
                <div key={`${trame.mailSource}:${open}`} className="relative min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex w-full max-w-[100rem] min-w-0 flex-col gap-3 p-3 @sm/reader:p-4 @3xl/reader:px-6">
                {(threadState === "loading" || threadFailureView === "quiet") && !thread && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" /> Lecture du fil…
                  </p>
                )}
                {threadFailureView === "alert" && (
                  <p role="alert" className="text-sm text-destructive">
                    {threadError?.message}
                  </p>
                )}
                {thread?.truncated && (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden /> Fil très long : Trame n'en montre que les {thread.messages.length} premiers mails. Le reste
                    est dans Outlook.
                  </p>
                )}
                {(thread ? mailThreadNewestFirst(thread.messages) : []).map((m) => (
                  <article key={m.id} className={cn("flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-4 shadow-xs @3xl/reader:p-5", samePerson(m.from, me) && "border-primary/30")}>
                    <header className="flex items-start gap-3">
                      <MailAvatar person={m.from} me={me} myPhoto={myPhoto} className="size-9 shrink-0" />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-muted-foreground wrap-anywhere">
                        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <MailPersonName person={m.from} me={me} myPhoto={myPhoto} people={peopleIndex} label={samePerson(m.from, me) ? "Moi" : who(m.from)} className="text-sm font-semibold text-card-foreground" />
                          {m.from.address && <span>{m.from.address}</span>}
                        </span>
                        <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                          {m.received && <time dateTime={m.received.toISOString()} className="tabular-nums">{fullDate(m.received)}</time>}
                          {m.to.length > 0 && <MailPeopleLine label="À" persons={m.to} me={me} myPhoto={myPhoto} people={peopleIndex} />}
                          {m.cc.length > 0 && <MailPeopleLine label="Cc" persons={m.cc} me={me} myPhoto={myPhoto} people={peopleIndex} />}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {voieB && !m.draft && (
                          <MailReactionPicker
                            reactions={m.reaction_counts}
                            onPick={(key) => void reactToMail(open, m, key)}
                          />
                        )}
                        {voieB && !m.draft && <MailEmlButton trame={trame} message={m} conversationId={open} />}
                        {voieB && m.draft && !isSecret(m) && !editsDraft(m) && (
                          <Button variant="outline" size="sm" className="shrink-0 rounded-full" onClick={() => setEditor({ id: m.id })}>
                            <Pencil className="size-4" /> Modifier
                          </Button>
                        )}
                        {voieB && m.draft && !isSecret(m) && !editsDraft(m) && (
                          <MailDraftSend trame={trame} message={m} conversationId={open} me={me} canSend={canSend}
                            onReread={() => readThread(open, true)} onSent={(draft) => draftSent(open, draft)} />
                        )}
                        {!m.draft && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="ml-1 shrink-0 rounded-full"
                            aria-label="Discuter de ce mail"
                            title={discussionBlocked || "Discuter de ce mail"}
                            onClick={() => {
                              setDiscussion({ source: trame.mailSource, messageId: m.id });
                              agent?.open();
                            }}
                            disabled={Boolean(discussionBlocked) || !agent}
                          >
                            <MessageCircle className="size-4" />
                            <span className="hidden @2xl/reader:inline">Discuter de ce mail</span>
                          </Button>
                        )}
                      </div>
                    </header>
                    {/* Sous le nom de l'expéditeur dès que la largeur le permet : avatar (size-9) et son écart. */}
                    <div className="flex min-w-0 flex-col gap-3 @3xl/reader:pl-12">
                      {m.draft && <span className="text-xs font-medium text-muted-foreground">Brouillon</span>}
                      {m.meeting && m.id === threadInvite?.id && (
                        <MeetingCard message={m} now={now} busy={answering?.conv === open ? answering.answer : null}
                          meeting={{ ...m.meeting, joinUrl: m.meeting.joinUrl || teamsJoinIn((m.bodyHtml || m.body).replace(/&amp;/g, "&")) }}
                          onAnswer={(a) => void respond(open, m, a)} />
                      )}
                      {m.meeting && RECEIVED_LABEL[m.meeting.kind] && (
                        <p className="flex items-center gap-2 text-sm text-muted-foreground">
                          {m.meeting.kind === "declined" ? <X className="size-4 shrink-0 text-destructive" aria-hidden /> : <Check className="size-4 shrink-0 text-success" aria-hidden />}
                          {who(m.from)} {RECEIVED_LABEL[m.meeting.kind]} l'invitation
                        </p>
                      )}
                      {editsDraft(m)
                        ? <MailDraftEditor trame={trame} messageId={m.id} conversationId={open} onClose={() => setEditor({ id: null })}
                            onSaved={(draft) => draftSaved(open, draft)} />
                        : m.bodyHtml
                        ? <MailRichBody html={m.bodyHtml} images={m.inlineImages} meeting={Boolean(m.meeting)} fallback={<MailBodyText text={m.body || m.preview} meeting={Boolean(m.meeting)} />} />
                        : <MailBodyText text={m.body || m.preview} meeting={Boolean(m.meeting)} />}
                      {Boolean(m.reaction_counts?.length) && (
                        <MailReactionBar
                          reactions={m.reaction_counts!}
                          canReact={voieB && !m.draft}
                          isPending={(key) => pendingReactions.has(`${m.id}:${key}`)}
                          onToggle={(key) => void reactToMail(open, m, key)}
                        />
                      )}
                    </div>
                    {(Boolean(m.files?.length) || m.attachments) && !editsDraft(m) && (
                      <footer className="border-t pt-3 @3xl/reader:ml-12">
                        {m.files?.length ? <MailFiles trame={trame} message={m} conversationId={open} /> : (
                          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Paperclip className="size-3.5 shrink-0" aria-hidden /> Pièce jointe (à ouvrir dans Outlook)
                          </span>
                        )}
                      </footer>
                    )}
                  </article>
                ))}
                </div>
                </div>
                {thread && (
                  <div className="max-h-[60%] shrink-0 overflow-y-auto has-data-expanded:max-h-[92%] border-t p-3 @sm/reader:px-4 @3xl/reader:px-6">
                    <div className="mx-auto w-full max-w-[97rem]">
                      <Composer
                        key={`${trame.mailSource}:${open}`}
                        trame={trame}
                        conversationId={open}
                        thread={thread.messages}
                        truncated={thread.truncated}
                        me={me}
                        myPhoto={myPhoto}
                        canSend={canSend}
                        mode={mode}
                        onMode={compose}
                        focusKey={focusKey}
                        forwardable={voieB}
                        onReread={() => readThread(open, true)}
                        onFailure={reportMailFailure}
                        onProposing={wide ? () => setReflectionOpen(true) : undefined}
                        onSent={() => {
                          memory.drafts.delete(open);
                          memory.files.delete(open);
                          memory.forwardTo.delete(open);
                          void readThread(open, true);
                        }}
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        )}
        {reflectionOpen && wide && (
          <aside aria-label="Réflexion du modèle" className="w-[420px] shrink-0 border-l bg-sidebar">
            <ReflectionPanel trame={trame} runs={proposalRuns}
              onClose={() => setReflectionOpen(false)} />
          </aside>
        )}
        <Sheet open={reflectionOpen && !wide} onOpenChange={setReflectionOpen}>
          <SheetContent side="right" className="w-full gap-0 sm:max-w-[420px] [&>button]:hidden">
            <SheetTitle className="sr-only">Réflexion du modèle</SheetTitle>
            <ReflectionPanel trame={trame} runs={proposalRuns}
              onClose={() => setReflectionOpen(false)} />
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}

/** Sélecteur des 6 réactions emoji Outlook sur un mail. */
function MailReactionPicker({
  reactions,
  onPick,
}: {
  reactions?: ReactionCount[];
  onPick: (key: MailReactionKey) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Réagir à ce mail"
              className="rounded-full text-muted-foreground hover:text-foreground"
            >
              <SmilePlus className="size-4" aria-hidden />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Réagir</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" sideOffset={6} className="w-auto rounded-full p-1">
        <div role="group" aria-label="Choisir une réaction" className="flex items-center gap-0.5">
          {MAIL_REACTIONS.map((item) => {
            const mine = Boolean(reactions?.some((r) => r.key === item.key && r.mine));
            return (
              <Tooltip key={item.key}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={mine ? `Retirer la réaction : ${item.label}` : `Réagir : ${item.label}`}
                    aria-pressed={mine}
                    onClick={() => {
                      setOpen(false);
                      onPick(item.key);
                    }}
                    className={cn(
                      "inline-flex size-8 items-center justify-center rounded-full text-base transition-transform hover:scale-110 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                      mine && "bg-primary/15 ring-1 ring-primary/40",
                    )}
                  >
                    <span aria-hidden>{item.emoji}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent sideOffset={6}>{item.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Pastilles de réactions emoji posées sur un mail, fidèles aux pastilles de DiscussionView. */
function MailReactionBar({
  reactions,
  canReact,
  isPending,
  onToggle,
}: {
  reactions: ReactionCount[];
  canReact: boolean;
  isPending: (key: MailReactionKey) => boolean;
  onToggle: (key: MailReactionKey) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="Réactions">
      {reactions.map((tally) => {
        const meta = MAIL_REACTIONS.find((r) => r.key === tally.key);
        if (!meta) return null;
        const pending = isPending(meta.key);
        const people = reactionPeople(tally);
        const action = tally.mine ? "Retirer la réaction" : "Réagir aussi";
        const disabled = !canReact || pending;
        return (
          <Tooltip key={tally.key}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={canReact ? `${action} : ${meta.label}` : `Réaction : ${meta.label}`}
                aria-pressed={tally.mine}
                aria-disabled={disabled || undefined}
                aria-busy={pending || undefined}
                onClick={disabled ? undefined : () => onToggle(meta.key)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full border bg-popover px-2 text-xs shadow-xs focus-visible:outline-2 focus-visible:outline-ring",
                  disabled ? "cursor-default" : "hover:bg-muted",
                  tally.mine ? "border-primary/60" : "border-border",
                  pending && "opacity-60",
                )}
              >
                <span aria-hidden className="text-sm leading-none">{tally.emoji || meta.emoji}</span>
                {tally.count > 1 && <span className="tabular-nums text-muted-foreground">{tally.count}</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent sideOffset={6} collisionPadding={8} aria-label={people.join(", ")} className="max-w-60 text-left text-wrap wrap-anywhere">
              <div aria-hidden className="grid gap-1.5">
                <div className="flex items-center gap-1.5 font-medium">
                  <span>{tally.emoji || meta.emoji}</span>
                  {meta.label}
                </div>
                <ul>
                  {people.map((person, index) => <li key={index}>{person}</li>)}
                </ul>
                {canReact && <p className="font-medium">{action}</p>}
              </div>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Exporte le mail tel qu'Outlook le garde (.eml : en-têtes, corps, pièces jointes). */
function MailEmlButton({ trame, message, conversationId }: { trame: Trame; message: MailMessage; conversationId: string }) {
  const [busy, setBusy] = useState(false);
  const desktop = isDesktop();
  const action = desktop ? "Enregistrer le mail (.eml)…" : "Télécharger le mail (.eml)";
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await trame.mailMime(message.id, conversationId);
      if (!res.ok) throw new Error(res.error);
      const name = emlFileName(message.subject || res.subject, message.received);
      if (desktop) {
        const savedName = await saveMailEml(name, res.data);
        if (savedName !== null) toast.success("Mail enregistré (.eml)", { description: savedName });
      } else {
        downloadBase64(name, "message/rfc822", res.data);
        toast.success("Mail téléchargé (.eml)", { description: name });
      }
    } catch (error) {
      toast.error(desktop ? "Mail non enregistré" : "Mail non téléchargé", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <IconAction label={busy ? "Préparation du fichier .eml…" : action} onClick={() => void save()} disabled={busy}>
      {busy ? <Loader2 className="animate-spin" /> : <Download />}
    </IconAction>
  );
}

const ATTACHMENT_ELSEWHERE: Record<MailAttachment["kind"], string> = {
  file: "",
  item: "Mail joint : à ouvrir dans Outlook",
  reference: "Lien vers un fichier partagé : à ouvrir dans Outlook",
  other: "À ouvrir dans Outlook",
};

/**
 * Les pièces jointes d'un mail : une image s'ouvre dans la visionneuse, un autre fichier
 * s'enregistre (Téléchargements). Le contenu n'est lu qu'au clic, jamais à l'ouverture du fil.
 */
/** Ouvrir une pièce jointe d'un mail : une image dans la visionneuse, un autre fichier enregistré. */
function useMailFile(trame: Trame, messageId: string, conversationId: string) {
  const [busy, setBusy] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ src: string; name: string } | null>(null);
  const fetchFile = async (f: MailAttachment) => {
    setBusy(f.id);
    const res = await trame.mailAttachment(messageId, conversationId, f.id);
    setBusy(null);
    if (!res.ok) toast.error("Pièce jointe non ouverte", { description: res.error });
    return res.ok ? res : null;
  };
  const save = async (f: MailAttachment) => {
    if (busy) return;
    const res = await fetchFile(f);
    if (!res) return;
    downloadBase64(res.name, res.type, res.data);
    toast.success("Pièce jointe téléchargée", { description: res.name });
  };
  const view = async (f: MailAttachment) => {
    if (busy) return;
    const res = await fetchFile(f);
    if (res) setZoom({ src: `data:${imageMime(res.name, res.type)};base64,${res.data}`, name: res.name });
  };
  return { busy, zoom, setZoom, save, view };
}

function MailFiles({ trame, message, conversationId }: { trame: Trame; message: MailMessage; conversationId: string }) {
  const { busy, zoom, setZoom, save, view } = useMailFile(trame, message.id, conversationId);
  return (
    <ul aria-label="Pièces jointes" className="flex flex-wrap gap-2">
      {(message.files ?? []).map((f) => {
        const elsewhere = ATTACHMENT_ELSEWHERE[f.kind];
        const image = f.kind === "file" && isImageFile(f.name);
        const size = f.size ? ` · ${humanSize(f.size)}` : "";
        const icon =
          busy === f.id ? <Loader2 className="size-4 animate-spin" /> : image ? <ImageIcon className="size-4" /> : f.kind === "item" ? <Mail className="size-4" /> : <FileText className="size-4" />;
        return (
          <li key={f.id} className="flex max-w-full items-stretch overflow-hidden rounded-lg border bg-background/60 text-sm" data-testid="mail-file">
            {elsewhere ? (
              <span className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-muted-foreground" title={elsewhere}>
                <span className="shrink-0">{icon}</span>
                <span className="min-w-0 truncate">{f.name}</span>
                <span className="shrink-0 text-xs">· dans Outlook</span>
              </span>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void (image ? view(f) : save(f))}
                  title={image ? `Voir ${f.name}${size}` : `Télécharger ${f.name}${size}`}
                  className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-left hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-70"
                >
                  <span className="shrink-0 text-muted-foreground">{icon}</span>
                  <span className="min-w-0 truncate">{f.name}</span>
                  {f.size > 0 && <span className="shrink-0 text-xs text-muted-foreground">{humanSize(f.size)}</span>}
                </button>
                {image && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void save(f)}
                    aria-label={`Télécharger ${f.name}`}
                    title={`Télécharger ${f.name}`}
                    className="flex items-center border-l px-2 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <Download className="size-3.5" />
                  </button>
                )}
              </>
            )}
          </li>
        );
      })}
      <ImageViewer
        open={zoom !== null}
        onOpenChange={(o) => !o && setZoom(null)}
        src={zoom?.src ?? null}
        width={0}
        height={0}
        alt={zoom ? `${zoom.name}, joint par ${who(message.from)}` : ""}
      />
    </ul>
  );
}

/**
 * Répondre ou transférer : le cerveau propose une réponse (rien n'est écrit dans Outlook), tu
 * corriges, puis soit un brouillon dans Outlook (par défaut), soit un envoi après confirmation des
 * destinataires. Un transfert part aux seules adresses saisies, le mail d'origine ajouté par Outlook.
 */
function Composer({
  trame,
  conversationId,
  thread,
  truncated,
  me,
  myPhoto,
  canSend,
  mode,
  onMode,
  focusKey,
  forwardable,
  onReread,
  onProposing,
  onFailure,
  onSent,
}: {
  trame: Trame;
  conversationId: string;
  thread: MailMessage[];
  /** Le fil dépasse ce que Trame lit : pas de proposition sur un fil incomplet. */
  truncated: boolean;
  me: MailPerson | null;
  myPhoto: string | null;
  canSend: boolean;
  mode: ComposeMode;
  onMode: (mode: ComposeMode) => void;
  /** Change à chaque clic sur Répondre / Transférer : la zone vient à l'écran, curseur dans le texte. */
  focusKey: number;
  /** Le transfert passe par Outlook web (voie B) seulement. */
  forwardable: boolean;
  /** Relit le fil sans toucher à la réponse en cours ; rend ses mails, null si la lecture a échoué. */
  onReread: () => Promise<MailMessage[] | null>;
  onProposing?: () => void;
  onFailure: (res: { error: string; status?: number; code?: string }) => void;
  onSent: () => void;
}) {
  const [{ text, accepted }, setDraft] = useState(() => memory.drafts.get(conversationId) ?? { text: "", accepted: null });
  const acceptedId = accepted?.messageId ?? null;
  const setText = (value: string, basedOn = accepted) => {
    const next = { text: value, accepted: value.trim() ? basedOn : null };
    setDraft(next);
    memory.drafts.set(conversationId, next);
  };
  // Les fichiers joints à la réponse : mêmes limites que dans Teams, relus sur le brouillon par la page.
  const [files, setFilesState] = useState<PendingFile[]>(() => memory.files.get(conversationId) ?? []);
  const filesRef = useRef(files);
  const setFiles = (next: PendingFile[]) => {
    filesRef.current = next;
    setFilesState(next);
    if (next.length) memory.files.set(conversationId, next);
    else memory.files.delete(conversationId);
  };
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // Voie B (Outlook web) : mêmes gestes, fichiers joints plus légers, et c'est le jeton d'Outlook
  // (pas celui de Teams) qui porte ou non le droit d'envoyer.
  const voieB = trame.mailSource === "outlook";
  const limits = voieB ? OUTLOOK_WEB_LIMITS : DEFAULT_LIMITS;
  const tokenOf = voieB ? "Outlook web" : "Teams";
  const attach = async (picked: File[]) => {
    if (!picked.length) return;
    const res = await addFiles(filesRef.current, picked, limits);
    setFiles(res.files);
    if (res.refused.length) toast.error("Fichier refusé", { description: `${res.refused.join(" ; ")}. Accepté : ${limitsText(limits)}.` });
  };
  const forward = mode === "forward" && forwardable;
  const box = useRef<HTMLDivElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const toField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusKey) return;
    (forward && !forwardInput.trim() ? toField.current : textArea.current)?.focus();
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [forwardInput, setForwardInputState] = useState(() => memory.forwardTo.get(conversationId) ?? "");
  const setForwardInput = (v: string) => {
    setForwardInputState(v);
    if (v.trim()) memory.forwardTo.set(conversationId, v);
    else memory.forwardTo.delete(conversationId);
  };
  const [busy, setBusy] = useState<"idle" | "draft" | "preview" | "send" | "reread">("idle");
  const [confirm, setConfirm] = useState<null | {
    targetId: string; expect: string[]; outside: MailPerson[]; text: string; files: PendingFile[]; forward: boolean;
    preview?: { id: string; html: string; images?: Record<string, string>; to: MailPerson[]; cc: MailPerson[] };
  }>(null);
  const discardPreview = useRef<(() => void) | null>(null);
  useEffect(() => () => discardPreview.current?.(), []);
  const closePreview = () => {
    discardPreview.current?.();
    discardPreview.current = null;
    setConfirm(null);
  };
  const cancelSend = useRef<HTMLButtonElement>(null);
  // Un envoi ou un brouillon que rien n'a prouvé : il est peut-être parti, on ne le rejoue pas à l'aveugle.
  const [unproven, setUnprovenState] = useState<null | "draft" | "send">(() => memory.unproven.get(conversationId) ?? null);
  const setUnproven = (v: null | "draft" | "send") => {
    setUnprovenState(v);
    if (v) memory.unproven.set(conversationId, v);
    else memory.unproven.delete(conversationId);
  };
  const replyTo = gestureTarget(thread, me, acceptedId);
  const target = forward ? forwardTarget(thread) : replyTo;
  const blocked = thread.some(isSecret);
  const latest = forwardTarget(thread);
  const incoming = replyTarget(thread, me);
  const expectedId = incoming?.id;
  const ready = trame.connected || trame.demoMode;
  const proposalScope = expectedId && me?.address && !forward && !truncated && !blocked
    ? JSON.stringify([trame.mailSource, conversationId, expectedId, latest?.id, mode]) : null;
  const replyAll = mode === "all" && Boolean(incoming && incoming.to.length + incoming.cc.length > 1);
  const [offer, setOffer] = useState<{ scope: string; proposal: MailProposal } | null>(null);
  const [pendingScope, setPendingScope] = useState<string | null>(null);
  const [ghostHidden, setGhostHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const ghostId = useId();
  const currentScope = useRef(proposalScope);
  currentScope.current = proposalScope;
  const proposal = proposalScope && offer?.scope === proposalScope ? offer.proposal : null;
  const proposing = Boolean(proposalScope && pendingScope === proposalScope);
  const showGhost = !text && Boolean(proposal) && !ghostHidden;
  const waiting = Boolean(expectedId && expectedId === latest?.id);

  const requestProposal = (scope: string, messageId: string) => {
    const request = trame.mailPropose(conversationId, replyAll, messageId).then((result): Result<MailProposal> =>
      result.ok && (result.messageId !== messageId || !result.text.trim())
        ? { ok: false, error: "Le fil a changé.", code: "mail_changed" }
        : result);
    const previous = mailProposals.get(scope);
    mailProposals.set(scope, request);
    void request.then((result) => {
      if (result.ok || mailProposals.get(scope) !== request) return;
      if (previous === undefined) mailProposals.delete(scope);
      else mailProposals.set(scope, previous);
    });
    return request;
  };

  // Comme dans Teams, un dernier message reçu déclenche une proposition en arrière-plan.
  useEffect(() => {
    if (!proposalScope || !expectedId) return;
    setGhostHidden(false);
    const known = mailProposals.get(proposalScope);
    const request = known === undefined && ready && waiting ? requestProposal(proposalScope, expectedId) : known;
    setPendingScope(request ? proposalScope : null);
    if (!request) return;
    let active = true;
    void request.then((result) => {
      if (!active || currentScope.current !== proposalScope) return;
      setPendingScope(null);
      if (result.ok && mailProposals.get(proposalScope) === request) setOffer({ scope: proposalScope, proposal: result });
    });
    return () => { active = false; };
  }, [proposalScope, expectedId, ready, waiting]); // eslint-disable-line react-hooks/exhaustive-deps

  const propose = async () => {
    if (!proposalScope || !expectedId || proposing) return;
    setPendingScope(proposalScope);
    onProposing?.();
    const request = requestProposal(proposalScope, expectedId);
    const result = await request;
    if (!box.current || currentScope.current !== proposalScope) return;
    setPendingScope(null);
    if (!result.ok) {
      if (result.error === CANCELLED) return;
      if (result.code === "mail_changed") void onReread();
      toast.error("Proposition impossible", { description: result.error });
      return;
    }
    if (mailProposals.get(proposalScope) !== request) return;
    setOffer({ scope: proposalScope, proposal: result });
    setGhostHidden(false);
    textArea.current?.focus({ preventScroll: true });
  };

  const acceptProposal = () => {
    if (!proposal || busy !== "idle") return;
    setText(proposal.text, proposal);
    requestAnimationFrame(() => {
      textArea.current?.focus();
      textArea.current?.setSelectionRange(proposal.text.length, proposal.text.length);
    });
  };
  const dismissProposal = () => {
    if (!proposalScope) return;
    mailProposals.set(proposalScope, null);
    setOffer(null);
    if (proposal && proposal === accepted && text === proposal.text) setText("");
  };

  const tidy = () => {
    const before = text;
    const tidied = tidyText(before);
    textArea.current?.focus();
    if (tidied === before) {
      toast.success("Rien à mettre en forme", { description: "Ton texte est déjà propre." });
      return;
    }
    setText(tidied);
    toast("Texte mis en forme", {
      action: {
        label: "Annuler",
        // Seulement si rien n'a été écrit depuis : annuler ne doit pas effacer la suite.
        onClick: () => {
          const current = memory.drafts.get(conversationId);
          if (current?.text !== tidied) return;
          if (box.current) setText(before);
          else memory.drafts.set(conversationId, { ...current, text: before });
        },
      },
    });
  };

  if (!target) return null;
  const targetMissing = !forward && Boolean(acceptedId && replyTo?.id !== acceptedId);
  const typed = forwardAddresses(forwardInput);
  // « Répondre à tous » se juge sur le mail auquel on répondrait, même pendant un transfert.
  const several = replyTo ? replyTo.to.length + replyTo.cc.length > 1 : false;
  const all = mode === "all" && several;
  const recipients: MailPerson[] = forward ? typed.valid.map((address) => ({ name: "", address })) : replyRecipients(target, all, me);
  const expect = expectedAddresses(recipients);
  const outside = outsiders(recipients, me);
  // Envoi non prouvé : ni envoi ni brouillon tant que le fil n'a pas été relu, le texte reste.
  const disarmed = unproven === "send";
  // Un transfert attend au moins une adresse, et aucune saisie illisible.
  const unaddressed = forward && (typed.valid.length === 0 || typed.invalid.length > 0);
  const modes: { value: ComposeMode; label: string }[] = [
    { value: "reply", label: "Répondre" },
    ...(several ? [{ value: "all" as const, label: "Répondre à tous" }] : []),
    ...(forwardable ? [{ value: "forward" as const, label: "Transférer" }] : []),
  ];

  const reread = async () => {
    setBusy("reread");
    const fresh = await onReread();
    setBusy("idle");
    if (fresh) setUnproven(null);
    else toast.error("Fil non relu", { description: "Réessaie dans un instant, ou vérifie dans Outlook." });
  };
  const preparePreview = async () => {
    const snapshot = { targetId: target.id, expect, outside, text, files, forward };
    setConfirm(snapshot);
    setBusy("preview");
    const res = await trame.mailGesture({
      action: "preview", messageId: snapshot.targetId, conversationId, text: expandFinalEmoticon(text),
      replyAll: !forward && all, subject: target.subject, expect, files,
      ...(forward ? { forwardTo: typed.valid } : {}),
    });
    const previewId = res.ok ? res.previewId : undefined;
    const discard = () => {
      if (!previewId) return;
      void trame.mailGesture({ action: "cancel_preview", messageId: snapshot.targetId, conversationId, previewId }).then((result) => {
        if (!result.ok) toast.error("Brouillon d’aperçu à vérifier dans Outlook", { description: result.error });
      });
    };
    if (!box.current) {
      discard();
      return;
    }
    setBusy("idle");
    if (!res.ok || !previewId || !res.bodyHtml) {
      discard();
      setConfirm(null);
      if (!res.ok) onFailure(res);
      toast.error("Aperçu indisponible", { description: res.ok ? "Le corps du brouillon est indisponible." : res.error });
      return;
    }
    const to = res.to ?? [];
    const cc = res.cc ?? [];
    discardPreview.current = discard;
    setConfirm({ ...snapshot, outside: outsiders([...to, ...cc], me),
      preview: { id: previewId, html: res.bodyHtml, images: res.images, to, cc } });
  };

  const gesture = async (action: "draft" | "send") => {
    if (targetMissing && action === "draft") return;
    const preview = confirm?.preview;
    if (action === "send" && !(preview && confirm && !targetMissing && confirm.forward === forward && confirmationHolds(confirm, target.id, expect))) {
      closePreview();
      toast.error("Pas envoyé", { description: "Le fil a changé pendant la confirmation : vérifie les destinataires, puis confirme à nouveau." });
      return;
    }
    setBusy(action);
    if (action === "send") discardPreview.current = null;
    const res = await trame.mailGesture(action === "send" && confirm && preview ? {
      action, messageId: confirm.targetId, conversationId, subject: target.subject,
      expect: confirm.expect, previewId: preview.id,
    } : {
      action, messageId: target.id, conversationId, text: expandFinalEmoticon(text), replyAll: !forward && all, subject: target.subject,
      ...(files.length ? { files } : {}),
      ...(forward ? { forwardTo: typed.valid } : {}),
    });
    setBusy("idle");
    setConfirm(null);
    if (!res.ok) {
      onFailure(res);
      const f = gestureFailure(action, res, trame.mailSource);
      toast.error(f.title, { description: f.description, duration: 12000 });
      if (f.disarm) setUnproven(action);
      // Le fil relu montre ce qui existe vraiment : le mail parti, ou le brouillon resté dans Outlook.
      void onReread();
      return;
    }
    setUnproven(null);
    if (proposalScope) mailProposals.set(proposalScope, null);
    setOffer(null);
    const joined = res.files?.length ? ` Pièce${res.files.length > 1 ? "s" : ""} jointe${res.files.length > 1 ? "s" : ""} : ${res.files.join(", ")}.` : "";
    if (action === "draft") {
      const link = res.webLink;
      toast.success(forward ? "Transfert déposé dans Brouillons" : "Brouillon déposé dans Outlook", {
        description: `Relis-le et envoie-le depuis Outlook.${joined}`,
        action: link ? { label: "Ouvrir", onClick: () => void openExternal(link) } : undefined,
      });
    } else {
      // Les destinataires prouvés par Outlook, pas ceux que l'interface avait calculés.
      const real = [...(res.to ?? []), ...(res.cc ?? [])];
      // Prouvé par Outlook : « Envoyés » montre une coche ; le fil relu montre le mail parti.
      doneFlashes.flash(folderDone("sentitems"), `${forward ? "Transfert envoyé" : "Réponse envoyée"} à ${(real.length ? real : recipients).map(who).join(", ")}.${joined}`);
    }
    setText("");
    setFiles([]);
    setForwardInput("");
    setExpanded(false);
    onSent();
  };

  return (
    <div
      ref={box}
      data-expanded={expanded || undefined}
      className="flex flex-col gap-2"
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files") || busy !== "idle") return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        if (busy === "idle") void attach(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex flex-wrap items-center gap-3 text-sm [&>[role=radiogroup]]:max-w-full [&>[role=radiogroup]]:flex-wrap">
        {modes.length > 1 ? (
          <Segment value={forward ? "forward" : all ? "all" : "reply"} onChange={onMode} label="Répondre ou transférer" options={modes} disabled={busy !== "idle"} />
        ) : (
          <span className="font-medium">Répondre</span>
        )}
        {!forward && recipients[0] && (
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground" title={recipients.map(who).join(", ")}>
            <MailAvatar person={recipients[0]} me={me} myPhoto={myPhoto} className="size-6 text-3xs" />
            <span className="truncate">{who(recipients[0])}{recipients.length > 1 ? ` et ${recipients.length - 1} autre${recipients.length > 2 ? "s" : ""}` : ""}</span>
          </span>
        )}
      </div>
      {forward && (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 text-sm">
            <span className="shrink-0 text-muted-foreground">À</span>
            <Input
              ref={toField}
              value={forwardInput}
              onChange={(e) => setForwardInput(e.target.value)}
              placeholder="adresse@exemple.fr, autre@exemple.fr"
              aria-label="Destinataires du transfert"
              aria-invalid={typed.invalid.length > 0 || undefined}
              disabled={busy !== "idle"}
              className="h-8"
            />
          </label>
          {typed.invalid.length > 0 && (
            <p role="alert" className="text-xs text-destructive">
              Pas une adresse : {typed.invalid.join(", ")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Transfert de « {target.subject || "(sans objet)"} » de {who(target.from)}. Outlook ajoute le mail et ses pièces jointes.
          </p>
        </div>
      )}
      {blocked && !forward && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden /> Mail confidentiel ou privé : rien n'est envoyé au cerveau. Tu peux écrire toi-même.
        </p>
      )}
      {truncated && !blocked && !forward && (
        <p className="text-xs text-muted-foreground">Fil trop long pour être lu en entier : pas de proposition sur un fil incomplet. Tu peux écrire toi-même.</p>
      )}
      {targetMissing && (
        <p role="alert" className="text-xs text-destructive">Le mail auquel répond ce texte a quitté le fil. Vide le champ ou utilise une nouvelle proposition.</p>
      )}
      {proposal && text && proposal !== accepted && (
        <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
          Nouvelle proposition
          <Button size="sm" variant="ghost" className="h-6 rounded-full px-2 text-link" disabled={busy !== "idle"} onClick={acceptProposal}>Utiliser</Button>
        </div>
      )}
      <div className={cn(replyComposerSurface, dragging && "border-dashed border-primary")}>
        <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
          <ComposerTextarea
            ref={textArea}
            value={text}
            emojiTone={trame.emojiTone}
            rows={2}
            onValueChange={(value) => {
              setText(value);
              setGhostHidden(false);
            }}
            onKeyDown={(event) => {
              if (!showGhost || busy !== "idle" || event.nativeEvent.isComposing) return;
              if (isReplyProposalShortcut(event)) {
                event.preventDefault();
                acceptProposal();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setGhostHidden(true);
              }
            }}
            onPaste={(e) => {
              const picked = pastedFiles(e.clipboardData);
              if (!picked.length || busy !== "idle") return;
              e.preventDefault();
              void attach(picked);
            }}
            placeholder={showGhost ? undefined : proposing && !text ? "Trame prépare une réponse…" : forward ? "Ton message. Le mail transféré est ajouté par Outlook." : "Ta réponse. La citation du mail d'origine est ajoutée par Outlook."}
            className={cn(replyProposalTextarea, expanded && expandedProposalTextarea)}
            readOnly={busy !== "idle"}
            aria-describedby={showGhost ? ghostId : undefined}
            aria-label={forward ? "Message du transfert" : "Réponse au mail"}
          />
          {showGhost && proposal && <ReplyProposal id={ghostId} text={proposal.text} expanded={expanded} onAccept={acceptProposal} />}
        </div>
        <PendingFiles files={files} disabled={busy !== "idle"} onRemove={(id) => setFiles(filesRef.current.filter((f) => f.id !== id))} />
        <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              void attach(picked);
            }}
          />
          <IconAction
            label="Joindre un fichier"
            hint={`Joindre un fichier, ou Ctrl+V d'une capture. ${limitsText(limits)}`}
            disabled={busy !== "idle"}
            onClick={() => picker.current?.click()}
          >
            <Paperclip />
          </IconAction>
          {text.trim() && (
            <IconAction
              label="Mettre en forme"
              hint="Remettre au propre un texte collé : signes « > », décalages, puces, lignes coupées ou vides. Tes mots ne changent pas."
              disabled={busy !== "idle"}
              onClick={tidy}
            >
              <WandSparkles />
            </IconAction>
          )}
          <IconAction
            label={expanded ? "Réduire la zone de saisie" : "Agrandir la zone de saisie"}
            onClick={() => {
              setExpanded(!expanded);
              textArea.current?.focus();
            }}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </IconAction>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {proposal && (
              <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" disabled={busy !== "idle" || proposing} onClick={dismissProposal}>
                Ignorer
              </Button>
            )}
            {!forward && <ProposeReplyButton busy={proposing} disabled={!proposalScope || !ready || busy !== "idle" || proposing}
              another={Boolean(proposal)} onClick={() => void propose()} />}
            <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full rounded-full py-1 text-left whitespace-normal" disabled={!text.trim() || busy !== "idle" || disarmed || unaddressed || targetMissing} onClick={() => void gesture("draft")}>
              {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
              <span>Déposer dans Brouillons</span>
            </Button>
            <Button
              size="sm"
              className="min-w-24 rounded-full"
              disabled={!canSend || !text.trim() || busy !== "idle" || disarmed || unaddressed || targetMissing || expect.length === 0}
              onClick={() => void preparePreview()}
              title={canSend ? undefined : `Le jeton de ${tokenOf} n'a pas le droit d'envoyer un mail : dépose un brouillon et envoie-le depuis Outlook.`}
            >
              {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Envoyer…
            </Button>
          </div>
        </div>
      </div>
      {dragging && <p className="text-center text-xs text-link">Dépose ici pour joindre · {limitsText(limits)}</p>}
      {unproven === "send" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1">
            Envoi non confirmé : {forward ? "le transfert est peut-être parti" : "la réponse est peut-être partie"}. Vérifie Éléments envoyés dans Outlook avant de renvoyer ; ton texte est gardé.
          </span>
          <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal" disabled={busy !== "idle"} onClick={() => void reread()}>
            {busy === "reread" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            <span>J'ai vérifié, relire le fil</span>
          </Button>
        </div>
      )}
      {unproven === "draft" && (
        <p role="alert" className="text-xs text-muted-foreground">
          Brouillon non confirmé : il existe peut-être déjà dans Outlook, vérifie avant d'en déposer un autre.
        </p>
      )}
      {!canSend && (
        <p className="text-xs text-muted-foreground">
          Envoi depuis Trame indisponible : le jeton de {tokenOf} ne porte pas le droit d'envoyer (Mail.Send). Dépose un brouillon, puis envoie-le depuis Outlook.
        </p>
      )}
      <Dialog open={confirm !== null} onOpenChange={(o) => busy === "idle" && !o && closePreview()}>
        <DialogContent
          className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelSend.current?.focus();
          }}
        >
          <DialogHeader className="shrink-0 pr-6 text-left">
            <DialogTitle>{confirm?.forward ? "Envoyer ce transfert ?" : "Envoyer cette réponse ?"}</DialogTitle>
            <DialogDescription>Le message sera envoyé immédiatement depuis ta boîte Outlook.</DialogDescription>
          </DialogHeader>
          <div
            role="region"
            aria-label="Aperçu du message"
            tabIndex={0}
            className="min-h-0 min-w-0 space-y-2 overflow-y-auto rounded-lg text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {confirm?.preview && ([
              ["À", confirm.preview.to], ["Cc", confirm.preview.cc],
            ] as const).map(([label, people]) => people.length > 0 && (
              <p key={label}>
                <span className="text-muted-foreground">{label} : </span>
                {people.map((p) => p.name && p.address ? `${p.name} <${p.address}>` : who(p)).join(", ")}
              </p>
            ))}
            {(confirm?.outside.length ?? 0) > 0 && (
              <span className="flex items-start gap-2 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                Hors de ton domaine : {(confirm?.outside ?? []).map(who).join(", ")}
              </span>
            )}
            {Boolean(confirm?.files.length) && (
              <span className="flex items-start gap-2">
                <Paperclip className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                {confirm?.files.map((f) => `${f.name} (${humanSize(f.size)})`).join(", ")}
              </span>
            )}
            {confirm && confirm.files.length === 0 && announcesAttachment(confirm.text) && (
              <span className="flex items-start gap-2 text-destructive">
                <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden />
                Le texte annonce une pièce jointe, mais aucune n'est jointe.
              </span>
            )}
            {confirm?.preview ? (
              <div className="rounded-lg border bg-muted/40 px-4 py-3">
                <MailRichBody html={confirm.preview.html} images={confirm.preview.images} fallback={null} />
              </div>
            ) : (
              <p role="status" className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Préparation de l’aperçu Outlook…
              </p>
            )}
          </div>
          <DialogFooter className="shrink-0">
            <Button ref={cancelSend} variant="ghost" onClick={closePreview} disabled={busy !== "idle"}>
              Annuler
            </Button>
            <Button onClick={() => void gesture("send")} disabled={busy !== "idle" || !confirm?.preview}>
              {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              Envoyer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Corps d'un mail : images retirées, liens en pastilles courtes, ouverts dans le navigateur. */
function MailBodyText({ text, meeting = false }: { text: string; meeting?: boolean }) {
  // Une invitation : le pied Teams (numéros, code) replié, la carte porte déjà « Rejoindre ».
  const parts = useMemo(() => (meeting ? splitTeamsFooter(text) : { main: text, footer: "" }), [text, meeting]);
  const body = useMemo(() => mailBody(parts.main), [parts.main]);
  const footer = useMemo(() => (parts.footer ? mailBody(parts.footer) : null), [parts.footer]);
  const markdown = useMemo(() => (!body.links.length && looksLikeMarkdown(body.text) ? renderMailMarkdown(body.text) : null), [body.links.length, body.text]);
  const [details, setDetails] = useState(false);
  return (
    <div className={cn(MAIL_TEXT, markdown ? "mail-rich-body" : "max-w-(--mail-measure) whitespace-pre-wrap [overflow-wrap:anywhere]")}>
      {markdown ?? <MessageText text={body.text} links={body.links} />}
      {footer && (
        <TeamsDetails open={details} onToggle={() => setDetails((v) => !v)}>
          <MessageText text={footer.text} links={footer.links} />
        </TeamsDetails>
      )}
      {body.legal && <MailLegal>{body.legal}</MailLegal>}
    </div>
  );
}

/**
 * La colonne des dossiers, à la Proton Mail : Réception (pastille des non lus), Suivis,
 * Brouillons, Envoyés, puis Tous les mails, Indésirables, Archive et Corbeille avec leur total.
 * Sur un écran étroit, une bande qui défile au-dessus de la liste.
 */
function MailFolders({ folder, counts, childrenFolders, loading, wide, onChoose, menuFor, onRefresh, onMarkRead, busy, onEmpty }: {
  folder: MailFolder; counts: MailFolderCounts; childrenFolders: readonly MailSubFolder[]; loading: boolean; wide: boolean; onChoose: (f: MailFolder) => void;
  menuFor: (f: MailFolder) => FolderMenu;
  onRefresh: (f: MailFolder) => void; onMarkRead: (f: MailFolder) => void;
  /** Le dossier en train d'être vidé : il tourne jusqu'à la preuve. */
  busy: MailFolder | null; onEmpty: (f: MailFolder, count: number) => void;
}) {
  // Lu à l'ouverture du menu : les non lus et le lien du moment, pas ceux du dernier rendu.
  const [menu, setMenu] = useState<ReturnType<typeof menuFor> | null>(null);
  return (
    <div className={cn(wide ? "flex w-52 shrink-0 flex-col border-r" : "contents")}>
    {wide && <PaneHeader title="Mails" />}
    <nav aria-label="Dossiers de mails" className={cn(wide ? "flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2" : "flex gap-1 overflow-x-auto px-2 pb-1.5")}>
      {FOLDERS.map((f, i) => {
        const active = f.value === folder;
        const c = counts[f.value];
        // Réception : les non lus en pastille ; Brouillons et les dossiers « plus » : le total, discret.
        const badge = f.value === "inbox" ? (c?.unread ? String(c.unread) : "") : f.more || f.value === "drafts" ? (c?.total ? String(c.total) : "") : "";
        const Icon = f.icon;
        return (
          <div key={f.value} className={cn("contents", wide && f.more && !FOLDERS[i - 1]?.more && "[&>button]:mt-3")}>
            <ContextMenu onOpenChange={(o) => o && setMenu(menuFor(f.value))}>
            <ContextMenuTrigger asChild>
            <button
              type="button"
              onClick={() => onChoose(f.value)}
              aria-current={active ? "page" : undefined}
              title={active ? `Relire ${f.label}` : f.label}
              className={cn(
                "group/folder flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                wide ? "h-9 w-full" : "h-8",
                active ? "bg-accent font-semibold text-foreground" : "text-muted-foreground",
              )}
            >
              <DoneIcon flashKey={folderDone(f.value)}>
                <Icon className="size-4" aria-hidden />
              </DoneIcon>
              <span className="truncate">{f.label}</span>
              {(active && loading) || busy === f.value ? (
                <Loader2 className="ml-auto size-3.5 shrink-0 animate-spin" aria-label={busy === f.value ? "Vidage en cours" : "Lecture en cours"} />
              ) : (
                <>
                  {badge && (
                    <span
                      className={cn(
                        "ml-auto shrink-0 tabular-nums",
                        f.value === "inbox" ? "rounded-full bg-primary/15 px-1.5 py-px text-xs font-semibold text-link" : "text-xs text-muted-foreground",
                        active && wide && "group-hover/folder:hidden",
                      )}
                      aria-label={f.value === "inbox" ? `${badge} non lus` : `${badge} mails`}
                    >
                      {badge}
                    </span>
                  )}
                  {/* Comme Proton Mail : le dossier ouvert montre de quoi le relire au survol. */}
                  {active && wide && <RefreshCw className="ml-auto hidden size-3.5 shrink-0 group-hover/folder:block" aria-hidden />}
                </>
              )}
            </button>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-60" aria-label={`Actions sur le dossier ${f.label}`}>
              {menu && <FolderMenuItems label={f.label} menu={menu} emptying={busy === f.value} onRefresh={() => onRefresh(f.value)} onMarkRead={() => onMarkRead(f.value)}
                onEmpty={() => menu.empty && onEmpty(f.value, menu.empty)} />}
            </ContextMenuContent>
            </ContextMenu>
            {f.value === "inbox" && childrenFolders.map((sub) => {
              const subActive = sub.id === folder;
              const subCount = counts[sub.id];
              const subUnread = subCount ? subCount.unread : sub.unread;
              const subBadge = subUnread > 0 ? String(subUnread) : "";
              return (
                <ContextMenu key={sub.id} onOpenChange={(o) => o && setMenu(menuFor(sub.id))}>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onChoose(sub.id)}
                      aria-current={subActive ? "page" : undefined}
                      title={subActive ? `Relire ${sub.name}` : sub.name}
                      className={cn(
                        "group/folder flex shrink-0 items-center gap-2 rounded-lg pr-2.5 text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                        wide ? "h-8 w-full pl-6" : "h-8 pl-2.5",
                        subActive ? "bg-accent font-semibold text-foreground" : "text-muted-foreground",
                      )}
                    >
                      <DoneIcon flashKey={folderDone(sub.id)}>
                        <Folder className="size-3.5" aria-hidden />
                      </DoneIcon>
                      <span className="truncate">{sub.name}</span>
                      {subActive && loading ? (
                        <Loader2 className="ml-auto size-3.5 shrink-0 animate-spin" aria-label="Lecture en cours" />
                      ) : (
                        <>
                          {subBadge && (
                            <span
                              className={cn(
                                "ml-auto shrink-0 rounded-full bg-primary/15 px-1.5 py-px text-xs font-semibold text-link tabular-nums",
                                subActive && wide && "group-hover/folder:hidden",
                              )}
                              aria-label={`${subBadge} non lus`}
                            >
                              {subBadge}
                            </span>
                          )}
                          {subActive && wide && <RefreshCw className="ml-auto hidden size-3.5 shrink-0 group-hover/folder:block" aria-hidden />}
                        </>
                      )}
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="min-w-60" aria-label={`Actions sur le dossier ${sub.name}`}>
                    {menu && <FolderMenuItems label={sub.name} menu={menu} emptying={busy === sub.id} onRefresh={() => onRefresh(sub.id)} onMarkRead={() => onMarkRead(sub.id)}
                      onEmpty={() => menu.empty && onEmpty(sub.id, menu.empty)} />}
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        );
      })}
    </nav>
    </div>
  );
}

/**
 * Le clic droit d'un dossier, repris d'Outlook pour ce qui sert ici : actualiser, tout marquer
 * comme lu, ouvrir le dossier dans Outlook web. Les gestes sur l'arborescence (créer, renommer,
 * déplacer, couleur, partage) n'ont pas lieu d'être : Trame montre des dossiers fixes.
 */
type FolderMenu = { unread: number | null; total: number; url: string | null; empty: number | null };
function FolderMenuItems({ label, menu, emptying, onRefresh, onMarkRead, onEmpty }: {
  label: string; menu: FolderMenu; emptying: boolean; onRefresh: () => void; onMarkRead: () => void; onEmpty: () => void;
}) {
  // Dossier déjà lu : seuls ses mails chargés sont marqués ; s'il en reste d'autres plus anciens, le libellé le dit.
  const n = menu.unread;
  const markLabel = n !== null && n > 0 && menu.total > n ? `Marquer les ${n} derniers non lus comme lus` : "Marquer tout comme lu";
  return (
    <>
      <ContextMenuItem onSelect={onRefresh}>
        <RefreshCw /> Relire
      </ContextMenuItem>
      <ContextMenuItem disabled={n === 0} onSelect={onMarkRead}>
        <MailCheck /> {markLabel}
      </ContextMenuItem>
      {menu.empty !== null && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!menu.empty || emptying} onSelect={onEmpty}
            className="text-destructive focus:text-destructive [&_svg:not([class*='text-'])]:text-destructive">
            <Trash2 /> Vider{menu.empty ? ` (${menu.empty})` : ""}
          </ContextMenuItem>
        </>
      )}
      {menu.url && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => void openExternal(menu.url!)} aria-label={`Ouvrir ${label} dans Outlook`}>
            <ExternalLink /> Ouvrir dans Outlook
          </ContextMenuItem>
        </>
      )}
    </>
  );
}

/**
 * Confirmer avant de vider : le nombre de mails, ce qu'ils deviennent. Le bouton tourne jusqu'à
 * la preuve ; fermer la fenêtre n'arrête rien (le dossier tourne aussi dans la colonne).
 */
function EmptyFolderDialog({ ask, busy, onCancel, onConfirm }: {
  ask: { folder: EmptyableFolder; count: number }; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const text = emptyConfirm(ask.folder, ask.count);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          // Le choix sûr a le focus : Entrée n'efface rien.
          event.preventDefault();
          cancel.current?.focus();
        }}
      >
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>{text.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancel} variant="ghost" onClick={onCancel}>
            {busy ? "Fermer" : "Annuler"}
          </Button>
          <Button variant={ask.folder === "deleteditems" ? "destructive" : "default"} onClick={onConfirm} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            {busy ? "Vidage…" : text.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Clé de la coche d'un dossier : un mail vient d'y arriver par un geste prouvé. */
const folderDone = (f: MailFolder) => `mail-folder:${f}`;

/** La couleur de l'icône d'une pastille, à la Proton Mail : rouge pour un PDF, verte pour un tableur, … */
function chipTone(f: MailAttachment): { icon: typeof FileText; className: string } {
  const ext = f.name.toLowerCase().split(".").pop() ?? "";
  if (f.kind === "item") return { icon: Mail, className: "bg-sky-600 text-white" };
  if (f.kind === "file" && isImageFile(f.name)) return { icon: ImageIcon, className: "bg-muted-foreground/70 text-background" };
  if (ext === "pdf") return { icon: FileText, className: "bg-red-600 text-white" };
  if (["xls", "xlsx", "csv", "ods"].includes(ext)) return { icon: FileText, className: "bg-emerald-600 text-white" };
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return { icon: FileText, className: "bg-blue-600 text-white" };
  if (["ppt", "pptx", "odp"].includes(ext)) return { icon: FileText, className: "bg-orange-600 text-white" };
  return { icon: Paperclip, className: "bg-muted-foreground/70 text-background" };
}

/**
 * Les pastilles des pièces jointes sous l'objet d'une ligne, comme Proton Mail : deux au plus,
 * puis « +n ». Un clic ouvre l'image ou enregistre le fichier sans ouvrir le fil ; un mail joint
 * ou un lien partagé ouvre le fil (il se lit dans Outlook).
 */
function MailRowFiles({ trame, message, conversationId, onOpenThread }: {
  trame: Trame; message: MailMessage; conversationId: string; onOpenThread: () => void;
}) {
  const { busy, zoom, setZoom, save, view } = useMailFile(trame, message.id, conversationId);
  const files = message.files ?? [];
  if (!files.length) return null;
  const shown = files.slice(0, 2);
  const more = files.length - shown.length;
  return (
    <ul aria-label="Pièces jointes" className="flex min-w-0 items-center gap-1.5 overflow-hidden pr-3 pb-2.5 pl-14">
      {shown.map((f) => {
        const { icon: Icon, className } = chipTone(f);
        const image = f.kind === "file" && isImageFile(f.name);
        const label = f.kind !== "file" ? `${f.name} (dans Outlook)` : image ? `Voir ${f.name}` : `Télécharger ${f.name}`;
        return (
          <li key={f.id} className="max-w-44 min-w-0 shrink">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void (f.kind !== "file" ? onOpenThread() : image ? view(f) : save(f))}
              title={f.size ? `${label} · ${humanSize(f.size)}` : label}
              aria-label={label}
              className="flex h-6 w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md border bg-background/60 pr-2 pl-1 text-xs hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-70"
            >
              <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-sm", className)}>
                {busy === f.id ? <Loader2 className="size-3 animate-spin" /> : <Icon className="size-3" />}
              </span>
              <span className="min-w-0 truncate">{f.name}</span>
            </button>
          </li>
        );
      })}
      {more > 0 && (
        <li className="shrink-0">
          <button
            type="button"
            onClick={onOpenThread}
            aria-label={`${more} autre${more > 1 ? "s" : ""} pièce${more > 1 ? "s" : ""} jointe${more > 1 ? "s" : ""} : ouvrir le fil`}
            className="flex h-6 items-center rounded-md border bg-background/60 px-1.5 text-xs text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            +{more}
          </button>
        </li>
      )}
      <ImageViewer
        open={zoom !== null}
        onOpenChange={(o) => !o && setZoom(null)}
        src={zoom?.src ?? null}
        width={0}
        height={0}
        alt={zoom ? `${zoom.name}, joint par ${who(message.from)}` : ""}
      />
    </ul>
  );
}
