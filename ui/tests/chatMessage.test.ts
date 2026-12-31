// node --test tests/ : conversion d'un message du service de chat de Teams (teams-bridge.js,
// bloc chat-message) vers la forme de la lecture de la page, avec le même extracteur de texte
// (bloc message-parts). Messages construits sur le format réel de chatsvc (anonymisés).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../src-tauri/teams-bridge.js", import.meta.url), "utf8");
const between = (a: string, b: string) => bridge.slice(bridge.indexOf(a), bridge.indexOf(b));
const parts = between("// >>> message-parts", "// <<< message-parts");
const chat = between("// >>> chat-message", "// <<< chat-message");
const { messageParts, chatMessage } = new Function(`${parts}\n${chat}\nreturn { messageParts, chatMessage };`)();

const ME = "8:orgid:11111111-2222-3333-4444-555555555555";
const NOW = new Date(2026, 10, 27, 15, 0);
// L'analyseur HTML du pont lui-même (la page Teams refuse DOMParser : Trusted Types).
const convert = (raw: any) => chatMessage.convert(raw, ME, chatMessage.parseHtml, messageParts, NOW);
const at = (d: Date) => d.toISOString();

const base = {
  id: "1795777000001",
  messagetype: "RichText/Html",
  imdisplayname: "Ana Martin",
  originalarrivaltime: at(new Date(2026, 10, 27, 10, 54)),
  properties: {},
};

test("texte, lien et mention : même extraction que la lecture de la page", () => {
  const m = convert({
    ...base,
    content:
      '<p>Bonjour <span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="0">Damien</span>, voir ' +
      '<a href="https://jira.example.com/browse/H-1" title="https://jira.example.com/browse/H-1">H-1</a></p><p>Merci&nbsp;!</p>',
  });
  assert.equal(m.sender, "Ana Martin");
  assert.equal(m.id, "1795777000001");
  assert.match(m.text, /^Bonjour Damien, voir H-1\nMerci !$/);
  assert.deepEqual(m.links, [{ text: "H-1", url: "https://jira.example.com/browse/H-1" }]);
  assert.equal(m.at, "10:54");
});

test("heure affichée comme dans Teams : aujourd'hui, hier, date", () => {
  assert.equal(convert({ ...base, content: "x", originalarrivaltime: at(new Date(2026, 10, 26, 9, 5)) }).at, "Hier 09:05");
  // Cette semaine : le jour, comme Teams (« mardi 10:36 »).
  assert.equal(convert({ ...base, content: "x", originalarrivaltime: at(new Date(2026, 10, 24, 10, 36)) }).at, "mardi 10:36");
  assert.equal(convert({ ...base, content: "x", originalarrivaltime: at(new Date(2026, 10, 18, 16, 0)) }).at, "18/11 16:00");
  assert.equal(convert({ ...base, content: "x", originalarrivaltime: at(new Date(2025, 0, 3, 8, 0)) }).at, "03/01/2025 08:00");
});

test("images AMS repérées sans polluer le texte ; fichiers joints lus dans les propriétés", () => {
  const m = convert({
    ...base,
    content:
      '<p>Regarde</p><p><img src="https://eu-api.asm.skype.com/v1/objects/0-weu-d1-abc/views/imgo" ' +
      'itemtype="http://schema.skype.com/AMSImage" width="250" height="140" alt="image"></p>',
    properties: {
      files: JSON.stringify([{ fileName: "plan.pdf", objectUrl: "https://dedalus.sharepoint.com/sites/x/plan.pdf" }]),
    },
  });
  assert.equal(m.text, "Regarde");
  assert.deepEqual(m.images, ["https://eu-api.asm.skype.com/v1/objects/0-weu-d1-abc/views/imgo"]);
  assert.deepEqual(m.files, [{ name: "plan.pdf", url: "https://dedalus.sharepoint.com/sites/x/plan.pdf" }]);
});

test("GIF animé seul (Giphy) : une image, le message n'est plus vide", () => {
  const gif = "https://media3.giphy.com/media/v1.Y2lkPWV4YW1wbGU/abcDEF123/giphy.gif";
  const m = convert({
    ...base,
    content: `<p>&nbsp;</p>\n<img src="${gif}" width="140" height="250" alt="Hello GIF (image GIF)" style="height:auto">\n<p>&nbsp;</p>`,
    properties: { files: "[]", links: "[]", cards: "[]" },
  });
  assert.equal(m.text, "");
  assert.deepEqual(m.images, [gif]);
});

test("image d'un autre site dans le corps : ni AMS ni GIF de Teams, ignorée", () => {
  const m = convert({ ...base, content: '<p>vu</p><img src="https://tracker.example.com/pixel.gif">' });
  assert.deepEqual(m.images, []);
  // Un hôte qui imite Giphy n'est pas Giphy.
  assert.deepEqual(convert({ ...base, content: '<img src="https://giphy.com.example.net/x.gif">' }).images, []);
});

test("réactions : les MIENNES quelle que soit la clé, et le décompte de toutes", () => {
  const m = convert({
    ...base,
    content: "ok",
    properties: {
      emotions: JSON.stringify([
        { key: "like", users: [{ mri: ME, time: 1 }] },
        { key: "heart", users: [{ mri: "8:orgid:autre", time: 2 }] },
        { key: "angry", users: [{ mri: ME, time: 3 }] },
      ]),
    },
  });
  assert.deepEqual(m.reactions, ["like", "angry"]);
  assert.deepEqual(m.reactionCounts, [
    // who : les mri des autres, que la lecture du fil change en noms (jamais le mien).
    { key: "like", count: 1, mine: true, who: [] },
    { key: "heart", count: 1, mine: false, who: ["8:orgid:autre"] },
    { key: "angry", count: 1, mine: true, who: [] },
  ]);
});

test("message supprimé : le texte que Teams affiche, rien d'autre", () => {
  const m = convert({ ...base, content: "", properties: { deletetime: "1795777009999", files: '[{"fileName":"x.pdf"}]' } });
  assert.equal(m.text, "Ce message a été supprimé.");
  assert.deepEqual([m.files, m.images, m.links, m.reactions, m.reactionCounts], [[], [], [], [], []]);
});

test("aperçu de lien du service de chat → carte (titre + adresse)", () => {
  const m = convert({
    ...base,
    content: '<p><a href="https://github.com/o/r/pull/1">https://github.com/o/r/pull/1</a></p>',
    properties: { links: JSON.stringify([{ url: "https://github.com/o/r/pull/1", preview: { title: "Fix parser" } }]) },
  });
  assert.deepEqual(m.cards, [{ source: "github.com", title: "Fix parser", url: "https://github.com/o/r/pull/1", fields: [] }]);
});

test("événements du fil ignorés, messages écrits gardés", () => {
  assert.equal(chatMessage.isUser({ messagetype: "RichText/Html" }), true);
  assert.equal(chatMessage.isUser({ messagetype: "Text" }), true);
  assert.equal(chatMessage.isUser({ messagetype: "ThreadActivity/AddMember" }), false);
  assert.equal(chatMessage.isUser({ messagetype: "Event/Call" }), false);
  assert.equal(chatMessage.isUser({}), false);
});

test("analyseur HTML inerte : entités, balises mal fermées, commentaires, « < » isolé", () => {
  const root = chatMessage.parseHtml('<p>a &lt;b&gt; &#233;t&eacute; <b>gras<i>x</p><!-- c --><p>1 < 2</p>');
  const m = messageParts(root);
  // &eacute; n'est pas dans la petite table : laissé tel quel, jamais interprété.
  assert.equal(m.text, "a <b> ét&eacute; grasx\n1 < 2");
  // Aucun nœud réel : un simple arbre d'objets (rien n'est chargé ni exécuté).
  assert.equal(typeof root.getAttribute, "function");
  assert.equal(root.childNodes[0].tagName, "P");
});

test("citation (Répondre) : auteur, heure du message cité, extrait — comme la page", () => {
  const quoted = new Date(2026, 10, 5, 14, 2).getTime();
  const m = convert({
    ...base,
    content:
      `<blockquote itemscope="" itemtype="http://schema.skype.com/Reply" itemid="${quoted}">` +
      `<strong itemprop="mri" itemid="8:orgid:abc">Paul Durand</strong><span itemprop="time" itemid="${quoted}"></span>` +
      `<p itemprop="preview">Le point de jeudi</p></blockquote><p>D'accord pour moi</p>`,
  });
  // La citation sort du texte : rendue à part, comme dans Teams.
  assert.equal(m.text, "D'accord pour moi");
  assert.deepEqual(m.quote, { id: String(quoted), sender: "Paul Durand", at: "05/11/2026 14:02", text: "Le point de jeudi" });
  assert.equal(m.edited, false);
});

test("message transféré (bloc Forward) : auteur et heure d'origine à part, contenu gardé", () => {
  const sent = new Date(2026, 11, 2, 9, 10).getTime();
  const m = convert({
    ...base,
    content:
      `<blockquote itemscope="" itemtype="http://schema.skype.com/Forward" itemid="${sent}">` +
      `<strong itemprop="mri" itemid="8:orgid:abc">Arnaud Meriguet</strong><span itemprop="time" itemid="${sent}"></span>` +
      `<p>Hello!</p><p>A-t-on déjà des services extérieurs ?</p></blockquote>`,
  });
  assert.equal(m.text, "Hello!\nA-t-on déjà des services extérieurs ?");
  assert.deepEqual(m.forward, { sender: "Arnaud Meriguet", at: "02/12/2026 09:10" });
  assert.equal(m.quote, null);
});

test("message transféré (propriétés) : origine lue dans la propriété, contenu repris s'il manque", () => {
  const m = convert({
    ...base,
    content: "",
    properties: {
      forwardContext: JSON.stringify({
        originalMessageId: "1795700000000",
        originalConversationId: "19:abc@thread.v2",
        originalSentDateTime: new Date(2026, 11, 2, 9, 10).toISOString(),
        originalMessageSender: { user: { displayName: "Arnaud Meriguet" } },
        originalMessageContent: "<p>Hello!</p><p>Une question</p>",
      }),
    },
  });
  assert.deepEqual(m.forward, { sender: "Arnaud Meriguet", at: "02/12/2026 09:10", id: "1795700000000", thread: "19:abc@thread.v2" });
  assert.equal(m.text, "Hello!\nUne question");
  // Corps présent : il l'emporte ; l'origine vient quand même des propriétés.
  const n = convert({ ...base, content: "<p>FYI</p>", properties: { forwardContext: { senderDisplayName: "Ana", originalarrivaltime: 0 } } });
  assert.equal(n.text, "FYI");
  assert.equal(n.forward.sender, "Ana");
  // Message ordinaire ou supprimé : pas de transfert.
  assert.equal(convert({ ...base, content: "x" }).forward, null);
  assert.equal(convert({ ...base, content: "", properties: { deletetime: "1", forwardContext: "{}" } }).forward, null);
});

test("message transféré dans la page : en-tête « Auteur  02/12/2026 09:10 » retiré du texte", () => {
  const m = messageParts(
    chatMessage.parseHtml('<div data-tid="forwarded-message"><div>Arnaud Meriguet 02/12/2026 09:10</div><p>Hello!</p><p>Suite</p></div>'),
  );
  assert.deepEqual(m.forward, { sender: "Arnaud Meriguet", at: "02/12/2026 09:10" });
  assert.equal(m.text, "Hello!\nSuite");
});

test("message transféré, HTML réel de la page (forward-message-card) : en-tête et lien d'origine hors du texte", () => {
  // Relevé dans Teams (décembre 2026), classes retirées, noms et texte anonymisés.
  const html =
    '<div data-tid="chat-pane-message" id="message-body-1796219066613" role="group">' +
    '<button aria-label="Plus d’options de message" data-tid="message-actions-menu-hidden-button"></button>' +
    '<div dir="auto" id="content-1796219066613" data-message-content=""><div data-ask-copilot-content="">' +
    '<i tabindex="0" role="none" aria-hidden="true"></i>' +
    '<div role="group" data-tid="forward-message-card" aria-label="Référence de début, Hello!…, Ana Martin, 02/12/2026 09:10, référence de fin">' +
    '<div class="fui-Flex"><div class="fui-Flex"><svg aria-hidden="true"><path d="m15"></path></svg>' +
    '<span role="presentation" class="fui-Avatar"><img role="presentation" aria-hidden="true" src="https://teams.cloud.microsoft/api/mt/part/x/profilepicturev2/8:orgid:abc"></span>' +
    '<span dir="auto" data-testid="message-card-header-author-name">Ana Martin</span>' +
    '<a data-testid="atp-safelink" href="https://teams.cloud.microsoft/l/message/19:abc@unq.gbl.spaces/1796199059864?context=%7B%7D&amp;isForwardDeeplink=true" aria-label="Accéder au message d’origine">' +
    '<span dir="auto" data-testid="formatted-date-time">02/12/2026 09:10</span></a></div>' +
    '<div id="content-1796199059864"><p>Hello!</p><p>Des services extérieurs passent-ils par la passerelle ?</p><p>&nbsp;</p>' +
    '<p>Je cherche un exemple d\'échange de jetons.</p></div></div></div>' +
    '<i tabindex="0" role="none" aria-hidden="true"></i></div></div></div>';
  const m = messageParts(chatMessage.parseHtml(html));
  assert.deepEqual(m.forward, { sender: "Ana Martin", at: "02/12/2026 09:10", id: "1796199059864", thread: "19:abc@unq.gbl.spaces" });
  assert.equal(m.text, "Hello!\nDes services extérieurs passent-ils par la passerelle ?\nJe cherche un exemple d'échange de jetons.");
  assert.deepEqual(m.links, []);
  assert.equal(m.quote, null);
});

test("mentions : nom complet recollé quand Teams le découpe par mot", () => {
  const m = convert({
    ...base,
    content:
      '<p><span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="0">Alex</span>&nbsp;' +
      '<span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="1">Martin</span> et ' +
      '<span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="2">Lou</span>, vous validez ?</p>',
  });
  assert.equal(m.text, "Alex Martin et Lou, vous validez ?");
  assert.deepEqual(m.mentions, ["Alex Martin", "Lou"]);
  assert.equal(m.quote, null);
});

test("message modifié : repéré par edittime, jamais sur un message supprimé", () => {
  assert.equal(convert({ ...base, content: "v2", properties: { edittime: "1795777009999" } }).edited, true);
  assert.equal(convert({ ...base, content: "v1" }).edited, false);
  assert.equal(convert({ ...base, content: "", properties: { edittime: "1", deletetime: "2" } }).edited, false);
});

test("émoji de Teams (image typée Emoji ou <emoji>) : gardé dans le texte par son caractère", () => {
  const m = convert({
    ...base,
    content:
      '<p><span class="animated-emoticon-20-rotatinglight" title="Gyrophare" type="(rotatinglight)">' +
      '<img itemscope="" itemtype="http://schema.skype.com/Emoji" src="https://statics.teams.cdn.office.net/evergreen-assets/personal-expressions/v2/assets/emoticons/rotatinglight/default/20_f.png" title="Gyrophare" alt="🚨" style="width:20px;height:20px;"></span>' +
      ' <a href="https://www.githubstatus.com/">https://www.githubstatus.com/</a> <emoji id="smile" alt="😄" title="Sourire"></emoji></p>',
  });
  assert.equal(m.text, "🚨 https://www.githubstatus.com/ 😄");
  assert.deepEqual(m.images, []);
});
