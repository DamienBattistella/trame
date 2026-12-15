// node --test tests/ : Node 24 lit le TypeScript tel quel, sans dépendance de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canNotifyCall, DEFAULT_PREFS, inQuietHours, reportToasts, toasts, type NoticeLike, type NotifyPrefs } from "../src/lib/notifyPrefs.ts";

const at = (h: number, m = 0) => new Date(2026, 10, 26, h, m);
const n = (over: Partial<NoticeLike>): NoticeLike => ({
  threadId: "t1", conversation: "Lucas Bernard", from: "Lucas Bernard", text: "Salut", surface: "dm", ...over,
});
const prefs = (over: Partial<NotifyPrefs>): NotifyPrefs => ({ ...DEFAULT_PREFS, ...over });

test("par défaut, tout est notifié, un message = une notification", () => {
  assert.deepEqual(toasts([n({})], DEFAULT_PREFS, at(10)), [{ title: "Lucas Bernard", body: "Salut" }]);
});

test("« privés et mentions » laisse passer ces deux-là seulement (tout est suivi)", () => {
  const p = prefs({ scope: "direct" });
  const group = { surface: "group" as const, threadId: "g", conversation: "Équipe", from: "Ana" };
  assert.equal(toasts([n(group)], p, at(10)).length, 0);
  assert.equal(toasts([n({ ...group, mentioned: true })], p, at(10)).length, 1);
  assert.equal(toasts([n({ ...group, followed: true })], p, at(10)).length, 0);
  assert.equal(toasts([n({})], p, at(10)).length, 1);
});

test("« mentions seulement » ignore même les messages privés", () => {
  const p = prefs({ scope: "mentions" });
  assert.equal(toasts([n({})], p, at(10)).length, 0);
  assert.equal(toasts([n({ mentioned: true })], p, at(10)).length, 1);
});

test("heures calmes, y compris à cheval sur minuit", () => {
  const p = prefs({ quiet: { on: true, from: "19:00", to: "08:00" } });
  assert.ok(inQuietHours(p, at(22)) && inQuietHours(p, at(7, 59)));
  assert.ok(!inQuietHours(p, at(8)) && !inQuietHours(p, at(18, 59)));
  assert.equal(toasts([n({})], p, at(23)).length, 0);
  const day = prefs({ quiet: { on: true, from: "12:00", to: "14:00" } });
  assert.ok(inQuietHours(day, at(13)) && !inQuietHours(day, at(14)));
});

test("plusieurs messages d'une conversation : une seule notification avec le dernier", () => {
  const out = toasts([n({ text: "un" }), n({ text: "deux" }), n({ text: "trois" })], DEFAULT_PREFS, at(10));
  assert.deepEqual(out, [{ title: "Lucas Bernard", body: "3 nouveaux messages · trois" }]);
});

test("plus de trois conversations : un résumé", () => {
  const many = ["a", "b", "c", "d"].map((id) => n({ threadId: id, conversation: id.toUpperCase(), from: id }));
  const [only, ...rest] = toasts(many, DEFAULT_PREFS, at(10));
  assert.equal(rest.length, 0);
  assert.equal(only.title, "4 nouveaux messages");
});

test("présentation en cours : le texte est masqué", () => {
  assert.deepEqual(toasts([n({})], DEFAULT_PREFS, at(10), true), [{ title: "Lucas Bernard", body: "Nouveau message" }]);
  assert.deepEqual(toasts([n({}), n({})], DEFAULT_PREFS, at(10), true), [{ title: "Lucas Bernard", body: "2 nouveaux messages" }]);
});

test("comptes-rendus automatiques : heures calmes, regroupement et titres masqués en présentation", () => {
  const one = { id: "a", title: "Compte-rendu publié", body: "« Point hebdo » : pull request brouillon sur acme/interop, à relire." };
  const noon = new Date(2026, 10, 26, 12, 0);
  assert.deepEqual(reportToasts([one], DEFAULT_PREFS, noon), [{ title: one.title, body: one.body }]);
  assert.equal(reportToasts([one], DEFAULT_PREFS, noon, true)[0].body.includes("Point hebdo"), false);
  const quiet = prefs({ scope: "mentions", quiet: { on: true, from: "19:00", to: "08:00" } });
  assert.deepEqual(reportToasts([one], quiet, new Date(2026, 10, 26, 22, 0)), []);
  // La portée des messages (mentions seulement) ne coupe pas les comptes-rendus.
  assert.equal(reportToasts([one], quiet, noon).length, 1);
  const three = reportToasts([one, { ...one, id: "b" }, { ...one, id: "c" }], DEFAULT_PREFS, noon);
  assert.equal(three.length, 1);
  assert.match(three[0].title, /3 comptes-rendus/);
  assert.deepEqual(reportToasts([], DEFAULT_PREFS, noon), []);
});

test("reprise de l'ancien stockage local : seul ce qui avait été choisi part vers config.json", async () => {
  const { legacyNotifyPatch, prefsOfUi } = await import("../src/lib/notifyPrefs.ts");
  const storage = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null });
  // Rien d'enregistré : rien à reprendre, aucun défaut n'est envoyé.
  assert.equal(legacyNotifyPatch(storage({})), null);
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications": "off" })), { notifications: false });
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications": "on" })), { notifications: true });
  const prefs = JSON.stringify({ scope: "mentions", quiet: { on: true, from: "20:30", to: "07:15" } });
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications": "off", "trame.notifications.prefs": prefs })), {
    notifications: false, notifyScope: "mentions", notifyQuiet: true, notifyQuietFrom: "20:30", notifyQuietTo: "07:15",
  });
  // Sans l'interrupteur : la portée et les heures calmes seules, l'interrupteur n'est pas touché.
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications.prefs": JSON.stringify({ scope: "direct" }) })), { notifyScope: "direct" });
  // Valeurs que le moteur refuserait (heure vidée, portée inconnue) : laissées de côté, le reste part.
  const odd = JSON.stringify({ scope: "tout", quiet: { on: true, from: "", to: "8h" } });
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications.prefs": odd })), { notifyQuiet: true });
  // Illisible : plus rien à reprendre, mais la clé existe (elle sera retirée).
  assert.deepEqual(legacyNotifyPatch(storage({ "trame.notifications.prefs": "{" })), {});
  assert.deepEqual(
    prefsOfUi({ notifications: false, notifyScope: "mentions", notifySilent: true, notifyQuiet: true, notifyQuietFrom: "20:30", notifyQuietTo: "07:15" }),
    { scope: "mentions", silent: true, quiet: { on: true, from: "20:30", to: "07:15" } },
  );
});

test("le mode silencieux coupe les messages et comptes-rendus et laisse passer les appels", () => {
  const quiet = prefs({ quiet: { on: true, from: "19:00", to: "08:00" } });
  const silent = { ...quiet, silent: true };
  const report = { id: "a", title: "Compte-rendu publié", body: "Point hebdo" };
  assert.deepEqual(toasts([n({ mentioned: true })], silent, at(10)), []);
  assert.deepEqual(reportToasts([report], silent, at(10)), []);
  assert.equal(canNotifyCall(true, quiet, at(23)), false);
  assert.equal(canNotifyCall(true, silent, at(23)), true);
  assert.equal(canNotifyCall(false, silent, at(23)), false);
});
