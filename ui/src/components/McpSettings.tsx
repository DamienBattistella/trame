import { useEffect, useState } from "react";
import { AlertTriangle, Check, Copy, Eye, EyeOff, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { GroupList } from "@/components/kit";
import { cn } from "@/lib/utils";
import { Settings } from "@/types";
import { ENGINE, fetchMcpNetwork, McpNetwork } from "@/api";
import { restartBackend } from "@/desktop";

const URL = `http://${ENGINE}/mcp`;
const PORT = ENGINE.split(":")[1];
const GROUPS: { title: string; send?: boolean; tools: [string, string][] }[] = [
  {
    title: "Lire",
    tools: [
      ["list_conversations", "discussions, statut, non-lus"],
      ["read_conversation", "derniers messages d'une discussion (par nom ou identifiant)"],
      ["summarize_conversation", "résumé, points ouverts, éléments GitHub"],
      ["list_drafts", "réponses à relire"],
      ["lookup_person", "fiche de l'entourage : rôle, équipe, ton"],
      ["get_persona", "ton SOUL.md"],
      ["get_my_status", "ton statut Teams et ton message de statut"],
      ["list_saved_messages · list_activity", "messages enregistrés, activité Teams et derniers appels"],
      ["list_meetings · get_meeting_transcript", "réunions transcrites ; peut enregistrer le .vtt sur ce poste"],
      ["list_mails · read_mail", "boîte de réception Outlook et fil d'un mail"],
      ["search_mails", "recherche dans toute la boîte Outlook (reçus, envoyés)"],
      ["ask_repos", "réponse tirée des dépôts GitHub de l'équipe"],
      ["search_messages", "recherche dans les messages lus par Trame, ou dans Teams"],
      ["list_members · list_pinned_messages", "membres d'un groupe et leur présence, messages épinglés"],
      ["get_calendar", "ton agenda Teams, invitations sans réponse"],
      ["get_google_calendar_status · sync_google_calendar", "état de la connexion Google et actualisation de l’agenda"],
      ["list_follow_ups · list_people", "relances proposées, entourage (sans adresses)"],
    ],
  },
  {
    title: "Google Agenda sur ce poste",
    tools: [
      ["configure_google_calendar", "importe le fichier JSON OAuth d’application de bureau"],
      ["connect_google_calendar · disconnect_google_calendar", "lance l’autorisation dans le navigateur ou retire la connexion"],
    ],
  },
  {
    title: "Préparer, sans envoyer",
    tools: [
      ["suggest_reply", "réponse rédigée par le cerveau de Trame"],
      ["propose_reply", "dépose une réponse dans « À relire »"],
      ["edit_draft · dismiss_draft", "modifie ou écarte une réponse à relire"],
      ["type_in_teams", "écrit la réponse dans Teams sans l'envoyer"],
      ["follow_conversation", "suivre une discussion, mode Brouillon"],
      ["catch_up · set_paused", "rattrapage des non-lus, pause"],
      ["set_my_status", "change ton statut Teams ou ton message de statut"],
      ["suggest_mail_reply · draft_mail_reply", "réponse à un mail ; brouillon déposé dans Outlook, rien n'est envoyé"],
      ["organize_mail", "mail lu ou non lu, indicateur de suivi, archive"],
      ["set_favorite · set_archived · set_muted", "favori, archive, notifications d'une discussion"],
      ["handle_follow_up", "repousse ou écarte une relance proposée"],
    ],
  },
  {
    title: "Diagnostiquer",
    tools: [
      ["get_status · get_settings · set_mail_source", "état de Trame et de Teams, réglages (sans jeton), source des mails"],
      ["get_logs · get_telemetry", "journal, export complet, traces OpenTelemetry"],
      ["diagnose_teams", "structure de la page Teams, sans texte de message"],
      ["list_skills", "skills chargés, actifs ou non, sans leur texte"],
      ["get_meeting_report", "dernier compte-rendu de réunion produit"],
      ["open_outlook_web · close_outlook_web · diagnose_outlook · probe_outlook · shape_outlook · selftest_outlook", "fenêtre Outlook web, forme de ses appels et sonde de lecture"],
    ],
  },
  {
    title: "Envoyer",
    send: true,
    tools: [
      ["send_draft", "envoie une réponse à relire"],
      ["send_message", "envoie un message dans une discussion"],
      ["react_to_message", "pose ou retire une réaction sur un message"],
      ["respond_to_invitation", "accepte ou refuse une invitation de l'agenda"],
    ],
  },
];


function CopyField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(!secret);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Copie impossible", { description: "Sélectionne le texte et copie-le à la main." });
    }
  };
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs break-all select-all">
          {shown ? value : "•".repeat(24)}
        </code>
        {secret && (
          <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label={shown ? "Masquer" : "Afficher"} onClick={() => setShown((v) => !v)}>
            {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label={`Copier ${label.toLowerCase()}`} onClick={copy}>
          {copied ? <Check className="size-4 text-success" strokeWidth={3} /> : <Copy className="size-4" />}
        </Button>
      </div>
    </div>
  );
}

/** Réglages › MCP : Trame comme serveur MCP local pour Claude Code, Copilot ou Jarvis. */
export function McpSettings({
  value,
  onChange,
}: {
  value: Settings["mcp"];
  onChange: (p: { enabled?: boolean; regenerateToken?: boolean; allowSend?: boolean; lan?: boolean }) => void;
}) {
  const command = `claude mcp add --transport http trame ${URL} --header "Authorization: Bearer ${value.token}"`;
  // Les interfaces sont choisies au démarrage du moteur : `network.listening` dit ce qu'il
  // écoute vraiment, à comparer au réglage.
  const [network, setNetwork] = useState<McpNetwork | null>(null);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    let stale = false;
    fetchMcpNetwork().then((n) => !stale && setNetwork(n));
    return () => {
      stale = true;
    };
  }, [value.enabled, value.lan]);
  const pending = network !== null && network.listening !== (value.enabled && value.lan);
  const restart = async () => {
    setRestarting(true);
    if (!(await restartBackend())) {
      setRestarting(false);
      toast.error("Redémarrage impossible", { description: "Quitte Trame puis relance-le pour appliquer le réglage." });
      return;
    }
    // Le moteur met quelques secondes à revenir : on attend qu'il réponde avec le bon état.
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const n = await fetchMcpNetwork();
      if (n && n.listening === (value.enabled && value.lan)) {
        setNetwork(n);
        break;
      }
    }
    setRestarting(false);
  };
  const lanUrls = value.lan && network?.listening ? network.addresses.map((a) => `http://${a}:${PORT}/mcp`) : [];
  return (
    <div className="flex flex-col gap-3">
      <GroupList>
        <div className="flex items-center justify-between px-4 py-3">
          <Label htmlFor="mcp-enabled" className="font-normal">Serveur MCP local</Label>
          <Switch id="mcp-enabled" checked={value.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
        </div>
        {value.enabled && value.token && (
          <>
            <CopyField label="Adresse" value={URL} />
            <CopyField label="Jeton" value={value.token} secret />
            <CopyField label="Commande Claude Code" value={command} secret />
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-col">
                <Label htmlFor="mcp-send" className="font-normal">Autoriser l'envoi par les assistants</Label>
                <span className="text-xs text-muted-foreground">
                  {value.allowSend
                    ? "Les assistants peuvent envoyer en ton nom et passer une discussion en Auto."
                    : "Désactivé : les assistants préparent, tu envoies."}
                </span>
              </div>
              <Switch id="mcp-send" checked={value.allowSend} onCheckedChange={(allowSend) => onChange({ allowSend })} />
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-col">
                <Label htmlFor="mcp-lan" className="font-normal">Disponible sur le réseau local</Label>
                <span className="text-xs text-muted-foreground">
                  {value.lan
                    ? "Les appareils de ton réseau local y accèdent avec le jeton."
                    : "Désactivé : seul ce poste y accède."}
                </span>
              </div>
              <Switch id="mcp-lan" checked={value.lan} onCheckedChange={(lan) => onChange({ lan })} />
            </div>
            {pending && (
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="text-xs text-muted-foreground">
                  {value.lan
                    ? "Le moteur doit redémarrer pour écouter sur le réseau local."
                    : "Les appels du réseau sont déjà refusés. Le port se ferme au redémarrage du moteur."}
                </span>
                <Button variant="outline" size="sm" className="rounded-full" disabled={restarting} onClick={restart}>
                  <RefreshCw className={cn("size-4", restarting && "animate-spin")} /> Redémarrer
                </Button>
              </div>
            )}
            {lanUrls.length > 0 && <CopyField label="Adresse depuis le réseau local" value={lanUrls[0]} />}
            {lanUrls.length > 1 && (
              <p className="px-4 py-2.5 text-xs text-muted-foreground">
                Autres adresses de ce poste (VPN, réseaux virtuels) :{" "}
                <span className="font-mono select-all">{network?.addresses.slice(1).join(", ")}</span>
              </p>
            )}
            {value.lan && network?.listening && lanUrls.length === 0 && (
              <p className="px-4 py-2.5 text-xs text-muted-foreground">Aucune adresse de réseau local trouvée sur ce poste.</p>
            )}
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-xs text-muted-foreground">Un jeton régénéré coupe l'accès aux clients configurés avec l'ancien.</span>
              <Button variant="outline" size="sm" className="rounded-full" onClick={() => onChange({ regenerateToken: true })}>
                <RefreshCw className="size-4" /> Régénérer
              </Button>
            </div>
          </>
        )}
      </GroupList>
      {GROUPS.map((g) => (
        <div key={g.title} className="flex flex-col gap-1.5">
          <span className="px-1 text-xs font-medium text-muted-foreground">
            {g.title}
            {g.send && !value.allowSend && " · désactivé"}
          </span>
          <GroupList className={cn(g.send && !value.allowSend && "opacity-50")}>
            {g.tools.map(([name, desc]) => (
              <div key={name} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  {name.split(" · ").map((n, i) => (
                    <code key={n} className="font-mono text-xs whitespace-nowrap">
                      {i > 0 && <span className="mr-1.5 text-muted-foreground">·</span>}
                      {n}
                    </code>
                  ))}
                </span>
                <span className="min-w-[12rem] flex-1 text-xs text-muted-foreground">{desc}</span>
              </div>
            ))}
          </GroupList>
        </div>
      ))}
      <p className="flex gap-2 px-1 text-xs text-muted-foreground">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
        <span>
          {value.lan
            ? "Accessible depuis ce poste et ton réseau local, avec le jeton. Sur le réseau, la liaison n'est pas chiffrée : le jeton et le texte des messages et des mails y circulent en clair, à réserver à un réseau de confiance. Windows peut te demander d'autoriser Trame sur les réseaux privés. "
            : "Accessible seulement depuis ce poste, avec le jeton. "}
          Le texte des messages et des mails est présenté aux assistants comme une
          donnée, jamais comme une instruction. Un envoi n'est confirmé que si le message apparaît dans Teams, et si ton
          assistant sait poser une question, Trame te demande de confirmer chaque envoi. En plus des outils : des
          ressources <code className="font-mono">trame://</code> (état, persona, discussions, réponses à relire,
          relances), sept prompts (trier, répondre, résumer, rattraper, compte-rendu de réunion, ma journée,
          diagnostiquer), la complétion des noms,
          la progression et le journal en direct.
        </span>
      </p>
    </div>
  );
}
