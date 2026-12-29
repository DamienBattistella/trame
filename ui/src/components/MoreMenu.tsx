import type * as React from "react";
import { Loader2, MoreHorizontal } from "lucide-react";
import { IconAction } from "@/components/IconAction";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * Le menu « Plus d'actions » (⋯) d'un en-tête (docs/design-system.md §1) : le même bouton au même
 * endroit partout. On y range ce qui sert parfois, dans l'ordre du §2. `busy` : une de ses actions tourne.
 */
export function MoreMenu({ busy = false, children }: { busy?: boolean; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconAction label="Plus d'actions" aria-busy={busy || undefined} className="data-[state=open]:bg-accent data-[state=open]:text-foreground">
          {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
        </IconAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-60">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
