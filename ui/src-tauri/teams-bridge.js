(() => {
  if (window.top !== window || window.__trame) return;
  if (!/(^|\.)teams\.(microsoft|cloud\.microsoft)\.com$|^teams\.cloud\.microsoft$/.test(location.hostname)) return;
  const reply = (payload) => window.__TAURI_INTERNALS__.invoke("teams_bridge_reply", { payload });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const label = (el) => (el?.getAttribute?.("aria-label") || el?.innerText || "").replace(/\s+/g, " ").trim();
  const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const rail = () => document.querySelector('[role="tree"]');
  const items = () => Array.from(rail()?.querySelectorAll('[role="treeitem"]') || []);
  const titleName = () => {
    const p = document.title.split("|").map((x) => x.trim());
    return p.length >= 3 ? p.slice(1, -1).join(" | ").replace(/\s*\((you|vous|moi)\)\s*$/i, "") : null;
  };
  const isOpen = (name) => norm(titleName()) === norm(name);
  const KIND = /^(chat|group chat|meeting chat|conversation de groupe|conversation de reunion|conversation|channel|canal)\s+/;
  const findItem = (name) => {
    const n = norm(name);
    const all = items();
    const exact = all.filter((el) => {
      // Teams web prefixes an unread conversation with "Non lu" / "Unread".
      const l = norm(label(el)).replace(KIND, "").replace(/^(non lus?|unread)\s+/, "");
      return l === n || l.startsWith(n + " ");
    });
    return exact.sort((a, b) => label(a).length - label(b).length)[0] || null;
  };
  const visible = (el) => Boolean(el && el.getClientRects().length);
  const editor = () => {
    const picks = [
      '[data-tid="ckeditor"][contenteditable="true"]',
      '[data-tid="ckeditor"] [contenteditable="true"]',
      '[data-tid="message-compose"] [contenteditable="true"]',
      '[role="main"] [role="textbox"][contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
    ];
    for (const sel of picks) {
      const el = Array.from(document.querySelectorAll(sel)).find(visible);
      if (el) return el;
    }
    return null;
  };
  const REACTIONS = /^\s*\d+\s+(réactions?|reactions?)\b.*$/gim;
  const sendButton = () =>
    document.querySelector('[data-tid="newMessageCommands-send"]') ||
    document.querySelector('button[aria-label^="Send"], button[aria-label^="Envoyer"]');
  // Wall-clock deadline: the window is hidden, so timers can be throttled to 1 s or
  // more and counting iterations would wait far longer than the engine does.
  const waitFor = async (check, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await sleep(150);
    }
    return check();
  };
  const flat = (s) => (s || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const clear = (box) => {
    box.focus();
    document.execCommand("selectAll", false);
    document.execCommand("delete", false);
  };
  const caretAtEnd = (box) => {
    box.focus();
    const range = document.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };
  // La fenêtre Teams de Trame est cachée : sans focus, execCommand n'insère souvent
  // rien. Le collage simulé puis l'événement beforeinput passent par l'éditeur de
  // Teams lui-même, sans focus.
  const insert = async (box, text) => {
    const ok = () => flat(box.innerText).includes(flat(text).slice(0, 20));
    const tries = [
      ["execCommand", () => document.execCommand("insertText", false, text)],
      [
        "paste",
        () => {
          const dt = new DataTransfer();
          dt.setData("text/plain", text);
          box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
        },
      ],
      [
        "beforeinput",
        () => {
          box.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }));
        },
      ],
    ];
    for (const [name, run] of tries) {
      caretAtEnd(box);
      try {
        run();
      } catch {
        continue;
      }
      if (await waitFor(ok, 600)) return name;
      if (box.innerText.trim()) clear(box);
    }
    return null;
  };
  const MSGS = '[data-tid="chat-pane-item"], [role="main"] [role="list"] > [role="listitem"]';
  const lastMessages = (n) => Array.from(document.querySelectorAll(MSGS)).slice(-n).map((el) => flat(el.innerText));
  let deadline = 0;
  const late = () => deadline && Date.now() > deadline;

  // --- Réactions : les pastilles sous un message (« 😮 5 »), et qui a réagi ---
  const PICTO = /\p{Extended_Pictographic}/u;
  const REACTION_WORD = /r[ée]actions?|r[ée]agi|reacted/i;
  const bodyOf = (el) => el.querySelector('[data-tid="chat-pane-message"]') || el.querySelector('[id^="content-"]');
  const isPill = (b) => {
    const tid = b.getAttribute("data-tid") || b.closest("[data-tid]")?.getAttribute("data-tid") || "";
    const aria = b.getAttribute("aria-label") || "";
    if (/add|ajouter|more|plus d/i.test(aria) && !/\d/.test(aria)) return false;
    return /\d/.test(aria + (b.innerText || "")) && (REACTION_WORD.test(aria) || /reaction/i.test(tid));
  };
  const pillsOf = (el) => {
    const body = bodyOf(el);
    const found = Array.from(el.querySelectorAll('button, [role="button"]')).filter(
      (b) => !(body && body.contains(b)) && isPill(b)
    );
    return found.filter((b) => !found.some((o) => o !== b && b.contains(o)));
  };
  const parsePill = (b) => {
    const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    const shown = flat(b.innerText);
    const count = parseInt((shown.match(/\d+/) || aria.match(/\d+/) || ["1"])[0], 10) || 1;
    const alt = Array.from(b.querySelectorAll("img[alt]")).map((i) => i.getAttribute("alt").trim()).find(Boolean) || "";
    const char = (s) => (s.match(/[\p{Extended_Pictographic}\p{Regional_Indicator}][\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]*/u) || [""])[0];
    // Pas de caractère : le nom que Teams donne (« Surprised », « J'adore »).
    const name = (alt || aria)
      .replace(REACTION_WORD, "")
      .replace(/\d+/g, "")
      .replace(/\b(personnes?|people|persons?|reaction|with|avec|par|by)\b/gi, "")
      .replace(/[.,:;()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { emoji: char(alt) || char(shown) || char(aria) || name.split(" ").slice(0, 3).join(" "), count };
  };
  const cleanName = (s) => {
    const t = flat(s).replace(/[.,]$/, "");
    const m = t.match(/^([A-ZÀ-Ý]{1,3})\s+(.+)$/);
    if (m) {
      const initials = m[2].split(/[\s-]+/).map((w) => w[0] || "").join("").toUpperCase();
      if (initials.startsWith(m[1])) return m[2];
    }
    return t;
  };
  const POPUP = '[role="tooltip"], [role="dialog"], [role="menu"], [role="listbox"], [data-tid*="reaction" i][data-tid*="list" i]';
  const fire = (el, types) => {
    for (const type of types) {
      const Ctor = type.startsWith("pointer") ? PointerEvent : type.startsWith("focus") ? FocusEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, { bubbles: !type.endsWith("enter") && !type.endsWith("leave"), cancelable: true, view: window }));
    }
  };
  // Qui a réagi : Teams ne l'affiche qu'au survol de la pastille. Survol simulé, au mieux.
  const peopleOf = async (pill) => {
    const before = new Set(document.querySelectorAll(POPUP));
    fire(pill, ["pointerover", "pointerenter", "mouseover", "mouseenter", "focusin"]);
    let names = [];
    await waitFor(() => {
      const pop = Array.from(document.querySelectorAll(POPUP)).filter((p) => !before.has(p) && visible(p)).pop();
      if (!pop) return false;
      const rows = Array.from(pop.querySelectorAll('[role="menuitem"], [role="listitem"], [role="option"], li'));
      names = rows.map((r) => cleanName(label(r))).filter((n) => n && !/^\d+$/.test(n));
      return names.length > 0;
    }, 1200);
    fire(pill, ["pointerout", "pointerleave", "mouseout", "mouseleave", "focusout"]);
    return [...new Set(names)];
  };

  const ops = {
    ping: () => ({ title: document.title, ready: Boolean(rail()) }),
    title: () => document.title,
    list: () =>
      items().map((el) => ({
        label: label(el),
        aria: el.getAttribute("aria-expanded") === "true" ? "expanded=true" : "",
        id: el.querySelector('[id*="19:"]')?.id || (el.id && el.id.includes("19:") ? el.id : ""),
      })),
    open: async ({ name }) => {
      if (isOpen(name)) return { ok: true, title: document.title };
      const item = findItem(name);
      if (!item) return { ok: false, title: document.title, error: `« ${name} » absente de la liste (${items().length} éléments)` };
      item.scrollIntoView({ block: "nearest" });
      // Un simple click() ne suffit pas toujours : Teams écoute parfois les événements
      // pointeur sur l'élément intérieur. On essaie l'un puis l'autre.
      const inner = item.querySelector('[role="button"], a[href], [tabindex="0"], [data-tid]') || item;
      const press = (el) => {
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
          const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
          el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, button: 0, isPrimary: true }));
        }
      };
      for (const act of [() => item.click(), () => press(inner), () => press(item)]) {
        act();
        if (await waitFor(() => isOpen(name), 1800)) return { ok: true, title: document.title };
      }
      return {
        ok: false,
        title: document.title,
        error: `clic sans effet sur « ${label(item).split(" ").slice(0, 4).join(" ")} », Teams affiche « ${titleName() || document.title} »`,
      };
    },
    read: async ({ last = 30, people = 0 }) => {
      const nodes = Array.from(
        document.querySelectorAll('[data-tid="chat-pane-item"], [role="main"] [role="list"] > [role="listitem"]')
      );
      let sender = "";
      const out = [];
      const hover = [];
      for (const el of nodes.slice(-last)) {
        const who = el.querySelector('[data-tid="message-author-name"]')?.innerText?.trim();
        if (who) sender = who;
        const body =
          el.querySelector('[data-tid="chat-pane-message"]')?.innerText ||
          el.querySelector('[id^="content-"]')?.innerText ||
          "";
        const time = el.querySelector("time");
        const text = body.replace(REACTIONS, "").replace(/\s+\n/g, "\n").trim();
        if (!text) continue;
        const reactions = pillsOf(el).map((pill) => {
          const r = { ...parsePill(pill), people: [] };
          hover.push([pill, r]);
          return r;
        });
        out.push({ sender, text, at: time?.innerText?.trim() || time?.getAttribute("datetime") || "", reactions });
      }
      // Les plus récentes d'abord, dans la limite demandée et du délai de la commande.
      const budget = Date.now() + 5000;
      for (const [pill, r] of (people > 0 ? hover.slice(-people) : []).reverse()) {
        if (Date.now() > budget || (deadline && Date.now() > deadline - 1500)) break;
        try {
          r.people = (await peopleOf(pill)).slice(0, 50);
        } catch {}
      }
      return out;
    },
    type: async ({ name, text, send }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      const box = editor();
      if (!box) return { ok: false, error: "zone de saisie introuvable" };
      if (box.innerText.trim()) return { ok: false, error: "zone de saisie non vide" };
      const fail = (error) => {
        clear(box);
        return { ok: false, error };
      };
      const how = await insert(box, text);
      if (!how) return fail(`texte non inséré (focus : ${document.hasFocus() ? "oui" : "non"})`);
      if (!send) return { ok: true };
      if (!isOpen(name)) return fail("conversation changée avant l'envoi");
      if (late()) return fail("délai dépassé avant l'envoi");
      const key = flat(text).slice(0, 40);
      const before = lastMessages(3).filter((t) => t.includes(key)).length;
      const btn = sendButton();
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") btn.click();
      else box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      // Envoyé seulement si le message apparaît dans la conversation : une zone de saisie
      // vidée ne prouve rien (page gelée, éditeur réinitialisé).
      const shown = await waitFor(() => lastMessages(3).filter((t) => t.includes(key)).length > before, 6000);
      if (shown) return { ok: true };
      if (box.innerText.trim()) return fail("envoi refusé par Teams (bouton Envoyer inactif ?)");
      return { ok: false, uncertain: true, error: "message non visible dans la conversation, vérifie dans Teams" };
    },
    diagnose: () => ({
      url: location.href,
      title: document.title,
      title_conversation: titleName(),
      rail: Boolean(rail()),
      items: items().length,
      sample: items().slice(0, 6).map((el) => label(el).split(/\s+/).slice(0, 3).join(" ")),
      editor: Boolean(editor()),
      editor_info: (() => {
        const e = editor();
        return e ? { tag: e.tagName, tid: e.getAttribute("data-tid") || "", role: e.getAttribute("role") || "", filled: Boolean(e.innerText.trim()) } : null;
      })(),
      textboxes: document.querySelectorAll('[contenteditable="true"]').length,
      has_focus: document.hasFocus(),
      visibility: document.visibilityState,
      send_button: Boolean(sendButton()),
      messages: document.querySelectorAll('[data-tid="chat-pane-item"], [role="main"] [role="list"] > [role="listitem"]').length,
      // Structure seulement : nombre de pastilles et leurs data-tid, sans noms ni texte.
      reactions: (() => {
        const pills = Array.from(document.querySelectorAll(MSGS)).flatMap(pillsOf);
        const tids = pills.map((p) => p.getAttribute("data-tid") || p.closest("[data-tid]")?.getAttribute("data-tid") || "?");
        return { pills: pills.length, with_emoji: pills.filter((p) => PICTO.test(parsePill(p).emoji)).length, tids: [...new Set(tids)].slice(0, 5) };
      })(),
    }),
  };

  const api = Object.freeze({
    run: async (cmd) => {
      try {
        const op = ops[cmd.op];
        if (!op) throw new Error(`opération inconnue : ${cmd.op}`);
        if (cmd.deadline_ms && Date.now() > cmd.deadline_ms) throw new Error("commande expirée");
        deadline = cmd.deadline_ms || 0;
        reply({ id: cmd.id, ok: true, result: await op(cmd.args || {}) });
      } catch (e) {
        reply({ id: cmd.id, ok: false, error: String((e && e.message) || e) });
      }
    },
  });
  Object.defineProperty(window, "__trame", { value: api, writable: false, configurable: false });
})();
