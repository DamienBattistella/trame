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
  // Outlook limite les lectures simultanées d'une boîte (429 au-delà de quelques-unes). Les
  // lectures de fond (`calm` : listes, compteurs, pièces jointes, photos, agenda) passent donc
  // trois à la fois et se taisent pendant la pause demandée (Retry-After, 2 min au plus). Les
  // lectures d'un geste (cible, preuve) ne passent jamais par cette file ni par cette pause.
  const CALM_MAX = 3;
  let calmBusy = 0;
  let calmUntil = 0;
  const calmQueue = [];
  const calmSlot = async () => {
    if (calmBusy < CALM_MAX) calmBusy++;
    else await new Promise((r) => calmQueue.push(r)); // la place est transmise, pas rendue
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      const next = calmQueue.shift();
      if (next) next();
      else calmBusy--;
    };
    // Une lecture restée sans réponse ne bloque pas les suivantes.
    setTimeout(release, 20_000);
    return release;
  };
  const retryAfterMs = (res) => {
    const raw = String((res.headers && res.headers.get && res.headers.get("retry-after")) || "").trim();
    const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : NaN;
    return Number.isFinite(ms) ? Math.max(0, Math.min(ms, 120_000)) : null;
  };
  // Une lecture refusée par un 429 bref est refaite une fois ; au-delà, la pause est notée.
  const readFetch = async (url, init) => {
    let res = await fetch(url, init);
    if (res.status !== 429) return res;
    let wait = retryAfterMs(res);
    if (wait === null || wait <= 3000) {
      await sleep(Math.max(1000, wait || 0));
      res = await fetch(url, init);
      if (res.status !== 429) return res;
      wait = retryAfterMs(res);
    }
    calmUntil = Math.max(calmUntil, Date.now() + (wait || 10_000));
    return res;
  };
  const calmly = async (read) => {
    const release = await calmSlot();
    try {
      return Date.now() < calmUntil ? { status: 429 } : await read();
    } finally {
      release();
    }
  };
  const calmGet = (path, options) => calmly(() => signedGet(path, options));
  const signedGet = async (path, { readBody = false, shape = false, headers: extra = null } = {}) => {
    const url = location.origin + path;
    const c = credsFor(url);
    const headers = { Accept: "application/json" };
    // En-têtes métier venant de l'op (jamais d'auth : la signature reste celle d'Outlook).
    if (extra && typeof extra === "object")
      for (const k in extra) if (!/^(authorization|x-anchormailbox|accept)$/i.test(k)) headers[k] = String(extra[k]);
    if (c && c.authorization) headers.Authorization = c.authorization;
    if (c && c.anchor) headers["X-AnchorMailbox"] = c.anchor;
    let res;
    try {
      res = await readFetch(url, { method: "GET", credentials: "include", cache: "no-store", headers });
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
          const from = first.From || first.from || first.Sender || first.sender || null;
          if (from && typeof from === "object") out.from_keys = keyNames(from.EmailAddress || from.emailAddress || from);
        }
        out.count = Array.isArray(body.value) ? body.value.length : undefined;
      }
    }
    return out;
  };
  // Une écriture signée avec le jeton d'Outlook (jamais rendu au moteur), même origine : seulement
  // pour les gestes que l'utilisateur demande (lu / non lu, archiver, brouillon, envoi). Corps
  // JSON (aucun corps quand `body` est null : /send), réponse lue.
  const signedWrite = async (path, method, body, etag = "") => {
    const url = location.origin + path;
    const c = credsFor(url);
    const headers = { Accept: "application/json", "Content-Type": "application/json" };
    if (c && c.authorization) headers.Authorization = c.authorization;
    if (c && c.anchor) headers["X-AnchorMailbox"] = c.anchor;
    if (etag) headers["If-Match"] = etag;
    let res;
    try {
      const init = { method, credentials: "include", cache: "no-store", headers };
      if (body === null) delete headers["Content-Type"];
      else init.body = JSON.stringify(body || {});
      res = await fetch(url, init);
    } catch {
      return { status: 0, signed: Boolean(c && c.authorization) };
    }
    const out = { status: res.status || 0, signed: Boolean(c && c.authorization) };
    try {
      const txt = await res.text();
      out.json = txt ? JSON.parse(txt) : null;
    } catch {}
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
  // --- Lecture des mails par l'API REST d'Outlook (voie B), signée avec le jeton d'Outlook ------
  // L'API REST d'Outlook (/api/beta/me) nomme ses champs en PascalCase (Id, ConversationId,
  // From{EmailAddress{Name,Address}}, Sensitivity, …). On la ramène au même format que la voie A
  // (noms en minuscules, from {name,address}) pour que le moteur traite les deux pareil.
  const OWA_REST = "/api/beta/me";
  const OWA_FIELDS =
    "Id,ConversationId,Subject,From,ToRecipients,CcRecipients,ReplyTo,ReceivedDateTime,IsRead,BodyPreview,HasAttachments,Importance,InferenceClassification,IsDraft,Flag,WebLink";
  // La sensibilité n'est pas un champ de cette API (elle refuse `Sensitivity` dans $select, 400) :
  // elle se lit dans la propriété étendue MAPI PidTagSensitivity (0x0036), par $expand, avec la
  // syntaxe d'Outlook web (`PropertyId eq 'Integer 0x36'`, celle qui répond 200 sur le poste).
  const OWA_SENS_PROP = "Integer 0x36";
  const OWA_EXPAND = `&$expand=${encodeURIComponent(`SingleValueExtendedProperties($filter=PropertyId eq '${OWA_SENS_PROP}')`)}`;
  const owaCut = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  const owaWho = (r) => {
    const a = (r && r.EmailAddress) || {};
    return { name: owaCut(a.Name, 120), address: owaCut(a.Address, 200) };
  };
  const owaPeople = (list) => (Array.isArray(list) ? list : []).slice(0, 30).map(owaWho);
  const owaAt = (v) => {
    const t = Date.parse(String(v || ""));
    return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 19)}Z` : "";
  };
  // PidTagSensitivity : 0 Normal, 1 Personnel, 2 Privé, 3 Confidentiel. Absente = Normal (défaut
  // MAPI). Valeur illisible = secret (« unknown »), jamais ouverte par défaut.
  const OWA_SENS = ["normal", "personal", "private", "confidential"];
  const owaSensitivity = (m) => {
    const props = m && Array.isArray(m.SingleValueExtendedProperties) ? m.SingleValueExtendedProperties : null;
    if (!props) return "normal";
    const hit = props.find((x) => x && /^integer\s+0x0*36$/i.test(String((x.PropertyId || x.Id) || "").trim()));
    if (!hit || hit.Value == null || hit.Value === "") return "normal";
    const raw = String(hit.Value).trim();
    return /^\d+$/.test(raw) && OWA_SENS[Number(raw)] ? OWA_SENS[Number(raw)] : "unknown";
  };
  const owaText = (v) =>
    String(v == null ? "" : v)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t ]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 20000);
  const owaItem = (m) => ({
    id: owaCut(m.Id, 400),
    conversation_id: owaCut(m.ConversationId, 400),
    subject: owaCut(m.Subject, 300),
    from: owaWho(m.From),
    to: owaPeople(m.ToRecipients),
    cc: owaPeople(m.CcRecipients),
    reply_to: owaPeople(m.ReplyTo),
    received: owaAt(m.ReceivedDateTime),
    read: m.IsRead === true,
    preview: owaCut(m.BodyPreview, 300),
    attachments: m.HasAttachments === true,
    importance: owaCut(m.Importance, 10).toLowerCase(),
    focused: String(m.InferenceClassification || "").toLowerCase() !== "other",
    sensitivity: owaSensitivity(m),
    draft: m.IsDraft === true,
    flagged: String((m.Flag && m.Flag.FlagStatus) || "").toLowerCase() === "flagged",
    web_link: OWA_WEB_LINK.test(String(m.WebLink || "")) ? String(m.WebLink).slice(0, 2000) : "",
    // Une invitation (ou son annulation, ou une réponse reçue) : son genre seulement ici ;
    // l'heure, le lieu et ma réponse viennent de l'événement lié (owaMeetingOf).
    ...(owaMeetingKind(m) ? { meeting: { kind: owaMeetingKind(m) } } : {}),
  });
  const owaConv = /^[A-Za-z0-9+/=_.-]{8,400}$/;
  const OWA_NO_TOKEN = {
    ok: false,
    reason: "no_graph_token",
    error: "Pas de jeton Outlook dans cette session : ouvre Outlook web dans Trame, puis réessaie.",
  };
  const owaDetail = (r) => {
    const e = r && r.json && r.json.error;
    const msg = e && typeof e === "object" ? owaCut(e.message || (e.code && String(e.code)), 200) : "";
    return msg ? ` (${msg})` : "";
  };
  const owaFailure = (r, what) => {
    const status = (r && r.status) || 0;
    if (status === 403) return { ok: false, reason: "forbidden", status, error: `${what} : Outlook refuse (403)${owaDetail(r)}` };
    if (status === 401) return { ok: false, reason: "expired", status, error: `${what} : le jeton d'Outlook a expiré${owaDetail(r)}` };
    if (status === 429) return { ok: false, reason: "throttled", status, error: `${what} : Outlook limite les lectures pour l'instant (429)` };
    return { ok: false, reason: "error", status, error: `${what} : ${owaDetail(r) || (status && `HTTP ${status}`) || "réponse illisible"}` };
  };
  // Mon adresse (celle de la boîte) : tirée de l'ancre que Teams/Outlook pose (« SMTP:moi@… »),
  // ou d'un appel /me quand il répond. C'est mon identité, pas un contenu.
  let owaMeCache = null; // { at, anchor, value }
  const owaMe = async ({ fresh = false } = {}) => {
    const c = credsFor(location.origin + OWA_REST);
    const anchor = String((c && c.anchor) || "").trim();
    if (!fresh && owaMeCache && owaMeCache.anchor === anchor && Date.now() - owaMeCache.at < 5 * 60_000) {
      return { ...owaMeCache.value };
    }
    let address = "", name = "";
    const m = /^smtp:([^@\s]+@[^@\s]+)$/i.exec(anchor);
    if (m) address = owaCut(m[1], 200);
    try {
      const r = await signedGet(`${OWA_REST}?$select=DisplayName,EmailAddress`, { readBody: true });
      if (r && r.json) {
        name = owaCut(r.json.DisplayName, 120);
        address = address || owaCut(r.json.EmailAddress, 200);
      }
    } catch {}
    const value = { name, address };
    if (address || name) owaMeCache = { at: Date.now(), anchor, value };
    return value;
  };
  // La boîte de réception (au plus 100), du plus récent au plus ancien, signée avec le jeton d'Outlook.
  // `folder` : un dossier bien connu (inbox, drafts, sentitems, junkemail, archive, deleteditems),
  // un identifiant de sous-dossier (`id:<Id>`), « starred » (indicateur posé, tous dossiers) ou « all » (toute la boîte).
  const OWA_FOLDERS = ["inbox", "drafts", "sentitems", "junkemail", "archive", "deleteditems"];
  const owaFolderId = (f) => {
    if (typeof f !== "string" || !f.startsWith("id:")) return "";
    const id = f.slice(3);
    return owaConv.test(id) ? id : "";
  };
  const owaList = async ({ top = 50, folder = "inbox" } = {}) => {
    const n = Math.max(1, Math.min(100, Math.floor(Number(top)) || 50));
    const f = String(folder || "inbox");
    const customId = owaFolderId(f);
    if (!OWA_FOLDERS.includes(f) && !customId && f !== "all" && f !== "starred") return { ok: false, reason: "error", error: "dossier de mails inconnu" };
    const order = `&$orderby=${encodeURIComponent("ReceivedDateTime desc")}`;
    // Un filtre combiné au tri est souvent refusé : « starred » est filtré seulement, trié ici.
    const folderSeg = customId ? `mailFolders/${encodeURIComponent(customId)}/` : `mailFolders/${f}/`;
    const pathFor = (fields) => f === "starred"
      ? `${OWA_REST}/messages?$filter=${encodeURIComponent("Flag/FlagStatus eq 'Flagged'")}&$select=${fields}${OWA_EXPAND}&$top=${n}`
      : `${OWA_REST}/${f === "all" ? "" : folderSeg}messages?$select=${fields}${OWA_EXPAND}${order}&$top=${n}`;
    if (!credsFor(location.origin + pathFor(OWA_FIELDS))) return OWA_NO_TOKEN;
    let r = await calmGet(pathFor(owaListFields()), { readBody: true });
    // Le champ propre aux invitations refusé (400) : relu sans lui, et plus jamais demandé.
    if (r && r.status === 400 && !owaNoDerived) {
      owaNoDerived = true;
      r = await calmGet(pathFor(OWA_FIELDS), { readBody: true });
    }
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return owaFailure(r, f === "inbox" ? "boîte de réception illisible" : "dossier de mails illisible");
    const messages = r.json.value.filter((m) => m && typeof m === "object").map(owaItem);
    if (f === "starred") messages.sort((a, b) => String(b.received || "").localeCompare(String(a.received || "")));
    const [, me] = await Promise.all([owaMeetings(messages, { agenda: false }), owaMe()]);
    return { ok: true, messages, me, can_send: owaCanSend() };
  };
  // Non lus et total de chaque dossier bien connu, plus les sous-dossiers de la boîte de réception.
  const owaFolders = async () => {
    if (!credsFor(location.origin + `${OWA_REST}/mailFolders/inbox?$select=UnreadItemCount,TotalItemCount`)) return OWA_NO_TOKEN;
    const folders = {};
    let children = [];
    let throttled = null;
    await Promise.all([
      ...OWA_FOLDERS.map(async (f) => {
        const r = await calmGet(`${OWA_REST}/mailFolders/${f}?$select=UnreadItemCount,TotalItemCount`, { readBody: true });
        if (r.status === 429) throttled = r;
        const j = r && r.status === 200 && r.json;
        if (j && Number.isInteger(j.UnreadItemCount) && Number.isInteger(j.TotalItemCount)) folders[f] = { unread: j.UnreadItemCount, total: j.TotalItemCount };
      }),
      (async () => {
        const r = await calmGet(`${OWA_REST}/mailFolders/inbox/childFolders?$select=Id,DisplayName,UnreadItemCount,TotalItemCount&$top=50`, { readBody: true });
        if (r.status === 429) throttled = r;
        const rows = r && r.status === 200 && r.json && Array.isArray(r.json.value) ? r.json.value : [];
        children = rows
          .filter((c) => c && typeof c === "object" && owaConv.test(String(c.Id || "")) && owaCut(c.DisplayName, 120))
          .map((c) => ({
            id: `id:${String(c.Id)}`,
            name: owaCut(c.DisplayName, 120),
            unread: Number.isInteger(c.UnreadItemCount) ? c.UnreadItemCount : 0,
            total: Number.isInteger(c.TotalItemCount) ? c.TotalItemCount : 0,
          }));
      })(),
    ]);
    // Des compteurs partiels effaceraient ceux déjà affichés : l'interface garde les anciens.
    if (throttled) return owaFailure(throttled, "compteurs des dossiers non lus");
    return { ok: true, folders, children };
  };
  // Décompte par date : seuls les identifiants de la boîte de réception sont lus.
  const owaMailCount = async ({ start = "", end = "" } = {}) => {
    const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
    if (!utc.test(start) || !utc.test(end) || start >= end)
      return { ok: false, reason: "error", error: "période illisible" };
    const inbox = `${OWA_REST}/mailFolders/inbox/messages`;
    const filter = encodeURIComponent(`ReceivedDateTime ge ${start} and ReceivedDateTime lt ${end}`);
    let path = `${inbox}?$filter=${filter}&$select=Id&$top=100`;
    if (!credsFor(location.origin + path)) return OWA_NO_TOKEN;
    const ids = new Set();
    for (let page = 0; page < 5; page++) {
      const r = await signedGet(path, { readBody: true });
      const rows = r?.json?.value;
      if (r?.status !== 200 || !Array.isArray(rows) || rows.some((m) => typeof m?.Id !== "string" || !m.Id))
        return owaFailure(r, "boîte de réception non comptée");
      for (const m of rows) ids.add(m.Id);
      const next = r.json["@odata.nextLink"] || r.json["odata.nextLink"];
      if (!next) return { ok: true, count: ids.size, complete: true };
      const url = URL.canParse(next, location.origin + path) && new URL(next, location.origin + path);
      if (!url || url.origin !== location.origin || url.pathname.toLowerCase() !== inbox.toLowerCase()) break;
      path = url.pathname + url.search;
    }
    return { ok: true, count: ids.size, complete: false };
  };
  // --- Réactions emoji sur les mails (voie B, API REST d'Outlook) -------------------------------
  // Les 6 réactions d'Outlook : like (👍), heart (❤️), celebrate (🎉), laugh (😆), surprised (😮), sad (😢).
  const OWA_REACTIONS = {
    like: { api: "Like", emoji: "👍" },
    heart: { api: "Heart", emoji: "❤️" },
    celebrate: { api: "Celebrate", emoji: "🎉" },
    laugh: { api: "Laugh", emoji: "😆" },
    surprised: { api: "Surprised", emoji: "😮" },
    sad: { api: "Sad", emoji: "😢" },
  };
  const OWA_REACTION_BY_API = {
    like: "like",
    thumbsup: "like",
    heart: "heart",
    celebrate: "celebrate",
    tada: "celebrate",
    laugh: "laugh",
    surprised: "surprised",
    sad: "sad",
  };
  const owaReactionKey = (raw) => OWA_REACTION_BY_API[String(raw || "").trim().toLowerCase()] || "";
  const owaNormalizeReactions = (raw, myAddress = "") => {
    const mineAddr = String(myAddress || "").trim().toLowerCase();
    const list = Array.isArray(raw) ? raw : [];
    const byKey = new Map();
    const ensure = (key) => {
      if (!byKey.has(key)) byKey.set(key, { key, emoji: OWA_REACTIONS[key].emoji, count: 0, mine: false, people: [] });
      return byKey.get(key);
    };
    for (const item of list.slice(0, 200)) {
      if (!item || typeof item !== "object") continue;
      const key = owaReactionKey(item.ReactionType ?? item.reactionType ?? item.Type ?? item.type ?? item.Key ?? item.key);
      if (!key) continue;
      const slot = ensure(key);
      // Format 1 : résumé agrégé (ReactionSummary / ReactionCounts) : { ReactionType, Count, IsCurrentUserReacted, Reactors }
      const rawCount = item.Count ?? item.count ?? item.TotalCount ?? item.totalCount;
      if (typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0) {
        slot.count = Math.max(slot.count, Math.min(999, Math.floor(rawCount)));
        if (item.IsCurrentUserReacted === true || item.isCurrentUserReacted === true || item.HasCurrentUserReacted === true || item.mine === true) {
          slot.mine = true;
        }
        const reactors = Array.isArray(item.Reactors || item.reactors || item.Users || item.users)
          ? (item.Reactors || item.reactors || item.Users || item.users)
          : [];
        for (const u of reactors.slice(0, 30)) {
          const who = u && typeof u === "object"
            ? owaWho(u.EmailAddress ? u : { EmailAddress: { Name: u.Name || u.DisplayName || u.name, Address: u.Address || u.Email || u.email || u.address } })
            : { name: owaCut(u, 120), address: "" };
          const label = who.name || who.address;
          if (mineAddr && who.address && who.address.toLowerCase() === mineAddr) slot.mine = true;
          if (label && slot.people.length < 30 && !slot.people.includes(label)) slot.people.push(label);
        }
        continue;
      }
      // Format 2 : liste d'événements individuels ({ ReactionType, Email / User / Reactor })
      const u = item.Reactor || item.User || item.EmailAddress || item.From || item;
      const name = owaCut(u.Name || u.DisplayName || u.name || item.Name || item.DisplayName, 120);
      const addr = owaCut(u.Address || u.Email || u.EmailAddress?.Address || u.email || u.address || item.Email, 200);
      slot.count = Math.min(999, slot.count + 1);
      if (item.IsCurrentUser === true || item.isCurrentUser === true || (mineAddr && addr && addr.toLowerCase() === mineAddr)) {
        slot.mine = true;
      }
      const label = name || addr;
      if (label && slot.people.length < 30 && !slot.people.includes(label)) slot.people.push(label);
    }
    return Array.from(byKey.values()).filter((r) => r.count > 0);
  };
  let owaNoReactionsRead = false;
  const owaReadReactions = async (mid, myAddress = "", get = signedGet) => {
    if (owaNoReactionsRead || !owaMid.test(String(mid || ""))) return null;
    const base = `${OWA_REST}/messages/${encodeURIComponent(mid)}`;
    const r = await get(`${base}/Reactions`, { readBody: true });
    if (r && r.status === 200 && r.json) {
      const rows = Array.isArray(r.json.value) ? r.json.value : Array.isArray(r.json.Reactions) ? r.json.Reactions : Array.isArray(r.json) ? r.json : [];
      return owaNormalizeReactions(rows, myAddress);
    }
    if (r && (r.status === 400 || r.status === 404 || r.status === 501)) {
      const fallback = await get(`${base}?$select=ReactionSummary,Reactions`, { readBody: true });
      if (fallback && fallback.status === 200 && fallback.json) {
        const rows = fallback.json.ReactionSummary || fallback.json.Reactions || [];
        return owaNormalizeReactions(rows, myAddress);
      }
      if (fallback && (fallback.status === 400 || fallback.status === 404 || fallback.status === 501)) {
        owaNoReactionsRead = true;
      }
    }
    return null;
  };
  // Le volet de lecture affiche le corps complet, citations comprises. Les autres
  // lecteurs du fil utilisent le texte propre à chaque mail. `calm` : fil lu d'avance, que
  // personne n'attend : toutes ses lectures passent par la file de fond.
  const owaThread = async ({ conversationId = "", rich = false, calm = false } = {}) => {
    const get = calm ? calmGet : signedGet;
    const id = String(conversationId || "");
    if (!owaConv.test(id)) return { ok: false, reason: "error", error: "conversation de mail illisible" };
    const filter = encodeURIComponent(`ConversationId eq '${id}'`);
    const bodyField = rich ? "Body" : "UniqueBody";
    let path = `${OWA_REST}/messages?$filter=${filter}&$select=${owaListFields()},${bodyField}${OWA_EXPAND}&$top=50`;
    if (!credsFor(location.origin + path)) return OWA_NO_TOKEN;
    const all = [];
    let truncated = false;
    let remainingHtml = 2_000_000;
    const readPage = (type) => get(path, { readBody: true, headers: { Prefer: `outlook.body-content-type="${type}"` } });
    for (let page = 0; page < 4; page++) {
      let r = await readPage(rich ? "html" : "text");
      if (page === 0 && r && r.status === 400 && !owaNoDerived) {
        owaNoDerived = true;
        path = path.replace(`,${OWA_DERIVED}`, "");
        r = await readPage(rich ? "html" : "text");
      }
      if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return owaFailure(r, "fil de mails illisible");
      const fallback = new Map();
      for (const m of r.json.value) {
        if (!m || typeof m !== "object" || String(m.ConversationId || "") !== id) continue;
        const content = m[bodyField]?.Content;
        const html = String(m[bodyField]?.ContentType || "").toLowerCase() === "html";
        const item = { ...owaItem(m), body: html ? "" : owaText(content) };
        if (rich && html && typeof content === "string" && content.length) {
          if (content.length <= Math.min(250_000, remainingHtml)) {
            item.body_html = content;
            remainingHtml -= content.length;
          } else {
            fallback.set(m.Id, item);
          }
        }
        all.push(item);
      }
      if (fallback.size) {
        const plain = await readPage("text");
        if (Array.isArray(plain?.json?.value)) for (const m of plain.json.value) {
          const item = fallback.get(m?.Id);
          if (item && String(m[bodyField]?.ContentType || "").toLowerCase() !== "html") item.body = owaText(m[bodyField]?.Content);
        }
      }
      const next = String(r.json["@odata.nextLink"] || "");
      if (!next) break; // fin du fil, rien de tronqué
      // Le lien suivant est absolu : on n'en garde que le chemin, même origine, même hôte autorisé.
      let rel = "";
      try {
        const u = new URL(next, location.origin);
        if (OUTLOOK_PAGE.test(u.hostname)) rel = u.pathname + u.search;
      } catch {}
      if (!rel) {
        truncated = true; // une page de plus existe, mais son lien n'est pas suivi
        break;
      }
      path = rel;
      if (page === 3) truncated = true;
    }
    all.sort((a, b) => (a.received < b.received ? -1 : a.received > b.received ? 1 : 0));
    // Les pièces jointes des 20 mails les plus récents qui en ont, quatre lectures à la fois. Une
    // liste qu'Outlook refuse laisse le mail sans `files` (l'interface renvoie alors à Outlook).
    // En lecture riche, les mails dont le corps affiche des images `cid:` sont lus aussi (Outlook
    // dit HasAttachments=false quand un mail n'a que des images insérées), puis ces images.
    const cidsOf = new Map();
    if (rich) for (const m of all) if (m.body_html) {
      const cids = owaCidsIn(m.body_html);
      if (cids.size) cidsOf.set(m, cids);
    }
    const withFiles = all.filter((m) => (m.attachments || cidsOf.has(m)) && owaMid.test(m.id)).slice(-20);
    const readFilesAndInline = async () => {
      const raws = new Map();
      for (let i = 0; i < withFiles.length; i += 6)
        await Promise.all(
          withFiles.slice(i, i + 6).map(async (m) => {
            const raw = await owaRawAttachments(m.id);
            if (!raw) return;
            raws.set(m, raw);
            if (m.attachments) m.files = owaFileList(raw, cidsOf.get(m));
          })
        );
      // Les images insérées, du mail le plus récent au plus ancien, tant que le budget du fil le permet.
      const budget = { left: OWA_INLINE_PER_THREAD };
      for (const m of withFiles.slice().reverse()) {
        const raw = raws.get(m);
        const cids = cidsOf.get(m);
        if (!raw || !cids || budget.left <= 0) continue;
        const images = await owaInlineImages(m.id, raw, cids, budget);
        if (Object.keys(images).length) m.images = images;
      }
    };
    const readReactions = async (meObj) => {
      const targets = all.filter((m) => !m.draft && owaMid.test(m.id)).slice(-20);
      const myAddr = (meObj && meObj.address) || "";
      for (let i = 0; i < targets.length; i += 6) {
        if (owaNoReactionsRead) break;
        await Promise.all(
          targets.slice(i, i + 6).map(async (m) => {
            const counts = await owaReadReactions(m.id, myAddr, get);
            if (counts && counts.length) m.reaction_counts = counts;
          })
        );
      }
    };
    // Pièces jointes/images, invitations/agenda et identité en parallèle, puis réactions.
    const [, , me] = await Promise.all([readFilesAndInline(), owaMeetings(all, { agenda: true }), owaMe()]);
    await readReactions(me);
    // Outlook a limité pendant la lecture : pièces jointes, images ou réactions peuvent manquer.
    if (calm && Date.now() < calmUntil) return owaFailure({ status: 429 }, "fil de mails illisible");
    return { ok: true, messages: all, me, truncated };
  };
  // --- Gestes sur un mail (voie B) --------------------------------------------------------------
  // Vérifier la cible (le mail existe, même conversation), agir une fois, puis prouver le
  // résultat en relisant. Jamais rejoué : en cas de doute, « uncertain ». Même contrat que la
  // voie A (teams-bridge.js, mailGesture), sur l'API REST d'Outlook (champs en PascalCase).
  //   read    : marquer lu (read=true) ou non lu ;
  //   archive : déplacer dans Archive ;
  //   delete  : déplacer dans Éléments supprimés (récupérable depuis Outlook, jamais effacé pour de bon) ;
  //   draft   : créer la réponse (ou « répondre à tous ») dans Brouillons, le texte en tête ;
  //   send    : la même, puis l'envoyer ; prouvé dans Éléments envoyés. `expect` : les adresses
  //             (en minuscules) confirmées à l'écran ; si le brouillon d'Outlook en vise d'autres
  //             (Reply-To, alias), rien ne part.
  //   files   : pour draft et send, les fichiers à joindre ({name, type, data en base64}), ajoutés
  //             au brouillon puis relus sur lui avant tout envoi.
  //   forward : pour draft et send, un transfert (createforward) au lieu d'une réponse, adressé aux
  //             seules adresses de `to` (relues sur le brouillon : un écart n'envoie rien) ;
  //   delete  : déplacer dans Éléments supprimés (récupérable, comme dans Outlook) ;
  //   flag    : poser (flagged=true) ou retirer l'indicateur de suivi, relu après.
  //   respond : répondre à une invitation (response = accept, tentative, decline ; sendResponse :
  //             prévenir l'organisateur s'il demande une réponse ; text : un mot facultatif), relu sur l'événement.
  const owaMid = /^[A-Za-z0-9+/=_-]{8,400}$/;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const owaOk = (r) => Boolean(r && r.status >= 200 && r.status < 300);
  // Le droit d'envoyer (Mail.Send) lu dans le jeton qu'Outlook a posé : seulement un booléen,
  // jamais le jeton ni ses autres champs. Un jeton illisible (opaque) vaut « non » : brouillon seul.
  const owaCanSend = () => {
    try {
      const c = credsFor(location.origin + OWA_REST);
      const raw = String((c && c.authorization) || "").replace(/^bearer\s+/i, "");
      const part = raw.split(".")[1];
      if (!part) return false;
      const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
      const claims = JSON.parse(atob(b64 + "===".slice((b64.length + 3) % 4)));
      return String((claims && claims.scp) || "").split(/\s+/).some((s) => /^mail\.send$/i.test(s));
    } catch {
      return false;
    }
  };
  const escapeHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // Le texte de la réponse en HTML (paragraphes, sauts de ligne), placé en tête du corps
  // qu'Outlook a préparé (signature et citation du mail d'origine gardées en dessous).
  const replyHtml = (text) =>
    String(text)
      .replace(/\r\n?/g, "\n")
      .trim()
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
      .join("");
  const withReply = (html, text, renderedHtml, signature) => {
    const reply = renderedHtml || `<div>${replyHtml(text)}</div>`;
    const ours = typeof signature === "string" && signature.trim()
      ? reply + `<div id="Signature">${replyHtml(signature)}</div>`
      : reply;
    const body = String(html || "");
    const m = /<body[^>]*>/i.exec(body);
    return m ? body.slice(0, m.index + m[0].length) + ours + body.slice(m.index + m[0].length) : ours + body;
  };
  const owaFlat = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const OWA_WEB_LINK = /^https:\/\/outlook\.(office365\.com|office\.com|cloud\.microsoft)\//;
  // Pièces jointes : l'API REST d'Outlook prend un fichier en un seul POST (base64 dans le JSON).
  // Au-delà de 3 Mo la requête dépasse ce qu'elle accepte : refusé AVANT de créer le brouillon.
  const OWA_FILES_MAX = 3;
  const OWA_FILE_MAX = 3 * 1024 * 1024;
  const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
  const b64Size = (b64) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  // Les fichiers à joindre, tels que le moteur les a validés ; null si illisibles, "big" si trop lourds.
  const owaFilesIn = (files) => {
    if (files == null) return [];
    if (!Array.isArray(files) || files.length > OWA_FILES_MAX) return null;
    const out = [];
    for (const f of files) {
      const name = owaCut(f && f.name, 255);
      const data = String((f && f.data) || "");
      if (!name || !data || !B64.test(data) || data.length % 4 !== 0) return null;
      if (b64Size(data) > OWA_FILE_MAX) return { big: name };
      out.push({ name, type: owaCut(f.type, 200) || "application/octet-stream", data });
    }
    return out;
  };
  // Les fichiers voulus sont-ils tous sur le brouillon ? Comparés par nom (casse ignorée), un par un.
  const owaFilesOn = async (draft, files) => {
    const r = await signedGet(`${draft}/attachments?$select=Name,Size,IsInline&$top=50`, { readBody: true });
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return false;
    const names = r.json.value.map((a) => String((a && a.Name) || "").trim().toLowerCase());
    return files.every((f) => {
      const i = names.indexOf(f.name.trim().toLowerCase());
      if (i < 0) return false;
      names.splice(i, 1);
      return true;
    });
  };
  const OWA_ADDRESS = /^[^@\s<>"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;
  const owaDestFolders = new Map();
  const owaWellKnownFolder = async (name) => {
    const path = `${OWA_REST}/mailFolders/${name}?$select=Id`;
    const anchor = credsFor(location.origin + path)?.anchor || "";
    const cached = owaDestFolders.get(name);
    if (cached?.anchor === anchor && Date.now() - cached.at < 10 * 60_000) return cached;
    const response = await signedGet(path, { readBody: true });
    const id = String((response?.status === 200 && response.json?.Id) || "");
    const folder = { id, response, at: Date.now(), anchor };
    if (id) owaDestFolders.set(name, { id, at: folder.at, anchor });
    return folder;
  };
  const owaSendPreviews = new Map();
  const owaGesture = async ({ action = "", id = "", conversationId = "", text = "", all = false, read = true, expect = null, files = null, forward = false, to = null, flagged = true, response = "", sendResponse = true, renderedHtml = "", previewId = "", signature = "", reaction = "", remove = false, folder: backTo = "" } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    if (!owaMid.test(mid) || !owaConv.test(conv)) return { ok: false, reason: "error", error: "mail illisible" };
    if (action === "restore" && !owaConv.test(String(backTo || ""))) return { ok: false, reason: "error", error: "dossier d'origine illisible" };
    if (!["read", "archive", "delete", "restore", "flag", "draft", "preview", "cancel_preview", "send", "respond", "react"].includes(action)) return { ok: false, reason: "error", error: "geste inconnu" };
    const reply = action === "draft" || action === "preview" || (action === "send" && !previewId);
    if (reply && !String(text || "").trim()) return { ok: false, reason: "error", error: forward ? "message de transfert vide" : "réponse vide" };
    // Un transfert vise les adresses saisies, et seulement elles : illisibles, rien n'est fait.
    const forwardTo = forward ? (Array.isArray(to) ? [...new Set(to.map((a) => String(a || "").trim().toLowerCase()))] : []) : [];
    if (forward && (!reply || !forwardTo.length || forwardTo.length > 30 || forwardTo.some((a) => !OWA_ADDRESS.test(a))))
      return { ok: false, reason: "error", error: "destinataires du transfert absents ou illisibles : rien n'a été fait" };
    const attach = reply ? owaFilesIn(files) : [];
    if (!attach) return { ok: false, reason: "error", error: "pièces jointes illisibles : rien n'a été fait" };
    if (attach.big)
      return { ok: false, reason: "error", error: `« ${attach.big} » dépasse 3 Mo, la limite d'Outlook web pour Trame : rien n'a été fait, joins-le depuis Outlook` };
    const confirmed = Array.isArray(expect) ? expect.map((a) => String(a || "").trim().toLowerCase()) : [];
    if ((action === "send" || action === "preview") && (!confirmed.length || confirmed.length > 60 || confirmed.some((a) => !a || a.length > 200)))
      return { ok: false, reason: "error", error: "destinataires confirmés absents ou illisibles : rien n'a été envoyé" };
    if ((action === "send" || action === "preview") && !owaCanSend())
      return { ok: false, reason: "forbidden", error: "Le jeton d'Outlook web n'a pas le droit d'envoyer un mail (Mail.Send) : dépose un brouillon et envoie-le depuis Outlook." };
    const prepared = previewId ? owaSendPreviews.get(previewId) : null;
    const changed = { ok: false, reason: "preview_changed", error: "Le brouillon a changé ou l’aperçu a expiré. Vérifie le brouillon dans Outlook." };
    if ((previewId || action === "cancel_preview") &&
        (!prepared || prepared.mid !== mid || prepared.conv !== conv || !["cancel_preview", "send"].includes(action))) return changed;
    const readPrepared = () => signedGet(`${OWA_REST}/messages/${encodeURIComponent(previewId)}?$select=Id,ConversationId,IsDraft,ChangeKey`, { readBody: true });
    const sameDraft = (r) => r?.status === 200 && r.json?.IsDraft === true && r.json.Id === previewId &&
      r.json.ConversationId === conv && (r.json["@odata.etag"] || r.json.ChangeKey) === prepared.version;
    if (action === "cancel_preview") {
      owaSendPreviews.delete(previewId);
      const current = await readPrepared();
      if (!sameDraft(current)) return changed;
      const removed = await signedWrite(`${OWA_REST}/messages/${encodeURIComponent(previewId)}`, "DELETE", null, current.json["@odata.etag"]);
      return owaOk(removed) ? { ok: true } : owaFailure(removed, "brouillon non supprimé");
    }
    const target = `${OWA_REST}/messages/${encodeURIComponent(mid)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const seen = await signedGet(`${target}?$select=Id,ConversationId,IsRead${action === "archive" || action === "delete" ? ",ParentFolderId" : ""}`, { readBody: true });
    if (!seen || seen.status !== 200 || !seen.json) return owaFailure(seen, "mail introuvable");
    if (String(seen.json.ConversationId || "") !== conv) return { ok: false, reason: "error", error: "ce mail n'est plus dans cette conversation" };
    if (action === "read") {
      const want = read !== false;
      const r = await signedWrite(target, "PATCH", { IsRead: want });
      if (!owaOk(r)) return owaFailure(r, want ? "mail non marqué lu" : "mail non marqué non lu");
      const back = await signedGet(`${target}?$select=IsRead`, { readBody: true });
      if (!back || back.status !== 200 || !back.json || back.json.IsRead !== want)
        return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore le changement" };
      return { ok: true, read: want };
    }
    if (action === "respond") return owaRespond(mid, { response: String(response || ""), send: sendResponse !== false, comment: text });
    if (action === "react") {
      const key = owaReactionKey(reaction);
      if (!key) return { ok: false, reason: "error", error: "réaction inconnue" };
      const removing = remove === true;
      const spec = OWA_REACTIONS[key];
      let r = await signedWrite(`${target}/SetReaction`, "POST", { ReactionType: spec.api, IsAdded: !removing });
      if (r && (r.status === 404 || r.status === 400 || r.status === 405)) {
        const alt = removing ? "RemoveReaction" : "AddReaction";
        r = await signedWrite(`${target}/${alt}`, "POST", { ReactionType: spec.api });
      }
      if (!owaOk(r)) return owaFailure(r, removing ? "réaction non retirée" : "réaction non posée");
      const me = await owaMe();
      owaNoReactionsRead = false;
      const counts = await owaReadReactions(mid, me?.address || "");
      if (counts !== null) {
        const hasMine = counts.some((c) => c.key === key && c.mine);
        if (hasMine === removing) {
          return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore la réaction" };
        }
        return { ok: true, reaction: key, removed: removing, reaction_counts: counts };
      }
      return { ok: true, reaction: key, removed: removing };
    }
    if (action === "flag") {
      const want = flagged !== false;
      const r = await signedWrite(target, "PATCH", { Flag: { FlagStatus: want ? "Flagged" : "NotFlagged" } });
      if (!owaOk(r)) return owaFailure(r, want ? "indicateur non posé" : "indicateur non retiré");
      const back = await signedGet(`${target}?$select=Flag`, { readBody: true });
      const now = String((back && back.json && back.json.Flag && back.json.Flag.FlagStatus) || "").toLowerCase() === "flagged";
      if (!back || back.status !== 200 || !back.json || now !== want) return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore le changement" };
      return { ok: true, flagged: want };
    }
    // Annuler un déplacement : le mail retourne dans le dossier d'où Trame l'a sorti.
    if (action === "restore") {
      const r = await signedWrite(`${target}/move`, "POST", { DestinationId: backTo });
      if (!owaOk(r) || !r.json || !r.json.Id) return owaFailure(r, "mail non remis à sa place");
      if (String(r.json.ParentFolderId || "") !== backTo) {
        const check = await signedGet(`${OWA_REST}/messages/${encodeURIComponent(r.json.Id)}?$select=ParentFolderId`, { readBody: true });
        if (String((check && check.json && check.json.ParentFolderId) || "") !== backTo)
          return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore le mail à sa place" };
      }
      return { ok: true, moved_to: owaCut(r.json.Id, 400) };
    }
    if (action === "archive" || action === "delete") {
      // L'identifiant du dossier (nom bien connu : Archive, Éléments supprimés), gardé en cache court, puis le déplacement.
      const wellKnown = action === "archive" ? "archive" : "deleteditems";
      const folder = await owaWellKnownFolder(wellKnown);
      if (!folder.id) return owaFailure(folder.response, action === "archive" ? "dossier Archive introuvable" : "dossier Éléments supprimés introuvable");
      const from = String(seen.json.ParentFolderId || "");
      // Un mail trouvé par la recherche peut déjà y être : rien à déplacer, rien à annuler.
      if (from && from === folder.id) return { ok: true, moved_to: mid };
      const r = await signedWrite(`${target}/move`, "POST", { DestinationId: folder.id });
      if (!owaOk(r) || !r.json || !r.json.Id) {
        owaDestFolders.delete(wellKnown);
        return owaFailure(r, action === "archive" ? "mail non archivé" : "mail non supprimé");
      }
      return { ok: true, moved_to: owaCut(r.json.Id, 400), ...(owaConv.test(from) ? { moved_from: from } : {}) };
    }
    let draftId = previewId;
    let draft = previewId ? `${OWA_REST}/messages/${encodeURIComponent(previewId)}` : "";
    let recipients, webLink, joined;
    if (prepared) {
      if (owaSendPreviews.get(previewId) !== prepared) return changed;
      const actual = new Set([...prepared.recipients.to, ...prepared.recipients.cc].map((p) => p.address.trim().toLowerCase()));
      if (actual.size !== new Set(confirmed).size || confirmed.some((address) => !actual.has(address))) return changed;
      owaSendPreviews.delete(previewId);
      ({ recipients, webLink, joined } = prepared);
    } else {
      // Réponse ou transfert : un brouillon d'abord (createreply / createreplyall / createforward), le texte en tête du corps.
      const created = await signedWrite(`${target}/${forward ? "createforward" : all ? "createreplyall" : "createreply"}`, "POST", {});
      if (!owaOk(created) || !created.json || !owaMid.test(String(created.json.Id || ""))) return owaFailure(created, "brouillon non créé");
      draftId = String(created.json.Id);
      draft = `${OWA_REST}/messages/${encodeURIComponent(draftId)}`;
      const bodyHtml = (created.json.Body && created.json.Body.Content) || "";
      const rich = renderedHtml;
      const patch = { Body: { ContentType: "HTML", Content: withReply(bodyHtml, text, rich, signature) } };
      if (forward) patch.ToRecipients = forwardTo.map((a) => ({ EmailAddress: { Address: a } }));
      const patched = await signedWrite(draft, "PATCH", patch);
      if (!owaOk(patched)) return { ...owaFailure(patched, "texte non posé dans le brouillon"), draft_left: true };
      // Les fichiers, un par un, puis relus sur le brouillon : un envoi ne part jamais sans eux.
      const nothingSent = (r) => (action === "send" ? { ...r, error: `${r.error} : rien n'a été envoyé` } : r);
      for (const f of attach) {
        const added = await owaAttach(draft, f);
        if (!owaOk(added)) return { ...nothingSent(owaFailure(added, `« ${f.name} » non joint`)), draft_left: true };
      }
      if (attach.length && !(await owaFilesOn(draft, attach))) {
        const lost = { ok: false, reason: action === "send" ? "error" : "uncertain", error: "les pièces jointes n'ont pas pu être relues sur le brouillon" };
        return { ...nothingSent(lost), draft_left: true };
      }
      joined = attach.map((f) => f.name);
      const extra = action === "preview" ? ",Body,ConversationId,ChangeKey,BccRecipients" : "";
      const check = await signedGet(`${draft}?$select=Id,IsDraft,BodyPreview,WebLink,ToRecipients,CcRecipients${extra}`, { readBody: true });
      const head = owaFlat(rich ? text.split("\n", 1)[0] : text).slice(0, 30);
      const preview = owaFlat(check?.json?.BodyPreview);
      // L'aperçu d'Outlook peut préfixer le premier élément d'une liste avec une puce ou un numéro.
      const matched = preview.startsWith(head) || (rich && preview.replace(/^(?:[•·*-]|\d+[.)])\s+/, "").startsWith(head));
      if (!check || check.status !== 200 || !check.json || check.json.IsDraft !== true || !matched) {
        // Avant l'envoi, rien n'est parti : jamais « uncertain », réservé à l'après-envoi.
        if (action === "send") {
          const base = check && check.status !== 200 ? owaFailure(check, "brouillon non relu") : { ok: false, reason: "error", error: "le brouillon n'a pas pu être relu" };
          return { ...base, error: `${base.error} : rien n'a été envoyé`, draft_left: true };
        }
        return { ok: false, reason: "uncertain", error: "le brouillon n'a pas pu être relu", draft_left: true };
      }
      recipients = { to: owaPeople(check.json.ToRecipients), cc: owaPeople(check.json.CcRecipients) };
      const link = String(check.json.WebLink || "");
      webLink = OWA_WEB_LINK.test(link) ? link.slice(0, 2000) : "";
      if (forward) {
        const on = [...recipients.to, ...recipients.cc].map((w) => w.address.trim().toLowerCase());
        if (on.length !== forwardTo.length || forwardTo.some((a) => !on.includes(a)))
          return { ok: false, reason: action === "send" ? "recipients_changed" : "uncertain",
            error: "Outlook n'a pas adressé le transfert aux destinataires saisis : relis le brouillon dans Outlook." + (action === "send" ? " Rien n'a été envoyé." : ""),
            draft_left: true, web_link: webLink, ...recipients };
      }
      if (action === "preview") {
        const item = check.json;
        const version = item["@odata.etag"] || item.ChangeKey;
        const html = item.Body?.Content;
        if (!version || item.ConversationId !== conv || typeof html !== "string" || !html || html.length > 250_000)
          return { ok: false, reason: "error", error: "Le corps complet du brouillon n’a pas pu être relu.", draft_left: true };
        if ([item.ToRecipients, item.CcRecipients].some((list) => !Array.isArray(list) || list.length > 30) ||
            !Array.isArray(item.BccRecipients) || item.BccRecipients.length)
          return { ok: false, reason: "recipients_changed", error: "Vérifie les destinataires du brouillon dans Outlook.", draft_left: true };
        const actual = new Set([...recipients.to, ...recipients.cc].map((p) => p.address.trim().toLowerCase()));
        if (!actual.size || actual.size !== new Set(confirmed).size || confirmed.some((address) => !actual.has(address)))
          return { ok: false, reason: "recipients_changed", error: "Outlook a préparé le brouillon pour d’autres destinataires.", draft_left: true };
        const cids = owaCidsIn(html);
        const raw = cids.size ? await owaRawAttachments(draftId) : null;
        const images = raw ? await owaInlineImages(draftId, raw, cids, { left: OWA_INLINE_PER_THREAD }) : {};
        owaSendPreviews.set(draftId, { mid, conv, version, recipients, joined, webLink });
        return { ok: true, draft_id: draftId, body_html: html, images, web_link: webLink, ...recipients };
      }
      if (action === "draft") return { ok: true, draft_id: draftId, web_link: webLink, files: joined, ...recipients };
      // Les destinataires qu'Outlook a mis sur le brouillon sont-ils ceux confirmés à l'écran ?
      const actual = new Set([...recipients.to, ...recipients.cc].map((w) => w.address.trim().toLowerCase()).filter(Boolean));
      const wanted = new Set(confirmed);
      // Une liste coupée (plus de 30 par champ) ne se compare pas : refus, comme un écart.
      const cut = [check.json.ToRecipients, check.json.CcRecipients].some((l) => Array.isArray(l) && l.length > 30);
      if (cut || !actual.size || actual.size !== wanted.size || [...actual].some((a) => !wanted.has(a)))
        return {
          ok: false,
          reason: "recipients_changed",
          error: `Outlook adresse ${forward ? "ce transfert" : "cette réponse"} à d'autres destinataires que ceux confirmés : relis le brouillon dans Outlook.`,
          draft_left: true,
          web_link: webLink,
          ...recipients,
        };
    }
    const left = { draft_left: true, web_link: webLink, ...recipients };
    // Repère de la preuve : les mails de cette conversation déjà dans Éléments envoyés, relevés
    // juste avant l'envoi (par id : pas d'horloge). Sans ce relevé complet, rien ne part.
    const sentBox = `${OWA_REST}/mailFolders/sentitems/messages?$filter=${encodeURIComponent(`ConversationId eq '${conv}'`)}&$select=Id&$top=100`;
    const snap = await signedGet(sentBox, { readBody: true });
    if (!snap || snap.status !== 200 || !snap.json || !Array.isArray(snap.json.value)) {
      const base = owaFailure(snap, "Éléments envoyés illisibles");
      return { ...base, error: `${base.error} : rien n'a été envoyé`, ...left };
    }
    if (snap.json["@odata.nextLink"] || snap.json.value.length >= 100)
      return { ok: false, reason: "error", error: "trop de réponses envoyées dans ce fil pour prouver l'envoi : rien n'a été envoyé, envoie le brouillon depuis Outlook", ...left };
    const before = new Set(snap.json.value.map((m) => String((m && m.Id) || "")));
    let etag;
    if (prepared) {
      const current = await readPrepared();
      if (!sameDraft(current)) return { ...changed, ...left };
      etag = current.json["@odata.etag"];
    }
    const sent = await signedWrite(`${draft}/send`, "POST", null, etag);
    // Un 4xx est un refus net : rien n'est parti, le brouillon reste.
    if (sent && sent.status >= 400 && sent.status < 500) return { ...owaFailure(sent, "mail non envoyé"), ...left };
    // Sans réponse (réseau coupé) ou sur un 5xx, le mail a pu partir quand même : la preuve tranche.
    const doubtful = !owaOk(sent);
    for (let i = 0; i < 4; i++) {
      await sleep(1500);
      const box = await signedGet(sentBox, { readBody: true });
      const hit = box && box.status === 200 && box.json && Array.isArray(box.json.value) ? box.json.value.find((m) => m && m.Id && !before.has(String(m.Id))) : null;
      if (hit) return { ok: true, sent: true, files: joined, ...recipients };
    }
    if (doubtful) {
      // Une seule relecture : encore un brouillon, il n'est pas parti ; sinon on ne sait pas.
      const still = await signedGet(`${draft}?$select=Id,IsDraft`, { readBody: true });
      if (still && still.status === 200 && still.json && still.json.IsDraft === true) return { ...owaFailure(sent, "mail non envoyé"), ...left };
      return { ok: false, reason: "uncertain", error: "pas de réponse nette d'Outlook et le brouillon n'en est plus un : vérifie Éléments envoyés avant de renvoyer", ...recipients };
    }
    return { ok: false, reason: "uncertain", error: "envoyé, mais pas encore vu dans Éléments envoyés : vérifie avant de renvoyer", ...recipients };
  };
  const owaDraftWrites = new Set();
  const owaDraftFields = "Id,ConversationId,ParentFolderId,IsDraft,ChangeKey,Subject,BodyPreview,WebLink,ToRecipients,CcRecipients,BccRecipients,HasAttachments,InternetMessageId";
  const owaRecipientFields = ["ToRecipients", "CcRecipients", "BccRecipients"];
  const owaAddress = (person) => String(person?.EmailAddress?.Address || "").trim();
  const owaDraftRecipients = (m) => ({
    to: owaPeople(m.ToRecipients), cc: owaPeople(m.CcRecipients), bcc: owaPeople(m.BccRecipients),
  });
  const owaDraftVersion = (m) => String(m["@odata.etag"] || m.ChangeKey || "");
  const owaDraftChanged = { ok: false, reason: "recipients_changed", error: "Le brouillon a changé. Relis-le dans Outlook avant de recommencer." };
  const owaDraftUncertain = (where) => ({ ok: false, reason: "uncertain", error: `Action non confirmée. Vérifie ${where} dans Outlook avant de recommencer.` });
  const owaDraftWriteError = (response, label, where) => {
    if (response?.status === 412) return owaDraftChanged;
    if (!response?.status || response.status === 408 || response.status >= 500) return owaDraftUncertain(where);
    return owaFailure(response, label);
  };
  const owaDraftEnvelope = (m) => JSON.stringify(owaRecipientFields.map((field) =>
    (Array.isArray(m[field]) ? m[field] : []).map((p) => owaAddress(p).toLowerCase()).sort()));
  const owaSendDraft = async (target, m, etag, read) => {
    const messageId = String(m.InternetMessageId || "");
    const filter = encodeURIComponent(`ConversationId eq '${m.ConversationId}'`);
    const fields = "Id,InternetMessageId,Subject,BodyPreview,ToRecipients,CcRecipients,BccRecipients";
    const sentFolder = `${OWA_REST}/mailFolders/sentitems/messages?$filter=${filter}&$select=${fields}&$top=100`;
    const proof = () => signedGet(sentFolder, { readBody: true });
    const prior = await proof();
    if (prior?.status !== 200 || !Array.isArray(prior.json?.value)) return owaFailure(prior, "Éléments envoyés illisibles");
    if (prior.json["@odata.nextLink"] || prior.json.value.length >= 100)
      return { ok: false, reason: "error", error: "Trop de messages dans Éléments envoyés pour vérifier cet envoi. Envoie-le depuis Outlook." };
    if (prior.json.value.some((item) => item?.Id === m.Id || (messageId && item?.InternetMessageId === messageId)))
      return { ok: false, reason: "uncertain", error: "Un message portant cet identifiant figure déjà dans Éléments envoyés. Vérifie Outlook avant de renvoyer." };
    const before = new Set(prior.json.value.map((item) => item?.Id));
    const last = await read();
    if (last?.status !== 200 || last.json?.IsDraft !== true || last.json.ParentFolderId !== m.ParentFolderId ||
        last.json.ConversationId !== m.ConversationId || owaDraftVersion(last.json) !== owaDraftVersion(m))
      return owaDraftChanged;
    const sent = await signedWrite(`${target}/send`, "POST", null, etag);
    const where = "Éléments envoyés et Brouillons";
    if (sent?.status >= 400 && sent.status < 500 && sent.status !== 408)
      return owaDraftWriteError(sent, "Brouillon non envoyé", where);
    for (let i = 0; i < 4; i++) {
      await sleep(1500);
      const box = await proof();
      if (box?.status !== 200 || !Array.isArray(box.json?.value)) continue;
      const candidates = box.json.value.filter((item) => item?.Id && !before.has(item.Id));
      if (candidates.some((item) => item.Id === m.Id || (messageId && item.InternetMessageId === messageId)))
        return { ok: true, draft_id: m.Id, sent: true };
      // Outlook peut attribuer de nouveaux identifiants à l'envoi. Dans ce cas, il faut
      // l'accusé de réception, un seul candidat correspondant et la disparition du brouillon.
      const matching = candidates.filter((item) => item.Subject === m.Subject && item.BodyPreview === m.BodyPreview &&
        owaDraftEnvelope(item) === owaDraftEnvelope(m));
      if (owaOk(sent) && matching.length === 1) {
        const after = await signedGet(`${target}?$select=Id,IsDraft`, { readBody: true });
        if (after?.status === 404 || (after?.status === 200 && after.json?.IsDraft === false))
          return { ok: true, draft_id: m.Id, sent: true };
      }
    }
    return owaDraftUncertain(where);
  };
  const OWA_DRAFT_BODY_MAX = 1_000_000;
  const owaDraftLink = (m) => (OWA_WEB_LINK.test(String(m.WebLink || "")) ? String(m.WebLink).slice(0, 2000) : "");
  // Les champs à écrire sur un brouillon (nouveau ou existant), ou une phrase qui dit ce qui est
  // illisible. Un champ absent n'est pas touché ; une liste vide retire tous les destinataires.
  const owaDraftPatch = ({ to = null, cc = null, bcc = null, subject = null, bodyHtml = null }, known = []) => {
    const patch = {};
    const names = new Map(known.map((p) => [owaAddress(p).toLowerCase(), p]));
    for (const [field, list] of [["ToRecipients", to], ["CcRecipients", cc], ["BccRecipients", bcc]]) {
      if (list == null) continue;
      if (!Array.isArray(list) || list.length > 30 || !list.every((a) => typeof a === "string" && a.length <= 200 && OWA_ADDRESS.test(a)))
        return "Destinataires illisibles : 30 adresses au plus par champ.";
      const unique = new Map(list.map((a) => [a.toLowerCase(), a]));
      patch[field] = [...unique].map(([key, address]) => names.get(key) || { EmailAddress: { Address: address } });
    }
    if (subject != null) {
      if (typeof subject !== "string" || subject.length > 255) return "Objet illisible.";
      patch.Subject = subject;
    }
    if (bodyHtml != null) {
      if (typeof bodyHtml !== "string" || bodyHtml.length > OWA_DRAFT_BODY_MAX) return "Corps du mail illisible ou trop long.";
      patch.Body = { ContentType: "HTML", Content: bodyHtml };
    }
    return patch;
  };
  // Ce qu'Outlook montre après l'écriture est-il ce qui a été demandé ? (Le corps, qu'Outlook
  // réécrit à sa façon, ne se compare pas.)
  const owaDraftHolds = (m, patch) =>
    owaRecipientFields.every((field) => {
      if (!patch[field]) return true;
      const keys = (list) => JSON.stringify((Array.isArray(list) ? list : []).map((p) => owaAddress(p).toLowerCase()).sort());
      return keys(m[field]) === keys(patch[field]);
    }) && (patch.Subject === undefined || owaCut(m.Subject, 300) === owaCut(patch.Subject, 300));
  const owaDraftState = (m) => ({
    draft_id: m.Id, conversation_id: String(m.ConversationId || ""), revision: owaDraftVersion(m), ...owaDraftRecipients(m),
    subject: owaCut(m.Subject, 300), web_link: owaDraftLink(m),
  });
  // `html` : les images que le corps affiche (logo de signature) ne sont pas des fichiers joints.
  const owaDraftFiles = async (id, html = "") => {
    const list = await owaRawAttachments(id);
    return Array.isArray(list) ? owaFileList(list, owaCidsIn(html)) : null;
  };
  // Un mail neuf, déposé dans Brouillons : jamais envoyé, jamais rejoué.
  const owaDraftCreate = async (args) => {
    const attach = owaFilesIn(args.files);
    if (!attach) return { ok: false, reason: "error", error: "Pièces jointes illisibles : rien n'a été fait." };
    if (attach.big) return { ok: false, reason: "error", error: `« ${attach.big} » dépasse 3 Mo, la limite d'Outlook web pour Trame : rien n'a été fait.` };
    const patch = owaDraftPatch(args);
    if (typeof patch === "string") return { ok: false, reason: "error", error: patch };
    if (!patch.Body) return { ok: false, reason: "error", error: "Corps du mail absent." };
    const target = `${OWA_REST}/messages`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const created = await signedWrite(target, "POST", patch);
    if (!owaOk(created)) return owaDraftWriteError(created, "Brouillon non créé", "Brouillons");
    const id = String(created.json?.Id || "");
    if (!owaMid.test(id)) return owaDraftUncertain("Brouillons");
    const draft = `${target}/${encodeURIComponent(id)}`;
    for (const f of attach) {
      const added = await owaAttach(draft, f);
      if (!owaOk(added)) return { ...owaFailure(added, `« ${f.name} » non joint`), draft_left: true };
    }
    const back = await signedGet(`${draft}?$select=${owaDraftFields}`, { readBody: true });
    if (back?.status !== 200 || back.json?.IsDraft !== true || !owaDraftHolds(back.json, patch) ||
        (attach.length && !(await owaFilesOn(draft, attach))))
      return { ...owaDraftUncertain("Brouillons"), draft_left: true };
    return { ok: true, ...owaDraftState(back.json), files: attach.length ? await owaDraftFiles(id) : [] };
  };
  const owaDraft = async ({ action = "", id = "", conversationId = "", cc = null, revision = "", ...fields } = {}) => {
    if (action === "create") return owaDraftCreate({ cc, ...fields });
    if (!owaMid.test(id) || !owaConv.test(conversationId) || !["read", "open", "add_cc", "update", "delete", "send"].includes(action))
      return { ok: false, reason: "error", error: "Brouillon ou action illisible." };
    if (action === "add_cc" && (!Array.isArray(cc) || !cc.length || cc.length > 30 ||
        !cc.every((a) => typeof a === "string" && a.length <= 200 && OWA_ADDRESS.test(a))))
      return { ok: false, reason: "error", error: "Adresses en copie absentes ou illisibles." };
    const target = `${OWA_REST}/messages/${encodeURIComponent(id)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    if (["read", "send"].includes(action) && !owaCanSend())
      return { ok: false, reason: "forbidden", error: "Outlook intégré n'a pas le droit Mail.Send. Envoie le brouillon depuis Outlook." };
    if (owaDraftWrites.has(id)) return { ok: false, reason: "error", error: "Une action est déjà en cours sur ce brouillon." };
    const writing = action !== "read" && action !== "open";
    if (writing) owaDraftWrites.add(id);
    const read = () => signedGet(`${target}?$select=${owaDraftFields}${action === "open" ? ",Body" : ""}${OWA_EXPAND}`, { readBody: true });
    try {
      const folder = await owaWellKnownFolder("drafts");
      if (!folder.id) return owaFailure(folder.response, "Dossier Brouillons introuvable");
      const seen = await read();
      const m = seen?.json;
      if (seen?.status !== 200 || !m) return owaFailure(seen, "Brouillon introuvable");
      const isTarget = (item) => item?.Id === id && item.ConversationId === conversationId &&
        item.IsDraft === true && item.ParentFolderId === folder.id;
      if (!isTarget(m)) return { ok: false, reason: "error", error: "Ce message n'est plus dans les Brouillons de ce fil." };
      if (!["normal", "personal"].includes(owaSensitivity(m)))
        return { ok: false, reason: "forbidden", error: "Brouillon confidentiel ou privé. Ouvre-le dans Outlook." };
      const etag = m["@odata.etag"] || "";
      if (action === "delete") {
        const trash = await owaWellKnownFolder("deleteditems");
        if (!trash.id) return owaFailure(trash.response, "Dossier Éléments supprimés introuvable");
        const moved = await signedWrite(`${target}/move`, "POST", { DestinationId: trash.id }, etag);
        if (!owaOk(moved)) return owaDraftWriteError(moved, "Brouillon non supprimé", "Brouillons et Éléments supprimés");
        if (!owaMid.test(String(moved.json?.Id || ""))) return owaDraftUncertain("Brouillons et Éléments supprimés");
        if (moved.json.ParentFolderId !== trash.id) {
          const check = await signedGet(`${OWA_REST}/messages/${encodeURIComponent(moved.json.Id)}?$select=ParentFolderId`, { readBody: true });
          if (check?.status !== 200 || check.json?.ParentFolderId !== trash.id)
            return owaDraftUncertain("Brouillons et Éléments supprimés");
        }
        return { ok: true, draft_id: id, deleted: true };
      }
      // Pour modifier : le corps entier, tel qu'Outlook le garde. Lecture seule, aucun droit d'envoi requis.
      if (action === "open") {
        const html = m.Body?.Content;
        const whole = owaRecipientFields.every((field) => (Array.isArray(m[field]) ? m[field] : []).length <= 30);
        if (!whole || !owaDraftVersion(m)) return { ok: false, reason: "error", error: "Ce brouillon a trop de destinataires pour Trame : modifie-le dans Outlook." };
        if (typeof html !== "string" || html.length > OWA_DRAFT_BODY_MAX)
          return { ok: false, reason: "error", error: "Le corps du brouillon n'a pas pu être lu en entier : modifie-le dans Outlook." };
        return { ok: true, ...owaDraftState(m), body_html: html, body_type: String(m.Body.ContentType || "").toLowerCase() === "text" ? "text" : "html",
          files: await owaDraftFiles(id, html) };
      }
      if (action === "update") {
        if (revision && revision !== owaDraftVersion(m)) return owaDraftChanged;
        const patch = owaDraftPatch({ cc, ...fields }, owaRecipientFields.flatMap((field) => (Array.isArray(m[field]) ? m[field] : [])));
        if (typeof patch === "string") return { ok: false, reason: "error", error: patch };
        if (!Object.keys(patch).length) return { ok: false, reason: "error", error: "Rien à modifier dans ce brouillon." };
        const patched = await signedWrite(target, "PATCH", patch, etag);
        if (!owaOk(patched)) return owaDraftWriteError(patched, "Brouillon non modifié", "Brouillons");
        const back = await read();
        // Un nouvel objet peut donner une autre conversation : le brouillon se reconnaît à son identifiant.
        const same = back?.status === 200 && back.json?.Id === id && back.json.IsDraft === true && back.json.ParentFolderId === folder.id;
        if (!same || !owaDraftHolds(back.json, patch)) return owaDraftUncertain("Brouillons");
        return { ok: true, ...owaDraftState(back.json) };
      }
      const readableRecipients = owaRecipientFields.every((field) => Array.isArray(m[field]) &&
        m[field].length <= 30 && m[field].every((person) => {
          const address = owaAddress(person);
          return address.length <= 200 && OWA_ADDRESS.test(address);
        }));
      if (!readableRecipients) return { ok: false, reason: "error", error: "La liste des destinataires doit être vérifiée dans Outlook." };
      const addresses = new Set(owaRecipientFields.flatMap((field) => m[field].map((p) => owaAddress(p).toLowerCase())));
      if (action === "add_cc") {
        const additions = [];
        for (const address of cc) {
          const key = address.toLowerCase();
          if (addresses.has(key)) continue;
          additions.push({ EmailAddress: { Address: address } });
          addresses.add(key);
        }
        if (!additions.length) return { ok: true, draft_id: id, added: 0, to: owaPeople(m.ToRecipients), cc: owaPeople(m.CcRecipients) };
        if (m.CcRecipients.length + additions.length > 30)
          return { ok: false, reason: "error", error: "La copie dépasserait 30 destinataires." };
        const merged = [...m.CcRecipients, ...additions];
        const patched = await signedWrite(target, "PATCH", { CcRecipients: merged }, etag);
        if (!owaOk(patched)) return owaDraftWriteError(patched, "Copie non modifiée", "Brouillons");
        const back = await read();
        const actual = new Set((Array.isArray(back?.json?.CcRecipients) ? back.json.CcRecipients : []).map((p) => owaAddress(p).toLowerCase()));
        if (back?.status !== 200 || !isTarget(back.json) || !merged.every((p) => actual.has(owaAddress(p).toLowerCase())))
          return owaDraftUncertain("Brouillons");
        return { ok: true, draft_id: id, added: additions.length, to: owaPeople(back.json.ToRecipients), cc: owaPeople(back.json.CcRecipients) };
      }
      const version = owaDraftVersion(m);
      if (!version || !addresses.size) return { ok: false, reason: "error", error: "Version du brouillon ou destinataires indisponibles. Vérifie le brouillon dans Outlook." };
      if (action === "send") {
        if (revision !== version) return owaDraftChanged;
        return await owaSendDraft(target, m, etag, read);
      }
      return { ok: true, revision: version, ...owaDraftRecipients(m), subject: owaCut(m.Subject, 300),
        preview: owaCut(m.BodyPreview, 300), attachments: m.HasAttachments === true };
    } finally {
      if (writing) owaDraftWrites.delete(id);
    }
  };
  const owaAttach = (draft, f) =>
    signedWrite(`${draft}/attachments`, "POST", {
      "@odata.type": "#Microsoft.OutlookServices.FileAttachment",
      Name: f.name,
      ContentType: f.type,
      ContentBytes: f.data,
    });
  const owaDraftAttachment = async ({ action = "", id = "", conversationId = "", files = null, attachmentId = "", name = "" } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    if (!owaMid.test(mid) || !owaConv.test(conv)) return { ok: false, reason: "error", error: "brouillon illisible" };
    if (!["add", "remove", "replace"].includes(action)) return { ok: false, reason: "error", error: "geste de pièce jointe inconnu" };
    // « replace » : un nouveau contenu (files), ou seulement un nouveau nom (name), le contenu gardé.
    const rename = action === "replace" && files == null;
    const newName = owaCut(name, 255);
    if (rename && !newName) return { ok: false, reason: "error", error: "nouveau nom absent : rien n'a été fait" };
    let attach = action === "remove" || rename ? [] : owaFilesIn(files);
    if (action !== "remove" && !rename) {
      if (!attach || !attach.length || (action === "replace" && attach.length !== 1)) return { ok: false, reason: "error", error: "pièces jointes absentes ou illisibles : rien n'a été fait" };
      if (attach.big) return { ok: false, reason: "error", error: `« ${attach.big} » dépasse 3 Mo, la limite d'Outlook web pour Trame : rien n'a été fait, joins-le depuis Outlook` };
    }
    const aid = String(attachmentId || "");
    if (action !== "add" && !OWA_ATTACHMENT_ID.test(aid)) return { ok: false, reason: "error", error: "pièce jointe illisible" };
    const target = `${OWA_REST}/messages/${encodeURIComponent(mid)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const seen = await signedGet(`${target}?$select=Id,ConversationId,IsDraft`, { readBody: true });
    if (!seen || seen.status !== 200 || !seen.json) return owaFailure(seen, "brouillon introuvable");
    if (String(seen.json.ConversationId || "") !== conv) return { ok: false, reason: "error", error: "ce brouillon n'est plus dans cette conversation" };
    if (seen.json.IsDraft !== true) return { ok: false, reason: "error", error: "ce message n'est pas un brouillon : rien n'a été modifié" };
    if (action === "replace") {
      const old = await signedGet(`${target}/attachments/${encodeURIComponent(aid)}${rename ? "" : "?$select=Id,Name"}`, { readBody: true });
      if (!old || old.status !== 200 || !old.json) return owaFailure(old, "pièce jointe introuvable");
      if (rename) {
        if (owaAttachmentKind(old.json) !== "file") return { ok: false, reason: "error", error: "seul un fichier joint se renomme : fais-le dans Outlook" };
        attach = owaFilesIn([{ name: newName, type: old.json.ContentType, data: old.json.ContentBytes }]);
        if (!attach) return { ok: false, reason: "error", error: "contenu de la pièce jointe illisible : rien n'a été fait" };
        if (attach.big) return { ok: false, reason: "error", error: `« ${attach.big} » dépasse 3 Mo : rien n'a été fait, renomme-le dans Outlook` };
      }
    }
    const addedIds = [];
    // La nouvelle version d'abord, l'ancienne retirée ensuite : un échec ne perd jamais le fichier.
    if (action !== "remove") {
      for (const f of attach) {
        const added = await owaAttach(target, f);
        if (!owaOk(added)) {
          const failed = owaFailure(added, `« ${f.name} » non joint`);
          return addedIds.length ? { ...failed, error: `${failed.error} ; les fichiers précédents sont joints` } : failed;
        }
        const newId = String((added.json && added.json.Id) || "");
        if (newId) addedIds.push(newId);
      }
      if (!(await owaFilesOn(target, attach)))
        return { ok: false, reason: "uncertain", error: "les pièces jointes n'ont pas pu être relues sur le brouillon" };
      if (action === "add") {
        const list = await owaRawAttachments(mid);
        return { ok: true, draft_id: mid, added: addedIds, files: Array.isArray(list) ? owaFileList(list) : attach.map((f) => ({ id: "", name: f.name, type: f.type, size: b64Size(f.data), kind: "file" })) };
      }
    }
    const del = await signedWrite(`${target}/attachments/${encodeURIComponent(aid)}`, "DELETE", null);
    if (!owaOk(del)) {
      const failed = owaFailure(del, "pièce jointe non retirée");
      return action === "replace" ? { ...failed, error: `${failed.error} ; la nouvelle version est jointe, l'ancienne est encore là` } : failed;
    }
    const list = await owaRawAttachments(mid);
    if (Array.isArray(list) && list.some((a) => String((a && a.Id) || "") === aid))
      return { ok: false, reason: "uncertain", error: "Outlook montre encore cette pièce jointe sur le brouillon" };
    return { ok: true, draft_id: mid, ...(addedIds.length ? { added: addedIds } : {}), removed: aid, files: Array.isArray(list) ? owaFileList(list) : [] };
  };
  const owaReady = () => ({ ok: true, ready: Boolean(credsFor(location.origin + OWA_REST)), can_send: owaCanSend() });

  // --- Invitations de réunion (voie B) ---------------------------------------------------------
  // Une invitation est un EventMessage : le mail porte son genre (MeetingMessageType), l'événement
  // lié (navigation Event) porte l'heure, le lieu, l'organisateur et MA réponse. Les heures sont
  // demandées en UTC (Prefer outlook.timezone) : rien n'est deviné d'un fuseau Windows.
  const OWA_DERIVED = "Microsoft.OutlookServices.EventMessage/MeetingMessageType";
  // Le champ propre aux invitations, demandé dans la liste : si Outlook le refuse (400), on s'en
  // passe (le type @odata.type et l'objet suffisent alors à reconnaître une invitation).
  let owaNoDerived = false;
  const owaListFields = () => (owaNoDerived ? OWA_FIELDS : `${OWA_FIELDS},${OWA_DERIVED}`);
  const OWA_EVENT_FIELDS = "Id,Start,End,IsAllDay,Location,Organizer,ResponseStatus,ResponseRequested,IsCancelled,ShowAs,Type,OnlineMeetingUrl,WebLink";
  const OWA_UTC = { Prefer: 'outlook.timezone="UTC"' };
  const OWA_KINDS = {
    meetingrequest: "request",
    meetingcancelled: "cancelled",
    meetingaccepted: "accepted",
    meetingtenativelyaccepted: "tentative", // sic : l'orthographe de l'API
    meetingtentativelyaccepted: "tentative",
    meetingdeclined: "declined",
  };
  // Les préfixes qu'Exchange met à l'objet des réponses et des annulations (fr, en).
  const OWA_SUBJECT_KINDS = [
    [/^(annul[ée]e?|canceled|cancelled)\s*:/i, "cancelled"],
    [/^(accept[ée]e?|accepted)\s*:/i, "accepted"],
    [/^(provisoire|tentative)\s*:/i, "tentative"],
    [/^(refus[ée]e?|declined)\s*:/i, "declined"],
  ];
  const owaMeetingKind = (m) => {
    const type = String((m && m["@odata.type"]) || "").toLowerCase();
    const raw = String((m && m.MeetingMessageType) || "").toLowerCase();
    if (raw === "none") return "";
    if (OWA_KINDS[raw]) return OWA_KINDS[raw];
    if (!/eventmessage/.test(type)) return "";
    const subject = String((m && m.Subject) || "").trim();
    for (const [re, kind] of OWA_SUBJECT_KINDS) if (re.test(subject)) return kind;
    return /response$/.test(type) ? "other" : "request";
  };
  // Une date de l'API ({DateTime, TimeZone}) : seulement si elle est en UTC, sinon vide.
  const owaUtc = (d) => {
    if (!d || typeof d !== "object") return "";
    if (!/^(utc|etc\/utc|etc\/gmt|coordinated universal time)$/i.test(String(d.TimeZone || "").trim())) return "";
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(String(d.DateTime || ""));
    return m ? `${m[1]}Z` : "";
  };
  const OWA_RESPONSES = { none: "none", notresponded: "none", organizer: "organizer", accepted: "accepted", tentativelyaccepted: "tentative", declined: "declined" };
  const OWA_SHOW_AS = ["free", "tentative", "busy", "oof", "workingelsewhere"];
  const owaShowAs = (v) => {
    const s = String(v || "").toLowerCase();
    return OWA_SHOW_AS.includes(s) ? s : "busy";
  };
  const OWA_JOIN = /^https:\/\/(teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)\//i;
  const owaEventInfo = (e) => ({
    start: owaUtc(e.Start),
    end: owaUtc(e.End),
    all_day: e.IsAllDay === true,
    location: owaCut(e.Location && e.Location.DisplayName, 200),
    organizer: owaWho(e.Organizer),
    response: OWA_RESPONSES[String((e.ResponseStatus && e.ResponseStatus.Response) || "").toLowerCase()] || "none",
    response_requested: e.ResponseRequested !== false,
    cancelled: e.IsCancelled === true,
    show_as: owaShowAs(e.ShowAs),
    recurring: /^(occurrence|exception|seriesmaster)$/i.test(String(e.Type || "")),
    join_url: OWA_JOIN.test(String(e.OnlineMeetingUrl || "")) ? String(e.OnlineMeetingUrl).slice(0, 2000) : "",
    event_web_link: OWA_WEB_LINK.test(String(e.WebLink || "")) ? String(e.WebLink).slice(0, 2000) : "",
  });
  // L'événement lié à une invitation, par trois chemins (le premier qui répond) : l'API d'Outlook
  // n'accepte pas partout la même syntaxe pour un champ d'un type dérivé. Gardé 10 min par mail.
  const owaEvents = new Map(); // id du mail -> { at, event }
  const owaEventOf = async (mid, fresh = false) => {
    const known = owaEvents.get(mid);
    if (!fresh && known && Date.now() - known.at < 600_000) return known.event;
    const enc = encodeURIComponent(mid);
    const cast = "Microsoft.OutlookServices.EventMessage";
    const tries = [
      [`${OWA_REST}/messages/${enc}?$select=Id&$expand=${encodeURIComponent(`${cast}/Event($select=${OWA_EVENT_FIELDS})`)}`, (j) => j && j.Event],
      [`${OWA_REST}/messages/${enc}?$expand=${encodeURIComponent(`${cast}/Event`)}`, (j) => j && j.Event],
      [`${OWA_REST}/messages/${enc}/${cast}/Event?$select=${OWA_EVENT_FIELDS}`, (j) => j],
    ];
    let event = null;
    for (const [path, pick] of tries) {
      const r = await (fresh ? signedGet : calmGet)(path, { readBody: true, headers: OWA_UTC });
      if (r && r.status === 429) return null; // pas une réponse : rien à retenir
      if (r && r.status === 200 && r.json) {
        const e = pick(r.json);
        if (e && typeof e === "object" && owaMid.test(String(e.Id || ""))) event = e;
        break; // une réponse nette (avec ou sans événement) : inutile d'essayer les autres
      }
      if (r && (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 0)) break;
    }
    owaEvents.set(mid, { at: Date.now(), event });
    return event;
  };
  // Mes événements entre deux instants (UTC), pour les conflits et l'agenda autour.
  const owaCalendar = async (from, to, metadata = false) => {
    const q = `startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}`;
    const fields = `Id,Subject,Start,End,ShowAs,IsCancelled,IsAllDay${metadata ? ",Sensitivity,Categories" : ""}`;
    const r = await calmGet(`${OWA_REST}/calendarview?${q}&$select=${fields}&$orderby=${encodeURIComponent("Start/DateTime")}&$top=50`,
      { readBody: true, headers: OWA_UTC });
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return null;
    return r.json.value.filter((e) => e && typeof e === "object");
  };
  // Complète les invitations d'une liste de mails (au plus 15, quatre à la fois) : l'événement
  // lié, le nombre de conflits et, pour le volet de lecture (agenda), les événements du jour
  // autour du créneau. Une lecture ratée laisse l'invitation avec son seul genre.
  const owaMeetings = async (messages, { agenda = false } = {}) => {
    const now = Date.now();
    const todo = messages.filter((m) => m.meeting && owaMid.test(m.id) && (m.meeting.kind === "request" || m.meeting.kind === "cancelled")).slice(0, 15);
    for (let i = 0; i < todo.length; i += 4)
      await Promise.all(
        todo.slice(i, i + 4).map(async (m) => {
          let event = null;
          try {
            event = await owaEventOf(m.id);
          } catch {}
          if (!event) return;
          const info = owaEventInfo(event);
          m.meeting = { kind: m.meeting.kind, ...info, conflicts: null };
          const start = Date.parse(info.start);
          const end = Date.parse(info.end);
          // Les conflits n'ont de sens que pour une réunion à venir et non annulée.
          if (!Number.isFinite(start) || !Number.isFinite(end) || end <= now || m.meeting.kind === "cancelled" || info.cancelled) return;
          const from = agenda ? Math.max(start - 3 * 3600_000, new Date(start).setHours(0, 0, 0, 0)) : start;
          const to = agenda ? Math.min(end + 3 * 3600_000, new Date(end - 1).setHours(23, 59, 59, 999)) : end;
          let around = null;
          try {
            around = await owaCalendar(new Date(from).toISOString(), new Date(Math.max(to, end)).toISOString());
          } catch {}
          if (!around) return;
          const self = String(event.Id);
          const busy = (e) => !e.IsCancelled && owaShowAs(e.ShowAs) !== "free";
          const overlaps = (e) => {
            const s = Date.parse(owaUtc(e.Start));
            const f = Date.parse(owaUtc(e.End));
            return Number.isFinite(s) && Number.isFinite(f) && s < end && f > start;
          };
          m.meeting.conflicts = around.filter((e) => String(e.Id) !== self && busy(e) && !e.IsAllDay && overlaps(e)).length;
          if (agenda)
            m.meeting.agenda = around
              .filter((e) => !e.IsAllDay && owaUtc(e.Start) && owaUtc(e.End))
              .slice(0, 12)
              .map((e) => ({
                subject: owaCut(e.Subject, 120),
                start: owaUtc(e.Start),
                end: owaUtc(e.End),
                show_as: owaShowAs(e.ShowAs),
                cancelled: e.IsCancelled === true,
                self: String(e.Id) === self,
              }));
        })
      );
  };
  // Répondre à une invitation : accepter, provisoire ou refuser, avec ou sans réponse envoyée à
  // l'organisateur, et un mot facultatif. Prouvé en relisant ma réponse sur l'événement (un refus
  // retire l'événement de l'agenda : un 404 le prouve aussi).
  const OWA_RSVP = { accept: ["accept", "accepted"], tentative: ["tentativelyaccept", "tentative"], decline: ["decline", "declined"] };
  const owaRespond = async (mid, { response = "", send = true, comment = "" } = {}) => {
    if (!OWA_RSVP[response]) return { ok: false, reason: "error", error: "réponse à l'invitation inconnue" };
    const event = await owaEventOf(mid, true);
    if (!event) return { ok: false, reason: "error", error: "Outlook ne relie ce mail à aucun événement de l'agenda : réponds depuis Outlook" };
    const out = await owaRespondEvent(event, { response, send, comment });
    if (out.ok) owaEvents.delete(mid);
    return out;
  };
  // Répondre depuis le calendrier de Trame : l'événement par son id (celui de l'agenda que la page
  // Teams lit sur Graph, le même format qu'ici), relu avant la réponse comme depuis un mail.
  const OWA_EVENT_ID = /^[A-Za-z0-9+/=_-]{8,600}$/;
  const owaCalendarRespond = async ({ eventId = "", response = "", sendResponse = true, text = "" } = {}) => {
    const id = String(eventId || "");
    if (!OWA_EVENT_ID.test(id)) return { ok: false, reason: "error", error: "événement illisible" };
    if (!OWA_RSVP[response]) return { ok: false, reason: "error", error: "réponse à l'invitation inconnue" };
    const target = `${OWA_REST}/events/${encodeURIComponent(id)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const r = await signedGet(`${target}?$select=${OWA_EVENT_FIELDS}`, { readBody: true, headers: OWA_UTC });
    if (r && r.status === 404) return { ok: false, reason: "error", error: "Outlook ne trouve pas cet événement dans ton agenda : réponds depuis Outlook" };
    if (!r || r.status !== 200 || !r.json || !owaMid.test(String(r.json.Id || ""))) return owaFailure(r, "événement introuvable");
    return owaRespondEvent(r.json, { response, send: sendResponse !== false, comment: text });
  };
  const OWA_NEW_ADDRESS = /^[^@\s<>"(),;:]{1,100}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;
  const OWA_NEW_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;
  const owaCategoryName = (c) => typeof c === "string" && c.trim().length > 0 && c.length <= 255;
  const owaEventSensitivity = (e) => {
    const v = String(e.Sensitivity ?? "").toLowerCase();
    if (/^[0-3]$/.test(v)) return OWA_SENS[Number(v)];
    return OWA_SENS.includes(v) ? v : "unknown";
  };
  const owaCalendarEventBody = async ({ eventId = "" } = {}) => {
    if (!OWA_EVENT_ID.test(eventId)) return { ok: false };
    const target = `${OWA_REST}/events/${encodeURIComponent(eventId)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const r = await signedGet(`${target}?$select=Body,Sensitivity`, { readBody: true });
    if (!owaOk(r) || !r.json) return { ok: false };
    if (["private", "personal", "confidential"].includes(owaEventSensitivity(r.json)))
      return { ok: true, body: "", format: "text" };
    const body = r.json.Body;
    if (typeof body?.Content !== "string") return { ok: false };
    return { ok: true, body: body.Content.slice(0, 250000), format: String(body.ContentType).toLowerCase() === "html" ? "html" : "text" };
  };
  const owaCalendarCollection = async (target, query, headers = null) => {
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const items = [];
    let path = `${target}?${query}`;
    for (let page = 0; path && page < 5; page++) {
      const r = await signedGet(path, { readBody: true, headers });
      if (!owaOk(r) || !Array.isArray(r.json?.value)) return owaFailure(r, "données du calendrier illisibles");
      items.push(...r.json.value.slice(0, 100));
      const next = r.json["@odata.nextLink"];
      path = "";
      if (next) {
        const url = new URL(next, location.origin + target);
        if (url.origin === location.origin && url.pathname.toLowerCase() === target.toLowerCase()) path = url.pathname + url.search;
      }
    }
    return { ok: true, items };
  };
  const owaCalendarCategories = async () => {
    const r = await owaCalendarCollection(`${OWA_REST}/masterCategories`, "$select=DisplayName,Color&$top=100");
    if (!r.ok) return r;
    const seen = new Set();
    const categories = [];
    for (const item of r.items) {
      const name = item?.DisplayName;
      if (!owaCategoryName(name) || seen.has(name)) continue;
      seen.add(name);
      const raw = String(item.Color ?? "").toLowerCase();
      const preset = /^(?:preset)?(\d|1\d|2[0-4])$/.exec(raw);
      categories.push({ name, color: preset ? `preset${preset[1]}` : "none" });
    }
    return { ok: true, categories };
  };
  const owaCalendarMetadata = async ({ start = "", end = "" } = {}) => {
    if (!OWA_NEW_AT.test(start) || !OWA_NEW_AT.test(end)) return { ok: false, reason: "error", error: "plage illisible" };
    const query = `startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}&$select=Id,Sensitivity,Categories&$top=100`;
    const r = await owaCalendarCollection(`${OWA_REST}/calendarview`, query, OWA_UTC);
    if (!r.ok) return r;
    const events = Object.fromEntries(r.items.filter((e) => OWA_EVENT_ID.test(String(e?.Id || ""))).map((e) => [
      e.Id, {
        categories: Array.isArray(e.Categories) ? e.Categories.filter(owaCategoryName).slice(0, 50) : [],
        private: ["private", "personal", "confidential"].includes(owaEventSensitivity(e)),
      },
    ]));
    return { ok: true, events };
  };
  // Outlook envoie l'invitation dans le POST de création. Toute confirmation manquante
  // est cherchée en lecture, y compris la sensibilité et les catégories demandées.
  const owaCalendarCreate = async ({ subject = "", start = "", end = "", attendees = [], online = true, place = "", text = "",
    private: privateEvent = false, categories = [] } = {}, beforeWrite) => {
    const title = owaCut(subject, 255);
    if (!title) return { ok: false, reason: "error", error: "titre manquant" };
    if (!OWA_NEW_AT.test(String(start)) || !OWA_NEW_AT.test(String(end))) return { ok: false, reason: "error", error: "créneau illisible" };
    const t0 = Date.parse(start), t1 = Date.parse(end);
    if (!(t1 > t0) || t1 - t0 > 24 * 3600_000) return { ok: false, reason: "error", error: "créneau invalide (fin avant le début, ou plus de 24 h)" };
    if (!Array.isArray(categories) || categories.length > 50 || !categories.every(owaCategoryName))
      return { ok: false, reason: "error", error: "catégories illisibles" };
    const labels = [...new Set(categories)];
    const list = Array.isArray(attendees) ? attendees : [];
    if (list.length > 50) return { ok: false, reason: "error", error: "50 participants au plus" };
    const people = [];
    for (const a of list) {
      const address = String((a && a.address) || "").trim();
      if (!OWA_NEW_ADDRESS.test(address)) return { ok: false, reason: "error", error: `adresse illisible : ${owaCut(address, 80)}` };
      people.push({ EmailAddress: { Address: address, Name: owaCut(a.name, 120) || address }, Type: a.optional === true ? "Optional" : "Required" });
    }
    const target = `${OWA_REST}/events`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const utc = (iso) => ({ DateTime: String(iso).slice(0, 19).replace(/Z$/, ""), TimeZone: "UTC" });
    const body = {
      Subject: title,
      Start: utc(start),
      End: utc(end),
      Attendees: people,
      Body: { ContentType: "Text", Content: String(text || "").slice(0, 4000) },
      ...(owaCut(place, 200) ? { Location: { DisplayName: owaCut(place, 200) } } : {}),
      ...(online ? { IsOnlineMeeting: true, OnlineMeetingProvider: "TeamsForBusiness" } : {}),
      ...(privateEvent === true ? { Sensitivity: "Private" } : {}),
      ...(labels.length ? { Categories: labels } : {}),
      ResponseRequested: true,
    };
    const created = (e) => ({
      ok: true,
      event_id: String(e.Id),
      join_url: OWA_JOIN.test(String(e.OnlineMeetingUrl || (e.OnlineMeeting && e.OnlineMeeting.JoinUrl) || ""))
        ? String(e.OnlineMeetingUrl || e.OnlineMeeting.JoinUrl).slice(0, 2000) : "",
      invited: people.length,
    });
    const hasMetadata = privateEvent === true || labels.length > 0;
    const matchesMetadata = (e) => (privateEvent !== true || owaEventSensitivity(e) === "private") &&
      (!labels.length || (Array.isArray(e.Categories) && labels.every((name) => e.Categories.includes(name))));
    const rejected = beforeWrite?.();
    if (rejected) return rejected;
    const r = await signedWrite(target, "POST", body);
    const recorded = owaOk(r) && r.json && owaMid.test(String(r.json.Id || "")) ? r.json : null;
    if (recorded && matchesMetadata(recorded)) return created(recorded);
    // Refus net (4xx) : rien n'a été créé.
    if (r && r.status >= 400 && r.status < 500) return owaFailure(r, "événement non créé");
    // Relire l'événement par id si Outlook l'a renvoyé, sinon le rechercher dans l'agenda.
    for (let i = 0; i < 3; i++) {
      await sleep(1000);
      if (recorded) {
        const back = await signedGet(`${target}/${encodeURIComponent(recorded.Id)}?$select=Sensitivity,Categories`, { readBody: true });
        if (owaOk(back) && back.json && matchesMetadata(back.json)) return created(recorded);
        continue;
      }
      const around = await owaCalendar(new Date(t0 - 60_000).toISOString(), new Date(t1 + 60_000).toISOString(), hasMetadata);
      const same = (around || []).find((e) => owaCut(e.Subject, 255) === title &&
        Date.parse(owaUtc(e.Start)) === t0 && Date.parse(owaUtc(e.End)) === t1 && matchesMetadata(e));
      if (same) return created(same);
    }
    return { ok: false, reason: "uncertain", error: recorded
      ? "Événement créé, mais Outlook n'a pas confirmé les réglages demandés. Vérifie l'événement dans Outlook."
      : "Outlook n'a pas confirmé la création : vérifie l'agenda avant de recommencer" };
  };
  // Modifier ou annuler une réunion que j'organise, depuis le calendrier de Trame. L'événement est
  // relu avant (je dois en être l'organisateur), la modification prouvée après par une relecture.
  // Avec des participants, Outlook leur envoie la mise à jour ou l'annulation : jamais rejouée.
  const OWA_MINE_FIELDS = "Id,Subject,Start,End,IsOrganizer,ResponseStatus,Attendees,IsCancelled,Location,Type";
  const owaMine = async (id, withVersion = false) => {
    if (!OWA_EVENT_ID.test(String(id || ""))) return { error: { ok: false, reason: "error", error: "événement illisible" } };
    const target = `${OWA_REST}/events/${encodeURIComponent(id)}`;
    if (!credsFor(location.origin + target)) return { error: OWA_NO_TOKEN };
    const fields = withVersion ? `${OWA_MINE_FIELDS},IsAllDay,ChangeKey` : OWA_MINE_FIELDS;
    const r = await signedGet(`${target}?$select=${fields}`, { readBody: true, headers: OWA_UTC });
    if (r && r.status === 404) return { error: { ok: false, reason: "error", error: "Outlook ne trouve pas cet événement dans ton agenda" } };
    if (!r || r.status !== 200 || !r.json || !owaMid.test(String(r.json.Id || ""))) return { error: owaFailure(r, "événement illisible") };
    const e = r.json;
    const organizer = e.IsOrganizer === true || String((e.ResponseStatus && e.ResponseStatus.Response) || "").toLowerCase() === "organizer";
    if (!organizer) return { error: { ok: false, reason: "error", error: "seul l'organisateur peut modifier ou annuler cette réunion" } };
    if (e.IsCancelled === true) return { error: { ok: false, reason: "error", error: "cette réunion est déjà annulée" } };
    return { target, event: e };
  };
  const owaGuests = (e) => (Array.isArray(e.Attendees) ? e.Attendees : []).filter((a) => a && String(a.Type || "").toLowerCase() !== "resource");
  const owaCalendarUpdate = async ({ eventId = "", subject, start, end, place, addAttendees = [], removeAttendees = [] } = {}, beforeWrite) => {
    const mine = await owaMine(eventId, Boolean(beforeWrite));
    if (mine.error) return mine.error;
    const { target, event } = mine;
    const patch = {};
    if (subject !== undefined) {
      const title = owaCut(subject, 255);
      if (!title) return { ok: false, reason: "error", error: "titre manquant" };
      if (title !== owaCut(event.Subject, 255)) patch.Subject = title;
    }
    if (start !== undefined || end !== undefined) {
      const a = start ?? owaUtc(event.Start), b = end ?? owaUtc(event.End);
      if (!OWA_NEW_AT.test(String(a)) || !OWA_NEW_AT.test(String(b))) return { ok: false, reason: "error", error: "créneau illisible" };
      const t0 = Date.parse(a), t1 = Date.parse(b);
      if (!(t1 > t0) || t1 - t0 > 24 * 3600_000) return { ok: false, reason: "error", error: "créneau invalide (fin avant le début, ou plus de 24 h)" };
      const utc = (iso) => ({ DateTime: String(iso).slice(0, 19).replace(/Z$/, ""), TimeZone: "UTC" });
      if (t0 !== Date.parse(owaUtc(event.Start))) patch.Start = utc(a);
      if (t1 !== Date.parse(owaUtc(event.End))) patch.End = utc(b);
    }
    if (place !== undefined && owaCut(place, 200) !== owaCut(event.Location && event.Location.DisplayName, 200)) patch.Location = { DisplayName: owaCut(place, 200) };
    const add = Array.isArray(addAttendees) ? addAttendees : [];
    const drop = new Set((Array.isArray(removeAttendees) ? removeAttendees : []).map((n) => owaCut(n, 120).toLowerCase()).filter(Boolean));
    if (add.length > 50) return { ok: false, reason: "error", error: "50 participants au plus" };
    for (const x of add) if (!OWA_NEW_ADDRESS.test(String((x && x.address) || "").trim())) return { ok: false, reason: "error", error: `adresse illisible : ${owaCut(x && x.address, 80)}` };
    if (add.length || drop.size) {
      const all = Array.isArray(event.Attendees) ? event.Attendees : [];
      const nameOf = (a) => owaCut(a && a.EmailAddress && (a.EmailAddress.Name || a.EmailAddress.Address), 120).toLowerCase();
      const kept = all.filter((a) => !drop.has(nameOf(a)) && !drop.has(String((a.EmailAddress && a.EmailAddress.Address) || "").toLowerCase()));
      const known = new Set(kept.map((a) => String((a.EmailAddress && a.EmailAddress.Address) || "").toLowerCase()));
      for (const x of add) {
        const address = String(x.address).trim();
        if (known.has(address.toLowerCase())) continue;
        known.add(address.toLowerCase());
        kept.push({ EmailAddress: { Address: address, Name: owaCut(x.name, 120) || address }, Type: x.optional === true ? "Optional" : "Required" });
      }
      if (kept.length !== all.length || add.length) patch.Attendees = kept;
    }
    const rejected = beforeWrite?.(event);
    if (rejected) return rejected;
    if (!Object.keys(patch).length) return { ok: true, changed: [], notified: 0 };
    const notified = owaGuests({ Attendees: patch.Attendees || event.Attendees }).length;
    const r = await signedWrite(target, "PATCH", patch, beforeWrite ? event["@odata.etag"] : "");
    if (r && r.status >= 400 && r.status < 500) return owaFailure(r, "réunion non modifiée");
    // Prouvée par une relecture, que la réponse soit arrivée ou non.
    for (let i = 0; i < 3; i++) {
      const back = await signedGet(`${target}?$select=${OWA_MINE_FIELDS}`, { readBody: true, headers: OWA_UTC });
      const b = back && back.status === 200 && back.json;
      if (b) {
        const same =
          (!patch.Subject || owaCut(b.Subject, 255) === patch.Subject) &&
          (!patch.Start || Date.parse(owaUtc(b.Start)) === Date.parse(`${patch.Start.DateTime}Z`)) &&
          (!patch.End || Date.parse(owaUtc(b.End)) === Date.parse(`${patch.End.DateTime}Z`)) &&
          (!patch.Location || owaCut(b.Location && b.Location.DisplayName, 200) === patch.Location.DisplayName) &&
          (!patch.Attendees || owaGuests(b).length === owaGuests(patch).length);
        if (same) return { ok: true, changed: Object.keys(patch).map((k) => k.toLowerCase()), notified };
      }
      await sleep(1000);
    }
    return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore la modification : vérifie l'agenda avant de recommencer" };
  };
  // Annuler : avec des participants, l'annulation leur est envoyée (POST /cancel, avec un mot) ;
  // sans participant, l'événement est supprimé. Prouvé par une relecture (404 ou annulé).
  // `scope` : cette occurrence, elle et les suivantes (la série s'arrête la veille) ou toute la série.
  const owaCalendarCancel = async ({ eventId = "", text = "", scope = "this" } = {}, beforeWrite) => {
    const mine = await owaMine(eventId, Boolean(beforeWrite));
    if (mine.error) return mine.error;
    const rejected = beforeWrite?.(mine.event);
    if (rejected) return rejected;
    if (scope === "this") return owaCancelEvent(mine, text, beforeWrite ? mine.event["@odata.etag"] : "");
    if (scope !== "following" && scope !== "all") return { ok: false, reason: "error", error: "portée de l'annulation inconnue" };
    const link = await signedGet(`${mine.target}?$select=SeriesMasterId,OriginalStart,IsAllDay`, { readBody: true, headers: OWA_UTC });
    if (!owaOk(link) || !link.json) return owaFailure(link, "série illisible");
    if (!link.json.SeriesMasterId) return { ok: false, reason: "error", error: "cet événement ne fait partie d'aucune série" };
    const series = await owaMine(link.json.SeriesMasterId);
    if (series.error) return series.error;
    return scope === "all" ? owaCancelEvent(series, text) : owaCutSeries(series, mine, link.json, text);
  };
  // Arrêter une série la veille d'une occurrence, dans le fuseau de la série. Outlook envoie la mise
  // à jour aux participants ; à la première occurrence, c'est toute la série qui part.
  const owaCutSeries = async (series, { target, event }, link, text) => {
    const r = await signedGet(`${series.target}?$select=Recurrence,OriginalStartTimeZone`, { readBody: true, headers: OWA_UTC });
    const recurrence = r && r.json && r.json.Recurrence;
    if (!owaOk(r) || !recurrence || !recurrence.Pattern || !recurrence.Range) return owaFailure(r, "récurrence illisible");
    const range = recurrence.Range;
    const zone = String(range.RecurrenceTimeZone || r.json.OriginalStartTimeZone || "");
    const unreadable = { ok: false, reason: "error", error: "jour de l'occurrence illisible : arrête la série depuis Outlook" };
    if (!/^[\w .,:/()+-]{1,80}$/.test(zone)) return unreadable;
    const local = await signedGet(`${target}?$select=Start`, { readBody: true, headers: { Prefer: `outlook.timezone="${zone}"` } });
    const start = owaOk(local) && local.json && local.json.Start;
    if (!start || (start.TimeZone !== zone && link.IsAllDay !== true)) return unreadable;
    let day = String(start.DateTime || "").slice(0, 10);
    if (String(event.Type || "").toLowerCase() === "exception") {
      // Occurrence déplacée : c'est sa date d'origine qui compte dans la série.
      const shift = Date.parse(`${String(start.DateTime).slice(0, 19)}Z`) - Date.parse(owaUtc(event.Start));
      const original = Date.parse(link.OriginalStart);
      if (link.IsAllDay === true || !Number.isFinite(shift + original)) return unreadable;
      day = new Date(original + shift).toISOString().slice(0, 10);
    }
    const first = String(range.StartDate || "").slice(0, 10);
    if (![day, first].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) return unreadable;
    if (day <= first) return owaCancelEvent(series, text);
    const last = new Date(Date.parse(`${day}T00:00:00Z`) - 24 * 3600_000).toISOString().slice(0, 10);
    const notified = owaGuests(series.event).length;
    const w = await signedWrite(series.target, "PATCH", {
      Recurrence: { Pattern: recurrence.Pattern, Range: { Type: "EndDate", StartDate: first, EndDate: last, RecurrenceTimeZone: zone } },
    });
    if (w && w.status >= 400 && w.status < 500) return owaFailure(w, "série non arrêtée");
    for (let i = 0; i < 3; i++) {
      const back = await signedGet(`${series.target}?$select=Recurrence`, { readBody: true });
      const now = owaOk(back) && back.json && back.json.Recurrence && back.json.Recurrence.Range;
      if (now && String(now.EndDate || "").slice(0, 10) === last) return { ok: true, notified, deleted: !notified };
      await sleep(1000);
    }
    return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore la fin de la série : vérifie l'agenda avant de recommencer" };
  };
  const owaCancelEvent = async ({ target, event }, text, etag = "") => {
    const notified = owaGuests(event).length;
    const r = notified
      ? await signedWrite(`${target}/cancel`, "POST", { Comment: String(text || "").slice(0, 2000) }, etag)
      : await signedWrite(target, "DELETE", null, etag);
    if (r && r.status >= 400 && r.status < 500 && r.status !== 404) return owaFailure(r, "réunion non annulée");
    for (let i = 0; i < 3; i++) {
      const back = await signedGet(`${target}?$select=Id,IsCancelled`, { readBody: true });
      if (back && (back.status === 404 || (back.status === 200 && back.json && back.json.IsCancelled === true)))
        return { ok: true, notified, deleted: !notified };
      await sleep(1000);
    }
    return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore l'annulation : vérifie l'agenda avant de recommencer" };
  };
  const calendarIssue = (reason, error) => ({ ok: false, reason, error });
  const CALENDAR_CHANGED = calendarIssue("changed", "L’événement ou le compte Outlook a changé. Demande une nouvelle proposition.");
  const calendarSnapshot = (event) => {
    if (!event || !OWA_EVENT_ID.test(String(event.Id || "")) || event.IsCancelled === true) return null;
    const start = owaUtc(event.Start), end = owaUtc(event.End);
    if (!start || !end) return null;
    return {
      id: event.Id,
      subject: String(event.Subject || ""),
      start, end,
      location: String(event.Location?.DisplayName || ""),
      all_day: event.IsAllDay === true,
      meeting: owaGuests(event).length > 0,
      version: String(event.ChangeKey || ""),
      etag: String(event["@odata.etag"] || ""),
      type: String(event.Type || "").toLowerCase(),
    };
  };
  const calendarSubject = (subject) => String(subject || "").trim().normalize("NFC").toLowerCase();
  const calendarCredentials = () => credsFor(location.origin + OWA_REST);
  const sameCalendarCredentials = (initial) => {
    const current = calendarCredentials();
    return current?.authorization === initial.authorization && current?.anchor === initial.anchor;
  };
  const owaCalendarPrepare = async ({ target = null } = {}) => {
    const credentials = calendarCredentials();
    if (!credentials?.authorization) return OWA_NO_TOKEN;
    const account = (await owaMe()).address.toLowerCase();
    if (!account) return calendarIssue("not_ready", "Le compte Outlook connecté est introuvable.");
    if (!sameCalendarCredentials(credentials)) return CALENDAR_CHANGED;
    if (!target) return { ok: true, account };
    const query = `startDateTime=${encodeURIComponent(target.from)}&endDateTime=${encodeURIComponent(target.to)}`;
    const r = await signedGet(`${OWA_REST}/calendarview?${query}&$select=Id,Subject,Start,IsCancelled&$top=100`,
      { readBody: true, headers: OWA_UTC });
    if (r.status !== 200 || !Array.isArray(r.json?.value)) return owaFailure(r, "agenda Outlook non lu");
    if (r.json["@odata.nextLink"] || r.json["odata.nextLink"]) {
      return calendarIssue("ambiguous", "La liste des événements Outlook est incomplète. Ouvre l’événement dans Outlook.");
    }
    const matches = r.json.value.filter((e) => {
      const start = owaUtc(e?.Start);
      return start && start >= target.from && start < target.to && e.IsCancelled !== true &&
        calendarSubject(e.Subject) === calendarSubject(target.subject) && (!target.start || start === target.start);
    });
    if (!matches.length) return calendarIssue("not_found", "Aucun événement Outlook ne correspond. Précise son titre exact et son jour.");
    if (matches.length !== 1) return calendarIssue("ambiguous", "Plusieurs événements Outlook correspondent. Précise l’heure de début.");
    const id = String(matches[0].Id || "");
    if (!OWA_EVENT_ID.test(id)) return CALENDAR_CHANGED;
    const found = await owaMine(id, true);
    if (found.error) return found.error;
    const event = calendarSnapshot(found.event);
    if (!sameCalendarCredentials(credentials) || !event || event.id !== id || event.start !== owaUtc(matches[0].Start) ||
        calendarSubject(event.subject) !== calendarSubject(target.subject) || event.type === "seriesmaster") {
      return CALENDAR_CHANGED;
    }
    return { ok: true, account, event };
  };
  const owaCalendarApply = async ({ action, event, account, fields, deadlineMs } = {}) => {
    const credentials = calendarCredentials();
    if (!credentials?.authorization) return OWA_NO_TOKEN;
    if (!account || (await owaMe({ fresh: true })).address.toLowerCase() !== account) return CALENDAR_CHANGED;
    const beforeWrite = (current) => {
      if (!sameCalendarCredentials(credentials)) return CALENDAR_CHANGED;
      if (!Number.isFinite(deadlineMs) || Date.now() >= deadlineMs) {
        return calendarIssue("not_ready", "La demande a expiré avant l’écriture dans Outlook.");
      }
      if (event) {
        const latest = calendarSnapshot(current);
        if (!latest || Object.keys(latest).some((key) => latest[key] !== event[key])) return CALENDAR_CHANGED;
      }
      return null;
    };
    const { subject, start, end, location: place } = fields || {};
    if (action === "create" && !event) {
      return owaCalendarCreate({ subject, start, end, place, online: false }, beforeWrite);
    }
    if (event && action === "update") {
      return owaCalendarUpdate({ eventId: event.id, subject, start, end, place }, beforeWrite);
    }
    if (event && action === "delete") return owaCalendarCancel({ eventId: event.id }, beforeWrite);
    return calendarIssue("error", "Action d’agenda illisible.");
  };
  // Disponibilités (assistant de planification) : l'occupation de chaque personne sur une plage,
  // par getSchedule (lecture, même si c'est un POST). Seuls l'état et les horaires sortent : ni
  // sujet, ni lieu, même quand l'agenda de la personne les partage. Moi en premier.
  const OWA_SCHEDULE_STATUS = { free: "free", tentative: "tentative", busy: "busy", oof: "oof", workingelsewhere: "workingElsewhere" };
  const OWA_SCHEDULE_VIEW = ["free", "tentative", "busy", "oof", "workingElsewhere"];
  const OWA_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const owaCalendarSchedule = async ({ addresses = [], start = "", end = "", interval = 30 } = {}) => {
    if (!OWA_NEW_AT.test(String(start)) || !OWA_NEW_AT.test(String(end))) return { ok: false, reason: "error", error: "plage illisible" };
    const t0 = Date.parse(start), t1 = Date.parse(end);
    // Jusqu'à 14 jours : la recherche sur plusieurs jours lit la plage d'un coup (getSchedule en accepte 62).
    if (!(t1 > t0) || t1 - t0 > 14 * 24 * 3600_000) return { ok: false, reason: "error", error: "plage invalide (14 jours au plus)" };
    const step = [15, 30, 60].includes(Number(interval)) ? Number(interval) : 30;
    const list = (Array.isArray(addresses) ? addresses : []).map((a) => String(a || "").trim());
    if (list.length > 20) return { ok: false, reason: "error", error: "20 personnes au plus" };
    for (const a of list) if (!OWA_NEW_ADDRESS.test(a)) return { ok: false, reason: "error", error: `adresse illisible : ${owaCut(a, 80)}` };
    const target = `${OWA_REST}/calendar/getschedule`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const me = (await owaMe()).address;
    const wanted = [];
    for (const a of me && OWA_NEW_ADDRESS.test(me) ? [me, ...list] : list)
      if (!wanted.some((w) => w.toLowerCase() === a.toLowerCase())) wanted.push(a);
    const utc = (iso) => ({ DateTime: String(iso).slice(0, 19).replace(/Z$/, ""), TimeZone: "UTC" });
    const r = await signedWrite(target, "POST", { Schedules: wanted, StartTime: utc(start), EndTime: utc(end), AvailabilityViewInterval: step });
    if (!owaOk(r) || !r.json || !Array.isArray(r.json.value)) return owaFailure(r, "disponibilités illisibles");
    const pick = (o, k) => (o ? o[k] ?? o[k.charAt(0).toLowerCase() + k.slice(1)] : undefined);
    const people = [];
    for (const v of r.json.value.slice(0, 25)) {
      if (!v || typeof v !== "object") continue;
      const address = String(pick(v, "ScheduleId") || "");
      if (!wanted.some((w) => w.toLowerCase() === address.toLowerCase())) continue;
      const err = pick(v, "Error");
      const view = String(pick(v, "AvailabilityView") || "").replace(/[^0-4]/g, "").slice(0, 1400);
      const items = [];
      for (const it of (Array.isArray(pick(v, "ScheduleItems")) ? pick(v, "ScheduleItems") : []).slice(0, 500)) {
        // Outlook rend {DateTime, TimeZone} ou {dateTime, timeZone} selon la version de l'API.
        const at = (x) => owaUtc(x && { DateTime: pick(x, "DateTime"), TimeZone: pick(x, "TimeZone") });
        const a = at(pick(it, "Start")), b = at(pick(it, "End"));
        const status = OWA_SCHEDULE_STATUS[String(pick(it, "Status") || "").toLowerCase()];
        if (a && b && status && status !== "free") items.push({ status, start: a, end: b });
      }
      // Les horaires de travail déclarés dans Outlook : jours, début, fin, fuseau (nom Windows ou IANA).
      const wh = err ? null : pick(v, "WorkingHours");
      const whTz = wh && pick(wh, "TimeZone");
      const whDays = wh && Array.isArray(pick(wh, "DaysOfWeek"))
        ? pick(wh, "DaysOfWeek").map((d) => String(d || "").toLowerCase()).filter((d) => OWA_WEEKDAYS.includes(d)) : [];
      const whAt = (t) => (/^\d{2}:\d{2}/.test(String(t || "")) ? String(t).slice(0, 5) : "");
      const working = wh && whDays.length && whAt(pick(wh, "StartTime")) && whAt(pick(wh, "EndTime"))
        ? { days: whDays, start: whAt(pick(wh, "StartTime")), end: whAt(pick(wh, "EndTime")),
            time_zone: owaCut(String((whTz && (pick(whTz, "Name") ?? "")) || "").replace(/[^A-Za-z0-9 ()+/_.-]/g, ""), 80) }
        : null;
      people.push({
        address,
        me: Boolean(me) && address.toLowerCase() === me.toLowerCase(),
        working_hours: working,
        // Agenda illisible (personne externe, agenda non partagé) : dit, sans détail.
        error: err ? owaCut((err && (err.Message || err.message)) || "agenda non partagé", 160) : "",
        view: err ? [] : view.split("").map((d) => OWA_SCHEDULE_VIEW[Number(d)]),
        items: err ? [] : items,
      });
    }
    return { ok: true, interval: step, start, end, people };
  };
  const owaRespondEvent = async (event, { response = "", send = true, comment = "" } = {}) => {
    const rsvp = OWA_RSVP[response];
    if (!rsvp) return { ok: false, reason: "error", error: "réponse à l'invitation inconnue" };
    const info = owaEventInfo(event);
    if (info.response === "organizer") return { ok: false, reason: "error", error: "tu organises cette réunion : rien à accepter" };
    if (info.cancelled) return { ok: false, reason: "error", error: "cette réunion est annulée" };
    const target = `${OWA_REST}/events/${encodeURIComponent(String(event.Id))}`;
    const action = `${target}/${rsvp[0]}`;
    let responseRequested = info.response_requested;
    const notify = send && responseRequested;
    // Exchange exige un commentaire nul quand l'organisateur n'est pas prévenu.
    const silentResponse = { Comment: null, SendResponse: false };
    const body = notify ? { Comment: owaCut(comment, 2000), SendResponse: true } : silentResponse;
    let r = await signedWrite(action, "POST", body);
    // L'événement peut contredire le refus explicite d'Exchange. Seul ce refus autorise
    // un deuxième POST, pour appliquer le même choix dans l'agenda sans notification.
    if (notify && r?.status >= 400 && /the meeting organizer hasn['’]t requested a response\./i.test(r.json?.error?.message || "")) {
      responseRequested = false;
      r = await signedWrite(action, "POST", silentResponse);
    }
    if (!owaOk(r)) return owaFailure(r, "réponse à l'invitation refusée");
    const confirmed = { ok: true, response: rsvp[1], response_requested: responseRequested };
    for (let i = 0; i < 3; i++) {
      const back = await signedGet(`${target}?$select=Id,ResponseStatus`, { readBody: true });
      if (back && back.status === 404 && response === "decline") return confirmed;
      const now = OWA_RESPONSES[String((back && back.json && back.json.ResponseStatus && back.json.ResponseStatus.Response) || "").toLowerCase()];
      if (back && back.status === 200 && now === rsvp[1]) return confirmed;
      await sleep(1000);
    }
    return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore la réponse : vérifie l'agenda avant de répondre à nouveau" };
  };

  // --- Pièces jointes reçues (voie B) ---------------------------------------------------------
  // Lues : la liste (nom, type, taille ; jamais le contenu) des mails d'un fil qui en ont, et le
  // contenu d'UNE pièce jointe quand l'utilisateur l'ouvre. Mêmes règles que la voie A : les images
  // insérées dans le texte (IsInline) ne sont pas listées ; un mail joint ou un lien vers un
  // fichier partagé s'ouvre dans Outlook ; 10 Mo au plus, taille lue avant le contenu.
  const OWA_ATTACHMENT_ID = /^[A-Za-z0-9+/=_-]{8,600}$/;
  const OWA_ATTACHMENT_MAX = 10 * 1024 * 1024;
  const owaAttachmentKind = (a) => {
    const t = String((a && a["@odata.type"]) || "").toLowerCase();
    if (!t || /fileattachment$/.test(t)) return "file"; // type absent : le contenu tranche à l'ouverture
    if (/itemattachment$/.test(t)) return "item";
    if (/referenceattachment$/.test(t)) return "reference";
    return "other";
  };
  const owaAttachmentItem = (a) => {
    const size = Number(a.Size);
    return {
      id: String(a.Id),
      name: owaCut(a.Name, 255) || "(sans nom)",
      type: owaCut(a.ContentType, 120),
      size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
      kind: owaAttachmentKind(a),
    };
  };
  const owaAttachmentsUrl = (mid) => `${OWA_REST}/messages/${encodeURIComponent(mid)}/attachments`;
  // Les pièces jointes d'un mail telles qu'Outlook les décrit (sans contenu) ; null si Outlook ne
  // les a pas données (le fil reste lisible).
  // `ContentId` n'existe que sur les pièces jointes « fichier » : sur la liste (type de base),
  // OData ne l'accepte que qualifié par ce type, et un `ContentId` nu fait refuser la liste
  // entière (400), donc ni fichiers ni images insérées. Si même la forme qualifiée est refusée,
  // la liste est relue sans lui (une fois pour toutes) et les images insérées sont reconnues à
  // la lecture de chacune.
  const OWA_ATTACHMENT_FIELDS = "Id,Name,ContentType,Size,IsInline";
  const OWA_ATTACHMENT_CID = "Microsoft.OutlookServices.FileAttachment/ContentId";
  let owaNoAttachmentCid = false;
  const owaRawAttachments = async (mid) => {
    if (!owaMid.test(String(mid || ""))) return null;
    const list = (fields) => calmGet(`${owaAttachmentsUrl(mid)}?$select=${fields}&$top=50`, { readBody: true });
    let r = owaNoAttachmentCid ? null : await list(`${OWA_ATTACHMENT_FIELDS},${OWA_ATTACHMENT_CID}`);
    if (r && r.status === 400) owaNoAttachmentCid = true;
    if (owaNoAttachmentCid && (!r || r.status === 400)) r = await list(OWA_ATTACHMENT_FIELDS);
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return null;
    return r.json.value.filter((a) => a && typeof a === "object" && OWA_ATTACHMENT_ID.test(String(a.Id || ""))).slice(0, 50);
  };
  // La liste des fichiers d'un mail : ni les images insérées (IsInline), ni celles que le corps
  // affiche par `cid:` (une signature n'est pas un fichier joint).
  const owaFileList = (raw, cids = new Set()) =>
    raw.filter((a) => a.IsInline !== true && !cids.has(owaCid(a.ContentId))).map(owaAttachmentItem);
  // --- Images insérées (`cid:`) -------------------------------------------------------------------
  // Le volet de lecture affiche les images qu'un mail HTML référence par `cid:` (logos, captures,
  // signatures). Lues seulement en lecture riche, pour les 20 derniers mails qui en montrent, et
  // rendues en data URL : PNG, JPEG, GIF ou WebP, 1 Mo par image, 12 par mail, 6 Mo par fil.
  const OWA_INLINE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
  const OWA_INLINE_MAX = 1024 * 1024;
  const OWA_INLINE_PER_MAIL = 12;
  const OWA_INLINE_PER_THREAD = 6 * 1024 * 1024;
  const owaCid = (v) => {
    let s = String(v || "").trim().replace(/^cid:/i, "").replace(/^<|>$/g, "");
    try {
      s = decodeURIComponent(s);
    } catch {}
    return s.toLowerCase().slice(0, 300);
  };
  // Les `cid:` que le corps affiche dans une balise <img>, dans leur ordre d'apparition.
  const owaCidsIn = (html) => {
    const out = new Set();
    const re = /<img\b[^>]*?\bsrc\s*=\s*["']?\s*cid:([^"'\s>]+)/gi;
    for (let m = re.exec(String(html || "")); m && out.size < 50; m = re.exec(String(html || ""))) {
      const cid = owaCid(m[1]);
      if (cid) out.add(cid);
    }
    return out;
  };
  const owaInlineImages = async (mid, raw, cids, budget) => {
    const images = {};
    const wanted = raw.filter((a) => {
      const size = Number(a.Size) || 0;
      if (!OWA_INLINE_TYPES.test(String(a.ContentType || "").toLowerCase()) || size > OWA_INLINE_MAX * 1.4) return false;
      // Liste lue sans ContentId : une image insérée (IsInline) est lue, son cid vérifié ensuite.
      if (!("ContentId" in a)) return a.IsInline === true;
      const cid = owaCid(a.ContentId);
      return cid && cids.has(cid);
    });
    const read = await Promise.all(
      wanted.slice(0, OWA_INLINE_PER_MAIL).map((a) => calmGet(`${owaAttachmentsUrl(mid)}/${encodeURIComponent(String(a.Id))}`, { readBody: true }))
    );
    read.forEach((r, i) => {
      const a = wanted[i];
      // Le cid de la liste, sinon celui que la pièce jointe lue porte ; seulement s'il est affiché.
      const cid = owaCid("ContentId" in a ? a.ContentId : r && r.json && r.json.ContentId);
      if (!cid || !cids.has(cid)) return;
      const data = String((r && r.status === 200 && r.json && r.json.ContentBytes) || "");
      if (!data || !B64.test(data) || data.length % 4 !== 0) return;
      const size = b64Size(data);
      if (size > OWA_INLINE_MAX || size > budget.left) return;
      budget.left -= size;
      images[cid] = `data:${String(a.ContentType).toLowerCase()};base64,${data}`;
    });
    return images;
  };
  // Le contenu d'une pièce jointe, à la demande de l'utilisateur : le mail est vérifié (même
  // conversation), la taille lue avant le contenu (rien de plus de 10 Mo n'est téléchargé).
  const owaAnalysisTarget = (mid) => `${OWA_REST}/messages/${encodeURIComponent(mid)}?$select=Id,ConversationId,IsDraft${OWA_EXPAND}`;
  const owaAnalysisAllowed = (m, conv) =>
    m?.ConversationId === conv && m.IsDraft === false && ["normal", "personal"].includes(owaSensitivity(m));
  // Les noms des pièces jointes de quelques mails de la liste (jamais leur contenu), pour les
  // pastilles sous l'objet ; un mail dont Outlook ne donne pas la liste est simplement absent.
  const owaFiles = async ({ ids = [] } = {}) => {
    if (!Array.isArray(ids)) return { ok: false, reason: "error", error: "liste de mails illisible" };
    const targets = [...new Set(ids.map(String))].filter((id) => owaMid.test(id)).slice(0, 30);
    if (targets.length && !credsFor(location.origin + owaAttachmentsUrl(targets[0]))) return OWA_NO_TOKEN;
    const files = Object.create(null);
    for (let i = 0; i < targets.length; i += 6) {
      await Promise.all(targets.slice(i, i + 6).map(async (id) => {
        const raw = await owaRawAttachments(id);
        if (raw) files[id] = owaFileList(raw);
      }));
    }
    return { ok: true, files };
  };
  const owaAnalysisFiles = async ({ messages = [] } = {}) => {
    if (!Array.isArray(messages)) return { ok: false, reason: "error", error: "liste de mails illisible" };
    const targets = messages.slice(0, 12).filter((m) => owaMid.test(m?.id || "") && owaConv.test(m?.conversationId || ""));
    const files = Object.create(null);
    for (let i = 0; i < targets.length; i += 4) {
      await Promise.all(targets.slice(i, i + 4).map(async ({ id, conversationId }) => {
        const seen = await signedGet(owaAnalysisTarget(id), { readBody: true });
        if (seen?.status !== 200 || !owaAnalysisAllowed(seen.json, conversationId)) return;
        const list = await owaRawAttachments(id);
        if (list) files[id] = list.map(owaAttachmentItem);
      }));
    }
    return { ok: true, files };
  };
  const owaAttachment = async ({ id = "", conversationId = "", attachmentId = "", analysis = false } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    const aid = String(attachmentId || "");
    if (!owaMid.test(mid) || !owaConv.test(conv) || !OWA_ATTACHMENT_ID.test(aid)) return { ok: false, reason: "error", error: "pièce jointe illisible" };
    const target = `${OWA_REST}/messages/${encodeURIComponent(mid)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const seen = await signedGet(analysis ? owaAnalysisTarget(mid) : `${target}?$select=Id,ConversationId`, { readBody: true });
    if (!seen || seen.status !== 200 || !seen.json) return owaFailure(seen, "mail introuvable");
    if (String(seen.json.ConversationId || "") !== conv) return { ok: false, reason: "error", error: "ce mail n'est plus dans cette conversation" };
    if (analysis && !owaAnalysisAllowed(seen.json, conv)) return { ok: false, reason: "forbidden", error: "mail exclu de l’analyse" };
    const url = `${owaAttachmentsUrl(mid)}/${encodeURIComponent(aid)}`;
    const meta = await signedGet(`${url}?$select=Id,Name,ContentType,Size,IsInline`, { readBody: true });
    if (!meta || meta.status !== 200 || !meta.json) return owaFailure(meta, "pièce jointe introuvable");
    const item = owaAttachmentItem({ ...meta.json, Id: aid });
    const elsewhere = { item: "un mail joint", reference: "un lien vers un fichier partagé", other: "d'un type inconnu" }[item.kind];
    if (elsewhere) return { ok: false, reason: "error", error: `« ${item.name} » est ${elsewhere} : ouvre-le dans Outlook` };
    if (item.size > OWA_ATTACHMENT_MAX * 1.1) return { ok: false, reason: "error", error: `« ${item.name} » est trop lourd pour Trame : ouvre-le dans Outlook` };
    const r = await signedGet(url, { readBody: true });
    if (!r || r.status !== 200 || !r.json) return owaFailure(r, `« ${item.name} » non lu`);
    const data = String(r.json.ContentBytes || "");
    if (!data) return { ok: false, reason: "error", error: `« ${item.name} » ne se télécharge pas ici : ouvre-le dans Outlook` };
    if (!B64.test(data) || data.length % 4 !== 0) return { ok: false, reason: "error", error: `« ${item.name} » : contenu illisible` };
    if (b64Size(data) > OWA_ATTACHMENT_MAX) return { ok: false, reason: "error", error: `« ${item.name} » est trop lourd pour Trame : ouvre-le dans Outlook` };
    return { ok: true, name: item.name, type: item.type, size: b64Size(data), data };
  };

  // --- Mail entier en .eml (voie B) -----------------------------------------------------------
  // À la demande de l'utilisateur, le message tel qu'Outlook le garde (MIME, RFC 822, pièces
  // jointes comprises), pour l'enregistrer en .eml : le mail est vérifié (même conversation),
  // 25 Mo au plus, taille lue avant le contenu quand Outlook la donne.
  const OWA_MIME_MAX = 25 * 1024 * 1024;
  const owaBase64 = (buffer) => {
    const bytes = new Uint8Array(buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const owaMime = async ({ id = "", conversationId = "" } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    if (!owaMid.test(mid) || !owaConv.test(conv)) return { ok: false, reason: "error", error: "mail illisible" };
    const target = `${OWA_REST}/messages/${encodeURIComponent(mid)}`;
    if (!credsFor(location.origin + target)) return OWA_NO_TOKEN;
    const seen = await signedGet(`${target}?$select=Id,ConversationId,Subject`, { readBody: true });
    if (!seen || seen.status !== 200 || !seen.json) return owaFailure(seen, "mail introuvable");
    if (String(seen.json.ConversationId || "") !== conv) return { ok: false, reason: "error", error: "ce mail n'est plus dans cette conversation" };
    const url = `${location.origin}${target}/$value`;
    const c = credsFor(url);
    const headers = { Accept: "message/rfc822, text/plain, */*" };
    if (c && c.authorization) headers.Authorization = c.authorization;
    if (c && c.anchor) headers["X-AnchorMailbox"] = c.anchor;
    let res;
    try {
      res = await fetch(url, { method: "GET", credentials: "include", cache: "no-store", headers });
    } catch {
      return { ok: false, reason: "error", error: "mail non lu : échec réseau" };
    }
    if (!res || !res.ok) return owaFailure({ status: (res && res.status) || 0 }, "mail non lu");
    const announced = Number(res.headers && res.headers.get && res.headers.get("content-length"));
    if (Number.isFinite(announced) && announced > OWA_MIME_MAX) return { ok: false, reason: "error", error: "mail trop lourd pour Trame : enregistre-le depuis Outlook" };
    let buffer;
    try {
      buffer = await res.arrayBuffer();
    } catch {
      return { ok: false, reason: "error", error: "mail non lu : contenu illisible" };
    }
    if (!buffer || !buffer.byteLength) return { ok: false, reason: "error", error: "mail non lu : Outlook n'a rien rendu" };
    if (buffer.byteLength > OWA_MIME_MAX) return { ok: false, reason: "error", error: "mail trop lourd pour Trame : enregistre-le depuis Outlook" };
    return { ok: true, subject: owaCut(seen.json.Subject, 200), size: buffer.byteLength, data: owaBase64(buffer) };
  };

  // --- Photos des personnes (voie B) ------------------------------------------------------------
  // La photo de profil d'une adresse (expéditeur, destinataire, moi), telle qu'Outlook web l'affiche :
  // l'API REST d'Outlook signée avec son jeton, sinon le service photo d'OWA (session de la page).
  // Rien que des images JPEG ou PNG de 200 Ko au plus, rendues en data URL. Une adresse sans photo
  // (404) vaut null ; une lecture ratée n'est pas rendue (le moteur réessaiera plus tard).
  const OWA_PHOTO_MAX = 200 * 1024;
  const owaImage = async (path, signed) => {
    const url = location.origin + path;
    const c = signed ? credsFor(url) : null;
    if (signed && !(c && c.authorization)) return { status: 0 };
    const headers = { Accept: "image/jpeg, image/png" };
    if (c && c.authorization) headers.Authorization = c.authorization;
    if (c && c.anchor) headers["X-AnchorMailbox"] = c.anchor;
    let res;
    try {
      res = await readFetch(url, { method: "GET", credentials: "include", cache: "no-store", headers });
    } catch {
      return { status: 0 };
    }
    const status = res.status || 0;
    if (status !== 200) return { status };
    const type = String((res.headers && res.headers.get && res.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase();
    if (type !== "image/jpeg" && type !== "image/png") return { status, none: true };
    let bytes;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      return { status: 0 };
    }
    if (!bytes.length || bytes.length > OWA_PHOTO_MAX) return { status, none: true };
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { status, url: `data:${type};base64,${btoa(bin)}` };
  };
  const owaPhoto = async (address, mine) => {
    const rest = mine ? `${OWA_REST}/photos('64x64')/$value` : `/api/beta/Users('${encodeURIComponent(address)}')/photos('64x64')/$value`;
    const first = await calmly(() => owaImage(rest, true));
    if (first.url) return first.url;
    if (first.status === 404 || first.none) return null;
    const svc = await calmly(() => owaImage(`/owa/service.svc/userphoto?email=${encodeURIComponent(address)}&UA=0&size=HR64x64`, false));
    if (svc.url) return svc.url;
    if (svc.status === 404 || svc.none) return null;
    return undefined;
  };
  const owaPhotos = async ({ addresses = [] } = {}) => {
    if (!credsFor(location.origin + OWA_REST)) return OWA_NO_TOKEN;
    const me = (await owaMe()).address.toLowerCase();
    const want = [...new Set((Array.isArray(addresses) ? addresses : []).map((a) => String(a || "").trim().toLowerCase()))]
      .filter((a) => OWA_ADDRESS.test(a))
      .slice(0, 40);
    const photos = {};
    for (let i = 0; i < want.length; i += 4)
      await Promise.all(
        want.slice(i, i + 4).map(async (a) => {
          const got = await owaPhoto(a, Boolean(me) && a === me);
          if (got !== undefined) photos[a] = got;
        })
      );
    return { ok: true, photos };
  };

  // Auto-test de la lecture voie B : lit la boîte et un fil, et n'en rend que la STRUCTURE
  // (statuts, nombres, présence de champs en booléens) pour confirmer le mapping sur de vrais
  // mails, sans qu'aucune valeur ne sorte. Déclenché par Trame.
  window.__trameOutlookSelftest = async () => {
    if (!OUTLOOK_PAGE.test(location.hostname)) return;
    const out = { me: false, can_send: false, list: null, thread: null };
    try {
      const me = await owaMe();
      out.me = Boolean(me.address);
      // Le droit d'envoyer, en booléen : dit si « Envoyer » sera proposé en voie B.
      out.can_send = owaCanSend();
      const list = await owaList({ top: 10 });
      if (!list.ok) out.list = { ok: false, reason: list.reason, status: list.status || 0 };
      else {
        const first = list.messages[0];
        out.list = {
          ok: true,
          count: list.messages.length,
          first_fields: first ? { id: Boolean(first.id), subject: Boolean(first.subject), from_address: Boolean(first.from.address),
            received: Boolean(first.received), sensitivity: first.sensitivity !== "unknown" } : null,
          unknown_sensitivity: list.messages.filter((x) => x.sensitivity === "unknown").length,
        };
        if (first && first.conversation_id) {
          const th = await owaThread({ conversationId: first.conversation_id });
          out.thread = th.ok ? { ok: true, count: th.messages.length, any_body: th.messages.some((x) => Boolean(x.body)), truncated: th.truncated }
            : { ok: false, reason: th.reason };
        }
      }
    } catch (e) {
      out.error = String((e && e.message) || e).slice(0, 120);
    }
    try {
      const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
      if (inv) {
        const p = inv("outlook_bridge_reply", { payload: { kind: "selftest", at: Date.now(), result: out } });
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch {}
    return out;
  };
  // --- Recherche dans les mails (voie B), pour répondre sur Teams avec ce que disent les mails ---
  // Toute la boîte (reçus, envoyés, archivés) par $search, au plus 15 résultats (50 sans lire de texte : la recherche de la section Mails), brouillons
  // écartés. Le texte propre (UniqueBody, sans la citation) n'est lu que pour les `bodies`
  // premiers mails ouverts : ni confidentiel, ni privé, ni de sensibilité inconnue. Lecture seule.
  const owaSearchTerms = (q) => owaCut(String(q == null ? "" : q).replace(/["\\]/g, " "), 200);
  const owaSearch = async ({ query = "", top = 10, bodies = 4 } = {}) => {
    const q = owaSearchTerms(query);
    if (!q) return { ok: false, reason: "error", error: "recherche vide" };
    const k = Math.max(0, Math.min(6, Math.floor(Number(bodies)) || 0));
    const n = Math.max(1, Math.min(k ? 15 : 50, Math.floor(Number(top)) || 10));
    const pathFor = (expand) => `${OWA_REST}/messages?$search=${encodeURIComponent(`"${q}"`)}&$select=${OWA_FIELDS}${expand ? OWA_EXPAND : ""}&$top=${n}`;
    if (!credsFor(location.origin + pathFor(true))) return OWA_NO_TOKEN;
    let r = await signedGet(pathFor(true), { readBody: true });
    // $search avec $expand refusé (400) : relu sans la sensibilité, qui devient « unknown » (secret).
    let blind = false;
    if (r && r.status === 400) {
      blind = true;
      r = await signedGet(pathFor(false), { readBody: true });
    }
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.value)) return owaFailure(r, "recherche dans les mails impossible");
    const messages = r.json.value
      .filter((m) => m && typeof m === "object" && m.IsDraft !== true)
      .map((m) => ({ ...owaItem(m), ...(blind ? { sensitivity: "unknown" } : {}) }));
    const open = messages.filter((m) => (m.sensitivity === "normal" || m.sensitivity === "personal") && owaMid.test(m.id)).slice(0, k);
    await Promise.all(
      open.map(async (m) => {
        const b = await signedGet(`${OWA_REST}/messages/${encodeURIComponent(m.id)}?$select=UniqueBody`, {
          readBody: true,
          headers: { Prefer: 'outlook.body-content-type="text"' },
        });
        const c = b && b.status === 200 && b.json && b.json.UniqueBody;
        if (c && String(c.ContentType || "").toLowerCase() !== "html") m.body = owaText(c.Content).slice(0, 6000);
      })
    );
    return { ok: true, messages, me: await owaMe() };
  };
  // Les ops de la voie B, pour le moteur : lecture, pièces jointes reçues, photos des personnes, et les gestes (lu / non lu, indicateur, archiver, supprimer, brouillon, envoi, transfert).
  // --- Vider un dossier (voie B) ----------------------------------------------------------------
  // Demandé par l'utilisateur, après une confirmation qui lui a montré le nombre de mails :
  //   junkemail    : chaque mail part dans Éléments supprimés (move, comme « supprimer ») ;
  //   deleteditems : chaque mail est effacé (DELETE), comme « Vider » dans Outlook : il passe dans
  //                  les éléments récupérables d'Outlook le temps de la rétention. SEULE exception
  //                  à « jamais de DELETE », et seulement sur Éléments supprimés.
  // `limit` : au plus le nombre confirmé (un mail arrivé depuis la confirmation reste). `budgetMs` :
  // la page rend la main à temps ; le moteur relance tant qu'il reste et que ça avance.
  // Rend ce qui est fait et ce qui reste, relu sur le dossier après coup.
  const OWA_EMPTY = { junkemail: "move", deleteditems: "delete" };
  const owaEmpty = async ({ folder = "", limit = 0, budgetMs = 100000 } = {}) => {
    const f = String(folder || "");
    const how = OWA_EMPTY[f];
    if (!how) return { ok: false, reason: "error", error: "seuls Indésirables et Éléments supprimés se vident" };
    const max = Math.floor(Number(limit));
    if (!Number.isInteger(max) || max < 1 || max > 100000) return { ok: false, reason: "error", error: "nombre de mails à vider illisible : rien n'a été fait" };
    const end = Date.now() + Math.max(1000, Math.min(120000, Number(budgetMs) || 100000));
    const list = `${OWA_REST}/mailFolders/${f}/messages?$select=Id&$top=50`;
    if (!credsFor(location.origin + list)) return OWA_NO_TOKEN;
    let dest = "";
    if (how === "move") {
      const trash = await signedGet(`${OWA_REST}/mailFolders/deleteditems?$select=Id`, { readBody: true });
      dest = String((trash && trash.status === 200 && trash.json && trash.json.Id) || "");
      if (!dest) return owaFailure(trash, "dossier Éléments supprimés introuvable");
    }
    let done = 0;
    let failed = 0;
    let lastError = null;
    while (done < max && Date.now() < end) {
      const page = await signedGet(list, { readBody: true });
      const rows = page && page.status === 200 && page.json && Array.isArray(page.json.value) ? page.json.value : null;
      if (!rows) {
        if (!done) return owaFailure(page, "dossier illisible : rien n'a été vidé");
        break;
      }
      const ids = rows.map((m) => String((m && m.Id) || "")).filter((id) => owaMid.test(id)).slice(0, max - done);
      if (!ids.length) break;
      let moved = 0;
      // Quatre à la fois : assez pour avancer, sans faire refuser la boîte (429).
      for (let i = 0; i < ids.length && Date.now() < end; i += 4) {
        const results = await Promise.all(ids.slice(i, i + 4).map((id) => {
          const target = `${OWA_REST}/messages/${encodeURIComponent(id)}`;
          return how === "move" ? signedWrite(`${target}/move`, "POST", { DestinationId: dest }) : signedWrite(target, "DELETE", null);
        }));
        for (const r of results) {
          if (owaOk(r)) moved += 1;
          else {
            failed += 1;
            lastError = r;
          }
        }
      }
      done += moved;
      // Rien n'a bougé sur cette page : on s'arrête plutôt que de relire les mêmes refus.
      if (!moved) break;
    }
    const after = await signedGet(`${OWA_REST}/mailFolders/${f}?$select=TotalItemCount`, { readBody: true });
    const remaining = after && after.status === 200 && after.json && Number.isInteger(after.json.TotalItemCount) ? after.json.TotalItemCount : null;
    if (!done && failed) return owaFailure(lastError, how === "move" ? "Indésirables non vidé" : "Éléments supprimés non vidé");
    return { ok: true, done, failed, remaining };
  };
  window.__trameOutlookOps = { maillist: owaList, mailfolders: owaFolders, mailfiles: owaFiles, mailcount: owaMailCount, mailthread: owaThread, mailsearch: owaSearch, mailready: owaReady, mailme: owaMe, mailgesture: owaGesture, maildraft: owaDraft, maildraftattachment: owaDraftAttachment, mailempty: owaEmpty, calendarprepare: owaCalendarPrepare, calendarapply: owaCalendarApply, calendarrespond: owaCalendarRespond, calendarcreate: owaCalendarCreate, calendarcategories: owaCalendarCategories, calendarmetadata: owaCalendarMetadata, calendareventbody: owaCalendarEventBody, calendarschedule: owaCalendarSchedule, calendarupdate: owaCalendarUpdate, calendarcancel: owaCalendarCancel, mailattachment: owaAttachment, mailanalysisfiles: owaAnalysisFiles, mailmime: owaMime, mailphotos: owaPhotos };
  // Le moteur envoie une op mail (via l'interface puis outlook_web_run) ; on l'exécute et on
  // rend son résultat. Une op inconnue échoue proprement.
  window.__trameOutlookRun = async (cmd) => {
    const reply = (ok, result, error) => {
      try {
        const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
        if (inv) {
          const p = inv("outlook_bridge_reply", { payload: { kind: "op", id: cmd && cmd.id, ok, result, error } });
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
      } catch {}
    };
    if (!OUTLOOK_PAGE.test(location.hostname)) return reply(false, null, "Outlook n'est pas affiché (connexion ?)");
    try {
      const op = cmd && cmd.op;
      const fn = op && window.__trameOutlookOps[op];
      if (typeof fn !== "function") return reply(false, null, "op inconnue : " + String(op));
      const result = await fn(op === "calendarapply" ? { ...cmd.args, deadlineMs: cmd.deadline_ms } : cmd.args || {});
      reply(true, result, null);
    } catch (e) {
      reply(false, null, String((e && e.message) || e));
    }
  };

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
