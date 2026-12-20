import { useEffect, useRef, useState } from "react";
import type { Trame } from "@/api";
import type { MailMessage } from "@/types";
import { outlookQuery, SEARCH_DELAY_MS, searchMemory } from "@/lib/mailSearch";

export type MailSearch =
  | { status: "off" }
  | { status: "loading" }
  /** `emptied` : des mails avaient été trouvés, tous rangés depuis. */
  | { status: "done"; messages: MailMessage[]; emptied?: boolean }
  | { status: "error"; error: string; code?: string; httpStatus?: number; retry: () => void };
type Change = (fn: (messages: MailMessage[]) => MailMessage[]) => void;

const memory = searchMemory();
const OFF: MailSearch = { status: "off" };
const LOADING: MailSearch = { status: "loading" };
const NONE: MailMessage[] = [];

/**
 * La recherche dans toute la boîte, par Outlook, pour le texte saisi. Seule la réponse du texte et
 * de la source du moment s'affiche : une recherche dépassée est ignorée.
 * `change` applique un geste aux mails trouvés, `found` rend ceux du moment (pas du dernier rendu).
 */
export function useMailSearch(trame: Trame, text: string): { search: MailSearch; change: Change; found: () => MailMessage[] } {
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
  const search: MailSearch = !key ? OFF : answer?.key === key ? answer.state : LOADING;
  const latest = useRef<MailMessage[]>([]);
  latest.current = search.status === "done" ? search.messages : NONE;
  const change: Change = (fn) => {
    memory.change(fn);
    latest.current = fn(latest.current);
    setAnswer((a) => {
      if (a?.state.status !== "done") return a;
      const messages = fn(a.state.messages);
      return { key: a.key, state: { status: "done", messages, emptied: !messages.length && (a.state.emptied || a.state.messages.length > 0) } };
    });
  };
  return { search, change, found: () => latest.current };
}
