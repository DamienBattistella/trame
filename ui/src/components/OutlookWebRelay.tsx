import { useEffect } from "react";
import { isDesktop, onDesktopEvent, outlookWebClose, outlookWebNet, outlookWebOpen, outlookWebProbe, outlookWebSelftest, outlookWebShape } from "@/desktop";
import { ENGINE } from "@/api";

const API = `http://${ENGINE}`;

/** Outlook intégré (voie B, relevé) : transmet au moteur le relevé que la page Outlook web
 *  envoie toutes les 30 s (structure des appels seulement), et applique les demandes
 *  d'ouverture ou de fermeture de la fenêtre faites par le MCP (open_outlook_web), puis en rend
 *  le résultat au moteur. */
export function OutlookWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    const off = onDesktopEvent<unknown>("outlook-bridge-reply", (payload) => {
      fetch(`${API}/api/outlook-web/capture`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => undefined);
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
      off();
      clearInterval(timer);
    };
  }, []);
  return null;
}
