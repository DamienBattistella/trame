import { useEffect, useMemo, useState } from "react";
import { BadgedAvatar, InitialsAvatar, PRESENCE, PresenceLabel } from "@/components/kit";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { indexPeople, personFacts, personOf, type PeopleIndex } from "@/lib/people";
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

function PersonCardBody({ name, presence, person }: { name: string; presence?: Presence | null; person: Person | null }) {
  const headline = person ? [person.role, person.team].filter(Boolean).join(" · ") : "";
  const facts = person ? personFacts(person) : [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <InitialsAvatar name={person?.name ?? name} className="size-12 text-base" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-semibold">{person?.name ?? name}</span>
          {headline && <span className="truncate text-sm text-muted-foreground">{headline}</span>}
          {presence && PRESENCE[presence] && <PresenceLabel presence={presence} className="text-xs text-muted-foreground" />}
        </div>
      </div>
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
