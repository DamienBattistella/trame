import { useEffect } from "react";
import { isDesktop, onDesktopEvent, outlookWebClose, outlookWebNet, outlookWebOpen, outlookWebProbe, outlookWebRun, outlookWebSelftest, outlookWebShape } from "@/desktop";
import { ENGINE } from "@/api";
import { openRelay, whenPageIsThere, type RelayReply } from "@/lib/relay";

const API = `http://${ENGINE}`;

/** Outlook intégré (voie B, relevé) : transmet au moteur le relevé que la page Outlook web
 *  envoie toutes les 30 s (structure des appels seulement), et applique les demandes
 *  d'ouverture ou de fermeture de la fenêtre faites par le MCP (open_outlook_web), puis en rend
 *  le résultat au moteur. */
export function OutlookWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    const post = (path: string, body: string) =>
      fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => undefined);
    // Voie B : les ops mail du moteur, exécutées dans la fenêtre Outlook web (ouverte cachée au
    // besoin). La réponse revient par l'événement ci-dessous.
    const relay = openRelay({
      url: `ws://${ENGINE}/ws/relay/outlook`,
      run: async (commands) => {
        // La fenêtre de reconnexion a pu être fermée par l’utilisateur depuis la dernière opération.
        const openErr = await outlookWebOpen(false);
        await Promise.all(
          commands.map(async (cmd) => {
            const error = openErr ?? (await whenPageIsThere(() => outlookWebRun(JSON.stringify(cmd))));
            if (error) relay.reply({ id: cmd.id, ok: false, error });
          })
        );
      },
      // La page ne répond plus (figée, plantée) : une fenêtre neuve. La session reste dans le profil.
      // Pendant une connexion, la page affichée n'est pas Outlook : elle répond par une erreur, et
      // le moteur ne demande pas de relance.
      restart: async () => {
        await outlookWebClose();
        await new Promise((r) => setTimeout(r, 1500));
        return outlookWebOpen(false);
      },
      post: (body) => post("/api/outlook-web/op-reply", body),
    });
    const off = onDesktopEvent<RelayReply & { kind?: string }>("outlook-bridge-reply", (payload) => {
      // Une réponse d'op mail (voie B) va au canal des ops ; le reste est un relevé.
      if (payload && payload.kind === "op") relay.reply(payload);
      else void post("/api/outlook-web/capture", JSON.stringify(payload));
    });
    let ticks = 0;
    const timer = setInterval(async () => {
      try {
        // Toutes les 30 s : le relevé natif (appels des workers compris), s'il y en a un.
        if (++ticks % 3 === 0) {
          const net = await outlookWebNet();
          if (net.length)
            fetch(`${API}/api/outlook-web/capture`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ kind: "net", endpoints: net }),
            }).catch(() => undefined);
        }
        const res = await fetch(`${API}/api/outlook-web/wanted`);
        if (!res.ok) return;
        const req = (await res.json())?.request;
        if (!req) return;
        if (req.probe) {
          await outlookWebProbe();
          return;
        }
        if (req.shape) {
          await outlookWebShape();
          return;
        }
        if (req.selftest) {
          await outlookWebSelftest();
          return;
        }
        const err = req.open ? await outlookWebOpen(req.visible === true) : (await outlookWebClose(), null);
        // Le moteur doit savoir si la fenêtre s'est ouverte : sans ça, diagnose_outlook ne
        // distingue pas « jamais ouverte » de « pas connecté ».
        fetch(`${API}/api/outlook-web/applied`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ open: !!req.open, error: err }),
        }).catch(() => undefined);
      } catch {
        /* moteur indisponible : on redemandera */
      }
    }, 10_000);
    return () => {
      relay.close();
      off();
      clearInterval(timer);
    };
  }, []);
  return null;
}
