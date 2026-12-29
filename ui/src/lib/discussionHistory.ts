import type { Result } from "../api";
import type { MeetingLink, ThreadMessage } from "../types";

export interface DiscussionHistory {
  messages: ThreadMessage[];
  top: boolean;
  meeting: MeetingLink | null;
}

export function containsPreviewMessage(history: Pick<DiscussionHistory, "messages">, previewId: string | null): boolean {
  if (!previewId) return true;
  // Les identifiants numériques du service Teams sont chronologiques. Le dernier
  // aperçu peut déjà avoir été dépassé lorsque le fil est relu.
  const expected = /^\d+$/.test(previewId) ? BigInt(previewId) : null;
  return history.messages.some(({ id }) => id === previewId ||
    (expected !== null && id != null && /^\d+$/.test(id) && BigInt(id) > expected));
}

interface Snapshot extends DiscussionHistory {
  last: number;
  limited: boolean;
  version: number;
  expiresAt: number;
}

interface Reading {
  last: number;
  version: number;
  result: Promise<Result<DiscussionHistory>>;
}

const HISTORY_TTL_MS = 30_000;
const KEPT_DISCUSSIONS = 12;

/** Uniquement en mémoire, pour revenir dans les fils sans attendre Teams. */
export class DiscussionHistoryCache {
  private snapshots = new Map<string, Snapshot>();
  private readings = new Map<string, Reading>();

  peek(threadId: string): Snapshot | undefined {
    return this.snapshots.get(threadId);
  }

  reuse(threadId: string, version: number): Snapshot | undefined {
    const snapshot = this.peek(threadId);
    if (!snapshot) return;
    this.remember(threadId, snapshot);
    if (snapshot.version === version && snapshot.expiresAt > Date.now()) return snapshot;
  }

  read(threadId: string, last: number, version: number, fresh: boolean, fetch: () => Promise<Result<DiscussionHistory>>) {
    const pending = this.readings.get(threadId);
    if (!fresh && pending?.version === version && pending.last === last) return pending.result;

    const result = fetch().then((res) => {
      if (res.ok && this.readings.get(threadId)?.result === result) {
        const previous = this.peek(threadId);
        const limited = Boolean(previous && last > previous.last && res.messages.length <= previous.messages.length);
        this.remember(threadId, { ...res, last, limited, version, expiresAt: Date.now() + HISTORY_TTL_MS });
      }
      return res;
    }).finally(() => {
      if (this.readings.get(threadId)?.result === result) this.readings.delete(threadId);
    });
    this.readings.set(threadId, { last, version, result });
    return result;
  }

  updateMessages(threadId: string, update: (messages: ThreadMessage[]) => ThreadMessage[]): void {
    this.readings.delete(threadId);
    const snapshot = this.peek(threadId);
    if (snapshot) this.remember(threadId, { ...snapshot, messages: update(snapshot.messages) });
  }

  clear(): void {
    this.snapshots.clear();
    this.readings.clear();
  }

  private remember(threadId: string, snapshot: Snapshot): void {
    this.snapshots.delete(threadId);
    this.snapshots.set(threadId, snapshot);
    if (this.snapshots.size > KEPT_DISCUSSIONS) {
      const oldest = this.snapshots.keys().next();
      if (!oldest.done) this.snapshots.delete(oldest.value);
    }
  }
}
