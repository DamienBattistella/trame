import { useEffect, useState, type FormEvent } from "react";
import { Bot, Check, ChevronRight, Eye, EyeOff, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { GroupList, SectionLabel, Segment } from "@/components/kit";
import { Block, ConnectBlocks } from "@/components/McpConnect";
import { fetchMcpCalls } from "@/api";
import {
  ACCESS, agentNameError, agentSummary, SCOPE_OPTIONS, scopeCandidates, scopeHint,
  type McpAccess, type McpAgent, type McpAgentPatch, type McpCall, type McpScopeKind, type ScopeCandidate,
} from "@/lib/mcp";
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

/** D'où viennent les discussions et réunions qu'on peut choisir comme portée. */
export type ScopeSources = { conversations: ScopeCandidate[]; loadMeetings: () => Promise<ScopeCandidate[] | null> };

/** La portée d'une clé : tout Trame, une discussion ou une réunion, choisie dans les listes déjà connues. */
function ScopeBlock({ agent, sources, disabled, onChange }: {
  agent: McpAgent;
  sources?: ScopeSources;
  disabled: boolean;
  onChange: (p: McpAgentPatch) => void;
}) {
  const [picking, setPicking] = useState<McpScopeKind | null>(null);
  const [query, setQuery] = useState("");
  const [meetings, setMeetings] = useState<ScopeCandidate[] | null | undefined>(undefined);
  const kind = picking ?? agent.scope?.kind ?? null;
  useEffect(() => {
    if (kind !== "meeting" || meetings !== undefined || !sources) return;
    let stale = false;
    void sources.loadMeetings().then((m) => !stale && setMeetings(m));
    return () => {
      stale = true;
    };
  }, [kind, meetings, sources]);
  const items = kind === "conversation" ? sources?.conversations ?? [] : kind === "meeting" ? meetings ?? [] : [];
  const shown = scopeCandidates(items, query);
  const choose = (value: "all" | McpScopeKind) => {
    setQuery("");
    if (value === "all") {
      setPicking(null);
      if (agent.scope) onChange({ updateAgent: { id: agent.id, scope: null } });
    } else setPicking(value === agent.scope?.kind ? null : value);
  };
  return (
    <Block title="Portée" hint={scopeHint(agent.scope)}>
      <Segment fill label={`Portée de ${agent.name}`} value={kind ?? "all"} options={SCOPE_OPTIONS} disabled={disabled} onChange={choose} />
      {kind && (
        <div className="mt-2 flex flex-col gap-1.5">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            className="rounded-full" placeholder={kind === "conversation" ? "Rechercher une discussion" : "Rechercher une réunion"}
            aria-label={kind === "conversation" ? "Rechercher une discussion" : "Rechercher une réunion"} />
          {kind === "meeting" && meetings === undefined ? (
            <span className="px-1 text-xs text-muted-foreground">Lecture des réunions…</span>
          ) : kind === "meeting" && meetings === null ? (
            <span className="px-1 text-xs text-muted-foreground">Réunions illisibles : le moteur ne répond pas.</span>
          ) : shown.length === 0 ? (
            <span className="px-1 text-xs text-muted-foreground">
              {items.length ? "Rien ne correspond." : kind === "conversation" ? "Aucune discussion connue." : "Aucune réunion connue : ouvre l'onglet Réunions."}
            </span>
          ) : (
            <ul className="flex max-h-48 flex-col overflow-auto">
              {shown.map((c) => {
                const on = agent.scope?.kind === kind && agent.scope.id === c.id;
                return (
                  <li key={c.id}>
                    <button type="button" aria-pressed={on} disabled={disabled}
                      onClick={() => { setPicking(null); setQuery(""); onChange({ updateAgent: { id: agent.id, scope: { kind, id: c.id, label: c.label } } }); }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent">
                      <span className="min-w-0 flex-1 truncate">{c.label}</span>
                      {c.detail && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{c.detail}</span>}
                      {on && <Check className="size-4 shrink-0 text-link" aria-hidden />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Block>
  );
}

function AgentRow({ agent, url, open, sources, onOpen, onChange, onRemove }: {
  agent: McpAgent;
  url: string;
  open: boolean;
  sources?: ScopeSources;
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
        <span className="max-w-[50%] shrink-0 truncate text-xs text-muted-foreground">{agentSummary(agent)}</span>
        {pending ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />}
      </button>
      {open && (
        <div className="divide-y divide-border border-t">
          <Block title="Droits" hint={ACCESS[agent.access].can}>
            <Segment fill label={`Droits de ${agent.name}`} value={agent.access} options={ACCESS_OPTIONS} disabled={pending}
              onChange={(access) => onChange({ updateAgent: { id: agent.id, access } })} />
          </Block>
          <ScopeBlock agent={agent} sources={sources} disabled={pending} onChange={onChange} />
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
export function McpAgents({ agents, url, sources, onChange }: {
  agents: McpAgent[];
  url: string;
  sources?: ScopeSources;
  onChange: (p: McpAgentPatch) => void;
}) {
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
          <AgentRow key={a.name} agent={a} url={url} open={open === a.name} sources={sources} onOpen={() => setOpen(open === a.name ? null : a.name)}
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
        Une clé par assistant : tu règles ses droits et sa portée, et tu la retires sans toucher aux autres. Un nouvel assistant ne peut que lire.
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
