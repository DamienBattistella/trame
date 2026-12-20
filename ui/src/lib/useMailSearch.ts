import { useEffect, useState } from "react";
import type { Trame } from "@/api";
import type { MailMessage } from "@/types";
import { outlookQuery, SEARCH_DELAY_MS, searchMemory } from "@/lib/mailSearch";

export type MailSearch =
  | { status: "off" }
  | { status: "loading" }
  | { status: "done"; messages: MailMessage[] }
  | { status: "error"; error: string; code?: string; httpStatus?: number; retry: () => void };

const memory = searchMemory();

/**
 * La recherche dans toute la boîte, par Outlook, pour le texte saisi. Seule la réponse du texte et
 * de la source du moment s'affiche : une recherche dépassée est ignorée.
 */
export function useMailSearch(trame: Trame, text: string): MailSearch {
  const query = outlookQuery(text);
  const key = query && `${trame.mailSource}\n${query}`;
  const [answer, setAnswer] = useState<{ key: string; state: MailSearch } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!query || !key) return;
    const kept = memory.get(key);
    if (kept) return setAnswer({ key, state: { status: "done", messages: kept } });
    let stale = false;
    const timer = window.setTimeout(async () => {
      const res = await trame.mailSearch(query);
      if (res.ok) memory.set(key, res.messages);
      if (stale) return;
      setAnswer({
        key,
        state: res.ok ? { status: "done", messages: res.messages } : {
          status: "error", error: res.error, code: res.code, httpStatus: res.status,
          retry: () => {
            setAnswer(null);
            setAttempt((n) => n + 1);
          },
        },
      });
    }, SEARCH_DELAY_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return { status: "off" };
  if (answer?.key === key) return answer.state;
  return { status: "loading" };
}
