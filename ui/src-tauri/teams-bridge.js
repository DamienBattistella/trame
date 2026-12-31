(() => {
  // Transcription d'une réunion : Teams l'affiche dans une iframe SharePoint
  // (xplatplugins.aspx, onglet « Transcript » du récapitulatif). Ce script est injecté
  // dans toutes les frames de la fenêtre Teams intégré : dans cette iframe-là seulement,
  // il répond à la page Teams qui l'a ouverte en relisant la transcription affichée.
  // Lecture seule : il fait défiler la liste, ne clique sur rien.
  if (window.top !== window) {
    if (window.__trameFrame || !/(^|\.)sharepoint\.com$/i.test(location.hostname)) return;
    window.__trameFrame = true;
    const TEAMS_ORIGIN = /^https:\/\/(teams\.microsoft\.com|teams\.cloud\.microsoft|[a-z0-9-]+\.teams\.microsoft\.com)$/i;
    // Seulement une iframe posée directement dans Teams (pas une page SharePoint ouverte ailleurs).
    const parentIsTeams = () => {
      const a = location.ancestorOrigins;
      return Boolean(a && a.length === 1 && TEAMS_ORIGIN.test(a[0]));
    };
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const flatText = (s) => (s || "").replace(/[\u2060\u200b]/g, "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const TIME = /^\d{1,2}:\d{2}(:\d{2})?$/;
    // Liste de Stream (Fluent UI, virtualisée) : une cellule `.ms-List-cell` par entrée,
    // avec un en-tête (orateur `itemDisplayName`, horodatage `Header-timestamp-N`,
    // absents d'une suite du même orateur) et le texte (`sub-entry-N`, classe
    // `entryText`). « Transcription démarrée / arrêtée » est une entrée `eventText` :
    // elle est marquée comme événement. Hors de cette forme, on se rabat sur le texte.
    const CELLS = '.ms-List-cell[data-list-index], [role="listitem"]';
    const entryOf = (cell) => {
      const pick = (sel) => flatText(cell.querySelector(sel)?.innerText);
      if (cell.querySelector('[class*="eventText"]') && !cell.querySelector('[class*="entryText"]')) return { event: true };
      let speaker = pick('[class*="itemDisplayName"]');
      let time = pick('[id^="Header-timestamp"]');
      let text = pick('[id^="sub-entry"], [class*="entryText"]');
      if (!speaker && !time && !text) {
        const lines = (cell.innerText || "").split("\n").map(flatText).filter(Boolean);
        const at = lines.findIndex((l) => TIME.test(l));
        if (at >= 0) {
          time = lines[at];
          speaker = at > 0 ? lines[at - 1] : "";
          text = lines.slice(at + 1).join(" ");
        } else text = lines.join(" ");
      }
      return { speaker, time, text };
    };
    // Les cellules de Stream quand elles sont là, sinon les éléments de liste les plus fins.
    const cells = () => {
      const stream = Array.from(document.querySelectorAll(".ms-List-cell[data-list-index]"));
      return stream.length ? stream : Array.from(document.querySelectorAll(CELLS)).filter((c) => !c.querySelector(CELLS));
    };
    const scroller = () => {
      for (let el = cells()[0]; el && el !== document.body; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
      }
      return null;
    };
    const DENIED = /(acc[eè]s refus[eé]|access denied|n.avez pas acc[eè]s|don.t have access|pas l.autorisation d.afficher|not have permission to view)/i;
    const NONE = /(aucune transcription|no transcript|transcription (n.est pas|indisponible)|transcript (is )?(not available|unavailable))/i;
    const waitCells = async (end) => {
      while (!cells().length && Date.now() < end) {
        const txt = document.body?.innerText || "";
        if (DENIED.test(txt)) return "denied";
        if (NONE.test(txt)) return "none";
        await pause(400);
      }
      return cells().length ? "" : "empty";
    };
    // Toute la liste : Stream ne dessine que les entrées visibles. On la parcourt de
    // haut en bas en cumulant par index, puis on remet le défilement où il était.
    const collect = async (budgetMs) => {
      const end = Date.now() + budgetMs;
      const missing = await waitCells(end);
      if (missing) return { ok: false, reason: missing };
      const box = scroller();
      const seen = new Map();
      const add = () =>
        cells().forEach((c, i) => {
          const k = c.getAttribute("data-list-index") ?? `t${i}`;
          if (!seen.has(k)) seen.set(k, entryOf(c));
        });
      const gapsOf = () => {
        const idx = Array.from(seen.keys()).map(Number).filter((n) => Number.isInteger(n));
        return idx.length ? Math.max(...idx) + 1 - idx.length : 0;
      };
      // Un passage de haut en bas. Stream charge la suite par pages en approchant du
      // bas : arrivé en bas, on attend (4 s au plus) que la liste s'allonge avant de
      // conclure qu'elle est finie.
      let bottom = false;
      const sweep = async () => {
        box.scrollTop = 0;
        await pause(300);
        add();
        for (let idle = 0; idle < 8 && Date.now() < end; ) {
          const before = `${seen.size}/${box.scrollHeight}/${box.scrollTop}`;
          box.scrollTop += Math.max(150, box.clientHeight * 0.7);
          await pause(250);
          add();
          const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
          if (before === `${seen.size}/${box.scrollHeight}/${box.scrollTop}` || atBottom) {
            idle += 1;
            if (atBottom) await pause(250);
          } else idle = 0;
          bottom = atBottom;
        }
      };
      const top = box ? box.scrollTop : 0;
      add();
      if (box) {
        await sweep();
        // Un index sauté (rendu trop lent pendant le défilement) : un second passage.
        if (gapsOf() && Date.now() < end) await sweep();
        box.scrollTop = top;
      } else bottom = true;
      const sorted = Array.from(seen.entries()).sort(([a], [b]) => (Number(a) || 0) - (Number(b) || 0));
      const gaps = gapsOf();
      const entries = sorted.map(([, v]) => v).filter((e) => !e.event);
      // Le OneDrive qui sert la transcription est celui de l'organisateur.
      const owner = (location.pathname.match(/^\/personal\/([^/]+)/) || [])[1] || "";
      return { ok: true, entries, gaps, owner, complete: bottom && gaps === 0 && Date.now() < end };
    };
    // Diagnostic : la forme de la page (balises, rôles, longueurs), jamais le texte.
    const probe = () => {
      const tag = (el) => {
        const cls = (typeof el.className === "string" ? el.className : "").split(/\s+/).filter((c) => /[A-Za-z]{4,}/.test(c)).slice(0, 3).join(".");
        return [el.tagName.toLowerCase(), el.id ? `#${el.id.slice(0, 40)}` : "", cls ? `.${cls}` : "",
          el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : "",
          el.getAttribute("data-list-index") ? `[idx=${el.getAttribute("data-list-index")}]` : ""].join("");
      };
      const path = [];
      for (let el = cells()[0]; el && el !== document.body && path.length < 14; el = el.parentElement) path.push(tag(el));
      const sample = cells().slice(0, 6).map((c) =>
        [c, ...c.querySelectorAll("*")].slice(0, 30).map((el) => `${tag(el)} t${(el.innerText || "").length}`));
      const buttons = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"]'))
        .map((b) => flatText(b.getAttribute("aria-label") || b.innerText).slice(0, 40)).filter(Boolean).slice(0, 40);
      return { path: location.pathname.replace(/\/personal\/[^/]+/, "/personal/…").slice(0, 80), cells: cells().length,
        scrollable: Boolean(scroller()), cell_path: path, cell_sample: sample, buttons };
    };
    let busy = false;
    window.addEventListener("message", async (e) => {
      const d = e.data;
      if (!d || d.trame !== "trame-transcript" || typeof d.nonce !== "string") return;
      if (e.source !== window.parent || !TEAMS_ORIGIN.test(e.origin) || !parentIsTeams()) return;
      // Accusé immédiat : la page Teams cesse de répéter sa demande.
      e.source.postMessage({ trame: "trame-transcript-ack", nonce: d.nonce }, e.origin);
      if (busy) return;
      busy = true;
      let result;
      try {
        const budget = Math.min(Number(d.budget_ms) || 60000, 150000);
        if (d.mode === "probe") {
          await waitCells(Date.now() + 20000);
          result = { ok: true, probe: probe() };
        } else result = await collect(budget);
      } catch (err) {
        result = { ok: false, reason: "error", error: String((err && err.message) || err) };
      } finally {
        busy = false;
      }
      e.source.postMessage({ trame: "trame-transcript-result", nonce: d.nonce, ...result }, e.origin);
    });
    return;
  }
  if (window.__trame) return;
  if (!/(^|\.)teams\.(microsoft|cloud\.microsoft)\.com$|^teams\.cloud\.microsoft$/.test(location.hostname)) return;

  // --- Hôtes des API Teams ---------------------------------------------------
  // Les seuls hôtes que le pont appelle (webfetch) et retient (capture) : ceux que le
  // client Teams interroge déjà. Jamais un tiers : l'appel se fait avec les credentials
  // de la page, il ne doit sortir ni vers un autre domaine ni (pour l'auth) vers le moteur.
  const API_HOSTS =
    /(^|\.)(teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com|msg\.teams\.microsoft\.com|asyncgw\.teams\.microsoft\.com|presence\.teams\.microsoft\.com|substrate\.office\.com|graph\.microsoft\.com|outlook\.office365\.com|teams\.events\.data\.microsoft\.com)$/i;
  // GIF animés choisis dans Teams : CDN public de Giphy, demandé SANS credentials ni
  // en-tête (rien de la page ne sort vers ce tiers), comme Teams qui l'affiche par son adresse.
  const GIF_HOSTS = /(^|\.)giphy\.com$/i;
  const gifBlob = async (url) => {
    try {
      const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
      const blob = res.ok ? await res.blob() : null;
      return blob && /^image\//.test(blob.type || "") ? blob : null;
    } catch {
      return null;
    }
  };
  // Hôtes des fichiers joints (liens de partage, téléchargements pré-signés) : `filelink`.
  const FILE_HOSTS = /(^|\.)(sharepoint\.com|onedrive\.live\.com|onedrive\.com|1drv\.ms)$/i;
  // En-têtes d'authentification : on note leur PRÉSENCE, jamais leur valeur, et webfetch
  // refuse de les poser (c'est la page, pas le moteur, qui porte l'auth).
  const AUTH_HEADER = /^(authorization|authentication|cookie|x-skypetoken|x-ms-\S*token|.*[-_]?token|.*bearer.*)$/i;

  // --- Capture réseau en lecture seule --------------------------------------
  // Sert UNIQUEMENT à découvrir quelles API internes Teams appelle et comment. On ne
  // garde que la STRUCTURE : méthode, hôte, gabarit de chemin (segments opaques masqués),
  // type de réponse, statut, et la PRÉSENCE (jamais la valeur) d'en-têtes d'auth. Aucun
  // jeton, cookie, en-tête d'autorisation, paramètre de requête ni corps de message n'est
  // lu ni conservé. Le résumé (structure seule) sort via l'op `diagnose`.
  const apiCapture = (() => {
    const MAX = 150;
    const seen = new Map(); // clé -> { method, host, path, type, status, count, auth, first, last }
    const sockets = new Map(); // clé -> { scheme, host, path, count, first, last } (WebSocket)
    // PRIVÉ À LA PAGE — jamais exposé. Dernier en-tête d'auth que Teams a lui-même posé par
    // hôte d'API, pour resigner un appel `webfetch` vers CE MÊME hôte avec l'auth de la page
    // (le client Teams fait déjà exactement cet appel). Transitoire, en mémoire de la page
    // seulement : jamais renvoyé au moteur, jamais dans `summary`/`diagnose`, jamais journalisé,
    // jamais persisté. Interdiction absolue d'ajouter `creds` à un objet renvoyé.
    const creds = new Map(); // host -> { authorization?, xSkypetoken?, at } (repli par hôte)
    // Les jetons de Teams sont par RESSOURCE (audience), pas par hôte : sur teams.cloud.microsoft,
    // tenantsv2 et me/settings n'ont pas le même bearer. On garde donc aussi l'auth par endpoint
    // EXACT (hôte + chemin) pour resigner avec le bon jeton. Même règle : privé à la page.
    const credsByPath = new Map(); // "host\npathname" -> { authorization?, xSkypetoken?, at }
    const pathKey = (host, pathname) => host + "\n" + pathname;
    // PRIVÉ À LA PAGE. Une URL GET sûre et idempotente que Teams a appelée avec succès (auth),
    // rejouée signée par l'auto-test pour vérifier que la signature en page fonctionne (200 vs
    // 401). Jamais renvoyée au moteur ; seul le STATUT de l'auto-test sort (voir diagnose).
    let probeUrl = "";
    // Endpoints GET sûrs (sans effet, sans id sensible) servant de sonde de signature.
    const SAFE_PROBE = /\/(users\/tenantsv2|usersettings\/|me\/settings\/|sharepoint\/sites\/validSites|v1\.0\/domains)\b/i;
    const tmpl = (path) =>
      (path || "/")
        .split("/")
        .map((seg) =>
          !seg
            ? seg
            : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)
              ? "{guid}"
              : /^(19|8|48):/.test(seg) || /@thread\.|@unq\.gbl|@eu\.teams/.test(seg)
                ? "{thread}"
                : /^\d{6,}$/.test(seg)
                  ? "{n}"
                  : /^[A-Za-z0-9_%.-]{20,}$/.test(seg)
                    ? "{id}"
                    : seg,
        )
        .join("/");
    // Famille de service, pour regrouper la lecture : rien de sensible.
    const service = (host, path) =>
      /msg\.teams/.test(host) ? "chatsvc"
      : /presence\.teams/.test(host) ? "presence"
      : /asyncgw\.teams/.test(host) ? "asyncgw"
      : /substrate\.office/.test(host) ? "substrate"
      : /graph\.microsoft/.test(host) ? "graph"
      : /(^|\.)teams\.(microsoft|cloud\.microsoft|live)/.test(host)
        ? (/\/api\//.test(path) ? "middletier" : "teams")
        : "autre";
    // Noms (jamais valeurs) des en-têtes d'auth présents sur une requête Teams.
    const authNames = (headers) => {
      const out = new Set();
      try {
        const push = (k) => AUTH_HEADER.test(String(k)) && out.add(String(k).toLowerCase());
        if (!headers) return out;
        if (typeof headers.forEach === "function") headers.forEach((_v, k) => push(k));
        else if (Array.isArray(headers)) headers.forEach(([k]) => push(k));
        else Object.keys(headers).forEach(push);
      } catch {}
      return out;
    };
    // Lit la VALEUR d'un en-tête depuis des en-têtes de requête (Headers, tableau, ou objet).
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
    // Échéance (`exp`) et audience (`aud`) d'un bearer JWT, lues DANS la page pour ne pas
    // rejouer un jeton expiré. Rien de la charge ne sort : seule une durée restante, arrondie,
    // apparaît dans le diagnostic. Jeton opaque (non JWT) : { exp: 0 } = échéance inconnue.
    const claimsOf = (authorization) => {
      try {
        const part = String(authorization || "").replace(/^Bearer\s+/i, "").split(".")[1] || "";
        if (!part) return { exp: 0, aud: "", scp: "" };
        const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
        return { exp: Number(json.exp) > 0 ? Number(json.exp) * 1000 : 0, aud: String(json.aud || ""), scp: String(json.scp || "") };
      } catch {
        return { exp: 0, aud: "", scp: "" };
      }
    };
    // Un jeton à moins d'une minute de son échéance est traité comme expiré.
    const SKEW_MS = 60 * 1000;
    const expired = (v) => Boolean(v && v.exp && v.exp - Date.now() <= SKEW_MS);
    const storeCreds = (map, key, authorization, xSkypetoken) => {
      const prev = map.get(key) || {};
      const auth = authorization || prev.authorization || "";
      const claims = auth === prev.authorization && prev.claimed ? prev : { ...claimsOf(auth), claimed: true };
      map.set(key, {
        authorization: auth,
        xSkypetoken: xSkypetoken || prev.xSkypetoken || "",
        at: Date.now(),
        exp: claims.exp || 0,
        aud: claims.aud || "",
        scp: claims.scp || "",
        claimed: true,
      });
    };
    // Retient, PRIVÉ À LA PAGE, l'auth que Teams vient de poser, par hôte ET par endpoint exact,
    // afin de resigner un `webfetch` avec le bon jeton. On ne garde que authorization + x-skypetoken.
    const rememberCreds = (rawUrl, headers) => {
      try {
        let u;
        try {
          u = new URL(String(rawUrl || ""), location.origin);
        } catch {
          return;
        }
        if (!API_HOSTS.test(u.hostname) || !headers) return;
        const authorization = headerValue(headers, "authorization");
        const xSkypetoken = headerValue(headers, "x-skypetoken");
        if (!authorization && !xSkypetoken) return;
        storeCreds(creds, u.hostname, authorization, xSkypetoken);
        if (credsByPath.size >= 80 && !credsByPath.has(pathKey(u.hostname, u.pathname))) {
          let oldestKey, oldest = Infinity;
          for (const [k, v] of credsByPath) if ((v.at || 0) < oldest) ((oldest = v.at || 0), (oldestKey = k));
          if (oldestKey) credsByPath.delete(oldestKey);
        }
        storeCreds(credsByPath, pathKey(u.hostname, u.pathname), authorization, xSkypetoken);
      } catch {}
    };
    // Rendues à `webfetch`/l'auto-test UNIQUEMENT (dans la page). Jamais sérialisées vers le moteur.
    // Priorité au jeton de l'endpoint exact (bonne audience), repli sur le dernier jeton de l'hôte.
    // Un jeton expiré de l'endpoint cède la place à celui, valide, de l'hôte.
    const credsFor = (rawUrl) => {
      try {
        const u = new URL(String(rawUrl || ""), location.origin);
        const byPath = credsByPath.get(pathKey(u.hostname, u.pathname));
        const byHost = creds.get(u.hostname);
        if (byPath && dead(byPath) && byHost && !dead(byHost)) return byHost;
        return byPath || byHost || null;
      } catch {
        return creds.get(String(rawUrl)) || null;
      }
    };
    // Auths valides pour une image du stockage de Teams (asyncgw), la meilleure d'abord : celle de
    // l'hôte demandé, puis celles posées sur une autre région du MÊME service. Teams sert une image
    // depuis la région de son auteur (`de-prod`) et n'a parfois signé que la nôtre (`eu-prod`).
    const ASYNCGW = /(^|\.)asyncgw\.teams\.microsoft\.com$/i;
    const imageCreds = (rawUrl) => {
      const others = Array.from(creds.entries())
        .filter(([host, v]) => ASYNCGW.test(host) && /^Bearer /i.test(v.authorization))
        .map(([, v]) => v)
        .sort((a, b) => (b.at || 0) - (a.at || 0));
      const out = [];
      for (const v of [credsFor(rawUrl), ...others])
        if (v && !dead(v) && !out.some((o) => o.authorization === v.authorization)) out.push(v);
      return out.slice(0, 3);
    };
    // PRIVÉ À LA PAGE. Jetons que le serveur a refusés (401) alors que leur échéance est encore
    // loin (révocation, changement de mot de passe) : traités comme expirés. Par VALEUR : nos
    // propres appels repassent par le hook et reposent le même jeton, ce qui ne le ranime pas ;
    // un jeton différent posé par Teams sert aussitôt. Borné, jamais sérialisé.
    const rejected = [];
    const dead = (v) => expired(v) || Boolean(v && v.authorization && rejected.includes(v.authorization));
    const reject = (rawUrl) => {
      const c = credsFor(rawUrl);
      if (!c || !c.authorization || rejected.includes(c.authorization)) return;
      rejected.push(c.authorization);
      if (rejected.length > 8) rejected.shift();
    };
    // Un bearer encore valide pour cette URL ? (aucune valeur rendue, un booléen)
    const signable = (rawUrl) => {
      const c = credsFor(rawUrl);
      return Boolean(c && c.authorization && !dead(c));
    };
    // Droits (`scp`) du jeton qui SIGNERA cette URL : des noms seulement, jamais le jeton.
    const scopesFor = (rawUrl) => {
      const c = credsFor(rawUrl);
      return c && c.authorization && !dead(c) ? String(c.scp || "").split(/\s+/).filter(Boolean) : [];
    };
    // Bearer d'audience api.spaces.skype.com : celui que Teams pose sur ses appels middletier
    // (`/api/mt/…`). C'est le jeton que `authsvc/v1.0/authz` échange contre le jeton du service
    // de chat. Rendu à `chatsvc` UNIQUEMENT (dans la page), jamais sérialisé vers le moteur.
    // Choix par ÉCHÉANCE, pas par date de capture : nos propres appels repassent par le hook
    // avec le jeton qu'on leur a donné, et un choix « le plus récent » garderait un jeton expiré
    // indéfiniment. Candidats : les appels middletier et l'échange authz que Teams fait lui-même ;
    // un jeton d'audience api.spaces.skype.com passe avant les autres ; un jeton expiré jamais.
    const MT_AUD = /api\.spaces\.skype\.com/i;
    const mtCandidates = () => {
      const out = [];
      for (const [k, v] of credsByPath) {
        const [host, pathname] = k.split("\n");
        if (!v.authorization || !/(^|\.)teams\.(microsoft\.com|cloud\.microsoft)$/i.test(host)) continue;
        if (!/^\/api\/(mt|authsvc)\//.test(pathname)) continue;
        out.push(v);
      }
      return out;
    };
    const rank = (v) => [v.aud && MT_AUD.test(v.aud) ? 1 : v.aud ? 0 : 0.5, v.exp || v.at || 0];
    const better = (a, b) => {
      const [ra, rb] = [rank(a), rank(b)];
      return ra[0] !== rb[0] ? ra[0] > rb[0] : ra[1] > rb[1];
    };
    const mtBest = () => {
      let best = null;
      for (const v of mtCandidates()) if (!expired(v) && (!best || better(v, best))) best = v;
      return best;
    };
    // Dernière fois qu'un appel a voulu le jeton sans en trouver de valide (voir tokenRefresh).
    let wantedAt = 0;
    const mtBearer = () => {
      const best = mtBest();
      if (!best && mtCandidates().length) wantedAt = Date.now();
      return best ? best.authorization : "";
    };
    // État du jeton, pour le diagnostic et la relance : jamais de valeur, une durée arrondie.
    //   none : Teams n'en a pas encore posé ; valid : utilisable ; expired : tous expirés.
    const mtState = () => {
      const best = mtBest();
      if (best) return { state: "valid", expires_in_s: best.exp ? Math.max(0, Math.round((best.exp - Date.now()) / 60000) * 60) : null };
      return { state: mtCandidates().length ? "expired" : "none", expires_in_s: 0 };
    };
    // Droits des jetons que Teams a posés, par audience : l'audience, les droits délégués
    // (`scp`, des noms comme « Mail.Read ») et la durée restante. C'est ce qui dit si le jeton
    // Graph de Teams ouvre aussi la boîte mail. Aucun morceau du jeton : des noms.
    const grants = () => {
      const byAud = new Map();
      for (const v of [...creds.values(), ...credsByPath.values()]) {
        if (!v.authorization || !v.aud) continue;
        const prev = byAud.get(v.aud);
        if (!prev || (v.exp || 0) > (prev.exp || 0)) byAud.set(v.aud, v);
      }
      return Array.from(byAud.entries())
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .slice(0, 20)
        .map(([aud, v]) => ({
          aud: aud.slice(0, 120),
          scopes: Array.from(new Set(String(v.scp || "").split(/\s+/).filter(Boolean))).sort().slice(0, 120),
          state: expired(v) ? "expired" : "valid",
          expires_in_s: v.exp ? Math.max(0, Math.round((v.exp - Date.now()) / 60000) * 60) : null,
        }));
    };
    // Identité du jeton retenu (échéance, longueur) : change quand Teams en pose un nouveau.
    // Sert seulement à lever le frein des réessais authz ; aucun morceau du jeton.
    const mtStamp = () => {
      const best = mtBest();
      return best ? `${best.exp || best.at}:${best.authorization.length}` : "";
    };
    // Base des API middletier de CE locataire (« https://teams.cloud.microsoft/api/mt/part/emea-03/ »),
    // relevée sur les appels que Teams fait lui-même. Pas un secret : un chemin.
    const mtBase = () => {
      let best = null;
      for (const [k, v] of credsByPath) {
        const [host, pathname] = k.split("\n");
        const m = /^(\/api\/mt\/part\/[a-z0-9-]+\/)/i.exec(pathname);
        if (!m || !/(^|\.)teams\.(microsoft\.com|cloud\.microsoft)$/i.test(host)) continue;
        if (!best || (v.at || 0) > best.at) best = { base: `https://${host}${m[1]}`, at: v.at || 0 };
      }
      return best ? best.base : "";
    };
    // Source du credential retenu pour une URL (pour l'auto-test) : "path" | "host" | "none".
    const credsSource = (rawUrl) => {
      try {
        const u = new URL(String(rawUrl || ""), location.origin);
        if (credsByPath.has(pathKey(u.hostname, u.pathname))) return "path";
        if (creds.has(u.hostname)) return "host";
      } catch {}
      return "none";
    };
    const note = (method, rawUrl, status, authSet, contentType) => {
      let u;
      try {
        u = new URL(rawUrl, location.origin);
      } catch {
        return;
      }
      // On ne retient que les API : hôtes de service Teams/Microsoft, et sur l'hôte de la
      // page seulement les chemins d'API (jamais les assets statiques ou la navigation).
      if (!API_HOSTS.test(u.hostname)) return;
      if (u.hostname === location.hostname && !/\/api\/|\/csa\/|\/middletier\//.test(u.pathname)) return;
      const path = tmpl(u.pathname);
      const key = `${(method || "GET").toUpperCase()} ${u.hostname} ${path}`;
      const auth = Array.from(authSet || []);
      const now = Date.now();
      // Retient une sonde de signature : GET authentifié, réussi, sans effet ni id sensible.
      if ((method || "GET").toUpperCase() === "GET" && status === 200 && auth.includes("authorization") && SAFE_PROBE.test(u.pathname)) {
        probeUrl = u.origin + u.pathname + u.search;
      }
      const prev = seen.get(key);
      if (prev) {
        prev.count++;
        prev.last = now;
        prev.status = status || prev.status;
        if ((contentType || "").length) prev.type = contentType;
        for (const a of auth) if (!prev.auth.includes(a)) prev.auth.push(a);
      } else {
        if (seen.size >= MAX) {
          // Évince le plus ancien pour rester borné.
          let oldestKey, oldest = Infinity;
          for (const [k, v] of seen) if (v.last < oldest) ((oldest = v.last), (oldestKey = k));
          if (oldestKey) seen.delete(oldestKey);
        }
        seen.set(key, {
          method: (method || "GET").toUpperCase(),
          service: service(u.hostname, u.pathname),
          host: u.hostname,
          path,
          type: contentType || "",
          status: status || 0,
          count: 1,
          hasQuery: Boolean(u.search),
          auth,
          first: now,
          last: now,
        });
      }
    };
    // Connexion WebSocket ouverte par la page (ex. trouter, le canal de push : il prévient,
    // les messages sont relus en REST depuis un Web Worker). On ne retient que l'URL
    // de connexion (hôte + gabarit de chemin masqué) et un compte — jamais une frame, jamais
    // de contenu. Sert à repérer le service de chat/présence.
    const noteSocket = (rawUrl) => {
      let u;
      try {
        u = new URL(rawUrl, location.origin);
      } catch {
        return;
      }
      if (!/^wss?:$/.test(u.protocol)) return;
      const path = tmpl(u.pathname);
      const key = `${u.hostname} ${path}`;
      const now = Date.now();
      const prev = sockets.get(key);
      if (prev) {
        prev.count++;
        prev.last = now;
      } else {
        if (sockets.size >= 40) {
          let oldestKey, oldest = Infinity;
          for (const [k, v] of sockets) if (v.last < oldest) ((oldest = v.last), (oldestKey = k));
          if (oldestKey) sockets.delete(oldestKey);
        }
        sockets.set(key, { scheme: u.protocol.replace(":", ""), host: u.hostname, path, hasQuery: Boolean(u.search), count: 1, first: now, last: now });
      }
    };
    // --- Frames WebSocket : STRUCTURE seulement (découverte du protocole trouter) ---------
    // On n'enregistre JAMAIS le contenu d'une frame : on parse le JSON uniquement pour relever
    // les NOMS de clés (chemins), en masquant les clés dynamiques (id, guid, nombres). Aucune
    // valeur, aucun texte de message. Sert à comprendre comment arrivent messages/présence.
    const frames = new Map(); // "host\ndir\nshape" -> { host, dir, shape, count, minLen, maxLen, last }
    const maskFrameKey = (k) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) ? "{guid}"
      : /^(19|8|48):/.test(k) || /@thread\.|@unq\.gbl/.test(k) ? "{id}"
      : /^\d{3,}$/.test(k) ? "{n}"
      : k.length > 40 ? "{k}"
      : k;
    const shapeOf = (data) => {
      if (typeof data !== "string") return "binary";
      if (data.length > 200000) return "text(large)";
      let obj;
      try {
        obj = JSON.parse(data);
      } catch {
        return "text";
      }
      const keys = new Set();
      const walk = (v, depth, prefix) => {
        if (keys.size > 60 || depth > 3) return;
        if (v && typeof v === "object" && !Array.isArray(v)) {
          for (const k of Object.keys(v)) {
            const p = prefix ? prefix + "." + maskFrameKey(k) : maskFrameKey(k);
            keys.add(p); // NOM de clé seulement, jamais la valeur
            walk(v[k], depth + 1, p);
          }
        } else if (Array.isArray(v) && v.length) {
          walk(v[0], depth + 1, prefix + "[]");
        }
      };
      walk(obj, 0, "");
      return Array.from(keys).sort().join(",").slice(0, 400) || typeof obj;
    };
    const noteFrame = (host, dir, data) => {
      try {
        const len = typeof data === "string" ? data.length : (data && (data.byteLength || data.size)) || 0;
        if (!len && dir === "in") return; // ignore les pings vides
        const shape = shapeOf(data);
        const key = `${host}\n${dir}\n${shape}`;
        const now = Date.now();
        const f = frames.get(key);
        if (f) {
          f.count++;
          f.minLen = Math.min(f.minLen, len);
          f.maxLen = Math.max(f.maxLen, len);
          f.last = now;
        } else {
          if (frames.size >= 80) {
            let oldestKey, oldest = Infinity;
            for (const [k, v] of frames) if (v.last < oldest) ((oldest = v.last), (oldestKey = k));
            if (oldestKey) frames.delete(oldestKey);
          }
          frames.set(key, { host, dir, shape, count: 1, minLen: len, maxLen: len, last: now });
        }
      } catch {}
    };
    const summary = () => {
      const rows = Array.from(seen.values()).sort((a, b) => b.last - a.last);
      const byService = {};
      for (const r of rows) byService[r.service] = (byService[r.service] || 0) + 1;
      const wsRows = Array.from(sockets.values()).sort((a, b) => b.last - a.last);
      const frameRows = Array.from(frames.values()).sort((a, b) => b.last - a.last);
      return {
        count: rows.length,
        byService,
        // Chaque entrée : structure seule, aucune valeur d'auth ni paramètre de requête.
        endpoints: rows.slice(0, 80).map((r) => ({
          method: r.method,
          service: r.service,
          host: r.host,
          path: r.path,
          type: r.type,
          status: r.status,
          count: r.count,
          hasQuery: r.hasQuery,
          auth: r.auth.slice(0, 6), // noms d'en-têtes seulement
        })),
        // WebSockets : URL de connexion seulement (jamais de contenu).
        sockets: wsRows.slice(0, 20).map((s) => ({ scheme: s.scheme, host: s.host, path: s.path, hasQuery: s.hasQuery, count: s.count })),
        // Frames WebSocket : STRUCTURE seulement (noms de clés masqués, sens, taille, compte) ;
        // jamais aucune valeur ni contenu de message.
        frames: frameRows.slice(0, 40).map((f) => ({ host: f.host, dir: f.dir, shape: f.shape, count: f.count, minLen: f.minLen, maxLen: f.maxLen })),
      };
    };
    // credsFor n'est fourni que pour l'usage interne à la page (webfetch). summary ne
    // l'expose jamais ; rememberCreds alimente le cache depuis les hooks.
    // Au démarrage, Teams pose son jeton middletier quelques secondes après le chargement de la
    // page : attendre qu'il arrive (au plus `ms`) plutôt qu'échouer aussitôt. Rendu à la page seulement.
    // Si Teams a déjà posé des jetons et qu'ils sont tous expirés, attendre ne sert à rien : on
    // rend la main aussitôt (la relance, elle, est demandée par mtBearer).
    const whenMtBearer = async (ms = 6000) => {
      const until = Date.now() + ms;
      let b = mtBearer();
      while (!b && !mtCandidates().length && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 200));
        b = mtBearer();
      }
      return b;
    };
    return { note, noteSocket, noteFrame, authNames, rememberCreds, credsFor, imageCreds, signable, reject, scopesFor, credsSource, grants, mtBearer, whenMtBearer, mtState, mtStamp, wanted: () => wantedAt, mtBase, summary, safeProbe: () => probeUrl };
  })();

  // --- Source de jetons MSAL, PRIVÉE À LA PAGE -------------------------------------------
  // Teams web garde ses jetons dans le cache MSAL de la page (`localStorage`) : un jeton d'accès
  // par ressource (audience) et un jeton de renouvellement. La capture des bearers (ci-dessus)
  // n'en voit qu'une partie : Teams fait la plupart de ses appels depuis un Web Worker. Ce
  // module lit ce cache DANS la page et rend un jeton valide pour une ressource : celui du
  // cache s'il est frais, sinon un jeton obtenu en présentant le jeton de renouvellement à
  // login.microsoftonline.com, exactement comme MSAL le fait lui-même dans cette page.
  // Logique portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
  // crates/session/assets/fetch.js (`acquire`) et unseal.js (cache chiffré).
  // RÈGLE ABSOLUE : rien de ce que ce module lit ou obtient ne sort de la page. Jamais renvoyé
  // au moteur, journalisé, persisté ni envoyé à la télémétrie : jeton d'accès, jeton de
  // renouvellement, valeur de cookie, clé de chiffrement, identifiant de compte, identifiant de
  // locataire. `token()` n'est appelé que par le code de ce pont, pour une ressource écrite ici,
  // jamais donnée par le moteur. `probe()` ne rend que des NOMS (audiences, droits) et des
  // ÉTATS (valide ou non, durée restante arrondie, comptes) ; interdiction d'y ajouter une
  // valeur lue dans le cache. L'appel à login.microsoftonline.com part sans cookies
  // (`credentials: "omit"`) ; cet hôte n'est pas dans API_HOSTS, donc la capture réseau n'en
  // retient rien (ni structure, ni en-tête, ni corps).
  /* msal:début */
  const msal = (() => {
    const GRAPH = "https://graph.microsoft.com";
    const LOGIN = "https://login.microsoftonline.com";
    // Un jeton à moins de 5 min de son échéance est renouvelé ; à défaut de renouvellement, un
    // jeton encore valide plus d'une minute sert quand même. Jamais un jeton expiré.
    const MARGIN_MS = 5 * 60 * 1000;
    const MIN_LEFT_MS = 60 * 1000;
    // Audiences dont Trame aura besoin ensuite : la sonde dit pour chacune si un jeton s'obtient.
    const WANTED = [
      "https://api.spaces.skype.com",
      "https://ic3.teams.office.com",
      "https://chatsvcagg.teams.microsoft.com",
      "https://presence.teams.microsoft.com",
      "https://substrate.office.com",
      GRAPH,
    ];
    const OIDC = /^(openid|profile|offline_access|email)$/i;
    const SIGN_IN_KEY = /^tmp\.auth\.v1\..+\.UserAuthState\.UserAuthState$/;
    // PRIVÉ À LA PAGE, en mémoire seulement — jamais exposé, jamais sérialisé.
    const unsealed = new Map(); // nonce -> entrée du cache déchiffrée
    const held = new Map(); // "ressource|droit" -> { token, scopes, expires } (dernier jeton rendu)
    const minted = new Map(); // ressource -> { token, scopes, expires } (obtenu par renouvellement)
    const served = new Map(); // ressource -> échéance du dernier jeton rendu (une date, pas un jeton)
    const brakes = new Map(); // ressource -> { until, n, stamp, error }
    const flights = new Map(); // demandes en cours, pour ne pas renouveler deux fois en parallèle

    // Première ligne d'une erreur, sans identifiant (GUID), adresse ni longue chaîne opaque.
    const clean = (text) =>
      String(text || "")
        .split(/\r?\n/)[0]
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "{guid}")
        .replace(/[^\s@'"<>]+@[^\s@'"<>]+/g, "{adresse}")
        .replace(/[A-Za-z0-9_.~+/=-]{40,}/g, "{…}")
        .slice(0, 200);
    const normalize = (value) => String(value).toLowerCase().replace(/\/\/+(?=[^/]*$)/, "/");
    const covers = (value, name) => value === name || value === name + ".all";
    const baseOf = (resource) => {
      const base = String(resource || "").replace(/\/+$/, "");
      return /^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/i.test(base) ? base : "";
    };
    const bytes = (text) =>
      Uint8Array.from(atob(String(text).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(text).length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    const store = () => {
      try {
        return typeof localStorage !== "undefined" && localStorage ? localStorage : null;
      } catch {
        return null;
      }
    };
    // MSAL.js récent chiffre les entrées de son cache : AES-GCM, clé dérivée (HKDF, SHA-256) de
    // la clé du cookie de session `msal.cache.encryption`, sel = nonce de l'entrée, contexte =
    // l'identifiant d'application présent dans la clé de l'entrée (ou vide). La clé et les
    // entrées ouvertes restent dans la page.
    const unseal = async (sealed) => {
      const opened = [];
      if (!sealed.length || typeof crypto === "undefined" || !crypto.subtle || typeof TextEncoder === "undefined") return opened;
      let sealing = null;
      try {
        const cookie = String(document.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith("msal.cache.encryption="));
        sealing = cookie ? JSON.parse(decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1))) : null;
      } catch {}
      if (!sealing || !sealing.key || !sealing.id) return opened;
      const base = await crypto.subtle.importKey("raw", bytes(sealing.key), "HKDF", false, ["deriveKey"]);
      if (unsealed.size > 500) unsealed.clear();
      for (const [key, entry] of sealed) {
        if (entry.id !== sealing.id) continue;
        if (!unsealed.has(entry.nonce)) {
          const contexts = [...(String(key).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []), ""];
          for (const context of new Set(contexts)) {
            try {
              const derived = await crypto.subtle.deriveKey(
                { name: "HKDF", salt: bytes(entry.nonce), hash: "SHA-256", info: new TextEncoder().encode(context) },
                base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
              const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, derived, bytes(entry.data));
              unsealed.set(entry.nonce, JSON.parse(new TextDecoder().decode(data)));
              break;
            } catch {}
          }
        }
        if (unsealed.has(entry.nonce)) opened.push([key, unsealed.get(entry.nonce)]);
      }
      return opened;
    };
    // Le cache MSAL de la page, relu à chaque demande (Teams le renouvelle en continu).
    const load = async () => {
      const state = { storage: false, entries: [], activeHome: "", plain: 0, sealed: 0, opened: 0, signIn: false };
      const st = store();
      if (!st) return state;
      state.storage = true;
      const sealed = [];
      const take = (key, entry) => {
        if (String(key).endsWith("active-account-filters") && entry.homeAccountId) state.activeHome = String(entry.homeAccountId);
        if (typeof entry.secret === "string" && entry.secret) state.entries.push(entry);
      };
      for (let i = 0; i < st.length; i++) {
        const key = st.key(i) || "";
        const raw = st.getItem(key);
        if (typeof raw !== "string" || raw[0] !== "{" || raw.length > 200000) continue;
        // État de connexion de Teams web : un renouvellement refusé y laisse LoginError ou
        // InteractionRequired, et la page demande de se reconnecter.
        if (SIGN_IN_KEY.test(key) && /"(LoginError|InteractionRequired)"/.test(raw)) state.signIn = true;
        let entry;
        try {
          entry = JSON.parse(raw);
        } catch {
          continue;
        }
        if (!entry || typeof entry !== "object") continue;
        if (entry.id && entry.nonce && entry.data) sealed.push([key, entry]);
        else take(key, entry);
      }
      state.plain = state.entries.length;
      state.sealed = sealed.length;
      try {
        for (const [key, entry] of await unseal(sealed)) {
          if (!entry || typeof entry !== "object") continue;
          take(key, entry);
          state.opened++;
        }
      } catch {}
      return state;
    };
    // Le compte actif de la page, dans son locataire d'origine : jamais un autre compte, jamais
    // un locataire invité.
    const own = (state, entry) => !state.activeHome || entry.homeAccountId === state.activeHome;
    const homeTenant = (entry) => String(entry.homeAccountId || "").split(".")[1] || "";
    const inHome = (entry) => !entry.realm || entry.realm === homeTenant(entry);
    const accessTokens = (state) =>
      state.entries.filter((e) => e.credentialType === "AccessToken" && (!e.tokenType || e.tokenType === "Bearer") && own(state, e) && inHome(e));
    const refreshTokens = (state) => state.entries.filter((e) => e.credentialType === "RefreshToken" && own(state, e));
    const usable = (rt) => !rt.expiresOn || Number(rt.expiresOn) * 1000 > Date.now();
    const scopesOf = (entry) => String(entry.target || "").split(" ").filter(Boolean);
    // Un nom de droit sans adresse (« User.Read ») est un droit Graph.
    const shortName = (s) => /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(s) && !OIDC.test(s);
    // Ces droits accordent-ils `droit` sur `ressource` ? « .default » : n'importe quel droit de
    // la ressource.
    const grantsFor = (base, scope) => {
      const wanted = (base + "/" + scope).toLowerCase();
      const short = String(scope).toLowerCase();
      const under = (name) => normalize(name).startsWith(base.toLowerCase() + "/");
      return (scopes) =>
        scopes.some(
          (s) =>
            (scope === ".default" ? under(s) : covers(normalize(s), wanted)) ||
            (base === GRAPH && (scope === ".default" ? shortName(s) : covers(String(s).toLowerCase(), short))),
        );
    };
    // Le jeton du cache qui accorde le droit et expire le plus tard, valide encore `left` ms.
    const pick = (state, grants, left) => {
      let best = null;
      for (const entry of accessTokens(state)) {
        const expires = Number(entry.expiresOn) * 1000;
        const scopes = scopesOf(entry);
        if (!(expires > Date.now() + left) || !grants(scopes)) continue;
        if (!best || expires > best.expires) best = { token: entry.secret, scopes, expires };
      }
      return best;
    };
    // Empreinte des jetons de renouvellement (nombre, date, longueur) : change quand Teams en
    // obtient un nouveau, ce qui lève le frein. Aucun morceau de jeton.
    const stampOf = (tokens) =>
      `${tokens.length}:${Math.max(0, ...tokens.map((t) => Number(t.lastUpdatedAt || 0)))}:${tokens.reduce((n, t) => n + t.secret.length, 0)}`;
    // Renouvellement : le jeton de renouvellement du compte actif, présenté à
    // login.microsoftonline.com pour `<ressource>/.default`, le plus récent d'abord.
    // Frein : après un renouvellement refusé, pas de nouvel appel avant 30 s (doublé à chaque
    // échec, au plus 10 min) tant que les jetons de renouvellement sont les mêmes.
    const redeem = async (state, base, scope, grants) => {
      const mine = refreshTokens(state);
      const tokens = mine.filter(usable).sort((a, b) => Number(b.lastUpdatedAt || 0) - Number(a.lastUpdatedAt || 0));
      if (!tokens.length) {
        // Teams ne peut plus renouveler la session sans l'utilisateur : le dire comme Microsoft.
        if (mine.length)
          return { refreshError: state.signIn ? "interaction_required : Teams web demande de se reconnecter" : "interaction_required : tous les jetons de renouvellement ont expiré" };
        return { refreshError: "aucun jeton de renouvellement dans le cache MSAL de la page" };
      }
      const stamp = stampOf(tokens);
      const brake = brakes.get(base);
      if (brake && Date.now() < brake.until && brake.stamp === stamp) return { refreshError: brake.error, braked: true };
      let refreshError = null;
      // Un refus net (MFA, session révoquée) est ce qui compte : une erreur suivante ne le remplace pas.
      const refused = () => /invalid_grant|interaction_required/.test(refreshError || "");
      for (const rt of tokens) {
        const tenant = /^[A-Za-z0-9.-]{1,80}$/.test(homeTenant(rt)) ? homeTenant(rt) : "organizations";
        const form = new URLSearchParams({
          client_id: String(rt.clientId || ""),
          grant_type: "refresh_token",
          refresh_token: rt.secret,
          scope: base + "/.default openid profile offline_access",
        });
        try {
          const res = await fetch(`${LOGIN}/${tenant}/oauth2/v2.0/token`, { method: "POST", credentials: "omit", body: form });
          let answer = null;
          try {
            answer = JSON.parse(await res.text());
          } catch {}
          answer = answer && typeof answer === "object" ? answer : {};
          if (!res.ok || typeof answer.access_token !== "string" || !answer.access_token) {
            if (!refused())
              refreshError = res.ok
                ? "réponse de renouvellement illisible"
                : [clean(answer.error) || `HTTP ${res.status}`, clean(answer.error_description)].filter(Boolean).join(" : ");
            continue;
          }
          const scopes = String(answer.scope || "").split(" ").filter(Boolean);
          const got = { token: answer.access_token, scopes, expires: Date.now() + (Number(answer.expires_in) > 0 ? Number(answer.expires_in) : 3600) * 1000 };
          minted.set(base, got);
          if (grants(scopes)) {
            brakes.delete(base);
            return { ...got, source: "refresh" };
          }
          if (!refused()) refreshError = `droit ${clean(scope)} non accordé à Teams web`;
        } catch (err) {
          if (!refused()) refreshError = `échec réseau vers login.microsoftonline.com : ${clean((err && err.message) || err)}`;
        }
      }
      const n = brake && brake.stamp === stamp ? brake.n + 1 : 0;
      const error = refreshError || "renouvellement refusé";
      brakes.set(base, { n, stamp, error, until: Date.now() + Math.min(10 * 60 * 1000, 30 * 1000 * 2 ** n) });
      return { refreshError: error };
    };
    // { token, scopes, expires, source } ou { refreshError }.
    const acquire = async (base, scope, force) => {
      const grants = grantsFor(base, scope);
      const fresh = (t) => Boolean(t && t.expires > Date.now() + MARGIN_MS);
      const alive = (t) => Boolean(t && t.expires > Date.now() + MIN_LEFT_MS);
      const key = base + "|" + scope;
      if (!force) {
        if (fresh(held.get(key))) return { ...held.get(key), source: "memory" };
        const made = minted.get(base);
        if (fresh(made)) {
          if (grants(made.scopes)) return { ...made, source: "memory" };
          // Le jeton tout juste obtenu porte tous les droits accordés : en redemander un ne change rien.
          return { refreshError: `droit ${clean(scope)} non accordé à Teams web` };
        }
      }
      const state = await load();
      const cached = force ? null : pick(state, grants, MARGIN_MS);
      if (cached) return { ...cached, source: "cache" };
      const got = await redeem(state, base, scope, grants);
      if (got.token || force) return got;
      // Renouvellement impossible : un jeton pas encore expiré sert quand même.
      const last = pick(state, grants, MIN_LEFT_MS) || [held.get(key), minted.get(base)].find((t) => alive(t) && grants(t.scopes));
      return last ? { ...last, source: "cache", refreshError: got.refreshError } : got;
    };
    const detail = async (resource, scope, force) => {
      const base = baseOf(resource);
      const name = String(scope || ".default");
      if (!base || !/^[A-Za-z0-9._/-]{1,120}$/.test(name)) return { refreshError: "ressource ou droit invalide" };
      const key = `${base}|${name}|${force ? 1 : 0}`;
      if (!flights.has(key))
        flights.set(
          key,
          acquire(base, name, Boolean(force))
            .then((r) => {
              if (r.token) {
                held.set(`${base}|${name}`, { token: r.token, scopes: r.scopes, expires: r.expires });
                served.set(base, r.expires);
              }
              return r;
            })
            .finally(() => flights.delete(key)),
        );
      return flights.get(key);
    };
    // Un jeton d'accès pour `droit` sur `ressource` (« https://graph.microsoft.com »,
    // « Chat.Read » ; « .default » : n'importe quel droit de la ressource). Rendu à la page
    // UNIQUEMENT. `force` : ignorer le cache et renouveler (jeton refusé par le service).
    // Ne lève jamais : { token: null, refreshError } quand rien ne s'obtient.
    const token = async (resource, scope = ".default", { force = false } = {}) => {
      try {
        const r = await detail(resource, scope, force);
        return r.token ? { token: r.token, refreshError: null } : { token: null, refreshError: r.refreshError || "aucun jeton" };
      } catch (err) {
        return { token: null, refreshError: "source MSAL indisponible" };
      }
    };
    // Le dernier jeton rendu pour cette ressource est-il encore valide ? Un booléen.
    const covered = (resource) => (served.get(baseOf(resource)) || 0) > Date.now() + MIN_LEFT_MS;
    // Identité (échéance seulement) du dernier jeton rendu : change quand il est renouvelé.
    const stamp = (resource) => (covered(resource) ? `msal:${served.get(baseOf(resource))}` : "");

    // --- Sonde : des NOMS et des ÉTATS, jamais une valeur lue dans le cache ---
    const secondsLeft = (expires) => Math.max(0, Math.round((expires - Date.now()) / 60000) * 60);
    // Audience et nom court d'un droit (« https://graph.microsoft.com/User.Read » → Graph, « User.Read »).
    const splitScope = (s) => {
      const m = /^(https:\/\/[a-z0-9.-]{1,120})\/+([A-Za-z0-9._/-]{1,80})$/i.exec(String(s));
      if (m) return [m[1].toLowerCase(), m[2]];
      return shortName(s) ? [GRAPH, String(s)] : null;
    };
    const namesFor = (scopes, aud) =>
      Array.from(new Set(scopes.map(splitScope).filter((p) => p && p[0] === aud).map((p) => p[1]))).sort().slice(0, 60);
    const probe = async ({ mint = false, compact = false } = {}) => {
      try {
        const state = await load();
        const byAud = new Map(); // audience -> { scopes: Set, expires }
        for (const entry of accessTokens(state)) {
          const expires = Number(entry.expiresOn) * 1000 || 0;
          for (const s of scopesOf(entry)) {
            const pair = splitScope(s);
            if (!pair) continue;
            const row = byAud.get(pair[0]) || { scopes: new Set(), expires: 0 };
            row.scopes.add(pair[1]);
            row.expires = Math.max(row.expires, expires);
            byAud.set(pair[0], row);
          }
        }
        const audiences = Array.from(byAud.entries())
          .sort((a, b) => (a[0] < b[0] ? -1 : 1))
          .slice(0, 30)
          .map(([aud, row]) => ({
            aud,
            scopes: Array.from(row.scopes).sort().slice(0, 60),
            valid: row.expires > Date.now(),
            expires_in_s: secondsLeft(row.expires),
          }));
        const mine = refreshTokens(state);
        const refresh = { count: mine.length, valid: mine.filter(usable).length };
        const wanted = await Promise.all(
          WANTED.map(async (aud) => {
            let r;
            if (mint) r = await detail(aud, ".default", false);
            else {
              const grants = grantsFor(aud, ".default");
              const cached = pick(state, grants, MIN_LEFT_MS);
              const kept = [held.get(aud + "|.default"), minted.get(aud)].find((t) => t && t.expires > Date.now() + MIN_LEFT_MS && grants(t.scopes));
              r = cached ? { ...cached, source: "cache" } : kept ? { ...kept, source: "memory" } : { refreshError: "aucun jeton valide en cache" };
            }
            if (!r.token) return { aud, ok: false, error: clean(r.refreshError || "aucun jeton"), refreshable: refresh.valid > 0 };
            const row = { aud, ok: true, source: r.source, expires_in_s: secondsLeft(r.expires) };
            return compact ? row : { ...row, scopes: namesFor(r.scopes, aud) };
          }),
        );
        return {
          ok: true,
          storage: state.storage,
          minted: Boolean(mint),
          // Un compte actif est-il désigné dans le cache ? (jamais lequel)
          account: Boolean(state.activeHome),
          sign_in_required: state.signIn,
          entries: { plain: state.plain, sealed: state.sealed, opened: state.opened },
          refresh,
          audiences: compact ? audiences.length : audiences,
          wanted,
        };
      } catch (err) {
        return { ok: false, error: "cache MSAL illisible" };
      }
    };
    return { token, probe, covered, stamp };
  })();
  /* msal:fin */

  // Un bearer valide pour une audience : celui que Teams a posé (capture), sinon MSAL. La
  // capture reste le premier choix ; MSAL ne sert que lorsqu'elle n'a rien de valide. Toute
  // panne de MSAL ramène au comportement d'avant. Rendu à la page UNIQUEMENT (en-tête
  // `Authorization` d'un appel fait ici), jamais sérialisé vers le moteur.
  //   `wait` : au démarrage, laisser à Teams le temps de poser son jeton (middletier seulement).
  const bearers = (() => {
    const SPACES = "https://api.spaces.skype.com";
    const fromMsal = async (resource, scope) => {
      try {
        const r = await msal.token(resource, scope);
        return r && r.token ? `Bearer ${r.token}` : "";
      } catch {
        return "";
      }
    };
    const forAudience = async (resource, { scope = ".default", wait = 0 } = {}) => {
      const mt = resource === SPACES;
      const captured = mt ? apiCapture.mtBearer() : "";
      if (captured) return captured;
      return (await fromMsal(resource, scope)) || (mt && wait ? apiCapture.whenMtBearer(wait) : "");
    };
    return {
      for: forAudience,
      // Le bearer middletier (audience api.spaces.skype.com) : authz, middletier, présence.
      mt: (wait = 0) => forAudience(SPACES, { wait }),
      // MSAL fournit-il le jeton middletier en ce moment ? (pas de rechargement de la page alors)
      mtCovered: () => msal.covered(SPACES),
      // Identité du jeton middletier en service, pour le frein des réessais authz.
      mtStamp: () => apiCapture.mtStamp() || msal.stamp(SPACES),
    };
  })();

  // --- Temps réel : Trouter, le canal de push de Teams ----------------------------------
  // Teams prévient ses clients par un WebSocket (« Trouter ») : un message est arrivé, quelqu'un
  // écrit, un fil a changé. Trame s'en sert comme d'un INDICE, jamais comme d'une source : un
  // indice ne porte que { sorte, id de conversation, id de message, début / fin de saisie et qui,
  // heure }. Le moteur relit ensuite par sa voie habituelle (`chatlist`, lecture d'un fil) ; la
  // relecture périodique reste le filet de sécurité.
  // Deux sources, comptées séparément (`diagnose` → `trouter`) :
  //   - « tap » : écoute PASSIVE des sockets Trouter que Teams ouvre lui-même dans la fenêtre.
  //     Rien n'est envoyé, acquitté ni modifié : un écouteur de plus sur la socket de Teams ;
  //   - « own » : un client Trouter propre à Trame, ouvert dans la page seulement quand le moteur
  //     le demande (op `chatevents`, `own`), avec un jeton `ic3.teams.office.com` de la source
  //     MSAL et l'hôte donné par `authz`. Il s'enregistre comme le Web Worker de Teams
  //     (`TeamsCDLWebWorker`) : jamais joignable pour un appel, aucun rappel transmis.
  // Garanties du client « own » : il n'envoie JAMAIS `user.activity` (Trame n'influence pas la
  // présence de l'utilisateur) ; seuls partent `user.authenticate`, `ping`, l'accusé de
  // `trouter.message_loss`, la réponse 200 à chaque notification et le battement `2::`.
  // RÈGLE ABSOLUE : ni jeton, ni identifiant de point de terminaison (`epid`), ni adresse de
  // rappel (`surl`), ni contenu de message ne sort de la page. `diag()` ne rend que des états
  // et des comptes ; interdiction d'y ajouter une valeur lue dans une frame.
  // Logique portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
  // crates/chatsvc/assets/trouter.js (client, trames, classement), discover_host.js et
  // crates/chatsvc/src/realtime/host.rs (hôte), event.rs (forme des indices).
  // NON VÉRIFIÉ EN DIRECT : voir docs/teams-web-api.md, § 18.
  /* trouter:début */
  const trouter = (() => {
    const REGISTRAR = "https://teams.cloud.microsoft/registrar/prod/V2/registrations";
    const AUTHZ = "https://teams.microsoft.com/api/authsvc/v1.0/authz";
    const IC3 = "https://ic3.teams.office.com";
    const IC3_SCOPE = "Teams.AccessAsUser.All";
    const UI_VERSION = "1415/26091712213";
    // Enregistrement du Web Worker de Teams : messagerie seulement. Jamais celui des appels
    // (`SkypeSpacesWeb`), qui ferait sonner cette page.
    const REGISTRATION = { appId: "TeamsCDLWebWorker", templateKey: "TeamsCDLWebWorker_2.6" };
    const EPID_KEY = "trame.trouterEpid";
    const PING_MS = 30000;
    const SILENCE_LIMIT_MS = 100000;
    const REREGISTER_MS = 40 * 60 * 1000;
    const CONNECT_TIMEOUT_MS = 20000;
    const MAX_BACKOFF_MS = 30000;
    // Avant la connexion (pas de jeton, pas d'hôte) : réessais plus espacés, 30 s à 10 min.
    const START_BACKOFF_MS = 30000;
    const MAX_START_BACKOFF_MS = 10 * 60 * 1000;
    // Le moteur ne demande plus rien depuis ce délai : le client « own » se désenregistre.
    const IDLE_STOP_MS = 3 * 60 * 1000;
    const MAX_QUEUE = 200;
    const MAX_WAIT_S = 25;
    const MAX_FRAME = 1000000;
    // Le jeton part vers cet hôte : seuls les noms Trouter de Microsoft passent (minuscules,
    // sans port, sans chemin).
    const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.trouter\.teams\.microsoft\.com$/;
    const CONV = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const KINDS = ["new_message", "message_update", "thread_update", "thread_activity", "typing", "read_receipt", "pins_changed", "control", "presence", "other"];
    // Sortes remises au moteur. `presence` et `control` ne sont que comptées.
    const FORWARDED = new Set(["new_message", "message_update", "thread_update", "thread_activity", "typing", "read_receipt", "pins_changed"]);
    // Pris AVANT que le pont n'enveloppe `fetch` et `WebSocket` (capture réseau, plus bas) : les
    // appels de ce module ne sont ni retenus comme jetons de Teams ni vus par l'écoute passive.
    const NativeWS = typeof WebSocket === "function" ? WebSocket : null;
    const nativeFetch = typeof fetch === "function" ? fetch : null;
    const call = (url, init) => (nativeFetch ? nativeFetch.call(globalThis, url, init) : fetch(url, init));
    const later = (fn, ms) => {
      const h = setTimeout(fn, ms);
      if (h && typeof h.unref === "function") h.unref();
      return h;
    };
    const isHost = (host) => typeof host === "string" && host.length <= 120 && HOST.test(host);
    // L'hôte d'une adresse https Trouter, sinon « ».
    const hostOfUrl = (raw, { port = false } = {}) => {
      try {
        const u = new URL(String(raw || ""));
        return u.protocol === "https:" && (port || !u.port) && !u.username && !u.password && isHost(u.hostname) ? u.hostname : "";
      } catch {
        return "";
      }
    };

    // --- Trames (même cadrage que socket.io 0.9 : « type:id:point:données ») ---------------
    const parseFrame = (data) => {
      if (typeof data !== "string" || data.length > MAX_FRAME) return null;
      const m = /^(\d):([^:]*):([^:]*)(?::([\s\S]*))?$/.exec(data);
      return m ? { type: m[1], data: m[4] || "" } : null;
    };
    const conversationOf = (resource) => {
      const link = (resource && (resource.conversationLink || resource.to || resource.id)) || "";
      const m = /conversations\/([^;\/?]+)/.exec(String(link));
      let raw = m ? m[1] : String(link).split(";")[0];
      try {
        raw = decodeURIComponent(raw);
      } catch {}
      // Les notes à soi-même arrivent sous l'id de leur flux : c'est la conversation « 48:notes ».
      if (raw.startsWith("19:teamsstream_notes_")) raw = "48:notes";
      return CONV.test(raw) ? raw : "";
    };
    const classify = (resourceType, messageType) => {
      if (resourceType === "NewMessage") {
        if (/^Control\/(Clear)?Typing/.test(messageType)) return "typing";
        if (messageType === "ThreadActivity/MemberConsumptionHorizonUpdate") return "read_receipt";
        if (messageType === "ThreadActivity/PinnedItemsUpdate") return "pins_changed";
        if (/^ThreadActivity\//.test(messageType)) return "thread_activity";
        return /^Control\//.test(messageType) ? "control" : "new_message";
      }
      if (resourceType === "MessageUpdate") return "message_update";
      if (resourceType === "ThreadUpdate") return "thread_update";
      return "other";
    };
    const pathOf = (request) =>
      String((request && request.url) || "")
        .replace(/^\/v4\/f\/[^/]+\//, "")
        .split("?")[0]
        .replace(/\/+$/, "");
    const bodyOf = (request) => {
      const raw = request && request.body;
      if (raw && typeof raw === "object") return raw;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    // Une notification réduite à un indice : { kind, messaging, conv, mid?, typing?, mri?, name? }.
    // Rien d'autre n'est lu du corps (jamais `content`).
    const interpret = (path, body) => {
      if (path === "unifiedPresenceService") return { kind: "presence", messaging: false, conv: "" };
      if (path !== "messaging") return { kind: "other", messaging: false, conv: "" };
      const resource = body && typeof body === "object" && body.resource && typeof body.resource === "object" ? body.resource : null;
      // Notification de messagerie illisible (autre forme, corps compressé) : un indice sans
      // conversation, pour que le moteur relise quand même la liste.
      if (!resource) return { kind: "other", messaging: true, conv: "" };
      const messageType = String(resource.messagetype || "");
      const kind = classify(String(body.resourceType || ""), messageType);
      const out = { kind, messaging: true, conv: conversationOf(resource) };
      if ((kind === "new_message" || kind === "message_update") && /^\d{1,20}$/.test(String(resource.id || ""))) out.mid = String(resource.id);
      if (kind === "typing") {
        const sender = /\/contacts\/(8:orgid:[0-9a-f-]{1,64})\/?$/i.exec(String(resource.from || ""));
        out.typing = /^Control\/ClearTyping/.test(messageType) ? "clear" : "start";
        if (sender) out.mri = sender[1].toLowerCase();
        if (typeof resource.imdisplayname === "string") out.name = resource.imdisplayname.replace(/\s+/g, " ").trim().slice(0, 80);
      }
      return out;
    };

    // --- File des indices, remise au moteur par l'op `chatevents` ---------------------------
    // Bornée, et regroupée par conversation et par sorte : dix messages dans une conversation
    // entre deux relevés font un seul indice (`n` = 10), le plus récent.
    const sources = () => ({ own: 0, tap: 0 });
    const counts = { own: {}, tap: {} };
    const lastEventAt = sources();
    const losses = sources();
    const queue = new Map();
    const poll = { calls: 0, at: 0, delivered: 0 };
    let dropped = 0;
    let lost = 0;
    let waiter = null;
    // Les deux sources voient la même notification : la seconde est comptée, pas remise.
    const recent = new Map(); // « conversation, sorte, message » -> { source, at }
    const wake = () => {
      const w = waiter;
      if (!w) return;
      waiter = null;
      clearTimeout(w.timer);
      w.resolve();
    };
    const duplicate = (source, hint, at) => {
      if (!hint.mid) return false;
      const key = `${hint.conv}\n${hint.kind}\n${hint.mid}`;
      const prev = recent.get(key);
      if (prev && prev.source !== source && at - prev.at < 5000) return true;
      recent.delete(key);
      recent.set(key, { source, at });
      if (recent.size > 100) recent.delete(recent.keys().next().value);
      return false;
    };
    const notify = (source, path, body) => {
      const hint = interpret(path, body);
      const at = Date.now();
      counts[source][hint.kind] = (counts[source][hint.kind] || 0) + 1;
      lastEventAt[source] = at;
      if (!(FORWARDED.has(hint.kind) || (hint.kind === "other" && hint.messaging))) return;
      // Sans conversation reconnue, seul l'indice « relis la liste » a un sens, et seulement
      // pour ce qui change la liste.
      if (!hint.conv && hint.kind !== "other") {
        if (hint.kind === "typing" || hint.kind === "read_receipt" || hint.kind === "pins_changed") return;
        hint.kind = "other";
        delete hint.mid;
      }
      if (duplicate(source, hint, at)) return;
      const key = `${hint.conv}\n${hint.kind}\n${hint.kind === "typing" ? hint.mri || "" : ""}`;
      const prev = queue.get(key);
      if (prev) queue.delete(key);
      else if (queue.size >= MAX_QUEUE) {
        // File pleine : le plus ancien indice tombe, et le moteur est prévenu (`lost`).
        queue.delete(queue.keys().next().value);
        dropped++;
        lost++;
      }
      const row = { kind: hint.kind, conv: hint.conv, at, n: (prev ? prev.n : 0) + 1, source: prev && prev.source !== source ? "both" : source };
      if (hint.mid) row.mid = hint.mid;
      if (hint.kind === "typing") {
        row.typing = hint.typing;
        if (hint.mri) row.mri = hint.mri;
        if (hint.name) row.name = hint.name;
      }
      queue.set(key, row);
      wake();
    };
    const loss = (source) => {
      losses[source]++;
      lost++;
      wake();
    };

    // --- Source « tap » : les sockets Trouter que Teams ouvre lui-même ----------------------
    const tapState = { seen: 0, open: 0, frames: 0, lastFrameAt: 0, host: "" };
    let creating = false; // une socket du client « own » n'est jamais écoutée comme celle de Teams
    const onTapFrame = (data) => {
      const packet = parseFrame(data);
      if (!packet) return;
      tapState.frames++;
      tapState.lastFrameAt = Date.now();
      if (packet.type === "3") {
        let request;
        try {
          request = JSON.parse(packet.data);
        } catch {
          return;
        }
        notify("tap", pathOf(request), bodyOf(request));
      } else if (packet.type === "5") {
        let event;
        try {
          event = JSON.parse(packet.data);
        } catch {
          return;
        }
        if (event && event.name === "trouter.message_loss") loss("tap");
      }
    };
    const tap = (sock, rawUrl) => {
      if (creating || !sock || typeof sock.addEventListener !== "function") return false;
      let host = "";
      try {
        const u = new URL(String(rawUrl || ""));
        host = u.protocol === "wss:" ? u.hostname : "";
      } catch {}
      if (!isHost(host)) return false;
      tapState.seen++;
      tapState.open++;
      tapState.host = host;
      let closed = false;
      sock.addEventListener("message", (ev) => {
        try {
          onTapFrame(ev && ev.data);
        } catch {}
      });
      sock.addEventListener("close", () => {
        if (closed) return;
        closed = true;
        tapState.open = Math.max(0, tapState.open - 1);
        wake(); // le moteur apprend tout de suite que cette source n'est plus prouvée
      });
      return true;
    };

    // --- Source « own » : le client Trouter de Trame -----------------------------------------
    const client = {
      wanted: false, socket: null, ready: false, phase: "off", error: "", retry: 0, startFailures: 0, reconnects: 0, connects: 0,
      frames: 0, lastFrameAt: 0, openedAt: 0, registered: false, registeredAt: 0, registrar: 0, unregistered: 0, ack: 0,
      host: "", hostSource: "", surl: "", epid: "", token: "", starting: false, timer: null, maintain: null,
    };
    const uuid = () => {
      try {
        return crypto.randomUUID();
      } catch {
        return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => ((Number(c) ^ (Math.random() * 16)) >> (Number(c) / 4)).toString(16));
      }
    };
    // Identifiant de ce point de terminaison, gardé le temps de l'onglet (`sessionStorage`) pour
    // qu'un rechargement de la page réutilise le même enregistrement. Jamais rendu au moteur.
    const epid = () => {
      if (client.epid) return client.epid;
      try {
        const stored = sessionStorage.getItem(EPID_KEY);
        if (stored && /^[0-9a-f-]{36}$/i.test(stored)) return (client.epid = stored);
      } catch {}
      client.epid = uuid();
      try {
        sessionStorage.setItem(EPID_KEY, client.epid);
      } catch {}
      return client.epid;
    };
    // Jeton ic3 de la source MSAL, redemandé à chaque usage (MSAL le garde et le renouvelle).
    // PRIVÉ À LA PAGE : gardé ici seulement pour désenregistrer quand la page se ferme.
    const ic3 = async () => {
      try {
        const r = await msal.token(IC3, IC3_SCOPE);
        client.token = (r && r.token) || "";
      } catch {
        client.token = "";
      }
      return client.token;
    };
    const authHeaders = (token) => ({ Authorization: "Bearer " + token, "X-MS-Migration": "True" });
    // L'hôte Trouter du locataire : `regionGtms.calling_trouterUrl` de `authz` (bearer
    // middletier), sinon celui de la socket que Teams a ouverte lui-même. Jamais un hôte par défaut.
    const discover = async () => {
      if (client.host) return client.host;
      let found = "";
      try {
        const bearer = await bearers.mt();
        if (bearer) {
          const res = await call(AUTHZ, { method: "POST", credentials: "omit", headers: { Authorization: bearer } });
          if (res.ok) {
            const body = JSON.parse(await res.text());
            found = hostOfUrl(body && body.regionGtms && body.regionGtms.calling_trouterUrl);
            if (found) client.hostSource = "authz";
          }
        }
      } catch {}
      if (!found && tapState.host) {
        found = tapState.host;
        client.hostSource = "tap";
      }
      client.host = found;
      return found;
    };
    const send = (socket, text) => {
      if (socket && socket.readyState === 1) socket.send(text);
    };
    // Les seuls événements que ce client émet après l'authentification. `user.activity` n'en
    // fait pas partie et ne doit jamais y entrer.
    const EMITS = new Set(["ping", "trouter.processed_message_loss"]);
    const sendEvent = (socket, name, args) => {
      if (EMITS.has(name)) send(socket, `5:${++client.ack}+::` + JSON.stringify({ name, args }));
    };
    const register = async (surl) => {
      // L'adresse de rappel donnée par Trouter (elle peut porter un port) : jamais hors de Trouter.
      if (surl !== undefined) client.surl = hostOfUrl(surl, { port: true }) ? String(surl) : "";
      if (!client.surl) return 0;
      const token = await ic3();
      if (!token) return 0;
      const body = {
        clientDescription: { appId: REGISTRATION.appId, aesKey: "", languageId: "en-US", platform: "chrome", templateKey: REGISTRATION.templateKey, platformUIVersion: UI_VERSION },
        registrationId: epid(),
        nodeId: "",
        transports: { TROUTER: [{ context: "", path: client.surl, ttl: 3600 }] },
      };
      try {
        const res = await call(REGISTRAR, {
          method: "POST",
          body: JSON.stringify(body),
          headers: { ...authHeaders(token), "Content-Type": "application/json", Accept: "application/json, text/javascript" },
        });
        client.registrar = Number(res.status) || 0;
        if (res.ok) {
          client.registered = true;
          client.registeredAt = Date.now();
        }
        return client.registrar;
      } catch {
        client.registrar = 0;
        return 0;
      }
    };
    const socketUrl = (host) => {
      const info = JSON.stringify({ cv: "2026.36.01.1", ua: "TeamsCDL", hr: "", v: UI_VERSION });
      return `wss://${host}/v4/c?tc=${encodeURIComponent(info)}&timeout=40&epid=${epid()}&ccid=&cor_id=${uuid()}&con_num=${Date.now()}_0`;
    };
    const schedule = (delay) => {
      if (!client.wanted || client.timer) return;
      client.timer = later(() => {
        client.timer = null;
        start().catch(() => {});
      }, delay);
    };
    const scheduleReconnect = () => {
      if (!client.wanted || client.timer) return;
      client.retry++;
      client.reconnects++;
      schedule(Math.min(MAX_BACKOFF_MS, 1000 * 2 ** client.retry));
    };
    const startFailed = (error) => {
      client.error = error;
      client.phase = "waiting";
      client.startFailures++;
      schedule(Math.min(MAX_START_BACKOFF_MS, START_BACKOFF_MS * 2 ** (client.startFailures - 1)));
    };
    const onFrame = async (socket, message) => {
      client.lastFrameAt = Date.now();
      client.frames++;
      const packet = parseFrame(message && message.data);
      if (!packet) return;
      if (packet.type === "1") {
        client.phase = "authenticating";
        const token = await ic3();
        if (client.socket !== socket) return;
        if (!token) {
          client.error = "no_token";
          socket.close();
          return;
        }
        send(socket, "5:::" + JSON.stringify({ name: "user.authenticate", args: [{ headers: { "X-Ms-Test-User": "False", ...authHeaders(token) } }] }));
      } else if (packet.type === "2") {
        send(socket, "2::");
      } else if (packet.type === "5") {
        let event;
        try {
          event = JSON.parse(packet.data);
        } catch {
          return;
        }
        if (!event) return;
        if (event.name === "trouter.connected") {
          client.phase = "registering";
          const status = await register((event.args && event.args[0] && event.args[0].surl) || "");
          if (client.socket !== socket) return;
          if (status >= 200 && status < 300) {
            client.ready = true;
            client.retry = 0;
            client.startFailures = 0;
            client.error = "";
            client.phase = "ready";
            wake();
          } else {
            client.error = client.surl ? "registrar" : "surl";
            socket.close();
          }
        } else if (event.name === "trouter.message_loss") {
          sendEvent(socket, "trouter.processed_message_loss", event.args);
          loss("own");
        }
      } else if (packet.type === "3") {
        let request;
        try {
          request = JSON.parse(packet.data);
        } catch {
          return;
        }
        if (!request) return;
        // Toujours 200, comme le client de référence : aucune notification n'est refusée ni
        // transmise ailleurs (pas de rappel d'appel).
        send(socket, "3:::" + JSON.stringify({ id: request.id, status: 200, headers: {}, body: "" }));
        notify("own", pathOf(request), bodyOf(request));
      }
    };
    const maintain = () => {
      if (!client.wanted) return;
      if (Date.now() - poll.at > IDLE_STOP_MS) {
        stop().catch(() => {});
        return;
      }
      const socket = client.socket;
      if (!socket || socket.readyState !== 1) return;
      if (Date.now() - Math.max(client.lastFrameAt, client.openedAt) > SILENCE_LIMIT_MS) {
        client.error = "silence";
        socket.close();
        return;
      }
      sendEvent(socket, "ping", []);
      if (client.ready && Date.now() - client.registeredAt > REREGISTER_MS) {
        client.registeredAt = Date.now(); // un seul essai par tour, même s'il traîne
        register().then((status) => {
          if (!(status >= 200 && status < 300)) client.error = "registrar";
        }, () => {});
      }
    };
    const connect = (host) => {
      let socket;
      creating = true;
      try {
        socket = new NativeWS(socketUrl(host));
      } catch {
        socket = null;
      } finally {
        creating = false;
      }
      if (!socket) {
        client.error = "socket";
        scheduleReconnect();
        return;
      }
      client.socket = socket;
      client.ready = false;
      client.phase = "connecting";
      client.openedAt = Date.now();
      client.connects++;
      const timer = later(() => {
        if (client.socket === socket && !client.ready) {
          client.error = "connect_timeout";
          socket.close();
        }
      }, CONNECT_TIMEOUT_MS);
      socket.onmessage = (message) => {
        onFrame(socket, message).catch(() => {});
      };
      socket.onerror = () => {};
      socket.onclose = () => {
        clearTimeout(timer);
        if (client.socket !== socket) return;
        client.socket = null;
        client.ready = false;
        client.phase = "waiting";
        if (!client.error) client.error = "closed";
        wake(); // le moteur apprend tout de suite que cette source n'est plus prouvée
        scheduleReconnect();
      };
      if (!client.maintain) {
        client.maintain = setInterval(maintain, PING_MS);
        if (client.maintain && typeof client.maintain.unref === "function") client.maintain.unref();
      }
    };
    const start = async () => {
      if (!client.wanted || client.socket || client.starting) return;
      if (!NativeWS) {
        client.error = "socket";
        return;
      }
      client.starting = true;
      try {
        client.phase = "waiting";
        if (!(await ic3())) return startFailed("no_token");
        const host = await discover();
        if (!host) return startFailed("no_host");
        if (client.wanted && !client.socket) connect(host);
      } finally {
        client.starting = false;
      }
    };
    const unregisterUrl = () => `${REGISTRAR}/${encodeURIComponent(client.epid)}`;
    // Arrêt : la socket est fermée et l'enregistrement retiré du registraire quand c'est possible.
    const stop = async () => {
      client.wanted = false;
      clearTimeout(client.timer);
      client.timer = null;
      if (client.maintain) clearInterval(client.maintain);
      client.maintain = null;
      const socket = client.socket;
      const registered = client.registered;
      client.socket = null;
      client.ready = false;
      client.registered = false;
      client.phase = "off";
      client.retry = 0;
      if (socket) {
        try {
          socket.close();
        } catch {}
      }
      wake();
      if (!registered || !client.epid) return { unregistered: 0 };
      const token = await ic3();
      if (token) {
        try {
          const res = await call(unregisterUrl(), { method: "DELETE", headers: authHeaders(token) });
          client.unregistered = Number(res.status) || 0;
        } catch {}
      }
      try {
        sessionStorage.removeItem(EPID_KEY);
      } catch {}
      client.epid = "";
      return { unregistered: client.unregistered };
    };
    // La page se ferme ou se recharge : dernier essai de désenregistrement, sans attendre.
    try {
      if (typeof addEventListener === "function") {
        addEventListener("pagehide", () => {
          try {
            if (client.registered && client.token && client.epid) call(unregisterUrl(), { method: "DELETE", keepalive: true, headers: authHeaders(client.token) }).catch(() => {});
          } catch {}
        });
      }
    } catch {}
    // Interrupteur du client « own », donné par le moteur à chaque `chatevents`.
    const setOwn = (on) => {
      if (on) {
        if (!client.wanted) {
          client.wanted = true;
          client.retry = 0;
          client.startFailures = 0;
          client.error = "";
        }
        if (!client.socket && !client.timer && !client.starting) start().catch(() => {});
      } else if (client.wanted || client.socket) {
        stop().catch(() => {});
      }
    };

    // --- Remise au moteur ---------------------------------------------------------------------
    const age = (at) => (at ? Math.max(0, Date.now() - at) : null);
    // De quoi dire si une source est PROUVÉE vivante : connectée, et une trame vue récemment.
    const liveness = () => ({
      own: { on: client.wanted, ready: client.ready, age_ms: client.ready ? age(client.lastFrameAt) : null },
      tap: { open: tapState.open, age_ms: tapState.open ? age(tapState.lastFrameAt) : null },
    });
    // Op `chatevents` : les indices en attente tout de suite, sinon l'attente du prochain (au
    // plus `wait` secondes). Un seul appel attend à la fois : un nouvel appel libère le précédent.
    const events = async ({ wait = 0, own } = {}) => {
      poll.calls++;
      poll.at = Date.now();
      if (typeof own === "boolean") setOwn(own);
      wake();
      const seconds = Math.max(0, Math.min(MAX_WAIT_S, Number(wait) || 0));
      if (!queue.size && !lost && seconds > 0) {
        await new Promise((resolve) => {
          const w = { resolve, timer: null };
          w.timer = later(() => {
            if (waiter === w) waiter = null;
            resolve();
          }, seconds * 1000);
          waiter = w;
        });
      }
      const rows = Array.from(queue.values());
      queue.clear();
      const missed = lost;
      lost = 0;
      poll.delivered += rows.length;
      return { ok: true, events: rows, lost: missed, state: liveness() };
    };
    const seconds = (at) => (at ? Math.max(0, Math.round((Date.now() - at) / 1000)) : null);
    const kinds = (table) => Object.fromEntries(KINDS.filter((k) => table[k]).map((k) => [k, table[k]]));
    // Diagnostic : états et comptes seulement. Ni jeton, ni `epid`, ni `surl`, ni hôte, ni id de
    // conversation, ni contenu.
    const diag = () => ({
      own: {
        enabled: client.wanted,
        state: client.phase,
        ready: client.ready,
        error: client.error,
        host_source: client.hostSource,
        connects: client.connects,
        reconnects: client.reconnects,
        registrar_status: client.registrar,
        unregister_status: client.unregistered,
        registered_age_s: client.registered ? seconds(client.registeredAt) : null,
        frames: client.frames,
        last_frame_age_s: seconds(client.lastFrameAt),
        last_event_age_s: seconds(lastEventAt.own),
        events: kinds(counts.own),
        losses: losses.own,
      },
      tap: {
        sockets_seen: tapState.seen,
        sockets_open: tapState.open,
        frames: tapState.frames,
        last_frame_age_s: seconds(tapState.lastFrameAt),
        last_event_age_s: seconds(lastEventAt.tap),
        events: kinds(counts.tap),
        losses: losses.tap,
      },
      queue: { size: queue.size, dropped, delivered: poll.delivered },
      poll: { calls: poll.calls, last_age_s: seconds(poll.at), waiting: Boolean(waiter) },
    });
    return { events, diag, tap, stop, parseFrame, classify, interpret, isHost };
  })();
  /* trouter:fin */

  // Pièces jointes par les services (§ 21, bloc « attach » plus bas) : ce que ce bloc emprunte à
  // `chatsvc` (stockage des images, AMS) et à `chatGestures` (citation, mentions, preuve), posé
  // ici par eux. Rien n'en sort vers le moteur. `fetch` est pris AVANT que le pont ne l'enveloppe
  // (capture réseau, plus bas) : ces appels portent un nom de fichier dans leur chemin (Graph) et
  // un jeton du chat en `Authorization` (AMS) ; la capture n'en retient ni structure ni jeton.
  const attachPorts = { ams: null, compose: null, fetch: typeof fetch === "function" ? fetch : null };
  attachPorts.call = (url, init) => (attachPorts.fetch ? attachPorts.fetch.call(globalThis, url, init) : fetch(url, init));

  // --- Service de chat de Teams (chatsvc), appelé DANS la page --------------------------
  // Teams v2 lit et écrit les messages par l'API REST du service de chat
  // (`/v1/users/ME/conversations…`), depuis un Web Worker : le hook fetch/XHR de la fenêtre ne
  // voit pas ces appels. On ouvre notre propre session, comme le client : le bearer middletier
  // (audience api.spaces.skype.com) est échangé par `authsvc/v1.0/authz` contre un jeton du
  // service de chat et l'adresse régionale du service.
  // PRIVÉ À LA PAGE : `session` (jeton du chat, adresse) n'est jamais renvoyé au moteur, jamais
  // journalisé, jamais persisté. Seuls sortent le statut HTTP, la région et le corps métier.
  const chatsvc = (() => {
    const AUTHZ = "https://teams.microsoft.com/api/authsvc/v1.0/authz";
    const RENEW_MS = 5 * 60 * 1000;
    let session = null; // { token, exp, bases: [url…], region } — jamais exposé
    let pending = null;
    // Chemins permis (lecture) : la liste, une conversation, ses messages, un message. Ids
    // encodés par le moteur (encodeURIComponent) ; rien d'autre ne passe.
    // Un id ne peut être ni « . » ni « .. », ni contenir un « / » ou « \ » encodé.
    const PATHS = /^\/v1\/users\/ME\/conversations(\/(?!\.{1,2}(\/|$))(?![^/]*%(2[fF]|5[cC]))[A-Za-z0-9%._~-]+(\/messages(\/\d{1,20})?)?)?$/;
    // Un fil (« thread ») : ses membres, pour nommer un groupe sans sujet comme le fait Teams.
    const THREAD_PATH = /^\/v1\/threads\/(?!\.{1,2}$)(?![^/]*%(2[fF]|5[cC]))[A-Za-z0-9%._~-]+$/;
    // Propriétés de l'utilisateur et brouillons de Teams : lecture seule.
    const USER_PATH = /^\/v1\/users\/ME\/(properties|drafts)$/;
    const QUERY_KEYS = new Set(["view", "pageSize", "startTime", "targetType", "syncState"]);
    // readside (§ 23) : horizons de lecture des membres d'un fil (accusés de lecture) et fenêtre de
    // messages autour d'un repère. Lecture seule ; la fenêtre a SES paramètres, et eux seuls.
    const HORIZONS_PATH = /^\/v1\/threads\/(?!\.{1,2}\/)(?![^/]*%(2[fF]|5[cC]))[A-Za-z0-9%._~-]+\/consumptionhorizons$/;
    const WINDOW_PATH = /^\/v1\/users\/ME\/conversations\/(?!\.{1,2}\/)(?![^/]*%(2[fF]|5[cC]))[A-Za-z0-9%._~-]+\/messages\/epochTimeStamp\/\d{1,20}$/;
    const WINDOW_KEYS = new Set(["pageSize", "direction", "includeMetadata", "locationType"]);
    const WINDOW_DIRECTIONS = new Set(["BIDIRECTIONAL", "BACKWARD", "FORWARD"]);
    const baseOk = (raw) => {
      try {
        const u = new URL(String(raw || ""));
        return u.protocol === "https:" && API_HOSTS.test(u.hostname) ? u.origin + u.pathname.replace(/\/+$/, "") : "";
      } catch {
        return "";
      }
    };
    const open = async () => {
      const bearer = await bearers.mt(6000);
      if (!bearer) {
        const e = new Error(
          apiCapture.mtState().state === "expired"
            ? "jeton Teams expiré, renouvellement demandé à la page"
            : "aucun jeton Teams observé pour l'instant (ouvre une conversation)",
        );
        e.stage = "bearer";
        throw e;
      }
      let res;
      try {
        res = await fetch(AUTHZ, { method: "POST", credentials: "omit", headers: { Authorization: bearer } });
      } catch (err) {
        const e = new Error(`échec réseau vers authsvc : ${String((err && err.message) || err)}`);
        e.stage = "authz";
        throw e;
      }
      let body = null;
      try {
        body = JSON.parse(await res.text());
      } catch {}
      const token = body && body.tokens && body.tokens.skypeToken;
      const gtms = (body && body.regionGtms) || {};
      const bases = [baseOk(gtms.chatService), baseOk(gtms.chatServiceAfd)].filter(Boolean);
      if (!res.ok || !token || !bases.length) {
        const e = new Error(res.ok ? "réponse authsvc incomplète" : `authsvc refusé (HTTP ${res.status})`);
        e.stage = "authz";
        e.status = res.status;
        throw e;
      }
      const ttl = Number(body.tokens.expiresIn) > 0 ? Number(body.tokens.expiresIn) * 1000 : 60 * 60 * 1000;
      session = { token, exp: Date.now() + ttl, bases, region: String(body.region || ""), me: meOf(token) };
      session.ams = amsOrigin(gtms); // stockage des images (§ 21) : jamais renvoyé au moteur
      return session;
    };
    // Identifiant Teams (mri « 8:orgid:… ») de l'utilisateur, lu dans la charge du jeton du chat
    // (champ skypeid). Seul l'identifiant sert, pour reconnaître SES réactions ; le jeton reste ici.
    const meOf = (token) => {
      try {
        const part = String(token).split(".")[1] || "";
        const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
        const id = String(json.skypeid || "");
        return id ? (id.startsWith("8:") ? id : "8:" + id) : "";
      } catch {
        return "";
      }
    };
    // Frein des réessais : après un échec d'ouverture, on ne rappelle pas authsvc avant un délai
    // (30 s, doublé à chaque échec, au plus 10 min) TANT QUE le jeton de Teams est le même.
    // Sans ce frein, chaque lecture rejouait l'échange refusé (des centaines de 401 par heure).
    // Un nouveau jeton posé par Teams lève le frein aussitôt.
    let failure = null; // { until, n, stamp, err }
    const ensure = async (force) => {
      if (!force && session && session.exp - Date.now() > RENEW_MS) return session;
      if (failure && Date.now() < failure.until && failure.stamp === bearers.mtStamp()) throw failure.err;
      if (!pending)
        pending = open()
          .then(
            (s) => ((failure = null), s),
            (err) => {
              const stamp = bearers.mtStamp();
              const n = failure && failure.stamp === stamp ? failure.n + 1 : 0;
              failure = { n, stamp, err, until: Date.now() + Math.min(10 * 60 * 1000, 30 * 1000 * 2 ** n) };
              throw err;
            },
          )
          .finally(() => (pending = null));
      return pending;
    };
    // Lecture (GET, sans effet) : l'adresse régionale du service puis son adresse de secours
    // (chatServiceAfd, donnée par authsvc). On passe à l'autre sur une panne réseau, un 5xx ou un
    // 429 ; celle qui a répondu reste la première essayée ensuite. Un 429 ou un 503 avec
    // Retry-After met les lectures en pause (au plus 2 min) : pas de rafale vers un service saturé.
    let preferred = 0; // index de l'adresse qui a répondu en dernier
    let throttledUntil = 0;
    // Ce qui s'est passé depuis l'ouverture de la page : bascules vers l'autre adresse (avec le
    // statut qui l'a causée), réponses 5xx et 429 reçues. Comptes et statuts seulement.
    const events = { failovers: 0, last_failover: null, server_errors: 0, throttled: 0 };
    const retryAfterMs = (res) => {
      const raw = String((res.headers && res.headers.get && res.headers.get("retry-after")) || "").trim();
      if (!raw) return res.status === 429 ? 10 * 1000 : 0;
      const secs = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
      return Math.max(1000, Math.min(120 * 1000, (Number.isFinite(secs) ? secs : 10) * 1000));
    };
    const send = async (s, method, path, search) => {
      let lastErr = null;
      let lastRes = null;
      const order = s.bases.map((_, i) => (i + preferred) % s.bases.length);
      for (const i of order) {
        try {
          const res = await fetch(s.bases[i] + path + search, {
            method,
            credentials: "omit",
            headers: { Authentication: `skypetoken=${s.token}`, Accept: "application/json" },
          });
          if (res.status >= 500 || res.status === 429) {
            const wait = retryAfterMs(res);
            if (wait) throttledUntil = Math.max(throttledUntil, Date.now() + wait);
            if (res.status === 429) events.throttled++;
            else events.server_errors++;
            lastRes = res; // le service peine à cette adresse : on essaie l'autre
            continue;
          }
          if (i !== order[0]) {
            events.failovers++;
            events.last_failover = { to: i, cause: lastRes ? lastRes.status : "réseau", at: Date.now() };
          }
          preferred = i;
          if (res.ok) throttledUntil = 0;
          return res;
        } catch (err) {
          lastErr = err; // réseau : on essaie l'autre adresse du service
          lastRes = null;
        }
      }
      if (lastRes) return lastRes;
      const e = new Error(`échec réseau vers le service de chat : ${String((lastErr && lastErr.message) || lastErr)}`);
      e.stage = "chatsvc";
      throw e;
    };
    // --- Écritures : une table fermée, UN seul essai (jamais rejoué sur l'autre adresse du
    // service : un envoi en double est pire qu'un envoi incertain) ---
    const CONV = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const MID = /^\d{1,20}$/;
    const WRITES = {
      markread: (c) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/properties`, "?name=consumptionhorizon"],
      react: (c, m) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/${m}/properties`, "?name=emotions"],
      unreact: (c, m) => ["DELETE", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/${m}/properties`, "?name=emotions"],
      delete: (c, m) => ["DELETE", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/${m}`, "?behavior=softDelete"],
      edit: (c, m) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/${m}`, ""],
      send: (c) => ["POST", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages`, ""],
      // Masquer / réafficher une conversation dans la liste de Teams (propriété « hidden »).
      hide: (c) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/properties`, "?name=unpinnedTime"],
      // Notifications coupées / rétablies (propriété « alerts » : "false" coupe, comme Teams).
      mute: (c) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/properties`, "?name=alerts"],
      // Création d'un tête-à-tête (c : son id calculé, jamais mis dans le chemin).
      thread: () => ["POST", "/v1/threads", ""],
      // Enregistrer un message (m : la racine du fil) et transférer des messages (§ 22).
      save: (c, m) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/rcmetadata/${m}`, ""],
      forward: (c) => ["POST", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/forward`, ""],
      // readside (§ 23) : flux d'activité (une notification lue, tout lu) et « en train d'écrire ».
      feedread: (c, m) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages/${m}/properties`, "?name=isread"],
      feedreadall: (c) => ["PUT", `/v1/users/ME/conversations/${encodeURIComponent(c)}/properties`, "?name=consumptionHorizonBookmark"],
      typing: (c) => ["POST", `/v1/users/ME/conversations/${encodeURIComponent(c)}/messages`, ""],
    };
    // Les deux écritures du flux d'activité ne visent que la conversation système du flux ;
    // aucune autre écriture ne peut la viser.
    const FEED = "48:notifications";
    const FEED_WRITES = new Set(["feedread", "feedreadall"]);
    // { ok, status } ; { sent: false } si rien n'est parti (refus avant l'appel) ; { sent: true,
    // unknown: true } si l'appel est parti sans réponse lisible (réseau coupé en route).
    const write = async (kind, conv, mid, body) => {
      if (!WRITES[kind] || !(FEED_WRITES.has(kind) ? conv === FEED : CONV.test(String(conv || ""))) || (mid != null && !MID.test(String(mid))))
        return { ok: false, sent: false, error: "écriture non autorisée" };
      if ((kind === "feedread") !== (FEED_WRITES.has(kind) && mid != null)) return { ok: false, sent: false, error: "écriture non autorisée" };
      let s;
      try {
        s = await ensure(false);
      } catch (err) {
        return { ok: false, sent: false, stage: err.stage || "authz", error: String((err && err.message) || err) };
      }
      const [method, path, search] = WRITES[kind](conv, mid);
      try {
        // Une seule adresse (jamais rejoué) : celle qui a répondu aux dernières lectures.
        const res = await fetch(s.bases[preferred % s.bases.length] + path + search, {
          method,
          credentials: "omit",
          headers: { Authentication: `skypetoken=${s.token}`, Accept: "application/json", "Content-Type": "application/json" },
          body: body == null ? undefined : JSON.stringify(body),
        });
        if (res.status === 401) session = null; // la prochaine opération rouvre la session
        let json = null;
        try {
          const t = await res.text();
          json = t ? JSON.parse(t) : null;
        } catch {}
        return { ok: res.ok, sent: true, status: res.status, json };
      } catch (err) {
        return { ok: false, sent: true, unknown: true, error: `réseau coupé pendant l'appel : ${String((err && err.message) || err)}` };
      }
    };
    // GET sur un chemin permis. Renvoie { ok, status, json } : corps métier seulement.
    const get = async ({ path, query } = {}) => {
      const p = String(path || "");
      const windowed = WINDOW_PATH.test(p);
      if (!PATHS.test(p) && !THREAD_PATH.test(p) && !USER_PATH.test(p) && !HORIZONS_PATH.test(p) && !windowed)
        return { ok: false, stage: "chatsvc", error: "chemin du service de chat non autorisé" };
      if (windowed && !WINDOW_DIRECTIONS.has(String((query || {}).direction || ""))) return { ok: false, stage: "chatsvc", error: "sens de la fenêtre non autorisé" };
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query || {})) if ((windowed ? WINDOW_KEYS : QUERY_KEYS).has(k) && v != null) qs.set(k, String(v));
      const search = qs.toString() ? "?" + qs.toString() : "";
      const wait = throttledUntil - Date.now();
      if (wait > 0)
        return { ok: false, stage: "throttled", status: 429, retry_in_s: Math.ceil(wait / 1000), error: `service de chat saturé : nouvel essai dans ${Math.ceil(wait / 1000)} s` };
      try {
        let s = await ensure(false);
        let res = await send(s, "GET", p, search);
        // Jeton expiré ou révoqué : une seule nouvelle session, puis on rend la main.
        if (res.status === 401) {
          s = await ensure(true);
          res = await send(s, "GET", p, search);
        }
        const out = { ok: res.ok, status: res.status, region: s.region };
        const text = await res.text().catch(() => "");
        if (text.length > 4_000_000) return { ...out, ok: false, error: "réponse trop volumineuse" };
        try {
          out.json = text ? JSON.parse(text) : null;
        } catch {
          out.ok = false;
          out.error = "réponse non JSON";
        }
        if (!res.ok && !out.error) out.error = `service de chat refusé (HTTP ${res.status})`;
        return out;
      } catch (err) {
        return { ok: false, stage: err.stage || "chatsvc", status: err.status || 0, error: String((err && err.message) || err) };
      }
    };
    // Auto-test : une conversation, statut seulement (jamais de corps). Au plus toutes les 5 min.
    let lastTest = null;
    const selftest = async () => {
      if (lastTest && Date.now() - lastTest.at < 5 * 60 * 1000) return lastTest;
      const r = await get({ path: "/v1/users/ME/conversations", query: { view: "msnp24Equivalent", pageSize: 1 } });
      lastTest = { ok: Boolean(r.ok), status: r.status || 0, stage: r.ok ? "ok" : r.stage || "chatsvc", region: r.region || "", at: Date.now() };
      if (!r.ok && r.error) lastTest.error = r.error;
      // L'adresse qui n'est PAS en service est essayée aussi (même lecture minuscule) : la
      // bascule ne se découvre pas le jour d'une panne. Statut seulement.
      if (r.ok && session && session.bases.length > 1) {
        const other = (preferred + 1) % session.bases.length;
        try {
          const res = await fetch(session.bases[other] + "/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=1", {
            credentials: "omit",
            headers: { Authentication: `skypetoken=${session.token}`, Accept: "application/json" },
          });
          lastTest.backup = { index: other, ok: res.ok, status: res.status };
        } catch (err) {
          lastTest.backup = { index: other, ok: false, status: 0, error: "réseau" };
        }
      }
      return lastTest;
    };
    // Image d'un message servie par le stockage de Teams (AMS : *.asm.skype.com, ou asyncgw),
    // demandée DANS la page : jeton du chat pour AMS, auth que Teams a posée pour asyncgw.
    const IMAGE_HOSTS = /(^|\.)(asm\.skype\.com|asyncgw\.teams\.microsoft\.com)$/i;
    const image = async (raw) => {
      let u;
      try {
        u = new URL(String(raw || ""));
      } catch {
        return null;
      }
      if (u.protocol === "https:" && GIF_HOSTS.test(u.hostname)) return gifBlob(u.toString());
      if (u.protocol !== "https:" || !IMAGE_HOSTS.test(u.hostname)) return null;
      const url = u.toString();
      // Le jeton du chat ne passe jamais par le fetch enveloppé du pont : la capture le retiendrait.
      const withChatToken = async () => {
        const s = await ensure(false);
        return attachPorts.call(url, { credentials: "omit", headers: { Authorization: `skype_token ${s.token}` } });
      };
      const tries = /asm\.skype\.com$/i.test(u.hostname)
        ? [withChatToken]
        : [
            ...apiCapture.imageCreds(url).map((c) => () => {
              const headers = {};
              if (c.authorization) headers.Authorization = c.authorization;
              if (c.xSkypetoken) headers["X-Skypetoken"] = c.xSkypetoken;
              return fetch(url, { credentials: "omit", headers });
            }),
            withChatToken,
          ];
      for (const attempt of tries) {
        try {
          const res = await attempt();
          if (res.ok) {
            const blob = await res.blob();
            return blob && /^image\//.test(blob.type || "") ? blob : null;
          }
          // Seul un refus d'auth justifie un autre jeton : une image absente l'est pour tous.
          if (res.status !== 401 && res.status !== 403) return null;
        } catch {}
      }
      return null;
    };
    // --- Stockage des images de Teams (AMS), pour l'envoi d'une image dans un message (§ 21) ---
    // L'adresse vient de la réponse d'authz (`regionGtms.ams`, à défaut `amsV2`) : https, port
    // par défaut, hôte *.asm.skype.com ou *.asyncgw.teams.microsoft.com, rien d'autre. Une table
    // fermée d'appels, UN essai chacun, signés ici avec le jeton du chat (`Authorization:
    // skype_token …`, comme Teams) : le jeton ne sort pas de `chatsvc`.
    // Porté du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
    // crates/chatsvc/assets/ams_upload.js et personal_cookie_fetch.js. NON VÉRIFIÉ EN DIRECT.
    const amsOrigin = (gtms) => {
      for (const raw of [gtms && gtms.ams, gtms && gtms.amsV2]) {
        try {
          const u = new URL(String(raw || ""));
          if (u.protocol === "https:" && !u.port && !u.username && !u.password && IMAGE_HOSTS.test(u.hostname)) return u.origin;
        } catch {}
      }
      return "";
    };
    const AMS_ID = /^[A-Za-z0-9-]{1,200}$/;
    const AMS_CALLS = {
      create: () => ["POST", "/v1/objects"],
      content: (id) => ["PUT", `/v1/objects/${id}/content/imgpsh`],
      remove: (id) => ["DELETE", `/v1/objects/${id}`],
    };
    // { ok, sent, status, json } ; { sent: false } si rien n'est parti ; { sent: true, unknown:
    // true } si l'appel est parti sans réponse lisible.
    const amsCall = async (kind, id, { json, bytes } = {}) => {
      if (!AMS_CALLS[kind] || (kind !== "create" && !AMS_ID.test(String(id || ""))))
        return { ok: false, sent: false, status: 0, error: "appel au stockage d'images non autorisé" };
      let s;
      try {
        s = await ensure(false);
      } catch (err) {
        return { ok: false, sent: false, status: 0, error: String((err && err.message) || err) };
      }
      if (!s.ams) return { ok: false, sent: false, status: 0, error: "adresse du stockage d'images absente de la session Teams" };
      const [method, path] = AMS_CALLS[kind](id);
      const headers = { Authorization: `skype_token ${s.token}`, "x-ms-client-version": "1415/1.0.0.2018090100" };
      if (json) Object.assign(headers, { "Content-Type": "application/json", Accept: "application/json" });
      if (bytes) Object.assign(headers, { "Content-Type": "application/octet-stream", "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` });
      try {
        const res = await attachPorts.call(s.ams + path, { method, credentials: "omit", redirect: "manual", headers, body: json ? JSON.stringify(json) : bytes || undefined });
        if (res.status === 401) session = null; // la prochaine opération rouvre la session
        let body = null;
        try {
          const t = await res.text();
          body = t ? JSON.parse(t) : null;
        } catch {}
        return { ok: Boolean(res.ok), sent: true, status: Number(res.status) || 0, json: body };
      } catch (err) {
        return { ok: false, sent: true, unknown: true, status: 0, error: "réseau coupé pendant l'appel au stockage d'images" };
      }
    };
    // L'origine du stockage (elle figure dans le corps du message envoyé ; « » si inconnue).
    const amsBase = async () => {
      try {
        return (await ensure(false)).ams || "";
      } catch {
        return "";
      }
    };
    attachPorts.ams = { call: amsCall, origin: amsBase };
    // Noms affichés de personnes (mri « 8:orgid:… »), demandés au middletier comme le fait Teams
    // (fetchShortProfile), gardés en mémoire de la page. Sert à nommer les tête-à-tête.
    const names = new Map(); // mri -> displayName
    // Par lots de 100 (la limite de Teams), jusqu'à 500 personnes par appel : une seule demande
    // de 100 laissait sans nom les tête-à-tête au-delà (vu en direct : 87 sur 277). Une personne
    // que Teams ne nomme pas (compte supprimé) n'est pas redemandée avant 30 min.
    const unnamed = new Map(); // mri -> dernière demande sans réponse
    const people = async (mris) => {
      const now = Date.now();
      const all = Array.from(new Set((mris || []).filter((m) => /^8:[A-Za-z0-9:._-]{3,120}$/.test(m) && !names.has(m) && !(now - (unnamed.get(m) || 0) < 30 * 60 * 1000)))).slice(0, 500);
      for (let i = 0; i < all.length; i += 100) await peopleBatch(all.slice(i, i + 100));
      return Object.fromEntries((mris || []).filter((m) => names.has(m)).map((m) => [m, names.get(m)]));
    };
    const peopleBatch = async (want) => {
      const base = apiCapture.mtBase();
      const bearer = want.length && base ? await bearers.mt() : "";
      if (want.length && base && bearer) {
        try {
          const url = `${base}beta/users/fetchShortProfile?isMailAddress=false&enableGuest=true&skypeTeamsInfo=true&canBeSmtpAddress=false&includeIBBarredUsers=true&includeDisabledAccounts=true`;
          const res = await fetch(url, {
            method: "POST",
            credentials: "omit",
            headers: { Authorization: bearer, "Content-Type": "application/json" },
            body: JSON.stringify(want),
          });
          const body = res.ok ? JSON.parse(await res.text()) : null;
          for (const p of (body && body.value) || []) {
            const name = String((p && p.displayName) || "").trim();
            if (p && p.mri && name) names.set(String(p.mri), name);
          }
          if (res.ok) for (const m of want) if (!names.has(m)) unnamed.set(m, Date.now());
        } catch {}
      }
    };
    // Mon identifiant, la session ouverte au besoin (« » si elle ne s'ouvre pas).
    const whoami = async () => {
      try {
        return (await ensure(false)).me || "";
      } catch {
        return "";
      }
    };
    // Écriture d'UNE propriété de l'utilisateur, comme Teams (PUT …/properties?name=…, corps
    // {nom: valeur}) : seule « favorites » (les conversations épinglées) est permise. Un essai.
    const USER_PROPS = new Set(["favorites"]);
    const putUserProperty = async (name, value) => {
      if (!USER_PROPS.has(name) || typeof value !== "string") return { ok: false, sent: false, error: "propriété non autorisée" };
      let s;
      try {
        s = await ensure(false);
      } catch (err) {
        return { ok: false, sent: false, error: String((err && err.message) || err) };
      }
      try {
        const res = await fetch(`${s.bases[preferred % s.bases.length]}/v1/users/ME/properties?name=${encodeURIComponent(name)}`, {
          method: "PUT",
          credentials: "omit",
          headers: { Authentication: `skypetoken=${s.token}`, Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ [name]: value }),
        });
        if (res.status === 401) session = null;
        return { ok: res.ok, sent: true, status: res.status };
      } catch (err) {
        return { ok: false, sent: true, unknown: true, error: `réseau coupé pendant l'appel : ${String((err && err.message) || err)}` };
      }
    };
    // État de l'acheminement, sans rien de secret : adresse en service (0 régionale, 1 secours),
    // nombre d'adresses connues, pause en cours.
    const routing = () => ({
      bases: session ? session.bases.length : 0,
      preferred,
      throttled_s: Math.max(0, Math.ceil((throttledUntil - Date.now()) / 1000)),
      ...events,
    });
    // Équipes et canaux (§ 24) : l'agrégateur de Teams (CSA) reçoit, comme du client Teams, le bearer
    // de SON audience et le jeton du chat. Une seule adresse, en lecture seule, sur l'hôte de Teams
    // donné ; ni le jeton du chat ni le bearer ne sortent dans la réponse.
    const CSA_TEAMS = "/api/v1/teams/users/me?isPrefetch=false&enableMembershipSummary=true";
    const teams = async (origin, bearer) => {
      if (!/^https:\/\/teams\.(cloud\.microsoft|microsoft\.com)$/.test(String(origin || ""))) return { ok: false, status: 0, error: "hôte Teams inconnu" };
      try {
        let res = null;
        // Jeton du chat expiré ou révoqué : une seule nouvelle session.
        for (const force of [false, true]) {
          const s = await ensure(force);
          const region = String(s.region || "").toLowerCase();
          if (!/^[a-z]{2,12}$/.test(region)) return { ok: false, status: 0, error: "région du service Teams inconnue" };
          res = await fetch(`${origin}/api/csa/${region}${CSA_TEAMS}`, {
            method: "GET",
            credentials: "omit",
            headers: { Authorization: bearer, "x-skypetoken": s.token, "x-csendpoint": s.bases[0], Accept: "application/json" },
          });
          if (res.status !== 401) break;
        }
        if (!res.ok) return { ok: false, status: res.status, error: `équipes refusées par Teams (HTTP ${res.status})` };
        try {
          return { ok: true, status: res.status, json: JSON.parse(await res.text()) };
        } catch {
          return { ok: false, status: res.status, error: "réponse non JSON" };
        }
      } catch (err) {
        return { ok: false, stage: err.stage || "csa", status: err.status || 0, error: String((err && err.message) || err) };
      }
    };
    return { get, write, putUserProperty, selftest, image, people, whoami, routing, teams, me: () => (session ? session.me : ""), last: () => lastTest };
  })();

  // Pose les hooks passifs. La capture de STRUCTURE ne retient que les NOMS d'en-têtes d'auth.
  // En plus, et UNIQUEMENT en mémoire de la page, on retient la VALEUR d'auth que Teams pose
  // (authorization/x-skypetoken) pour pouvoir resigner un `webfetch` vers le même hôte : cette
  // valeur ne part jamais vers le moteur (voir `creds`). On renvoie toujours l'objet d'origine.
  const hostOf = (rawUrl) => {
    try {
      return new URL(String(rawUrl || ""), location.origin).hostname;
    } catch {
      return "";
    }
  };
  // Options des brouillons itinérants, lues au passage dans la configuration que Teams charge
  // (config.teams.microsoft.com) : seules ces deux valeurs sont retenues, en mémoire de la page.
  const teamsConfig = (() => {
    const flags = { seen: 0, roamDraftToServerUIConfig: null, enableRoamMessageDraft: null };
    const isConfig = (url) => /^https:\/\/config\.teams\.microsoft\.com\/config\/v1\//.test(String(url || ""));
    const scan = (text) => {
      flags.seen++;
      const ui = /"roamDraftToServerUIConfig"\s*:\s*(\{[^{}]{0,400}\}|true|false|null)/.exec(text);
      if (ui) {
        try {
          const v = JSON.parse(ui[1]);
          flags.roamDraftToServerUIConfig = v && typeof v === "object" ? { enabled: Boolean(v.enabled) } : v;
        } catch {}
      }
      const en = /"enableRoamMessageDraft"\s*:\s*(true|false)/.exec(text);
      if (en) flags.enableRoamMessageDraft = en[1] === "true";
    };
    return { isConfig, scan, flags: () => ({ ...flags }) };
  })();
  (() => {
    try {
      const of = window.fetch;
      if (typeof of === "function" && !of.__trameWrapped) {
        const wrapped = function (input, init) {
          let url = "", method = "GET", authSet;
          try {
            if (typeof Request !== "undefined" && input instanceof Request) {
              url = input.url;
              method = input.method || "GET";
              authSet = apiCapture.authNames(input.headers);
              apiCapture.rememberCreds(url, input.headers);
            } else {
              url = String(input);
            }
            if (init) {
              if (init.method) method = init.method;
              if (init.headers) {
                const h = apiCapture.authNames(init.headers);
                authSet = authSet ? new Set([...authSet, ...h]) : h;
                apiCapture.rememberCreds(url, init.headers);
              }
            }
          } catch {}
          const p = of.apply(this, arguments);
          try {
            p.then(
              (res) => {
                try {
                  apiCapture.note(method, url, res.status, authSet, (res.headers.get("content-type") || "").split(";")[0]);
                  if (res.ok && teamsConfig.isConfig(url)) res.clone().text().then(teamsConfig.scan, () => {});
                } catch {}
              },
              () => {},
            );
          } catch {}
          return p;
        };
        wrapped.__trameWrapped = true;
        window.fetch = wrapped;
      }
      const XP = XMLHttpRequest && XMLHttpRequest.prototype;
      if (XP && !XP.open.__trameWrapped) {
        const oOpen = XP.open, oSend = XP.send, oSet = XP.setRequestHeader;
        const wOpen = function (method, url) {
          this.__trame = { method: method || "GET", url: String(url || ""), auth: new Set(), creds: {} };
          return oOpen.apply(this, arguments);
        };
        wOpen.__trameWrapped = true;
        XP.open = wOpen;
        XP.setRequestHeader = function (name, value) {
          try {
            const n = String(name);
            if (this.__trame && AUTH_HEADER.test(n)) {
              this.__trame.auth.add(n.toLowerCase());
              // Valeur gardée seulement en mémoire de la page, pour resigner le même hôte.
              if (/^(authorization|x-skypetoken)$/i.test(n)) this.__trame.creds[n.toLowerCase()] = value;
            }
          } catch {}
          return oSet.apply(this, arguments);
        };
        XP.send = function () {
          try {
            const meta = this.__trame;
            if (meta) {
              apiCapture.rememberCreds(meta.url, {
                authorization: meta.creds.authorization,
                "x-skypetoken": meta.creds["x-skypetoken"],
              });
              this.addEventListener("loadend", () => {
                try {
                  const ct = (this.getResponseHeader && this.getResponseHeader("content-type") || "").split(";")[0];
                  apiCapture.note(meta.method, meta.url, this.status, meta.auth, ct);
                  if (this.status === 200 && teamsConfig.isConfig(meta.url) && (this.responseType === "" || this.responseType === "text"))
                    teamsConfig.scan(String(this.responseText || ""));
                } catch {}
              });
            }
          } catch {}
          return oSend.apply(this, arguments);
        };
      }
      // WebSocket : on note l'URL de connexion et la STRUCTURE des frames (noms de clés
      // masqués, sens, taille) pour découvrir le protocole trouter. Jamais le contenu d'une
      // frame. On renvoie une vraie WebSocket inchangée (on observe, on ne modifie rien).
      const OWS = window.WebSocket;
      if (typeof OWS === "function" && !OWS.__trameWrapped) {
        const WS = function (url, protocols) {
          let host = "";
          try {
            apiCapture.noteSocket(String(url));
            host = hostOf(String(url));
          } catch {}
          const sock = protocols === undefined ? new OWS(url) : new OWS(url, protocols);
          // Temps réel : écoute passive d'une socket Trouter de Teams (voir `trouter`) ; rien n'est envoyé.
          try {
            trouter.tap(sock, String(url));
          } catch {}
          try {
            const origSend = sock.send;
            sock.send = function (data) {
              try {
                apiCapture.noteFrame(host, "out", data);
              } catch {}
              return origSend.apply(this, arguments);
            };
            // Écoute passive : un listener de plus, qui n'altère ni n'empêche la frame.
            sock.addEventListener("message", (ev) => {
              try {
                apiCapture.noteFrame(host, "in", ev && ev.data);
              } catch {}
            });
          } catch {}
          return sock;
        };
        WS.prototype = OWS.prototype;
        WS.__trameWrapped = true;
        for (const k of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) {
          try {
            WS[k] = OWS[k];
          } catch {}
        }
        window.WebSocket = WS;
      }
    } catch {}
  })();

  const reply = (payload) => window.__TAURI_INTERNALS__.invoke("teams_bridge_reply", { payload });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Lectures en parallèle, au plus `width` à la fois et au plus `perSec` départs par seconde
  // (Teams en tolère 9 ; on reste à 8). Une à une, chaque lecture attendait la précédente :
  // 40 conversations prenaient 15 s. Les résultats gardent l'ordre des entrées ; une erreur
  // d'une lecture devient son résultat (`onError`) sans arrêter les autres.
  const paced = async (items, fn, { width = 4, perSec = 8, onError = (e) => ({ ok: false, error: String((e && e.message) || e) }) } = {}) => {
    const list = Array.from(items || []);
    const out = new Array(list.length);
    const gap = 1000 / perSec;
    let next = 0;
    // Dernier départ réel. Un créneau réservé d'avance laissait un départ réveillé en retard
    // (minuterie chargée) suivi d'un autre à l'heure prévue : deux départs à moins de `gap`.
    let last = -Infinity;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        // Vérifié au réveil, sans attente entre le test et la prise du créneau : deux
        // ouvriers réveillés ensemble partent l'un après l'autre, à `gap` d'écart.
        for (let wait = last + gap - Date.now(); wait > 0; wait = last + gap - Date.now()) await sleep(wait);
        last = Date.now();
        try {
          out[i] = await fn(list[i], i);
        } catch (e) {
          out[i] = onError(e, list[i]);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, width), list.length) }, worker));
    return out;
  };
  const label = (el) => (el?.getAttribute?.("aria-label") || el?.innerText || "").replace(/\s+/g, " ").trim();
  const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const rail = () => document.querySelector('[role="tree"]');
  const items = () => Array.from(rail()?.querySelectorAll('[role="treeitem"]') || []);
  // --- Repères de Teams web dont dépendent les opérations du pont ---
  // [clé, quand le vérifier, sélecteur]. Le contrôle « probe » les cherche sans rien changer :
  //   page   : toujours là une fois Teams affiché ;
  //   chat   : une conversation ouverte ;
  //   thread : des messages affichés dans cette conversation ;
  //   hover  : barre d'actions d'un message, montrée par un survol (aucun clic) ;
  //   unread : une ligne de la liste annoncée « Non lu » ;
  //   menu   : seulement dans un menu ou après un geste. Le contrôle ne les ouvre pas (un
  //            menu ouvert dans la fenêtre cachée gênerait l'opération en cours, et ouvrir
  //            celui de « Marquer comme lu » ou du statut frôle le geste réel) : ils sont
  //            constatés quand l'opération qui s'en sert les cherche (voir seen()).
  // Les sélecteurs vides se vérifient en script (titre de la fenêtre, instance CKEditor,
  // entrée « cet appareil »).
  // Le moteur (backend/teams_check.py) dit ce qui en dépend ; backend/tests/
  // test_teams_landmarks.py les vérifie sur des fragments de la vraie page.
  const LANDMARKS = [
    ["rail", "page", '[role="tree"]'],
    ["rail_item", "page", '[role="tree"] [role="treeitem"]'],
    ["rail_id", "page", '[role="tree"] [role="treeitem"] [id*="19:"]'],
    ["me", "page", '[data-tid="me-control-avatar-trigger"]'],
    ["me_presence", "page", '[data-tid="me-control-avatar-presence"]'],
    ["new_chat", "page", '[data-testid="simple-collab-left-rail-header-new-message-button"], [data-tid="chat-list-new-chat-button"], [data-tid="new-chat-button"], button[aria-label^="Nouveau message"], button[aria-label^="New message"], button[aria-label^="New chat"], button[aria-label^="Nouvelle conversation"]'],
    ["search_input", "page", '#ms-searchux-input, [data-tid="AUTOSUGGEST_INPUT"]'],
    ["chat_app", "page", '[data-tid="app-bar-wrapper"] [data-tid="86fcd49b-61a2-4701-b771-54728cd291fb"], [data-tid="app-bar-wrapper"] [aria-label="Conversation"], [data-tid="app-bar-wrapper"] [aria-label="Chat"]'],
    ["title", "chat", ''],
    ["editor", "chat", '[data-tid="ckeditor"][contenteditable="true"], [data-tid="ckeditor"] [contenteditable="true"]'],
    ["editor_model", "chat", ''],
    ["send", "chat", '[data-tid="sendMessageCommands-send"], [data-tid="newMessageCommands-send"], button[aria-label^="Send"], button[aria-label^="Envoyer"]'],
    ["attach", "chat", '[data-tid="sendMessageCommands-FilePicker"], [data-tid="newMessageCommands-FilePicker"]'],
    ["main_pane", "chat", '[data-tid="message-pane-layout"], [role="main"]'],
    ["messages", "thread", '[data-tid="chat-pane-item"], [role="main"] [role="list"] > [role="listitem"]'],
    ["message_body", "thread", '[data-tid="chat-pane-message"]'],
    ["message_id", "thread", '[id^="content-"]'],
    ["action_bar", "hover", '[data-tid="message-actions-container"]'],
    ["react_like", "hover", '[data-tid="message-actions-like"]'],
    ["react_heart", "hover", '[data-tid="message-actions-heart"]'],
    ["react_laugh", "hover", '[data-tid="message-actions-laugh"]'],
    ["react_surprised", "hover", '[data-tid="message-actions-surprised"]'],
    ["quote", "hover", '[data-tid="message-actions-quoted-reply"], [data-tid="message-actions-more"]'],
    ["unread", "unread", '[data-tid="unread"]'],
    ["me_menu", "menu", '[data-tid="me-control-menu-dialog"]'],
    ["status_entry", "menu", '[data-tid="set-presence-status-menu-item"]'],
    ["status_choice", "menu", '[data-tid="me_control_presence_availability_available"]'],
    ["duration_entry", "menu", '[data-tid="set-availability-duration"]'],
    ["duration_panel", "menu", '[data-tid="me-control-set-availability-update-availability-button"]'],
    ["duration_lists", "menu", '#set-availability-choose-availability-dropdown, #set-availability-clear-availability-after-dropdown'],
    ["expiry_date", "menu", '[data-tid="me-control-set-availability"] input[aria-haspopup="dialog"]'],
    ["expiry_time", "menu", '[data-tid="custom-expiry-time-picker"]'],
    ["note_edit", "menu", '[data-tid="me-control-menu-status-message-edit-button"], [data-tid="me-control-set-status-message-button"], [data-tid="me-control-menu-set-status-message"]'],
    ["read_entry", "menu", '[data-tid="change-read-status-menu-item"]'],
    ["mention_list", "menu", '[data-tid="AutocompletePopup-Mentions"]'],
    ["delete_entry", "menu", '[data-tid="message-actions-delete"]'],
    ["people_picker", "menu", '[data-tid="chat-with"] input[role="combobox"], #people-picker-input, [data-tid="people-picker-search"], [data-tid="people-picker-input"]'],
    ["people_list", "menu", '[data-tid="people-picker-list"] [role="option"]'],
    ["search_tab", "menu", '[data-tid="messages-tab"]'],
    ["attach_menu", "menu", ''],
    ["discard_confirm", "menu", '[data-tid="messagedraft-discard-confirm"]'],
    ["fav_move", "menu", '[data-tid="move-to-menu-item"], [data-testid="move-to-menu-item"]'],
    ["fav_section", "menu", '[data-tid="move-to-sub-menu-item"], [data-testid="move-to-sub-menu-item"]'],
    ["fav_remove", "menu", '[data-tid="remove-item-from-section-menu-item"], [data-testid="remove-item-from-section-menu-item"]'],
  ];
  const LM = Object.fromEntries(LANDMARKS.map(([key, , sel]) => [key, sel]));
  // Ce que les opérations ont constaté en cherchant un repère de menu : vrai trouvé, faux
  // absent. Le contrôle le rapporte au moteur. Rend `ok` pour s'écrire en ligne.
  const marks = {};
  const seen = (key, ok) => {
    marks[key] = { ok: Boolean(ok), at: Date.now() };
    return ok;
  };
  let running = 0;
  // Présence : Teams web ne l'écrit pas dans le texte de la ligne, seulement sur le
  // badge de l'avatar. On remonte les libellés courts trouvés autour de l'avatar ; le
  // moteur ne garde qu'un statut connu (« En réunion », « Available »…), sinon rien.
  const PRESENCE_NODES = '[class*="resence" i], [data-tid*="resence" i], [class*="Avatar" i], [role="img"], svg[aria-label]';
  const presenceOf = (el) => {
    const out = [];
    for (const n of el.querySelectorAll(PRESENCE_NODES)) {
      for (const v of [n.getAttribute("aria-label"), n.getAttribute("title")]) {
        const t = (v || "").replace(/\s+/g, " ").trim();
        if (!t || t.length > 80) continue;
        out.push(t);
        // « Romain CUREAU, Disponible » : le statut est la dernière partie.
        const tail = t.split(/[,–—]/).pop().trim();
        if (tail && tail !== t) out.push(tail);
      }
      if (out.length >= 8) break;
    }
    return out.slice(0, 8);
  };
  // « En train d'écrire » : dans la liste, Teams remplace l'aperçu de la ligne par trois
  // points animés (data-testid typing-indicator), pour toute conversation sauf celle
  // ouverte. Celle-ci l'écrit en toutes lettres sous le fil : « Ana est en train
  // d’écrire… », « Ana and Marc are typing… ».
  const TYPING_ROW = '[data-testid="typing-indicator"]';
  const TYPING_TEXT = /\b(est|sont) en train d.\s?[eé]crire|\b(is|are) typing\b/i;
  const paneTyping = () => {
    // Le fil et la zone de saisie de la conversation ouverte (message-pane-layout depuis
    // que Teams web n'a plus de [role="main"]).
    const main = document.querySelector(LM.main_pane);
    if (!main) return "";
    const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!TYPING_TEXT.test(n.data)) continue;
      const el = n.parentElement;
      // Un message qui contient ces mots n'est pas l'indicateur.
      if (!el || el.closest(MSGS) || el.closest('[contenteditable="true"]') || !visible(el)) continue;
      return flat(el.innerText || n.data).replace(/[.…\s]+$/, "").slice(0, 120);
    }
    return "";
  };
  // Accusé de lecture : l'icône d'état de ton dernier message (« Envoyé », « Vu »,
  // « Sent », « Seen », « Lu par… »). Teams ne la met que sous ton dernier message.
  const SEEN = /^(vu|seen|lu|read)\b/i;
  const statusOf = (el) => {
    const icon = el.querySelector('[id^="read-status-icon-"]');
    const l = (icon?.getAttribute("aria-label") || "").trim();
    return !l ? "" : SEEN.test(l) ? "seen" : "sent";
  };
  const lastStatus = () => {
    const icons = Array.from(document.querySelectorAll(`${MSGS} [id^="read-status-icon-"]`));
    const last = icons[icons.length - 1];
    return last ? statusOf(last.closest(MSGS) || last.parentElement) : "";
  };
  // Section « Favoris » de Teams : un dossier de la liste dont la valeur finit par
  // « ~Favorites », quelle que soit la langue ; ses conversations portent « ~Favorites/ ».
  const FAV_FOLDER = '[role="treeitem"][data-conversation-folder="true"][data-fui-tree-item-value$="~Favorites"]';
  const isFolder = (el) => el.getAttribute("data-conversation-folder") === "true";
  const inFavorites = (el) => (el.getAttribute("data-fui-tree-item-value") || "").includes("~Favorites/");
  const favFolderName = () =>
    label(document.querySelector(`${FAV_FOLDER} [data-testid="conversation-folder-header"]`)) || "";
  const railItems = () => {
    const open = titleName();
    const openEl = open ? findItem(open) : null;
    return items().map((el) => ({
      label: label(el),
      aria: el.getAttribute("aria-expanded") === "true" ? "expanded=true" : "",
      // Un dossier contient ses conversations : jamais l'identifiant de la première.
      id: isFolder(el) ? "" : el.querySelector('[id*="19:"]')?.id || (el.id && el.id.includes("19:") ? el.id : ""),
      ...(isFolder(el) ? { folder: el.matches(FAV_FOLDER) ? "favorites" : "section" } : {}),
      ...(inFavorites(el) ? { fav: true } : {}),
      presence: presenceOf(el),
      typing: Boolean(el.querySelector(TYPING_ROW)),
      // La conversation ouverte dans cette fenêtre : ce que montre son fil.
      ...(el === openEl ? { open: true, typing_text: paneTyping(), status: lastStatus() } : {}),
    }));
  };
  const railScroller = () => {
    for (let el = rail(); el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return null;
  };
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
  // >>> find-open-item
  const findOpenItem = async (name, id) => {
    const find = () => {
      if (!id) return findItem(name);
      const key = CSS.escape(`chat-list-item_${id}`);
      const title = rail()?.querySelector(`#title-${key}, #${key}`);
      return title?.closest('[role="treeitem"]') || null;
    };
    const item = find();
    if (item) return item;
    const box = railScroller();
    if (!box) return null;
    const top = box.scrollTop;
    const end = Date.now() + 10000;
    box.scrollTop = 0;
    for (let still = 0; still < 3 && Date.now() < end && !late(); ) {
      await sleep(250);
      if (late()) break;
      const found = find();
      if (found) return found;
      const height = box.scrollHeight;
      const before = box.scrollTop;
      box.scrollTop += Math.max(100, box.clientHeight * 0.8);
      still = before === box.scrollTop && height === box.scrollHeight ? still + 1 : 0;
    }
    box.scrollTop = top;
    return null;
  };
  // <<< find-open-item
  // >>> shows-thread
  // Le fil affiché est-il celui de la conversation `id` ? Teams peut titrer un groupe sans
  // sujet autrement que sa ligne (« Anthony et Maxime » dans la liste, « Anthony MARTIN +2 »
  // en titre) : le titre ne prouve alors rien, ni dans un sens ni dans l'autre. Les derniers
  // messages dessinés doivent tous être, par leur id, dans la conversation telle que la donne
  // le service de chat (lecture seule). Rend le titre prouvé ; vide au moindre doute (aucun
  // message, service muet, fil encore en train de changer).
  const showsThread = async (id, ms = 3000) => {
    if (!id) return "";
    const end = Date.now() + ms;
    const path = `/v1/users/ME/conversations/${encodeURIComponent(id)}/messages`;
    const res = await Promise.race([
      chatsvc.get({ path, query: { view: "msnp24Equivalent", pageSize: 100 } }).catch(() => null),
      sleep(ms).then(() => null),
    ]);
    const known = new Set(((res && res.ok && res.json && res.json.messages) || []).map((m) => String((m && m.id) || "")));
    if (!known.size) return "";
    const proven = () => {
      const drawn = Array.from(document.querySelectorAll(MSGS)).map(msgId).filter((mid) => /^\d{10,20}$/.test(mid)).slice(-5);
      return drawn.length && drawn.every((mid) => known.has(mid)) ? titleName() || "" : "";
    };
    // Deux constats de suite sous le même titre : ni le fil ni le titre ne sont en train de changer.
    let last = "";
    do {
      const title = proven();
      if (title && title === last) return title;
      last = title;
      await sleep(250);
    } while (Date.now() < end && !late());
    return "";
  };
  // <<< shows-thread
  // Pastille « non lu » d'une ligne de la liste, et entrée lu / non lu de son menu.
  const UNREAD = LM.unread;
  const READ_ENTRY = LM.read_entry;
  const sendReady = () => {
    const btn = sendButton();
    return Boolean(btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
  };
  const visible = (el) => Boolean(el && el.getClientRects().length);
  // Un élément décrit par sa structure seule (balise, rôle, data-tid), jamais son texte :
  // pour dire dans une erreur où se trouvait le focus.
  const describe = (el) => {
    if (!el || el === document.body) return "rien";
    const tid = el.getAttribute("data-tid") || el.getAttribute("data-testid");
    const role = el.getAttribute("role");
    return [el.tagName.toLowerCase(), role && `role=${role}`, tid && `data-tid=${tid}`].filter(Boolean).join(" ");
  };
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
  // Teams web nomme le bouton sendMessageCommands-send (newMessageCommands-send avant) ;
  // son libellé reste le dernier recours.
  const sendButton = () =>
    document.querySelector('[data-tid="sendMessageCommands-send"], [data-tid="newMessageCommands-send"]') ||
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
  // U+2060 / U+200B : caract\u00e8res de remplissage que CKEditor glisse apr\u00e8s un saut de ligne.
  const flat = (s) => (s || "").replace(/[\u2060\u200b]/g, "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  // La zone de saisie de Teams est un CKEditor 5 : son élément éditable porte l'instance.
  // Un texte posé dans le DOM sans passer par son modèle n'existe pas pour Teams
  // (Envoyer reste inactif, puis l'éditeur se redessine vide) : on écrit dans le modèle.
  const cke = (box) => {
    for (let el = box; el; el = el.parentElement) if (el.ckeditorInstance) return el.ckeditorInstance;
    return null;
  };
  // Texte du modèle de l'éditeur, null quand il est illisible (pas d'instance, autre version).
  const modelText = (box) => {
    try {
      const ed = cke(box);
      if (!ed) return null;
      let out = "";
      for (const step of ed.model.createRangeIn(ed.model.document.getRoot())) {
        out += typeof step.item.data === "string" ? step.item.data : " ";
      }
      return flat(out);
    } catch {
      return null;
    }
  };
  const typeInModel = (box, text) => {
    const ed = cke(box);
    if (!ed) throw new Error("pas d'instance CKEditor");
    text.split(/\r?\n/).forEach((line, i) => {
      if (i) ed.execute(ed.commands.get("shiftEnter") ? "shiftEnter" : "enter");
      if (line) ed.model.change((writer) => ed.model.insertContent(writer.createText(line), ed.model.document.selection));
    });
  };
  // --- Code partagé en Markdown : ``` … ``` en bloc de code, `…` en code en ligne ---
  // L'analyseur HTML de l'éditeur de Teams range un <pre><code> en bloc de code (élément
  // « codeBlock » de son schéma) et un <code> en attribut « code » du texte : on lui
  // donne ce HTML plutôt que de dessiner nous-mêmes dans son modèle.
  const FENCE_OPEN = /^ {0,3}```[^`]*$/;
  const FENCE_CLOSE = /^ {0,3}```\s*$/;
  const INLINE = /`([^`\n]+)`/g;
  // Blocs de prose et blocs de code ; une clôture absente laisse les ``` en texte.
  const codeParts = (text) => {
    const lines = String(text).split(/\r?\n/);
    const parts = [];
    let prose = [];
    const flush = () => {
      // Les lignes vides collées à un bloc de code : Teams espace déjà les blocs.
      const s = prose.join("\n").replace(/^\n+|\n+$/g, "");
      if (s) parts.push({ text: s });
      prose = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const end = FENCE_OPEN.test(lines[i]) ? lines.findIndex((l, j) => j > i && FENCE_CLOSE.test(l)) : -1;
      if (end < 0) {
        prose.push(lines[i]);
        continue;
      }
      flush();
      parts.push({ block: lines.slice(i + 1, end).join("\n") });
      i = end;
    }
    flush();
    return parts;
  };
  const hasCode = (text) => codeParts(text).some((p) => "block" in p || /`[^`\n]+`/.test(p.text));
  // Texte tel que Teams l'affiche une fois le message mis en forme (sans les marques).
  const shownOf = (text) =>
    hasCode(text) ? codeParts(text).map((p) => ("block" in p ? p.block : p.text.replace(INLINE, "$1"))).join("\n") : text;
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Hors <pre>, le HTML replie les espaces : on garde ceux du texte.
  const keepSpaces = (s) => s.replace(/ {2}/g, " \u00a0").replace(/^ /, "\u00a0");
  const codeHtml = (text) =>
    codeParts(text)
      .map((p) =>
        "block" in p
          ? `<pre><code>${esc(p.block)}</code></pre>`
          : `<p>${p.text
              .split("\n")
              .map((line) => keepSpaces(esc(line)).replace(INLINE, (_, c) => `<code>${c}</code>`))
              .join("<br>")}</p>`,
      )
      .join("");
  const typeCode = (box, text) => {
    const ed = cke(box);
    if (!ed) throw new Error("pas d'instance CKEditor");
    const frag = ed.data.parse(codeHtml(text));
    // Chaque bloc et chaque code en ligne doivent avoir survécu à l'analyse : sinon le
    // schéma de Teams a changé et on repasse en texte brut plutôt qu'en code perdu.
    let blocks = 0;
    let inline = 0;
    for (const step of ed.model.createRangeIn(frag)) {
      if (step.type === "elementStart" && step.item.name === "codeBlock") blocks++;
      if (step.type === "text" && step.item.hasAttribute("code")) inline++;
    }
    const parts = codeParts(text);
    const wantBlocks = parts.filter((p) => "block" in p).length;
    const wantInline = parts.reduce((n, p) => n + ("text" in p ? (p.text.match(INLINE) || []).length : 0), 0);
    // Deux codes en ligne collés ne font qu'un texte dans le modèle : on n'exige que leur présence.
    if (blocks < wantBlocks || (wantInline && !inline)) throw new Error("mise en forme du code refusée par l'éditeur");
    ed.model.change(() => ed.model.insertContent(frag, ed.model.document.selection));
  };
  const clear = (box) => {
    try {
      const ed = cke(box);
      if (ed) return void ed.setData("");
    } catch {
      /* repli sur le DOM */
    }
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
  // Rend « code » quand le Markdown de code a été mis en forme : le texte affiché est alors
  // sans ses marques (shownOf). Sinon les ``` et ` restent tels quels, comme tapés.
  const insert = async (box, text) => {
    // Visible dans la zone ET connu de l'éditeur, quand son modèle est lisible.
    const ok = (key) => () => {
      if (!flat(box.innerText).includes(key)) return false;
      const known = modelText(box);
      return known === null || known.includes(key);
    };
    const raw = flat(text).slice(0, 20);
    const tries = [
      ...(hasCode(text) ? [["code", () => typeCode(box, text), flat(shownOf(text)).slice(0, 20)]] : []),
      ["ckeditor", () => typeInModel(box, text)],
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
    for (const [name, run, key = raw] of tries) {
      caretAtEnd(box);
      try {
        run();
      } catch {
        continue;
      }
      if (await waitFor(ok(key), 600)) return name;
      if (box.innerText.trim()) clear(box);
    }
    return null;
  };
  // Pièces jointes. Les fichiers arrivent du moteur (octets choisis par l'utilisateur
  // dans Trame) : la page ne lit jamais de fichier sur le disque. Ils passent par le
  // champ fichier de Teams (« Joindre »), sinon par un dépôt ou un collage sur l'éditeur,
  // comme si l'utilisateur les y glissait.
  const composeRoot = (box) => {
    const btn = sendButton();
    for (let el = box; el && el !== document.body; el = el.parentElement) if (btn && el.contains(btn)) return el;
    return box?.parentElement || null;
  };
  const shownText = (root) => {
    if (!root) return "";
    const parts = [root.innerText];
    for (const el of root.querySelectorAll("[aria-label], [title]")) parts.push(el.getAttribute("aria-label") || "", el.getAttribute("title") || "");
    return norm(parts.join(" "));
  };
  const REMOVE = /^(remove|supprimer|retirer|delete)\b/i;
  // « Supprimer » de la barre de la zone de saisie rejette tout le brouillon (avec une
  // confirmation) : ce n'est pas le retrait d'une pièce jointe.
  const DISCARD = '[data-tid="newMessageCommands-discard-draft"]';
  const removeButtons = (root) =>
    Array.from(root?.querySelectorAll("button[aria-label]") || []).filter(
      (b) => REMOVE.test(b.getAttribute("aria-label") || "") && !b.matches(DISCARD)
    );
  // Rejeter le brouillon que Teams garde pour la conversation (texte, image collée,
  // pièce jointe) : bouton « Supprimer », puis « Supprimer » dans la confirmation.
  const discardDraft = async () => {
    const btn = Array.from(document.querySelectorAll(DISCARD)).find(visible);
    if (!btn) return false;
    btn.click();
    const confirm = () => Array.from(document.querySelectorAll('[data-tid="messagedraft-discard-confirm"]')).find(visible);
    if (!seen("discard_confirm", await waitFor(confirm, 2000))) return false;
    confirm().click();
    return waitFor(() => !confirm(), 2000);
  };
  const uploading = (root) => Boolean(root?.querySelector('[role="progressbar"]'));
  // Teams enchaîne deux barres de progression (téléversement, puis droits de partage)
  // séparées d'un court répit : terminé seulement quand aucune n'est revenue depuis 1,5 s.
  const uploaded = async (box, until) => {
    let quiet = 0;
    while (Date.now() < until) {
      if (uploading(composeRoot(box))) quiet = 0;
      else if (!quiet) quiet = Date.now();
      else if (Date.now() - quiet >= 1500) return true;
      await sleep(250);
    }
    return !uploading(composeRoot(box));
  };
  const toFiles = (files) =>
    files.map((f) => {
      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new File([bytes], f.name, { type: f.type || "application/octet-stream" });
    });
  // Seul le champ fichier de la zone de saisie : jamais un autre champ de la page (photo
  // de profil, arrière-plan…) qui enverrait le fichier ailleurs. Un champ réservé aux
  // images ne convient pas à un document.
  const fileInput = (root) =>
    Array.from(root?.querySelectorAll('input[type="file"]') || []).find((el) => !/^\s*image\//.test(el.accept || "")) || null;
  // Teams web n'a aucun champ fichier en attente : « Joindre » ouvre un menu dont
  // « Charger à partir de cet appareil » crée un champ éphémère et l'ouvre par click().
  // Le temps de ce geste, ce click() est retenu (aucune boîte de dialogue Windows dans
  // la fenêtre cachée) et le champ rendu au pont, qui y pose les fichiers.
  const PICKER = LM.attach;
  const pickerButton = (root) =>
    root?.querySelector(PICKER) ||
    Array.from(root?.querySelectorAll("button[aria-label]") || []).find((b) => /^(joindre|attach)\b/i.test(b.getAttribute("aria-label") || "")) ||
    null;
  const FROM_DEVICE = /(cet appareil|this device|mon ordinateur|my computer|upload from)/i;
  const deviceItem = () => {
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).filter(visible);
    return (
      items.find((el) => FROM_DEVICE.test(`${el.innerText} ${el.getAttribute("aria-label") || ""}`)) ||
      (items.length === 2 && items.find((el) => !/cloud|onedrive/i.test(el.innerText))) ||
      null
    );
  };
  const closeMenu = () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  const pickedInput = async (box) => {
    const btn = pickerButton(composeRoot(box));
    if (!btn) throw new Error("pas de bouton Joindre");
    const proto = HTMLInputElement.prototype;
    const own = { click: proto.click, showPicker: proto.showPicker };
    let caught = null;
    const hold = (name) =>
      function (...args) {
        if (this.type === "file") {
          caught = this;
          return undefined;
        }
        return own[name].apply(this, args);
      };
    proto.click = hold("click");
    if (own.showPicker) proto.showPicker = hold("showPicker");
    try {
      btn.click();
      if (!seen("attach_menu", await waitFor(() => deviceItem(), 2000))) throw new Error("menu Joindre sans « cet appareil »");
      deviceItem().click();
      if (!(await waitFor(() => caught, 2000))) throw new Error("Teams n'a pas ouvert de champ fichier");
      return caught;
    } finally {
      proto.click = own.click;
      if (own.showPicker) proto.showPicker = own.showPicker;
      if (!caught) closeMenu();
    }
  };
  const fill = (input, dt) => {
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const attach = async (box, files, mentionCount = 0) => {
    const list = toFiles(files);
    const transfer = () => {
      const dt = new DataTransfer();
      list.forEach((f) => dt.items.add(f));
      return dt;
    };
    const names = files.map((f) => norm(f.name));
    const listed = () => {
      const t = shownText(composeRoot(box));
      return names.every((n) => t.includes(n));
    };
    const tries = [
      ["menu Joindre", async () => fill(await pickedInput(box), transfer())],
      [
        "champ fichier",
        () => {
          const input = fileInput(composeRoot(box));
          if (!input) throw new Error("pas de champ fichier");
          fill(input, transfer());
        },
      ],
      [
        "dépôt",
        () => {
          const dt = transfer();
          for (const type of ["dragenter", "dragover", "drop"]) {
            box.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
          }
        },
      ],
      [
        "collage",
        () => box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer(), bubbles: true, cancelable: true })),
      ],
    ];
    for (const [how, run] of tries) {
      if (late()) return null;
      try {
        await run();
      } catch {
        continue;
      }
      if (await waitFor(listed, 5000)) {
        // Teams téléverse le fichier (OneDrive) avant de permettre l'envoi, sans griser
        // Envoyer : on attend la fin, en gardant de quoi envoyer et confirmer avant que le
        // moteur abandonne.
        const end = Math.max(Date.now() + 2000, (due() || Date.now() + 60000) - 20000 - 9000 * mentionCount);
        if (!(await uploaded(box, end))) return { how, error: "téléversement toujours en cours" };
        await waitFor(sendReady, 1500);
        return { how };
      }
    }
    return null;
  };
  const dropAttachments = (box) => removeButtons(composeRoot(box)).forEach((b) => b.click());
  // Un fichier pris par Teams après l'abandon (téléversement lent, essai suivant) arrive
  // dans la zone de saisie une fois le nettoyage fait : il y resterait, et partirait avec
  // le message suivant. On surveille donc encore quelques secondes et on le retire.
  const dropLateAttachments = async (box, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (removeButtons(composeRoot(box)).length) dropAttachments(box);
      await sleep(400);
    }
    dropAttachments(box);
  };
  // >>> compose-state
  // Ce qui occupe la zone de saisie, sans son texte : du texte tapé, des pièces jointes
  // (leurs noms), des éléments sans texte (image collée…).
  const composeState = (box) => {
    const ed = cke(box);
    let text = "";
    let objects = 0;
    try {
      for (const step of ed.model.createRangeIn(ed.model.document.getRoot())) {
        if (typeof step.item.data === "string") text += step.item.data;
        else if (step.type === "elementStart" && !/^(paragraph|softBreak)$/.test(step.item.name || "")) objects++;
      }
    } catch {
      text = box.innerText;
    }
    const files = removeButtons(composeRoot(box)).map((b) => (b.getAttribute("aria-label") || "").replace(REMOVE, "").trim());
    return { text: Boolean(flat(text)), files, objects };
  };
  // Refus « zone de saisie non vide » qui dit ce qui l'occupe : l'utilisateur peut la
  // vider depuis Trame (clearcompose) en connaissance de cause.
  const notEmpty = (box) => {
    const st = composeState(box);
    const what = [st.text && "du texte", st.files.length && `une pièce jointe (${st.files.join(", ")})`, !st.text && st.objects && "une image ou un élément collé"]
      .filter(Boolean)
      .join(" et ");
    return { ok: false, busy: true, error: `zone de saisie non vide : ${what || "contenu non identifié"} attend dans Teams` };
  };
  // Avant tout envoi : du texte OU une pièce jointe en attente (hors de l'éditeur, donc
  // invisible dans son texte) bloque, sinon elle partirait avec le message suivant.
  const occupied = (box) => Boolean(box.innerText.trim() || composeState(box).files.length);
  // <<< compose-state
  const NEW_CHAT = LM.new_chat;
  const TO_FIELD = LM.people_picker;
  // Recherche de Teams : champ du haut, page de résultats, bouton Conversation de la barre
  // d'applications pour en revenir (l'id est celui de l'application Conversation de Teams).
  const SEARCH_INPUT = LM.search_input;
  const CHAT_APP = LM.chat_app;
  const searchCards = () => Array.from(document.querySelectorAll('[data-tid="search-message-card"]'));
  // « Damien Battistella (Vous) » : tes propres messages.
  const SELF = /\s*\((vous|you)\)\s*$/i;
  // Une carte est une ligne de grille : en-tête (conversation), une cellule expéditeur et
  // date, puis la cellule du texte du message.
  const readCard = (card) => {
    const row = card.closest('[role="row"]') || card;
    const header = row.querySelector('[data-tid="message-app-card-header"]');
    const conversation = header?.querySelector("[title]")?.getAttribute("title") || "";
    const meta = row.querySelector('[id^="serp-message-card-content"]');
    const body = Array.from(row.querySelectorAll('[role="gridcell"]'))
      .filter((cell) => !cell.contains(meta) && !cell.contains(header))
      .map((cell) => cell.textContent)
      .join(" ");
    const who = flat(meta?.firstElementChild?.textContent);
    const mine = SELF.test(who);
    const sender = who.replace(SELF, "");
    // Conversation privée : l'en-tête porte ton propre nom ou « Conversation », pas celui
    // de l'autre personne. C'est alors l'expéditeur, sauf pour tes propres messages.
    let name = flat(conversation);
    if (!name || SELF.test(name) || /^(conversation|chat)$/i.test(name)) name = mine ? "" : sender;
    return {
      conversation: name,
      sender,
      mine,
      at: meta && meta.lastElementChild !== meta.firstElementChild ? flat(meta.lastElementChild.textContent) : "",
      text: flat(body),
    };
  };
  const MSGS = LM.messages;
  // Une photo de profil affichée par Teams, redessinée en size px (JPEG, data URL) ; null
  // sans image chargée. Une image d'un autre domaine (canvas « tainted ») est relue dans
  // la page, avec sa session.
  const photoOf = async (img, size, wait) => {
    if (!img || !(await waitFor(() => img.complete && img.naturalWidth > 0, wait))) return null;
    const draw = (source) => {
      const c = document.createElement("canvas");
      c.width = c.height = size;
      c.getContext("2d").drawImage(source, 0, 0, size, size);
      return c.toDataURL("image/jpeg", 0.85);
    };
    try {
      return draw(img);
    } catch {
      try {
        const res = await fetch(img.currentSrc || img.src, { credentials: "include" });
        return res.ok ? draw(await createImageBitmap(await res.blob())) : null;
      } catch {
        return null;
      }
    }
  };
  // Messages du fil apparus depuis cet instant : ni leur identifiant ni (sans identifiant)
  // leur élément n'étaient là. Un message déjà affiché, même redessiné, n'en fait pas partie.
  const newMessages = () => {
    const els = new Set(document.querySelectorAll(MSGS));
    const ids = new Set(Array.from(els, (el) => msgId(el)).filter(Boolean));
    return () =>
      Array.from(document.querySelectorAll(MSGS))
        .slice(-6)
        .filter((el) => {
          const id = msgId(el);
          return id ? !ids.has(id) : !els.has(el);
        });
  };
  // >>> deadlines
  // Chaque commande a son propre délai, celui pendant lequel le moteur attend sa réponse.
  // Plusieurs tournent à la fois (la veille relit la liste pendant un envoi) : un délai
  // unique, réécrit par la dernière arrivée, coupait à 2 s l'attente d'un téléversement.
  // Un geste d'écriture en cours fait foi (le moteur les enchaîne sous son verrou, ils ne
  // se chevauchent pas) : rien ne part après que le moteur a cessé d'attendre. Sans geste
  // d'écriture, une lecture n'est pas écourtée par une autre plus brève. `favorite` n'en
  // est pas : il part hors du verrou et ne lit jamais son délai.
  const WRITE_OPS = new Set(["type", "react", "reactlast", "delete", "edit", "setstatusfor", "setstatus", "setnote", "clearcompose", "markread", "newchat"]);
  const inFlight = new Map();
  const hold = (cmd) => {
    const key = {};
    inFlight.set(key, { ms: cmd.deadline_ms || 0, write: WRITE_OPS.has(cmd.op) });
    return () => inFlight.delete(key);
  };
  /** Le délai qui s'applique maintenant (ms epoch), 0 s'il n'y en a pas. */
  const due = () => {
    let write = Infinity;
    let read = 0;
    let open = false;
    for (const c of inFlight.values()) {
      if (c.write) write = Math.min(write, c.ms || Infinity);
      else if (!c.ms) open = true;
      else read = Math.max(read, c.ms);
    }
    if ([...inFlight.values()].some((c) => c.write)) return write === Infinity ? 0 : write;
    return open ? 0 : read;
  };
  const late = () => {
    const at = due();
    return at > 0 && Date.now() > at;
  };
  /** Un geste d'écriture a dépassé son délai et n'a pas encore rendu la main (preuve
   *  d'envoi, nettoyage de la zone) : la commande suivante attend qu'il ait fini, sinon
   *  elle hériterait de son retard et échouerait sans raison. */
  const stale = () => {
    for (const c of inFlight.values()) if (c.write && c.ms > 0 && Date.now() > c.ms) return true;
    return false;
  };
  // <<< deadlines

  // --- Réunion de la conversation ouverte (lecture seule) ---
  // Une conversation de réunion porte, dans son en-tête, un bouton « Rejoindre » sans lien :
  // le lien de la réunion n'est que dans les données de la conversation que Teams donne aux
  // composants de cet en-tête (chat.meetingInformation.meetingJoinUrl), et « en cours » dans
  // isLive / chat.activeCall. Rien n'est cliqué. Pas de repli sur un lien collé dans le fil :
  // dans un groupe, il mènerait à une autre réunion que celle de la conversation.
  const MEETING_FROM = ['[data-tid="chat-join-button"]', '[data-tid="entity-header-toolbar"]', '[data-tid="chat-meeting-details"]'];
  const MEETUP = /^https:\/\/teams\.microsoft\.com\/l\/meetup-join\//;
  const fiberOf = (el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"));
    return key ? el[key] : null;
  };
  const meetingInfo = () => {
    for (const sel of MEETING_FROM) {
      const el = document.querySelector(sel);
      for (let f = el && fiberOf(el), i = 0; f && i < 40; f = f.return, i++) {
        const props = f.memoizedProps;
        const chat = props && typeof props === "object" ? props.chat : null;
        if (!chat || typeof chat !== "object" || !("meetingInformation" in chat)) continue;
        const url = chat.meetingInformation?.meetingJoinUrl;
        if (typeof url !== "string" || !MEETUP.test(url)) return null;
        return { url, live: props.isLive === true || Boolean(chat.activeCall) };
      }
    }
    return null;
  };

  // --- Corps d'un message : texte, liens et cartes d'aperçu (lecture seule) ---
  // Le texte d'un lien Teams (« [ALL-141] Recherche identité - Jira ») n'est pas son adresse,
  // et un aperçu (carte Jira, aperçu d'un site) mêle titre, libellés et boutons. Lus par
  // innerText, les deux devenaient du texte bruité. Ici : le texte du corps sans les cartes ni
  // les boutons, ses liens (texte et adresse http(s)) et, par carte, un résumé (source,
  // titre, adresse, quelques champs). N'utilise que nodeType / tagName / childNodes /
  // getAttribute : ui/tests/messageParts.test.ts l'exécute tel quel sur des fragments relevés.
  // >>> message-parts
  const messageParts = (() => {
    const BLOCK = new Set(["P", "DIV", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "TABLE", "TR", "SECTION", "ARTICLE", "HEADER", "FOOTER", "FIGURE"]);
    const SKIP = new Set(["SCRIPT", "STYLE", "BUTTON", "SVG", "IMG", "TEMPLATE", "NOSCRIPT", "VIDEO", "AUDIO", "CANVAS"]);
    // Pas role=button : une mention (@quelqu'un) en est un, dans le texte du message.
    const SKIP_ROLES = new Set(["toolbar", "progressbar", "menu"]);
    const TRACKING = /^(atlOrigin|utm_\w+)$/i;
    const attr = (el, k) => (el && el.getAttribute && el.getAttribute(k)) || "";
    const tag = (el) => String(el.tagName || "").toUpperCase();
    const one = (s) => String(s || "").replace(/[\u2060\u200b]/g, "").replace(/\s+/g, " ").trim();
    const elements = (el) => Array.from(el.childNodes || []).filter((n) => n.nodeType === 1);
    const hasClass = (el, c) => ` ${attr(el, "class")} `.includes(` ${c} `);
    // Éléments les plus hauts qui répondent au test (on ne descend pas dans un élément trouvé).
    const find = (el, test, out = []) => {
      for (const c of elements(el)) {
        if (test(c)) out.push(c);
        else find(c, test, out);
      }
      return out;
    };
    const first = (el, test) => find(el, test)[0] || null;
    const isPreview = (el) => attr(el, "data-tid") === "url-preview";
    const isAppCard = (el) => attr(el, "data-testid") === "componentUXWrapperTestId" || attr(el, "data-tid") === "adaptive-card";
    const isCard = (el) => isAppCard(el) || isPreview(el) || (tag(el) === "A" && Boolean(first(el, isPreview)));
    // Citation d'une réponse (« Répondre ») : dans le HTML du service de chat, un <blockquote>
    // typé Reply (auteur, heure, extrait) ; dans la page, la carte de citation de Teams.
    const isQuote = (el) => /schema\.skype\.com\/Reply/i.test(attr(el, "itemtype")) || /quoted-reply/i.test(attr(el, "data-tid"));
    const isMention = (el) => /schema\.skype\.com\/Mention/i.test(attr(el, "itemtype"));
    // Message transféré (« Transférer » dans Teams) : un bloc typé Forward dans le HTML du
    // service de chat, ou un bloc « forward… » dans la page. Son en-tête (auteur et heure du
    // message d'origine) est lu à part (seen.forward) ; son contenu reste le texte du message.
    const isForward = (el) => /schema\.skype\.com\/Forward/i.test(attr(el, "itemtype")) || /forward/i.test(attr(el, "data-tid"));
    const isEmoji = (el) => tag(el) === "EMOJI" || (tag(el) === "IMG" && /schema\.skype\.com\/Emoji/i.test(attr(el, "itemtype")));
    // L'alt donne le caractère ; un ancien émoticône n'a qu'un code (« (cool) ») : gardé tel quel.
    const emojiOf = (el) => one(attr(el, "alt")) || one(attr(el, "title"));
    const QUOTE_WHEN = /^(\d{1,2}\/\d{1,2}(\/\d{2,4})?\s+)?\d{1,2}:\d{2}$|^(hier|aujourd'hui|yesterday|today|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b.*\d{1,2}:\d{2}$/i;
    // Adresse ouvrable : http(s) seulement ; un lien « Safe Links » d'Outlook donne l'adresse
    // qu'il protège ; les paramètres de suivi (atlOrigin, utm_*) sont retirés.
    const safeUrl = (href) => {
      try {
        const u = new URL(String(href || "").trim());
        if (/(^|\.)safelinks\.protection\.outlook\.com$/i.test(u.hostname) && u.searchParams.get("url")) return safeUrl(u.searchParams.get("url"));
        if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname || u.username || u.password) return "";
        const drop = Array.from(u.searchParams.keys()).filter((k) => TRACKING.test(k));
        if (!drop.length) return String(href).trim();
        for (const k of drop) u.searchParams.delete(k);
        return u.href;
      } catch {
        return "";
      }
    };
    // Dans la page, l'affichage réel décide (Teams met en bloc des <span> par CSS, comme
    // l'auteur et la date d'une citation) ; hors page (tests), la balise.
    const display = (el) => {
      if (typeof getComputedStyle !== "function" || !el.isConnected) return BLOCK.has(tag(el)) ? "block" : "inline";
      return getComputedStyle(el).display || "inline";
    };
    // Texte tel qu'affiché : blocs sur leur ligne, espaces repliés (sauf dans <pre>), sans
    // boutons, barres d'outils, images, éléments masqués ni cartes.
    const textOf = (root, seen = null) => {
      let out = "";
      let last = null;
      const walk = (n, pre) => {
        if (n.nodeType === 3) {
          let t = String(n.data || "");
          if (!pre) {
            t = t.replace(/[ \t\r\n\f]+/g, " ");
            if (!out || out.endsWith("\n") || out.endsWith(" ")) t = t.replace(/^ /, "");
          }
          out += t;
          return;
        }
        if (n.nodeType !== 1) return;
        const t = tag(n);
        // Émoji de Teams : une <img> typée Emoji (ou <emoji>) dont l'alt porte le caractère
        // (« 🚨 ») ; sans lui, l'émoji disparaîtrait du texte avec les autres images.
        if (isEmoji(n)) {
          out += emojiOf(n);
          return;
        }
        // Pièces jointes : lues à part (messageFiles) ; leur grille porte aussi le texte
        // d'attente de Teams (« Le chargement est en cours… »), jamais celui du message.
        if (SKIP.has(t) || SKIP_ROLES.has(attr(n, "role")) || isCard(n) || attr(n, "data-tid") === "file-attachment-grid") return;
        // La citation est rendue à part (seen.quote), jamais mêlée au texte de la réponse.
        if (n !== root && isQuote(n)) {
          if (seen && !seen.quote) seen.quote = quoteOf(n);
          return;
        }
        if (seen && seen.skip && seen.skip.has(n)) return;
        if (seen && !seen.forward && isForward(n)) {
          const f = forwardOf(n);
          seen.forward = f.ref;
          if (!seen.skip) seen.skip = new Set();
          for (const h of f.head) seen.skip.add(h);
        }
        if (seen && isMention(n)) {
          // Teams découpe un nom mentionné en un élément par mot : « Ana » puis « Lopez ». Deux
          // éléments voisins ne forment un seul nom que s'ils sont à la même personne (data-mri,
          // quand le service le dit ; sans lui, le voisinage seul, comme dans la page).
          const mri = attr(n, "data-mri");
          const same = last && !out.slice(last.end).trim() && (!mri || !last.mri || mri === last.mri);
          const from = same ? last.start : out.length;
          for (const c of Array.from(n.childNodes || [])) walk(c, pre);
          const name = one(out.slice(from));
          if (!name) return;
          if (last && from === last.start) seen.mentions[seen.mentions.length - 1] = name;
          else seen.mentions.push(name);
          last = { start: from, end: out.length, mri };
          return;
        }
        if (t === "BR") {
          out += "\n";
          return;
        }
        const d = display(n);
        if (d === "none") return;
        if (t === "TABLE") {
          const md = tableOf(n);
          if (md) {
            if (out && !out.endsWith("\n")) out += "\n";
            out += `${md}\n`;
            return;
          }
        }
        const cell = d === "table-cell" || t === "TD" || t === "TH";
        const block = !cell && !d.startsWith("inline") && d !== "contents";
        if (block && out && !out.endsWith("\n")) out += "\n";
        for (const c of Array.from(n.childNodes || [])) walk(c, pre || t === "PRE");
        if (block && !out.endsWith("\n")) out += "\n";
        else if (cell && !out.endsWith(" ")) out += " ";
      };
      walk(root, false);
      return out.replace(/\u00a0/g, " ").replace(/[\u2060\u200b]/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim();
    };
    // Tableau du message en Markdown (« | a | b | », ligne de séparation après la première) :
    // lisible par le cerveau, rendu en vrai tableau par Trame. Cellules sur une ligne, « | »
    // échappé ; les tableaux imbriqués restent dans leur cellule. null s'il n'a pas deux colonnes.
    const rowsOf = (table) => {
      const rows = [];
      const walkRows = (el) => {
        for (const c of elements(el)) {
          if (tag(c) === "TR") rows.push(c);
          else if (tag(c) !== "TABLE") walkRows(c);
        }
      };
      walkRows(table);
      return rows;
    };
    const tableOf = (table) => {
      const rows = rowsOf(table)
        .map((tr) => elements(tr).filter((c) => tag(c) === "TD" || tag(c) === "TH").map((c) => one(textOf(c)).replace(/\|/g, "\\|")))
        .filter((r) => r.some(Boolean));
      const width = Math.max(0, ...rows.map((r) => r.length));
      if (rows.length < 1 || width < 2) return null;
      const line = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] || "").join(" | ")} |`;
      return [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
    };
    // Liens du corps (hors cartes) : texte affiché et adresse, sans doublon.
    const linksOf = (root) => {
      const out = [];
      const seen = new Set();
      for (const a of find(root, (el) => isCard(el) || isQuote(el) || (tag(el) === "A" && attr(el, "href")))) {
        if (isCard(a) || isQuote(a)) continue;
        // Lien « Accéder au message d'origine » d'un message transféré : l'en-tête, pas le message.
        if (/[?&]isForwardDeeplink=true\b/i.test(attr(a, "href"))) continue;
        const url = safeUrl(attr(a, "href"));
        const text = one(textOf(a)) || url;
        if (!url || seen.has(`${text}\n${url}`)) continue;
        seen.add(`${text}\n${url}`);
        out.push({ text: text.slice(0, 300), url });
      }
      return out.slice(0, 20);
    };
    const sourceOf = (url, fallback = "") => {
      try {
        const h = new URL(url).hostname.replace(/^www\./, "");
        if (/(^|\.)atlassian\.net$/.test(h)) return "Jira";
        if (/(^|\.)github\.(com|io)$/.test(h)) return "GitHub";
        if (/(^|\.)gitlab\./.test(h)) return "GitLab";
        return fallback || h;
      } catch {
        return fallback;
      }
    };
    const shortUrl = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
    // Aperçu d'un site : lien autour de data-tid=url-preview, son corps donne titre,
    // description et domaine. Seuls le titre et l'adresse sont gardés.
    const previewCard = (el) => {
      const a = tag(el) === "A" ? el : first(el, (x) => tag(x) === "A" && attr(x, "href"));
      const url = safeUrl(attr(a, "href"));
      const body = first(el, (x) => attr(x, "data-tid") === "url-preview-body");
      const parts = body ? elements(body).map((x) => one(textOf(x))).filter(Boolean) : [];
      const site = parts.length > 1 ? parts[parts.length - 1] : "";
      const source = sourceOf(url, site);
      let title = parts[0] || "";
      if (!title || title.toLowerCase() === source.toLowerCase()) title = url ? shortUrl(url) : title;
      return { source, title, url, fields: [] };
    };
    // Carte d'application (Jira…) : en-tête (source), puis la carte adaptative : son premier
    // lien est le titre, ses blocs de texte des champs (assignée, priorité, état). Les
    // boutons (Comment, Edit, Notify) ne sont jamais lus.
    const appCard = (el) => {
      const head = first(el, (x) => attr(x, "data-testid") === "headerTitleTestId");
      const titleLink = first(el, (x) => attr(x, "data-testid") === "titleLinkTestId");
      const ac = first(el, (x) => hasClass(x, "ac-adaptiveCard")) || el;
      const noActions = (x) => hasClass(x, "ac-actionSet") || SKIP.has(tag(x)) || SKIP_ROLES.has(attr(x, "role")) || attr(x, "role") === "button";
      const a = find(ac, (x) => noActions(x) || (tag(x) === "A" && safeUrl(attr(x, "href")))).find((x) => !noActions(x)) || null;
      const url = a ? safeUrl(attr(a, "href")) : "";
      const blocks = find(ac, (x) => noActions(x) || hasClass(x, "ac-textBlock"))
        .filter((x) => !noActions(x))
        .map((x) => one(textOf(x)).slice(0, 120))
        .filter((t) => /[\p{L}\p{N}]/u.test(t));
      const title = (a ? one(textOf(a)) : "") || blocks[0] || "";
      const fields = blocks.filter((t) => t !== title).slice(0, 3);
      const source = one(textOf(head || { childNodes: [] })) || one(attr(titleLink, "aria-label")) || sourceOf(url);
      return { source: source.slice(0, 60), title: title.slice(0, 200), url, fields };
    };
    const cardsOf = (root) =>
      find(root, (el) => isAppCard(el) || isPreview(el) || (tag(el) === "A" && Boolean(first(el, isPreview))))
        .map((el) => (isAppCard(el) ? appCard(el) : previewCard(el)))
        .filter((c) => c.title || c.url)
        .slice(0, 5);
    const MESSAGE_ID = /^\d{10,20}$/;
    // Auteur, heure et extrait d'une citation : par leurs propriétés (service de chat), sinon
    // par leurs lignes (auteur, heure si elle en a l'air, puis l'extrait). `id` : le message
    // cité (itemid du bloc Reply), absent quand Teams ne le donne pas.
    const quoteOf = (el) => {
      const prop = (k) => first(el, (x) => attr(x, "itemprop") === k);
      const lines = textOf(el).split("\n").map(one).filter(Boolean);
      const mri = prop("mri");
      const preview = prop("preview");
      let sender = mri ? one(textOf(mri)) : lines.shift() || "";
      if (mri && lines[0] === sender) lines.shift();
      const at = QUOTE_WHEN.test(lines[0] || "") && (preview || lines.length > 1) ? lines.shift() : "";
      const text = preview ? textOf(preview) : lines.join("\n");
      sender = sender.slice(0, 200);
      const id = attr(el, "itemid");
      return text || sender ? { ...(MESSAGE_ID.test(id) ? { id } : {}), sender, at: at.slice(0, 40), text: text.slice(0, 2000) } : null;
    };
    // Message d'origine d'un transfert, d'après le lien « Accéder au message d'origine » de sa
    // carte (…/l/message/{conversation}/{message}?…) ; vide sans ce lien.
    const originOf = (el) => {
      const link = first(el, (x) => /\/l\/message\/[^/]+\/\d{10,20}/.test(attr(x, "href")));
      const m = link && /\/l\/message\/([^/]+)\/(\d{10,20})(?:[?#]|$)/.exec(attr(link, "href"));
      if (!m) return {};
      try {
        return { id: m[2], thread: decodeURIComponent(m[1]) };
      } catch {
        return {};
      }
    };
    // En-tête d'un message transféré : l'auteur et l'heure du message d'origine, par leurs
    // propriétés (service de chat : itemprop mri / time), sinon par les éléments nommés de la
    // page (auteur, horodatage), sinon par la première ligne « Auteur  02/12/2026 09:10 ».
    // head : les éléments de l'en-tête, retirés du texte.
    const forwardOf = (el) => {
      const byProp = (k) => first(el, (x) => attr(x, "itemprop") === k);
      // La page marque l'en-tête par data-testid (« message-card-header-author-name »,
      // « formatted-date-time ») ; data-tid gardé pour les autres versions de Teams.
      const byTid = (re) => first(el, (x) => (re.test(attr(x, "data-tid")) || re.test(attr(x, "data-testid"))) && !isQuote(x));
      const who = byProp("mri") || byTid(/author|sender|display-?name/i);
      const when = byProp("time") || byTid(/time|date/i) || first(el, (x) => tag(x) === "TIME");
      const head = [who, when].filter(Boolean);
      let sender = who ? one(textOf(who)) : "";
      let at = when ? one(textOf(when)) || one(attr(when, "datetime")) : "";
      if (!who && !when) {
        // Première ligne de l'en-tête : un bloc dont le texte finit par une heure.
        const top = elements(el).find((x) => one(textOf(x)));
        const line = top ? one(textOf(top)) : "";
        const m = /^(.*?)\s*((?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+)?\d{1,2}:\d{2})$/.exec(line);
        if (m && m[1] && elements(el).length > 1) {
          sender = m[1];
          at = m[2];
          head.push(top);
        }
      }
      return { ref: { sender: sender.slice(0, 200), at: at.slice(0, 40), ...originOf(el) }, head };
    };
    const EMPTY = () => ({ text: "", links: [], cards: [], quote: null, forward: null, mentions: [] });
    return (root) => {
      if (!root) return EMPTY();
      const seen = { quote: null, forward: null, mentions: [] };
      if (isForward(root)) {
        const f = forwardOf(root);
        seen.forward = f.ref;
        seen.skip = new Set(f.head);
      }
      const text = textOf(root, seen);
      return { text, links: linksOf(root), cards: cardsOf(root), quote: seen.quote, forward: seen.forward, mentions: [...new Set(seen.mentions)].slice(0, 20) };
    };
  })();
  // <<< message-parts
  // Le corps d'un message du fil : bulle de Teams, sinon son contenu.
  const partsOf = (el) => {
    const parts = messageParts(el.querySelector('[data-tid="chat-pane-message"]') || el.querySelector('[id^="content-"]'));
    return { ...parts, text: parts.text.replace(REACTIONS, "").replace(/\s+\n/g, "\n").trim() };
  };

  // --- Pièces jointes d'un message du fil (lecture, et preuve d'envoi) ---
  // Fichier : une carte de « file-attachment-grid », nommée par son aria-label ; son titre
  // porte « nom + lien » (SharePoint / OneDrive). Image : celles du corps du message (les
  // émojis n'ont pas de data-gallery-src). Une image jointe s'affiche en vignette : son nom
  // n'est jamais dans le texte visible, seulement dans ces attributs. N'utilise que nodeType /
  // tagName / childNodes / getAttribute : ui/tests/sentFiles.test.ts l'exécute tel quel.
  // >>> message-files
  const messageFiles = (() => {
    const attr = (el, k) => (el && el.getAttribute && el.getAttribute(k)) || "";
    const elements = (el) => Array.from((el && el.childNodes) || []).filter((n) => n.nodeType === 1);
    const all = (el, test, out = []) => {
      for (const c of elements(el)) {
        if (test(c)) out.push(c);
        all(c, test, out);
      }
      return out;
    };
    const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    const isGrid = (el) => attr(el, "data-tid") === "file-attachment-grid";
    const isBody = (el) => attr(el, "data-tid") === "chat-pane-message";
    const isCard = (el) => attr(el, "role") === "group" && Boolean(attr(el, "aria-label").trim());
    // Puce de fichier (vidéo Stream, notamment) : pas de carte « group », un bouton dont le
    // title porte « nom \n lien ». Son aria-label (« Pièce jointe nom. Appuyez… ») ne sert pas de nom.
    const isChiclet = (el) => attr(el, "data-testid") === "file-attachment" && !isCard(el);
    // Le lien du titre, sur sa propre ligne : Teams l'y écrit décodé, espaces compris (dossier
    // « Fichiers de conversation Microsoft Teams »). S'arrêter à l'espace le tronquerait.
    const linkOf = (text) => ((String(text || "").match(/https:\/\/[^\r\n]+/) || [""])[0]).trim().replace(/\s/g, "%20");
    const VIDEO = /\.(mp4|m4v|mov|webm|wmv|avi|mkv)$/i;
    const kindOf = (el, name) => (/video/i.test(attr(el, "filepreviewtype")) || VIDEO.test(name) ? "video" : "");
    const filesOf = (root) => {
      const grids = all(root, isGrid);
      const cards = Array.from(new Set(grids.flatMap((grid) => all(grid, isCard))));
      const inCard = new Set(cards.flatMap((card) => all(card, isChiclet)));
      const chiclets = Array.from(new Set(grids.flatMap((grid) => all(grid, isChiclet)))).filter((el) => !inCard.has(el));
      return [
        ...cards.map((card) => {
          const title = attr(all(card, (el) => attr(el, "data-testid") === "content-card-custom-title")[0], "aria-label");
          const url = linkOf(title);
          const name = attr(card, "aria-label").trim();
          return { name, url, kind: kindOf(card, name), labels: [attr(card, "aria-label"), attr(card, "title"), title].filter(Boolean) };
        }),
        ...chiclets.map((el) => {
          const [first = "", ...rest] = attr(el, "title").split(/\r?\n/);
          const name = first.trim() || attr(el, "data-tid").replace(/^file-chiclet-/, "").trim();
          const url = linkOf(rest.join("\n"));
          return { name, url, kind: kindOf(el, name), labels: [attr(el, "title"), attr(el, "aria-label")].filter(Boolean) };
        }),
      ].filter((f) => f.name);
    };
    const isImg = (el) => String(el.tagName || "").toUpperCase() === "IMG";
    // Images jointes ou collées : servies par Teams, avec leur source d'origine.
    const attachedOf = (root) =>
      all(root, isBody).flatMap((body) => all(body, (el) => isImg(el) && Boolean(attr(el, "data-gallery-src") || attr(el, "data-orig-src"))));
    // GIF animé choisi dans Teams (Giphy) : une simple <img> vers le CDN de Giphy, sans
    // attribut de Teams. Montré comme une image ; il ne prouve pas l'envoi d'un fichier.
    const GIF = /^https:\/\/([a-z0-9-]+\.)*giphy\.com\//i;
    const imagesOf = (root) =>
      all(root, isBody).flatMap((body) =>
        all(body, (el) => isImg(el) && Boolean(attr(el, "data-gallery-src") || attr(el, "data-orig-src") || GIF.test(attr(el, "src"))))
      );
    const imageLabels = (img) => ["alt", "title", "aria-label"].map((k) => attr(img, k)).filter(Boolean);
    // Même fichier, au renommage près d'un doublon par Teams / OneDrive : « nom 1.png »,
    // « nom (1).png ». Le libellé peut entourer le nom (« Image capture.png, 102 Ko »).
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sameFile = (wanted, label) => {
      const n = fold(wanted);
      const dot = n.lastIndexOf(".");
      const [stem, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ""];
      const re = String.raw`(^|[\s,:;«"'(])` + esc(stem) + String.raw`(?: \d{1,3}| ?\(\d{1,3}\))?` + esc(ext) + String.raw`(?=$|[\s,:;»"')])`;
      return new RegExp(re).test(fold(label));
    };
    const IMAGE = /\.(png|jpe?g|gif|bmp|webp|heic|heif)$/i;
    // Fichiers voulus que ces messages ne montrent pas. Chaque carte ou image ne vaut que pour
    // un fichier. Une image affichée sans son nom (collée dans le corps par Teams) vaut pour
    // une image voulue que rien d'autre ne montre.
    const missing = (wanted, roots) => {
      const cards = roots.flatMap(filesOf).map((f) => f.labels);
      const imgs = roots.flatMap((root) => attachedOf(root)).map(imageLabels);
      const left = [];
      for (const name of wanted) {
        const take = (pool) => {
          const i = pool.findIndex((labels) => labels.some((l) => sameFile(name, l)));
          return i >= 0 && pool.splice(i, 1).length > 0;
        };
        if (take(cards) || take(imgs)) continue;
        left.push(name);
      }
      return left.filter((name) => {
        if (!IMAGE.test(name)) return true;
        const i = imgs.findIndex((labels) => !labels.some((l) => wanted.some((w) => sameFile(w, l))));
        return !(i >= 0 && imgs.splice(i, 1).length > 0);
      });
    };
    return { filesOf: (root) => filesOf(root).map(({ name, url, kind }) => (kind ? { name, url, kind } : { name, url })), imagesOf, missing, sameFile };
  })();
  // <<< message-files
  const filesOf = messageFiles.filesOf;
  const imagesOf = messageFiles.imagesOf;
  // 2048 px : assez pour lire une capture d'écran une fois zoomée dans la visionneuse. Le
  // budget (taille des data URL cumulées) garde les 8 aperçus à cette résolution.
  const THUMBS = { max: 8, width: 2048, budget: 6_000_000 };
  const loaded = (img) => img.complete && img.naturalWidth > 0;
  const local = (src) => {
    try {
      return src.startsWith("blob:") || src.startsWith("data:image/") || new URL(src).origin === location.origin;
    } catch {
      return false;
    }
  };
  // L'image d'origine, demandée au service Teams qui la sert (AMS), signée DANS la page
  // avec l'auth que Teams a posée pour cet hôte (comme `webfetch`) : pour une image que
  // Teams n'a pas encore chargée (chargement différé) ou qu'il affiche par son adresse.
  const fetchSigned = async (img) => {
    const urls = ["data-orig-src", "data-gallery-src", "src"].map((k) => img.getAttribute(k) || "");
    for (const raw of urls) {
      let u;
      try {
        u = new URL(raw, location.origin);
      } catch {
        continue;
      }
      if (u.protocol === "https:" && GIF_HOSTS.test(u.hostname)) {
        const blob = await gifBlob(u.toString());
        if (blob) return blob;
        continue;
      }
      if (u.protocol !== "https:" || !API_HOSTS.test(u.hostname)) continue;
      const headers = {};
      const c = apiCapture.credsFor(u.toString());
      if (c && c.authorization) headers["Authorization"] = c.authorization;
      if (c && c.xSkypetoken) headers["X-Skypetoken"] = c.xSkypetoken;
      try {
        const res = await fetch(u.toString(), { credentials: "include", headers });
        const blob = res.ok ? await res.blob() : null;
        if (blob && /^image\//.test(blob.type || res.headers.get("content-type") || "")) return blob;
      } catch {}
      // Image d'une autre région que celle que Teams a signée : mêmes essais que la lecture par l'API.
      const other = await chatsvc.image(u.toString());
      if (other) return other;
    }
    return null;
  };
  // Un GIF animé redessiné dans un canvas n'en garde que la première image : il passe tel
  // quel (data: d'origine) s'il n'est pas trop lourd, sinon en miniature fixe.
  const GIF_MAX = 1_100_000; // ≈ 1,5 Mo en base64 : la limite du moteur par image
  const dataUrl = (blob) =>
    new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  const animated = async (blob, bitmap) => {
    if (!/^image\/gif$/i.test(blob.type || "") || blob.size > GIF_MAX) return null;
    const data = await dataUrl(blob);
    if (!data) return null;
    const scale = Math.min(1, THUMBS.width / bitmap.width);
    return { data, width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) };
  };
  // Miniature JPEG d'une image d'un message : celle que Teams affiche déjà (adresse blob:
  // de la page), sinon l'originale demandée au service Teams ; null si rien n'est lisible.
  const thumbnail = async (img) => {
    try {
      const src = img.currentSrc || img.src || "";
      const blob = loaded(img) && local(src) ? await (await fetch(src)).blob() : await fetchSigned(img);
      if (!blob) return null;
      const bitmap = await createImageBitmap(blob);
      const gif = await animated(blob, bitmap);
      if (gif) return gif;
      const scale = Math.min(1, THUMBS.width / bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { data: canvas.toDataURL("image/jpeg", 0.8), width: canvas.width, height: canvas.height };
    } catch {
      return null;
    }
  };
  // >>> thread-climb
  // Lit le fil affiché de la fin vers le début. Teams ne dessine qu'une fenêtre du fil et
  // rouvre une conversation là où on l'avait laissée : on descend d'abord tout en bas
  // (jusqu'à ce que Teams ne charge plus rien), puis on remonte par pas qui se recouvrent.
  // Une vue ne s'ajoute que si elle recoupe ce qui est déjà lu : sans message commun, Teams
  // a sauté plus loin que l'écran lu (des messages manqueraient au milieu), alors on
  // redescend d'un demi-pas pour retrouver le raccord, et sinon on s'arrête là plutôt que
  // de laisser un trou. `snap()` : messages affichés, dans l'ordre, chacun avec sa `key`.
  // `enough(acc)` : assez lu. top : le début de la conversation est atteint.
  const climb = async (box, snap, enough, late = () => false, budget = 20000) => {
    if (!box) {
      const acc = snap();
      return { acc, top: !enough(acc), gap: false };
    }
    const end = Date.now() + budget;
    // En bas : stable quand ni la hauteur ni le dernier message dessiné ne bougent plus
    // (Teams dessine après le défilement, et charge parfois des messages plus récents).
    for (let seen = "", tries = 0; tries < 12; tries++) {
      box.scrollTop = box.scrollHeight;
      await sleep(250);
      const view = snap();
      const now = `${box.scrollHeight}|${view.length ? view[view.length - 1].key : ""}`;
      if (now === seen) break;
      seen = now;
    }
    let acc = snap();
    // "more" : des messages plus anciens ajoutés ; "gap" : vue sans message commun.
    const merge = () => {
      const known = new Set(acc.map((m) => m.key));
      const view = snap();
      const cut = view.findIndex((m) => known.has(m.key));
      if (cut < 0) return view.length ? "gap" : "";
      const older = view.slice(0, cut).filter((m) => !known.has(m.key));
      if (older.length) acc = [...older, ...acc];
      return older.length ? "more" : "";
    };
    const step = () => Math.max(120, Math.floor(box.clientHeight * 0.6));
    let top = false;
    let gap = false;
    for (let stalls = 0; !enough(acc) && Date.now() < end && !late(); ) {
      const height = box.scrollHeight;
      const atTop = box.scrollTop <= 0;
      if (atTop) {
        // Teams charge la suite quand on arrive en haut : un petit aller-retour pour qu'il
        // voie un défilement même si l'on y est déjà.
        box.scrollTop = Math.min(200, height);
        await sleep(50);
        box.scrollTop = 0;
      } else box.scrollTop = Math.max(0, box.scrollTop - step());
      let res = "";
      await waitFor(() => (res = merge()) === "more" || box.scrollHeight !== height, atTop ? 1500 : 400);
      res = merge() || res;
      if (res === "gap") {
        box.scrollTop = Math.min(box.scrollHeight, box.scrollTop + Math.floor(step() / 2));
        await sleep(200);
        if (merge() === "gap") {
          gap = true;
          break;
        }
      }
      if (res === "more" || box.scrollHeight !== height) stalls = 0;
      else if (atTop && ++stalls >= 3) {
        // Trois essais en haut sans rien de nouveau : c'est le début de la conversation.
        // Une limite de temps atteinte, elle, ne dit rien du début (top reste faux).
        top = true;
        break;
      }
    }
    box.scrollTop = box.scrollHeight;
    return { acc, top, gap };
  };
  // <<< thread-climb
  // Après la lecture, seuls les messages encore affichés ont leurs images dans la page :
  // les plus récents d'abord, dans la limite du nombre et du poids. Les autres restent
  // « image » sans aperçu (à voir dans Teams).
  const thumbnails = async (messages) => {
    const byId = new Map();
    for (const el of document.querySelectorAll(MSGS)) {
      const id = el.querySelector('[id^="content-"]')?.id || el.getAttribute("data-mid") || el.id;
      if (id) byId.set(id, el);
    }
    // Teams charge les images au fil de l'eau : celles du fil encore en cours de chargement
    // ont un court délai, toutes ensemble, avant la capture.
    const pending = messages
      .filter((m) => m.images)
      .flatMap((m) => imagesOf(byId.get(m.key) || document.createElement("div")))
      .filter((img) => !loaded(img));
    if (pending.length)
      await Promise.race([Promise.all(pending.map((img) => (img.decode ? img.decode() : Promise.resolve()).catch(() => {}))), sleep(2500)]);
    let count = 0;
    let weight = 0;
    for (const m of [...messages].reverse()) {
      const n = m.images;
      const imgs = n ? imagesOf(byId.get(m.key) || document.createElement("div")) : [];
      const out = [];
      for (let i = 0; i < n; i++) {
        const shot = count < THUMBS.max && weight < THUMBS.budget && imgs[i] ? await thumbnail(imgs[i]) : null;
        if (shot) {
          count++;
          weight += shot.data.length;
        }
        out.push(shot || { data: null, width: 0, height: 0 });
      }
      m.images = out;
    }
  };

  // --- Lecture d'un fil par le service de chat (sans ouvrir la conversation) ---
  // Rend exactement la forme de l'op `read` (expéditeur, texte, heure telle que Teams
  // l'affiche, id, réactions, fichiers, images, liens, cartes) : le moteur garde une seule
  // conversion. Le corps HTML d'un message passe par les mêmes extracteurs que la page.
  // Conversion d'un message du service de chat vers la forme de l'op `read`. N'utilise que
  // nodeType / tagName / childNodes / getAttribute sur le corps HTML (parsé par l'appelant) :
  // ui/tests/chatMessage.test.ts l'exécute tel quel avec messageParts.
  // >>> chat-message
  const chatMessage = (() => {
    // Messages écrits par quelqu'un ; les événements (ajout de membre, appel…) sont ignorés.
    const USER_TYPES = /^(Text|RichText(\/Html|\/Media_Card|\/Media_GenericFile|\/UriObject)?)$/i;
    // Toute clé de réaction de Teams (« like », « clap », « 1f44f_clappinghands »…).
    const EMOTION_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
    const parseJson = (v) => {
      if (Array.isArray(v) || (v && typeof v === "object")) return v;
      try {
        return v ? JSON.parse(v) : null;
      } catch {
        return null;
      }
    };
    const pad = (n) => String(n).padStart(2, "0");
    const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
    // L'heure comme Teams l'affiche dans le fil : « 14:32 », « Hier 09:10 », « mardi 10:36 »
    // (cette semaine), « 25/11 16:05 ».
    const shown = (ts, now = new Date()) => {
      if (!Number.isFinite(ts)) return "";
      const d = new Date(ts);
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
      const diff = Math.round((day(now) - day(d)) / 86400000);
      if (diff === 0) return hm;
      if (diff === 1) return `Hier ${hm}`;
      if (diff > 1 && diff < 7) return `${DAYS[d.getDay()]} ${hm}`;
      const dm = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
      return d.getFullYear() === now.getFullYear() ? `${dm} ${hm}` : `${dm}/${d.getFullYear()} ${hm}`;
    };
    const attr = (el, k) => (el && el.getAttribute && el.getAttribute(k)) || "";
    const all = (el, test, out = []) => {
      for (const c of (el && el.childNodes) || []) {
        if (c.nodeType !== 1) continue;
        if (test(c)) out.push(c);
        all(c, test, out);
      }
      return out;
    };
    // Images collées dans le corps : servies par le stockage de Teams (AMS).
    // Un GIF animé choisi dans Teams (Giphy) n'est qu'une <img> vers le CDN de Giphy : sans
    // lui, un message fait d'un seul GIF n'aurait rien et disparaîtrait du fil.
    const GIF = /^https:\/\/([a-z0-9-]+\.)*giphy\.com\//i;
    const bodyImages = (root) =>
      all(root, (el) => String(el.tagName || "").toUpperCase() === "IMG" && (/AMSImage/i.test(attr(el, "itemtype")) || GIF.test(attr(el, "src")))).map((el) =>
        attr(el, "src")
      );
    const VIDEO_FILE = /^(mp4|m4v|mov|webm|wmv|avi|mkv)$/i;
    const filesFrom = (props) =>
      (parseJson(props && props.files) || [])
        .map((f) => {
          const name = String((f && (f.fileName || f.title)) || "").trim();
          // `objectUrl` est l'adresse directe du fichier chez son auteur : SharePoint la refuse dans
          // un navigateur à qui n'a reçu qu'un lien de partage. Ce lien, `shareUrl`, l'ouvre.
          const link = String((f && f.fileInfo && f.fileInfo.shareUrl) || "");
          const url = String((f && f.objectUrl) || link);
          const type = String((f && f.fileType) || name.split(".").pop() || "");
          return { name, url, ...(link && link !== url ? { share: link } : {}), ...(VIDEO_FILE.test(type) ? { kind: "video" } : {}) };
        })
        .filter((f) => f.name);
    const cardsFrom = (props) =>
      (parseJson(props && props.links) || [])
        .map((l) => {
          const url = String((l && l.url) || "");
          const p = (l && l.previewenabled !== false && l.preview) || {};
          let source = "";
          try {
            source = url ? new URL(url).hostname.replace(/^www\./, "") : "";
          } catch {}
          return { source, title: String(p.title || "").slice(0, 200), url, fields: [] };
        })
        .filter((c) => c.title && c.url)
        .slice(0, 5);
    const mineIn = (props, me) => {
      if (!me) return [];
      const out = new Set();
      for (const e of parseJson(props && props.emotions) || []) {
        const key = String((e && e.key) || "");
        if (EMOTION_KEY.test(key) && ((e && e.users) || []).some((u) => u && u.mri === me)) out.add(key);
      }
      return Array.from(out);
    };
    // Toutes les réactions d'un message : clé, combien de personnes, et si tu en fais partie.
    const countsIn = (props, me) => {
      const out = [];
      for (const e of parseJson(props && props.emotions) || []) {
        const key = String((e && e.key) || "");
        const users = ((e && e.users) || []).filter((u) => u && u.mri);
        if (!EMOTION_KEY.test(key) || !users.length) continue;
        // who : les mri de ceux qui ont réagi (hors toi), nommés par chatThread avant de sortir de la page.
        const who = users.map((u) => String(u.mri)).filter((m) => m !== me && /^8:[A-Za-z0-9:._-]{3,120}$/.test(m)).slice(0, 50);
        out.push({ key, count: users.length, mine: Boolean(me) && users.some((u) => u.mri === me), who });
      }
      return out.slice(0, 30);
    };
    const isUser = (raw) => USER_TYPES.test(String((raw && raw.messagetype) || ""));
    // Analyse du corps HTML d'un message SANS le DOM de la page : Teams impose les Trusted
    // Types (DOMParser / innerHTML refusés sans TrustedHTML), et un arbre inerte ne charge ni
    // image ni script. Donne juste ce que lisent messageParts et bodyImages : nodeType, tagName,
    // childNodes, getAttribute.
    const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
    const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
    const decode = (s) =>
      s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
        if (e[0] === "#") {
          const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
      });
    const element = (tagName, attributes) => ({
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      attributes,
      childNodes: [],
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
      },
    });
    const parseHtml = (html, keepOffsets = false) => {
      const root = element("div", {});
      const stack = [root];
      const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)|</g;
      const source = String(html || "");
      for (const m of (keepOffsets ? source : source.replace(/\r\n?/g, "\n")).matchAll(re)) {
        const top = stack[stack.length - 1];
        if (m[1]) {
          const at = stack.map((e) => e.tagName).lastIndexOf(m[1].toUpperCase());
          if (at > 0) {
            if (keepOffsets) stack[at].sourceEnd = m.index + m[0].length;
            stack.length = at;
          }
        } else if (m[2]) {
          const attrs = {};
          for (const a of (m[3] || "").matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
            attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? "");
          const el = element(m[2], attrs);
          if (keepOffsets) el.sourceStart = m.index;
          top.childNodes.push(el);
          if (!m[4] && !VOID.has(m[2].toLowerCase()) && stack.length < 64) stack.push(el);
        } else if (m[5] || m[0] === "<") {
          top.childNodes.push({ nodeType: 3, data: decode(m[5] || "<") });
        }
      }
      return root;
    };
    // Citation (« Répondre ») : le HTML ne porte l'heure du message cité que dans l'itemid d'un
    // <span itemprop="time"> vide ; la page l'affiche sur sa ligne (« 05/11/2026 14:02 »).
    const quoteTimes = (root) => {
      for (const el of all(root, (x) => attr(x, "itemprop") === "time" && /^\d{10,16}$/.test(attr(x, "itemid")))) {
        const d = new Date(Number(attr(el, "itemid")));
        if (Number.isNaN(d.getTime())) continue;
        el.tagName = "DIV";
        el.childNodes = [{ nodeType: 3, data: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}` }];
      }
      return root;
    };
    // Mentions : `properties.mentions` dit qui est derrière chaque itemid. Chaque élément de
    // mention reçoit l'identifiant de sa personne (data-mri) : deux personnes mentionnées côte à
    // côte ne se recollent jamais en un seul nom (Teams découpe un nom en un élément par mot).
    const mentionOwners = (root, raw) => {
      let list = [];
      try {
        list = JSON.parse(String(raw || "[]"));
      } catch {}
      const owner = new Map((Array.isArray(list) ? list : []).filter((m) => m && m.mri != null).map((m) => [String(m.itemid), String(m.mri)]));
      if (!owner.size) return root;
      for (const el of all(root, (x) => /schema\.skype\.com\/Mention/i.test(attr(x, "itemtype")))) {
        const mri = owner.get(attr(el, "itemid"));
        if (mri && el.attributes) el.attributes["data-mri"] = mri;
      }
      return root;
    };
    // Message transféré, d'après ses propriétés : une propriété « forward… » ou « original… »
    // (objet ou JSON) qui nomme l'auteur, l'heure et parfois le contenu du message d'origine.
    // Les noms de champs varient selon les versions de Teams : on cherche, sans descendre trop.
    const FWD_NAME = /^(displayName|imdisplayname|senderDisplayName|originalMessageSenderName|fromDisplayName|senderName|authorName|name)$/i;
    const FWD_TIME = /^(originalSentDateTime|originalarrivaltime|originalComposeTime|composetime|sentDateTime|createdDateTime|timestamp|time)$/i;
    const FWD_BODY = /^(originalMessageContent|originalContent|messageContent|content)$/i;
    const FWD_ID = /^originalMessageId$/i;
    const FWD_THREAD = /^original(Conversation|Thread|Chat)Id$/i;
    const stamp = (v) => {
      const n = typeof v === "number" || /^\d{10,16}$/.test(String(v)) ? Number(v) : Date.parse(String(v || ""));
      const d = new Date(n);
      return Number.isFinite(n) && !Number.isNaN(d.getTime())
        ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
        : "";
    };
    const forwardFrom = (props) => {
      for (const [k, v] of Object.entries(props || {})) {
        if (!/forward|originalmessage/i.test(k)) continue;
        let o = v;
        if (typeof o === "string") {
          if (/^(true|1)$/i.test(o.trim())) return { sender: "", at: "", html: "" };
          try {
            o = JSON.parse(o);
          } catch {
            continue;
          }
        }
        if (o === true) return { sender: "", at: "", html: "" };
        if (!o || typeof o !== "object") continue;
        const out = { sender: "", at: "", html: "" };
        const walk = (x, depth) => {
          if (!x || typeof x !== "object" || depth > 4) return;
          for (const [key, val] of Object.entries(x)) {
            if (typeof val === "string" || typeof val === "number") {
              if (!out.sender && typeof val === "string" && FWD_NAME.test(key) && val.trim()) out.sender = val.trim().slice(0, 200);
              else if (!out.at && FWD_TIME.test(key)) out.at = stamp(val);
              else if (!out.html && typeof val === "string" && FWD_BODY.test(key)) out.html = val;
              else if (!out.id && FWD_ID.test(key) && /^\d{10,20}$/.test(String(val))) out.id = String(val);
              else if (!out.thread && typeof val === "string" && FWD_THREAD.test(key)) out.thread = val;
            } else walk(val, depth + 1);
          }
        };
        walk(o, 0);
        return out;
      }
      return null;
    };
    // raw : message du service de chat ; me : mri de l'utilisateur ; parse(html) → élément racine.
    const threadRootOf = (raw) => {
      const id = String(raw.id || "");
      for (const v of [raw.parentMessageId, raw.replyChainId, (raw.properties || {}).replyChainId]) {
        const s = String(v || "");
        if (/^\d{10,20}$/.test(s) && s !== id) return s;
      }
      for (const v of [raw.conversationLink, raw.conversationid]) {
        const m = /;messageid=(\d{10,20})/.exec(String(v || ""));
        if (m && m[1] !== id) return m[1];
      }
      return null;
    };
    const convert = (raw, me, parse, parts, now) => {
      const props = raw.properties || {};
      const ts = Date.parse(raw.originalarrivaltime || raw.composetime || "");
      const deleted = Boolean(props.deletetime);
      const root = deleted ? null : mentionOwners(quoteTimes(parse(String(raw.content || ""))), props.mentions);
      let p = root ? parts(root) : { text: "", links: [], cards: [], quote: null, forward: null, mentions: [] };
      const fp = deleted ? null : forwardFrom(props);
      // Transfert sans texte dans le corps : le contenu d'origine, s'il est dans les propriétés.
      if (fp && fp.html && !String(p.text || "").trim()) {
        const q = parts(quoteTimes(parse(fp.html)));
        p = { ...q, forward: p.forward || q.forward };
      }
      const forward = deleted || !(p.forward || fp)
        ? null
        : { sender: (p.forward && p.forward.sender) || (fp && fp.sender) || "", at: (p.forward && p.forward.at) || (fp && fp.at) || "" };
      // Le message d'origine : son id et sa conversation, ensemble ou pas du tout.
      const origin = [p.forward, fp].find((f) => f && f.id && f.thread);
      if (forward && origin) Object.assign(forward, { id: origin.id, thread: origin.thread });
      return {
        sender: String(raw.imdisplayname || "").trim(),
        text: deleted ? "Ce message a été supprimé." : String(p.text || "").replace(/\s+\n/g, "\n").trim(),
        at: shown(ts, now),
        id: String(raw.id || ""),
        status: null,
        reactions: deleted ? [] : mineIn(props, me),
        reactionCounts: deleted ? [] : countsIn(props, me),
        files: deleted ? [] : filesFrom(props),
        images: root ? bodyImages(root) : [],
        links: deleted ? [] : p.links || [],
        cards: deleted ? [] : [...(p.cards || []), ...cardsFrom(props)].slice(0, 5),
        quote: deleted ? null : p.quote || null,
        forward,
        mentions: deleted ? [] : p.mentions || [],
        // Modifié par son auteur : Teams affiche « Modifié » à côté de l'heure.
        edited: !deleted && Boolean(props.edittime || raw.skypeeditedid),
        // Marqué « Important » (high) ou « Urgent » par son auteur : Teams l'annonce en tête.
        importance: !deleted && /^(high|urgent)$/i.test(String(props.importance || "")) ? String(props.importance).toLowerCase() : "",
        // Canal : la publication à laquelle ce message répond (« …;messageid=<publication> »
        // dans son lien de conversation) ; null pour une publication ou hors canal.
        threadRoot: threadRootOf(raw),
        ts: Number.isFinite(ts) ? ts : null,
      };
    };
    // Garder le bloc d'origine (lien vers le message, auteur, heure et extrait).
    // null indique une citation dont la structure ne permet pas une réécriture sûre.
    const quoteSource = (html) => {
      const source = String(html || "");
      const quotes = all(parseHtml(source, true), (el) =>
        /schema\.skype\.com\/Reply/i.test(attr(el, "itemtype")) || /quoted-reply/i.test(attr(el, "data-tid")));
      let result = "";
      let end = 0;
      for (const quote of quotes) {
        if (quote.tagName !== "BLOCKQUOTE" || quote.sourceEnd === undefined || quote.sourceStart < end) return null;
        result += source.slice(quote.sourceStart, quote.sourceEnd);
        end = quote.sourceEnd;
      }
      return result;
    };
    return { convert, isUser, shown, parseHtml, quoteSource };
  })();
  // <<< chat-message

  const chatThread = (() => {
    const PAGE = 50;
    const MAX_PAGES = 12;
    const convert = (raw, me) => chatMessage.convert(raw, me, chatMessage.parseHtml, messageParts);
    // Miniatures des images, les plus récentes d'abord (téléchargées en parallèle par lots de 4),
    // dans les mêmes limites de nombre et de poids que la page.
    const pictures = async (messages) => {
      const jobs = [];
      for (const m of [...messages].reverse()) {
        const slots = m.images.map(() => ({ data: null, width: 0, height: 0 }));
        m.images.forEach((src, idx) => jobs.push({ slots, idx, src }));
        m.images = slots;
      }
      const wanted = jobs.slice(0, THUMBS.max);
      const render = async (src) => {
        try {
          const blob = await chatsvc.image(src);
          if (!blob) return null;
          const bitmap = await createImageBitmap(blob);
          const anim = await animated(blob, bitmap);
          if (anim) return anim;
          const scale = Math.min(1, THUMBS.width / bitmap.width);
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(bitmap.width * scale);
          canvas.height = Math.round(bitmap.height * scale);
          canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          return { data: canvas.toDataURL("image/jpeg", 0.8), width: canvas.width, height: canvas.height };
        } catch {
          return null;
        }
      };
      const results = new Array(wanted.length).fill(null);
      for (let i = 0; i < wanted.length; i += 4) {
        const chunk = wanted.slice(i, i + 4);
        const done = await Promise.all(chunk.map((j) => render(j.src)));
        for (let k = 0; k < done.length; k++) results[i + k] = done[k];
      }
      let count = 0;
      let weight = 0;
      for (let i = 0; i < wanted.length; i++) {
        const shot = results[i];
        if (!shot || count >= THUMBS.max || weight >= THUMBS.budget) continue;
        wanted[i].slots[wanted[i].idx] = shot;
        count++;
        weight += shot.data.length;
      }
    };
    // Qui a réagi : les mri des réactions deviennent des noms (auteurs du fil, sinon le
    // middletier comme pour les tête-à-tête). Un inconnu est omis : le nombre reste juste.
    const reactors = async (messages, authors) => {
      const counts = messages.flatMap((m) => m.reactionCounts || []);
      const unknown = Array.from(new Set(counts.flatMap((r) => r.who || []))).filter((m) => !authors.has(m));
      let looked = {};
      try {
        looked = unknown.length ? await chatsvc.people(unknown) : {};
      } catch {}
      for (const r of counts) {
        r.people = Array.from(new Set((r.who || []).map((m) => authors.get(m) || looked[m]).filter(Boolean)));
        delete r.who;
      }
    };
    // Les `last` derniers messages (au plus), ou ceux plus récents que `since` (epoch ms).
    // `top` : le début de la conversation est atteint (plus rien d'ancien à lire).
    const read = async ({ thread, last = 30, since = null }) => {
      const path = "/v1/users/ME/conversations/" + encodeURIComponent(String(thread || "")) + "/messages";
      let query = { view: "msnp24Equivalent", pageSize: PAGE };
      const acc = new Map();
      const authors = new Map(); // mri -> nom affiché, d'après les messages lus
      let top = false;
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = await chatsvc.get({ path, query });
        if (!r.ok) return { ok: false, stage: r.stage, status: r.status || 0, error: r.error || "lecture refusée par le service de chat" };
        const me = chatsvc.me();
        const list = (r.json && r.json.messages) || [];
        let oldest = Infinity;
        for (const raw of list) {
          if (!raw || !raw.id) continue;
          const t = Date.parse(raw.originalarrivaltime || raw.composetime || "");
          if (Number.isFinite(t)) oldest = Math.min(oldest, t);
          if (!chatMessage.isUser(raw)) continue;
          // « fromMe » : écrit par l'utilisateur (son identifiant, pas son nom) ; jamais signalé comme reçu.
          if (!acc.has(raw.id)) acc.set(raw.id, { ...convert(raw, me), fromMe: Boolean(me) && String(raw.from || "").endsWith(`/contacts/${me}`) });
          const author = /\/contacts\/(8:[A-Za-z0-9:._-]{3,120})$/.exec(String(raw.from || ""));
          if (author && raw.imdisplayname) authors.set(author[1], String(raw.imdisplayname).trim());
        }
        const back = r.json && r.json._metadata && r.json._metadata.backwardLink;
        if (!list.length || !back) {
          top = true;
          break;
        }
        const kept = Array.from(acc.values()).filter((m) => m.text || m.files.length || m.images.length || m.cards.length);
        if (since != null ? oldest < since : kept.length >= last) break;
        // Page précédente : seuls les paramètres permis du lien de Teams sont repris.
        try {
          const q = new URL(back).searchParams;
          query = {};
          for (const k of ["view", "pageSize", "startTime", "syncState"]) if (q.get(k)) query[k] = q.get(k);
        } catch {
          break;
        }
      }
      const ordered = Array.from(acc.values())
        .filter((m) => m.text || m.files.length || m.images.length || m.cards.length)
        .filter((m) => since == null || m.ts == null || m.ts >= since)
        .sort((a, b) => (a.ts || 0) - (b.ts || 0) || Number(a.id) - Number(b.id));
      const shownMsgs = ordered.slice(-last);
      await Promise.all([pictures(shownMsgs), reactors(shownMsgs, authors)]);
      return { ok: true, messages: shownMsgs.map(({ ts, ...m }) => m), top: top && shownMsgs.length === ordered.length };
    };
    // readside (§ 23) : la même conversion et la même finition (miniatures, noms des réactions)
    // pour une fenêtre de messages autour d'un repère.
    read.convert = convert;
    read.pictures = pictures;
    read.reactors = reactors;
    return read;
  })();

  // --- Liste des conversations par le service de chat ---
  // Une ligne compacte par conversation : id Teams, sorte, sujet, dernier message (converti
  // comme un message du fil), horizon de lecture. Première lecture complète (quelques pages),
  // ensuite seulement ce qui a changé (`sync`, le syncState rendu au tour précédent).
  const chatList = (() => {
    const FULL_PAGES = 3;
    const mriOf = (from) => {
      const m = /\/contacts\/([^/?#]+)$/.exec(String(from || ""));
      return m ? decodeURIComponent(m[1]) : String(from || "").startsWith("8:") ? String(from) : "";
    };
    const kindOf = (id, tp) =>
      id === "48:notes" ? "self"
      : /@unq\.gbl\.spaces$/.test(id) ? "dm"
      : /@thread\.(v2|skype)$/.test(id) ? (/meeting/i.test(String((tp && tp.productThreadType) || "")) || (tp && tp.meeting) ? "meeting" : "group")
      : /@thread\.tacv2$/.test(id) ? "channel"
      : "other";
    // L'autre personne d'un tête-à-tête : « 19:<guid A>_<guid B>@unq.gbl.spaces ».
    const otherOf = (id, me) => {
      const m = /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(id);
      if (!m) return "";
      const mine = String(me || "").split(":").pop().toLowerCase();
      const g = m[1].toLowerCase() === mine ? m[2] : m[1];
      return `8:orgid:${g}`;
    };
    const syncOf = (meta) => {
      try {
        return (meta && meta.syncState && new URL(meta.syncState).searchParams.get("syncState")) || "";
      } catch {
        return "";
      }
    };
    const row = (c, me) => {
      const tp = c.threadProperties || {};
      const props = c.properties || {};
      const last = c.lastMessage || {};
      const lastTs = Date.parse(last.originalarrivaltime || last.composetime || "");
      const conv = last.id ? chatMessage.convert(last, me, chatMessage.parseHtml, messageParts) : null;
      return {
        id: String(c.id || ""),
        kind: kindOf(String(c.id || ""), tp),
        topic: String(tp.topic || "").trim(),
        // Canal : l'équipe (son fil, « spaceId ») et, sur le fil de l'équipe, son nom.
        space: /^19:[A-Za-z0-9_.:=-]{1,200}@thread\.tacv2$/.test(String(tp.spaceId || "")) ? String(tp.spaceId) : "",
        team: String(tp.spaceThreadTopic || "").trim(),
        // Masquée dans Teams : `unpinnedTime` plus récent que le dernier message (même règle
        // que le geste « Masquer », plus bas), ou l'ancien drapeau `hidden`.
        hidden:
          ((Number(props.unpinnedTime) || 0) > 0 && Number(props.unpinnedTime) >= (Number.isFinite(lastTs) ? lastTs : 0)) ||
          String(tp.hidden || props.hidden || "") === "true",
        empty: String(props.isemptyconversation || "").toLowerCase() === "true",
        muted: String(props.alerts || "") === "false",
        other: otherOf(String(c.id || ""), me),
        horizon: Number(String(props.consumptionhorizon || "").split(";")[0]) || 0,
        last: last.id
          ? {
              id: String(last.id),
              ts: Number.isFinite(lastTs) ? lastTs : 0,
              from: mriOf(last.from),
              sender: String(last.imdisplayname || "").trim(),
              user: chatMessage.isUser(last),
              text: conv ? conv.text : "",
              files: conv ? conv.files.length : 0,
              images: conv ? conv.images.length : 0,
              at: conv ? conv.at : "",
              // Personnes mentionnées (@nom) : la règle « mention » d'un groupe ou d'un canal en dépend.
              mentions: conv ? conv.mentions : [],
            }
          : null,
      };
    };
    // Suite de la liste (« back » : la page suivante, plus ancienne, que le service a indiquée) :
    // seuls ces paramètres passent, en texte court.
    const backQuery = (back) => {
      if (!back || typeof back !== "object") return null;
      const q = { view: "msnp24Equivalent" };
      for (const k of ["pageSize", "startTime", "syncState"]) {
        const v = back[k];
        if (v != null && /^[A-Za-z0-9%._~:+=\/-]{1,1200}$/.test(String(v))) q[k] = String(v);
      }
      return q.startTime || q.syncState ? q : null;
    };
    return async ({ sync = "", back = null, pages = 0 } = {}) => {
      const path = "/v1/users/ME/conversations";
      const more = backQuery(back);
      let query = more || (sync ? { view: "msnp24Equivalent", syncState: sync } : { view: "msnp24Equivalent", pageSize: 100 });
      const rows = [];
      let next = "";
      let cont = null;
      const max = more ? Math.max(1, Math.min(5, Number(pages) || 2)) : sync ? 1 : FULL_PAGES;
      for (let page = 0; page < max; page++) {
        const r = await chatsvc.get({ path, query });
        if (!r.ok) return { ok: false, stage: r.stage, status: r.status || 0, error: r.error || "liste refusée par le service de chat" };
        const me = chatsvc.me();
        for (const c of (r.json && r.json.conversations) || []) if (c && c.id) rows.push(row(c, me));
        const meta = (r.json && r.json._metadata) || {};
        if (page === 0 && !more) next = syncOf(meta);
        const link = meta.backwardLink;
        cont = null;
        if ((sync && !more) || !link) break;
        try {
          const q = new URL(link).searchParams;
          query = { view: "msnp24Equivalent" };
          for (const k of ["pageSize", "startTime", "syncState"]) if (q.get(k)) query[k] = q.get(k);
          cont = { ...query };
        } catch {
          break;
        }
      }
      const people = await chatsvc.people(rows.filter((r) => r.kind === "dm" && r.other).map((r) => r.other));
      // Sans nom chez Teams : celui que porte son dernier message, s'il vient de l'autre personne.
      for (const r of rows)
        r.name = r.kind === "dm" ? people[r.other] || (r.last && r.other && r.last.from === r.other ? r.last.sender : "") || "" : r.topic;
      // « back » : où reprendre pour les conversations plus anciennes (null : liste lue en entier).
      return { ok: true, me: chatsvc.me(), rows, sync: more ? "" : next, full: !sync && !more, more: Boolean(more), back: cont };
    };
  })();

  const messageRevision = (text) => String(text ?? "").replace(/\r\n?/g, "\n").trim();

  // --- Gestes sur le service de chat : lu, réaction, suppression, envoi ---
  // Chaque geste vérifie AVANT d'écrire qu'il vise bien ce que l'utilisateur a vu (message
  // retrouvé par son id, même auteur, même début de texte ; pour supprimer : un de SES
  // messages), puis le PROUVE en relisant le service. Réponse : { ok } prouvé ; { attempted:
  // false } rien n'est parti (la page peut faire le geste) ; { uncertain: true } parti sans
  // preuve (jamais refait automatiquement).
  const chatGestures = (() => {
    const enc = (c) => encodeURIComponent(c);
    const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[…\s]+/g, " ").trim();
    const convertOf = (raw) => chatMessage.convert(raw, chatsvc.me(), chatMessage.parseHtml, messageParts);
    const getConv = async (c) => chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}` });
    const getMsg = async (c, mid) => chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}/messages/${mid}` });
    const mriOf = (from) => {
      const m = /\/contacts\/([^/?#]+)$/.exec(String(from || ""));
      return m ? decodeURIComponent(m[1]) : String(from || "");
    };
    const notSent = (error, extra = {}) => ({ ok: false, attempted: false, error, ...extra });
    const refused = (error) => ({ ok: false, attempted: true, refused: true, error });
    const uncertain = (error) => ({ ok: false, attempted: true, uncertain: true, error });
    const proven = async (check, tries = [0, 700, 1500]) => {
      for (const wait of tries) {
        if (wait) await sleep(wait);
        try {
          const v = await check();
          if (v) return v;
        } catch {}
      }
      return null;
    };
    // Le message visé est-il celui que l'utilisateur a vu ? Même id, même auteur, même début.
    const target = async (c, ref, exact = false) => {
      const mid = String((ref && ref.id) || "");
      if (!/^\d{1,20}$/.test(mid)) return { error: "message sans identifiant Teams" };
      const r = await getMsg(c, mid);
      if (!r.ok || !r.json) return { error: r.error || "message introuvable sur le service de chat" };
      const raw = r.json;
      const seen = convertOf(raw);
      const want = fold(ref.text).slice(0, 40);
      if (ref.sender && fold(ref.sender) !== fold(raw.imdisplayname)) return { error: "auteur différent de celui affiché" };
      if (exact ? messageRevision(seen.text) !== messageRevision(ref.text) : want && !fold(seen.text).startsWith(want))
        return { error: "texte différent de celui affiché", stale: exact };

      return { mid, raw, seen };
    };
    const markread = async ({ thread }) => {
      const r = await getConv(thread);
      if (!r.ok || !r.json) return notSent(r.error || "conversation introuvable sur le service de chat");
      const last = r.json.lastMessage || {};
      const arrived = Date.parse(last.originalarrivaltime || "");
      if (!last.id || !Number.isFinite(arrived)) return { ok: true, already: true };
      const current = Number(String((r.json.properties || {}).consumptionhorizon || "").split(";")[0]) || 0;
      if (current >= arrived) return { ok: true, already: true };
      const w = await chatsvc.write("markread", thread, null, { consumptionhorizon: `${arrived};${Date.now()};${last.clientmessageid || last.id}` });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `marquer comme lu refusé (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getConv(thread);
        return v.ok && Number(String((v.json.properties || {}).consumptionhorizon || "").split(";")[0]) >= arrived;
      });
      return ok ? { ok: true } : uncertain("lu non confirmé par le service de chat");
    };
    // Pose la réaction, ou la retire (remove) : jamais une bascule, l'état voulu est explicite.
    const react = async ({ thread, message, reaction, remove }) => {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(reaction || ""))) return notSent("réaction inconnue");
      const off = remove === true;
      const t = await target(thread, message);
      if (t.error) return notSent(t.error);
      if (t.seen.reactions.includes(reaction) !== off) return { ok: true, already: true }; // déjà dans l'état voulu
      const w = off
        ? await chatsvc.write("unreact", thread, t.mid, { emotions: { key: reaction } })
        : await chatsvc.write("react", thread, t.mid, { emotions: { key: reaction, value: Date.now() } });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `réaction ${off ? "non retirée" : "refusée"} (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getMsg(thread, t.mid);
        return v.ok && convertOf(v.json).reactions.includes(reaction) !== off;
      });
      return ok ? { ok: true } : uncertain(off ? "retrait de la réaction non confirmé par le service de chat" : "réaction non confirmée par le service de chat");
    };
    // Le 🤖 d'un envoi automatique : sur MON message qui vient de partir (le plus récent des
    // miens dont le texte commence comme celui envoyé, de moins de 5 minutes), jamais sur un
    // autre ; puis prouvé à la relecture. Aucun sélecteur d'emoji : celui de la page cliquait
    // le premier emoji visible (😆) au lieu du robot.
    const reactmine = async ({ thread, text, reaction }) => {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(reaction || ""))) return notSent("réaction inconnue");
      const me = await chatsvc.whoami();
      if (!me) return notSent("identité Teams inconnue");
      const want = fold(String(text || "")).slice(0, 40);
      const mine = await proven(async () => {
        const v = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(thread)}/messages`, query: { view: "msnp24Equivalent", pageSize: 20 } });
        if (!v.ok) return null;
        const when = (m) => Date.parse((m && (m.originalarrivaltime || m.composetime)) || "") || 0;
        const newest = ((v.json && v.json.messages) || []).filter(Boolean).sort((a, b) => when(b) - when(a));
        for (const m of newest) {
          if (!chatMessage.isUser(m) || mriOf(m.from) !== me) continue;
          if ((m.properties || {}).deletetime) continue;
          const at = Date.parse(m.originalarrivaltime || m.composetime || "");
          if (!Number.isFinite(at) || Date.now() - at > 5 * 60 * 1000) return null; // le plus récent des miens est trop ancien
          if (want && !fold(convertOf(m).text).startsWith(want)) return null; // le plus récent des miens n'est pas celui-là
          return m;
        }
        return null;
      }, [0, 700, 1500, 3000]);
      if (!mine) return notSent("message envoyé introuvable sur le service de chat");
      const mid = String(mine.id);
      if (convertOf(mine).reactions.includes(reaction)) return { ok: true, already: true };
      const w = await chatsvc.write("react", thread, mid, { emotions: { key: reaction, value: Date.now() } });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `réaction refusée (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getMsg(thread, mid);
        return v.ok && convertOf(v.json).reactions.includes(reaction);
      });
      return ok ? { ok: true, id: mid } : uncertain("réaction non confirmée par le service de chat");
    };
    const remove = async ({ thread, message }) => {
      const t = await target(thread, message, true);
      if (t.stale) return refused("Ce message a changé dans Teams. Recharge la conversation.");
      if (t.error) return notSent(`${t.error} : rien n'a été supprimé`);
      const me = await chatsvc.whoami();
      if (!me || mriOf(t.raw.from) !== me) return notSent("ce message n'est pas à toi : rien n'a été supprimé");
      if ((t.raw.properties || {}).deletetime) return notSent("message déjà supprimé");
      const w = await chatsvc.write("delete", thread, t.mid, null);
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `suppression refusée (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getMsg(thread, t.mid);
        return v.ok && Boolean((v.json.properties || {}).deletetime);
      });
      return ok ? { ok: true } : uncertain("suppression non confirmée par le service de chat");
    };
    // Texte brut → HTML du composeur de Teams : un paragraphe par ligne, liens cliquables.
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const linkify = (s) => s.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" title="${u}" target="_blank" rel="noreferrer noopener">${u}</a>`);
    const toHtml = (text) =>
      String(text)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => `<p>${line.trim() ? linkify(esc(line)) : "&nbsp;"}</p>`)
        .join("");
    const clientId = () => {
      const a = new Uint32Array(3);
      crypto.getRandomValues(a);
      return (String(a[0]) + String(a[1]) + String(a[2])).replace(/^0+/, "1").padEnd(19, "7").slice(0, 19);
    };
    // Citation d'une réponse (« Répondre »), écrite comme le composeur de Teams : le message cité
    // par son id, son auteur (mri et nom), son heure (ms) et un extrait.
    const PREVIEW_MAX = 200;
    const quoteHtml = (t) => {
      const raw = t.raw;
      const at = Date.parse(raw.originalarrivaltime || raw.composetime || "") || Number(t.mid);
      const preview = String(t.seen.text || "").replace(/\s+/g, " ").trim();
      const cut = preview.length > PREVIEW_MAX ? preview.slice(0, PREVIEW_MAX - 1).trimEnd() + "…" : preview;
      return (
        `<blockquote itemscope itemtype="http://schema.skype.com/Reply" itemid="${esc(t.mid)}">` +
        `<strong itemprop="mri" itemid="${esc(mriOf(raw.from))}">${esc(String(raw.imdisplayname || ""))}</strong>` +
        `<span itemprop="time" itemid="${at}"></span>` +
        `<p itemprop="preview">${esc(cut)}</p></blockquote>`
      );
    };
    // Mentions (@Nom) : chaque nom doit être celui d'UNE personne de la conversation, l'autre
    // personne d'un tête-à-tête ou un auteur récent du fil (jamais une recherche dans
    // l'annuaire : on ne mentionne que quelqu'un qui est là). Sinon rien ne part, la page mentionne.
    const MENTION = "http://schema.skype.com/Mention";
    const membersOf = async (thread) => {
      const me = await chatsvc.whoami();
      const byName = new Map(); // nom replié -> Set(mri)
      const add = (name, mri) => {
        const k = fold(name);
        if (!k || !mri || mri === me) return;
        if (!byName.has(k)) byName.set(k, new Set());
        byName.get(k).add(mri);
      };
      const one = /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(thread);
      if (one) {
        const mine = String(me || "").split(":").pop().toLowerCase();
        const other = `8:orgid:${one[1].toLowerCase() === mine ? one[2] : one[1]}`;
        const names = await chatsvc.people([other]);
        if (names[other]) add(names[other], other);
      }
      const r = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(thread)}/messages`, query: { view: "msnp24Equivalent", pageSize: 200 } });
      for (const m of (r.ok && r.json && r.json.messages) || [])
        if (m && chatMessage.isUser(m)) add(String(m.imdisplayname || ""), mriOf(m.from));
      return byName;
    };
    const resolveMentions = async (thread, names) => {
      const members = await membersOf(thread);
      const out = [];
      for (const n of names) {
        const name = String(n || "").replace(/\s+/g, " ").trim();
        const mris = members.get(fold(name));
        if (!name || !mris) return { error: `« ${name} » n'est pas dans cette conversation` };
        if (mris.size > 1) return { error: `plusieurs « ${name} » dans cette conversation` };
        out.push({ name, mri: [...mris][0] });
      }
      return { people: out };
    };
    // Texte avec « @Nom » → HTML du composeur : un élément de mention par mot du nom, chacun
    // avec son itemid, et la liste `properties.mentions` qui relie chaque itemid à la personne.
    const withMentions = (text, people) => {
      const list = [];
      const line = (s) => {
        let html = "";
        let rest = s;
        while (rest) {
          let best = null;
          for (const p of people) {
            const i = rest.toLowerCase().indexOf("@" + p.name.toLowerCase());
            if (i >= 0 && (!best || i < best.i || (i === best.i && p.name.length > best.p.name.length))) best = { i, p };
          }
          if (!best) {
            html += linkify(esc(rest));
            break;
          }
          html += linkify(esc(rest.slice(0, best.i)));
          html += best.p.name
            .split(" ")
            .map((word) => {
              const itemid = list.length;
              list.push({ "@type": MENTION, itemid, mri: best.p.mri, mentionType: "person", displayName: word });
              return `<span itemscope itemtype="${MENTION}" itemid="${itemid}">${esc(word)}</span>`;
            })
            .join(" ");
          rest = rest.slice(best.i + 1 + best.p.name.length);
        }
        return html;
      };
      const html = String(text)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((l) => `<p>${l.trim() ? line(l) : "&nbsp;"}</p>`)
        .join("");
      return { html, list };
    };
    const send = async ({ thread, text, reply, mentions }) => {
      const body = String(text || "").trim();
      if (!body) return notSent("message vide");
      if (body.length > 28000) return notSent("message trop long");
      const wanted = Array.isArray(mentions) ? mentions.slice(0, 20) : [];
      let content = null;
      let mentioned = [];
      if (wanted.length) {
        const m = await resolveMentions(thread, wanted);
        if (m.error) return notSent(`${m.error} : rien n'a été envoyé`);
        const w = withMentions(body, m.people);
        if (w.list.length === 0) return notSent("aucune mention « @Nom » dans le texte : rien n'a été envoyé");
        content = w.html;
        mentioned = w.list;
      }
      // Réponse citée : le message cité doit être celui que l'utilisateur a vu (id, auteur, texte).
      let quote = "";
      if (reply) {
        const t = await target(thread, reply);
        if (t.error) return notSent(`${t.error} : rien n'a été envoyé`);
        if ((t.raw.properties || {}).deletetime) return notSent("message cité supprimé : rien n'a été envoyé");
        quote = quoteHtml(t);
      }
      const me = await chatsvc.whoami();
      const names = me ? await chatsvc.people([me]) : {};
      const cid = clientId();
      const html = quote + (content || toHtml(body));
      const expected = messageParts(chatMessage.parseHtml(html)).text;
      const w = await chatsvc.write("send", thread, null, {
        content: html,
        messagetype: "RichText/Html",
        contenttype: "text",
        amsreferences: [],
        clientmessageid: cid,
        imdisplayname: names[me] || "",
        properties: { importance: "", subject: "", ...(mentioned.length ? { mentions: JSON.stringify(mentioned) } : {}) },
      });
      if (!w.sent) return notSent(w.error);
      // Preuve : le message relu sur le service, retrouvé par son clientmessageid.
      const found = await proven(async () => {
        const v = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(thread)}/messages`, query: { view: "msnp24Equivalent", pageSize: 20 } });
        const hit = v.ok && ((v.json && v.json.messages) || []).find((m) => m && m.clientmessageid === cid);
        if (!hit) return null;
        const seen = convertOf(hit);
        if (seen.text !== expected || (quote && chatMessage.quoteSource(hit.content) !== quote)) return null;
        if (wanted.length && !wanted.every((name) => seen.mentions.map(fold).includes(fold(name)))) return null;
        return { id: String(hit.id) };
      }, w.ok ? [0, 700, 1500, 3000] : [0, 1500]);
      if (found) return { ok: true, id: found.id };
      // Refusé net par le service et absent à la relecture : rien n'est parti.
      if (!w.ok && !w.unknown && w.status >= 400 && w.status < 500) return notSent(`envoi refusé par le service de chat (HTTP ${w.status})`);
      return uncertain("envoi non confirmé : vérifie dans Teams avant de renvoyer");
    };
    // Modifier le texte d'un de SES messages en conservant la citation et les aperçus utiles.
    // Les transferts, mentions et pièces jointes nécessitent un éditeur qui les préserve.
    const edit = async ({ thread, message, text }) => {
      const body = String(text || "").trim();
      if (!body) return refused("message vide : rien n'a été modifié");
      if (body.length > 28000) return refused("message trop long : rien n'a été modifié");
      const t = await target(thread, message, true);
      if (t.stale) return refused("Ce message a changé dans Teams. Recharge la conversation.");
      if (t.error) return notSent(`${t.error} : rien n'a été modifié`);
      const me = await chatsvc.whoami();
      if (!me || mriOf(t.raw.from) !== me) return notSent("ce message n'est pas à toi : rien n'a été modifié");
      if ((t.raw.properties || {}).deletetime) return refused("message supprimé : rien n'a été modifié");
      const s = t.seen;
      if (s.forward || s.mentions.length || s.files.length || s.images.length)
        return refused("message transféré, avec mention ou pièce jointe : modifie-le dans Teams");
      const quote = chatMessage.quoteSource(t.raw.content);
      if (quote === null || (s.quote && !quote))
        return refused("citation non reconnue : modifie ce message dans Teams");
      if (messageRevision(s.text) === messageRevision(body)) return { ok: true, already: true };
      const html = toHtml(body);
      const oldParts = messageParts(chatMessage.parseHtml(t.raw.content));
      if (oldParts.cards.length) return refused("carte intégrée au message : modifie-le dans Teams");
      const newParts = messageParts(chatMessage.parseHtml(html));
      const previous = t.raw.properties || {};
      let stored = previous.links || [];
      try {
        if (typeof stored === "string") stored = JSON.parse(stored);
      } catch {
        return refused("aperçu Teams illisible : modifie le message dans Teams");
      }
      if (!Array.isArray(stored)) return refused("aperçu Teams illisible : modifie le message dans Teams");
      const links = stored.filter((l) => l?.url && newParts.links.some((link) => link.url === l.url));
      const properties = { importance: previous.importance || "", subject: previous.subject || "" };
      if (previous.links) properties.links = JSON.stringify(links);
      const previews = convertOf({ ...t.raw, content: html, properties }).cards;
      const w = await chatsvc.write("edit", thread, t.mid, {
        content: quote + html,
        messagetype: "RichText/Html",
        contenttype: "text",
        amsreferences: [],
        imdisplayname: String(t.raw.imdisplayname || ""),
        properties,
      });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `modification refusée (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getMsg(thread, t.mid);
        if (!v.ok) return false;
        const after = convertOf(v.json);
        return after.edited && after.text === newParts.text && chatMessage.quoteSource(v.json.content) === quote &&
          JSON.stringify(after.cards) === JSON.stringify(previews);
      });
      return ok ? { ok: true } : uncertain("modification non confirmée par le service de chat");
    };
    // Masquer (ou réafficher) une conversation dans la liste de Teams, comme son menu
    // « Masquer » : propriété « hidden » de la conversation, puis relue. Teams la réaffiche
    // d'elle-même au prochain message.
    // Relevé dans le code de Teams (28/11/2026) : « Masquer » (mutation setChatVisibility) écrit
    // la propriété de conversation `unpinnedTime` = l'heure du masquage, et `null` pour
    // réafficher. Écrire `hidden` était refusé (HTTP 400, vu en direct). Teams écrit aussi
    // `historyHiddenTime`, qui cache l'historique d'avant quand la conversation revient : Trame
    // ne l'écrit pas (l'historique reste visible). Masquée tant que `unpinnedTime` est plus
    // récent que le dernier message ; un fil de réunion peut aussi porter `threadProperties.hidden`.
    const isHidden = (json) => {
      const at = Number(((json && json.properties) || {}).unpinnedTime) || 0;
      const last = Date.parse(((json && json.lastMessage) || {}).originalarrivaltime || "") || 0;
      if (at > 0 && at >= last) return true;
      const v = ((json && json.threadProperties) || {}).hidden;
      return v === true || String(v) === "true";
    };
    const hide = async ({ thread, hidden }) => {
      const want = hidden === false ? "false" : "true";
      // Teams ne propose pas de masquer la conversation avec soi-même (refusée en HTTP 400).
      if (thread === "48:notes") return notSent("Teams ne masque pas ta conversation avec toi-même");
      const r = await getConv(thread);
      if (!r.ok || !r.json) return notSent(r.error || "conversation introuvable sur le service de chat");
      if (isHidden(r.json) === (want === "true")) return { ok: true, already: true };
      const w = await chatsvc.write("hide", thread, null, { unpinnedTime: want === "true" ? Date.now() : null });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `${want === "true" ? "masquage" : "réaffichage"} refusé (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getConv(thread);
        return v.ok && isHidden(v.json) === (want === "true");
      });
      return ok ? { ok: true } : uncertain(`${want === "true" ? "masquage" : "réaffichage"} non confirmé par le service de chat`);
    };
    // Couper (ou rétablir) les notifications de la conversation, comme son menu « Désactiver
    // les notifications » : Teams (setChatConversationMuteStatus) écrit la propriété de
    // conversation « alerts » = "false" pour couper, "true" pour rétablir (relevé dans son code).
    const isMuted = (json) => String(((json && json.properties) || {}).alerts || "") === "false";
    const mute = async ({ thread, muted }) => {
      const want = muted !== false;
      const r = await getConv(thread);
      if (!r.ok || !r.json) return notSent(r.error || "conversation introuvable sur le service de chat");
      if (isMuted(r.json) === want) return { ok: true, already: true };
      const w = await chatsvc.write("mute", thread, null, { alerts: want ? "false" : "true" });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `${want ? "sourdine" : "réactivation"} refusée (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const v = await getConv(thread);
        return v.ok && isMuted(v.json) === want;
      });
      return ok ? { ok: true } : uncertain(`${want ? "sourdine" : "réactivation"} non confirmée par le service de chat`);
    };
    // Pièces jointes par les services (§ 21) : la citation, les mentions et la preuve d'un envoi
    // servent aussi au bloc « attach », qui écrit le même message avec ses pièces jointes.
    attachPorts.compose = { notSent, uncertain, proven, target, quoteHtml, resolveMentions, withMentions, toHtml, clientId, fold, convertOf };
    const run = { markread, react, reactmine, delete: remove, send, edit, hide, mute };
    return async (args) => {
      const kind = String((args && args.kind) || "");
      if (!run[kind]) return notSent("geste inconnu");
      if (!/^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/.test(String(args.thread || "")))
        return notSent("conversation sans identifiant Teams");
      try {
        return await run[kind](args);
      } catch (err) {
        return uncertain(String((err && err.message) || err));
      }
    };
  })();

  /* attach:début */
  // --- Message avec pièces jointes envoyé par les services, DANS la page (§ 21) ---
  // Avant : la conversation était ouverte dans la page, le fichier donné au champ fichier de
  // Teams, et le pont attendait l'interface de téléversement (lent, refusé pendant un appel, cassé
  // par un changement de l'interface). Ici, sans toucher à la page :
  //   - image (png, jpeg, gif, reconnue par son extension ET ses premiers octets) : objet AMS
  //     lisible par la conversation seulement (`POST {ams}/v1/objects`, `PUT …/content/imgpsh`),
  //     puis une `<img itemtype="http://schema.skype.com/AMSImage">` dans le corps du message ;
  //   - autre fichier : OneDrive de l'utilisateur, dossier « Microsoft Teams Chat Files » (Graph :
  //     nom libre, `createUploadSession`, morceaux multiples de 320 Kio avec `Content-Range`,
  //     reprise sur `nextExpectedRanges`), partage en lecture aux autres membres (`invite`), puis
  //     `properties.files` dans le message ;
  //   - le message part par le service de chat, comme un envoi simple (citation et mentions
  //     comprises), puis il est RELU par son `clientmessageid` : pièces jointes présentes ou rien.
  // Modèle de sûreté du § 6 : tout est vérifié localement d'abord ; UN essai par écriture ; trois
  // réponses seulement :
  //   - `ok` prouvé à la relecture ;
  //   - `attempted: false` : aucun message n'est parti (ce qui a été téléversé est supprimé, au
  //     mieux) → la page envoie comme avant ;
  //   - `uncertain` : le message est peut-être (ou en partie) parti → jamais refait, et les
  //     fichiers téléversés sont GARDÉS (un message parti ne doit pas pointer sur un fichier supprimé).
  // PRIVÉ À LA PAGE : jetons, adresse de téléversement (elle porte une autorisation), identifiants
  // de lecteur et de fichier, liens. Le moteur ne reçoit que { ok, id, images, files } ou une
  // raison d'une ligne faite de statuts.
  // Logique portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
  // crates/chatsvc/assets/ams_upload.js, crates/graph/src/files.rs (nom libre, morceaux, reprise,
  // partage, suppression) et crates/core/src/chat_send.rs (`<img>` AMS, `properties.files`).
  // NON VÉRIFIÉ EN DIRECT : voir docs/teams-web-api.md, § 21 ; l'auto-test `chatattachtest`
  // (conversation avec soi-même seulement) est fait pour ça.
  const chatAttach = (() => {
    // Conversations (jamais un canal : ses fichiers vont dans le dossier du canal, par la page).
    const CONV = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces)|48:notes)$/;
    const NOTES = "48:notes";
    // Mêmes limites que backend/attachments.py et ui/src/lib/attachments.ts.
    const MAX_FILES = 3;
    const MAX_FILE_BYTES = 10 * 1024 * 1024;
    const MAX_TOTAL_BYTES = 15 * 1024 * 1024;
    const MAX_NAME = 180;
    const MAX_TEXT = 28000;
    const GRAPH = "https://graph.microsoft.com";
    const FILES_SCOPE = "Files.ReadWrite";
    const FOLDER = "Microsoft Teams Chat Files";
    const CHUNK_UNIT_BYTES = 327680; // 320 Kio : chaque morceau en est un multiple, sauf le dernier
    const UPLOAD_CHUNK_BYTES = 4 * CHUNK_UNIT_BYTES;
    const MAX_CHUNK_RETRIES = 3;
    const MAX_NAME_ATTEMPTS = 50;
    const MAX_RECIPIENTS = 150;
    const FILE_TYPE = "http://schema.skype.com/File";
    const IMAGE_TYPE = "http://schema.skype.com/AMSImage";
    const ID = /^[A-Za-z0-9!_.-]{1,200}$/; // identifiant de lecteur (« b!… ») ou de fichier
    const AMS_ID = /^[A-Za-z0-9-]{1,200}$/;
    // Site SharePoint / OneDrive du locataire : https, port par défaut, sans identifiants.
    const SITE_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.sharepoint\.com$/i;
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));

    // --- Logique pure ---
    // Nom de fichier tel que le moteur le donne (déjà nettoyé) : sinon rien ne part.
    const nameOk = (name) =>
      typeof name === "string" && name.length > 0 && name.length <= MAX_NAME && !/[\u0000-\u001f<>:"/\\|?*]/.test(name) && name === name.trim() && !name.endsWith(".");
    // Taille en octets d'un contenu base64, -1 s'il n'en est pas un. Sans le décoder.
    const b64Size = (data) => {
      if (typeof data !== "string" || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return -1;
      const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
      return (data.length / 4) * 3 - pad;
    };
    // Décodage par tranches, dans un seul tampon de la taille du fichier (jamais une chaîne
    // binaire de la taille du fichier en plus).
    const b64Bytes = (data, size) => {
      const out = new Uint8Array(size);
      const step = 4 * 65536;
      let o = 0;
      for (let i = 0; i < data.length; i += step) {
        const bin = atob(data.slice(i, i + step));
        for (let j = 0; j < bin.length; j++) out[o++] = bin.charCodeAt(j);
      }
      return out;
    };
    // Image envoyée dans le corps du message : png, jpeg ou gif, par son extension ET par ses
    // premiers octets (un fichier renommé n'est jamais envoyé comme image). « » : fichier.
    const sniff = (head) => {
      if (head.startsWith("\x89PNG\r\n\x1a\n")) return "png";
      if (head.startsWith("\xff\xd8\xff")) return "jpeg";
      if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "gif";
      return "";
    };
    const imageKind = (name, data) => {
      const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(String(name)) || ["", ""])[1].toLowerCase();
      const want = ext === "png" ? "png" : ext === "jpg" || ext === "jpeg" ? "jpeg" : ext === "gif" ? "gif" : "";
      if (!want) return "";
      let head = "";
      try {
        head = atob(String(data).slice(0, 24));
      } catch {}
      return sniff(head) === want ? want : "";
    };
    // Vérification locale de tout ce que le moteur a donné : { items } ou { error }.
    const checkFiles = (files) => {
      if (!Array.isArray(files) || !files.length) return { error: "aucune pièce jointe" };
      if (files.length > MAX_FILES) return { error: `${MAX_FILES} fichiers au plus par envoi` };
      const items = [];
      let total = 0;
      for (const f of files) {
        const name = f && f.name;
        if (!nameOk(name)) return { error: "nom de fichier refusé" };
        const size = b64Size(f.data);
        if (size < 0) return { error: `« ${name} » : contenu illisible` };
        if (!size) return { error: `« ${name} » est vide` };
        if (size > MAX_FILE_BYTES) return { error: `« ${name} » dépasse 10 Mo` };
        total += size;
        if (total > MAX_TOTAL_BYTES) return { error: "les fichiers dépassent 15 Mo au total" };
        items.push({ name, size, data: f.data, image: imageKind(name, f.data), source: f });
      }
      return { items };
    };
    // Morceau qui commence à `start` : bornes incluses, multiple de 320 Kio sauf le dernier.
    const chunkRangeAt = (start, total) => [start, Math.min(start + UPLOAD_CHUNK_BYTES, total) - 1];
    const chunkRanges = (total) => {
      const out = [];
      for (let start = 0; start < total; ) {
        const r = chunkRangeAt(start, total);
        out.push(r);
        start = r[1] + 1;
      }
      return out;
    };
    const contentRange = (start, end, total) => `bytes ${start}-${end}/${total}`;
    // Premier octet encore attendu par le serveur (`nextExpectedRanges: ["1310720-"]`), ou null.
    const nextExpectedStart = (body) => {
      const first = body && Array.isArray(body.nextExpectedRanges) ? body.nextExpectedRanges[0] : null;
      const m = typeof first === "string" ? /^(\d{1,15})-/.exec(first) : null;
      return m ? Number(m[1]) : null;
    };
    // « plan.pdf », « plan 1.pdf », « plan 2.pdf »… (conflictBehavior=rename n'est pas honoré
    // par les sessions de téléversement : un envoi du même nom remplacerait le fichier).
    const numberedName = (name, n) => {
      if (!n) return name;
      const dot = name.lastIndexOf(".");
      return dot > 0 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`;
    };
    // « "{GUID},3" » → GUID : l'identifiant de la pièce jointe dans le message.
    const etagGuid = (etag) => {
      const m = /\{([^{}]+)\}/.exec(String(etag || ""));
      return m && /^[A-Za-z0-9-]{1,64}$/.test(m[1]) ? m[1] : "";
    };
    // « https://locataire-my.sharepoint.com/personal/ana/ » pour un fichier de ce site.
    const siteUrl = (url) => {
      for (const seg of ["/personal/", "/sites/"]) {
        const at = url.indexOf(seg);
        if (at < 0) continue;
        const start = at + seg.length;
        const end = url.indexOf("/", start);
        if (end >= 0) return url.slice(0, end + 1);
      }
      return "";
    };
    const segment = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    // Une adresse https d'un site SharePoint du locataire, telle quelle ; « » sinon.
    const siteAddress = (raw) => {
      const s = typeof raw === "string" ? raw : "";
      if (!s || s.length > 2000 || /[\s\\]/.test(s)) return "";
      try {
        const u = new URL(s);
        return u.protocol === "https:" && !u.username && !u.password && !u.port && SITE_HOST.test(u.hostname) ? s : "";
      } catch {
        return "";
      }
    };
    // L'entrée de `properties.files` que Teams écrit pour un fichier OneDrive partagé. Trame en
    // relit `fileName`, `objectUrl` et `fileType` (chatMessage, filesFrom).
    const fileEntry = (f) => {
      const ext = f.name.includes(".") ? f.name.split(".").pop().toLowerCase() : "";
      const site = siteUrl(f.url);
      return {
        "@type": FILE_TYPE,
        version: 2,
        id: f.guid,
        itemid: f.guid,
        baseUrl: site,
        type: ext,
        fileType: ext,
        title: f.name,
        fileName: f.name,
        state: "active",
        objectUrl: f.url,
        fileInfo: { itemId: null, fileUrl: f.url, siteUrl: site, serverRelativeUrl: "", shareUrl: null, shareId: null },
        fileChicletState: { serviceName: "p2p", state: "active" },
        permissionScope: "users",
      };
    };
    const imageTag = (img) => `<p><img itemtype="${IMAGE_TYPE}" itemscope="" src="${img.url}" itemid="${img.id}" alt="image"></p>`;
    // Les autres membres, par leur identifiant d'annuaire : ceux à qui le fichier est partagé.
    // Un membre hors du locataire : rien ne part (la page partage comme Teams sait le faire).
    const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const recipientsOf = (conv, me, members) => {
      const mine = String(me || "").split(":").pop().toLowerCase();
      if (!GUID.test(mine)) return { error: "identité Teams inconnue" };
      if (conv === NOTES) return { list: [] };
      const one = /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(conv);
      let ids;
      if (one) ids = [one[1], one[2]].map((g) => g.toLowerCase());
      else {
        if (!Array.isArray(members)) return { error: "membres de la conversation illisibles" };
        ids = [];
        for (const m of members) {
          const mri = String((m && m.id) || "");
          if (/^28:/.test(mri)) continue; // application (bot) : pas de fichier à lui partager
          const g = /^8:orgid:(.+)$/i.exec(mri);
          if (!g || !GUID.test(g[1])) return { error: "un membre de la conversation n'est pas un compte du locataire" };
          ids.push(g[1].toLowerCase());
        }
      }
      if (ids.some((g) => !GUID.test(g)) || !ids.includes(mine)) return { error: "membres de la conversation illisibles" };
      const list = Array.from(new Set(ids.filter((g) => g !== mine)));
      if (!list.length) return { error: "aucun autre membre connu dans la conversation" };
      if (list.length > MAX_RECIPIENTS) return { error: "trop de membres pour partager le fichier par l'API" };
      return { list };
    };
    // Structure d'une valeur : noms de champs et types, jamais une valeur.
    const KEY = /^[A-Za-z@_$][A-Za-z0-9@_.$-]{0,59}$/;
    const shapeOf = (v, depth = 0) => {
      if (v === null || v === undefined) return "null";
      if (Array.isArray(v)) return { array: v.length, item: v.length ? shapeOf(v[0], depth + 1) : "null" };
      if (typeof v !== "object") return typeof v;
      if (depth > 4) return "object";
      const out = {};
      for (const [k, x] of Object.entries(v).slice(0, 60)) if (KEY.test(k)) out[k] = shapeOf(x, depth + 1);
      return out;
    };
    // Ce qui compte dans un message avec pièces jointes : champs du message, noms des propriétés,
    // forme de `properties.files` (et son encodage), noms des attributs des `<img>`.
    const messageShape = (m) => {
      const props = m && m.properties && typeof m.properties === "object" ? m.properties : {};
      let files = props.files;
      let encoding = files == null ? "absent" : Array.isArray(files) ? "array" : typeof files === "string" ? "json" : "other";
      if (typeof files === "string")
        try {
          files = JSON.parse(files);
        } catch {
          files = null;
          encoding = "unreadable";
        }
      const img = [];
      for (const tag of String((m && m.content) || "").match(/<img\b[^>]{0,4000}>/gi) || [])
        for (const a of tag.match(/\s[A-Za-z][A-Za-z0-9:_-]{0,40}(?==)/g) || []) if (!img.includes(a.trim().toLowerCase()) && img.length < 30) img.push(a.trim().toLowerCase());
      const fields = {};
      for (const k of ["messagetype", "contenttype", "content", "clientmessageid", "amsreferences"]) fields[k] = shapeOf(m ? m[k] : null);
      const properties = {};
      for (const [k, v] of Object.entries(props).slice(0, 60)) if (KEY.test(k)) properties[k] = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
      return { fields, properties, files_encoding: encoding, files: shapeOf(Array.isArray(files) ? files : null), img: img.sort() };
    };
    const flat = (shape, at, out) => {
      if (shape && typeof shape === "object" && !Array.isArray(shape)) {
        if ("array" in shape && "item" in shape) flat(shape.item, `${at}[]`, out);
        else for (const [k, v] of Object.entries(shape)) flat(v, at ? `${at}.${k}` : k, out);
      } else if (Array.isArray(shape)) for (const k of shape) out.set(`${at}@${k}`, "attr");
      else out.set(at, String(shape));
      return out;
    };
    // Ce que le service a gardé par rapport à ce qui a été écrit : chemins seulement.
    const shapeDiff = (written, stored) => {
      const w = flat(written, "", new Map());
      const s = flat(stored, "", new Map());
      const names = (it) => Array.from(it).sort().slice(0, 80);
      return {
        missing: names([...w.keys()].filter((k) => !s.has(k))),
        added: names([...s.keys()].filter((k) => !w.has(k))),
        changed: names([...w.keys()].filter((k) => s.has(k) && s.get(k) !== w.get(k))),
      };
    };

    // --- Appels ---
    // Un appel hors du service de chat : jamais de cookies, jamais de redirection suivie (un
    // jeton ne part que vers l'hôte visé), délai borné, et hors de la capture réseau du pont
    // (`attachPorts.call`) : le chemin d'un appel Graph porte le nom du fichier.
    const call = async (url, init, ms) => {
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
      try {
        return await attachPorts.call(url, { credentials: "omit", redirect: "manual", cache: "no-store", referrerPolicy: "no-referrer", ...init, ...(ctl ? { signal: ctl.signal } : {}) });
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const jsonOf = async (res) => {
      try {
        const text = await res.text();
        const json = text && text.length <= 400000 ? JSON.parse(text) : null;
        return json && typeof json === "object" && !Array.isArray(json) ? json : null;
      } catch {
        return null;
      }
    };
    // Un appel Graph signé ici (jeton MSAL de la page, § 17). UN essai ; seule une LECTURE
    // refusée en 401 est refaite une fois avec un jeton renouvelé de force (rien n'a été écrit).
    //   { ok, sent, status, json } ; { sent: false } sans jeton ; { unknown: true } sans réponse.
    const graph = async (st, method, url, body) => {
      for (let renewed = false; ; ) {
        if (!st.token) {
          const t = await msal.token(GRAPH, FILES_SCOPE, renewed ? { force: true } : {});
          if (!t || !t.token) return { ok: false, sent: false, status: 0, json: null };
          st.token = t.token;
        }
        let res;
        try {
          const headers = { Authorization: `Bearer ${st.token}`, Accept: "application/json" };
          if (body !== undefined) headers["Content-Type"] = "application/json";
          res = await call(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, 30000);
        } catch {
          return { ok: false, sent: true, unknown: true, status: 0, json: null };
        }
        const status = Number(res.status) || 0;
        if (status === 401) {
          st.token = null;
          if (method === "GET" && !renewed) {
            renewed = true;
            continue;
          }
        }
        return { ok: Boolean(res.ok), sent: true, status, json: await jsonOf(res) };
      }
    };
    const folderItem = (name) => `${GRAPH}/v1.0/me/drive/root:/${segment(FOLDER)}/${segment(name)}`;
    const driveItem = (f) => `${GRAPH}/v1.0/drives/${segment(f.drive)}/items/${segment(f.item)}`;
    // Téléverse un fichier dans « Microsoft Teams Chat Files ». `made` note ce qui existe (pour le
    // supprimer si le message ne part pas), `tr` les statuts (auto-test).
    //   { ok, drive, item, guid, url, name } ou { ok: false, error }.
    const upload = async (st, name, bytes, made, tr) => {
      const total = bytes.length;
      let stored = "";
      for (let n = 0; n < MAX_NAME_ATTEMPTS && !stored; n++) {
        const candidate = numberedName(name, n);
        const r = await graph(st, "GET", folderItem(candidate));
        tr.lookup = r.status;
        if (!r.sent) return { ok: false, error: "pas de jeton Graph pour OneDrive" };
        if (r.status === 404) stored = candidate;
        else if (!r.ok) return { ok: false, error: `OneDrive : recherche d'un nom libre refusée (HTTP ${r.status})` };
      }
      if (!stored) return { ok: false, error: "OneDrive : aucun nom libre pour ce fichier" };
      const created = await graph(st, "POST", `${folderItem(stored)}:/createUploadSession`, { item: { "@microsoft.graph.conflictBehavior": "fail" } });
      tr.session = created.status;
      // L'adresse de téléversement porte sa propre autorisation : elle reste ici, et n'est
      // acceptée que sur un site SharePoint du locataire.
      const target = created.ok && created.json ? siteAddress(created.json.uploadUrl) : "";
      if (!target) return { ok: false, error: created.ok ? "OneDrive : adresse de téléversement inattendue" : `OneDrive : téléversement refusé (HTTP ${created.status})` };
      const pending = { url: target, stored, total };
      made.pending.push(pending);
      let offset = 0;
      let failures = 0;
      let done = null;
      while (offset < total && !done) {
        const [start, end] = chunkRangeAt(offset, total);
        let res = null;
        try {
          // Une vue sur le tampon du fichier : aucun octet copié. Pas d'en-tête d'autorisation.
          res = await call(target, { method: "PUT", headers: { "Content-Range": contentRange(start, end, total), "Content-Type": "application/octet-stream" }, body: bytes.subarray(start, end + 1) }, 120000);
        } catch {}
        const status = res ? Number(res.status) || 0 : 0;
        tr.chunks = (tr.chunks || 0) + 1;
        if (status === 200 || status === 201) {
          done = (await jsonOf(res)) || {};
        } else if (status === 202) {
          failures = 0;
          offset = end + 1;
        } else if (status >= 400 && status < 500 && ![408, 416, 429].includes(status)) {
          return { ok: false, error: `OneDrive a refusé le fichier (HTTP ${status})` };
        } else {
          // Réseau, 5xx, 408, 416, 429 : le protocole de reprise dit où en est le serveur.
          if (++failures > MAX_CHUNK_RETRIES) return { ok: false, error: `OneDrive : téléversement interrompu (HTTP ${status || "réseau"})` };
          tr.resumed = (tr.resumed || 0) + 1;
          await pause(400 * failures);
          let next = null;
          try {
            const seen = await call(target, { method: "GET", headers: { Accept: "application/json" } }, 30000);
            next = seen.ok ? nextExpectedStart(await jsonOf(seen)) : null;
          } catch {}
          if (next !== null) offset = Math.min(next, total);
        }
      }
      if (!done) return { ok: false, error: "OneDrive : le dernier morceau n'a pas terminé le téléversement" };
      const drive = done.parentReference && done.parentReference.driveId;
      if (typeof done.id !== "string" || typeof drive !== "string" || !ID.test(done.id) || !ID.test(drive))
        return { ok: false, error: "OneDrive : fichier téléversé sans identifiants lisibles" };
      const file = { drive, item: done.id };
      made.pending.splice(made.pending.indexOf(pending), 1);
      made.files.push(file);
      // Preuve du téléversement : le fichier relu, à la bonne taille, avec son adresse.
      const seen = await graph(st, "GET", `${driveItem(file)}?$select=id,name,size,eTag,webUrl,webDavUrl,parentReference`);
      tr.item = seen.status;
      if (!seen.ok || !seen.json) return { ok: false, error: `OneDrive : fichier téléversé illisible (HTTP ${seen.status})` };
      if (Number(seen.json.size) !== total) return { ok: false, error: "OneDrive : taille du fichier téléversé inattendue" };
      const guid = etagGuid(seen.json.eTag) || etagGuid(done.eTag);
      const url = siteAddress(seen.json.webDavUrl) || siteAddress(seen.json.webUrl);
      if (!guid || !url) return { ok: false, error: "OneDrive : fichier téléversé sans identifiant de pièce jointe ou sans adresse" };
      return { ok: true, ...file, guid, url, name };
    };
    // Lecture pour les autres membres de la conversation, sans mail d'invitation.
    const share = async (st, file, recipients, tr) => {
      if (!recipients.length) {
        tr.share = 0; // conversation avec soi-même : rien à partager
        return { ok: true };
      }
      const r = await graph(st, "POST", `${driveItem(file)}/invite`, {
        recipients: recipients.map((id) => ({ objectId: id })),
        roles: ["read"],
        requireSignIn: true,
        sendInvitation: false,
      });
      tr.share = r.status;
      if (r.ok) return { ok: true };
      const code = String((r.json && r.json.error && r.json.error.code) || "");
      return { ok: false, error: /^sharingFailed$/i.test(code) ? "le locataire refuse ce partage (sharingFailed)" : `partage du fichier refusé (HTTP ${r.status || "réseau"})` };
    };
    // Supprime, au mieux, ce qui a été téléversé pour un message qui n'est pas parti.
    //   { orphans } : fichiers OneDrive qui n'ont pas pu être supprimés ; { images } : objets AMS
    //   restés (invisibles : aucun message ne les référence, lisibles par la conversation seule).
    const cleanup = async (st, made) => {
      let orphans = 0;
      let images = 0;
      for (const f of made.files.splice(0)) {
        const r = await graph(st, "DELETE", driveItem(f));
        if (!r.ok && r.status !== 404) orphans++;
      }
      for (const p of made.pending.splice(0)) {
        try {
          await call(p.url, { method: "DELETE" }, 15000); // session de téléversement abandonnée
        } catch {}
        // Téléversement peut-être terminé sans réponse : le fichier retrouvé par son nom (libre
        // un instant plus tôt), à la même taille et créé à l'instant, est supprimé.
        const r = await graph(st, "GET", folderItem(p.stored));
        if (r.status === 404) continue;
        const j = r.ok && r.json ? r.json : null;
        const mine = j && typeof j.id === "string" && ID.test(j.id) && Number(j.size) === p.total && Date.now() - Date.parse(String(j.createdDateTime || "")) < 15 * 60 * 1000;
        const gone = mine ? await graph(st, "DELETE", `${GRAPH}/v1.0/me/drive/items/${segment(j.id)}`) : null;
        if (!gone || (!gone.ok && gone.status !== 404)) orphans++;
      }
      for (const id of made.images.splice(0)) {
        const r = await attachPorts.ams.call("remove", id);
        if (!r.ok && r.status !== 404) images++;
      }
      return { orphans, images };
    };

    // --- L'envoi ---
    // `trace` (auto-test) reçoit les statuts, ce qui a été écrit et ce que le service a gardé.
    const pipeline = async ({ thread, text, files, reply, mentions, allow_files, budget_s } = {}, trace, flags = {}) => {
      const P = attachPorts.compose;
      const AMS = attachPorts.ams;
      const tr = trace || {};
      const notSent = (stage, error, extra = {}) => ({ ...P.notSent(error, extra), stage });
      const uncertain = (stage, error, extra = {}) => ({ ...P.uncertain(error), ...extra, stage });
      const until = Date.now() + Math.max(20, Math.min(600, Number(budget_s) || 120)) * 1000;
      // 1. Tout ce qui se vérifie ici, avant le moindre appel.
      const conv = String(thread || "");
      if (!CONV.test(conv)) return notSent("check", "conversation sans identifiant Teams (ou canal) : la page envoie");
      const body = String(text || "").trim();
      if (body.length > MAX_TEXT) return notSent("check", "message trop long");
      const checked = checkFiles(files);
      if (checked.error) return notSent("check", checked.error);
      const items = checked.items;
      const docs = items.filter((f) => !f.image);
      const pictures = items.filter((f) => f.image);
      if (docs.length && allow_files !== true) return notSent("check", "fichiers par l'API désactivés (réglage teams_web.files_api) : la page les envoie");
      // 2. Lectures seulement : mentions, message cité, identité, stockage, membres, jeton.
      const wanted = Array.isArray(mentions) ? mentions.slice(0, 20) : [];
      if (wanted.length && !body) return notSent("check", "mention sans texte : rien n'a été envoyé");
      let content = "";
      let mentioned = [];
      if (wanted.length) {
        const m = await P.resolveMentions(conv, wanted);
        if (m.error) return notSent("verify", `${m.error} : rien n'a été envoyé`);
        const w = P.withMentions(body, m.people);
        if (w.list.length === 0) return notSent("verify", "aucune mention « @Nom » dans le texte : rien n'a été envoyé");
        content = w.html;
        mentioned = w.list;
      } else if (body) content = P.toHtml(body);
      let quote = "";
      if (reply) {
        const t = await P.target(conv, reply);
        if (t.error) return notSent("verify", `${t.error} : rien n'a été envoyé`);
        if ((t.raw.properties || {}).deletetime) return notSent("verify", "message cité supprimé : rien n'a été envoyé");
        quote = P.quoteHtml(t);
      }
      const me = await chatsvc.whoami();
      if (!me) return notSent("verify", "identité Teams inconnue");
      const names = await chatsvc.people([me]);
      let origin = "";
      if (pictures.length) {
        origin = await AMS.origin();
        if (!origin) return notSent("verify", "stockage d'images de Teams inconnu de la session");
      }
      const st = { token: null };
      let recipients = [];
      if (docs.length) {
        let members = null;
        if (conv !== NOTES && !/@unq\.gbl\.spaces$/.test(conv)) {
          const r = await chatsvc.get({ path: `/v1/threads/${encodeURIComponent(conv)}`, query: { view: "msnp24Equivalent" } });
          members = r.ok && r.json ? r.json.members : null;
        }
        const who = recipientsOf(conv, me, members);
        if (who.error) return notSent("verify", `${who.error} : la page envoie le fichier`);
        recipients = who.list;
        const t = await msal.token(GRAPH, FILES_SCOPE);
        if (!t || !t.token) return notSent("token", "pas de jeton Graph pour OneDrive");
        st.token = t.token;
      }
      // 3. Téléversements. Rien n'est visible de personne tant que le message n'est pas parti :
      //    au moindre échec, ce qui a été téléversé est supprimé et la page prend le relais.
      const made = { files: [], pending: [], images: [] };
      flags.wrote = true;
      const abort = async (stage, error) => {
        const left = await cleanup(st, made);
        if (trace) trace.cleaned = left;
        return notSent(stage, error, { ...(left.orphans ? { orphans: left.orphans } : {}), ...(left.images ? { images_left: left.images } : {}) });
      };
      const sentFiles = [];
      const sentImages = [];
      for (const f of items) {
        if (until - Date.now() < 15000) return abort("upload", "délai dépassé avant la fin des téléversements : rien n'a été envoyé");
        const bytes = b64Bytes(f.data, f.size);
        f.data = f.source.data = null; // le contenu base64 n'est plus retenu une fois décodé
        if (f.image) {
          const t = (tr.image = tr.image || {});
          const created = await AMS.call("create", null, { json: { type: "pish/image", permissions: { [conv]: ["read"] }, sharingMode: "Inline", filename: f.name } });
          t.create = created.status;
          const id = created.ok && created.json && typeof created.json.id === "string" && AMS_ID.test(created.json.id) ? created.json.id : "";
          if (!id) return abort("image", created.sent ? `stockage d'images : création refusée (HTTP ${created.status || "réseau"})` : created.error);
          made.images.push(id);
          const put = await AMS.call("content", id, { bytes });
          t.content = put.status;
          if (!put.ok) return abort("image", `stockage d'images : contenu refusé (HTTP ${put.status || "réseau"})`);
          sentImages.push({ id, url: `${origin}/v1/objects/${id}/views/imgo` });
        } else {
          const t = (tr.file = tr.file || {});
          const up = await upload(st, f.name, bytes, made, t);
          if (!up.ok) return abort("upload", up.error);
          const shared = await share(st, up, recipients, t);
          if (!shared.ok) return abort("share", shared.error);
          sentFiles.push(up);
        }
      }
      // 4. Le message, écrit comme un envoi simple, avec ses images et ses fichiers.
      const cid = P.clientId();
      const payload = {
        content: quote + content + sentImages.map(imageTag).join(""),
        messagetype: "RichText/Html",
        contenttype: "text",
        amsreferences: sentImages.map((i) => i.id),
        clientmessageid: cid,
        imdisplayname: names[me] || "",
        properties: {
          importance: "",
          subject: "",
          ...(mentioned.length ? { mentions: JSON.stringify(mentioned) } : {}),
          ...(sentFiles.length ? { files: JSON.stringify(sentFiles.map(fileEntry)) } : {}),
        },
      };
      const shows = (seen) =>
        sentImages.every((i) => seen.images.includes(i.url)) &&
        sentFiles.every((f) => seen.files.some((x) => x.name === f.name && x.url === f.url)) &&
        seen.files.length === sentFiles.length;
      // Ce que Trame lirait de ce message : s'il n'y retrouve pas les pièces jointes, rien ne part.
      const expected = P.convertOf({ ...payload, id: "0" });
      if (!shows(expected)) return abort("check", "forme du message illisible par Trame : rien n'a été envoyé");
      if (until - Date.now() < 8000) return abort("send", "délai dépassé avant l'envoi : rien n'a été envoyé");
      if (trace) Object.assign(trace, { written: payload, made: { files: sentFiles, images: sentImages, st } });
      const w = await chatsvc.write("send", conv, null, payload);
      tr.message = { status: w.status || 0, proven: false };
      if (!w.sent) return abort("send", w.error);
      // 5. Preuve : le message relu sur le service par son clientmessageid.
      const hit = await P.proven(async () => {
        const v = await chatsvc.get({ path: `/v1/users/ME/conversations/${encodeURIComponent(conv)}/messages`, query: { view: "msnp24Equivalent", pageSize: 20 } });
        return (v.ok && ((v.json && v.json.messages) || []).find((m) => m && m.clientmessageid === cid)) || null;
      }, w.ok ? [0, 700, 1500, 3000] : [0, 1500]);
      if (!hit) {
        // Refusé net par le service et absent à la relecture : aucun message n'est parti.
        if (!w.ok && !w.unknown && w.status >= 400 && w.status < 500) return abort("send", `envoi refusé par le service de chat (HTTP ${w.status})`);
        return uncertain("proof", "envoi non confirmé : vérifie dans Teams avant de renvoyer");
      }
      if (trace) trace.stored = hit;
      const id = /^\d{1,20}$/.test(String(hit.id || "")) ? String(hit.id) : "";
      const seen = P.convertOf(hit);
      const textOk =
        seen.text === expected.text &&
        (!quote || chatMessage.quoteSource(hit.content) === quote) &&
        wanted.every((name) => seen.mentions.map(P.fold).includes(P.fold(name)));
      if (!shows(seen)) return uncertain("proof", "message parti, mais pièce jointe absente à la relecture : vérifie dans Teams", id ? { id } : {});
      if (!textOk || !id) return uncertain("proof", "message parti, mais différent à la relecture : vérifie dans Teams", id ? { id } : {});
      tr.message.proven = true;
      return { ok: true, id, images: sentImages.length, files: sentFiles.length, stage: "ok" };
    };
    // État pour `diagnose` : des comptes et le dernier essai (étape, résultat), rien d'autre.
    const counts = { sent: 0, not_sent: 0, uncertain: 0, orphans: 0 };
    let last = null;
    const outcome = (r) => (r.ok ? "ok" : r.uncertain ? "uncertain" : "not_sent");
    const note = (r) => {
      const kind = outcome(r);
      counts[kind === "ok" ? "sent" : kind]++;
      counts.orphans += Number(r.orphans) || 0;
      last = { result: kind, stage: String(r.stage || ""), images: Number(r.images) || 0, files: Number(r.files) || 0, at: Date.now() };
    };
    const send = async (args) => {
      const flags = { wrote: false };
      let r;
      try {
        r = await pipeline(args || {}, null, flags);
      } catch (err) {
        // Panne imprévue : avant le premier téléversement, rien n'est parti ; après, on ne sait pas.
        r = flags.wrote
          ? { ok: false, attempted: true, uncertain: true, error: "envoi interrompu dans la page : vérifie dans Teams avant de renvoyer", stage: "error" }
          : { ok: false, attempted: false, error: "envoi par l'API interrompu avant tout appel", stage: "error" };
      }
      note(r);
      return r;
    };

    // --- Auto-test, dans la conversation avec soi-même SEULEMENT (visible de personne d'autre) ---
    // Une petite image et un petit fichier texte suivent tout le chemin, puis le message et les
    // fichiers sont supprimés. Rend des statuts et des STRUCTURES (noms de champs, types) : ce
    // que le service a gardé face à ce qui a été écrit, et ce que le lecteur de Trame y retrouve.
    // Jamais lancé seul : un appel explicite du moteur (outil MCP), jamais d'autre conversation.
    const TEST_PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mPQz39LEmIY1TCqYfhqAABAdIsQLLZWiwAAAABJRU5ErkJggg=="; // 16 × 16, uni
    let testing = false;
    const selftest = async ({ parts } = {}) => {
      const what = parts === "image" || parts === "file" ? parts : "all";
      if (testing) return { ok: false, parts: what, error: "auto-test déjà en cours" };
      testing = true;
      const trace = {};
      const report = { ok: false, parts: what, conversation: "notes" };
      try {
        const stamp = Date.now();
        const files = [];
        if (what !== "file") files.push({ name: `trame-autotest-${stamp}.png`, type: "image/png", data: TEST_PNG });
        if (what !== "image") files.push({ name: `trame-autotest-${stamp}.txt`, type: "text/plain", data: btoa("Trame : auto-test des pieces jointes.\n") });
        let r;
        try {
          r = await pipeline({ thread: NOTES, text: "Trame : auto-test des pièces jointes (message supprimé automatiquement).", files, allow_files: true, budget_s: 90 }, trace);
        } catch {
          r = { ok: false, attempted: true, uncertain: true, stage: "error", error: "auto-test interrompu dans la page" };
        }
        report.result = outcome(r);
        report.stage = String(r.stage || "");
        if (!r.ok) report.error = String(r.error || "");
        report.upload = { ...(trace.image ? { image: trace.image } : {}), ...(trace.file ? { file: trace.file } : {}) };
        report.message = trace.message || { status: 0, proven: false };
        if (trace.written) report.written = messageShape(trace.written);
        if (trace.stored) {
          report.stored = messageShape(trace.stored);
          report.diff = shapeDiff(report.written, report.stored);
          const seen = attachPorts.compose.convertOf(trace.stored);
          const wrote = attachPorts.compose.convertOf({ ...trace.written, id: "0" });
          report.reader = {
            // Ce que le lecteur de Trame attend : `fileName` ou `title`, `objectUrl` ou
            // `fileInfo.shareUrl`, `fileType` ; une `<img>` d'itemtype AMSImage avec `src`.
            images: { written: wrote.images.length, read: seen.images.length, same: wrote.images.every((u) => seen.images.includes(u)) },
            files: {
              written: wrote.files.length,
              read: seen.files.length,
              same_name: wrote.files.every((f) => seen.files.some((x) => x.name === f.name)),
              same_url: wrote.files.every((f) => seen.files.some((x) => x.url === f.url)),
            },
            text: seen.text === wrote.text,
          };
        }
        // Ménage : le message d'abord (prouvé par sa date de suppression), puis ce qu'il référençait.
        const clean = { message: null, file: null, image: null };
        const mid = trace.stored && /^\d{1,20}$/.test(String(trace.stored.id || "")) ? String(trace.stored.id) : "";
        if (mid) {
          const d = await chatsvc.write("delete", NOTES, mid, null);
          clean.message = Boolean(
            d.sent &&
              (await attachPorts.compose.proven(async () => {
                const v = await chatsvc.get({ path: `/v1/users/ME/conversations/${encodeURIComponent(NOTES)}/messages/${mid}` });
                return v.ok && Boolean(((v.json && v.json.properties) || {}).deletetime);
              })),
          );
        }
        if (trace.cleaned) {
          // Le message n'est pas parti : le ménage a déjà été fait par l'envoi.
          if (trace.file) clean.file = trace.cleaned.orphans === 0;
          if (trace.image) clean.image = trace.cleaned.images === 0;
        } else if (trace.made) {
          // Message parti (ou peut-être parti) : ici, dans la conversation avec soi-même, les
          // fichiers d'essai sont supprimés quand même.
          const made = trace.made;
          for (const f of made.files) {
            const g = await graph(made.st, "DELETE", driveItem(f));
            clean.file = clean.file !== false && (g.ok || g.status === 404);
          }
          for (const i of made.images) {
            const a = await attachPorts.ams.call("remove", i.id);
            clean.image = clean.image !== false && (a.ok || a.status === 404);
          }
        }
        report.cleanup = clean;
        report.ok = Boolean(r.ok && report.reader && report.reader.images.same && report.reader.files.same_name && report.reader.files.same_url);
        return report;
      } catch {
        return { ...report, error: "auto-test interrompu dans la page" };
      } finally {
        testing = false;
      }
    };
    return {
      send,
      selftest,
      diag: () => ({ ...counts, last }),
      pure: { nameOk, b64Size, b64Bytes, imageKind, checkFiles, chunkRangeAt, chunkRanges, contentRange, nextExpectedStart, numberedName, etagGuid, siteUrl, segment, siteAddress, fileEntry, imageTag, recipientsOf, shapeOf, messageShape, shapeDiff },
    };
  })();
  /* attach:fin */

  // --- Tête-à-tête avec quelqu'un, trouvé ou créé sur le service de chat ---
  // L'id d'un tête-à-tête se calcule comme Teams le fait : « 19:{guid A}_{guid B}@unq.gbl.spaces »,
  // les deux guids triés. S'il existe : rien n'est écrit. Sinon, il est créé comme le fait Teams
  // (POST /v1/threads, « uniquerosterthread » : un seul fil par paire, jamais de doublon), puis
  // relu. Aucun message n'est envoyé.
  const chatDm = (() => {
    const GUID = /^8:orgid:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
    const enc = (c) => encodeURIComponent(c);
    return async ({ mri } = {}) => {
      const other = GUID.exec(String(mri || ""));
      const me = await chatsvc.whoami();
      const mine = GUID.exec(String(me || ""));
      if (!other) return { ok: false, attempted: false, error: "identifiant Teams de la personne inattendu" };
      if (!mine) return { ok: false, attempted: false, error: "identifiant Teams de l'utilisateur inconnu" };
      if (other[1].toLowerCase() === mine[1].toLowerCase()) return { ok: false, attempted: false, error: "c'est toi" };
      const [a, b] = [mine[1].toLowerCase(), other[1].toLowerCase()].sort();
      const id = `19:${a}_${b}@unq.gbl.spaces`;
      const exists = async () => {
        const r = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(id)}`, query: { view: "msnp24Equivalent" } });
        return r.ok && r.json && String(r.json.id || id) === id;
      };
      if (await exists()) return { ok: true, id, created: false };
      const w = await chatsvc.write("thread", id, null, {
        members: [{ id: `8:orgid:${mine[1]}`, role: "Admin" }, { id: `8:orgid:${other[1]}`, role: "Admin" }],
        properties: { threadType: "chat", chatFilesIndexId: "2", fixedRoster: true, uniquerosterthread: true },
      });
      if (!w.sent) return { ok: false, attempted: false, error: w.error };
      for (const wait of [0, 700, 1500, 3000]) {
        if (wait) await sleep(wait);
        if (await exists()) return { ok: true, id, created: true };
      }
      // Pas relu : la page ouvre la conversation, comme avant (le fil est unique par paire :
      // une ouverture par la page ne crée jamais de doublon).
      return { ok: false, attempted: false, error: w.ok ? "tête-à-tête créé mais pas encore relu" : `création refusée (HTTP ${w.status || "?"})` };
    };
  })();
  // --- Recherche dans les fils récents, par le service de chat ---
  // La recherche de Teams passe par un service dont la page n'expose pas le jeton. Trame cherche
  // donc lui-même, sur le service de chat, dans les conversations les plus récentes (dernier
  // message d'abord) : leurs derniers messages, chaque mot de la requête présent (casse et
  // accents ignorés). Lecture seule ; au plus 8 lectures par seconde (Teams en tolère 9).
  const chatSearch = async ({ query, limit = 25, chats = 40 } = {}) => {
    const fold = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    const words = fold(query).split(/\s+/).filter((w) => w.length > 0);
    if (!words.length || words.join("").length < 2) return { ok: false, error: "requête trop courte" };
    const want = Math.max(1, Math.min(100, Number(limit) || 25));
    const list = await chatsvc.get({ path: "/v1/users/ME/conversations", query: { view: "msnp24Equivalent", pageSize: 100 } });
    if (!list.ok) return { ok: false, error: list.error || "liste refusée par le service de chat" };
    const me = chatsvc.me();
    const convs = ((list.json && list.json.conversations) || [])
      .filter((c) => c && c.id && c.lastMessage && c.lastMessage.id && /^(19:|48:notes)/.test(String(c.id)))
      .sort((a, b) => Date.parse(b.lastMessage.originalarrivaltime || 0) - Date.parse(a.lastMessage.originalarrivaltime || 0))
      .slice(0, Math.max(1, Math.min(80, Number(chats) || 40)));
    const others = convs
      .map((c) => /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(c.id))
      .filter(Boolean)
      .map((m) => `8:orgid:${m[1].toLowerCase() === String(me).split(":").pop().toLowerCase() ? m[2] : m[1]}`);
    const names = others.length ? await chatsvc.people(others) : {};
    const nameOf = (c) => {
      if (c.id === "48:notes") return "";
      const one = /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(c.id);
      if (one) {
        const mine = String(me).split(":").pop().toLowerCase();
        return names[`8:orgid:${one[1].toLowerCase() === mine ? one[2] : one[1]}`] || "";
      }
      return String((c.threadProperties && c.threadProperties.topic) || "").trim();
    };
    // Messages d'une conversation, déjà convertis : relus du cache tant que son dernier
    // message n'a pas changé (et au plus 2 min, pour une modification ou une suppression plus
    // ancienne). Une recherche affinée juste après ne relit que ce qui a bougé.
    const readConv = async (c) => {
      const last = String(c.lastMessage.id);
      const hit = searchCache.get(c.id);
      if (hit && hit.last === last && Date.now() - hit.at < SEARCH_TTL) return { cached: true, msgs: hit.msgs };
      const r = await chatsvc.get({ path: `/v1/users/ME/conversations/${encodeURIComponent(c.id)}/messages`, query: { view: "msnp24Equivalent", pageSize: 200 } });
      if (!r.ok) return { cached: false, msgs: [] };
      const msgs = [];
      for (const raw of (r.json && r.json.messages) || []) {
        if (!chatMessage.isUser(raw) || (raw.properties || {}).deletetime) continue;
        const m = chatMessage.convert(raw, me, chatMessage.parseHtml, messageParts);
        if (!m.text) continue;
        msgs.push({ hay: fold(m.text), sender: m.sender, mine: Boolean(me) && mriOfFrom(raw.from) === me, at: m.at, text: m.text.slice(0, 4000), ts: m.ts || 0 });
      }
      searchCache.delete(c.id);
      searchCache.set(c.id, { last, at: Date.now(), msgs });
      while (searchCache.size > 80) searchCache.delete(searchCache.keys().next().value);
      return { cached: false, msgs };
    };
    // Le cache ne cadence pas : seules les vraies lectures passent par le pool.
    const fresh = convs.filter((c) => {
      const hit = searchCache.get(c.id);
      return !(hit && hit.last === String(c.lastMessage.id) && Date.now() - hit.at < SEARCH_TTL);
    });
    await paced(fresh, readConv);
    const hits = [];
    let scanned = 0;
    for (const c of convs) {
      const { msgs } = await readConv(c); // tout est en cache à ce stade (sauf un refus)
      scanned++;
      for (const m of msgs) {
        if (!words.every((w) => m.hay.includes(w))) continue;
        hits.push({ conversation: nameOf(c), thread: String(c.id), self: c.id === "48:notes", sender: m.sender, mine: m.mine, at: m.at, text: m.text, ts: m.ts });
      }
    }
    hits.sort((a, b) => b.ts - a.ts);
    return { ok: true, scanned, results: hits.slice(0, want).map(({ ts, ...h }) => h) };
  };
  // Cache de la recherche, PRIVÉ À LA PAGE (comme ce que Teams affiche) : jamais sérialisé.
  const searchCache = new Map(); // id de conversation -> { last, at, msgs }

  /* substrate:début */
  // --- Recherche dans tout l'historique de Teams, par Substrate (substrate.office.com) ---
  // La recherche de Teams elle-même : le service que Teams interroge depuis son Web Worker,
  // appelé ici DANS la page avec un jeton de la source MSAL (`msal.token`). Lecture seule, deux
  // adresses exactes et rien d'autre, sans cookies. Le jeton, l'identifiant du compte et celui
  // du locataire (lus dans le jeton pour les en-têtes d'acheminement, comme Teams) ne sortent
  // jamais de la page : le moteur ne reçoit que des résultats (conversation, message, auteur,
  // heure, extrait) ou, pour la sonde, des noms de champs et des types.
  // NON VÉRIFIÉ EN DIRECT : corps de requête, en-têtes et lecture de la réponse sont portés du
  // projet rusty-teams (licence MIT, © 2026 Daniel Däschle), crates/chatsvc/src/substrate_search
  // (mod.rs, request.rs, kql.rs, model.rs, highlight.rs). Toute panne rend { ok: false } : le
  // moteur retombe sur la recherche de la page.
  const substrate = (() => {
    const HOST = "substrate.office.com";
    const RESOURCE = "https://substrate.office.com";
    const SCOPE = "SubstrateSearch-Internal.ReadWrite";
    // Table fermée : les seules adresses appelées, avec la version de client que Teams y annonce.
    const ENDPOINTS = {
      init: { method: "GET", path: "/search/api/v2/init", version: "T2.1" },
      query: { method: "POST", path: "/searchservice/api/v2/query", version: "1" },
    };
    const SCENARIO = "powerbar";
    const FORM_FACTOR = "general.web.reactSearch";
    const PAGE = 25; // taille de page de l'onglet Messages de Teams
    const TOP_RESULTS = 5; // « meilleurs résultats », demandés sur la première page seulement
    const MAX_PAGES = 4; // au plus 100 résultats par recherche
    const MAX_BODY = 2_000_000; // octets de réponse lus par page
    const GAP_MS = 350; // écart minimal entre deux appels
    const TIMEOUT_MS = 12000;
    const SESSION_MS = 10 * 60 * 1000; // une « session de recherche » (cvid) par série de recherches
    const MESSAGE_FIELDS = [
      "Extension_SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_FileData_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_ThreadType_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_SkypeGroupId_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_SenderTenantId_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_ParentMessageId_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_ImageSrc_String",
      "Extension_SkypeSpaces_ConversationPost_Extension_AmsReferences_StringArray",
    ];
    const EXT = "SkypeSpaces_ConversationPost_Extension_";
    const CONV = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const MID = /^\d{1,20}$/;
    const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const MRI = /^8:orgid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const newId = () => {
      if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
    // Compte et locataire, lus DANS le jeton (revendications `oid` et `tid`) : Substrate répond
    // 200 sans aucun résultat quand les en-têtes d'acheminement manquent. Restent dans la page.
    const identityOf = (token) => {
      try {
        const part = String(token || "").split(".")[1] || "";
        const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
        const oid = String(claims.oid || "");
        const tid = String(claims.tid || "");
        return GUID.test(oid) && GUID.test(tid) ? { oid: oid.toLowerCase(), tid: tid.toLowerCase() } : null;
      } catch {
        return null;
      }
    };
    const timeZone = () => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";
      } catch {
        return "Europe/Paris";
      }
    };

    // --- Requête (request.rs, kql.rs) ---
    // Filtres KQL : jamais les messages supprimés ; une conversation (un canal garde ses
    // publications, une discussion écarte celles des canaux) ; un auteur par son id Teams.
    const kql = (text, { conversation, sender }) => {
      const clauses = ["NOT (isClientSoftDeleted:TRUE)"];
      if (conversation) {
        clauses.push(
          /@thread\.tacv2$/.test(conversation)
            ? `clientthreadid:${conversation}`
            : `clientthreadid:${conversation} AND NOT (Extension_${EXT}ThreadType_String:(topic OR space))`,
        );
      }
      if (sender) clauses.push(`(Extension_${EXT}FromSkypeInternalId_String:${sender})`);
      if (text) clauses.push(text);
      return clauses.join(" AND ");
    };
    const queryBody = ({ text, conversation = "", sender = "", from = 0, size = PAGE, cvid, logicalId, timezone }) => {
      const entity = {
        entityType: "Message",
        contentSources: ["Teams"],
        propertySet: "Optimized",
        fields: MESSAGE_FIELDS,
        query: { queryString: kql(text, { conversation, sender }), displayQueryString: text },
        from,
        size,
      };
      if (from === 0) entity.topResultsCount = TOP_RESULTS;
      return {
        EntityRequests: [entity],
        QueryAlterationOptions: { EnableAlteration: true, EnableSuggestion: true, SupportedRecourseDisplayTypes: ["Suggestion"] },
        scenario: {
          Name: SCENARIO,
          Dimensions: [
            { DimensionName: "QueryType", DimensionValue: conversation ? "ContextualTypeahead" : "Messages" },
            { DimensionName: "FormFactor", DimensionValue: FORM_FACTOR },
          ],
        },
        cvid,
        logicalId,
        timezone,
      };
    };

    // --- Réponse (model.rs, highlight.rs) ---
    // Extrait de Substrate en texte brut : <c0>…</c0> entoure un mot trouvé, <ddd/> une coupe.
    // Seules ces trois balises sont interprétées ; tout le reste est du texte. Espaces réduits
    // à un seul ; `marks` : positions [début, fin[ des mots trouvés, en caractères (points de
    // code) du texte rendu. Une balise jamais refermée ne marque rien.
    const plain = (raw, limit = 4000) => {
      const s = String(raw || "");
      const out = [];
      const marks = [];
      let open = -1;
      const push = (ch) => {
        if (/\s/.test(ch)) {
          if (out.length && out[out.length - 1] !== " ") out.push(" ");
        } else out.push(ch);
      };
      let i = 0;
      while (i < s.length && out.length <= limit) {
        if (s.startsWith("<c0>", i)) {
          if (open < 0) open = out.length;
          i += 4;
        } else if (s.startsWith("</c0>", i)) {
          if (open >= 0 && open < out.length) marks.push([open, out.length]);
          open = -1;
          i += 5;
        } else if (s.startsWith("<ddd/>", i)) {
          push("…");
          i += 6;
        } else {
          const ch = String.fromCodePoint(s.codePointAt(i));
          push(ch);
          i += ch.length;
        }
      }
      // Texte coupé au milieu d'un mot trouvé : la marque s'arrête à la coupe.
      if (open >= 0 && i < s.length && open < out.length) marks.push([open, out.length]);
      out.length = Math.min(out.length, limit);
      while (out.length && out[out.length - 1] === " ") out.pop();
      const kept = [];
      for (const [a, b0] of marks) {
        let b = Math.min(b0, out.length);
        let start = a;
        while (b > start && out[b - 1] === " ") b--;
        while (start < b && out[start] === " ") start++;
        if (b > start && kept.length < 20) kept.push([start, b]);
      }
      return { text: out.join(""), marks: kept };
    };
    const str = (o, k) => {
      const v = o && typeof o === "object" ? o[k] : null;
      return typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    };
    // Un résultat : conversation et message par leurs ids Teams, auteur, heure, extrait. Une
    // réponse dans un canal porte aussi l'id de la publication d'origine (`root`).
    const hitOf = (result, me) => {
      const src = result && typeof result === "object" ? result.Source : null;
      if (!src || typeof src !== "object") return null;
      const thread = str(src, "ClientThreadId");
      if (!CONV.test(thread)) return null;
      const ext = src.Extensions && typeof src.Extensions === "object" ? src.Extensions : {};
      const mid = str(src, "InternetMessageId");
      const message = MID.test(mid) ? mid : "";
      const linked = /;messageid=(\d{1,20})/.exec(str(src, "ClientConversationId"));
      const root = [str(src, "ParentMessageId"), str(ext, `${EXT}ParentMessageId`), linked ? linked[1] : ""].find((v) => MID.test(v)) || "";
      const from = (src.From && typeof src.From === "object" ? src.From : null) || (src.Sender && typeof src.Sender === "object" ? src.Sender : null) || {};
      const mri = str(from, "MRI") || str(ext, `${EXT}FromSkypeInternalId`);
      const type = str(src, "ThreadType") || str(ext, `${EXT}ThreadType`);
      const ts = Date.parse(str(src, "DateTimeSent"));
      const shown = plain(result.HitHighlightedSummary);
      const body = shown.text ? shown : plain(str(src, "Preview"));
      if (!body.text) return null;
      return {
        conversation: "", // Substrate ne nomme pas la conversation : le moteur la retrouve par son id
        thread,
        message,
        root: root && root !== message ? root : "",
        type: /^[A-Za-z]{1,20}$/.test(type) ? type.toLowerCase() : "",
        self: thread === "48:notes",
        sender: str(from.EmailAddress, "Name").replace(/\s+/g, " ").trim().slice(0, 200),
        mine: Boolean(me) && mri.toLowerCase() === me,
        at: Number.isFinite(ts) ? chatMessage.shown(ts) : "",
        text: body.text,
        marks: body.marks,
      };
    };
    // { total, more, raw, hits } ; null quand la réponse n'a pas la forme attendue (pas de jeu
    // de résultats « Message ») : l'appelant le signale, le moteur prend la page.
    const parse = (json, me) => {
      const sets = json && typeof json === "object" && Array.isArray(json.EntitySets) ? json.EntitySets : null;
      if (!sets) return null;
      const mine = sets.filter((s) => s && typeof s === "object" && s.EntityType === "Message" && Array.isArray(s.ResultSets));
      if (!mine.length) return null;
      const out = { total: 0, more: false, raw: 0, hits: [] };
      for (const set of mine) {
        for (const rs of set.ResultSets) {
          if (!rs || typeof rs !== "object") continue;
          if (typeof rs.Total === "number" && Number.isFinite(rs.Total)) out.total = Math.max(out.total, Math.floor(rs.Total));
          out.more = out.more || rs.MoreResultsAvailable === true;
          for (const r of Array.isArray(rs.Results) ? rs.Results.slice(0, 200) : []) {
            out.raw++;
            const h = hitOf(r, me);
            if (h) out.hits.push(h);
          }
        }
      }
      return out;
    };

    // --- Appels : cadence, pause demandée par le service, un seul renouvellement de jeton ---
    let session = null; // { cvid, at, opened } ; opened : l'ouverture (`init`) a été tentée
    let nextAt = 0;
    let throttledUntil = 0;
    let chain = Promise.resolve();
    let last = null; // dernier essai : états et comptes seulement
    const events = { searches: 0, throttled: 0, refused: 0 };
    const retryAfterMs = (res) => {
      const raw = String((res.headers && res.headers.get && res.headers.get("retry-after")) || "").trim();
      if (!raw) return res.status === 429 ? 10 * 1000 : 0;
      const secs = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
      return Math.max(1000, Math.min(120 * 1000, (Number.isFinite(secs) ? secs : 10) * 1000));
    };
    const fail = (stage, error, extra = {}) => ({ ok: false, stage, error, ...extra });
    // Un appel à l'une des deux adresses de la table. Rend { ok, status, json } ou un échec ;
    // jamais un en-tête, jamais le jeton.
    const send = async (kind, auth, { search = "", body = null } = {}) => {
      const ep = ENDPOINTS[kind];
      if (!ep) return fail("query", "appel inconnu");
      const left = throttledUntil - Date.now();
      if (left > 0) return fail("throttled", `Substrate demande d'attendre encore ${Math.ceil(left / 1000)} s`, { status: 429, retry_in_s: Math.ceil(left / 1000) });
      const wait = nextAt - Date.now();
      nextAt = Math.max(nextAt, Date.now()) + GAP_MS;
      if (wait > 0) await sleep(wait);
      const who = `${auth.oid}@${auth.tid}`;
      const headers = {
        Authorization: `Bearer ${auth.token}`,
        Accept: "application/json",
        "x-client-version": ep.version,
        "X-ClientType": "MicrosoftTeams",
        "X-ClientScenario": "TeamsSearch",
        "client-request-id": newId(),
        "client-session-id": auth.cvid,
        "x-anchormailbox": `Oid:${who}`,
        "x-routingparameter-sessionkey": `OID:${who}`,
      };
      if (body) headers["Content-Type"] = "application/json";
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
      try {
        const res = await fetch(`https://${HOST}${ep.path}${search}`, {
          method: ep.method,
          credentials: "omit",
          headers,
          ...(body ? { body: JSON.stringify(body) } : {}),
          ...(ctl ? { signal: ctl.signal } : {}),
        });
        if (res.status === 429 || res.status === 503) {
          const pause = retryAfterMs(res);
          if (pause) throttledUntil = Math.max(throttledUntil, Date.now() + pause);
          events.throttled++;
          return fail("http", `Substrate saturé (HTTP ${res.status})`, { status: res.status, retry_in_s: Math.ceil(pause / 1000) });
        }
        if (!res.ok) return fail("http", `Substrate a refusé (HTTP ${res.status})`, { status: res.status });
        const text = await res.text();
        if (text.length > MAX_BODY) return fail("shape", "réponse de Substrate trop volumineuse", { status: res.status });
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          return fail("shape", "réponse de Substrate illisible", { status: res.status });
        }
        return { ok: true, status: res.status, json };
      } catch {
        return fail("network", "échec réseau vers Substrate");
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    // Jeton (MSAL de la page), identité d'acheminement et session de recherche.
    const authorize = async (force) => {
      const { token } = await msal.token(RESOURCE, SCOPE, { force: Boolean(force) });
      if (!token) return fail("token", "aucun jeton pour la recherche de Teams (source MSAL)");
      const id = identityOf(token);
      if (!id) return fail("identity", "compte illisible dans le jeton de recherche");
      if (!session || Date.now() - session.at > SESSION_MS) session = { cvid: newId(), at: Date.now(), opened: false };
      session.at = Date.now();
      return { ok: true, auth: { token, oid: id.oid, tid: id.tid, cvid: session.cvid } };
    };
    // Une page de résultats, précédée une fois par session de l'ouverture que fait Teams
    // (`init`, dont l'échec n'empêche rien). Un 401 : le jeton est renouvelé UNE fois.
    const page = async (args) => {
      let a = await authorize(false);
      if (!a.ok) return a;
      let init = 0;
      if (!session.opened) {
        const r = await send("init", a.auth, { search: `?cvid=${encodeURIComponent(a.auth.cvid)}&scenario=${SCENARIO}` });
        init = r.status || 0;
        if (r.stage === "throttled" || r.status === 429 || r.status === 503) return { ...r, init };
        session.opened = true; // essayée une fois par session, réussie ou non
      }
      const post = (auth) => send("query", auth, { body: queryBody({ ...args, cvid: auth.cvid, logicalId: newId(), timezone: timeZone() }) });
      let r = await post(a.auth);
      if (!r.ok && r.status === 401) {
        events.refused++;
        a = await authorize(true);
        if (!a.ok) return { ...a, status: 401, init };
        r = await post(a.auth);
      }
      return { ...r, init, me: `8:orgid:${a.auth.oid}` };
    };
    const clean = ({ query, conversation, sender }) => {
      const text = String(query || "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (text.replace(/\s/g, "").length < 2) return fail("query", "requête trop courte");
      const conv = conversation ? String(conversation) : "";
      if (conv && !CONV.test(conv)) return fail("query", "conversation invalide");
      const from = sender ? String(sender) : "";
      if (from && !MRI.test(from)) return fail("query", "auteur invalide");
      return { ok: true, text, conversation: conv, sender: from };
    };
    const note = (r, status = 0) => {
      last = { ok: Boolean(r.ok), stage: r.ok ? "ok" : r.stage || "", status: r.status || status || 0, pages: r.pages || 0, results: r.ok ? r.results.length : 0, at: Date.now() };
      return r;
    };
    // L'une après l'autre : deux recherches ne se chevauchent pas.
    const queued = (fn) => {
      const run = chain.then(fn, fn);
      chain = run.then(() => {}, () => {});
      return run;
    };
    const search = (args = {}) =>
      queued(async () => {
        const q = clean(args);
        if (!q.ok) return q;
        events.searches++;
        const want = Math.max(1, Math.min(PAGE * MAX_PAGES, Number(args.limit) || PAGE));
        const hits = [];
        const seen = new Set();
        let total = 0;
        let more = false;
        let pages = 0;
        let status = 0;
        for (let from = 0; pages < MAX_PAGES && hits.length < want; from += PAGE) {
          const r = await page({ text: q.text, conversation: q.conversation, sender: q.sender, from, size: PAGE });
          // Une page suivante refusée : on garde ce qui est déjà lu.
          if (!r.ok && pages > 0) break;
          if (!r.ok) return note({ ok: false, stage: r.stage, status: r.status || 0, error: r.error, ...(r.retry_in_s ? { retry_in_s: r.retry_in_s } : {}) });
          const got = parse(r.json, r.me);
          if (!got || (got.raw > 0 && !got.hits.length)) {
            if (pages > 0) break;
            return note(fail("shape", "réponse de Substrate de forme inattendue", { status: r.status }));
          }
          pages++;
          status = r.status;
          total = Math.max(total, got.total);
          more = got.more;
          for (const h of got.hits) {
            const key = `${h.thread}|${h.message || h.text}`;
            if (seen.has(key)) continue;
            seen.add(key);
            hits.push(h);
          }
          if (!got.more || !got.raw) break;
        }
        return note({ ok: true, total, more: more || hits.length > want, pages, results: hits.slice(0, want) }, status);
      });

    // --- Sonde de forme : la STRUCTURE de la réponse à une recherche, jamais une valeur ---
    // Noms de champs, types, longueurs et nombres d'éléments ; une chaîne est décrite par sa
    // longueur et sa nature (date, chiffres, id de conversation, balises d'extrait présentes).
    const keyOf = (k) => (/^(19:|8:|28:|48:)|@/.test(k) || /^[0-9a-f-]{20,}$/i.test(k) ? "<id>" : /^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/.test(k) ? k : "<clé>");
    const shapeOf = (v, depth) => {
      if (v === null || v === undefined) return "null";
      if (Array.isArray(v)) return depth > 12 ? `array(${v.length})` : { array: v.length, first: v.length ? shapeOf(v[0], depth + 1) : null };
      if (typeof v === "object") {
        if (depth > 12) return `object(${Object.keys(v).length})`;
        const out = {};
        for (const [k, x] of Object.entries(v).slice(0, 80)) {
          const key = keyOf(k);
          if (key !== k && out[key]) continue;
          out[key] = shapeOf(x, depth + 1);
        }
        return out;
      }
      if (typeof v === "string") {
        const t = v.trim();
        const kind = CONV.test(t) ? "conv" : MRI.test(t) ? "mri" : GUID.test(t) ? "guid" : /^\d{10,20}$/.test(t) ? "digits"
          : /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(t) ? "date" : /<c0>|<ddd\/>/.test(t) ? "marks" : "";
        return kind ? `str(${v.length};${kind})` : `str(${v.length})`;
      }
      return typeof v;
    };
    const shape = (args = {}) =>
      queued(async () => {
        const q = clean(args);
        if (!q.ok) return q;
        const r = await page({ text: q.text, conversation: q.conversation, sender: q.sender, from: 0, size: PAGE });
        if (!r.ok) return { ok: false, stage: r.stage || "", status: r.status || 0, init: r.init || 0, error: r.error };
        const got = parse(r.json, r.me);
        const sets = r.json && typeof r.json === "object" && Array.isArray(r.json.EntitySets) ? r.json.EntitySets : [];
        return {
          ok: true,
          status: r.status,
          init: r.init || 0,
          // Ce que la lecture en a tiré : résultats reçus, résultats compris, ids de message lus.
          counts: {
            entity_sets: sets.length,
            results: got ? got.raw : 0,
            parsed: got ? got.hits.length : 0,
            with_message: got ? got.hits.filter((h) => h.message).length : 0,
            with_root: got ? got.hits.filter((h) => h.root).length : 0,
            with_sender: got ? got.hits.filter((h) => h.sender).length : 0,
            with_time: got ? got.hits.filter((h) => h.at).length : 0,
            with_marks: got ? got.hits.filter((h) => h.marks.length).length : 0,
            mine: got ? got.hits.filter((h) => h.mine).length : 0,
            total: got ? got.total : 0,
            more: Boolean(got && got.more),
          },
          understood: Boolean(got),
          shape: shapeOf(r.json, 0),
        };
      });
    // Dernier essai et pause en cours : états et comptes, pour le diagnostic.
    const state = () => ({ last, throttled_s: Math.max(0, Math.ceil((throttledUntil - Date.now()) / 1000)), ...events });
    return { search, shape, state, plain, queryBody, parse };
  })();
  /* substrate:fin */

  // Les options de Teams qui décident des brouillons itinérants, relues dans SA configuration
  // (config.teams.microsoft.com, sans authentification) : la même adresse que Teams a chargée,
  // retrouvée dans les ressources de la page. Rend ces deux options seulement.
  const draftFlags = async () => {
    const entries = typeof performance !== "undefined" && performance.getEntriesByType ? performance.getEntriesByType("resource") : [];
    const urls = Array.from(new Set(entries.map((e) => e.name)))
      .filter((u) => /^https:\/\/config\.teams\.microsoft\.com\/config\/v1\//.test(u))
      .slice(0, 6);
    // D'abord ce que la page a vu passer ; sinon, relire les adresses encore listées.
    const seen = teamsConfig.flags();
    if (seen.roamDraftToServerUIConfig !== null || seen.enableRoamMessageDraft !== null)
      return { sources: seen.seen, read: seen.seen, via: "page", roamDraftToServerUIConfig: seen.roamDraftToServerUIConfig, enableRoamMessageDraft: seen.enableRoamMessageDraft };
    const out = { sources: urls.length, read: 0, seen_by_page: seen.seen, roamDraftToServerUIConfig: null, enableRoamMessageDraft: null };
    for (const u of urls) {
      try {
        const res = await fetch(u, { credentials: "omit" });
        if (!res.ok) continue;
        const text = await res.text();
        out.read++;
        const ui = /"roamDraftToServerUIConfig"\s*:\s*(\{[^{}]{0,400}\}|true|false|null)/.exec(text);
        if (ui && out.roamDraftToServerUIConfig === null) {
          try {
            const v = JSON.parse(ui[1]);
            out.roamDraftToServerUIConfig = v && typeof v === "object" ? { enabled: Boolean(v.enabled) } : v;
          } catch {}
        }
        const en = /"enableRoamMessageDraft"\s*:\s*(true|false)/.exec(text);
        if (en && out.enableRoamMessageDraft === null) out.enableRoamMessageDraft = en[1] === "true";
      } catch {}
    }
    return out;
  };

  // Forme d'une conversation de CANAL (« @thread.tacv2 ») dans la liste du service : noms de
  // champs de threadProperties et properties, et combien de canaux sur les pages lues.
  const channelShape = async () => {
    let query = { view: "msnp24Equivalent", pageSize: 100 };
    let seen = 0;
    let channels = 0;
    let first = null;
    for (let page = 0; page < 6; page++) {
      const r = await chatsvc.get({ path: "/v1/users/ME/conversations", query });
      if (!r.ok) return { ok: false, status: r.status || 0, error: r.error };
      for (const c of (r.json && r.json.conversations) || []) {
        seen++;
        if (/@thread\.tacv2$/.test(String(c && c.id))) {
          channels++;
          if (!first) first = c;
        }
      }
      const back = r.json && r.json._metadata && r.json._metadata.backwardLink;
      if (!back) break;
      try {
        const q = new URL(back).searchParams;
        query = { view: "msnp24Equivalent" };
        for (const k of ["pageSize", "startTime", "syncState"]) if (q.get(k)) query[k] = q.get(k);
      } catch {
        break;
      }
    }
    const keyNames = (o) => (o && typeof o === "object" ? Object.keys(o).filter((k) => /^[A-Za-z][A-Za-z0-9_.-]{0,60}$/.test(k)).sort() : []);
    const tp = (first && first.threadProperties) || {};
    // Longueur de chaque champ texte (jamais sa valeur) : de quoi repérer le nom du canal et de l'équipe.
    const lengths = Object.fromEntries(keyNames(tp).map((k) => [k, typeof tp[k] === "string" ? `str(${tp[k].length})` : typeof tp[k]]));
    return { ok: true, seen, channels, thread_properties: lengths, properties: keyNames(first && first.properties), top: keyNames(first) };
  };

  // --- Sonde de forme : propriétés de l'utilisateur et brouillons de Teams ---
  // Rend la STRUCTURE seulement (noms de champs, types, longueurs, nombre d'éléments), jamais
  // une valeur : de quoi décider quoi lire. Un id de conversation ou de personne utilisé comme
  // nom de champ devient « <id> ».
  const chatShape = async ({ what } = {}) => {
    // Brouillons : Teams ne les garde sur le serveur que si l'organisation active les brouillons
    // itinérants (roamDraftToServerUIConfig) ; il les lit alors à /v1/users/ME/drafts. Ici 404 :
    // désactivés (la conversation 48:drafts répond 400). La sonde dira s'ils s'activent.
    // Conversations système de Teams relevées dans son code : messages enregistrés, rappels.
    const SYSTEM = { starred: "48%3Astarred", reminders: "48%3Areminders" };
    const path = what === "drafts" ? "/v1/users/ME/drafts" : what === "properties" ? "/v1/users/ME/properties"
      : SYSTEM[what] ? `/v1/users/ME/conversations/${SYSTEM[what]}/messages` : "";
    if (what === "channel") return channelShape();
    if (!path) return { ok: false, error: "sonde inconnue" };
    const r = await chatsvc.get({ path, query: what === "drafts" || SYSTEM[what] ? { view: "msnp24Equivalent", pageSize: 50 } : {} });
    if (!r.ok) return { ok: false, status: r.status || 0, error: r.error, ...(what === "drafts" ? { flags: await draftFlags() } : {}) };
    const keyOf = (k) => (/^(19:|8:|28:|48:)|@/.test(k) || /^[0-9a-f-]{20,}$/i.test(k) ? "<id>" : /^[A-Za-z][A-Za-z0-9_.:-]{0,60}$/.test(k) ? k : "<clé>");
    const shape = (v, depth) => {
      if (v === null || v === undefined) return "null";
      if (Array.isArray(v)) return depth > 3 ? `array(${v.length})` : { array: v.length, first: v.length ? shape(v[0], depth + 1) : null };
      if (typeof v === "object") {
        if (depth > 3) return `object(${Object.keys(v).length})`;
        const out = {};
        for (const [k, x] of Object.entries(v).slice(0, 60)) {
          const key = keyOf(k);
          if (key === "<id>" && out["<id>"]) {
            out["<id>"].n++;
            continue;
          }
          out[key] = key === "<id>" ? { n: 1, value: shape(x, depth + 1) } : shape(x, depth + 1);
        }
        return out;
      }
      if (typeof v === "string") {
        const t = v.trim();
        if ((t.startsWith("{") || t.startsWith("[")) && depth <= 3) {
          try {
            return { json: shape(JSON.parse(t), depth + 1) };
          } catch {}
        }
        return /^(true|false)$/i.test(t) ? "str(bool)" : /^\d{10,13}$/.test(t) ? "str(time)" : `str(${t.length})`;
      }
      return typeof v;
    };
    return { ok: true, status: r.status, shape: shape(r.json, 0) };
  };

  // --- Préférences Teams de l'utilisateur : conversations épinglées, réactions récentes ---
  // Lues dans /v1/users/ME/properties (lecture seule) : « favorites » (JSON : id -> ordre) et
  // « recentReactions » (JSON : clés de réaction). Rien d'autre ne sort de la page.
  // --- Messages enregistrés de Teams (« Enregistrés ») ---
  // Teams les range dans la conversation système 48:starred : une copie de chaque message, et
  // dans la propriété « starred » le lien vers l'original (conversation, message). Lecture seule.
  const chatStarred = async ({ limit = 50 } = {}) => {
    const n = Math.max(1, Math.min(200, Number(limit) || 50));
    const r = await chatsvc.get({ path: "/v1/users/ME/conversations/48%3Astarred/messages", query: { view: "msnp24Equivalent", pageSize: n } });
    if (!r.ok) return { ok: false, stage: r.stage, status: r.status || 0, error: r.error };
    const me = chatsvc.me();
    const CONV = /(19:[A-Za-z0-9_.:=-]{1,200}@(?:thread\.(?:v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)/;
    const parse = (v) => {
      if (v && typeof v === "object") return v;
      const t = String(v || "").trim();
      for (const cand of [t, (() => { try { return decodeURIComponent(t); } catch { return ""; } })()]) {
        if (cand.startsWith("{")) {
          try {
            return JSON.parse(cand);
          } catch {}
        }
      }
      return null;
    };
    // Gabarit masqué de la propriété (lettres -> a, chiffres -> 9) : sa forme, jamais son contenu.
    const mask = (v) => String(typeof v === "string" ? v : JSON.stringify(v) || "").replace(/[A-Za-z]/g, "a").replace(/[0-9]/g, "9").replace(/a{3,}/g, "aaa").replace(/9{3,}/g, "999").slice(0, 120);
    const items = [];
    let format = "";
    for (const raw of (r.json && r.json.messages) || []) {
      if (!raw || (raw.properties || {}).deletetime) continue;
      const prop = (raw.properties || {}).starred;
      if (!format && prop) format = mask(prop);
      const obj = parse(prop);
      const flat = typeof prop === "string" ? prop : JSON.stringify(prop || "");
      let decoded = flat;
      try {
        decoded = decodeURIComponent(flat);
      } catch {}
      const src = (obj && (obj.conversationId || obj.sourceConversationId || obj.threadId)) || (CONV.exec(decoded) || [])[1] || "";
      const mid = String((obj && (obj.messageId || obj.sourceMessageId)) || (/(?:messageid|message_id|messageId)\W{0,3}(\d{10,20})/.exec(decoded) || [])[1] || "");
      const m = chatMessage.convert(raw, me, chatMessage.parseHtml, messageParts);
      items.push({
        sender: String(raw.imdisplayname || m.sender || "").trim(),
        text: String(m.text || "").slice(0, 4000),
        ts: Date.parse(raw.originalarrivaltime || raw.composetime || "") || 0,
        thread: CONV.test(String(src)) && CONV.exec(String(src))[1] === String(src) ? String(src) : "",
        message: /^\d{10,20}$/.test(mid) ? mid : "",
      });
    }
    items.sort((a, b) => b.ts - a.ts);
    return { ok: true, saved: items.slice(0, n), format };
  };

  // --- Épingler / désépingler une conversation dans Teams (« Favoris ») ---
  // Comme Teams (setChatPinned) : relire « favorites » (JSON : id -> ordre), ajouter l'id en
  // dernier (ordre le plus grand + 1) ou le retirer, réécrire la propriété ENTIÈRE, puis relire
  // pour le prouver. Au plus 15 épinglées (limite de Teams). Rien d'autre n'est touché.
  const MAX_PINNED = 15;
  const chatPin = async ({ thread, pinned } = {}) => {
    const CONV_ID = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces))$/;
    const c = String(thread || "");
    if (!CONV_ID.test(c)) return { ok: false, attempted: false, error: "conversation non autorisée" };
    const readFav = async () => {
      const r = await chatsvc.get({ path: "/v1/users/ME/properties", query: {} });
      if (!r.ok) return null;
      const raw = r.json && r.json.favorites;
      if (raw === undefined || raw === null || raw === "") return {};
      try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    };
    const before = await readFav();
    if (!before) return { ok: false, attempted: false, error: "épinglées de Teams illisibles" };
    const has = Object.prototype.hasOwnProperty.call(before, c);
    if (Boolean(pinned) === has) return { ok: true, already: true };
    const next = { ...before };
    if (pinned) {
      if (Object.keys(before).length >= MAX_PINNED) {
        return { ok: false, attempted: false, limitReached: true, error: `Teams limite à ${MAX_PINNED} conversations épinglées` };
      }
      const orders = Object.values(before).map(Number).filter(Number.isFinite);
      next[c] = orders.length ? Math.max(...orders) + 1 : 0;
    } else delete next[c];
    const w = await chatsvc.putUserProperty("favorites", JSON.stringify(next));
    if (!w.sent) return { ok: false, attempted: false, error: w.error };
    for (const wait of [0, 600, 1500]) {
      if (wait) await sleep(wait);
      const after = await readFav();
      if (after && Object.prototype.hasOwnProperty.call(after, c) === Boolean(pinned)) return { ok: true, status: w.status };
    }
    return { ok: false, attempted: true, uncertain: true, status: w.status || 0, error: w.ok ? "écrit mais pas encore relu" : `refusé par Teams (HTTP ${w.status || "?"})` };
  };

  const chatPrefs = async () => {
    const r = await chatsvc.get({ path: "/v1/users/ME/properties", query: {} });
    if (!r.ok) return { ok: false, status: r.status || 0, stage: r.stage, error: r.error };
    const parse = (v) => {
      if (v && typeof v === "object") return v;
      try {
        return JSON.parse(String(v || ""));
      } catch {
        return null;
      }
    };
    const CONV_ID = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const fav = parse(r.json && r.json.favorites);
    const pinned = fav && typeof fav === "object" && !Array.isArray(fav)
      ? Object.entries(fav).filter(([c]) => CONV_ID.test(c)).map(([c, o]) => [c, Number(o) || 0]).sort((a, b) => a[1] - b[1]).map(([c]) => c).slice(0, 200)
      : [];
    const rec = parse(r.json && r.json.recentReactions);
    const recent = Array.isArray(rec) ? Array.from(new Set(rec.map(String).filter((k) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(k)))).slice(0, 48) : [];
    return { ok: true, pinned, recent };
  };

  // --- Nom d'un groupe sans sujet, d'après ses membres (comme Teams) ---
  // Teams nomme un groupe sans sujet par ses membres (« Ana Lima, Marc Petit, Léa Roux +2 »).
  // La liste du service ne les donne pas : un GET par fil (/v1/threads/{id}), cadencé, gardé
  // en mémoire de la page une heure. Lecture seule.
  const membersCache = new Map(); // id -> { at, name, count }
  const chatMembers = async ({ ids } = {}) => {
    const CONV_ID = /^19:[A-Za-z0-9_.:=-]{1,200}@thread\.(v2|skype|tacv2)$/;
    const want = Array.from(new Set((ids || []).map(String).filter((c) => CONV_ID.test(c)))).slice(0, 60);
    const me = chatsvc.me();
    const fresh = want.filter((c) => {
      const hit = membersCache.get(c);
      return !(hit && Date.now() - hit.at < 60 * 60 * 1000);
    });
    const raw = new Map();
    const failed = [];
    // Plus doux que les autres lectures : à 8 par seconde, Teams a répondu 429 sur les fils
    // (vu en direct). Une pause du service (Retry-After) arrête la série : la suite plus tard.
    await paced(fresh, async (c) => {
      const r = await chatsvc.get({ path: `/v1/threads/${encodeURIComponent(c)}`, query: { view: "msnp24Equivalent" } });
      if (!r.ok) return void failed.push(c);
      const members = ((r.json && r.json.members) || [])
        .map((m) => String((m && m.id) || ""))
        .filter((m) => /^8:[A-Za-z0-9:._-]{3,120}$/.test(m) && m !== me);
      raw.set(c, members);
    }, { width: 2, perSec: 3 });
    const names = raw.size ? await chatsvc.people(Array.from(raw.values()).flat()) : {};
    for (const [c, members] of raw) {
      const known = members.map((m) => names[m]).filter(Boolean);
      const shown = known.slice(0, 3).join(", ");
      const more = members.length - Math.min(3, known.length);
      membersCache.set(c, { at: Date.now(), name: shown ? (more > 0 ? `${shown} +${more}` : shown) : "", count: members.length });
    }
    const out = {};
    for (const c of want) {
      const hit = membersCache.get(c);
      if (hit && hit.name) out[c] = { name: hit.name, count: hit.count };
    }
    // Lus sans aucun nom (membres inconnus de Teams) : inutile de les redemander. Les refus
    // (pause, réseau) ne sont pas dans cette liste : ils seront redemandés.
    const empty = Array.from(raw.keys()).filter((c) => !out[c]);
    return { ok: true, names: out, empty, failed };
  };

  // --- Membres d'une conversation de groupe (panneau « Personnes ») ---
  // Même lecture que le nom des groupes (GET /v1/threads/{id}, lecture seule), mais la liste
  // entière : chaque membre « 8: » (pas les bots « 28: »), son nom (fetchShortProfile), « moi »
  // et s'il est administrateur. Gardée 5 min en mémoire de la page ; `fresh` la relit.
  const rosterCache = new Map(); // id -> { at, list: [{ mri, admin }] }
  const chatRoster = async ({ thread, fresh } = {}) => {
    const c = String(thread || "");
    if (!/^19:[A-Za-z0-9_.:=-]{1,200}@thread\.(v2|skype|tacv2)$/.test(c)) return { ok: false, error: "pas une conversation de groupe" };
    const hit = rosterCache.get(c);
    let list = !fresh && hit && Date.now() - hit.at < 5 * 60 * 1000 ? hit.list : null;
    if (!list) {
      const r = await chatsvc.get({ path: `/v1/threads/${encodeURIComponent(c)}`, query: { view: "msnp24Equivalent" } });
      if (!r.ok) return { ok: false, status: r.status || 0, error: r.error || `membres refusés par Teams (HTTP ${r.status || "?"})` };
      const seen = new Set();
      list = ((r.json && r.json.members) || [])
        .map((m) => ({ mri: String((m && m.id) || ""), admin: /^admin$/i.test(String((m && m.role) || "")) }))
        .filter((m) => /^8:[A-Za-z0-9:._-]{3,120}$/.test(m.mri) && !seen.has(m.mri) && seen.add(m.mri))
        .slice(0, 500);
      if (list.length) rosterCache.set(c, { at: Date.now(), list });
    }
    const me = await chatsvc.whoami();
    const names = await chatsvc.people(list.map((m) => m.mri));
    return { ok: true, members: list.map((m) => ({ mri: m.mri, name: String(names[m.mri] || ""), me: m.mri === me, admin: m.admin })) };
  };

  // --- Flux d'activité et appels, par le service de chat ---
  // Teams range son flux « Activité » (mentions, réponses, réactions à tes messages) dans la
  // conversation système 48:notifications et l'historique des appels dans 48:calllogs : deux
  // lectures, sans ouvrir le volet Activité. Chaque message porte sa charge dans une propriété
  // (« activity », « call-log »), objet ou JSON en texte. Lecture seule.
  const chatActivity = (() => {
    const CONV_ID = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const obj = (v) => {
      if (v && typeof v === "object") return v;
      if (typeof v !== "string" || !v.trim()) return null;
      try {
        const o = JSON.parse(v);
        return o && typeof o === "object" ? o : null;
      } catch {
        return null;
      }
    };
    const text = (v, n) => String(v == null ? "" : v).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim().slice(0, n);
    const ms = (v) => {
      const n = typeof v === "number" ? v : Date.parse(String(v || ""));
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    // Type Teams → type Trame ; tout autre type est gardé tel quel (« other »).
    const KIND = [
      [/mention/i, "mention"],
      [/repl/i, "reply"],
      [/reaction|like|emotion/i, "reaction"],
    ];
    const kindOf = (t) => (KIND.find(([re]) => re.test(t)) || [null, "other"])[1];
    const keys = (o) => (o && typeof o === "object" ? Object.keys(o).filter((k) => /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(k)).sort().slice(0, 40) : []);
    const read = async (id, query) => {
      const r = await chatsvc.get({ path: `/v1/users/ME/conversations/${encodeURIComponent(id)}/messages`, query });
      return r.ok
        ? { ok: true, messages: r.json?.messages || [], back: r.json?._metadata?.backwardLink }
        : { ok: false, error: r.error || `HTTP ${r.status || "?"}`, stage: r.stage };
    };
    const activityOf = (raw) => {
      const p = raw.properties || {};
      const a = obj(p.activity);
      if (!a) return null;
      const type = String(a.activityType || "");
      const thread = String(a.sourceThreadId || "");
      const ts = ms(a.activityTimestamp) || ms(raw.originalarrivaltime) || ms(raw.composetime);
      // Le contexte (« activityContext », objet ou JSON en texte) porte selon le type la
      // réaction, l'application qui notifie, l'équipe… : lu champ par champ, rien d'autre ne sort.
      const ctx = obj(a.activityContext) || {};
      const pick = (...names) => {
        for (const n of names) {
          for (const o of [a, ctx]) if (o[n] != null && String(o[n]).trim()) return o[n];
        }
        return "";
      };
      const kind = kindOf(type);
      // Vu en direct : le contexte d'une réaction n'a pas de champ « reactionKey », la clé de
      // la réaction EST un nom de champ (« like », « heart », « yes-tone1 »), tout en minuscules
      // quand les autres champs sont en casse mixte (« ClumpType », « activityVersion »).
      const keyed = kind === "reaction" ? Object.keys(ctx).find((k) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(k) && k !== "location") : "";
      const reaction = String(pick("reactionKey", "reactionType", "emotionKey", "emotionType", "reaction") || keyed || "").toLowerCase();
      const members = Number(a.sourceThreadRosterNonBotMemberCount);
      return {
        kind,
        // Teams pose la propriété « isread » sur la notification une fois lue : absente, non lue.
        unread: String(p.isread == null ? "" : p.isread).toLowerCase() !== "true",
        type: type.slice(0, 60),
        subtype: String(a.activitySubtype || "").slice(0, 60),
        ts,
        from: text(a.sourceUserImDisplayName, 200),
        conversation: text(a.sourceThreadTopic, 200),
        thread: CONV_ID.test(thread) ? thread : "",
        // Le lieu se lit dans l'id, même quand la conversation n'est pas ouvrable dans Trame.
        place: placeOf(thread, type),
        message: /^\d{1,20}$/.test(String(a.sourceMessageId || "")) ? String(a.sourceMessageId) : "",
        preview: text(a.messagePreview, 400),
        reaction: /^[a-z0-9][a-z0-9_-]{0,63}$/.test(reaction) ? reaction : "",
        app: text(pick("appName", "appDisplayName", "sourceAppName", "applicationName"), 80),
        team: text(pick("teamName", "sourceTeamName", "teamDisplayName"), 200),
        members: Number.isFinite(members) && members > 0 ? Math.min(100000, Math.round(members)) : 0,
        private: a.sourceThreadIsPrivateChannel === true || a.sourceThreadIsPrivateChannel === "true",
        // readside (§ 23) : id de la notification (pour la marquer lue) et sa version, comparée
        // au repère « tout marquer comme lu » ; la version ne sort pas de la page.
        id: /^\d{1,20}$/.test(String(raw.id || "")) ? String(raw.id) : "",
        version: readside.stamp(raw.version),
      };
    };
    // Canal (« @thread.tacv2 »), réunion (« 19:meeting_ »), tête-à-tête (« @unq.gbl.spaces »),
    // groupe (« @thread.v2 »), application (notification sans conversation, Graph ou bot).
    const placeOf = (thread, type) => {
      if (/@thread\.tacv2$/.test(thread)) return "channel";
      if (/^19:meeting_/.test(thread)) return "meeting";
      if (/@unq\.gbl\.spaces$/.test(thread)) return "chat";
      if (/@thread\.(v2|skype)$/.test(thread)) return "group";
      if (/graph|app|bot|workflow|connector/i.test(type)) return "app";
      return "";
    };
    const callOf = (raw, me) => {
      const p = raw.properties || {};
      const c = obj(p["call-log"]) || obj(p.calllog) || obj(p.callLog);
      if (!c) return null;
      const dir = String(c.callDirection || "").toLowerCase();
      const outgoing = dir === "outgoing" || (me && String(c.originator || "") === me);
      const other = outgoing ? c.targetParticipant : c.originatorParticipant;
      const start = ms(c.startTime) || ms(raw.originalarrivaltime);
      const connect = ms(c.connectTime);
      const end = ms(c.endTime);
      const thread = String(c.threadId || "");
      const otherMri = String((outgoing ? c.target : c.originator) || (other && other.id) || "");
      return {
        id: /^\d{1,20}$/.test(String(raw.id || "")) ? String(raw.id) : "",
        other: /^8:[A-Za-z0-9:._-]{3,120}$/.test(otherMri) ? otherMri : "",
        direction: outgoing ? "outgoing" : "incoming",
        state: String(c.callState || "").toLowerCase().slice(0, 30),
        type: String(c.callType || "").slice(0, 30),
        ts: start,
        duration_s: connect && end > connect ? Math.round((end - connect) / 1000) : 0,
        with: text(other && other.displayName, 200),
        thread: CONV_ID.test(thread) ? thread : "",
      };
    };
    const callRows = async (messages) => {
      const me = chatsvc.me();
      const callItems = messages.map((m) => callOf(m, me)).filter(Boolean);
      callItems.sort((a, b) => b.ts - a.ts);
      // Teams ne met souvent pas le nom du correspondant dans la charge (vu en direct : 13 sur
      // 44) : il est demandé comme pour les tête-à-tête, par son identifiant.
      const unnamed = callItems.filter((c) => !c.with && c.other).map((c) => c.other);
      const names = unnamed.length ? await chatsvc.people(unnamed) : {};
      for (const c of callItems) {
        if (!c.with && c.other) c.with = text(names[c.other], 200);
        // Gardé pour rappeler depuis la section Appels de Trame (identifiant, pas de contenu).
        c.mri = c.other;
        delete c.other;
      }
      return callItems;
    };
    const cursors = new Map();
    const callHistory = async (limit, cursor) => {
      const previous = cursor ? cursors.get(cursor) : null;
      if (cursor && (!previous || previous.until <= Date.now() || previous.me !== chatsvc.me())) {
        return { ok: false, error: "Curseur d’appels inconnu ou expiré. Repars de la première page." };
      }
      const query = previous?.query || { view: "msnp24Equivalent", pageSize: Math.min(100, limit) };
      const log = await read("48:calllogs", query);
      if (!log.ok) return log;
      if (previous && previous.me !== chatsvc.me()) {
        return { ok: false, error: "Le compte Teams a changé. Repars de la première page." };
      }
      let next = null;
      if (log.back) {
        // Le lien de Teams reste dans la page. Seuls ses paramètres de pagination sont repris.
        const nextQuery = { view: "msnp24Equivalent", pageSize: query.pageSize };
        try {
          const params = new URL(log.back).searchParams;
          for (const key of ["startTime", "syncState"]) {
            if (params.get(key)) nextQuery[key] = params.get(key);
          }
        } catch {
          return { ok: false, error: "Lien de pagination des appels Teams illisible." };
        }
        if ((!nextQuery.startTime && !nextQuery.syncState) ||
            (nextQuery.startTime === query.startTime && nextQuery.syncState === query.syncState)) {
          return { ok: false, error: "La pagination des appels Teams ne progresse pas." };
        }
        next = crypto.randomUUID();
        if (cursors.size >= 256) cursors.delete(cursors.keys().next().value);
        cursors.set(next, { query: nextQuery, until: Date.now() + 30 * 60 * 1000, me: chatsvc.me() });
      }
      return { ok: true, calls: await callRows(log.messages), next_cursor: next };
    };
    return async ({ limit = 50, calls = true, history = false, cursor = null } = {}) => {
      const n = Math.max(1, Math.min(200, Number(limit) || 50));
      if (history) return callHistory(n, cursor);
      const query = (pageSize) => ({ view: "msnp24Equivalent", pageSize });
      const [feed, log] = await Promise.all([read("48:notifications", query(n)), calls ? read("48:calllogs", query(Math.min(100, n))) : null]);
      if (!feed.ok && !(log && log.ok)) return { ok: false, stage: feed.stage, error: feed.error };
      const items = feed.ok ? feed.messages.map(activityOf).filter(Boolean) : [];
      items.sort((a, b) => b.ts - a.ts);
      // readside (§ 23) : la règle de lecture de Teams (drapeau de la notification, ou repère
      // « tout marquer comme lu » à sa version ou après). Repère illisible : le drapeau seul.
      readside.applyReadRule(items, feed.ok ? await readside.feedHorizons() : null);
      const callItems = log && log.ok ? await callRows(log.messages) : [];
      // Forme des charges (noms de champs, jamais leurs valeurs) : de quoi ajuster la lecture.
      const firstA = feed.ok ? feed.messages.map((m) => obj((m.properties || {}).activity)).find(Boolean) : null;
      const firstC = log && log.ok ? log.messages.map((m) => obj((m.properties || {})["call-log"])).find(Boolean) : null;
      return {
        ok: true,
        activity: items.slice(0, n),
        calls: callItems.slice(0, n),
        errors: { activity: feed.ok ? null : feed.error, calls: !log || log.ok ? null : log.error },
        shape: {
          activity_messages: feed.ok ? feed.messages.length : 0,
          activity_unread: items.filter((i) => i.unread).length,
          activity_keys: keys(firstA),
          context_keys: feed.ok ? Array.from(new Set(feed.messages.flatMap((m) => keys(obj((obj((m.properties || {}).activity) || {}).activityContext))))).slice(0, 40) : [],
          call_messages: log && log.ok ? log.messages.length : 0,
          call_keys: keys(firstC),
          property_names: feed.ok ? Array.from(new Set(feed.messages.flatMap((m) => keys(m.properties)))).slice(0, 40) : [],
        },
      };
    };
  })();

  /* readside:début */
  // --- Lecture enrichie par le service de chat (docs/teams-web-api.md, § 23) ---------------
  // Quatre ajouts, tous faits DANS la page avec la session du service de chat (`chatsvc`) :
  //   - flux d'activité : règle de lecture de Teams, une notification marquée lue, tout marqué lu ;
  //   - accusés de lecture : horizons de lecture des membres d'un fil (« Vu par … ») ;
  //   - « en train d'écrire » sortant (Control/Typing, Control/ClearTyping), au rythme de Teams ;
  //   - fenêtre de messages autour d'un repère (ouvrir un fil SUR un message, puis continuer
  //     dans les deux sens).
  // Rien d'authentifiant ne sort : ni jeton, ni adresse du service, ni lien de pagination (seul
  // le repère numérique d'un lien est rendu). NON VÉRIFIÉ EN DIRECT : requêtes et lecture des
  // réponses sont portées d'un autre client et testées sur des réponses fabriquées.
  // Logique portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
  // crates/chatsvc/src/activity_feed.rs (isActivityRead, markReadStatus,
  // setConsumptionHorizonBookmark), receipts.rs, window.rs, messages.rs (typing_body),
  // crates/core/src/receipts.rs (qui a vu un message) et crates/app-state/src/typing.rs (cadence).
  const readside = (() => {
    const FEED = "48:notifications";
    // Conversations où Trame lit des accusés, signale une saisie ou ouvre une fenêtre.
    const CHAT = /^19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces)$/;
    const ANY = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    const MID = /^\d{1,20}$/;
    const MRI = /^8:[A-Za-z0-9:._-]{3,120}$/;
    const enc = (c) => encodeURIComponent(c);
    const feedPath = `/v1/users/ME/conversations/${enc(FEED)}`;
    const names = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).filter((k) => /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(k)).sort().slice(0, 40) : []);
    // Diagnostic : comptes, statuts HTTP et NOMS de champs de la dernière réponse. Jamais une valeur.
    const diag = {
      feed: { reads: 0, writes: 0, proven: 0, uncertain: 0, status: 0, keys: [], bookmark: false, seen: false },
      receipts: { reads: 0, status: 0, disabled: 0, members: 0, parsed: 0, keys: [], entry_keys: [], own_setting: "unknown" },
      typing: { sent: 0, cleared: 0, throttled: 0, failed: 0, status: 0 },
      window: { reads: 0, status: 0, messages: 0, anchored: 0, keys: [], metadata_keys: [], older: false, newer: false },
    };
    // Horodatage (ms) d'une valeur du service : nombre, chiffres en texte, ou date ISO.
    const stamp = (v) => {
      if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
      const t = String(v == null ? "" : v).trim();
      if (/^\d{1,16}$/.test(t)) return Number(t);
      const n = Date.parse(t);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const flag = (v) => v === true || String(v == null ? "" : v).toLowerCase() === "true";
    const obj = (v) => {
      if (v && typeof v === "object") return v;
      try {
        const o = JSON.parse(String(v || ""));
        return o && typeof o === "object" ? o : null;
      } catch {
        return null;
      }
    };
    // « arrivée;horodatage;message » : deux premiers champs en nombres, sinon null.
    const parts = (text) => {
      const p = String(text == null ? "" : text).split(";").map((x) => x.trim());
      if (!/^\d{1,16}$/.test(p[0] || "")) return null;
      return { arrival: Number(p[0]), at: /^\d{1,16}$/.test(p[1] || "") ? Number(p[1]) : null, mid: p[2] || "" };
    };

    // ---- Flux d'activité --------------------------------------------------------------------
    // Les deux repères de la conversation du flux : `seen` (la cloche, `consumptionhorizon`) et
    // `bookmark` (« tout marquer comme lu », `consumptionHorizonBookmark`, écrit « 0;{ms};0 »).
    const horizonsOf = (conversation) => {
      const props = (conversation && conversation.properties) || {};
      const seen = parts(props.consumptionhorizon);
      const mark = parts(props.consumptionHorizonBookmark);
      return { seen: seen ? seen.arrival : 0, bookmark: mark ? (mark.arrival === 0 ? mark.at || 0 : mark.arrival) : 0 };
    };
    const feedHorizons = async () => {
      const r = await chatsvc.get({ path: feedPath });
      diag.feed.reads++;
      diag.feed.status = r.status || 0;
      if (!r.ok || !r.json) return null;
      diag.feed.keys = names(r.json.properties);
      const h = horizonsOf(r.json);
      diag.feed.bookmark = h.bookmark > 0;
      diag.feed.seen = h.seen > 0;
      return h;
    };
    // `isActivityRead` de Teams : le drapeau de la notification, ou le repère « tout marquer
    // comme lu » à sa version ou après. Une version ou un repère absent (0) ne prouve rien : le
    // drapeau seul décide alors (la référence lirait « lu » ; ici le doute reste « non lu »).
    const isRead = (item, horizons) => Boolean(item.flag) || Boolean(horizons && horizons.bookmark > 0 && item.version > 0 && horizons.bookmark >= item.version);
    // `getUnreadMetadataInfo` : non lue ET plus récente que le repère de la cloche.
    const countsForBell = (item, horizons) => !isRead(item, horizons) && item.ts > ((horizons && horizons.seen) || 0);
    // Applique la règle aux lignes de `chatactivity` (`unread` vient du drapeau) ; la version,
    // qui ne sert qu'ici, est retirée.
    const applyReadRule = (items, horizons) => {
      for (const it of items || []) {
        if (it.unread) it.unread = !isRead({ flag: false, version: it.version || 0 }, horizons);
        delete it.version;
      }
      return items;
    };
    const notSent = (error, extra = {}) => ({ ok: false, attempted: false, error, ...extra });
    const uncertain = (error) => ({ ok: false, attempted: true, uncertain: true, error });
    const proven = async (check, tries = [0, 700, 1500]) => {
      for (const wait of tries) {
        if (wait) await sleep(wait);
        try {
          if (await check()) return true;
        } catch {}
      }
      return false;
    };
    const feedPage = () => chatsvc.get({ path: `${feedPath}/messages`, query: { view: "msnp24Equivalent", pageSize: 200 } });
    const feedItem = (r, id) => ((r.ok && r.json && r.json.messages) || []).find((m) => m && String(m.id) === id && obj((m.properties || {}).activity));
    // Une notification marquée lue (`markReadStatus` de Teams). Avant : elle est retrouvée par son
    // id dans le flux, et c'est bien une notification d'activité. Un seul essai. Après : relue.
    const markRead = async (id) => {
      if (!MID.test(id)) return notSent("notification sans identifiant Teams");
      const before = feedItem(await feedPage(), id);
      if (!before) return notSent("notification introuvable dans le flux d'activité");
      if (flag(before.properties.isread)) return { ok: true, already: true };
      const w = await chatsvc.write("feedread", FEED, id, { isread: "true" });
      diag.feed.writes++;
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, refused: true, status: w.status || 0, error: `marquer la notification comme lue refusé (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const after = feedItem(await feedPage(), id);
        return Boolean(after && flag(after.properties.isread));
      });
      ok ? diag.feed.proven++ : diag.feed.uncertain++;
      return ok ? { ok: true } : uncertain("notification lue non confirmée par le service de chat");
    };
    // Tout marquer comme lu (`setConsumptionHorizonBookmark` de Teams) : le repère passe à
    // maintenant. Un seul essai ; prouvé quand le repère relu est à cette heure ou après.
    const markAllRead = async () => {
      const now = Date.now();
      const before = await feedHorizons();
      if (!before) return notSent("flux d'activité illisible sur le service de chat");
      const w = await chatsvc.write("feedreadall", FEED, null, { consumptionHorizonBookmark: `0;${now};0` });
      diag.feed.writes++;
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, refused: true, status: w.status || 0, error: `tout marquer comme lu refusé (HTTP ${w.status})` };
      const ok = await proven(async () => {
        const after = await feedHorizons();
        return Boolean(after && after.bookmark >= now);
      });
      ok ? diag.feed.proven++ : diag.feed.uncertain++;
      return ok ? { ok: true } : uncertain("« tout marquer comme lu » non confirmé par le service de chat");
    };
    const feedRead = async ({ id, all } = {}) => (all === true ? markAllRead() : markRead(String(id || "")));

    // ---- Accusés de lecture -----------------------------------------------------------------
    // Le réglage de l'utilisateur (`readReceiptsEnabled`, propriétés de l'utilisateur) : coupé,
    // Teams ne montre aucun accusé et Trame non plus. Gardé 5 min ; illisible : « unknown ».
    let ownSetting = null; // { at, value: true | false | null }
    const ownReceipts = async () => {
      if (ownSetting && Date.now() - ownSetting.at < 5 * 60 * 1000) return ownSetting.value;
      const r = await chatsvc.get({ path: "/v1/users/ME/properties", query: {} });
      let value = null;
      if (r.ok && r.json) {
        const raw = r.json.readReceiptsEnabled;
        const t = String(raw == null ? "" : raw).replace(/^"|"$/g, "").toLowerCase();
        value = raw === true || t === "true" ? true : raw === false || t === "false" ? false : null;
        ownSetting = { at: Date.now(), value };
      }
      diag.receipts.own_setting = value === null ? "unknown" : value ? "on" : "off";
      return value;
    };
    const user = (mri) => String(mri || "").split(":").pop().toLowerCase();
    // Horizons des membres : [{ mri, until, at }] ; une entrée illisible est écartée.
    const horizonList = (body) => {
      const list = body && body.consumptionhorizons;
      if (!Array.isArray(list)) return null;
      const out = [];
      for (const e of list.slice(0, 1000)) {
        const mri = String((e && e.id) || "");
        const p = e && typeof e.consumptionhorizon === "string" ? parts(e.consumptionhorizon) : null;
        if (MRI.test(mri) && p) out.push({ mri, until: p.arrival, at: p.at == null ? p.arrival : p.at });
      }
      return out;
    };
    // Qui a vu un message : les membres dont l'horizon est à son heure d'arrivée ou après, du
    // premier lecteur au dernier.
    const readersOf = (others, ts) => others.filter((o) => o.until >= ts).sort((a, b) => a.at - b.at || a.mri.localeCompare(b.mri));
    const receipts = async ({ thread } = {}) => {
      const c = String(thread || "");
      if (!CHAT.test(c)) return { ok: true, enabled: false, reason: "unsupported" };
      if ((await ownReceipts()) === false) return { ok: true, enabled: false, reason: "own_setting" };
      const r = await chatsvc.get({ path: `/v1/threads/${enc(c)}/consumptionhorizons` });
      diag.receipts.reads++;
      diag.receipts.status = r.status || 0;
      // 403 ou 404 : accusés de lecture coupés (par l'organisation, ou pour ce fil).
      if (r.status === 403 || r.status === 404) {
        diag.receipts.disabled++;
        return { ok: true, enabled: false, reason: "disabled" };
      }
      if (!r.ok) return { ok: false, stage: r.stage || "chatsvc", status: r.status || 0, error: r.error || "horizons de lecture refusés par le service de chat" };
      diag.receipts.keys = names(r.json);
      const all = horizonList(r.json);
      if (!all) return { ok: false, stage: "shape", status: r.status || 0, error: "réponse sans liste d'horizons de lecture" };
      const raw = (r.json.consumptionhorizons || []).filter((e) => e && typeof e === "object");
      diag.receipts.members = raw.length;
      diag.receipts.parsed = all.length;
      diag.receipts.entry_keys = Array.from(new Set(raw.slice(0, 20).flatMap(names))).sort();
      const me = await chatsvc.whoami();
      if (!me) return { ok: false, stage: "bearer", status: 0, error: "identité de l'utilisateur inconnue" };
      const others = all.filter((o) => user(o.mri) !== user(me));
      // Mes derniers messages, avec leur heure d'arrivée réelle (celle que l'horizon compare).
      const page = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}/messages`, query: { view: "msnp24Equivalent", pageSize: 30 } });
      if (!page.ok) return { ok: false, stage: page.stage || "chatsvc", status: page.status || 0, error: page.error || "messages refusés par le service de chat" };
      const mine = ((page.json && page.json.messages) || [])
        .filter((m) => m && MID.test(String(m.id || "")) && chatMessage.isUser(m) && !(m.properties || {}).deletetime && String(m.from || "").endsWith(`/contacts/${me}`))
        .map((m) => ({ id: String(m.id), ts: stamp(m.originalarrivaltime || m.composetime) }))
        .filter((m) => m.ts > 0)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 10);
      const seen = mine.map((m) => ({ id: m.id, readers: readersOf(others, m.ts) }));
      let looked = {};
      try {
        looked = await chatsvc.people(Array.from(new Set(seen.flatMap((m) => m.readers.map((o) => o.mri)))).slice(0, 100));
      } catch {}
      return {
        ok: true,
        enabled: true,
        others: others.length,
        // Par message : combien l'ont vu, et leurs noms (un inconnu est omis, le nombre reste juste).
        messages: seen.map((m) => ({ id: m.id, count: m.readers.length, readers: m.readers.map((o) => String(looked[o.mri] || "").trim().slice(0, 200)).filter(Boolean).slice(0, 50) })),
      };
    };

    // ---- « En train d'écrire », sortant -----------------------------------------------------
    // Comme Teams : un signal au début de la saisie, répété au plus toutes les 20 s tant que
    // l'utilisateur écrit, et un signal de fin quand la zone se vide (seulement si un signal de
    // début est parti). Sans preuve, jamais rejoué, échec silencieux.
    const TYPING_EVERY = 20 * 1000;
    const typingAt = new Map(); // conversation -> heure du dernier signal de début
    const typingBody = (active) => ({ content: "", messagetype: active ? "Control/Typing" : "Control/ClearTyping", contenttype: "Application/Message" });
    const typing = async ({ thread, active } = {}) => {
      const c = String(thread || "");
      if (!CHAT.test(c)) return { ok: false, sent: false, error: "conversation non autorisée" };
      const now = Date.now();
      if (active === true) {
        const last = typingAt.get(c);
        if (last != null && now - last < TYPING_EVERY) {
          diag.typing.throttled++;
          return { ok: true, sent: false, throttled: true };
        }
        typingAt.delete(c);
        if (typingAt.size >= 50) typingAt.delete(typingAt.keys().next().value);
        typingAt.set(c, now);
      } else if (!typingAt.delete(c)) {
        return { ok: true, sent: false };
      }
      let w;
      try {
        w = await chatsvc.write("typing", c, null, typingBody(active === true));
      } catch {
        w = { ok: false, sent: false };
      }
      diag.typing.status = w.status || 0;
      if (w.ok) active === true ? diag.typing.sent++ : diag.typing.cleared++;
      else diag.typing.failed++;
      return { ok: Boolean(w.ok), sent: Boolean(w.sent) };
    };

    // ---- Fenêtre de messages autour d'un repère ---------------------------------------------
    // GET …/messages/epochTimeStamp/{repère}?pageSize&direction=BIDIRECTIONAL|BACKWARD|FORWARD :
    // les messages autour d'un message (son id est son heure d'arrivée), puis la suite dans un
    // sens par le repère lu dans `backwardLink` / `forwardLink`. Le lien reste dans la page.
    const DIRECTIONS = { around: "BIDIRECTIONAL", older: "BACKWARD", newer: "FORWARD" };
    const cursorOf = (meta, key) => {
      const m = /\/epochTimeStamp\/(\d{1,20})(?:[?/]|$)/.exec(String((meta && meta[key]) || ""));
      return m ? m[1] : null;
    };
    const windowOf = async ({ thread, anchor, direction = "around", size = 40 } = {}) => {
      const c = String(thread || "");
      const a = String(anchor || "");
      const dir = DIRECTIONS[direction];
      if (!ANY.test(c) || !MID.test(a) || !dir) return { ok: false, stage: "args", status: 0, error: "fenêtre de messages : conversation, repère ou sens invalide" };
      const pageSize = Math.max(10, Math.min(100, Math.round(Number(size)) || 40));
      const r = await chatsvc.get({
        path: `/v1/users/ME/conversations/${enc(c)}/messages/epochTimeStamp/${a}`,
        query: { pageSize, direction: dir, includeMetadata: "true", locationType: "Primary" },
      });
      diag.window.reads++;
      diag.window.status = r.status || 0;
      if (!r.ok) return { ok: false, stage: r.stage || "chatsvc", status: r.status || 0, error: r.error || "fenêtre de messages refusée par le service de chat" };
      const list = r.json && r.json.messages;
      diag.window.keys = names(r.json);
      if (!Array.isArray(list)) return { ok: false, stage: "shape", status: r.status || 0, error: "réponse sans liste de messages" };
      const meta = (r.json && r.json._metadata) || {};
      const me = chatsvc.me();
      const acc = new Map();
      const authors = new Map();
      for (const raw of list) {
        if (!raw || !raw.id || !chatMessage.isUser(raw) || acc.has(String(raw.id))) continue;
        acc.set(String(raw.id), { ...chatThread.convert(raw, me), fromMe: Boolean(me) && String(raw.from || "").endsWith(`/contacts/${me}`) });
        const author = /\/contacts\/(8:[A-Za-z0-9:._-]{3,120})$/.exec(String(raw.from || ""));
        if (author && raw.imdisplayname) authors.set(author[1], String(raw.imdisplayname).trim());
      }
      const ordered = Array.from(acc.values())
        .filter((m) => m.text || m.files.length || m.images.length || m.cards.length)
        .sort((x, y) => (x.ts || 0) - (y.ts || 0) || Number(x.id) - Number(y.id));
      await Promise.all([chatThread.pictures(ordered), chatThread.reactors(ordered, authors)]);
      const older = cursorOf(meta, "backwardLink");
      const newer = cursorOf(meta, "forwardLink");
      const anchored = ordered.some((m) => m.id === a);
      Object.assign(diag.window, { messages: list.length, metadata_keys: names(meta), older: Boolean(older), newer: Boolean(newer) });
      if (anchored) diag.window.anchored++;
      // `older` / `newer` : repère à redemander pour continuer dans ce sens ; null : plus rien.
      return { ok: true, messages: ordered.map(({ ts, ...m }) => m), anchored, older: direction === "newer" ? null : older, newer: direction === "older" ? null : newer };
    };

    const state = () => JSON.parse(JSON.stringify(diag));
    return { stamp, horizonsOf, feedHorizons, isRead, countsForBell, applyReadRule, feedRead, receipts, horizonList, readersOf, typing, typingBody, window: windowOf, cursorOf, state };
  })();
  /* readside:fin */
  const SEARCH_TTL = 2 * 60 * 1000;
  const mriOfFrom = (from) => {
    const m = /\/contacts\/([^/?#]+)$/.exec(String(from || ""));
    return m ? decodeURIComponent(m[1]) : String(from || "");
  };

  // --- Réunions terminées, lues sur le service de chat (sans ouvrir les conversations) ---
  // Relevé en direct (sonde, 27/11/2026) : chaque occurrence laisse un `Event/Call` de début
  // (`<partlist …>` avec `meetingdetails`, `starttime`, `endtime`), un `Event/Call` de fin
  // (`<ended/>…`), et un `RichText/Media_CallTranscript` quand elle est transcrite. La carte
  // « La réunion est terminée » de la page porte l'id du message de FIN (même `mid` que la page,
  // vérifié sur deux réunions) : la lecture des transcriptions par la page reste valable.
  // La conversation Teams d'une réunion, lue dans son lien (« …/meetup-join/19%3ameeting_…%40thread.v2/0 ») ;
  // une réunion de canal porte l'id du canal (« @thread.tacv2 »). "" sans lien Teams.
  const meetingThreadOf = (joinUrl) => meetingLinkOf(joinUrl).thread;
  // Conversation et publication d'une réunion : une réunion de canal porte, après l'id du canal,
  // l'id du message qui l'annonce dans le canal (« …%40thread.tacv2/1700000000000?context=… ») ;
  // ses fins d'appel sont des réponses à ce message. "0" (réunion hors canal) : pas de publication.
  const meetingLinkOf = (joinUrl) => {
    let u = String(joinUrl || "");
    try {
      u = decodeURIComponent(u);
    } catch {}
    const m = /\b(19:[A-Za-z0-9_.=-]{1,200}@thread\.(?:v2|tacv2|skype))(?:\/(\d{1,20}))?/.exec(u);
    if (!m) return { thread: "", root: "" };
    return { thread: m[1], root: /@thread\.tacv2$/.test(m[1]) && m[2] && m[2] !== "0" ? m[2] : "" };
  };
  // Fil d'une réunion de canal sur le service de chat : la publication et ses réponses.
  const CHANNEL_MEETING = /^19:[A-Za-z0-9_.=-]{1,200}@thread\.tacv2;messageid=\d{1,20}$/;
  // Un appel coupé puis relancé laisse deux fins d'appel pour UN SEUL rendez-vous : une seule
  // réunion par créneau, celle qui a une transcription (sinon la dernière terminée).
  const oneAppointment = (recaps) => {
    const by = new Map();
    for (const r of recaps) {
      const kept = by.get(r.when);
      if (!kept) by.set(r.when, r);
      else if ((r.transcript && !kept.transcript) || (r.transcript === kept.transcript && r.ts > kept.ts)) by.set(r.when, r);
    }
    return recaps.filter((r) => by.get(r.when) === r);
  };

  const chatMeetings = (() => {
    const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
    const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
    const pad = (n) => String(n).padStart(2, "0");
    const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    // Comme la carte de la page : « vendredi 27 novembre 2026 11:00 - 11:20 ».
    const when = (a, b) => `${DAYS[a.getDay()]} ${a.getDate()} ${MONTHS[a.getMonth()]} ${a.getFullYear()} ${hm(a)} - ${hm(b)}`;
    const tag = (html, name) => {
      const m = new RegExp(`<${name}>([^<]{1,80})</${name}>`, "i").exec(String(html || ""));
      return m ? m[1].trim() : "";
    };
    // Relevé en direct : `starttime` / `endtime` sont en UTC SANS « Z » (« 2026-11-26T08:00:00 »
    // pour 09:00 à Paris) ; lus sinon comme heure locale, avec une heure d'écart.
    const dateOf = (v) => {
      if (!v) return null;
      // Sans fuseau (ni « Z » ni « +01:00 ») : UTC, quel que soit le format.
      const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(v);
      const s = /^\d{10,16}$/.test(v) ? Number(v) : zoned ? v : /T\d{2}:\d{2}/.test(v) ? `${v}Z` : `${v} UTC`;
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    // Une réunion récurrente porte la date de DÉBUT DE SÉRIE : on garde le jour de l'appel lui-même
    // et seulement les heures prévues (« jeudi 15 octobre » pour chaque occurrence, sinon).
    const onDay = (day, at) => {
      const d = new Date(day);
      d.setHours(at.getHours(), at.getMinutes(), 0, 0);
      return d;
    };
    // Le créneau d'une occurrence déplacée n'est que dans l'agenda : Teams le lit par Graph
    // (`/me/events`, vu dans la capture). Avec le jeton Graph que Teams a posé, on lit l'agenda
    // du jour de l'appel ; un événement ne remplace le créneau que s'il est le SEUL à porter le
    // sujet de la réunion et à commencer à moins de 2 h de l'appel. Sinon rien ne change.
    const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    const calendar = new Map(); // jour (AAAA-MM-JJ) -> événements, le temps d'un appel de l'op
    const dayEvents = async (d) => {
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (calendar.has(key)) return calendar.get(key);
      const pending = dayList(d);
      calendar.set(key, pending); // la promesse : deux lectures parallèles du même jour, un appel
      return pending;
    };
    const dayList = async (d) => {
      const from = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const to = new Date(from.getTime() + 86400000);
      const url = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}&$select=subject,start,end,onlineMeeting&$top=100`;
      let list = [];
      // Sans jeton Graph posé par Teams, l'appel partirait sans signature et Graph le refuserait
      // (401), une fois par jour de réunion : on ne demande rien, le créneau de l'appel reste.
      if (!apiCapture.signable(url)) return list;
      try {
        const r = await ops.webfetch({ url, method: "GET", sign: true, json: true, cookies: false, headers: { Prefer: 'outlook.timezone="UTC"' } });
        if (r && r.status === 401) apiCapture.reject(url); // jeton refusé : plus d'appel avec lui
        if (r && r.ok && r.json && Array.isArray(r.json.value)) {
          list = r.json.value
            .map((e) => ({
              subject: norm(e && e.subject),
              thread: meetingThreadOf(e && e.onlineMeeting && e.onlineMeeting.joinUrl),
              root: meetingLinkOf(e && e.onlineMeeting && e.onlineMeeting.joinUrl).root,
              joinUrl: String((e && e.onlineMeeting && e.onlineMeeting.joinUrl) || "").slice(0, 2000),
              start: new Date(`${String((e && e.start && e.start.dateTime) || "").replace(/Z$/, "")}Z`),
              end: new Date(`${String((e && e.end && e.end.dateTime) || "").replace(/Z$/, "")}Z`),
            }))
            .filter((e) => e.subject && !Number.isNaN(e.start.getTime()) && !Number.isNaN(e.end.getTime()));
        }
      } catch {}
      return list;
    };
    // L'événement de la réunion d'abord par sa conversation (lien de la réunion) : le sujet de
    // l'agenda diffère souvent du nom de la conversation (« Suivi : Migration weekly » contre
    // « Migration weekly »). Le sujet ne sert qu'à défaut.
    const fromCalendar = async (topic, callStart, thread) => {
      const near = (await dayEvents(callStart)).filter((e) => Math.abs(e.start - callStart) <= 2 * 3600000);
      // Réunion de canal : son fil est « canal;messageid=publication ».
      const [conv, root] = String(thread || "").split(";messageid=");
      const same = near.filter((e) => conv && e.thread === conv && (!root || e.root === root));
      if (same.length) return same.reduce((a, b) => (Math.abs(b.start - callStart) < Math.abs(a.start - callStart) ? b : a));
      const want = norm(topic);
      if (!want) return null;
      const named = near.filter((e) => e.subject === want);
      return named.length === 1 ? named[0] : null;
    };
    // Pages de 200 messages, au plus MAX_PAGES : dans un groupe actif, l'appel d'il y a quelques
    // jours est souvent au-delà des 200 derniers messages.
    const MAX_PAGES = 3;
    const read = async (thread) => {
      const path = `/v1/users/ME/conversations/${encodeURIComponent(thread)}/messages`;
      let query = { view: "msnp24Equivalent", pageSize: 200 };
      const acc = new Map();
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = await chatsvc.get({ path, query });
        if (!r.ok) {
          if (page === 0) return { ok: false, error: r.error || "fil refusé par le service de chat" };
          break;
        }
        const list = (r.json && r.json.messages) || [];
        for (const m of list) if (m && /^\d{1,20}$/.test(String(m.id || ""))) acc.set(String(m.id), m);
        const back = r.json && r.json._metadata && r.json._metadata.backwardLink;
        if (!list.length || !back) break;
        try {
          const q = new URL(back).searchParams;
          query = {};
          for (const k of ["view", "pageSize", "startTime", "syncState"]) if (q.get(k)) query[k] = q.get(k);
        } catch {
          break;
        }
      }
      return { ok: true, msgs: Array.from(acc.values()).sort((a, b) => Number(a.id) - Number(b.id)) };
    };
    // Toutes les sortes de réunion : la conversation d'une réunion planifiée (« 19:meeting_… »),
    // et les appels d'un groupe ou d'un tête-à-tête (« Réunion maintenant », réunion planifiée
    // dans un groupe existant, appel transcrit) qui laissent les mêmes `Event/Call`. Hors des
    // conversations de réunion, seuls les appels transcrits comptent : un appel sans transcription
    // n'a rien à télécharger.
    const MEETING_CHAT = /^19:meeting_[A-Za-z0-9_-]{1,200}@thread\.v2$/;
    const CALL_CHAT = /^19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces)$/;
    const one = async (thread, topic) => {
      const got = await read(thread);
      if (!got.ok) return { thread, ok: false, error: got.error };
      const msgs = got.msgs;
      const onlyTranscribed = !MEETING_CHAT.test(thread) && !CHANNEL_MEETING.test(thread);
      const recaps = [];
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        const content = String(m.content || "");
        if (m.messagetype !== "Event/Call" || !/^\s*<ended\b/i.test(content)) continue;
        const endId = Number(m.id);
        // Le début de cette occurrence : le dernier `<partlist` de début avant la fin.
        let start = null;
        for (let j = i - 1; j >= 0; j--) {
          const x = msgs[j];
          if (x.messagetype === "Event/Call" && /^\s*<ended\b/i.test(String(x.content || ""))) break;
          if (x.messagetype === "Event/Call" && /^\s*<partlist\b/i.test(String(x.content || ""))) {
            start = x;
            break;
          }
        }
        const startId = start ? Number(start.id) : endId;
        // Heures prévues de CETTE occurrence : celles du message de fin d'abord (une occurrence
        // déplacée y garde son créneau, vu en direct), sinon celles du début (créneau de la série).
        const plannedIn = (x) => (x ? [dateOf(tag(x.content, "starttime")), dateOf(tag(x.content, "endtime"))] : [null, null]);
        const fromEnd = plannedIn(m);
        const planned = fromEnd[0] && fromEnd[1] ? fromEnd : plannedIn(start);
        const actual = new Date(startId);
        const a = planned[0] ? onDay(actual, planned[0]) : actual;
        let b = planned[1] ? onDay(actual, planned[1]) : new Date(endId);
        if (b < a) b = new Date(endId);
        // Transcrite : un message de transcription entre le début et peu après la fin.
        const transcript = msgs.some((x) => x.messagetype === "RichText/Media_CallTranscript" && Number(x.id) >= startId && Number(x.id) <= endId + 10 * 60 * 1000);
        if (onlyTranscribed && !transcript) continue;
        // L'agenda dit le créneau de CETTE occurrence (déplacée ou non) quand il le dit sans doute.
        const ev = await fromCalendar(topic, actual, thread);
        const slot = ev ? [ev.start, ev.end] : [a, b];
        recaps.push({ mid: String(m.id), when: when(slot[0], slot[1]), transcript, ts: endId, calendar: Boolean(ev), ...(ev && ev.joinUrl ? { join_url: ev.joinUrl } : {}) });
      }
      return { thread, ok: true, recaps: oneAppointment(recaps).reverse() };
    };
    return async ({ threads = [], topics = {} } = {}) => {
      const ids = (Array.isArray(threads) ? threads : []).filter((t) => CALL_CHAT.test(String(t)) || CHANNEL_MEETING.test(String(t))).slice(0, 30);
      calendar.clear();
      const topicOf = (t) => (topics && typeof topics === "object" && topics[t]) || "";
      const out = await paced(ids, (t) => one(t, topicOf(t)), { onError: (e, t) => ({ thread: t, ok: false, error: String((e && e.message) || e) }) });
      return { ok: true, chats: out };
    };
  })();

  // --- L'agenda d'une période, lu sur Graph avec le jeton que Teams a posé (lecture seule) ---
  // Le calendrier de Trame part de l'agenda, comme celui de Teams : réunions à venir, réunions
  // jamais lancées, réunions de canal, absences, événements sur la journée. Chaque réunion Teams
  // porte sa conversation (lien de la réunion) : le moteur y rattache les transcriptions.
  // Rendu : uniquement ce qu'affiche un agenda (sujet, horaires, organisateur, lieu, lien).
  const calendarPeriod = (start, end) => {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/;
    const a = day.exec(String(start));
    const b = day.exec(String(end));
    if (!a || !b) return { ok: false, error: "période illisible" };
    const from = new Date(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
    const to = new Date(Number(b[1]), Number(b[2]) - 1, Number(b[3]) + 1);
    if (!(to > from) || to - from > 62 * 86400000) return { ok: false, error: "période trop longue" };
    return { ok: true, from, to };
  };
  const calendarEvents = async ({ start = "", end = "" } = {}) => {
    const period = calendarPeriod(start, end);
    if (!period.ok) return period;
    const { from, to } = period;
    // Graph n'est signable que si Teams l'a appelé dans cette page avec un jeton encore valide :
    // ce n'est pas le cas après un rechargement (Teams ne repasse plus par Graph depuis la
    // fenêtre). Le middletier de Teams, lui, sert l'agenda avec le jeton middletier que la page
    // tient toujours : c'est la voie de Teams lui-même, prise quand Graph n'est pas signable ou
    // refuse.
    const viaGraph = apiCapture.signable(GRAPH_CALENDAR) ? await graphCalendar(from, to) : null;
    if (viaGraph && viaGraph.ok) return viaGraph;
    const viaMt = await mtCalendar(from, to);
    if (viaMt.ok) return viaMt;
    return { ok: false, error: (viaGraph && viaGraph.error) || viaMt.error };
  };
  const GRAPH_CALENDAR = "https://graph.microsoft.com/v1.0/me/calendarView";
  const calendarPrivate = (e) => e.isPrivate === true ||
    ["private", "personal", "confidential", "1", "2", "3"].includes(String(e.sensitivity ?? "").toLowerCase());
  const calendarBody = (body) => {
    const text = body?.content ?? body?.Content ?? body;
    if (typeof text !== "string") return null;
    const html = String(body?.contentType ?? body?.ContentType ?? "").toLowerCase() === "html";
    return { ok: true, body: text.slice(0, 250000), format: html ? "html" : "text" };
  };
  const calendarEventBody = async ({ eventId = "", day = "" } = {}) => {
    if (!/^[A-Za-z0-9+/=_-]{8,600}$/.test(eventId)) return { ok: false };
    const url = `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(eventId)}?$select=body,sensitivity`;
    if (apiCapture.signable(url)) {
      try {
        const r = await ops.webfetch({ url, method: "GET", sign: true, json: true, cookies: false });
        if (r.status === 401) apiCapture.reject(url);
        if (r.ok && r.json) {
          if (calendarPrivate(r.json)) return { ok: true, body: "", format: "text" };
          const body = calendarBody(r.json.body);
          if (body) return body;
        }
      } catch {
        // Le même événement peut être rendu par le service d'agenda de Teams.
      }
    }
    const period = calendarPeriod(day, day);
    if (!period.ok) return { ok: false };
    const r = await mtCalendarRows(period.from, period.to);
    const event = r.rows?.find((e) => (e?.objectId || e?.id) === eventId);
    if (!event) return { ok: false };
    if (calendarPrivate(event)) return { ok: true, body: "", format: "text" };
    return calendarBody(event.body ?? event.Body) || { ok: false };
  };
  const oneLine = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  // Les participants d'une réunion : le nom, la réponse et obligatoire/facultatif, comme la
  // liste de Teams. Jamais l'adresse. Les salles (ressources) sont déjà le lieu ; bornés à 80.
  const ATTENDEES_MAX = 80;
  const attendeesOf = (list) => {
    const out = [];
    let total = 0;
    for (const a of Array.isArray(list) ? list.slice(0, 1000) : []) {
      if (!a || typeof a !== "object") continue;
      const type = String(a.type ?? a.Type ?? "").toLowerCase();
      if (type === "resource" || type === "2") continue;
      const mail = a.emailAddress || a.EmailAddress || {};
      const name = oneLine(mail.name || mail.Name || a.name || a.Name || a.displayName || "", 120);
      if (!name || name.includes("@")) continue;
      const status = a.status || a.Status || {};
      const raw = status.response ?? status.Response ?? a.response ?? a.responseType ?? "";
      total++;
      if (out.length < ATTENDEES_MAX) {
        out.push({
          name,
          response: oneLine(typeof raw === "number" ? MT_RESPONSE[raw] || "" : raw, 30),
          optional: type === "optional" || type === "1",
        });
      }
    }
    return { attendees: out, total };
  };
  const calendarEvent = (e, more) => {
    const people = attendeesOf(more.attendees);
    const join = String(more.join || "");
    const link = meetingLinkOf(join);
    return {
      id: oneLine(e.id, 300),
      subject: oneLine(e.subject, 200),
      start: more.start,
      end: more.end,
      all_day: more.allDay === true,
      start_day: more.allDay === true ? more.startDay : "",
      end_day: more.allDay === true ? more.endDay : "",
      show_as: oneLine(more.showAs, 20),
      private: more.private === true,
      categories: Array.isArray(more.categories) ? more.categories.slice(0, 50).filter((c) => typeof c === "string" && c.length > 0 && c.length <= 255) : null,
      cancelled: more.cancelled === true,
      online: Boolean(join) || more.online === true,
      join_url: join.slice(0, 2000),
      thread: link.thread,
      root: link.root,
      organizer: oneLine(more.organizer, 120),
      location: oneLine(more.location, 160),
      recurring: more.recurring === true,
      response: oneLine(more.response, 30),
      attendees: people.attendees,
      attendees_total: people.total,
    };
  };
  // Agenda par le middletier de Teams (`beta/me/calendarEvents`, l'appel de Teams lui-même),
  // signé avec le jeton middletier. Les données brutes restent dans la page.
  const mtCalendarRows = async (from, to) => {
    const base = apiCapture.mtBase();
    const bearer = base ? await bearers.mt() : "";
    if (!base || !bearer) return { ok: false, error: "Teams n'a pas encore posé de jeton dans cette session : réessaie dans un instant" };
    const url = `${base}beta/me/calendarEvents?StartDate=${encodeURIComponent(from.toISOString())}&EndDate=${encodeURIComponent(to.toISOString())}`;
    let res, body;
    try {
      res = await fetch(url, { method: "GET", credentials: "omit", headers: { Authorization: bearer, Accept: "application/json" } });
      body = res.ok ? JSON.parse(await res.text()) : null;
    } catch {
      return { ok: false, error: "agenda illisible" };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const list = Array.isArray(body) ? body : body && Array.isArray(body.value) ? body.value : null;
    if (!list) return { ok: false, error: "agenda illisible" };
    return { ok: true, rows: list };
  };
  const reminderKey = /remind|alarm/i;
  const reminderValueKey = /^(?:enabled|active|isSet|isOn|value|offset|minutes|seconds|hours|days|(?:fire|start|trigger)?(?:dateTime|time))$/i;
  const reminderString = /^(?:true|false|-?\d{1,13}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:\d{2})?)$/i;
  const reminderFields = (event) => {
    const fields = [];
    const scan = (object, prefix, inReminder, depth) => {
      if (depth === 0 || !object || typeof object !== "object" || Array.isArray(object)) return;
      for (const [key, value] of Object.entries(object)) {
        if (fields.length === 20) return;
        if (!/^[a-z][a-z0-9_]{0,63}$/i.test(key)) continue;
        const path = prefix ? `${prefix}.${key}` : key;
        const named = reminderKey.test(key);
        if (named || (inReminder && reminderValueKey.test(key))) {
          const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
          const field = { path, type };
          if (type === "null" || type === "boolean" || Number.isFinite(value) ||
              (type === "string" && reminderString.test(value))) field.value = value;
          fields.push(field);
        }
        scan(value, path, inReminder || named, depth - 1);
      }
    };
    scan(event, "", false, 4);
    return fields;
  };
  const calendarReminderProbe = async ({ date = "" } = {}) => {
    const period = calendarPeriod(date, date);
    if (!period.ok) return period;
    const result = await mtCalendarRows(period.from, period.to);
    if (!result.ok) return result;
    const rows = result.rows.slice(0, 500);
    const events = [];
    let matching = 0;
    for (const [index, row] of rows.entries()) {
      const fields = reminderFields(row);
      if (!fields.length) continue;
      matching++;
      if (events.length < 20) events.push({ row: index + 1, fields });
    }
    return { ok: true, date, total_events: result.rows.length, scanned_events: rows.length, matching_events: matching, events };
  };
  const MT_SHOW_AS = ["free", "tentative", "busy", "oof", "workingElsewhere"];
  // Ma réponse à l'invitation, dans l'ordre de l'énumération ResponseType (Graph, Exchange).
  const MT_RESPONSE = ["none", "organizer", "tentativelyAccepted", "accepted", "declined", "notResponded"];
  const mtCalendar = async (from, to) => {
    const result = await mtCalendarRows(from, to);
    if (!result.ok) return result;
    const at = (v) => {
      const t = Date.parse(String(v || ""));
      return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 19)}Z` : "";
    };
    const localDay = (v) => {
      const t = Date.parse(String(v || ""));
      if (!Number.isFinite(t)) return "";
      const d = new Date(t);
      const z = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
    };
    const showAs = (v) => (typeof v === "number" ? MT_SHOW_AS[v] || "" : String(v || "").replace(/^./, (c) => c.toLowerCase()));
    const events = [];
    for (const e of result.rows.slice(0, 500)) {
      if (!e || typeof e !== "object") continue;
      const start = at(e.startTime);
      const end = at(e.endTime);
      if (!start || !end) continue;
      const kind = String(e.eventType || "").toLowerCase();
      events.push(calendarEvent({ id: e.objectId || e.id, subject: e.subject }, {
        start,
        end,
        allDay: e.isAllDayEvent === true,
        startDay: localDay(e.startTime),
        endDay: localDay(e.endTime),
        showAs: showAs(e.showAs),
        private: calendarPrivate(e),
        categories: e.categories ?? e.Categories,
        cancelled: e.isCancelled === true,
        online: e.isOnlineMeeting === true,
        join: e.skypeTeamsMeetingUrl || (e.onlineMeeting && (e.onlineMeeting.JoinUrl || e.onlineMeeting.joinUrl)) || "",
        organizer: e.organizerName,
        location: typeof e.location === "string" ? e.location : e.location && (e.location.displayName || e.location.DisplayName),
        recurring: kind === "occurrence" || kind === "exception",
        response: typeof e.myResponseType === "number" ? MT_RESPONSE[e.myResponseType] || "" : showAs(e.myResponseType),
        attendees: e.attendees,
      }));
    }
    events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    return { ok: true, events };
  };
  const graphCalendar = async (from, to) => {
    const select = "subject,start,end,isAllDay,showAs,sensitivity,categories,isCancelled,isOnlineMeeting,onlineMeeting,organizer,location,type,responseStatus,attendees";
    let url = `${GRAPH_CALENDAR}?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}&$select=${select}&$top=100&$orderby=start/dateTime`;
    const utc = (x) => {
      const v = String((x && x.dateTime) || "").replace(/Z$/, "");
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? `${v.slice(0, 19)}Z` : "";
    };
    const events = [];
    for (let page = 0; page < 5 && url; page++) {
      let r;
      try {
        r = await ops.webfetch({ url, method: "GET", sign: true, json: true, cookies: false, headers: { Prefer: 'outlook.timezone="UTC"' } });
      } catch (e) {
        r = { ok: false, error: String((e && e.message) || e) };
      }
      if (r && r.status === 401) apiCapture.reject(url); // jeton refusé : plus d'appel avec lui
      if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) {
        if (page === 0) return { ok: false, error: (r && (r.error || (r.status && `HTTP ${r.status}`))) || "agenda refusé par Graph" };
        break;
      }
      for (const e of r.json.value) {
        if (!e || typeof e !== "object") continue;
        const startAt = utc(e.start);
        const endAt = utc(e.end);
        if (!startAt || !endAt) continue;
        // Sur la journée : la date affichée par Teams, sans fuseau (« 2026-11-25 »).
        events.push(calendarEvent(e, {
          start: startAt,
          end: endAt,
          allDay: e.isAllDay === true,
          startDay: String((e.start && e.start.dateTime) || "").slice(0, 10),
          endDay: String((e.end && e.end.dateTime) || "").slice(0, 10),
          showAs: e.showAs,
          private: calendarPrivate(e),
          categories: e.categories,
          cancelled: e.isCancelled === true,
          online: e.isOnlineMeeting === true,
          join: (e.onlineMeeting && e.onlineMeeting.joinUrl) || "",
          organizer: e.organizer && e.organizer.emailAddress && e.organizer.emailAddress.name,
          location: e.location && e.location.displayName,
          recurring: e.type === "occurrence" || e.type === "exception",
          response: e.responseStatus && e.responseStatus.response,
          attendees: e.attendees,
        }));
      }
      const next = String(r.json["@odata.nextLink"] || "");
      url = next.startsWith("https://graph.microsoft.com/") ? next : "";
    }
    return { ok: true, events };
  };

  // --- Mails Outlook, lus sur Graph (lecture seule) ---
  // La boîte de réception et un fil de mails, lus DANS la page sur Graph avec le jeton que
  // Teams y a posé (voie A de docs/outlook-mails.md), comme l'agenda. Seuls les champs qu'une
  // boîte mail affiche sortent, bornés ; jamais un en-tête ni le jeton. Rien n'est écrit dans la
  // boîte : ni lu/non lu, ni brouillon, ni envoi.
  const GRAPH_ME = "https://graph.microsoft.com/v1.0/me";
  const MAIL_FIELDS =
    "id,conversationId,subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,isRead,bodyPreview,hasAttachments,importance,inferenceClassification,isDraft";
  // Un message Graph n'a pas de champ `sensitivity` (seul un événement en a un) : la sensibilité
  // d'un mail est la propriété MAPI PidTagSensitivity (0x0036 : 0 normal, 1 personnel, 2 privé,
  // 3 confidentiel), lue en propriété étendue.
  const MAIL_SENSITIVITY = "Integer 0x0036";
  const MAIL_EXPAND = `$expand=${encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${MAIL_SENSITIVITY}')`)}`;
  const SENSITIVITY = ["normal", "personal", "private", "confidential"];
  const mailSensitivity = (m) => {
    const props = Array.isArray(m.singleValueExtendedProperties) ? m.singleValueExtendedProperties : [];
    const p = props.find((x) => x && /^integer\s+0x0*36$/i.test(String(x.id || "").trim()));
    // Propriété absente : normal (Graph l'omet sur la plupart des mails). Présente mais hors 0..3
    // ou illisible : « unknown », que le moteur traite en secret.
    if (!p) return "normal";
    const raw = typeof p.value === "number" ? String(p.value) : String(p.value ?? "").trim();
    return (/^\d+$/.test(raw) && SENSITIVITY[Number(raw)]) || "unknown";
  };
  // Le jeton Graph de Teams permet-il d'envoyer (Mail.Send) ? Sinon, la réponse reste un brouillon.
  // Lu sur le jeton qui signera l'envoi (/messages/{brouillon}/send n'a pas de jeton propre à son
  // chemin : repli sur celui de l'hôte), pas sur un autre jeton Graph de la page.
  const mailCanSend = () => apiCapture.scopesFor(`${GRAPH_ME}/messages/x/send`).includes("Mail.Send");
  const MAIL_CONVERSATION = /^[A-Za-z0-9+/=_-]{8,400}$/;
  const mailWho = (r) => {
    const a = (r && r.emailAddress) || {};
    return { name: oneLine(a.name, 120), address: oneLine(a.address, 200) };
  };
  const mailPeople = (list) => (Array.isArray(list) ? list : []).slice(0, 30).map(mailWho);
  const mailAt = (v) => {
    const t = Date.parse(String(v || ""));
    return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 19)}Z` : "";
  };
  const mailItem = (m) => ({
    id: oneLine(m.id, 400),
    conversation_id: oneLine(m.conversationId, 400),
    subject: oneLine(m.subject, 300),
    from: mailWho(m.from),
    to: mailPeople(m.toRecipients),
    cc: mailPeople(m.ccRecipients),
    reply_to: mailPeople(m.replyTo),
    received: mailAt(m.receivedDateTime),
    read: m.isRead === true,
    preview: oneLine(m.bodyPreview, 300),
    attachments: m.hasAttachments === true,
    importance: oneLine(m.importance, 10),
    focused: String(m.inferenceClassification || "") !== "other",
    sensitivity: mailSensitivity(m),
    draft: m.isDraft === true,
  });
  // Corps en texte (Graph le convertit) : sauts de ligne gardés, lignes vides en série réduites.
  const mailText = (v) =>
    String(v == null ? "" : v)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t ]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 20000);
  const NO_GRAPH = {
    ok: false,
    reason: "no_graph_token",
    error: "Pas de jeton Graph dans cette session Teams : Trame ne peut pas lire la boîte.",
  };
  const graphDetail = (r) => {
    const e = r && r.json && r.json.error;
    if (!e || typeof e !== "object") return "";
    const detail = [oneLine(e.code, 60), oneLine(e.message, 200)].filter(Boolean).join(" : ");
    return detail ? ` (${detail})` : "";
  };
  // Le texte part de `what` (« mail non archivé », « boîte de réception illisible »…) : un refus
  // d'écrire ne doit pas se lire comme un refus de lire la boîte.
  const mailFailure = (r, what) =>
    r && r.status === 403
      ? { ok: false, reason: "forbidden", error: `${what} : Graph refuse (403)${graphDetail(r)}` }
      : r && r.status === 401
        ? { ok: false, reason: "expired", error: `${what} : le jeton Graph de Teams a expiré` }
        : { ok: false, reason: "error", error: `${what} : ${(r && (r.error || (r.status && `HTTP ${r.status}${graphDetail(r)}`))) || "réponse illisible"}` };
  // Un 401 de Graph : ce jeton ne sera plus rejoué (`mailready` et `signable` repassent à faux
  // jusqu'à ce que Teams en pose un autre), sinon la boîte serait relue en échec en boucle.
  const mailCall = async (req) => {
    let r;
    try {
      r = await ops.webfetch({ ...req, sign: true, json: true, cookies: false });
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) };
    }
    if (r && r.status === 401) apiCapture.reject(req.url);
    return r;
  };
  const mailGet = (url, headers = null, limit = undefined) => mailCall({ url, method: "GET", headers, ...(limit ? { limit } : {}) });
  // Qui je suis côté Outlook (nom, adresse), gardé le temps de la page : sert à reconnaître mes
  // propres mails et les destinataires extérieurs. Meilleur effort : absent, rien n'est bloqué.
  let mailMe = null;
  const mailWhoAmI = async () => {
    if (mailMe) return mailMe;
    const r = await mailGet(`${GRAPH_ME}?$select=displayName,mail,userPrincipalName`);
    const who = r && r.ok && r.json ? { name: oneLine(r.json.displayName, 120), address: oneLine(r.json.mail || r.json.userPrincipalName, 200) } : null;
    // Gardé seulement avec une adresse : une réponse vide ne doit pas figer « inconnu ».
    if (who && who.address) mailMe = who;
    return who || { name: "", address: "" };
  };
  const MAIL_ID = /^[A-Za-z0-9+/=_-]{8,400}$/;
  const mailSend = (url, method, body, etag) => mailCall({
    url, method, body, headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : {}) },
  });
  const escapeHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // Le texte de la réponse en HTML (paragraphes, sauts de ligne), placé en tête du corps que
  // Graph a préparé (signature et citation du mail d'origine gardées en dessous).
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
      ? reply + `<div>${replyHtml(signature)}</div>`
      : reply;
    const body = String(html || "");
    const m = /<body[^>]*>/i.exec(body);
    return m ? body.slice(0, m.index + m[0].length) + ours + body.slice(m.index + m[0].length) : ours + body;
  };
  const mailFlat = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();

  // --- Pièces jointes d'un mail ---
  // Lues : la liste (nom, type, taille ; jamais le contenu) des mails d'un fil qui en ont, et le
  // contenu d'UNE pièce jointe quand l'utilisateur l'ouvre. Écrites : les fichiers que
  // l'utilisateur a choisis, ajoutés au brouillon de réponse avant qu'il soit relu (et envoyé).
  // Les images insérées dans le texte (isInline) ne sont pas listées : Outlook ne les montre pas
  // en pièce jointe, et `hasAttachments` les ignore.
  const MAIL_ATTACHMENT_ID = /^[A-Za-z0-9+/=_-]{8,600}$/;
  const MAIL_ATTACHMENT_MAX = 10 * 1024 * 1024;
  const MAIL_FILES_MAX = 3;
  // Graph : un POST simple pour un fichier de moins de 3 Mo ; au-delà, une session d'envoi.
  const MAIL_SMALL_FILE = 3 * 1024 * 1024;
  // Morceaux d'une session d'envoi : un multiple de 320 Kio, sous les 4 Mo par requête.
  const MAIL_CHUNK = 320 * 1024 * 12;
  // L'adresse d'une session d'envoi porte son propre jeton : elle n'est appelée qu'en https vers
  // Outlook, sans cookie ni en-tête d'auth, et ne sort jamais de la page.
  const MAIL_UPLOAD_URL = /^https:\/\/(outlook\.office\.com|outlook\.office365\.com|outlook\.cloud\.microsoft|graph\.microsoft\.com)\//i;
  const MAIL_ATTACHMENT_KIND = {
    "#microsoft.graph.fileAttachment": "file",
    "#microsoft.graph.itemAttachment": "item",
    "#microsoft.graph.referenceAttachment": "reference",
  };
  const attachmentKind = (a) => MAIL_ATTACHMENT_KIND[String((a && a["@odata.type"]) || "")] || "other";
  const mailAttachmentItem = (a) => {
    const size = Number(a.size);
    return {
      id: String(a.id),
      name: oneLine(a.name, 255) || "(sans nom)",
      type: oneLine(a.contentType, 120),
      size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
      kind: attachmentKind(a),
    };
  };
  const attachmentsUrl = (messageId) => `${GRAPH_ME}/messages/${encodeURIComponent(messageId)}/attachments`;
  // La liste des pièces jointes d'un mail ; null si Graph ne l'a pas donnée (le fil reste lisible).
  const mailAttachmentList = async (messageId, includeInline = false) => {
    if (!MAIL_ID.test(String(messageId || ""))) return null;
    const r = await mailGet(`${attachmentsUrl(messageId)}?$select=id,name,contentType,size,isInline&$top=50`);
    if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) return null;
    return r.json.value
      .filter((a) => a && typeof a === "object" && (includeInline || a.isInline !== true) && MAIL_ATTACHMENT_ID.test(String(a.id || "")))
      .slice(0, 50)
      .map(mailAttachmentItem);
  };
  const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
  const b64Size = (b64) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  // Le contenu d'une pièce jointe, à la demande de l'utilisateur : le mail est vérifié (même
  // conversation), la taille lue avant le contenu (rien de plus de 10 Mo n'est téléchargé).
  // Un mail joint ou un lien OneDrive ne se télécharge pas ici : il s'ouvre dans Outlook.
  const mailAnalysisTarget = (mid) => `${GRAPH_ME}/messages/${encodeURIComponent(mid)}?$select=id,conversationId,isDraft&${MAIL_EXPAND}`;
  const mailAnalysisAllowed = (m, conv) =>
    m?.conversationId === conv && m.isDraft === false && ["normal", "personal"].includes(mailSensitivity(m));
  // Les noms des pièces jointes de quelques mails de la liste (jamais leur contenu), pour les
  // pastilles sous l'objet ; un mail dont Graph ne donne pas la liste est simplement absent.
  const mailFiles = async ({ ids = [] } = {}) => {
    if (!Array.isArray(ids)) return { ok: false, reason: "error", error: "liste de mails illisible" };
    const targets = [...new Set(ids.map(String))].filter((id) => MAIL_ID.test(id)).slice(0, 30);
    if (targets.length && !apiCapture.signable(attachmentsUrl(targets[0]))) return NO_GRAPH;
    const files = Object.create(null);
    for (let i = 0; i < targets.length; i += 6) {
      await Promise.all(targets.slice(i, i + 6).map(async (id) => {
        const list = await mailAttachmentList(id);
        if (list) files[id] = list;
      }));
    }
    return { ok: true, files };
  };
  const mailAnalysisFiles = async ({ messages = [] } = {}) => {
    if (!Array.isArray(messages)) return { ok: false, reason: "error", error: "liste de mails illisible" };
    const targets = messages.slice(0, 12).filter((m) => MAIL_ID.test(m?.id || "") && MAIL_CONVERSATION.test(m?.conversationId || ""));
    const files = Object.create(null);
    for (let i = 0; i < targets.length; i += 4) {
      await Promise.all(targets.slice(i, i + 4).map(async ({ id, conversationId }) => {
        const seen = await mailGet(mailAnalysisTarget(id));
        if (!seen?.ok || !mailAnalysisAllowed(seen.json, conversationId)) return;
        const list = await mailAttachmentList(id, true);
        if (list) files[id] = list;
      }));
    }
    return { ok: true, files };
  };
  const mailDraftAttachment = async ({ action = "", id = "", conversationId = "", files = null, attachmentId = "" } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    if (!MAIL_ID.test(mid) || !MAIL_CONVERSATION.test(conv)) return { ok: false, reason: "error", error: "brouillon illisible" };
    if (action !== "add" && action !== "remove") return { ok: false, reason: "error", error: "geste de pièce jointe inconnu" };
    const attach = action === "add" ? mailFilesIn(files) : [];
    if (action === "add" && (!attach || !attach.length))
      return { ok: false, reason: "error", error: "pièces jointes absentes ou illisibles : rien n'a été fait" };
    const aid = String(attachmentId || "");
    if (action === "remove" && !MAIL_ID.test(aid)) return { ok: false, reason: "error", error: "pièce jointe illisible" };
    const target = `${GRAPH_ME}/messages/${encodeURIComponent(mid)}`;
    if (!apiCapture.signable(target)) return NO_GRAPH;
    const seen = await mailGet(`${target}?$select=id,conversationId,isDraft`);
    if (!seen || !seen.ok || !seen.json) return mailFailure(seen, "brouillon introuvable");
    if (String(seen.json.conversationId || "") !== conv) return { ok: false, reason: "error", error: "ce brouillon n'est plus dans cette conversation" };
    if (seen.json.isDraft !== true) return { ok: false, reason: "error", error: "ce message n'est pas un brouillon : rien n'a été modifié" };
    if (action === "add") {
      for (const f of attach) {
        const added = await mailAddFile(target, f);
        if (!added.ok) return added;
      }
      if (!(await mailFilesOn(target, attach)))
        return { ok: false, reason: "uncertain", error: "les pièces jointes n'ont pas pu être relues sur le brouillon" };
      const r = await mailGet(`${target}/attachments?$select=id,name,contentType,size,isInline&$top=50`);
      const list = r && r.ok && r.json && Array.isArray(r.json.value) ? r.json.value.filter((a) => a && a.isInline !== true).map(mailAttachmentItem) : [];
      return { ok: true, draft_id: mid, files: list };
    }
    const del = await mailSend(`${target}/attachments/${encodeURIComponent(aid)}`, "DELETE", null);
    if (!del || !del.ok) return mailFailure(del, "pièce jointe non retirée");
    const r = await mailGet(`${target}/attachments?$select=id,name,contentType,size,isInline&$top=50`);
    const raw = r && r.ok && r.json && Array.isArray(r.json.value) ? r.json.value : null;
    if (raw && raw.some((a) => String((a && a.id) || "") === aid))
      return { ok: false, reason: "uncertain", error: "Outlook montre encore cette pièce jointe sur le brouillon" };
    return { ok: true, draft_id: mid, removed: aid, files: raw ? raw.filter((a) => a && a.isInline !== true).map(mailAttachmentItem) : [] };
  };
  const mailAttachment = async ({ id = "", conversationId = "", attachmentId = "", analysis = false } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    const aid = String(attachmentId || "");
    if (!MAIL_ID.test(mid) || !MAIL_CONVERSATION.test(conv) || !MAIL_ATTACHMENT_ID.test(aid)) return { ok: false, reason: "error", error: "pièce jointe illisible" };
    const target = `${GRAPH_ME}/messages/${encodeURIComponent(mid)}`;
    if (!apiCapture.signable(target)) return NO_GRAPH;
    const seen = await mailGet(analysis ? mailAnalysisTarget(mid) : `${target}?$select=id,conversationId`);
    if (!seen || !seen.ok || !seen.json) return mailFailure(seen, "mail introuvable");
    if (String(seen.json.conversationId || "") !== conv) return { ok: false, reason: "error", error: "ce mail n'est plus dans cette conversation" };
    if (analysis && !mailAnalysisAllowed(seen.json, conv)) return { ok: false, reason: "forbidden", error: "mail exclu de l’analyse" };
    const url = `${attachmentsUrl(mid)}/${encodeURIComponent(aid)}`;
    const meta = await mailGet(`${url}?$select=id,name,contentType,size,isInline`);
    if (!meta || !meta.ok || !meta.json) return mailFailure(meta, "pièce jointe introuvable");
    const item = mailAttachmentItem({ ...meta.json, id: aid });
    if (item.kind !== "file") return { ok: false, reason: "error", error: `« ${item.name} » est ${item.kind === "item" ? "un mail joint" : item.kind === "reference" ? "un lien vers un fichier partagé" : "d'un type inconnu"} : ouvre-le dans Outlook` };
    if (item.size > MAIL_ATTACHMENT_MAX * 1.1) return { ok: false, reason: "error", error: `« ${item.name} » est trop lourd pour Trame : ouvre-le dans Outlook` };
    const r = await mailGet(url, null, 16_000_000);
    if (!r || !r.ok || !r.json) return mailFailure(r, `« ${item.name} » non lu`);
    const data = String(r.json.contentBytes || "");
    if (!data || !B64.test(data) || data.length % 4 !== 0) return { ok: false, reason: "error", error: `« ${item.name} » : contenu illisible` };
    if (b64Size(data) > MAIL_ATTACHMENT_MAX) return { ok: false, reason: "error", error: `« ${item.name} » est trop lourd pour Trame : ouvre-le dans Outlook` };
    return { ok: true, name: item.name, type: item.type, size: b64Size(data), data };
  };
  // Les fichiers à joindre, tels que le moteur les a validés (nom, type, base64) ; null si illisibles.
  const mailFilesIn = (files) => {
    if (files == null) return [];
    if (!Array.isArray(files) || files.length > MAIL_FILES_MAX) return null;
    const out = [];
    for (const f of files) {
      const name = oneLine(f && f.name, 255);
      const data = String((f && f.data) || "");
      if (!name || !data || !B64.test(data) || data.length % 4 !== 0 || b64Size(data) > MAIL_ATTACHMENT_MAX) return null;
      out.push({ name, type: oneLine(f.type, 200) || "application/octet-stream", data });
    }
    return out;
  };
  const b64Bytes = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  // Un fichier ajouté au brouillon : POST simple sous 3 Mo, sinon session d'envoi par morceaux.
  const mailAddFile = async (draft, f) => {
    const size = b64Size(f.data);
    const what = `« ${f.name} » non joint`;
    if (size < MAIL_SMALL_FILE) {
      const r = await mailSend(`${draft}/attachments`, "POST", { "@odata.type": "#microsoft.graph.fileAttachment", name: f.name, contentType: f.type, contentBytes: f.data });
      return r && r.ok ? { ok: true } : mailFailure(r, what);
    }
    const s = await mailSend(`${draft}/attachments/createUploadSession`, "POST", { AttachmentItem: { attachmentType: "file", name: f.name, size, contentType: f.type } });
    const up = String((s && s.json && s.json.uploadUrl) || "");
    if (!s || !s.ok) return mailFailure(s, what);
    if (!MAIL_UPLOAD_URL.test(up)) return { ok: false, reason: "error", error: `${what} : adresse d'envoi inattendue` };
    const bytes = b64Bytes(f.data);
    for (let start = 0; start < bytes.length; start += MAIL_CHUNK) {
      const end = Math.min(bytes.length, start + MAIL_CHUNK);
      let res;
      try {
        res = await fetch(up, {
          method: "PUT",
          credentials: "omit",
          headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}` },
          body: bytes.subarray(start, end),
        });
      } catch (e) {
        return { ok: false, reason: "error", error: `${what} : échec réseau (${oneLine((e && e.message) || e, 120)})` };
      }
      if (!res.ok) return { ok: false, reason: "error", error: `${what} : HTTP ${res.status}` };
    }
    return { ok: true };
  };
  // Les fichiers voulus sont-ils tous sur le brouillon ? Comparés par nom (casse ignorée), un par un.
  const mailFilesOn = async (draft, files) => {
    const r = await mailGet(`${draft}/attachments?$select=name,size,isInline&$top=50`);
    if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) return false;
    const names = r.json.value.map((a) => String((a && a.name) || "").trim().toLowerCase());
    return files.every((f) => {
      const i = names.indexOf(f.name.trim().toLowerCase());
      if (i < 0) return false;
      names.splice(i, 1);
      return true;
    });
  };
  // Un geste sur un mail : vérifier la cible (le mail existe, même conversation), agir une fois,
  // puis prouver le résultat en relisant. Jamais rejoué : en cas de doute, « uncertain ».
  //   read     : marquer lu (read=true) ou non lu ;
  //   archive  : déplacer dans Archive ;
  //   draft    : créer la réponse (ou « répondre à tous ») dans Brouillons, avec le texte en tête ;
  //   send     : la même, puis l'envoyer ; prouvé dans Éléments envoyés. `expect` : les adresses
  //              (en minuscules) que l'utilisateur a confirmées ; si le brouillon de Graph en
  //              vise d'autres (Reply-To, alias), rien ne part.
  //   files      : pour draft et send, les fichiers à joindre ({name, type, data en base64}) ; ils
  //                sont ajoutés au brouillon puis relus sur lui avant tout envoi.
  const mailPreviewImages = async (id, html) => {
    const normalizeCid = (value) => {
      try { return decodeURIComponent(value).trim().replace(/^<|>$/g, "").toLowerCase(); }
      catch { return value.trim().replace(/^<|>$/g, "").toLowerCase(); }
    };
    const cids = new Set(Array.from(html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?\s*cid:([^"'\s>]+)/gi), (m) => normalizeCid(m[1])));
    if (!cids.size) return {};
    const url = attachmentsUrl(id);
    const list = await mailGet(`${url}?$select=id,contentType,size,isInline&$top=50`);
    const attachments = Array.isArray(list?.json?.value) ? list.json.value : [];
    const wanted = attachments.filter((item) => item?.isInline === true &&
      MAIL_ATTACHMENT_ID.test(item.id || "") && /^image\/(png|jpeg|gif|webp)$/i.test(item.contentType) &&
      item.size <= 1024 * 1024 * 1.4).slice(0, 12);
    const results = await Promise.all(wanted.map((a) => mailGet(`${url}/${encodeURIComponent(a.id)}`, null, 1_450_000)));
    const images = Object.create(null);
    let remaining = 6 * 1024 * 1024;
    for (const [i, r] of results.entries()) {
      const cid = normalizeCid(String(r?.json?.contentId || ""));
      const data = String(r?.json?.contentBytes || "");
      const size = b64Size(data);
      if (!r?.ok || !cids.has(cid) || !data || !B64.test(data) || data.length % 4 ||
          size > Math.min(1024 * 1024, remaining)) continue;
      images[cid] = `data:${wanted[i].contentType.toLowerCase()};base64,${data}`;
      remaining -= size;
    }
    return images;
  };
  const mailSendPreviews = new Map();
  const mailGesture = async ({ action = "", id = "", conversationId = "", text = "", all = false, read = true, expect = null, files = null, renderedHtml = "", previewId = "", signature = "" } = {}) => {
    const mid = String(id || "");
    const conv = String(conversationId || "");
    if (!MAIL_ID.test(mid) || !MAIL_CONVERSATION.test(conv)) return { ok: false, reason: "error", error: "mail illisible" };
    if (!["read", "archive", "draft", "preview", "cancel_preview", "send"].includes(action)) return { ok: false, reason: "error", error: "geste inconnu" };
    if ((action === "draft" || action === "preview" || (action === "send" && !previewId)) && !String(text || "").trim()) return { ok: false, reason: "error", error: "réponse vide" };
    const attach = action === "draft" || action === "preview" || (action === "send" && !previewId) ? mailFilesIn(files) : [];
    if (!attach) return { ok: false, reason: "error", error: "pièces jointes illisibles : rien n'a été fait" };
    const confirmed = Array.isArray(expect) ? expect.map((a) => String(a || "").trim().toLowerCase()) : [];
    if ((action === "send" || action === "preview") && (!confirmed.length || confirmed.length > 60 || confirmed.some((a) => !a || a.length > 200)))
      return { ok: false, reason: "error", error: "destinataires confirmés absents ou illisibles : rien n'a été envoyé" };
    if ((action === "send" || action === "preview") && !mailCanSend())
      return { ok: false, reason: "forbidden", error: "Le jeton de Teams n'a pas le droit d'envoyer un mail (Mail.Send) : dépose un brouillon et envoie-le depuis Outlook." };
    const prepared = previewId ? mailSendPreviews.get(previewId) : null;
    const changed = { ok: false, reason: "preview_changed", error: "Le brouillon a changé ou l’aperçu a expiré. Vérifie le brouillon dans Outlook." };
    if ((previewId || action === "cancel_preview") &&
        (!prepared || prepared.mid !== mid || prepared.conv !== conv || !["cancel_preview", "send"].includes(action))) return changed;
    const readPrepared = () => mailGet(`${GRAPH_ME}/messages/${encodeURIComponent(previewId)}?$select=id,conversationId,isDraft,changeKey`);
    const sameDraft = (r) => r?.ok && r.json?.isDraft === true && r.json.id === previewId &&
      r.json.conversationId === conv && (r.json["@odata.etag"] || r.json.changeKey) === prepared.version;
    if (action === "cancel_preview") {
      mailSendPreviews.delete(previewId);
      const current = await readPrepared();
      if (!sameDraft(current)) return changed;
      const removed = await mailSend(`${GRAPH_ME}/messages/${encodeURIComponent(previewId)}`, "DELETE", null, current.json["@odata.etag"]);
      return removed?.ok ? { ok: true } : mailFailure(removed, "brouillon non supprimé");
    }
    const target = `${GRAPH_ME}/messages/${encodeURIComponent(mid)}`;
    if (!apiCapture.signable(target)) return NO_GRAPH;
    const seen = await mailGet(`${target}?$select=id,conversationId,isRead,subject`);
    if (!seen || !seen.ok || !seen.json) return mailFailure(seen, "mail introuvable");
    if (String(seen.json.conversationId || "") !== conv) return { ok: false, reason: "error", error: "ce mail n'est plus dans cette conversation" };

    if (action === "read") {
      const want = read !== false;
      const r = await mailSend(target, "PATCH", { isRead: want });
      if (!r || !r.ok) return mailFailure(r, want ? "mail non marqué lu" : "mail non marqué non lu");
      const back = await mailGet(`${target}?$select=isRead`);
      if (!back || !back.ok || !back.json || back.json.isRead !== want) return { ok: false, reason: "uncertain", error: "Outlook ne montre pas encore le changement" };
      return { ok: true, read: want };
    }
    if (action === "archive") {
      const r = await mailSend(`${target}/move`, "POST", { destinationId: "archive" });
      if (!r || !r.ok || !r.json || !r.json.id) return mailFailure(r, "mail non archivé");
      return { ok: true, moved_to: oneLine(r.json.id, 400) };
    }
    let draftId = previewId;
    let draft = previewId ? `${GRAPH_ME}/messages/${encodeURIComponent(previewId)}` : "";
    let recipients, webLink, joined;
    if (prepared) {
      if (mailSendPreviews.get(previewId) !== prepared) return changed;
      const actual = new Set([...prepared.recipients.to, ...prepared.recipients.cc].map((p) => p.address.trim().toLowerCase()));
      if (actual.size !== new Set(confirmed).size || confirmed.some((address) => !actual.has(address))) return changed;
      mailSendPreviews.delete(previewId);
      ({ recipients, webLink, joined } = prepared);
    } else {
      // Réponse : un brouillon d'abord (createReply / createReplyAll), le texte en tête du corps.
      const created = await mailSend(`${target}/${all ? "createReplyAll" : "createReply"}`, "POST", {});
      if (!created || !created.ok || !created.json || !MAIL_ID.test(String(created.json.id || ""))) return mailFailure(created, "brouillon non créé");
      draftId = String(created.json.id);
      draft = `${GRAPH_ME}/messages/${encodeURIComponent(draftId)}`;
      const bodyHtml = (created.json.body && created.json.body.content) || "";
      const rich = renderedHtml;
      const patched = await mailSend(draft, "PATCH", { body: { contentType: "HTML", content: withReply(bodyHtml, text, rich, signature) } });
      if (!patched || !patched.ok) return { ...mailFailure(patched, "texte non posé dans le brouillon"), draft_left: true };
      // Les fichiers, un par un, puis relus sur le brouillon : un envoi ne part jamais sans eux.
      const nothingSent = (r) => (action === "send" ? { ...r, error: `${r.error} : rien n'a été envoyé` } : r);
      for (const f of attach) {
        const added = await mailAddFile(draft, f);
        if (!added.ok) return { ...nothingSent(added), draft_left: true };
      }
      if (attach.length && !(await mailFilesOn(draft, attach))) {
        const lost = { ok: false, reason: action === "send" ? "error" : "uncertain", error: "les pièces jointes n'ont pas pu être relues sur le brouillon" };
        return { ...nothingSent(lost), draft_left: true };
      }
      joined = attach.map((f) => f.name);
      const extra = action === "preview" ? ",body,conversationId,changeKey,bccRecipients" : "";
      const check = await mailGet(`${draft}?$select=id,isDraft,bodyPreview,webLink,toRecipients,ccRecipients${extra}`);
      const head = mailFlat(rich ? text.split("\n", 1)[0] : text).slice(0, 30);
      const preview = mailFlat(check?.json?.bodyPreview);
      // L'aperçu d'Outlook peut préfixer le premier élément d'une liste avec une puce ou un numéro.
      const matched = preview.startsWith(head) || (rich && preview.replace(/^(?:[•·*-]|\d+[.)])\s+/, "").startsWith(head));
      if (!check || !check.ok || !check.json || check.json.isDraft !== true || !matched) {
        // Avant l'envoi, rien n'est parti : jamais « uncertain », réservé à l'après-envoi.
        if (action === "send") {
          const base = check && !check.ok ? mailFailure(check, "brouillon non relu") : { ok: false, reason: "error", error: "le brouillon n'a pas pu être relu" };
          return { ...base, error: `${base.error} : rien n'a été envoyé`, draft_left: true };
        }
        return { ok: false, reason: "uncertain", error: "le brouillon n'a pas pu être relu", draft_left: true };
      }
      recipients = { to: mailPeople(check.json.toRecipients), cc: mailPeople(check.json.ccRecipients) };
      const link = String(check.json.webLink || "");
      webLink = /^https:\/\/outlook\.(office365|office)\.com\//.test(link) ? link.slice(0, 2000) : "";
      if (action === "preview") {
        const item = check.json;
        const version = item["@odata.etag"] || item.changeKey;
        const html = item.body?.content;
        if (!version || item.conversationId !== conv || typeof html !== "string" || !html || html.length > 250_000)
          return { ok: false, reason: "error", error: "Le corps complet du brouillon n’a pas pu être relu.", draft_left: true };
        if ([item.toRecipients, item.ccRecipients].some((list) => !Array.isArray(list) || list.length > 30) ||
            !Array.isArray(item.bccRecipients) || item.bccRecipients.length)
          return { ok: false, reason: "recipients_changed", error: "Vérifie les destinataires du brouillon dans Outlook.", draft_left: true };
        const actual = new Set([...recipients.to, ...recipients.cc].map((p) => p.address.trim().toLowerCase()));
        if (!actual.size || actual.size !== new Set(confirmed).size || confirmed.some((address) => !actual.has(address)))
          return { ok: false, reason: "recipients_changed", error: "Outlook a préparé le brouillon pour d’autres destinataires.", draft_left: true };
        const images = await mailPreviewImages(draftId, html);
        mailSendPreviews.set(draftId, { mid, conv, version, recipients, joined, webLink });
        return { ok: true, draft_id: draftId, body_html: html, images, web_link: webLink, ...recipients };
      }
      if (action === "draft") return { ok: true, draft_id: draftId, web_link: webLink, files: joined, ...recipients };
      // Les destinataires que Graph a mis sur le brouillon sont-ils ceux confirmés à l'écran ?
      const actual = new Set([...recipients.to, ...recipients.cc].map((w) => w.address.trim().toLowerCase()).filter(Boolean));
      const wanted = new Set(confirmed);
      // Une liste coupée (plus de 30 par champ) ne se compare pas : refus, comme un écart.
      const cut = [check.json.toRecipients, check.json.ccRecipients].some((l) => Array.isArray(l) && l.length > 30);
      if (cut || !actual.size || actual.size !== wanted.size || [...actual].some((a) => !wanted.has(a)))
        return {
          ok: false,
          reason: "recipients_changed",
          error: "Outlook adresse cette réponse à d'autres destinataires que ceux confirmés : relis le brouillon dans Outlook.",
          draft_left: true,
          web_link: webLink,
          ...recipients,
        };
    }
    const left = { draft_left: true, web_link: webLink, ...recipients };
    // Repère de la preuve : les mails de cette conversation déjà dans Éléments envoyés, relevés
    // juste avant l'envoi (par id : pas d'horloge, donc ni décalage ni réponse voisine comptée).
    // Sans ce relevé, ou s'il est incomplet, l'envoi ne pourrait pas être prouvé : rien ne part.
    const sentBox = `${GRAPH_ME}/mailFolders/sentitems/messages?$filter=${encodeURIComponent(`conversationId eq '${conv}'`)}&$select=id&$top=100`;
    const snap = await mailGet(sentBox);
    if (!snap || !snap.ok || !snap.json || !Array.isArray(snap.json.value)) {
      const base = mailFailure(snap, "Éléments envoyés illisibles");
      return { ...base, error: `${base.error} : rien n'a été envoyé`, ...left };
    }
    if (snap.json["@odata.nextLink"] || snap.json.value.length >= 100)
      return { ok: false, reason: "error", error: "trop de réponses envoyées dans ce fil pour prouver l'envoi : rien n'a été envoyé, envoie le brouillon depuis Outlook", ...left };
    const before = new Set(snap.json.value.map((m) => String((m && m.id) || "")));
    let etag;
    if (prepared) {
      const current = await readPrepared();
      if (!sameDraft(current)) return { ...changed, ...left };
      etag = current.json["@odata.etag"];
    }
    const sent = await mailSend(`${draft}/send`, "POST", null, etag);
    // Un 4xx est un refus net : rien n'est parti, le brouillon reste.
    if (sent && typeof sent.status === "number" && sent.status >= 400 && sent.status < 500) return { ...mailFailure(sent, "mail non envoyé"), ...left };
    // Sans réponse (réseau coupé) ou sur un 5xx, le mail a pu partir quand même : la preuve tranche.
    const doubtful = !sent || !sent.ok;
    for (let i = 0; i < 4; i++) {
      await sleep(1500);
      const box = await mailGet(sentBox);
      const hit = box && box.ok && box.json && Array.isArray(box.json.value) ? box.json.value.find((m) => m && m.id && !before.has(String(m.id))) : null;
      if (hit) return { ok: true, sent: true, files: joined, ...recipients };
    }
    if (doubtful) {
      // Une seule relecture : encore un brouillon, il n'est pas parti ; sinon on ne sait pas.
      const still = await mailGet(`${draft}?$select=id,isDraft`);
      if (still && still.ok && still.json && still.json.isDraft === true) return { ...mailFailure(sent, "mail non envoyé"), ...left };
      return { ok: false, reason: "uncertain", error: "pas de réponse nette de Graph et le brouillon n'en est plus un : vérifie Éléments envoyés avant de renvoyer", ...recipients };
    }
    return { ok: false, reason: "uncertain", error: "envoyé, mais pas encore vu dans Éléments envoyés : vérifie avant de renvoyer", ...recipients };
  };
  // Recherche dans TOUTE la boîte (reçus, envoyés, archivés) par $search, pour répondre sur Teams
  // avec ce que disent les mails. Au plus 15 résultats, brouillons écartés. Le texte propre
  // (uniqueBody, sans la citation) n'est lu que pour les `bodies` premiers mails ouverts : ni
  // confidentiel, ni privé, ni de sensibilité inconnue. Lecture seule : rien n'est marqué lu.
  const mailSearchTerms = (q) => oneLine(String(q == null ? "" : q).replace(/["\\]/g, " "), 200);
  const mailSearch = async ({ query = "", top = 10, bodies = 4 } = {}) => {
    const q = mailSearchTerms(query);
    if (!q) return { ok: false, reason: "error", error: "recherche vide" };
    const n = Math.max(1, Math.min(15, Math.floor(Number(top)) || 10));
    const urlFor = (expand) =>
      `${GRAPH_ME}/messages?$search=${encodeURIComponent(`"${q}"`)}&$select=${MAIL_FIELDS}${expand ? `&${MAIL_EXPAND}` : ""}&$top=${n}`;
    if (!apiCapture.signable(urlFor(true))) return NO_GRAPH;
    let r = await mailGet(urlFor(true));
    // $search avec $expand refusé (400) : relu sans la sensibilité, qui devient « unknown » (secret).
    let blind = false;
    if (r && r.status === 400) {
      blind = true;
      r = await mailGet(urlFor(false));
    }
    if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) return mailFailure(r, "recherche dans les mails impossible");
    const messages = r.json.value
      .filter((m) => m && typeof m === "object" && m.isDraft !== true)
      .map((m) => ({ ...mailItem(m), ...(blind ? { sensitivity: "unknown" } : {}) }));
    const k = Math.max(0, Math.min(6, Math.floor(Number(bodies)) || 0));
    const open = messages.filter((m) => (m.sensitivity === "normal" || m.sensitivity === "personal") && MAIL_ID.test(m.id)).slice(0, k);
    await Promise.all(
      open.map(async (m) => {
        const b = await mailGet(`${GRAPH_ME}/messages/${encodeURIComponent(m.id)}?$select=uniqueBody`, { Prefer: 'outlook.body-content-type="text"' });
        const c = b && b.ok && b.json && b.json.uniqueBody;
        if (c && String(c.contentType || "").toLowerCase() !== "html") m.body = mailText(c.content).slice(0, 6000);
      })
    );
    return { ok: true, messages, me: await mailWhoAmI() };
  };
  // Les derniers mails reçus (au plus 100), du plus récent au plus ancien ; Prioritaire/Autres
  // dans `focused`. Graph refuse souvent un filtre combiné au tri : le tri seul, le reste ici.
  // `folder` : un dossier bien connu (inbox, drafts, sentitems, junkemail, archive, deleteditems),
  // un identifiant de sous-dossier (`id:<id>`), « starred » (indicateur posé, tous dossiers) ou « all » (toute la boîte).
  const MAIL_FOLDERS = ["inbox", "drafts", "sentitems", "junkemail", "archive", "deleteditems"];
  const MAIL_FOLDER_ID = /^[A-Za-z0-9+/=_.-]{8,400}$/;
  const mailFolderId = (f) => {
    if (typeof f !== "string" || !f.startsWith("id:")) return "";
    const id = f.slice(3);
    return MAIL_FOLDER_ID.test(id) ? id : "";
  };
  const mailList = async ({ top = 50, folder = "inbox" } = {}) => {
    const n = Math.max(1, Math.min(100, Math.floor(Number(top)) || 50));
    const f = String(folder || "inbox");
    const customId = mailFolderId(f);
    const order = `&$orderby=${encodeURIComponent("receivedDateTime desc")}`;
    let url;
    if (MAIL_FOLDERS.includes(f)) url = `${GRAPH_ME}/mailFolders/${f}/messages?$select=${MAIL_FIELDS}&${MAIL_EXPAND}${order}&$top=${n}`;
    else if (customId) url = `${GRAPH_ME}/mailFolders/${encodeURIComponent(customId)}/messages?$select=${MAIL_FIELDS}&${MAIL_EXPAND}${order}&$top=${n}`;
    else if (f === "all") url = `${GRAPH_ME}/messages?$select=${MAIL_FIELDS}&${MAIL_EXPAND}${order}&$top=${n}`;
    // Graph refuse souvent un filtre combiné au tri : filtré seulement, trié ici.
    else if (f === "starred") url = `${GRAPH_ME}/messages?$filter=${encodeURIComponent("flag/flagStatus eq 'flagged'")}&$select=${MAIL_FIELDS}&${MAIL_EXPAND}&$top=${n}`;
    else return { ok: false, reason: "error", error: "dossier de mails inconnu" };
    if (!apiCapture.signable(url)) return NO_GRAPH;
    const r = await mailGet(url);
    if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) return mailFailure(r, f === "inbox" ? "boîte de réception illisible" : "dossier de mails illisible");
    const messages = r.json.value.filter((m) => m && typeof m === "object").map(mailItem);
    if (f === "starred") {
      for (const m of messages) m.flagged = true;
      messages.sort((a, b) => String(b.received || "").localeCompare(String(a.received || "")));
    }
    return { ok: true, messages, me: await mailWhoAmI(), can_send: mailCanSend() };
  };
  // Non lus et total de chaque dossier bien connu, plus les sous-dossiers de la boîte de réception.
  const mailFolders = async () => {
    const probe = `${GRAPH_ME}/mailFolders/inbox?$select=unreadItemCount,totalItemCount`;
    if (!apiCapture.signable(probe)) return NO_GRAPH;
    const folders = {};
    let children = [];
    await Promise.all([
      ...MAIL_FOLDERS.map(async (f) => {
        const r = await mailGet(`${GRAPH_ME}/mailFolders/${f}?$select=unreadItemCount,totalItemCount`);
        const j = r && r.ok && r.json;
        if (j && Number.isInteger(j.unreadItemCount) && Number.isInteger(j.totalItemCount)) folders[f] = { unread: j.unreadItemCount, total: j.totalItemCount };
      }),
      (async () => {
        const r = await mailGet(`${GRAPH_ME}/mailFolders/inbox/childFolders?$select=id,displayName,unreadItemCount,totalItemCount&$top=50`);
        const rows = r && r.ok && r.json && Array.isArray(r.json.value) ? r.json.value : [];
        children = rows
          .filter((c) => c && typeof c === "object" && MAIL_FOLDER_ID.test(String(c.id || "")) && oneLine(c.displayName, 120))
          .map((c) => ({
            id: `id:${String(c.id)}`,
            name: oneLine(c.displayName, 120),
            unread: Number.isInteger(c.unreadItemCount) ? c.unreadItemCount : 0,
            total: Number.isInteger(c.totalItemCount) ? c.totalItemCount : 0,
          }));
      })(),
    ]);
    return { ok: true, folders, children };
  };
  const mailCount = async ({ start = "", end = "" } = {}) => {
    const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
    if (!utc.test(start) || !utc.test(end) || start >= end)
      return { ok: false, reason: "error", error: "période illisible" };
    const inbox = `${GRAPH_ME}/mailFolders/inbox/messages`;
    const filter = encodeURIComponent(`receivedDateTime ge ${start} and receivedDateTime lt ${end}`);
    let url = `${inbox}?$filter=${filter}&$select=id&$top=100`;
    if (!apiCapture.signable(url)) return NO_GRAPH;
    const ids = new Set();
    for (let page = 0; page < 5; page++) {
      const r = await mailGet(url);
      const rows = r?.json?.value;
      if (!r?.ok || !Array.isArray(rows) || rows.some((m) => typeof m?.id !== "string" || !m.id))
        return mailFailure(r, "boîte de réception non comptée");
      for (const m of rows) ids.add(m.id);
      const next = r.json["@odata.nextLink"];
      if (!next) return { ok: true, count: ids.size, complete: true };
      const target = URL.canParse(next) && new URL(next);
      if (!target || target.origin !== "https://graph.microsoft.com"
          || target.pathname.toLowerCase() !== new URL(inbox).pathname.toLowerCase() || !apiCapture.signable(next)) break;
      url = next;
    }
    return { ok: true, count: ids.size, complete: false };
  };
  // Le volet de lecture affiche le corps complet, citations comprises. Les autres
  // lecteurs du fil utilisent le texte propre à chaque mail.
  const mailThread = async ({ conversationId = "", rich = false } = {}) => {
    const id = String(conversationId || "");
    if (!MAIL_CONVERSATION.test(id)) return { ok: false, reason: "error", error: "conversation de mail illisible" };
    const filter = encodeURIComponent(`conversationId eq '${id}'`);
    const bodyField = rich ? "body" : "uniqueBody";
    let url = `${GRAPH_ME}/messages?$filter=${filter}&$select=${MAIL_FIELDS},${bodyField}&${MAIL_EXPAND}&$top=50`;
    if (!apiCapture.signable(url)) return NO_GRAPH;
    // Le fil ENTIER, ou dit tronqué : la garde « confidentiel » et le choix du mail auquel
    // répondre se font dessus. Au plus 4 pages (200 mails) ; une page en échec, tout échoue.
    const messages = [];
    let more = false;
    let remainingHtml = 2_000_000;
    const readPage = (type) => mailGet(url, { Prefer: `outlook.body-content-type="${type}"` });
    for (let page = 0; page < 4 && url; page++) {
      let r = await readPage(rich ? "html" : "text");
      // webfetch borne le JSON avant de le décoder. Une page HTML trop grande se relit en texte.
      if (rich && r?.ok && !r.json) r = await readPage("text");
      if (!r || !r.ok || !r.json || !Array.isArray(r.json.value)) return mailFailure(r, "fil de mails illisible");
      const fallback = new Map();
      for (const m of r.json.value) {
        if (!m || typeof m !== "object" || String(m.conversationId || "") !== id) continue;
        const content = m[bodyField]?.content;
        const html = String(m[bodyField]?.contentType || "").toLowerCase() === "html";
        const item = { ...mailItem(m), body: html ? "" : mailText(content) };
        if (rich && html && typeof content === "string" && content.length) {
          if (content.length <= Math.min(250_000, remainingHtml)) {
            item.body_html = content;
            remainingHtml -= content.length;
          } else {
            fallback.set(m.id, item);
          }
        }
        messages.push(item);
      }
      if (fallback.size) {
        const plain = await readPage("text");
        if (Array.isArray(plain?.json?.value)) for (const m of plain.json.value) {
          const item = fallback.get(m?.id);
          if (item && String(m[bodyField]?.contentType || "").toLowerCase() !== "html") item.body = mailText(m[bodyField]?.content);
        }
      }
      const next = String(r.json["@odata.nextLink"] || "");
      // Une suite qu'on ne suit pas (plafond atteint, lien hors Graph) : le fil est dit tronqué.
      more = Boolean(next);
      url = next.startsWith("https://graph.microsoft.com/") && apiCapture.signable(next) ? next : "";
    }
    messages.sort((a, b) => (a.received < b.received ? -1 : a.received > b.received ? 1 : 0));
    // Les pièces jointes des 20 mails les plus récents qui en ont, quatre lectures à la fois. Une
    // liste que Graph refuse laisse le mail sans `files` (l'interface renvoie alors à Outlook).
    const withFiles = messages.filter((m) => m.attachments && MAIL_ID.test(m.id)).slice(-20);
    for (let i = 0; i < withFiles.length; i += 4)
      await Promise.all(
        withFiles.slice(i, i + 4).map(async (m) => {
          const list = await mailAttachmentList(m.id);
          if (list) m.files = list;
        })
      );
    return { ok: true, messages, me: await mailWhoAmI(), truncated: more };
  };

  // --- Transcription d'une réunion lue sur Graph (réunions de canal) ---
  // La page ne sait ouvrir que les conversations de la liste de Chat : le récapitulatif d'une
  // réunion de canal ne s'y affiche pas. Graph donne la transcription par la réunion en ligne
  // (retrouvée par son lien), signé dans la page avec le jeton que Teams a posé :
  // /me/onlineMeetings?$filter=JoinWebUrl eq '…', puis ses transcriptions, puis le .vtt de celle
  // de cette occurrence (la plus proche de `at`, fin de l'appel en ms). Seul le .vtt sort.
  const graphTranscript = async ({ joinUrl = "", at = 0 } = {}) => {
    let join;
    try {
      join = new URL(String(joinUrl || ""));
    } catch {
      return { ok: false, reason: "not_found", error: "lien de réunion illisible" };
    }
    if (join.protocol !== "https:" || !/^teams\.microsoft\.com$/i.test(join.hostname) || !join.pathname.startsWith("/l/meetup-join/"))
      return { ok: false, reason: "not_found", error: "ce n'est pas un lien de réunion Teams" };
    const G = "https://graph.microsoft.com/v1.0";
    // `signable`, pas seulement « un jeton connu » : un jeton expiré ou déjà refusé partirait
    // quand même, et son 401 passerait pour un droit absent.
    if (!apiCapture.signable(`${G}/me/onlineMeetings`))
      return { ok: false, reason: "error", error: apiCapture.credsFor(`${G}/me/onlineMeetings`)
        ? "le jeton Graph de Teams a expiré : réessaie dans un instant"
        : "Teams n'a pas encore appelé Graph dans cette session : réessaie dans un instant" };
    const get = (url, json = true) => ops.webfetch({ url, method: "GET", sign: true, json, cookies: false });
    const refused = (r, what) => {
      const st = (r && r.status) || 0;
      // 401 : le jeton lui-même est refusé (expiré, révoqué), pas un droit absent. Il est écarté
      // (plus aucun appel Graph avec lui) et l'essai reste à refaire dès que Teams en pose un autre.
      if (st === 401) {
        apiCapture.reject(`${G}/me/onlineMeetings`);
        return { ok: false, reason: "error", error: "le jeton Graph de Teams a expiré : réessaie dans un instant" };
      }
      if (st === 403) return { ok: false, reason: "denied", error: `Graph refuse la lecture ${what} (HTTP ${st})` };
      if (st === 404) return { ok: false, reason: "not_found", error: `${what} introuvable sur Graph` };
      return { ok: false, reason: "error", error: (r && r.error) || `Graph ${st || "injoignable"}` };
    };
    const quoted = String(join.toString()).replace(/'/g, "''");
    const found = await get(`${G}/me/onlineMeetings?$filter=${encodeURIComponent(`JoinWebUrl eq '${quoted}'`)}`);
    if (!found || !found.ok) return refused(found, "de la réunion");
    const meeting = ((found.json && found.json.value) || [])[0];
    const id = String((meeting && meeting.id) || "");
    if (!/^[A-Za-z0-9_=+\/-]{1,600}$/.test(id)) return { ok: false, reason: "not_found", error: "réunion introuvable sur Graph" };
    const base = `${G}/me/onlineMeetings/${encodeURIComponent(id)}/transcripts`;
    const list = await get(base);
    if (!list || !list.ok) return refused(list, "des transcriptions");
    const items = ((list.json && list.json.value) || []).filter((t) => t && /^[A-Za-z0-9_=+\/-]{1,600}$/.test(String(t.id || "")));
    if (!items.length) return { ok: false, reason: "none", error: "pas de transcription pour cette réunion" };
    const time = (v) => {
      const d = new Date(String(v || ""));
      return Number.isNaN(d.getTime()) ? null : d.getTime();
    };
    const target = Number(at) || 0;
    const distance = (t) => {
      const end = time(t.endDateTime);
      const start = time(t.createdDateTime);
      if (!target) return -(end || start || 0); // sans repère : la plus récente
      if (start != null && end != null && start <= target && target <= end + 10 * 60000) return 0;
      return Math.abs((end != null ? end : start != null ? start : 0) - target);
    };
    const best = items.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    if (target && distance(best) > 3 * 3600000) return { ok: false, reason: "none", error: "pas de transcription pour cette occurrence" };
    const content = await get(`${base}/${encodeURIComponent(String(best.id))}/content?$format=text/vtt`, false);
    if (!content || !content.ok) return refused(content, "du contenu de la transcription");
    const vtt = String(content.text || "");
    if (!/^\uFEFF?WEBVTT/.test(vtt)) return { ok: false, reason: "empty", error: "transcription illisible" };
    return { ok: true, vtt };
  };

  /* sptranscript:début */
  // --- Transcription d'une réunion lue sur SharePoint / Stream, DANS la page (lecture seule) ---
  // Troisième voie, entre Graph (§ 11) et la page : l'enregistrement d'une réunion est un fichier
  // SharePoint / OneDrive, et sa transcription Stream se lit par l'API du site, sans ouvrir le
  // récapitulatif ni toucher à la page. Chemin :
  //   1. messages de la conversation (service de chat) → le `RichText/Media_CallRecording`
  //      terminé (« Success ») de CETTE occurrence → lien de l'enregistrement ;
  //   2. GET {site}/_api/v2.1/shares/u!{base64url du lien}/driveItem?$select=id,parentReference ;
  //   3. GET {site}/_api/v2.1/drives/{lecteur}/items/{fichier}/media/transcripts → la plus récente visible ;
  //   4. GET …/media/transcripts/{id}/streamContent?format=json → prises de parole.
  // Jeton : `msal.token(<origine du site>, ".default")`, posé ici sur l'appel, sans cookies.
  // PRIVÉ À LA PAGE : jeton, lien de l'enregistrement, identifiants du lecteur et du fichier ne
  // sortent pas. Le moteur ne reçoit que les prises de parole ({speaker, time, text}), le nombre
  // d'enregistrements de l'occurrence, ou un code de raison.
  // Logique portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle) :
  // crates/chatsvc/src/transcripts.rs, recap.rs et graph_events.rs. NON VÉRIFIÉ EN DIRECT.
  const spTranscript = (() => {
    const THREAD = /^19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces|thread\.tacv2;messageid=\d{1,20})$/;
    const MID = /^\d{10,20}$/;
    // Un site SharePoint du locataire (« contoso.sharepoint.com », « contoso-my.sharepoint.com ») :
    // un seul libellé devant sharepoint.com, https, port par défaut, sans identifiants. Le lien
    // vient du contenu d'un message : rien d'autre que ce motif ne reçoit un jeton.
    const SITE_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.sharepoint\.com$/i;
    const MAX_PAGES = 6; // pages de 200 messages
    const HOUR = 3600000;
    const UNKNOWN = "Intervenant inconnu";
    const MAX_TURNS = 20000;
    const TURN_CHARS = 500; // au-delà, une même personne qui continue ouvre une nouvelle prise de parole
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const line = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
    const unescape = (t) =>
      String(t || "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;|&#x27;/gi, "'").replace(/&amp;/g, "&");
    const fail = (reason, error, more) => ({ ok: false, reason, error, ...(more || {}) });

    // --- Logique pure ---
    // L'origine du site d'un lien d'enregistrement, "" si ce n'est pas un site SharePoint.
    const siteOf = (raw) => {
      const s = String(raw || "");
      if (s.length > 2000 || /[\s\\]/.test(s)) return "";
      try {
        const u = new URL(s);
        return u.protocol === "https:" && !u.username && !u.password && !u.port && SITE_HOST.test(u.hostname) ? u.origin : "";
      } catch {
        return "";
      }
    };
    // Identifiant de partage d'un lien : « u! » + base64url (sans « = ») du lien, en UTF-8.
    const shareId = (url) => {
      let bin = "";
      for (const b of new TextEncoder().encode(String(url))) bin += String.fromCharCode(b);
      return "u!" + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    const attr = (tag, name) => {
      const m = new RegExp(`\\s${name}="([^"]{0,4000})"`, "i").exec(String(tag || ""));
      return m ? unescape(m[1]) : "";
    };
    const tagsNamed = (html, name) => String(html || "").match(new RegExp(`<${name}\\b[^>]{0,6000}>`, "gi")) || [];
    // Un message d'enregistrement : statut, lien et appel. null si ce n'en est pas un.
    //   <URIObject type="Video.2/CallRecording.1"><RecordingStatus status="Success" …/>
    //   <a href="https://…sharepoint.com/…">…</a><Identifiers><Id type="callId" value="…"/></Identifiers>
    // À défaut de lien <a> : <item type="onedriveForBusinessVideo" uri="https://…"/> (non vérifié).
    const recordingOf = (content) => {
      const html = String(content || "");
      const status = attr(tagsNamed(html, "RecordingStatus")[0], "status").toLowerCase();
      if (!status) return null;
      const href = attr(tagsNamed(html, "a")[0], "href");
      const item = tagsNamed(html, "item").find((t) => /^onedriveforbusinessvideo$/i.test(attr(t, "type")) && attr(t, "uri"));
      const callId = attr(tagsNamed(html, "Id").find((t) => /^callid$/i.test(attr(t, "type"))), "value");
      const url = href || (item ? attr(item, "uri") : "");
      return { status: /^[a-z]{1,20}$/.test(status) ? status : "autre", url, via: href ? "href" : item ? "item" : "", callId, site: siteOf(url) };
    };
    const callIdOf = (content) => {
      const m = /<callId>([^<]{1,200})<\/callId>/i.exec(String(content || ""));
      return m ? m[1].trim() : "";
    };
    const isCall = (m, what) => m.messagetype === "Event/Call" && new RegExp(`^\\s*<${what}\\b`, "i").test(String(m.content || ""));
    // Les enregistrements terminés de l'occurrence dont la fin d'appel est `mid` (le message de
    // la carte « La réunion est terminée », § 9). Par l'identifiant d'appel quand la fin d'appel
    // et l'enregistrement le portent tous les deux ; sinon par la fenêtre de l'occurrence : du
    // début de l'appel (à défaut de message de début : de la fin, comme `chatmeetings`, car un
    // enregistrement plus ancien peut être celui de l'occurrence d'avant) au début de l'appel
    // suivant, 3 h au plus après la fin. Plus récent d'abord, un par lien.
    //   { found: false } : fin d'appel absente des messages lus → on ne devine pas.
    const recordingsFor = (messages, mid) => {
      const msgs = (Array.isArray(messages) ? messages : [])
        .filter((m) => m && /^\d{1,20}$/.test(String(m.id || "")))
        .sort((a, b) => Number(a.id) - Number(b.id));
      const i = msgs.findIndex((m) => String(m.id) === String(mid) && isCall(m, "ended"));
      if (i < 0) return { found: false, urls: [], refused: 0, start: false, callId: false };
      const endId = Number(msgs[i].id);
      let start = null;
      for (let j = i - 1; j >= 0; j--) {
        if (isCall(msgs[j], "ended")) break;
        if (isCall(msgs[j], "partlist")) {
          start = msgs[j];
          break;
        }
      }
      const lower = start ? Number(start.id) : endId;
      const next = msgs.slice(i + 1).find((m) => isCall(m, "partlist"));
      const upper = Math.min(next ? Number(next.id) - 1 : Infinity, endId + 3 * HOUR);
      const call = callIdOf(msgs[i].content) || (start ? callIdOf(start.content) : "");
      const done = msgs
        .filter((m) => m.messagetype === "RichText/Media_CallRecording")
        .map((m) => ({ id: Number(m.id), rec: recordingOf(m.content) }))
        .filter((x) => x.rec && x.rec.status === "success" && x.rec.url);
      const sameCall = call ? done.filter((x) => x.rec.callId === call && x.id >= lower) : [];
      const picked = sameCall.length
        ? sameCall
        : done.filter((x) => x.id >= lower && x.id <= upper && !(call && x.rec.callId && x.rec.callId !== call));
      const urls = [];
      let refused = 0;
      for (const x of picked.sort((a, b) => b.id - a.id)) {
        if (!x.rec.site) refused++;
        else if (!urls.includes(x.rec.url)) urls.push(x.rec.url);
      }
      return { found: true, urls, refused, start: Boolean(start), callId: Boolean(call), byCall: sameCall.length > 0 };
    };
    // La transcription visible la plus récente d'un enregistrement ({ id }), null s'il n'y en a pas.
    const newestVisible = (listing) => {
      const list = ((listing && Array.isArray(listing.value) && listing.value) || []).filter(
        (t) => t && typeof t.id === "string" && t.id && t.id.length <= 400 && !/[\u0000-\u001f]/.test(t.id) && t.isVisible !== false,
      );
      const at = (t) => {
        const n = Date.parse(String(t.createdDateTime || ""));
        return Number.isNaN(n) ? 0 : n;
      };
      return list.length ? list.reduce((a, b) => (at(b) > at(a) ? b : a)) : null;
    };
    // « 01:02:03.4500000 » (aussi « 2:03 », « PT1H2M3.4S ») en secondes ; null si illisible.
    const seconds = (raw) => {
      const s = typeof raw === "string" ? raw.trim() : "";
      if (/^\d{1,3}(:\d{1,2}){1,2}(\.\d{1,9})?$/.test(s)) return s.split(":").reduce((n, p) => n * 60 + Number(p), 0);
      const iso = /^PT(?:(\d{1,3})H)?(?:(\d{1,4})M)?(?:(\d{1,6}(?:\.\d{1,9})?)S)?$/.exec(s);
      if (iso && (iso[1] || iso[2] || iso[3])) return Number(iso[1] || 0) * 3600 + Number(iso[2] || 0) * 60 + Number(iso[3] || 0);
      return null;
    };
    const clock = (secs) => {
      const t = Math.max(0, Math.floor(secs));
      const two = (n) => String(n).padStart(2, "0");
      return `${two(Math.floor(t / 3600))}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
    };
    // Les prises de parole du contenu Stream : { speaker, time « HH:MM:SS », text }, la forme que
    // le moteur lit déjà. Une même personne qui enchaîne est regroupée (TURN_CHARS au plus) ;
    // une personne sans nom reste « Intervenant inconnu », jamais attribuée à la précédente.
    const turnsOf = (content) => {
      const raw = (content && Array.isArray(content.entries) && content.entries) || [];
      const out = [];
      let seen = 0;
      let timed = 0;
      for (const e of raw.slice(0, MAX_TURNS)) {
        if (!e || typeof e.text !== "string") continue;
        const text = line(e.text, 2000);
        if (!text) continue;
        seen++;
        const speaker = (typeof e.speakerDisplayName === "string" && line(e.speakerDisplayName, 120)) || UNKNOWN;
        const start = seconds(e.startOffset);
        if (start != null) timed++;
        const last = out[out.length - 1];
        if (last && last.speaker === speaker && last.text.length + 1 + text.length <= TURN_CHARS) last.text += " " + text;
        else out.push({ speaker, time: start != null ? clock(start) : "", text });
      }
      return { turns: out, seen, timed };
    };
    // Structure d'une réponse : noms de champs, types, longueurs ; jamais une valeur. Une chaîne
    // faite de chiffres et de ponctuation d'horodatage garde sa forme, chiffres masqués (« 99:99:99.9 »).
    const shapeOf = (v, depth = 0) => {
      if (v === null || v === undefined) return "null";
      if (typeof v === "string") return /^[0-9:.+TZ -]{1,40}$/.test(v) && /\d/.test(v) ? `str:${v.replace(/\d/g, "9")}` : `str(${v.length})`;
      if (typeof v !== "object") return typeof v;
      if (depth > 5) return Array.isArray(v) ? `array(${v.length})` : "object";
      if (Array.isArray(v)) {
        const some = v.slice(0, 20);
        const objects = some.filter((x) => x && typeof x === "object" && !Array.isArray(x));
        if (!objects.length) return { array: v.length, item: v.length ? shapeOf(v[0], depth + 1) : null };
        const shapes = objects.map((o) => shapeOf(o, depth + 1)).filter((s) => s && typeof s === "object");
        const item = {};
        for (const s of shapes) for (const [k, x] of Object.entries(s)) if (!(k in item)) item[k] = x;
        const optional = Object.keys(item).filter((k) => shapes.some((s) => !(k in s)));
        return { array: v.length, item, ...(optional.length ? { optional } : {}) };
      }
      const out = {};
      for (const [k, x] of Object.entries(v).slice(0, 60)) {
        const key = /^[A-Za-z@_$][A-Za-z0-9@_.$#-]{0,59}$/.test(k) && !/[0-9a-f]{8}-[0-9a-f]{4}/i.test(k) ? k : "<clé>";
        if (!(key in out)) out[key] = shapeOf(x, depth + 1);
      }
      return out;
    };

    // --- Appels ---
    // Les messages de la conversation, du plus récent vers le passé, jusqu'à dépasser de 12 h le
    // début possible de l'occurrence (MAX_PAGES pages au plus).
    const readMessages = async (thread, endId) => {
      const path = `/v1/users/ME/conversations/${encodeURIComponent(thread)}/messages`;
      let query = { view: "msnp24Equivalent", pageSize: 200 };
      const acc = new Map();
      let status = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = await chatsvc.get({ path, query });
        status = r.status || status;
        if (!r.ok) {
          if (page === 0) return { ok: false, status: r.status || 0, error: line(r.error, 200) || "fil refusé par le service de chat" };
          break;
        }
        const list = (r.json && Array.isArray(r.json.messages) && r.json.messages) || [];
        let oldest = Infinity;
        for (const m of list)
          if (m && /^\d{1,20}$/.test(String(m.id || ""))) {
            acc.set(String(m.id), m);
            oldest = Math.min(oldest, Number(m.id));
          }
        const back = r.json && r.json._metadata && r.json._metadata.backwardLink;
        if (!list.length || !back || oldest < endId - 12 * HOUR) break;
        try {
          const q = new URL(back).searchParams;
          query = {};
          for (const k of ["view", "pageSize", "startTime", "syncState"]) if (q.get(k)) query[k] = q.get(k);
        } catch {
          break;
        }
      }
      return { ok: true, status, msgs: Array.from(acc.values()) };
    };
    // 429 / 503 : le site demande d'attendre. Jusqu'à 5 s, on attend une fois ; au-delà, plus
    // aucun appel vers ce site avant l'échéance (10 min au plus).
    const paused = new Map(); // origine du site -> échéance (ms)
    const retryAfterMs = (res) => {
      const raw = String((res.headers && res.headers.get && res.headers.get("retry-after")) || "").trim();
      const secs = /^\d+$/.test(raw) ? Number(raw) : raw ? (Date.parse(raw) - Date.now()) / 1000 : 10;
      return Math.max(1000, Math.min(600 * 1000, (Number.isFinite(secs) ? secs : 10) * 1000));
    };
    // Un GET sur le site, signé ici. { ok, status, json } ou { ok: false, fail, status, error }.
    // 401 : le jeton est renouvelé de force UNE fois, puis on renonce. Jamais de cookies, jamais
    // de redirection suivie (le jeton ne part que vers le site validé).
    const get = async (site, url, max) => {
      const until = paused.get(site) || 0;
      if (until > Date.now()) {
        const s = Math.ceil((until - Date.now()) / 1000);
        return { ok: false, fail: "throttled", status: 429, retry_in_s: s, error: `SharePoint saturé : nouvel essai dans ${s} s` };
      }
      let refused = false; // un 401 déjà reçu
      let force = false; // le prochain jeton est demandé en ignorant le cache
      let waited = false;
      for (;;) {
        const t = await msal.token(site, ".default", force ? { force: true } : {});
        force = false;
        if (!t || !t.token)
          return { ok: false, fail: "token", status: refused ? 401 : 0, error: `pas de jeton pour le site SharePoint : ${line(t && t.refreshError, 160) || "aucun jeton"}` };
        let res;
        try {
          res = await fetch(url, {
            method: "GET",
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
            referrerPolicy: "no-referrer",
            headers: { Authorization: `Bearer ${t.token}`, Accept: "application/json" },
          });
        } catch {
          return { ok: false, fail: "error", status: 0, error: "échec réseau vers SharePoint" };
        }
        const status = Number(res.status) || 0;
        if (res.type === "opaqueredirect" || (status >= 300 && status < 400))
          return { ok: false, fail: "shape", status, error: "redirection inattendue de SharePoint (non suivie)" };
        if (status === 401) {
          if (refused) return { ok: false, fail: "token", status, error: "SharePoint refuse le jeton, même renouvelé (HTTP 401)" };
          refused = force = true;
          continue;
        }
        if (status === 429 || status === 503) {
          const wait = retryAfterMs(res);
          if (!waited && wait <= 5000) {
            waited = true;
            await pause(wait);
            continue;
          }
          paused.set(site, Date.now() + wait);
          return { ok: false, fail: "throttled", status, retry_in_s: Math.ceil(wait / 1000), error: `SharePoint saturé (HTTP ${status}) : nouvel essai dans ${Math.ceil(wait / 1000)} s` };
        }
        if (status === 403) return { ok: false, fail: "denied", status, error: "SharePoint refuse l'accès (HTTP 403)" };
        if (status === 404) return { ok: false, fail: "not_found", status, error: "introuvable sur SharePoint (HTTP 404)" };
        if (!res.ok) return { ok: false, fail: "error", status, error: `SharePoint a répondu HTTP ${status}` };
        const declared = Number((res.headers && res.headers.get && res.headers.get("content-length")) || 0);
        if (declared > max) return { ok: false, fail: "shape", status, error: "réponse de SharePoint trop volumineuse" };
        let text = "";
        try {
          text = await res.text();
        } catch {
          return { ok: false, fail: "error", status, error: "réponse de SharePoint interrompue" };
        }
        if (text.length > max) return { ok: false, fail: "shape", status, error: "réponse de SharePoint trop volumineuse" };
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        if (!json || typeof json !== "object" || Array.isArray(json)) return { ok: false, fail: "shape", status, error: "réponse de SharePoint non JSON" };
        return { ok: true, status, json };
      }
    };
    const ID = /^[A-Za-z0-9!_.-]{1,200}$/; // identifiant de lecteur (« b!… ») ou de fichier
    // Les trois lectures pour un enregistrement. `seen` (sonde) reçoit statut et structure.
    const steps = async (url, seen) => {
      const site = siteOf(url);
      if (!site) return fail("no_recording", "lien d'enregistrement hors SharePoint");
      const note = (name, r, more) => {
        if (seen) seen[name] = { status: r.status || 0, ...(r.ok ? { shape: shapeOf(r.json) } : { reason: r.fail, error: r.error }), ...(more || {}) };
      };
      const failed = (r, notFound, what) =>
        r.fail === "not_found" ? fail(notFound, `${what} introuvable sur SharePoint`, { status: r.status })
          : fail(r.fail, r.error, { status: r.status, ...(r.retry_in_s ? { retry_in_s: r.retry_in_s } : {}) });
      const select = seen ? "id,parentReference,video,file,media" : "id,parentReference";
      const item = await get(site, `${site}/_api/v2.1/shares/${shareId(url)}/driveItem?$select=${select}`, 400000);
      note("item", item);
      if (!item.ok) return failed(item, "no_recording", "enregistrement");
      const drive = item.json.parentReference && item.json.parentReference.driveId;
      const file = item.json.id;
      if (typeof drive !== "string" || typeof file !== "string" || !ID.test(drive) || !ID.test(file))
        return fail("shape", "fichier de l'enregistrement sans identifiants lisibles");
      const base = `${site}/_api/v2.1/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(file)}/media/transcripts`;
      const list = await get(site, base, 2000000);
      const all = list.ok && Array.isArray(list.json.value) ? list.json.value : null;
      const newest = all ? newestVisible(list.json) : null;
      note("list", list, all ? { total: all.length, visible: all.filter((t) => t && t.isVisible !== false).length } : {});
      if (!list.ok) return failed(list, "no_transcript", "transcription");
      if (!all) return fail("shape", "liste des transcriptions de forme inattendue");
      if (!newest) return fail("no_transcript", "l'enregistrement n'a pas de transcription visible");
      const content = await get(site, `${base}/${encodeURIComponent(newest.id)}/streamContent?format=json`, 24000000);
      const parsed = content.ok && Array.isArray(content.json.entries) ? turnsOf(content.json) : null;
      note("content", content, parsed ? { entries: content.json.entries.length, turns: parsed.turns.length, timed: parsed.timed } : {});
      if (!content.ok) return failed(content, "no_transcript", "contenu de la transcription");
      if (!parsed) return fail("shape", "contenu de la transcription de forme inattendue");
      if (!parsed.turns.length) return fail("empty", "transcription vide");
      // Sans horodatage lisible pour la moitié des prises de parole, la forme n'est pas celle attendue.
      if (parsed.timed * 2 < parsed.seen) return fail("shape", "horodatages de la transcription illisibles");
      return { ok: true, entries: parsed.turns };
    };
    const occurrence = async (thread, mid) => {
      const t = String(thread || "");
      const id = String(mid || "");
      if (!THREAD.test(t) || !MID.test(id)) return { out: fail("not_found", "réunion sans conversation Teams ou sans fin d'appel connue") };
      const got = await readMessages(t, Number(id));
      if (!got.ok) return { out: fail(got.status === 403 ? "denied" : "error", got.error, { status: got.status }), got };
      const occ = recordingsFor(got.msgs, id);
      if (!occ.found) return { out: fail("not_found", "fin d'appel absente des messages lus sur le service de chat"), got, occ };
      if (!occ.urls.length)
        return { out: fail("no_recording", occ.refused ? "lien d'enregistrement hors SharePoint" : "pas d'enregistrement terminé pour cette occurrence"), got, occ };
      return { got, occ };
    };
    // La transcription de l'occurrence `mid` de la conversation `thread`. Plusieurs
    // enregistrements pour l'occurrence : le plus récent qui a une transcription, et leur nombre
    // (le moteur dit alors la relecture incomplète).
    const run = async ({ thread, mid } = {}) => {
      const { out, occ } = await occurrence(thread, mid);
      if (out) return out;
      let first = null;
      for (const url of occ.urls.slice(0, 3)) {
        const r = await steps(url, null);
        if (r.ok) return { ok: true, entries: r.entries, recordings: occ.urls.length };
        first = first || r;
        if (r.reason === "token" || r.reason === "throttled") break; // vaut pour tout le site
      }
      return first;
    };
    // Sonde : la STRUCTURE des messages d'enregistrement de la conversation et des trois
    // réponses de SharePoint pour cette occurrence. Jamais un texte, un nom, un lien ni un id.
    const shape = async ({ thread, mid } = {}) => {
      const { out, got, occ } = await occurrence(thread, mid);
      const report = { ok: true, chat: { status: (got && got.status) || 0, messages: got && got.msgs ? got.msgs.length : 0 } };
      if (got && got.msgs)
        report.chat.recordings = got.msgs
          .filter((m) => m && m.messagetype === "RichText/Media_CallRecording")
          .slice(-10)
          .map((m) => {
            const rec = recordingOf(m.content);
            const names = [];
            const attrs = {};
            for (const tag of String(m.content || "").match(/<[A-Za-z][^>]{0,6000}>/g) || []) {
              const name = /^<([A-Za-z][A-Za-z0-9:_-]{0,40})/.exec(tag)[1];
              if (!names.includes(name) && names.length < 30) names.push(name);
              const list = (attrs[name] = attrs[name] || []);
              for (const a of tag.match(/\s[A-Za-z][A-Za-z0-9:_-]{0,40}(?==")/g) || []) if (!list.includes(a.trim()) && list.length < 20) list.push(a.trim());
            }
            return { tags: names, attrs, status: rec ? rec.status : "", link: rec ? rec.via : "", sharepoint: Boolean(rec && rec.site), call_id: Boolean(rec && rec.callId) };
          });
      if (occ) report.chat.occurrence = { end: occ.found, start: occ.start, call_id: occ.callId, by_call: Boolean(occ.byCall), recordings: occ.urls.length, refused: occ.refused };
      if (out) return { ...report, reason: out.reason, error: out.error };
      const seen = {};
      const r = await steps(occ.urls[0], seen);
      return { ...report, ...seen, ...(r.ok ? { turns: r.entries.length } : { reason: r.reason, error: r.error }) };
    };
    return { run, shape, pure: { siteOf, shareId, recordingOf, recordingsFor, newestVisible, seconds, turnsOf, shapeOf } };
  })();
  /* sptranscript:fin */

  // --- Messages épinglés d'une conversation, lus sur Graph (lecture seule) ---
  // GET /chats/{id}/pinnedMessages?$expand=message (droit délégué Chat.Read), signé dans la page
  // avec le jeton Graph que Teams a posé. Seuls l'id, l'auteur, la date et le texte sortent.
  const graphPins = async ({ chat = "" } = {}) => {
    const id = String(chat || "");
    if (!/^19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces)$/.test(id))
      return { ok: false, reason: "not_found", error: "pas une conversation Teams" };
    const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(id)}/pinnedMessages?$expand=message`;
    if (!apiCapture.signable(url))
      return { ok: false, reason: "error", error: "Teams n'a pas encore appelé Graph dans cette session : réessaie dans un instant" };
    const r = await ops.webfetch({ url, method: "GET", sign: true, json: true, cookies: false });
    if (!r || !r.ok) {
      const st = (r && r.status) || 0;
      if (st === 401) {
        apiCapture.reject(url);
        return { ok: false, reason: "error", error: "le jeton Graph de Teams a expiré : réessaie dans un instant" };
      }
      if (st === 403) return { ok: false, reason: "denied", error: `Graph refuse la lecture des messages épinglés (HTTP ${st})` };
      if (st === 404) return { ok: false, reason: "not_found", error: "conversation introuvable sur Graph" };
      return { ok: false, reason: "error", error: (r && r.error) || `Graph ${st || "injoignable"}` };
    }
    const pinned = [];
    for (const it of (r.json && r.json.value) || []) {
      const m = it && it.message;
      if (!m || m.deletedDateTime) continue;
      const body = m.body || {};
      let text = "";
      try {
        text = String(body.contentType).toLowerCase() === "html" ? messageParts(chatMessage.parseHtml(String(body.content || ""))).text : String(body.content || "");
      } catch {
        text = "";
      }
      text = String(text || "").replace(/\s+/g, " ").trim().slice(0, 500);
      const files = Array.isArray(m.attachments) ? m.attachments.length : 0;
      if (!text && !files) continue;
      pinned.push({
        id: String(m.id || it.id || ""),
        sender: String(((m.from || {}).user || {}).displayName || "").trim().slice(0, 200),
        at: String(m.createdDateTime || "").slice(0, 40),
        text,
        files,
      });
    }
    return { ok: true, pinned: pinned.slice(0, 20) };
  };

  /* msgactions:début */
  // --- Actions sur un message, par les services de Teams --------------------------------
  // Enregistrer, épingler dans une conversation, transférer, traduire, programmer un envoi :
  // cinq actions sans aucun geste dans la page (op `msgaction`), et leur sonde de structure
  // (op `msgactionshape`). Requêtes portées du projet rusty-teams (MIT, crates/chatsvc :
  // saved.rs, pins/pinbar.rs, forward.rs, translate.rs, drafts.rs). NON VÉRIFIÉ EN DIRECT.
  // Écritures : le modèle des gestes (§ 6). Cible vérifiée avant (id, auteur, début du texte),
  // UN essai, preuve par relecture ; `ok` prouvé, `attempted: false` rien n'est parti,
  // `uncertain` parti sans preuve et jamais rejoué.
  // PRIVÉ À LA PAGE : les bearers (chatsvcagg, ic3) signent les appels ici et ne sortent pas.
  const msgActions = (() => {
    const CSA = ["https://chatsvcagg.teams.microsoft.com", "user_impersonation"];
    const IC3 = ["https://ic3.teams.office.com", "Teams.AccessAsUser.All"];
    const HOST = "https://teams.cloud.microsoft";
    const CONV = /^(19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype|tacv2)|unq\.gbl\.spaces)|48:notes)$/;
    // Une conversation (tête-à-tête, groupe, réunion) : pas un canal, pas les notes à soi-même.
    const CHAT = /^19:[A-Za-z0-9_.:=-]{1,200}@(thread\.(v2|skype)|unq\.gbl\.spaces)$/;
    const MID = /^\d{1,20}$/;
    const REGION = /^[a-z]{2,12}$/;
    const LANG = /^[a-z]{2,3}(-[a-z]{2,4})?$/;
    const DRAFT_ID = /^(?!\.{1,2}$)[^\s/\\?#%]{1,200}$/;
    const SCHEDULED = "ScheduledDraft";
    const MAX_TEXT = 28000;
    const MAX_FORWARD = 5;
    // Programmer : au moins 2 minutes devant, au plus 7 jours (la liste des brouillons ne remonte
    // que 8 jours en arrière : au-delà, un envoi programmé ne pourrait plus être relu ni annulé).
    const MIN_LEAD_MS = 2 * 60 * 1000;
    const MAX_LEAD_MS = 7 * 24 * 60 * 60 * 1000;
    const LIST_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
    const enc = (c) => encodeURIComponent(c);
    // L'hôte de la page quand c'est un hôte de Teams (appel de même origine), sinon celui du relevé.
    const host = () => {
      try {
        return /^https:\/\/teams\.(cloud\.microsoft|microsoft\.com)$/.test(location.origin) ? location.origin : HOST;
      } catch {
        return HOST;
      }
    };
    // Table fermée des adresses hors session du chat : rien d'autre ne part d'ici.
    const ROUTES = {
      pinbar: (region, chat) => `${host()}/api/csa/${region}/api/v1/chats/${enc(chat)}/pinbar`,
      translate: (region, chat, lang) => `${host()}/api/csa/${region}/api/v1/chats/${enc(chat)}/messages/languages/${enc(lang)}`,
      languages: (region, locale) => `${host()}/api/csa/${region}/api/v1/translator/languages?locale=${enc(locale)}`,
      drafts: (region) => `${host()}/api/chatsvc/${region}/v1/users/ME/drafts`,
      draft: (region, id) => `${host()}/api/chatsvc/${region}/v1/users/ME/drafts/${enc(id)}`,
    };
    const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[…\s]+/g, " ").trim();
    const convertOf = (raw) => chatMessage.convert(raw, chatsvc.me(), chatMessage.parseHtml, messageParts);
    const textOf = (html) => {
      try {
        return String(messageParts(chatMessage.parseHtml(String(html || ""))).text || "");
      } catch {
        return "";
      }
    };
    const getConv = (c) => chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}` });
    const getMsg = (c, mid) => chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}/messages/${mid}` });
    const recent = (c) => chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c)}/messages`, query: { view: "msnp24Equivalent", pageSize: 20 } });
    const notSent = (error, extra = {}) => ({ ok: false, attempted: false, error, ...extra });
    const refusedBy = (what, status) => ({ ok: false, attempted: true, status, error: `${what} (HTTP ${status})` });
    const uncertain = (error) => ({ ok: false, attempted: true, uncertain: true, error });
    const unavailable = (status) => status === 404 || status === 403;
    const proven = async (check, tries = [0, 700, 1500]) => {
      for (const wait of tries) {
        if (wait) await sleep(wait);
        try {
          const v = await check();
          if (v) return v;
        } catch {}
      }
      return null;
    };
    // Dernier essai de chaque action, pour `diagnose` : statut et issue seulement.
    const last = {};
    const note = (kind, r) => {
      last[kind] = {
        ok: Boolean(r && r.ok),
        status: Number((r && r.status) || 0) || 0,
        outcome: r && r.ok ? (r.already ? "already" : "ok") : r && r.uncertain ? "uncertain" : r && r.attempted === false ? "not_sent" : r && r.unavailable ? "unavailable" : "refused",
        at: Date.now(),
      };
      return r;
    };
    // Le message visé est-il celui que l'utilisateur a vu ? Même id, même auteur, même début
    // (la règle des gestes, § 6). Un message supprimé n'est jamais une cible.
    const target = async (c, ref) => {
      const mid = String((ref && ref.id) || "");
      if (!MID.test(mid)) return { error: "message sans identifiant Teams" };
      const r = await getMsg(c, mid);
      if (!r.ok || !r.json) return { error: r.error || "message introuvable sur le service de chat" };
      const raw = r.json;
      const seen = convertOf(raw);
      const want = fold(ref.text).slice(0, 40);
      if (ref.sender && fold(ref.sender) !== fold(raw.imdisplayname)) return { error: "auteur différent de celui affiché" };
      if (want && !fold(seen.text).startsWith(want)) return { error: "texte différent de celui affiché" };
      if ((raw.properties || {}).deletetime) return { error: "message supprimé" };
      return { mid, raw, seen };
    };
    // Un appel signé DANS la page (bearer de l'audience, sans cookies). { sent: false } : rien
    // n'est parti ; { sent: true, unknown: true } : parti sans réponse lisible. Jamais rejoué.
    const call = async ([resource, scope], method, url, { body, headers } = {}) => {
      let bearer = "";
      try {
        bearer = await bearers.for(resource, { scope });
      } catch {}
      if (!bearer) return { ok: false, sent: false, stage: "token", error: "jeton Teams indisponible pour ce service" };
      let res;
      try {
        res = await fetch(url, {
          method,
          credentials: "omit",
          headers: { Authorization: bearer, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(headers || {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        return { ok: false, sent: true, unknown: true, error: "réseau coupé pendant l'appel" };
      }
      let json = null;
      try {
        const t = await res.text();
        json = t ? JSON.parse(t) : null;
      } catch {}
      return { ok: res.ok, sent: true, status: res.status, json };
    };
    // La région du service (« emea »…), telle que la session du chat l'a reçue d'authsvc.
    const regionOf = async () => {
      let t = chatsvc.last();
      if (!t || !t.region) {
        try {
          t = await chatsvc.selftest();
        } catch {
          t = null;
        }
      }
      const r = String((t && t.region) || "").toLowerCase();
      return REGION.test(r) ? r : "";
    };
    const uuid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const clientId = () => {
      const a = new Uint32Array(3);
      crypto.getRandomValues(a);
      return (String(a[0]) + String(a[1]) + String(a[2])).replace(/^0+/, "1").padEnd(19, "7").slice(0, 19);
    };
    // Texte brut → HTML du composeur de Teams : un paragraphe par ligne, liens cliquables.
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const linkify = (s) => s.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" title="${u}" target="_blank" rel="noreferrer noopener">${u}</a>`);
    const toHtml = (text) =>
      String(text)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => `<p>${line.trim() ? linkify(esc(line)) : "&nbsp;"}</p>`)
        .join("");

    // --- 1. Enregistrer / retirer des enregistrés -----------------------------------------
    // PUT …/conversations/{id}/rcmetadata/{racine} {"s": 1|0, "mid": <nombre>} ; la racine est
    // le message lui-même dans une conversation, la publication d'origine dans un canal.
    // La liste se relit dans 48:starred (le lecteur de Trame, `chatStarred`) et dans 48:saved
    // (relevé de rusty-teams : propriété « activity », activityType « savedMessage »).
    const SAVED_LIST = { view: "msnp24Equivalent", pageSize: 200, startTime: 1 };
    const activityOf = (raw) => {
      const a = (raw && raw.properties && raw.properties.activity) || null;
      if (a && typeof a === "object") return a;
      try {
        return a ? JSON.parse(String(a)) : null;
      } catch {
        return null;
      }
    };
    const readSaved = async () => {
      const refs = new Set();
      const lists = {};
      let a = null;
      try {
        a = await chatStarred({ limit: 200 });
      } catch {}
      const starred = ((a && a.ok && a.saved) || []).filter(Boolean);
      for (const m of starred) if (m.thread && m.message) refs.add(`${m.thread}|${m.message}`);
      lists.starred = { ok: Boolean(a && a.ok), status: Number((a && a.status) || 0) || (a && a.ok ? 200 : 0), count: starred.length, linked: starred.filter((m) => m.thread && m.message).length };
      const b = await chatsvc.get({ path: "/v1/users/ME/conversations/48%3Asaved/messages", query: SAVED_LIST });
      let count = 0;
      let linked = 0;
      for (const raw of (b.ok && b.json && b.json.messages) || []) {
        if (!raw || (raw.properties || {}).deletetime) continue;
        const act = activityOf(raw);
        if (!act || act.activityType !== "savedMessage") continue;
        count++;
        const thread = String(act.sourceThreadId ?? "");
        const mid = String(act.sourceMessageId ?? "");
        if (!CONV.test(thread) || !MID.test(mid)) continue;
        linked++;
        refs.add(`${thread}|${mid}`);
      }
      lists.saved = { ok: Boolean(b.ok), status: Number(b.status || 0) || 0, count, linked };
      return { any: lists.starred.ok || lists.saved.ok, refs, lists };
    };
    const rootOf = (raw, mid) => {
      const m = /;messageid=(\d{1,20})/.exec(String((raw && raw.conversationLink) || ""));
      const root = (m && m[1]) || String((raw && raw.rootMessageId) || "");
      return MID.test(root) ? root : mid;
    };
    const save = async ({ thread, message, saved }) => {
      const want = saved !== false;
      const t = await target(thread, message);
      if (t.error) return notSent(`${t.error} : rien n'a été écrit`);
      if (!Number.isSafeInteger(Number(t.mid))) return notSent("identifiant de message illisible");
      const key = `${thread}|${t.mid}`;
      const before = await readSaved();
      if (!before.any) return notSent("liste des messages enregistrés illisible : rien n'a été écrit");
      if (before.refs.has(key) === want) return { ok: true, already: true };
      const w = await chatsvc.write("save", thread, rootOf(t.raw, t.mid), { s: want ? 1 : 0, mid: Number(t.mid) });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return refusedBy(want ? "enregistrement refusé" : "retrait des enregistrés refusé", w.status);
      const ok = await proven(async () => {
        const v = await readSaved();
        return v.any && v.refs.has(key) === want;
      });
      return ok ? { ok: true } : uncertain(want ? "enregistrement non confirmé par le service de chat" : "retrait des enregistrés non confirmé par le service de chat");
    };

    // --- 2. Épingler / désépingler un message dans une conversation ------------------------
    // CSA …/chats/{id}/pinbar : GET (épinglés, dossiers compris), POST (add), DELETE (remove).
    const readPins = async (region, chat) => {
      const r = await call(CSA, "GET", ROUTES.pinbar(region, chat));
      if (!r.ok || !r.json || !Array.isArray(r.json.children))
        return { ok: false, sent: r.sent, status: r.status || 0, error: r.error || (r.ok ? "épinglés illisibles" : `épinglés refusés par Teams (HTTP ${r.status || "?"})`) };
      const pins = new Map(); // id du message -> id du dossier (« » à la racine)
      const add = (item, parent) => {
        if (!item || item.type !== "pinmsg") return;
        const id = String(item.pinBarItemId || ((item.pinnedMessageProperties || {}).messageId ?? ""));
        if (MID.test(id)) pins.set(id, parent);
      };
      for (const child of r.json.children) {
        if (child && child.type === "folder") for (const item of Array.isArray(child.children) ? child.children : []) add(item, String(child.pinBarItemId || ""));
        else add(child, "");
      }
      return { ok: true, status: r.status, pins };
    };
    const pin = async ({ thread, message, pinned }) => {
      const want = pinned !== false;
      if (!CHAT.test(thread)) return notSent("épingler un message : dans une conversation seulement (pas un canal)");
      const t = await target(thread, message);
      if (t.error) return notSent(`${t.error} : rien n'a été épinglé`);
      const region = await regionOf();
      if (!region) return notSent("région du service Teams inconnue");
      const before = await readPins(region, thread);
      if (!before.ok) return notSent(before.error, unavailable(before.status) ? { unavailable: true, status: before.status } : {});
      if (before.pins.has(t.mid) === want) return { ok: true, already: true };
      const body = {
        pinbarId: thread,
        pinbarItemType: "pinmsg",
        pinbarItemId: t.mid,
        pinbarParentItemId: want ? "" : before.pins.get(t.mid) || "",
        pinbarOperation: want ? "add" : "remove",
        pinnedMessageProperties: { messageId: t.mid, rootMessageId: t.mid },
        ...(want ? { pinbarItemPosition: 0 } : {}),
      };
      const w = await call(CSA, want ? "POST" : "DELETE", ROUTES.pinbar(region, thread), { body });
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown) return refusedBy(want ? "épinglage refusé" : "désépinglage refusé", w.status);
      const ok = await proven(async () => {
        const v = await readPins(region, thread);
        return v.ok && v.pins.has(t.mid) === want;
      });
      return ok ? { ok: true } : uncertain(want ? "épinglage non confirmé par Teams" : "désépinglage non confirmé par Teams");
    };

    // --- 3. Transférer 1 à 5 messages vers une conversation, avec un mot facultatif --------
    // POST …/conversations/{source}/messages/forward ; la réponse donne un statut par cible.
    const forward = async ({ thread, messages, to, comment }) => {
      const list = Array.isArray(messages) ? messages : [];
      if (list.length < 1 || list.length > MAX_FORWARD) return notSent(`transfert : de 1 à ${MAX_FORWARD} messages`);
      const dest = String(to || "");
      if (!CONV.test(dest)) return notSent("conversation de destination sans identifiant Teams");
      const word = String(comment || "").trim();
      if (word.length > 4000) return notSent("mot d'accompagnement trop long : rien n'a été transféré");
      const ids = [];
      for (const ref of list) {
        const t = await target(thread, ref);
        if (t.error) return notSent(`${t.error} : rien n'a été transféré`);
        if (ids.includes(t.mid)) return notSent("même message choisi deux fois : rien n'a été transféré");
        ids.push(t.mid);
      }
      ids.sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0)); // le plus ancien d'abord
      const there = await getConv(dest);
      if (!there.ok || !there.json) return notSent("conversation de destination introuvable sur le service de chat : rien n'a été transféré");
      const cid = clientId();
      const w = await chatsvc.write("forward", thread, null, {
        targetThreadIds: [dest],
        messageIds: ids,
        additionalMessage: {
          clientmessageid: cid,
          content: word ? toHtml(word) : "",
          messagetype: "RichText/Html",
          contenttype: "text",
          imdisplayname: "",
          properties: { importance: "", subject: "" },
        },
        templateId: "basic_forward_message_template",
      });
      if (!w.sent) return notSent(w.error);
      const entries = Array.isArray(w.json) ? w.json.filter((e) => e && typeof e === "object") : [];
      const entry = entries.find((e) => String(e.threadId ?? "") === dest) || entries[0] || null;
      const status = entry ? Number(entry.statusCode) || 0 : 0;
      const made = entry && MID.test(String(entry.messageId ?? "")) ? String(entry.messageId) : "";
      // Preuve : le message transféré relu dans la conversation de destination.
      const found = await proven(async () => {
        if (made) {
          const v = await getMsg(dest, made);
          if (v.ok && v.json) return { id: made };
        }
        const v = await recent(dest);
        const hit = v.ok && ((v.json && v.json.messages) || []).find((m) => m && m.clientmessageid === cid);
        return hit ? { id: String(hit.id) } : null;
      }, w.ok && !(status >= 400) ? [0, 700, 1500, 3000] : [0, 1500]);
      if (found) return { ok: true, id: found.id };
      // Refusé net (par le service, ou pour cette cible) et absent à la relecture : rien n'est parti.
      const denied = !w.ok ? w.status : status;
      if (!w.unknown && denied >= 400 && denied < 500) return notSent(`transfert refusé par le service de chat (HTTP ${denied})`, { status: denied });
      return uncertain("transfert non confirmé : vérifie dans Teams avant de recommencer");
    };

    // --- 4. Traduire un message (lecture) ---------------------------------------------------
    // CSA POST …/chats/{id}/messages/languages/{langue} [{id}] ; GET …/translator/languages.
    // Code de langue comme le traducteur l'attend : « fr-FR » → « fr », « zh-TW » → « zh-cht ».
    const langCode = (locale) => {
      const parts = String(locale || "").trim().replace(/_/g, "-").toLowerCase().split("-");
      const language = parts[0] || "";
      const rest = parts.slice(1);
      if (language === "zh") return rest.some((p) => p === "hant" || p === "hk" || p === "tw") ? "zh-cht" : "zh-chs";
      return rest[0] && rest[0].length === 4 ? `${language}-${rest[0]}` : language;
    };
    const translate = async ({ thread, message, language }) => {
      if (!CHAT.test(thread)) return { ok: false, reason: "unsupported", error: "traduction : dans une conversation seulement (pas un canal)" };
      const lang = langCode(language || "fr");
      if (!LANG.test(lang)) return { ok: false, reason: "language", error: "langue inconnue" };
      const t = await target(thread, message);
      if (t.error) return { ok: false, reason: "target", error: t.error };
      const region = await regionOf();
      if (!region) return { ok: false, reason: "region", error: "région du service Teams inconnue" };
      const r = await call(CSA, "POST", ROUTES.translate(region, thread, lang), {
        body: [{ id: t.mid }],
        headers: { "x-ms-use-acs-translation": "true", "x-ms-request-id": uuid(), "x-ms-on-demand-translation": "true" },
      });
      if (!r.sent) return { ok: false, reason: "token", error: r.error };
      if (!r.ok)
        return { ok: false, status: r.status || 0, reason: unavailable(r.status) ? "unavailable" : "error", unavailable: unavailable(r.status), error: r.unknown ? r.error : `traduction refusée par Teams (HTTP ${r.status})` };
      const e = (Array.isArray(r.json) ? r.json : []).find((x) => x && String(x.id ?? "") === t.mid);
      if (!e) return { ok: false, status: r.status, reason: "shape", error: "réponse de traduction illisible" };
      const code = String(e.resultCode || "");
      if (code === "SkipTranslation" || code === "ContentIsEmpty") return { ok: true, status: r.status, same: true, text: "", language: lang };
      const text = code === "Success" ? textOf(e.translatedContent).slice(0, 8000) : "";
      if (!text)
        return { ok: false, status: r.status, reason: code === "LanguageDetectionFailed" ? "detect" : "failed", error: code === "LanguageDetectionFailed" ? "Teams n'a pas reconnu la langue du message" : "Teams n'a pas traduit ce message" };
      return { ok: true, status: r.status, text, language: lang };
    };
    const languages = async ({ locale } = {}) => {
      const loc = String(locale || "fr-FR");
      if (!/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2}$/.test(loc)) return { ok: false, error: "langue d'interface inconnue" };
      const region = await regionOf();
      if (!region) return { ok: false, reason: "region", error: "région du service Teams inconnue" };
      const r = await call(CSA, "GET", ROUTES.languages(region, loc), { headers: { "x-ms-use-acs-translation": "true" } });
      if (!r.ok || !Array.isArray(r.json))
        return { ok: false, status: r.status || 0, unavailable: unavailable(r.status), error: r.error || `langues refusées par Teams (HTTP ${r.status || "?"})` };
      const out = [];
      for (const l of r.json) {
        const code = String((l && l.languageTag) || "").toLowerCase();
        const name = String((l && l.languageName) || "").trim().slice(0, 80);
        if (LANG.test(code) && name) out.push({ code, name });
      }
      return { ok: true, status: r.status, languages: out.slice(0, 300) };
    };

    // --- 5. Envoi programmé ------------------------------------------------------------------
    // …/api/chatsvc/{région}/v1/users/ME/drafts, bearer ic3 (Teams.AccessAsUser.All) : POST crée,
    // DELETE …/{id} annule, GET ?view&pageSize&startTime liste. Le POST ne rend pas l'id : le
    // brouillon se retrouve par son clientmessageid, ce qui est aussi la preuve.
    const parseDraft = (d) => {
      if (!d || d.draftType !== SCHEDULED) return null;
      const props = d.properties || {};
      if (props.deletetime) return null;
      const html = typeof d.content === "string" ? d.content : "";
      const at = Number((d.draftDetails || {}).sendAt);
      const id = String(d.id ?? "");
      const thread = String(d.innerThreadId || "");
      if (!html || !Number.isSafeInteger(at) || at <= 0 || !DRAFT_ID.test(id) || !CONV.test(thread)) return null;
      return { id, cid: String(d.clientmessageid || ""), thread, at, text: textOf(html).slice(0, 4000), state: String(props.deliveryState || "").replace(/[^A-Za-z]/g, "").slice(0, 30) };
    };
    const readDrafts = async (region) => {
      const r = await call(IC3, "GET", `${ROUTES.drafts(region)}?view=msnp24Equivalent&pageSize=200&startTime=${Date.now() - LIST_WINDOW_MS}`);
      if (!r.sent) return { ok: false, sent: false, status: 0, stage: r.stage, error: r.error };
      if (!r.ok)
        return { ok: false, sent: true, status: r.status || 0, unavailable: unavailable(r.status), error: r.unknown ? r.error : unavailable(r.status) ? `envoi programmé indisponible sur ce compte Teams (HTTP ${r.status})` : `messages programmés refusés par Teams (HTTP ${r.status})` };
      const raw = r.json && Array.isArray(r.json.drafts) ? r.json.drafts : null;
      if (!raw) return { ok: false, sent: true, status: r.status, reason: "shape", error: "messages programmés illisibles" };
      return { ok: true, status: r.status, drafts: raw.map(parseDraft).filter(Boolean), json: r.json };
    };
    const shown = (d) => ({ id: d.id, thread: d.thread, at: d.at, text: d.text, state: d.state });
    const scheduled = async ({ thread } = {}) => {
      const region = await regionOf();
      if (!region) return { ok: false, reason: "region", error: "région du service Teams inconnue" };
      const r = await readDrafts(region);
      if (!r.ok) return { ok: false, status: r.status, unavailable: Boolean(r.unavailable), reason: r.stage || r.reason || "", error: r.error };
      const c = String(thread || "");
      return { ok: true, status: r.status, scheduled: r.drafts.filter((d) => !c || d.thread === c).sort((a, b) => a.at - b.at).slice(0, 200).map(shown) };
    };
    const schedule = async ({ thread, text, at }) => {
      const body = String(text || "").trim();
      if (!body) return notSent("message vide");
      if (body.length > MAX_TEXT) return notSent("message trop long");
      if (!CHAT.test(thread)) return notSent("envoi programmé : dans une conversation seulement (pas un canal)");
      const when = Number(at);
      const lead = when - Date.now();
      if (!Number.isSafeInteger(when) || lead < MIN_LEAD_MS) return notSent("heure d'envoi trop proche : au moins 2 minutes devant");
      if (lead > MAX_LEAD_MS) return notSent("heure d'envoi trop lointaine : 7 jours au plus");
      const conv = await getConv(thread);
      if (!conv.ok || !conv.json) return notSent(conv.error || "conversation introuvable sur le service de chat");
      const region = await regionOf();
      if (!region) return notSent("région du service Teams inconnue");
      const before = await readDrafts(region);
      if (!before.ok) return notSent(before.error, before.unavailable ? { unavailable: true, status: before.status } : {});
      const me = await chatsvc.whoami();
      const names = me ? await chatsvc.people([me]) : {};
      const cid = clientId();
      const w = await call(IC3, "POST", ROUTES.drafts(region), {
        body: {
          draftDetails: { sendAt: String(when) },
          draftType: SCHEDULED,
          innerThreadId: thread,
          message: { content: toHtml(body), messagetype: "RichText/Html", contenttype: "text", clientmessageid: cid, imdisplayname: names[me] || "", properties: {} },
        },
      });
      if (!w.sent) return notSent(w.error);
      const found = await proven(async () => {
        const v = await readDrafts(region);
        const hit = v.ok && v.drafts.find((d) => d.cid === cid && d.thread === thread);
        return hit && hit.at === when ? hit : null;
      }, w.ok ? [0, 700, 1500, 3000] : [0, 1500]);
      if (found) return { ok: true, id: found.id, at: found.at };
      if (!w.ok && !w.unknown && w.status >= 400 && w.status < 500)
        return notSent(unavailable(w.status) ? `envoi programmé indisponible sur ce compte Teams (HTTP ${w.status})` : `envoi programmé refusé par Teams (HTTP ${w.status})`, { status: w.status, ...(unavailable(w.status) ? { unavailable: true } : {}) });
      return uncertain("envoi programmé non confirmé : vérifie dans Teams avant de recommencer");
    };
    const unschedule = async ({ thread, id }) => {
      const did = String(id || "");
      if (!DRAFT_ID.test(did)) return notSent("message programmé inconnu");
      const region = await regionOf();
      if (!region) return notSent("région du service Teams inconnue");
      const before = await readDrafts(region);
      if (!before.ok) return notSent(before.error, before.unavailable ? { unavailable: true, status: before.status } : {});
      const d = before.drafts.find((x) => x.id === did);
      if (!d) return { ok: true, already: true };
      if (d.thread !== String(thread || "")) return notSent("ce message programmé n'est pas dans cette conversation : rien n'a été annulé");
      const w = await call(IC3, "DELETE", ROUTES.draft(region, did));
      if (!w.sent) return notSent(w.error);
      if (!w.ok && !w.unknown && w.status !== 404) return refusedBy("annulation refusée", w.status);
      const ok = await proven(async () => {
        const v = await readDrafts(region);
        return v.ok && !v.drafts.some((x) => x.id === did);
      });
      return ok ? { ok: true } : uncertain("annulation non confirmée : vérifie dans Teams");
    };

    // --- Sonde de structure : ce que le locataire répond, jamais une valeur -----------------
    const keyOf = (k) => (/^(19:|8:|28:|48:)|@/.test(k) || /^[0-9a-f-]{20,}$/i.test(k) || /^\d{6,}$/.test(k) ? "<id>" : /^[A-Za-z][A-Za-z0-9_.:-]{0,60}$/.test(k) ? k : "<clé>");
    const shapeOf = (v, depth = 0) => {
      if (v === null || v === undefined) return "null";
      if (Array.isArray(v)) return depth > 3 ? `array(${v.length})` : { array: v.length, first: v.length ? shapeOf(v[0], depth + 1) : null };
      if (typeof v === "object") {
        if (depth > 3) return `object(${Object.keys(v).length})`;
        const out = {};
        for (const [k, x] of Object.entries(v).slice(0, 60)) out[keyOf(k)] = shapeOf(x, depth + 1);
        return out;
      }
      if (typeof v === "string") return /^\d{10,13}$/.test(v.trim()) ? "str(time)" : `str(${v.length})`;
      return typeof v;
    };
    const shape = async ({ what, thread } = {}) => {
      if (what === "saved") {
        // Quelle liste ce locataire sert-il : 48:starred (lecteur de Trame) ou 48:saved (relevé) ?
        const v = await readSaved();
        const pick = (l) => (l.ok && l.linked ? 2 : l.ok && l.count ? 1 : 0);
        const reader = pick(v.lists.starred) >= pick(v.lists.saved) ? (v.lists.starred.ok ? "starred" : v.lists.saved.ok ? "saved" : "") : "saved";
        return { ok: v.any, lists: v.lists, reader };
      }
      const region = await regionOf();
      if (!region) return { ok: false, reason: "region", error: "région du service Teams inconnue" };
      if (what === "drafts") {
        const r = await readDrafts(region);
        if (!r.ok) return { ok: false, status: r.status || 0, unavailable: Boolean(r.unavailable), reason: r.stage || r.reason || "", error: r.error };
        return { ok: true, status: r.status, count: (r.json.drafts || []).length, scheduled: r.drafts.length, shape: shapeOf(r.json) };
      }
      if (what === "pinbar") {
        const c = String(thread || "");
        if (!CHAT.test(c)) return { ok: false, error: "conversation sans identifiant Teams" };
        const r = await call(CSA, "GET", ROUTES.pinbar(region, c));
        if (!r.ok) return { ok: false, status: r.status || 0, unavailable: unavailable(r.status), reason: r.stage || "", error: r.error || `épinglés refusés par Teams (HTTP ${r.status || "?"})` };
        return { ok: true, status: r.status, shape: shapeOf(r.json) };
      }
      return { ok: false, error: "sonde inconnue" };
    };

    const WRITES = { save, pin, forward, schedule, unschedule };
    const READS = { translate, languages, scheduled };
    const run = async (args) => {
      const kind = String((args && args.kind) || "");
      const write = WRITES[kind];
      const read = READS[kind];
      if (!write && !read) return notSent("action inconnue");
      const needsThread = kind !== "languages" && !(kind === "scheduled" && !args.thread);
      if (needsThread && !CONV.test(String(args.thread || ""))) return write ? notSent("conversation sans identifiant Teams") : { ok: false, error: "conversation sans identifiant Teams" };
      try {
        return note(kind, await (write || read)(args));
      } catch (err) {
        const error = String((err && err.message) || err);
        // Une lecture qui plante n'a rien écrit ; une écriture qui plante est peut-être partie.
        return note(kind, write ? uncertain(error) : { ok: false, error });
      }
    };
    return { run, shape: (args) => shape(args || {}).catch((err) => ({ ok: false, error: String((err && err.message) || err) })), state: () => ({ ...last }) };
  })();
  /* msgactions:fin */

  /* teamslist:début */
  // --- Équipes et canaux dont l'utilisateur est membre (§ 24, lecture seule) -------------
  // L'agrégateur de Teams (CSA) rend les équipes dans l'ordre de sa barre latérale, chacune avec
  // ses canaux. La réponse porte bien plus (conversations, derniers messages, onglets) : seuls
  // sortent les ids, les noms et l'état d'une équipe ou d'un canal. Requête portée du projet
  // rusty-teams (MIT, crates/chatsvc/src/pins/teams.rs).
  const teamsList = (() => {
    const THREAD = /^19:[A-Za-z0-9_.:=-]{1,200}@thread\.(tacv2|skype)$/;
    const MAX_TEAMS = 500;
    const MAX_CHANNELS = 500;
    const HOST = "https://teams.cloud.microsoft";
    const host = () => (/^https:\/\/teams\.(cloud\.microsoft|microsoft\.com)$/.test(String(location.origin || "")) ? location.origin : HOST);
    const name = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const alive = (o) => Boolean(o) && typeof o === "object" && o.isDeleted !== true && THREAD.test(String(o.id || ""));
    // channelType : 0 standard, 1 privé, 2 partagé ; une autre valeur n'est pas devinée.
    const kind = (c) => (c.isShared === true || c.channelType === 2 ? "shared" : c.channelType === 1 ? "private" : "standard");
    const channelOf = (team) => (c) => {
      const general = c.isGeneral === true || String(c.id) === String(team.id);
      return { id: String(c.id), name: general ? "Général" : name(c.displayName), general, kind: kind(c) };
    };
    // Dernier essai, pour `diagnose` : statut et comptes seulement.
    let last = null;
    const read = async () => {
      let bearer = "";
      try {
        bearer = await bearers.for("https://chatsvcagg.teams.microsoft.com", { scope: "user_impersonation" });
      } catch {}
      if (!bearer) return { ok: false, status: 0, error: "jeton Teams indisponible pour la liste des équipes" };
      const r = await chatsvc.teams(host(), bearer);
      if (!r.ok) return { ok: false, status: r.status || 0, error: r.error };
      if (!r.json || !Array.isArray(r.json.teams)) return { ok: false, status: r.status || 0, error: "liste des équipes illisible" };
      const teams = r.json.teams
        .filter(alive)
        .slice(0, MAX_TEAMS)
        .map((t) => ({
          id: String(t.id),
          name: name(t.displayName),
          archived: t.isArchived === true,
          // Rangée sous « Équipes masquées » dans Teams.
          hidden: t.isFavorite === false,
          channels: (Array.isArray(t.channels) ? t.channels : []).filter(alive).slice(0, MAX_CHANNELS).map(channelOf(t)).filter((c) => c.name),
        }))
        .filter((t) => t.name);
      return { ok: true, status: r.status, teams };
    };
    const run = async () => {
      const r = await read().catch((err) => ({ ok: false, status: 0, error: String((err && err.message) || err) }));
      last = { ok: r.ok, status: r.status, teams: r.ok ? r.teams.length : 0, channels: r.ok ? r.teams.reduce((n, t) => n + t.channels.length, 0) : 0, at: Date.now() };
      return r;
    };
    return { run, state: () => last };
  })();
  /* teamslist:fin */

  // --- Sonde des conversations de réunion (découverte, lecture seule) ---
  // Pour câbler les réunions sur le service de chat, il faut savoir quel message porte la carte
  // « La réunion est terminée » de la page. La sonde ne rend que de la STRUCTURE : id et type de
  // chaque message, nom de la balise racine et des balises de son contenu, noms (jamais valeurs)
  // de ses propriétés ; et les ids (data-mid) des cartes de récapitulatif affichées. Aucun texte.
  const meetingShapes = async ({ chats = 3, per = 60 } = {}) => {
    const enc = (c) => encodeURIComponent(c);
    const list = await chatsvc.get({ path: "/v1/users/ME/conversations", query: { view: "msnp24Equivalent", pageSize: 100 } });
    if (!list.ok) return { ok: false, error: list.error || "liste refusée par le service de chat" };
    const isMeeting = (c) => {
      const tp = (c && c.threadProperties) || {};
      return /@thread\.(v2|skype)$/.test(String(c.id || "")) && (/meeting/i.test(String(tp.productThreadType || "")) || Boolean(tp.meeting));
    };
    const tagsOf = (html) => {
      const names = [];
      const re = /<([A-Za-z][A-Za-z0-9:_-]{0,40})\b/g;
      let m;
      while ((m = re.exec(String(html || ""))) && names.length < 400) names.push(m[1].toLowerCase());
      return { root: names[0] || "", tags: [...new Set(names)].slice(0, 25) };
    };
    const out = [];
    const convs = ((list.json && list.json.conversations) || []).filter(isMeeting).slice(0, Math.max(1, Math.min(5, Number(chats) || 3)));
    for (const c of convs) {
      const r = await chatsvc.get({ path: `/v1/users/ME/conversations/${enc(c.id)}/messages`, query: { view: "msnp24Equivalent", pageSize: Math.max(10, Math.min(200, Number(per) || 60)) } });
      // Forme des heures prévues d'un début d'appel : chiffres masqués (« 99/99/9999 99:99:99 »),
      // jamais une valeur.
      const shapeOf = (html, name) => {
        const m = new RegExp(`<${name}>([^<]{1,60})</${name}>`, "i").exec(String(html || ""));
        return m ? m[1].replace(/\d/g, "9") : "";
      };
      const msgs = ((r.ok && r.json && r.json.messages) || []).map((m) => ({
        id: String(m.id || ""),
        type: String(m.messagetype || ""),
        ...tagsOf(m.content),
        props: Object.keys(m.properties || {}).slice(0, 25),
        ...(m.messagetype === "Event/Call" ? { startShape: shapeOf(m.content, "starttime"), endShape: shapeOf(m.content, "endtime") } : {}),
      }));
      const tp = c.threadProperties || {};
      out.push({ chat: String(c.id), threadKeys: Object.keys(tp).slice(0, 40), meetingKeys: (() => { try { return Object.keys(JSON.parse(tp.meeting || "{}")).slice(0, 40); } catch { return []; } })(), messages: msgs });
    }
    const shown = Array.from(document.querySelectorAll(RECAP_CARD)).map((card) => card.closest("[data-mid]")?.getAttribute("data-mid") || "");
    return { ok: true, chats: out, page_recap_mids: shown.filter(Boolean).slice(0, 20), page_title_is_meeting: /meeting|réunion/i.test(document.title) };
  };

  // --- Présence, note de statut et recherche de personnes (middletier) ---
  // Le service de présence et la recherche de personnes acceptent le bearer middletier que
  // Teams pose lui-même (vérifié en direct). Requêtes fixes ici ; le moteur ne donne que des
  // valeurs (identifiants, texte de la note, requête) et ne reçoit que des données métier.
  const teamsPeople = (() => {
    const PRESENCE = "https://presence.teams.microsoft.com/v1";
    const MRI = /^8:[A-Za-z0-9:._-]{3,120}$/;
    const call = async (method, url, body) => {
      const bearer = await bearers.mt(6000);
      if (!bearer) return { ok: false, sent: false, error: "aucun jeton Teams observé pour l'instant" };
      try {
        const res = await fetch(url, {
          method,
          credentials: "omit",
          headers: { Authorization: bearer, "Content-Type": "application/json", Accept: "application/json" },
          body: body == null ? undefined : JSON.stringify(body),
        });
        let json = null;
        try {
          const t = await res.text();
          json = t ? JSON.parse(t) : null;
        } catch {}
        return { ok: res.ok, sent: true, status: res.status, json };
      } catch (err) {
        return { ok: false, sent: method === "GET" ? false : true, unknown: method !== "GET", error: String((err && err.message) || err) };
      }
    };
    // La note est stockée en HTML (« <p>…</p><p>&nbsp;</p> ») : lue en texte, comme la page
    // l'affiche, avec le même extracteur que les messages ; écrite en un paragraphe, comme Teams.
    const noteText = (html) => {
      try {
        return String(messageParts(chatMessage.parseHtml(String(html || ""))).text || "").replace(/\s+/g, " ").trim();
      } catch {
        return "";
      }
    };
    const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    // Valeurs du service de présence, telles quelles (le moteur les traduit).
    const fields = (p) => {
      p = p || {};
      const note = p.note || {};
      const forced = p.forcedAvailability || {};
      return {
        availability: String(p.availability || ""),
        activity: String(p.activity || ""),
        ooo: Boolean(p.calendarData && p.calendarData.isOutOfOffice),
        note: { message: noteText(note.message), expiry: String(note.expiry || "") },
        // Statut choisi par l'utilisateur (« forcé ») et son échéance ; vide : Teams décide.
        forced: { availability: String(forced.availability || ""), expiry: String(forced.expiry || "") },
      };
    };
    const me = async () => {
      const r = await call("GET", `${PRESENCE}/me/presence`);
      return r.ok && r.json ? { ok: true, ...fields(r.json) } : { ok: false, status: r.status || 0, error: r.error || `présence refusée (HTTP ${r.status})` };
    };
    const of = async ({ mris } = {}) => {
      const want = Array.from(new Set((mris || []).filter((m) => MRI.test(String(m))))).slice(0, 100);
      if (!want.length) return { ok: true, people: {} };
      const r = await call("POST", `${PRESENCE}/presence/getpresence/`, want.map((mri) => ({ mri })));
      if (!r.ok || !Array.isArray(r.json)) return { ok: false, status: r.status || 0, error: r.error || `présence refusée (HTTP ${r.status})` };
      const people = {};
      for (const it of r.json) if (it && it.mri && it.presence) people[it.mri] = fields(it.presence);
      return { ok: true, people };
    };
    // Note de statut : écrite, puis relue. L'échéance donnée est gardée telle quelle.
    const note = async ({ message, expiry } = {}) => {
      const text = String(message || "").replace(/\s+/g, " ").trim().slice(0, 280);
      if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(expiry || ""))) return { ok: false, attempted: false, error: "échéance de la note invalide" };
      const w = await call("PUT", `${PRESENCE}/me/publishnote`, { message: text ? `<p>${esc(text)}</p>` : "", expiry: String(expiry) });
      if (!w.sent) return { ok: false, attempted: false, error: w.error };
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `note refusée (HTTP ${w.status})` };
      for (const wait of [0, 700, 1500]) {
        if (wait) await sleep(wait);
        const r = await me();
        if (r.ok && r.note.message === text) return { ok: true, message: r.note.message, expiry: r.note.expiry };
      }
      return { ok: false, attempted: true, uncertain: true, error: "note non confirmée par le service de présence" };
    };
    // Statut choisi (Disponible, Occupé…), comme le menu de Teams : `PUT me/forceavailability/`
    // avec { availability, activity: "OffWork" pour Hors ligne, desiredExpirationTime } ; sans
    // corps, le statut est réinitialisé (Teams décide à nouveau). Écrit une fois, puis relu.
    const AVAILABILITY = ["Available", "Busy", "DoNotDisturb", "BeRightBack", "Away", "Offline"];
    const writeForce = async (body, proven) => {
      const w = await call("PUT", `${PRESENCE}/me/forceavailability/`, body);
      if (!w.sent) return { ok: false, attempted: false, error: w.error };
      if (!w.ok && !w.unknown) return { ok: false, attempted: true, error: `statut refusé (HTTP ${w.status})` };
      for (const wait of [0, 700, 1500]) {
        if (wait) await sleep(wait);
        const r = await me();
        if (r.ok && proven(r)) return r;
      }
      return { ok: false, attempted: true, uncertain: true, error: "statut non confirmé par le service de présence" };
    };
    const force = async ({ availability, expiry } = {}) => {
      const a = String(availability || "");
      if (!AVAILABILITY.includes(a)) return { ok: false, attempted: false, error: "statut inconnu" };
      const until = expiry == null || expiry === "" ? "" : String(expiry);
      if (until && !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(until)) return { ok: false, attempted: false, error: "échéance du statut invalide" };
      const body = { availability: a, ...(a === "Offline" ? { activity: "OffWork" } : {}), ...(until ? { desiredExpirationTime: until } : {}) };
      // Preuve : le service garde CE statut comme choisi (l'activité du moment, une réunion par
      // exemple, peut s'afficher par-dessus), et la même échéance à la minute près.
      const sameExpiry = (got) => !until || Math.abs(Date.parse(got) - Date.parse(until)) < 60000;
      return writeForce(body, (r) => r.forced.availability === a && sameExpiry(r.forced.expiry));
    };
    const reset = async () => writeForce(undefined, (r) => !r.forced.availability);
    const automatic = async ({ availability, expiry, previous } = {}) => {
      const until = Date.parse(expiry);
      if (availability !== "" && (!["Busy", "Away"].includes(availability) ||
          !(until > Date.now() && until <= Date.now() + 120000))) {
        return { ok: false, attempted: false, error: "statut automatique invalide" };
      }
      const current = await me();
      if (!current.ok) return current;
      const { forced, activity, ooo } = current;
      const owns = previous && forced.availability === previous.availability && forced.expiry === previous.expiry;
      // Un choix fait dans Teams entre deux passages appartient toujours à l'utilisateur.
      if (forced.availability && !owns) return { ok: true, owned: null };
      const currentActivity = activity.toLowerCase();
      if (ooo || ["presenting", "inacall", "inaconferencecall", "focusing", "urgentinterruptionsonly"].includes(currentActivity) ||
          (availability === "Away" && currentActivity === "inameeting") ||
          ["", "presenceunknown", "donotdisturb", "offline"].includes(current.availability.toLowerCase())) {
        return { ok: true, owned: owns ? forced : null };
      }
      if (!availability && !owns) return { ok: true, owned: null };
      const result = availability
        ? await writeForce({ availability, desiredExpirationTime: expiry },
            (r) => r.forced.availability === availability && Date.parse(r.forced.expiry) === until)
        : await reset();
      return result.ok ? { ok: true, owned: availability ? result.forced : null } : result;
    };
    // Personnes que Teams propose pour une saisie (comme « Nouvelle conversation »).
    const search = async ({ query, limit = 8 } = {}) => {
      const q = String(query || "").replace(/\s+/g, " ").trim().slice(0, 100);
      const base = apiCapture.mtBase();
      if (!q) return { ok: true, people: [] };
      if (!base) return { ok: false, error: "middletier inconnu pour l'instant" };
      const r = await call("POST", `${base}beta/users/searchV2?includeDLs=false&includeBots=false&enableGuest=true&source=newChat&skypeTeamsInfo=true`, q);
      const list = r.ok && r.json && Array.isArray(r.json.value) ? r.json.value : null;
      if (!list) return { ok: false, status: r.status || 0, error: r.error || `recherche refusée (HTTP ${r.status})` };
      const people = list
        .map((u) => ({ name: String((u && u.displayName) || "").trim(), mri: String((u && u.mri) || ""), email: String((u && (u.email || u.mail)) || "") }))
        .filter((u) => u.name)
        .slice(0, Math.max(1, Math.min(25, Number(limit) || 8)));
      return { ok: true, people };
    };
    // Photos de profil, demandées au middletier comme Teams (users/{mri}/profilepicturev2), sans
    // « displayname » (avec, Teams peut dessiner des initiales ; Trame dessine déjà les siennes).
    // Redessinées en size px (JPEG, data URL). Indépendant de la liste affichée par la page : une
    // fenêtre Teams masquée ne charge pas les avatars de ses lignes.
    const photos = async ({ mris, size = 64 } = {}) => {
      const base = apiCapture.mtBase();
      const bearer = await bearers.mt(6000);
      if (!base || !bearer) return { ok: false, error: "middletier inconnu pour l'instant" };
      const px = Math.max(32, Math.min(96, Number(size) || 64));
      // « me » : sa propre photo, son identifiant lu par la page.
      const mine = (mris || []).includes("me") ? await chatsvc.whoami() : "";
      const want = Array.from(new Set((mris || []).map((m) => (m === "me" ? mine : String(m))).filter((m) => MRI.test(m)))).slice(0, 300);
      const out = {};
      let refused = 0;
      const one = async (mri) => {
        try {
          const res = await fetch(`${base}beta/users/${mri}/profilepicturev2?size=HR${px}x${px}`, {
            credentials: "omit",
            headers: { Authorization: bearer, Accept: "image/*" },
          });
          if (res.status === 401 || res.status === 403) refused++;
          const blob = res.ok ? await res.blob() : null;
          if (!blob || !/^image\//.test(blob.type || "")) return;
          const c = document.createElement("canvas");
          c.width = c.height = px;
          c.getContext("2d").drawImage(await createImageBitmap(blob), 0, 0, px, px);
          out[mri] = c.toDataURL("image/jpeg", 0.85);
        } catch {}
      };
      // Six à la fois, comme un navigateur sur un même hôte.
      for (let i = 0; i < want.length; i += 6) await Promise.all(want.slice(i, i + 6).map(one));
      if (want.length && refused === want.length) return { ok: false, status: 401, error: "photos refusées par Teams" };
      if (mine && out[mine]) out.me = out[mine];
      return { ok: true, photos: out };
    };
    const run = { me, of, note, search, force, reset, automatic, photos };
    const WRITES = ["note", "force", "reset", "automatic"];
    return async (args) => {
      const kind = String((args && args.kind) || "");
      if (!run[kind]) return { ok: false, attempted: false, error: "opération inconnue" };
      try {
        return await run[kind](args || {});
      } catch (err) {
        const write = WRITES.includes(kind);
        return { ok: false, attempted: write, uncertain: write, error: String((err && err.message) || err) };
      }
    };
  })();

  // --- Mentions (@quelqu'un) ---
  // Teams n'ouvre ses suggestions de mention que sur une vraie frappe : les événements
  // fabriqués par un script sont ignorés. Trame tape « @Nom » par l'application
  // (teams_type_trusted, réservé à cette page), choisit la seule suggestion de ce nom,
  // et vérifie que l'éditeur contient bien une mention de plus.
  const MENTION_LIST = LM.mention_list;
  const typeTrusted = (text) => window.__TAURI_INTERNALS__.invoke("teams_type_trusted", { text });
  // Une personne mentionnée = un élément « readonly-mention », qui contient un élément
  // « mention » par mot du nom (prénom, nom), chacun avec l'identifiant Teams (mri).
  const mentionsIn = (box) => {
    try {
      const ed = cke(box);
      let n = 0;
      for (const step of ed.model.createRangeIn(ed.model.document.getRoot())) {
        if (step.type === "elementStart" && step.item.name === "readonly-mention") n++;
      }
      return n;
    } catch {
      return -1;
    }
  };
  // Le texte se termine-t-il par une espace ? Teams en ajoute une après une mention.
  const endsWithSpace = (box) => {
    try {
      const ed = cke(box);
      let last = "";
      for (const step of ed.model.createRangeIn(ed.model.document.getRoot())) {
        if (typeof step.item.data === "string") last = step.item.data;
        else if (step.type === "elementEnd" && step.item.name === "readonly-mention") last = "";
      }
      return /[\s ]$/.test(last);
    } catch {
      return false;
    }
  };
  // >>> split-mentions
  // « Salut @Ana Lopez, tu vois avec @Marc ? » -> morceaux de texte et mentions, dans l'ordre.
  // Deux noms au même endroit (« Marc » et « Marc Dupont ») : le plus long l'emporte.
  const splitMentions = (text, names) => {
    const out = [];
    let rest = text;
    while (rest) {
      let best = null;
      for (const n of names) {
        const i = rest.toLowerCase().indexOf("@" + n.toLowerCase());
        if (i >= 0 && (!best || i < best.i || (i === best.i && n.length > best.n.length))) best = { i, n };
      }
      if (!best) {
        out.push({ text: rest });
        break;
      }
      if (best.i) out.push({ text: rest.slice(0, best.i) });
      out.push({ mention: best.n });
      rest = rest.slice(best.i + 1 + best.n.length);
    }
    return out;
  };
  // <<< split-mentions
  const closePopup = () =>
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  // Une mention : null si elle est en place, sinon la raison.
  const addMention = async (box, who) => {
    const before = mentionsIn(box);
    if (before < 0) return "éditeur de Teams illisible";
    caretAtEnd(box);
    try {
      await typeTrusted("@" + who);
    } catch (e) {
      return `frappe impossible (${(e && e.message) || e})`;
    }
    const n = norm(who);
    const matches = () =>
      Array.from(document.querySelectorAll(`${MENTION_LIST} [role="option"]`))
        .filter(visible)
        .filter((o) => {
          const l = norm(label(o));
          return l === n || l.startsWith(n + " ");
        });
    if (!(await waitFor(() => matches().length > 0, 5000))) {
      // Liste de suggestions affichée sans ce nom : la personne n'y est pas. Pas de liste
      // du tout : Teams l'a renommée ou ne l'ouvre plus.
      seen("mention_list", Array.from(document.querySelectorAll(MENTION_LIST)).some(visible));
      closePopup();
      return `« ${who} » absent des suggestions de Teams (pas dans cette conversation ?)`;
    }
    seen("mention_list", true);
    await sleep(400); // la liste se met à jour au fil de la frappe
    const found = matches();
    if (found.length !== 1) {
      closePopup();
      return `${found.length} personnes nommées « ${who} » dans les suggestions`;
    }
    found[0].click();
    if (await waitFor(() => mentionsIn(box) > before, 2500)) return null;
    closePopup();
    return `mention de « ${who} » non créée par Teams`;
  };
  const insertWithMentions = async (box, name, parts) => {
    const wanted = parts.filter((p) => p.mention).length;
    if (!wanted) return { error: "mention absente du texte" };
    // Le message cité peut lui-même contenir des mentions : on compte à partir d'ici.
    const base = mentionsIn(box);
    // Un morceau avec du code tapé brut (mise en forme refusée) garde ses marques à l'écran.
    let rawCode = false;
    for (const part of parts) {
      if (late()) return { error: "délai dépassé pendant la saisie" };
      if (!isOpen(name)) return { error: "conversation changée pendant la saisie" };
      if (part.mention) {
        const why = await addMention(box, part.mention);
        if (why) return { error: why };
        continue;
      }
      // Teams laisse une espace après la mention : pas de double espace.
      const chunk = endsWithSpace(box) ? part.text.replace(/^[  ]/, "") : part.text;
      if (!chunk) continue;
      caretAtEnd(box);
      const how = await insert(box, chunk);
      if (!how) return { error: "texte non inséré après une mention" };
      if (hasCode(chunk) && how !== "code") rawCode = true;
    }
    // Une fois envoyée, la mention s'affiche sans « @ » : on cherche le texte sans.
    const displayed = parts.map((p) => p.mention || p.text).join("");
    return { displayed: rawCode ? displayed : shownOf(displayed), count: base + wanted };
  };

  // --- Un message précis du fil : réagir, répondre ---
  // Même texte que read (sans cartes ni boutons) : le message est retrouvé par son début.
  const withoutFileNames = (body, files) => {
    const names = new Set(files.map((f) => f.name));
    return body.split("\n").filter((line) => !names.has(line.trim())).join("\n").replace(/\s+\n/g, "\n").trim();
  };
  const bodyOf = (el) => withoutFileNames(partsOf(el).text, filesOf(el));
  const msgId = (el) => {
    const c = el.querySelector('[id^="content-"]');
    if (c) return c.id.slice("content-".length);
    return el.getAttribute("data-mid") || el.querySelector("[data-mid]")?.getAttribute("data-mid") || "";
  };
  // Les réactions en un clic de la barre de survol de Teams (data-tid message-actions-<clé>),
  // avec leurs libellés (anglais, français) pour les pastilles posées sous les messages :
  // « 1 réaction J’aime. », « 2 réactions Rigole ».
  const REACTION_NAMES = {
    like: ["like", "j'aime", "j’aime", "jaime"],
    heart: ["heart", "coeur", "cœur"],
    laugh: ["laugh", "rigole", "rire"],
    surprised: ["surprised", "surpris"],
  };
  // Mots du libellé, ponctuation retirée : « J’aime. » donne « j’aime ».
  const words = (text) => ` ${norm(text).replace(/[^\p{L}\p{N}'’]+/gu, " ").trim()} `;
  const reactionOf = (text) => {
    const w = words(text);
    for (const [key, names] of Object.entries(REACTION_NAMES)) if (names.some((x) => w.includes(` ${x} `))) return key;
    return null;
  };
  // Réactions que l'utilisateur a déjà mises sur ce message : pastilles enfoncées
  // (aria-pressed), ou dont le libellé dit « vous » / « you ».
  const myReactions = (el) => {
    const out = new Set();
    const pills = el.querySelectorAll('[data-tid="diverse-reaction-pill-button"], button, [role="button"]');
    for (const b of pills) {
      const l = label(b) || b.getAttribute("title") || "";
      const key = reactionOf(l);
      if (!key || !/\d/.test(l + b.innerText)) continue;
      if (b.getAttribute("aria-pressed") === "true" || /\b(vous|you)\b/i.test(l)) out.add(key);
    }
    return Array.from(out);
  };
  // Les messages dans l'ordre, l'auteur reporté sur les messages groupés (comme read).
  const thread = () => {
    let sender = "";
    return Array.from(document.querySelectorAll(MSGS)).map((el) => {
      const who = el.querySelector('[data-tid="message-author-name"]')?.innerText?.trim();
      if (who) sender = who;
      return { el, sender, text: bodyOf(el), id: msgId(el) };
    });
  };
  // >>> find-message
  const sameText = (a, b) => norm(a).slice(0, 80) === norm(b).slice(0, 80);
  // Un id de message de Teams (nombre) : deux ids de cette forme qui diffèrent désignent deux
  // messages différents.
  const SERVER_ID = /^\d{10,20}$/;
  // Le message choisi par l'utilisateur, vérifié par son auteur et son texte : jamais un autre.
  // Sans l'id demandé à l'écran, un jumeau (même auteur, même texte, autre id) n'est pas pris :
  // l'appelant remonte le fil jusqu'au bon message.
  const findMessage = ({ id, sender, text }) => {
    const all = thread();
    const ok = (m) => sameText(m.text, text) && (!sender || !m.sender || norm(m.sender) === norm(sender));
    if (id) {
      const m = all.find((x) => x.id === id);
      if (m) return ok(m) ? m : null;
    }
    if (!text?.trim()) return null;
    const other = (m) => Boolean(id) && SERVER_ID.test(id) && SERVER_ID.test(m.id || "") && m.id !== id;
    for (let i = all.length - 1; i >= 0; i--) if (ok(all[i]) && !other(all[i])) return all[i];
    return null;
  };
  // <<< find-message
  const press = (el) => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, button: 0, isPrimary: true }));
    }
  };
  const fire = (node, types) => {
    for (const type of types) {
      const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      node.dispatchEvent(new Ctor(type, { bubbles: type.endsWith("over") || type.endsWith("out") || type === "mousemove", view: window }));
    }
  };
  // Une barre d'actions ouverte reste là tant que la souris n'a pas « quitté » son message :
  // on quitte tous les messages avant d'en survoler un autre.
  const unhover = () => {
    for (const b of document.querySelectorAll('[data-tid="chat-pane-message"]')) fire(b, ["pointerout", "pointerleave", "mouseout", "mouseleave"]);
  };
  // Teams n'affiche la barre d'actions d'un message qu'au survol.
  const hover = (el) => {
    unhover();
    const target = el.querySelector('[data-tid="chat-pane-message"]') || el;
    for (const node of [el, target]) fire(node, ["pointerover", "pointerenter", "mouseover", "mouseenter", "mousemove"]);
  };
  const ACTIONABLE = 'button, [role="button"], [role="menuitem"]';
  const actions = () => Array.from(document.querySelectorAll(ACTIONABLE)).filter(visible);
  // Bouton de la barre d'actions (pas une pastille de réaction déjà posée, qui porte un compteur).
  const findAction = (match) => actions().find((b) => {
    const l = label(b) || b.getAttribute("title") || "";
    return l && !/\d/.test(l) && match(l);
  });
  // La barre d'actions de Teams est dessinée hors du message, dans un calque à part : son
  // id commence par celui du message (« <id>-popover-surface »). Jamais la barre d'un autre.
  const barFor = (el) => {
    const mid = msgId(el);
    if (!mid) return null;
    return Array.from(document.querySelectorAll('[data-tid="message-actions-container"]'))
      .find((b) => visible(b) && (b.id || "").startsWith(`${mid}-`)) || null;
  };
  // Un bouton de la barre de ce message : par son data-tid, sinon par son libellé.
  const barAction = async (el, tid, match) => {
    let bar = null;
    if (!(await waitFor(() => (bar = barFor(el)), 1500))) return null;
    return bar.querySelector(`[data-tid="${tid}"]`) ||
      Array.from(bar.querySelectorAll(ACTIONABLE)).find((b) => {
        const l = label(b) || b.getAttribute("title") || "";
        return l && !/\d/.test(l) && match(l);
      }) || null;
  };
  // Le défileur du fil de messages (Teams ne dessine que les messages proches de l'écran).
  const msgScroller = () => {
    for (let el = document.querySelector(MSGS); el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return null;
  };
  // Un message plus ancien que ce que Teams a dessiné : on remonte le fil jusqu'à lui,
  // comme la lecture de l'historique. Trois remontées sans rien de nouveau : il n'y est pas.
  const findOlder = async (m) => {
    const box = msgScroller();
    if (!box) return null;
    const end = Date.now() + 15000;
    for (let stalls = 0; Date.now() < end && !late(); ) {
      const height = box.scrollHeight;
      const count = document.querySelectorAll(MSGS).length;
      box.scrollTop = Math.min(200, height);
      await sleep(50);
      box.scrollTop = 0;
      const grew = await waitFor(() => Boolean(findMessage(m)) || box.scrollHeight !== height ||
        document.querySelectorAll(MSGS).length !== count, 1500);
      const found = findMessage(m);
      if (found) return found;
      if (grew) stalls = 0;
      else if (++stalls >= 3) break;
    }
    return null;
  };
  // Après un geste sur un ancien message, le fil revient en bas : c'est là que Teams montre
  // le message envoyé, et là que l'envoi est vérifié.
  const toBottom = () => {
    const box = msgScroller();
    if (box) box.scrollTop = box.scrollHeight;
  };
  const lookup = async (m) => {
    const found = findMessage(m) || (await findOlder(m));
    if (!found) return null;
    found.el.scrollIntoView({ block: "nearest" });
    hover(found.el);
    await sleep(250);
    return found;
  };
  const QUOTE_SEL = '[data-tid="quoted-reply-card"], [data-tid*="quote" i], [data-tid*="reply" i], blockquote, [class*="quote" i]';
  const composeArea = (box) =>
    box.closest('[data-tid="message-compose"], [data-tid*="compose" i], form') || box.parentElement?.parentElement || box;
  // La citation (« quoted-reply-card ») est dessinée dans la zone de saisie elle-même.
  const quoted = (box, text) => {
    const key = norm(text).slice(0, 24);
    const cards = [...box.querySelectorAll(QUOTE_SEL), ...composeArea(box).querySelectorAll(QUOTE_SEL)];
    return cards.some((q) => norm(q.innerText).includes(key));
  };
  // Retire une citation laissée dans la zone de saisie (bouton « Supprimer la référence »).
  const unquote = (box) => {
    for (const root of [box, composeArea(box)]) {
      const close = root.querySelector('[data-tid="close-quoted-reply"]');
      if (close) return void close.click();
    }
  };
  // « Répondre avec une citation », dans la barre d'actions de ce message.
  const quoteMessage = async (target, box) => {
    const found = await lookup(target);
    if (!found) return "message cité introuvable ou différent de celui choisi";
    const isReply = (l) => /^(reply|repondre|quote|citer)\b/.test(norm(l));
    let btn = await barAction(found.el, "message-actions-quoted-reply", isReply);
    if (!btn) {
      // Sur tes propres messages, Teams met « Modifier » dans la barre et range « Répondre
      // avec une citation » dans « Autres options » de cette même barre. Ce menu contient
      // aussi « Supprimer » : on n'y prend que l'entrée de citation, par son data-tid.
      const more = await barAction(found.el, "message-actions-more", () => false);
      if (more) {
        more.click();
        const item = () =>
          Array.from(document.querySelectorAll('[data-tid="message-actions-quoted-reply"]')).find(visible) || null;
        if (await waitFor(() => Boolean(item()), 1500)) btn = item();
        if (!btn) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      }
    }
    if (!btn) return "action « Répondre » introuvable sur ce message";
    btn.click();
    const shown = await waitFor(() => quoted(box, target.text), 2500);
    unhover();
    toBottom();
    if (!shown) return "citation du message non visible dans la zone de saisie";
    return null;
  };

  // --- Supprimer un de ses propres messages ---
  // Ce que Teams montre à la place d'un message supprimé (« Ce message a été supprimé. Annuler »).
  const DELETED_RE = /^(ce message a ete supprime|this message has been deleted)\b/;
  const isDeleted = (el) => DELETED_RE.test(norm(flat(el?.innerText || "")));
  const byId = (mid) => Array.from(document.querySelectorAll(MSGS)).find((el) => msgId(el) === mid) || null;
  const escape = () =>
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  // Teams ne propose « Modifier » que sur tes propres messages : c'est la preuve, lue dans
  // la barre de CE message, qu'il est à toi (« Supprimer » existe aussi pour un modérateur).
  const isEdit = (l) => /^(edit|modifier)\b/.test(norm(l));
  // « Supprimer ce message » (data-tid message-actions-delete) dans le menu « … » du message.
  const isDelete = (l) => /^(delete|supprimer)( (this|ce) message)?$/.test(norm(l).replace(/[.…]+$/, ""));
  const deleteEntry = () =>
    Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')).find(
      (b) => visible(b) && (b.getAttribute("data-tid") === "message-actions-delete" || isDelete(label(b)))
    ) || null;
  // La confirmation de Teams, quand il en affiche une : son bouton « Supprimer ».
  const confirmDelete = () => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).filter(visible);
    for (const d of dialogs) {
      const b = Array.from(d.querySelectorAll("button")).find((x) => visible(x) && isDelete(label(x)));
      if (b) return b;
    }
    return null;
  };

  // Son propre statut. Le bouton du profil (avatar en haut à droite) le dit dans son
  // libellé (« Votre profil, statut Ne pas déranger ») et sur son badge (« do not
  // disturb ») : le lire n'ouvre aucun menu. Le changer passe par son menu, entrée
  // « Modifier l'état », puis le choix ; le moteur vérifie ensuite ce que Teams affiche.
  const ME = LM.me;
  const ME_MENU = LM.me_menu;
  const STATUS_ENTRY = LM.status_entry;
  const STATUS_TIDS = {
    available: "me_control_presence_availability_available",
    busy: "me_control_presence_availability_busy",
    dnd: "me_control_presence_availability_do_not_disturb",
    brb: "me_control_presence_availability_be_right_back",
    away: "me_control_presence_availability_appear_away",
    offline: "me_control_presence_availability_appear_offline",
    reset: "set-availability-reset-status",
  };
  // Panneau « Durée » du menu de statut : deux listes (statut, « Rétablir le statut
  // après ») dans l'ordre du menu de Teams, « Terminé » et « Précédent ». Les libellés,
  // sans accents ni casse, confirment chaque choix (français et anglais).
  const DURATION_ENTRY = LM.duration_entry;
  const AVAIL_STATUS = "set-availability-choose-availability-dropdown";
  const AVAIL_AFTER = "set-availability-clear-availability-after-dropdown";
  const AVAIL_DONE = LM.duration_panel;
  const AVAIL_BACK = '[data-tid="me-control-set-availability-back-button"]';
  const STATUS_ORDER = ["available", "busy", "dnd", "brb", "away", "offline"];
  const STATUS_WORDS = {
    available: /^(disponible|available)/,
    busy: /^(occupe|busy)/,
    dnd: /^(ne pas deranger|do not disturb)/,
    brb: /^(de retour bientot|be right back)/,
    away: /^(apparaitre absent|appear away|absent|away)/,
    offline: /^(apparaitre hors ligne|appear offline|hors ligne|offline)/,
  };
  const DURATION_ORDER = ["30m", "1h", "2h", "today", "week", "custom"];
  const DURATION_WORDS = {
    "30m": /^30 min/,
    "1h": /^1 (heure|hour)/,
    "2h": /^2 (heures|hours)/,
    today: /^(aujourd'hui|aujourd’hui|today)/,
    week: /^(cette semaine|this week)/,
    custom: /^(personnalise|custom)/,
  };
  // « Personnalisé » : un champ de date en lecture seule qui ouvre un calendrier (jours
  // nommés « 26, novembre, 2026 »), et une liste native des heures par demi-heure dont
  // chaque valeur est l'instant visé en millisecondes, recalculée pour le jour choisi.
  const AVAIL_DATE = LM.expiry_date;
  const AVAIL_TIME = LM.expiry_time;
  const MONTHS = [
    ["janvier", "january"], ["fevrier", "february"], ["mars", "march"], ["avril", "april"],
    ["mai", "may"], ["juin", "june"], ["juillet", "july"], ["aout", "august"],
    ["septembre", "september"], ["octobre", "october"], ["novembre", "november"], ["decembre", "december"],
  ];
  const monthOf = (word) => MONTHS.findIndex((names) => names.includes(norm(word)));
  const NOTE = '[data-tid="me-control-status-note-container"]';
  const NOTE_EDIT = LM.note_edit;
  const NOTE_CLEAR = '[data-tid="me-control-menu-status-message-clear-button"]';
  const NOTE_PANEL = '[data-tid="me-control-set-status-message"]';
  const NOTE_DONE = '[data-tid="me-control-set-status-message-update-status-message-button"]';
  const NOTE_BACK = '[data-tid="me-control-set-status-message-back-button"]';
  const firstVisible = (sel) => Array.from(document.querySelectorAll(sel)).find(visible) || null;
  const myLabels = () => {
    const out = [];
    const trigger = document.querySelector(ME);
    const badge = document.querySelector('[data-tid="me-control-avatar-presence"]');
    for (const el of [trigger, badge]) {
      const t = (el?.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    }
    return out;
  };
  const meMenuOpen = () => visible(document.querySelector(ME_MENU));
  const openMeMenu = async () => {
    if (meMenuOpen()) return true;
    const trigger = document.querySelector(ME);
    if (!trigger) return false;
    trigger.click();
    return seen("me_menu", await waitFor(meMenuOpen, 3000));
  };
  // Échap ferme le sous-menu puis le menu ; en dernier recours, le bouton du profil
  // le referme. Jamais de menu laissé ouvert dans la fenêtre Teams de Trame.
  const closeMeMenu = async () => {
    for (let i = 0; i < 3 && meMenuOpen(); i++) {
      (document.activeElement || document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true })
      );
      await waitFor(() => !meMenuOpen(), 600);
    }
    if (meMenuOpen()) {
      document.querySelector(ME)?.click();
      await waitFor(() => !meMenuOpen(), 800);
    }
    return !meMenuOpen();
  };
  const noteText = () => flat(document.querySelector(NOTE)?.innerText || "");
  const readNote = async () => {
    if (!(await openMeMenu())) return null;
    await waitFor(() => document.querySelector(NOTE) || firstVisible(NOTE_EDIT), 1500);
    return noteText();
  };

  // Une ligne de la liste annoncée non lue (« Non lu », « Unread » en tête de son libellé).
  const UNREAD_LABEL = /^(non lus?|unread)\b/;
  // Contrôle des repères (voir LANDMARKS), en lecture seule : rien n'est cliqué ni tapé, aucun
  // menu ouvert. Seul geste : le survol du dernier message, pour que Teams montre sa barre
  // d'actions, retiré aussitôt, et seulement quand aucune autre opération ne tourne.
  // Chaque repère : true trouvé, false absent, null pas vérifiable maintenant.
  const probe = async () => {
    const has = (key) => Boolean(document.querySelector(LM[key]));
    // Ni liste ni bouton du profil : Teams pas encore affiché ou pas connecté.
    if (!rail() && !document.querySelector(ME)) return { ready: false, results: {}, marks };
    // La recherche remplace la liste un moment : rien à conclure pendant une opération.
    if (!rail() && running) return { ready: false, busy: running, results: {}, marks };
    const results = {};
    const when = (scope, test) => {
      for (const [key, w] of LANDMARKS) if (w === scope) results[key] = test(key);
    };
    when("page", has);
    const box = editor();
    const chat = Boolean(titleName() || box);
    when("chat", (key) => {
      if (!chat) return null;
      // Le titre de la fenêtre nomme la conversation ouverte : toutes les opérations s'y fient.
      if (key === "title") return Boolean(titleName());
      if (key === "editor_model") return box ? Boolean(cke(box)) : null;
      if (key === "attach") return box ? Boolean(pickerButton(composeRoot(box))) : null;
      return has(key);
    });
    // Des messages affichés : une heure de message hors de la liste des conversations.
    const thread = chat && Array.from(document.querySelectorAll("time")).some((t) => !rail()?.contains(t));
    when("thread", (key) => (thread ? has(key) : null));
    when("hover", () => null);
    const last = Array.from(document.querySelectorAll(MSGS)).reverse().find((el) => msgId(el));
    if (thread && last && !running) {
      hover(last);
      let bar = null;
      await waitFor(() => (bar = barFor(last)), 1500);
      // Une opération lancée entre-temps survole son propre message : rien à conclure, et
      // surtout ne pas lui retirer sa barre.
      if (running) when("hover", () => null);
      else {
        when("hover", (key) => (key === "action_bar" ? Boolean(bar) : bar ? Boolean(bar.querySelector(LM[key])) : null));
        unhover();
      }
    }
    const unreadRows = items().filter((el) => UNREAD_LABEL.test(norm(label(el)).replace(KIND, "")));
    when("unread", () => (unreadRows.length ? unreadRows.some((el) => el.querySelector(UNREAD)) : null));
    when("menu", () => null);
    return { ready: true, busy: running, results, marks };
  };

  // Cartes « La réunion est terminée » d'une conversation de réunion.
  const RECAP_CARD = '[data-testid="meeting-recap-chiclet"]';
  const TRANSCRIPT_WORD = /^(transcript|transcription|transkript|trascrizione)$/i;
  const recapInfo = (card) => {
    const top = card.querySelector('[data-testid="meeting-recap-chiclet-top-container"]') || card;
    const texts = Array.from(top.querySelectorAll(".fui-Text")).map((s) => flat(s.innerText)).filter(Boolean);
    const artifacts = Array.from(card.querySelectorAll("button")).map((b) => flat(b.innerText || b.getAttribute("aria-label")));
    return {
      mid: card.closest("[data-mid]")?.getAttribute("data-mid") || "",
      title: texts[0] || "",
      when: texts[1] || "",
      transcript: artifacts.some((t) => TRANSCRIPT_WORD.test(t)),
    };
  };
  const transcriptTab = () =>
    Array.from(document.querySelectorAll('[role="tab"]')).find(
      (t) => t.getAttribute("data-tid") === "Transcript" || TRANSCRIPT_WORD.test(flat(t.innerText).replace(/^(\S+)\1$/, "$1")),
    ) || null;
  const recapFrame = () => document.querySelector('iframe[name="RecapxPlatIframe"], [data-testid="recap xplat iframe"] iframe');
  // Date de l'occurrence affichée en tête du récapitulatif (« mardi 24 novembre 2026 11:00 – 11:20 »).
  const recapWhen = () =>
    Array.from(document.querySelectorAll('button, [role="combobox"]'))
      .map((b) => flat(b.innerText))
      .find((t) => /\b20\d\d\b.*\d{1,2}:\d{2}/.test(t) && t.length < 80) || "";
  // Demande à l'iframe de la transcription, répétée jusqu'à son accusé (elle peut
  // encore charger). Seule une réponse de cette iframe, servie par SharePoint, compte.
  const askFrame = (mode, budget) =>
    new Promise((resolve) => {
      const frame = recapFrame();
      const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      let acked = false;
      const onMsg = (e) => {
        let host = "";
        try {
          host = new URL(e.origin).hostname;
        } catch {}
        if (!frame || e.source !== frame.contentWindow || !/(^|\.)sharepoint\.com$/i.test(host)) return;
        const d = e.data;
        if (!d || d.nonce !== nonce) return;
        if (d.trame === "trame-transcript-ack") acked = true;
        if (d.trame === "trame-transcript-result") {
          const { trame, nonce: _n, ...rest } = d;
          done(rest);
        }
      };
      const done = (res) => {
        window.removeEventListener("message", onMsg);
        clearInterval(timer);
        clearTimeout(stop);
        resolve(res);
      };
      const stop = setTimeout(() => done({ ok: false, reason: acked ? "timeout" : "frame", error: acked ? "transcription trop longue à relire" : "l'iframe de la transcription ne répond pas" }), budget);
      window.addEventListener("message", onMsg);
      const post = () => {
        if (acked) return;
        try {
          // La demande ne contient rien de privé ; la réponse, elle, n'est acceptée que de cette iframe.
          frame?.contentWindow?.postMessage({ trame: "trame-transcript", nonce, mode, budget_ms: budget - 2000 }, "*");
        } catch {}
      };
      const timer = setInterval(post, 1500);
      post();
    });

  // Dernier auto-test de signature (statut seulement), rafraîchi au plus toutes les 60 s par
  // `diagnose` : rejoue signée une sonde GET sûre pour vérifier que la signature en page marche.
  let lastSignTest = null;
  // Sonde de la boîte mail (exploration Outlook) : Graph accepte-t-il le jeton de Teams sur
  // /me/mailFolders/inbox ? On ne garde que le statut (200 = boîte lisible, 403 = droit absent),
  // jamais le corps. Au plus une fois toutes les 10 min, et seulement si Teams a posé un jeton
  // Graph encore valide dans cette session.
  const MAIL_PROBE = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox?$select=id";
  let lastMailProbe = null;
  const mailProbe = async () => {
    if (!apiCapture.signable(MAIL_PROBE)) return { ok: false, status: 0, reason: "no_graph_token", at: Date.now() };
    if (lastMailProbe && lastMailProbe.status && Date.now() - lastMailProbe.at < 10 * 60000) return lastMailProbe;
    let r;
    try {
      r = await ops.webfetch({ url: MAIL_PROBE, method: "GET", sign: true, json: false, cookies: false });
    } catch {
      r = { ok: false, status: 0 };
    }
    if (r && r.status === 401) apiCapture.reject(MAIL_PROBE);
    lastMailProbe = { ok: Boolean(r && r.ok), status: (r && r.status) || 0, source: apiCapture.credsSource(MAIL_PROBE), at: Date.now() };
    return lastMailProbe;
  };
  // --- Appels ---------------------------------------------------------------------------
  // Trame passe ses appels dans une fenêtre à part (« Appel · Trame ») qui ouvre un lien Teams :
  // ici, on ne fait que nommer qui sonnerait (lecture seule). Un appel REÇU sonne en revanche
  // dans cette page : `callWatch` repère la notification d'appel entrant de Teams et l'annonce à
  // Trame (qui propose Répondre / Refuser), puis suit l'appel tant que ses commandes sont là.
  // Le repérage passe par les libellés des boutons (« Accepter avec audio », « Refuser »…), en
  // français et en anglais : rien n'est cliqué sans un bouton d'appel entrant sans ambiguïté.
  const CALL_MRI = /^8:orgid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const CALL_MAX = 20;
  // Nom et adresse de connexion (UPN) de chaque personne, par le profil court de Teams.
  const callProfiles = async (mris) => {
    const base = apiCapture.mtBase();
    const bearer = mris.length && base ? await bearers.mt() : "";
    const out = {};
    if (!mris.length || !base || !bearer) return out;
    try {
      const url = `${base}beta/users/fetchShortProfile?isMailAddress=false&enableGuest=true&skypeTeamsInfo=true&canBeSmtpAddress=false&includeIBBarredUsers=true&includeDisabledAccounts=true`;
      const res = await fetch(url, { method: "POST", credentials: "omit", headers: { Authorization: bearer, "Content-Type": "application/json" }, body: JSON.stringify(mris) });
      const body = res.ok ? JSON.parse(await res.text()) : null;
      for (const p of (body && body.value) || []) {
        if (!p || !p.mri) continue;
        out[String(p.mri)] = { name: String(p.displayName || "").trim().slice(0, 200), upn: String(p.userPrincipalName || p.email || "").trim().slice(0, 320) };
      }
    } catch {}
    return out;
  };
  const callTargets = async ({ chat, mris } = {}) => {
    const me = await chatsvc.whoami();
    let want = [];
    if (Array.isArray(mris) && mris.length) {
      want = mris.map(String).filter((m) => CALL_MRI.test(m));
    } else {
      const c = String(chat || "");
      if (/^19:meeting_/.test(c)) return { ok: false, error: "conversation de réunion : rejoins la réunion" };
      if (/@thread\.tacv2$/.test(c)) return { ok: false, error: "pas d'appel depuis un canal" };
      const one = /^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i.exec(c);
      if (one) {
        const mine = String(me || "").split(":").pop().toLowerCase();
        if (!mine) return { ok: false, error: "session Teams pas encore ouverte" };
        want = [`8:orgid:${one[1].toLowerCase() === mine ? one[2] : one[1]}`];
      } else if (/^19:[A-Za-z0-9_.:=-]{1,200}@thread\.(v2|skype)$/.test(c)) {
        const r = await chatRoster({ thread: c });
        if (!r.ok) return r;
        want = r.members.filter((m) => !m.me).map((m) => m.mri);
      } else return { ok: false, error: "conversation inconnue de Teams" };
    }
    want = Array.from(new Set(want.filter((m) => m !== me)));
    if (!want.length) return { ok: false, error: "personne à appeler" };
    // Au-delà, l'interface refuse (« planifie une réunion ») : inutile de lire les profils.
    if (want.length > CALL_MAX) return { ok: true, people: want.map((mri) => ({ mri, name: "", upn: "" })) };
    const prof = await callProfiles(want);
    return { ok: true, people: want.map((mri) => ({ mri, name: (prof[mri] && prof[mri].name) || "", upn: (prof[mri] && prof[mri].upn) || "" })) };
  };

  const callWatch = (() => {
    const lbl = (el) => String(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || "").replace(/\s+/g, " ").trim();
    const ACCEPT = /^(accepter|accept|r[ée]pondre|answer)\b/i;
    const MEDIA = /(audio|vid[ée]o|video)/i;
    const VIDEO = /vid[ée]o|video/i;
    const DECLINE = /^(refuser|d[ée]cliner|decline|reject)\b/i;
    // « Raccrocher (Ctrl+Maj+H) », « Leave (Ctrl+Shift+H) » ; jamais « Quitter la conversation ».
    const HANGUP = /^(raccrocher|hang ?up|end call|mettre fin [àa] l.appel)\b|^(quitter|leave)(\s*\(ctrl[^)]*\))?$/i;
    const HANGUP_SEL = '#hangup-button, [data-tid="hangup-main-btn"], [data-tid="call-hangup"], [data-tid*="hangup" i]';
    // Le libellé d'abord (bon marché), la visibilité ensuite : la page compte des centaines de boutons.
    const buttons = (root, test) => Array.from(root.querySelectorAll('button, [role="button"]')).filter((b) => (!test || test(lbl(b))) && visible(b));
    // La notification d'appel entrant : un bloc court qui porte au moins un bouton « Accepter »
    // audio ou vidéo et un bouton « Refuser ». Une invitation de réunion (Accepter / Refuser sans
    // audio ni vidéo) n'en est pas une.
    const toast = () => {
      const accepts = buttons(document, (l) => ACCEPT.test(l) && MEDIA.test(l));
      for (const a of accepts) {
        for (let box = a.parentElement, depth = 0; box && box !== document.body && depth < 8; box = box.parentElement, depth++) {
          const decline = buttons(box, (l) => DECLINE.test(l));
          if (!decline.length) continue;
          if ((box.innerText || "").length > 400 || decline.length > 1) break;
          const all = buttons(box, (l) => ACCEPT.test(l) && MEDIA.test(l));
          return {
            box,
            decline: decline[0],
            video: all.find((b) => VIDEO.test(lbl(b))) || null,
            audio: all.find((b) => !VIDEO.test(lbl(b))) || null,
          };
        }
      }
      return null;
    };
    const callerOf = (t) => {
      const skip = new Set(buttons(t.box).map(lbl));
      const lines = String(t.box.innerText || "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
      for (const l of lines) {
        const m = /^(.{1,120}?)\s+(vous appelle|t'appelle|is calling( you)?|calling)\b/i.exec(l) || /^(?:appel entrant de|incoming call from)\s+(.{1,120})$/i.exec(l);
        if (m) return m[1].trim();
      }
      return lines.find((l) =>
        l.length <= 120 && !skip.has(l) &&
        !/^(appel|call|incoming|entrant|vid[ée]o|audio)\b/i.test(l) &&
        !/^(?:vous appelle|t['’]appelle|is calling(?: you)?|calling)[.!…\s]*$/i.test(l)
      ) || "";
    };
    const hangup = () => Array.from(document.querySelectorAll(HANGUP_SEL)).find(visible) || buttons(document, (l) => HANGUP.test(l))[0] || null;
    let state = { phase: "idle", caller: "", video: false, since: 0, id: 0 };
    let seq = 0;
    const emit = () => {
      try {
        reply({ type: "call", event: state.phase, id: state.id, caller: state.caller, video: state.video, at: Date.now() });
      } catch {}
    };
    const tick = () => {
      let next = state.phase;
      const t = toast();
      const inCall = Boolean(hangup());
      if (t) next = "ringing";
      else if (inCall) next = "active";
      else next = "idle";
      if (next !== state.phase) {
        if (next === "ringing") state = { phase: "ringing", caller: callerOf(t), video: Boolean(t.video), since: Date.now(), id: ++seq };
        else state = { ...state, phase: next, since: Date.now() };
        emit();
      } else if (t) {
        // Teams peut afficher les boutons avant le nom. Le bandeau actualise le même appel.
        const caller = callerOf(t);
        if (caller && caller !== state.caller) {
          state = { ...state, caller };
          emit();
        }
      }
    };
    // Une fois par seconde : quelques requêtes sur la page, sans aucun appel réseau.
    const loop = () => {
      try {
        tick();
      } catch {}
      const h = setTimeout(loop, 1000);
      if (h && typeof h.unref === "function") h.unref();
    };
    if (typeof document !== "undefined" && document.querySelectorAll) loop();
    const press = async (pick, what) => {
      tick();
      const t = toast();
      const el = t && pick(t);
      if (!el) return { ok: false, error: state.phase === "active" ? "appel déjà pris" : `plus d'appel à ${what}` };
      el.click();
      // Preuve : la notification a disparu (pris, ou refusé) dans les 5 s.
      const gone = await waitFor(() => !toast(), 5000);
      tick();
      return gone ? { ok: true, phase: state.phase } : { ok: false, error: `Teams n'a pas pris en compte « ${lbl(el)} »` };
    };
    return {
      // Un appel sonne ou se déroule dans cette page : les gestes qui naviguent dans Teams attendent.
      busy: () => state.phase !== "idle",
      state: () => {
        tick();
        return { phase: state.phase, caller: state.caller, video: state.video, id: state.id };
      },
      answer: ({ video } = {}) => press((t) => (video ? t.video || t.audio : t.audio || t.video), "prendre"),
      decline: () => press((t) => t.decline, "refuser"),
      hangup: async () => {
        const b = hangup();
        if (!b) return { ok: false, error: "aucun appel en cours" };
        b.click();
        const done = await waitFor(() => !hangup(), 5000);
        tick();
        return done ? { ok: true } : { ok: false, error: "Teams n'a pas raccroché" };
      },
      // Diagnostic : la forme seulement (phase, boutons d'appel repérés), jamais un nom.
      diag: () => {
        const t = toast();
        return { phase: state.phase, toast: Boolean(t), audio: Boolean(t && t.audio), video: Boolean(t && t.video), hangup: Boolean(hangup()) };
      },
    };
  })();
  // Gestes qui naviguent dans la page (ouvrir, écrire, réagir…) : refusés pendant un appel dans
  // cette fenêtre, pour ne jamais déplacer la vue de l'appel. Les lectures sur les services passent.
  const CALL_BLOCKS = new Set(["open", "newchat", "markread", "favorite", "type", "react", "reactlast", "delete", "edit", "setstatusfor", "setstatus", "setnote", "clearcompose", "transcript", "search"]);
  const callBlocks = (name, args) => CALL_BLOCKS.has(name) || (name === "mystatus" && Boolean(args && args.message)) || (name === "list" && Boolean(args && args.deep));
  const ops = {
    ping: () => ({ title: document.title, ready: Boolean(rail()) }),
    probe,
    title: () => document.title,
    // Lecture sur le service de chat de Teams, dans la page (voir `chatsvc`). Le moteur ne
    // donne qu'un chemin permis et des paramètres permis ; il ne reçoit que le corps métier.
    chatsvc: ({ path, query }) => chatsvc.get({ path, query }),
    // Sonde du cache MSAL de la page (lecture seule) : noms d'audiences et de droits, états,
    // comptes. Jamais un jeton. `mint` : demander aussi un jeton pour chaque audience utile.
    msalprobe: ({ mint } = {}) => msal.probe({ mint: mint === true }),
    // Indices temps réel (Trouter) : ceux en attente, sinon l'attente du prochain (`wait` secondes
    // au plus). `own` : interrupteur du client Trouter de Trame. Jamais un contenu de message.
    chatevents: (args) => trouter.events(args || {}),
    // Un fil lu sur le service de chat, sans ouvrir la conversation : même forme que `read`.
    chatread: (args) => chatThread(args || {}),
    // La liste des conversations sur le service de chat (complète, puis ce qui a changé).
    chatlist: (args) => chatList(args || {}),
    // Présence (la mienne, celle des autres), note de statut, recherche de personnes.
    teamspeople: (args) => teamsPeople(args || {}),
    // Un geste sur le service de chat (lu, réaction, suppression, envoi), vérifié puis prouvé.
    chatgesture: (args) => chatGestures(args || {}),
    // Un message avec pièces jointes par les services (images AMS, fichiers OneDrive), vérifié puis
    // prouvé comme un geste (§ 21) ; et son auto-test, dans la conversation avec soi-même seulement.
    chatattach: (args) => chatAttach.send(args || {}),
    chatattachtest: (args) => chatAttach.selftest(args || {}),
    chatdm: (args) => chatDm(args || {}),
    meetingshapes: (args) => meetingShapes(args || {}),
    chatmeetings: (args) => chatMeetings(args || {}),
    // L'agenda de l'utilisateur sur une période (Graph, jeton que Teams a posé), en lecture seule.
    calendarevents: (args) => calendarEvents(args || {}),
    calendareventbody: (args) => calendarEventBody(args || {}),
    calendarreminderprobe: (args) => calendarReminderProbe(args || {}),
    // La transcription d'une réunion (de canal) lue sur Graph, sans rien ouvrir dans la page.
    graphtranscript: (args) => graphTranscript(args || {}),
    // La transcription d'une réunion lue sur SharePoint / Stream (enregistrement de l'occurrence),
    // sans rien ouvrir dans la page ; et la sonde de structure de ses réponses (jamais une valeur).
    sptranscript: (args) => spTranscript.run(args || {}),
    sptranscriptshape: (args) => spTranscript.shape(args || {}),
    graphpins: (args) => graphPins(args || {}),
    // La boîte de réception et un fil de mails, lus sur Graph (jeton que Teams a posé), en lecture seule.
    maillist: (args) => mailList(args || {}),
    // Non lus et total des dossiers (Réception, Brouillons, Envoyés, …).
    mailfolders: () => mailFolders(),
    // Les noms des pièces jointes des mails de la liste (pastilles).
    mailfiles: (args) => mailFiles(args || {}),
    mailcount: (args) => mailCount(args || {}),
    mailthread: (args) => mailThread(args || {}),
    // Recherche dans toute la boîte (reçus, envoyés), pour répondre sur Teams avec les mails.
    mailsearch: (args) => mailSearch(args || {}),
    // Un geste sur un mail (lu, archive, brouillon de réponse, envoi), vérifié puis prouvé.
    mailgesture: (args) => mailGesture(args || {}),
    maildraftattachment: (args) => mailDraftAttachment(args || {}),
    mailattachment: (args) => mailAttachment(args || {}),
    mailanalysisfiles: (args) => mailAnalysisFiles(args || {}),
    // La boîte est-elle lisible maintenant (jeton Graph valide posé par Teams) ? Aucun appel
    // réseau : un booléen lu dans la page, pour attendre le jeton sans rien journaliser.
    mailready: () => ({ ok: true, ready: apiCapture.signable(MAIL_PROBE), can_send: mailCanSend() }),
    chatsearch: (args) => chatSearch(args || {}),
    // Recherche dans tout l'historique par Substrate (API seule, lecture) et sa sonde de forme.
    substratesearch: (args) => substrate.search(args || {}),
    substrateshape: (args) => substrate.shape(args || {}),
    chatactivity: (args) => chatActivity(args || {}),
    // readside (§ 23) : notification d'activité marquée lue (ou toutes), accusés de lecture d'un
    // fil, « en train d'écrire » sortant, fenêtre de messages autour d'un repère. API seule.
    chatfeedread: (args) => readside.feedRead(args || {}),
    chatreceipts: (args) => readside.receipts(args || {}),
    chattyping: (args) => readside.typing(args || {}),
    chatwindow: (args) => readside.window(args || {}),
    chatmembers: (args) => chatMembers(args || {}),
    chatroster: (args) => chatRoster(args || {}),
    // Appels : qui sonnerait (lecture seule), et l'appel entrant de cette page.
    calltargets: (args) => callTargets(args || {}),
    callstate: () => ({ ok: true, ...callWatch.state() }),
    callanswer: (args) => callWatch.answer(args || {}),
    calldecline: () => callWatch.decline(),
    callhangup: () => callWatch.hangup(),
    chatshape: (args) => chatShape(args || {}),
    chatprefs: () => chatPrefs(),
    chatpin: (args) => chatPin(args || {}),
    chatstarred: (args) => chatStarred(args || {}),
    // Équipes et canaux dont l'utilisateur est membre (API seule, lecture).
    teamslist: () => teamsList.run(),
    // Actions sur un message par les services de Teams (enregistrer, épingler, transférer,
    // traduire, programmer), API seule, et leur sonde de structure (jamais une valeur).
    msgaction: (args) => msgActions.run(args || {}),
    msgactionshape: (args) => msgActions.shape(args || {}),
    // Appel authentifié DEPUIS la page : fetch same-origin ou vers un service Teams que la
    // page interroge déjà, avec SES propres credentials. Ne renvoie que le corps métier parsé
    // et borné — jamais d'en-tête de réponse (hors type), jamais d'auth.
    // Signature (`sign`, défaut true) : on rejoue DANS la page l'en-tête d'auth que Teams a
    // lui-même posé pour cet hôte (voir `creds`). Le jeton reste dans la page : le moteur ne
    // peut ni fournir ni lire un credential ; il ne reçoit que des données métier. Si aucun
    // credential n'a encore été observé pour l'hôte, l'appel part en cookies seuls (et pourra
    // échouer en 401 → repli DOM côté moteur).
    // cookies : false pour Graph, qui refuse un appel avec cookies (CORS « * ») ; le jeton signe seul.
    // limit : taille maximale du texte gardé (2 Mo par défaut ; plus pour une pièce jointe de mail).
    webfetch: async ({ url, method = "GET", body = null, headers = null, json = true, sign = true, cookies = true, limit = 2_000_000 }) => {
      let u;
      try {
        u = new URL(String(url || ""), location.origin);
      } catch {
        return { ok: false, error: "url invalide" };
      }
      if (u.protocol !== "https:") return { ok: false, error: "https requis" };
      if (!API_HOSTS.test(u.hostname)) return { ok: false, error: `hôte non autorisé : ${u.hostname}` };
      const init = { method: String(method || "GET").toUpperCase(), credentials: cookies ? "include" : "omit", headers: {} };
      if (headers && typeof headers === "object")
        for (const [k, v] of Object.entries(headers)) {
          // Seuls des en-têtes métier : tout en-tête d'auth venant du moteur est ignoré.
          if (!AUTH_HEADER.test(String(k))) init.headers[String(k)] = String(v);
        }
      // Resigne avec l'auth que Teams a posée pour CET endpoint (bonne audience), repli hôte.
      // Jamais fournie par le moteur.
      if (sign) {
        const c = apiCapture.credsFor(u.toString());
        if (c && c.authorization) init.headers["Authorization"] = c.authorization;
        if (c && c.xSkypetoken) init.headers["X-Skypetoken"] = c.xSkypetoken;
      }
      if (body != null && init.method !== "GET" && init.method !== "HEAD") {
        init.body = typeof body === "string" ? body : JSON.stringify(body);
        if (!Object.keys(init.headers).some((k) => k.toLowerCase() === "content-type"))
          init.headers["Content-Type"] = "application/json";
      }
      let res;
      try {
        res = await fetch(u.toString(), init);
      } catch (e) {
        return { ok: false, error: `échec réseau : ${String((e && e.message) || e)}` };
      }
      const ct = (res.headers.get("content-type") || "").split(";")[0];
      const out = { ok: res.ok, status: res.status, contentType: ct };
      let text = "";
      try {
        text = await res.text();
      } catch {}
      const LIMIT = Math.max(1, Math.min(16_000_000, Math.floor(Number(limit)) || 2_000_000));
      const clipped = text.length > LIMIT ? text.slice(0, LIMIT) : text;
      if (json && /json/i.test(ct)) {
        try {
          out.json = JSON.parse(clipped);
        } catch {
          out.text = clipped;
        }
      } else {
        out.text = clipped;
      }
      return out;
    },
    // Lien de téléchargement d'un fichier joint (vidéo à lire dans Trame, fichier à
    // enregistrer) : le lien de partage SharePoint / OneDrive est résolu par Graph, comme
    // Teams le fait lui-même pour l'aperçu (POST /shares/{id}/driveItem/preview), signé
    // dans la page. Graph rend une adresse de téléchargement pré-signée par SharePoint,
    // propre à ce fichier et valable environ une heure : c'est elle seule qui sort de la
    // page (jamais le jeton Graph), et elle n'est jamais journalisée.
    // Jeton : la source MSAL de la page (§ 17), rien à ouvrir dans Teams. À défaut, celui que
    // Teams a posé sur un appel Graph dans cette page. Sans l'un ni l'autre : `no_auth`, ou, avec
    // show, un fichier de la conversation ouverte est amené à l'écran le temps que Teams charge
    // son aperçu (et pose ce jeton).
    // `share` : le lien de partage du message, quand il diffère de `url` (adresse directe). Il
    // sert si l'adresse directe est refusée ou introuvable ; `Prefer` fait valoir ce lien pour
    // cette demande, comme un clic dessus.
    filelink: async ({ url, share = "", show = false }) => {
      const parsed = (raw) => {
        try {
          return new URL(String(raw || ""));
        } catch {
          return null;
        }
      };
      const allowed = (x) => x.protocol === "https:" && FILE_HOSTS.test(x.hostname);
      const u = parsed(url);
      if (!u) return { ok: false, error: "lien illisible" };
      const s = parsed(share);
      if (!allowed(u) || (s && !allowed(s))) return { ok: false, error: "lien hors SharePoint / OneDrive" };
      const itemOf = (x) =>
        `https://graph.microsoft.com/v1.0/shares/u!${btoa(unescape(encodeURIComponent(x.toString()))).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}/driveItem`;
      const api = itemOf(u);
      const GRAPH = "https://graph.microsoft.com";
      let { token } = await msal.token(GRAPH, "Files.ReadWrite");
      if (!token && !apiCapture.signable(api)) {
        if (!show) return { ok: false, reason: "no_auth", error: "Teams n'a pas encore ouvert de fichier dans cette session" };
        // Le jeton Graph n'est pas propre au fichier : à défaut du fichier voulu (le service de
        // chat donne parfois son adresse directe, la page son lien de partage), n'importe quel
        // fichier de la conversation fait charger un aperçu par Teams.
        const cards = Array.from(document.querySelectorAll('[data-testid="file-attachment"], [data-tid="file-attachment-grid"] [role="group"]'));
        const mentions = (el) => ["title", "aria-label"].some((k) => [u, s].some((x) => x && (el.getAttribute(k) || "").includes(x.toString())));
        const card = cards.find(mentions) || cards[cards.length - 1];
        if (!card) return { ok: false, reason: "no_auth", error: "aucun fichier affiché dans la conversation" };
        card.scrollIntoView({ block: "center" });
        for (let i = 0; i < 40 && !apiCapture.signable(api); i++) await sleep(250);
        if (!apiCapture.signable(api)) return { ok: false, reason: "no_auth", error: "Teams n'a pas chargé l'aperçu du fichier" };
      }
      const call = async (target, headers = {}) => {
        if (!token) return ops.webfetch({ url: target, method: "GET", sign: true, json: true, cookies: false, headers });
        try {
          const res = await fetch(target, { method: "GET", credentials: "omit", headers: { ...headers, Authorization: `Bearer ${token}` } });
          let json = null;
          try {
            json = JSON.parse(await res.text());
          } catch {}
          return { ok: res.ok, status: res.status, json };
        } catch {
          return { ok: false, status: 0, error: "échec réseau vers Graph" };
        }
      };
      let r = await call(api);
      // Jeton refusé avant son échéance (révocation) : renouvelé une fois.
      if (token && r.status === 401) {
        const renewed = await msal.token(GRAPH, "Files.ReadWrite", { force: true });
        if (renewed.token) {
          token = renewed.token;
          r = await call(api);
        }
      }
      if (r && (r.status === 403 || r.status === 404)) r = await call(itemOf(s || u), { Prefer: "redeemSharingLinkIfNecessary" });
      if (!r || !r.ok) {
        const status = (r && r.status) || 0;
        if (status === 401 && !show) return { ok: false, reason: "no_auth", error: "autorisation Graph expirée" };
        return { ok: false, status, error: status === 401 || status === 403 ? "accès au fichier refusé" : status === 404 ? "fichier introuvable" : (r && r.error) || `Graph ${status}` };
      }
      const item = r.json || {};
      const link = String(item["@microsoft.graph.downloadUrl"] || "");
      let dl;
      try {
        dl = new URL(link);
      } catch {
        return { ok: false, error: "pas de lien de téléchargement" };
      }
      if (dl.protocol !== "https:" || !FILE_HOSTS.test(dl.hostname)) return { ok: false, error: "lien de téléchargement inattendu" };
      return { ok: true, name: String(item.name || ""), size: Number(item.size) || 0, mime: String((item.file && item.file.mimeType) || ""), url: dl.toString() };
    },
    // deep : Teams ne dessine que le début de la liste. On la fait défiler jusqu'en bas
    // pour charger la suite, en cumulant ce qui passe, puis on revient où elle était.
    list: async ({ deep } = {}) => {
      const box = deep ? railScroller() : null;
      if (!box) return railItems();
      const seen = new Map();
      const add = () => railItems().forEach((it) => seen.has(it.id || it.label) || seen.set(it.id || it.label, it));
      const top = box.scrollTop;
      const end = Date.now() + 12000;
      add();
      for (let still = 0; still < 3 && Date.now() < end && !late(); ) {
        const before = `${seen.size}/${box.scrollHeight}/${box.scrollTop}`;
        box.scrollTop += Math.max(200, box.clientHeight * 0.8);
        await sleep(300);
        add();
        still = before === `${seen.size}/${box.scrollHeight}/${box.scrollTop}` ? still + 1 : 0;
      }
      box.scrollTop = top;
      return Array.from(seen.values());
    },
    open: async ({ name, id }) => {
      if (!id && isOpen(name)) return { ok: true, title: document.title };
      const item = await findOpenItem(name, id);
      if (!item) return { ok: false, title: document.title, error: `« ${name} » absente de la liste (${items().length} éléments)` };
      const target = id && item.querySelector(`#${CSS.escape(`title-chat-list-item_${id}`)}`);
      const expected = flat(target?.textContent) || name;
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
        if (late()) break;
        act();
        if (await waitFor(() => isOpen(expected), 1800)) return { ok: true, title: document.title, id };
        // Titre différent de la ligne : l'id des messages affichés dit si c'est le bon fil.
        // `titled` : ce titre ne vaut que pour la fenêtre, ce n'est pas le nom du groupe.
        if (await showsThread(id)) return { ok: true, title: document.title, id, titled: true };
      }
      return {
        ok: false,
        title: document.title,
        error: `clic sans effet sur « ${label(item).split(" ").slice(0, 4).join(" ")} », Teams affiche « ${titleName() || document.title} »`,
      };
    },
    // Nouvelle conversation privée : déjà dans la liste, on l'ouvre ; sinon « Nouvelle
    // conversation », le nom dans le champ « À », la seule personne de ce nom proposée.
    // Réussi seulement si le titre de Teams affiche ce nom : jamais de conversation devinée.
    newchat: async ({ name }) => {
      if (isOpen(name)) return { ok: true, title: document.title };
      if (findItem(name)) return ops.open({ name });
      const button = Array.from(document.querySelectorAll(NEW_CHAT)).find(visible);
      if (!button) return { ok: false, title: document.title, error: "bouton « Nouvelle conversation » introuvable dans Teams" };
      // La conversation affichée avant : rouverte si on n'aboutit pas, pour ne pas laisser
      // Teams sur un brouillon « Nouveau message » vide.
      const before = titleName();
      button.click();
      // Jamais le champ de recherche du haut, qui est lui aussi une liste déroulante.
      const field = () => Array.from(document.querySelectorAll(TO_FIELD)).find((el) => visible(el) && !el.matches(SEARCH_INPUT));
      const giveUp = async (error) => {
        const el = field();
        el?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
        if (before && !isOpen(before) && findItem(before)) await ops.open({ name: before });
        return { ok: false, title: document.title, error };
      };
      if (!seen("people_picker", await waitFor(() => field(), 4000))) return giveUp("champ « À » introuvable");
      // Teams place lui-même le focus à l'ouverture de « Nouveau message » (parfois dans la
      // zone de saisie, un instant après) : le champ « À » doit l'avoir au moment de taper,
      // sinon le nom partirait ailleurs. Jamais de frappe hors de ce champ.
      await sleep(300);
      const focused = await waitFor(() => {
        const el = field();
        if (el && document.activeElement !== el) el.focus();
        return Boolean(el) && document.activeElement === el;
      }, 2000);
      if (!focused) return giveUp(`le champ « À » ne prend pas le focus (focus sur ${describe(document.activeElement)})`);
      // Teams ne propose des personnes que sur une vraie frappe (comme pour les mentions) :
      // l'application tape le nom. Sans elle, le setter natif du champ React, en repli.
      try {
        await typeTrusted(name);
      } catch {
        const el = field();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, name);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
      // Relu à chaque fois : Teams peut remplacer le champ pendant la frappe.
      if (!(await waitFor(() => norm(field()?.value) === norm(name), 4000))) {
        const el = field();
        const got = el ? `${(el.value || "").length} caractère(s) sur ${name.length}` : "champ disparu";
        return giveUp(`nom non saisi dans le champ « À » (${got}, focus sur ${describe(document.activeElement)})`);
      }
      const input = field();
      const cancel = () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      const n = norm(name);
      // Les suggestions de CE champ (sa liste, aria-controls), jamais celles de la recherche.
      const options = () => {
        const own = document.getElementById(input.getAttribute("aria-controls") || "");
        return own ? Array.from(own.querySelectorAll('[role="option"]')) : Array.from(document.querySelectorAll(LM.people_list));
      };
      // Une suggestion se lit « Nom, Service » (« Nom (Vous), Service » pour soi-même) :
      // le nom est ce qui précède la virgule.
      const matches = () =>
        options()
          .filter(visible)
          .filter((o) => {
            const l = norm(label(o));
            const who = l.split(",")[0].replace(/\s*\((vous|you|moi)\)\s*$/, "").trim();
            return who === n || l === n || l.startsWith(n + " ");
          });
      seen("people_list", await waitFor(() => options().some(visible), 6000));
      await waitFor(() => matches().length > 0, 2000);
      const found = matches();
      if (found.length !== 1) {
        return giveUp(found.length ? `${found.length} personnes nommées « ${name} » dans Teams` : `« ${name} » introuvable dans Teams`);
      }
      found[0].click();
      if (await waitFor(() => isOpen(name), 6000)) return { ok: true, title: document.title };
      cancel();
      return { ok: false, title: document.title, error: `Teams affiche « ${titleName() || document.title} »` };
    },
    // Recherche native de Teams (tout l'historique) : la requête dans le champ du haut,
    // l'onglet Messages, les cartes lues, puis retour à Conversation, où Teams rouvre la
    // conversation affichée avant. Rien n'est saisi ailleurs que dans le champ de recherche.
    search: async ({ query, limit = 25 }) => {
      const input = Array.from(document.querySelectorAll(SEARCH_INPUT)).find(visible);
      if (!input) return { ok: false, error: "champ de recherche de Teams introuvable" };
      const back = async () => {
        const chat = Array.from(document.querySelectorAll(CHAT_APP)).find(visible);
        if (chat && !rail()) {
          chat.click();
          await waitFor(() => rail(), 8000);
        }
      };
      try {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(300);
        const form = input.closest("form");
        if (form?.requestSubmit) form.requestSubmit();
        else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
        const tab = () => document.querySelector('[data-tid="messages-tab"]');
        if (!seen("search_tab", await waitFor(tab, 10000))) return { ok: false, error: "page de résultats de Teams non affichée" };
        tab().click();
        await waitFor(() => tab()?.getAttribute("aria-selected") === "true", 3000);
        // Les cartes arrivent par lots : la première, puis on attend qu'il n'en arrive plus.
        // Sans aucun résultat, Teams n'affiche aucune carte : on s'arrête au délai.
        // Une page que Chromium croit cachée ne dessine pas ses résultats : ne pas le
        // confondre avec « aucun résultat » (la fenêtre de Trame est garée hors écran, visible).
        if (!(await waitFor(() => searchCards().length > 0, 10000)) && document.visibilityState !== "visible") {
          return { ok: false, error: "la page Teams est en arrière-plan, Teams n'affiche pas ses résultats" };
        }
        let count = -1;
        for (let still = 0, end = Date.now() + 10000; still < 3 && Date.now() < end && !late(); ) {
          await sleep(500);
          const n = searchCards().length;
          still = n === count ? still + 1 : 0;
          count = n;
        }
        // Teams dessine parfois deux fois la même carte.
        // (Pas « seen » : ce nom est celui du relevé des repères, utilisé plus haut dans ce bloc.)
        const dedup = new Set();
        const results = searchCards()
          .map(readCard)
          .filter((r) => {
            const key = `${r.conversation}|${r.sender}|${r.at}|${r.text}`;
            if (!r.text || dedup.has(key)) return false;
            dedup.add(key);
            return true;
          })
          .slice(0, limit);
        return { ok: true, results };
      } finally {
        await back();
      }
    },
    // Marquer comme lu, sans ouvrir la conversation : menu contextuel de la ligne,
    // entrée « Marquer comme lu ». Cette entrée bascule lu / non lu : on ne clique que
    // si la ligne est non lue ET que l'entrée dit bien « lu », sinon on referme le menu.
    markread: async ({ name }) => {
      const item = findItem(name);
      if (!item || item.querySelector('[role="treeitem"]')) return { ok: false, error: `« ${name} » absente de la liste` };
      const unread = () => Boolean(item.isConnected && item.querySelector(UNREAD));
      if (!unread()) return { ok: true, already: true };
      const r = item.getBoundingClientRect();
      item.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, view: window, button: 2, clientX: r.x + 20, clientY: r.y + 10 })
      );
      const entry = () => document.querySelector(`[role="menu"] ${READ_ENTRY}`);
      const close = () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      if (!seen("read_entry", await waitFor(entry, 2000))) {
        close();
        return { ok: false, error: "entrée « Marquer comme lu » introuvable" };
      }
      const text = label(entry());
      if (!/^(marquer comme lu|mark as read)$/i.test(text)) {
        close();
        return { ok: false, error: `entrée inattendue « ${text} »` };
      }
      entry().click();
      if (await waitFor(() => !unread(), 3000)) return { ok: true };
      return { ok: false, error: "toujours non lue après le clic" };
    },
    // Favori Teams : « Déplacer vers la section › Favoris » pour l'ajouter, « Supprimer de la
    // section » pour le retirer, depuis le menu contextuel de la ligne. Réussi seulement si
    // la ligne est ensuite (ou n'est plus) dans le dossier Favoris.
    favorite: async ({ name, favorite }) => {
      const want = Boolean(favorite);
      const row = () => {
        const el = findItem(name);
        return el && !el.querySelector('[role="treeitem"]') ? el : null;
      };
      if (!row()) return { ok: false, error: `« ${name} » absente de la liste` };
      if (inFavorites(row()) === want) return { ok: true, already: true };
      const close = () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      const fail = (error) => {
        close();
        close();
        return { ok: false, error };
      };
      const item = row();
      item.scrollIntoView({ block: "nearest" });
      const r = item.getBoundingClientRect();
      item.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, view: window, button: 2, clientX: r.x + 20, clientY: r.y + 10 })
      );
      const inMenu = (sel) => Array.from(document.querySelectorAll(`[role="menu"] :is(${sel})`)).find(visible) || null;
      if (want) {
        if (!seen("fav_move", await waitFor(() => inMenu(LM.fav_move), 2000))) return fail("entrée « Déplacer vers la section » introuvable");
        const folder = norm(favFolderName());
        if (!folder) return fail("section Favoris absente de la liste Teams");
        const move = inMenu(LM.fav_move);
        const section = () => Array.from(document.querySelectorAll(`[role="menu"] :is(${LM.fav_section})`)).find((el) => norm(label(el)) === folder) || null;
        // Le sous-menu s'ouvre au survol ou au clic, selon la version de Teams.
        for (const act of [
          () => move.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, view: window })),
          () => move.click(),
          () => move.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", keyCode: 39, bubbles: true })),
        ]) {
          if (section()) break;
          act();
          await waitFor(section, 1200);
        }
        if (!seen("fav_section", section())) return fail(`entrée « ${favFolderName()} » introuvable dans « Déplacer vers la section »`);
        section().click();
      } else {
        if (!seen("fav_remove", await waitFor(() => inMenu(LM.fav_remove), 2000))) return fail("entrée « Supprimer de la section » introuvable");
        inMenu(LM.fav_remove).click();
      }
      if (await waitFor(() => Boolean(row()) && inFavorites(row()) === want, 4000)) return { ok: true };
      return { ok: false, error: want ? "toujours hors des Favoris après le clic" : "toujours dans les Favoris après le clic" };
    },
    // Teams ne dessine que les derniers messages, et retire du DOM ceux qui sortent de
    // l'écran. Pour remonter plus loin, on fait défiler le fil vers le haut en cumulant
    // ce qui passe, jusqu'à `last` messages ou le début de la conversation, puis on
    // revient en bas. `top` : le début de la conversation a été atteint. Avec `since`
    // (epoch ms), on remonte jusqu'au premier message plus ancien que cette date et l'on
    // ne garde que les plus récents : un message sans date lisible est conservé.
    read: async ({ last = 30, since = null }) => {
      const snap = () =>
        Array.from(document.querySelectorAll(MSGS)).map((el) => {
          const { text: body, links, cards, quote, forward, mentions } = partsOf(el);
          const time = el.querySelector("time");
          const at = time?.innerText?.trim() || time?.getAttribute("datetime") || "";
          const ts = Date.parse(time?.getAttribute("datetime") || "");
          const files = filesOf(el);
          const text = withoutFileNames(body, files);
          const images = imagesOf(el).length;
          const id = el.querySelector('[id^="content-"]')?.id || el.getAttribute("data-mid") || el.id || "";
          return {
            key: id || `${time?.getAttribute("datetime") || at}|${text.slice(0, 80)}|${files.map((f) => f.name).join("|")}`,
            who: el.querySelector('[data-tid="message-author-name"]')?.innerText?.trim() || "",
            text,
            at,
            mid: msgId(el),
            status: statusOf(el),
            reactions: myReactions(el),
            files,
            images,
            links,
            cards,
            quote,
            forward,
            mentions,
            edited: Boolean(el.querySelector('[data-tid*="edited" i]')),
            ts: Number.isNaN(ts) ? null : ts,
          };
        })
        // Teams intercale des éléments vides (avatar seul) : sans texte, fichier ni image,
        // ils se ressembleraient tous et fausseraient la fusion.
        .filter((m) => m.text || m.files.length || m.images || m.cards.length);
      const box = (() => {
        for (let el = document.querySelector(MSGS); el && el !== document.body; el = el.parentElement) {
          if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
        }
        return null;
      })();
      // Plus ancien message daté déjà lu : au-delà de `since`, inutile de remonter.
      const pastSince = (acc) => since != null && acc.some((m) => m.ts != null && m.ts < since);
      const { acc, top } = await climb(box, snap, (acc) => acc.length >= last || pastSince(acc), late);
      // L'auteur n'est affiché qu'en tête d'une suite de messages : on le reporte.
      let sender = "";
      const out = [];
      for (const m of acc) {
        if (m.who) sender = m.who;
        if (since != null && m.ts != null && m.ts < since) continue;
        out.push({ sender, text: m.text, at: m.at, id: m.mid, status: m.status, reactions: m.reactions, files: m.files, key: m.key, images: m.images, links: m.links, cards: m.cards, quote: m.quote, forward: m.forward, mentions: m.mentions, edited: m.edited });
      }
      const shown = out.slice(-last);
      await thumbnails(shown);
      return { messages: shown.map(({ key, ...m }) => m), top, meeting: meetingInfo() };
    },
    type: async ({ name, text, send, quote, mentions, files }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      let box = editor();
      if (!box) return { ok: false, error: "zone de saisie introuvable" };
      if (occupied(box)) return notEmpty(box);
      const withFiles = Array.isArray(files) && files.length > 0;
      const withMentions = Boolean(mentions?.length);
      const parts = withMentions ? splitMentions(text, mentions) : [];
      if (withFiles && !send) return { ok: false, error: "pièce jointe sans envoi refusée" };
      let attaching = false;
      const fail = async (error) => {
        if (isOpen(name)) {
          if (quote) unquote(box);
          clear(box);
          if (attaching) await dropLateAttachments(box);
        }
        return { ok: false, error };
      };
      if (quote) {
        const why = await quoteMessage(quote, box);
        if (why) return fail(why);
        if (!isOpen(name)) return fail("conversation changée pendant la citation");
        box = editor() || box;
      }
      let joined = "";
      if (withFiles) {
        attaching = true;
        const got = await attach(box, files, mentions?.length);
        if (isOpen(name)) box = editor() || box;
        if (!got) return fail("Teams n'a pas pris la pièce jointe (menu Joindre, champ fichier, dépôt et collage essayés)");
        if (got.error) return fail(`pièce jointe : ${got.error}`);
        joined = `, pièce jointe : ${got.how}`;
        if (!isOpen(name)) return fail("conversation changée pendant l'ajout de la pièce jointe");
      }
      let displayed = text;
      let mentionCount;
      let how;
      if (withMentions) {
        const inserted = await insertWithMentions(box, name, parts);
        if (inserted.error) return fail(inserted.error);
        ({ displayed, count: mentionCount } = inserted);
        // Un essai de saisie raté peut vider la zone et effacer les mentions précédentes.
        if (mentionsIn(box) !== mentionCount) return fail("mentions perdues pendant la saisie");
        how = "mentions";
      } else {
        how = text ? await insert(box, text) : "aucun texte";
        if (!how) return fail(`texte non inséré (focus : ${document.hasFocus() ? "oui" : "non"})`);
        if (how === "code") displayed = shownOf(text);
      }
      if (!send) return { ok: true };
      // Teams active Envoyer une fois le texte pris en compte : lui laisser le temps.
      await waitFor(sendReady, 1500);
      if (!isOpen(name)) return fail("conversation changée avant l'envoi");
      if (late()) return fail("délai dépassé avant l'envoi");
      if (withMentions) {
        if (editor() !== box || mentionsIn(box) !== mentionCount) return fail("mentions perdues avant l'envoi");
        if (!sendReady()) return fail("Envoyer reste inactif");
      }
      const fresh = newMessages();
      const names = withFiles ? files.map((f) => f.name) : [];
      const proof = () => fresh().flatMap((el) => {
        const seen = partsOf(el);
        if (flat(withFiles ? withoutFileNames(seen.text, filesOf(el)) : seen.text) !== flat(displayed)) return [];
        const quotedText = flat(seen.quote?.text).replace(/…$/, "");
        if (quote && (!seen.quote || (quote.text && (!quotedText || !flat(quote.text).startsWith(quotedText))) ||
            (quote.sender && norm(quote.sender) !== norm(seen.quote.sender)))) return [];
        if (withMentions && !mentions.every((name) => seen.mentions.some((value) => norm(value) === norm(name)))) return [];
        return [messageFiles.missing(names, [el])];
      });
      const btn = sendButton();
      const via = sendReady() ? "bouton" : "Entrée";
      if (via === "bouton") btn.click();
      else box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      const trace = `saisie : ${how}${joined}, envoi : ${via}`;
      // Envoyé seulement si le message apparaît dans la conversation : une zone de saisie
      // vidée ne prouve rien (page gelée, éditeur réinitialisé).
      const shown = await waitFor(() => isOpen(name) && proof().some((missing) => !missing.length), withFiles ? 15000 : 6000);
      if (shown) return { ok: true };
      if (withFiles && isOpen(name)) {
        // Le message est là : ses fichiers doivent l'être aussi, sinon pas de « envoyé ».
        const [missing] = proof().sort((a, b) => a.length - b.length);
        if (missing?.length) {
          return { ok: false, uncertain: true, error: `message visible, pièce jointe non visible (${missing.join(", ")}) : vérifie dans Teams (${trace})` };
        }
      }
      if (isOpen(name) && !(withFiles && withMentions) && (box.innerText.trim() || modelText(box)))
        return fail(`envoi refusé par Teams (${trace})`);
      return { ok: false, uncertain: true, error: `message non visible dans la conversation, vérifie dans Teams (${trace})` };
    },
    react: async ({ name, message, reaction, remove }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      if (!REACTION_NAMES[reaction]) return { ok: false, error: "cette réaction n'est pas dans la barre de Teams : elle passe seulement par le service de chat" };
      const off = remove === true;
      const found = await lookup(message);
      if (!found) return { ok: false, error: "message introuvable ou différent de celui choisi" };
      // Le bouton de Teams bascule : on ne clique que si la réaction n'est pas déjà dans l'état voulu.
      if (myReactions(found.el).includes(reaction) !== off) return { ok: true, already: true };
      const btn = await barAction(found.el, `message-actions-${reaction}`, (l) => reactionOf(l) === reaction);
      if (!btn) return { ok: false, error: "bouton de réaction introuvable sur ce message" };
      if (!isOpen(name)) return { ok: false, error: "conversation changée avant la réaction" };
      if (late()) return { ok: false, error: "délai dépassé avant la réaction" };
      press(btn);
      unhover();
      // Posée (ou retirée) seulement si Teams l'affiche (ou ne l'affiche plus) sous le message.
      const shown = await waitFor(() => {
        const again = findMessage(message);
        return Boolean(again && myReactions(again.el).includes(reaction) !== off);
      }, 5000);
      toBottom();
      if (shown) return { ok: true };
      return { ok: false, uncertain: true, error: off ? "réaction toujours visible sous le message, vérifie dans Teams" : "réaction non visible sous le message, vérifie dans Teams" };
    },
    // Réaction 🤖 sur le dernier message de la conversation (best-effort). Nommée à part :
    // une seconde clé « react » écrasait la réaction précise ci-dessus.
    reactlast: async ({ name }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      const msgs = document.querySelectorAll(MSGS);
      const last = msgs[msgs.length - 1];
      if (!last) return { ok: false, error: "aucun message" };
      last.scrollIntoView({ block: "nearest" });
      await sleep(100);
      const rect = last.getBoundingClientRect();
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const hoverOpts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      for (const type of ["pointerenter", "pointerover", "pointermove", "mouseenter", "mouseover", "mousemove"]) {
        const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
        last.dispatchEvent(new Ctor(type, { ...hoverOpts, isPrimary: true }));
      }
      const moreBtn = await waitFor(() => {
        for (const sel of [
          'button[data-tid="reactions-add-emoji"]',
          'button[data-tid="message-actions-reaction-more"]',
          'button[aria-label*="Plus de" i][aria-label*="action" i]',
          'button[aria-label*="more" i][aria-label*="reaction" i]',
          'button[aria-label*="reaction" i]',
          'button[aria-label*="emoji" i]:not([data-tid*="send"])',
        ]) {
          const btn = document.querySelector(sel);
          if (btn && visible(btn)) return btn;
        }
        for (const tb of document.querySelectorAll('[role="toolbar"], [data-tid*="message-action"], [data-tid*="hover-menu"]')) {
          if (!visible(tb)) continue;
          const btns = Array.from(tb.querySelectorAll("button")).filter(visible);
          const hit = btns.find((b) => /emoji|réaction|reaction|smiley/i.test(b.getAttribute("aria-label") || ""));
          if (hit) return hit;
        }
        return null;
      }, 3000);
      if (!moreBtn) return { ok: false, error: "bouton de réaction introuvable" };
      moreBtn.click();
      await sleep(200);
      const search = await waitFor(() => {
        for (const sel of [
          'input[data-tid="emoji-search"]',
          'input[aria-label*="emoji" i]',
          'input[aria-label*="Rechercher" i]',
          'input[aria-label*="Search" i]',
          'input[placeholder*="emoji" i]',
          'input[type="search"]',
          '[role="dialog"] input, [role="menu"] input',
        ]) {
          for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
        }
        return null;
      }, 3000);
      if (!search) return { ok: false, error: "recherche d'emoji introuvable" };
      search.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
                  || Object.getOwnPropertyDescriptor(HTMLElement.prototype, "value")?.set;
      if (setter) setter.call(search, "robot");
      else search.value = "robot";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      search.dispatchEvent(new Event("change", { bubbles: true }));
      // Seulement un emoji NOMMÉ robot : le premier bouton de la grille était 😆 (vu en direct).
      const named = (el) => /robot/i.test(`${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`);
      const robot = await waitFor(() => {
        for (const el of document.querySelectorAll('button, [role="option"], [role="gridcell"]')) {
          if (visible(el) && named(el)) return el.closest("button") || el;
        }
        return null;
      }, 3000);
      if (!robot) {
        escape();
        return { ok: false, error: "emoji robot introuvable dans le sélecteur de Teams" };
      }
      robot.click();
      return { ok: true };
    },
    // Supprime un de TES messages : retrouvé par son id, son auteur et son texte,
    // « Modifier » présent dans sa barre (message à toi), puis « … » → « Supprimer » et la
    // confirmation de Teams si elle s'affiche. Fait seulement quand Teams le montre supprimé.
    delete: async ({ name, message }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      const found = await lookup(message);
      if (!found || !found.id) return { ok: false, error: "message introuvable ou différent de celui choisi : rien n'a été supprimé" };
      // Ceinture avant un geste irréversible : l'id demandé, s'il est connu, est celui trouvé.
      if (SERVER_ID.test(message.id || "") && found.id !== message.id) {
        unhover();
        toBottom();
        return { ok: false, error: "message introuvable ou différent de celui choisi : rien n'a été supprimé" };
      }
      if (messageRevision(found.text) !== messageRevision(message.text))
        return { ok: false, error: "Ce message a changé dans Teams. Recharge la conversation." };
      if (isDeleted(found.el)) return { ok: false, error: "message déjà supprimé" };
      const fail = (error) => {
        escape();
        unhover();
        toBottom();
        return { ok: false, error };
      };
      const edit = await barAction(found.el, "message-actions-edit", isEdit);
      if (!edit) return fail("ce message n'est pas à toi (pas de « Modifier » dans Teams) : rien n'a été supprimé");
      const more = await barAction(found.el, "message-actions-more", () => false);
      if (!more) return fail("menu « Autres options » introuvable sur ce message");
      more.click();
      let entry = null;
      if (!seen("delete_entry", await waitFor(() => (entry = deleteEntry()), 1500))) return fail("« Supprimer » introuvable dans le menu du message");
      // Rien n'a bougé entre-temps : même conversation, même message sous la souris.
      if (!isOpen(name)) return fail("conversation changée avant la suppression");
      const again = findMessage(message);
      if (!again || again.id !== found.id || messageRevision(again.text) !== messageRevision(message.text)) return fail("message changé avant la suppression");
      if (late()) return fail("délai dépassé avant la suppression");
      press(entry);
      const mid = found.id;
      const done = () => isOpen(name) && isDeleted(byId(mid));
      // Teams demande parfois confirmation : on clique son « Supprimer », pour ce seul message.
      await waitFor(() => done() || Boolean(confirmDelete()), 2500);
      const ok = confirmDelete();
      if (ok && !done() && isOpen(name) && !late()) press(ok);
      const shown = await waitFor(done, 6000);
      unhover();
      toBottom();
      return shown ? { ok: true } : { ok: false, uncertain: true, error: "message non affiché comme supprimé, vérifie dans Teams" };
    },
    // Modifie le texte dans l'éditeur du message. Une citation visible est aussi vérifiée
    // après l'enregistrement, qu'elle soit dans le modèle de l'éditeur ou à côté.
    edit: async ({ name, message, text }) => {
      const want = messageRevision(text);
      if (!want) return { ok: false, error: "message vide : rien n'a été modifié" };
      if (want.length > 28000) return { ok: false, error: "message trop long : rien n'a été modifié" };
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      const found = await lookup(message);
      if (!found || !found.id || (SERVER_ID.test(message.id || "") && found.id !== message.id))
        return { ok: false, error: "message introuvable ou différent de celui choisi : rien n'a été modifié" };
      const fail = (error) => {
        escape();
        unhover();
        toBottom();
        return { ok: false, error };
      };
      const original = partsOf(found.el);
      if (messageRevision(original.text) !== messageRevision(message.text))
        return fail("Ce message a changé dans Teams. Recharge la conversation.");
      if (isDeleted(found.el)) return fail("message supprimé : rien n'a été modifié");
      if (original.forward || original.mentions.length || original.cards.length || filesOf(found.el).length || imagesOf(found.el).length ||
          found.el.querySelector('[itemtype*="Mention" i]'))
        return fail("message transféré, avec mention, carte ou pièce jointe : modifie-le dans Teams");
      const quoteSel = `${QUOTE_SEL}, [itemtype*="schema.skype.com/Reply" i]`;
      const quoteError = "citation non reconnue dans l’éditeur : modifie le message dans Teams";
      if (!original.quote && found.el.querySelector(quoteSel)) return fail(quoteError);
      // Sans l'id : le bloc Reply de l'éditeur le porte, la carte affichée dans le fil non.
      const quoteKey = (q) => JSON.stringify(q && [q.sender, q.at, q.text]);
      const sameQuote = (q) => quoteKey(q) === quoteKey(original.quote);
      const btn = await barAction(found.el, "message-actions-edit", isEdit);
      if (!btn) return fail("ce message n'est pas à toi (pas de « Modifier » dans Teams) : rien n'a été modifié");
      if (!isOpen(name)) return fail("conversation changée avant la modification");
      if (late()) return fail("délai dépassé avant la modification");
      const again = findMessage(message);
      if (!again || again.id !== found.id || messageRevision(again.text) !== messageRevision(message.text))
        return fail("Ce message a changé dans Teams. Recharge la conversation.");
      const mid = found.id;
      press(btn);
      const box = () => {
        const el = byId(mid);
        return (el && Array.from(el.querySelectorAll('[contenteditable="true"]')).find(visible)) || null;
      };
      let ed = null;
      if (!(await waitFor(() => (ed = box()), 3000))) return fail("éditeur de modification introuvable");
      const html = want.split("\n").map((line) => `<p>${esc(line) || "&nbsp;"}</p>`).join("");
      const expected = messageParts(chatMessage.parseHtml(html)).text;
      const model = cke(ed);
      if (ed.querySelector(quoteSel)) {
        try {
          const quote = model && chatMessage.quoteSource(model.getData());
          if (!original.quote || !quote) return fail(quoteError);
          model.setData(quote + html);
          if (chatMessage.quoteSource(model.getData()) !== quote) return fail(quoteError);
        } catch {
          return fail(quoteError);
        }
      } else {
        clear(ed);
        if (!(await insert(ed, want))) return fail("texte non saisi dans l’éditeur de Teams");
      }
      const active = byId(mid);
      if (!isOpen(name) || late() || !active?.contains(ed)) return fail("éditeur changé avant l’enregistrement");
      const editorParts = messageParts(ed);
      if (messageRevision(editorParts.text) !== expected) return fail("texte différent dans l’éditeur de Teams");
      if (original.quote && !sameQuote(editorParts.quote || messageParts(active).quote)) return fail(quoteError);
      const done = Array.from(active.querySelectorAll(ACTIONABLE)).find(
        (b) => visible(b) && /^(done|termine|enregistrer|save)\b/.test(norm(label(b) || b.getAttribute("title") || ""))
      );
      if (done) press(done);
      else ed.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      const shown = await waitFor(() => {
        const el = byId(mid);
        if (!isOpen(name) || !el || box()) return false;
        const shown = partsOf(el);
        return shown.text === expected && sameQuote(shown.quote);
      }, 6000);
      unhover();
      toBottom();
      return shown ? { ok: true } : { ok: false, uncertain: true, error: "nouveau texte non affiché dans Teams, vérifie avant de recommencer" };
    },
    // Sa photo de profil, celle du bouton du profil (en haut à droite) : redessinée en
    // 96 px. Sans photo, Teams met des initiales sans <img> : rien à renvoyer.
    myphoto: async () => {
      const trigger = document.querySelector(ME);
      if (!trigger) return { ok: false, error: "bouton du profil introuvable dans Teams" };
      return { ok: true, photo: await photoOf(trigger.querySelector("img"), 96, 3000) };
    },
    // Les photos des personnes, lues sur l'avatar de chaque ligne de la liste : une seule
    // <img> (une conversation de groupe en montre plusieurs, ou aucune). Redessinées en
    // 64 px. known : identifiants déjà lus, sautés. Seules les lignes dessinées comptent :
    // le moteur garde les photos déjà lues des autres.
    photos: async ({ known = [] } = {}) => {
      const skip = new Set(known);
      const out = [];
      for (const el of items()) {
        if (isFolder(el) || out.length >= 120) continue;
        const id = el.querySelector('[id*="19:"]')?.id || (el.id && el.id.includes("19:") ? el.id : "");
        if (!id || skip.has(id)) continue;
        const imgs = el.querySelectorAll("img");
        if (imgs.length !== 1) continue;
        const photo = await photoOf(imgs[0], 64, 500);
        if (photo) out.push({ id, label: label(el), photo });
      }
      return { ok: true, photos: out };
    },
    mystatus: async ({ message } = {}) => {
      if (!document.querySelector(ME)) return { ok: false, error: "bouton du profil introuvable dans Teams" };
      if (!message) return { ok: true, labels: myLabels() };
      try {
        const note = await readNote();
        if (note === null) return { ok: false, error: "menu du profil non ouvert", labels: myLabels() };
        return { ok: true, labels: myLabels(), message: note };
      } finally {
        await closeMeMenu();
      }
    },
    // Un statut du menu de Teams. Rien n'est saisi : deux clics (« Modifier l'état », le
    // choix), puis on attend que le bouton du profil change ; le moteur compare.
    // Un statut pour une durée : « Modifier l'état », « Durée », puis dans ce panneau la
    // liste « Statut » et la liste « Rétablir le statut après », chacune vérifiée par son
    // libellé avant « Terminé ». Au moindre doute, « Précédent » : rien n'est changé.
    // « custom » : jusqu'à date (AAAA-MM-JJ) et time (HH:MM, heure locale), saisis puis
    // relus dans le panneau. dry : essai à blanc, tout est rempli et vérifié, puis
    // « Précédent » au lieu de « Terminé ».
    setstatusfor: async ({ choice, duration, date, time, dry }) => {
      const index = STATUS_ORDER.indexOf(choice);
      const d = DURATION_ORDER.indexOf(duration);
      if (index < 0 || d < 0) return { ok: false, error: "statut ou durée inconnus" };
      let day = null;
      let at = null;
      if (duration === "custom") {
        const [y, m, dd] = String(date || "").split("-").map(Number);
        const [hh, mm] = String(time || "").split(":").map(Number);
        at = new Date(y, m - 1, dd, hh, mm);
        if (Number.isNaN(at.getTime()) || at.getDate() !== dd || at.getHours() !== hh || at.getMinutes() !== mm)
          return { ok: false, error: "date ou heure de fin invalide" };
        if (at.getTime() <= Date.now()) return { ok: false, error: "heure de fin déjà passée" };
        day = new Date(y, m - 1, dd);
      }
      if (!document.querySelector(ME)) return { ok: false, error: "bouton du profil introuvable dans Teams" };
      const before = myLabels().join("|");
      const back = async (error) => {
        firstVisible(AVAIL_BACK)?.click();
        await sleep(300);
        return { ok: false, error };
      };
      // Choisit l'option n° i d'une liste du panneau, si son libellé est bien celui attendu.
      const pick = async (combo, i, expected) => {
        const options = () => Array.from(document.querySelectorAll('[role="option"]')).filter(visible);
        // Teams redessine le panneau après un choix : on attend que la liste précédente
        // soit refermée et que celle-ci soit là.
        await waitFor(() => !options().length && visible(document.getElementById(combo)), 3000);
        const box = document.getElementById(combo);
        if (!seen("duration_lists", box && visible(box))) return `liste « ${combo} » introuvable`;
        box.click();
        if (!(await waitFor(() => options().length > i, 2000))) return "choix absents de la liste de Teams";
        // La liste s'ouvre en glissant : un clic pendant l'animation referme tout le menu
        // (constaté quand la fenêtre de Teams n'a pas le focus).
        await sleep(400);
        const opt = options()[i];
        if (!expected.test(norm(label(opt)))) {
          box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
          return `choix inattendu « ${label(opt)} »`;
        }
        opt.click();
        if (!(await waitFor(() => expected.test(norm(label(document.getElementById(combo)))), 2000))) return "choix non pris en compte par Teams";
        return null;
      };
      // Le jour dans le calendrier (mois suivant / précédent jusqu'au bon), puis l'heure
      // dans la liste : l'option dont la valeur est exactement l'instant voulu. Les deux
      // sont relus dans le panneau ; sinon, la raison.
      const calendar = () =>
        Array.from(document.querySelectorAll('[role="dialog"]')).filter(visible).find((x) => x.querySelector('[role="grid"]')) || null;
      const isDay = (b) => {
        const [n, month, year] = (b.getAttribute("aria-label") || "").split(",").map((s) => s.trim());
        return Number(n) === day.getDate() && monthOf(month) === day.getMonth() && Number(year) === day.getFullYear();
      };
      const pickDay = async () => {
        if (!seen("expiry_date", await waitFor(() => firstVisible(AVAIL_DATE), 3000))) return "champ de date introuvable";
        if (firstVisible(AVAIL_DATE).value === day.toDateString()) return null;
        firstVisible(AVAIL_DATE).click();
        if (!(await waitFor(calendar, 2000))) return "calendrier de Teams non ouvert";
        await sleep(400);
        const target = day.getFullYear() * 12 + day.getMonth();
        for (let i = 0; i < 14; i++) {
          const cal = calendar();
          if (!cal) return "calendrier de Teams refermé";
          const btn = Array.from(cal.querySelectorAll('tr:not([aria-hidden="true"]) [role="gridcell"] button')).find(isDay);
          if (btn) {
            if (btn.disabled || btn.closest('[aria-disabled="true"]')) return "jour refusé par Teams";
            btn.click();
            break;
          }
          const head = cal.querySelector('[role="grid"]').getAttribute("aria-label") || "";
          const [month, year] = norm(head).split(",")[0].split(" ");
          const shown = Number(year) * 12 + monthOf(month);
          if (Number.isNaN(shown) || monthOf(month) < 0) return "mois du calendrier illisible";
          const nav = Array.from(cal.querySelectorAll("button[title]")).find((b) =>
            (target > shown ? /suivant|next/ : /precedent|previous/).test(norm(b.title))
          );
          if (!nav || nav.getAttribute("aria-disabled") === "true") return "mois hors du calendrier de Teams";
          nav.click();
          // Le calendrier glisse vers l'autre mois : son titre change tout de suite, mais un
          // clic pendant l'animation se perd.
          await waitFor(() => (calendar()?.querySelector('[role="grid"]')?.getAttribute("aria-label") || "") !== head, 1500);
          await sleep(700);
        }
        if (!(await waitFor(() => !calendar() && firstVisible(AVAIL_DATE)?.value === day.toDateString(), 2000)))
          return "jour non pris en compte par Teams";
        return null;
      };
      const pickTime = async () => {
        const list = () => firstVisible(AVAIL_TIME);
        const shows = () => Number(list()?.value) === at.getTime();
        if (!seen("expiry_time", await waitFor(list, 2000))) return "liste des heures introuvable";
        const opt = Array.from(list().options).find((o) => Number(o.value) === at.getTime());
        if (!opt) return `heure ${time} absente de la liste de Teams`;
        if (!shows()) {
          // Liste pilotée par React : la valeur passe par le setter natif, puis « change ».
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(list(), opt.value);
          list().dispatchEvent(new Event("change", { bubbles: true }));
        }
        await sleep(300);
        if (!(await waitFor(shows, 2000))) return "heure non prise en compte par Teams";
        return null;
      };
      const expiry = async () => {
        const why = (await pickDay()) || (await pickTime());
        if (why) return why;
        // Relecture des deux après coup : changer le jour redessine la liste des heures.
        await sleep(300);
        if (firstVisible(AVAIL_DATE)?.value !== day.toDateString() || Number(firstVisible(AVAIL_TIME)?.value) !== at.getTime())
          return "date ou heure de fin changée par Teams";
        return null;
      };
      try {
        if (!(await openMeMenu())) return { ok: false, error: "menu du profil non ouvert" };
        const durationEntry = () => firstVisible(DURATION_ENTRY);
        if (!durationEntry()) {
          const sub = firstVisible(STATUS_ENTRY);
          if (!seen("status_entry", sub)) return { ok: false, error: "entrée « Modifier l'état » introuvable dans le menu du profil" };
          sub.click();
          if (!seen("duration_entry", await waitFor(durationEntry, 3000))) return { ok: false, error: "entrée « Durée » absente du menu de Teams" };
        }
        durationEntry().click();
        if (!seen("duration_panel", await waitFor(() => firstVisible(AVAIL_DONE), 3000))) return { ok: false, error: "panneau « Durée » non ouvert" };
        const why =
          (await pick(AVAIL_STATUS, index, STATUS_WORDS[choice])) ||
          (await pick(AVAIL_AFTER, d, DURATION_WORDS[duration])) ||
          (day ? await expiry() : null);
        if (why) return back(why);
        if (late()) return back("commande expirée");
        const done = firstVisible(AVAIL_DONE);
        if (!done || done.disabled || done.getAttribute("aria-disabled") === "true") return back("bouton « Terminé » inactif");
        if (dry) {
          const shown = {
            status: label(document.getElementById(AVAIL_STATUS)),
            after: label(document.getElementById(AVAIL_AFTER)),
            date: firstVisible(AVAIL_DATE)?.value || "",
            time: firstVisible(AVAIL_TIME)?.selectedOptions[0]?.text || "",
          };
          await back("essai à blanc");
          return { ok: true, dry: true, shown, back: !firstVisible(AVAIL_DONE) };
        }
        done.click();
        await waitFor(() => !firstVisible(AVAIL_DONE), 4000);
        await waitFor(() => myLabels().join("|") !== before, 4000);
        await sleep(300);
      } finally {
        await closeMeMenu();
      }
      return { ok: true, labels: myLabels() };
    },
    setstatus: async ({ choice }) => {
      const tid = STATUS_TIDS[choice];
      if (!tid) return { ok: false, error: `statut inconnu : ${choice}` };
      if (!document.querySelector(ME)) return { ok: false, error: "bouton du profil introuvable dans Teams" };
      const before = myLabels().join("|");
      try {
        if (!(await openMeMenu())) return { ok: false, error: "menu du profil non ouvert" };
        const entry = () => firstVisible(`[data-tid="${tid}"]`);
        if (!entry()) {
          const sub = firstVisible(STATUS_ENTRY);
          if (!seen("status_entry", sub)) return { ok: false, error: "entrée « Modifier l'état » introuvable dans le menu du profil" };
          sub.click();
          if (!seen("status_choice", await waitFor(entry, 3000))) return { ok: false, error: "choix de statut absents du menu de Teams" };
        }
        if (late()) return { ok: false, error: "commande expirée" };
        entry().click();
        await waitFor(() => myLabels().join("|") !== before, 4000);
        await sleep(300);
      } finally {
        await closeMeMenu();
      }
      return { ok: true, labels: myLabels() };
    },
    // Message de statut : vide, le bouton « Supprimer » ; sinon « Modifier », le texte
    // dans l'éditeur du message, vérifié, puis « Terminé ». On relit ensuite ce que
    // Teams affiche. En cas de doute avant « Terminé », retour arrière sans enregistrer.
    setnote: async ({ text }) => {
      const want = flat(text);
      try {
        if (!(await openMeMenu())) return { ok: false, error: "menu du profil non ouvert" };
        await waitFor(() => document.querySelector(NOTE) || firstVisible(NOTE_EDIT), 1500);
        if (!want) {
          const clear = firstVisible(NOTE_CLEAR);
          if (clear) {
            clear.click();
            await waitFor(() => !noteText(), 3000);
          }
        } else {
          if (noteText() === want) return { ok: true, message: want };
          const edit = firstVisible(NOTE_EDIT);
          if (!seen("note_edit", edit)) return { ok: false, error: "bouton « Définir le message de statut » introuvable" };
          edit.click();
          const box = () => firstVisible(`${NOTE_PANEL} [contenteditable="true"]`);
          if (!(await waitFor(box, 3000))) return { ok: false, error: "zone du message de statut introuvable" };
          const back = async (error) => {
            firstVisible(NOTE_BACK)?.click();
            await sleep(300);
            return { ok: false, error };
          };
          const ed = cke(box());
          if (!ed) return back("éditeur du message de statut illisible");
          ed.setData("");
          typeInModel(box(), want);
          if (modelText(box()) !== want) return back("texte non saisi dans le message de statut");
          const done = firstVisible(NOTE_DONE);
          if (!done || done.disabled || done.getAttribute("aria-disabled") === "true") return back("bouton « Terminé » inactif");
          if (late()) return back("commande expirée");
          done.click();
          await waitFor(() => !firstVisible(NOTE_PANEL), 4000);
        }
        // Teams peut refermer le menu après « Terminé » : on le rouvre pour relire.
        const note = await readNote();
        if (note === null) return { ok: false, error: "message de statut non relu" };
        return { ok: true, message: note };
      } finally {
        await closeMeMenu();
      }
    },
    // Vider la zone de saisie de la conversation ouverte, à la demande explicite de
    // l'utilisateur : texte, pièces jointes en attente, éléments collés. Réussi seulement
    // quand la zone est vraiment vide.
    clearcompose: async ({ name }) => {
      if (!isOpen(name)) return { ok: false, error: "autre conversation ouverte" };
      const box = editor();
      if (!box) return { ok: false, error: "zone de saisie introuvable" };
      const empty = () => {
        const st = composeState(box);
        return !st.text && !st.files.length && !st.objects && !box.innerText.trim();
      };
      if (empty()) return { ok: true, already: true };
      // Le brouillon gardé par Teams (image collée…) est rejeté aussi : sinon il revient.
      await discardDraft();
      const end = Date.now() + 5000;
      while (Date.now() < end && !empty()) {
        clear(box);
        dropAttachments(box);
        await sleep(400);
      }
      if (empty()) return { ok: true };
      const st = composeState(box);
      return { ok: false, error: `zone de saisie toujours occupée (${[st.text && "texte", st.files.length && "pièce jointe", st.objects && "élément collé"].filter(Boolean).join(", ") || "inconnu"})` };
    },
    // Réunions de la conversation ouverte : une carte « récapitulatif » par occurrence
    // terminée (titre, date, et si une transcription y figure).
    recaps: () => ({ title: document.title, recaps: Array.from(document.querySelectorAll(RECAP_CARD)).map(recapInfo) }),
    // Transcription d'une occurrence : « Afficher le résumé » de sa carte, onglet
    // « Transcript », puis l'iframe SharePoint relit la liste (agent de frame plus haut).
    // On revient ensuite sur l'onglet Conversation. Rien n'est écrit ni démarré.
    transcript: async ({ mid, probe }) => {
      const want = String(mid);
      const findCard = () => Array.from(document.querySelectorAll(RECAP_CARD)).find((c) => recapInfo(c).mid === want) || null;
      let card = findCard() || (await waitFor(findCard, 6000));
      if (!card) {
        const box = msgScroller();
        if (box) {
          const end = Date.now() + 15000;
          for (let stalls = 0; Date.now() < end && !late(); ) {
            const height = box.scrollHeight;
            const count = document.querySelectorAll(MSGS).length;
            box.scrollTop = Math.min(200, height);
            await sleep(50);
            box.scrollTop = 0;
            const grew = await waitFor(
              () => Boolean(findCard()) || box.scrollHeight !== height || document.querySelectorAll(MSGS).length !== count,
              1500,
            );
            card = findCard();
            if (card) break;
            if (grew) stalls = 0;
            else if (++stalls >= 3) break;
          }
          if (!card) toBottom();
        }
      }
      if (!card) return { ok: false, reason: "not_found", error: "carte de la réunion absente de la conversation" };
      const info = recapInfo(card);
      if (!info.transcript && !probe) return { ok: false, reason: "none", ...info };
      const view = card.querySelector('[data-testid="meeting-recap-chiclet-view-recap-button"]');
      if (!view) return { ok: false, reason: "not_found", error: "bouton « Afficher le résumé » introuvable" };
      view.click();
      try {
        if (!(await waitFor(() => transcriptTab(), 15000))) return { ok: false, reason: "none", ...info, error: "pas d'onglet Transcript dans le récapitulatif" };
        transcriptTab().click();
        if (!(await waitFor(() => recapFrame()?.contentWindow, 20000))) return { ok: false, reason: "frame", ...info, error: "iframe de la transcription absente" };
        recapFrame().scrollIntoView({ block: "start" });
        const res = await askFrame(probe ? "probe" : "collect", Math.max(5000, (due() || Date.now() + 60000) - Date.now() - 3000));
        return { ...info, recap_when: recapWhen(), ...res };
      } finally {
        document.querySelector('[role="tab"][data-tid="tab-item-com.microsoft.chattabs.chat"]')?.click();
      }
    },
    diagnose: async () => {
      // Auto-test de signature : rejoue signée une sonde GET sûre vers un hôte REST. On ne
      // garde QUE le statut (jamais le corps) : 200 = la signature en page fonctionne, 401 =
      // non. Au plus une fois par minute, et seulement si une sonde a été observée.
      try {
        const url = apiCapture.safeProbe();
        if (url && (!lastSignTest || Date.now() - lastSignTest.at > 60000)) {
          const r = await ops.webfetch({ url, method: "GET", sign: true, json: false });
          // `source` : d'où venait le jeton rejoué (endpoint exact / hôte / aucun). Diagnostic.
          lastSignTest = { ok: Boolean(r && r.ok), status: (r && r.status) || 0, source: apiCapture.credsSource(url), at: Date.now() };
        }
      } catch (e) {
        lastSignTest = { error: String((e && e.message) || e), at: Date.now() };
      }
      // Auto-test du service de chat (statut, étape et région seulement ; jamais de corps).
      let chatTest = chatsvc.last();
      try {
        // Borné : diagnose répond en moins de 6 s même si le service de chat traîne.
        chatTest = (await Promise.race([chatsvc.selftest(), sleep(3500).then(() => null)])) || chatsvc.last();
      } catch {}
      let mailProbeResult = null;
      try {
        mailProbeResult = await Promise.race([mailProbe(), sleep(3000).then(() => null)]);
      } catch {}
      // Cache MSAL de la page, sans appel réseau : comptes et états seulement.
      let msalState = null;
      try {
        msalState = await Promise.race([msal.probe({ compact: true }), sleep(1500).then(() => null)]);
      } catch {}
      return {
      url: location.href,
      title: document.title,
      compose: (() => {
        const e = editor();
        if (!e) return null;
        const st = composeState(e);
        return { text: st.text, files: st.files.length, objects: st.objects };
      })(),
      title_conversation: titleName(),
      rail: Boolean(rail()),
      items: items().length,
      sample: items().slice(0, 6).map((el) => label(el).split(/\s+/).slice(0, 3).join(" ")),
      own_status: myLabels(),
      presence_sample: items().slice(0, 6).map((el) => presenceOf(el).filter((t) => t.split(" ").length <= 4)),
      editor: Boolean(editor()),
      editor_info: (() => {
        const e = editor();
        return e ? { tag: e.tagName, tid: e.getAttribute("data-tid") || "", role: e.getAttribute("role") || "", filled: Boolean(e.innerText.trim()) } : null;
      })(),
      textboxes: document.querySelectorAll('[contenteditable="true"]').length,
      has_focus: document.hasFocus(),
      visibility: document.visibilityState,
      send_button: Boolean(sendButton()),
      new_chat_button: Boolean(Array.from(document.querySelectorAll(NEW_CHAT)).find(visible)),
      send_ready: sendReady(),
      file_inputs: document.querySelectorAll('input[type="file"]').length,
      compose_root: Boolean(editor() && composeRoot(editor())),
      ckeditor: Boolean(editor() && cke(editor())),
      editor_model: (() => {
        const e = editor();
        const known = e ? modelText(e) : null;
        return known === null ? "illisible" : known ? "rempli" : "vide";
      })(),
      messages: document.querySelectorAll('[data-tid="chat-pane-item"], [role="main"] [role="list"] > [role="listitem"]').length,
      // API internes repérées (structure seule : ni jeton, ni paramètre, ni contenu).
      api_capture: apiCapture.summary(),
      // Empreinte du pont effectivement chargé (posée par l'hôte à l'injection) : permet de
      // voir si une page garde encore un ancien pont après une mise à jour.
      bridge: (typeof globalThis !== "undefined" && globalThis.__trameBridge) || null,
      // Auto-test de signature (statut seulement, jamais de corps) : 200 ⇒ la page signe bien.
      sign_selftest: lastSignTest,
      // Jeton middletier : état et durée restante seulement (« valid » / « expired » / « none »).
      // `msal` : MSAL fournit ce jeton en ce moment (la capture n'en a pas de valide).
      mt_token: { ...apiCapture.mtState(), msal: bearers.mtCovered() },
      // Source de jetons MSAL (résumé de la sonde `msalprobe`, sans appel réseau) : ni jeton ni identifiant.
      msal: msalState,
      // Droits des jetons posés par Teams, par audience (noms de droits seulement).
      token_grants: apiCapture.grants(),
      // Boîte mail lisible avec le jeton Graph de Teams ? (statut seulement)
      mail_probe: mailProbeResult,
      // Auto-test du service de chat : { ok, status, stage, region, at } ; ni jeton ni contenu.
      chatsvc_selftest: chatTest,
      // Acheminement du service de chat : adresse en service, pause sur 429/503 (Retry-After).
      chatsvc_routing: chatsvc.routing(),
      // Temps réel (Trouter) : états et comptes par source et par sorte ; ni jeton ni identifiant.
      trouter: trouter.diag(),
      // Recherche Substrate : dernier essai (étape, statut, comptes) et pause en cours ; ni jeton ni contenu.
      substrate: substrate.state(),
      // Pièces jointes par les services (§ 21) : comptes et dernier essai (étape, résultat) seulement.
      attach: chatAttach.diag(),
      // Actions sur un message (§ 22) : dernier essai par action (issue et statut) ; ni jeton ni contenu.
      msgactions: msgActions.state(),
      teamslist: teamsList.state(),
      // Lecture enrichie (§ 23) : comptes, statuts et noms de champs des dernières réponses ; jamais une valeur.
      readside: readside.state(),
      // Appel entrant ou en cours dans cette page : phase et boutons repérés, jamais un nom.
      call: callWatch.diag(),
      };
    },
  };

  // --- Jeton Teams expiré : recharger la page AU REPOS ----------------------------------
  // Teams fait ses appels de chat depuis un worker ; la fenêtre ne repose presque jamais de
  // jeton middletier, qui expire au bout de quelques heures (environ 18 h relevées en direct). Quand un appel en a voulu un et
  // qu'ils sont tous expirés, on recharge la page Teams (comme au lancement de Trame : la
  // session est gardée, Teams repose des jetons frais). Seulement au repos : aucune opération
  // en cours ni finie depuis moins de 15 s, liste visible (jamais l'écran de connexion), zone
  // de saisie vide ; au plus une fois par 30 min (repère gardé dans sessionStorage, qui survit
  // au rechargement). Rien n'est envoyé nulle part.
  let lastOpEnd = Date.now();
  const tokenRefresh = (() => {
    const KEY = "trame.tokenReload";
    const GAP_MS = 30 * 60 * 1000;
    const store = () => {
      try {
        return typeof sessionStorage !== "undefined" ? sessionStorage : null;
      } catch {
        return null;
      }
    };
    const draftEmpty = () => {
      const e = editor();
      if (!e) return true;
      const known = modelText(e);
      return known === null ? !String(e.innerText || "").trim() : !known;
    };
    const due = () => {
      if (apiCapture.mtState().state !== "expired") return false;
      if (Date.now() - apiCapture.wanted() > 5 * 60 * 1000) return false; // personne n'en a eu besoin
      if (bearers.mtCovered()) return false; // MSAL fournit le jeton : rien à recharger
      if (running > 0 || Date.now() - lastOpEnd < 15000) return false;
      if (!rail() || !draftEmpty()) return false;
      const last = Number((store() && store().getItem(KEY)) || 0);
      return Date.now() - last >= GAP_MS;
    };
    const tick = () => {
      try {
        if (due()) {
          const st = store();
          if (st) st.setItem(KEY, String(Date.now()));
          if (st) location.reload(); // sans repère durable, pas de rechargement (pas de boucle)
          return;
        }
      } catch {}
      const t = setTimeout(tick, 20000);
      if (t && typeof t.unref === "function") t.unref();
    };
    const t = setTimeout(tick, 20000);
    if (t && typeof t.unref === "function") t.unref();
    return { due };
  })();

  const api = Object.freeze({
    run: async (cmd) => {
      try {
        const op = ops[cmd.op];
        if (!op) throw new Error(`opération inconnue : ${cmd.op}`);
        if (cmd.deadline_ms && Date.now() > cmd.deadline_ms) throw new Error("commande expirée");
        // `chatevents` (indices temps réel) attend jusqu'à 25 s sans rien faire : opération API pure,
        // hors file, en parallèle de tout le reste, et qui ne compte pas comme activité de la page
        // (sinon elle repousserait sans fin le rechargement au repos).
        if (op === ops.chatevents) {
          reply({ id: cmd.id, ok: true, result: await op(cmd.args || {}) });
          return;
        }
        // Le contrôle tourne à côté des autres opérations : il ne touche pas à leur délai.
        // `mailready` non plus : un booléen relu en boucle, qui ne compte pas comme activité
        // (sinon il repousserait sans fin le rechargement au repos).
        // Les appels répondent tout de suite, même pendant une autre opération : hors file.
        const callOp = op === ops.callstate || op === ops.callanswer || op === ops.calldecline || op === ops.callhangup || op === ops.calltargets;
        if (callWatch.busy() && callBlocks(cmd.op, cmd.args)) throw new Error("appel en cours dans Teams intégré : geste remis après l'appel");
        const own = op !== probe && op !== ops.mailready && !callOp;
        // Les opérations API pures (mail Graph, lectures du service de chat / présence / agenda)
        // ne touchent jamais au DOM et ne lisent jamais `late()` : elles tournent en parallèle sans
        // attendre ni écraser le délai d'un geste de page en cours.
        const graphOnly =
          op === ops.msgaction || op === ops.msgactionshape || op === ops.teamslist ||
          op === ops.substratesearch || op === ops.substrateshape ||
          op === ops.chatattach || op === ops.chatattachtest ||
          op === ops.chatfeedread || op === ops.chatreceipts || op === ops.chattyping || op === ops.chatwindow ||
          op === ops.maillist || op === ops.mailfolders || op === ops.mailfiles || op === ops.mailcount ||
          op === ops.mailthread || op === ops.mailsearch || op === ops.mailgesture || op === ops.maildraftattachment || op === ops.mailattachment ||
          op === ops.mailanalysisfiles || op === ops.chatread || op === ops.chatlist || op === ops.teamspeople ||
          op === ops.chatmeetings || op === ops.graphpins || op === ops.calendarevents ||
          op === ops.calendareventbody || op === ops.chatsvc || op === ops.msalprobe ||
          op === ops.sptranscript || op === ops.sptranscriptshape;
        if (own && !graphOnly) {
          while (stale()) {
            if (cmd.deadline_ms && Date.now() + 200 > cmd.deadline_ms) throw new Error("geste précédent encore en cours dans Teams");
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        const release = own && !graphOnly ? hold(cmd) : null;
        if (own) running++;
        try {
          reply({ id: cmd.id, ok: true, result: await op(cmd.args || {}) });
        } finally {
          if (release) release();
          if (own) {
            running--;
            lastOpEnd = Date.now();
          }
        }
      } catch (e) {
        reply({ id: cmd.id, ok: false, error: String((e && e.message) || e) });
      }
    },
  });
  Object.defineProperty(window, "__trame", { value: api, writable: false, configurable: false });
})();
