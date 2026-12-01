// Outlook intégré : relevé en lecture seule des appels qu'Outlook web fait lui-même.
//
// Ce script est injecté dans la fenêtre Outlook web de Trame. Il ne fait AUCUN appel, ne lit
// AUCUN jeton, cookie ni valeur d'en-tête d'authentification, et AUCUN contenu (ni corps de
// requête, ni corps de réponse, ni paramètre de requête). Il garde seulement la STRUCTURE de ce
// qu'Outlook web appelle : méthode, hôte, chemin dont les segments opaques sont masqués, statut,
// type de réponse, NOMS des en-têtes d'authentification présents, et le nom de l'action OWA
// (`action=` ou `x-owa-actionname`, un nom comme « FindItem »). Le résumé part vers Trame toutes
// les 30 s, pour choisir les API de la voie B (voir docs/outlook-mails.md).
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
                : /^[A-Za-z0-9_%.=+-]{20,}$/.test(seg)
                  ? "{id}"
                  : seg,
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
          }
          if (init && init.headers) {
            for (const n of names(init.headers)) auth.add(n);
            action = action || actionOf(u, init.headers);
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
          if (meta && AUTH_NAME.test(n)) meta.auth.add(n.toLowerCase());
          if (meta && n.toLowerCase() === "x-owa-actionname" && ACTION.test(String(value || ""))) meta.action = String(value);
        } catch {}
        return oSet.apply(this, arguments);
      };
      XP.send = function () {
        try {
          const meta = this.__trameOwa;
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
  window.__trameOutlookProbe = async () => {
    if (probing || !OUTLOOK_PAGE.test(location.hostname)) return;
    probing = true;
    const results = [];
    for (const pr of PROBES) {
      let status = 0;
      try {
        // Même origine, session de la page ; la réponse n'est pas lue, seul son statut compte.
        const res = await fetch(location.origin + pr.path, {
          method: "GET",
          credentials: "include",
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        status = res.status || 0;
      } catch {
        status = 0;
      }
      results.push({ label: pr.label, status });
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
