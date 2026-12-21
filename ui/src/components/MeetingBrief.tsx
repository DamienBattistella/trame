// Fiche avant réunion (#469), la même dans Calendrier (« Préparer ») et dans Réunions (réunion à
// venir) : actions restées ouvertes, décisions, sujets à aborder et participants, repris du
// dernier compte-rendu de la série. Ce que le modèle déduit porte la marque « Déduit ».
// Lecture seule : rien n'est écrit dans Teams ni dans GitHub.
import { useEffect, useState } from "react";
import { FileText, ListChecks, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { Chip } from "@/components/Chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openExternal } from "@/desktop";
import {
  briefIsEmpty, emptyView, loaded, prepareDone, prepareFailed, startPrepare, targetKey,
  type BriefItem, type BriefTarget, type BriefView, type MeetingBrief as Brief,
} from "@/lib/meetingBrief";
import { cn } from "@/lib/utils";

// Gardées le temps de la session : rouvrir l'événement montre la fiche sans attendre.
const views = new Map<string, BriefView>();

const shortDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
};
const timeOf = (iso: string) => (iso.length >= 16 ? iso.slice(11, 16) : "");

export function MeetingBrief({ trame, target }: { trame: Trame; target: BriefTarget }) {
  const key = targetKey(target);
  const [view, setView] = useState<BriefView>(() => views.get(key) ?? { ...emptyView(), state: "loading" });
  const [enabled, setEnabled] = useState(true);
  const put = (next: (v: BriefView) => BriefView) =>
    setView((v) => {
      const out = next(v);
      views.set(key, out);
      return out;
    });

  useEffect(() => {
    let live = true;
    setView(views.get(key) ?? { ...emptyView(), state: "loading" });
    void trame.meetingBrief(target).then((res) => {
      if (!live) return;
      if (res.ok) setEnabled(res.enabled);
      put((v) => loaded(v, res.ok ? res.brief : null));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const prepare = async () => {
    put(startPrepare);
    const res = await trame.prepareMeetingBrief(target);
    if (res.ok) {
      put((v) => prepareDone(v, res.brief));
    } else {
      put((v) => prepareFailed(v, res.error));
      toast.error("Préparation impossible", { description: `${res.error} La fiche d'avant est conservée.` });
    }
  };

  if (!enabled) return null;
  const { brief, state } = view;
  const preparing = state === "preparing";
  return (
    <section aria-label="Fiche avant réunion" className="flex flex-col gap-2">
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex-1">Fiche de la série</span>
        {brief && !preparing && (
          <button type="button" onClick={() => void prepare()} className="inline-flex items-center gap-1 rounded-sm text-xs text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            <ListChecks className="size-3" /> Préparer à nouveau
          </button>
        )}
      </span>
      {state === "loading" ? (
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Lecture de la fiche…
        </span>
      ) : !brief && !preparing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Chip icon={<ListChecks className="size-3.5" />} onClick={() => void prepare()}>
            Préparer la fiche
          </Chip>
          <span className="text-xs text-pretty text-muted-foreground">Actions, décisions et sujets du dernier compte-rendu de la série.</span>
        </div>
      ) : null}
      {preparing && (
        <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Préparation de la fiche…
        </span>
      )}
      {brief && <BriefBody trame={trame} brief={brief} dim={preparing} />}
      {view.error && !preparing && <span role="alert" className="text-xs text-pretty text-destructive">{view.error}</span>}
    </section>
  );
}

function BriefBody({ trame, brief: b, dim }: { trame: Trame; brief: Brief; dim: boolean }) {
  const source = b.sources[0];
  return (
    <div className={cn("flex flex-col gap-3 rounded-xl border bg-muted/40 p-3 transition-opacity", dim && "opacity-60")}>
      {b.summary && <p className="text-sm text-pretty">{b.summary}</p>}
      <Items title="Actions ouvertes" items={b.openActions} />
      <Items title="Décisions" items={b.decisions} />
      <Items title="À aborder" items={b.topics} />
      {b.participants.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Participants</span>
          <ul className="flex flex-col gap-0.5">
            {b.participants.slice(0, 8).map((p) => (
              <li key={p.name} className="flex min-w-0 items-baseline gap-2 text-sm">
                <span className="shrink-0">{p.name}</span>
                {(p.role || p.team) && <span className="truncate text-xs text-muted-foreground">{[p.role, p.team].filter(Boolean).join(" · ")}</span>}
              </li>
            ))}
            {b.participants.length > 8 && <li className="text-xs text-muted-foreground">et {b.participants.length - 8} autres</li>}
          </ul>
        </div>
      )}
      {briefIsEmpty(b) && !b.summary && <p className="text-sm text-muted-foreground">Rien à reprendre des réunions précédentes.</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {source ? (
          <button
            type="button"
            onClick={() => {
              if (source.url) void openExternal(source.url);
              else if (source.path) void trame.openTranscript(source.path, false).then((res) => {
                if (!res.ok) toast.error("Fichier non ouvert", { description: res.error });
              });
            }}
            className="inline-flex min-w-0 items-center gap-1 rounded-sm text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <FileText className="size-3 shrink-0" />
            <span className="truncate">
              {source.kind === "report" ? "Compte-rendu" : "Transcription"} du {shortDay(source.date)}
            </span>
          </button>
        ) : (
          <span>Aucun compte-rendu ni transcription d'une réunion précédente.</span>
        )}
        {b.generatedAt && <span className="tabular-nums">· préparée à {timeOf(b.generatedAt)}</span>}
        {b.brain === "local" && b.sources.length > 0 && <span>· reprise telle quelle, sans le modèle</span>}
      </p>
    </div>
  );
}

function Items({ title, items }: { title: string; items: BriefItem[] }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{title}</span>
      <ul className="flex flex-col gap-1">
        {items.map((i, k) => (
          <li key={k} className="flex items-start gap-2 text-sm">
            <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" />
            <span className={cn("min-w-0 flex-1 text-pretty", i.source === "inferred" && "text-muted-foreground")}>
              {i.owner && <span className="font-medium text-foreground">{i.owner} : </span>}
              {i.text}
              {i.due && <span className="text-muted-foreground"> · {i.due}</span>}
            </span>
            {i.source === "inferred" && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs text-muted-foreground ring-1 ring-border ring-inset outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                    <Sparkles className="size-3" /> Déduit
                  </span>
                </TooltipTrigger>
                <TooltipContent>Déduit par le modèle, pas écrit dans le compte-rendu.</TooltipContent>
              </Tooltip>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
