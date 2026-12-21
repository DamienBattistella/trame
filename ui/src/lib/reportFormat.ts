// Consigne de format des comptes-rendus (Réglages › GitHub) : ce qu'on enregistre quand
// l'utilisateur quitte le champ. Logique pure, testée dans tests/reportFormat.test.ts.

/** Même plafond que le moteur (`settings.REPORT_FORMAT_MAX`). */
export const REPORT_FORMAT_MAX = 2000;

export const REPORT_FORMAT_EXAMPLE =
  "Commence par les décisions, puis un tableau des actions avec responsable et échéance. Contexte en trois puces au plus.";

/** La consigne à enregistrer, ou null quand rien ne change (espaces autour compris). */
export function reportFormatChange(draft: string, saved: string): string | null {
  const next = draft.trim().slice(0, REPORT_FORMAT_MAX);
  return next === saved.trim() ? null : next;
}
