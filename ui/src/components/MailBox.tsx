import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ExternalLink,
  Inbox,
  Loader2,
  Lock,
  Mail,
  MailCheck,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import type { MailFocus, MailMessage, MailPerson } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InitialsAvatar, Segment } from "@/components/kit";
import { isDesktop, openExternal, outlookWebClose, outlookWebOpen } from "@/desktop";
import { cn } from "@/lib/utils";
import { useMedia } from "@/lib/useMedia";
import { setMailWatch, unreadFocused } from "@/lib/mailWatch";
import { announcesAttachment, isSecret, mailHint, outsiders, replyRecipients, replyTarget, samePerson } from "@/lib/mail";

const FOCUS: readonly { value: MailFocus; label: string }[] = [
  { value: "focused", label: "Prioritaire" },
  { value: "other", label: "Autres" },
  { value: "all", label: "Tous" },
];

/** La boîte lue pendant la session, et les fils ouverts : revenir sur Mails ne relit pas Graph. */
const memory: { inbox: MailMessage[] | null; me: MailPerson | null; canSend: boolean; threads: Map<string, MailMessage[]>; drafts: Map<string, string> } = {
  inbox: null,
  me: null,
  canSend: false,
  threads: new Map(),
  drafts: new Map(),
};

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
  const [inbox, setInbox] = useState<MailMessage[] | null>(memory.inbox);
  const [me, setMe] = useState<MailPerson | null>(memory.me);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [thread, setThread] = useState<MailMessage[] | null>(null);
  const [threadState, setThreadState] = useState<"idle" | "loading" | "error">("idle");
  const [threadError, setThreadError] = useState<string | null>(null);
  const wide = useMedia("(min-width: 64rem)");
  const now = new Date();
  const focus = trame.mailFocus;
  const [owa, setOwa] = useState(false);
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

  const load = async () => {
    setLoading(true);
    setFailure(null);
    const res = await trame.mailInbox();
    setLoading(false);
    if (!res.ok) {
      setFailure({ message: res.error, status: res.status, code: res.code });
      return;
    }
    memory.inbox = res.messages;
    setMailWatch({ unread: unreadFocused(res.messages), ready: true, canSend: res.canSend });
    memory.me = res.me.address || res.me.name ? res.me : memory.me;
    memory.canSend = res.canSend;
    memory.threads.clear();
    setInbox(res.messages);
    setMe(memory.me);
  };
  useEffect(() => {
    if (!memory.inbox) void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Pas encore de jeton Graph : on demande à la page toutes les 15 s (sans appel à Graph ni
  // journal), et la boîte est lue dès que Teams en a posé un.
  const waiting = failure?.code === "no_graph_token" || failure?.code === "expired";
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

  const readThread = async (conversationId: string, fresh = false) => {
    const known = fresh ? undefined : memory.threads.get(conversationId);
    if (known) {
      setThread(known);
      setThreadState("idle");
      return;
    }
    if (!fresh) setThread(null);
    setThreadState("loading");
    const res = await trame.mailThread(conversationId);
    if (!res.ok) {
      setThreadState("error");
      setThreadError(res.error);
      return;
    }
    memory.threads.set(conversationId, res.messages);
    setThread(res.messages);
    setThreadState("idle");
  };
  const openThread = (conversationId: string) => {
    setOpen(conversationId);
    void readThread(conversationId);
  };

  // Un fil = une conversation : la ligne montre son dernier mail reçu.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: MailMessage[] = [];
    for (const m of inbox ?? []) {
      if (focus === "focused" && !m.focused) continue;
      if (focus === "other" && m.focused) continue;
      const key = m.conversationId || m.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
    return out;
  }, [inbox, focus]);
  const inView = (m: MailMessage) => focus === "all" || m.focused === (focus === "focused");
  const unreadOf = (conv: string) => (inbox ?? []).some((m) => m.conversationId === conv && !m.read);
  const unread = (inbox ?? []).filter((m) => !m.read && inView(m)).length;

  // Lu / non lu et archive portent sur les mails de la boîte de ce fil (pas sur mes envoyés).
  const inboxOf = (conv: string) => (inbox ?? []).filter((m) => m.conversationId === conv);
  const setRead = async (conv: string, read: boolean) => {
    const targets = inboxOf(conv).filter((m) => m.read !== read);
    for (const m of targets) {
      const res = await trame.mailGesture({ action: "read", messageId: m.id, conversationId: conv, read, subject: m.subject });
      if (!res.ok) {
        toast.error(read ? "Pas marqué comme lu" : "Pas marqué comme non lu", { description: `${res.error} ${mailHint(res)}` });
        return;
      }
      m.read = read;
    }
    memory.inbox = inbox ? [...inbox] : inbox;
    setInbox(memory.inbox);
    setMailWatch({ unread: unreadFocused(memory.inbox ?? []) });
  };
  const archive = async (conv: string) => {
    for (const m of inboxOf(conv)) {
      const res = await trame.mailGesture({ action: "archive", messageId: m.id, conversationId: conv, subject: m.subject });
      if (!res.ok) {
        toast.error("Pas archivé", { description: `${res.error} ${mailHint(res)}` });
        return;
      }
    }
    memory.inbox = (inbox ?? []).filter((m) => m.conversationId !== conv);
    setInbox(memory.inbox);
    setMailWatch({ unread: unreadFocused(memory.inbox) });
    setOpen(null);
    toast.success("Archivé dans Outlook");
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
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={trame.mailWatch} onCheckedChange={trame.setMailWatch} aria-label="Me prévenir des nouveaux mails" />
          Me prévenir des nouveaux mails
        </label>
        {isDesktop() && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void toggleOwa()} aria-pressed={owa}>
            <ExternalLink className="size-4" /> {owa ? "Fermer Outlook web" : "Outlook web"}
          </Button>
        )}
        <Button variant="ghost" size="sm" className={isDesktop() ? "" : "ml-auto"} onClick={() => void load()} disabled={loading} aria-label="Relire la boîte de réception">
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
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> Trame relira la boîte dès que Teams aura posé un jeton Graph.
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {showList && (
          <ul aria-label="Boîte de réception" className={cn("min-h-0 overflow-auto", wide ? "w-[26rem] shrink-0 border-r" : "flex-1")}>
            {!inbox && loading && (
              <li className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Lecture de la boîte…
              </li>
            )}
            {inbox && rows.length === 0 && (
              <li className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground">
                <Inbox className="size-6" aria-hidden /> Rien ici dans les {inbox.length} derniers mails.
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
                      <span className="line-clamp-2 text-xs text-muted-foreground">{m.preview}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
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
              <div className="flex flex-col gap-4 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {!wide && (
                    <Button variant="ghost" size="sm" onClick={() => setOpen(null)}>
                      <ArrowLeft className="size-4" /> Boîte de réception
                    </Button>
                  )}
                  {inboxOf(open).length > 0 && (
                    <span className="ml-auto flex gap-1">
                      {unreadOf(open) ? (
                        <Button variant="ghost" size="sm" onClick={() => void setRead(open, true)}>
                          <MailCheck className="size-4" /> Marquer comme lu
                        </Button>
                      ) : (
                        <Button variant="ghost" size="sm" onClick={() => void setRead(open, false)}>
                          <MailOpen className="size-4" /> Marquer comme non lu
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => void archive(open)}>
                        <Archive className="size-4" /> Archiver
                      </Button>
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
                {thread && thread.length > 0 && <h2 className="text-lg font-semibold">{thread[thread.length - 1].subject || "(sans objet)"}</h2>}
                {thread?.map((m) => (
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
                    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body || m.preview}</div>
                    {m.attachments && (
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Paperclip className="size-3.5" aria-hidden /> Pièce jointe (à ouvrir dans Outlook)
                      </span>
                    )}
                  </article>
                ))}
                {thread && (
                  <Composer
                    key={open}
                    trame={trame}
                    conversationId={open}
                    thread={thread}
                    me={me}
                    canSend={memory.canSend}
                    onSent={() => {
                      memory.drafts.delete(open);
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

/**
 * Répondre : le cerveau propose (rien n'est écrit dans Outlook), tu corriges, puis soit un
 * brouillon dans Outlook (par défaut), soit un envoi après confirmation des destinataires.
 */
function Composer({
  trame,
  conversationId,
  thread,
  me,
  canSend,
  onSent,
}: {
  trame: Trame;
  conversationId: string;
  thread: MailMessage[];
  me: MailPerson | null;
  canSend: boolean;
  onSent: () => void;
}) {
  const [text, setTextState] = useState(() => memory.drafts.get(conversationId) ?? "");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"idle" | "propose" | "draft" | "send">("idle");
  const [confirm, setConfirm] = useState(false);
  const target = replyTarget(thread, me);
  const setText = (t: string) => {
    setTextState(t);
    memory.drafts.set(conversationId, t);
  };
  if (!target) return null;
  const blocked = thread.some(isSecret);
  const recipients = replyRecipients(target, all, me);
  const outside = outsiders(recipients, me);
  const several = target.to.length + target.cc.length > 1;

  const propose = async () => {
    setBusy("propose");
    const res = await trame.mailPropose(conversationId, all);
    setBusy("idle");
    if (!res.ok) {
      toast.error("Pas de proposition", { description: res.error });
      return;
    }
    setText(res.text);
  };
  const gesture = async (action: "draft" | "send") => {
    setBusy(action);
    const res = await trame.mailGesture({ action, messageId: target.id, conversationId, text, replyAll: all, subject: target.subject });
    setBusy("idle");
    setConfirm(false);
    if (!res.ok) {
      const title = res.code === "uncertain" ? (action === "send" ? "Envoi non confirmé" : "Brouillon non confirmé") : action === "send" ? "Pas envoyé" : "Brouillon non déposé";
      toast.error(title, { description: `${res.error}${res.code && res.code !== "uncertain" ? ` ${mailHint(res)}` : ""}`, duration: 12000 });
      return;
    }
    if (action === "draft") {
      const link = res.webLink;
      toast.success("Brouillon déposé dans Outlook", {
        description: "Relis-le et envoie-le depuis Outlook.",
        action: link ? { label: "Ouvrir", onClick: () => void openExternal(link) } : undefined,
      });
    } else {
      toast.success("Réponse envoyée", { description: recipients.map(who).join(", ") });
    }
    setText("");
    onSent();
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-medium">Répondre à {who(target.from)}</span>
        {several && (
          <label className="flex items-center gap-2 text-muted-foreground">
            <Switch checked={all} onCheckedChange={setAll} aria-label="Répondre à tous" /> Répondre à tous
          </label>
        )}
        <Button variant="outline" size="sm" className="ml-auto" disabled={blocked || busy !== "idle"} onClick={() => void propose()}>
          {busy === "propose" ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />}
          Proposer une réponse
        </Button>
      </div>
      {blocked && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden /> Mail confidentiel ou privé : rien n'est envoyé au cerveau. Tu peux écrire toi-même.
        </p>
      )}
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Ta réponse. La citation du mail d'origine est ajoutée par Outlook."
        className="min-h-32"
        disabled={busy !== "idle"}
        aria-label="Réponse au mail"
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">À : {recipients.map(who).join(", ")}</span>
        <Button size="sm" className="ml-auto" disabled={!text.trim() || busy !== "idle"} onClick={() => void gesture("draft")}>
          {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
          Déposer dans Brouillons
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canSend || !text.trim() || busy !== "idle"}
          onClick={() => setConfirm(true)}
          title={canSend ? undefined : "Le jeton de Teams n'a pas le droit d'envoyer un mail : dépose un brouillon et envoie-le depuis Outlook."}
        >
          <Send className="size-4" /> Envoyer…
        </Button>
      </div>
      {!canSend && (
        <p className="text-xs text-muted-foreground">
          Envoi depuis Trame indisponible : le jeton de Teams ne porte pas le droit d'envoyer (Mail.Send). Dépose un brouillon, puis envoie-le depuis Outlook.
        </p>
      )}
      <Dialog open={confirm} onOpenChange={(o) => busy === "idle" && setConfirm(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Envoyer cette réponse ?</DialogTitle>
            <DialogDescription>Elle part tout de suite depuis ta boîte Outlook. Un mail envoyé ne se rattrape pas.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 text-sm">
            <span>
              <span className="text-muted-foreground">À : </span>
              {recipients.map((p) => `${who(p)}${p.address ? ` <${p.address}>` : ""}`).join(", ")}
            </span>
            {outside.length > 0 && (
              <span className="flex items-start gap-2 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                Hors de ton domaine : {outside.map(who).join(", ")}
              </span>
            )}
            {announcesAttachment(text) && (
              <span className="flex items-start gap-2 text-destructive">
                <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden />
                Le texte annonce une pièce jointe, mais Trame n'en joint pas : dépose plutôt un brouillon.
              </span>
            )}
            <p className="line-clamp-6 whitespace-pre-wrap rounded-lg bg-muted p-3">{text}</p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy !== "idle"}>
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
