import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Le bouton-icône de Trame, le même sur tous les écrans (docs/design-system.md §4) : rond, sans fond,
 * nom en infobulle. `label` est son nom accessible ; `hint`, s'il diffère, l'explication en infobulle.
 * `size` : « md » (size-8) en en-tête et barre d'outils, « sm » (size-6) au survol d'une ligne ou d'un message.
 * Le bouton est enveloppé d'un span : l'infobulle s'affiche même quand il est désactivé.
 */
export function IconAction({
  label,
  hint,
  onClick,
  disabled,
  pressed,
  size = "md",
  danger,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"button">, "onClick" | "children"> & {
  label: string;
  hint?: React.ReactNode;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  pressed?: boolean;
  size?: "sm" | "md";
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button
            {...props}
            variant="ghost"
            size="icon"
            className={cn(
              "rounded-full text-muted-foreground hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground",
              size === "md" ? "size-8 [&_svg:not([class*='size-'])]:size-4" : "size-6 [&_svg:not([class*='size-'])]:size-4",
              danger && "hover:text-destructive",
              className,
            )}
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{hint ?? label}</TooltipContent>
    </Tooltip>
  );
}
