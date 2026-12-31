import type { AttachmentLimits, PendingFile, ReceivedFile, ThreadMessage } from "@/types";

/** Limites par défaut, identiques à celles du moteur (backend/attachments.py). */
export const DEFAULT_LIMITS: AttachmentLimits = {
  canAttach: true,
  unsupported: null,
  maxFiles: 3,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 15 * 1024 * 1024,
};

/** Mails par Outlook web (voie B) : l'API d'Outlook prend un fichier joint en un seul envoi,
 *  3 Mo au plus chacun (même plafond que le moteur, OutlookMailBridge.MAIL_FILE_MAX). */
export const OUTLOOK_WEB_LIMITS: AttachmentLimits = { ...DEFAULT_LIMITS, maxFileBytes: 3 * 1024 * 1024, maxTotalBytes: 9 * 1024 * 1024 };

export function humanSize(n: number): string {
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} Ko`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "").replace(".", ",")} Mo`;
}

const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** Fichier joint qui est une image que le navigateur sait afficher : montré en aperçu dans
 *  le fil, comme dans Teams, au lieu d'une puce à son nom. */
export const isImageFile = (name: string) => ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(extOf(name.trim()));

export type FileFamily = "document" | "sheet" | "slides" | "pdf" | "code" | "archive" | "other";

const FAMILIES: [FileFamily, string, string[]][] = [
  ["document", "Document Word", ["docx", "doc", "docm", "dotx", "rtf", "odt"]],
  ["sheet", "Classeur Excel", ["xlsx", "xls", "xlsm", "xlsb", "ods"]],
  ["slides", "Présentation PowerPoint", ["pptx", "ppt", "pptm", "ppsx", "odp"]],
  ["pdf", "Document PDF", ["pdf"]],
  ["code", "Page web", ["html", "htm"]],
  ["archive", "Archive", ["zip", "7z", "rar", "gz", "tar"]],
];

/** Ce qu'est un fichier reçu, d'après son nom : sa famille (icône), son type en clair, et si
 *  SharePoint sait le montrer dans le navigateur. Sinon (page HTML, archive…) sa page
 *  n'affiche rien d'utile : un clic le télécharge. */
export function fileKind(name: string): { family: FileFamily; label: string; viewable: boolean } {
  const ext = extOf(name.trim());
  const [family, label] = FAMILIES.find(([, , exts]) => exts.includes(ext)) ?? (["other", ext ? `Fichier ${ext.toUpperCase()}` : "Fichier"] as const);
  return { family, label, viewable: ["document", "sheet", "slides", "pdf"].includes(family) || isImageFile(name) || ["txt", "md", "csv"].includes(ext) };
}

/** L'adresse à ouvrir dans un navigateur, ou à copier : le lien de partage d'abord, car
 *  SharePoint refuse l'adresse directe à qui n'a reçu que ce lien. */
export const browserUrl = (f: Pick<ReceivedFile, "url" | "share">): string => f.share || f.url;

/** Limites complètes : l'infobulle de « Joindre » et le message d'un refus.
 *  Jamais en permanence sous la zone de saisie. */
export function limitsText(l: AttachmentLimits): string {
  return `${limitsShort(l)} (${humanSize(l.maxTotalBytes)} au total)`;
}

/** Limites en quelques mots, pendant un glisser-déposer. */
export const limitsShort = (l: AttachmentLimits) => `${l.maxFiles} fichiers au plus, ${humanSize(l.maxFileBytes)} chacun`;

/** Le type MIME d'une image affichable, d'après son type annoncé ou son extension. */
export const imageMime = (name: string, type = "") => (type.startsWith("image/") ? type : MIME[extOf(name.trim())] ?? "image/png");

/** Enregistre un fichier reçu (contenu en base64) : le navigateur intégré le dépose dans les
 *  Téléchargements, comme un fichier ouvert depuis Teams. */
export function downloadBase64(name: string, type: string, data: string, doc: Document = document): void {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: type || "application/octet-stream" }));
  const a = doc.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Fichiers d'un collage (Ctrl+V) : une capture d'écran, ou des fichiers copiés dans
 *  l'Explorateur. Rien quand le presse-papiers porte aussi du texte : un copier depuis
 *  Word ou une page web garde son texte. La discussion avec l’agent peut demander
 *  aussi les fichiers qui accompagnent ce texte.
 *  Une capture s'appelle « image.png » : elle est renommée par l'heure, pour que deux
 *  captures successives ne se confondent pas. */
export function pastedFiles(data: DataTransfer | null, now: Date = new Date(), includeWithText = false): File[] {
  if (!data || (!includeWithText && data.getData("text/plain").trim())) return [];
  let files = Array.from(data.files ?? []);
  // Certains presse-papiers ne remplissent que `items` : la capture y est quand même.
  if (!files.length) {
    files = Array.from(data.items ?? [])
      .filter((it) => it.kind === "file")
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
  }
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n, i) => String(n).padStart(i ? 2 : 4, "0"))
    .join("")
    .replace(/^(\d{8})/, "$1-");
  return files.map((f, i) => {
    if (!f.type.startsWith("image/") || !/^image\.\w+$/i.test(f.name)) return f;
    const ext = f.name.split(".").pop()!.toLowerCase();
    const name = `capture-${stamp}${files.length > 1 ? `-${i + 1}` : ""}.${ext}`;
    return new File([f], name, { type: f.type, lastModified: f.lastModified });
  });
}

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };

/** Un fichier en attente qui est une image affichable : montré en vignette, pas en puce. */
export const isPendingImage = (f: Pick<PendingFile, "name" | "type">) => isImageFile(f.name);

/** L'image d'un fichier en attente, affichable telle quelle (ses octets sont déjà là). */
// Gardée par fichier : la même chaîne (plusieurs Mo) n'est pas reconstruite à chaque rendu.
const previewUrls = new WeakMap<object, string>();
export function previewUrl(f: Pick<PendingFile, "name" | "type" | "data" | "url">): string {
  if (f.url) return f.url;
  const known = previewUrls.get(f);
  if (known) return known;
  const url = `data:${f.type.startsWith("image/") ? f.type : MIME[extOf(f.name.trim())] ?? "image/png"};base64,${f.data}`;
  previewUrls.set(f, url);
  return url;
}

/** Le message que tu viens d'envoyer, tel qu'il se montre dans le fil avant que Teams ne le
 *  rende : ses images affichées (pas leur nom), ses autres fichiers en puce. */
export function sentMessage(text: string, files: PendingFile[], replyTo: ThreadMessage["replyTo"] = null): ThreadMessage {
  const images = files.filter(isPendingImage).map((f) => ({ data: previewUrl(f), width: 0, height: 0 }));
  const others = files.filter((f) => !isPendingImage(f)).map((f) => ({ name: f.name, url: "" }));
  return {
    sender: "Toi",
    text,
    at: "à l'instant",
    mine: true,
    local: true,
    replyTo,
    ...(images.length ? { images } : {}),
    ...(others.length ? { files: others } : {}),
  };
}

// Images que tu as envoyées d'ici, par conversation et nom de fichier : Teams les rend en
// fichier (lien SharePoint), dont l'aperçu peut tarder ou manquer. Celle-ci est déjà là.
// En mémoire seulement, bornée : les plus anciennes sortent.
const sentPreviews = new Map<string, string>();
const SENT_PREVIEWS = 24;
const previewKey = (threadId: string, name: string) => `${threadId}\n${name.trim().toLowerCase()}`;

export function rememberSentPreviews(threadId: string, files: PendingFile[]): void {
  for (const f of files.filter(isPendingImage)) {
    const key = previewKey(threadId, f.name);
    sentPreviews.delete(key);
    sentPreviews.set(key, previewUrl(f));
  }
  while (sentPreviews.size > SENT_PREVIEWS) sentPreviews.delete(sentPreviews.keys().next().value!);
}

export const sentPreview = (threadId: string, name: string): string | null => sentPreviews.get(previewKey(threadId, name)) ?? null;

/** Les fichiers choisis que les limites acceptent, à la suite de ceux déjà joints, sans rien
 *  lire : la décision ne dépend que des noms et des tailles. Rend aussi la raison de chaque
 *  refus, à montrer telle quelle. */
export function checkFiles(current: Pick<PendingFile, "name" | "size">[], picked: File[], l: AttachmentLimits): { accepted: File[]; refused: string[] } {
  const kept: Pick<PendingFile, "name" | "size">[] = [...current];
  const accepted: File[] = [];
  const refused: string[] = [];
  let total = kept.reduce((n, f) => n + f.size, 0);
  for (const f of picked) {
    if (kept.some((x) => x.name === f.name && x.size === f.size)) refused.push(`« ${f.name} » est déjà joint`);
    else if (f.size === 0) refused.push(`« ${f.name} » est vide`);
    else if (f.size > l.maxFileBytes) refused.push(`« ${f.name} » dépasse ${humanSize(l.maxFileBytes)}`);
    else if (kept.length >= l.maxFiles) refused.push(`« ${f.name} » : ${l.maxFiles} fichiers au plus`);
    else if (total + f.size > l.maxTotalBytes) refused.push(`« ${f.name} » : plus de ${humanSize(l.maxTotalBytes)} au total`);
    else {
      kept.push({ name: f.name, size: f.size });
      accepted.push(f);
      total += f.size;
    }
  }
  return { accepted, refused };
}

let seq = 0;
const newFileId = (name: string) => `${Date.now()}-${++seq}-${name}`;

/** Ajoute aux fichiers déjà choisis ceux que les limites acceptent ; seuls ceux-là sont lus.
 *  Rend aussi la raison de chaque refus, à montrer telle quelle. */
export async function addFiles(
  current: PendingFile[],
  picked: File[],
  l: AttachmentLimits
): Promise<{ files: PendingFile[]; refused: string[] }> {
  const { accepted, refused } = checkFiles(current, picked, l);
  const files = [...current];
  for (const f of accepted) {
    try {
      const data = await readBase64(f);
      files.push({ id: newFileId(f.name), name: f.name, size: f.size, type: f.type, data });
    } catch {
      refused.push(`« ${f.name} » : illisible`);
    }
  }
  return { files, refused };
}

// Lectures en cours ou finies des fichiers joints tout de suite (`stageFiles`), par id :
// une copie gardée de la saisie (changement de conversation) retrouve ses octets ici.
// Bornée : les plus anciennes sortent.
const readings = new Map<string, Promise<string>>();
const READINGS = 32;

/** Fichiers joints sans attendre (Ctrl+V, glisser-déposer, trombone) : la vignette s'affiche
 *  aussitôt, depuis le fichier lui-même ; ses octets se lisent en arrière-plan. Même décision
 *  que `addFiles`, rendue sans rien lire. */
export function stageFiles(current: PendingFile[], picked: File[], l: AttachmentLimits): { staged: PendingFile[]; refused: string[] } {
  const { accepted, refused } = checkFiles(current, picked, l);
  const staged = accepted.map((f): PendingFile => {
    const id = newFileId(f.name);
    const reading = readBase64(f);
    reading.catch(() => {});
    readings.set(id, reading);
    while (readings.size > READINGS) readings.delete(readings.keys().next().value!);
    let url: string | undefined;
    try {
      url = URL.createObjectURL(f);
    } catch {
      url = undefined;
    }
    return { id, name: f.name, size: f.size, type: f.type, data: "", ...(url ? { url } : {}) };
  });
  return { staged, refused };
}

/** Les octets d'un fichier joint, lus au besoin (attendus juste avant l'envoi). */
export async function filledData(f: PendingFile): Promise<PendingFile> {
  if (f.data) return f;
  const reading = readings.get(f.id);
  if (!reading) throw new Error(`« ${f.name} » : illisible`);
  try {
    return { ...f, data: await reading };
  } catch {
    throw new Error(`« ${f.name} » : illisible`);
  }
}

export function releaseStagedFile(file: PendingFile): void {
  readings.delete(file.id);
  if (file.url) URL.revokeObjectURL(file.url);
}

// Dernières limites connues : une autre conversation, ouverte ensuite, joint sans attendre le moteur.
let lastLimits: AttachmentLimits | null = null;
export const rememberLimits = (l: AttachmentLimits | null) => {
  if (l) lastLimits = l;
};
export const knownLimits = (): AttachmentLimits | null => lastLimits;
