// Invitations dans les mails : le créneau écrit comme Outlook, les conflits, l'invitation du fil,
// l'agenda du jour mis en page, et le pied Teams replié.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agendaLayout, answerable, conflictLine, inviteOf, meetingWhen, meetingWhenRelative, splitTeamsFooter, teamsJoinIn, isTeamsRule, meetingLive, rsvpDone, rsvpFailed } from "../src/lib/mailMeeting.ts";
import type { MailMeeting, MailMessage } from "../src/types.ts";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);
const meeting = (over: Partial<MailMeeting> = {}): MailMeeting => ({
  kind: "request", start: at(11, 11), end: at(11, 12), allDay: false, location: "", organizer: null, response: "none",
  responseRequested: true, cancelled: false, showAs: "tentative", recurring: false, joinUrl: "", eventWebLink: "", conflicts: 0, ...over,
});
const mail = (id: string, m?: Partial<MailMeeting>): MailMessage => ({
  id, conversationId: "c", subject: "Partage", from: { name: "Edouard", address: "e@ex.fr" }, to: [], cc: [], replyTo: [], received: null,
  read: true, preview: "", attachments: false, importance: "normal", focused: true, sensitivity: "normal", draft: false, flagged: false,
  webLink: "", body: "", ...(m ? { meeting: meeting(m) } : {}),
});

test("le créneau comme Outlook : court dans la liste, long dans la carte, journée entière, sur deux jours", () => {
  assert.equal(meetingWhen(meeting()), "Ven 11/12/2026 11:00–12:00");
  assert.equal(meetingWhen(meeting(), true), "Vendredi 11 décembre 2026 · 11:00 – 12:00");
  assert.equal(meetingWhen(meeting({ allDay: true, start: at(11, 0), end: at(12, 0) })), "Ven 11/12/2026 Toute la journée");
  assert.equal(meetingWhen(meeting({ allDay: true, start: at(11, 0), end: at(13, 0) })), "Ven 11/12/2026–Sam 12/12/2026");
  assert.equal(meetingWhen(meeting({ end: at(12, 9) })), "Ven 11/12/2026 11:00–Sam 12/12/2026 09:00");
  assert.equal(meetingWhen(meeting({ start: null })), "");
  // Dans la liste, l'année du jour est omise pour que le créneau tienne.
  assert.equal(meetingWhen(meeting(), false, at(2, 17)), "Ven 11/12 11:00–12:00");
  assert.equal(meetingWhen(meeting(), false, new Date(2025, 11, 30)), "Ven 11/12/2026 11:00–12:00");
});

test("quand, en relatif ; les conflits ; à quoi on peut répondre", () => {
  const now = at(2, 17, 49);
  assert.equal(meetingWhenRelative(at(11, 11), now), "dans 9 jours");
  assert.equal(meetingWhenRelative(at(3, 8), now), "demain");
  assert.equal(meetingWhenRelative(at(2, 23), now), "aujourd'hui");
  assert.equal(meetingWhenRelative(at(1, 8), now), "hier");
  assert.equal(conflictLine(0), "Aucun conflit");
  assert.equal(conflictLine(1), "1 conflit");
  assert.equal(conflictLine(3), "3 conflits");
  assert.equal(conflictLine(null), "");
  assert.ok(answerable(meeting()));
  assert.ok(!answerable(meeting({ response: "organizer" })));
  assert.ok(!answerable(meeting({ kind: "cancelled", cancelled: true })));
  assert.ok(!answerable(meeting({ kind: "accepted" })), "une réponse reçue ne se répond pas");
  assert.ok(!answerable(undefined));
});

test("l'invitation d'un fil : la plus récente, annulation comprise ; pas une réponse reçue", () => {
  assert.equal(inviteOf([mail("a", {}), mail("b"), mail("c", { kind: "accepted" })])?.id, "a");
  assert.equal(inviteOf([mail("a", {}), mail("b", { kind: "cancelled", cancelled: true })])?.id, "b");
  assert.equal(inviteOf([mail("a")]), null);
});

test("l'agenda du jour : au moins trois heures autour de l'invitation, les chevauchements côte à côte", () => {
  const items = [
    { subject: "Partage", start: at(11, 11), end: at(11, 12), showAs: "tentative", cancelled: false, self: true },
    { subject: "Suivi", start: at(11, 11), end: at(11, 11, 30), showAs: "busy", cancelled: false, self: false },
    { subject: "HFX", start: at(11, 14), end: at(11, 15), showAs: "busy", cancelled: false, self: false },
    { subject: "Annulé", start: at(11, 12), end: at(11, 13), showAs: "busy", cancelled: true, self: false },
    { subject: "Loin", start: at(11, 20), end: at(11, 21), showAs: "busy", cancelled: false, self: false },
  ];
  const { hours, blocks } = agendaLayout(items, { start: at(11, 11), end: at(11, 12) });
  assert.deepEqual(hours, [10, 11, 12, 13, 14]);
  assert.deepEqual(blocks.map((b) => b.item.subject), ["Partage", "Suivi", "HFX"]);
  const [self, suivi, hfx] = blocks;
  assert.equal(self.lanes, 2);
  assert.equal(suivi.lanes, 2);
  assert.notEqual(self.lane, suivi.lane);
  assert.equal(hfx.lanes, 1);
  assert.equal(self.top, 20);
  assert.equal(self.height, 20);
  // Seule, l'invitation a son heure, une avant et une après.
  assert.deepEqual(agendaLayout([items[0]], { start: at(11, 11), end: at(11, 12) }).hours, [10, 11, 12]);
});

test("le pied Teams : coupé à la ligne de soulignés qui l'ouvre, le lien pour rejoindre retrouvé", () => {
  const body = "Hello,\n\nMerci d'avance,\n\n________________________________________________________________________________\nRéunion Microsoft Teams\nRejoindre : https://teams.microsoft.com/meet/3328254987060467?p=7OW1jZARH0lvKcm9Eu\nCode secret : m8yR3LR9\n________________";
  const cut = splitTeamsFooter(body);
  assert.equal(cut.main, "Hello,\n\nMerci d'avance,");
  assert.match(cut.footer, /^_{20,}\nRéunion Microsoft Teams/);
  assert.equal(teamsJoinIn(body), "https://teams.microsoft.com/meet/3328254987060467?p=7OW1jZARH0lvKcm9Eu");
  // Une ligne de soulignés sans Teams derrière (signature) reste dans le texte.
  const plain = "Bonjour\n______________________________\nDamien Battistella\nDedalus";
  assert.deepEqual(splitTeamsFooter(plain), { main: plain, footer: "" });
  assert.ok(isTeamsRule("_".repeat(40), "\nMicrosoft Teams meeting\nJoin on your computer"));
  assert.ok(!isTeamsRule("_".repeat(10), "Réunion Microsoft Teams"));
  assert.equal(teamsJoinIn("pas de lien https://evil.example/teams.microsoft.com/meet/1"), "");
});

test("rsvpDone : le même toast dans Mails et Calendrier", () => {
  assert.deepEqual(rsvpDone("accept", { notify: true, requested: true, organizer: "Sofia Marino", comment: "" }),
    { title: "Invitation acceptée", description: "Sofia Marino est prévenu." });
  assert.equal(rsvpDone("decline", { notify: true, requested: true, organizer: "", comment: " Désolé " }).description, "L’organisateur est prévenu, avec ton mot.");
  assert.equal(rsvpDone("tentative", { notify: false, requested: true, organizer: "Sofia", comment: "mot" }).description, "Sans prévenir l’organisateur.");
  assert.equal(rsvpDone("accept", { notify: true, requested: false, organizer: "Sofia", comment: "" }).description, "L’organisateur ne demande pas de réponse.");
});

test("rsvpFailed : une réponse incertaine n'est jamais présentée comme un refus net", () => {
  assert.equal(rsvpFailed("uncertain"), "Réponse non confirmée");
  assert.equal(rsvpFailed(undefined), "Réponse à l’invitation impossible");
});

test("meetingLive : en cours entre le début et la fin seulement", () => {
  const start = new Date("2026-12-11T10:00:00"), end = new Date("2026-12-11T11:00:00");
  assert.equal(meetingLive({ start, end }, new Date("2026-12-11T09:59:00")), false);
  assert.equal(meetingLive({ start, end }, new Date("2026-12-11T10:30:00")), true);
  assert.equal(meetingLive({ start, end }, new Date("2026-12-11T11:00:00")), false);
  assert.equal(meetingLive({ start: null, end }, new Date("2026-12-11T10:30:00")), false);
});
