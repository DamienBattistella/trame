import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { notificationsEnabled, notify } from "@/desktop";
import { arrivalNotice, newArrivals, setMailWatch, unreadFocused } from "@/lib/mailWatch";

/** Une question à la page par minute (sans appel à Graph) ; une lecture de la boîte au plus toutes les 3 min. */
const ASK_MS = 60_000;
const READ_MS = 3 * 60_000;

/**
 * Veille des mails (Réglages : « Me prévenir des nouveaux mails », désactivée par défaut). Tant
 * que Teams n'a pas posé de jeton Graph, elle attend sans rien lire ni journaliser ; ensuite elle
 * relit la boîte, tient le compte des fils Prioritaire non lus pour le rail et prévient des
 * nouveaux. Rien n'est marqué lu, rien ne part au cerveau.
 */
export function MailWatch({ trame }: { trame: Trame }) {
  const known = useRef<Set<string> | null>(null);
  const live = trame.connected || trame.demoMode;
  const sound = useRef(trame.notificationSound);
  sound.current = trame.notificationSound;
  const sharing = useRef(trame.state.screenSharing);
  sharing.current = trame.state.screenSharing;

  useEffect(() => {
    if (!trame.mailWatch || !live) {
      known.current = null;
      return;
    }
    let stopped = false;
    let lastRead = 0;
    const tick = async () => {
      const ready = await trame.mailReady();
      if (stopped || !ready.ok) return;
      setMailWatch({ ready: ready.ready, canSend: ready.canSend });
      if (!ready.ready || Date.now() - lastRead < READ_MS) return;
      lastRead = Date.now();
      const res = await trame.mailInbox();
      if (stopped || !res.ok) return;
      setMailWatch({ unread: unreadFocused(res.messages), canSend: res.canSend });
      const notice = arrivalNotice(newArrivals(known.current, res.messages));
      known.current = new Set(res.messages.map((m) => m.id));
      if (!notice) return;
      if (document.hasFocus()) toast.info(notice.title, { description: notice.body });
      else if (notificationsEnabled() && !sharing.current) void notify(notice.title, notice.body, sound.current);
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
