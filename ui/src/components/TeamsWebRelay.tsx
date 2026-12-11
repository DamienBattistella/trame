import { useEffect } from "react";
import { isDesktop, onDesktopEvent, teamsWebEval, teamsWebOpen } from "@/desktop";
import { ENGINE } from "@/api";
import { dispatchCall, takeCallReply } from "@/lib/callStore";

const API = `http://${ENGINE}`;

/** Teams intégré : relaie les ordres du moteur vers la page Teams cachée, et ses
 *  réponses vers le moteur. Ne fait rien tant que le mode n'est pas activé. */
export function TeamsWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    let stopped = false;
    let opened = false;

    const offReply = onDesktopEvent<{ id: number | string; ok: boolean; result?: unknown; error?: string; type?: string; event?: string; caller?: string; video?: boolean }>("teams-bridge-reply", (payload) => {
      // Appel reçu dans Teams intégré (sonne, pris, fini) : pour l'interface, pas pour le moteur.
      if (payload?.type === "call") {
        if (payload.event === "ringing" || payload.event === "active" || payload.event === "idle") {
          dispatchCall({ type: "bridge", event: payload.event, id: Number(payload.id) || 0, caller: String(payload.caller ?? ""), video: payload.video === true });
        }
        return;
      }
      // Réponse à un geste d'appel de l'interface (Répondre, Refuser…).
      if (takeCallReply(payload)) return;
      fetch(`${API}/api/teams-web/reply`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => undefined);
    });

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const loop = async () => {
      let backoff = 1000;
      while (!stopped) {
        let res: Response;
        try {
          res = await fetch(`${API}/api/teams-web/poll?batch=8`);
        } catch {
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }
        if (res.status === 409) {
          await sleep(15000);
          continue;
        }
        if (!res.ok) {
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 30000);
          continue;
        }
        backoff = 1000;
        if (!opened) {
          opened = (await teamsWebOpen(false)) === null;
        }
        const data = await res.json().catch(() => null);
        const cmds: Array<{ id: number | string }> = Array.isArray(data?.commands)
          ? data.commands
          : data?.command
            ? [data.command]
            : [];
        if (!cmds.length) continue;
        await Promise.all(
          cmds.map(async (cmd) => {
            const ran = await teamsWebEval(`window.__trame && window.__trame.run(${JSON.stringify(cmd)})`);
            if (!ran) {
              fetch(`${API}/api/teams-web/reply`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ id: cmd.id, ok: false, error: "Teams n'est pas affiché dans la fenêtre de Trame (connexion requise ?)" }),
              }).catch(() => undefined);
            }
          })
        );
      }
    };
    loop();
    // Le moteur apprend ainsi que Teams est connecté (et relit les conversations),
    // même si aucun écran de réglage n'est ouvert.
    const watch = setInterval(() => {
      if (opened) fetch(`${API}/api/teams-web/status`).catch(() => undefined);
    }, 20000);
    // Fenêtre d'appel fermée (la croix raccroche) : plus d'appel en cours là-bas.
    const offCallClosed = onDesktopEvent("teams-call-closed", () => dispatchCall({ type: "call-window-closed" }));
    return () => {
      stopped = true;
      clearInterval(watch);
      offReply();
      offCallClosed();
    };
  }, []);
  return null;
}
