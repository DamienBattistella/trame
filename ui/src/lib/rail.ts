// Rail de navigation : ce qui se montre d'office et ce qui attend dans « Plus », sans React
// (testé par node --test). Le composant AppRail.tsx s'occupe de l'affichage.

/** Les sections de tous les jours, toujours sur le rail. */
export const MAIN_SECTIONS = ["morning", "inbox", "mail", "calendar"] as const;
/** Les autres : dans « Plus », sauf si on les épingle, si on y est ou si elles ont quelque chose à dire. */
export const RAIL_SECTIONS = ["calls", "meetings", "organigram", "presence"] as const;

export type RailSection = (typeof RAIL_SECTIONS)[number];
export type MainSection = (typeof MAIN_SECTIONS)[number];
type Section = MainSection | RailSection;

/** Valeur lue dans config.json : les sections connues, sans doublon, dans l'ordre du rail. */
export const toRailPinned = (v: unknown): RailSection[] => (Array.isArray(v) ? RAIL_SECTIONS.filter((s) => v.includes(s)) : []);

export const togglePinned = (pinned: readonly RailSection[], section: RailSection): RailSection[] =>
  RAIL_SECTIONS.filter((s) => (s === section ? !pinned.includes(s) : pinned.includes(s)));

/**
 * Le rail du moment. `alerts` : les sections qui demandent l'attention (appel manqué ou en cours) ;
 * elles sortent de « Plus » d'elles-mêmes, pour qu'un repli ne cache jamais une alerte.
 */
export function railLayout({ available, active, pinned, alerts }: {
  available: (s: Section) => boolean;
  active: string;
  pinned: readonly RailSection[];
  alerts: readonly RailSection[];
}): { shown: Section[]; more: RailSection[]; secondary: RailSection[] } {
  const secondary = RAIL_SECTIONS.filter(available);
  const out = (s: RailSection) => pinned.includes(s) || alerts.includes(s) || s === active;
  return {
    shown: [...MAIN_SECTIONS.filter(available), ...secondary.filter(out)],
    more: secondary.filter((s) => !out(s)),
    secondary,
  };
}
