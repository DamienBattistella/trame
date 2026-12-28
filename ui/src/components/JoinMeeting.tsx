import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { joinMeeting } from "@/components/CallControls";
import { meetingUrl } from "@/lib/meeting";
import type { MeetingLink } from "@/types";

/** « Rejoindre » d'une conversation ou d'un événement de réunion : la réunion s'ouvre
 *  dans Trame (Teams web, même session) ; hors de l'application de bureau, dans
 *  Teams comme avant. Mis en avant quand la réunion est en cours. */
export function JoinMeeting({ meeting, title, onClick, ...props }: { meeting: MeetingLink | null | undefined; title?: string } & Omit<React.ComponentProps<typeof Button>, "title">) {
  const url = meetingUrl(meeting?.url);
  if (!url) return null;
  const live = meeting?.live === true;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          {...props}
          size="sm"
          variant={live ? "default" : "outline"}
          className="shrink-0 rounded-full"
          onClick={(e) => {
            void joinMeeting(url, title);
            onClick?.(e);
          }}
        >
          {live ? (
            <span className="relative flex size-2" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-current" />
            </span>
          ) : (
            <Video className="size-4" aria-hidden />
          )}
          Rejoindre
          {live && <span className="sr-only"> (réunion en cours)</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{live ? "Réunion en cours : la rejoindre dans Trame" : "Rejoindre la réunion dans Trame"}</TooltipContent>
    </Tooltip>
  );
}
