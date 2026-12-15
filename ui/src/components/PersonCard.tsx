import type * as React from "react";
import { useEffect, useMemo, useState } from "react";
import { BadgedAvatar, InitialsAvatar, PRESENCE, PresenceLabel } from "@/components/kit";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { IconAction } from "@/components/IconAction";
import { indexPeople, personFacts, personOf, type PeopleIndex } from "@/lib/people";
import { cn } from "@/lib/utils";
import type { Trame } from "@/api";
import type { Person, Presence } from "@/types";

/** L'entourage (ENTOURAGE.json exporté d'Orbite), relu à chaque ouverture d'une conversation
 *  pour suivre un import récent. */
export function usePeopleIndex(trame: Trame, threadId: string): { index: PeopleIndex; list: Person[] } {
  const [list, setList] = useState<Person[]>([]);
  useEffect(() => {
    let live = true;
    trame.listPeople().then((r) => live && r.ok && setList(r.list));
    return () => {
      live = false;
    };
  }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  const index = useMemo(() => indexPeople(list), [list]);
  return { index, list };
}

/** Avatar d'une personne : au survol ou au focus, sa fiche d'entourage (rôle, équipe,
 *  rattachement, ton, note) et sa présence Teams. */
export function PersonAvatar({
  name,
  presence,
  className,
  people,
  side = "bottom",
}: {
  name: string;
  presence?: Presence | null;
  className?: string;
  people: PeopleIndex;
  side?: "top" | "right" | "bottom" | "left";
}) {
  const person = personOf(people, name);
  return (
    <HoverCard>
      <HoverCardTrigger asChild>
        <BadgedAvatar
          name={name}
          presence={presence}
          className={className}
          tabIndex={0}
          aria-label={`Fiche de ${name}`}
          role="button"
          data-person-card
        />
      </HoverCardTrigger>
      <HoverCardContent side={side} className="w-80">
        <PersonCardBody name={name} presence={presence} person={person} />
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Le nom d'une personne d'un mail (expéditeur, À, Cc) : au clic, sa fiche dans un pop-over,
 * comme dans Outlook (photo, rôle, adresse à copier, fiche d'entourage).
 */
export function PersonPopover({
  name,
  address,
  photo,
  people,
  children,
  className,
}: {
  name: string;
  address?: string;
  photo?: string | null;
  people: PeopleIndex;
  children: React.ReactNode;
  className?: string;
}) {
  const person = personOf(people, name);
  return (
    <Popover>
      <PopoverTrigger
        className={cn("cursor-pointer rounded-sm hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-foreground", className)}
        aria-label={`Fiche de ${name}`}
        data-person-card
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80"
        tabIndex={-1}
        aria-label={`Fiche de ${name}`}
        onOpenAutoFocus={(e) => {
          // La fiche prend le focus, pas le bouton « Copier » : son infobulle ne s'ouvre pas seule.
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <PersonCardBody name={name} person={person} photo={photo} address={address} />
      </PopoverContent>
    </Popover>
  );
}

function CopyAddress({ address }: { address: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Adresse non copiée", { description: "Le presse-papiers a refusé." });
    }
  };
  return (
    <IconAction label="Copier l'adresse" size="sm" onClick={() => void copy()}>
      {done ? <Check className="text-success" /> : <Copy />}
    </IconAction>
  );
}

function PersonCardBody({
  name,
  presence,
  person,
  photo,
  address,
}: {
  name: string;
  presence?: Presence | null;
  person: Person | null;
  photo?: string | null;
  address?: string;
}) {
  const headline = person ? [person.role, person.team].filter(Boolean).join(" · ") : "";
  const facts = person ? personFacts(person) : [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        {photo ? <BadgedAvatar name={person?.name ?? name} photo={photo} className="size-12 text-base" /> : <InitialsAvatar name={person?.name ?? name} className="size-12 text-base" />}
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-semibold">{person?.name ?? name}</span>
          {headline && <span className="truncate text-sm text-muted-foreground">{headline}</span>}
          {presence && PRESENCE[presence] && <PresenceLabel presence={presence} className="text-xs text-muted-foreground" />}
        </div>
      </div>
      {address && (
        <div className="flex items-center gap-1 border-t pt-3">
          <span className="min-w-0 flex-1 truncate text-sm select-all" title={address}>
            {address}
          </span>
          <CopyAddress address={address} />
        </div>
      )}
      {facts.length > 0 && (
        <dl className="flex flex-col gap-2 border-t pt-3">
          {facts.map((f) => (
            <div key={f.label} className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd className="text-sm break-words whitespace-pre-line">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="text-xs text-muted-foreground">
        {person ? "Source : entourage Orbite" : "Pas dans l'entourage Orbite"}
      </p>
    </div>
  );
}
