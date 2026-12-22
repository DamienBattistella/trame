import { test } from "node:test";
import assert from "node:assert/strict";
import { askSection, onSectionRequest, type SectionRequest } from "../src/lib/sectionRequest.ts";

test("une demande faite avant l'ouverture de la section est faite à l'ouverture, une seule fois", () => {
  const seen: SectionRequest[] = [];
  askSection({ to: "inbox", do: "new" });
  askSection({ to: "inbox", do: "search", query: "OBX" });
  const close = onSectionRequest("inbox", (r) => seen.push(r));
  // La dernière demande l'emporte.
  assert.deepEqual(seen, [{ to: "inbox", do: "search", query: "OBX" }]);
  close();
  onSectionRequest("inbox", (r) => seen.push(r))();
  assert.equal(seen.length, 1);
});

test("section ouverte : la demande est faite tout de suite, sans toucher les autres sections", () => {
  const inbox: SectionRequest[] = [];
  const mail: SectionRequest[] = [];
  const closeInbox = onSectionRequest("inbox", (r) => inbox.push(r));
  const closeMail = onSectionRequest("mail", (r) => mail.push(r));
  askSection({ to: "mail", do: "search", query: "devis" });
  assert.deepEqual([inbox.length, mail.length], [0, 1]);
  closeInbox();
  closeMail();
});

test("une section remplacée ne retire pas celle qui a pris sa place (mode strict de React)", () => {
  const seen: string[] = [];
  const closeOld = onSectionRequest("inbox", () => seen.push("ancienne"));
  const closeNew = onSectionRequest("inbox", () => seen.push("nouvelle"));
  closeOld();
  askSection({ to: "inbox", do: "catchup" });
  closeNew();
  assert.deepEqual(seen, ["nouvelle"]);
});
