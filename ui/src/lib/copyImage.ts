/** Rend l'image en PNG : le presse-papiers n'accepte que ce format d'image. Passe par un
 *  élément image (et non createImageBitmap) pour dessiner aussi un SVG. */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    if (!canvas.width || !canvas.height) throw new Error("image vide");
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("conversion impossible"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Copie une image dans le presse-papiers, à coller telle quelle ailleurs (Teams, mail,
 *  Paint). `src` : image intégrée (data:) ou téléchargement pré-signé SharePoint, que Graph
 *  sert avec CORS. À appeler dans le geste de l'utilisateur : l'image est remise au
 *  presse-papiers en promesse, pour que le temps du téléchargement ne périme pas le geste. */
export async function copyImage(src: string): Promise<boolean> {
  try {
    const png = fetch(src).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.blob();
    }).then(toPng);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return true;
  } catch {
    return false;
  }
}
