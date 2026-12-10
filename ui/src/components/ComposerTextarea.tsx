import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { searchEmoji, withTone, type Emoji, type SkinTone } from "@/lib/emoji";
import { emojiQuery, expandTypedEmoticon, insertSuggestedEmoji } from "@/lib/emoticons";
import { cn } from "@/lib/utils";
import { REACTIONS } from "@/types";

type Props = Omit<ComponentProps<typeof Textarea>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string, caret: number) => void;
  emojiTone?: SkinTone;
};

type Completion = { field: HTMLTextAreaElement; text: string; caret: number; index: number | null };
type Suggestion = { emoji: string; label: string };

export function ComposerTextarea({ value, onValueChange, emojiTone = 0, ...props }: Props) {
  const listId = useId();
  const selection = useRef<{ field: HTMLTextAreaElement; caret: number } | null>(null);
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [catalog, setCatalog] = useState<Emoji[] | null>(null);
  const candidate = completion?.text === value && !props.disabled && !props.readOnly
    ? emojiQuery(value, completion.caret)
    : null;
  const isCompleting = candidate !== null;
  const query = candidate?.query;
  const exact = candidate?.emoji;
  const matches = useMemo<Suggestion[]>(() => {
    if (query === undefined) return [];
    if (!query && !exact) {
      return REACTIONS.map(({ emoji, label }) => {
        const entry = catalog?.find((item) => item.emoji === emoji);
        return { emoji: entry ? withTone(entry, emojiTone) : emoji, label };
      });
    }
    const results = catalog && query
      ? searchEmoji(catalog, query).filter((entry) => entry.emoji !== exact).slice(0, 6)
        .map((entry) => ({ emoji: withTone(entry, emojiTone), label: entry.name }))
      : [];
    if (exact) results.unshift({ emoji: exact, label: catalog?.find((entry) => entry.emoji === exact)?.name ?? "Émoticône" });
    return results.slice(0, 6);
  }, [catalog, emojiTone, exact, query]);
  const activeIndex = Math.min(completion?.index ?? (query || exact ? 0 : -1), matches.length - 1);

  useEffect(() => {
    if (!isCompleting || catalog) return;
    let current = true;
    void Promise.all([
      import("@/lib/emojiCatalog"),
      document.fonts.load('24px "Trame Emoji"', "😀").catch(() => undefined),
    ]).then(([{ visibleEmoji }]) => {
      if (current) setCatalog(visibleEmoji());
    }).catch(() => undefined);
    return () => { current = false; };
  }, [isCompleting, catalog]);

  useLayoutEffect(() => {
    const pending = selection.current;
    selection.current = null;
    pending?.field.setSelectionRange(pending.caret, pending.caret);
  }, [value]);

  const choose = (suggestion: Suggestion) => {
    if (!candidate || !completion) return;
    const { field, caret } = completion;
    const next = insertSuggestedEmoji(value, candidate.start, caret, suggestion.emoji);
    selection.current = { field, caret: next.caret };
    setCompletion(null);
    onValueChange(next.text, next.caret);
  };

  return (
    <Popover open={matches.length > 0} onOpenChange={(open) => { if (!open) setCompletion(null); }}>
      <PopoverAnchor asChild>
        <Textarea
          {...props}
          value={value}
          aria-autocomplete="list"
          aria-controls={matches.length ? listId : undefined}
          aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          onChange={(e) => {
            const field = e.currentTarget;
            const input = e.nativeEvent as InputEvent;
            const caret = field.selectionStart;
            const typed = !input.isComposing && (input.inputType === "insertText" ||
              input.inputType === "insertLineBreak" || input.inputType === "insertParagraph");
            const expanded = typed && field.selectionEnd === caret && expandTypedEmoticon(field.value, caret);
            if (expanded) {
              selection.current = { field, caret: expanded.caret };
              setCompletion(null);
              onValueChange(expanded.text, expanded.caret);
            } else {
              const searchInput = typed || (!input.isComposing && completion && input.inputType?.startsWith("delete"));
              setCompletion(searchInput && caret === field.selectionEnd && emojiQuery(field.value, caret)
                ? { field, text: field.value, caret, index: null }
                : null);
              onValueChange(field.value, caret);
            }
          }}
          onKeyDown={(e) => {
            if (matches.length && completion && !e.nativeEvent.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setCompletion(null);
                return;
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const index = e.key === "ArrowDown"
                  ? (activeIndex + 1) % matches.length
                  : (Math.max(0, activeIndex) - 1 + matches.length) % matches.length;
                setCompletion({ ...completion, index });
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && activeIndex >= 0)) {
                e.preventDefault();
                choose(matches[Math.max(0, activeIndex)]);
                return;
              }
            }
            props.onKeyDown?.(e);
          }}
          onSelect={(e) => {
            const { selectionStart, selectionEnd } = e.currentTarget;
            setCompletion((current) => current?.caret === selectionStart && selectionStart === selectionEnd ? current : null);
            props.onSelect?.(e);
          }}
          onBlur={(e) => {
            setCompletion(null);
            props.onBlur?.(e);
          }}
        />
      </PopoverAnchor>
      <PopoverContent asChild side="top" align="start" sideOffset={4} collisionPadding={8}
        className="w-64 max-w-(--radix-popover-content-available-width) p-1"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => { if (e.target === completion?.field) e.preventDefault(); }}>
        <ul id={listId} role="listbox" aria-label="Suggestions d’emoji">
          {matches.map(({ emoji, label }, index) => (
            <li key={emoji} id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(matches[index])}
              className={cn("flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-muted", index === activeIndex && "bg-accent text-accent-foreground")}>
              <span aria-hidden className="font-emoji text-lg leading-none">{emoji}</span>
              <span className="truncate">{label}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
