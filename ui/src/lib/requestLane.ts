// Les 6 connexions HTTP de WebView2 vers le moteur se partagent entre toutes les fenêtres de
// Trame. Les lectures d'ambiance qui attendent Teams ou Outlook (membres, photos, épinglés…)
// n'en prennent que deux à la fois : il en reste toujours pour ce que l'utilisateur vient de
// demander (ouvrir un fil, envoyer, réagir). Testé dans tests/requestLane.test.ts.

const BACKGROUND_MAX = 2;

const BACKGROUND: RegExp[] = [
  /^GET \/api\/threads\/[^/]+\/(members|pinned|receipts|scheduled|message-actions)$/,
  /^GET \/api\/teams\/(preferences|activity|saved)$/,
  /^GET \/api\/me\/status$/,
  /^GET \/api\/mail\/folders$/,
  /^POST \/api\/mail\/(photos|files)$/,
  /^GET \/api\/calendar\/categories$/,
];

/** Une lecture que personne n'attend devant l'écran, et qui peut durer. */
export function isBackground(method: string, path: string): boolean {
  // Un fil de mails lu d'avance ; le même fil ouvert par l'utilisateur ne passe pas par ici.
  if (method === "GET" && /^\/api\/mail\/thread\?.*&calm=true$/.test(path)) return true;
  const key = `${method} ${path.split("?")[0]}`;
  return BACKGROUND.some((re) => re.test(key));
}

export function makeLane(max = BACKGROUND_MAX) {
  let busy = 0;
  const queue: Array<() => void> = [];
  return async function run<T>(job: () => Promise<T>): Promise<T> {
    if (busy >= max) await new Promise<void>((resolve) => queue.push(resolve));
    else busy++;
    try {
      return await job();
    } finally {
      // La place passe directement au suivant : personne ne s'y glisse entre-temps.
      const next = queue.shift();
      if (next) next();
      else busy--;
    }
  };
}

export const backgroundLane = makeLane();
