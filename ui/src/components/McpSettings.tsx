import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronRight, Copy, Eye, EyeOff, Plug, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { IconAction } from "@/components/IconAction";
import { GroupList, SectionLabel, Segment } from "@/components/kit";
import { cn } from "@/lib/utils";
import { claudeCommand, lanUrls, masked, mcpStatus, mcpUrl, restartNeeded, vscodeConfig } from "@/lib/mcp";
import { RemoteMcpServer, Settings } from "@/types";
import { McpEnvironmentsMap } from "@/components/McpEnvironmentsMap";
import { ENGINE, fetchMcpNetwork, McpNetwork } from "@/api";
import { restartBackend } from "@/desktop";

const [HOST, PORT] = ENGINE.split(":");
const URL = mcpUrl(HOST, PORT);

const TOOL_GROUPS: { title: string; send?: boolean; tools: [string, string][] }[] = [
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
      ["list_mail_drafts", "brouillons récents dans Outlook"],
      ["search_mails", "recherche dans toute la boîte Outlook (reçus, envoyés)"],
      ["ask_repos", "réponse tirée des dépôts GitHub de l'équipe"],
      ["search_messages", "recherche dans les messages lus par Trame, ou dans Teams"],
      ["list_members · list_pinned_messages", "membres d'un groupe et leur présence, messages épinglés"],
      ["translate_message · list_scheduled_messages", "traduction d'un message par Teams, messages dont l'envoi est programmé"],
      ["get_calendar", "ton agenda Teams, invitations sans réponse"],
      ["get_google_calendar_status · sync_google_calendar", "état de la connexion Google et actualisation de l’agenda"],
      ["list_follow_ups · list_people", "relances proposées, entourage (sans adresses)"],
      ["sharepoint_search · sharepoint_recent", "recherche KQL et documents SharePoint / OneDrive récents"],
      ["sharepoint_list_sites · sharepoint_list_drives · sharepoint_list_pages", "sites, bibliothèques et pages modernes SharePoint"],
      ["sharepoint_list_files · sharepoint_read_file · sharepoint_open_url", "fichiers SharePoint, extraction texte/PDF/Word (DOCX)/PPTX/XLSX et ouverture d’URL"],
      ["onedrive_list · onedrive_download", "liste et téléchargement de fichiers Word / Office dans ton OneDrive personnel"],
      ["clarity_get_me · clarity_list_timesheets · clarity_get_timesheet", "profil et feuilles de temps Clarity PPM (avec périodes manquantes)"],
      ["clarity_search_projects · clarity_search_tasks · clarity_list_approvals", "projets, tâches et approbations Clarity PPM"],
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
      ["format_mail", "mise en forme du Markdown aux couleurs de Dedalus, en HTML et en texte"],
      ["add_mail_draft_attachment · detach_mail_draft_attachment", "ajoute ou retire une pièce jointe sur un brouillon Outlook"],
      ["add_mail_draft_cc · delete_mail_draft", "ajoute des personnes en copie ou met un brouillon dans Éléments supprimés"],
      ["organize_mail", "mail lu ou non lu, indicateur de suivi, archive"],
      ["set_favorite · set_archived · set_muted", "favori, archive, notifications d'une discussion"],
      ["save_message · cancel_scheduled_message", "enregistre un message dans Teams (pour toi seul), annule un envoi programmé"],
      ["handle_follow_up", "repousse ou écarte une relance proposée"],
      ["onedrive_upload · onedrive_delete", "dépôt ou suppression de documents Word / Office dans ton OneDrive personnel"],
      ["clarity_save_timesheet · clarity_batch_fill_timesheets", "brouillons de feuilles de temps Clarity (statut Open, jamais soumis)"],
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
      ["send_mail_draft", "envoie un brouillon Outlook si Outlook autorise l’envoi"],
      ["send_message", "envoie un message dans une discussion"],
      ["react_to_mail", "pose ou retire une réaction emoji sur un mail Outlook"],
      ["react_to_message", "pose ou retire une réaction sur un message"],
      ["pin_message", "épingle ou désépingle un message dans une conversation"],
      ["forward_message · schedule_message", "transfère des messages vers une autre discussion, programme un envoi"],
      ["respond_to_invitation", "accepte ou refuse une invitation de l'agenda"],
    ],
  },
];

const TOOL_COUNT = TOOL_GROUPS.reduce((n, g) => n + g.tools.reduce((m, [name]) => m + name.split(" · ").length, 0), 0);

/** Ce que les assistants peuvent faire, en clair ; « send » ne vaut qu'avec l'envoi autorisé. */
const ABILITIES: { label: string; send?: boolean }[] = [
  { label: "Lire tes discussions, tes mails, ton agenda et tes réunions transcrites" },
  { label: "Préparer des réponses que tu relis, déposer des brouillons dans Outlook" },
  { label: "Ranger : favori, archive, lu, suivi, statut Teams" },
  { label: "Envoyer en ton nom, réagir, répondre aux invitations, passer une discussion en Auto", send: true },
];

type McpPatch = { enabled?: boolean; regenerateToken?: boolean; allowSend?: boolean; lan?: boolean; remoteServers?: RemoteMcpServer[] };

/** Un texte à copier : affiché tel quel (jeton masqué par l'appelant), copié en entier. */
function CopyBlock({ label, display, value }: { label: string; display: string; value: string }) {
  const [copied, setCopied] = useState(false);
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
    <div className="flex items-start gap-2">
      <code className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs break-all select-all">
        {display}
      </code>
      <IconAction label={copied ? "Copié" : label} onClick={copy}>
        {copied ? <Check className="text-success" strokeWidth={3} /> : <Copy />}
      </IconAction>
    </div>
  );
}

/** Une étape ou un client : titre, une phrase, puis le contenu. */
function Block({ title, hint, children }: { title: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-col">
        <span className="text-sm">{title}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

/** Réglages › MCP : laisser Claude Code, Copilot ou Jarvis accéder à Trame. */
export function McpSettings({ value, view = "map", onViewChange, onChange }: { value: Settings["mcp"]; view?: "map" | "list"; onViewChange?: (v: "map" | "list") => void; onChange: (p: McpPatch) => void }) {
  const [shown, setShown] = useState(false);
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

  const token = value.token;
  const status = mcpStatus(value, network);
  const pending = restartNeeded(value, network);
  const lan = lanUrls(value, network, PORT);
  const command = claudeCommand(URL, token);
  const vscode = vscodeConfig(URL, token);
  const ready = value.enabled && !!token;

  return (
    <div className="flex flex-col gap-6">
      <McpEnvironmentsMap
        servers={value.remoteServers ?? []}
        view={view}
        onViewChange={(v) => onViewChange?.(v)}
        onServersChange={(remoteServers) => onChange({ remoteServers })}
      />
      <GroupList>
        <div className="flex items-center gap-3 px-4 py-3.5">
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full",
              status.tone === "off" ? "bg-muted text-muted-foreground" : status.tone === "warn" ? "bg-warning/15 text-warning" : "bg-success/15 text-success"
            )}
          >
            <Plug className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <Label htmlFor="mcp-enabled" className="font-medium">Accès des assistants</Label>
            <span className="text-xs text-muted-foreground">{status.label}</span>
          </div>
          <Switch id="mcp-enabled" checked={value.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
        </div>
        {!value.enabled && (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            Active l'accès pour qu'un assistant compatible MCP (Claude Code, Copilot, Jarvis…) lise tes discussions, tes mails
            et ton agenda, et te propose des réponses. Rien ne sort de ce poste tant que l'accès est coupé.
          </p>
        )}
      </GroupList>

      {ready && (
        <>
          <section className="flex flex-col">
            <SectionLabel>Connecter un assistant</SectionLabel>
            <GroupList>
              <Block title="Claude Code" hint="Colle cette commande dans un terminal, une seule fois.">
                <CopyBlock label="Copier la commande" display={masked(command, token, shown)} value={command} />
              </Block>
              <Block title="Copilot dans VS Code" hint={<>Colle ce bloc dans <code className="font-mono">.vscode/mcp.json</code>.</>}>
                <CopyBlock label="Copier la configuration" display={masked(vscodeConfig(URL, token, true), token, shown)} value={vscode} />
              </Block>
              <Block title="Autre assistant" hint="Donne-lui l'adresse, et le jeton dans l'en-tête Authorization: Bearer.">
                <CopyBlock label="Copier l'adresse" display={URL} value={URL} />
                <CopyBlock label="Copier le jeton" display={masked(token, token, shown)} value={token} />
              </Block>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <Button variant="ghost" size="sm" className="-ml-2 rounded-full text-muted-foreground" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
                  {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />} {shown ? "Masquer le jeton" : "Afficher le jeton"}
                </Button>
                <Button variant="outline" size="sm" className="rounded-full" onClick={() => onChange({ regenerateToken: true })}>
                  <RefreshCw className="size-4" /> Nouveau jeton
                </Button>
              </div>
            </GroupList>
            <p className="mt-1.5 px-1 text-xs text-muted-foreground">
              Le jeton est la clé d'accès : garde-le pour toi. Un nouveau jeton coupe les assistants branchés avec l'ancien.
            </p>
          </section>

          <section className="flex flex-col">
            <SectionLabel>Ce qu'ils peuvent faire</SectionLabel>
            <GroupList>
              <div className="px-4 py-3">
                <Segment
                  fill
                  label="Ce que les assistants peuvent faire"
                  value={value.allowSend ? "send" : "prepare"}
                  onChange={(v) => onChange({ allowSend: v === "send" })}
                  options={[
                    { value: "prepare", label: "Lire et préparer" },
                    { value: "send", label: "Aussi envoyer" },
                  ]}
                />
              </div>
              <ul className="flex flex-col gap-2 px-4 py-3 text-sm">
                {ABILITIES.map((a) => {
                  const allowed = !a.send || value.allowSend;
                  return (
                    <li key={a.label} className={cn("flex items-start gap-2.5", !allowed && "text-muted-foreground")}>
                      {allowed ? (
                        <Check className="mt-0.5 size-4 shrink-0 text-success" strokeWidth={2.5} />
                      ) : (
                        <X className="mt-0.5 size-4 shrink-0" />
                      )}
                      <span>{a.label}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="px-4 py-2.5 text-xs text-muted-foreground">
                {value.allowSend
                  ? "Trame vérifie les envois dans Teams ou dans les Éléments envoyés d’Outlook. Si ton assistant sait poser une question, Trame te demande de confirmer chaque envoi."
                  : "Les assistants préparent, c'est toi qui envoies."}
              </p>
            </GroupList>
          </section>

          <section className="flex flex-col">
            <SectionLabel>Depuis où</SectionLabel>
            <GroupList>
              <div className="px-4 py-3">
                <Segment
                  fill
                  label="Depuis où les assistants accèdent à Trame"
                  value={value.lan ? "lan" : "local"}
                  onChange={(v) => onChange({ lan: v === "lan" })}
                  options={[
                    { value: "local", label: "Ce poste seulement" },
                    { value: "lan", label: "Aussi le réseau local" },
                  ]}
                />
              </div>
              <p className="px-4 py-2.5 text-xs text-muted-foreground">
                {value.lan
                  ? "Les appareils de ton réseau local y accèdent avec le jeton. Windows peut te demander d'autoriser Trame sur les réseaux privés."
                  : "Seuls les assistants qui tournent sur ce poste y accèdent."}
              </p>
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
              {lan.length > 0 && (
                <Block title="Adresse depuis le réseau local" hint={lan.length > 1 ? <>Autres adresses de ce poste (VPN, réseaux virtuels) : <span className="font-mono select-all">{network?.addresses.slice(1).join(", ")}</span></> : undefined}>
                  <CopyBlock label="Copier l'adresse réseau" display={lan[0]} value={lan[0]} />
                </Block>
              )}
              {value.lan && network?.listening && lan.length === 0 && (
                <p className="px-4 py-2.5 text-xs text-muted-foreground">Aucune adresse de réseau local trouvée sur ce poste.</p>
              )}
              {value.lan && (
                <p className="flex gap-2 px-4 py-2.5 text-xs text-muted-foreground">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                  <span>
                    Sur le réseau, la liaison n'est pas chiffrée : le jeton et le texte des messages et des mails y circulent en clair.
                    À réserver à un réseau de confiance.
                  </span>
                </p>
              )}
            </GroupList>
          </section>

          <details className="group flex flex-col">
            <summary className="flex cursor-pointer list-none items-center gap-1 px-1 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
              Détail des {TOOL_COUNT} outils
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              {TOOL_GROUPS.map((g) => (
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
              <p className="px-1 text-xs text-muted-foreground">
                Le texte des messages et des mails est présenté aux assistants comme une donnée, jamais comme une instruction.
                En plus des outils : des ressources <code className="font-mono">trame://</code> (état, persona, discussions,
                réponses à relire, relances), sept prompts (trier, répondre, résumer, rattraper, compte-rendu de réunion, ma
                journée, diagnostiquer), la complétion des noms, la progression et le journal en direct.
              </p>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
