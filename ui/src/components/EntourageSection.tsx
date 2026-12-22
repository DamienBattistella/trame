import { useEffect, useRef, useState } from "react";
import { motion, useAnimationControls } from "motion/react";
import { Loader2, Upload, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { shake } from "@/components/kit";
import { Trame } from "@/api";
import { cn } from "@/lib/utils";
import { EntourageDirectory } from "@/components/EntourageDirectory";
import { PeopleSummary, Person } from "@/types";

const dateFr = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
};

/** Import et annuaire d’Organigram, alimentés par ENTOURAGE.json exporté d’Orbite. */
export function EntourageSection({ trame }: { trame: Trame }) {
  const [people, setPeople] = useState<PeopleSummary | null>(null);
  const [list, setList] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const controls = useAnimationControls();

  // Un moteur plus ancien ne connaît pas la liste : l'annuaire reste simplement absent.
  const loadList = () => trame.listPeople().then((res) => setList(res.ok ? res.list : []));

  useEffect(() => {
    trame.getPeople().then((res) => res.ok && setPeople(res.people));
    loadList();
  }, [trame.connected]);

  const fail = (title: string, error: string) => {
    controls.start(shake);
    toast.error(title, { description: error });
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    const res = await trame.uploadPeople(file.name, await file.text());
    setBusy(false);
    if (input.current) input.current.value = "";
    if (!res.ok) return fail("Import de l’Organigram impossible", `${res.error} Les données précédentes sont conservées.`);
    setPeople(res.people);
    loadList();
    toast.success(`${res.people.count} personne${res.people.count > 1 ? "s" : ""} dans l’Organigram`);
  };

  const remove = async () => {
    setBusy(true);
    const res = await trame.removePeople();
    setBusy(false);
    if (!res.ok) return fail("Impossible de retirer les données de l’Organigram", res.error);
    setPeople({ loaded: false, count: 0, source: null, generatedAt: null });
    setList([]);
  };

  const when = dateFr(people?.generatedAt ?? null);

  const loaded = Boolean(people?.loaded);
  const importButton = (
    <Button size="sm" variant={loaded ? "outline" : "default"} className="rounded-full" disabled={busy} onClick={() => input.current?.click()}>
      {busy ? <Loader2 className="animate-spin" /> : <Upload />}
      {loaded ? "Remplacer" : "Importer"}
    </Button>
  );

  return (
    <motion.section
      aria-label="Organigram"
      animate={controls}
      className="flex max-w-6xl flex-col gap-5"
      // Le fichier se dépose n'importe où sur la page.
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        if (!drag) setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrag(false);
        pick(e.dataTransfer.files[0]);
      }}
    >
      <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <PageHeader
        title="Organigram"
        description={
          loaded
            ? [`${people!.count} personne${people!.count > 1 ? "s" : ""}`, people!.source && `source : ${people!.source}`, when && `le ${when}`].filter(Boolean).join(" · ")
            : "Qui est qui au travail, pour adapter chaque réponse."
        }
        actions={
          loaded && (
            <>
              <Button size="sm" variant="ghost" className="rounded-full text-muted-foreground" disabled={busy} onClick={remove}>
                Retirer
              </Button>
              {importButton}
            </>
          )
        }
      />
      {drag && loaded && (
        <p role="status" className="rounded-xl border border-dashed border-primary bg-primary/5 px-4 py-3 text-center text-sm text-link">Lâche le nouveau fichier ici</p>
      )}
      {!loaded && (
        <div className={cn("rounded-2xl border border-dashed transition-colors duration-200", drag && "border-primary bg-primary/5")}>
          <EmptyState icon={Users} title={drag ? "Lâche ENTOURAGE.json ici" : "Glisse ENTOURAGE.json ici, ou importe-le"} action={importButton}>
            Le fichier exporté d'Orbite : rôle, équipe et ton de chaque collègue. Trame l'ajoute au brouillon pour répondre juste à chacun ; rien d'autre n'en sort.
          </EmptyState>
        </div>
      )}
      {loaded && list.length > 0 && (
        <EntourageDirectory
          people={list}
          view={trame.entourageView}
          onView={trame.setEntourageView}
          orgDepth={trame.orgDepth}
          onOrgDepth={trame.setOrgDepth}
          myPhoto={trame.state.myPhoto}
        />
      )}
    </motion.section>
  );
}
