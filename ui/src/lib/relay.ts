// Le relais entre le moteur et une fenêtre cachée (Teams web, Outlook web), sur son propre
// WebSocket. WebView2 n'ouvre que 6 connexions HTTP vers un même hôte : relevés et réponses n'y
// passent plus, sinon des lectures lentes les occupent toutes en attendant… ces réponses.
// Testé dans tests/relay.test.ts.

export type RelayCommand = { id: number | string };
export type RelayReply = { id?: number | string; ok?: boolean; result?: unknown; error?: string | null };

type Socket = Pick<WebSocket, "send" | "close" | "readyState" | "onmessage" | "onclose">;

export type RelayOptions = {
  url: string;
  /** Le moteur écoute : le moment d'ouvrir la fenêtre cachée. */
  onReady?: () => void;
  run: (commands: RelayCommand[]) => unknown;
  /** Rouvre la fenêtre muette ; rend la raison quand il ne faut pas (appel, fenêtre affichée). */
  restart: () => Promise<string | null>;
  /** Secours HTTP : connexion coupée, ou réponse trop lourde pour une trame. */
  post: (body: string) => unknown;
  connect?: (url: string) => Socket;
  wait?: (fn: () => void, ms: number) => unknown;
};

/** Code de fermeture du moteur : son pilote n'a pas de fenêtre à relayer. */
export const RELAY_OFF = 4409;
const RETRY_OFF_MS = 15_000;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;
// Le moteur refuse une trame de plus de 16 Mo (pièce jointe lue dans la page), et une trame lourde
// ferait attendre toutes les autres réponses. Bien en dessous, elle part en HTTP.
const MAX_FRAME = 1_000_000;
const OPEN = 1;

export function openRelay(o: RelayOptions): { reply: (payload: RelayReply) => void; close: () => void } {
  const connect = o.connect ?? ((url: string) => new WebSocket(url));
  const wait = o.wait ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  let socket: Socket | null = null;
  let stopped = false;
  let restarting = false;
  let delay = 0;

  const restart = async (from: Socket) => {
    if (restarting) return;
    restarting = true;
    let why: string | null;
    try {
      why = await o.restart();
    } catch (e) {
      why = String(e);
    } finally {
      restarting = false;
    }
    if (from.readyState === OPEN) from.send(JSON.stringify({ control: "restart", done: !why, why }));
  };

  const open = () => {
    if (stopped) return;
    let ws: Socket;
    const again = (code?: number) => {
      delay = Math.min(RETRY_MAX_MS, delay ? delay * 2 : RETRY_MIN_MS);
      wait(open, code === RELAY_OFF ? RETRY_OFF_MS : delay);
    };
    try {
      ws = connect(o.url);
    } catch {
      again();
      return;
    }
    socket = ws;
    ws.onmessage = (e: MessageEvent) => {
      if (stopped) return;
      let data: { hello?: string; commands?: RelayCommand[]; control?: string };
      try {
        data = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (data.hello) {
        delay = 0;
        o.onReady?.();
      } else if (data.control === "restart") void restart(ws);
      else if (Array.isArray(data.commands) && data.commands.length) void o.run(data.commands);
    };
    ws.onclose = (e: CloseEvent) => {
      if (socket === ws) socket = null;
      if (!stopped) again(e.code);
    };
  };
  open();

  return {
    reply: (payload) => {
      const body = JSON.stringify(payload);
      if (socket?.readyState === OPEN && body.length <= MAX_FRAME) socket.send(body);
      else void o.post(body);
    },
    close: () => {
      stopped = true;
      socket?.close();
    },
  };
}

/** Refait un geste vers la fenêtre cachée tant qu'elle s'ouvre ; rend la dernière erreur, ou null. */
export async function whenPageIsThere(
  attempt: () => Promise<string | null>,
  tries = 8,
  pause: () => Promise<unknown> = () => new Promise((r) => setTimeout(r, 500)),
): Promise<string | null> {
  for (let left = tries; ; left--) {
    const error = await attempt();
    if (!error || left <= 1) return error;
    await pause();
  }
}
