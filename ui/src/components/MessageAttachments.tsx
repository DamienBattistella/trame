import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, File, FileArchive, FileCode, FileSpreadsheet, FileText, Film, ImageIcon, Link2, LoaderCircle, Play, Presentation, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/IconAction";
import { ImageViewer } from "@/components/ImageViewer";
import { MoreMenu } from "@/components/MoreMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openExternal } from "@/desktop";
import { browserUrl, fileKind, isImageFile, type FileFamily } from "@/lib/attachments";
import { cn } from "@/lib/utils";
import type { Result } from "@/api";
import type { FileLink, ReceivedFile, ReceivedImage } from "@/types";

/** `quiet` : sans geste, la conversation n'est jamais ouverte dans Teams pour obtenir le lien. */
type LinkFile = (file: ReceivedFile, quiet?: boolean) => Promise<Result<{ link: FileLink }>>;

/** Pièces jointes reçues dans un message : images, collées ou jointes en fichier (aperçu,
 *  agrandi au clic), vidéos (lues
 *  ici, ou téléchargées) et fichiers (téléchargés, ou ouverts dans le navigateur par leur
 *  lien SharePoint/OneDrive ; sans lien, dans Teams). */
export function MessageAttachments({
  files = [],
  images = [],
  sender,
  onOpenTeams,
  onFileLink,
  sentPreview,
}: {
  files?: ReceivedFile[];
  images?: ReceivedImage[];
  sender: string;
  onOpenTeams: () => void;
  /** Résout le lien de partage d'un fichier en téléchargement direct. */
  onFileLink?: LinkFile;
  /** Tes propres messages : l'image envoyée d'ici sous ce nom, déjà en mémoire. */
  sentPreview?: (name: string) => string | null;
}) {
  const [zoom, setZoom] = useState<ReceivedImage | null>(null);
  if (!files.length && !images.length) return null;
  return (
    <div className="flex flex-col gap-1.5 whitespace-normal">
      {images.map((img, i) =>
        img.data ? (
          <button
            key={i}
            type="button"
            className="block w-fit max-w-full overflow-hidden rounded-lg border bg-background/40"
            title="Agrandir l'image"
            onClick={() => setZoom(img)}
          >
            <img
              src={img.data}
              alt={`Image envoyée par ${sender}`}
              width={img.width || undefined}
              height={img.height || undefined}
              className="max-h-64 w-auto max-w-full object-contain"
            />
          </button>
        ) : (
          <AttachmentChip key={i} icon={<ImageIcon className="size-4" />} label="Image" hint="Voir dans Teams" onClick={onOpenTeams} />
        )
      )}
      {files.map((f, i) =>
        f.kind === "video" && f.url && onFileLink ? (
          <VideoAttachment key={`${f.name}-${i}`} file={f} sender={sender} onFileLink={onFileLink} />
        ) : isImageFile(f.name) && onFileLink && (f.url || sentPreview?.(f.name)) ? (
          <ImageAttachment key={`${f.name}-${i}`} file={f} sender={sender} onFileLink={onFileLink} local={sentPreview?.(f.name) ?? null} />
        ) : (
          <FileAttachment key={`${f.name}-${i}`} file={f} onFileLink={onFileLink} onOpenTeams={onOpenTeams} />
        )
      )}
      <ImageViewer
        open={zoom !== null}
        onOpenChange={(open) => !open && setZoom(null)}
        src={zoom?.data ?? null}
        width={zoom?.width ?? 0}
        height={zoom?.height ?? 0}
        alt={`Image envoyée par ${sender}`}
      />
    </div>
  );
}

function AttachmentChip({ icon, label, hint, onClick }: { icon: React.ReactNode; label: string; hint: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={hint}
      className={cn(
        "flex max-w-full items-center gap-2 rounded-lg border bg-background/60 px-2.5 py-1.5 text-left text-sm",
        "hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      )}
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
      <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-label={hint} />
    </button>
  );
}

const FAMILY_ICON: Record<FileFamily, { Icon: LucideIcon; tone: string }> = {
  document: { Icon: FileText, tone: "text-blue-600 dark:text-blue-400" },
  sheet: { Icon: FileSpreadsheet, tone: "text-emerald-600 dark:text-emerald-400" },
  slides: { Icon: Presentation, tone: "text-orange-600 dark:text-orange-400" },
  pdf: { Icon: FileText, tone: "text-red-600 dark:text-red-400" },
  code: { Icon: FileCode, tone: "text-sky-600 dark:text-sky-400" },
  archive: { Icon: FileArchive, tone: "text-amber-600 dark:text-amber-400" },
  other: { Icon: File, tone: "text-muted-foreground" },
};

/** L'adresse signée sert le fichier en pièce jointe : le navigateur l'enregistre tout de suite. */
async function saveFile(name: string, link: FileLink) {
  await openExternal(link.url);
  toast.success("Téléchargement lancé", { description: `${name} s'enregistre dans le dossier Téléchargements de ton navigateur.` });
}

/** Document partagé : son type, son nom, et comme dans Teams de quoi le télécharger, l'ouvrir ou
 *  copier son lien. Un clic l'ouvre dans le navigateur quand SharePoint sait le montrer, sinon le
 *  télécharge. Sans lien (tout juste envoyé d'ici), il s'ouvre dans Teams. */
function FileAttachment({ file, onFileLink, onOpenTeams }: { file: ReceivedFile; onFileLink?: LinkFile; onOpenTeams: () => void }) {
  const [busy, setBusy] = useState(false);
  const { family, label, viewable } = fileKind(file.name);
  const { Icon, tone } = FAMILY_ICON[family];
  const canDownload = Boolean(file.url && onFileLink);

  const download = async () => {
    if (!onFileLink || busy) return;
    setBusy(true);
    const res = await onFileLink(file);
    setBusy(false);
    if (res.ok) await saveFile(file.name, res.link);
    else toast.error("Téléchargement impossible", { description: res.error, action: { label: "Ouvrir dans Teams", onClick: onOpenTeams } });
  };
  const openInBrowser = () => void openExternal(browserUrl(file));
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(browserUrl(file));
      toast.success("Lien copié");
    } catch {
      toast.error("Copie impossible", { description: "Le presse-papiers n'est pas accessible." });
    }
  };
  const [hint, open] = !file.url
    ? ["Ouvrir dans Teams", onOpenTeams]
    : viewable || !canDownload
      ? ["Ouvrir dans le navigateur", openInBrowser]
      : ["Télécharger", () => void download()];

  return (
    <div className="flex w-full max-w-md items-center gap-1 rounded-lg border bg-background/60 pr-1.5 text-sm" data-testid="file-attachment">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={open}
            aria-label={`${hint} : ${file.name}`}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-2 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-md bg-muted", tone)}>
              <Icon className="size-5" aria-hidden />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-semibold">{file.name}</span>
              <span className="truncate text-xs text-muted-foreground" aria-live="polite">{busy ? "Préparation du téléchargement…" : label}</span>
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-72 break-words">{`${hint} : ${file.name}`}</TooltipContent>
      </Tooltip>
      {canDownload && (
        <IconAction label="Télécharger" onClick={() => void download()} disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Download />}
        </IconAction>
      )}
      {file.url && (
        <MoreMenu>
          <DropdownMenuItem onSelect={() => void copyLink()}>
            <Link2 className="size-4" /> Copier le lien
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openInBrowser}>
            <ExternalLink className="size-4" /> Ouvrir dans le navigateur
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenTeams}>
            <ExternalLink className="size-4" /> Ouvrir dans Teams
          </DropdownMenuItem>
        </MoreMenu>
      )}
    </div>
  );
}

// SharePoint signe le téléchargement pour environ une heure : au-delà, on le redemande.
const LINK_TTL_MS = 50 * 60 * 1000;

// Aperçus déjà résolus, par lien de partage : un fil relu ou remonté ne redemande rien.
const imageLinks = new Map<string, { link: FileLink; at: number }>();
const freshImage = (url: string) => {
  const hit = imageLinks.get(url);
  return hit && Date.now() - hit.at < LINK_TTL_MS ? hit.link : null;
};

/** Image jointe en fichier (capture collée, photo déposée) : montrée en aperçu comme dans
 *  Teams, agrandie au clic, avec son nom et son lien comme les autres fichiers. L'aperçu est
 *  résolu quand le message arrive à l'écran, sans jamais ouvrir la conversation dans Teams ;
 *  s'il ne vient pas, il reste la puce au nom du fichier, qui le demande au clic. */
function ImageAttachment({ file, sender, onFileLink, local = null }: { file: ReceivedFile; sender: string; onFileLink: LinkFile; local?: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  // Une image que tu viens d'envoyer d'ici s'affiche tout de suite, sans attendre son lien.
  const [src, setSrc] = useState<string | null>(() => freshImage(file.url)?.url ?? local ?? null);
  const shown = useRef(src);
  shown.current = src;
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(false);
  const alt = `Image ${file.name} envoyée par ${sender}`;

  const load = async (quiet: boolean): Promise<boolean> => {
    if (!file.url) return false;
    const res = await onFileLink(file, quiet);
    if (!res.ok) return false;
    imageLinks.set(file.url, { link: res.link, at: Date.now() });
    setSrc(res.link.url);
    return true;
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const el = box.current;
    if (src || !el || !file.url) return;
    let live = true;
    let timer: number | null = null;
    // D'office : une tentative, puis deux autres espacées (le lien d'un fichier à peine
    // envoyé, ou la session Teams, peuvent ne pas être prêts). Ensuite la puce reste, sans boucle.
    const attempt = async (left: number[]) => {
      // Obtenue entre-temps (clic sur la puce) : plus rien à redemander.
      if (!live || shown.current) return;
      const ok = await loadRef.current(true);
      if (ok || !live || !left.length) return;
      timer = window.setTimeout(() => void attempt(left.slice(1)), left[0]);
    };
    const start = () => void attempt([4000, 20000]);
    let seen: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "undefined") start();
    else {
      seen = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          seen?.disconnect();
          start();
        },
        { rootMargin: "200px" }
      );
      seen.observe(el);
    }
    return () => {
      live = false;
      seen?.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.url]);

  // Au clic sur la puce : cette fois Trame peut ouvrir la conversation dans Teams pour
  // obtenir l'image ; sinon le fichier s'ouvre dans le navigateur, comme avant.
  const ask = async () => {
    setBusy(true);
    const ok = await load(false);
    setBusy(false);
    if (!ok && file.url) await openExternal(browserUrl(file));
  };

  return (
    <div ref={box} className="flex max-w-full flex-col gap-1" data-testid="image-attachment">
      {src ? (
        <>
          <button
            type="button"
            className="block w-fit max-w-full overflow-hidden rounded-lg border bg-background/40"
            title="Agrandir l'image"
            onClick={() => setZoom(true)}
          >
            <img
              src={src}
              alt={alt}
              className="max-h-64 w-auto max-w-full object-contain"
              onError={() => {
                imageLinks.delete(file.url);
                // Lien signé périmé : l'image envoyée d'ici reste affichable.
                setSrc(local && src !== local ? local : null);
              }}
            />
          </button>
          {file.url ? (
            <button
              type="button"
              onClick={() => openExternal(browserUrl(file))}
              title="Ouvrir dans le navigateur"
              className="flex w-fit max-w-full items-center gap-1.5 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <span className="min-w-0 truncate">{file.name}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden />
            </button>
          ) : (
            <span className="max-w-full truncate text-xs text-muted-foreground">{file.name}</span>
          )}
          <ImageViewer open={zoom} onOpenChange={setZoom} src={src} width={0} height={0} alt={alt} />
        </>
      ) : (
        <AttachmentChip
          icon={busy ? <LoaderCircle className="size-4 animate-spin" /> : <ImageIcon className="size-4" />}
          label={file.name}
          hint="Afficher l'image"
          onClick={() => !busy && void ask()}
        />
      )}
    </div>
  );
}

/** Vidéo reçue : lue dans Trame (lecteur intégré) ou téléchargée directement, sans passer
 *  par la page SharePoint. Le lien de partage est résolu à la demande, jamais d'office. */
function VideoAttachment({ file, sender, onFileLink }: { file: ReceivedFile; sender: string; onFileLink: LinkFile }) {
  const cached = useRef<{ link: FileLink; at: number } | null>(null);
  const [busy, setBusy] = useState<"play" | "download" | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resolve = async (): Promise<FileLink | null> => {
    if (cached.current && Date.now() - cached.current.at < LINK_TTL_MS) return cached.current.link;
    const res = await onFileLink(file);
    if (!res.ok) {
      setError(res.error);
      return null;
    }
    cached.current = { link: res.link, at: Date.now() };
    return res.link;
  };
  const play = async () => {
    setBusy("play");
    setError(null);
    const link = await resolve();
    setBusy(null);
    if (link) setSrc(link.url);
  };
  const download = async () => {
    setBusy("download");
    setError(null);
    const link = await resolve();
    setBusy(null);
    if (!link) return;
    await saveFile(file.name, link);
  };

  return (
    <div className="flex max-w-full flex-col gap-1.5 rounded-lg border bg-background/60 p-2 text-sm" data-testid="video-attachment">
      {src ? (
        <video
          src={src}
          controls
          autoPlay
          preload="metadata"
          aria-label={`Vidéo ${file.name} envoyée par ${sender}`}
          className="max-h-80 w-full max-w-xl rounded-md bg-black"
          onError={() => {
            setSrc(null);
            cached.current = null;
            setError("Lecture impossible ici : télécharge la vidéo ou ouvre-la dans le navigateur.");
          }}
        />
      ) : (
        <button
          type="button"
          onClick={play}
          disabled={busy !== null}
          title="Lire la vidéo dans Trame"
          className={cn(
            "group/video relative flex aspect-video w-full max-w-xl items-center justify-center rounded-md bg-black/80 text-white",
            "hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-wait"
          )}
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-white/15 transition-transform group-hover/video:scale-105">
            {busy === "play" ? <LoaderCircle className="size-6 animate-spin" aria-hidden /> : <Play className="size-6 translate-x-0.5" aria-hidden />}
          </span>
          <span className="sr-only">Lire {file.name}</span>
        </button>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <Film className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <button
          type="button"
          onClick={download}
          disabled={busy !== null}
          title="Télécharger la vidéo"
          aria-label={`Télécharger ${file.name}`}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-wait"
        >
          {busy === "download" ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Download className="size-4" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={() => openExternal(browserUrl(file))}
          title="Ouvrir dans le navigateur"
          aria-label={`Ouvrir ${file.name} dans le navigateur`}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <ExternalLink className="size-4" aria-hidden />
        </button>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}
