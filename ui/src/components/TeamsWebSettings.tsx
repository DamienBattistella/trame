import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { GroupList } from "@/components/kit";
import { TeamsLogo } from "@/brands";
import { isDesktop, teamsWebHide, teamsWebOpen, teamsWebVisible } from "@/desktop";
import { Trame } from "@/api";
import { TeamsCheckRow } from "@/components/TeamsCheck";

type Status = { enabled: boolean; relay?: boolean; ready?: boolean; title?: string; error?: string };

/** Réglages › Connexions & APIs › Teams : la session Teams web de Trame (lecture et envoi). */
export function TeamsWebSettings({ trame, showPageCheck = true }: { trame: Trame; showPageCheck?: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let live = true;
    const tick = async () => {
      const res = await trame.teamsWebStatus();
      if (live && res.ok) setStatus(res.status);
      // La fenêtre se masque aussi par sa croix : l'interrupteur suit l'état réel.
      if (isDesktop()) {
        const visible = await teamsWebVisible();
        if (live) setShown(visible);
      }
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [trame.connected]);

  const toggle = async (show: boolean) => {
    setShown(show);
    if (show) await teamsWebOpen(true);
    else await teamsWebHide();
    setShown(await teamsWebVisible());
  };

  const line = !status
    ? "Vérification…"
    : !status.relay
      ? "Ouverture de la fenêtre Teams de Trame…"
      : status.ready
        ? `Connecté${status.title ? ` · ${status.title}` : ""}`
        : "Connexion requise : affiche Teams et connecte-toi.";

  return (
    <GroupList>
      <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
          <TeamsLogo className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span>Teams</span>
          <span className="truncate text-xs text-muted-foreground">{line}</span>
        </div>
        {isDesktop() && (
          <label className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
            Afficher la fenêtre
            <Switch aria-label="Afficher la fenêtre Teams" checked={shown} onCheckedChange={toggle} />
          </label>
        )}
      </div>
      {showPageCheck && (
        <div className="border-t">
          <TeamsCheckRow trame={trame} />
        </div>
      )}
      {/* « En train d'écrire » : activé par défaut, comme dans Teams (qui n'a pas d'interrupteur). */}
      <label className="flex min-h-14 items-center gap-3 border-t px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span>Montrer que j'écris</span>
          <span className="text-xs text-muted-foreground">
            Quand tu écris dans Trame, tes interlocuteurs voient « en train d'écrire » dans Teams. Jamais pour une réponse préparée par Trame.
          </span>
        </div>
        <Switch
          aria-label="Montrer que j'écris"
          checked={trame.typingIndicator}
          onCheckedChange={(next) =>
            void trame.setTypingIndicator(next).then((res) => {
              if (!res.ok) toast.error("Réglage non enregistré", { description: res.error });
            })
          }
        />
      </label>
      <div className="border-t px-4 py-2.5 text-xs text-muted-foreground">
        Trame lit et écrit dans sa propre fenêtre Teams, cachée. C'est une session de plus sur ton compte : ouvrir une
        conversation peut la marquer comme lue. L'envoi reste toujours ton clic ou le mode Auto.
      </div>
    </GroupList>
  );
}
