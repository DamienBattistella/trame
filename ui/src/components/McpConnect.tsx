import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/IconAction";
import { claudeCommand, masked, vscodeConfig } from "@/lib/mcp";

/** Un texte à copier : affiché tel quel (jeton masqué par l'appelant), copié en entier. */
export function CopyBlock({ label, display, value }: { label: string; display: string; value: string }) {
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
export function Block({ title, hint, children }: { title: string; hint?: ReactNode; children?: ReactNode }) {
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

/** Brancher un assistant avec une clé : la sienne, ou la clé commune. */
export function ConnectBlocks({ url, token, shown }: { url: string; token: string; shown: boolean }) {
  return (
    <>
      <Block title="Claude Code" hint="Colle cette commande dans un terminal, une seule fois.">
        <CopyBlock label="Copier la commande" display={masked(claudeCommand(url, token), token, shown)} value={claudeCommand(url, token)} />
      </Block>
      <Block title="Copilot dans VS Code" hint={<>Colle ce bloc dans <code className="font-mono">.vscode/mcp.json</code>.</>}>
        <CopyBlock label="Copier la configuration" display={masked(vscodeConfig(url, token, true), token, shown)} value={vscodeConfig(url, token)} />
      </Block>
      <Block title="Autre assistant" hint="Donne-lui l'adresse, et le jeton dans l'en-tête Authorization: Bearer.">
        <CopyBlock label="Copier l'adresse" display={url} value={url} />
        <CopyBlock label="Copier le jeton" display={masked(token, token, shown)} value={token} />
      </Block>
    </>
  );
}
