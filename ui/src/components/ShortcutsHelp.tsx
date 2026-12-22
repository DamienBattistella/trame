import { Fragment, useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { SHORTCUTS, SHORTCUTS_HELP_EVENT, isHelpKey } from "@/lib/shortcuts";

/** Aide des raccourcis : Ctrl+/ partout, ou ? hors d'un champ. */
export function ShortcutsHelp({ morningAvailable }: { morningAvailable: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isHelpKey(e)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    const onAsk = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(SHORTCUTS_HELP_EVENT, onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(SHORTCUTS_HELP_EVENT, onAsk);
    };
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[min(44rem,calc(100dvh-4rem))] overflow-y-auto sm:max-w-xl lg:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Raccourcis clavier</DialogTitle>
          <DialogDescription>Hors d'un champ de saisie, sauf ceux avec Ctrl, Échap, Alt+D et Alt+P, qui marchent partout. Tout se retrouve aussi dans la palette (Ctrl+K, puis « &gt; »).</DialogDescription>
        </DialogHeader>
        {/* Le geste à gauche, ses touches à droite, comme dans un menu. */}
        <div className="gap-x-10 lg:columns-2">
          {SHORTCUTS.map((g) => (
            <section key={g.title} className="mb-6 break-inside-avoid last:mb-0">
              <h3 className="mb-1 text-sm font-semibold">{g.title}</h3>
              <dl className="divide-y divide-border/60">
                {g.items.filter((s) => s.section !== "morning" || morningAvailable).map((s) => (
                  <div key={s.label} className="flex min-h-9 items-center gap-4 py-1.5 text-sm">
                    <dt className="min-w-0 flex-1 text-muted-foreground">{s.label}</dt>
                    <dd className="flex max-w-1/2 shrink-0 flex-wrap items-center justify-end gap-1">
                      {s.keys.map((combo, i) => (
                        <Fragment key={combo.join("+")}>
                          {i > 0 && <span className="px-0.5 text-xs text-muted-foreground">ou</span>}
                          <span className="flex items-center gap-0.5">
                            {combo.map((k) => (
                              <Kbd key={k}>{k}</Kbd>
                            ))}
                          </span>
                        </Fragment>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
