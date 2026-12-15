import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { notify } from "@/desktop";
import { arrivalNotice, mailWatchState, newArrivals, newestReceived, READ_MS, setMailInbox, setMailWatch } from "@/lib/mailWatch";
import { inQuietHours } from "@/lib/notifyPrefs";

/** Une question à la page par minute (sans appel à Graph) ; une lecture de la boîte au plus toutes les 3 min. */
const ASK_MS = 20_000;

/**
 * Veille des mails (Réglages : « Me prévenir des nouveaux mails », désactivée par défaut). Tant
 * que Teams n'a pas posé de jeton Graph, elle attend sans rien lire ni journaliser ; ensuite elle
 * relit la boîte, la publie (la section Mails et le rail montrent cette même lecture) et prévient
 * des nouveaux. Rien n'est marqué lu, rien ne part au cerveau.
 */
export function MailWatch({ trame }: { trame: Trame }) {
  const known = useRef<Set<string> | null>(null);
  // Date du mail le plus récent déjà vu : un vieux mail qui rentre dans la fenêtre n'est pas annoncé.
  const newest = useRef(0);
  const live = trame.connected || trame.demoMode;
  const notification = useRef({ enabled: trame.notifications, sound: trame.mailNotificationSound, prefs: trame.notifyPrefs });
  notification.current = { enabled: trame.notifications, sound: trame.mailNotificationSound, prefs: trame.notifyPrefs };
  const sharing = useRef(trame.state.screenSharing);
  sharing.current = trame.state.screenSharing;

  useEffect(() => {
    if (!trame.mailWatch || !live) {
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
      if (!notice || sharing.current || notification.current.prefs.silent) return;
      if (document.hasFocus()) toast.info(notice.title, { description: notice.body });
      else {
        const { enabled, sound, prefs } = notification.current;
        if (enabled && !inQuietHours(prefs, new Date())) void notify(notice.title, notice.body, sound);
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), ASK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [trame.mailWatch, live]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
