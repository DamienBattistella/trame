import type { Settings } from "../types";

type PresencePreferences = Pick<Settings["ui"], "presenceCalendar" | "presenceIdleMinutes">;
export type PendingPresencePreferences = Partial<PresencePreferences>;

export function displayedPresencePreferences(
  saved: PresencePreferences,
  pending: PendingPresencePreferences | null,
): PresencePreferences {
  return {
    presenceCalendar: pending?.presenceCalendar ?? saved.presenceCalendar,
    presenceIdleMinutes: pending?.presenceIdleMinutes ?? saved.presenceIdleMinutes,
  };
}
