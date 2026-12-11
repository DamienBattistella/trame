// Résumé du matin préparé par l'agent : mapping, tri, compteurs, tâches optimistes et données de démo.
// Logique pure, testée dans ui/tests/morningBrief.test.ts.

export type MorningPriority = "urgent" | "normal" | "low";
export type MorningTaskSource = "mail" | "teams" | "calendar" | "manual";
export type MorningMessageKind = "draft" | "unread" | "follow_up";

export interface MorningAgendaItem {
  eventId: string;
  title: string;
  date: string;
  start: string;
  end: string;
  allDay: boolean;
  organizer: string;
  response: string;
  joinUrl: string;
  threadId: string;
  location: string;
  prep: string;
}

export interface MorningMessageItem {
  threadId: string;
  name: string;
  kind: MorningMessageKind;
  at: string;
  preview: string;
  draftText: string;
  reason: string;
}

export interface MorningMailItem {
  id: string;
  conversationId: string;
  subject: string;
  senderName: string;
  senderAddress: string;
  received: string;
  read: boolean;
  flagged: boolean;
  why: string;
  priority: MorningPriority;
  preview: string;
}

export interface MorningTask {
  id: string;
  title: string;
  done: boolean;
  source: MorningTaskSource;
  sourceRef: string;
  priority: MorningPriority;
  note: string;
  origin: "agent" | "user";
  createdAt: string;
  pending?: boolean;
}

export interface MorningBrief {
  day: string;
  generatedAt: string;
  brain: string;
  summary: string;
  focusAdvice: string;
  agenda: MorningAgendaItem[];
  invitations: MorningAgendaItem[];
  messages: MorningMessageItem[];
  mails: MorningMailItem[];
  tasks: MorningTask[];
  sources: Record<string, string>;
  errors: string[];
}

const PRIO_RANK: Record<MorningPriority, number> = { urgent: 0, normal: 1, low: 2 };
const asPriority = (v: unknown): MorningPriority => (v === "urgent" || v === "low" ? v : "normal");
const asSource = (v: unknown): MorningTaskSource =>
  v === "mail" || v === "teams" || v === "calendar" ? v : "manual";
const asKind = (v: unknown): MorningMessageKind =>
  v === "draft" || v === "follow_up" ? v : "unread";

export function mapAgendaItem(raw: any): MorningAgendaItem {
  return {
    eventId: String(raw?.event_id ?? raw?.eventId ?? ""),
    title: String(raw?.title ?? "Sans titre"),
    date: String(raw?.date ?? ""),
    start: String(raw?.start ?? ""),
    end: String(raw?.end ?? ""),
    allDay: Boolean(raw?.all_day ?? raw?.allDay),
    organizer: String(raw?.organizer ?? ""),
    response: String(raw?.response ?? ""),
    joinUrl: String(raw?.join_url ?? raw?.joinUrl ?? ""),
    threadId: String(raw?.thread_id ?? raw?.threadId ?? ""),
    location: String(raw?.location ?? ""),
    prep: String(raw?.prep ?? ""),
  };
}

export function mapMorningTask(raw: any): MorningTask {
  return {
    id: String(raw?.id ?? ""),
    title: String(raw?.title ?? ""),
    done: Boolean(raw?.done),
    source: asSource(raw?.source),
    sourceRef: String(raw?.source_ref ?? raw?.sourceRef ?? ""),
    priority: asPriority(raw?.priority),
    note: String(raw?.note ?? ""),
    origin: raw?.origin === "user" ? "user" : "agent",
    createdAt: String(raw?.created_at ?? raw?.createdAt ?? ""),
  };
}

export function mapMorningBrief(raw: any): MorningBrief {
  return {
    day: String(raw?.day ?? ""),
    generatedAt: String(raw?.generated_at ?? raw?.generatedAt ?? ""),
    brain: String(raw?.brain ?? ""),
    summary: String(raw?.summary ?? ""),
    focusAdvice: String(raw?.focus_advice ?? raw?.focusAdvice ?? ""),
    agenda: (Array.isArray(raw?.agenda) ? raw.agenda : []).map(mapAgendaItem),
    invitations: (Array.isArray(raw?.invitations) ? raw.invitations : []).map(mapAgendaItem),
    messages: (Array.isArray(raw?.messages) ? raw.messages : []).map((m: any) => ({
      threadId: String(m?.thread_id ?? m?.threadId ?? ""),
      name: String(m?.name ?? ""),
      kind: asKind(m?.kind),
      at: String(m?.at ?? ""),
      preview: String(m?.preview ?? ""),
      draftText: String(m?.draft_text ?? m?.draftText ?? ""),
      reason: String(m?.reason ?? ""),
    })),
    mails: (Array.isArray(raw?.mails) ? raw.mails : []).map((m: any) => ({
      id: String(m?.id ?? ""),
      conversationId: String(m?.conversation_id ?? m?.conversationId ?? ""),
      subject: String(m?.subject ?? "(Sans objet)"),
      senderName: String(m?.sender_name ?? m?.senderName ?? ""),
      senderAddress: String(m?.sender_address ?? m?.senderAddress ?? ""),
      received: String(m?.received ?? ""),
      read: Boolean(m?.read),
      flagged: Boolean(m?.flagged),
      why: String(m?.why ?? ""),
      priority: asPriority(m?.priority),
      preview: String(m?.preview ?? ""),
    })),
    tasks: (Array.isArray(raw?.tasks) ? raw.tasks : []).map(mapMorningTask),
    sources: raw?.sources && typeof raw.sources === "object" ? { ...raw.sources } : {},
    errors: Array.isArray(raw?.errors) ? raw.errors.map(String) : [],
  };
}

/** Tâches ouvertes d'abord, puis par priorité décroissante, puis par ordre de création. */
export function sortTasks(tasks: readonly MorningTask[]): MorningTask[] {
  return [...tasks].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const p = PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
    if (p !== 0) return p;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/** Mails urgents d'abord, puis non lus, puis récents. */
export function sortMorningMails(mails: readonly MorningMailItem[]): MorningMailItem[] {
  return [...mails].sort((a, b) => {
    const p = PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
    if (p !== 0) return p;
    if (a.read !== b.read) return a.read ? 1 : -1;
    return b.received.localeCompare(a.received);
  });
}

export function taskCounts(tasks: readonly MorningTask[]): { done: number; open: number; total: number } {
  const total = tasks.length;
  const done = tasks.filter((t) => t.done).length;
  return { done, open: total - done, total };
}

/** Bascule optimiste d'une tâche (état `pending: true` tant que le moteur n'a pas confirmé). */
export function optimisticToggleTask(tasks: readonly MorningTask[], id: string, done: boolean): MorningTask[] {
  return tasks.map((t) => (t.id === id ? { ...t, done, pending: true } : t));
}

export function confirmTask(tasks: readonly MorningTask[], confirmed: MorningTask, replaceId?: string): MorningTask[] {
  const targetId = replaceId ?? confirmed.id;
  return tasks.map((t) => (t.id === targetId ? { ...confirmed, pending: false } : t));
}

export function removeTask(tasks: readonly MorningTask[], id: string): MorningTask[] {
  return tasks.filter((t) => t.id !== id);
}

/** « Vendredi 11 décembre » en français. */
export function formatDayHeading(dayIso: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dayIso) ? new Date(`${dayIso}T12:00:00`) : new Date();
  const formatted = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(d);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

/** « 08:02 » depuis un ISO local ou « ». */
export function formatGeneratedTime(iso: string): string {
  if (!iso) return "";
  const m = /T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return "";
  return `${Number(m[1])} h ${m[2]}`;
}

export function shortMailTime(received: string): string {
  if (!received) return "";
  const m = /T(\d{2}):(\d{2})/.exec(received);
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(received);
  if (!d) return received.slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (d[0] === today && m) return `${m[1]}:${m[2]}`;
  return `${d[3]}/${d[2]}`;
}

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function demoMorningBrief(day = todayIso()): MorningBrief {
  return {
    day,
    generatedAt: `${day}T08:02:00`,
    brain: "claude",
    summary:
      "Matinée rythmée par 3 réunions entre 9 h 30 et 12 h, puis un créneau dégagé de 2 h 30 cet après-midi pour avancer. Deux mails attendent une validation explicite de ta part avant midi.",
    focusAdvice: "Réponds d'abord à Claire Moreau sur le lot 2 avant le point de 9 h 30, puis garde 14 h – 16 h 30 pour la revue de code.",
    agenda: [
      {
        eventId: "demo-ev-1",
        title: "Point quotidien équipe",
        date: day,
        start: "09:30",
        end: "09:45",
        allDay: false,
        organizer: "Sofia Marino",
        response: "accepted",
        joinUrl: "https://teams.microsoft.com/l/meetup-join/demo-1",
        threadId: "19:aa11@thread.v2",
        location: "Teams",
        prep: "Partager l'avancement sur la mise en qualification.",
      },
      {
        eventId: "demo-ev-2",
        title: "Revue architecture lot 2",
        date: day,
        start: "10:30",
        end: "11:30",
        allDay: false,
        organizer: "Claire Moreau",
        response: "accepted",
        joinUrl: "https://teams.microsoft.com/l/meetup-join/demo-2",
        threadId: "",
        location: "Teams",
        prep: "Trancher la date de bascule et les accès QA.",
      },
      {
        eventId: "demo-ev-3",
        title: "Démo sprint",
        date: day,
        start: "14:00",
        end: "15:00",
        allDay: false,
        organizer: "Lucas Bernard",
        response: "accepted",
        joinUrl: "https://teams.microsoft.com/l/meetup-join/demo-3",
        threadId: "19:bb22@thread.v2",
        location: "Teams",
        prep: "",
      },
      {
        eventId: "demo-ev-4",
        title: "Point 1:1 Sofia",
        date: day,
        start: "16:30",
        end: "17:00",
        allDay: false,
        organizer: "Sofia Marino",
        response: "accepted",
        joinUrl: "https://teams.microsoft.com/l/meetup-join/demo-4",
        threadId: "19:aa11@thread.v2",
        location: "Teams",
        prep: "",
      },
    ],
    invitations: [
      {
        eventId: "demo-inv-1",
        title: "Atelier facturation FIDES",
        date: day,
        start: "10:00",
        end: "11:00",
        allDay: false,
        organizer: "Julie Laurent",
        response: "notResponded",
        joinUrl: "",
        threadId: "",
        location: "Teams",
        prep: "",
      },
    ],
    messages: [
      {
        threadId: "19:bb22@thread.v2",
        name: "Lucas Bernard",
        kind: "draft",
        at: "08:12",
        preview: "Tu as pu jeter un œil à la PR #418 sur le mapping OBX ?",
        draftText: "Je la relis juste après le point de 9 h 30.",
        reason: "Réponse préparée à relire avant envoi.",
      },
      {
        threadId: "19:aa11@thread.v2",
        name: "Sofia Marino",
        kind: "unread",
        at: "07:54",
        preview: "On garde bien l'ordre actuel pour la démo de 14 h ?",
        draftText: "",
        reason: "Attend une confirmation rapide sur l'ordre de la démo.",
      },
    ],
    mails: [
      {
        id: "demo-m-1",
        conversationId: "demo-conv-1",
        subject: "Validation périmètre lot 2",
        senderName: "Claire Moreau",
        senderAddress: "claire.moreau@dedalus.com",
        received: `${day}T07:45:00`,
        read: false,
        flagged: true,
        why: "Attend ton accord sur la date de mise en qualification avant midi.",
        priority: "urgent",
        preview: "Bonjour Damien, peux-tu nous confirmer la date de livraison du lot 2 avant midi ?",
      },
      {
        id: "demo-m-2",
        conversationId: "demo-conv-2",
        subject: "Accès environnement QA",
        senderName: "Marc Lefèvre",
        senderAddress: "marc.lefevre@dedalus.com",
        received: `${day}T07:10:00`,
        read: false,
        flagged: false,
        why: "Demande quel compte de service utiliser pour le connecteur.",
        priority: "normal",
        preview: "Quel compte de service devons-nous renseigner côté QA ?",
      },
    ],
    tasks: [
      {
        id: "demo-t-1",
        title: "Confirmer à Claire la date de livraison du lot 2",
        done: false,
        source: "mail",
        sourceRef: "demo-conv-1",
        priority: "urgent",
        note: "Avant midi · mail de Claire Moreau",
        origin: "agent",
        createdAt: `${day}T08:02:00`,
      },
      {
        id: "demo-t-2",
        title: "Relire la PR #418 sur le mapping OBX",
        done: false,
        source: "teams",
        sourceRef: "19:bb22@thread.v2",
        priority: "normal",
        note: "Demandé par Lucas sur Teams",
        origin: "agent",
        createdAt: `${day}T08:02:01`,
      },
      {
        id: "demo-t-3",
        title: "Indiquer à Marc le compte de service QA",
        done: false,
        source: "mail",
        sourceRef: "demo-conv-2",
        priority: "normal",
        note: "Mail de Marc Lefèvre",
        origin: "agent",
        createdAt: `${day}T08:02:02`,
      },
      {
        id: "demo-t-4",
        title: "Préparer les points du 1:1 avec Sofia",
        done: true,
        source: "calendar",
        sourceRef: "demo-ev-4",
        priority: "low",
        note: "Réunion à 16 h 30",
        origin: "user",
        createdAt: `${day}T08:05:00`,
      },
    ],
    sources: { calendar: "ok", teams: "ok", mail: "ok" },
    errors: [],
  };
}
