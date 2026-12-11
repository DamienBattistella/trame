import { useCallback, useEffect, useId, useState } from "react";
import { CalendarClock, FlaskConical, Loader2, RefreshCw, Sun } from "lucide-react";
import type { Trame } from "@/api";
import type { Settings } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { GroupList, InitialsAvatar, PRESENCE, SectionLabel, Segment } from "@/components/kit";
import { cn } from "@/lib/utils";
import {
  categoryShares,
  clock,
  duration,
  reachSentence,
  sortReach,
  timelineBox,
  type DayCategory,
  type MyDaySummary,
  type ReachPerson,
} from "@/lib/labs";

type Labs = Settings["labs"];

/** Réglages › Labs : des essais désactivés par défaut, chacun avec son interrupteur et, une
 *  fois activé, ce qu'il montre. Désactiver un essai efface ses données côté moteur. */
export function LabsSettings({ trame, value, onChange }: { trame: Trame; value: Labs; onChange: (patch: Partial<Labs>) => void }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-3 rounded-2xl border border-dashed px-4 py-3 text-xs text-muted-foreground">
        <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          Des fonctionnalités en test : elles peuvent changer ou disparaître. Les chiffres sont approximatifs : Trame ne voit la
          présence Teams que lorsqu’il tourne, et la présence dit si Teams est ouvert, pas ce que l’on fait. Désactiver un essai
          efface ses données.
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <GroupList>
          <LabRow
            icon={Sun}
            label="Ma journée"
            hint="Synthèse de ta journée à partir de ta propre présence Teams : réunions, plages de concentration, horaires. Rien sur les autres."
            checked={value.myDay}
            onChange={(myDay) => onChange({ myDay })}
          />
        </GroupList>
        {value.myDay && <MyDay trame={trame} />}
      </section>

      <section className="flex flex-col gap-3">
        <GroupList>
          <LabRow
            icon={CalendarClock}
            label="Quand joindre"
            hint="Pour les personnes de tes conversations 1:1 : les heures où elles sont souvent disponibles, en semaine. Une tendance par heure, sans relevé ni date."
            checked={value.reachTimes}
            onChange={(reachTimes) => onChange({ reachTimes })}
          />
        </GroupList>
        {value.reachTimes && <ReachTimes trame={trame} />}
      </section>
    </div>
  );
}

function LabRow({ icon: Icon, label, hint, checked, onChange }: {
  icon: React.ElementType;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <Label htmlFor={id} className="font-medium">{label}</Label>
          <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">Expérimental</Badge>
        </span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** Relit au montage, toutes les minutes, et sur Réessayer. */
function usePolled<T>(read: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>, deps: unknown[]) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const res = await read();
    if (res.ok) {
      setValue(res.value);
      setError(null);
    } else setError(res.error);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  return { value, error, retry: load };
}

function LoadState({ what, error, onRetry }: { what: string; error: string | null; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 px-1 py-3 text-sm text-muted-foreground">
      {error ? (
        <>
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="outline" size="sm" className="rounded-full" onClick={onRetry}>
            <RefreshCw className="size-3.5" /> Réessayer
          </Button>
        </>
      ) : (
        <>
          <Loader2 className="size-4 animate-spin" /> Lecture de {what}…
        </>
      )}
    </div>
  );
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function MyDay({ trame }: { trame: Trame }) {
  const [which, setWhich] = useState<"today" | "yesterday">("today");
  const day = (() => {
    const d = new Date();
    if (which === "yesterday") d.setDate(d.getDate() - 1);
    return isoDay(d);
  })();
  const { value, error, retry } = usePolled<MyDaySummary>(
    async () => {
      const res = await trame.labsMyDay(day);
      return res.ok ? { ok: true, value: res.summary } : res;
    },
    [day, trame.connected],
  );
  return (
    <div className="flex flex-col gap-3 pl-1">
      <div className="flex items-center justify-between gap-3">
        <SectionLabel>Ma journée</SectionLabel>
        <Segment
          label="Jour"
          value={which}
          options={[
            { value: "today", label: "Aujourd’hui" },
            { value: "yesterday", label: "Hier" },
          ]}
          onChange={setWhich}
        />
      </div>
      {!value ? (
        <LoadState what="ta journée" error={error} onRetry={retry} />
      ) : value.observedSeconds < 60 ? (
        <p className="px-1 text-sm text-muted-foreground">
          Rien d’observé pour ce jour. Trame note ta présence tant qu’il tourne et que l’essai est activé.
        </p>
      ) : (
        <MyDayBody s={value} />
      )}
    </div>
  );
}

const CATEGORY: Record<DayCategory, { label: string; className: string }> = {
  meeting: { label: "Réunions et appels", className: "bg-presence-busy" },
  working: { label: "Disponible, occupé", className: "bg-presence-available" },
  pause: { label: "Absent", className: "bg-presence-away" },
  offline: { label: "Hors ligne", className: "bg-presence-offline" },
};

const TONE_BG = {
  available: "bg-presence-available",
  busy: "bg-presence-busy",
  away: "bg-presence-away",
  ooo: "bg-presence-ooo",
  offline: "bg-presence-offline",
} as const;

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-2xl border bg-card px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
      {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
    </div>
  );
}

function MyDayBody({ s }: { s: MyDaySummary }) {
  const shares = categoryShares(s.byCategory);
  const focusTotal = s.focus.reduce((n, f) => n + f.seconds, 0);
  const hours = [8, 10, 12, 14, 16, 18];
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Horaires" value={s.firstAt && s.lastAt ? `${clock(s.firstAt)} – ${clock(s.lastAt)}` : "—"} sub="Première et dernière présence" />
        <Stat
          label="Réunions et appels"
          value={duration(s.meetings.seconds)}
          sub={`${s.meetings.count} ${s.meetings.count > 1 ? "plages" : "plage"}`}
        />
        <Stat
          label="Concentration"
          value={duration(focusTotal)}
          sub={s.focus.length ? s.focus.map((f) => `${clock(f.start)}–${clock(f.end)}`).join(", ") : "Aucune plage de 30 min sans réunion"}
        />
        <Stat label="Temps observé" value={duration(s.observedSeconds)} sub="Pendant que Trame tournait" />
      </div>

      <div className="flex flex-col gap-1.5 rounded-2xl border bg-card px-4 py-3">
        <div className="relative h-6 overflow-hidden rounded-md bg-muted" role="img" aria-label="Frise de la journée, de 7 h à 20 h">
          {s.timeline.map((t, i) => {
            const box = timelineBox(t.start, t.end);
            if (!box) return null;
            return (
              <span
                key={i}
                className={cn("absolute inset-y-0", TONE_BG[PRESENCE[t.presence].tone])}
                style={{ left: `${box.left}%`, width: `${box.width}%` }}
                title={`${clock(t.start)} – ${clock(t.end)} : ${PRESENCE[t.presence].label}`}
              />
            );
          })}
        </div>
        <div className="relative h-4 text-[10px] text-muted-foreground tabular-nums">
          {hours.map((h) => (
            <span key={h} className="absolute -translate-x-1/2" style={{ left: `${((h - 7) / 13) * 100}%` }}>
              {h} h
            </span>
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
          {(Object.keys(CATEGORY) as DayCategory[]).map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              <span className={cn("size-2 rounded-full", CATEGORY[k].className)} aria-hidden />
              {CATEGORY[k].label} <span className="tabular-nums">{shares[k]} %</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ReachTimes({ trame }: { trame: Trame }) {
  const { value, error, retry } = usePolled<ReachPerson[]>(
    async () => {
      const res = await trame.labsReachTimes();
      return res.ok ? { ok: true, value: res.people } : res;
    },
    [trame.connected],
  );
  return (
    <div className="flex flex-col gap-3 pl-1">
      <SectionLabel>Quand joindre</SectionLabel>
      {!value ? (
        <LoadState what="les tendances" error={error} onRetry={retry} />
      ) : !value.length ? (
        <p className="px-1 text-sm text-muted-foreground">
          Pas encore de tendance. Il faut quelques heures d’observation en semaine, Trame ouvert.
        </p>
      ) : (
        <ReachList people={sortReach(value)} />
      )}
    </div>
  );
}

const HOURS = Array.from({ length: 13 }, (_, i) => 7 + i);

function ReachList({ people }: { people: ReachPerson[] }) {
  return (
    <GroupList>
      <div className="flex items-center gap-3 px-4 pt-2.5 pb-1 text-[10px] text-muted-foreground">
        <span className="min-w-0 flex-1" />
        <div className="grid w-[16.25rem] shrink-0 grid-cols-13 gap-0.5 tabular-nums" aria-hidden>
          {HOURS.map((h) => (
            <span key={h} className="text-center">{h % 2 ? "" : h}</span>
          ))}
        </div>
      </div>
      {people.map((p) => (
        <div key={p.threadId} className="flex items-center gap-3 px-4 py-2.5">
          <InitialsAvatar name={p.name} className="size-8" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{p.name}</span>
            <span className="truncate text-xs text-muted-foreground">{reachSentence(p)}</span>
          </div>
          <div className="grid w-[16.25rem] shrink-0 grid-cols-13 gap-0.5" role="img" aria-label={`${p.name} : ${reachSentence(p)}`}>
            {HOURS.map((h) => {
              const ratio = p.hours.find((x) => x.hour === h)?.ratio ?? null;
              return (
                <span
                  key={h}
                  className={cn("h-5 rounded-sm", ratio === null ? "bg-muted" : "bg-presence-available")}
                  style={ratio === null ? undefined : { opacity: 0.15 + 0.85 * ratio }}
                  title={ratio === null ? `${h} h : pas assez d’observations` : `${h} h : disponible ${Math.round(ratio * 100)} % du temps`}
                />
              );
            })}
          </div>
        </div>
      ))}
    </GroupList>
  );
}
