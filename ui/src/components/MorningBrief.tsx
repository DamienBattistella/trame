import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Flag,
  Loader2,
  Mail,
  MessagesSquare,
  Plus,
  RefreshCw,
  Sparkles,
  Sun,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IconAction } from "@/components/IconAction";
import { JoinMeeting } from "@/components/JoinMeeting";
import { GroupList, InitialsAvatar, SectionLabel, Segment } from "@/components/kit";
import { useAgentScreen } from "@/lib/agentContext";
import {
  confirmTask,
  formatDayHeading,
  formatGeneratedTime,
  optimisticToggleTask,
  removeTask,
  shortMailTime,
  sortMorningMails,
  sortTasks,
  taskCounts,
  todayIso,
  type MorningBrief as MorningBriefData,
  type MorningMailItem,
  type MorningMessageItem,
  type MorningPriority,
  type MorningTask,
} from "@/lib/morningBrief";
import { cn } from "@/lib/utils";

type TaskFilter = "open" | "all";

const PRIO_BADGE: Record<MorningPriority, { label: string; className: string }> = {
  urgent: { label: "Urgent", className: "border-destructive/30 bg-destructive/10 text-destructive" },
  normal: { label: "Normal", className: "border-border bg-secondary text-muted-foreground" },
  low: { label: "Secondaire", className: "border-border bg-secondary/60 text-muted-foreground" },
};

const SOURCE_LABEL: Record<MorningTask["source"], string> = {
  mail: "Mail",
  teams: "Teams",
  calendar: "Agenda",
  manual: "Perso",
};

const MSG_KIND: Record<MorningMessageItem["kind"], { label: string; className: string }> = {
  draft: { label: "Brouillon", className: "border-primary/30 bg-primary/10 text-link" },
  unread: { label: "Non lu", className: "border-border bg-secondary text-foreground" },
  follow_up: { label: "Relance", className: "border-warning/35 bg-warning/10 text-warning" },
};

function showSection(section: HTMLElement | null) {
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start" });
}

export function MorningBrief({
  trame,
  onOpenConversation,
  onOpenMail,
  onOpenCalendar,
}: {
  trame: Trame;
  onOpenConversation: (threadId: string) => void;
  onOpenMail: (conversationId: string) => void;
  onOpenCalendar: () => void;
}) {
  const today = useMemo(() => todayIso(), []);
  const [brief, setBrief] = useState<MorningBriefData | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("open");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskPrio, setNewTaskPrio] = useState<MorningPriority>("normal");
  const [addingTask, setAddingTask] = useState(false);
  const [doneFlashId, setDoneFlashId] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const agendaSection = useRef<HTMLElement>(null);
  const messagesSection = useRef<HTMLElement>(null);
  const mailsSection = useRef<HTMLElement>(null);

  const flash = useCallback((id: string) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setDoneFlashId(id);
    flashTimer.current = setTimeout(() => setDoneFlashId(null), 1100);
  }, []);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await trame.getMorningBrief(today);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setBrief(res.brief);
  }, [trame, today]);

  useEffect(() => {
    if (trame.connected || trame.demoMode) void load();
    else setLoading(false);
  }, [trame.connected, trame.demoMode, load]);

  const generate = async () => {
    if (generating) return;
    setGenerating(true);
    setError(null);
    const res = await trame.generateMorningBrief(today);
    setGenerating(false);
    if (!res.ok) {
      setError(res.error);
      toast.error("Préparation impossible", { description: res.error });
      return;
    }
    setBrief(res.brief);
    flash("brief-generated");
  };

  const toggleTask = async (task: MorningTask) => {
    if (!brief || task.pending) return;
    const nextDone = !task.done;
    const prevTasks = brief.tasks;
    setBrief({ ...brief, tasks: optimisticToggleTask(prevTasks, task.id, nextDone) });
    const res = await trame.updateMorningTask(task.id, { day: brief.day || today, done: nextDone });
    if (!res.ok) {
      setBrief((cur) => (cur ? { ...cur, tasks: prevTasks } : cur));
      toast.error("Mise à jour impossible", { description: res.error });
      return;
    }
    setBrief((cur) => (cur ? { ...cur, tasks: confirmTask(cur.tasks, res.task) } : cur));
    if (nextDone) flash(task.id);
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title || addingTask) return;
    const tempId = `temp-${Date.now()}`;
    const optimistic: MorningTask = {
      id: tempId,
      title,
      done: false,
      source: "manual",
      sourceRef: "",
      priority: newTaskPrio,
      note: "",
      origin: "user",
      createdAt: new Date().toISOString().slice(0, 19),
      pending: true,
    };
    const prevBrief = brief;
    setAddingTask(true);
    setNewTaskTitle("");
    setBrief((cur) =>
      cur
        ? { ...cur, tasks: [...cur.tasks, optimistic] }
        : {
            day: today,
            generatedAt: "",
            brain: "",
            summary: "",
            focusAdvice: "",
            agenda: [],
            invitations: [],
            messages: [],
            mails: [],
            tasks: [optimistic],
            sources: {},
            errors: [],
          }
    );
    const res = await trame.addMorningTask({ day: brief?.day || today, title, priority: newTaskPrio });
    setAddingTask(false);
    if (!res.ok) {
      setBrief(prevBrief);
      setNewTaskTitle(title);
      toast.error("Ajout impossible", { description: res.error });
      return;
    }
    setBrief((cur) => (cur ? { ...cur, tasks: confirmTask(cur.tasks, res.task, tempId) } : cur));
    flash(res.task.id);
  };

  const handleDeleteTask = async (task: MorningTask) => {
    if (!brief || task.pending) return;
    const prevTasks = brief.tasks;
    setBrief({ ...brief, tasks: removeTask(prevTasks, task.id) });
    const res = await trame.deleteMorningTask(task.id, brief.day || today);
    if (!res.ok) {
      setBrief((cur) => (cur ? { ...cur, tasks: prevTasks } : cur));
      toast.error("Suppression impossible", { description: res.error });
    }
  };

  const openTaskSource = (task: MorningTask) => {
    if (task.source === "mail" && task.sourceRef) onOpenMail(task.sourceRef);
    else if (task.source === "teams" && task.sourceRef) onOpenConversation(task.sourceRef);
    else if (task.source === "calendar") onOpenCalendar();
  };

  // Contexte transmis depuis « Discuter avec l’agent ».
  const screenText = useMemo(() => {
    if (!brief) return "Aucun résumé du matin préparé pour aujourd'hui.";
    const lines = [
      `Date : ${brief.day}`,
      `Synthèse : ${brief.summary}`,
      brief.focusAdvice ? `Conseil : ${brief.focusAdvice}` : "",
      `Réunions (${brief.agenda.length}) : ${brief.agenda.map((e) => `${e.start} ${e.title}`).join(" ; ")}`,
      `Mails à répondre (${brief.mails.length}) : ${brief.mails.map((m) => `${m.senderName} — ${m.subject} (${m.why})`).join(" ; ")}`,
      `Messages Teams (${brief.messages.length}) : ${brief.messages.map((m) => `${m.name} (${m.kind})`).join(" ; ")}`,
      `Tâches (${brief.tasks.length}) : ${brief.tasks.map((t) => `[${t.done ? "x" : " "}] ${t.title}`).join(" ; ")}`,
    ];
    return lines.filter(Boolean).join("\n");
  }, [brief]);

  useAgentScreen({
    section: "morning",
    label: `Résumé du matin · ${formatDayHeading(brief?.day || today)}`,
    text: screenText,
  });

  const sortedTasks = useMemo(() => sortTasks(brief?.tasks ?? []), [brief?.tasks]);
  const visibleTasks = useMemo(
    () => (taskFilter === "open" ? sortedTasks.filter((t) => !t.done) : sortedTasks),
    [sortedTasks, taskFilter]
  );
  const counts = useMemo(() => taskCounts(brief?.tasks ?? []), [brief?.tasks]);
  const sortedMails = useMemo(() => sortMorningMails(brief?.mails ?? []), [brief?.mails]);
  const generatedLabel = formatGeneratedTime(brief?.generatedAt ?? "");

  return (
    <ScrollArea className="min-h-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-8 pr-3">
        {/* En-tête */}
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Sun className="size-5 text-warning" aria-hidden />
              <h1 className="text-xl font-semibold tracking-tight">
                Résumé du matin · {formatDayHeading(brief?.day || today)}
              </h1>
              {doneFlashId === "brief-generated" && <Check className="size-4 text-success" aria-label="Résumé mis à jour" />}
            </div>
            <p className="text-sm text-muted-foreground">
              {generatedLabel
                ? `Préparé par l'agent à ${generatedLabel} · Agenda, Teams et Outlook`
                : "Préparé par l'agent à partir de ton agenda, de tes discussions Teams et de tes mails Outlook."}
            </p>
          </div>
          <IconAction
            label="Relire"
            hint={generating ? "Préparation en cours…" : "Mettre à jour le résumé du matin"}
            disabled={generating || (!trame.connected && !trame.demoMode)}
            onClick={() => void generate()}
          >
            <RefreshCw className={cn(generating && "animate-spin")} />
          </IconAction>
        </header>

        {/* Erreur ou avertissements de sources */}
        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm">
            <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
            <span className="flex-1">{error}</span>
            <Button size="sm" variant="outline" className="h-7 rounded-full" onClick={() => void generate()}>
              Réessayer
            </Button>
          </div>
        )}

        {brief && brief.errors.length > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-2.5 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <div className="flex flex-col gap-0.5">
              {brief.errors.map((err, i) => (
                <span key={i}>{err}</span>
              ))}
            </div>
          </div>
        )}

        {/* Chargement initial */}
        {loading && (
          <div className="flex items-center gap-2 rounded-2xl border bg-card px-5 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Lecture du résumé du matin…
          </div>
        )}

        {/* État vide : aucun résumé préparé aujourd'hui */}
        {!loading && !brief && (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed bg-card/60 px-6 py-12 text-center">
            <span className="grid size-11 place-items-center rounded-full bg-secondary text-warning">
              <Sun className="size-5" aria-hidden />
            </span>
            <div className="flex max-w-md flex-col gap-1">
              <h2 className="text-base font-semibold">Ton résumé du matin n'est pas encore prêt</h2>
              <p className="text-sm text-muted-foreground">
                L'agent rassemble tes réunions du jour, les messages Teams en attente, les mails Outlook qui attendent
                une réponse de ta part et propose ta liste de tâches. Rien n'est envoyé.
              </p>
            </div>
            <Button
              className="rounded-full"
              disabled={generating || (!trame.connected && !trame.demoMode)}
              onClick={() => void generate()}
            >
              {generating ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
              {generating ? "Préparation en cours…" : "Préparer mon résumé du matin"}
            </Button>
          </div>
        )}

        {/* Contenu du résumé */}
        {!loading && brief && (
          <>
            {/* Synthèse agent */}
            {(brief.summary || brief.focusAdvice) && (
              <section
                aria-label="Synthèse de l'agent"
                className="flex flex-col gap-2 rounded-2xl border border-primary/25 bg-primary/5 px-5 py-4"
              >
                <div className="flex items-center gap-2 text-xs font-medium text-link">
                  <Sparkles className="size-3.5" aria-hidden />
                  Synthèse de l'agent
                  {generating && <Loader2 className="ml-1 size-3 animate-spin" aria-hidden />}
                </div>
                {brief.summary && <p className="text-sm leading-relaxed text-foreground">{brief.summary}</p>}
                {brief.focusAdvice && (
                  <p className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">Priorité conseillée : </span>
                    {brief.focusAdvice}
                  </p>
                )}
              </section>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <StatTile
                icon={CalendarDays}
                value={brief.agenda.length}
                label="Réunions aujourd'hui"
                onClick={() => showSection(agendaSection.current)}
              />
              <StatTile
                icon={MessagesSquare}
                value={brief.messages.length}
                label="Messages Teams"
                onClick={() => showSection(messagesSection.current)}
              />
              <StatTile
                icon={Mail}
                value={brief.mails.length}
                label="Mails à répondre"
                highlight={brief.mails.length > 0}
                onClick={() => showSection(mailsSection.current)}
              />
            </div>

            {/* 2 colonnes : Actions à gauche, Temps à droite */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.45fr_1fr]">
              {/* Colonne gauche : Tâches, Mails en attente, Messages Teams */}
              <div className="flex flex-col gap-5">
                {/* Tâches */}
                <section aria-label="Tâches du jour" className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <SectionLabel>
                      Tâches du jour ({counts.open} ouverte{counts.open > 1 ? "s" : ""})
                    </SectionLabel>
                    <Segment
                      value={taskFilter}
                      onChange={setTaskFilter}
                      options={[
                        { value: "open", label: "À faire", count: counts.open },
                        { value: "all", label: "Toutes", count: counts.total },
                      ]}
                    />
                  </div>

                  <GroupList>
                    {visibleTasks.length === 0 ? (
                      <div className="px-4 py-5 text-sm text-muted-foreground">
                        {counts.total > 0
                          ? "Toutes les tâches du jour sont cochées."
                          : "Aucune tâche pour le moment. Ajoute la tienne ci-dessous."}
                      </div>
                    ) : (
                      visibleTasks.map((task) => {
                        const prio = PRIO_BADGE[task.priority];
                        const hasLink =
                          (task.source === "mail" && Boolean(task.sourceRef)) ||
                          (task.source === "teams" && Boolean(task.sourceRef)) ||
                          task.source === "calendar";
                        return (
                          <div
                            key={task.id}
                            className={cn(
                              "group flex items-start gap-3 px-4 py-3 transition-opacity",
                              task.pending && "opacity-60"
                            )}
                          >
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={task.done}
                              aria-label={task.done ? `Marquer « ${task.title} » comme à faire` : `Terminer « ${task.title} »`}
                              disabled={task.pending}
                              onClick={() => void toggleTask(task)}
                              className={cn(
                                "mt-0.5 grid size-4 shrink-0 place-items-center rounded border transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
                                task.done
                                  ? "border-success bg-success text-success-foreground"
                                  : "border-muted-foreground/60 hover:border-foreground"
                              )}
                            >
                              {task.done && <Check className="size-3" strokeWidth={2.5} aria-hidden />}
                            </button>
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={cn("text-sm", task.done && "text-muted-foreground line-through")}>
                                  {task.title}
                                </span>
                                {doneFlashId === task.id && <Check className="size-3.5 text-success" aria-label="Fait" />}
                              </div>
                              {task.note && (
                                <span className="text-xs text-muted-foreground">{task.note}</span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {task.priority === "urgent" && !task.done && (
                                <Badge variant="outline" className={cn("text-[10px] font-medium", prio.className)}>
                                  {prio.label}
                                </Badge>
                              )}
                              {hasLink ? (
                                <button
                                  type="button"
                                  onClick={() => openTaskSource(task)}
                                  className="inline-flex items-center gap-0.5 rounded-full border bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                                >
                                  {SOURCE_LABEL[task.source]}
                                  <ChevronRight className="size-3" aria-hidden />
                                </button>
                              ) : (
                                <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                                  {SOURCE_LABEL[task.source]}
                                </Badge>
                              )}
                              <IconAction
                                label="Supprimer"
                                size="sm"
                                danger
                                disabled={task.pending}
                                onClick={() => void handleDeleteTask(task)}
                                className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                              >
                                <Trash2 />
                              </IconAction>
                            </div>
                          </div>
                        );
                      })
                    )}

                    {/* Ajout rapide */}
                    <form onSubmit={handleAddTask} className="flex items-center gap-2 px-3 py-2.5">
                      <Plus className="ml-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <Input
                        value={newTaskTitle}
                        onChange={(e) => setNewTaskTitle(e.target.value)}
                        placeholder="Ajouter une tâche pour aujourd'hui…"
                        aria-label="Nouvelle tâche"
                        className="h-8 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
                        maxLength={240}
                      />
                      <select
                        aria-label="Priorité de la tâche"
                        value={newTaskPrio}
                        onChange={(e) => setNewTaskPrio(e.target.value as MorningPriority)}
                        className="h-7 rounded-full border bg-secondary px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                      >
                        <option value="urgent">Urgent</option>
                        <option value="normal">Normal</option>
                        <option value="low">Secondaire</option>
                      </select>
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        className="h-7 rounded-full px-3"
                        disabled={!newTaskTitle.trim() || addingTask}
                      >
                        Ajouter
                      </Button>
                    </form>
                  </GroupList>
                </section>

                {/* Mails en attente de réponse */}
                <section ref={mailsSection} tabIndex={-1} aria-label="Mails en attente de ma réponse" className="flex scroll-mt-2 flex-col gap-2.5">
                  <SectionLabel>
                    Mails en attente de ma réponse ({sortedMails.length})
                  </SectionLabel>
                  <GroupList>
                    {sortedMails.length === 0 ? (
                      <div className="px-4 py-5 text-sm text-muted-foreground">
                        {brief.sources.mail === "unavailable"
                          ? "Outlook n'était pas joignable lors de la préparation."
                          : "Aucun mail identifié comme attendant une réponse de ta part."}
                      </div>
                    ) : (
                      sortedMails.map((mail) => (
                        <MailWaitRow key={mail.conversationId} mail={mail} onOpen={() => onOpenMail(mail.conversationId)} />
                      ))
                    )}
                  </GroupList>
                </section>

                {/* Messages Teams en attente */}
                <section ref={messagesSection} tabIndex={-1} aria-label="Messages Teams en attente" className="flex scroll-mt-2 flex-col gap-2.5">
                  <SectionLabel>
                    Messages Teams en attente ({brief.messages.length})
                  </SectionLabel>
                  <GroupList>
                    {brief.messages.length === 0 ? (
                      <div className="px-4 py-5 text-sm text-muted-foreground">
                        Aucun brouillon, message non lu ni relance en attente.
                      </div>
                    ) : (
                      brief.messages.map((msg) => {
                        const badge = MSG_KIND[msg.kind];
                        return (
                          <button
                            key={msg.threadId}
                            type="button"
                            onClick={() => onOpenConversation(msg.threadId)}
                            className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
                          >
                            <InitialsAvatar name={msg.name} className="mt-0.5 size-8" />
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-medium">{msg.name}</span>
                                <Badge variant="outline" className={cn("text-[10px] font-medium", badge.className)}>
                                  {badge.label}
                                </Badge>
                                {msg.at && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{msg.at}</span>}
                              </div>
                              {msg.reason && <p className="text-xs text-foreground/90">{msg.reason}</p>}
                              {msg.preview && (
                                <p className="truncate text-xs text-muted-foreground">{msg.preview}</p>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </GroupList>
                </section>
              </div>

              {/* Colonne droite : Agenda du jour + Invitations */}
              <div className="flex flex-col gap-5">
                <section ref={agendaSection} tabIndex={-1} aria-label="Agenda du jour" className="flex scroll-mt-2 flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <SectionLabel>
                      Agenda du jour ({brief.agenda.length})
                    </SectionLabel>
                    <button
                      type="button"
                      onClick={onOpenCalendar}
                      className="text-xs text-link hover:underline"
                    >
                      Ouvrir le calendrier
                    </button>
                  </div>
                  <GroupList>
                    {brief.agenda.length === 0 ? (
                      <div className="px-4 py-5 text-sm text-muted-foreground">
                        {brief.sources.calendar === "unavailable"
                          ? "Agenda non lu lors de la préparation."
                          : "Aucune réunion prévue aujourd'hui."}
                      </div>
                    ) : (
                      brief.agenda.map((ev) => (
                        <div key={ev.eventId || `${ev.start}-${ev.title}`} className="flex items-start gap-3 px-4 py-3">
                          <span className="w-12 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground">
                            {ev.allDay ? "Jour" : ev.start || "—"}
                          </span>
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => (ev.threadId ? onOpenConversation(ev.threadId) : onOpenCalendar())}
                              className="truncate text-left text-sm font-medium hover:text-link"
                            >
                              {ev.title}
                            </button>
                            <span className="text-xs text-muted-foreground">
                              {ev.allDay ? "Toute la journée" : `${ev.start}${ev.end ? ` – ${ev.end}` : ""}`}
                              {ev.organizer ? ` · ${ev.organizer}` : ""}
                            </span>
                            {ev.prep && (
                              <span className="mt-0.5 text-xs text-link">À préparer : {ev.prep}</span>
                            )}
                          </div>
                          {ev.joinUrl && (
                            <JoinMeeting meeting={{ url: ev.joinUrl, live: false }} />
                          )}
                        </div>
                      ))
                    )}
                  </GroupList>
                </section>

                {brief.invitations.length > 0 && (
                  <section aria-label="Invitations à trancher" className="flex flex-col gap-2.5">
                    <SectionLabel>
                      Invitations à trancher ({brief.invitations.length})
                    </SectionLabel>
                    <GroupList>
                      {brief.invitations.map((inv) => (
                        <button
                          key={inv.eventId || `${inv.date}-${inv.title}`}
                          type="button"
                          onClick={onOpenCalendar}
                          className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-sm font-medium">{inv.title}</span>
                            <span className="text-xs text-muted-foreground">
                              {inv.date} {inv.start ? `à ${inv.start}` : ""}
                              {inv.organizer ? ` · ${inv.organizer}` : ""}
                            </span>
                          </div>
                          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        </button>
                      ))}
                    </GroupList>
                  </section>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </ScrollArea>
  );
}

function StatTile({
  icon: Icon,
  value,
  label,
  highlight = false,
  onClick,
}: {
  icon: React.ElementType;
  value: number;
  label: string;
  highlight?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring",
        highlight && "border-primary/35"
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-lg font-semibold leading-tight tabular-nums">{value}</span>
        <span className="text-xs text-muted-foreground">{label}</span>
      </span>
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

function MailWaitRow({ mail, onOpen }: { mail: MorningMailItem; onOpen: () => void }) {
  const prio = PRIO_BADGE[mail.priority];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
    >
      <InitialsAvatar name={mail.senderName} className="mt-0.5 size-8" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className={cn("truncate text-sm", !mail.read ? "font-semibold" : "font-medium")}>
            {mail.senderName}
          </span>
          {mail.flagged && <Flag className="size-3 shrink-0 text-warning" aria-label="Suivi actif" />}
          {mail.priority === "urgent" && (
            <Badge variant="outline" className={cn("text-[10px] font-medium", prio.className)}>
              {prio.label}
            </Badge>
          )}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{shortMailTime(mail.received)}</span>
        </div>
        <div className="truncate text-sm text-foreground">{mail.subject}</div>
        <p className="text-xs text-link">{mail.why}</p>
      </div>
    </button>
  );
}
