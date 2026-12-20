import { useEffect, useState, type FormEvent } from "react";
import { Bot, ChevronRight, Eye, EyeOff, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { GroupList, SectionLabel, Segment } from "@/components/kit";
import { Block, ConnectBlocks } from "@/components/McpConnect";
import { fetchMcpCalls } from "@/api";
import { ACCESS, agentNameError, type McpAccess, type McpAgent, type McpAgentPatch, type McpCall } from "@/lib/mcp";
import { cn } from "@/lib/utils";

const ACCESS_OPTIONS = (Object.keys(ACCESS) as McpAccess[]).map((value) => ({ value, label: ACCESS[value].label }));
const when = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Les derniers appels d'un assistant : l'outil et l'heure, jamais le contenu. */
function Calls({ agent }: { agent: string }) {
  const [calls, setCalls] = useState<McpCall[] | null | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    void fetchMcpCalls(agent).then((c) => !stale && setCalls(c));
    return () => {
      stale = true;
    };
  }, [agent]);
  return (
    <Block title="Derniers appels" hint="L'outil appelé et l'heure. Aucun texte de message n'est gardé.">
      {calls?.length ? (
        <ul className="flex max-h-48 flex-col gap-1 overflow-auto text-xs">
          {calls.map((c, i) => (
            <li key={i} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">
                <code className="font-mono">{c.tool}</code>
                {!c.ok && <span className="ml-2 text-destructive">refusé ou en échec</span>}
              </span>
              <time dateTime={c.at} className="shrink-0 text-muted-foreground tabular-nums">{when.format(new Date(c.at))}</time>
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-xs text-muted-foreground">
          {calls === undefined ? "Lecture…" : calls === null ? "Historique indisponible : le moteur ne répond pas." : "Aucun appel pour l'instant."}
        </span>
      )}
    </Block>
  );
}

function AgentRow({ agent, url, open, onOpen, onChange, onRemove }: {
  agent: McpAgent;
  url: string;
  open: boolean;
  onOpen: () => void;
  onChange: (p: McpAgentPatch) => void;
  onRemove: () => void;
}) {
  const [shown, setShown] = useState(false);
  const pending = !agent.token;
  return (
    <div className={cn(pending && "opacity-60")}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onOpen}
        className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-accent focus-visible:bg-accent"
      >
        <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{agent.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{ACCESS[agent.access].label}</span>
        {pending ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />}
      </button>
      {open && (
        <div className="divide-y divide-border border-t">
          <Block title="Droits" hint={ACCESS[agent.access].can}>
            <Segment fill label={`Droits de ${agent.name}`} value={agent.access} options={ACCESS_OPTIONS} disabled={pending}
              onChange={(access) => onChange({ updateAgent: { id: agent.id, access } })} />
          </Block>
          {pending ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">Création de la clé…</p>
          ) : (
            <>
              <ConnectBlocks url={url} token={agent.token} shown={shown} />
              <Calls agent={agent.id} />
              <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <Button variant="ghost" size="sm" className="-ml-2 mr-auto rounded-full text-muted-foreground" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
                  {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />} {shown ? "Masquer le jeton" : "Afficher le jeton"}
                </Button>
                <Button variant="outline" size="sm" className="rounded-full" onClick={() => onChange({ updateAgent: { id: agent.id, regenerateToken: true } })}>
                  <RefreshCw className="size-4" /> Nouveau jeton
                </Button>
                <Button variant="outline" size="sm" className="rounded-full text-destructive" onClick={onRemove}>
                  <Trash2 className="size-4" /> Supprimer
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Réglages › MCP : un assistant, une clé, ses droits et ses derniers appels. */
export function McpAgents({ agents, url, onChange }: { agents: McpAgent[]; url: string; onChange: (p: McpAgentPatch) => void }) {
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<McpAgent | null>(null);
  const error = name.trim() ? agentNameError(name, agents) : null;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean || error) return;
    onChange({ addAgent: { name: clean, access: "read" } });
    setOpen(clean);
    setName("");
  };
  return (
    <section className="flex flex-col">
      <SectionLabel>Assistants</SectionLabel>
      <GroupList>
        {agents.map((a) => (
          <AgentRow key={a.name} agent={a} url={url} open={open === a.name} onOpen={() => setOpen(open === a.name ? null : a.name)}
            onChange={onChange} onRemove={() => setRemoving(a)} />
        ))}
        <form onSubmit={add} className="flex flex-col gap-1.5 px-4 py-3">
          <div className="flex items-center gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Nom : Claude Code, Copilot, Jarvis…"
              aria-label="Nom du nouvel assistant" aria-invalid={error ? true : undefined} aria-describedby={error ? "mcp-agent-error" : undefined} />
            <Button type="submit" variant="outline" size="sm" className="rounded-full" disabled={!name.trim() || error !== null}>
              <Plus className="size-4" /> Ajouter
            </Button>
          </div>
          {error && <span id="mcp-agent-error" className="text-xs text-destructive">{error}</span>}
        </form>
      </GroupList>
      <p className="mt-1.5 px-1 text-xs text-muted-foreground">
        Une clé par assistant : tu règles ses droits et tu la retires sans toucher aux autres. Un nouvel assistant ne peut que lire.
      </p>
      <Dialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Supprimer « {removing?.name} » ?</DialogTitle>
            <DialogDescription>Sa clé ne marchera plus, tout de suite. Pour le rebrancher, il faudra en créer une autre.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>Annuler</Button>
            <Button variant="destructive" onClick={() => { if (removing) onChange({ removeAgent: removing.id }); setRemoving(null); }}>Supprimer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
