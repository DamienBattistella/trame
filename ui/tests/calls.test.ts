// node --test tests/ : appels dans Trame — liens de la fenêtre d'appel, historique, et état
// d'un appel (affichage immédiat, « en cours », retour arrière au refus).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_CALL,
  callBackTarget,
  callDurationLabel,
  callLabel,
  callReducer,
  callWindowUrl,
  filterCalls,
  groupCallsByDay,
  inAppMeetingUrl,
  localIso,
  missedNoticesSince,
  missedSince,
  parkAfter,
  placeCall,
  stagedCall,
  type CallState,
} from "../src/lib/calls.ts";
import { callCommand, callState, callView, dispatchCall, makeRoomForSection, onParkAfterCall, resetCalls, setPreferredCallView, takeCallReply } from "../src/lib/callStore.ts";
import type { TeamsCall } from "../src/api.ts";

const MEETUP = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_ff66%40thread.v2/0?context=%7b%22Tid%22%3a%22demo%22%7d";

const call = (o: Partial<TeamsCall>): TeamsCall => ({
  direction: "incoming", missed: false, at: null, durationS: 0, with: "", threadId: null, callType: "twoParty", mri: null, ...o,
});

test("la fenêtre d'appel n'ouvre qu'un appel ou une réunion Teams, en https", () => {
  assert.ok(callWindowUrl("https://teams.microsoft.com/l/call/0/0?users=a%40example.com"));
  assert.ok(callWindowUrl(MEETUP));
  assert.ok(callWindowUrl("https://teams.microsoft.com/meet/123456?p=abc"));
  for (const bad of [
    "http://teams.microsoft.com/l/call/0/0?users=a",
    "https://teams.microsoft.com.evil.com/l/call/0/0",
    "https://teams.microsoft.com:444/l/call/0/0",
    "https://user@teams.microsoft.com/l/call/0/0",
    "https://teams.microsoft.com/l/chat/0/0?users=a",
    "https://teams.microsoft.com/l/call/",
    "https://teams.microsoft.com/l/call/0/0?users=a b",
    "javascript:alert(1)",
    null,
  ]) assert.equal(callWindowUrl(bad), null, String(bad));
});

test("une réunion s'ouvre dans la page web, sans détour par l'application, lien gardé tel quel", () => {
  const url = inAppMeetingUrl(MEETUP)!;
  assert.ok(url.startsWith(MEETUP + "&"), url);
  assert.match(url, /webjoin=true/);
  assert.match(url, /msLaunch=false/);
  assert.match(url, /suppressPrompt=true/);
  assert.ok(callWindowUrl(url));
  // Déjà là : pas en double.
  assert.equal(inAppMeetingUrl(url), url);
  assert.equal(new URL(inAppMeetingUrl("https://teams.microsoft.com/meet/42")!).searchParams.get("webjoin"), "true");
  assert.equal(inAppMeetingUrl("https://exemple.com/l/meetup-join/x"), null);
});

test("les paramètres de lancement natif de l'invitation sont remplacés sans toucher à son contexte", () => {
  const url = inAppMeetingUrl(`${MEETUP}&webjoin=false&%77ebjoin=false&msLaunch=true&directDl=true&p=a%2Bb#meeting`)!;
  const { searchParams, hash } = new URL(url);
  assert.ok(url.startsWith(`${MEETUP}&p=a%2Bb&`));
  assert.deepEqual(searchParams.getAll("webjoin"), ["true"]);
  assert.deepEqual(searchParams.getAll("msLaunch"), ["false"]);
  assert.deepEqual(searchParams.getAll("directDl"), ["false"]);
  assert.equal(searchParams.get("suppressAutoDownload"), "true");
  assert.equal(hash, "#meeting");
});

test("filtre et recherche de l'historique", () => {
  const calls = [
    call({ with: "Chiara Rossi", missed: true }),
    call({ with: "Lucas Bernard", direction: "outgoing", durationS: 60 }),
    call({ with: "Sofia Marino", durationS: 30 }),
  ];
  assert.deepEqual(filterCalls(calls, "all").map((c) => c.with), ["Chiara Rossi", "Lucas Bernard", "Sofia Marino"]);
  assert.deepEqual(filterCalls(calls, "missed").map((c) => c.with), ["Chiara Rossi"]);
  assert.deepEqual(filterCalls(calls, "incoming").map((c) => c.with), ["Chiara Rossi", "Sofia Marino"]);
  assert.deepEqual(filterCalls(calls, "outgoing").map((c) => c.with), ["Lucas Bernard"]);
  assert.deepEqual(filterCalls(calls, "all", "lUCAS").map((c) => c.with), ["Lucas Bernard"]);
  assert.deepEqual(filterCalls([call({ with: "Céline Morel" })], "all", "celine").length, 1);
});

test("l'historique se range par jour, du plus récent au plus ancien", () => {
  const now = new Date(2026, 11, 10, 15, 0);
  const groups = groupCallsByDay(
    [
      call({ with: "Hier", at: new Date(2026, 11, 9, 9, 0).toISOString() }),
      call({ with: "Matin", at: new Date(2026, 11, 10, 9, 0).toISOString() }),
      call({ with: "Midi", at: new Date(2026, 11, 10, 12, 0).toISOString() }),
    ],
    now,
  );
  assert.deepEqual(groups.map((g) => [g.day, g.calls.map((c) => c.with)]), [
    ["Aujourd'hui", ["Midi", "Matin"]],
    ["Hier", ["Hier"]],
  ]);
});

test("les manqués comptés sur le rail : arrivés après la dernière visite, 24 h sans visite", () => {
  const now = new Date(2026, 11, 10, 15, 0);
  const calls = [
    call({ missed: true, at: localIso(new Date(2026, 11, 10, 14, 0)) }),
    call({ missed: true, at: new Date(2026, 11, 10, 10, 0).toISOString() }),
    call({ missed: true, at: localIso(new Date(2026, 11, 8, 10, 0)) }),
    call({ missed: false, at: localIso(new Date(2026, 11, 10, 14, 30)) }),
  ];
  assert.equal(missedSince(calls, null, now), 2);
  assert.equal(missedSince(calls, localIso(new Date(2026, 11, 10, 12, 0)), now), 1);
  assert.equal(missedSince(calls, localIso(now), now), 0);
  assert.equal(missedSince(calls, "illisible", now), 2);
});

test("pastille du rail : les avis de manqués arrivés après la dernière visite", () => {
  const notices = [{ at: "2026-12-10T14:00:00" }, { at: "2026-12-10T09:00:00" }, { at: null }];
  assert.equal(missedNoticesSince(notices, null), 3);
  assert.equal(missedNoticesSince(notices, "2026-12-10T12:00:00"), 1);
  assert.equal(missedNoticesSince(notices, "2026-12-10T15:00:00"), 0);
});

test("instant local enregistré, au format que le moteur accepte", () => {
  assert.equal(localIso(new Date(2026, 0, 5, 7, 8, 9)), "2026-01-05T07:08:09");
});

test("rappeler : la personne d'abord, sinon la conversation de groupe", () => {
  assert.deepEqual(callBackTarget({ mri: "8:orgid:x", threadId: "19:a@thread.v2" }), { mri: "8:orgid:x" });
  assert.deepEqual(callBackTarget({ mri: null, threadId: "19:a@thread.v2" }), { threadId: "19:a@thread.v2" });
  assert.equal(callBackTarget({ mri: null, threadId: null }), null);
});

test("libellés et durées", () => {
  assert.equal(callLabel({ missed: true, direction: "incoming", durationS: 0 }), "Appel manqué");
  assert.equal(callLabel({ missed: false, direction: "incoming", durationS: 5 }), "Appel reçu");
  assert.equal(callLabel({ missed: false, direction: "outgoing", durationS: 5 }), "Appel passé");
  assert.equal(callLabel({ missed: false, direction: "outgoing", durationS: 0 }), "Sans réponse");
  assert.equal(callDurationLabel(0), "");
  assert.equal(callDurationLabel(45), "45 s");
  assert.equal(callDurationLabel(742), "12 min 22 s");
  assert.equal(callDurationLabel(3720), "1 h 02");
});

const ring = (s: CallState, id = 1) => callReducer(s, { type: "bridge", event: "ringing", id, caller: "Lucas Bernard", video: true });

test("appel entrant : Répondre se voit tout de suite (« Connexion… »), un refus de Teams le ramène", () => {
  let s = ring(NO_CALL);
  assert.deepEqual(s.incoming, { id: 1, caller: "Lucas Bernard", video: true, phase: "ringing" });
  s = callReducer(s, { type: "answer" });
  assert.equal(s.incoming?.phase, "answering");
  // Le pont redit « ça sonne » pendant le geste : la phase en cours n'est pas perdue.
  s = ring(s);
  assert.equal(s.incoming?.phase, "answering");
  const failed = callReducer(s, { type: "answer-failed" });
  assert.equal(failed.incoming?.phase, "ringing");
  // Preuve : le pont dit que l'appel est pris.
  s = callReducer(s, { type: "bridge", event: "active", id: 1, caller: "", video: false });
  assert.deepEqual([s.incoming, s.active], [null, "teams-web"]);
});

test("appel entrant : Refuser retire la carte tout de suite, un refus de Teams la ramène", () => {
  let s = callReducer(ring(NO_CALL), { type: "decline" });
  assert.equal(s.incoming?.phase, "declining");
  assert.equal(callReducer(s, { type: "decline-failed" }).incoming?.phase, "ringing");
  s = callReducer(s, { type: "bridge", event: "idle", id: 1, caller: "", video: false });
  assert.equal(s.incoming, null);
});

test("un autre appel qui sonne remplace le précédent", () => {
  const s = ring(callReducer(ring(NO_CALL, 1), { type: "answer" }), 2);
  assert.deepEqual(s.incoming, { id: 2, caller: "Lucas Bernard", video: true, phase: "ringing" });
});

test("fin d'un appel reçu : Teams intégré retourne hors écran seulement si Trame l'avait montré", () => {
  let s = callReducer(ring(NO_CALL), { type: "shown-for-call" });
  s = callReducer(s, { type: "bridge", event: "active", id: 1, caller: "", video: false });
  const end = callReducer(s, { type: "bridge", event: "idle", id: 1, caller: "", video: false });
  assert.equal(parkAfter(s, end), true);
  assert.equal(end.shownForCall, false);
  const already = callReducer(ring(NO_CALL), { type: "bridge", event: "active", id: 1, caller: "", video: false });
  assert.equal(parkAfter(already, callReducer(already, { type: "bridge", event: "idle", id: 1, caller: "", video: false })), false);
});

test("appel passé : « Préparation… » au clic, puis la fenêtre ; un refus ne laisse rien", () => {
  let s = callReducer(NO_CALL, { type: "dial", key: "a", label: "Lucas Bernard", video: false });
  assert.deepEqual(s.outgoing, { key: "a", label: "Lucas Bernard", video: false });
  // Une réponse d'un ancien geste ne touche pas au geste en cours.
  assert.equal(callReducer(s, { type: "dial-failed", key: "b" }), s);
  assert.equal(callReducer(s, { type: "dial-failed", key: "a" }).outgoing, null);
  s = callReducer(s, { type: "dial-open", key: "a" });
  assert.deepEqual([s.outgoing, s.active], [null, "teams-call"]);
  s = callReducer(s, { type: "call-window-closed" });
  assert.equal(s.active, null);
  // Une réunion rejointe : la fenêtre d'appel s'ouvre sans toucher à un appel en préparation.
  const dialing = callReducer(NO_CALL, { type: "dial", key: "c", label: "Nora", video: true });
  const meeting = callReducer(dialing, { type: "call-window-open" });
  assert.deepEqual([meeting.outgoing?.key, meeting.active], ["c", "teams-call"]);
});

test("le magasin d'appel prévient ses abonnés et remet Teams intégré hors écran à la fin", () => {
  resetCalls();
  let parked = 0;
  const off = onParkAfterCall(() => parked++);
  dispatchCall({ type: "bridge", event: "ringing", id: 7, caller: "Nora", video: false });
  dispatchCall({ type: "shown-for-call" });
  dispatchCall({ type: "bridge", event: "active", id: 7, caller: "", video: false });
  assert.equal(callState().active, "teams-web");
  dispatchCall({ type: "bridge", event: "idle", id: 7, caller: "", video: false });
  assert.equal(parked, 1);
  off();
  resetCalls();
});

test("un appel passé se montre dans Trame, sauf si la fenêtre à part est choisie", () => {
  const s = callReducer(callReducer(NO_CALL, { type: "dial", key: "a", label: "Nora", video: true }), { type: "dial-open", key: "a" });
  assert.equal(s.label, "Nora");
  assert.equal(stagedCall(s, "full"), "teams-call");
  assert.equal(stagedCall(s, "window"), null);
  // Le choix fait pour cet appel l'emporte sur celui retenu, et s'oublie avec l'appel.
  const side = callReducer(s, { type: "view", view: "side" });
  assert.equal(stagedCall(side, "window"), "teams-call");
  const over = callReducer(side, { type: "call-window-closed" });
  assert.deepEqual([over.view, over.label, stagedCall(over, "full")], [null, "", null]);
});

test("un appel reçu se montre dès Répondre, et se retire s'il s'arrête avant d'être pris", () => {
  assert.equal(stagedCall(ring(NO_CALL), "full"), null);
  let s = callReducer(ring(NO_CALL), { type: "answer" });
  s = callReducer(s, { type: "shown-for-call" });
  assert.equal(stagedCall(s, "full"), "teams-web");
  const hungUp = callReducer(s, { type: "bridge", event: "idle", id: 1, caller: "", video: false });
  assert.equal(stagedCall(hungUp, "full"), null);
  assert.equal(parkAfter(s, hungUp), true);
  const taken = callReducer(s, { type: "bridge", event: "active", id: 1, caller: "", video: false });
  assert.deepEqual([stagedCall(taken, "full"), taken.label], ["teams-web", s.incoming?.caller]);
});

test("aller dans une section met l'appel à côté, sans changer la disposition retenue", () => {
  resetCalls();
  makeRoomForSection();
  assert.equal(callState().view, null, "sans appel, rien ne change");
  dispatchCall({ type: "call-window-open", label: "Point hebdo" });
  makeRoomForSection();
  assert.equal(callView(), "side");
  dispatchCall({ type: "call-window-closed" });
  assert.equal(callView(), "full");
  setPreferredCallView("window");
  dispatchCall({ type: "call-window-open" });
  makeRoomForSection();
  assert.equal(callView(), "window");
  resetCalls();
});

test("la vue de l'appel ne recouvre jamais un élément de Trame", () => {
  const slot = { x: 60, y: 100, width: 900, height: 600 };
  assert.deepEqual(placeCall(slot, []), slot);
  assert.deepEqual(placeCall(slot, [{ x: 0, y: 0, width: 50, height: 800 }]), slot, "à côté : rien à céder");
  // Un toast en bas à gauche : la vue s'arrête au-dessus.
  assert.deepEqual(placeCall(slot, [{ x: 70, y: 620, width: 356, height: 70 }]), { x: 60, y: 100, width: 900, height: 520 });
  // Le panneau de l'agent, à droite, sur toute la hauteur : la vue s'arrête à son bord.
  assert.deepEqual(placeCall(slot, [{ x: 640, y: 48, width: 400, height: 700 }]), { x: 60, y: 100, width: 580, height: 600 });
  // Un dialogue et son voile : plus de place, elle se retire.
  assert.equal(placeCall(slot, [{ x: 0, y: 0, width: 1040, height: 720 }]), null);
  assert.equal(placeCall({ x: 0, y: 0, width: 0, height: 0 }, []), null);
});

test("les réponses du pont aux gestes d'appel leur reviennent, pas au moteur", async () => {
  const { id, reply } = callCommand(1000);
  assert.equal(takeCallReply({ id: 42, ok: true }), false);
  assert.equal(takeCallReply({ id, ok: true, result: { ok: true } }), true);
  assert.deepEqual(await reply, { ok: true, result: { ok: true }, error: undefined });
  const late = callCommand(10);
  assert.equal(await late.reply, null);
});
