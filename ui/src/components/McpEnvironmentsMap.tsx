import { useEffect, useMemo, useState } from "react";
import {
  Laptop,
  Link2,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segment } from "@/components/kit";
import { cn } from "@/lib/utils";
import { checkRemoteMcpServer, discoverRemoteMcpServers, pairRemoteMcpServer } from "@/api";
import type { DiscoveredMcpServer } from "@/api";
import { exportPairingSession } from "@/desktop";
import type { RemoteMcpServer, RemoteMcpStatus, RemoteMcpTransport } from "@/types";

const TRANSPORT_LABEL: Record<RemoteMcpTransport, string> = {
  lan: "LAN",
  tunnel: "Tunnel SSH",
  direct: "Direct",
};

const STATUS_LABEL: Record<RemoteMcpStatus, string> = {
  online: "En ligne",
  standby: "En veille",
  offline: "Hors ligne",
};

const STATUS_DOT: Record<RemoteMcpStatus, string> = {
  online: "bg-emerald-500",
  standby: "bg-amber-400",
  offline: "bg-muted-foreground/50",
};

export function normalizePairingCode(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

export function formatSyncDate(ts: number | null): string {
  if (!ts) return "Jamais synchronisé";
  const d = new Date(ts * 1000);
  return `Synchronisé le ${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })} à ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

type Props = {
  servers: RemoteMcpServer[];
  view: "map" | "list";
  onViewChange: (view: "map" | "list") => void;
  onServersChange: (servers: RemoteMcpServer[]) => void;
};

export function McpEnvironmentsMap({ servers, view, onViewChange, onServersChange }: Props) {
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(1);
  const [refreshing, setRefreshing] = useState(false);
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [discovered, setDiscovered] = useState<DiscoveredMcpServer[] | null>(null);

  useEffect(() => {
    let active = true;
    void discoverRemoteMcpServers().then((results) => {
      if (active) setDiscovered(results);
    });
    return () => { active = false; };
  }, [discoveryAttempt]);

  const suggestions = discovered?.filter(
    (candidate) => !servers.some((server) => server.url.replace(/\/$/, "") === candidate.url),
  ) ?? [];
  const searching = discovered === null;

  // Formulaire d'appairage (ajout ou resynchronisation d'un serveur existant)
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("LS002279");
  const [url, setUrl] = useState("http://127.0.0.1:8732");
  const [transport, setTransport] = useState<RemoteMcpTransport>("tunnel");
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q) ||
        TRANSPORT_LABEL[s.transport].toLowerCase().includes(q),
    );
  }, [servers, query]);

  const openAdd = (candidate?: DiscoveredMcpServer) => {
    setEditingId(null);
    setName(candidate?.name ?? "LS002279");
    setUrl(candidate?.url ?? "http://127.0.0.1:8732");
    setTransport(candidate ? "lan" : "tunnel");
    setCode("");
    setFormOpen(true);
  };

  const openResync = (srv: RemoteMcpServer) => {
    setEditingId(srv.id);
    setName(srv.name);
    setUrl(srv.url);
    setTransport(srv.transport);
    setCode("");
    setFormOpen(true);
  };

  const removeServer = (id: string) => {
    onServersChange(servers.filter((s) => s.id !== id));
    toast.success("Serveur retiré de la liste.");
  };

  const refreshAll = async () => {
    setDiscovered(null);
    setDiscoveryAttempt((attempt) => attempt + 1);
    if (servers.length === 0) return;
    setRefreshing(true);
    try {
      const updated = await Promise.all(
        servers.map(async (srv) => {
          const check = await checkRemoteMcpServer(srv.url);
          return {
            ...srv,
            lastStatus: check.status,
            teamsAuthenticated: check.teamsAuthenticated,
            outlookAuthenticated: check.outlookAuthenticated,
          };
        }),
      );
      onServersChange(updated);
      toast.success("État des serveurs Linux actualisé.");
    } finally {
      setRefreshing(false);
    }
  };

  const submitPair = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = normalizePairingCode(code);
    if (cleanCode.replace("-", "").length < 6) {
      toast.error("Saisis le code de liaison généré sur le serveur Linux (ex. ABCD-EFGH).");
      return;
    }
    setPairing(true);
    try {
      const session = await exportPairingSession();
      const res = await pairRemoteMcpServer({
        id: editingId ?? undefined,
        name: name.trim() || "Serveur Linux",
        url: url.trim(),
        transport,
        code: cleanCode,
        session,
      });
      if (!res.ok) {
        toast.error("Appairage refusé", { description: res.error });
        return;
      }
      const next = [...servers.filter((s) => s.id !== res.server.id && s.url !== res.server.url), res.server];
      onServersChange(next);
      setFormOpen(false);
      setCode("");
      toast.success(`Session synchronisée avec ${res.server.name}`, {
        description:
          res.server.teamsAuthenticated && res.server.outlookAuthenticated
            ? "Teams et Outlook sont actifs sur le serveur Linux."
            : "Session transmise au serveur Linux.",
      });
    } catch (err) {
      toast.error("Impossible de capturer la session", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPairing(false);
    }
  };

  // Calcul des coordonnées SVG pour la vue Carte (inspirée du diagramme Environnements)
  const rowHeight = 96;
  const mapHeight = Math.max(220, filtered.length * rowHeight + 40);
  const leftNodeY = mapHeight / 2;
  const svgWidth = 680;
  const leftX = 185;
  const midX = 335;
  const rightX = 435;

  const onlineCount = servers.filter((s) => s.lastStatus === "online").length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="text-sm font-semibold">Serveurs Linux MCP</span>
          <Segment
            label="Affichage des serveurs Linux"
            value={view}
            onChange={(v) => onViewChange(v as "map" | "list")}
            options={[
              { value: "map", label: "Carte" },
              { value: "list", label: "Liste" },
            ]}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 rounded-full text-xs text-muted-foreground"
            disabled={refreshing || searching || pairing}
            onClick={refreshAll}
          >
            <RefreshCw className={cn("size-3.5", (refreshing || searching) && "animate-spin")} />
            Actualiser
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-8 rounded-full text-xs" onClick={() => openAdd()}>
            <Plus className="size-3.5" />
            Lier un serveur
          </Button>
        </div>
      </div>

      {suggestions.length > 0 && (
        <section aria-label="Serveurs détectés" className="rounded-xl border border-border/80 bg-card/70">
          <h3 className="px-3 py-2 text-xs font-medium">Serveurs détectés</h3>
          <ul className="divide-y divide-border/60 border-t border-border/60">
            {suggestions.map((candidate) => (
              <li key={candidate.url} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{candidate.name}</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">{candidate.url}</div>
                </div>
                <Button type="button" variant="outline" size="sm" disabled={pairing} onClick={() => openAdd(candidate)}>
                  Lier
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Panneau de saisie du code de liaison */}
      {formOpen && (
        <form
          onSubmit={submitPair}
          className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card/90 p-4 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Link2 className="size-4 text-emerald-500" />
              {editingId ? `Resynchroniser ${name}` : "Appairer un serveur Trame Linux MCP"}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 rounded-full text-xs"
              onClick={() => setFormOpen(false)}
            >
              Annuler
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Génère un code à usage unique sur le serveur Linux (<code className="font-mono">POST /api/pairing/code</code>),
            puis saisis-le ci-dessous. Trame transmet la session Microsoft active de ce poste Windows au Chromium headless Linux.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="remote-name" className="text-xs">Nom de la machine</Label>
              <Input
                id="remote-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="ex. LS002279"
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="remote-code" className="text-xs">Code de liaison</Label>
              <Input
                id="remote-code"
                value={code}
                onChange={(e) => setCode(normalizePairingCode(e.target.value))}
                placeholder="ABCD-EFGH"
                className="font-mono tracking-wider uppercase"
                autoComplete="off"
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="remote-url" className="text-xs">Adresse du serveur Linux</Label>
              <Input
                id="remote-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="http://127.0.0.1:8732"
                className="font-mono text-xs"
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">Liaison</Label>
              <Segment
                fill
                label="Type de liaison"
                value={transport}
                onChange={(v) => setTransport(v as RemoteMcpTransport)}
                options={[
                  { value: "tunnel", label: "Tunnel SSH" },
                  { value: "lan", label: "LAN" },
                  { value: "direct", label: "Direct" },
                ]}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="submit" size="sm" className="rounded-full" disabled={pairing}>
              {pairing ? <RefreshCw className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
              {pairing ? "Synchronisation…" : "Synchroniser la session"}
            </Button>
          </div>
        </form>
      )}

      {/* Cadre principal Carte / Liste */}
      <div className="overflow-hidden rounded-xl border border-border/80 bg-card/70">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <div className="relative flex-1 max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un serveur…"
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Button type="button" variant="outline" size="sm" className="h-7 rounded-md text-xs" onClick={() => openAdd()}>
            Saisir un code…
          </Button>
        </div>

        {view === "map" ? (
          <div className="relative overflow-x-auto bg-[radial-gradient(circle,hsl(var(--border)/0.5)_1px,transparent_1px)] bg-[length:20px_20px] p-4">
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                <Server className="size-6 text-muted-foreground/70" />
                <p className="text-xs text-muted-foreground">
                  {servers.length === 0
                    ? "Aucun serveur Linux appairé. Clique sur « Lier un serveur » pour synchroniser ta session Windows."
                    : "Aucun serveur ne correspond à ta recherche."}
                </p>
              </div>
            ) : (
              <div
                style={{
                  width: `${svgWidth}px`,
                  height: `${mapHeight}px`,
                  transform: `scale(${zoom})`,
                  transformOrigin: "top left",
                }}
                className="relative mx-auto"
              >
                <span className="absolute top-1 left-4 text-[11px] font-medium text-muted-foreground">
                  Cette application
                </span>
                <span className="absolute top-1 left-[435px] text-[11px] font-medium text-muted-foreground">
                  Serveurs Linux MCP
                </span>

                {/* Courbes SVG de liaison */}
                <svg
                  width={svgWidth}
                  height={mapHeight}
                  className="pointer-events-none absolute inset-0"
                  aria-hidden="true"
                >
                  {filtered.map((srv, idx) => {
                    const targetY = 56 + idx * rowHeight;
                    const strokeColor =
                      srv.lastStatus === "online"
                        ? "#10b981"
                        : srv.lastStatus === "standby"
                          ? "#94a3b8"
                          : "#64748b";
                    const dash = srv.lastStatus === "offline" ? "4 4" : undefined;
                    const d = `M ${leftX} ${leftNodeY} C ${leftX + 55} ${leftNodeY}, ${midX - 55} ${targetY}, ${rightX} ${targetY}`;
                    return (
                      <path
                        key={srv.id}
                        d={d}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={srv.lastStatus === "online" ? 2 : 1.5}
                        strokeDasharray={dash}
                        opacity={srv.lastStatus === "offline" ? 0.55 : 0.9}
                      />
                    );
                  })}
                </svg>

                {/* Nœud source : Ce poste */}
                <div
                  style={{ top: `${leftNodeY - 22}px` }}
                  className="absolute left-4 flex h-11 w-[169px] items-center gap-2.5 rounded-full border border-border bg-background/95 px-4 shadow-xs"
                >
                  <Laptop className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-xs font-medium">Ce poste Windows</span>
                </div>

                {/* Pilules de transport + cartes serveurs */}
                {filtered.map((srv, idx) => {
                  const targetY = 56 + idx * rowHeight;
                  return (
                    <div key={srv.id}>
                      <div
                        style={{ top: `${targetY - 12}px`, left: `${midX - 48}px` }}
                        className={cn(
                          "absolute flex h-6 w-24 items-center justify-center rounded-full border bg-background/95 px-2 text-[11px] font-medium",
                          srv.lastStatus === "online"
                            ? "border-emerald-500/60 text-emerald-400"
                            : "border-border text-muted-foreground",
                        )}
                      >
                        {TRANSPORT_LABEL[srv.transport]}
                      </div>

                      <div
                        style={{ top: `${targetY - 32}px`, left: `${rightX}px` }}
                        className="absolute flex h-16 w-[230px] items-center justify-between gap-2 rounded-xl border border-border bg-background/95 px-3 shadow-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
                            <Server className="size-4 text-muted-foreground" />
                            <span
                              className={cn(
                                "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
                                STATUS_DOT[srv.lastStatus],
                              )}
                              title={STATUS_LABEL[srv.lastStatus]}
                            />
                          </div>
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-xs font-medium">{srv.name}</span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {srv.teamsAuthenticated && srv.outlookAuthenticated
                                ? "Teams + Outlook actifs"
                                : STATUS_LABEL[srv.lastStatus]}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openResync(srv)}
                            title="Resynchroniser avec un code de liaison"
                            className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground hover:opacity-90"
                          >
                            <Plus className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Légende + contrôles de zoom */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
              <div className="flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3.5 bg-emerald-500" /> En ligne
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3.5 bg-slate-400" /> En veille
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3.5 border-t border-dashed border-slate-400" /> Hors ligne
                </span>
              </div>
              <div className="flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-1 py-0.5">
                <button
                  type="button"
                  aria-label="Zoom arrière"
                  onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
                  className="rounded p-1 hover:bg-muted"
                >
                  <Minus className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom avant"
                  onClick={() => setZoom((z) => Math.min(1.2, +(z + 0.1).toFixed(2)))}
                  className="rounded p-1 hover:bg-muted"
                >
                  <Plus className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label="Réinitialiser le zoom"
                  onClick={() => setZoom(1)}
                  className="rounded p-1 hover:bg-muted"
                >
                  <Maximize2 className="size-3" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {filtered.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                Aucun serveur Linux appairé.
              </p>
            ) : (
              filtered.map((srv) => (
                <div key={srv.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={cn("size-2.5 shrink-0 rounded-full", STATUS_DOT[srv.lastStatus])} />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{srv.name}</span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {srv.url} · {TRANSPORT_LABEL[srv.transport]} · {formatSyncDate(srv.lastSyncedAt)}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-full text-xs"
                      onClick={() => openResync(srv)}
                    >
                      <Link2 className="size-3" /> Resynchroniser
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 rounded-full p-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Supprimer ${srv.name}`}
                      onClick={() => removeServer(srv.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        <div className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {servers.length === 0
            ? "1 poste local, 0 serveur Linux lié"
            : `${servers.length + 1} machines, ${servers.length} lien${servers.length > 1 ? "s" : ""} (${onlineCount} en ligne)`}
        </div>
      </div>
    </div>
  );
}
