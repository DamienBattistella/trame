import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { MailPerson } from "@/types";
import { IconAction } from "@/components/IconAction";
import { forwardAddresses } from "@/lib/mail";
import { moveRecipient, RECIPIENT_FIELDS, recipientTokens, type DraftForm, type RecipientField } from "@/lib/mailDraftEdit";
import { cn } from "@/lib/utils";

const LABEL: Record<RecipientField, string> = { to: "À", cc: "Cc", bcc: "Cci" };

/**
 * À, Cc et Cci d'un brouillon : chaque destinataire est une pastille qu'on glisse d'un champ à
 * l'autre. Au clavier : Alt+↑/↓ déplace, Entrée modifie, Suppr retire.
 */
export function MailRecipientFields({ form, people, disabled, onChange }: {
  form: DraftForm;
  /** Les destinataires lus dans Outlook : leurs noms habillent les adresses. */
  people: MailPerson[];
  disabled: boolean;
  onChange: (patch: Partial<DraftForm>) => void;
}) {
  const [typing, setTyping] = useState<{ field: RecipientField; text: string } | null>(null);
  const [drag, setDrag] = useState<{ from: RecipientField; token: string } | null>(null);
  const [over, setOver] = useState<RecipientField | null>(null);
  const [said, setSaid] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    const chips = root.current?.querySelectorAll<HTMLElement>("[data-recipient]") ?? [];
    Array.from(chips).find((c) => c.dataset.recipient === focusNext.current)?.focus();
    focusNext.current = null;
  });
  const nameOf = (token: string) => people.find((p) => p.address.toLowerCase() === token.toLowerCase())?.name || token;

  const move = (from: RecipientField, token: string, to: RecipientField) => {
    const patch = moveRecipient(form, from, token, to);
    if (!patch) return;
    setTyping(null);
    onChange(patch);
    setSaid(`${nameOf(token)} déplacé vers ${LABEL[to]}.`);
  };

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2">
      {RECIPIENT_FIELDS.map((field, row) => {
        const tokens = recipientTokens(form[field]);
        // La saisie en cours est déjà dans le champ (elle s'enregistre) : elle s'affiche dans la zone de texte, pas en pastille.
        const text = typing?.field === field ? typing.text : "";
        const chips = text.trim() ? recipientTokens(form[field]).slice(0, -recipientTokens(text).length || undefined) : tokens;
        const put = (next: string[], typed = "") => {
          setTyping(typed ? { field, text: typed } : null);
          onChange({ [field]: [...next, typed.trim()].filter(Boolean).join(", ") });
        };
        const commit = () => {
          if (text) put([...new Set([...chips, ...recipientTokens(text)])]);
        };
        const edit = (token: string) => {
          put(chips.filter((c) => c !== token).concat(recipientTokens(text)), token);
          root.current?.querySelector<HTMLInputElement>(`input[data-field=${field}]`)?.focus();
        };
        const remove = (token: string) => {
          put(chips.filter((c) => c !== token), text);
          root.current?.querySelector<HTMLInputElement>(`input[data-field=${field}]`)?.focus();
        };
        return (
          <div key={field} role="group" aria-label={`Destinataires ${LABEL[field]}`} className="flex items-start gap-2 text-sm"
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = drag.from === field ? "none" : "move";
              if (over !== field) setOver(field);
            }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
            onDrop={(e) => {
              if (!drag) return;
              e.preventDefault();
              move(drag.from, drag.token, field);
              setDrag(null);
              setOver(null);
            }}
          >
            <span className="w-10 shrink-0 pt-1.5 text-muted-foreground" aria-hidden>{LABEL[field]}</span>
            <div
              className={cn(
                "flex min-h-8 min-w-0 flex-1 cursor-text flex-wrap items-center gap-1 rounded-2xl border border-input px-1.5 py-0.5 focus-within:border-ring",
                disabled && "opacity-50",
                drag && drag.from !== field && "border-dashed border-primary/60",
                drag && drag.from !== field && over === field && "bg-primary/10",
              )}
              onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.querySelector("input")?.focus(); }}
            >
              {chips.map((token) => {
                const bad = forwardAddresses(token).invalid.length > 0;
                return (
                  <span key={token} draggable={!disabled}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "copyMove";
                      e.dataTransfer.setData("text/plain", token);
                      setDrag({ from: field, token });
                    }}
                    onDragEnd={() => { setDrag(null); setOver(null); }}
                    className={cn(
                      "flex max-w-full min-w-0 items-center gap-0.5 rounded-full border bg-muted/50 pl-2.5 text-xs",
                      !disabled && "cursor-grab active:cursor-grabbing",
                      bad && "border-destructive text-destructive",
                      drag?.from === field && drag.token === token && "opacity-50",
                    )}
                  >
                    <span role="button" tabIndex={disabled ? -1 : 0} data-recipient={token}
                      aria-label={`${nameOf(token)}, en ${LABEL[field]}`}
                      aria-description="Alt et flèche haut ou bas : changer de champ. Entrée : modifier. Suppr : retirer."
                      title={`${token}\nGlisse vers À, Cc ou Cci (ou Alt+↑/↓). Double-clic : modifier.`}
                      className="truncate rounded-full focus-visible:outline-2 focus-visible:outline-ring"
                      onDoubleClick={() => { if (!disabled) edit(token); }}
                      onKeyDown={(e) => {
                        if (disabled) return;
                        const to = RECIPIENT_FIELDS[row + (e.key === "ArrowUp" ? -1 : 1)];
                        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                          if (to) { focusNext.current = token; move(field, token, to); }
                        } else if (e.key === "Enter") edit(token);
                        else if (e.key === "Delete" || e.key === "Backspace") remove(token);
                        else return;
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                    >{nameOf(token)}</span>
                    <IconAction size="sm" label={`Retirer ${nameOf(token)}`} disabled={disabled} onClick={() => remove(token)}><X /></IconAction>
                  </span>
                );
              })}
              <input data-field={field} aria-label={LABEL[field]} value={text} disabled={disabled}
                placeholder={chips.length ? undefined : "adresse@exemple.fr"}
                className="h-6 min-w-32 flex-1 bg-transparent px-1 outline-none placeholder:text-muted-foreground"
                onChange={(e) => {
                  const typed = e.target.value;
                  // Un séparateur, ou une espace après une adresse complète, pose la pastille.
                  if (/[,;\n]/.test(typed) || (/\s$/.test(typed) && forwardAddresses(typed).valid.length > 0))
                    put([...new Set([...chips, ...recipientTokens(typed)])]);
                  else put(chips, typed);
                }}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); }
                  else if (e.key === "Backspace" && !text && chips.length) { e.preventDefault(); edit(chips[chips.length - 1]); }
                }}
              />
            </div>
          </div>
        );
      })}
      <span role="status" className="sr-only">{said}</span>
    </div>
  );
}
