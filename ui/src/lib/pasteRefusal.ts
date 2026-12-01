import type { ClipboardEvent } from "react";
import { toast } from "sonner";
import { pastedFiles } from "@/lib/attachments";

/** Ctrl+V d'une capture ou d'un fichier dans un champ qui n'envoie que du texte : le dire,
 *  avec quoi faire, plutôt que ne rien faire. Un texte collé reste collé. */
export function refusePastedFiles(e: ClipboardEvent, why: string): void {
  const pasted = pastedFiles(e.clipboardData);
  if (!pasted.length) return;
  e.preventDefault();
  const images = pasted.every((f) => f.type.startsWith("image/"));
  toast.error(images ? "Image non jointe" : "Fichier non joint", { description: why });
}
