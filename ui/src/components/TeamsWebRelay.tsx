import { useEffect } from "react";
import { isDesktop, onDesktopEvent, teamsWebClose, teamsWebEval, teamsWebOpen, teamsWebVisible } from "@/desktop";
import { ENGINE } from "@/api";
import { callState, dispatchCall, takeCallReply } from "@/lib/callStore";
import { openRelay } from "@/lib/relay";

const API = `http://${ENGINE}`;

/** Teams intégré : relaie les ordres du moteur vers la page Teams cachée, et ses
 *  réponses vers le moteur. Ne fait rien tant que le mode n'est pas activé. */
export function TeamsWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    const relay = openRelay({
      url: `ws://${ENGINE}/ws/relay/teams`,
      onReady: () => void teamsWebOpen(false),
      run: (commands) =>
        Promise.all(
          commands.map(async (cmd) => {
            const ran = await teamsWebEval(`window.__trame && window.__trame.run(${JSON.stringify(cmd)})`);
            if (!ran) relay.reply({ id: cmd.id, ok: false, error: "Teams n'est pas affiché dans la fenêtre de Trame (connexion requise ?)" });
          })
        ),
      // La page ne répond plus (figée, plantée) : une fenêtre neuve, comme au démarrage de Trame.
      // La session reste dans le profil.
      restart: async () => {
        const call = callState();
        if (call.incoming || call.active || call.outgoing || call.shownForCall) return "un appel est en cours";
        if (await teamsWebVisible()) return "la fenêtre Teams est affichée";
        await teamsWebClose();
        await new Promise((r) => setTimeout(r, 1500));
        return teamsWebOpen(false);
      },
      post: (body) =>
        fetch(`${API}/api/teams-web/reply`, { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => undefined),
    });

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
      relay.reply(payload);
    });

    // Fenêtre d'appel fermée (la croix raccroche) : plus d'appel en cours là-bas.
    const offCallClosed = onDesktopEvent("teams-call-closed", () => dispatchCall({ type: "call-window-closed" }));
    return () => {
      relay.close();
      offReply();
      offCallClosed();
    };
  }, []);
  return null;
}
