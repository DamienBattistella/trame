import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { fetchCopilotSetup, installCopilot, loginCopilot, type CopilotSetup, type Trame } from "@/api";
import { ClaudeConnect } from "@/components/ClaudeConnect";
import { GithubConnect } from "@/components/GithubConnect";
import { BrainId, BrainPicker, BrainState } from "@/components/BrainPicker";
import { Button } from "@/components/ui/button";
import { openExternal } from "@/desktop";

const COPILOT_INSTALL_HELP = "https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli";

/** Choix du cerveau avec son état de connexion dans chaque carte. La ligne de connexion
 *  n'apparaît sous les cartes que s'il reste quelque chose à faire pour le cerveau choisi. */
export function BrainChoice({
  trame,
  value,
  onChange,
  onCopilotChanged,
  size,
}: {
  trame: Trame;
  value: BrainId;
  onChange: (v: BrainId) => void;
  onCopilotChanged?: () => void;
  size?: "lg" | "md";
}) {
  const c = trame.claudeStatus;
  const g = trame.githubStatus;
  const [setup, setSetup] = useState<CopilotSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (value !== "copilot" || !trame.connected) return;
    let active = true;
    void fetchCopilotSetup().then((result) => {
      if (active && result.ok) setSetup(result);
    });
    return () => { active = false; };
  }, [value, trame.connected, g?.loggedIn]);

  const action = async (update: typeof installCopilot) => {
    setBusy(true);
    setError(null);
    const result = await update();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSetup(result);
    onCopilotChanged?.();
  };

  const claude: BrainState = !c
    ? { tone: "wait", text: "Vérification…" }
    : !c.installed
      ? { tone: "todo", text: "Non installé" }
      : c.loggedIn
        ? { tone: "ok", text: c.plan ? `Connecté · ${c.plan}` : "Connecté" }
        : c.loginPending
          ? { tone: "wait", text: "Connexion en cours…" }
          : { tone: "todo", text: "Non connecté" };
  const github: BrainState = !g
    ? { tone: "wait", text: "Vérification…" }
    : !g.installed
      ? { tone: "todo", text: "gh non installé" }
      : g.loggedIn
        ? { tone: "ok", text: g.account ? `@${g.account}` : "Connecté" }
        : g.loginPending
          ? { tone: "wait", text: "Connexion en cours…" }
          : { tone: "todo", text: "Non connecté" };
  const copilot: BrainState = busy
    ? { tone: "wait", text: setup?.installed ? "Connexion en cours…" : "Installation en cours…" }
    : setup?.installed === false
      ? { tone: "todo", text: "CLI Copilot à installer" }
      : setup?.signed_in === true
        ? { tone: "ok", text: setup.account ? `@${setup.account}` : "Connecté" }
        : setup?.signed_in === false
          ? { tone: "todo", text: "Non connecté" }
          : github;
  const showConnection = value === "claude"
    ? claude.tone !== "ok"
    : setup?.installed && setup.signed_in === null && github.tone !== "ok";

  return (
    <div className="flex w-full flex-col gap-3">
      <BrainPicker value={value} onChange={onChange} size={size} states={{ claude, copilot }} />
      <AnimatePresence mode="wait" initial={false}>
        {showConnection && (
          <motion.div
            key={value}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="flex flex-col gap-2 overflow-hidden"
          >
            {value === "claude" ? (
              <ClaudeConnect trame={trame} />
            ) : (
              <>
                <GithubConnect trame={trame} />
                <span className="text-xs text-muted-foreground">Copilot passe par ton compte GitHub, avec un abonnement Copilot.</span>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      {value === "copilot" && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
          {setup?.installed === false && (
            setup.can_install ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void action(installCopilot)}>
                {busy ? "Installation de Copilot…" : "Installer Copilot"}
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void openExternal(COPILOT_INSTALL_HELP)}>
                Guide d’installation de Copilot
              </Button>
            )
          )}
          {setup?.signed_in === false && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void action(loginCopilot)}>
              {busy ? "Connexion dans le navigateur…" : "Connecter Copilot"}
            </Button>
          )}
          {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
        </div>
      )}
    </div>
  );
}
