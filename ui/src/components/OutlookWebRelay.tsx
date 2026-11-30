import { useEffect } from "react";
import { isDesktop, onDesktopEvent } from "@/desktop";
import { ENGINE } from "@/api";

const API = `http://${ENGINE}`;

/** Outlook intégré (voie B, relevé) : transmet au moteur le relevé que la page Outlook web
 *  envoie toutes les 30 s (structure des appels seulement). Ne fait rien sans cette fenêtre. */
export function OutlookWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    return onDesktopEvent<unknown>("outlook-bridge-reply", (payload) => {
      fetch(`${API}/api/outlook-web/capture`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => undefined);
    });
  }, []);
  return null;
}
