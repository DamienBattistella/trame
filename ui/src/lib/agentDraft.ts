import type { PendingFile } from "@/types";

export type AgentDraft = { question: string; files: PendingFile[] };
export type AgentComposer = { draft: AgentDraft; error?: { message: string; previous?: AgentDraft } };

export function failedAgentDraft(draft: AgentDraft, submitted: AgentDraft, message: string): AgentComposer {
  if (draft.question || draft.files.length) return { draft, error: { message, previous: submitted } };
  return { draft: submitted, error: { message } };
}
