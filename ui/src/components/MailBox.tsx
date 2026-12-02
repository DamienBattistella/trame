import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  ImageIcon,
  Inbox,
  Loader2,
  Lock,
  Mail,
  MailCheck,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { MailAttachment, MailFocus, MailMessage, MailPerson, PendingFile } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InitialsAvatar, Segment } from "@/components/kit";
import { ImageViewer } from "@/components/ImageViewer";
import { PendingFiles } from "@/components/PendingFiles";
import { isDesktop, openExternal, outlookWebClose, outlookWebOpen } from "@/desktop";
import { cn } from "@/lib/utils";
import { acceptOf, addFiles, DEFAULT_LIMITS, downloadBase64, OUTLOOK_WEB_LIMITS, humanSize, imageMime, isImageFile, limitsText, pastedFiles } from "@/lib/attachments";
import { useMedia } from "@/lib/useMedia";
import { changeMailInbox, mailWatchState, READ_MS, setMailInbox, staleThreads, subscribeMailWatch } from "@/lib/mailWatch";
import { announcesAttachment, confirmationHolds, expectedAddresses, gestureFailure, gestureTarget, isSecret, mailBody, mailHint, mailMatches, mailPreview, mailWaiting, outsiders, replyRecipients, samePerson, threadFor, waitingLine } from "@/lib/mail";
import { MessageText } from "@/components/MessageText";

const SOURCES: readonly { value: "teams" | "outlook"; label: string }[] = [
  { value: "teams", label: "Teams" },
  { value: "outlook", label: "Outlook web" },
];
const FOCUS: readonly { value: MailFocus; label: string }[] = [
  { value: "focused", label: "Prioritaire" },
  { value: "other", label: "Autres" },
  { value: "all", label: "Tous" },
];

/** Un fil lu, rangé avec sa conversation : il ne s'affiche que sous elle. */
type Thread = { id: string; messages: MailMessage[]; truncated: boolean };

/**
 * Les fils ouverts et les réponses en cours pendant la session. La boîte elle-même vit dans
 * lib/mailWatch (une seule, partagée avec la veille et le rail).
 */
const memory: {
  threads: Map<string, Thread>;
  drafts: Map<string, string>;
  /** Les fichiers choisis pour la réponse, par conversation : gardés avec le texte. */
  files: Map<string, PendingFile[]>;
  /** Envoi ou brouillon non prouvé, par conversation : survit au changement de fil ou de section. */
  unproven: Map<string, "draft" | "send">;
  owa: boolean;
} = {
  unproven: new Map(),
  threads: new Map(),
  drafts: new Map(),
  files: new Map(),
  owa: false,
};

/**
 * La fenêtre Outlook web existe-t-elle ? Lu sur la liste des fenêtres de Tauri (aucune commande
 * native) ; null quand on ne peut pas le savoir (navigateur, API absente).
 */
async function owaWindowOpen(): Promise<boolean | null> {
  type Win = { label?: string };
  type Api = { webviewWindow?: { getAllWebviewWindows?: () => Win[] | Promise<Win[]> }; window?: { getAllWindows?: () => Win[] | Promise<Win[]> } };
  const t = (window as unknown as { __TAURI__?: Api }).__TAURI__;
  try {
    const all = t?.webviewWindow?.getAllWebviewWindows ? await t.webviewWindow.getAllWebviewWindows() : t?.window?.getAllWindows ? await t.window.getAllWindows() : null;
    return Array.isArray(all) ? all.some((w) => w?.label === "outlook-web") : null;
  } catch {
    return null;
  }
}

type Failure = { message: string; status?: number; code?: string };

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
function when(d: Date | null, now: Date): string {
  if (!d) return "";
  if (sameDay(d, now)) return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Hier";
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
}
const fullDate = (d: Date | null) =>
  d ? d.toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
const who = (p: MailPerson) => p.name || p.address || "Inconnu";

/**
 * Mails : la boîte de réception Outlook lue sur Graph dans la page Teams, avec le jeton que Teams
 * y a posé. Lecture à la demande ; répondre passe par un brouillon dans Outlook (ou un envoi après
 * confirmation), jamais seul. Liste à gauche (Prioritaire, Autres, Tous), fil à droite.
 */
export function MailBox({ trame }: { trame: Trame }) {
  // La boîte, mon adresse et le droit d'envoyer : ceux de la dernière lecture, la mienne ou celle de la veille.
  const inbox = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().inbox);
  const me = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().me);
  const canSend = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().canSend);
  const readAt = useSyncExternalStore(subscribeMailWatch, () => mailWatchState().readAt);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [open, setOpenState] = useState<string | null>(null);
  // Le fil voulu maintenant : une lecture lente qui aboutit après un changement de fil ne s'affiche pas.
  const wanted = useRef<string | null>(null);
  const setOpen = (conversationId: string | null) => {
    wanted.current = conversationId;
    setOpenState(conversationId);
  };
  const [loaded, setLoaded] = useState<Thread | null>(null);
  const [threadState, setThreadState] = useState<"idle" | "loading" | "error">("idle");
  const [threadError, setThreadError] = useState<string | null>(null);
  // Un seul geste (lu, archive, suppression) à la fois : un second clic ne relance pas la boucle.
  const [acting, setActing] = useState<null | "read" | "archive" | "delete">(null);
  const actingRef = useRef(false);
  // Recherche dans la boîte déjà lue (objet, expéditeur, aperçu) : rien n'est demandé à Outlook.
  const [query, setQuery] = useState("");
  const wide = useMedia("(min-width: 64rem)");
  const now = new Date();
  const focus = trame.mailFocus;
  const thread = threadFor(open, loaded);
  const [owa, setOwaState] = useState(memory.owa);
  const setOwa = (next: boolean) => {
    memory.owa = next;
    setOwaState(next);
  };
  // L'état du bouton suit la fenêtre réelle : relu à l'arrivée dans Mails et quand Trame reprend
  // la main (fermer Outlook web par sa croix rend le focus à Trame).
  useEffect(() => {
    if (!isDesktop()) return;
    let gone = false;
    const sync = () => void owaWindowOpen().then((real) => !gone && real !== null && setOwa(real));
    sync();
    window.addEventListener("focus", sync);
    return () => {
      gone = true;
      window.removeEventListener("focus", sync);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Outlook intégré (voie B) : pour l'instant un relevé, en lecture seule, de ce qu'Outlook web
  // appelle ; il passe par le diagnostic (MCP diagnose_outlook).
  const toggleOwa = async () => {
    if (owa) {
      await outlookWebClose();
      setOwa(false);
      return;
    }
    const err = await outlookWebOpen(true);
    if (err) {
      toast.error("Outlook web non ouvert", { description: err });
      return;
    }
    setOwa(true);
    toast.info("Outlook web ouvert dans Trame", {
      description: "Connecte-toi si besoin et parcours ta boîte : Trame relève la forme des appels, jamais leur contenu.",
    });
  };

  const load = async (again = true): Promise<void> => {
    setLoading(true);
    setFailure(null);
    const gen = mailWatchState().gen;
    const res = await trame.mailInbox();
    // Un geste fait pendant la lecture : elle est périmée (elle ferait revenir un mail archivé), on relit une fois.
    if (res.ok && !setMailInbox(res.messages, res.me, res.canSend, gen) && again) return load(false);
    setLoading(false);
    if (!res.ok) setFailure({ message: res.error, status: res.status, code: res.code });
  };
  // Revenir sur Mails ne relit pas Graph tant que la dernière lecture (la mienne ou celle de la veille) est récente.
  useEffect(() => {
    const s = mailWatchState();
    if (!s.inbox || Date.now() - s.readAt >= READ_MS) void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Changer de source (Teams / Outlook web) relit la boîte par la nouvelle voie et efface
  // lerreur de lancienne : sans ça, le message « pas de jeton » resterait affiché à tort.
  const sourceSeen = useRef(trame.mailSource);
  useEffect(() => {
    if (sourceSeen.current === trame.mailSource) return;
    sourceSeen.current = trame.mailSource;
    setFailure(null);
    void load();
  }, [trame.mailSource]); // eslint-disable-line react-hooks/exhaustive-deps
  // Une boîte vient d'être lue (par la veille aussi) : l'échec affiché n'a plus cours.
  useEffect(() => {
    if (readAt) setFailure(null);
  }, [readAt]);

  // Boîte pas encore lisible (pas de jeton Graph, fenêtre Teams pas prête) : on demande à la page
  // toutes les 15 s (sans appel à Graph ni journal), et la boîte est lue dès que c'est possible.
  const waiting = mailWaiting(failure?.code);
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const r = await trame.mailReady();
      if (!stopped && r.ok && r.ready) void load();
    }, 15_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps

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
      setThreadState("loading");
    }
    const res = await trame.mailThread(conversationId);
    if (!res.ok) {
      // Relecture de fond ratée : on garde le fil déjà affiché plutôt qu'une erreur.
      if (wanted.current !== conversationId || known) return null;
      setThreadState("error");
      setThreadError(res.error);
      return null;
    }
    const next: Thread = { id: conversationId, messages: res.messages, truncated: res.truncated };
    memory.threads.set(conversationId, next);
    if (wanted.current !== conversationId) return null;
    setLoaded(next);
    setThreadState("idle");
    return res.messages;
  };
  const openThread = (conversationId: string) => {
    setOpen(conversationId);
    void readThread(conversationId);
  };
  // La boîte a changé (ma lecture, celle de la veille) : seuls les fils où elle montre un mail
  // qu'ils n'ont pas sont oubliés ; le fil ouvert est relu sans toucher à la réponse en cours.
  useEffect(() => {
    if (!inbox) return;
    const stale = staleThreads(inbox, memory.threads);
    for (const conv of stale) memory.threads.delete(conv);
    if (wanted.current && stale.includes(wanted.current)) void readThread(wanted.current, true);
  }, [inbox]); // eslint-disable-line react-hooks/exhaustive-deps

  // Un fil = une conversation : la ligne montre son dernier mail reçu.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: MailMessage[] = [];
    for (const m of inbox ?? []) {
      if (focus === "focused" && !m.focused) continue;
      if (focus === "other" && m.focused) continue;
      if (!mailMatches(m, query)) continue;
      const key = m.conversationId || m.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
    return out;
  }, [inbox, focus, query]);
  const inView = (m: MailMessage) => focus === "all" || m.focused === (focus === "focused");
  const unreadOf = (conv: string) => (inbox ?? []).some((m) => m.conversationId === conv && !m.read);
  const unread = (inbox ?? []).filter((m) => !m.read && inView(m)).length;

  // Lu / non lu et archive portent sur les mails de la boîte de ce fil (pas sur mes envoyés).
  const inboxOf = (conv: string) => (inbox ?? []).filter((m) => m.conversationId === conv);
  // Les cibles d'un geste se prennent dans la boîte du moment, pas dans celle du dernier rendu.
  const liveOf = (conv: string) => (mailWatchState().inbox ?? []).filter((m) => m.conversationId === conv);
  // Un mail à la fois, chacun vérifié puis prouvé par la page. Ce qui a réussi est reporté dans la
  // boîte même si un mail suivant échoue : liste, rail et Outlook restent d'accord.
  const setRead = async (conv: string, read: boolean) => {
    if (actingRef.current) return;
    actingRef.current = true;
    setActing("read");
    const done = new Set<string>();
    try {
      for (const m of liveOf(conv).filter((m) => m.read !== read)) {
        const res = await trame.mailGesture({ action: "read", messageId: m.id, conversationId: conv, read, subject: m.subject });
        if (!res.ok) {
          toast.error(read ? "Pas marqué comme lu" : "Pas marqué comme non lu", { description: `${res.error} ${mailHint(res)}` });
          break;
        }
        done.add(m.id);
      }
    } finally {
      if (done.size) changeMailInbox((list) => list.map((m) => (done.has(m.id) ? { ...m, read } : m)));
      actingRef.current = false;
      setActing(null);
    }
  };
  // Archiver ou supprimer : chaque mail du fil est déplacé (Archive, ou Éléments supprimés,
  // récupérable depuis Outlook), vérifié puis prouvé par la page.
  const MOVES = {
    archive: { failed: "Pas archivé", moved: "archivé", done: "Archivé dans Outlook" },
    delete: { failed: "Pas supprimé", moved: "supprimé", done: "Mis dans Éléments supprimés" },
  } as const;
  const move = async (conv: string, action: "archive" | "delete") => {
    if (actingRef.current) return;
    actingRef.current = true;
    setActing(action);
    const words = MOVES[action];
    const done = new Set<string>();
    let failed = false;
    try {
      for (const m of liveOf(conv)) {
        const res = await trame.mailGesture({ action, messageId: m.id, conversationId: conv, subject: m.subject });
        if (!res.ok) {
          const n = done.size;
          const already = n ? ` ${n} mail${n > 1 ? "s" : ""} du fil ${n > 1 ? "sont" : "est"} déjà ${words.moved}${n > 1 ? "s" : ""}.` : "";
          toast.error(words.failed, { description: `${res.error} ${mailHint(res)}${already}` });
          failed = true;
          break;
        }
        done.add(m.id);
      }
    } finally {
      // Seuls les mails vraiment déplacés quittent la liste : celui qui a échoué reste, à réessayer.
      if (done.size) changeMailInbox((list) => list.filter((m) => !done.has(m.id)));
      actingRef.current = false;
      setActing(null);
    }
    if (failed) return;
    if (wanted.current === conv) setOpen(null);
    toast.success(words.done, action === "delete" ? { description: "Il se récupère depuis Outlook." } : undefined);
  };

  const showList = wide || !open;
  const showThread = wide || Boolean(open);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <Mail className="size-4" aria-hidden /> Mails
          {unread > 0 && <span className="text-sm font-normal text-muted-foreground">· {unread} non lu{unread > 1 ? "s" : ""}</span>}
        </h1>
        <Segment value={focus} onChange={trame.setMailFocus} label="Boîte" options={FOCUS} />
        {isDesktop() && (
          <Segment value={trame.mailSource} onChange={trame.setMailSource} label="Source des mails" options={SOURCES} />
        )}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={trame.mailWatch} onCheckedChange={trame.setMailWatch} aria-label="Me prévenir des nouveaux mails" />
          Me prévenir des nouveaux mails
        </label>
        {isDesktop() && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void toggleOwa()} aria-pressed={owa}>
            <ExternalLink className="size-4" /> {owa ? "Fermer Outlook web" : "Outlook web"}
          </Button>
        )}
        <Button variant="ghost" size="sm" className={isDesktop() ? "" : "ml-auto"} onClick={() => void load()} disabled={loading || acting !== null} aria-label="Relire la boîte de réception">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Relire
        </Button>
      </header>

      {failure && (
        <div role="alert" className="m-4 flex gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="font-medium">{failure.message}</span>
            <span className="text-muted-foreground">{mailHint(failure)}</span>
            {waiting && (
              <span className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> {waitingLine(failure.code)}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {showList && (
          <div className={cn("flex min-h-0 flex-col", wide ? "w-[22rem] shrink-0 border-r xl:w-[26rem] 3xl:w-[30rem]" : "flex-1")}>
          {inbox && inbox.length > 0 && (
            <div className="border-b p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query) {
                      e.preventDefault();
                      setQuery("");
                    }
                  }}
                  placeholder="Rechercher dans la boîte"
                  aria-label="Rechercher dans la boîte : objet, expéditeur, aperçu"
                  className="h-9 rounded-full pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Effacer la recherche"
                    className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
          <ul aria-label="Boîte de réception" className="min-h-0 flex-1 overflow-auto">
            {!inbox && loading && (
              <li className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Lecture de la boîte…
              </li>
            )}
            {inbox && rows.length === 0 && (
              <li className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground">
                {query.trim() ? (
                  <>
                    <Search className="size-6" aria-hidden /> Aucun mail ne correspond à « {query.trim()} » dans les {inbox.length} derniers.
                  </>
                ) : (
                  <>
                    <Inbox className="size-6" aria-hidden /> Rien ici dans les {inbox.length} derniers mails.
                  </>
                )}
              </li>
            )}
            {rows.map((m) => {
              const conv = m.conversationId || m.id;
              const isUnread = unreadOf(conv);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => openThread(conv)}
                    onKeyDown={(e) => {
                      // ↑ / ↓ : passer au fil voisin et l'ouvrir, comme dans Outlook.
                      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                      const li = e.currentTarget.closest("li");
                      const next = (e.key === "ArrowDown" ? li?.nextElementSibling : li?.previousElementSibling)?.querySelector<HTMLButtonElement>("button[data-conv]");
                      if (!next) return;
                      e.preventDefault();
                      next.focus();
                      next.click();
                    }}
                    data-conv={conv}
                    aria-current={open === conv ? "true" : undefined}
                    className={cn(
                      "flex w-full gap-3 border-b px-4 py-3 text-left outline-none transition-colors hover:bg-accent focus-visible:bg-accent",
                      open === conv && "bg-accent"
                    )}
                  >
                    <InitialsAvatar name={who(m.from)} className="mt-0.5 size-8 shrink-0" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline gap-2">
                        <span className={cn("truncate text-sm", isUnread ? "font-semibold" : "text-muted-foreground")}>{who(m.from)}</span>
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{when(m.received, now)}</span>
                      </span>
                      <span className={cn("flex items-center gap-1.5 truncate text-sm", isUnread && "font-medium")}>
                        {isUnread && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Non lu" />}
                        {m.importance === "high" && <span className="shrink-0 font-semibold text-destructive" aria-label="Importance haute">!</span>}
                        <span className="truncate">{m.subject || "(sans objet)"}</span>
                        {m.attachments && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label="Pièce jointe" />}
                        {isSecret(m) && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Confidentiel" />}
                      </span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">{mailPreview(m.preview)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          </div>
        )}

        {showThread && (
          <section aria-label="Fil de mails" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
            {!open && (
              <div className="m-auto flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground">
                <Mail className="size-6" aria-hidden />
                Choisis un mail pour lire le fil.
              </div>
            )}
            {open && (
              // Grand écran : le fil garde une largeur de lecture (≈ 90 caractères) au centre du volet.
              <div className="mx-auto flex w-full max-w-[56rem] flex-col gap-4 p-4 xl:px-8 xl:py-6 3xl:max-w-[64rem]">
                <div className="flex flex-wrap items-center gap-2">
                  {!wide && (
                    <Button variant="ghost" size="sm" onClick={() => setOpen(null)}>
                      <ArrowLeft className="size-4" /> Boîte de réception
                    </Button>
                  )}
                  {inboxOf(open).length > 0 && (
                    <span className="ml-auto flex gap-1">
                      {unreadOf(open) ? (
                        <Button variant="ghost" size="sm" disabled={acting !== null} onClick={() => void setRead(open, true)}>
                          {acting === "read" ? <Loader2 className="size-4 animate-spin" /> : <MailCheck className="size-4" />} Marquer comme lu
                        </Button>
                      ) : (
                        <Button variant="ghost" size="sm" disabled={acting !== null} onClick={() => void setRead(open, false)}>
                          {acting === "read" ? <Loader2 className="size-4 animate-spin" /> : <MailOpen className="size-4" />} Marquer comme non lu
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" disabled={acting !== null} onClick={() => void move(open, "archive")}>
                        {acting === "archive" ? <Loader2 className="size-4 animate-spin" /> : <Archive className="size-4" />} Archiver
                      </Button>
                      {trame.mailSource === "outlook" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={acting !== null}
                          onClick={() => void move(open, "delete")}
                          title="Mettre le fil dans Éléments supprimés (récupérable depuis Outlook)"
                          className="hover:text-destructive"
                        >
                          {acting === "delete" ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Supprimer
                        </Button>
                      )}
                    </span>
                  )}
                </div>
                {threadState === "loading" && !thread && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" /> Lecture du fil…
                  </p>
                )}
                {threadState === "error" && (
                  <p role="alert" className="text-sm text-destructive">
                    {threadError}
                  </p>
                )}
                {thread && thread.messages.length > 0 && (
                  <h2 className="text-lg font-semibold">{thread.messages[thread.messages.length - 1].subject || "(sans objet)"}</h2>
                )}
                {thread?.truncated && (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden /> Fil très long : Trame n'en montre que les {thread.messages.length} premiers mails. Le reste
                    est dans Outlook.
                  </p>
                )}
                {thread?.messages.map((m) => (
                  <article key={m.id} className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4", samePerson(m.from, me) && "border-primary/30")}>
                    <header className="flex gap-3">
                      <InitialsAvatar name={who(m.from)} className="size-9 shrink-0" />
                      <div className="flex min-w-0 flex-1 flex-col text-sm">
                        <span className="flex items-baseline gap-2">
                          <span className="font-medium">{samePerson(m.from, me) ? "Moi" : who(m.from)}</span>
                          {m.from.address && <span className="truncate text-xs text-muted-foreground">{m.from.address}</span>}
                          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{fullDate(m.received)}</span>
                        </span>
                        {m.to.length > 0 && <span className="truncate text-xs text-muted-foreground">À : {m.to.map(who).join(", ")}</span>}
                        {m.cc.length > 0 && <span className="truncate text-xs text-muted-foreground">Cc : {m.cc.map(who).join(", ")}</span>}
                      </div>
                    </header>
                    {m.draft && <span className="text-xs font-medium text-muted-foreground">Brouillon</span>}
                    <MailBodyText text={m.body || m.preview} />
                    {m.files && m.files.length > 0 ? (
                      <MailFiles trame={trame} message={m} conversationId={open} />
                    ) : (
                      m.attachments && (
                        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Paperclip className="size-3.5" aria-hidden /> Pièce jointe (à ouvrir dans Outlook)
                        </span>
                      )
                    )}
                  </article>
                ))}
                {thread && (
                  <Composer
                    key={open}
                    trame={trame}
                    conversationId={open}
                    thread={thread.messages}
                    truncated={thread.truncated}
                    me={me}
                    canSend={canSend}
                    onReread={() => readThread(open, true)}
                    onSent={() => {
                      memory.drafts.delete(open);
                      memory.files.delete(open);
                      void readThread(open, true);
                    }}
                  />
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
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
function MailFiles({ trame, message, conversationId }: { trame: Trame; message: MailMessage; conversationId: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ src: string; name: string } | null>(null);
  const fetchFile = async (f: MailAttachment) => {
    setBusy(f.id);
    const res = await trame.mailAttachment(message.id, conversationId, f.id);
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
 * Répondre : le cerveau propose (rien n'est écrit dans Outlook), tu corriges, puis soit un
 * brouillon dans Outlook (par défaut), soit un envoi après confirmation des destinataires.
 */
function Composer({
  trame,
  conversationId,
  thread,
  truncated,
  me,
  canSend,
  onReread,
  onSent,
}: {
  trame: Trame;
  conversationId: string;
  thread: MailMessage[];
  /** Le fil dépasse ce que Trame lit : pas de proposition sur un fil incomplet. */
  truncated: boolean;
  me: MailPerson | null;
  canSend: boolean;
  /** Relit le fil sans toucher à la réponse en cours ; rend ses mails, null si la lecture a échoué. */
  onReread: () => Promise<MailMessage[] | null>;
  onSent: () => void;
}) {
  const [text, setTextState] = useState(() => memory.drafts.get(conversationId) ?? "");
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
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"idle" | "propose" | "draft" | "send" | "reread">("idle");
  // Ce que la fenêtre d'envoi montre est figé à son ouverture : le mail visé et ses destinataires.
  const [confirm, setConfirm] = useState<null | { targetId: string; expect: string[]; recipients: MailPerson[]; outside: MailPerson[] }>(null);
  // Le mail auquel le moteur a répondu en proposant : le brouillon ou l'envoi doit viser le même.
  const [proposedId, setProposedId] = useState<string | null>(null);
  // Un envoi ou un brouillon que rien n'a prouvé : il est peut-être parti, on ne le rejoue pas à l'aveugle.
  const [unproven, setUnprovenState] = useState<null | "draft" | "send">(() => memory.unproven.get(conversationId) ?? null);
  const setUnproven = (v: null | "draft" | "send") => {
    setUnprovenState(v);
    if (v) memory.unproven.set(conversationId, v);
    else memory.unproven.delete(conversationId);
  };
  const target = gestureTarget(thread, me, proposedId);
  const setText = (t: string) => {
    setTextState(t);
    memory.drafts.set(conversationId, t);
    if (!t.trim()) setProposedId(null);
  };
  if (!target) return null;
  const blocked = thread.some(isSecret);
  const recipients = replyRecipients(target, all, me);
  const expect = expectedAddresses(recipients);
  const outside = outsiders(recipients, me);
  const several = target.to.length + target.cc.length > 1;
  // Envoi non prouvé : ni envoi ni brouillon tant que le fil n'a pas été relu, le texte reste.
  const disarmed = unproven === "send";

  const propose = async () => {
    setBusy("propose");
    const res = await trame.mailPropose(conversationId, all);
    if (!res.ok) {
      setBusy("idle");
      toast.error("Pas de proposition", { description: res.error });
      return;
    }
    if (res.messageId && res.messageId !== target.id) {
      // Le fil a bougé depuis sa lecture : on le relit pour que la cible et les destinataires
      // soient ceux du mail auquel le moteur a répondu.
      const fresh = await onReread();
      if (!fresh?.some((m) => m.id === res.messageId && !m.draft)) {
        setBusy("idle");
        toast.error("Pas de proposition", { description: "Le fil a changé pendant la rédaction et Trame n'a pas pu le relire. Relis la boîte, puis redemande." });
        return;
      }
      toast.info("Le fil a reçu un nouveau mail", { description: "La réponse proposée répond au dernier mail : vérifie les destinataires." });
    }
    setBusy("idle");
    setText(res.text);
    setProposedId(res.messageId || null);
  };
  const reread = async () => {
    setBusy("reread");
    const fresh = await onReread();
    setBusy("idle");
    if (fresh) setUnproven(null);
    else toast.error("Fil non relu", { description: "Réessaie dans un instant, ou vérifie dans Outlook." });
  };
  const gesture = async (action: "draft" | "send") => {
    if (action === "send" && !(confirm && confirmationHolds(confirm, target.id, expect))) {
      setConfirm(null);
      toast.error("Pas envoyé", { description: "Le fil a changé pendant la confirmation : vérifie les destinataires, puis confirme à nouveau." });
      return;
    }
    setBusy(action);
    const res = await trame.mailGesture({
      action, messageId: target.id, conversationId, text, replyAll: all, subject: target.subject,
      ...(action === "send" ? { expect } : {}),
      ...(files.length ? { files } : {}),
    });
    setBusy("idle");
    setConfirm(null);
    if (!res.ok) {
      const f = gestureFailure(action, res);
      toast.error(f.title, { description: f.description, duration: 12000 });
      if (f.disarm) setUnproven(action);
      // Le fil relu montre ce qui existe vraiment : le mail parti, ou le brouillon resté dans Outlook.
      void onReread();
      return;
    }
    setUnproven(null);
    setProposedId(null);
    const joined = res.files?.length ? ` Pièce${res.files.length > 1 ? "s" : ""} jointe${res.files.length > 1 ? "s" : ""} : ${res.files.join(", ")}.` : "";
    if (action === "draft") {
      const link = res.webLink;
      toast.success("Brouillon déposé dans Outlook", {
        description: `Relis-le et envoie-le depuis Outlook.${joined}`,
        action: link ? { label: "Ouvrir", onClick: () => void openExternal(link) } : undefined,
      });
    } else {
      // Les destinataires prouvés par Outlook, pas ceux que l'interface avait calculés.
      const real = [...(res.to ?? []), ...(res.cc ?? [])];
      toast.success("Réponse envoyée", { description: `${(real.length ? real : recipients).map(who).join(", ")}.${joined}` });
    }
    setText("");
    setFiles([]);
    onSent();
  };

  return (
    <div
      className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4", dragging && "border-link ring-2 ring-link/30")}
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
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-medium">Répondre à {who(recipients[0] ?? target.from)}</span>
        {several && (
          <label className="flex items-center gap-2 text-muted-foreground">
            <Switch checked={all} onCheckedChange={setAll} aria-label="Répondre à tous" /> Répondre à tous
          </label>
        )}
        <Button variant="outline" size="sm" className="ml-auto" disabled={blocked || truncated || busy !== "idle"} onClick={() => void propose()}>
          {busy === "propose" ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />}
          Proposer une réponse
        </Button>
      </div>
      {blocked && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden /> Mail confidentiel ou privé : rien n'est envoyé au cerveau. Tu peux écrire toi-même.
        </p>
      )}
      {truncated && !blocked && (
        <p className="text-xs text-muted-foreground">Fil trop long pour être lu en entier : pas de proposition sur un fil incomplet. Tu peux écrire toi-même.</p>
      )}
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const picked = pastedFiles(e.clipboardData);
          if (!picked.length) return;
          e.preventDefault();
          void attach(picked);
        }}
        placeholder="Ta réponse. La citation du mail d'origine est ajoutée par Outlook."
        className="min-h-32"
        disabled={busy !== "idle"}
        aria-label="Réponse au mail"
      />
      <PendingFiles files={files} disabled={busy !== "idle"} onRemove={(id) => setFiles(filesRef.current.filter((f) => f.id !== id))} />
      {dragging && <p className="text-center text-xs text-link">Dépose ici pour joindre · {limitsText(limits)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={acceptOf(limits)}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            void attach(picked);
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={busy !== "idle"}
          onClick={() => picker.current?.click()}
          title={`Joindre un fichier, ou Ctrl+V d'une capture. ${limitsText(limits)}`}
          aria-label="Joindre un fichier"
        >
          <Paperclip className="size-4" /> Joindre
        </Button>
        <span className="text-xs text-muted-foreground">À : {recipients.map(who).join(", ")}</span>
          <Button size="sm" className="ml-auto" disabled={!text.trim() || busy !== "idle" || disarmed} onClick={() => void gesture("draft")}>
            {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
            Déposer dans Brouillons
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canSend || !text.trim() || busy !== "idle" || disarmed || expect.length === 0}
            onClick={() => setConfirm({ targetId: target.id, expect, recipients, outside })}
            title={canSend ? undefined : `Le jeton de ${tokenOf} n'a pas le droit d'envoyer un mail : dépose un brouillon et envoie-le depuis Outlook.`}
          >
            <Send className="size-4" /> Envoyer…
          </Button>
      </div>
      {unproven === "send" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1">
            Envoi non confirmé : la réponse est peut-être partie. Vérifie Éléments envoyés dans Outlook avant de renvoyer ; ton texte est gardé.
          </span>
          <Button size="sm" variant="outline" disabled={busy !== "idle"} onClick={() => void reread()}>
            {busy === "reread" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            J'ai vérifié, relire le fil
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
      <Dialog open={confirm !== null} onOpenChange={(o) => busy === "idle" && !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Envoyer cette réponse ?</DialogTitle>
            <DialogDescription>Elle part tout de suite depuis ta boîte Outlook. Un mail envoyé ne se rattrape pas.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 text-sm">
            <span>
              <span className="text-muted-foreground">À : </span>
              {(confirm?.recipients ?? []).map((p) => `${who(p)}${p.address ? ` <${p.address}>` : ""}`).join(", ")}
            </span>
            {(confirm?.outside.length ?? 0) > 0 && (
              <span className="flex items-start gap-2 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                Hors de ton domaine : {(confirm?.outside ?? []).map(who).join(", ")}
              </span>
            )}
            {files.length > 0 && (
              <span className="flex items-start gap-2">
                <Paperclip className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                {files.map((f) => `${f.name} (${humanSize(f.size)})`).join(", ")}
              </span>
            )}
            {files.length === 0 && announcesAttachment(text) && (
              <span className="flex items-start gap-2 text-destructive">
                <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden />
                Le texte annonce une pièce jointe, mais aucune n'est jointe.
              </span>
            )}
            <p className="line-clamp-6 whitespace-pre-wrap rounded-lg bg-muted p-3">{text}</p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy !== "idle"}>
              Annuler
            </Button>
            <Button onClick={() => void gesture("send")} disabled={busy !== "idle"}>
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
function MailBodyText({ text }: { text: string }) {
  const body = useMemo(() => mailBody(text), [text]);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere] 3xl:text-base">
      <MessageText text={body.text} links={body.links} />
      {body.legal && (
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">Mentions légales</summary>
          <div className="mt-1">{body.legal}</div>
        </details>
      )}
    </div>
  );
}
