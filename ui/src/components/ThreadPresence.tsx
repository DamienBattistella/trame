import { useEffect, useMemo, useState } from "react";
import { Plane } from "lucide-react";
import type { GroupMember, Trame } from "@/api";
import type { Presence, WatchEntity } from "@/types";
import { type Away, awayMembers, awayText, nameKey as key } from "@/lib/threadPeople";

/** Ce que Teams sait des personnes d'une conversation : présence par nom (pour les avatars
 *  du fil) et absents du bureau (pour le bandeau au-dessus de la zone de saisie). */
export type ThreadPeople = {
  presenceOf: (name: string) => Presence | null;
  away: Away[];
};

/**
 * Présence des personnes du fil ouvert. Tête-à-tête : celle de l'autre personne, déjà dans la
 * liste. Groupe : les membres lus sur le service de chat (même lecture que le bouton
 * « Personnes », servie par le cache du moteur), relus chaque minute comme la liste.
 */
export function useThreadPeople(trame: Trame, c: WatchEntity): ThreadPeople {
  const [members, setMembers] = useState<GroupMember[]>([]);
  const group = c.surface !== "dm";
  useEffect(() => {
    setMembers([]);
    if (!group) return;
    let alive = true;
    const load = () =>
      trame.threadMembers(c.threadId).then((r) => {
        if (alive && r.ok && r.supported) setMembers(r.members);
      });
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [c.threadId, group]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    if (!group) {
      const other = key(c.displayName);
      return {
        presenceOf: (name: string) => (key(name) === other ? c.presence ?? null : null),
        away: c.presence === "ooo" ? [{ name: c.displayName, note: "" }] : [],
      };
    }
    const byName = new Map(members.filter((m) => !m.unknown).map((m) => [key(m.name), m.presence] as const));
    return { presenceOf: (name: string) => byName.get(key(name)) ?? null, away: awayMembers(members) };
  }, [group, members, c.displayName, c.presence]);
}

export function AwayBanner({ away }: { away: Away[] }) {
  if (!away.length) return null;
  const notes = away.filter((a) => a.note);
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-presence-ooo/30 bg-presence-ooo/5 px-3 py-1.5 text-xs">
      <Plane className="mt-0.5 size-3.5 shrink-0 text-presence-ooo" aria-hidden />
      <div className="min-w-0 flex-1">
        <span>{awayText(away)}</span>
        {notes.map((a) => (
          <p key={a.name} className="truncate text-muted-foreground" title={a.note}>
            {away.length > 1 && <span className="font-medium">{a.name} : </span>}
            {a.note}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Marque « Important » / « Urgent » d'un message, en tête comme dans Teams. */
export function ImportanceTag({ importance }: { importance?: "high" | "urgent" | null }) {
  if (importance !== "high" && importance !== "urgent") return null;
  return (
    <span className="shrink-0 text-xs font-semibold text-destructive uppercase" title={importance === "urgent" ? "Message urgent" : "Message important"}>
      {importance === "urgent" ? "Urgent !" : "Important !"}
    </span>
  );
}
