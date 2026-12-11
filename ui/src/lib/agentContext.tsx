import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useMedia } from "@/lib/useMedia";
import type { MailMessage } from "@/types";

export type AgentScreen = {
  section: "morning" | "inbox" | "mail" | "meetings" | "calendar" | "organigram" | "calls" | "settings";
  label: string;
  text?: string;
  meetingId?: string;
  mail?: Pick<MailMessage, "id" | "conversationId">;
  unavailable?: string;
};

function createScreenStore() {
  let entry: { screen: AgentScreen } | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => entry?.screen,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    register: (screen: AgentScreen) => {
      const current = { screen };
      entry = current;
      notify();
      return () => {
        if (entry !== current) return;
        entry = undefined;
        notify();
      };
    },
  };
}

const AgentContext = createContext<{ store: ReturnType<typeof createScreenStore>; open: () => void; docked: boolean } | null>(null);

export function AgentScreenProvider({ open, visible, children }: { open: () => void; visible: boolean; children: ReactNode }) {
  const [store] = useState(createScreenStore);
  const wide = useMedia("(min-width: 80rem)");
  const docked = visible && wide;
  const value = useMemo(() => ({ store, open, docked }), [store, open, docked]);
  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}

export function useAgentContext() {
  return useContext(AgentContext);
}

export function useAgentScreen(screen: AgentScreen) {
  const store = useAgentContext()?.store;
  const { section, label, text, meetingId, mail, unavailable } = screen;
  const conversationId = mail?.conversationId;
  const messageId = mail?.id;
  useLayoutEffect(() => store?.register({
    section, label, text, meetingId, unavailable,
    mail: conversationId && messageId ? { conversationId, id: messageId } : undefined,
  }), [store, section, label, text, meetingId, conversationId, messageId, unavailable]);
}
