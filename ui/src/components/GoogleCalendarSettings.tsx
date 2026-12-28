import { useRef, useState } from "react";
import { CalendarDays, Loader2 } from "lucide-react";
import type { Trame } from "@/api";
import { Button } from "@/components/ui/button";
import { openExternal } from "@/desktop";
import { useGoogleCalendarStatus } from "@/lib/useGoogleCalendar";

const CREDENTIALS_URL = "https://console.cloud.google.com/auth/clients";

export function GoogleCalendarSettings({ trame }: { trame: Trame }) {
  const { status, setStatus, statusError, retryStatus } = useGoogleCalendarStatus(trame);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const state = status?.state;

  const importClient = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      if (file.size > 64_000) throw new Error();
      const installed = JSON.parse(await file.text())?.installed;
      if (typeof installed?.client_id !== "string" || typeof installed?.client_secret !== "string") throw new Error();
      const result = await trame.configureGoogleCalendar(installed.client_id, installed.client_secret);
      if (result.ok) setStatus(result);
      else setError(result.error);
    } catch {
      setError("Choisis le fichier JSON d’un client OAuth Google de type Application de bureau.");
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    setError(null);
    const result = await trame.connectGoogleCalendar();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setStatus(result);
    if (result.state === "connecting") void openExternal(result.url);
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    // Un accord redemandé puis abandonné laisse le compte connecté comme avant.
    const renewing = status?.state === "connecting" && Boolean(status.renewing);
    const result = await trame.disconnectGoogleCalendar(renewing);
    setBusy(false);
    if (result.ok) setStatus({ state: renewing ? "connected" : "disconnected" });
    else setError(result.error);
  };

  const feedback = error ?? statusError ?? (status && status.state !== "connecting" ? status.error : null);
  const canImport = state === "unconfigured" || state === "disconnected";

  return (
    <section className="space-y-4 rounded-2xl border bg-card p-4" aria-label="Connexion Google Agenda">
      <div className="flex items-start gap-3">
        <CalendarDays className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">Agenda principal Google</h3>
          <p className="text-sm text-muted-foreground">Trame affiche les événements de l’agenda principal du compte que tu choisis. Il n’y change rien, sauf quand tu supprimes un événement.</p>
        </div>
      </div>
      {!status && !statusError && <p role="status" className="text-sm text-muted-foreground">Vérification de la connexion…</p>}
      {feedback && <p role="alert" className="text-sm text-destructive">{feedback}</p>}
      {statusError && <Button variant="outline" size="sm" onClick={retryStatus}>Réessayer</Button>}
      {trame.demoMode ? (
        <p className="text-sm text-muted-foreground">La démo utilise un agenda fictif. La connexion à Google est disponible dans l’application.</p>
      ) : (
        <>
          {state === "connected" && <p role="status" className="text-sm font-medium text-success">Google Agenda connecté</p>}
          {status?.state === "connecting" && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Autorise l’accès à l’agenda dans ton navigateur.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {state === "disconnected" && <Button size="sm" disabled={busy} onClick={connect}>Connecter Google Agenda</Button>}
            {status?.state === "connecting" && (
              <Button size="sm" variant="outline" onClick={() => void openExternal(status.url)}>Ouvrir la page Google</Button>
            )}
            {(state === "connecting" || state === "connected") && (
              <Button size="sm" variant="outline" disabled={busy} onClick={disconnect}>
                {state === "connecting" ? "Annuler la connexion" : "Déconnecter Google Agenda"}
              </Button>
            )}
          </div>
          {canImport && (
            <div className="space-y-2">
              {state === "unconfigured" && (
                <p className="text-sm text-muted-foreground">
                  Active l’API Google Calendar dans Google Cloud Console, puis importe le fichier JSON d’un client OAuth de type Application de bureau.
                </p>
              )}
              <input ref={fileInput} hidden type="file" accept=".json,application/json" onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importClient(file);
              }} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
                  {state === "unconfigured" ? "Importer le fichier OAuth" : "Remplacer le fichier OAuth"}
                </Button>
                {state === "unconfigured" && (
                  <Button size="sm" variant="ghost" onClick={() => void openExternal(CREDENTIALS_URL)}>Ouvrir Google Cloud Console</Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
