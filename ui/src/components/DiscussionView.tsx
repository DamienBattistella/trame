import { useAgentScreen } from "@/lib/agentContext";
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import { Ban, Bot, BookOpenText, Brain, Check, Copy, ExternalLink, Forward, ListChecks, Loader2, Paperclip, Pencil, PenLine, RefreshCw, Reply, RotateCcw, SearchX, Send, Smile, SmilePlus, SpellCheck, Star, StarOff, Trash2, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { StickToBottom, type StickToBottomContext } from "use-stick-to-bottom";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/IconAction";
import { MoreMenu } from "@/components/MoreMenu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SkinTone } from "@/lib/emoji";
import type { EmojiPick } from "@/components/EmojiPicker";
import { ComposerTextarea } from "@/components/ComposerTextarea";
import { emojiQuery, expandFinalEmoticon } from "@/lib/emoticons";
import { isReplyProposalShortcut, ProposeReplyButton, ReplyProposal, replyComposerSurface, replyProposalTextarea } from "@/components/ReplyProposal";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AutoToggle, Dotted, GroupAvatar, InitialsAvatar, PRESENCE, PresenceLabel, shake } from "@/components/kit";
import { Highlight } from "@/components/MessageSearchResults";
import { LinkCards } from "@/components/LinkCards";
import { MessageText } from "@/components/MessageText";
import { MessageAttachments } from "@/components/MessageAttachments";
import { ScrollTimeline, type TimelineItem } from "@/components/ScrollTimeline";
import { JumpToBottom } from "@/components/JumpToBottom";
import { ReadOnView } from "@/components/ReadOnView";
import { arrivals, unseenCount } from "@/lib/threadScroll";
import { atPresent, foundIndex as indexOfFound, liveSpan, mergeNewer, mergeOlder, needsWindow, openWindow, jumpHit, quotedIndex, type ThreadWindow } from "@/lib/threadWindow";
import { OutgoingTyping, typingAllowed } from "@/lib/typingSignal";
import { GifPicker } from "@/components/GifPicker";
import { FactCheckPanel } from "@/components/FactCheckPanel";
import { ThreadActivity } from "@/components/ThreadActivity";
import { OutboxItems } from "@/components/OutboxItems";
import { UndoAutoBar } from "@/components/UndoAuto";
import { FollowUpCards } from "@/components/FollowUpCard";
import { JoinMeeting } from "@/components/JoinMeeting";
import { CallButtons } from "@/components/CallControls";
import { GroupMembers } from "@/components/GroupMembers";
import { PinnedBar } from "@/components/PinnedMessages";
import { ForwardDialog, MessageMarks, MessageMoreMenu, MessageTranslation, ScheduleButton, ScheduledItems, useMessageActions } from "@/components/MessageMore";
import { AwayBanner, ImportanceTag, ReachHint, useReachHint, useThreadPeople } from "@/components/ThreadPresence";
import { PersonAvatar, usePeopleIndex } from "@/components/PersonCard";
import { findFolded, fold } from "@/lib/textSearch";
import { applyMention, matchPeople, mentionQuery, mentionsUsed } from "@/lib/mentions";
import { wordDiff } from "@/lib/wordDiff";
import { downloadGif, type CatalogGif } from "@/lib/gifs";
import { jiraBases } from "@/lib/apps";
import { layoutThread } from "@/lib/threadLayout";
import { GithubLogo } from "@/brands";
import { cn } from "@/lib/utils";
import { doneFlashes } from "@/lib/doneFlash";
import { DoneBadge, useDone } from "@/components/ui/done-check";
import { threadOrder } from "@/lib/channelThreads";
import { CANCELLED, DELETED_TEXT, Trame } from "@/api";
import { AttachmentLimits, DraftItem, FactCheck, FactClaim, LinkCard, MeetingLink, MessageForward, MessageHit, MessageQuote, MessageRef, PendingFile, REACTIONS, Reaction, ReceivedFile, ReactionCount, ThreadMessage, WatchEntity, reactionGlyph, reactionPeople, teamsEmoticonUrl } from "@/types";
import { filledData, isImageFile, knownLimits, limitsShort, limitsText, pastedFiles, rememberLimits, rememberSentPreviews, sentMessage, sentPreview, stageFiles } from "@/lib/attachments";
import { addSent, beginSendRetry, keepSent, lastRead, latestFailedSend, onSentChange, queueSend, retouchable, retouchSent, sentById, sentIn, trailingRun, updateSent, withSent, type SendJob } from "@/lib/sentMessages";
import { refusePastedFiles } from "@/lib/pasteRefusal";
import { composeOf, keepCompose, quoteKey, quoteToAdopt, sameQuote } from "@/lib/composeDrafts";
import { ensureReaction, reactOn, sameMessage } from "@/lib/reactions";
import { containsPreviewMessage, type DiscussionHistory } from "@/lib/discussionHistory";
import { STALE_DRAFT_LABEL, staleDraftShown } from "@/lib/draftStale";
import { PendingFiles } from "@/components/PendingFiles";
import type { BriefTarget } from "@/components/BriefSheet";

const KIND = { dm: "Conversation privée", group: "Groupe", channel: "Canal" } as const;
// Messages chargés à l'ouverture, puis à chaque remontée ; plafond du moteur.
const PAGE = 30;
const MAX = 500;
const INCOMING_RETRY_DELAYS = [2000, 4000, 8000, 12000];

/** Clés stables : charger l'historique ajoute des messages en tête sans redessiner les autres. */
/** Clés de la coche d'un message à moi : l'envoi d'ici (`sendId`) puis le message rendu par Teams (`id`),
 *  pour que la coche reste quand la bulle locale cède la place à la vraie. */
const doneKeys = (threadId: string, m: { sendId?: string; id?: string | null }) =>
  [m.sendId && `sent:${threadId}:${m.sendId}`, m.id && `msg:${threadId}:${m.id}`].filter((k): k is string => Boolean(k));

function keysOf(messages: ThreadMessage[]): string[] {
  // Doublons numérotés depuis la fin : un ajout en tête ne décale pas leur numéro.
  const seen = new Map<string, number>();
  return [...messages]
    .reverse()
    .map((m) => {
      const k = `${m.at}|${m.sender}|${m.text.slice(0, 40)}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return `${k}#${n}`;
    })
    .reverse();
}

/** Position du message trouvé dans le fil affiché (le plus récent s'il revient), -1 sinon. */
function foundAt(shown: ThreadMessage[], found: MessageHit | null): number {
  // Par son id quand le résultat en porte un (fenêtre autour du message), sinon par son texte.
  return indexOfFound(shown, found, fold);
}

/** Les réactions d'un message à afficher : toutes celles que Teams donne (avec leur nombre),
 *  sinon les tiennes seules (pilote qui ne lit pas celles des autres). */
const tallyOf = (m: ThreadMessage): ReactionCount[] =>
  m.reaction_counts && m.reaction_counts.length
    ? m.reaction_counts
    : (m.reactions ?? []).map((key) => ({ key, emoji: "", count: 1, mine: true }));
const refOf = (m: ThreadMessage): MessageRef => ({ id: m.id ?? null, sender: m.sender, text: m.text, at: m.at });
const sameRef = (a: MessageRef | null, b: ThreadMessage) =>
  Boolean(a) && (a!.id && b.id ? a!.id === b.id : a!.text === b.text && a!.sender === b.sender);
/** Le message à qui proposer une réponse : une image ou un fichier seul est nommé
 *  comme le moteur le lit (« [image] », « [fichier joint : nom] »). */
const proposalRef = (m: ThreadMessage): MessageRef => {
  const named = [
    ...(m.files ?? []).map((f) => `[fichier joint : ${f.name}]`),
    ...(m.images ?? []).map(() => "[image]"),
    ...(m.cards ?? []).map((c) => `[aperçu ${c.source} : ${c.title}]`),
  ];
  return { ...refOf(m), text: m.text.trim() || named.join("\n") };
};
/** « Modifié », comme Teams à côté de l'heure d'un message modifié après l'envoi. */
const Edited = () => <span title="Message modifié après l'envoi">Modifié</span>;
const excerpt = (t: string, n = 90) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
/** Citation d'un message, dans le fil ou au-dessus de la zone de saisie (comme une réponse Teams). */
function Quote({ target, className, children, lookups, onOpen }: {
  target: MessageRef | MessageQuote;
  className?: string;
  children?: React.ReactNode;
  /** Dans le fil : les liens de l'extrait s'ouvrent et montrent leur infobulle, comme dans un message. */
  lookups?: Pick<React.ComponentProps<typeof MessageText>, "github" | "jiraIssue" | "jira">;
  /** Va au message cité. Absent : la citation n'est pas cliquable. */
  onOpen?: () => void;
}) {
  return (
    <div className={cn("relative flex min-w-0 items-start gap-2 rounded-lg border-l-2 border-link/60 bg-background/60 px-2.5 py-1.5 text-xs", onOpen && "transition-colors hover:bg-foreground/[0.06]", className)}>
      {/* Bouton étendu sous le contenu : toute la citation se clique, ses liens gardent leur clic et leur survol. */}
      {onOpen && (
        <button
          type="button"
          aria-label={`Aller au message cité de ${target.sender || "la conversation"}`}
          title="Aller au message cité"
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
        />
      )}
      <div className={cn("min-w-0 flex-1", onOpen && "pointer-events-none relative [&_a]:pointer-events-auto")}>
        <span className="font-medium">{target.sender || "Message"}</span>
        {target.at && <span className="ml-1.5 text-muted-foreground tabular-nums">{target.at}</span>}
        <p className="line-clamp-2 text-muted-foreground">
          <MessageText text={target.text} interactive={Boolean(lookups)} markdown {...lookups} />
        </p>
      </div>
      {children}
    </div>
  );
}

/** Message transféré, comme dans Teams : l'auteur et l'heure du message d'origine en tête,
 *  son contenu dans un cadre à filet. */
function Forwarded({ origin, onOpen, children }: { origin: MessageForward; onOpen?: () => void; children: React.ReactNode }) {
  const who = origin.sender || "un autre message";
  const head = (
    <>
      <Forward className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">Transféré depuis</span>
      <span className="truncate font-medium text-foreground/80">{origin.sender || "Message transféré"}</span>
      {origin.at && <span className="shrink-0 tabular-nums">{origin.at}</span>}
    </>
  );
  const line = "mb-1 flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground";
  return (
    <div className="min-w-0 rounded-lg border-l-2 border-muted-foreground/40 bg-background/40 px-3 py-2">
      {onOpen ? (
        <button type="button" title="Aller au message d'origine" onClick={onOpen} className={cn(line, "cursor-pointer rounded hover:underline focus-visible:outline-2 focus-visible:outline-ring")}>
          {head}
        </button>
      ) : (
        <div className={line} title={`Transféré depuis ${who}`}>{head}</div>
      )}
      {children}
    </div>
  );
}

/** Écrit dans le presse-papiers. L'API Clipboard peut être refusée (permission de la
 *  WebView) : repli sur une zone de texte temporaire et la commande « copier ». */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    const before = document.activeElement as HTMLElement | null;
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    before?.focus?.();
    return ok;
  }
}

/** Modification d'un de tes messages, en place comme dans Teams : Entrée enregistre (Maj+Entrée
 *  passe à la ligne), Échap annule. Le texte n'est changé dans le fil qu'une fois Teams l'a pris. */
function MessageEditor({
  value,
  emojiTone,
  saving,
  onChange,
  onCancel,
  onSave,
  quote,
  cards,
}: {
  value: string;
  emojiTone: SkinTone;
  saving: boolean;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSave: () => void;
  quote?: MessageRef | null;
  /** Aperçus de lien du message : montrés sous le texte, comme dans Teams. */
  cards?: LinkCard[];
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <div className="flex flex-col gap-2 whitespace-normal" data-testid="message-editor">
      {quote && <Quote target={quote} />}
      <ComposerTextarea
        ref={box}
        aria-label="Nouveau texte du message"
        value={value}
        emojiTone={emojiTone}
        disabled={saving}
        rows={Math.min(8, Math.max(2, value.split("\n").length))}
        onValueChange={onChange}
        onPaste={(e) => refusePastedFiles(e, "Rien ne se joint à un message déjà envoyé : envoie-le dans un nouveau message.")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSave();
          }
        }}
        className="min-h-0 resize-none bg-background text-sm"
      />
      <LinkCards cards={cards?.filter((c) => !c.url || value.includes(c.url))} interactive={false} />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          <Kbd>Entrée</Kbd> enregistrer · <Kbd>Maj+Entrée</Kbd> nouvelle ligne · <Kbd>Échap</Kbd> annuler
        </span>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Annuler
        </Button>
        <Button size="sm" disabled={saving || !value.trim()} onClick={onSave}>
          {saving && <Loader2 className="animate-spin" />}
          Enregistrer
        </Button>
      </div>
    </div>
  );
}

/** Copie le texte d'un message ; « copié » s'affiche un instant à la place de l'icône. */
function CopyButton({ text, separated }: { text: string; separated: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(text))) return void toast.error("Copie impossible", { description: "Le presse-papiers n'est pas accessible." });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={copied ? "Message copié" : "Copier le message"}
          onClick={copy}
          className={cn(
            "grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
            separated && "ml-0.5 border-l",
            copied && "text-success hover:text-success"
          )}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copié" : "Copier"}</TooltipContent>
    </Tooltip>
  );
}

/** Une réaction : son emoji ; sans équivalent Unicode, l'image de l'émoticône servie par Teams ;
 *  à défaut (clé propre à l'organisation, CDN injoignable), sa clé. */
function ReactionIcon({ reaction, emoji }: { reaction: Reaction; emoji?: string }) {
  const [broken, setBroken] = useState(false);
  const glyph = reactionGlyph(reaction, emoji);
  if (glyph !== `:${reaction}:`) return <span aria-hidden className="font-emoji text-lg leading-none">{glyph}</span>;
  if (broken) return <span aria-hidden className="text-lg leading-none wrap-anywhere">{glyph}</span>;
  return <img src={teamsEmoticonUrl(reaction)} alt="" draggable={false} className="size-5 shrink-0" onError={() => setBroken(true)} />;
}

/** Sous un message à moi : l'heure, « Modifié », et la coche d'un geste que Teams vient de confirmer. */
function MineMeta({ flashKeys, time, edited }: { flashKeys: string[]; time: string; edited: boolean }) {
  const first = useDone(flashKeys[0]);
  const second = useDone(flashKeys[1]);
  const done = first || second;
  if (!time && !edited && !done) return null;
  return (
    <span className="mr-1 flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
      {done && <DoneBadge flashKey={first ? flashKeys[0] : flashKeys[1]} className="size-3.5" />}
      {time}
      {time && edited && " · "}
      {edited && <Edited />}
    </span>
  );
}

/** Sous un message envoyé d'ici dont l'issue n'est pas sûre : « Envoi… », ou ce qu'il est
 *  advenu et ce qu'on peut en faire. Jamais « envoyé » avant la preuve. */
function SendStatus({ message, onRetry, onRestore, onDiscard }: { message: ThreadMessage; onRetry: () => void; onRestore: () => void; onDiscard: () => void }) {
  const link = "rounded-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";
  if (message.sendState === "sending")
    return (
      <span role="status" className="mr-1 flex items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden />
        {message.files?.length || message.images?.length ? "Envoi et dépôt du fichier…" : "Envoi…"}
      </span>
    );
  const failed = message.sendState === "failed";
  return (
    <span role="alert" className={cn("mr-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-xs", failed ? "text-destructive" : "text-warning")}>
      <span title={message.sendError}>{failed ? "Non envoyé" : "Envoi non confirmé"}</span>
      <span aria-hidden>·</span>
      <button type="button" className={cn(link, "font-medium")} onClick={onRetry}>
        {failed ? "Réessayer" : "Renvoyer quand même"}
      </button>
      {failed && (
        <>
          <span aria-hidden>·</span>
          <button type="button" className={link} onClick={onRestore}>Remettre dans la zone de saisie</button>
        </>
      )}
      <span aria-hidden>·</span>
      <button type="button" className={cn(link, "text-muted-foreground")} onClick={onDiscard}>Retirer</button>
    </span>
  );
}

function ReactionChip({ tally, canReact, busy, pending, onReact }: {
  tally: ReactionCount;
  canReact: boolean;
  busy: boolean;
  pending: boolean;
  onReact: () => void;
}) {
  const { key, emoji, count, mine } = tally;
  const name = REACTIONS.find((reaction) => reaction.key === key)?.label;
  const label = name ?? reactionGlyph(key, emoji);
  const people = reactionPeople(tally);
  const action = mine ? "Retirer la réaction" : "Réagir aussi";
  const disabled = !canReact || busy;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <motion.button
          type="button"
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.4, opacity: 0 }}
          transition={{ type: "spring", stiffness: 500, damping: 22 }}
          aria-label={canReact ? `${action} : ${label}` : `Réaction : ${label}`}
          aria-pressed={mine}
          aria-disabled={disabled || undefined}
          onClick={disabled ? undefined : onReact}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring",
            // Fond opaque : la pastille chevauche le bas de la bulle, comme dans Teams.
            "bg-popover shadow-xs",
            disabled ? "cursor-default" : "hover:bg-muted",
            mine ? "border-primary/60" : "border-border",
            // En route vers Teams : atténuée jusqu'à sa confirmation.
            pending && "opacity-60"
          )}
          aria-busy={pending || undefined}
        >
          <ReactionIcon reaction={key} emoji={emoji} />
          {count > 1 && <span className="tabular-nums text-muted-foreground">{count}</span>}
        </motion.button>
      </TooltipTrigger>
      <TooltipContent sideOffset={6} collisionPadding={8} aria-label={people.join(", ")} className="max-w-60 text-left text-wrap wrap-anywhere">
        <div aria-hidden className="grid gap-1.5">
          <div className="flex items-center gap-1.5 font-medium">
            <ReactionIcon reaction={key} emoji={emoji} />
            {name}
          </div>
          <ul>
            {people.map((person, index) => <li key={index}>{person}</li>)}
          </ul>
          {canReact && <p className="font-medium">{action}</p>}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

const EmojiPicker = lazy(async () => {
  const [picker] = await Promise.all([
    import("@/components/EmojiPicker"),
    // Le sélecteur vérifie les glyphes sur un canvas dès son premier rendu.
    document.fonts.load('24px "Trame Emoji"', "😀").catch(() => undefined),
  ]);
  return picker;
});

/** La bibliothèque d'emoji se ferme après le choix d'une réaction ou d'un emoji à insérer. */
function EmojiPopover({
  mode,
  tone,
  onTone,
  mine,
  hint,
  trigger,
  onPick,
  onClosed,
}: {
  mode: "message" | "reaction";
  tone: SkinTone;
  onTone: (t: SkinTone) => void;
  mine?: Reaction[];
  hint: string;
  trigger: React.ReactNode;
  onPick: (p: EmojiPick) => void;
  /** Au lieu de rendre le focus au bouton : le rendre ailleurs (la zone de saisie). */
  onClosed?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>{hint}</TooltipContent>}
      </Tooltip>
      <PopoverContent
        side="top"
        align="start"
        className="w-auto p-2"
        onCloseAutoFocus={(e) => {
          if (onClosed) {
            e.preventDefault();
            onClosed();
          }
        }}
      >
        {open && (
          <Suspense fallback={<div className="grid h-96 w-[22rem] place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}>
            <EmojiPicker
              mode={mode}
              tone={tone}
              onTone={onTone}
              mine={mine}
              onPick={(pick) => {
                setOpen(false);
                onPick(pick);
              }}
            />
          </Suspense>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** « Ajouter une réaction » : toute la bibliothèque, les réactions rapides en tête. */
function AddReaction({ mine, disabled, tone, onTone, onReact }: { mine: Reaction[]; disabled: boolean; tone: SkinTone; onTone: (t: SkinTone) => void; onReact: (r: Reaction, emoji: string) => void }) {
  return (
    <EmojiPopover
      mode="reaction"
      tone={tone}
      onTone={onTone}
      mine={mine}
      hint="Ajouter une réaction"
      onPick={(p) => p.key && onReact(p.key, p.emoji)}
      trigger={
        <button
          type="button"
          disabled={disabled}
          aria-label="Ajouter une réaction"
          className="inline-flex size-7 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-xs hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
        >
          <SmilePlus className="size-4" aria-hidden />
        </button>
      }
    />
  );
}

/** Barre de gestes au survol d'un message : le petit jeu de réactions Teams, « Répondre »,
 *  « Proposer une réponse à ce message » (le cerveau, jamais d'envoi), « Copier » (toujours
 *  là, il ne passe pas par Teams) et, sur tes messages, « Modifier » et « Supprimer ». */
function MessageActions({
  message,
  canReact,
  quickReactions,
  canReply,
  canEdit,
  canDelete,
  propose,
  pending,
  tone,
  onTone,
  onReact,
  onReply,
  onPropose,
  onEdit,
  onDelete,
  more = null,
}: {
  /** Menu « Plus d'actions » (enregistrer, épingler, transférer, traduire) ; null s'il n'offre rien. */
  more?: React.ReactNode;
  message: ThreadMessage;
  canReact: boolean;
  quickReactions: typeof REACTIONS;
  canReply: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** « Proposer une réponse à ce message » : null si absent ; `blocked` dit pourquoi il est inactif. */
  propose: { busy: boolean; blocked: string | null } | null;
  pending: Reaction | null;
  tone: SkinTone;
  onTone: (t: SkinTone) => void;
  onReact: (r: Reaction, emoji?: string) => void;
  onReply: () => void;
  onPropose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const canCopy = Boolean(message.text.trim()) && !message.deleted;
  if (!canReact && !canReply && !propose && !canCopy && !canEdit && !canDelete && !more) return null;
  const mine = message.reactions ?? [];
  return (
    <div
      role="toolbar"
      aria-label={`Gestes sur le message de ${message.sender}`}
      className={cn(
        // linger : reste affichée 300 ms après la sortie de la souris (coyote time, index.css).
        "absolute -top-4 right-2 z-10 flex items-center gap-0.5 rounded-full border bg-popover p-0.5 shadow-sm linger",
        // Menu ouvert : la barre reste là tant qu'on y choisit.
        "has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100",
        pending || propose?.busy ? "opacity-100" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-hover:delay-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-focus-within:delay-0"
      )}
    >
      {canReact &&
        quickReactions.map((r) => (
          <Tooltip key={r.key}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={mine.includes(r.key) ? `Retirer la réaction : ${r.label}` : `Réagir : ${r.label}`}
                aria-pressed={mine.includes(r.key)}
                disabled={Boolean(pending)}
                onClick={() => onReact(r.key)}
                className={cn(
                  "grid size-7 place-items-center rounded-full text-base leading-none transition-transform hover:scale-125 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:hover:scale-100",
                  mine.includes(r.key) && "bg-primary/10"
                )}
              >
                {pending === r.key ? <Loader2 className="size-3.5 animate-spin" /> : <span aria-hidden className="font-emoji">{r.emoji}</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent>{mine.includes(r.key) ? `${r.label} · cliquer pour retirer` : r.label}</TooltipContent>
          </Tooltip>
        ))}
      {canReact && (
        <EmojiPopover
          mode="reaction"
          tone={tone}
          onTone={onTone}
          mine={mine}
          hint="Plus de réactions"
          onPick={(p) => p.key && onReact(p.key, p.emoji)}
          trigger={
            <button
              type="button"
              aria-label="Plus de réactions"
              disabled={Boolean(pending)}
              className="grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <SmilePlus className="size-4" aria-hidden />
            </button>
          }
        />
      )}
      {canReply && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`Répondre à ce message de ${message.sender}`}
              disabled={Boolean(pending)}
              onClick={onReply}
              className={cn("grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", canReact && "ml-0.5 border-l")}
            >
              <Reply className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Répondre à ce message</TooltipContent>
        </Tooltip>
      )}
      {canEdit && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Modifier ce message"
              disabled={Boolean(pending)}
              onClick={onEdit}
              className="grid size-7 place-items-center rounded-full border-l text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Pencil className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Modifier ce message</TooltipContent>
        </Tooltip>
      )}
      {propose && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* aria-disabled plutôt que disabled : l'infobulle reste lisible et dit pourquoi. */}
            <button
              type="button"
              aria-label={message.mine ? "Proposer une relance de ce message" : "Proposer une réponse à ce message"}
              aria-disabled={Boolean(pending) || Boolean(propose.blocked) || propose.busy}
              aria-busy={propose.busy}
              data-testid="propose-on-message"
              onClick={() => !pending && !propose.blocked && !propose.busy && onPropose()}
              className={cn(
                "grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                canReact && !canReply && "ml-0.5 border-l",
                propose.busy && "text-link",
                (propose.blocked || pending) && !propose.busy && "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground"
              )}
            >
              {propose.busy ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />}
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {propose.busy
              ? "Proposition en cours…"
              : propose.blocked ?? (message.mine ? "Proposer une relance ou un complément à ce message" : "Proposer une réponse à ce message")}
          </TooltipContent>
        </Tooltip>
      )}
      {canCopy && <CopyButton text={message.text} separated={canReact && !canReply && !propose} />}
      {more}
      {canDelete && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Supprimer ce message"
              disabled={Boolean(pending)}
              onClick={onDelete}
              className="ml-0.5 grid size-7 place-items-center rounded-full border-l text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Trash2 className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Supprimer ce message</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

/** Une discussion : historique lu dans Teams, réponse proposée pré-remplie, envoi à la main. */
// Propositions calculées d'office à l'ouverture d'une conversation qui t'attend,
// par conversation et dernier message reçu : rouvrir le fil ne relance pas le cerveau.
const autoProposals = new Map<string, string>();

/** Un canal parcouru : ce que Trame n'y fait pas, et comment le suivre. */
function NotFollowed() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0}>Hors de tes discussions</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        Trame ne te prévient pas de ses messages et n'y prépare pas de réponse. Ajoute-le aux favoris ou écris-y pour le suivre dans Discussions.
      </TooltipContent>
    </Tooltip>
  );
}

export function DiscussionView({
  trame,
  conversation: c,
  draft,
  found = null,
  onBrief,
  reflectionOpen = false,
  onReflection,
  autoReflection = false,
  favorite = false,
  onFavorite,
  browsed = false,
  onOpenMessage,
  canOpen,
}: {
  trame: Trame;
  conversation: WatchEntity;
  draft: DraftItem | null;
  /** Message trouvé par la recherche : la discussion s'ouvre dessus, surligné. */
  found?: MessageHit | null;
  onBrief: (t: BriefTarget) => void;
  /** Panneau Réflexion (ce que fait le modèle pendant une action) ouvert à droite. */
  reflectionOpen?: boolean;
  onReflection?: (open: boolean) => void;
  /** Ouvrir la réflexion à chaque action (fenêtre assez large pour le panneau ancré). */
  autoReflection?: boolean;
  /** En favori : épinglée en haut de la liste (étoile de l'en-tête, Alt+F). */
  favorite?: boolean;
  onFavorite?: () => void;
  /** Canal lu depuis « Équipes » sans être dans la liste : pas de mode Auto, et aucune réponse
   *  préparée d'office (« Proposer » reste là). */
  browsed?: boolean;
  /** Ouvrir une autre conversation sur un message (origine d'un message transféré), si Trame la connaît. */
  onOpenMessage?: (hit: MessageHit) => void;
  canOpen?: (threadId: string) => boolean;
}) {
  const { discussionHistory } = trame;
  const cached = discussionHistory.peek(c.threadId);
  const version = trame.state.threadUpdates[c.threadId] ?? 0;
  const [messages, setMessages] = useState<ThreadMessage[] | null>(() =>
    cached ? withSent(cached.messages, sentIn(c.threadId), Date.now()).messages : null
  );
  const failedSend = useSyncExternalStore(onSentChange, () => latestFailedSend(c.threadId));
  const failedSendId = failedSend?.id;
  // Conversation de réunion : son lien, pour « Rejoindre » (null sinon).
  const [meeting, setMeeting] = useState<MeetingLink | null>(cached?.meeting ?? null);
  const [error, setError] = useState<string | null>(null);
  const [historyReady, setHistoryReady] = useState(false);
  // La réponse proposée n'entre pas d'office dans la zone de saisie : elle s'y montre
  // en texte fantôme tant que la zone est vide, et Tab (ou le badge) l'y fait entrer.
  const [text, setText] = useState("");
  const [ghost, setGhost] = useState(draft?.proposal ?? "");
  // Échap masque la proposition ; la moindre frappe la rend au prochain champ vide.
  const [ghostHidden, setGhostHidden] = useState(false);
  const [busy, setBusy] = useState<"idle" | "suggest" | "dismiss" | "correct">("idle");
  // Correction proposée, à accepter ou rejeter ; puis de quoi l'annuler tant que le texte n'a pas bougé.
  const [review, setReview] = useState<{ before: string; after: string } | null>(null);
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const [fresher, setFresher] = useState<string | null>(null);
  // Fil complet : `edge` dit pourquoi on ne remonte plus (début de la conversation, ou
  // limite de ce que Trame peut relire d'un coup), `older` pendant qu'on remonte.
  // `want` : combien de messages le fil affiche.
  const [edge, setEdge] = useState<"start" | "limit" | null>(
    cached?.top ? "start" : cached?.limited || cached?.last === MAX ? "limit" : null
  );
  const [older, setOlder] = useState(false);
  const want = useRef(cached?.last ?? PAGE);
  const loading = useRef(false);
  // Fil ouvert SUR un message plus ancien que ceux chargés (résultat de recherche, enregistré,
  // épinglé, activité) : une fenêtre autour de lui, qui se prolonge dans les deux sens. Tant
  // qu'elle est ouverte, les relectures du fil vivant ne la remplacent pas.
  const [windowed, setWindowed] = useState<ThreadWindow | null>(null);
  const windowedNow = useRef<ThreadWindow | null>(null);
  const [jumping, setJumping] = useState(false);
  const [newer, setNewer] = useState(false);
  const triedJump = useRef("");
  const jumpWhenShown = useRef<string | null>(null);
  const messagesNow = useRef(messages);
  messagesNow.current = messages;
  const dropWindow = () => {
    windowedNow.current = null;
    setWindowed(null);
  };
  // « En train d'écrire » : signalé à Teams pour tes frappes seulement, au rythme de Teams.
  const typing = useRef(new OutgoingTyping());
  // Réponse à un message précis (citation Teams), et réaction en cours d'envoi.
  const [replyTo, setReplyTo] = useState<MessageRef | null>(null);
  // Vérification des faits : à part de `busy`, elle ne bloque jamais l'envoi.
  const [check, setCheck] = useState<{ result: FactCheck; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  // Réactions envoyées d'ici que Teams n'a pas encore confirmées : montrées au clic, gardées
  // par-dessus les relectures, défaites si Teams refuse.
  type InFlight = { threadId: string; m: ThreadMessage; reaction: Reaction; remove: boolean; glyph: string };
  const inFlight = useRef<InFlight[]>([]);
  const [, setFlights] = useState(0);
  const threadNow = useRef(c.threadId);
  threadNow.current = c.threadId;
  // Message dont la proposition est en cours (« Proposer une réponse à ce message »).
  const [proposingFor, setProposingFor] = useState<MessageRef | null>(null);
  // Suppression d'un de tes messages : à confirmer dans un dialogue, jamais en un clic.
  const [toDelete, setToDelete] = useState<ThreadMessage | null>(null);
  // Actions par les services de Teams : enregistrer, épingler, transférer, traduire, programmer.
  const actions = useMessageActions(trame, c.threadId);
  const [toForward, setToForward] = useState<ThreadMessage | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Message en cours de modification (édité en place) et texte en cours.
  // `sendId` : retouche d'un message envoyé d'ici que Teams n'a pas encore rendu (↑ juste après l'envoi).
  const [editing, setEditing] = useState<{ ref: MessageRef; text: string; sendId?: string } | null>(null);
  // Retouches parties vers Teams (message rendu entre-temps) : montrées jusqu'à leur issue.
  const editsInFlight = useRef(new Map<string, string>());
  const editsStarted = useRef(new Set<string>());
  const editingNow = useRef(editing);
  editingNow.current = editing;
  const retouchTarget = useRef<{ sendId: string; threadId: string; ref: MessageRef } | null>(null);
  const [saving, setSaving] = useState(false);
  const caps = trame.state.capabilities;
  const composer = useRef<HTMLTextAreaElement>(null);
  // Un emoji choisi s'insère à la place de la sélection de la zone de saisie (elle la garde
  // même quand le sélecteur a le focus), puis le curseur passe après lui.
  const insertEmoji = (emoji: string) => {
    const el = composer.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + emoji + text.slice(end));
    setReview(null);
    const caret = start + emoji.length;
    setTimeout(() => composer.current?.setSelectionRange(caret, caret));
  };
  // Mentions : personnes choisies dans les suggestions « @ », et la liste ouverte.
  const [chosen, setChosen] = useState<string[]>([]);
  const [mentioning, setMentioning] = useState<{ at: number; query: string; index: number } | null>(null);
  const { index: peopleIndex, list: entourageList } = usePeopleIndex(trame, c.threadId);
  const threadPeople = useThreadPeople(trame, c);
  const reach = useReachHint(trame, c);
  // `base` : la proposition acceptée telle quelle dans la zone (vide sinon) ;
  // `seen` : la dernière proposition du moteur déjà prise en compte.
  const base = useRef("");
  const seen = useRef(draft?.proposal ?? "");
  const ghostId = useId();
  const controls = useAnimationControls();
  const scroller = useRef<StickToBottomContext>(null);
  const foundRef = useRef<HTMLDivElement>(null);
  // Pièces jointes : seulement des fichiers que l'utilisateur choisit ici (bouton ou
  // glisser-déposer), envoyés par son clic sur Envoyer. Le mode Auto n'en joint jamais.
  const [files, setFiles] = useState<PendingFile[]>([]);
  // Les ajouts se lisent l'un après l'autre, toujours à partir de la liste du moment :
  // deux captures collées coup sur coup restent toutes les deux.
  const filesRef = useRef<PendingFile[]>([]);
  const setPending = (next: PendingFile[]) => {
    filesRef.current = next;
    setFiles(next);
  };
  const picking = useRef<Promise<void>>(Promise.resolve());
  const root = useRef<HTMLDivElement>(null);
  // Les dernières limites connues servent tout de suite : joindre n'attend pas le moteur.
  const [limits, setLimits] = useState<AttachmentLimits | null>(knownLimits);
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // Ce que Teams a rendu, suivi de tes envois qu'il n'a pas encore rendus : une relecture
  // arrivée trop tôt n'efface plus le message (ni l'image) que tu viens d'envoyer.
  const recheck = useRef<{ timer: number | null; tries: number }>({ timer: null, tries: 0 });
  const mounted = useRef(true);
  const latestRead = useRef(0);
  const currentVersion = useRef(version);
  currentVersion.current = version;
  const readHistory = async (fresh: boolean) => {
    const reading = ++latestRead.current;
    const last = want.current;
    const res = await discussionHistory.read(c.threadId, last, currentVersion.current, fresh,
      () => trame.threadMessages(c.threadId, fresh, last));
    return mounted.current && reading === latestRead.current ? res : null;
  };
  const withMine = (read: ThreadMessage[]) => {
    const res = withSent(read, sentIn(c.threadId), Date.now());
    keepSent(c.threadId, res.waiting);
    // Coyote time (↑ juste après l'envoi) : la retouche faite avant que Teams rende le message
    // part maintenant, comme une modification, sur le message rendu.
    for (const { sent, real } of res.matched) {
      if (!sent.id || !real.id || real.id !== sent.messageId || real.deleted) continue;
      if (editingNow.current?.sendId === sent.id) retouchTarget.current = { sendId: sent.id, threadId: c.threadId, ref: refOf(real) };
      if (!sent.pendingEdit || editsStarted.current.has(sent.id)) continue;
      editsStarted.current.add(sent.id);
      const text = sent.pendingEdit;
      if (real.text.trim() === text.trim()) continue;
      editsInFlight.current.set(real.id, text);
      const threadId = c.threadId;
      window.setTimeout(async () => {
        const r = await trame.editInThread(threadId, refOf(real), text);
        editsInFlight.current.delete(real.id!);
        if (r.ok) {
          discussionHistory.updateMessages(threadId, (list) =>
            list.map((x) => x.id === real.id ? { ...x, text, edited: true } : x));
        }
        if (!r.ok) toast.error("Retouche non envoyée", { description: `${r.error} Le message est parti avec son premier texte.` });
        if (mounted.current && threadNow.current === threadId)
          setMessages((list) => (list ?? []).map((x) => (x.id === real.id ? (r.ok ? { ...x, text, edited: true } : { ...x, text: real.text, edited: real.edited }) : x)));
      }, 0);
    }
    // Teams tarde à rendre l'envoi : deux relectures de plus, puis on attend le prochain message.
    const r = recheck.current;
    // Seulement pour un message parti : un envoi en cours ou refusé n'a rien à relire.
    if (mounted.current && res.waiting.some((s) => !s.state) && r.timer === null && r.tries < 2 && trame.connected) {
      r.timer = window.setTimeout(async () => {
        r.timer = null;
        r.tries += 1;
        const again = await readHistory(true);
        if (!again) return;
        // Relecture refusée (Teams occupé) : le fil reste tel quel, la tentative suivante est gardée.
        if (again.ok) showHistory(again);
        else setMessages((m) => (m ? withMine(m) : m));
      }, r.tries ? 20000 : 5000);
    }
    const edits = editsInFlight.current;
    const shownMessages = edits.size ? res.messages.map((m) => (m.id && edits.has(m.id) ? { ...m, text: edits.get(m.id)!, edited: true } : m)) : res.messages;
    return inFlight.current
      .filter((r) => r.threadId === c.threadId)
      .reduce((list, r) => ensureReaction(list, r.m, r.reaction, r.remove, r.glyph), shownMessages);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (recheck.current.timer !== null) window.clearTimeout(recheck.current.timer);
      recheck.current.timer = null;
    };
  }, []);

  const showHistory = (history: DiscussionHistory, limited = want.current >= MAX) => {
    // Une fenêtre autour d'un message est affichée : le fil vivant ne la remplace pas.
    if (windowedNow.current) return;
    setMessages(withMine(history.messages));
    setMeeting(history.meeting);
    setEdge(history.top ? "start" : limited ? "limit" : null);
    setError(null);
    setHistoryReady(true);
  };

  const updateHistory = (update: (list: ThreadMessage[]) => ThreadMessage[]) => {
    latestRead.current += 1;
    discussionHistory.updateMessages(c.threadId, update);
    setMessages((list) => update(list ?? []));
  };

  const load = async (fresh = false) => {
    // Relire depuis Teams ramène au fil vivant.
    if (fresh) dropWindow();
    setError(null);
    const res = await readHistory(fresh);
    if (!res) return false;
    if (!res.ok) {
      setError(res.error);
      if (fresh && messages !== null) toast.error("Conversation indisponible", { description: res.error });
      return false;
    }
    showHistory(res);
    return true;
  };

  // La suite d'une fenêtre, plus ancienne ou plus récente, à partir du repère rendu par Teams.
  const loadWindow = async (direction: "older" | "newer") => {
    const win = windowedNow.current;
    const cursor = win && (direction === "older" ? win.older : win.newer);
    if (!win || !cursor || loading.current) return;
    loading.current = true;
    (direction === "older" ? setOlder : setNewer)(true);
    const threadId = c.threadId;
    const res = await trame.threadWindow(threadId, cursor, direction);
    loading.current = false;
    if (!mounted.current) return;
    setOlder(false);
    setNewer(false);
    if (windowedNow.current !== win) return;
    if (!res.ok) return void toast.error("Historique indisponible", { description: res.error });
    const merged = (direction === "older" ? mergeOlder : mergeNewer)(messagesNow.current ?? [], win, res);
    windowedNow.current = merged.window;
    setWindowed(merged.window);
    setMessages(merged.messages);
    if (direction === "older") setEdge(merged.window.older ? null : "start");
    // Le présent est rejoint : le fil redevient vivant, le message ouvert toujours dedans.
    else if (atPresent(merged.window)) void backToPresent(merged.messages.length);
  };
  // Retour au fil vivant. `shownCount` : garder autant de messages (le message ouvert reste
  // affiché) ; sans lui : les derniers messages, comme à l'ouverture.
  const backToPresent = async (shownCount?: number) => {
    dropWindow();
    want.current = shownCount === undefined ? PAGE : liveSpan(shownCount, PAGE, MAX);
    const ok = await load();
    if (ok && shownCount === undefined) toBottom();
  };
  // Ouvre le fil sur ce message : la fenêtre autour de lui, lue sur le service de chat. false :
  // pas possible (pilote, refus de Teams), le fil reste tel quel.
  const openOn = async (id: string): Promise<boolean> => {
    const threadId = c.threadId;
    setJumping(true);
    const res = await trame.threadWindow(threadId, id);
    if (!mounted.current || threadNow.current !== threadId) return false;
    setJumping(false);
    const opened = res.ok && res.supported ? openWindow(id, res) : null;
    if (!opened) return false;
    scroller.current?.stopScroll();
    jumpWhenShown.current = id;
    windowedNow.current = opened.window;
    setWindowed(opened.window);
    setMessages(opened.messages);
    setEdge(opened.window.older ? null : "start");
    return true;
  };

  const loadOlder = async () => {
    if (loading.current || edge || messages === null) return;
    if (windowedNow.current) return void loadWindow("older");
    loading.current = true;
    setOlder(true);
    want.current = Math.min(MAX, want.current + PAGE);
    const res = await readHistory(false);
    loading.current = false;
    setOlder(false);
    if (!res) return;
    if (!res.ok) return toast.error("Historique indisponible", { description: res.error });
    // Rien de plus ancien revenu : Teams n'en charge pas davantage dans le temps imparti.
    const gained = res.messages.length > (messages ?? []).filter((m) => !m.local).length;
    showHistory(res, !gained || want.current >= MAX);
  };
  // L'observateur du haut du fil appelle toujours la version à jour (compte de messages courant).
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;

  useEffect(() => {
    let live = true;
    trame.attachmentLimits().then((r) => {
      if (r.ok) rememberLimits(r.limits);
      if (live) setLimits(r.ok ? r.limits : knownLimits());
    });
    return () => {
      live = false;
    };
  }, [trame.connected]);

  useEffect(() => {
    // Ce que tu écrivais ici avant d'aller voir une autre conversation revient tel quel.
    const kept = composeOf(c.threadId);
    setPending(kept?.files ?? []);
    setText(kept?.text ?? "");
    setChosen(kept?.chosen ?? []);
    setGhost(draft?.proposal ?? "");
    setGhostHidden(false);
    base.current = kept?.base ?? "";
    seen.current = draft?.proposal ?? "";
    setFresher(null);
    // Une proposition arrivée entre-temps : elle remplace celle acceptée sans retouche,
    // elle est seulement offerte à côté d'un texte que tu as écrit (même règle que `offer`).
    const next = draft?.proposal ?? "";
    if (kept?.text && next && next !== kept.base) {
      if (kept.base && kept.text.trim() === kept.base.trim()) {
        setText(next);
        base.current = next;
      } else setFresher(next);
    }
    setReview(null);
    setUndo(null);
    // Une réponse préparée pour un message précis arrive avec sa citation (retirable).
    setReplyTo(caps.reply ? kept?.replyTo ?? draft?.replyTo ?? null : null);
    setCheck(null);
  }, [c.threadId]);

  // La saisie en cours (texte, pièces jointes, citation) est gardée par conversation, en
  // mémoire : changer de conversation ne la perd plus. Un message parti la vide.
  const restored = useRef(false);
  useEffect(() => {
    // Le premier passage précède la restauration ci-dessus : il n'écrase pas ce qui est gardé.
    if (!restored.current) {
      restored.current = true;
      return;
    }
    // La citation d'une réponse proposée appartient au brouillon : seule celle que tu as choisie est gardée.
    const own = replyTo && draft?.replyTo && (replyTo.id && draft.replyTo.id ? replyTo.id === draft.replyTo.id : replyTo.text === draft.replyTo.text && replyTo.sender === draft.replyTo.sender) ? null : replyTo;
    keepCompose(c.threadId, { text, files, replyTo: own, chosen, base: base.current });
  }, [text, files, replyTo, chosen]);

  const previewId = c.lastPreviewMessageId ?? null;
  const opened = useRef(false);
  const lastNotice = trame.state.notices.find((n) => n.threadId === c.threadId)?.id ?? "";
  // Lu dans Trame, lu dans Teams : la conversation n'y reste pas en non-lu et tes
  // collègues voient que tu l'as lue. Seulement quand le dernier message est sous tes yeux
  // (<ReadOnView>, dans le fil) ; un échec est noté dans le Journal, sans gêner la lecture.
  // Un message annoncé compte tout de suite, sans attendre que la liste le dise non lu.
  // Un canal seulement parcouru depuis « Équipes » n'est jamais marqué lu.
  const [readNotice, setReadNotice] = useState(lastNotice);
  const unread = !browsed && (Boolean(c.unread) || Boolean(lastNotice && lastNotice !== readNotice));
  const latestShown = useMemo(
    () => historyReady && !windowed && messages !== null && containsPreviewMessage({ messages }, previewId),
    [historyReady, windowed, messages, previewId]
  );
  const markRead = () => {
    setReadNotice(lastNotice);
    void trame.markRead(c.threadId);
  };
  useEffect(() => {
    const opening = !opened.current;
    opened.current = true;
    const reused = opening && !c.unread ? discussionHistory.reuse(c.threadId, version) : undefined;
    if (reused && containsPreviewMessage(reused, previewId)) {
      want.current = reused.last;
      showHistory(reused, reused.limited || want.current >= MAX);
      return;
    }
    if (!trame.connected && !trame.demoMode) {
      if (opening && !cached) void load();
      return;
    }

    setError(null);
    let active = true;
    let hasHistory = messages !== null;
    let retry: number | undefined;
    const refresh = async (attempt: number) => {
      const history = await readHistory(attempt > 0);
      if (!active) return;
      if (history?.ok) {
        const caughtUp = containsPreviewMessage(history, previewId);
        if (caughtUp || !hasHistory) {
          showHistory(history);
          hasHistory = true;
        }
        if (caughtUp) return;
      }
      // Teams peut publier l'aperçu avant que son historique soit à jour. La prochaine
      // tentative contourne le cache, même si aucun autre message n'arrive.
      const delay = previewId ? INCOMING_RETRY_DELAYS[attempt] : undefined;
      if (delay !== undefined) retry = window.setTimeout(() => void refresh(attempt + 1), delay);
      else if (history && !history.ok) setError(history.error);
    };
    void refresh(0);
    return () => {
      active = false;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [version, previewId, trame.connected, trame.demoMode]);

  // Remonter en haut du fil charge les messages plus anciens.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || edge || !historyReady) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && void loadOlderRef.current(), { rootMargin: "120px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [edge, historyReady, c.threadId]);

  // Toute nouvelle proposition remplace le texte fantôme. Elle remplace aussi une
  // proposition déjà acceptée et pas retouchée ; jamais un texte que tu as écrit,
  // à qui elle est seulement offerte (« Utiliser »).
  const offer = (next: string) => {
    setGhost(next);
    setGhostHidden(false);
    if (!text) return;
    if (text.trim() === base.current.trim()) {
      setText(next);
      base.current = next;
    } else if (next) setFresher(next);
  };

  // Nouveau message pendant la lecture : la proposition suit, sans écraser ton texte.
  useEffect(() => {
    const next = draft?.proposal ?? "";
    if (next === seen.current) return;
    seen.current = next;
    offer(next);
  }, [draft?.proposal]);

  // Une réponse proposée avec citation arrivée pendant que la conversation est ouverte : la
  // citation suit (retirable), sauf si tu en as déjà choisi une.
  const draftQuote = quoteKey(draft?.replyTo);
  const seenQuote = useRef(draftQuote);
  useEffect(() => {
    if (draftQuote === seenQuote.current) return;
    const adopt = quoteToAdopt(seenQuote.current, draft?.replyTo, replyTo, caps.reply);
    seenQuote.current = draftQuote;
    if (adopt) setReplyTo(adopt);
  }, [draftQuote]);

  // Conversation qui t'attend (dernier message d'un autre) sans réponse préparée :
  // Trame calcule d'office une proposition, montrée en texte fantôme. Elle ne bloque
  // rien (ni frappe ni envoi) et n'écrase jamais ton texte ; un échec reste silencieux.
  const [autoProposing, setAutoProposing] = useState(false);
  const currentThread = useRef(c.threadId);
  currentThread.current = c.threadId;
  const lastIncoming = messages?.length ? messages[messages.length - 1] : null;
  const waitingKey =
    lastIncoming && !lastIncoming.mine && !lastIncoming.deleted && (lastIncoming.text.trim() || lastIncoming.files?.length || lastIncoming.images?.length)
      ? `${c.threadId}|${lastIncoming.id ?? `${lastIncoming.at}|${lastIncoming.text}`}`
      : null;
  useEffect(() => {
    if (browsed || !historyReady || !waitingKey || draft?.proposal || ghost) return;
    if (!trame.connected && !trame.demoMode) return;
    const known = autoProposals.get(waitingKey);
    if (known !== undefined) {
      if (known) offer(known);
      return;
    }
    autoProposals.set(waitingKey, "");
    const thread = c.threadId;
    setAutoProposing(true);
    void trame.suggestInThread(thread, null).then((res) => {
      if (currentThread.current !== thread) return;
      setAutoProposing(false);
      if (!res.ok) return void autoProposals.delete(waitingKey);
      autoProposals.set(waitingKey, res.text);
      if (res.text) offer(res.text);
    });
  }, [historyReady, waitingKey, trame.connected, browsed]);
  useEffect(() => setAutoProposing(false), [c.threadId]);

  const showGhost = !text && !!ghost && !ghostHidden;
  // Tab ou le badge : la proposition devient ton message, curseur à la fin.
  const acceptGhost = () => {
    if (!showGhost) return;
    setText(ghost);
    base.current = ghost;
    setFresher(null);
    setReview(null);
    requestAnimationFrame(() => {
      const box = composer.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(ghost.length, ghost.length);
    });
  };

  // Annulée depuis le panneau Réflexion : l'utilisateur le sait déjà.
  const fail = (title: string, error: string) => {
    if (error === CANCELLED) return;
    controls.start(shake);
    toast.error(title, { description: error });
  };

  // Qui mentionner : ceux qui ont écrit dans le fil (membres sûrs de la conversation),
  // la personne d'une conversation privée, puis l'entourage. Teams vérifie à l'envoi.
  const entourage = useMemo(() => (caps.mentions ? entourageList.map((p) => p.name) : []), [caps.mentions, entourageList]);
  const people = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (n?: string | null) => {
      const name = (n ?? "").replace(/\s+/g, " ").trim();
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        out.push(name);
      }
    };
    [...(messages ?? [])].reverse().forEach((m) => !m.mine && add(m.sender));
    if (c.surface === "dm") add(c.displayName);
    entourage.forEach(add);
    return out;
  }, [messages, c.surface, c.displayName, entourage]);
  const suggestions = mentioning ? matchPeople(mentioning.query, people) : [];

  const followMention = (value: string, caret: number) => {
    if (!caps.mentions) return;
    const q = emojiQuery(value, caret) ? null : mentionQuery(value, caret);
    setMentioning(q ? { ...q, index: 0 } : null);
  };
  const chooseMention = (name: string) => {
    const box = composer.current;
    if (!mentioning || !box) return;
    const next = applyMention(text, box.selectionStart, mentioning.at, name);
    setText(next.text);
    setReview(null);
    setChosen((list) => (list.includes(name) ? list : [...list, name]));
    setMentioning(null);
    requestAnimationFrame(() => {
      box.focus();
      box.setSelectionRange(next.caret, next.caret);
    });
  };
  // Depuis le panneau « Personnes » : « @Nom » inséré au curseur de la réponse.
  const mentionFromList = (name: string) => {
    const box = composer.current;
    const at = box ? box.selectionStart : text.length;
    const before = text.slice(0, at);
    const after = text.slice(at);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const insert = `${lead}@${name} `;
    const next = before + insert + after.replace(/^ /, "");
    setText(next);
    setReview(null);
    setChosen((list) => (list.includes(name) ? list : [...list, name]));
    const caret = before.length + insert.length;
    requestAnimationFrame(() => {
      box?.focus();
      box?.setSelectionRange(caret, caret);
    });
  };
  // Clavier dans la liste ouverte : vrai si la touche a été prise par la liste.
  const mentionKey = (e: React.KeyboardEvent) => {
    if (!mentioning) return false;
    const n = suggestions.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setMentioning({ ...mentioning, index: (mentioning.index + step + n) % n });
    } else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") {
      chooseMention(suggestions[Math.min(mentioning.index, n - 1)]);
    } else if (e.key === "Escape") {
      setMentioning(null);
    } else return false;
    e.preventDefault();
    return true;
  };

  const canAttach = Boolean(limits?.canAttach);
  const attachHint = !limits
    ? "Joindre un fichier, ou Ctrl+V d'une capture"
    : !limits.canAttach
      ? `Pièces jointes indisponibles : ${limits.unsupported ?? "pilote Teams sans pièces jointes"}`
      : `Joindre un fichier, ou Ctrl+V d'une capture. ${limitsText(limits)}`;

  // Les limites n'ont pas répondu à l'ouverture (moteur occupé, Teams pas encore repéré) :
  // redemandées au moment de joindre, plutôt que de refuser jusqu'au prochain changement de fil.
  const freshLimits = async () => {
    if (limits?.canAttach) return limits;
    const r = await trame.attachmentLimits();
    const next = r.ok ? r.limits : null;
    if (next) rememberLimits(next);
    if (mounted.current && next) setLimits(next);
    return next ?? knownLimits();
  };
  // Joindre des fichiers (trombone, glisser-déposer, Ctrl+V) : jamais de refus sans le dire.
  // La vignette paraît aussitôt (limites gardées en mémoire, aperçu tiré du fichier lui-même) ;
  // les octets se lisent en arrière-plan et ne sont attendus qu'au moment d'envoyer.
  const pick = (picked: File[], known?: AttachmentLimits) => {
    if (!picked.length) return;
    const join = (l: AttachmentLimits | null) => {
      if (!l?.canAttach) {
        const why = l ? l.unsupported ?? "pilote Teams sans pièces jointes" : "moteur injoignable";
        return void toast.error("Pièce jointe impossible", { description: `Pièces jointes indisponibles : ${why}.` });
      }
      const res = stageFiles(filesRef.current, picked, l);
      if (res.staged.length && mounted.current) setPending([...filesRef.current, ...res.staged]);
      for (const f of res.staged) {
        filledData(f)
          .then((full) => {
            // Lu : gardé dans la liste du moment (un retrait pendant la lecture reste acquis).
            if (mounted.current && filesRef.current.some((x) => x.id === f.id)) setPending(filesRef.current.map((x) => (x.id === f.id ? full : x)));
          })
          .catch(() => {
            if (mounted.current) setPending(filesRef.current.filter((x) => x.id !== f.id));
            toast.error("Pièce jointe impossible", { description: `« ${f.name} » n'a pas pu être lu.` });
          });
      }
      if (res.refused.length) {
        if (res.refused.every((r) => r.endsWith("est déjà joint"))) toast.info("Déjà joint", { description: res.refused.join(" ; ") });
        else toast.error("Fichier refusé", { description: `${res.refused.join(" ; ")}. Accepté : ${limitsText(l)}.` });
      }
      return res.staged.length > 0;
    };
    // Limites déjà connues : tout se décide sur-le-champ. Sinon, une seule question au moteur,
    // et les collages suivants attendent la même réponse, dans l'ordre.
    if (known) return join(known);
    if (limits?.canAttach) return join(limits);
    picking.current = picking.current.then(async () => { join(await freshLimits()); }).catch(() => void toast.error("Pièce jointe impossible", { description: "Le fichier n'a pas pu être lu." }));
  };

  const pickGif = async (gif: CatalogGif, signal: AbortSignal) => {
    const l = await freshLimits();
    if (signal.aborted) return false;
    if (!l?.canAttach) throw new Error(l?.unsupported ?? "Les pièces jointes GIF sont indisponibles dans cette discussion.");
    if (filesRef.current.length >= l.maxFiles) throw new Error(`Ce message contient déjà ${l.maxFiles} pièces jointes.`);
    const used = filesRef.current.reduce((bytes, file) => bytes + file.size, 0);
    const file = await downloadGif(gif, Math.min(l.maxFileBytes, l.maxTotalBytes - used), signal);
    return !signal.aborted && mounted.current && Boolean(pick([file], l));
  };

  // Ctrl+V d'une capture d'écran ou de fichiers copiés : ils rejoignent les pièces jointes,
  // comme par le trombone. Un texte collé reste un texte.
  const pasteFiles = (data: DataTransfer | null): boolean => {
    const pasted = pastedFiles(data);
    if (!pasted.length) return false;
    pick(pasted);
    return true;
  };
  const pasteRef = useRef(pasteFiles);
  pasteRef.current = pasteFiles;
  // Le même Ctrl+V quand le curseur n'est pas dans la zone de saisie (clic dans le fil,
  // visionneuse refermée) : la capture est jointe quand même, et la zone reprend le focus.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || !root.current?.isConnected || root.current.offsetParent === null) return;
      const at = e.target instanceof Element ? e.target : null;
      if (at?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      if (!pasteRef.current(e.clipboardData)) return;
      e.preventDefault();
      composer.current?.focus();
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  // Envoi optimiste : le message entre dans le fil dès le clic (« Envoi… ») et la zone de
  // saisie se vide aussitôt ; Teams travaille ensuite (dépôt OneDrive compris). L'issue
  // remplace l'état : parti (Teams le rend ensuite), refusé (Réessayer / Remettre dans la
  // zone de saisie), ou incertain (jamais renvoyé sans le demander).
  const send = () => {
    const body = expandFinalEmoticon(text.trim());
    if ((!body && !files.length) || busy !== "idle" || review) return;
    // Le message part : Teams efface « en train d'écrire » à son arrivée, rien à signaler.
    typing.current.reset();
    // Envoyé depuis une fenêtre autour d'un ancien message : retour au fil vivant, où il s'affiche.
    if (windowedNow.current) void backToPresent();
    const job: SendJob = { text: body, files, replyTo, mentions: caps.mentions ? mentionsUsed(body, chosen) : [], draftId: draft?.id ?? null };
    // Le dernier message relu avant l'envoi : ce qui arrive après lui est ce message-ci.
    const after = lastRead(messages);
    const id = `send-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    addSent(c.threadId, { id, state: "sending", job, message: sentMessage(body, files, replyTo), names: files.map((f) => f.name), after, afterRun: trailingRun(messages, after), at: Date.now() });
    // La bulle vient d'entrer dans le fil : il la montre.
    toBottom();
    keepCompose(c.threadId, { text: "", files: [], replyTo: null, chosen: [], base: "" });
    setText("");
    setGhost("");
    setPending([]);
    setReplyTo(null);
    setChosen([]);
    setCheck(null);
    setUndo(null);
    base.current = "";
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at === composer.current || at.closest("[data-send-button]")) composer.current?.focus();
    });
    deliver(c.threadId, c.displayName, id);
  };

  // Envoi programmé : optimiste comme un envoi. Le message apparaît en fin de fil
  // (« Programmation… »), la zone de saisie se vide et reste utilisable ; un refus de Teams rend
  // le texte à la zone de saisie de SA conversation, devant ce qui y a été écrit depuis.
  const scheduleSend = (at: Date) => {
    const body = expandFinalEmoticon(text.trim());
    if (!body || files.length || replyTo || busy !== "idle" || review) return;
    // La zone se vide sans qu'aucun message n'arrive dans Teams : la fin de la saisie est signalée.
    if (typing.current.stop()) trame.sendTyping(c.threadId, false);
    actions.schedule(body, at, (threadId, refused) => {
      if (threadNow.current === threadId && mounted.current) return setText((now) => (now.trim() ? `${refused}\n${now}` : refused));
      const kept = composeOf(threadId);
      keepCompose(threadId, { files: [], replyTo: null, chosen: [], base: "", ...kept, text: kept?.text.trim() ? `${refused}\n${kept.text}` : refused });
    });
    toBottom();
    keepCompose(c.threadId, { text: "", files: [], replyTo: null, chosen: [], base: "" });
    setText("");
    setGhost("");
    setChosen([]);
    setCheck(null);
    setUndo(null);
    base.current = "";
  };

  // L'envoi lui-même, en file par conversation. Ne touche qu'à l'envoi gardé (`id`) : il se
  // finit même si tu es allé voir une autre conversation entre-temps.
  const deliver = (threadId: string, name: string, id: string, force = false) =>
    queueSend(threadId, async () => {
      const before = sentById(threadId, id);
      const job = before?.job;
      if (!job) return;
      // Le texte part : une retouche (↑) se fera désormais par modification dans Teams.
      // Le message cherché à la relecture porte ce texte-là (une retouche avant un renvoi compris).
      updateSent(threadId, id, { sentText: job.text, pendingEdit: undefined, message: { ...before.message, text: job.text } });
      let files: PendingFile[];
      try {
        files = await Promise.all(job.files.map(filledData));
      } catch (e) {
        updateSent(threadId, id, { state: "failed", error: e instanceof Error ? e.message : "Un fichier joint n'a pas pu être lu." });
        return void toast.error(`Envoi impossible à ${name}`, { description: "Un fichier joint n'a pas pu être lu." });
      }
      const res = await trame.sendInThread(threadId, job.text, job.replyTo, job.mentions, files, force, job.draftId);
      if (res.ok) {
        if (job.draftId) trame.removeDraft(job.draftId);
        // Teams rend une image jointe en fichier : son aperçu, lui, est déjà ici.
        rememberSentPreviews(threadId, files);
        if (res.queued) {
          if (sentById(threadId, id)?.pendingEdit)
            toast.error("Retouche non envoyée", { description: "Le premier texte est en file d’envoi." });
          // Teams pas prêt : le message attend dans la file (affichée en bas du fil) et partira seul.
          updateSent(threadId, id, null);
          return void toast.info("Message en file d'envoi", { description: `${res.queued.reason}. Il partira dès que Teams est prêt.` });
        }
        // Parti : il reste montré jusqu'à ce que Teams rende le sien (jamais les deux).
        // Le job reste (sans rien renvoyer) : une retouche (↑) juste après sait encore quel texte est parti.
        const pendingEdit = sentById(threadId, id)?.pendingEdit;
        if (pendingEdit && !res.messageId)
          toast.error("Retouche non envoyée", { description: "Teams n’a pas confirmé l’identifiant du message. Modifie-le dans le fil." });
        updateSent(threadId, id, { state: undefined, error: undefined, at: Date.now(), messageId: res.messageId,
          pendingEdit: res.messageId ? pendingEdit : undefined });
        // Prouvé : une coche sous la bulle, à la place de « Envoi… ».
        for (const key of doneKeys(threadId, { sendId: id, id: res.messageId })) doneFlashes.flash(key, "Envoyé");
        return;
      }
      const kept = "Il reste dans le fil : Réessayer, ou le remettre dans la zone de saisie.";
      // Le même envoi, resté « non confirmé », est peut-être déjà parti : rien n'est renvoyé
      // sans que l'utilisateur le demande.
      if (res.code === "maybe_sent") {
        const pending = sentById(threadId, id);
        if (pending?.pendingEdit) toast.error("Retouche non envoyée", { description: "L’envoi du premier texte reste à vérifier." });
        updateSent(threadId, id, { state: "uncertain", error: res.error, pendingEdit: undefined, job });
        return void toast.warning(`Déjà envoyé à ${name} ?`, {
          description: res.error,
          duration: 20000,
          action: { label: "Renvoyer quand même", onClick: () => retrySend(threadId, name, id, true) },
        });
      }
      updateSent(threadId, id, { state: "failed", error: res.error });
      // Quelque chose occupe déjà la zone de saisie dans Teams (reste d'un envoi raté,
      // brouillon tapé dans Teams) : tant qu'il y est, aucun envoi ne passe. On propose
      // de la vider, en le disant.
      if (/zone de saisie non vide|pièce jointe attend déjà/.test(res.error)) {
        if (mounted.current) controls.start(shake);
        return void toast.error(`Envoi impossible à ${name}`, {
          description: `${res.error} ${kept}`,
          duration: 15000,
          action: {
            label: "Vider dans Teams",
            onClick: async () => {
              const r = await trame.clearCompose(threadId);
              if (r.ok) toast.success("Zone de saisie vidée dans Teams", { description: "Tu peux réessayer ton message." });
              else toast.error("Zone de saisie non vidée", { description: r.error });
            },
          },
        });
      }
      toast.error(`Envoi impossible à ${name}`, { description: `${res.error} ${kept}` });
    });

  const retrySend = (threadId: string, name: string, id: string, force = false) => {
    if (!beginSendRetry(threadId, id, force)) return;
    deliver(threadId, name, id, force);
  };

  // Un envoi refusé revient dans la zone de saisie, à la suite de ce que tu y as déjà écrit.
  const restoreSend = (id: string) => {
    const job = sentById(c.threadId, id)?.job;
    if (!job) return;
    updateSent(c.threadId, id, null);
    setText((t) => (t.trim() ? `${t.trimEnd()}\n${job.text}` : job.text));
    setPending([...filesRef.current, ...job.files.filter((f) => !filesRef.current.some((x) => x.id === f.id))]);
    setReplyTo((r) => r ?? job.replyTo);
    setChosen((ch) => [...ch, ...job.mentions.filter((m) => !ch.includes(m))]);
    requestAnimationFrame(() => composer.current?.focus());
  };

  // L'issue d'un envoi arrive (ici ou après être revenu) : le fil se redessine.
  useEffect(
    () =>
      onSentChange((threadId) => {
        if (threadId !== c.threadId || !mounted.current) return;
        recheck.current.tries = 0;
        // Fil pas encore lu : sa lecture fera la place aux envois d'ici.
        setMessages((m) => (m ? withMine(m) : m));
      }),
    [c.threadId]
  );

  // Un clic sur une réaction déjà mise la retire (comme dans Teams) ; l'état voulu est
  // envoyé explicitement au moteur, qui ne bascule jamais à l'aveugle. Optimiste : la pastille
  // change au clic (atténuée tant que Teams n'a pas confirmé), et revient si Teams refuse.
  // Les réactions d'une conversation partent l'une après l'autre, dans l'ordre des clics.
  const react = (m: ThreadMessage, _index: number, reaction: Reaction, emoji?: string) => {
    const threadId = c.threadId;
    const remove = (m.reactions ?? []).includes(reaction);
    const glyph = emoji || reactionGlyph(reaction, tallyOf(m).find((r) => r.key === reaction)?.emoji);
    const flight: InFlight = { threadId, m, reaction, remove, glyph };
    inFlight.current = [...inFlight.current, flight];
    setFlights((n) => n + 1);
    // Par le message lui-même, pas par sa place : dans un canal l'ordre affiché n'est pas celui de la liste.
    setMessages((list) => reactOn(list ?? [], m, reaction, remove, glyph));
    void queueSend(`react:${threadId}`, async () => {
      const res = await trame.reactInThread(threadId, refOf(m), reaction, remove);
      inFlight.current = inFlight.current.filter((r) => r !== flight);
      if (res.ok) {
        discussionHistory.updateMessages(threadId, (list) => ensureReaction(list, m, reaction, remove, glyph));
      }
      if (!mounted.current) return void (!res.ok && toast.error(`${remove ? "Retrait de la réaction" : "Réaction"} ${glyph} impossible`, { description: res.error }));
      setFlights((n) => n + 1);
      if (res.ok) return;
      // Refusé : la pastille revient comme avant, sauf si un clic plus récent l'a déjà changée.
      const later = inFlight.current.some((r) => r.threadId === threadId && r.reaction === reaction && sameMessage(m)(r.m));
      if (!later && threadNow.current === threadId) setMessages((list) => (list ? ensureReaction(list, m, reaction, !remove, glyph) : list));
      toast.error(`${remove ? "Retrait de la réaction" : "Réaction"} ${glyph} impossible`, { description: res.error });
    });
  };
  const flyingOn = (m: ThreadMessage) => inFlight.current.filter((r) => r.threadId === c.threadId && sameMessage(m)(r.m)).map((r) => r.reaction);

  const deleteMessage = async () => {
    const m = toDelete;
    if (!m || deleting) return;
    setDeleting(true);
    const res = await trame.deleteInThread(c.threadId, refOf(m));
    setDeleting(false);
    if (!res.ok) return void toast.error("Message non supprimé", { description: res.error });
    setToDelete(null);
    if (sameRef(replyTo, m)) setReplyTo(null);
    updateHistory((list) =>
      list.map((x) =>
        sameRef(refOf(m), x) ? { ...x, text: DELETED_TEXT, deleted: true, reactions: [], reactionCounts: [], files: [], images: [],
          links: [], cards: [], quote: null, replyTo: null, forward: null, mentions: [], importance: undefined, edited: false } : x
      )
    );
    for (const key of doneKeys(c.threadId, m)) doneFlashes.flash(key, "Supprimé dans Teams");
  };

  // Les actions Teams attendent que le message ait été relu dans la conversation.
  const isLiveMessage = (m: ThreadMessage) => messages !== null && !m.local && m.at !== "à l'instant" && !m.deleted;

  const canEditMessage = (m: ThreadMessage) => {
    const textEditable = !m.forward && !m.mentions?.length && !m.files?.length && !m.images?.length;
    return isLiveMessage(m) && caps.edit && m.mine && Boolean(m.id) && Boolean(m.text.trim()) && textEditable && !editing;
  };

  const startEdit = (m: ThreadMessage) => {
    if (saving) return;
    setEditing({ ref: refOf(m), text: m.text });
  };

  // Envoyé tel quel à Teams, qui le montre ensuite « Modifié » ; rien n'est changé ici avant
  // la preuve. Un texte inchangé ferme l'édition sans rien envoyer.
  const saveEdit = async () => {
    const e = editing;
    if (!e || saving) return;
    const trimmed = e.text.trim();
    if (!trimmed) return void toast.error("Message non modifié", { description: "Le nouveau texte est vide : pour retirer le message, supprime-le." });
    if (trimmed === e.ref.text.trim()) return setEditing(null);
    const text = expandFinalEmoticon(trimmed);
    if (e.sendId) {
      setEditing(null);
      if (retouchSent(c.threadId, e.sendId, text)) return;
      const target = retouchTarget.current;
      if (target?.sendId !== e.sendId || target.threadId !== c.threadId)
        return void toast.error("Message non modifié", { description: "Teams n’a pas confirmé l’identifiant du message. Modifie-le dans le fil." });
      retouchTarget.current = null;
      return void trame.editInThread(c.threadId, target.ref, text).then((r) => {
        if (!r.ok) return void toast.error("Message non modifié", { description: r.error });
        updateHistory((list) => list.map((x) => (x.id === target.ref.id ? { ...x, text, edited: true } : x)));
      });
    }
    setSaving(true);
    const res = await trame.editInThread(c.threadId, e.ref, text);
    setSaving(false);
    if (!res.ok) return void toast.error("Message non modifié", { description: res.error });
    setEditing(null);
    updateHistory((list) => list.map((x) => (sameRef(e.ref, x) ? { ...x, text, edited: true, links: [], cards: x.cards?.filter((c) => c.url && text.includes(c.url)) } : x)));
    for (const key of doneKeys(c.threadId, e.ref)) doneFlashes.flash(key, "Modifié dans Teams");
  };

  const replyToMessage = (m: ThreadMessage) => {
    setReplyTo(refOf(m));
    requestAnimationFrame(() => composer.current?.focus());
  };

  const dismiss = async () => {
    if (!draft) return;
    // La citation venue avec la réponse proposée part avec elle ; celle que tu as choisie reste.
    const fromDraft = sameQuote(replyTo, draft.replyTo);
    setBusy("dismiss");
    const res = await trame.dismissDraft(draft.id);
    setBusy("idle");
    if (!res.ok) return fail("Impossible d'ignorer la réponse proposée", res.error);
    if (fromDraft) setReplyTo(null);
    keepCompose(c.threadId, { text: "", files: filesRef.current, replyTo: null, chosen: [], base: "" });
    setText("");
    setGhost("");
    base.current = "";
  };

  const reflect = () => {
    if (autoReflection) onReflection?.(true);
  };

  const suggest = async (target: MessageRef | null = replyTo, mine = false) => {
    setBusy("suggest");
    reflect();
    const res = await trame.suggestInThread(c.threadId, target, { mine });
    setBusy("idle");
    setProposingFor(null);
    if (!res.ok) return fail("Proposition impossible", res.error);
    offer(res.text);
  };

  // « Proposer une réponse à ce message » : la réponse citée est préparée sur ce message
  // (quand Teams sait citer) et le cerveau rédige pour lui. Rien ne part sans ton envoi.
  const proposeOn = (m: ThreadMessage) => {
    if (busy !== "idle") return;
    if (caps.reply && m.text.trim()) setReplyTo(refOf(m));
    setProposingFor(refOf(m));
    requestAnimationFrame(() => composer.current?.focus());
    void suggest(proposalRef(m), m.mine);
  };
  // Pourquoi « Proposer » est inactif sur un message, null s'il est prêt.
  const proposeBlocked = !trame.connected && !trame.demoMode
    ? "Cerveau indisponible : le moteur de Trame est injoignable"
    : busy === "suggest"
      ? "Une proposition est déjà en cours"
      : busy !== "idle"
        ? "Attends la fin de l'action en cours"
        : null;

  const verify = async () => {
    const body = text.trim();
    if (!body || checking) return;
    setChecking(true);
    reflect();
    const res = await trame.checkInThread(c.threadId, body, replyTo);
    setChecking(false);
    if (!res.ok) return res.error === CANCELLED ? undefined : toast.error("Vérification impossible", { description: res.error });
    setCheck({ result: res.check, text: body });
  };

  const applyFix = (claim: FactClaim) => {
    if (!claim.fix || !text.includes(claim.excerpt)) return;
    setText(text.replace(claim.excerpt, claim.fix));
    setReview(null);
  };

  // Corrige sans jamais envoyer : le résultat attend ton accord.
  const correct = async () => {
    const before = text;
    if (!before.trim() || busy !== "idle") return;
    setBusy("correct");
    reflect();
    const res = await trame.correctText(before, c.threadId);
    setBusy("idle");
    if (!res.ok) return fail("Correction impossible", res.error);
    if (!res.changed) return toast.success("Rien à corriger", { description: "Ton message est déjà propre." });
    setReview({ before, after: res.text });
  };

  const acceptCorrection = () => {
    if (!review) return;
    setText(review.after);
    setUndo(review);
    setReview(null);
    requestAnimationFrame(() => composer.current?.focus());
  };

  const undoCorrection = () => {
    if (!undo) return;
    setText(undo.before);
    setUndo(null);
  };

  // Fichier reçu : lien de téléchargement direct, résolu dans la page Teams pour cette conversation.
  const fileLink = (file: ReceivedFile, quiet = false) => trame.fileLink(file, quiet ? undefined : c.threadId);
  // L'image envoyée d'ici ne vaut que pour ton dernier message qui porte ce nom : un envoi
  // plus ancien du même nom garde la sienne.
  const lastWithFile = new Map<string, ThreadMessage>();
  for (const m of messages ?? []) if (m.mine) for (const f of m.files ?? []) lastWithFile.set(f.name.trim().toLowerCase(), m);
  const sentPreviewFor = (m: ThreadMessage) => (name: string) =>
    lastWithFile.get(name.trim().toLowerCase()) === m ? sentPreview(c.threadId, name) : null;
  const openInTeams = async () => {
    const res = await trame.showInTeams(c.threadId);
    if (!res.ok) toast.error("Ouverture dans Teams impossible", { description: res.error });
  };

  const read: ThreadMessage[] =
    messages ?? (draft ? [{ sender: draft.from, text: draft.incoming, at: draft.receivedAt, mine: false }] : []);
  // Canal : les réponses sous leur publication, en retrait, comme dans Teams.
  const threaded = c.surface === "channel" ? threadOrder(read) : { messages: read, reply: read.map(() => false) };
  const shown = threaded.messages;
  useAgentScreen({
    section: "inbox",
    label: c.displayName,
    text: read.filter((message) => !message.local && !message.deleted).slice(-25).map((message) =>
      [message.at, message.mine ? "Toi" : message.sender, message.text.slice(0, 450)].filter(Boolean).join(" · ")
    ).join("\n").slice(-7200),
  });
  const keys = keysOf(shown);
  const foundIndex = foundAt(shown, found);
  // La recherche dans l'excerpt surligne la même plage dans le message entier.
  const foundQuery = found?.match ? found.excerpt.slice(found.match[0], found.match[1]) : "";
  // Séparateurs de jour et séries d'un même auteur (heure Teams telle qu'affichée).
  const rows = layoutThread(shown);
  // Projets Jira liés dans le fil : leurs clés seules (« ALL-94 ») deviennent des pastilles.
  const jira = useMemo(() => {
    const urls: string[] = [];
    for (const m of messages ?? []) {
      urls.push(...(m.text.match(/https?:\/\/\S+/g) ?? []), ...(m.links ?? []).map((l) => l.url), ...(m.cards ?? []).map((c) => c.url));
    }
    return jiraBases(urls);
  }, [messages]);
  const timeline: TimelineItem[] = shown.map((m, i) => ({
    key: keys[i],
    sender: m.sender,
    mine: m.mine,
    at: m.at,
    head: rows[i].head,
    preview: m.deleted ? DELETED_TEXT : m.text || [...(m.files ?? []).map((f) => f.name), ...(m.images ?? []).map(() => "Image")].join(", "),
  }));
  const scrollEl = useCallback(() => scroller.current?.scrollRef.current ?? null, []);
  // Saut depuis la chronologie : le message au centre, un bref halo pour le retrouver.
  // Saut immédiat : un défilement animé serait repris par l'accroche en bas du fil.
  // `smooth` : le fil défile jusqu'au message (citation), le halo l'attend à l'arrivée.
  const jump = useCallback((key: string, smooth = false) => {
    const box = scroller.current?.scrollRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-msg-key="${CSS.escape(key)}"]`);
    if (!el) return;
    scroller.current?.stopScroll();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const halo = () => void el.animate([{ backgroundColor: "color-mix(in oklab, var(--link) 14%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    const before = box!.scrollTop;
    el.scrollIntoView({ block: "center", behavior: smooth && !still ? "smooth" : "instant" });
    if (still) return;
    if (!smooth) return halo();
    // Déjà au centre : rien ne défile, `scrollend` ne viendra pas.
    let done = false;
    const arrived = () => {
      if (done) return;
      done = true;
      box!.removeEventListener("scrollend", arrived);
      halo();
    };
    box!.addEventListener("scrollend", arrived);
    window.setTimeout(() => box!.scrollTop === before && arrived(), 150);
  }, []);
  // Clic sur une citation : le message cité, dans le fil chargé ou, plus ancien, dans une
  // fenêtre ouverte autour de lui. Le fil reste tel quel si Teams ne le rend pas.
  const openMessage = async (at: number, id: string | null | undefined) => {
    if (at >= 0) return jump(keys[at], true);
    if (!id || jumping || (await openOn(id)) || !mounted.current) return;
    toast.error("Ouverture du message impossible", { description: "Teams ne rend pas ce message : il est peut-être supprimé, ou trop ancien. « Ouvrir dans Teams » est dans le menu ⋯." });
  };
  const quoteLookups = { github: trame.githubLink, jiraIssue: trame.jiraLink, jira };
  const quoteOpener = (quote: MessageRef | MessageQuote, from: number) => {
    const at = quotedIndex(shown, from, quote);
    return at >= 0 || quote.id ? () => void openMessage(at, quote.id) : undefined;
  };
  // Message transféré : dans ce fil, ou dans une autre conversation que Trame sait ouvrir.
  const forwardOpener = ({ id, thread_id: threadId, sender }: MessageForward, text: string) => {
    if (!id || !threadId) return undefined;
    if (threadId === c.threadId) return () => void openMessage(shown.findIndex((m) => m.id === id), id);
    const hit = jumpHit({ threadId, messageId: id, sender, text });
    return hit && onOpenMessage && canOpen?.(threadId) ? () => onOpenMessage(hit) : undefined;
  };

  // Le résultat porte l'id de son message et il n'est pas dans le fil chargé : le fil s'ouvre
  // sur lui (fenêtre autour du message), une seule fois par résultat.
  const jumpId = found?.messageId ?? null;
  useEffect(() => {
    const key = `${c.threadId}|${jumpId ?? ""}`;
    if (!needsWindow({ messageId: jumpId, messages, historyReady, windowed: windowed !== null, tried: triedJump.current === key })) return;
    triedJump.current = key;
    void openOn(jumpId!);
  }, [jumpId, historyReady, messages]);
  // Message épinglé ouvert par une fenêtre : amené au centre dès qu'il est affiché.
  useEffect(() => {
    const id = jumpWhenShown.current;
    const i = id ? shown.findIndex((m) => m.id === id) : -1;
    if (i < 0) return;
    jumpWhenShown.current = null;
    if (foundIndex !== i) jump(keys[i]);
  }, [messages]);
  // Bas d'une fenêtre : y ARRIVER en défilant charge les messages plus récents, jusqu'au présent.
  // Un bas déjà visible (fenêtre courte, message ouvert au centre) ne charge rien tout seul :
  // le message ouvert reste sous les yeux, le bouton « Messages plus récents » fait la suite.
  const newerSentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = newerSentinel.current;
    if (!el || !windowed?.newer) return;
    let wasAway = false;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) wasAway = true;
      else if (wasAway) void loadWindow("newer");
    }, { rootMargin: "0px 0px 120px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [windowed?.newer, c.threadId]);
  // Tu quittes la conversation en cours de saisie : Teams efface « en train d'écrire ».
  useEffect(() => {
    const threadId = c.threadId;
    return () => {
      if (typing.current.stop()) trame.sendTyping(threadId, false);
    };
  }, [c.threadId]);

  // Une seule fois par résultat : le refaire à chaque relecture du fil bloquait le suivi
  // des nouveaux messages pour toute la conversation.
  const shownHit = useRef("");
  useEffect(() => {
    if (foundIndex < 0 || !foundRef.current) return;
    const hit = `${c.threadId}|${keys[foundIndex]}`;
    if (shownHit.current === hit) return;
    shownHit.current = hit;
    scroller.current?.stopScroll();
    foundRef.current.scrollIntoView({ block: "center" });
  }, [found, foundIndex, messages]);

  // Suivi du bas du fil. En bas : chaque arrivée y reste visible (accroche de StickToBottom).
  // Remonté pour lire : le fil ne bouge pas, les nouveaux messages sont comptés sur le bouton
  // de retour en bas. Ouvrir une conversation la montre par la fin.
  const [unseen, setUnseen] = useState(0);
  const lastKeys = useRef<{ thread: string; keys: string[] }>({ thread: "", keys: [] });
  const keysSig = messages === null ? null : keys.join("\n");
  useEffect(() => {
    if (keysSig === null) return;
    const prev = lastKeys.current;
    lastKeys.current = { thread: c.threadId, keys };
    if (prev.thread !== c.threadId) {
      setUnseen(0);
      if (foundIndex < 0) requestAnimationFrame(() => void scroller.current?.scrollToBottom("instant"));
      return;
    }
    const added = arrivals(prev.keys, keys, shown);
    if (!added?.length) return;
    if (scroller.current?.state.isAtBottom) return;
    const n = unseenCount(added);
    if (n) setUnseen((u) => u + n);
  }, [keysSig, c.threadId]);
  // Ton propre envoi te ramène toujours en bas, même si tu lisais plus haut.
  const toBottom = () => requestAnimationFrame(() => void scroller.current?.scrollToBottom("smooth"));
  const showFresher = !!fresher && !!text && fresher.trim() !== text.trim();
  const showStale = staleDraftShown(draft, text);
  const autoOn = !browsed && c.mode === "auto";
  const setAuto = async (on: boolean) => {
    const res = await trame.setAuto(c.threadId, on);
    if (!res.ok) toast.error("Modification impossible", { description: res.error });
  };
  // Corriger, vérifier, programmer n'ont de sens qu'avec un texte : ils arrivent avec lui.
  const writing = Boolean(text.trim()) || Boolean(review) || busy === "correct" || checking;

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 border-b px-5 py-3">
        {c.surface === "dm" ? (
          <PersonAvatar name={c.displayName} presence={c.presence} className="size-9" people={peopleIndex} />
        ) : (
          c.surface === "group" && (c.faces?.length ?? 0) >= 2 ? (
            <GroupAvatar name={c.displayName} faces={c.faces} className="size-9" />
          ) : (
            <InitialsAvatar name={c.displayName} presence={c.presence} className="size-9" />
          )
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2">
            <h2 className="truncate font-semibold">{c.displayName}</h2>
            {reach && (
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                <ReachHint text={reach} />
              </span>
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            <Dotted parts={[meeting ? (meeting.live ? "Réunion en cours" : "Conversation de réunion") : KIND[c.surface], c.presence && PRESENCE[c.presence] ? <PresenceLabel presence={c.presence} /> : null, browsed ? <NotFollowed /> : null, draft?.senderLabel]} />
          </span>
        </div>
        {c.surface !== "dm" && <GroupMembers trame={trame} threadId={c.threadId} onMention={caps.mentions ? mentionFromList : undefined} />}
        {/* Appel audio ou vidéo : tête-à-tête et groupes ; une réunion se rejoint, un canal ne s'appelle pas. */}
        {c.surface !== "channel" && !meeting && !c.threadId.startsWith("19:meeting_") && (
          <CallButtons trame={trame} threadId={c.threadId} label={c.displayName} />
        )}
        <JoinMeeting meeting={meeting} title={c.displayName} />
        <div className="flex items-center gap-1">
          {/* Un état actif reste visible, avec de quoi l'arrêter ; inactif, il attend dans ⋯. */}
          {autoOn && <AutoToggle name={c.displayName} mode={c.mode} onChange={(v) => void setAuto(v === "auto")} />}
          {onReflection && reflectionOpen && (
            <IconAction label="Réflexion du modèle" pressed onClick={() => onReflection(false)}>
              <Brain className="size-4" />
            </IconAction>
          )}
          <MoreMenu>
            {onFavorite && (
              <DropdownMenuItem onSelect={onFavorite}>
                {favorite ? <StarOff /> : <Star />} {favorite ? "Retirer des favoris" : "Ajouter aux favoris"}
                <DropdownMenuShortcut>Alt+F</DropdownMenuShortcut>
              </DropdownMenuItem>
            )}
            {!browsed && !autoOn && (
              <DropdownMenuItem onSelect={() => void setAuto(true)}>
                <Bot /> Activer le mode Auto
              </DropdownMenuItem>
            )}
            {(onFavorite || (!browsed && !autoOn)) && <DropdownMenuSeparator />}
            {onReflection && !reflectionOpen && (
              <DropdownMenuItem onSelect={() => onReflection(true)}>
                <Brain /> Réflexion du modèle
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={!trame.briefPrefs.enabled} onSelect={() => onBrief({ threadId: c.threadId, displayName: c.displayName })}>
              <BookOpenText /> Résumé de la conversation
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void load(true)}>
              <RefreshCw /> Relire
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void openInTeams()}>
              <ExternalLink /> Ouvrir dans Teams
            </DropdownMenuItem>
          </MoreMenu>
        </div>
      </header>

      {jumping && (
        <div role="status" className="flex items-center justify-center gap-2 border-b bg-muted/40 px-5 py-2 text-center text-xs text-muted-foreground">
          <Loader2 className="size-3.5 shrink-0 animate-spin" /> Ouverture de la conversation sur ce message…
        </div>
      )}
      {found && historyReady && foundIndex < 0 && !jumping && !windowed && Boolean(found.excerpt) && (
        <div className="flex items-center justify-center gap-2 border-b bg-muted/40 px-5 py-2 text-center text-xs text-muted-foreground">
          <SearchX className="size-3.5 shrink-0" />
          <span className="min-w-0">
            Le message trouvé ({found.at || "sans heure"}) est plus ancien que ceux affichés ici :
            « <Highlight text={found.excerpt} range={found.match} /> »
          </span>
          <button type="button" className="shrink-0 font-medium text-link hover:underline" onClick={openInTeams}>
            Voir dans Teams
          </button>
        </div>
      )}

      {/* Message épinglé dans Teams : un clic l'amène au centre ; plus ancien que le fil chargé, le fil s'ouvre sur lui. */}
      <PinnedBar
        pinned={actions.pinned}
        threadId={c.threadId}
        onJump={(id) => {
          const i = shown.findIndex((m) => m.id === id);
          // Plus ancien que le fil chargé : le fil s'ouvre sur lui (fenêtre autour du message).
          if (i < 0) return openOn(id);
          jump(keys[i]);
          return true;
        }}
      />
      <StickToBottom contextRef={scroller} className="relative min-h-0 flex-1" resize="smooth" initial={found ? false : "instant"}>
        {messages !== null && <ScrollTimeline items={timeline} scrollEl={scrollEl} onJump={jump} className="max-sm:hidden" />}
        <StickToBottom.Content className="mx-auto flex w-full max-w-3xl flex-col px-5 py-5 sm:px-12">
          {error && messages === null && !draft ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <p className="max-w-sm text-sm text-muted-foreground">{error}</p>
              <Button variant="outline" size="sm" className="rounded-full" onClick={() => load(true)}>
                <RotateCcw className="size-4" /> Réessayer
              </Button>
            </div>
          ) : messages === null && !draft ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Lecture de la conversation dans Teams…
            </div>
          ) : shown.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">Aucun message lisible dans cette conversation.</p>
          ) : (
            <>
              {messages === null && draft && (
                <span className="flex items-center justify-center gap-2 pb-2 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" /> Historique en cours de lecture…
                </span>
              )}
              {messages !== null && (
                <div ref={sentinel} className="flex justify-center pb-2 text-xs text-muted-foreground">
                  {edge === "start" ? (
                    <span>Début de la conversation</span>
                  ) : edge === "limit" ? (
                    <button type="button" className="rounded-full px-3 py-1 hover:bg-muted hover:text-foreground" onClick={openInTeams}>
                      Plus ancien : ouvrir dans Teams
                    </button>
                  ) : older ? (
                    <span className="flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" /> Messages plus anciens…</span>
                  ) : (
                    <button type="button" className="rounded-full px-3 py-1 hover:bg-muted hover:text-foreground" onClick={loadOlder}>
                      Messages plus anciens
                    </button>
                  )}
                </div>
              )}
              {shown.map((m, i) => {
                const row = rows[i];
                const live = isLiveMessage(m);
                // Tes propres messages aussi, comme dans Teams.
                const canReact = live && caps.react;
                // Pas de citation d'une image ou d'un fichier seul : Teams n'aurait aucun extrait à citer.
                const canReply = live && caps.reply && Boolean(m.text.trim());
                // Seulement tes messages, connus de Teams par leur identifiant.
                const canDelete = live && caps.delete && m.mine && Boolean(m.id);
                const isEditing = Boolean(editing && m.mine && (editing.sendId ? m.sendId === editing.sendId : !m.sendId && sameRef(editing.ref, m)));
                const canEdit = canEditMessage(m);
                const canPropose = live && Boolean(m.text.trim() || m.files?.length || m.images?.length);
                const targeted = sameRef(replyTo, m);
                // Enregistrer, épingler, transférer, traduire : sur un message relu, connu de Teams par son id.
                const offered = actions.offer.save || actions.offer.pin || actions.offer.forward || (actions.offer.translate && Boolean(m.text.trim()));
                const hasMore = live && Boolean(m.id) && offered;
                const isFound = i === foundIndex;
                const flying = flyingOn(m);
                const edited = Boolean(m.edited && !m.deleted);
                // Images collées ou jointes en fichier (capture) : dans les deux cas, pas de bulle.
                const pictures = (m.images?.length ?? 0) + (m.files ?? []).filter((f) => isImageFile(f.name) && (f.url || (m.mine && sentPreviewFor(m)(f.name)))).length;
                const imageOnly = !m.deleted && !m.text.trim() && pictures > 0 && pictures === (m.images?.length ?? 0) + (m.files?.length ?? 0) && !m.cards?.length && !m.quote && !m.replyTo;
                const body = isEditing && editing ? (
                  <MessageEditor
                    value={editing.text}
                    emojiTone={trame.emojiTone}
                    saving={saving}
                    onChange={(text) => setEditing((e) => (e ? { ...e, text } : e))}
                    onCancel={() => !saving && setEditing(null)}
                    onSave={saveEdit}
                    quote={m.replyTo || m.quote}
                    cards={m.cards}
                  />
                ) : m.deleted ? (
                  <span className="flex items-center gap-1.5 text-muted-foreground italic">
                    <Ban className="size-3.5 shrink-0" />
                    {DELETED_TEXT}
                  </span>
                ) : (
                  <>
                    {(m.mine || !row.head) && m.importance && <ImportanceTag importance={m.importance} />}
                    {(m.replyTo || m.quote) && <Quote target={(m.replyTo || m.quote)!} lookups={quoteLookups} onOpen={quoteOpener((m.replyTo || m.quote)!, i)} />}
                    {m.forward ? (
                      <Forwarded origin={m.forward} onOpen={forwardOpener(m.forward, m.text)}>
                        <MessageText
                          text={m.text}
                          links={m.links}
                          mentions={m.mentions}
                          jira={jira}
                          rich
                          range={isFound ? findFolded(m.text, foundQuery) : null}
                          github={trame.githubLink}
                          jiraIssue={trame.jiraLink}
                        />
                        <LinkCards cards={m.cards} message={m} jira={jira} />
                      </Forwarded>
                    ) : (
                      <>
                        <MessageText
                          text={m.text}
                          links={m.links}
                          mentions={m.mentions}
                          jira={jira}
                          rich
                          range={isFound ? findFolded(m.text, foundQuery) : null}
                          github={trame.githubLink}
                          jiraIssue={trame.jiraLink}
                        />
                        <LinkCards cards={m.cards} message={m} jira={jira} />
                      </>
                    )}
                  </>
                );
                const tally = tallyOf(m);
                const reactions = tally.length > 0 && (
                  <div className={cn("relative flex flex-wrap items-center gap-1", m.mine ? "-mt-2.5 mr-2 justify-end" : "-mt-1")}>
                    <AnimatePresence initial={false}>
                      {tally.map((t) => (
                        <ReactionChip
                          key={t.key}
                          tally={t}
                          canReact={canReact}
                          busy={false}
                          pending={flying.includes(t.key)}
                          onReact={() => react(m, i, t.key)}
                        />
                      ))}
                    </AnimatePresence>
                    {canReact && <AddReaction mine={m.reactions ?? []} disabled={false} tone={trame.emojiTone} onTone={trame.setEmojiTone} onReact={(r, e) => react(m, i, r, e)} />}
                  </div>
                );
                return (
                  <Fragment key={keys[i]}>
                    {row.day && (
                      <div role="separator" aria-label={row.day} className="flex items-center gap-3 pt-6 pb-1 text-xs font-medium text-muted-foreground first:pt-2">
                        <span aria-hidden className="h-px flex-1 bg-border" />
                        <span aria-hidden>{row.day}</span>
                        <span aria-hidden className="h-px flex-1 bg-border" />
                      </div>
                    )}
                    <motion.div
                      data-msg-key={keys[i]}
                      ref={isFound ? foundRef : undefined}
                      aria-current={isFound ? "true" : undefined}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(i, 10) * 0.02 }}
                      className={cn(
                        "group relative rounded-xl",
                        threaded.reply[i] && "ml-10 border-l-2 border-border/70 pl-3",
                        row.head ? (row.day ? "mt-2" : "mt-4") : "mt-0.5",
                        m.mine ? "flex flex-col items-end gap-1 pl-[20%]" : "-mx-2 grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 px-2 py-0.5",
                        !m.mine && isFound && "bg-warning/10 ring-1 ring-warning/50",
                        !m.mine && targeted && "bg-link/5 ring-1 ring-link/40"
                      )}
                    >
                      {!isEditing && <MessageActions
                        message={m}
                        canReact={canReact}
                        quickReactions={trame.quickReactions}
                        canReply={canReply}
                        canEdit={canEdit}
                        canDelete={canDelete}
                        propose={canPropose ? { busy: busy === "suggest" && sameRef(proposingFor, m), blocked: proposeBlocked } : null}
                        pending={null}
                        tone={trame.emojiTone}
                        onTone={trame.setEmojiTone}
                        onReact={(r, e) => react(m, i, r, e)}
                        onReply={() => replyToMessage(m)}
                        onPropose={() => proposeOn(m)}
                        onEdit={() => startEdit(m)}
                        onDelete={() => setToDelete(m)}
                        more={hasMore ? <MessageMoreMenu message={m} actions={actions} onForward={() => setToForward(m)} /> : null}
                      />}
                      {m.mine ? (
                        <>
                          <div
                            title={row.tail ? undefined : m.at}
                            data-send-state={m.sendState}
                            className={cn(
                              // wrap-anywhere : un jeton, une URL ou un hash sans espace revient à la ligne au lieu de déborder.
                              "flex max-w-full flex-col gap-1.5 rounded-2xl text-sm leading-5 whitespace-pre-wrap wrap-anywhere transition-opacity",
                              m.sendState === "sending" && "opacity-60",
                              m.sendState === "failed" && "ring-1 ring-destructive/60",
                              // Une image seule (GIF, capture) se montre sans bulle autour, comme dans Teams.
                              imageOnly ? "" : "bg-muted px-3.5 py-2",
                              !m.deleted && m.importance && "border-l-2 border-destructive",
                              isEditing && "w-full",
                              isFound && "ring-2 ring-warning/70",
                              targeted && "ring-2 ring-link/50"
                            )}
                          >
                            {body}
                            <MessageAttachments files={m.files} images={m.images} sender={m.sender} onOpenTeams={openInTeams} onFileLink={fileLink} sentPreview={m.mine ? sentPreviewFor(m) : undefined} />
                            <MessageTranslation message={m} actions={actions} />
                          </div>
                          {reactions}
                          <MessageMarks message={m} actions={actions} className="mr-1" />
                          {m.sendState ? (
                            <SendStatus
                              message={m}
                              onRetry={() => m.sendId && retrySend(c.threadId, c.displayName, m.sendId, m.sendState === "uncertain")}
                              onRestore={() => m.sendId && restoreSend(m.sendId)}
                              onDiscard={() => m.sendId && updateSent(c.threadId, m.sendId, null)}
                            />
                          ) : (
                            <MineMeta flashKeys={doneKeys(c.threadId, m)} time={row.tail ? m.at : ""} edited={edited} />
                          )}
                        </>
                      ) : (
                        <>
                          {row.head ? (
                            // Calé en haut : étiré sur la hauteur du message, la pastille de présence tombait en bas.
                            <div className="mt-0.5 self-start">
                              <PersonAvatar name={m.sender} presence={threadPeople.presenceOf(m.sender)} className="size-8" people={peopleIndex} side="right" />
                            </div>
                          ) : (
                            // Heure d'un message de la série : dans la marge, au survol.
                            <span className="pt-0.5 text-right text-2xs leading-6 text-muted-foreground tabular-nums opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                              {row.time}
                            </span>
                          )}
                          <div className="flex min-w-0 flex-col gap-1.5">
                            {row.head && (
                              <div className="flex items-baseline gap-2 leading-tight">
                                <span className="truncate text-sm font-semibold">{m.sender}</span>
                                {m.at && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{m.at}</span>}
                                {!m.deleted && <ImportanceTag importance={m.importance} />}
                                {edited && <span className="shrink-0 text-xs text-muted-foreground"><Edited /></span>}
                              </div>
                            )}
                            <div className={cn("flex flex-col gap-1.5 text-sm leading-5 whitespace-pre-wrap wrap-anywhere", !m.deleted && m.importance && "border-l-2 border-destructive pl-2")}>
                              {body}
                              <MessageAttachments files={m.files} images={m.images} sender={m.sender} onOpenTeams={openInTeams} onFileLink={fileLink} sentPreview={m.mine ? sentPreviewFor(m) : undefined} />
                              <MessageTranslation message={m} actions={actions} />
                            </div>
                            {edited && !row.head && <span className="text-xs text-muted-foreground"><Edited /></span>}
                            {reactions}
                            <MessageMarks message={m} actions={actions} />
                          </div>
                        </>
                      )}
                    </motion.div>
                  </Fragment>
                );
              })}
              {windowed && (
                <div ref={newerSentinel} className="flex items-center justify-center gap-1 pt-3 text-xs text-muted-foreground">
                  {newer ? (
                    <span className="flex items-center gap-2 px-3 py-1"><Loader2 className="size-3.5 animate-spin" /> Messages plus récents…</span>
                  ) : (
                    windowed.newer && (
                      <button type="button" className="rounded-full px-3 py-1 hover:bg-muted hover:text-foreground" onClick={() => void loadWindow("newer")}>
                        Messages plus récents
                      </button>
                    )
                  )}
                  <button type="button" className="rounded-full px-3 py-1 hover:bg-muted hover:text-foreground" onClick={() => void backToPresent()}>
                    Revenir aux derniers messages
                  </button>
                </div>
              )}
              <div className="mt-4 flex flex-col gap-2 empty:hidden">
              <ScheduledItems actions={actions} />
              <OutboxItems trame={trame} threadId={c.threadId} />
              <UndoAutoBar trame={trame} threadId={c.threadId} />
              <FollowUpCards trame={trame} threadId={c.threadId} />
              {/* Dans une fenêtre autour d'un ancien message, le dernier affiché n'est pas le dernier du fil. */}
              {messages !== null && !windowed && <ThreadActivity trame={trame} conversation={c} last={shown[shown.length - 1]} />}
              </div>
            </>
          )}
        </StickToBottom.Content>
        {/* Dans une fenêtre autour d'un ancien message, le bas affiché n'est pas le dernier message :
            « Revenir aux derniers messages » (en bas de la fenêtre) y mène, un seul bouton pour cela. */}
        {messages !== null && !windowed && <JumpToBottom unseen={unseen} onSeen={() => setUnseen(0)} />}
        <ReadOnView
          latest={latestShown}
          unread={unread}
          lastId={`${previewId ?? ""}|${lastNotice}`}
          draftKey={draft && !draft.seen ? `${draft.id}|${draft.proposal}` : null}
          onRead={markRead}
          onDraftSeen={() => draft && trame.markDraftSeen(draft.id)}
        />
      </StickToBottom>

      <motion.div
        animate={controls}
        className={cn("border-t py-3 transition-colors", dragging && "bg-primary/5")}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          // Limites pas encore connues : le dépôt les redemande, il n'est pas refusé d'avance.
          e.dataTransfer.dropEffect = canAttach || !limits ? "copy" : "none";
          if (canAttach || !limits) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          pick(Array.from(e.dataTransfer.files));
        }}
      >
        {/* Même colonne que le fil : ce que tu écris s'aligne sur ce que tu lis. */}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 xl:px-12">
          {failedSend && failedSendId && (
            <div className="flex items-center justify-between gap-2 text-xs text-destructive">
              <p className="min-w-0 truncate" title={failedSend.error}>
                Non envoyé · {failedSend.job?.text || failedSend.names.join(", ")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 rounded-full"
                onClick={() => retrySend(c.threadId, c.displayName, failedSendId)}
              >
                <RotateCcw className="size-3.5" aria-hidden /> Réessayer
              </Button>
            </div>
          )}
          {/* Absents du bureau, comme le bandeau de Teams au-dessus de sa zone de saisie. */}
          <AwayBanner away={threadPeople.away} />
          {/* Le texte fantôme et sa touche Tab disent déjà qu'une réponse est proposée :
              cette ligne ne sert qu'à la source GitHub, à une proposition périmée et à une plus récente. */}
          {(draft?.usedGithub || showFresher || showStale) && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {showStale && (
                <span data-testid="draft-stale" className="text-warning">
                  {STALE_DRAFT_LABEL}
                </span>
              )}
              {draft?.usedGithub && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} data-testid="draft-github" className="flex items-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      <GithubLogo className="size-3.5 shrink-0" />
                      <span className="sr-only">Source : </span>GitHub
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-80 break-words">{draft.usedGithub}</TooltipContent>
                </Tooltip>
              )}
              <AnimatePresence initial={false}>
                {showFresher && (
                  <motion.span key="fresher" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="ml-auto flex items-center gap-1">
                    Nouvelle proposition
                    <Button size="sm" variant="ghost" className="h-6 rounded-full px-2 text-link" onClick={() => { setText(fresher!); base.current = fresher!; setFresher(null); }}>
                      Utiliser
                    </Button>
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
          )}
          <AnimatePresence initial={false}>
            {replyTo && (
              <motion.div key="reply" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
                <Quote target={replyTo} className="bg-muted/60">
                  <span className="sr-only">Réponse à ce message</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-6 shrink-0 rounded-full" aria-label="Ne plus répondre à ce message" onClick={() => setReplyTo(null)}>
                        <X className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Répondre à la conversation, sans citer</TooltipContent>
                  </Tooltip>
                </Quote>
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {check && (
              <FactCheckPanel
                check={check.result}
                text={text}
                stale={text.trim() !== check.text}
                onFix={applyFix}
                onClose={() => setCheck(null)}
              />
            )}
            {review && (
              <motion.div
                key="review"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <section aria-label="Correction proposée" className="rounded-xl border border-link/30 bg-link/5 p-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <SpellCheck className="size-3.5" /> Correction proposée
                    <span className="font-normal">· barré : retiré, souligné : ajouté</span>
                  </div>
                  <p data-testid="correction-diff" className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {wordDiff(review.before, review.after).map((p, i) =>
                      p.kind === "same" ? (
                        <span key={i}>{p.text}</span>
                      ) : p.kind === "del" ? (
                        <del key={i} className="rounded-sm bg-destructive/10 text-destructive decoration-destructive/70">
                          {p.text}
                        </del>
                      ) : (
                        <ins key={i} title={p.text.includes("\u00a0") ? "Espace insécable ajoutée" : undefined} className="rounded-sm bg-success/15 text-success decoration-success/70 underline-offset-2">
                          {/* Une espace insécable ajoutée resterait invisible. */}
                          {p.text.replace(/\u00a0/g, "\u2423")}
                        </ins>
                      )
                    )}
                  </p>
                  <div className="mt-2 flex justify-end gap-2">
                    <Button variant="ghost" size="sm" className="h-7 rounded-full" onClick={() => setReview(null)}>
                      <X className="size-3.5" /> Rejeter
                    </Button>
                    <Button size="sm" className="h-7 rounded-full" onClick={acceptCorrection}>
                      <Check className="size-3.5" /> Accepter
                    </Button>
                  </div>
                </section>
              </motion.div>
            )}
          </AnimatePresence>
          {undo && !review && text === undo.after && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <SpellCheck className="size-3.5" /> Correction appliquée
              <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-link" onClick={undoCorrection}>
                <Undo2 className="size-3.5" /> Annuler
              </Button>
            </div>
          )}
          <div className="relative">
            <AnimatePresence>
              {mentioning && suggestions.length > 0 && (
                <motion.ul
                  key="mentions"
                  role="listbox"
                  aria-label="Mentionner"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  className="absolute bottom-full left-0 z-20 mb-1 w-72 overflow-hidden rounded-xl border bg-popover p-1 shadow-md"
                >
                  {suggestions.map((name, i) => (
                    <li
                      key={name}
                      role="option"
                      aria-selected={i === mentioning.index}
                      // mousedown : choisir avant que la zone de saisie ne perde le focus.
                      onMouseDown={(e) => {
                        e.preventDefault();
                        chooseMention(name);
                      }}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                        i === mentioning.index ? "bg-accent text-accent-foreground" : "hover:bg-muted"
                      )}
                    >
                      <InitialsAvatar name={name} className="size-6 text-3xs" />
                      <span className="truncate">{name}</span>
                    </li>
                  ))}
                </motion.ul>
              )}
            </AnimatePresence>
            {/* Une seule carte : la saisie, les pièces jointes et les actions. Le focus
                se lit sur la carte entière, pas sur la zone de texte seule. */}
            <div
              data-testid="composer"
              className={cn(
                replyComposerSurface,
                dragging && "border-dashed border-primary"
              )}
            >
            {/* Zone de saisie et texte fantôme dans la même case de grille : la zone
                grandit à la hauteur de la proposition, sur plusieurs lignes si besoin. */}
            <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
            <ComposerTextarea
              ref={composer}
              aria-label={replyTo ? `Réponse au message de ${replyTo.sender}` : `Message à ${c.displayName}`}
              placeholder={showGhost ? undefined : autoProposing && !text ? "Trame prépare une réponse…" : replyTo ? `Répondre à ${replyTo.sender || "ce message"}…` : `Écrire à ${c.displayName}…`}
              aria-describedby={showGhost ? ghostId : undefined}
              value={text}
              emojiTone={trame.emojiTone}
              onValueChange={(value, caret) => {
                setText(value);
                // Une vraie frappe (jamais un texte posé par Trame, une proposition ou un agent) :
                // Teams montre « en train d'écrire », si le réglage le permet.
                if (typingAllowed({ enabled: trame.typingIndicator, connected: trame.connected, userInput: true })) {
                  const signal = typing.current.onText(value.trim().length > 0, Date.now());
                  if (signal !== null) trame.sendTyping(c.threadId, signal);
                }
                setGhostHidden(false);
                // Le texte a changé : la correction affichée ne lui correspond plus.
                setReview(null);
                followMention(value, caret);
              }}
              onClick={(e) => followMention(text, e.currentTarget.selectionStart)}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                setMentioning(null);
              }}
              onPaste={(e) => {
                if (pasteFiles(e.clipboardData)) e.preventDefault();
              }}
              onKeyDown={(e) => {
                if (mentioning && suggestions.length && mentionKey(e)) return;
                if (
                  e.key === "ArrowUp" && !e.currentTarget.value &&
                  !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
                  !e.nativeEvent.isComposing && !saving
                ) {
                  // Coyote time : le message tout juste envoyé (pas encore rendu par Teams) se
                  // retouche aussi ; la retouche part avec lui, ou comme modification dès qu'il est rendu.
                  const fresh = caps.edit && !editing ? retouchable(c.threadId) : null;
                  if (fresh?.id && fresh.job) {
                    e.preventDefault();
                    setEditing({ ref: { id: null, sender: fresh.message.sender, text: fresh.pendingEdit ?? fresh.job.text, at: fresh.message.at }, text: fresh.pendingEdit ?? fresh.job.text, sendId: fresh.id });
                    return;
                  }
                  const last = messages?.slice().reverse().find(canEditMessage);
                  if (last) {
                    e.preventDefault();
                    startEdit(last);
                  }
                  return;
                }
                // Entrée envoie, Maj+Entrée va à la ligne (pas pendant une saisie IME).
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                } else if (showGhost && isReplyProposalShortcut(e)) {
                  // Sans proposition, ou zone non vide, Tab garde son rôle : passer au contrôle suivant.
                  e.preventDefault();
                  acceptGhost();
                } else if (e.key === "Escape" && replyTo) {
                  e.preventDefault();
                  setReplyTo(null);
                } else if (e.key === "Escape" && showGhost) {
                  e.preventDefault();
                  setGhostHidden(true);
                }
              }}
              disabled={busy === "correct"}
              rows={2}
              className={replyProposalTextarea}
            />
            {showGhost && <ReplyProposal id={ghostId} text={ghost} onAccept={acceptGhost} />}
            </div>
            <PendingFiles files={files} onRemove={(id) => setPending(filesRef.current.filter((f) => f.id !== id))} />
            {/* Outils de rédaction à gauche, en icônes ; décision à droite, Envoyer seul en plein. */}
            <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-1.5 pb-1.5">
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  pick(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <IconAction label="Joindre un fichier" hint={attachHint} disabled={limits !== null && !canAttach} onClick={() => picker.current?.click()}>
                <Paperclip className="size-4" />
              </IconAction>
              <EmojiPopover
                mode="message"
                tone={trame.emojiTone}
                onTone={trame.setEmojiTone}
                hint="Emoji"
                onPick={(p) => insertEmoji(p.emoji)}
                onClosed={() => composer.current?.focus()}
                trigger={
                  <Button variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground hover:text-foreground" aria-label="Emoji">
                    <Smile className="size-4" />
                  </Button>
                }
              />
              <GifPicker
                disabled={limits !== null && !canAttach}
                onPick={pickGif}
                onAdded={() => composer.current?.focus()}
              />
              {writing && <><IconAction
                label="Corriger"
                hint="Corriger l'orthographe, la grammaire et la typographie, sans changer ton ton ni tes mots"
                disabled={busy !== "idle" || !text.trim() || !!review}
                onClick={correct}
              >
                {busy === "correct" ? <Loader2 className="size-4 animate-spin" /> : <SpellCheck className="size-4" />}
              </IconAction>
              <IconAction
                label="Vérifier"
                hint="Vérifier les dates, chiffres, noms et engagements contre le fil, l'entourage et GitHub. N'envoie rien."
                disabled={busy !== "idle" || checking || !text.trim()}
                onClick={verify}
              >
                {checking ? <Loader2 className="size-4 animate-spin" /> : <ListChecks className="size-4" />}
              </IconAction></>}
              {/* Rappel clavier : seulement pendant la saisie, là où il sert. */}
              <span
                aria-hidden
                className={cn(
                  // Hauteur d'une ligne : ce qui ne tient pas passe à la ligne, donc hors de vue.
                  "ml-2 hidden h-5 min-w-0 flex-1 flex-wrap items-center gap-x-1 overflow-hidden text-xs text-muted-foreground transition-opacity duration-200 sm:flex [&>span]:flex [&>span]:items-center [&>span]:gap-1 [&>span]:whitespace-nowrap",
                  focused && !dragging ? "opacity-100" : "opacity-0"
                )}
              >
                <span><Kbd>Entrée</Kbd> envoyer</span>
                <span>· <Kbd>Maj</Kbd>+<Kbd>Entrée</Kbd> à la ligne</span>
              </span>
              <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
                {draft && (
                  <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" disabled={busy !== "idle"} onClick={dismiss}>
                    Ignorer
                  </Button>
                )}
                <ProposeReplyButton busy={busy === "suggest"} disabled={busy !== "idle"} another={Boolean(draft)}
                  targeted={Boolean(replyTo)} onClick={() => void suggest()} />
                {actions.offer.schedule && writing && (
                  <ScheduleButton
                    disabled={busy !== "idle" || !text.trim() || !!review}
                    blocked={files.length || replyTo ? "Programmer l'envoi : texte seul, sans pièce jointe ni citation" : null}
                    onSchedule={scheduleSend}
                  />
                )}
                <Button size="sm" data-send-button className="min-w-24 rounded-full" disabled={busy !== "idle" || (!text.trim() && !files.length) || !!review} onClick={() => send()}>
                  <Send className="size-4" />
                  Envoyer
                </Button>
              </div>
            </div>
            </div>
          </div>
          {dragging && limits && <p className="text-center text-xs text-link">Dépose ici pour joindre · {limitsShort(limits)}</p>}
        </div>
      </motion.div>

      <ForwardDialog trame={trame} source={c} message={toForward} conversations={trame.state.watchlist} onClose={() => setToForward(null)} />
      <Dialog open={toDelete !== null} onOpenChange={(open) => !open && !deleting && setToDelete(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Supprimer ce message ?</DialogTitle>
            <DialogDescription>
              Il sera supprimé dans Teams, pour toi et pour {c.surface === "dm" ? c.displayName : "tous les participants"}. Ils verront
              « {DELETED_TEXT} » à sa place.
            </DialogDescription>
          </DialogHeader>
          {toDelete && (
            <blockquote className="rounded-xl border-l-2 border-primary/40 bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
              {excerpt(toDelete.text, 240)}
              {toDelete.at && <span className="mt-1 block text-xs text-muted-foreground tabular-nums">{toDelete.at}</span>}
            </blockquote>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setToDelete(null)}>
              Annuler
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={deleteMessage}>
              {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              Supprimer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
