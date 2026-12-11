import { useEffect } from "react";
import { isDesktop, onDesktopEvent, outlookWebClose, outlookWebNet, outlookWebOpen, outlookWebProbe, outlookWebRun, outlookWebSelftest, outlookWebShape } from "@/desktop";
import { ENGINE } from "@/api";

const API = `http://${ENGINE}`;

/** Outlook intégré (voie B, relevé) : transmet au moteur le relevé que la page Outlook web
 *  envoie toutes les 30 s (structure des appels seulement), et applique les demandes
 *  d'ouverture ou de fermeture de la fenêtre faites par le MCP (open_outlook_web), puis en rend
 *  le résultat au moteur. */
export function OutlookWebRelay() {
  useEffect(() => {
    if (!isDesktop()) return;
    const off = onDesktopEvent<{ kind?: string }>("outlook-bridge-reply", (payload) => {
      // Une réponse d'op mail (voie B) va au canal des ops ; le reste est un relevé.
      const path = payload && payload.kind === "op" ? "/api/outlook-web/op-reply" : "/api/outlook-web/capture";
      fetch(`${API}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => undefined);
    });
    // Voie B : boucle qui réclame les ops mail et les fait exécuter dans la fenêtre Outlook web
    // (ouverte cachée au besoin). La réponse revient par l'événement ci-dessus.
    let stopped = false;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const runOps = async () => {
      while (!stopped) {
        let res: Response;
        try {
          res = await fetch(`${API}/api/outlook-web/op-poll?batch=8`);
        } catch {
          await sleep(5000);
          continue;
        }
        if (!res.ok) {
          await sleep(2000);
          continue;
        }
        const data = await res.json().catch(() => null);
        const cmds: Array<{ id: number | string }> = Array.isArray(data?.commands)
          ? data.commands
          : data?.command
            ? [data.command]
            : [];
        if (!cmds.length) continue;
        // La fenêtre de reconnexion a pu être fermée par l’utilisateur depuis la dernière opération.
        const openErr = await outlookWebOpen(false);
        if (openErr) {
          for (const cmd of cmds) {
            fetch(`${API}/api/outlook-web/op-reply`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ id: cmd.id, ok: false, error: openErr }),
            }).catch(() => undefined);
          }
          continue;
        }
        await Promise.all(cmds.map((cmd) => outlookWebRun(JSON.stringify(cmd))));
      }
    };
    void runOps();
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
      stopped = true;
      off();
      clearInterval(timer);
    };
  }, []);
  return null;
}
