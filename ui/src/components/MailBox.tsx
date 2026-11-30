import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Inbox, Loader2, Lock, Mail, Paperclip, RefreshCw } from "lucide-react";
import type { Trame } from "@/api";
import type { MailFocus, MailMessage, MailPerson } from "@/types";
import { Button } from "@/components/ui/button";
import { InitialsAvatar, Segment } from "@/components/kit";
import { cn } from "@/lib/utils";
import { useMedia } from "@/lib/useMedia";

const FOCUS: readonly { value: MailFocus; label: string }[] = [
  { value: "focused", label: "Prioritaire" },
  { value: "other", label: "Autres" },
  { value: "all", label: "Tous" },
];

/** La boîte lue pendant la session, et les fils ouverts : revenir sur Mails ne relit pas Graph. */
const memory: { inbox: MailMessage[] | null; threads: Map<string, MailMessage[]> } = { inbox: null, threads: new Map() };

type Failure = { message: string; status?: number; code?: string };

/** Ce qu'on peut faire quand Graph n'a pas répondu, selon la raison donnée par la page. */
function hint(f: Failure): string {
  if (f.status === 501) return "Le pilote Teams actif ne sait pas lire les mails : il faut « Teams intégré ».";
  if (f.code === "no_graph_token" || f.code === "expired")
    return "Ouvre le Calendrier de Trame (Teams appelle alors Graph), puis reviens ici et relis.";
  if (f.code === "forbidden")
    return "Le jeton que Teams obtient ne donne pas accès aux mails sur ce compte. Il faudra passer par Outlook web (voir docs/outlook-mails.md).";
  return "Réessaie dans un instant.";
}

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
const confidential = (m: MailMessage) => m.sensitivity === "confidential" || m.sensitivity === "private";

/**
 * Mails : la boîte de réception Outlook lue sur Graph dans la page Teams, avec le jeton que
 * Teams y a posé. Lecture seule : rien n'est marqué lu, rien n'est envoyé, rien ne part au
 * cerveau. Liste à gauche (Prioritaire, Autres, Tous), fil à droite ; un seul des deux en étroit.
 */
export function MailBox({ trame }: { trame: Trame }) {
  const [inbox, setInbox] = useState<MailMessage[] | null>(memory.inbox);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [thread, setThread] = useState<MailMessage[] | null>(null);
  const [threadState, setThreadState] = useState<"idle" | "loading" | "error">("idle");
  const [threadError, setThreadError] = useState<string | null>(null);
  const wide = useMedia("(min-width: 64rem)");
  const now = new Date();
  const focus = trame.mailFocus;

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
    memory.threads.clear();
    setInbox(res.messages);
  };
  useEffect(() => {
    if (!memory.inbox) void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openThread = async (conversationId: string) => {
    setOpen(conversationId);
    const known = memory.threads.get(conversationId);
    if (known) {
      setThread(known);
      setThreadState("idle");
      return;
    }
    setThread(null);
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
  const unread = (inbox ?? []).filter((m) => !m.read && (focus === "all" || m.focused === (focus === "focused"))).length;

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
        <span className="ml-auto text-xs text-muted-foreground">Lecture seule</span>
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading} aria-label="Relire la boîte de réception">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Relire
        </Button>
      </header>

      {failure && (
        <div role="alert" className="m-4 flex gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="font-medium">{failure.message}</span>
            <span className="text-muted-foreground">{hint(failure)}</span>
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
            {rows.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => void openThread(m.conversationId || m.id)}
                  aria-current={open === (m.conversationId || m.id) ? "true" : undefined}
                  className={cn(
                    "flex w-full gap-3 border-b px-4 py-3 text-left outline-none transition-colors hover:bg-accent focus-visible:bg-accent",
                    open === (m.conversationId || m.id) && "bg-accent"
                  )}
                >
                  <InitialsAvatar name={who(m.from)} className="mt-0.5 size-8 shrink-0" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline gap-2">
                      <span className={cn("truncate text-sm", !m.read ? "font-semibold" : "text-muted-foreground")}>{who(m.from)}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{when(m.received, now)}</span>
                    </span>
                    <span className={cn("flex items-center gap-1.5 truncate text-sm", !m.read && "font-medium")}>
                      {!m.read && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Non lu" />}
                      {m.importance === "high" && <span className="shrink-0 font-semibold text-destructive" aria-label="Importance haute">!</span>}
                      <span className="truncate">{m.subject || "(sans objet)"}</span>
                      {m.attachments && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label="Pièce jointe" />}
                      {confidential(m) && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Confidentiel" />}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{m.preview}</span>
                  </span>
                </button>
              </li>
            ))}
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
                {!wide && (
                  <Button variant="ghost" size="sm" className="self-start" onClick={() => setOpen(null)}>
                    <ArrowLeft className="size-4" /> Boîte de réception
                  </Button>
                )}
                {threadState === "loading" && (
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
                  <article key={m.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                    <header className="flex gap-3">
                      <InitialsAvatar name={who(m.from)} className="size-9 shrink-0" />
                      <div className="flex min-w-0 flex-1 flex-col text-sm">
                        <span className="flex items-baseline gap-2">
                          <span className="font-medium">{who(m.from)}</span>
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
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
