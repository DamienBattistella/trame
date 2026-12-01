import { useState } from "react";
import { FileText, X } from "lucide-react";
import { ImageViewer } from "@/components/ImageViewer";
import { humanSize, isPendingImage, previewUrl } from "@/lib/attachments";
import type { PendingFile } from "@/types";

/** Pièces jointes prêtes à partir, sous la zone de saisie : une image (capture collée,
 *  photo déposée) se voit en vignette, agrandie au clic ; un autre fichier garde sa puce. */
export function PendingFiles({ files, disabled, onRemove }: { files: PendingFile[]; disabled?: boolean; onRemove: (id: string) => void }) {
  const [zoom, setZoom] = useState<PendingFile | null>(null);
  if (!files.length) return null;
  const remove = (f: PendingFile, className: string) => (
    <button
      type="button"
      aria-label={`Retirer ${f.name}`}
      title={`Retirer ${f.name}`}
      disabled={disabled}
      className={className}
      onClick={() => onRemove(f.id)}
    >
      <X className="size-3.5" />
    </button>
  );
  return (
    <>
      <ul aria-label="Pièces jointes" data-testid="pending-files" className="flex flex-wrap items-end gap-1.5 px-2.5 pb-1">
        {files.map((f) =>
          isPendingImage(f) ? (
            <li key={f.id} className="relative" data-testid="pending-image">
              <button
                type="button"
                title={`${f.name} · ${humanSize(f.size)} : agrandir`}
                aria-label={`Agrandir ${f.name}`}
                className="block overflow-hidden rounded-lg border bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                onClick={() => setZoom(f)}
              >
                <img src={previewUrl(f)} alt={`Aperçu de ${f.name}`} className="h-20 w-auto max-w-48 min-w-12 object-cover" />
              </button>
              {remove(
                f,
                "absolute top-1 right-1 rounded-full border bg-background/90 p-1 text-muted-foreground shadow-xs hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
              )}
            </li>
          ) : (
            <li key={f.id} className="flex max-w-64 items-center gap-1.5 rounded-full border bg-muted/50 py-0.5 pr-0.5 pl-2.5 text-xs">
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate" title={f.name}>{f.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{humanSize(f.size)}</span>
              {remove(
                f,
                "rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
              )}
            </li>
          )
        )}
      </ul>
      <ImageViewer
        open={zoom !== null}
        onOpenChange={(open) => !open && setZoom(null)}
        src={zoom ? previewUrl(zoom) : null}
        width={0}
        height={0}
        alt={zoom ? `Aperçu de ${zoom.name}` : ""}
      />
    </>
  );
}
