import { useEffect, useRef, useState } from "react";
import type { Trame } from "@/api";
import type { CalendarEvent, GoogleCalendarStatus } from "@/types";

export function useGoogleCalendarStatus(trame: Trame, enabled = true) {
  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  const readStatus = useRef(trame.googleCalendarStatus);
  readStatus.current = trame.googleCalendarStatus;
  const connecting = status?.state === "connecting";

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: number;
    const read = async () => {
      const result = await readStatus.current();
      if (stopped) return;
      if (result.ok) {
        setStatus(result);
        setStatusError(null);
      } else {
        setStatusError(result.error);
      }
      if (connecting && (!result.ok || result.state === "connecting")) {
        timer = window.setTimeout(read, 1_500);
      }
    };
    if (connecting) timer = window.setTimeout(read, 1_500);
    else void read();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [enabled, connecting, revision, trame.connected, trame.demoMode, trame.googleCalendarRevision]);

  return { status, setStatus, statusError, retryStatus: () => refresh((n) => n + 1) };
}

export function useGoogleEvents(trame: Trame, enabled: boolean, start: string, end: string) {
  const { status, statusError, setStatus, retryStatus } = useGoogleCalendarStatus(trame, enabled);
  const [page, setPage] = useState<{ start: string; events: CalendarEvent[] } | null>(null);
  const [progress, setProgress] = useState<{ start: string; loading: boolean; error?: string }>();
  const [revision, refresh] = useState(0);
  const readEvents = useRef(trame.googleCalendar);
  readEvents.current = trame.googleCalendar;
  const connected = enabled && (status?.state === "connected" || (status?.state === "connecting" && Boolean(status.renewing)));

  useEffect(() => {
    if (!connected) return;
    let stopped = false;
    let timer: number;
    const read = async () => {
      setProgress({ start, loading: true });
      const result = await readEvents.current(start, end);
      if (stopped) return;
      if (result.ok) {
        setPage({ start, events: result.events });
        setProgress({ start, loading: false });
      } else {
        setProgress({ start, loading: false, error: result.error });
        if (result.status === 409) {
          setPage(null);
          setStatus({ state: "disconnected", error: result.error });
          return;
        }
      }
      timer = window.setTimeout(() => {
        if (document.visibilityState === "visible") void read();
      }, 5 * 60_000);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh((n) => n + 1);
    };
    if (document.visibilityState === "visible") void read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [connected, start, end, revision, setStatus, trame.connected, trame.googleCalendarRevision]);

  return {
    status,
    error: statusError ?? (connected && progress?.start === start ? progress.error : null),
    loading: connected && (progress?.start !== start || progress.loading),
    events: connected && page?.start === start ? page.events : null,
    refresh: () => {
      if (connected) refresh((n) => n + 1);
      else retryStatus();
    },
  };
}
