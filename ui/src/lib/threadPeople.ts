import type { GroupMember } from "@/api";

export type Away = { name: string; note: string };

/** Personnes absentes du bureau (hors toi), d'après les membres lus dans Teams. */
export function awayMembers(members: GroupMember[]): Away[] {
  return members
    .filter((m) => !m.me && !m.unknown && (m.ooo || m.presence === "ooo"))
    .map((m) => ({ name: m.name, note: m.note }));
}

/** « Estelle Guillard et Sébastien Hug sont absent·es du bureau », comme le bandeau de Teams. */
export function awayText(away: { name: string }[]): string {
  const names = away.map((a) => a.name);
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} est absent·e du bureau`;
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} autres personnes`] : names;
  return `${shown.slice(0, -1).join(", ")} et ${shown[shown.length - 1]} sont absent·es du bureau`;
}

/** Clé de nom pour relier l'auteur d'un message à un membre (casse et forme Unicode ignorées). */
export const nameKey = (name: string) => name.normalize("NFC").trim().toLocaleLowerCase("fr");
