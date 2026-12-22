import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  Brain,
  Check,
  Eraser,
  FileText,
  FileWarning,
  FolderSync,
  GraduationCap,
  Loader2,
  MessageCircle,
  MessageSquareText,
  PenLine,
  RotateCcw,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { GroupList, SectionLabel, Segment } from "@/components/kit";
import { SoulInsight } from "@/components/SoulInsight";
import { MarkdownEditor } from "@/components/MarkdownEditor";
import { analyzeSoul, Quality } from "@/lib/soulInsight";
import {
  diffLines,
  foldDiff,
  SoulDetails,
  SoulEvent,
  SoulSection,
  SoulSignal,
  SoulSource,
  SoulVersion,
  soulTimeline,
} from "@/lib/persona";
import { cn } from "@/lib/utils";
import { Trame } from "@/api";

type View = "read" | "history" | "edit";
const VIEWS = [
  { value: "read", label: "Persona" },
  { value: "history", label: "Historique" },
  { value: "edit", label: "Éditer" },
] as const;

const QUALITY: Record<Quality, { label: string; className: string }> = {
  complet: { label: "Complet", className: "bg-success/15 text-success" },
  correct: { label: "Correct", className: "bg-link/10 text-link" },
  "a-completer": {
    label: "À compléter",
    className: "bg-warning/15 text-warning",
  },
};
const SOURCE: Record<SoulSource, { label: string; icon: typeof PenLine }> = {
  initial: { label: "Version de départ", icon: FileText },
  manuel: { label: "Persona édité", icon: PenLine },
  appris: { label: "Leçon appliquée", icon: GraduationCap },
  restauré: { label: "Version restaurée", icon: RotateCcw },
  assistant: { label: "Écrit avec l'assistant", icon: MessageCircle },
  externe: { label: "Modifié hors de Trame", icon: FileWarning },
};
const KIND: Record<SoulSignal["kind"], { label: string; className: string }> = {
  corrigé: { label: "Corrigé", className: "bg-link/10 text-link" },
  accepté: { label: "Validé", className: "bg-success/15 text-success" },
  rejeté: { label: "Écarté", className: "bg-muted text-muted-foreground" },
  écrit: { label: "Écrit", className: "bg-primary/15 text-link" },
};

const when = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("fr-FR", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
};
const hour = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
};
/** « il y a 5 min », « hier », « 12 nov. » : assez pour situer, sans calcul. */
const ago = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 24 * 60) return `il y a ${Math.round(min / 60)} h`;
  if (min < 48 * 60) return "hier";
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
};
const dayKey = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === yesterday.toDateString()) return "Hier";
  return d.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
};
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** Réglages › Persona : le SOUL.md lu par Trame, ce qu'il en apprend tout seul, et tout ce qui lui arrive. */
export function SoulSettings({ trame }: { trame: Trame }) {
  const [details, setDetails] = useState<SoulDetails | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<View>("read");

  const load = async () => {
    const res = await trame.getSoulDetails();
    if (res.ok) {
      setDetails(res.details);
      setError("");
    } else setError(res.error);
  };
  useEffect(() => {
    load();
  }, [trame.connected]);
  // Une leçon tirée en arrière-plan apparaît sans recharger la page.
  useEffect(() => {
    if (!trame.connected || view === "edit") return;
    const id = window.setInterval(load, details?.learning.running ? 3000 : 30000);
    return () => window.clearInterval(id);
  }, [trame.connected, view, details?.learning.running]);

  if (!details)
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        {error || (
          <>
            <Loader2 className="size-4 animate-spin" /> Lecture du SOUL.md…
          </>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-6">
      <Overview
        trame={trame}
        details={details}
        view={view}
        onView={setView}
        onChange={setDetails}
      />
      {view === "read" && <Sections details={details} />}
      {view === "history" && (
        <Timeline trame={trame} details={details} onChange={setDetails} />
      )}
      {view === "edit" && (
        <Editor
          trame={trame}
          initial={details.content}
          onSaved={async () => {
            await load();
            setView("read");
          }}
          onCancel={() => setView("read")}
        />
      )}
    </div>
  );
}

function Overview({
  trame,
  details,
  view,
  onView,
  onChange,
}: {
  trame: Trame;
  details: SoulDetails;
  view: View;
  onView: (v: View) => void;
  onChange: (d: SoulDetails) => void;
}) {
  const { score, quality, aspects } = useMemo(
    () => analyzeSoul(details.content),
    [details.content],
  );
  const q = QUALITY[quality];
  const rules = details.sections.reduce((n, s) => n + s.rules, 0);
  const learned = details.sections.find((s) => s.learned)?.rules ?? 0;
  return (
    <GroupList>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <FileText className="size-4 text-muted-foreground" />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">
            {details.title || "SOUL.md"}
          </div>
          <div className="text-xs text-muted-foreground tabular-nums">
            {plural(rules, "consigne")}
            {learned > 0 && ` dont ${learned} apprise${learned > 1 ? "s" : ""}`}
            {!details.custom && " · persona livré par défaut"}
          </div>
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums",
            q.className,
          )}
        >
          {q.label} · {score}/{aspects.length}
        </span>
        <div className="ml-auto">
          <Segment<View>
            label="Affichage du persona"
            value={view}
            onChange={onView}
            options={VIEWS}
          />
        </div>
      </div>
      <LearningStatus trame={trame} details={details} onChange={onChange} />
      <BackupStatus trame={trame} details={details} onChange={onChange} />
    </GroupList>
  );
}

type Act = (
  run: () => ReturnType<Trame["getSoulDetails"]>,
  done?: string,
) => Promise<boolean>;

function useAct(onChange: (d: SoulDetails) => void): [boolean, Act] {
  const [busy, setBusy] = useState(false);
  const act: Act = async (run, done) => {
    setBusy(true);
    const res = await run();
    setBusy(false);
    if (!res.ok) {
      toast.error("Persona", { description: res.error });
      return false;
    }
    onChange(res.details);
    if (done) toast.success(done);
    return true;
  };
  return [busy, act];
}

/** Une ligne d'état : l'apprentissage tourne seul, on voit où il en est. */
function LearningStatus({
  trame,
  details,
  onChange,
}: {
  trame: Trame;
  details: SoulDetails;
  onChange: (d: SoulDetails) => void;
}) {
  const l = details.learning;
  const [busy, act] = useAct(onChange);
  const progress = Math.min(1, l.informative / Math.max(1, l.every));
  const last = details.journal.find((j) => j.kind === "leçon");
  const line = !l.enabled
    ? "En pause : Trame n'observe plus tes réponses."
    : l.running
      ? "Leçon en cours…"
      : l.informative === 0
        ? "Corrige, écarte ou écris tes réponses : Trame en tire ses leçons tout seul."
        : `${l.informative}/${l.every} échanges avant la prochaine leçon, au plus tard sous ${l.learnAfterHours} h.`;
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-full",
          l.enabled ? "bg-primary/15 text-link" : "bg-muted text-muted-foreground",
        )}
      >
        {l.running ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Brain className="size-4" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">Apprentissage automatique</span>
          {last && (
            <span className="text-xs text-muted-foreground">
              dernière leçon {ago(last.at)}
            </span>
          )}
        </div>
        <span className="text-xs text-muted-foreground">{line}</span>
        {l.enabled && (
          <div className="h-1 max-w-sm overflow-hidden rounded-full bg-muted">
            <motion.div
              className="h-full rounded-full bg-primary"
              initial={false}
              animate={{ width: `${(l.running ? 1 : progress) * 100}%` }}
            />
          </div>
        )}
      </div>
      <Switch
        aria-label="Apprentissage automatique"
        checked={l.enabled}
        disabled={busy}
        onCheckedChange={(enabled) =>
          act(() => trame.setSoulLearning({ enabled }))
        }
      />
    </div>
  );
}

/** La copie de secours du SOUL.md, hors du dossier de Trame. */
function BackupStatus({
  trame,
  details,
  onChange,
}: {
  trame: Trame;
  details: SoulDetails;
  onChange: (d: SoulDetails) => void;
}) {
  const b = details.backup;
  const [busy, act] = useAct(onChange);
  const [editing, setEditing] = useState(false);
  const [dir, setDir] = useState(b.dir);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const save = async (value: string) => {
    if (await act(() => trame.setSoulBackup({ dir: value }), "Copie de secours déplacée"))
      setEditing(false);
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-center gap-3">
        <span
          className={cn(
            "grid size-8 shrink-0 place-items-center rounded-full",
            b.error
              ? "bg-warning/15 text-warning"
              : b.enabled
                ? "bg-success/15 text-success"
                : "bg-muted text-muted-foreground",
          )}
        >
          {b.error ? (
            <TriangleAlert className="size-4" />
          ) : (
            <FolderSync className="size-4" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium">Copie de secours</span>
            {b.enabled && !b.error && b.lastAt && (
              <span className="text-xs text-muted-foreground">
                à jour {ago(b.lastAt)}
              </span>
            )}
          </div>
          <span
            className={cn(
              "truncate text-xs",
              b.error ? "text-warning" : "text-muted-foreground",
            )}
            title={b.dir}
          >
            {!b.enabled
              ? "Désactivée : seul l'historique de Trame garde tes versions."
              : b.error
                ? `Impossible d'écrire dans ${b.dir} : ${b.error}`
                : `${b.dir} · chaque version, hors de Trame`}
          </span>
        </div>
        {b.enabled && !editing && (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            onClick={() => {
              setDir(b.dir);
              setEditing(true);
            }}
          >
            Changer
          </Button>
        )}
        <Switch
          aria-label="Copie de secours"
          checked={b.enabled}
          disabled={busy}
          onCheckedChange={(enabled) =>
            act(() => trame.setSoulBackup({ enabled }))
          }
        />
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-center gap-2 pl-11"
          onSubmit={(e) => {
            e.preventDefault();
            save(dir);
          }}
        >
          <Input
            ref={input}
            aria-label="Dossier de la copie de secours"
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            className="h-8 min-w-0 flex-1 text-sm"
          />
          {b.custom && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="rounded-full"
              disabled={busy}
              onClick={() => save("")}
            >
              Dossier par défaut
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-full"
            onClick={() => setEditing(false)}
          >
            Annuler
          </Button>
          <Button
            type="submit"
            size="sm"
            className="rounded-full"
            disabled={busy || !dir.trim() || dir === b.dir}
          >
            {busy && <Loader2 className="size-4 animate-spin" />} Enregistrer
          </Button>
        </form>
      )}
    </div>
  );
}

/** **gras** du Markdown, sans interpréter le reste. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*\*[^*]+\*\*)/)
        .map((part, i) =>
          /^\*\*[^*]+\*\*$/.test(part) ? (
            <strong key={i}>{part.slice(2, -2)}</strong>
          ) : (
            part
          ),
        )}
    </>
  );
}

type Block = { kind: "rule" | "quote" | "note" | "text"; text: string };

/** Puces, citations et paragraphes ; une ligne coupée à la main continue le bloc précédent. */
function blocks(body: string): Block[] {
  const out: Block[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) {
      out.push({ kind: "text", text: "" });
      continue;
    }
    const prev = out[out.length - 1];
    if (/^[-*+]\s+/.test(line))
      out.push({ kind: "rule", text: line.replace(/^[-*+]\s+/, "") });
    else if (line.startsWith(">"))
      out.push({ kind: "quote", text: line.replace(/^>\s?/, "") });
    else if (/^_.*_$/.test(line))
      out.push({ kind: "note", text: line.slice(1, -1) });
    else if (prev && prev.text && prev.kind !== "note") prev.text += " " + line;
    else out.push({ kind: "text", text: line });
  }
  return out.filter((b) => b.text);
}

function Body({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      {blocks(text).map((b, i) =>
        b.kind === "rule" ? (
          <div key={i} className="flex gap-2">
            <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
            <span>
              <Inline text={b.text} />
            </span>
          </div>
        ) : b.kind === "quote" ? (
          <div
            key={i}
            className="border-l-2 border-primary/40 pl-3 text-muted-foreground italic"
          >
            {b.text}
          </div>
        ) : b.kind === "note" ? (
          <div key={i} className="text-xs text-muted-foreground">
            {b.text}
          </div>
        ) : (
          <p key={i}>
            <Inline text={b.text} />
          </p>
        ),
      )}
    </div>
  );
}

/** Ce que Trame lit : ce qu'il a appris d'abord (avec les règles de la dernière leçon), puis tes sections. */
function Sections({ details }: { details: SoulDetails }) {
  const learned = details.sections.find((s) => s.learned);
  const others = details.sections.filter((s) => !s.learned);
  const lastLesson = details.journal.find((j) => j.kind === "leçon");
  const fresh = new Set(lastLesson?.added ?? []);
  const rules = (learned?.body ?? "")
    .split("\n")
    .filter((x) => /^\s*[-*+]\s+\S/.test(x))
    .map((x) => x.replace(/^\s*[-*+]\s+/, "").trim());
  return (
    <div className="flex flex-col gap-6">
      <div>
        <SectionLabel>Appris de tes conversations</SectionLabel>
        <div className="rounded-2xl border border-primary/40 bg-primary/5 px-4 py-3">
          {rules.length ? (
            <ul className="flex flex-col gap-1.5 text-sm">
              {rules.map((r, i) => (
                <li key={i} className="flex items-start gap-2">
                  <GraduationCap className="mt-0.5 size-3.5 shrink-0 text-link" />
                  <span className="flex-1">
                    <Inline text={r} />
                  </span>
                  {fresh.has(r) && (
                    <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-link">
                      Nouveau
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              Rien encore. Chaque fois que tu corriges, écartes ou écris une
              réponse, Trame le note ; il en tire ici des règles tout seul.
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Tenu à jour par Trame. Tes sections ci-dessous priment et ne sont
            jamais réécrites.
          </p>
        </div>
      </div>
      <div>
        <SectionLabel>Écrit par toi</SectionLabel>
        <div className="grid gap-3 lg:grid-cols-2">
          {others.map((s, i) => (
            <motion.div
              key={`${s.heading}-${i}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.03 * i }}
              className="rounded-2xl border bg-card px-4 py-3"
            >
              <SectionHead section={s} />
              {s.body ? (
                <Body text={s.body} />
              ) : (
                <span className="text-sm text-muted-foreground">Vide</span>
              )}
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SectionHead({ section: s }: { section: SoulSection }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span className="text-sm font-medium">{s.heading || "Introduction"}</span>
      <span className="ml-auto text-xs text-muted-foreground tabular-nums">
        {[
          s.rules && plural(s.rules, "consigne"),
          s.examples && plural(s.examples, "exemple"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </div>
  );
}

/** Tout ce qui arrive au persona, jour par jour : échanges observés, leçons, versions. */
function Timeline({
  trame,
  details,
  onChange,
}: {
  trame: Trame;
  details: SoulDetails;
  onChange: (d: SoulDetails) => void;
}) {
  const events = useMemo(() => soulTimeline(details), [details]);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, act] = useAct(onChange);
  const version = details.history.find((v) => v.id === selected) ?? null;
  const days: [string, SoulEvent[]][] = [];
  for (const e of events) {
    const key = dayKey(e.at);
    const last = days[days.length - 1];
    if (last && last[0] === key) last[1].push(e);
    else days.push([key, [e]]);
  }
  const before = (id: string) => {
    const i = details.history.findIndex((v) => v.id === id);
    return i >= 0 ? details.history[i + 1] : undefined;
  };
  const undo = (id: string) => {
    const previous = before(id);
    if (previous)
      act(
        () => trame.restoreSoulVersion(previous.id),
        "Leçon annulée, elle reste dans l'historique",
      );
  };

  if (!events.length)
    return (
      <span className="text-sm text-muted-foreground">
        Rien encore : l'historique se remplit dès que tu réponds dans Teams.
      </span>
    );

  return (
    <div
      className={cn(
        "grid gap-4",
        version && "lg:grid-cols-[minmax(20rem,28rem)_1fr]",
      )}
    >
      <div className="flex flex-col gap-4 self-start">
        {days.map(([day, list]) => (
          <div key={day}>
            <SectionLabel>
              <span className="first-letter:uppercase">{day}</span>
            </SectionLabel>
            <GroupList>
              {list.map((e, i) => (
                <EventRow
                  key={`${e.type}-${e.at}-${i}`}
                  event={e}
                  current={details.history[0]?.id}
                  selected={selected}
                  busy={busy}
                  onSelect={(id) => setSelected(id === selected ? null : id)}
                  onUndo={undo}
                />
              ))}
            </GroupList>
          </div>
        ))}
        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className="flex-1">
            Gardé sur ce poste : {plural(details.learning.total, "échange")}{" "}
            observé{details.learning.total > 1 ? "s" : ""},{" "}
            {plural(details.history.length, "version")}.
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            disabled={busy || details.learning.total === 0}
            onClick={() =>
              act(trame.forgetSoulSignals, "Échanges observés oubliés")
            }
          >
            <Eraser className="size-4" /> Oublier les échanges
          </Button>
        </div>
      </div>
      {version && (
        <VersionDiff
          trame={trame}
          details={details}
          version={version}
          onChange={(d) => {
            onChange(d);
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

function EventRow({
  event: e,
  current,
  selected,
  busy,
  onSelect,
  onUndo,
}: {
  event: SoulEvent;
  current: string | undefined;
  selected: string | null;
  busy: boolean;
  onSelect: (versionId: string) => void;
  onUndo: (versionId: string) => void;
}) {
  if (e.type === "signal") {
    const s = e.signal;
    const k = KIND[s.kind];
    return (
      <div className="flex gap-3 px-4 py-2.5">
        <MessageSquareText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className={cn("rounded-full px-2 py-0.5 font-medium", k.className)}>
              {k.label}
            </span>
            <span className="truncate">{s.conversation}</span>
            <span className="ml-auto shrink-0 tabular-nums">{hour(e.at)}</span>
          </div>
          {s.kind === "corrigé" ? (
            <div className="text-sm">
              <span className="text-muted-foreground line-through">
                {s.proposal}
              </span>{" "}
              <span>{s.final}</span>
            </div>
          ) : (
            <div
              className={cn(
                "text-sm",
                s.kind === "rejeté" && "text-muted-foreground line-through",
              )}
            >
              {s.final || s.proposal}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (e.type === "journal") {
    const j = e.entry;
    if (j.kind === "leçon") {
      const isSelected = !!j.version && selected === j.version;
      return (
        <div
          className={cn(
            "flex gap-3 bg-primary/5 px-4 py-3",
            isSelected && "bg-primary/10",
          )}
        >
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/15 text-link">
            <GraduationCap className="size-3.5" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">
                Leçon tirée de {plural(j.signals ?? 0, "échange")}
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {hour(e.at)}
              </span>
            </div>
            <ul className="flex flex-col gap-1 text-sm">
              {(j.added ?? []).map((r) => (
                <li key={`+${r}`} className="flex gap-2">
                  <span className="font-medium text-success">+</span>
                  <span>{r}</span>
                </li>
              ))}
              {(j.removed ?? []).map((r) => (
                <li key={`-${r}`} className="flex gap-2 text-muted-foreground">
                  <span className="font-medium text-destructive">−</span>
                  <span className="line-through">{r}</span>
                </li>
              ))}
            </ul>
            {j.version && (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 rounded-full px-2.5 text-xs"
                  onClick={() => onSelect(j.version!)}
                >
                  {isSelected ? "Masquer la version" : "Voir la version"}
                </Button>
                {j.version === current && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 rounded-full px-2.5 text-xs"
                    disabled={busy}
                    onClick={() => onUndo(j.version!)}
                  >
                    <Undo2 className="size-3.5" /> Annuler cette leçon
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      );
    }
    const warn = j.kind !== "rien";
    return (
      <div className="flex gap-3 px-4 py-2.5">
        {warn ? (
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        ) : (
          <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="text-sm">
              {j.kind === "rien"
                ? "Rien de nouveau à retenir"
                : j.kind === "reporté"
                  ? "Leçon reportée, retentée au prochain échange"
                  : "Copie de secours impossible"}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
              {hour(e.at)}
            </span>
          </div>
          {j.kind !== "rien" && j.text && (
            <span className="text-xs text-muted-foreground">{j.text}</span>
          )}
        </div>
      </div>
    );
  }

  const v = e.version;
  const s = SOURCE[v.source] ?? { label: v.source, icon: FileText };
  const Icon = s.icon;
  return (
    <button
      type="button"
      onClick={() => onSelect(v.id)}
      className={cn(
        "flex w-full gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/60",
        selected === v.id && "bg-muted",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          v.source === "externe" ? "text-warning" : "text-muted-foreground",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className="text-sm">{s.label}</span>
          {e.current && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              actuelle
            </span>
          )}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            {hour(e.at)}
          </span>
        </div>
        {v.note && (
          <span className="text-xs text-muted-foreground">{v.note}</span>
        )}
      </div>
    </button>
  );
}

/** Ce qu'une version a changé par rapport à la précédente ; restaurable si ce n'est pas l'actuelle. */
function VersionDiff({
  trame,
  details,
  version,
  onChange,
}: {
  trame: Trame;
  details: SoulDetails;
  version: SoulVersion;
  onChange: (d: SoulDetails) => void;
}) {
  const [pair, setPair] = useState<[string, string] | null>(null);
  const [busy, act] = useAct(onChange);
  const index = details.history.findIndex((v) => v.id === version.id);
  const previous = details.history[index + 1];
  const current = index === 0;

  useEffect(() => {
    setPair(null);
    const read = (id: string | undefined) =>
      id
        ? trame.getSoulVersion(id).then((r) => (r.ok ? r.content : ""))
        : Promise.resolve("");
    Promise.all([read(previous?.id), read(version.id)]).then(([a, b]) =>
      setPair([a, b]),
    );
  }, [version.id, previous?.id]);

  const diff = useMemo(
    () => (pair === null ? [] : diffLines(pair[0], pair[1])),
    [pair],
  );
  const changes = diff.filter((d) => d.kind !== "same").length;
  const content = pair;

  return (
    <GroupList className="order-first self-start lg:sticky lg:top-0 lg:order-none">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <span className="text-sm font-medium">Version du {when(version.at)}</span>
        <span className="text-xs text-muted-foreground">
          {current ? "actuelle · " : ""}
          {!previous
            ? "première version gardée"
            : content === null
              ? ""
              : changes
                ? `${plural(changes, "ligne")} changée${changes > 1 ? "s" : ""} par rapport à la précédente`
                : "aucun changement"}
        </span>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto rounded-full"
          disabled={busy || current}
          onClick={() =>
            act(
              () => trame.restoreSoulVersion(version.id),
              "Version restaurée, l'actuelle reste dans l'historique",
            )
          }
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RotateCcw className="size-4" />
          )}{" "}
          Restaurer
        </Button>
      </div>
      {previous && changes > 0 && (
        <div className="px-4 py-1.5 text-xs text-muted-foreground">
          <span className="text-destructive line-through">barré</span> : retiré
          par cette version ·{" "}
          <span className="text-success underline">souligné</span> : ajouté par
          cette version
        </div>
      )}
      <div className="max-h-[calc(100dvh-20rem)] overflow-auto px-4 py-3 font-mono text-compact leading-relaxed">
        {content === null ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : (
          foldDiff(diff).map((d, i) =>
            d.kind === "skip" ? (
              <div key={i} className="my-1 font-sans text-xs text-muted-foreground">
                … {plural(d.count, "ligne")} identique{d.count > 1 ? "s" : ""}
              </div>
            ) : (
              <div
                key={i}
                className={cn(
                  "whitespace-pre-wrap",
                  d.kind === "del" && "bg-destructive/10 text-destructive line-through",
                  d.kind === "add" && "bg-success/10 text-success underline",
                )}
              >
                {d.text || " "}
              </div>
            ),
          )
        )}
      </div>
    </GroupList>
  );
}

function Editor({
  trame,
  initial,
  onSaved,
  onCancel,
}: {
  trame: Trame;
  initial: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const dirty = text !== initial;
  const save = async () => {
    setBusy(true);
    const res = await trame.uploadSoul("SOUL.md", text);
    setBusy(false);
    if (!res.ok)
      return toast.error("Persona non enregistré", { description: res.error });
    toast.success("Persona enregistré, version précédente conservée");
    onSaved();
  };
  return (
    <div className="flex flex-col gap-4">
      <GroupList>
        <div className="flex items-center gap-2 px-4 py-2.5">
          <PenLine className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">SOUL.md</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {text.split("\n").length} lignes
          </span>
        </div>
        <MarkdownEditor
          label="Contenu du SOUL.md"
          value={text}
          onChange={setText}
          onSave={() => {
            if (!busy && dirty && text.trim()) save();
          }}
          className="h-[clamp(16rem,calc(100dvh-22rem),48rem)]"
        />
        <div className="flex items-center gap-2 px-4 py-2.5">
          <span className="text-xs text-muted-foreground">
            Ctrl+S enregistre. Chaque enregistrement garde la version
            précédente dans l'historique.
          </span>
          <div className="ml-auto flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full"
              onClick={onCancel}
            >
              Annuler
            </Button>
            <Button
              size="sm"
              className="rounded-full"
              disabled={busy || !dirty || !text.trim()}
              onClick={save}
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Enregistrer
            </Button>
          </div>
        </div>
      </GroupList>
      <SoulInsight trame={trame} content={text} />
    </div>
  );
}
