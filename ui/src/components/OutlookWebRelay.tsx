import { useEffect } from "react";
import { isDesktop, onDesktopEvent, outlookWebClose, outlookWebOpen } from "@/desktop";
import { ENGINE } from "@/api";

const API = `http://${ENGINE}`;

/** Outlook intégré (voie B, relevé) : transmet au moteur le relevé que la page Outlook web
 *  envoie toutes les 30 s (structure des appels seulement), et applique les demandes
 *  d'ouverture ou de fermeture de la fenêtre faites par le MCP (open_outlook_web). */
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
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API}/api/outlook-web/wanted`);
        if (!res.ok) return;
        const req = (await res.json())?.request;
        if (!req) return;
        if (req.open) await outlookWebOpen(req.visible === true);
        else await outlookWebClose();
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
