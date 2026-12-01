// Outlook intégré : relevé en lecture seule des appels qu'Outlook web fait lui-même.
//
// Ce script est injecté dans la fenêtre Outlook web de Trame. Le relevé qu'il renvoie ne contient
// AUCUN jeton, cookie ni valeur d'en-tête d'authentification, et AUCUN contenu (ni corps de
// requête, ni corps de réponse, ni paramètre de requête) : seulement la STRUCTURE de ce
// qu'Outlook web appelle (méthode, hôte, chemin masqué, statut, type, NOMS des en-têtes d'auth,
// nom de l'action OWA). Il part vers Trame toutes les 30 s (voir docs/outlook-mails.md).
//
// PRIVÉ À LA PAGE : pour sonder puis lire la boîte (voie B), le script retient en mémoire de la
// page le jeton (Authorization, X-AnchorMailbox) qu'Outlook pose LUI-MÊME sur ses propres appels,
// afin de resigner un appel vers CE MÊME hôte, exactement comme la page Teams le fait pour Graph.
// Ce jeton n'est JAMAIS renvoyé au moteur, jamais mis dans un relevé, jamais journalisé.
//
// Limite : seuls les appels du fil principal sont vus. Ceux d'un Worker ou du Service Worker
// n'apparaissent pas ; le relevé le dit (`workers`, `service_worker`) sans rien lire d'eux.
(() => {
  if (window.__trameOutlook) return;
  window.__trameOutlook = true;
  if (window.top !== window) return;

  const HOSTS =
    /(^|\.)(outlook\.office\.com|outlook\.office365\.com|outlook\.cloud\.microsoft|substrate\.office\.com|graph\.microsoft\.com|attachments\.office\.net|res\.cdn\.office\.net)$/i;
  const AUTH_NAME = /^(authorization|cookie|x-anchormailbox|x-owa-canary|.*token.*)$/i;
  // PRIVÉ À LA PAGE — jamais exposé. Le dernier jeton qu'Outlook a posé par hôte, pour resigner
  // nos propres lectures vers CE MÊME hôte. Interdiction d'ajouter `creds` à un objet renvoyé.
  const creds = new Map(); // hôte -> { authorization, anchor, canary, at }
  const headerValue = (headers, name) => {
    try {
      if (!headers) return "";
      const want = name.toLowerCase();
      if (typeof headers.get === "function") return headers.get(name) || headers.get(want) || "";
      if (Array.isArray(headers)) {
        const hit = headers.find(([k]) => String(k).toLowerCase() === want);
        return hit ? String(hit[1] || "") : "";
      }
      for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return String(headers[k] || "");
    } catch {}
    return "";
  };
  const rememberCreds = (rawUrl, headers) => {
    try {
      const u = new URL(String(rawUrl || ""), location.origin);
      if (!HOSTS.test(u.hostname) || !headers) return;
      const authorization = headerValue(headers, "authorization");
      const anchor = headerValue(headers, "x-anchormailbox");
      const canary = headerValue(headers, "x-owa-canary");
      if (!authorization && !anchor && !canary) return;
      const prev = creds.get(u.hostname) || {};
      creds.set(u.hostname, {
        authorization: authorization || prev.authorization || "",
        anchor: anchor || prev.anchor || "",
        canary: canary || prev.canary || "",
        at: Date.now(),
      });
    } catch {}
  };
  const credsFor = (rawUrl) => {
    try {
      return creds.get(new URL(String(rawUrl || ""), location.origin).hostname) || null;
    } catch {
      return null;
    }
  };
  // Une lecture signée avec le jeton d'Outlook (jamais rendu au moteur), même origine. Rend le
  // statut ; le corps n'est lu QUE si `readBody` est demandé (lecture des mails, pas la sonde).
  // Le NOM des champs (clé-ci) d'un objet, pour confirmer la forme de l'API SANS lire aucune
  // valeur. Filtré et borné ; sert à écrire la lecture des mails de la voie B contre le bon format.
  const KEYNAME = /^[A-Za-z@][A-Za-z0-9@._-]{0,40}$/;
  const keyNames = (o) => {
    if (!o || typeof o !== "object") return [];
    return Object.keys(o).filter((k) => KEYNAME.test(k)).slice(0, 60).sort();
  };
  const signedGet = async (path, { readBody = false, shape = false } = {}) => {
    const url = location.origin + path;
    const c = credsFor(url);
    const headers = { Accept: "application/json" };
    if (c && c.authorization) headers.Authorization = c.authorization;
    if (c && c.anchor) headers["X-AnchorMailbox"] = c.anchor;
    let res;
    try {
      res = await fetch(url, { method: "GET", credentials: "include", cache: "no-store", headers });
    } catch {
      return { status: 0, signed: Boolean(c && c.authorization) };
    }
    const out = { status: res.status || 0, signed: Boolean(c && c.authorization) };
    if ((readBody || shape) && res.ok) {
      let body = null;
      try {
        body = JSON.parse(await res.text());
      } catch {}
      if (readBody) out.json = body;
      if (shape && body && typeof body === "object") {
        // Les clés de l'enveloppe, et celles du premier élément d'une collection : des noms, pas des valeurs.
        out.keys = keyNames(body);
        const first = Array.isArray(body.value) ? body.value[0] : null;
        if (first) {
          out.item_keys = keyNames(first);
          const from = first.from || first.sender || null;
          if (from && typeof from === "object") out.from_keys = keyNames(from.emailAddress || from);
        }
        out.count = Array.isArray(body.value) ? body.value.length : undefined;
      }
    }
    return out;
  };
  const ACTION = /^[A-Za-z][A-Za-z0-9.]{0,59}$/;
  const MAX = 200;
  const seen = new Map();
  const sockets = new Map();
  let workers = 0;
  // Le relevé ne part que d'une page Outlook : sur la page de connexion Microsoft, la commande
  // n'est pas permise (capabilities/outlook-web.json) et il n'y a rien à relever.
  const OUTLOOK_PAGE = /^outlook\.(office\.com|office365\.com|cloud\.microsoft)$/i;

  const tmpl = (path) =>
    (path || "/")
      .split("/")
      .map((seg) =>
        !seg
          ? seg
          : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)
            ? "{guid}"
            : /@/.test(seg) || /%40/i.test(seg)
              ? "{address}"
              : /^\d{4,}$/.test(seg)
                ? "{n}"
                : seg.length >= 20
                  ? "{id}"
                  : /^[A-Za-z0-9_.-]+$/.test(seg)
                    ? seg
                    : "{x}",
      )
      .join("/");
  const names = (headers) => {
    const out = new Set();
    try {
      const push = (k) => AUTH_NAME.test(String(k)) && out.add(String(k).toLowerCase());
      if (!headers) return out;
      if (typeof headers.forEach === "function") headers.forEach((_v, k) => push(k));
      else if (Array.isArray(headers)) headers.forEach(([k]) => push(k));
      else Object.keys(headers).forEach(push);
    } catch {}
    return out;
  };
  // Le nom de l'action OWA (un verbe d'API, pas une donnée) ; rien d'autre n'est lu des en-têtes.
  const actionOf = (u, headers) => {
    let a = "";
    try {
      a = u.searchParams.get("action") || "";
      if (!a && headers) {
        if (typeof headers.get === "function") a = headers.get("x-owa-actionname") || "";
        else if (Array.isArray(headers)) a = (headers.find(([k]) => String(k).toLowerCase() === "x-owa-actionname") || [])[1] || "";
        else for (const k of Object.keys(headers)) if (k.toLowerCase() === "x-owa-actionname") a = headers[k];
      }
    } catch {}
    a = String(a || "");
    return ACTION.test(a) ? a : "";
  };
  const note = (method, rawUrl, status, auth, type, action) => {
    let u;
    try {
      u = new URL(String(rawUrl || ""), location.origin);
    } catch {
      return;
    }
    if (!HOSTS.test(u.hostname)) return;
    if (/\.(js|css|png|svg|woff2?|ico|json)$/i.test(u.pathname) && !/\/api\//.test(u.pathname)) return;
    const path = tmpl(u.pathname);
    const key = `${(method || "GET").toUpperCase()} ${u.hostname} ${path} ${action || ""}`;
    const now = Date.now();
    const prev = seen.get(key);
    if (prev) {
      prev.count++;
      prev.last = now;
      prev.status = status || prev.status;
      if (type) prev.type = type;
      for (const a of auth || []) if (!prev.auth.includes(a)) prev.auth.push(a);
      return;
    }
    if (seen.size >= MAX) {
      let oldestKey, oldest = Infinity;
      for (const [k, v] of seen) if (v.last < oldest) ((oldest = v.last), (oldestKey = k));
      if (oldestKey) seen.delete(oldestKey);
    }
    seen.set(key, {
      method: (method || "GET").toUpperCase(),
      host: u.hostname,
      path,
      action: action || "",
      status: status || 0,
      type: type || "",
      count: 1,
      auth: Array.from(auth || []).slice(0, 8),
      hasQuery: Boolean(u.search),
      last: now,
    });
  };

  try {
    const of = window.fetch;
    if (typeof of === "function" && !of.__trameOutlook) {
      const wrapped = function (input, init) {
        let url = "", method = "GET", auth = new Set(), action = "";
        try {
          const isReq = typeof Request !== "undefined" && input instanceof Request;
          url = isReq ? input.url : String(input);
          method = (init && init.method) || (isReq && input.method) || "GET";
          const u = new URL(url, location.origin);
          if (isReq) {
            auth = names(input.headers);
            action = actionOf(u, input.headers);
            rememberCreds(url, input.headers);
          }
          if (init && init.headers) {
            for (const n of names(init.headers)) auth.add(n);
            action = action || actionOf(u, init.headers);
            rememberCreds(url, init.headers);
          }
          action = action || actionOf(u, null);
        } catch {}
        const p = of.apply(this, arguments);
        try {
          p.then(
            (res) => {
              try {
                note(method, url, res.status, auth, (res.headers.get("content-type") || "").split(";")[0], action);
              } catch {}
            },
            () => {},
          );
        } catch {}
        return p;
      };
      wrapped.__trameOutlook = true;
      window.fetch = wrapped;
    }
    const XP = XMLHttpRequest && XMLHttpRequest.prototype;
    if (XP && !XP.open.__trameOutlook) {
      const oOpen = XP.open, oSend = XP.send, oSet = XP.setRequestHeader;
      const wOpen = function (method, url) {
        this.__trameOwa = { method: method || "GET", url: String(url || ""), auth: new Set(), action: "" };
        return oOpen.apply(this, arguments);
      };
      wOpen.__trameOutlook = true;
      XP.open = wOpen;
      XP.setRequestHeader = function (name, value) {
        try {
          const n = String(name);
          const meta = this.__trameOwa;
          if (meta && AUTH_NAME.test(n)) {
            meta.auth.add(n.toLowerCase());
            const low = n.toLowerCase();
            if (/^(authorization|x-anchormailbox|x-owa-canary)$/.test(low)) (meta.creds ||= {})[low] = String(value || "");
          }
          if (meta && n.toLowerCase() === "x-owa-actionname" && ACTION.test(String(value || ""))) meta.action = String(value);
        } catch {}
        return oSet.apply(this, arguments);
      };
      XP.send = function () {
        try {
          const meta = this.__trameOwa;
          if (meta && meta.creds) rememberCreds(meta.url, {
            authorization: meta.creds.authorization,
            "x-anchormailbox": meta.creds["x-anchormailbox"],
            "x-owa-canary": meta.creds["x-owa-canary"],
          });
          if (meta) {
            this.addEventListener("loadend", () => {
              try {
                let action = meta.action;
                if (!action) action = actionOf(new URL(meta.url, location.origin), null);
                const ct = ((this.getResponseHeader && this.getResponseHeader("content-type")) || "").split(";")[0];
                note(meta.method, meta.url, this.status, meta.auth, ct, action);
              } catch {}
            });
          }
        } catch {}
        return oSend.apply(this, arguments);
      };
    }
    const OWS = window.WebSocket;
    if (typeof OWS === "function" && !OWS.__trameOutlook) {
      const record = (url) => {
        const u = new URL(String(url), location.origin);
        const key = `${u.host}${tmpl(u.pathname)}`;
        const prev = sockets.get(key);
        if (prev) prev.count++;
        else if (sockets.size < 30) sockets.set(key, { host: u.hostname, path: tmpl(u.pathname), count: 1 });
      };
      // La marque est posée sur le constructeur natif et lue à travers le proxy.
      try {
        Object.defineProperty(OWS, "__trameOutlook", { value: true, enumerable: false, configurable: true });
      } catch {}
      // Proxy plutôt qu'une fonction : `class X extends WebSocket` garde son prototype (new.target),
      // et les arguments passent tels quels au constructeur natif.
      window.WebSocket = new Proxy(OWS, {
        construct(target, args, newTarget) {
          try {
            record(args[0]);
          } catch {}
          return Reflect.construct(target, args, newTarget);
        },
      });
    }
    // Workers : on compte les créations, sans lire l'URL du script ni rien de ce qu'ils appellent.
    for (const name of ["Worker", "SharedWorker"]) {
      try {
        const O = window[name];
        if (typeof O === "function" && !O.__trameOutlook) {
          try {
            Object.defineProperty(O, "__trameOutlook", { value: true, enumerable: false, configurable: true });
          } catch {}
          const P = new Proxy(O, {
            construct(target, args, newTarget) {
              workers++;
              return Reflect.construct(target, args, newTarget === P ? target : newTarget);
            },
          });
          window[name] = P;
        }
      } catch {}
    }
  } catch {}

  const summary = () => {
    const rows = Array.from(seen.values()).sort((a, b) => b.count - a.count);
    return {
      page: `${location.hostname}${tmpl(location.pathname).split("/").slice(0, 3).join("/")}`,
      signed_in: /^outlook\.(office|office365|cloud)\./i.test(location.hostname) && !/login|signin/i.test(location.pathname),
      count: rows.length,
      endpoints: rows.slice(0, 150).map(({ last, ...r }) => r),
      sockets: Array.from(sockets.values()),
      workers,
      service_worker: (() => {
        try {
          return Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
        } catch {
          return false;
        }
      })(),
    };
  };
  // --- Sonde de la voie B : Outlook web lit-il la boîte avec sa propre session ? --------------
  // Déclenchée par Trame (jamais toute seule). Pour chaque adresse d'une liste FIXE, en lecture
  // seule (GET, même origine, session de la page), on ne garde QUE le code de réponse HTTP : le
  // corps n'est jamais lu (pas de .text()/.json()), aucun en-tête, aucun jeton, aucun contenu.
  // Sert à savoir quelle API répond, pour écrire ensuite la lecture des mails de la voie B.
  const PROBES = [
    { label: "rest/inbox", path: "/api/beta/me/mailFolders/inbox?$select=id" },
    { label: "rest/messages", path: "/api/beta/me/mailFolders/inbox/messages?$top=1&$select=id" },
    { label: "rest/me", path: "/api/beta/me?$select=id" },
  ];
  let probing = false;
  // Lecture de la forme de l'API (noms de champs seulement, jamais de valeur), pour écrire la
  // lecture des mails de la voie B contre le bon format. Déclenchée par Trame.
  window.__trameOutlookShape = async () => {
    if (!OUTLOOK_PAGE.test(location.hostname)) return;
    const shapes = [];
    for (const pr of [
      { label: "inbox", path: "/api/beta/me/mailFolders/inbox?$select=id,displayName,unreadItemCount" },
      { label: "messages", path: "/api/beta/me/mailFolders/inbox/messages?$top=1&$select=id,conversationId,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,hasAttachments,importance,isDraft" },
      { label: "me", path: "/api/beta/me?$select=id,displayName,mail,userPrincipalName" },
    ]) {
      const r = await signedGet(pr.path, { shape: true });
      shapes.push({ label: pr.label, status: r.status, signed: r.signed, keys: r.keys || [], item_keys: r.item_keys || [], from_keys: r.from_keys || [], count: r.count });
    }
    try {
      const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
      if (inv) {
        const p = inv("outlook_bridge_reply", { payload: { kind: "shape", at: Date.now(), shapes } });
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch {}
    return shapes;
  };
  window.__trameOutlookProbe = async () => {
    if (probing || !OUTLOOK_PAGE.test(location.hostname)) return;
    probing = true;
    const results = [];
    for (const pr of PROBES) {
      // Signée avec le jeton qu'Outlook a posé (jamais rendu) ; le corps n'est pas lu, seul le
      // statut compte, et `signed` dit si un jeton était disponible.
      const r = await signedGet(pr.path);
      results.push({ label: pr.label, status: r.status, signed: r.signed });
    }
    probing = false;
    try {
      const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
      if (inv) {
        const p = inv("outlook_bridge_reply", { payload: { kind: "probe", at: Date.now(), results } });
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch {}
    return results;
  };
  const push = () => {
    try {
      if (!OUTLOOK_PAGE.test(location.hostname)) return;
      const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
      if (!inv) return;
      const p = inv("outlook_bridge_reply", { payload: { kind: "capture", at: Date.now(), summary: summary() } });
      // Un refus de la commande ne doit pas devenir un rejet non géré dans la page.
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {}
  };
  window.__trameOutlookSummary = summary;
  setTimeout(push, 5000);
  setInterval(push, 30000);
})();
