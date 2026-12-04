import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { notify } from "@/desktop";
import { arrivalNotice, mailWatchState, newArrivals, newestReceived, READ_MS, setMailInbox, setMailWatch } from "@/lib/mailWatch";

/** Une question à la page par minute (sans appel à Graph) ; une lecture de la boîte au plus toutes les 3 min. */
const ASK_MS = 60_000;

/**
 * Veille des mails. Tant que la boîte n'est pas lisible, elle attend sans rien lire ni journaliser ;
 * ensuite elle relit la boîte et la publie : la section Mails et la LED du rail montrent cette même
 * lecture, même veille désactivée. « Me prévenir des nouveaux mails » (désactivé par défaut) ne
 * règle que le toast et la notification Windows. Rien n'est marqué lu, rien ne part au cerveau.
 */
export function MailWatch({ trame }: { trame: Trame }) {
  const known = useRef<Set<string> | null>(null);
  // Date du mail le plus récent déjà vu : un vieux mail qui rentre dans la fenêtre n'est pas annoncé.
  const newest = useRef(0);
  const live = trame.connected || trame.demoMode;
  const sound = useRef(trame.notificationSound);
  sound.current = trame.notificationSound;
  const notifications = useRef(trame.notifications);
  notifications.current = trame.notifications;
  const sharing = useRef(trame.state.screenSharing);
  sharing.current = trame.state.screenSharing;
  // Lu à chaque arrivée : activer ou couper le réglage ne relance pas la veille (pas de fausse arrivée).
  const announce = useRef(trame.mailWatch);
  announce.current = trame.mailWatch;

  useEffect(() => {
    if (!live) {
      known.current = null;
      newest.current = 0;
      return;
    }
    let stopped = false;
    let reading = false;
    let lastTry = 0;
    const tick = async () => {
      const ready = await trame.mailReady();
      if (stopped || !ready.ok) return;
      setMailWatch({ ready: ready.ready, canSend: ready.canSend });
      // Une lecture faite par la section Mails (ouverture, « Relire ») repousse celle de la veille.
      // lastTry : un échec ne relance pas une lecture de Graph à chaque minute.
      const last = Math.max(mailWatchState().readAt, lastTry);
      if (!ready.ready || reading || Date.now() - last < READ_MS) return;
      reading = true;
      lastTry = Date.now();
      const gen = mailWatchState().gen;
      const res = await trame.mailInbox();
      reading = false;
      if (stopped || !res.ok) return;
      // Un geste (lu, archive) fait pendant la lecture : elle est périmée, la prochaine minute relira.
      if (!setMailInbox(res.messages, res.me, res.canSend, gen)) {
        lastTry = 0;
        return;
      }
      const notice = arrivalNotice(newArrivals(known.current, res.messages, newest.current));
      known.current = new Set(res.messages.map((m) => m.id));
      newest.current = Math.max(newest.current, newestReceived(res.messages));
      // Partage d'écran : ni toast ni notification, l'expéditeur et l'objet ne s'affichent à personne.
      if (!notice || !announce.current || sharing.current) return;
      if (document.hasFocus()) toast.info(notice.title, { description: notice.body });
      else if (notifications.current) void notify(notice.title, notice.body, sound.current);
    };
    void tick();
    const timer = window.setInterval(() => void tick(), ASK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
