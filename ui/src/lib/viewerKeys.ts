// Touches de la visionneuse d'image. Pur (aucun import) : testé par ui/tests/viewerKeys.test.ts.

/** Ce que demande une touche sans Ctrl ni Alt. Les chiffres se lisent aussi par le code de la
 *  touche : en AZERTY, la rangée du haut donne « & » et « à », pas « 1 » et « 0 ». */
export function viewerKey(e: { key: string; code?: string }): "in" | "out" | "fit" | "actual" | null {
  if (e.key === "+" || e.key === "=") return "in";
  if (e.key === "-" || e.key === "_") return "out";
  if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") return "fit";
  if (e.key === "1" || e.code === "Digit1" || e.code === "Numpad1") return "actual";
  return null;
}
