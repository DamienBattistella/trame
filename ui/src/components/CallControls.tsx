import { useEffect, useRef, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Loader2, PanelRightOpen, Phone, PhoneOff, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { InitialsAvatar, spring } from "@/components/kit";
import type { Trame } from "@/api";
import {
  isDesktop,
  notify,
  openExternal,
  teamsCallClose,
  teamsCallOpen,
  teamsCallShow,
  teamsWebEval,
  teamsWebHide,
  teamsWebOpen,
  teamsWebVisible,
} from "@/desktop";
import { type CallWindow, callWindowUrl, inAppMeetingUrl, stagedCall } from "@/lib/calls";
import { callCommand, callState, callView, dispatchCall, onParkAfterCall, subscribeCalls } from "@/lib/callStore";
import { canNotifyCall } from "@/lib/notifyPrefs";
import { cn } from "@/lib/utils";

/** L'état d'appel courant (entrant, en cours, en préparation), pour un composant. */
export function useCallState() {
  return useSyncExternalStore(subscribeCalls, callState);
}

export type CallTarget = { threadId?: string | null; mri?: string | null; name?: string | null };

/**
 * Passe un appel : « Préparation de l'appel… » tout de suite, le moteur nomme qui sonnerait,
 * puis la page d'appel (Teams web) s'ouvre dans Trame, ou dans sa fenêtre si c'est la disposition
 * choisie. Un refus retire l'indicateur et le dit. Un appel déjà ouvert n'est jamais remplacé.
 */
export async function startCall(trame: Trame, target: CallTarget, label: string, video: boolean): Promise<void> {
  const now = callState();
  if (now.outgoing) {
    toast.info("Un appel est déjà en préparation", { description: now.outgoing.label });
    return;
  }
  if (now.active === "teams-web") {
    toast.info("Un appel est déjà en cours", { description: "Termine-le avant d'en passer un autre.", action: isStaged() ? undefined : { label: "Afficher", onClick: () => void teamsWebOpen(true) } });
    return;
  }
  if (!isDesktop()) {
    toast.info("Les appels s'ouvrent dans l'application de bureau Trame", { description: "Dans un navigateur, passe l'appel depuis Teams." });
    return;
  }
  const key = `${Date.now()}-${Math.random()}`;
  dispatchCall({ type: "dial", key, label, video });
  const res = await trame.callLink({ ...target, video });
  const url = res.ok ? callWindowUrl(res.url) : null;
  if (!res.ok || !url) {
    dispatchCall({ type: "dial-failed", key });
    toast.error(`Appel impossible${label ? ` avec ${label}` : ""}`, { description: res.ok ? "Lien d'appel refusé." : res.error });
    return;
  }
  const opened = await teamsCallOpen(url, callView() !== "window");
  if (typeof opened === "object") {
    dispatchCall({ type: "dial-failed", key });
    toast.error("L'appel ne s'ouvre pas", { description: opened.error });
    return;
  }
  dispatchCall({ type: "dial-open", key });
  if (opened === "focused") toast.info("Un appel est déjà ouvert", { description: "Raccroche avant d'en passer un autre." });
}

/** Rejoint une réunion dans Trame, ou ouvre Teams depuis le navigateur. */
export async function joinMeeting(rawUrl: string, title = ""): Promise<void> {
  const url = inAppMeetingUrl(rawUrl);
  if (!url) return;
  if (!isDesktop()) {
    await openExternal(rawUrl).catch((e) => toast.error("Ouverture de la réunion impossible", { description: String(e) }));
    return;
  }
  const opened = await teamsCallOpen(url, callView() !== "window");
  if (typeof opened === "object") {
    toast.error("Impossible de rejoindre la réunion dans Trame", { description: opened.error });
    return;
  }
  dispatchCall({ type: "call-window-open", label: title });
  if (opened === "focused") toast.info("Un appel est déjà ouvert", { description: "Raccroche avant de rejoindre la réunion." });
}

/** L'appel est-il déjà sous les yeux, dans la fenêtre de Trame ? */
const isStaged = () => stagedCall(callState(), callView()) !== null;

/** Un geste d'appel dans Teams intégré ; la réponse du pont, ou null s'il ne répond pas. */
async function bridgeCall(op: string, args: Record<string, unknown> = {}) {
  const { id, reply } = callCommand();
  const ran = await teamsWebEval(`window.__trame && window.__trame.run(${JSON.stringify({ id, op, args })})`);
  if (!ran) return null;
  const r = await reply;
  if (!r) return null;
  return r.ok ? (r.result as { ok: boolean; error?: string } | undefined) ?? null : { ok: false, error: r.error };
}

async function answer(video: boolean) {
  dispatchCall({ type: "answer" });
  // L'appel se déroule dans Teams intégré : il se montre d'abord (micro et caméra s'y autorisent),
  // dans Trame (CallStage le place dès cet état) ou dans sa fenêtre.
  if (!(await teamsWebVisible()) && (callView() !== "window" || (await teamsWebOpen(true)) === null)) dispatchCall({ type: "shown-for-call" });
  const r = await bridgeCall("callanswer", { video });
  if (!r?.ok) {
    dispatchCall({ type: "answer-failed" });
    toast.error("Réponse impossible depuis Trame", { description: `${r?.error ?? "Teams intégré ne répond pas"}. Réponds dans la page Teams affichée.` });
  }
}

async function decline() {
  dispatchCall({ type: "decline" });
  const r = await bridgeCall("calldecline");
  if (!r?.ok) {
    dispatchCall({ type: "decline-failed" });
    toast.error("Refus impossible depuis Trame", { description: r?.error ?? "Teams intégré ne répond pas" });
  }
}

async function hangUp(where: CallWindow) {
  if (where === "teams-call") return void teamsCallClose();
  const r = await bridgeCall("callhangup");
  if (!r?.ok) {
    toast.error("Raccrocher depuis Trame n'a pas marché", { description: `${r?.error ?? "Teams intégré ne répond pas"}. Raccroche dans la page Teams affichée.` });
    if (!isStaged()) void teamsWebOpen(true);
  }
}

/** « Raccrocher », le même dans la barre de l'appel et sur l'indicateur d'un appel dans sa fenêtre. */
export function HangUpButton({ where }: { where: CallWindow }) {
  return (
    <Button size="sm" variant="destructive" className="h-7 shrink-0 rounded-full" onClick={() => void hangUp(where)}>
      <PhoneOff className="size-3.5" /> Raccrocher
    </Button>
  );
}

/** Ramène dans Trame un appel ouvert dans sa fenêtre. */
function bringBack(trame: Trame) {
  trame.setCallView("side");
  if (callState().active === "teams-web") dispatchCall({ type: "shown-for-call" });
  dispatchCall({ type: "view", view: "side" });
}

/** Boutons d'appel d'une conversation (tête-à-tête ou groupe) : audio et vidéo. */
export function CallButtons({ trame, threadId, label, className }: { trame: Trame; threadId: string; label: string; className?: string }) {
  const call = useCallState();
  const busy = Boolean(call.outgoing);
  const preparing = call.outgoing?.label === label;
  const go = (video: boolean) => void startCall(trame, { threadId }, label, video);
  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      {(
        [
          [false, Phone, "Appel audio"],
          [true, Video, "Appel vidéo"],
        ] as const
      ).map(([video, Icon, what]) => (
        <Tooltip key={what}>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                variant="ghost"
                size="icon"
                data-call={video ? "video" : "audio"}
                className="size-8 rounded-full text-muted-foreground hover:text-foreground"
                aria-label={`${what} avec ${label}`}
                disabled={busy}
                onClick={() => go(video)}
              >
                {preparing && call.outgoing?.video === video ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{`${what} dans Trame`}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

/**
 * L'appel du moment, par-dessus toutes les sections : un appel entrant (Répondre en vidéo, en
 * audio, Refuser), un appel en préparation, ou un appel ouvert dans sa fenêtre (Afficher, Ramener
 * dans Trame, Raccrocher) ; montré dans Trame, il a sa propre barre (CallStage). Prévient aussi par une notification Windows quand Trame n'est pas au premier plan.
 */
export function CallOverlay({ trame }: { trame: Trame }) {
  const call = useCallState();
  const incoming = call.incoming && call.incoming.phase !== "declining" ? call.incoming : null;

  // Fin d'un appel reçu : Teams intégré, montré pour l'appel, retourne hors écran.
  useEffect(() => onParkAfterCall(() => void teamsWebHide()), []);

  // Notification Windows, une fois par appel, si Trame n'est pas au premier plan.
  const announced = useRef(0);
  const prefs = useRef(trame.notifyPrefs);
  prefs.current = trame.notifyPrefs;
  const sound = trame.conversationNotificationSound;
  useEffect(() => {
    if (!incoming || announced.current === incoming.id) return;
    announced.current = incoming.id;
    if (document.hasFocus() || !canNotifyCall(trame.notifications, prefs.current, new Date())) return;
    void notify("Appel Teams entrant", incoming.caller ? `${incoming.caller} t'appelle` : "Quelqu'un t'appelle", sound === "off" ? "Default" : sound);
  }, [incoming, trame.notifications, sound]);

  const pill = "pointer-events-auto flex items-center gap-3 rounded-2xl border bg-popover/95 px-3 py-2 text-popover-foreground shadow-lg backdrop-blur";
  return (
    // Dans la barre de titre, au milieu (vide) : rien du contenu n'est caché. Hors zone de glisser.
    <div className="pointer-events-none fixed inset-x-0 top-1 z-50 flex justify-center px-40" aria-live="polite" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
      <AnimatePresence initial={false}>
        {incoming ? (
          <motion.div
            key={`in-${incoming.id}`}
            role="alertdialog"
            aria-label={`Appel entrant${incoming.caller ? ` de ${incoming.caller}` : ""}`}
            initial={{ opacity: 0, y: -16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.97 }}
            transition={spring}
            className={cn(pill, "w-full max-w-md")}
          >
            <span className="relative shrink-0">
              <InitialsAvatar name={incoming.caller || "?"} className="size-10" />
              <span className="absolute inset-0 animate-ping rounded-full ring-2 ring-success/60" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-semibold">{incoming.caller || "Appel entrant"}</span>
              <span className="truncate text-xs text-muted-foreground">
                {incoming.phase === "answering" ? "Connexion…" : incoming.caller ? "t'appelle sur Teams" : "sur Teams"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button size="icon" className="size-9 rounded-full bg-success text-success-foreground hover:bg-success/90" aria-label="Répondre en vidéo"
                title="Répondre en vidéo" disabled={incoming.phase !== "ringing"} onClick={() => void answer(true)}>
                <Video className="size-4" />
              </Button>
              <Button size="icon" className="size-9 rounded-full bg-success text-success-foreground hover:bg-success/90" aria-label="Répondre en audio"
                title="Répondre en audio" disabled={incoming.phase !== "ringing"} onClick={() => void answer(false)}>
                {incoming.phase === "answering" ? <Loader2 className="size-4 animate-spin" /> : <Phone className="size-4" />}
              </Button>
              <Button size="icon" variant="destructive" className="size-9 rounded-full" aria-label="Refuser l'appel" title="Refuser"
                disabled={incoming.phase !== "ringing"} onClick={() => void decline()}>
                <PhoneOff className="size-4" />
              </Button>
            </div>
          </motion.div>
        ) : call.outgoing ? (
          <motion.div key="out" role="status" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 0.85, y: 0 }} exit={{ opacity: 0, y: -12 }} transition={spring} className={pill}>
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            <span className="text-sm">
              Préparation de l'appel{call.outgoing.video ? " vidéo" : ""}
              {call.outgoing.label ? <> avec <span className="font-medium">{call.outgoing.label}</span></> : null}…
            </span>
          </motion.div>
        ) : call.active && !stagedCall(call, trame.callView) ? (
          <motion.div key="active" role="status" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }} transition={spring} className={cn(pill, "py-1.5")}>
            <span className="relative flex size-2" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-success" />
            </span>
            <span className="text-sm font-medium">Appel en cours</span>
            <Button size="sm" variant="outline" className="h-7 rounded-full" onClick={() => void (call.active === "teams-call" ? teamsCallShow() : teamsWebOpen(true))}>
              Afficher
            </Button>
            <Button size="sm" variant="outline" className="h-7 rounded-full" onClick={() => bringBack(trame)}>
              <PanelRightOpen className="size-3.5" /> Ramener dans Trame
            </Button>
            <HangUpButton where={call.active} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
