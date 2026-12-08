import { test } from "node:test";
import assert from "node:assert/strict";
import {
  byDay,
  canRequestMeetingReport,
  hourRange,
  isoDay,
  isoWeek,
  foldDay,
  crState,
  joinState,
  layoutDay,
  splitAbsences,
  workPlace,
  previousOccurrence,
  relatedMails,
  subjectMatches,
  threadDigest,
  monthGrid,
  rangeLabel,
  relativeLabel,
  meetingPhase,
  transcriptOffer,
  untimed,
  visibleDays,
  weekSpan,
  weekStart,
  dedupeMeetings,
  joinCalendar,
  isPersonal,
  meetingChatId,
  eventMark,
  slotFromDrag,
  hhmm,
  utcInstant,
  isMailAddress,
  nextSlot,
  availabilityRow,
  commonFreeSlots,
  isAvailable,
  workingDays,
  multiDaySlots,
  frenchHoliday,
  ianaZone,
  withinWorkingHours,
  planRow,
  type PersonSchedule,
} from "../src/lib/calendar.ts";

const m = (title: string, date: string | null, start: string | null = null, end: string | null = null, when = "") =>
  ({ title, date, when, start, end });

test("la semaine commence le lundi, même un dimanche", () => {
  assert.equal(isoDay(weekStart(new Date(2026, 10, 26))), "2026-11-23");
  assert.equal(isoDay(weekStart(new Date(2026, 10, 29))), "2026-11-23");
  assert.equal(isoDay(weekStart(new Date(2026, 10, 23))), "2026-11-23");
});

test("jours affichés : sept en semaine, un seul en vue jour", () => {
  const week = visibleDays(new Date(2026, 10, 26, 15), "week").map(isoDay);
  assert.deepEqual(week, ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]);
  assert.deepEqual(visibleDays(new Date(2026, 10, 26, 15), "day").map(isoDay), ["2026-11-26"]);
});

test("numéro de semaine ISO, y compris à cheval sur deux années", () => {
  assert.equal(isoWeek(new Date(2026, 10, 24)), 48);
  assert.equal(isoWeek(new Date(2027, 0, 1)), 53);
  assert.equal(isoWeek(new Date(2026, 0, 1)), 1);
});

test("libellé de la période", () => {
  assert.equal(rangeLabel(visibleDays(new Date(2026, 10, 24), "week")), "23 au 29 nov. 2026");
  assert.equal(rangeLabel(visibleDays(new Date(2026, 11, 1), "week")), "30 nov. au 6 déc. 2026");
  assert.equal(rangeLabel(visibleDays(new Date(2026, 11, 30), "week")), "28 déc. 2026 au 3 janv. 2027");
  assert.equal(rangeLabel(visibleDays(new Date(2026, 10, 24), "day")), "mardi 24 novembre 2026");
});

test("mini-mois : six semaines à partir du lundi qui précède le 1er", () => {
  const grid = monthGrid(new Date(2026, 10, 15));
  assert.equal(grid.length, 6);
  assert.equal(isoDay(grid[0][0]), "2026-10-26");
  assert.equal(isoDay(grid[5][6]), "2026-12-06");
});

test("les réunions qui se chevauchent se partagent la largeur", () => {
  const placed = layoutDay([
    m("A", "2026-11-24", "10:00", "11:00"),
    m("B", "2026-11-24", "10:30", "11:30"),
    m("C", "2026-11-24", "11:00", "12:00"),
    m("D", "2026-11-24", "14:00", "15:00"),
  ]);
  const of = (t: string) => placed.find((p) => p.item.title === t)!;
  assert.deepEqual([of("A").column, of("A").columns], [0, 2]);
  assert.deepEqual([of("B").column, of("B").columns], [1, 2]);
  assert.deepEqual([of("C").column, of("C").columns], [0, 2]);
  assert.deepEqual([of("D").column, of("D").columns], [0, 1]);
});

test("une réunion s'étend sur les colonnes libres à sa droite, comme dans Outlook", () => {
  const placed = layoutDay([
    m("Revue", "2026-11-24", "10:00", "11:00"),
    m("Appel", "2026-11-24", "10:00", "10:30"),
    m("Point", "2026-11-24", "10:00", "10:15"),
    m("Relecture", "2026-11-24", "10:30", "11:00"),
  ]);
  const of = (t: string) => placed.find((p) => p.item.title === t)!;
  assert.deepEqual([of("Revue").column, of("Revue").span, of("Revue").columns], [0, 1, 3]);
  assert.deepEqual([of("Appel").column, of("Appel").span], [1, 1]);
  assert.deepEqual([of("Point").column, of("Point").span], [2, 1]);
  // La colonne 2 est libre dès 10:15 : la relecture de 10:30 la prend aussi.
  assert.deepEqual([of("Relecture").column, of("Relecture").span], [1, 2]);
});

test("au-delà du maximum de colonnes, le reste se replie en un « +N » par créneau", () => {
  const placed = layoutDay([
    m("Absent", "2026-11-24", "14:00", "18:00"),
    m("Sécurité", "2026-11-24", "14:00", "15:00"),
    m("RH", "2026-11-24", "14:00", "14:30"),
    m("Démo", "2026-11-24", "14:15", "15:30"),
    m("Données", "2026-11-24", "14:30", "15:00"),
    m("Seul", "2026-11-24", "09:00", "10:00"),
  ]);
  const { shown, folds } = foldDay(placed, 3);
  assert.deepEqual(shown.map((p) => p.item.title).sort(), ["Absent", "Seul", "Sécurité"]);
  assert.equal(folds.length, 1);
  assert.deepEqual([folds[0].start, folds[0].end, folds[0].column, folds[0].columns], [840, 930, 2, 3]);
  assert.deepEqual(folds[0].items.map((p) => p.item.title), ["RH", "Démo", "Données"]);
  const of = (t: string) => shown.find((p) => p.item.title === t)!;
  assert.deepEqual([of("Absent").columns, of("Sécurité").columns, of("Seul").columns], [3, 3, 1]);
  // Rien n'est replié quand tout tient.
  assert.deepEqual(foldDay(placed, 6), { shown: placed, folds: [] });
});

test("deux créneaux chargés séparés dans un même groupe donnent deux « +N »", () => {
  const placed = layoutDay([
    m("Long", "2026-11-24", "09:00", "12:00"),
    m("A", "2026-11-24", "09:00", "10:00"),
    m("B", "2026-11-24", "09:00", "09:30"),
    m("C", "2026-11-24", "11:00", "12:00"),
    m("D", "2026-11-24", "11:00", "11:30"),
  ]);
  const { shown, folds } = foldDay(placed, 2);
  assert.deepEqual(shown.map((p) => p.item.title), ["Long"]);
  assert.deepEqual(folds.map((f) => [f.start, f.end, f.items.length]), [[540, 600, 2], [660, 720, 2]]);
});

test("horaire relu dans le texte de Teams, minuit et créneau très court", () => {
  const placed = layoutDay([
    m("Texte", "2026-11-24", null, null, "mardi 24 novembre 2026 09:00 - 09:30"),
    m("Nuit", "2026-11-24", "23:30", "00:15"),
    m("Éclair", "2026-11-24", "12:00", "12:05"),
  ]);
  const of = (t: string) => placed.find((p) => p.item.title === t)!;
  assert.deepEqual([of("Texte").start, of("Texte").end], [540, 570]);
  assert.equal(of("Nuit").end, 1440);
  assert.equal(of("Éclair").end - of("Éclair").start, 15);
});

test("réunions sans horaire et rangement par jour", () => {
  const items = [m("A", "2026-11-24", "10:00", "11:00"), m("B", "2026-11-24"), m("C", null, "10:00", "11:00")];
  assert.deepEqual(untimed(items).map((x) => x.title), ["B"]);
  const days = byDay(items);
  assert.deepEqual([...days.keys()], ["2026-11-24"]);
  assert.equal(days.get("2026-11-24")!.length, 2);
});

test("la grille s'élargit pour montrer une réunion tôt ou tard", () => {
  assert.deepEqual(hourRange([]), { from: 8, to: 19 });
  assert.deepEqual(hourRange([{ start: 7 * 60 + 30, end: 8 * 60 }, { start: 20 * 60, end: 21 * 60 + 15 }]), { from: 7, to: 22 });
});

test("libellé relatif à maintenant", () => {
  const now = new Date(2026, 10, 24, 13, 20);
  assert.equal(relativeLabel(m("x", "2026-11-24", "14:00", "15:30"), now), "Dans 40 min");
  assert.equal(relativeLabel(m("x", "2026-11-24", "13:00", "14:00"), now), "En cours");
  assert.equal(relativeLabel(m("x", "2026-11-24", "09:00", "10:00"), now), "Il y a 3 h");
  assert.equal(relativeLabel(m("x", "2026-11-24", "13:00", "13:15"), now), "Il y a 5 min");
  assert.equal(relativeLabel(m("x", "2026-11-23", "09:00", "10:00"), now), "Hier");
  assert.equal(relativeLabel(m("x", "2026-11-20"), now), "Il y a 4 jours");
  assert.equal(relativeLabel(m("x", null), now), null);
});

test("phase d'une réunion : à venir, en cours, terminée, ou inconnue sans créneau", () => {
  const now = new Date(2026, 10, 24, 13, 20);
  assert.equal(meetingPhase(m("x", "2026-11-24", "14:00", "15:30"), now), "upcoming");
  assert.equal(meetingPhase(m("x", "2026-11-24", "13:00", "14:00"), now), "live");
  assert.equal(meetingPhase(m("x", "2026-11-24", "09:00", "10:00"), now), "ended");
  assert.equal(meetingPhase(m("x", "2026-11-23"), now), "ended");
  assert.equal(meetingPhase(m("x", "2026-11-25"), now), "upcoming");
  assert.equal(meetingPhase(m("x", "2026-11-24"), now), null);
  assert.equal(meetingPhase(m("x", null), now), null);
});

test("la transcription ne se propose que si Teams en signale une et que la réunion est finie", () => {
  const now = new Date(2026, 10, 24, 13, 20);
  const meeting = (transcript: boolean, start: string, end: string, threadId = "t-19:meeting_x") =>
    ({ ...m("x", "2026-11-24", start, end), transcript, threadId });
  assert.equal(transcriptOffer(meeting(true, "09:00", "10:00"), now), "fetch");
  assert.equal(transcriptOffer(meeting(false, "09:00", "10:00"), now), "none");
  assert.equal(transcriptOffer(meeting(true, "13:00", "14:00"), now), "live");
  assert.equal(transcriptOffer(meeting(false, "13:00", "14:00"), now), "live");
  // Réunion de canal : Graph peut avoir une transcription que le fil ne signale pas, mais pas avant la fin.
  assert.equal(transcriptOffer(meeting(false, "09:00", "10:00", "chan:19:abc"), now), "search");
  assert.equal(transcriptOffer(meeting(false, "13:00", "14:00", "chan:19:abc"), now), "live");
});

test("le compte-rendu peut être demandé dès la fin d'appel, avant l'heure prévue", () => {
  const early = new Date(2026, 10, 24, 13, 10);
  const withinSlot = new Date(2026, 10, 24, 13, 20);
  const afterSlot = new Date(2026, 10, 24, 14, 5);
  const meeting = {
    ...m("x", "2026-11-24", "13:00", "14:00"),
    mid: String(early.getTime()),
    transcript: false,
  };
  assert.equal(canRequestMeetingReport(meeting, withinSlot), true);
  assert.equal(canRequestMeetingReport(meeting, afterSlot), true);
  assert.equal(canRequestMeetingReport({ ...meeting, mid: String(afterSlot.getTime()) }, afterSlot), false);
  assert.equal(canRequestMeetingReport({ ...meeting, transcript: true }, afterSlot), true);
  assert.equal(canRequestMeetingReport({ ...meeting, transcript: true }, new Date(2026, 10, 24, 12)), false);
});

test("semaine de travail : du lundi au vendredi ; l'agenda est lu sur la semaine entière", () => {
  assert.deepEqual(visibleDays(new Date(2026, 10, 28), "work_week").map(isoDay), ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"]);
  assert.deepEqual(weekSpan(new Date(2026, 10, 28)), { start: "2026-11-23", end: "2026-11-29" });
});

const MEET = "title-19:meeting_strat@thread.v2";
const meeting = (o: Record<string, unknown> = {}) => ({
  meetingId: "m1", threadId: MEET, mid: "1000", chat: "Stratégie GAP", title: "Stratégie GAP", when: "",
  date: "2026-11-25", start: "15:00", end: "15:30", transcript: false, saved: null as unknown, ...o,
});
const event = (o: Record<string, unknown> = {}) => ({
  id: "e1|2026-11-25", title: "Stratégie Gestion rendez-vous GAP/WebAgenda/Bornes", date: "2026-11-25", start: "15:00", end: "15:30",
  allDay: false, showAs: "busy", private: false, online: true, threadId: MEET, ...o,
});

test("un appel coupé puis relancé : une seule réunion, celle qui a la transcription", () => {
  const twice = [meeting({ meetingId: "a", mid: "1000" }), meeting({ meetingId: "b", mid: "2000", transcript: true }), meeting({ meetingId: "c", mid: "3000" })];
  assert.deepEqual(dedupeMeetings(twice).map((x) => x.meetingId), ["b"]);
  // Deux créneaux différents dans la même conversation (réunion récurrente) : deux réunions.
  assert.equal(dedupeMeetings([meeting(), meeting({ meetingId: "z", date: "2026-11-26" })]).length, 2);
});

test("agenda d'abord : la réunion lue rejoint son événement (même conversation), titre de l'agenda, un seul bloc", () => {
  const items = joinCalendar([event()], [meeting({ meetingId: "a" }), meeting({ meetingId: "b", mid: "2000", transcript: true })], false);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Stratégie Gestion rendez-vous GAP/WebAgenda/Bornes");
  assert.equal(items[0].meeting?.meetingId, "b");
  assert.equal(items[0].event?.id, "e1|2026-11-25");
});

test("agenda d'abord : réunions jamais lancées et à venir affichées ; réunion lue sans événement gardée à part", () => {
  const items = joinCalendar(
    [event({ id: "never", threadId: "title-19:meeting_other@thread.v2", title: "CIR 2026", start: "11:00", end: "12:00" })],
    [meeting({ meetingId: "group-call", threadId: "title-19:grp@thread.v2", title: "Projet X", chat: "Projet X" })],
    false
  );
  assert.deepEqual(items.map((i) => [i.key, Boolean(i.event), Boolean(i.meeting)]), [["ev:never", true, false], ["m:group-call", false, true]]);
});

test("sans conversation dans l'agenda, la réunion lue est reconnue par son titre, le même jour, à moins de 2 h", () => {
  const ev = event({ threadId: "", title: "Stratégie GAP", start: "15:15", end: "15:45" });
  assert.equal(joinCalendar([ev], [meeting()], false).length, 1);
  assert.equal(joinCalendar([{ ...ev, start: "18:00", end: "18:30" }], [meeting()], false).length, 2);
});

test("absences, événements privés et sans réunion Teams : masqués sauf demande", () => {
  const away = event({ id: "oof", title: "Out of the office", showAs: "oof", online: false, threadId: "" });
  const room = event({ id: "room", title: "Meeting Room réservation", online: false, threadId: "" });
  const secret = event({ id: "p", title: "Orthophoniste", private: true, online: false, threadId: "" });
  assert.ok([away, room, secret].every(isPersonal));
  assert.equal(isPersonal(event()), false);
  assert.equal(joinCalendar([away, room, secret, event()], [], false).length, 1);
  assert.equal(joinCalendar([away, room, secret, event()], [], true).length, 4);
});

test("un événement sur la journée reste sans horaire (bandeau en tête du jour)", () => {
  const items = joinCalendar([event({ id: "ad", allDay: true, start: null, end: null, private: true, online: false, threadId: "" })], [], true);
  assert.equal(untimed(items).length, 1);
});

test("la conversation d'une réunion : celle de l'agenda, sinon celle de la réunion lue, jamais un canal", () => {
  const chat = "19:meeting_abc@thread.v2";
  assert.equal(meetingChatId({ event: { chatId: chat }, meeting: null }), chat);
  assert.equal(meetingChatId({ event: null, meeting: { threadId: `title-${chat}` } }), chat);
  assert.equal(meetingChatId({ event: null, meeting: { threadId: chat } }), chat);
  assert.equal(meetingChatId({ event: { chatId: "" }, meeting: null }), "");
  assert.equal(meetingChatId({ event: { chatId: "19:c@thread.tacv2;messageid=17" }, meeting: { threadId: "chan:19:c@thread.tacv2;messageid=17" } }), "");
});

test("ce que Teams montre en plus de la couleur : annulée, refusée, sans réponse, provisoire, disponible, ailleurs", () => {
  const mark = (o: Record<string, unknown>) => eventMark({ showAs: "busy", response: "accepted", cancelled: false, ...o });
  assert.equal(mark({}), null);
  assert.equal(mark({ response: "organizer" }), null);
  assert.equal(mark({ cancelled: true, response: "declined" }), "cancelled");
  assert.equal(mark({ response: "declined" }), "declined");
  assert.equal(mark({ response: "pending" }), "pending");
  assert.equal(mark({ response: "tentative" }), "tentative");
  assert.equal(mark({ showAs: "tentative", response: "" }), "tentative");
  assert.equal(mark({ showAs: "free" }), "free");
  assert.equal(mark({ showAs: "workingElsewhere" }), "elsewhere");
  assert.equal(eventMark(null), null);
});

test("une réunion annulée reste affichée mais ne prend pas la transcription d'une réunion tenue", () => {
  const items = joinCalendar([event({ cancelled: true })], [meeting({ transcript: true })], false);
  assert.deepEqual(items.map((i) => [i.key, Boolean(i.event), Boolean(i.meeting)]), [["ev:e1|2026-11-25", true, false], ["m:m1", false, true]]);
});

test("badge CR : rédigé, en PR, probable, à faire, ou rien", () => {
  const now = new Date(2026, 11, 4, 12, 0);
  const meeting = { title: "Revue", when: "", date: "2026-12-03", start: "09:00", end: "10:00", transcript: true };
  const item = { event: null, meeting };
  const repo = (extra = {}) => ({ match: { prNumber: null, sure: true, ...extra } });
  assert.equal(crState(item, repo(), true, false, now), "merged");
  assert.equal(crState(item, repo({ prNumber: 12 }), true, false, now), "pr");
  assert.equal(crState(item, repo({ sure: false }), true, false, now), "probable");
  assert.equal(crState(item, { match: null }, true, false, now), "todo");
  // Dépôts pas encore fouillés : on ne prétend pas qu'il manque un compte-rendu.
  assert.equal(crState(item, undefined, false, false, now), null);
  // Sans transcription, rien à rédiger ; une transcription enregistrée sur le poste suffit.
  assert.equal(crState({ event: null, meeting: { ...meeting, transcript: false } }, { match: null }, true, false, now), null);
  assert.equal(crState({ event: null, meeting: { ...meeting, transcript: false } }, { match: null }, true, true, now), "todo");
  // Pas encore terminée, annulée, ou simple événement d'agenda.
  assert.equal(crState({ event: null, meeting: { ...meeting, date: "2026-12-04", start: "11:30", end: "12:30" } }, { match: null }, true, false, now), null);
  assert.equal(crState({ event: { cancelled: true }, meeting }, repo(), true, false, now), null);
  assert.equal(crState({ event: {}, meeting: null }, undefined, true, false, now), null);
});

test("préparer : la dernière fois, même conversation ou même titre, terminée avant", () => {
  // 07:30 : la réunion de 07:00 ce matin est en cours, pas encore « la dernière fois ».
  const now = new Date(2026, 11, 4, 7, 30);
  const mk = (title: string, date: string, start: string, threadId = "") =>
    ({ title, when: "", date, start, end: `${String(Number(start.slice(0, 2)) + 1).padStart(2, "0")}:00`, threadId });
  const meetings = [
    mk("Atelier parcours patient", "2026-11-20", "15:00"),
    mk("Atelier  Parcours patient", "2026-12-03", "15:00"),
    mk("Autre réunion", "2026-12-03", "16:00", "title-19:meeting_x@thread.v2"),
    mk("Atelier parcours patient", "2026-12-04", "07:00"),
    mk("Atelier parcours patient", "2026-12-05", "11:00"),
  ];
  const item = { title: "Atelier parcours patient", date: "2026-12-05", start: "11:00", meeting: null };
  assert.equal(previousOccurrence(item, meetings, now)?.date, "2026-12-03");
  // Même conversation, autre titre : c'est la même série.
  const byThread = { title: "Renommée", date: "2026-12-05", start: "11:00", meeting: { threadId: "title-19:meeting_x@thread.v2" } };
  assert.equal(previousOccurrence(byThread, meetings, now)?.title, "Autre réunion");
  assert.equal(previousOccurrence({ ...item, title: "Jamais vue" }, meetings, now), null);
});

test("préparer : un objet de mail parle-t-il de la réunion ?", () => {
  assert.ok(subjectMatches("Atelier parcours patient", "RE: TR: Atelier parcours patient : support"));
  assert.ok(subjectMatches("Atelier parcours patient", "Accepté : Atelier parcours patient"));
  assert.ok(subjectMatches("Comité de pilotage Hexaflux", "Préparation du comité Hexaflux"));
  assert.ok(!subjectMatches("Point budget", "Les nouveautés de la semaine"));
  // Un seul mot porteur en commun ne suffit pas.
  assert.ok(!subjectMatches("Revue de sprint", "Sprint planning équipe B"));
  assert.ok(!subjectMatches("RH", "RH"));
});

test("préparer : mails liés, récents, un par conversation, trois au plus", () => {
  const now = new Date(2026, 11, 4, 8, 0);
  const mail = (id: string, conversationId: string, subject: string, daysAgo: number) =>
    ({ id, conversationId, subject, received: new Date(now.getTime() - daysAgo * 86400000) });
  const mails = [
    mail("a", "c1", "Atelier parcours patient : support", 3),
    mail("b", "c1", "RE: Atelier parcours patient : support", 1),
    mail("c", "c2", "Atelier parcours patient - salle", 2),
    mail("d", "c3", "Atelier parcours patient", 40),
    mail("e", "c4", "Devis migration", 0),
    { id: "f", conversationId: "c5", subject: "Atelier parcours patient", received: null },
  ];
  assert.deepEqual(relatedMails("Atelier parcours patient", mails, now).map((m) => m.id), ["b", "c"]);
  assert.deepEqual(relatedMails("Atelier parcours patient", mails, now, 1).map((m) => m.id), ["b"]);
});

test("préparer : le fil, sans supprimés ni vides, les derniers dans l'ordre", () => {
  const msgs = [
    { text: "un", sender: "A" },
    { text: "deux\n  lignes", sender: "B" },
    { text: "Ce message a été supprimé.", sender: "A", deleted: true },
    { text: "   ", sender: "B" },
    { text: "", sender: "C", files: [{ name: "support.pdf" }] },
    { text: "trois", sender: "A" },
  ];
  assert.deepEqual(threadDigest(msgs).map((m) => m.line), ["un", "deux lignes", "📎 support.pdf", "trois"]);
  assert.deepEqual(threadDigest(msgs, 2).map((m) => m.line), ["📎 support.pdf", "trois"]);
  assert.deepEqual(threadDigest([]), []);
});

test("Rejoindre sur le bloc : 5 minutes avant, pendant, jamais après ni sans lien", () => {
  const e = { online: true, joinUrl: "https://teams.microsoft.com/l/meetup-join/x", cancelled: false, date: "2026-12-04", start: "10:00", end: "11:00" };
  const at = (h: number, m: number) => new Date(2026, 11, 4, h, m);
  assert.equal(joinState(e, at(9, 54)), null);
  assert.equal(joinState(e, at(9, 55)), "soon");
  assert.equal(joinState(e, at(10, 30)), "live");
  assert.equal(joinState(e, at(11, 0)), null);
  assert.equal(joinState({ ...e, joinUrl: "" }, at(10, 30)), null);
  assert.equal(joinState({ ...e, online: false }, at(10, 30)), null);
  assert.equal(joinState({ ...e, cancelled: true }, at(10, 30)), null);
  assert.equal(joinState({ ...e, allDay: true }, at(10, 30)), null);
  assert.equal(joinState(null, at(10, 30)), null);
});

test("absences : la journée entière grise la colonne, une plage devient une bande", () => {
  const ev = (showAs: string, extra = {}) => ({ showAs, allDay: false, cancelled: false, ...extra });
  const it = (title: string, start: string | null, end: string | null, event: ReturnType<typeof ev> | null, meeting: unknown = null) =>
    ({ title, start, end, event, meeting });
  const items = [
    it("Congés", null, null, ev("oof", { allDay: true })),
    it("Médecin", "14:00", "16:00", ev("oof")),
    it("Soirée", "22:00", "00:00", ev("oof")),
    it("Annulée", "10:00", "11:00", ev("oof", { cancelled: true })),
    it("Réunion", "09:00", "10:00", ev("busy")),
    it("Réunion lue", "11:00", "12:00", ev("oof"), { id: "m" }),
  ];
  const { rest, absence } = splitAbsences(items);
  assert.equal(absence.allDay, "Congés");
  assert.deepEqual(absence.ranges, [{ start: 840, end: 960, title: "Médecin" }, { start: 1320, end: 1440, title: "Soirée" }]);
  // La pastille de la journée reste (son volet), les plages quittent la grille ; le reste ne bouge pas.
  assert.deepEqual(rest.map((x) => x.title), ["Congés", "Annulée", "Réunion", "Réunion lue"]);
  // Une absence horaire de minuit à minuit (découpée par jour) couvre la journée.
  assert.equal(splitAbsences([it("Voyage", "00:00", "00:00", ev("oof"))]).absence.allDay, "Voyage");
  assert.deepEqual(splitAbsences([]).absence, { allDay: null, ranges: [] });
});

test("lieu de travail : à distance sur la journée ou au moins 4 h", () => {
  const e = (showAs: string, start: string | null, end: string | null, allDay = false, cancelled = false) =>
    ({ showAs, start, end, allDay, cancelled, title: "Télétravail" });
  assert.deepEqual(workPlace([e("workingElsewhere", null, null, true)]), { kind: "elsewhere", title: "Télétravail" });
  assert.deepEqual(workPlace([e("workingElsewhere", "08:00", "12:00")]), { kind: "elsewhere", title: "Télétravail" });
  assert.equal(workPlace([e("workingElsewhere", "08:00", "11:00")]), null);
  assert.equal(workPlace([e("workingElsewhere", null, null, true, true)]), null);
  assert.equal(workPlace([e("busy", null, null, true)]), null);
  assert.equal(workPlace([]), null);
});

test("nouvel événement : un clic donne la demi-heure, un glissé s'arrondit, borné à la journée affichée", () => {
  // Grille de 8 h à 20 h, 60 px par heure.
  assert.deepEqual(slotFromDrag(130, 130, 60, 8, 20), { start: 600, end: 630 }); // clic à 10:10
  assert.deepEqual(slotFromDrag(130, 250, 60, 8, 20), { start: 600, end: 750 }); // 10:10 → 12:10
  assert.deepEqual(slotFromDrag(250, 130, 60, 8, 20), { start: 600, end: 750 }); // glissé vers le haut
  assert.deepEqual(slotFromDrag(715, 715, 60, 8, 20), { start: 1170, end: 1200 }); // dernière demi-heure
  assert.deepEqual(slotFromDrag(-20, 10, 60, 8, 20), { start: 480, end: 510 });
  assert.equal(hhmm(570), "09:30");
  assert.equal(hhmm(1440), "24:00");
});

test("nouvel événement : heure locale vers instant UTC, adresses vérifiées", () => {
  const at = utcInstant("2026-12-07", "09:30")!;
  assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  assert.equal(new Date(at).getTime(), new Date(2026, 11, 7, 9, 30).getTime());
  assert.equal(new Date(utcInstant("2026-12-07", "24:00")!).getTime(), new Date(2026, 11, 8, 0, 0).getTime());
  assert.equal(utcInstant("2026-12-07", "9h"), null);
  assert.equal(utcInstant("demain", "09:00"), null);
  assert.equal(isMailAddress(" hugo@ex.fr "), true);
  assert.equal(isMailAddress("Hugo Lefèvre"), false);
  assert.equal(isMailAddress("a@b"), false);
});

test("nouvelle réunion : la prochaine demi-heure aujourd'hui, sinon 9 h le premier jour affiché", () => {
  const week = [0, 1, 2, 3, 4].map((k) => new Date(2026, 11, 7 + k));
  assert.deepEqual(nextSlot(week, new Date(2026, 11, 8, 10, 12)), { date: "2026-12-08", start: "10:30", end: "11:00" });
  assert.deepEqual(nextSlot(week, new Date(2026, 11, 8, 10, 30)), { date: "2026-12-08", start: "11:00", end: "11:30" });
  assert.deepEqual(nextSlot(week, new Date(2026, 11, 8, 23, 45)), { date: "2026-12-07", start: "09:00", end: "09:30" });
  assert.deepEqual(nextSlot(week, new Date(2026, 11, 20, 10, 0)), { date: "2026-12-07", start: "09:00", end: "09:30" });
});

test("disponibilités : les occupations précises priment sur la vue, la plus forte l'emporte", () => {
  const from = Date.parse("2099-12-11T08:00:00Z");
  const p: PersonSchedule = { address: "a@ex.fr", me: false, error: "", view: ["busy", "busy", "busy", "busy"],
    items: [
      { status: "tentative", start: "2099-12-11T08:30:00Z", end: "2099-12-11T09:30:00Z" },
      { status: "oof", start: "2099-12-11T09:00:00Z", end: "2099-12-11T09:15:00Z" },
    ] };
  assert.deepEqual(availabilityRow(p, from, 30, 4), ["free", "tentative", "oof", "free"]);
  // Sans occupations précises : la vue, alignée sur son propre début.
  const v: PersonSchedule = { ...p, items: [], view: ["free", "busy", "workingElsewhere"] };
  assert.deepEqual(availabilityRow(v, from + 30 * 60_000, 30, 3, from), ["busy", "workingElsewhere", "free"]);
  assert.deepEqual(availabilityRow({ ...p, error: "non partagé" }, from, 30, 2), [null, null]);
  assert.equal(isAvailable("workingElsewhere"), true);
  assert.equal(isAvailable("tentative"), false);
});

test("disponibilités : créneaux communs, agenda illisible ignoré, sans chevauchement", () => {
  const F = "free" as const, B = "busy" as const;
  const rows = [
    [F, F, B, F, F, F, F, F],
    [F, B, F, F, F, F, B, F],
    [null, null, null, null, null, null, null, null],
  ];
  assert.deepEqual(commonFreeSlots(rows, 2, 0, 3), [3]);
  assert.deepEqual(commonFreeSlots(rows, 1, 0, 5), [0, 3, 4, 5, 7]);
  assert.deepEqual(commonFreeSlots(rows, 1, 4, 2), [4, 5]);
});

test("plusieurs jours : jours ouvrés seulement, à partir du jour choisi", () => {
  // Vendredi 11 décembre 2026 → vendredi, lundi, mardi.
  assert.deepEqual(workingDays("2026-12-11", 3), ["2026-12-11", "2026-12-14", "2026-12-15"]);
  assert.deepEqual(workingDays("2026-12-12", 1), ["2026-12-14"]);
  assert.deepEqual(workingDays("demain", 2), []);
});

test("plusieurs jours : créneaux libres pour tous, jour par jour, rien dans le passé", () => {
  const at = (day: string, hm: string) => utcInstant(day, hm)!;
  const busy = (day: string, a: string, b: string) => ({ status: "busy" as const, start: at(day, a), end: at(day, b) });
  const me: PersonSchedule = { address: "moi@ex.fr", me: true, error: "", view: [],
    items: [busy("2026-12-14", "09:00", "12:00"), busy("2026-12-15", "09:00", "17:00")] };
  const hugo: PersonSchedule = { address: "hugo@ex.fr", me: false, error: "", view: [],
    items: [busy("2026-12-14", "12:00", "17:00"), busy("2026-12-15", "17:00", "18:00")] };
  const ext: PersonSchedule = { address: "x@autre.fr", me: false, error: "non partagé", view: [], items: [] };
  const days = ["2026-12-14", "2026-12-15", "2026-12-16"];
  const o = { fromMin: 9 * 60, toMin: 18 * 60, step: 30, need: 2, perDay: 1 };
  const found = multiDaySlots([me, hugo, ext], days, at("2026-12-14", "09:00"), o);
  assert.deepEqual(found, [
    { date: "2026-12-14", start: 17 * 60 }, // libre pour les deux après 17 h seulement
    { date: "2026-12-16", start: 9 * 60 }, // le 15, pas une heure libre pour tous
  ]);
  // Rien avant l'instant donné : le 16 à 10 h 10, la première proposition est 10:30.
  const later = multiDaySlots([me, hugo], ["2026-12-16"], at("2026-12-14", "09:00"), { ...o, notBefore: Date.parse(at("2026-12-16", "10:10")) });
  assert.deepEqual(later, [{ date: "2026-12-16", start: 10 * 60 + 30 }]);
  assert.equal(multiDaySlots([me, hugo], days, at("2026-12-14", "09:00"), { ...o, perDay: 3, max: 2 }).length, 2);
});

test("jours fériés : les onze nationaux, Pâques mobile, sautés par la recherche", () => {
  assert.equal(frenchHoliday("2026-12-25"), "Noël");
  assert.equal(frenchHoliday("2027-01-01"), "Jour de l'an");
  // Pâques 2027 : 28 mars → lundi 29 mars, Ascension 6 mai, Pentecôte lundi 17 mai.
  assert.equal(frenchHoliday("2027-03-29"), "Lundi de Pâques");
  assert.equal(frenchHoliday("2027-05-06"), "Ascension");
  assert.equal(frenchHoliday("2027-05-17"), "Lundi de Pentecôte");
  // Pâques 2026 : 5 avril.
  assert.equal(frenchHoliday("2026-04-06"), "Lundi de Pâques");
  assert.equal(frenchHoliday("2026-12-24"), null);
  // Jeudi 24 décembre 2026 → 24, (25 férié), 28, 29.
  assert.deepEqual(workingDays("2026-12-24", 3), ["2026-12-24", "2026-12-28", "2026-12-29"]);
  assert.deepEqual(workingDays("2026-12-24", 2, () => null), ["2026-12-24", "2026-12-25"]);
});

test("horaires de travail : jours, plage et fuseau déclarés ; hors horaires jamais proposé", () => {
  assert.equal(ianaZone("Romance Standard Time"), "Europe/Paris");
  assert.equal(ianaZone("Europe/Lisbon"), "Europe/Lisbon");
  assert.equal(ianaZone("Martian Standard Time"), null);
  const paris = { days: ["monday", "tuesday", "wednesday", "thursday"], start: "09:00", end: "17:00", timeZone: "Romance Standard Time" };
  // Lundi 14 décembre 2026, Paris = UTC+1.
  const utc = (hm: string, d = "2026-12-14") => Date.parse(`${d}T${hm}:00Z`);
  assert.equal(withinWorkingHours(paris, utc("08:00"), 30), true); // 09:00 à Paris
  assert.equal(withinWorkingHours(paris, utc("07:30"), 30), false); // 08:30 à Paris
  assert.equal(withinWorkingHours(paris, utc("15:30"), 30), true); // 16:30–17:00
  assert.equal(withinWorkingHours(paris, utc("16:00"), 30), false); // 17:00
  assert.equal(withinWorkingHours(paris, utc("10:00", "2026-12-18"), 30), false); // vendredi non travaillé
  assert.equal(withinWorkingHours(null, utc("03:00"), 30), true);
  const london = { ...paris, timeZone: "GMT Standard Time" };
  assert.equal(withinWorkingHours(london, utc("16:00"), 30), true, "17:00 à Paris = 16:00 à Londres");
  // Une case libre hors horaires devient « hors horaires » ; occupée, elle reste occupée.
  const p: PersonSchedule = { address: "a@ex.fr", me: false, error: "", view: [], workingHours: paris,
    items: [{ status: "busy", start: "2026-12-14T07:00:00Z", end: "2026-12-14T07:30:00Z" }] };
  assert.deepEqual(planRow(p, utc("07:00"), 30, 3), ["busy", "offHours", "free"]);
  const found = multiDaySlots([p], ["2026-12-14"], "2026-12-14T06:00:00Z", { fromMin: 7 * 60, toMin: 20 * 60, step: 30, need: 2, perDay: 1 });
  assert.equal(utcInstant(found[0].date, hhmm(found[0].start)), "2026-12-14T08:00:00Z", "jamais avant ses 9 h à Paris");
});

test("la vue commune garde les rendez-vous Google et rattache les transcriptions à Outlook", () => {
  const outlook = event({ source: "outlook", threadId: "", title: "Stratégie GAP" });
  const google = { ...outlook, id: "google:e1|2026-11-25", source: "google" as const, online: false };
  const microsoftMeeting = meeting({ transcript: true });
  const items = joinCalendar([google, outlook], [microsoftMeeting], false);
  assert.deepEqual(items.map((item) => [item.event?.id, item.meeting?.meetingId]), [
    [google.id, undefined],
    [outlook.id, microsoftMeeting.meetingId],
  ]);
  assert.deepEqual(joinCalendar([google], [], false).map((item) => item.key), [`ev:${google.id}`]);
});
