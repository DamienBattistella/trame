import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bug, Check, ExternalLink, EyeOff, ImagePlus, Lightbulb, Loader2, MessageCircleQuestion, Square, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Kbd } from "@/components/ui/kbd";
import { Segment } from "@/components/kit";
import { openExternal } from "@/desktop";
import { cn } from "@/lib/utils";
import type { Trame } from "@/api";
import {
  FEEDBACK_EVENT,
  captureScreen,
  draftFeedback,
  fileToJpeg,
  flatten,
  isFeedbackKey,
  myFeedback,
  publishFeedback,
  recentError,
  type DraftResult,
  type FeedbackKind,
  type FeedbackOpen,
  type Mark,
  type MyReport,
} from "@/lib/feedback";

const MAX_IMAGES = 4;

/**
 * Une image du signalement : la capture de l'écran (masquée par défaut, la version brute prise
 * seulement si on la demande) ou une image ajoutée. undefined : en cours ; null : impossible.
 */
type Shot = { id: number; screen: boolean; masked?: string | null; raw?: string | null; mask: boolean; marks: Mark[] };
const shotSrc = (s: Shot) => (s.screen && s.mask ? s.masked : s.raw);

type Step = "compose" | "drafting" | "review" | "publishing" | "done";
type Tool = "frame" | "hide";

const KINDS = [
  { value: "bug", label: "Bug" },
  { value: "idea", label: "Idée" },
  { value: "unknown", label: "Je ne sais pas" },
] as const;

let nextId = 1;

/** Après le prochain affichage et l'animation d'ouverture du panneau. */
const afterPaint = () =>
  new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200))));

/**
 * Signaler un bug ou une idée, de n'importe où : Ctrl+Maj+S, le rail, la palette, le menu de
 * la zone de notification ou le bouton « Signaler » d'une erreur. L'écran est capturé pendant
 * que le panneau s'ouvre (il n'en fait pas partie), contenus masqués ; l'utilisateur dit ce qui ne va pas avec ses mots, le cerveau
 * rédige l'issue, l'utilisateur la relit et l'envoie sur le dépôt de Trame.
 */
export function FeedbackDialog({ trame, screen }: { trame: Trame; screen: string }) {
  const live = trame.connected;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"new" | "mine">("new");
  const [step, setStep] = useState<Step>("compose");
  const [shots, setShots] = useState<Shot[]>([]);
  const [current, setCurrent] = useState(0);
  const [tool, setTool] = useState<Tool>("frame");
  const [kind, setKind] = useState<FeedbackKind>("unknown");
  const [remark, setRemark] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<DraftResult | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [diag, setDiag] = useState("");
  const [withDiag, setWithDiag] = useState(true);
  const [duplicate, setDuplicate] = useState<number | null>(null);
  const [other, setOther] = useState("");
  const [answered, setAnswered] = useState<{ question: string; answer: string }[]>([]);
  const [failure, setFailure] = useState("");
  const [sent, setSent] = useState<{ number: number; url: string; comment: boolean } | null>(null);
  const capture = useRef<Promise<unknown>>(Promise.resolve());
  const openRef = useRef(open);
  openRef.current = open;
  const screenRef = useRef(screen);
  screenRef.current = screen;

  const start = useCallback(async (detail: FeedbackOpen = {}) => {
    if (openRef.current) return;
    const id = nextId++;
    setShots([{ id, screen: true, mask: true, marks: [] }]);
    // La capture occupe le navigateur une à quelques secondes : elle part une fois le panneau
    // affiché, pour qu'il s'ouvre aussitôt (il est hors de #root, donc absent de la capture).
    capture.current = afterPaint().then(() =>
      captureScreen(true).then((masked) => setShots((all) => all.map((x) => (x.id === id ? { ...x, masked } : x))))
    );
    setCurrent(0);
    setTool("frame");
    setKind("unknown");
    setRemark("");
    setError(detail.error ?? recentError());
    setResult(null);
    setAnswered([]);
    setDuplicate(null);
    setFailure("");
    setSent(null);
    setStep("compose");
    setTab("new");
    setOpen(true);
  }, []);

  useEffect(() => {
    const onAsk = (e: Event) => void start((e as CustomEvent<FeedbackOpen>).detail ?? {});
    const onKey = (e: KeyboardEvent) => {
      if (!isFeedbackKey(e)) return;
      e.preventDefault();
      void start();
    };
    window.addEventListener(FEEDBACK_EVENT, onAsk);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(FEEDBACK_EVENT, onAsk);
      window.removeEventListener("keydown", onKey);
    };
  }, [start]);

  const addFiles = async (files: Iterable<File>) => {
    for (const f of files) {
      if (!f.type.startsWith("image/")) continue;
      try {
        const raw = await fileToJpeg(f);
        setShots((s) => {
          if (s.length >= MAX_IMAGES) return s;
          setCurrent(s.length);
          return [...s, { id: nextId++, screen: false, raw, mask: false, marks: [] }];
        });
      } catch {
        toast.error("Image illisible", { description: "Seules les images (PNG, JPEG…) peuvent être jointes." });
      }
    }
  };

  const patchShot = (i: number, patch: Partial<Shot>) => setShots((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  /** Démasquer : la version brute n'est capturée qu'à la demande. */
  const setMask = (i: number, mask: boolean) => {
    const target = shots[i];
    patchShot(i, { mask });
    if (mask || !target || target.raw !== undefined) return;
    capture.current = captureScreen(false).then((raw) =>
      setShots((all) => all.map((x) => (x.id === target.id ? { ...x, raw } : x)))
    );
  };

  const runDraft = async (answers: { question: string; answer: string }[]) => {
    setFailure("");
    setStep("drafting");
    await capture.current;
    const ready = await new Promise<Shot[]>((r) => setShots((s) => (r(s), s)));
    const flat = await Promise.all(
      ready.flatMap((s) => {
        const src = shotSrc(s);
        return src ? [flatten(src, s.marks)] : [];
      })
    );
    setImages(flat);
    const res = await draftFeedback(live, { kind, remark, screen: screenRef.current, error, images: flat, answers });
    if (!res.ok) {
      setFailure(res.error);
      setStep(result ? "review" : "compose");
      return;
    }
    setResult(res);
    setAnswered(answers);
    setTitle(res.draft.title);
    setBody(res.draft.body);
    setDiag(res.diagnostics);
    setDuplicate(null);
    setOther("");
    setStep("review");
  };

  const answer = (a: string) => {
    const q = result?.draft.question;
    if (!q || !a.trim()) return;
    void runDraft([{ question: q.text, answer: a.trim() }]);
  };

  const publish = async () => {
    if (!result) return;
    setFailure("");
    setStep("publishing");
    const res = await publishFeedback(live, {
      kind: result.draft.kind,
      title: title.trim(),
      body,
      area: result.draft.area,
      remark,
      diagnostics: withDiag ? diag : "",
      images,
      duplicate_of: duplicate,
    });
    if (!res.ok) {
      setFailure(res.error);
      setStep("review");
      return;
    }
    setSent(res);
    setStep("done");
  };

  const shot = shots[current];
  const busy = step === "drafting" || step === "publishing";

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      <DialogContent
        className="max-h-[calc(100dvh-3rem)] overflow-y-auto sm:max-w-4xl"
        onPaste={(e) => {
          if (step !== "compose") return;
          const files = Array.from(e.clipboardData.files);
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Signaler un problème ou une idée</DialogTitle>
          <DialogDescription>
            Montre et dis-le avec tes mots : l'agent de Trame rédige l'issue, tu la relis avant qu'elle parte sur GitHub.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "new" | "mine")}>
          <TabsList>
            <TabsTrigger value="new">Nouveau signalement</TabsTrigger>
            <TabsTrigger value="mine">Mes signalements</TabsTrigger>
          </TabsList>

          <TabsContent value="new" className="mt-3">
            {failure && (
              <p role="alert" className="mb-3 flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {failure}
              </p>
            )}

            {(step === "compose" || step === "drafting") && (
              <div className="grid gap-5 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
                <section aria-label="Captures" className="flex min-w-0 flex-col gap-2">
                  {shot && shotSrc(shot) ? (
                    <AnnotatedImage
                      src={shotSrc(shot)!}
                      marks={shot.marks}
                      tool={tool}
                      onMarks={(marks) => patchShot(current, { marks })}
                    />
                  ) : shot && shotSrc(shot) === undefined ? (
                    <div role="status" className="grid aspect-video place-items-center rounded-lg border bg-muted text-sm text-muted-foreground">
                      <span className="flex items-center gap-2">
                        <Loader2 className="size-4 animate-spin" /> Capture de l'écran, contenus masqués…
                      </span>
                    </div>
                  ) : (
                    <EmptyShot onFiles={addFiles} />
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ToolButton active={tool === "frame"} onClick={() => setTool("frame")} icon={Square} label="Encadrer" />
                    <ToolButton active={tool === "hide"} onClick={() => setTool("hide")} icon={EyeOff} label="Cacher" />
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!shot?.marks.length}
                      onClick={() => shot && patchShot(current, { marks: shot.marks.slice(0, -1) })}
                    >
                      <Undo2 className="size-4" /> Annuler
                    </Button>
                    <div className="flex-1" />
                    {shot?.screen && (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Switch checked={shot.mask} onCheckedChange={(mask) => setMask(current, mask)} aria-label="Masquer les contenus" />
                        Contenus masqués
                      </label>
                    )}
                  </div>
                  {shot?.screen && (
                    <p className="text-xs text-muted-foreground">
                      {shot.mask
                        ? "Messages, noms et photos sont grisés : le dépôt de Trame est public. Démasque seulement un écran sans rien de personnel."
                        : "Contenus visibles : tout ce qui est à l'écran partira sur un dépôt public. Cache ce qui est personnel."}
                    </p>
                  )}
                  <ShotStrip shots={shots} current={current} onPick={setCurrent} onRemove={(i) => {
                    setShots((s) => s.filter((_, j) => j !== i));
                    setCurrent((c) => Math.max(0, Math.min(c, shots.length - 2)));
                  }} onFiles={addFiles} />
                </section>

                <section aria-label="Ta remarque" className="flex min-w-0 flex-col gap-3">
                  <Segment label="Type de signalement" value={kind} onChange={setKind} options={KINDS} fill />
                  <Textarea
                    autoFocus
                    value={remark}
                    onChange={(e) => setRemark(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && step === "compose") {
                        e.preventDefault();
                        void runDraft([]);
                      }
                    }}
                    rows={6}
                    maxLength={4000}
                    placeholder={
                      kind === "idea"
                        ? "Ce qui te manque, et à quoi ça te servirait"
                        : "Ce que tu faisais, ce qui s'est passé, ce que tu attendais"
                    }
                    aria-label="Ce qui ne va pas, avec tes mots"
                  />
                  {error && (
                    <div className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">Erreur jointe : </span>
                        {error}
                      </span>
                      <button type="button" aria-label="Ne pas joindre l'erreur" onClick={() => setError("")} className="text-muted-foreground hover:text-foreground">
                        <X className="size-3.5" />
                      </button>
                    </div>
                  )}
                  <p className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
                    Diagnostic joint : version, pilote, cerveau, santé et dernières erreurs du journal, sans le texte des messages. Tu le relis avant l'envoi.
                  </p>
                  <div className="mt-auto flex items-center justify-end gap-2">
                    <span className="hidden items-center gap-0.5 text-xs text-muted-foreground sm:flex">
                      <Kbd>Ctrl</Kbd>+<Kbd>Entrée</Kbd>
                    </span>
                    <Button onClick={() => void runDraft([])} disabled={step === "drafting" || (!remark.trim() && !shots.some((x) => shotSrc(x) !== null))}>
                      {step === "drafting" ? <><Loader2 className="size-4 animate-spin" /> L'agent rédige…</> : "Rédiger l'issue"}
                    </Button>
                  </div>
                </section>
              </div>
            )}

            {(step === "review" || step === "publishing") && result && (
              <Review
                result={result}
                title={title}
                setTitle={setTitle}
                body={body}
                setBody={setBody}
                diag={diag}
                setDiag={setDiag}
                withDiag={withDiag}
                setWithDiag={setWithDiag}
                images={images}
                duplicate={duplicate}
                setDuplicate={setDuplicate}
                answered={answered.length > 0}
                other={other}
                setOther={setOther}
                onAnswer={answer}
                publishing={step === "publishing"}
                onBack={() => setStep("compose")}
                onPublish={() => void publish()}
              />
            )}

            {step === "done" && sent && (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <span className="grid size-12 place-items-center rounded-full bg-success/15 text-success">
                  <Check className="size-6" strokeWidth={3} />
                </span>
                <p className="text-lg font-semibold">{sent.comment ? `Ajouté à l'issue #${sent.number}` : `Issue #${sent.number} créée`}</p>
                <p className="max-w-md text-sm text-muted-foreground">
                  Merci. Tu suis son avancement dans « Mes signalements » ; la correction arrivera avec une mise à jour de Trame.
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => void openExternal(sent.url)}>
                    <ExternalLink className="size-4" /> Voir sur GitHub
                  </Button>
                  <Button onClick={() => setOpen(false)}>Fermer</Button>
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="mine" className="mt-3">
            <MyReports live={live} active={open && tab === "mine"} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function ToolButton({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: React.ElementType; label: string }) {
  return (
    <Button variant={active ? "secondary" : "ghost"} size="sm" aria-pressed={active} onClick={onClick}>
      <Icon className={cn("size-4", active && "text-link")} /> {label}
    </Button>
  );
}

/** L'image et ses cadres ou caches : on glisse pour en tracer un. */
function AnnotatedImage({ src, marks, tool, onMarks }: { src: string; marks: Mark[]; tool: Tool; onMarks: (m: Mark[]) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Mark | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const span = (a: { x: number; y: number }, b: { x: number; y: number }): Mark => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
    kind: tool,
  });
  return (
    <div
      ref={box}
      data-testid="feedback-shot"
      className="relative cursor-crosshair touch-none select-none overflow-hidden rounded-lg border bg-muted"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        origin.current = at(e);
        setDraft(span(origin.current, origin.current));
      }}
      onPointerMove={(e) => origin.current && setDraft(span(origin.current, at(e)))}
      onPointerUp={(e) => {
        if (!origin.current) return;
        const m = span(origin.current, at(e));
        origin.current = null;
        setDraft(null);
        if (m.w > 0.01 && m.h > 0.01) onMarks([...marks, m]);
      }}
    >
      <img src={src} alt="Capture de l'écran de Trame" draggable={false} className="block w-full" />
      {[...marks, ...(draft ? [draft] : [])].map((m, i) => (
        <span
          key={i}
          aria-hidden
          className={cn("pointer-events-none absolute", m.kind === "hide" ? "bg-neutral-900" : "border-[3px] border-[#e5484d]")}
          style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }}
        />
      ))}
    </div>
  );
}

function EmptyShot({ onFiles }: { onFiles: (f: Iterable<File>) => void }) {
  return (
    <label
      className="grid aspect-video cursor-pointer place-items-center rounded-lg border border-dashed text-center text-sm text-muted-foreground hover:bg-accent"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        onFiles(e.dataTransfer.files);
      }}
    >
      <span className="flex flex-col items-center gap-2 px-6">
        <ImagePlus className="size-6" />
        Pas de capture : colle une image (Ctrl+V), dépose-la ici ou choisis un fichier
      </span>
      <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => e.target.files && onFiles(e.target.files)} />
    </label>
  );
}

function ShotStrip({ shots, current, onPick, onRemove, onFiles }: {
  shots: Shot[];
  current: number;
  onPick: (i: number) => void;
  onRemove: (i: number) => void;
  onFiles: (f: Iterable<File>) => void;
}) {
  if (!shots.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {shots.map((s, i) => (
        <div key={s.id} className="group relative">
          <button
            type="button"
            aria-label={`Capture ${i + 1}`}
            aria-current={i === current ? "true" : undefined}
            onClick={() => onPick(i)}
            className={cn("h-12 w-20 overflow-hidden rounded-md border-2", i === current ? "border-link" : "border-transparent opacity-80 hover:opacity-100")}
          >
            {shotSrc(s) ? <img src={shotSrc(s)!} alt="" className="size-full object-cover" /> : <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />}
          </button>
          <button
            type="button"
            aria-label={`Retirer la capture ${i + 1}`}
            onClick={() => onRemove(i)}
            className="absolute -top-1.5 -right-1.5 hidden size-5 place-items-center rounded-full bg-foreground text-background group-hover:grid"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
      {shots.length < MAX_IMAGES && (
        <label className="grid h-12 w-20 cursor-pointer place-items-center rounded-md border border-dashed text-muted-foreground hover:bg-accent" title="Ajouter une image (ou Ctrl+V)">
          <ImagePlus className="size-4" />
          <span className="sr-only">Ajouter une image</span>
          <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => e.target.files && onFiles(e.target.files)} />
        </label>
      )}
    </div>
  );
}

function Review(p: {
  result: DraftResult;
  title: string;
  setTitle: (v: string) => void;
  body: string;
  setBody: (v: string) => void;
  diag: string;
  setDiag: (v: string) => void;
  withDiag: boolean;
  setWithDiag: (v: boolean) => void;
  images: string[];
  duplicate: number | null;
  setDuplicate: (v: number | null) => void;
  answered: boolean;
  other: string;
  setOther: (v: string) => void;
  onAnswer: (a: string) => void;
  publishing: boolean;
  onBack: () => void;
  onPublish: () => void;
}) {
  const { result } = p;
  const q = p.answered ? null : result.draft.question;
  const Icon = result.draft.kind === "idea" ? Lightbulb : Bug;
  return (
    <div className="flex flex-col gap-4">
      {result.similar.length > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-sm">
          <p className="mb-2 font-medium">Ça ressemble peut-être à :</p>
          <ul className="flex flex-col gap-1.5">
            {result.similar.map((s) => (
              <li key={s.number} className="flex flex-wrap items-center gap-2">
                <button type="button" className="min-w-0 truncate text-left text-link hover:underline" onClick={() => void openExternal(s.url)}>
                  #{s.number} {s.title}
                </button>
                <span className="text-xs text-muted-foreground">{s.state === "open" ? "ouverte" : "fermée"}</span>
                <Button
                  size="sm"
                  variant={p.duplicate === s.number ? "secondary" : "outline"}
                  aria-pressed={p.duplicate === s.number}
                  onClick={() => p.setDuplicate(p.duplicate === s.number ? null : s.number)}
                >
                  {p.duplicate === s.number ? <><Check className="size-3.5" /> Mon cas ira sur #{s.number}</> : `Ajouter mon cas à #${s.number}`}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {q && (
        <div className="rounded-lg bg-muted px-3 py-2.5 text-sm">
          <p className="mb-2 flex items-center gap-2 font-medium">
            <MessageCircleQuestion className="size-4 text-link" /> {q.text}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {q.options.map((o) => (
              <Button key={o} size="sm" variant="outline" disabled={p.publishing} onClick={() => p.onAnswer(o)}>
                {o}
              </Button>
            ))}
            <form
              className="flex min-w-48 flex-1 gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                p.onAnswer(p.other);
              }}
            >
              <Input value={p.other} onChange={(e) => p.setOther(e.target.value)} placeholder="Autre réponse" className="h-8" aria-label="Autre réponse" />
            </form>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">Facultatif : l'issue peut partir telle quelle.</p>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <Input value={p.title} onChange={(e) => p.setTitle(e.target.value)} maxLength={120} aria-label="Titre de l'issue" className="font-medium" />
      </div>
      <Textarea value={p.body} onChange={(e) => p.setBody(e.target.value)} rows={12} aria-label="Contenu de l'issue" className="font-mono text-xs" />
      {p.images.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Captures jointes">
          {p.images.map((src, i) => (
            <img key={i} src={src} alt={`Capture ${i + 1} jointe`} className="h-16 rounded-md border" />
          ))}
        </div>
      )}
      <details className="rounded-lg border px-3 py-2 text-sm">
        <summary className="cursor-pointer select-none">
          <label className="inline-flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <Switch checked={p.withDiag} onCheckedChange={p.setWithDiag} aria-label="Joindre le diagnostic" />
            Joindre le diagnostic
          </label>
        </summary>
        <Textarea value={p.diag} onChange={(e) => p.setDiag(e.target.value)} rows={8} className="mt-2 font-mono text-xs" aria-label="Diagnostic" disabled={!p.withDiag} />
      </details>

      {!result.ghReady && (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm">Connecte GitHub dans Réglages pour envoyer le signalement.</p>
      )}
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" onClick={p.onBack} disabled={p.publishing}>
          Retour
        </Button>
        <Button onClick={p.onPublish} disabled={p.publishing || !result.ghReady || p.title.trim().length < 3 || !p.body.trim()}>
          {p.publishing ? (
            <><Loader2 className="size-4 animate-spin" /> Envoi…</>
          ) : p.duplicate ? (
            `Ajouter à #${p.duplicate}`
          ) : (
            "Créer l'issue sur GitHub"
          )}
        </Button>
      </div>
    </div>
  );
}

const STATUS: Record<MyReport["status"], { label: string; className: string }> = {
  open: { label: "Ouverte", className: "bg-secondary text-muted-foreground" },
  in_progress: { label: "Correctif en cours", className: "bg-link/10 text-link" },
  fixed: { label: "Corrigée", className: "bg-success/15 text-success" },
  closed: { label: "Fermée", className: "bg-secondary text-muted-foreground" },
};

function MyReports({ live, active }: { live: boolean; active: boolean }) {
  const [items, setItems] = useState<MyReport[] | null>(null);
  const [ghReady, setGhReady] = useState(true);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (!active) return;
    let gone = false;
    setFailure("");
    void myFeedback(live).then((res) => {
      if (gone) return;
      if (!res.ok) return setFailure(res.error);
      setItems(res.items);
      setGhReady(res.ghReady);
    });
    return () => {
      gone = true;
    };
  }, [live, active]);
  if (failure) return <p className="py-6 text-center text-sm text-destructive">{failure}</p>;
  if (!items) return <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Chargement…</p>;
  if (!ghReady) return <p className="py-6 text-center text-sm text-muted-foreground">Connecte GitHub dans Réglages pour suivre tes signalements.</p>;
  if (!items.length) return <p className="py-6 text-center text-sm text-muted-foreground">Tes signalements apparaîtront ici, avec leur avancement.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {items.map((it) => {
        const s = STATUS[it.status];
        const Icon = it.kind === "idea" ? Lightbulb : Bug;
        return (
          <li key={it.number} className="flex items-center gap-3 px-3 py-2.5 text-sm">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-label={it.kind === "idea" ? "Idée" : "Bug"} />
            <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => void openExternal(it.url)}>
              <span className="text-muted-foreground">#{it.number}</span> {it.title}
            </button>
            {it.pr && it.status === "in_progress" && (
              <button type="button" className="shrink-0 text-xs text-link hover:underline" onClick={() => void openExternal(it.pr!.url)}>
                PR #{it.pr.number}
              </button>
            )}
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", s.className)}>{s.label}</span>
          </li>
        );
      })}
    </ul>
  );
}
