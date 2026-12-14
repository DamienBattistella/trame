import { useId } from "react";
import { CalendarClock, Sun } from "lucide-react";
import type { Settings } from "@/types";
import { GroupList } from "@/components/kit";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

type Labs = Settings["labs"];

export function LabsSettings({ value, saving, onChange }: {
  value: Labs;
  saving: boolean;
  onChange: (patch: Partial<Labs>) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        « Ma journée » et « Quand joindre » apparaissent dans la page Présence.
        Les désactiver efface les données de présence associées.
      </p>
      <GroupList>
        <LabRow
          icon={Sun}
          label="Matin"
          hint="Affiche dans la barre latérale le résumé du jour et la liste des tâches."
          checked={value.morningBrief}
          disabled={saving}
          onChange={(morningBrief) => onChange({ morningBrief })}
        />
        <LabRow
          icon={Sun}
          label="Ma journée"
          hint="Synthèse de ta propre présence Teams : réunions, plages de concentration et horaires."
          checked={value.myDay}
          disabled={saving}
          onChange={(myDay) => onChange({ myDay })}
        />
        <LabRow
          icon={CalendarClock}
          label="Quand joindre"
          hint="Heures de disponibilité habituelles en semaine pour les personnes de tes conversations individuelles."
          checked={value.reachTimes}
          disabled={saving}
          onChange={(reachTimes) => onChange({ reachTimes })}
        />
      </GroupList>
    </div>
  );
}

function LabRow({ icon: Icon, label, hint, checked, disabled, onChange }: {
  icon: React.ElementType;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Label htmlFor={id} className="font-medium">{label}</Label>
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}
