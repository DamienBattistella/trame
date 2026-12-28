// Supprimer un événement du calendrier : ce qui est permis, et jusqu'où va le geste dans une série.
import type { CalendarDeleteScope, CalendarEvent } from "@/types";

export const DELETE_SCOPES: { value: CalendarDeleteScope; label: string }[] = [
  { value: "this", label: "Cet événement seulement" },
  { value: "following", label: "Cet événement et les suivants" },
  { value: "all", label: "Toute la série, événements passés compris" },
];

/** Combien de personnes l'annulation préviendra (Google ne donne pas ses invités : 0). */
export const guestCount = (e: CalendarEvent): number => {
  const organizers = e.attendees.filter((a) => a.response === "organizer").length;
  return Math.max(e.attendees.length, e.attendeesTotal) - organizers;
};

/** Pourquoi cet événement ne se supprime pas d'ici ; null s'il se supprime. */
export function deleteRefusal(e: CalendarEvent): string | null {
  if (!e.eventId) return "L'agenda ne donne pas de quoi retrouver cet événement.";
  if (e.source === "google") return null;
  if (e.cancelled) return "Cette réunion est déjà annulée.";
  const guests = guestCount(e) > 0;
  // Sans invité ni réponse, c'est un rendez-vous à moi : Outlook le vérifie encore avant d'écrire.
  if (e.response !== "organizer" && (e.response || guests)) return "Tu n'en es pas l'organisateur : tu peux refuser l'invitation.";
  if (e.ended && guests) return "Cette réunion est terminée. Pour arrêter une série, choisis une occurrence à venir.";
  return null;
}

/** Les événements d'une série de démo que ce geste retire : même titre, à partir de ce jour. */
export const cutFrom = (e: CalendarEvent, scope: CalendarDeleteScope): string | null =>
  scope === "this" || !e.recurring ? null : scope === "all" ? "" : e.date;
