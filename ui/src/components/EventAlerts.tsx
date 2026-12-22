import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Trame } from "@/api";
import { joinMeeting } from "@/components/CallControls";
import { notify } from "@/desktop";
import { alertChannel, alertText, freshAlerts } from "@/lib/eventAlerts";
import { meetingUrl } from "@/lib/meeting";

/** Rappels du calendrier, 15 min avant puis à l'heure : message dans Trame (avec « Rejoindre »)
 *  quand sa fenêtre est au premier plan, notification Windows sinon. */
export function EventAlerts({ trame }: { trame: Trame }) {
  const seen = useRef(new Set<string>());
  const notices = trame.state.eventNotices;

  useEffect(() => {
    const now = new Date();
    for (const n of freshAlerts(notices, seen.current, now)) {
      seen.current.add(n.id);
      const channel = alertChannel(document.hasFocus(), trame.notifications, trame.notifyPrefs, now);
      const { title, body } = alertText(n, now, trame.state.screenSharing);
      if (channel === "windows") void notify(title, body, trame.eventNotificationSound);
      if (channel !== "app") continue;
      const url = meetingUrl(n.joinUrl);
      toast.info(title, {
        description: body,
        duration: 30_000,
        action: url ? { label: "Rejoindre", onClick: () => void joinMeeting(url) } : undefined,
      });
    }
  }, [notices]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
