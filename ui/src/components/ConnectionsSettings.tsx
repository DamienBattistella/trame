import { useState } from "react";
import { ChevronDown, Mail, Server, Globe } from "lucide-react";
import { GroupList, SectionLabel } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { TeamsWebSettings } from "@/components/TeamsWebSettings";
import { ApiTeamsWebSettings } from "@/components/ApiTeamsWebSettings";
import { TeamsCheckBanner, TeamsCheckRow } from "@/components/TeamsCheck";
import { isDesktop, outlookWebOpen } from "@/desktop";
import { Trame } from "@/api";
import type { RemoteMcpServer } from "@/types";
import { cn } from "@/lib/utils";

/** Réglages › Connexions & APIs : sessions Microsoft (Teams, Outlook), voie API Teams web
 *  et diagnostic de la page Teams. */
export function ConnectionsSettings({
  trame,
  remoteServers,
  onOpenMcp,
}: {
  trame: Trame;
  remoteServers: RemoteMcpServer[];
  onOpenMcp: () => void;
}) {
  const [diagOpen, setDiagOpen] = useState(Boolean(trame.state.teamsCheck && !trame.state.teamsCheck.ok));
  const [openingOutlook, setOpeningOutlook] = useState(false);

  const openOutlook = async () => {
    setOpeningOutlook(true);
    try {
      await outlookWebOpen(true, true);
    } finally {
      setOpeningOutlook(false);
    }
  };

  const remoteCount = remoteServers.length;
  const onlineCount = remoteServers.filter((s) => s.lastStatus === "online").length;

  return (
    <div className="flex flex-col gap-6">
      <TeamsCheckBanner check={trame.state.teamsCheck} />

      <div className="flex flex-col gap-2">
        <SectionLabel>Sessions Microsoft</SectionLabel>
        <TeamsWebSettings trame={trame} showPageCheck={false} />
        <GroupList>
          <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
              <Mail className="size-4" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span>Outlook web</span>
              <span className="truncate text-xs text-muted-foreground">
                {trame.mailSource === "outlook"
                  ? "Source active : Outlook intégré (lecture, rédaction, pièces jointes, calendrier)"
                  : "Source active : jeton Teams (repli)"}
              </span>
            </div>
            {isDesktop() && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={openingOutlook}
                onClick={openOutlook}
              >
                {openingOutlook ? "Ouverture…" : "Ouvrir la fenêtre"}
              </Button>
            )}
          </div>
          <div className="flex min-h-14 items-center gap-3 border-t px-4 py-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
              <Globe className="size-4" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span>SharePoint, OneDrive &amp; Clarity</span>
              <span className="truncate text-xs text-muted-foreground">
                Partagent automatiquement les cookies de la session Microsoft active (SSO Entra).
              </span>
            </div>
          </div>
          <div className="flex min-h-14 items-center gap-3 border-t px-4 py-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
              <Server className="size-4" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span>Serveurs Linux MCP</span>
              <span className="truncate text-xs text-muted-foreground">
                {remoteCount === 0
                  ? "Aucun serveur Linux appairé."
                  : `${onlineCount}/${remoteCount} serveur${remoteCount > 1 ? "s" : ""} en ligne · session synchronisée`}
              </span>
            </div>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onOpenMcp}>
              Gérer dans MCP
            </Button>
          </div>
        </GroupList>
      </div>

      <div className="flex flex-col gap-2">
        <SectionLabel>API Teams web</SectionLabel>
        <ApiTeamsWebSettings trame={trame} />
      </div>

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => setDiagOpen((open) => !open)}
          aria-expanded={diagOpen}
          className="flex items-center justify-between rounded-lg px-1 py-1 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
        >
          <span>Diagnostic DOM de la page Teams (repli)</span>
          <ChevronDown className={cn("size-4 transition-transform", diagOpen && "rotate-180")} aria-hidden />
        </button>
        {diagOpen && (
          <GroupList>
            <TeamsCheckRow trame={trame} />
          </GroupList>
        )}
      </div>
    </div>
  );
}
