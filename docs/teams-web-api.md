# Trame et les API internes de Teams web

Trame pilote Teams web dans une fenêtre cachée (« Teams intégré »). À l'origine il lisait et
cliquait **dans le DOM** de la page (`ui/src-tauri/teams-bridge.js`) : chaque changement de
l'interface de Teams cassait un geste (« Répondre » introuvable, pièce jointe non confirmée,
repère absent). Le DOM reste aujourd'hui le repli de chaque action câblée sur l'API.

La voie choisie pour fiabiliser ces actions : faire, **depuis la page**, les mêmes appels
réseau que le client Teams fait déjà — ses **API internes** — en réutilisant la session web
**déjà authentifiée** de l'utilisateur. Pas d'application Microsoft Graph à enregistrer, pas
de demande à la DSI (Graph n'est appelé que dans la page, avec le jeton que Teams y a posé, pour
résoudre un lien de fichier comme Teams le fait).

> Cette approche **a remplacé** l'ancienne voie Microsoft Graph : le `WebApiDriver` et la carte
> « API Teams web » des réglages ont pris la place du `GraphDriver` et de la carte « Microsoft
> Graph » (code Graph et `msgraph/` retirés).

## Règle absolue : le jeton ne quitte jamais la page

C'est la contrainte qui conditionne tout le reste.

- **Les appels se font dans le script injecté**, avec l'authentification propre de la page
  (cookies/jetons de la session Teams de l'utilisateur). Le moteur n'émet aucun appel réseau
  vers Teams.
- **Rien d'authentifiant ne sort de la page** : ni jeton, ni cookie, ni en-tête
  `Authorization`/`Authentication`/`x-skypetoken`. Ces valeurs ne sont jamais lues pour être
  renvoyées, copiées, stockées, journalisées ni envoyées à la télémétrie. Le moteur ne reçoit
  que des **données métier** (conversations, messages, présence…).
- **Le script de la page lit aussi le cache MSAL de Teams** (`localStorage`, § 17), jeton de
  renouvellement compris, pour obtenir **dans la page** un jeton que la capture n'a pas vu. La
  règle ne change pas : ces valeurs servent à signer un appel fait dans la page et n'en sortent
  jamais ; la sonde qui en rend compte ne donne que des noms et des états.
- **On ne fait que ce que le client Teams fait déjà**, pour le compte de l'utilisateur. Aucun
  contournement des contrôles de sécurité du tenant. Si un appel échoue (401, 403, endpoint
  changé), on **retombe sur le chemin DOM** actuel et on le signale — aucune régression.

## Mécanisme

L'« appel API » n'est pas émis par le moteur : c'est une **commande envoyée à la page** via la
file de commandes existante du pont, relayée par l'interface sur un WebSocket à part
(`/ws/relay/teams`, voir `backend/drivers/relay.py` ; `/api/teams-web/poll` et `/reply` en secours). La page
l'exécute avec sa session et ne renvoie que le corps parsé.

### 1. Appel authentifié depuis la page — op `webfetch`

- Côté moteur : `WebBridgeDriver.page_fetch(url, method="GET", body=None, headers=None, json=True)`
  (`backend/drivers/web_bridge.py`).
- Côté page : op `webfetch` dans `teams-bridge.js`. Elle fait
  `fetch(url, { credentials: "include", … })` et ne renvoie que `{ status, contentType, json|text }`.
- **Garde-fous** :
  - **Allowlist d'hôtes** (page *et* moteur, défense en profondeur) : uniquement les services
    que Teams interroge déjà (`teams.microsoft.com`, `*.msg.teams.microsoft.com`,
    `presence.teams.microsoft.com`, `*.asyncgw.teams.microsoft.com`, `substrate.office.com`,
    `teams.cloud.microsoft`, `teams.live.com`, `graph.microsoft.com`, `outlook.office365.com`).
    Tout autre hôte est refusé **avant** l'appel. La liste de la page contient en plus
    `teams.events.data.microsoft.com` (télémétrie de Teams, pour la capture réseau seulement) :
    le moteur le refuse pour `page_fetch`.
  - **https obligatoire.**
  - **Aucun en-tête d'auth transmis** : le moteur retire tout en-tête d'auth des en-têtes
    « métier » avant l'envoi, et la page refuse d'en poser. L'auth reste portée par la page.
  - **Aucun en-tête de réponse renvoyé** (hors `Content-Type`) : seul le corps métier, borné à
    2 Mo, remonte au moteur.
- **Jetons** : `credentials: "include"` rejoue les **cookies** de la page ; avec `sign`, la page
  resigne l'appel avec le bearer que Teams vient de poser sur le même endpoint (même audience),
  gardé **en mémoire de la page** seulement. Le service de chat (§ 3), la présence (§ 7) et le
  middletier utilisent ce même rejeu, entièrement dans la page ; quand la capture n'a aucun
  bearer middletier valide, la source MSAL (§ 17) en fournit un.

### 2. Capture réseau en lecture seule (découverte)

Pour apprendre les **vrais** endpoints, le pont pose un hook **passif** sur `fetch`,
`XMLHttpRequest` **et `WebSocket`**, et n'enregistre que la **structure** des échanges que Teams
émet lui-même :

- requêtes REST (`fetch`/XHR) : méthode, hôte, **gabarit de chemin** (les segments opaques —
  GUID, id de conversation `19:…@thread.v2`, jetons longs — sont **masqués** : `{guid}`,
  `{thread}`, `{id}`, `{n}`), type de réponse (`Content-Type`), statut HTTP, et la **présence**
  (jamais la valeur) d'en-têtes d'auth, par leur **nom** seulement ;
- connexions `WebSocket` : l'URL de connexion (schéma, hôte, chemin masqué) ; **et la STRUCTURE
  des frames** (sens entrant/sortant, taille, et pour une frame JSON les **noms de clés** — chemins,
  clés dynamiques masquées `{guid}`/`{id}`/`{n}`/`{k}`). **Jamais une valeur, jamais le contenu d'un
  message.** Trouter ne fait que prévenir (push) ; les messages eux-mêmes sont relus en REST
  depuis un Web Worker (voir plus bas).

Jamais : valeur d'en-tête, paramètre de requête, corps de requête ou de réponse, **valeur** d'une
frame WebSocket, contenu de message. Les buffers sont bornés (150 requêtes, 40 sockets, 80 formes de
frames).

Le résumé (structure uniquement) sort par l'op existante `diagnose`, donc via l'outil MCP
`diagnose_teams` → `diagnose.page.api_capture` (`endpoints` + `sockets` + `frames`), ou
`WebBridgeDriver.api_capture()`.

## Découvrir les endpoints en direct

Sur le Trame de l'utilisateur (port 8731, « Teams intégré » connecté), pendant qu'il navigue
dans Teams (ouvrir des conversations, lire un fil, changer de présence…) :

1. appeler l'outil MCP `diagnose_teams` ;
2. lire `diagnose.page.api_capture` :
   - `endpoints` : requêtes REST (fetch/XHR) — `method`, `service`, `host`, `path` (masqué),
     `type`, `status`, `count`, `auth` (noms d'en-têtes) ;
   - `sockets` : connexions WebSocket — `scheme`, `host`, `path` (masqué), `count` ;
   - `frames` : structure des frames WebSocket — `host`, `dir` (`in`/`out`), `shape` (noms de
     clés masqués), `count`, `minLen`/`maxLen`. Jamais de valeur ni de contenu de message.

### Endpoints REST observés (Teams v2, `teams.cloud.microsoft`, EMEA)

Capture réelle (lecture seule : liste, lecture de fils, scroll d'historique). Tous en `GET`
sauf mention, la plupart avec `authorization` (bearer), parfois `x-skypetoken`.

| Service | Hôte | Endpoint (gabarit) | Auth | Rôle |
|---|---|---|---|---|
| teams | `teams.microsoft.com` | `/trap/tokens` | authorization | jetons |
| config | `config.teams.microsoft.com` | `/config/v1/Skype/…`, `/config/v1/MicrosoftTeams/…` | — | configuration |
| middletier | `teams.cloud.microsoft` | `/api/mt/part/emea-03/beta/me/settings/{id}` | authorization | réglages |
| middletier | `teams.cloud.microsoft` | `/api/mt/part/emea-03/beta/usersettings/{id}` | authorization | réglages |
| middletier | `teams.cloud.microsoft` | `/api/mt/part/emea-03/beta/users/tenantsv2` | authorization | tenants |
| middletier | `teams.cloud.microsoft` | `/api/mt/part/emea-03/beta/sharepoint/sites/validSites` | authorization + x-skypetoken | SharePoint |
| middletier | `teams.cloud.microsoft` | `POST /api/mt/part/emea-03/beta/users/{guid}/cookiev2` | authorization | cookie |
| asyncgw | `eu-prod.asyncgw.teams.microsoft.com` | `/v1/{guid}/objects/{id}/views/imgo`, `/views/thumbnail_small`, `/urlp/v1/url/content` | authorization | images / aperçus de liens |
| asyncgw | `eu-prod.asyncgw.teams.microsoft.com` | `POST /v1/skypetokenauth`, `POST /v1/{guid}/aadtokenauth` | authorization | échange de jetons |
| graph | `graph.microsoft.com` | `/v1.0/me/events*`, `/v1.0/domains/` | authorization | calendrier, domaines |

### Canal temps réel (WebSocket)

| Hôte | Rôle |
|---|---|
| `go-eu.trouter.teams.microsoft.com` | canal push « trouter » (mise en place vue en REST : `GET /`) |

### Les messages passent par le REST du service de chat, depuis un Web Worker

La première capture n'avait vu **aucun** endpoint de messages, et on en avait conclu à tort que
messages, historique et présence passaient par le WebSocket trouter. En réalité, Teams v2 fait
ces appels depuis un **Web Worker** (scripts `precompiled-web-worker-inner~*.js`, visibles dans
le cache de la WebView) : le hook `fetch`/XHR de la fenêtre ne les voit pas. Ces scripts
contiennent l'API REST classique du service de chat :

| Rôle | Endpoint (gabarit) |
|---|---|
| jeton du chat | `POST https://teams.microsoft.com/api/authsvc/v1.0/authz` (bearer `api.spaces.skype.com`) → `tokens.skypeToken`, `regionGtms.chatService` / `chatServiceAfd` |
| liste des conversations | `GET {chatService}/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=…` |
| une conversation | `GET {chatService}/v1/users/ME/conversations/{id}` |
| messages d'un fil | `GET {chatService}/v1/users/ME/conversations/{id}/messages?pageSize=…` |
| lu / non lu | `properties?name=consumptionhorizon` |

Les appels au service de chat portent l'en-tête `Authentication: skypetoken=<jeton>`. Trouter
ne sert qu'au **push** (frames texte, pas JSON) : il prévient, le client relit en REST.

### 3. Session du service de chat dans la page — op `chatsvc`

- La page ouvre **sa propre session**, comme le client : elle reprend le bearer middletier que
  Teams vient de poser (`/api/mt/…`, audience `api.spaces.skype.com`), l'échange via `authz`,
  et garde **en mémoire de la page** le jeton du chat et l'adresse régionale. Renouvelée
  5 minutes avant l'expiration, et une fois sur un 401.
- **Échéance du bearer** : Teams fait ses appels de chat depuis un worker et ne repose presque
  jamais de bearer middletier dans la fenêtre ; celui-ci expire au bout de quelques heures (environ 18 h relevées en direct, d’où une panne le lendemain matin). La page
  lit donc l'échéance (`exp`) et l'audience (`aud`) de chaque bearer capturé, sans que rien n'en
  sorte, et retient le jeton **valide** qui expire le plus tard (audience `api.spaces.skype.com`
  d'abord), jamais un jeton expiré. Le choix par date de capture gardait un jeton expiré : nos
  propres appels repassent par le hook avec ce jeton.
- **Frein des réessais** : après un échange `authz` refusé, pas de nouvel échange avant 30 s
  (doublé à chaque échec, au plus 10 min) tant que le jeton de Teams est le même ; un nouveau
  jeton lève le frein aussitôt.
- **Tous expirés** : la source MSAL de la page (§ 17) est essayée. Si elle ne donne rien non
  plus : réponse immédiate (`stage: "bearer"`, « jeton Teams expiré »), sans appel au service,
  et la page se recharge **au repos** pour que Teams repose des jetons frais : aucune
  opération en cours ni finie depuis moins de 15 s, liste visible (jamais l'écran de connexion),
  zone de saisie vide, au plus une fois par 30 minutes (repère dans `sessionStorage`).
  `diagnose` → `mt_token` = `{ state: valid | expired | none, expires_in_s, msal }` (`state` :
  le jeton capturé ; `msal` : vrai quand MSAL fournit le jeton en ce moment).
- **Adresse de secours** : authsvc donne deux adresses du service (`chatService`, régionale, et
  `chatServiceAfd`, derrière Azure Front Door). Une lecture passe à l'autre sur une panne réseau,
  un 5xx ou un 429 ; celle qui a répondu reste la première essayée (écritures comprises, toujours
  en un seul essai). Un 429 ou un 503 avec `Retry-After` met les lectures en pause (au plus
  2 min, 10 s sans en-tête) : réponse immédiate `stage: "throttled"`, `retry_in_s`, sans appel.
  `diagnose` → `chatsvc_routing` = `{ bases, preferred, throttled_s }`, repris dans `/api/teams-web`.
- Côté moteur : `WebBridgeDriver.chat_get(path, query)` ; `chat_conversation_path(thread_id)`
  encode l'id comme le client.
- **Garde-fous** : liste blanche de chemins (liste, conversation, messages, message) et de
  paramètres (`view`, `pageSize`, `startTime`, `targetType`, `syncState`), appliquée par la page
  **et** par le moteur ; lecture seule (GET) à ce stade ; le moteur ne reçoit que le corps
  métier, jamais le jeton ni l'adresse signée.
- **Auto-test** : `diagnose` → `chatsvc_selftest` = `{ ok, status, stage, region }` (étape
  atteinte : `bearer` → `authz` → `chatsvc` → `ok`), au plus toutes les 5 minutes. Visible dans
  la carte « API Teams web » (ligne « Service de chat ») et dans `/api/teams-web`.

### 4. Lecture d'un fil sans ouvrir la conversation — op `chatread`

- La page lit `…/conversations/{id}/messages` page par page (lien `backwardLink`, paramètres
  permis seulement), jusqu'à `last` messages ou au-delà de `since`, puis convertit chaque message
  **dans la page** vers la forme de l'op `read` (DOM) : même extracteur de texte, liens et cartes
  (`message-parts`, rejoué sur le HTML du message), heure affichée comme dans Teams, réactions de
  l'utilisateur (son identifiant est lu dans le jeton du chat, qui reste dans la page), fichiers
  (`properties.files`), aperçus de liens (`properties.links`), images AMS en miniatures. Les
  événements du fil (ajout de membre, appel) sont ignorés.
- Une image est servie par la région de son auteur (`de-prod.asyncgw…`), que Teams n'a pas forcément
  signée dans cette page : sans jeton, elle répond 401. `chatsvc.image` essaie donc, sur un refus
  d'auth seulement (401, 403), le jeton posé sur l'hôte demandé, celui posé sur une autre région de
  `*.asyncgw.teams.microsoft.com`, puis le jeton du chat (`skype_token`).
- Côté moteur : `WebBridgeDriver.read_history_api`, puis `WebApiDriver.read_history_direct`, qui
  note la voie suivie (`routes()["read"]`). Le moteur l'essaie **avant** d'ouvrir la conversation
  (historique d'un fil, contexte des brouillons) ; s'il échoue, ou pour une conversation sans id
  Teams, il lit la page comme avant.
- Effet : lire un fil ne change plus la conversation affichée dans la fenêtre Teams et ne la
  marque plus comme lue.

### 5. Liste, non-lus et nouveaux messages — op `chatlist`

- La page lit `…/conversations` : liste complète au premier passage (3 pages de 100), ensuite
  **seulement ce qui a changé** (`syncState` rendu au tour précédent), à chaque coup d'œil (5 s).
  Une ligne compacte par conversation : id Teams, sorte (`dm`, `group`, `meeting`, `self`), sujet,
  horizon de lecture (`consumptionhorizon`), dernier message converti comme un message du fil.
- Le nom de l'autre personne d'un tête-à-tête est demandé au middletier du locataire
  (`beta/users/fetchShortProfile`, bearer de Teams, gardé en mémoire de la page).
- **La liste visible reste celle de la page** (noms, ordre, présence, favoris) et **aucun
  identifiant de Trame ne change** (`title-19:…` pour les groupes, `name:…` pour les tête-à-tête :
  rien à migrer). `WebApiDriver` relie chaque conversation de la page à son id Teams : directement
  pour les groupes, par le nom pour les tête-à-tête (jamais deux homonymes). Il en tire :
  - l'id Teams des tête-à-tête (`chat_aliases`) : leur fil se lit aussi sans les ouvrir ;
  - les **non-lus** : dernier message d'un autre plus récent que l'horizon de lecture. Après un
    « marquer comme lu » de Trame, le message lu compte comme lu pendant 60 s (`READ_SETTLE`) même si
    la liste, relue moins souvent, rend encore l'ancien horizon ;
  - **ta réponse** : quand le dernier message est de toi, une réponse préparée pour un message plus
    ancien est écartée ;
  - les **nouveaux messages** : changement du dernier message, avec texte complet, id et auteur
    exact ; jamais les miens ni les événements, jamais de rafale au démarrage.
- **Liste complétée** : la page ne dessine que les lignes qu'elle a chargées. Trame y ajoute, depuis
  le service, les groupes nommés et les tête-à-tête (nom porté par une seule conversation) actifs
  depuis 30 jours que la page n'a pas montrés, 150 au plus, sous les ids que la page leur
  donnerait (`title-19:…`, `name:…`) : rien à migrer quand la page les montre ensuite. Ils sont
  reliés par construction (lecture, nouveaux messages, gestes par le service). Groupes sans sujet
  (la page les nomme par leurs membres), conversations masquées, vides ou plus anciennes : non.
- Les conversations non reliées gardent la détection par aperçu de la page. Si le service refuse,
  tout repasse par la page (aperçus suivis en continu : pas de rafale), puis la synchro repart
  d'une liste complète.
- Diagnostic (`teams_web.chat_map`) : comptes par sorte, conversations reliées, non-lus (ids et
  horizon seulement).
- Temps réel (§ 18) : un indice de Trouter fait relire cette liste tout de suite ; la relecture
  périodique reste le filet de sécurité.

### 6. Gestes — op `chatgesture`

Requêtes relevées dans le code de Teams, faites dans la page avec la session du chat :

| Geste | Requête |
|---|---|
| marquer comme lu | `PUT …/conversations/{id}/properties?name=consumptionhorizon` `{"consumptionhorizon": "<arrivée du dernier>;<maintenant>;<clientmessageid ou id>"}` |
| réaction | `PUT …/messages/{mid}/properties?name=emotions` `{"emotions": {"key": "like", "value": <maintenant>}}` |
| suppression | `DELETE …/messages/{mid}?behavior=softDelete` |
| masquer / réafficher | `PUT …/conversations/{id}/properties?name=unpinnedTime` `{"unpinnedTime": <heure ms> \| null}`, comme la mutation `setChatVisibility` de Teams (relevé le 28/11/2026 ; `name=hidden` était refusé en 400). Masquée tant que `unpinnedTime` est plus récent que le dernier message. `historyHiddenTime`, que Teams écrit aussi, n'est pas écrit : l'historique reste visible. Jamais la conversation avec soi-même (archivage de Trame, option « Masquer aussi dans Teams ») |
| envoi | `POST …/conversations/{id}/messages` (`RichText/Html`, `clientmessageid` de 19 chiffres) |
| réponse citée | même envoi, précédé de `<blockquote itemscope itemtype="http://schema.skype.com/Reply" itemid="{mid}"><strong itemprop="mri" itemid="{mri}">{nom}</strong><span itemprop="time" itemid="{ms}"></span><p itemprop="preview">{extrait}</p></blockquote>` (format du composeur de Teams) |
| mentions | même envoi : un `<span itemscope itemtype="http://schema.skype.com/Mention" itemid="{n}">{mot}</span>` par mot du nom (comme Teams v2), et `properties.mentions` = JSON `[{"@type": "http://schema.skype.com/Mention", "itemid": n, "mri": …, "mentionType": "person", "displayName": "{mot}"}]` |

- **Avant d'écrire**, la page vérifie la cible : message retrouvé par son id, même auteur et
  même début de texte que ce que l'utilisateur a vu ; pour supprimer, un de SES messages.
- **Après**, elle prouve le geste en relisant le service (horizon, réaction, `deletetime`, message
  retrouvé par son `clientmessageid`). Une seule tentative, sur une seule adresse du service :
  jamais rejouée.
- Réponses : `ok` prouvé ; `attempted: false` rien n'est parti, la page fait le geste comme avant ;
  `uncertain` parti sans preuve, remonté comme `SendUncertain` / `ReactUncertain` /
  `DeleteUncertain` et jamais refait (les garde-fous du moteur s'appliquent : anti-doublon,
  « vérifie dans Teams avant de renvoyer »).
- Passent par le service : l'envoi d'un texte simple, en réponse citée (message cité vérifié
  comme pour une réaction, citation relue pour prouver l'envoi) ou avec des mentions, la
  réaction, la suppression, le marquage comme lu, la modification, et l'envoi d'un message avec
  une image (§ 21). Restent sur la page : la saisie sans envoi (brouillon), la réponse à un
  message sans id Teams, les pièces jointes d'un canal, et les fichiers joints (hors images) tant
  que `teams_web.files_api` n'est pas activé (§ 21). La page reste aussi le repli de tout envoi
  avec pièce jointe dont aucun message n'est parti.
- **Mentions** : chaque nom doit désigner UNE personne présente dans la conversation (l'autre
  personne d'un tête-à-tête, ou un auteur des 200 derniers messages du fil) ; jamais une
  recherche dans l'annuaire. Absent ou homonymes : rien ne part, la page mentionne comme avant.
  Prouvées quand chaque nom se relit mentionné.
- **Écrire exige une correspondance forte** : id Teams contenu dans l'id de la page (groupes),
  conversation avec soi-même, ou tête-à-tête relié par son nom ET par le même début de texte ou
  la même heure à la minute. Relié au jour près seulement : lecture par le service, gestes par la
  page.

### 7. Présence, note de statut, recherche de personnes — op `teamspeople`

Le **bearer middletier** que Teams pose lui-même (audience `api.spaces.skype.com`) ouvre aussi le
service de présence et la recherche de personnes (vérifié en direct : 200 ; le jeton du chat, lui,
y est refusé).

| Fonction | Requête |
|---|---|
| mon statut et ma note | `GET https://presence.teams.microsoft.com/v1/me/presence` |
| présence d'autres personnes | `POST …/v1/presence/getpresence/` `[{"mri": …}]` (100 au plus) |
| note de statut | `PUT …/v1/me/publishnote` `{"message": "<p>…</p>", "expiry": "…Z"}` |
| changer mon statut | `PUT …/v1/me/forceavailability/` `{"availability": "DoNotDisturb", "desiredExpirationTime": "…Z"}` (Hors ligne : `"activity": "OffWork"` en plus) |
| réinitialiser mon statut | `PUT …/v1/me/forceavailability/` sans corps |
| recherche de personnes | `POST {middletier}/beta/users/searchV2?…&source=newChat` corps : la requête en chaîne JSON |

- La note est stockée en **HTML** : lue en texte avec l'extracteur des messages, écrite en un
  paragraphe comme Teams. Son **échéance est conservée** (« jamais » vaut `9999-12-30T23:00:00Z`
  à Paris) ; écrite puis relue.
- Présence des tête-à-tête : pour **toute** la liste (la page ne voit que les lignes dessinées),
  par l'interlocuteur connu grâce à `chatlist`, au plus une fois par minute.
- **Changement de statut** (Disponible, Occupé, Ne pas déranger, De retour bientôt, Absent, Hors
  ligne, Réinitialiser), requête relevée dans le code de Teams (`setPresence` / `resetPresence`).
  Prouvé en relisant `me/presence` : `forcedAvailability` doit porter le statut choisi et la même
  échéance (l'activité du moment, une réunion, peut s'afficher par-dessus : ce n'est pas un échec).
  Durées en heure locale : 30 min, 1 h, 2 h ; « aujourd'hui » jusqu'à 23:59:59 ; « cette semaine »
  jusqu'à dimanche 23:59:59 ; « Personnalisé » à l'heure donnée. Rien n'est parti ou refus net : le
  menu de la page, comme avant ; parti sans preuve : jamais refait (« vérifie dans Teams »).
- **Nouvelle conversation** : la personne est trouvée par la recherche de Teams (un seul nom
  identique, sinon la page), puis SON tête-à-tête : dans la liste du service de chat, sinon par
  son id calculé comme Teams (`19:{guid A}_{guid B}@unq.gbl.spaces`, guids triés), sinon créé
  comme Teams le fait (`POST {chatService}/v1/threads` `{"members": [{"id": …, "role": "Admin"}…],
  "properties": {"threadType": "chat", "chatFilesIndexId": "2", "fixedRoster": true,
  "uniquerosterthread": true}}` : un seul fil par paire, jamais de doublon), puis relu. Aucun
  message n'est envoyé ; rien n'est ouvert dans la page. La conversation reste reliée au service
  (lecture et écriture) même si la page ne la montre pas. Tout échec : la page, comme avant.
- **Recherche de messages** : la recherche de Teams passe par `substrate.office.com`, depuis un Web
  Worker, avec un jeton que la capture ne voit pas ; la source MSAL (§ 17) le fournit. « Chercher
  aussi dans Teams » se fait en deux étapes : d'abord Trame cherche lui-même sur le service de chat
  (op `chatsearch`) dans les
  200 derniers messages des 40 conversations les plus récentes, chaque mot de la requête présent
  (casse et accents ignorés), au plus 8 lectures par seconde, 4 en parallèle (une à une, 40
  conversations prenaient 15 s), rien d'ouvert dans la page (donc aussi pendant un partage
  d'écran) ; chaque résultat porte l'id de sa conversation. Les messages lus restent en mémoire de
  la page tant que le dernier message de la conversation ne change pas (au plus 2 min) : une
  recherche affinée juste après ne relit que les conversations qui ont bougé. Puis, à la
  demande, « Chercher dans tout l'historique de Teams » interroge Substrate dans la page (op
  `substratesearch`, § 19 — **non vérifié en direct**), sans rien y afficher ; si Substrate ne
  répond pas comme prévu, la recherche de Teams est lancée par la page, comme avant (op `search` :
  elle navigue dans la page et reste refusée pendant un appel ou un partage d'écran).
  Service de chat indisponible : Substrate, puis la page.

### 8. Sonde des conversations de réunion — op `meetingshapes`

Pour câbler les réunions sur le service de chat, il faut savoir quel message porte la carte
« La réunion est terminée » de la page (son `data-mid`). Le code de Teams ne suffit pas à le dire :
l'outil MCP `diagnose_teams` avec `meetings=true` rend la **structure** des 3 conversations de réunion
les plus récentes (id et type de chaque message, balise racine et balises du contenu, noms des
propriétés, clés de `threadProperties.meeting`) et les ids des cartes de récapitulatif affichées.
Jamais un texte, un nom ou une valeur.

### 9. Réunions terminées — op `chatmeetings`

Relevé en direct avec la sonde (§ 8) le 27/11/2026 : dans une conversation de réunion, chaque
occurrence laisse un `Event/Call` de début (`<partlist …>` avec `meetingdetails`, `starttime`,
`endtime`, `icaluid`, `hasephemeraltranscript`), un `Event/Call` de fin (`<ended/>…`), un
`RichText/Media_CallTranscript` quand elle est transcrite, et des `RichText/Media_CallRecording`.
La carte « La réunion est terminée » de la page porte l'**id du message de fin** (même `mid`,
vérifié sur deux réunions) : la liste se lit sur le service, sans ouvrir les conversations, et la
lecture des transcriptions par la page reste valable. Créneau : les heures prévues (`starttime`,
`endtime`), sinon les heures réelles ; transcrite si un message de transcription tombe entre le
début et 10 min après la fin. Les conversations sont lues 4 en parallèle, au plus 8 par
seconde ; l'agenda est demandé une fois par jour concerné. Service indisponible : la page, comme avant.

**Transcriptions : restent sur la page.** Relevé en direct le 28/11/2026 : sur le service de chat,
le message `RichText/Media_CallTranscript` est vide (ni balise, ni contenu ; seule propriété
`s2spartnername`). Le texte vit dans le récapitulatif (Stream/SharePoint), atteint par la page
avec des jetons qu'elle n'expose pas. La lecture des transcriptions par la page reste donc la voie.

Depuis, deux lectures passent **avant** la page, sans y toucher : Graph (§ 11) quand le lien de la
réunion est connu, puis SharePoint / Stream par l'enregistrement de l'occurrence (§ 20, message
`RichText/Media_CallRecording`). La page reste le dernier repli, inchangé.

Toutes les sortes de réunion : en plus des conversations de réunion planifiée (`19:meeting_…`, les 12
plus récentes), les groupes nommés et tête-à-tête actifs depuis 30 jours (les 12 plus récents) sont
relus pour leurs appels (« Réunion maintenant », réunion planifiée dans un groupe existant, appel
transcrit) : mêmes `Event/Call`. Hors des conversations de réunion, seuls les appels **transcrits**
sont gardés. Jusqu'à 3 pages de 200 messages par conversation (`backwardLink`). Le nom de la
conversation est retenu pour que la page l'ouvre ensuite (aussi après un redémarrage du moteur,
depuis la liste gardée sur le poste). Les réunions de canal (`@thread.tacv2`) ne sont dans aucune
conversation de la liste : elles viennent de l'agenda (§ 10, § 11).

Un appel coupé puis relancé laisse deux fins d'appel pour un seul rendez-vous : une seule réunion
est gardée par créneau prévu (celle qui a une transcription, sinon la dernière). Le créneau d'une
occurrence est recalé sur l'agenda : l'événement est reconnu d'abord par sa **conversation** (lien de
la réunion, `onlineMeeting.joinUrl`), le sujet de l'agenda différant souvent du nom de la
conversation (« Suivi : Migration weekly » contre « Migration weekly »).

### 10. Calendrier — op `calendarevents`

Le calendrier de Trame part de l'agenda, comme celui de Teams : Graph `/me/calendarView` de la
semaine affichée, signé dans la page avec le jeton que Teams a posé (jamais rendu au moteur), au
plus 5 pages de 100 événements. Seul ce qu'affiche un agenda est rendu : sujet, horaires (UTC),
journée entière, disponibilité (`showAs`, `oof` pour une absence), privé, annulé, lien de réunion
et conversation Teams qu'il porte (`19:meeting_…@thread.v2`, ou `@thread.tacv2` pour un canal),
organisateur (nom seul), lieu, récurrence, ma réponse, et les participants (`attendees` : nom,
réponse, facultatif ; au plus 80, `attendees_total` pour le compte ; salles écartées, c'est le lieu).
Ni corps, ni adresse. Sur le middletier, la forme des participants n'est pas vérifiée : un champ
`attendees` absent ou d'une autre forme donne une liste vide, et le volet n'affiche rien.

Le moteur découpe chaque événement par jour en heure locale (une absence du soir au matin apparaît
sur les deux jours) et écarte les annulés. Les réunions Teams commencées de la semaine dont la
conversation n'a pas de réunion connue ce jour-là sont relues sur le service de chat, même hors des
12 conversations de réunion les plus récentes (au plus 30 par affichage, pas avant 10 min pour une
réunion déjà cherchée sans résultat). L'interface rattache chaque réunion lue à son événement (même
conversation, sinon même titre, le même jour, à moins de 2 h) : un bloc par rendez-vous, au titre
de l'agenda. Réunions à venir et jamais lancées apparaissent sans transcription ; absences, événements
privés et sans réunion Teams seulement sur demande (`ui.calendar_personal`). Agenda refusé : les
réunions lues, comme avant. La liste des Réunions lit aussi l'agenda des deux dernières semaines.

### 11. Réunions de canal — fil de la publication, transcription sur Graph

Le lien d'une réunion de canal porte, après l'id du canal, l'id du message qui l'annonce dans le
canal (`…%40thread.tacv2/1795000000000?context=…`) ; `calendarevents` le rend (`root`). Ses fins
d'appel sont des réponses à ce message : le fil `19:…@thread.tacv2;messageid=<publication>` est lu
sur le service de chat comme une conversation de réunion (op `chatmeetings`), thread_id de Trame
`chan:<fil>`. Le lien de la réunion est gardé avec elle (`join_url` dans `meetings.json`).

Le récapitulatif d'une réunion de canal ne s'ouvre pas depuis la liste de Chat : la transcription se
lit sur Graph (op `graphtranscript`), signé dans la page avec le jeton que Teams a posé :
`/me/onlineMeetings?$filter=JoinWebUrl eq '<lien>'`, puis `/transcripts`, puis le `.vtt` de celle
qui couvre la fin d'appel (`mid`, à 3 h près ; sinon « pas de transcription pour cette occurrence »).
Seul le `.vtt` sort de la page ; le moteur le relit en prises de parole et écrit le même `.vtt` que
pour les autres réunions. **Non vérifié en direct** : si le jeton Graph de Teams n'a pas le droit de
lire les transcriptions (`OnlineMeetingTranscript.Read.All`), Graph répond 403 et Trame le dit
(« Graph refuse de donner cette transcription… ») ; rien n'est tenté d'autre. L'interface propose
« Chercher la transcription » pour une réunion de canal même quand le fil ne signale pas de
transcription.

Graph est aussi essayé en premier pour les réunions hors canal dont le lien est connu (#452). Quand
Graph refuse ou n'a rien, la lecture par SharePoint (§ 20) est essayée, réunion de canal comprise
(le fil `canal;messageid=publication` est lu comme une conversation de réunion). Pour une réunion de
canal, si SharePoint ne donne rien non plus, le message reste celui de Graph : il n'y a pas de
récapitulatif à ouvrir dans la page.

### 12. Flux d'activité et appels — op `chatactivity`

Teams range son volet « Activité » dans la conversation système `48:notifications` et
l'historique des appels dans `48:calllogs` (mêmes chemins permis que les fils). La page lit les
deux en parallèle et rend :

- **activité** : `kind` (`mention`, `reply`, `reaction`, sinon `other`), type Teams
  (`activityType`), date, auteur (`sourceUserImDisplayName`), conversation (`sourceThreadTopic`),
  id de conversation (`sourceThreadId`, vérifié) et de message, aperçu sans balises
  (`messagePreview`). La charge est la propriété `activity`, objet ou JSON en texte.
  En plus : sous-type (`activitySubtype` : mention de personne, d'équipe, de canal, de tag),
  lieu déduit de l'id (`channel` pour `@thread.tacv2`, `meeting` pour `19:meeting_`, `chat` pour
  `@unq.gbl.spaces`, `group` pour `@thread.v2`, `app` pour une notification sans conversation
  d'un type Graph / bot), membres (`sourceThreadRosterNonBotMemberCount`), canal privé
  (`sourceThreadIsPrivateChannel`), et dans `activityContext` (objet ou JSON en texte) la clé de
  réaction, le nom de l'équipe et celui de l'application qui notifie. Ces trois champs ne sont
  **pas encore vérifiés en direct** : leurs noms sont essayés un à un (`reactionKey`,
  `reactionType`, `emotionKey`… ; `teamName`… ; `appName`, `appDisplayName`…) et la forme rend
  `context_keys` (noms des champs du contexte, jamais leurs valeurs) pour les ajuster.
  Vu en direct depuis (noms de champs seulement) : le contexte d'une réaction n'a pas de champ
  `reactionKey`, la clé de la réaction EST un nom de champ (`like`, `heart`, `yes-tone1`), tout
  en minuscules quand les autres sont en casse mixte ; elle est lue ainsi à défaut des noms essayés.
  **Lu / non lu** : la règle de Teams (`isActivityRead`, § 23). Une notification est lue quand
  elle porte la propriété `isread` (`true`), **ou** quand le repère « tout marquer comme lu » de
  la conversation du flux (`consumptionHorizonBookmark`, lu sur `…/conversations/48:notifications`)
  est à sa version (`version` du message) ou après. Avant, seul `isread` comptait : après un
  « Tout marquer comme lu » fait dans Teams, les notifications restaient non lues dans Trame.
  Repère ou version illisible : `isread` seul décide, comme avant. Chaque entrée porte aussi
  l'`id` de la notification elle-même. Trame **marque lu** (§ 23) : ouvrir une ligne la marque
  lue dans Teams, et « Tout marquer comme lu » pose le repère.
  La forme rend `activity_unread` (un nombre) pour comparer avec le compteur de Teams.
- **appels** : sens (`callDirection`, ou l'appelant comparé à l'utilisateur), état (`callState` :
  `missed`, `accepted`…), type, début, durée connectée, nom de l'autre participant, son id Teams
  (`8:orgid:…`, pour le rappeler depuis la section Appels), id de la conversation. Charge :
  propriété `call-log`.
- **forme** : noms des champs vus (jamais leurs valeurs), pour ajuster la lecture si Teams change.

Le moteur revérifie chaque champ, déduit le thread_id de Trame (même règle que la liste) et
expose `GET /api/teams/activity?kind=&calls=&limit=` et l'outil MCP `list_activity`
(`missed_only` pour les appels manqués). Voie « Activité et appels » de la carte API.

L'outil MCP `list_activity` remonte le journal disponible dans Teams avec `call_history: true`.
Commencer avec `{"call_history": true, "limit": 100}`, puis passer `next_cursor` dans l'argument `cursor`
jusqu'à ce que `next_cursor` vaille `null`. Pour les appels manqués, passer `missed_only: true`
à chaque page. Une page vide peut encore avoir un curseur. La taille
de page initiale est conservée (30 par défaut, 100 au maximum). Les pages reprennent le
`backwardLink` de Teams sur le chemin fixe du journal. Les curseurs sont propres à la fenêtre
Teams intégrée et expirent au bout de 30 minutes. Après une erreur de lecture, le client peut
réessayer avec le même curseur tant qu'il est valide.

### 13. Groupes sans sujet — op `chatmembers`

Teams nomme un groupe sans sujet par ses membres ; la liste du service ne les donne pas. La page
lit `GET /v1/threads/{id}?view=msnp24Equivalent` (seul chemin `/v1/threads/…` permis, lecture
seule, sans sous-ressource), garde les membres `8:` autres que l'utilisateur, demande leurs noms
(`fetchShortProfile`) et compose « Ana Lima, Marc Petit, Léa Roux +2 ». Plus lent que les autres
lectures (2 en parallèle, 3 par seconde) : à 8 par seconde, Teams a répondu 429 sur ce chemin
(vu en direct, la pause `Retry-After` a joué). Gardé une heure en mémoire de la page.
L'ouverture de « Anciennes conversations » lance, EN ARRIÈRE-PLAN, des séries de 12 (les plus
récents d'abord, 2 s entre deux séries) et ne les attend jamais : en ligne, une série bloquait
l'appel 4 s et la relecture de la liste échouait pendant ce temps. Les groupes nommés sont
proposés sous l'id de leur conversation ; un groupe refusé (pause, réseau) est redemandé à
l'ouverture suivante, un groupe lu sans aucun nom ne l'est plus.

### 13 bis. Membres d'un groupe — op `chatroster`

Le bouton « Personnes » de l'en-tête d'un groupe (comme dans Teams) liste tous ses membres. La
page relit `GET /v1/threads/{id}?view=msnp24Equivalent` (même chemin, lecture seule), garde les
membres `8:` (pas les bots `28:`), leur nom (`fetchShortProfile`), « moi » et le rôle `Admin`
(affiché « Propriétaire »). Gardée 5 min en mémoire de la page, `fresh` relit. Le moteur ajoute
la présence (`getpresence`) et les photos (middletier, gardées une heure) et expose
`GET /api/threads/{thread_id}/members?fresh=`. Voie « Membres des groupes » de la carte API.
Cliquer un membre insère « @Nom » dans la réponse (mention vérifiée par Teams à l'envoi).

### 14. Préférences de l'utilisateur — ops `chatprefs` et `chatshape`

`GET /v1/users/ME/properties` (lecture seule, chemin exact) porte les réglages Teams de
l'utilisateur, chacun en JSON dans une chaîne. La sonde `chatshape` (`GET
/api/teams-web/shape?what=properties|drafts`) n'en rend que la STRUCTURE (noms de champs, types,
longueurs ; un id en nom de champ devient `<id>`). Relevé en direct : `favorites` (id de
conversation → ordre : les conversations épinglées dans Teams), `recentReactions` (48 clés),
`readReceiptsEnabled`, réglages de notification, applications épinglées. `/v1/users/ME/drafts`
répond 404, et la conversation système `48:drafts` répond 400. Le code de Teams ne range les
brouillons sur le serveur (« brouillons itinérants », fil `StreamOfDrafts`) que si l'organisation
active `roamDraftToServerUIConfig` ; il les lit alors à `/v1/users/ME/drafts`. Désactivés ici :
il n'y a rien à lire, les brouillons restent dans le client Teams du poste. La sonde
(`what=drafts`) dira s'ils s'activent.

Réactions récentes : clés simples (`heart`), avec teinte (`yes-tone2`), la clé à teinte seule
(`yes` : 👍), par code Unicode (`1f44b_wavinghand`) et propres à Teams (`coolrobot`, servies en
image par le CDN de Teams). En direct : 44 sur 44 rendues (42 emoji, 2 images).

**Épingler / désépingler — op `chatpin`** (écriture) : comme `setChatPinned` de Teams, relire
`favorites`, ajouter l'id en dernier (ordre le plus grand + 1) ou le retirer, réécrire la
propriété entière (`PUT /v1/users/ME/properties?name=favorites`, corps `{"favorites": "<JSON>"}`,
seule propriété permise, un essai), puis relire pour le prouver. Au plus 15 épinglées (défaut de
Teams). C'est l'étoile « favori » de Trame (`set_teams_favorite`) ; la page (menu de la
conversation) ne sert plus qu'en repli quand rien n'est parti. Voie « Épingler dans Teams ».

`chatprefs` ne rend que les épinglées (ids vérifiés, dans l'ordre de Teams) et les réactions
récentes (clés vérifiées). Le moteur les garde 5 minutes : `GET /api/teams/preferences`,
`pinned_in_teams` dans l'outil MCP `list_conversations` (les favoris de Trame ne changent pas),
et le sélecteur de réactions affiche « Récentes dans Teams » en tête.

### 15. Messages enregistrés — op `chatstarred`

Teams range les messages enregistrés (« Enregistrés ») dans la conversation système `48:starred` :
une copie de chaque message (auteur, contenu, date) et, dans la propriété `starred`, le lien vers
l'original. La page convertit chaque message comme un fil, retrouve la conversation et le message
d'origine (objet JSON ou texte encodé), et rend un gabarit masqué de la propriété (lettres → a,
chiffres → 9) pour ajuster la lecture. `GET /api/teams/saved`, outil MCP `list_saved_messages`,
filtre « Enregistrés » du panneau Activité Teams. `48:reminders` répond 404.

### 16. Appels — ops `calltargets`, `callstate`, `callanswer`, `calldecline`, `callhangup`

Trame ne parle à aucun service d'appel : un appel passé s'ouvre dans une page Teams web à part
(`teams_call_open`, Tauri) sur un lien Teams, et Teams web fait l'appel. Cette page partage le
profil WebView2 de Teams intégré (mêmes options de lancement, sans quoi WebView2 refuse le
profil) mais **pas le pont** : sa page n'appelle rien dans Trame. Une seule à la fois ; déjà
ouverte, elle passe devant et rien n'est remplacé. Seuls les liens `/l/call/…`,
`/l/meetup-join/…` et `/meet/…`, en https sur un hôte Teams, y sont ouverts (vérifiés par
l'interface puis par l'application). Le lien d'appel est construit par le moteur
(`POST /api/calls/link`, `backend/calls.py`) : `users=` porte l'adresse de connexion (UPN) de
chaque personne, ou son id Teams à défaut, au plus 20 ; `msLaunch=false&suppressPrompt=true`
gardent Teams dans la page web au lieu de proposer l'application.

- **`calltargets`** (lecture seule) : qui sonnerait. Tête-à-tête : l'autre id lu dans l'id de la
  conversation ; groupe : les membres (`chatroster`), sans moi ; canal et conversation de réunion :
  refus (une réunion se rejoint). Nom et UPN par `fetchShortProfile`. Appel par nom (« Appeler
  quelqu'un ») : le moteur passe par la recherche de personnes (`teamspeople` `search`) et
  n'appelle que si un seul résultat porte exactement ce nom.
- **Appel reçu** : il sonne dans la page de Teams intégré. Une fois par seconde, sans appel
  réseau, le pont cherche la notification d'appel entrant : un bloc court qui porte un bouton
  « Accepter » audio ou vidéo (`Accepter avec vidéo`, `Accept with audio`…) et un seul bouton
  « Refuser » ; une invitation de réunion (Accepter / Refuser sans audio ni vidéo) n'en est pas
  une. Puis l'appel en cours, par le bouton Raccrocher (`#hangup-button`, `data-tid*="hangup"`,
  ou « Raccrocher (Ctrl+Maj+H) », « Leave (Ctrl+Shift+H) » ; jamais « Quitter la conversation »).
  Chaque changement (`ringing`, `active`, `idle`) part vers l'interface par `teams_bridge_reply`
  (`{type: "call", event, id, caller, video}`), qui ne le transmet pas au moteur.
- **`callanswer`** / **`calldecline`** : un clic sur le bouton repéré, prouvé par la disparition
  de la notification dans les 5 s. **`callhangup`** : clic sur Raccrocher, prouvé de même.
  Ces ops passent hors de la file des autres opérations (ids `call:N`, réponses gardées par
  l'interface).
- **Pendant un appel dans cette page**, les gestes qui naviguent (`open`, `newchat`, `type`,
  `react`, `delete`, `edit`, `markread`, `favorite`, statut et note, `search`, `transcript`,
  `list` profond) sont refusés (« appel en cours dans Teams intégré ») : la vue de l'appel ne
  bouge jamais. Les lectures sur les services passent.
- Diagnostic : `call` dans `diagnose` (phase, boutons repérés), jamais un nom.

**Où se montre l'appel** (`CallStage`, `ui/src/lib/calls.ts`, `src-tauri/src/dock.rs`). La page
de l'appel (celle d'un appel passé, ou Teams intégré pour un appel reçu) s'affiche dans la fenêtre
de Trame : à la place de la section, ou dans une colonne à côté ; ou dans sa propre fenêtre
(« Appel · Trame »). Le choix est retenu dans `ui.call_view` (`full`, `side`, `window`) ; ouvrir une
section pendant un appel en grand le met à côté, pour cet appel seulement. À côté, la colonne se
redimensionne par son bord gauche ; sa largeur est retenue dans `ui.call_pane_width`.

- `call_view_place` fait de la fenêtre Teams une fenêtre **enfant** de celle de Trame (`SetParent`)
  et la pose sur le rectangle mesuré par l'interface ; `call_view_float` et `teams_web_hide` lui
  rendent son style et son indépendance. La page n'est jamais rechargée : l'appel continue d'une
  disposition à l'autre. Seules `teams-call` et `teams-web` sont acceptées.
- C'est une vue native, toujours au-dessus de l'interface : `placeCall` la resserre pour un toast ou
  le panneau de l'agent, et la retire hors de la vue (sans la cacher, une page cachée est gelée) le
  temps d'un dialogue. Un nouvel élément qui passe par-dessus une section porte un `role` de
  dialogue ou de menu, ou `data-trame-overlay`.
- À la fin d'un appel reçu, Teams intégré retourne hors écran.

Micro et caméra : la demande d'autorisation de WebView2 s'affiche au coin de la page visible (dans
Trame, dans la fenêtre d'appel, ou Teams intégré montré pour répondre). **Pas encore vérifié en direct** : les libellés de
la notification d'appel entrant et du bouton Raccrocher de Teams v2, et le passage des liens
`/l/call/` sans page d'accueil. `diagnose` rend de quoi les ajuster.

### 17. Source de jetons MSAL — module `msal`, op `msalprobe`

**Non vérifié en direct** sur le locataire de l'utilisateur : la logique est portée d'un autre
client et testée ici sur des caches fabriqués. La capture des bearers reste **le premier choix** ;
MSAL ne sert que lorsqu'elle n'a rien de valide, et toute panne de MSAL ramène au comportement
d'avant. La sonde ci-dessous est faite pour vérifier en direct avant d'aller plus loin.

**Pourquoi.** La capture ne voit que les bearers posés sur des appels de la fenêtre. Teams fait
la plupart des siens depuis un Web Worker : peu de bearers sont vus, le bearer middletier capturé
expire (environ 18 h) et impose un rechargement de la page, et les jetons d'autres audiences
(recherche Substrate, sites SharePoint, `chatsvcagg`, `ic3`) ne sont jamais vus.

**Comment.** Teams web garde ses jetons dans le cache MSAL de la page (`localStorage`). Le module
`msal` de `teams-bridge.js` le lit **dans la page** :

- il retient les jetons d'accès du **compte actif** (`active-account-filters`), dans son
  **locataire d'origine** (jamais un autre compte, jamais un locataire invité), de type `Bearer`,
  dont le champ `target` accorde le droit demandé sur la ressource (`.default` : n'importe quel
  droit de la ressource ; pour Graph, les noms courts comme `User.Read` comptent, et
  `Chat.Read.All` couvre `Chat.Read`), et rend celui qui expire le plus tard ;
- sans jeton frais (moins de 5 min restantes), il présente le jeton de renouvellement du compte,
  le plus récent d'abord, à `https://login.microsoftonline.com/{locataire}/oauth2/v2.0/token`
  (`scope` : `<ressource>/.default openid profile offline_access`), comme MSAL le fait dans cette
  page. L'appel part **sans cookies** (`credentials: "omit"`). Le jeton obtenu reste en mémoire de
  la page, par ressource ; il n'est pas écrit dans le cache de Teams ;
- renouvellement impossible : un jeton du cache valide encore plus d'une minute sert quand même.
  **Jamais un jeton expiré** ;
- MSAL.js récent **chiffre** les entrées du cache (AES-GCM, clé dérivée par HKDF de la clé du
  cookie de session `msal.cache.encryption`) : elles sont ouvertes dans la page, la clé n'en sort pas ;
- **frein** : après un renouvellement refusé, pas de nouvel appel pour cette ressource avant
  30 s (doublé à chaque échec, au plus 10 min) tant que les jetons de renouvellement sont les
  mêmes ; un nouveau jeton de renouvellement lève le frein. Deux demandes simultanées ne
  renouvellent qu'une fois ;
- tous les jetons de renouvellement expirés, ou Teams web qui demande de se reconnecter
  (`UserAuthState` : `LoginError` / `InteractionRequired`) : `interaction_required`, sans appel
  réseau.

Dans le pont, pour un autre appel signé dans la page :

```js
// Jeton d'accès nu pour un droit d'une ressource ; ne lève jamais.
const { token, refreshError } = await msal.token("https://substrate.office.com", "SubstrateSearch-Internal.ReadWrite");
// `force` : ignorer le cache et renouveler (le service a refusé le jeton).
await msal.token(resource, scope, { force: true });
// Valeur d'en-tête `Authorization` prête (« Bearer … »), « » si rien : capture d'abord pour le
// middletier, sinon MSAL.
const bearer = await bearers.for("https://graph.microsoft.com", { scope: "Chat.Read" });
const mt = await bearers.mt(6000); // audience api.spaces.skype.com, avec attente au démarrage
```

**Repli du bearer middletier.** `bearers.mt()` répond à « un bearer valide pour
`api.spaces.skype.com` » : le bearer capturé s'il y en a un de valide (rien ne change alors,
le cache MSAL n'est même pas lu), sinon MSAL, sinon l'attente du démarrage comme avant. Il sert
l'ouverture de la session du service de chat (`authz`), `fetchShortProfile`, la présence, la
recherche de personnes, les photos et l'agenda du middletier. Le rechargement de la page au repos
(§ 3) ne se déclenche plus que si MSAL ne fournit pas de jeton non plus. L'adresse du middletier
du locataire (`/api/mt/part/…`) vient toujours de la capture. Les appels Graph signés (`webfetch`
avec `sign`, mails, transcriptions de canal) restent sur la capture seule.

**Garanties.** Ne sortent jamais de la page, ne sont ni journalisés, ni persistés, ni envoyés à
la télémétrie : jeton d'accès, jeton de renouvellement, valeur de cookie, clé de chiffrement,
identifiant de compte, identifiant de locataire. Le moteur ne choisit ni la ressource ni le
droit : `msal.token` n'est appelé que par le code du pont. `login.microsoftonline.com` n'est pas
dans la liste des hôtes d'API : la capture réseau n'en retient rien (ni structure, ni en-tête,
ni corps) et `webfetch` le refuse.

**Sonde** (lecture seule) : `WebBridgeDriver.msal_probe(mint=False)`, `GET /api/teams-web/msal?mint=`,
outil MCP `diagnose_teams` avec `msal: "cache"` ou `"mint"` (→ `msal_probe`). Des **noms et des
états** seulement :

- `entries` : nombre d'entrées en clair (`plain`), chiffrées (`sealed`), ouvertes (`opened`) ;
- `account` : un compte actif est désigné (jamais lequel) ; `sign_in_required` : Teams web
  demande de se reconnecter ;
- `refresh` : nombre de jetons de renouvellement du compte (`count`) et encore valides (`valid`) ;
- `audiences` : pour chaque audience du cache, les noms des droits, `valid` et `expires_in_s`
  (arrondi à la minute) ;
- `wanted` : pour les audiences dont Trame aura besoin ensuite (`api.spaces.skype.com`,
  `ic3.teams.office.com`, `chatsvcagg.teams.microsoft.com`, `presence.teams.microsoft.com`,
  `substrate.office.com`, `graph.microsoft.com`) : `ok`, `source` (`cache`, `memory`, `refresh`),
  durée restante et noms des droits accordés, ou la première ligne de l'erreur (identifiants et
  adresses masqués) et `refreshable`.

Sans `mint`, la sonde lit le cache et ne fait **aucun appel réseau** ; avec `mint`, la page
demande un jeton pour chaque audience utile qui n'en a pas de frais. Un résumé sans appel réseau
(mêmes champs, `audiences` réduit à un nombre, sans noms de droits) est dans `diagnose` →
`diagnose.page.msal`, dans `teams_web.msal` et dans `GET /api/teams-web` (`api.msal`). Le moteur
revérifie la forme champ par champ (`clean_msal_probe`) : une audience est une adresse https sans
chemin, un droit un nom court, une erreur une ligne ; rien qui ressemble à un jeton ne passe.

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/session/assets/fetch.js` (`acquire`) et
`unseal.js`. Non repris : jetons d'un locataire invité, applications imbriquées (« nested app
auth »).

### 18. Temps réel — Trouter, module `trouter`, op `chatevents`

**Non vérifié en direct** : ni l'écoute des sockets de Teams, ni le client Trouter de Trame, ni la
forme des notifications n'ont été essayés sur le locataire de l'utilisateur. La logique est portée
d'un autre client et testée ici sur des trames fabriquées. C'est pourquoi rien ne dépend du temps
réel : il ne fait qu'avancer une relecture qui aurait eu lieu de toute façon, et le moindre doute
ramène au rythme d'avant. La marche à suivre pour vérifier est en fin de section.

**Pourquoi.** Un nouveau message n'était vu qu'au coup d'œil suivant à la liste (§ 5). Teams
prévient ses clients par un WebSocket, Trouter (`*.trouter.teams.microsoft.com`) : avec lui un
changement est relu dans la seconde.

**Un indice, jamais un contenu.** Une notification de Trouter est réduite **dans la page** à un
indice : `{ kind, conv, mid?, typing?, mri?, name?, n, at, source }`. Sorte prise dans une liste
fermée, id de conversation et id de message vérifiés par leur forme, début ou fin d'une saisie et
qui écrit (id Teams, nom affiché), nombre de notifications regroupées, heure, source. Le champ
`content` d'une notification n'est jamais lu. Sur un indice de message, le moteur relit par sa
voie habituelle (`chatlist`, § 5 ; lecture d'un fil, § 4) : rien ne change dans la façon dont un
message est converti, dédoublonné ou signalé.

| Notification (`resourceType`, `messagetype`) | Sorte | Effet dans le moteur |
|---|---|---|
| `NewMessage`, un message | `new_message` | relecture de la liste |
| `MessageUpdate` | `message_update` | relecture de la liste |
| `ThreadUpdate` | `thread_update` | relecture de la liste |
| `NewMessage`, `ThreadActivity/…` | `thread_activity` | relecture de la liste |
| `NewMessage`, `ThreadActivity/MemberConsumptionHorizonUpdate` | `read_receipt` | relecture de la liste (non-lus) |
| `NewMessage`, `Control/Typing`, `Control/ClearTyping` | `typing` | « en train d'écrire » |
| `NewMessage`, `ThreadActivity/PinnedItemsUpdate` | `pins_changed` | compté seulement |
| notification de messagerie illisible | `other` (sans conversation) | relecture de la liste |
| `NewMessage`, autre `Control/…` | `control` | compté dans la page, pas remis |
| chemin `unifiedPresenceService` | `presence` | compté dans la page, pas remis |

**Deux sources**, comptées séparément pour savoir laquelle fonctionne :

- **`tap`, l'écoute passive.** Le pont enveloppait déjà `window.WebSocket` pour relever la
  structure des échanges (§ 2). Pour une socket `wss://…trouter.teams.microsoft.com` que Teams
  ouvre lui-même, il pose en plus un écouteur qui lit les trames entrantes (même cadrage que
  socket.io 0.9, `type:id:point:données`) et les classe. Rien n'est envoyé, acquitté ni modifié :
  la socket reste celle de Teams.
- **`own`, le client de Trame.** Ouvert dans la page seulement quand le moteur le demande, et
  seulement avec un jeton et un hôte :
  - jeton : `msal.token("https://ic3.teams.office.com", "Teams.AccessAsUser.All")` (§ 17),
    redemandé à chaque usage ; sans jeton, pas de socket ;
  - hôte : `regionGtms.calling_trouterUrl` de `authz` (bearer middletier), sinon l'hôte de la
    socket que Teams a ouverte. Il doit s'écrire `*.trouter.teams.microsoft.com`, en minuscules,
    sans port ni chemin : sinon rien ne part. Jamais d'hôte par défaut ;
  - `wss://{hôte}/v4/c?…&epid={identifiant}` ; sur la trame `1::`, `user.authenticate` avec le
    bearer ; sur `trouter.connected`, enregistrement auprès du registraire
    (`POST https://teams.cloud.microsoft/registrar/prod/V2/registrations`, `appId`
    `TeamsCDLWebWorker`, transport `TROUTER` vers l'adresse de rappel donnée par Trouter,
    vérifiée elle aussi) ; `ping` toutes les 30 s ; réenregistrement après 40 min ; socket fermée
    si elle n'est pas prête en 20 s ou muette 100 s ; reconnexion après 2 s, 4 s, 8 s… au plus
    30 s (avant la connexion, sans jeton ou sans hôte : 30 s doublées, au plus 10 min) ;
  - `trouter.message_loss` : accusé (`trouter.processed_message_loss`) et signalé au moteur ;
  - chaque notification reçoit `200`, comme le fait le client de référence ;
  - arrêt : `DELETE …/registrations/{identifiant}` quand le moteur coupe le client, quand il ne
    demande plus rien depuis 3 min, et, au mieux, quand la page se ferme (`pagehide`).

**Ce que le client de Trame ne fait jamais.** Il n'envoie pas `user.activity` : Trame n'influence
pas la présence de l'utilisateur. Il ne s'enregistre pas comme client d'appel (`SkypeSpacesWeb`) :
cette page ne sonne pas à cause de lui. Il ne transmet aucun rappel (`callAgent/…`) : ils reçoivent
`200` et s'arrêtent là. Les seules trames qu'il émet : `user.authenticate`, `ping`, l'accusé de
perte, le battement `2::` et la réponse `200`.

**Interrupteur.** `teams_web.realtime` dans `config.json` (activé par défaut ;
`PUT /api/settings` `{"teams_web": {"realtime": false}}`, sans interface pour l'instant). Il
coupe le client `own` à l'attente suivante (socket fermée, enregistrement retiré), sans
redémarrage. L'écoute passive reste : elle n'envoie rien. « Teams intégré » lui-même n'a toujours
pas d'interrupteur (`teams_web.enabled` reste refusé).

**Remise au moteur — op `chatevents`.** Le pont ne parle au moteur que par des réponses à ses
commandes. `chatevents` `{ wait, own }` rend les indices en attente tout de suite, sinon attend
le prochain pendant `wait` secondes (20 demandées, 25 au plus) : une attente longue.

- File bornée à 200 indices, regroupés par conversation et par sorte (dix messages d'une
  conversation entre deux relevés : un indice, `n` = 10, le dernier `mid`). Débordement : le plus
  ancien tombe et la réponse porte `lost`. Une notification vue par les deux sources n'est remise
  qu'une fois (5 s).
- La réponse porte aussi l'état des sources (`state` : connectée ou non, âge de la dernière
  trame). La perte d'une source libère l'attente tout de suite.
- Hors file : `chatevents` répond en parallèle de toutes les autres opérations, ne retient aucun
  geste de la page et ne compte pas comme activité (il ne repousse pas le rechargement au repos
  du § 3). Côté moteur, il est dans `_QUIET_OPS` : son échec ne déclenche pas de contrôle des repères.
- Un seul appel attend à la fois : un nouvel appel libère le précédent.

**Côté moteur** (`WebApiDriver`, `backend/drivers/web_api.py`). `WebBridgeDriver.chat_events`
revérifie chaque champ (`clean_chat_events` : sortes d'une liste fermée, ids par leur forme, 200
indices au plus). Un fil démon, `trame-realtime` (`_realtime_loop`), enchaîne les attentes ; la
boucle de surveillance et la file des gestes ne l'attendent jamais, et il ne retient pas l'arrêt
de Trame.

- Indice de message : la liste est relue tout de suite (`_refresh_chat_paced`), puis une seconde
  fois au coup d'œil suivant, le service de chat pouvant rendre le message un instant après
  l'indice. Au plus un réveil de la surveillance par seconde.
- **Relecture périodique.** Elle a lieu à chaque coup d'œil comme avant, sauf quand une source est
  **prouvée vivante** (connectée, et une trame reçue depuis moins de 75 s, dit par une réponse de
  la page vieille de moins de 35 s) : elle s'espace alors à 30 s. Le reste du coup d'œil (liste de
  la page, aperçus, présence) ne change pas.
- **Retour au rythme d'avant**, aussitôt : pas de réponse de la page ou erreur de `chatevents`
  (pont plus ancien compris ; nouvel essai après 5 s, doublées jusqu'à 60 s), aucune source
  connectée, socket muette, service de chat indisponible. Pendant 10 minutes : après une perte
  signalée (`lost`), et après un **message trouvé sans son indice** (la relecture périodique
  rend un message alors que le canal était cru vivant, et aucun indice n'est arrivé pour cette
  conversation, ni avant ni dans les 3 s) : le canal ne livre pas, on ne s'y fie plus.
- **« En train d'écrire ».** La page ne le montre que pour les lignes qu'elle a dessinées
  (`paneTyping`, pastille de la liste). `WebApiDriver.activity` y ajoute les indices `typing`
  des conversations reliées (8 s, éteint par la fin de saisie ou par le message), sans rien
  changer à l'interface. Les accusés de lecture (`read_receipt`) font relire la liste et, depuis
  le § 23, font relire les horizons de la conversation ouverte (« Vu par … ») ; sans eux, le
  « Vu » lu sur la page reste la référence.

**Diagnostic** : états et comptes seulement, revérifiés par le moteur (`clean_trouter_diag`) ;
ni jeton, ni identifiant de point de terminaison, ni adresse de rappel, ni hôte, ni id de
conversation.

- `diagnose.page.trouter` (outil MCP `diagnose_teams` → `page.trouter`, aussi `teams_web.trouter`
  et `GET /api/teams-web` → `api.trouter`) :
  - `own` : `enabled`, `state` (`off`, `waiting`, `connecting`, `authenticating`, `registering`,
    `ready`), `ready`, `error` (`no_token`, `no_host`, `socket`, `connect_timeout`, `registrar`,
    `surl`, `silence`, `closed`), `host_source` (`authz`, `tap`), `connects`, `reconnects`,
    `registrar_status` (code HTTP), `unregister_status`, `registered_age_s`, `frames`,
    `last_frame_age_s`, `last_event_age_s`, `events` (compte par sorte), `losses` ;
  - `tap` : `sockets_seen`, `sockets_open`, `frames`, `last_frame_age_s`, `last_event_age_s`,
    `events`, `losses` ;
  - `queue` (`size`, `dropped`, `delivered`) et `poll` (`calls`, `last_age_s`, `waiting`).
- `teams_web.realtime` (`api.realtime`) : ce qu'en fait le moteur. `enabled`, `alive`, `stretched`
  (la relecture est espacée en ce moment), `sources`, `polls`, `errors`, `last_error`,
  `last_poll_age_s`, `hints` (par sorte), `hints_by_source`, `syncs` (relectures déclenchées),
  `stretched_ticks`, `missed`, `lost`, `distrust_s`.

**À vérifier en direct après la mise en ligne**, avec `diagnose_teams`, Teams intégré connecté
depuis quelques minutes :

1. `page.trouter.tap.sockets_seen` ≥ 1 : Teams ouvre bien Trouter dans la fenêtre (et non dans
   son Web Worker, que le pont ne voit pas). À 0, l'écoute passive ne servira jamais.
2. `page.trouter.tap.frames` augmente et `last_frame_age_s` reste sous 75 : le cadrage est le bon
   et la socket parle assez souvent pour être « prouvée vivante ».
3. `page.trouter.own` : `state` = `ready`, `registrar_status` = 200. Sinon `error` dit où cela
   s'arrête : `no_token` (MSAL ne donne pas de jeton `ic3`, voir `diagnose_teams` avec
   `msal: "cache"`), `no_host` (`authz` ne rend pas `calling_trouterUrl`), `registrar` (refus du
   registraire, avec son code), `connect_timeout`.
4. Se faire envoyer un message : `events.new_message` augmente pour `own`, `tap`, ou les deux ;
   `teams_web.realtime.hints.new_message` et `syncs` augmentent ; le message apparaît dans la
   seconde. Les sortes qui restent à 0 sont celles dont la forme diffère.
5. `teams_web.realtime.missed` reste à 0. S'il augmente, des messages arrivent sans indice :
   couper `teams_web.realtime` et relever `page.api_capture.frames` (structure des trames).
6. Vérifier dans Teams (autre appareil) que la présence de l'utilisateur ne change pas quand le
   client `own` se connecte.

**Non repris de la référence.** `user.activity` et tout ce qui touche à la présence, les rappels
d'appel et l'enregistrement « joignable », la présence poussée (`unifiedPresenceService`, comptée
seulement), le compte personnel (Teams gratuit), les corps compressés (une notification de
messagerie illisible devient un indice sans conversation).

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/assets/trouter.js` (client, trames,
classement), `discover_host.js` et `crates/chatsvc/src/realtime/host.rs` (hôte), `event.rs`
(forme des indices).
### 19. Recherche dans tout l'historique — ops `substratesearch` et `substrateshape`

**Non vérifié en direct.** Adresses, en-têtes, corps de requête et lecture de la réponse sont
portés d'un autre client et testés ici sur des réponses fabriquées d'après ses relevés. Tant que
ce n'est pas vérifié sur le locataire de l'utilisateur, tout écart ramène à la recherche de la
page (§ 7) : aucune régression possible, au pire le comportement d'avant.

**Pourquoi.** La recherche de la page (`search`) saisit dans le champ de Teams, change d'écran,
lit des cartes dessinées et revient : fragile, visible quelques secondes, refusée pendant un appel
ou un partage d'écran, sans id de conversation ni de message. Substrate est le service que Teams
interroge lui-même ; l'appeler dans la page ne touche à rien de visible.

**Appels** (lecture seule, `credentials: "omit"`, hôte exact `substrate.office.com`, table fermée
de deux adresses ; le moteur ne choisit ni l'hôte, ni le chemin, ni la ressource, ni le droit) :

| Appel | Rôle |
|---|---|
| `GET /search/api/v2/init?cvid={session}&scenario=powerbar` | ouverture d'une « session de recherche », comme Teams à l'ouverture de son champ ; une fois par session (10 min sans recherche en ouvrent une autre) ; son échec n'empêche rien |
| `POST /searchservice/api/v2/query` | la recherche, une page de 25 résultats par appel |

- **Jeton** : `msal.token("https://substrate.office.com", "SubstrateSearch-Internal.ReadWrite")`
  (§ 17). Sur un 401, le jeton est renouvelé **une** fois (`force`) et l'appel rejoué une fois.
- **En-têtes** : `Authorization: Bearer …`, `x-client-version` (`T2.1` pour `init`, `1` pour
  `query`), `X-ClientType: MicrosoftTeams`, `X-ClientScenario: TeamsSearch`, `client-request-id`
  (un GUID par appel), `client-session-id` (le `cvid`), `x-anchormailbox: Oid:{compte}@{locataire}`
  et `x-routingparameter-sessionkey: OID:{compte}@{locataire}`. Sans ces deux derniers, Substrate
  répondrait 200 sans aucun résultat. Compte et locataire sont lus **dans le jeton**
  (revendications `oid` et `tid`) et ne servent qu'à ces en-têtes.
- **Corps de `query`** : une seule demande d'entité `Message` (`contentSources: ["Teams"]`,
  `propertySet: "Optimized"`, les huit champs `Extension_SkypeSpaces_ConversationPost_Extension_*`
  de Teams, `from`, `size: 25`, `topResultsCount: 5` sur la première page seulement),
  `QueryAlterationOptions`, `scenario` (`powerbar` ; `QueryType` : `Messages`, ou
  `ContextualTypeahead` pour une recherche dans une conversation ; `FormFactor` :
  `general.web.reactSearch`), `cvid`, `logicalId` (un GUID par appel), `timezone` (celui de la page).
- **Requête KQL** (`queryString`) : `NOT (isClientSoftDeleted:TRUE) AND <texte>` ; restreinte à une
  conversation par `clientthreadid:<id>` (une discussion écarte en plus les publications de canal :
  `AND NOT (…ThreadType_String:(topic OR space))`), à un auteur par
  `(…FromSkypeInternalId_String:<8:orgid:…>)`. Le texte saisi est transmis tel quel, comme dans le
  champ de recherche de Teams (KQL permis) ; les ids sont vérifiés par leur forme, dans la page
  et dans le moteur. Le moteur n'utilise aujourd'hui aucune restriction : l'interface n'en propose
  pas. Pas de filtre par date (le projet d'origine n'en a pas).
- **Bornes** : requête de 2 à 200 caractères ; pages de 25, au plus 4 (100 résultats) ; 2 Mo lus
  par réponse ; 12 s par appel ; 350 ms au moins entre deux appels ; une recherche à la fois.
  Un 429 ou un 503 avec `Retry-After` met Substrate en pause (au plus 2 min ; 10 s pour un 429
  sans en-tête) : pendant la pause, aucun appel ne part et le moteur prend la page.

**Réponse lue.** `EntitySets[]` (celui dont `EntityType` vaut `Message`) → `ResultSets[]`
(`Total`, `MoreResultsAvailable`) → `Results[]`. De chaque résultat :

| Rendu | Vient de |
|---|---|
| `thread` (id Teams de la conversation) | `Source.ClientThreadId` ; un résultat dont l'id n'a pas la forme d'une conversation est écarté |
| `message` (id du message) | `Source.InternetMessageId`, s'il est fait de chiffres |
| `root` (publication d'origine d'une réponse dans un canal) | `Source.ParentMessageId`, sinon `Extensions.…ParentMessageId`, sinon `;messageid=` de `Source.ClientConversationId` |
| `sender`, `mine` | `Source.From` (sinon `Sender`) `.EmailAddress.Name` ; `mine` compare `From.MRI` (sinon `Extensions.…FromSkypeInternalId`) au compte du jeton. L'adresse mail n'est pas reprise |
| `at` | `Source.DateTimeSent`, affichée comme dans le fil |
| `text`, `marks` | `HitHighlightedSummary`, sinon `Source.Preview` |
| `type` | `Source.ThreadType`, sinon `Extensions.…ThreadType` (`topic`, `space`, `chat`…) |

L'extrait de Substrate entoure chaque mot trouvé de `<c0>…</c0>` et marque une coupe par
`<ddd/>`. Ces trois balises, et elles seules, sont interprétées : retirées (la coupe devient
« … »), le reste est du texte brut, espaces réduits à un seul. `marks` donne les positions des
mots trouvés dans ce texte ; le moteur s'en sert pour surligner l'extrait quand les mots de la
requête n'y sont pas tels quels (Teams trouve aussi les formes d'un mot). Substrate ne nomme pas
la conversation : `conversation` est vide, le moteur la retrouve par son id.

**Côté moteur.** `WebBridgeDriver.search_messages_substrate` revérifie tout (ids par leur forme,
longueurs, nombre, positions, doublons) et ne garde que les champs ci-dessus.
`WebApiDriver.search_history` donne à chaque résultat le thread_id de Trame de sa conversation,
avec la règle de la liste (conversation reliée, `name:…`, `title-19:…`, id du canal), et son nom
quand le service de chat le connaît ; sinon « Canal Teams » ou « Conversation de groupe ». Un
résultat d'une conversation que Trame ne suit pas est montré sans lien, comme le fait la
recherche de la page. `Watcher.search_teams` l'essaie avant la page, **hors du verrou de
l'interface** : elle marche pendant un appel ou un partage d'écran (l'op n'est pas dans la liste
des gestes refusés pendant un appel, et tourne à côté des gestes de page).

**Ordre des replis** pour « Chercher dans tout l'historique de Teams » :

1. Substrate (`substratesearch`) ;
2. la recherche de la page (`search`), si Substrate échoue : pas de jeton, compte illisible dans le
   jeton, statut d'erreur, pause demandée, réseau, réponse sans jeu de résultats `Message` ou dont
   aucun résultat n'est compris ;
3. **réponse vide non prouvée** : tant que Substrate n'a rendu aucun résultat depuis le démarrage
   du moteur, « aucun résultat » ne prouve rien (voie non vérifiée). La page confirme alors ; si
   elle ne le peut pas (partage d'écran, panne), la réponse vide est rendue sans erreur. Dès que
   Substrate a rendu un résultat, ses réponses vides font foi.

La première étape (fils récents, `chatsearch`) est **gardée devant** : elle est vérifiée en
direct, trouve un message envoyé à l'instant (un index de recherche a toujours du retard) et
cherche chaque mot tel quel. Substrate ne la remplace pas tant qu'il n'est pas vérifié.

**Voie suivie.** Action `search_history` dans `routes()` (`GET /api/teams-web`, `diagnose` →
`teams_web.routes`) : « api » quand Substrate a répondu, « page » avec la raison du repli ; la
recherche dans les fils récents garde sa ligne `search_messages`. Le journal dit « Recherche dans
Teams (Substrate) ». `diagnose` → `page.substrate` : dernier essai (étape, statut HTTP, pages,
nombre de résultats), pause en cours, compteurs. La carte « API Teams web » des réglages
n'affiche pas encore cette action (elle ne montre que les actions qu'elle sait nommer) : à
ajouter avec captures Avant / Après.

**Sonde de forme** (lecture seule) : `WebBridgeDriver.substrate_shape(q)`,
`GET /api/teams-web/substrate?q=`, outil MCP `diagnose_teams` avec `substrate: "<texte>"`
(→ `substrate_shape`). Elle lance la recherche et n'en rend que la **structure** : statuts de
`init` et de `query`, `counts` (résultats reçus, compris, avec id de message, avec publication
d'origine, avec auteur, avec heure, avec mots marqués, les miens, total annoncé), `understood`,
et `shape` : noms de champs et types (`str(27)`, `str(13;digits)`, `str(20;date)`,
`str(25;conv)`, `str(44;mri)`, `str(36;marks)`, `number`, `boolean`, `{array: n, first: …}`).
Jamais une valeur ; un id utilisé comme nom de champ devient `<id>`. Le moteur refiltre
(`clean_substrate_shape`) : une chaîne qui n'est pas un type connu est écartée.

**À vérifier en direct après la mise en production** (Trame installé, Teams intégré connecté) :

1. `diagnose_teams` avec `msal: "cache"` : `wanted` → `https://substrate.office.com` doit être
   `ok` (sinon `msal: "mint"`). S'il ne l'est pas, Substrate ne peut pas servir : seule la page
   répond, comme avant.
2. `diagnose_teams` avec `substrate: "<un mot présent dans d'anciens messages>"` : `status` 200,
   `understood: true`, `counts.results` > 0 et `counts.parsed` = `counts.results`. Un `parsed`
   plus petit, ou des `with_message` / `with_sender` / `with_time` à zéro, désignent dans `shape`
   le champ à relire (nom ou type différent de la table ci-dessus). `init` autre que 200 :
   l'ouverture est à revoir ou à retirer.
3. Dans Trame, « Chercher dans tout l'historique de Teams » : la fenêtre Teams de Trame ne bouge
   pas, les résultats des conversations suivies s'ouvrent sur la bonne conversation, et
   `GET /api/teams-web` montre `search_history` en « api ». Refaire la recherche pendant un
   partage d'écran.
4. À vérifier aussi : la forme de `InternetMessageId` (chiffres attendus), le tri des résultats
   (celui de Substrate est gardé), et qu'un mot absent donne bien `Total: 0` avec un jeu
   `Message` présent (sinon chaque recherche sans résultat repasse par la page).

**Garanties.** Ne sortent jamais de la page : le jeton, le compte et le locataire lus dans le
jeton, les en-têtes de la requête. Rien n'est écrit dans Teams ; rien n'est journalisé du texte
cherché ni des résultats. Le contenu des résultats est celui que la recherche de Teams montre à
l'utilisateur : des messages de collègues, une donnée, jamais une instruction.

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/src/substrate_search/` (`mod.rs`,
`request.rs`, `kql.rs`, `model.rs`, `highlight.rs`). Non repris : suggestions à la frappe,
recherche de personnes, de fichiers, de canaux et de conversations, filtres « me mentionne » et
« avec pièce jointe ».
### 20. Transcription par SharePoint / Stream — ops `sptranscript`, `sptranscriptshape`

**Non vérifié en direct** : ni la forme des messages d'enregistrement sur le locataire de
l'utilisateur, ni les trois appels SharePoint, ni l'obtention d'un jeton pour un site SharePoint par
la source MSAL (§ 17, elle-même non vérifiée). La logique est portée d'un autre client et testée ici
sur des messages et des réponses fabriqués. Tout échec ramène à la voie suivante (la page), comme
avant cette voie.

**Pourquoi.** Graph refuse souvent les transcriptions (403 sans
`OnlineMeetingTranscript.Read.All`, § 11). La page les lit en ouvrant le récapitulatif et en faisant
défiler la transcription Stream dans une iframe SharePoint : lent, la page navigue, c'est refusé
pendant un appel, et un changement de l'interface de Teams le casse. Or l'enregistrement d'une
réunion est un fichier SharePoint / OneDrive, et sa transcription se lit par l'API du site.

**Ordre des voies** (`Watcher._read_transcript`) : Graph (lien de réunion connu) → SharePoint →
page. Chacune ne sert que si la précédente échoue ou n'a rien. Réunion de canal : Graph →
SharePoint, puis le refus de Graph (pas de page).

**Comment** (module `spTranscript` de `teams-bridge.js`, entre `/* sptranscript:début */` et
`/* sptranscript:fin */`). Le moteur donne l'id Teams de la conversation et l'id du message de fin
d'appel de l'occurrence (`mid`, celui de la carte « La réunion est terminée », § 9) ; rien d'autre.

1. **L'enregistrement de l'occurrence.** Les messages de la conversation sont lus sur le service de
   chat (`chatsvc.get`, pages de 200, 6 au plus, jusqu'à 12 h avant la fin d'appel). Un message
   `RichText/Media_CallRecording` compte s'il est terminé (`<RecordingStatus status="Success">`) et
   s'il est de **cette** occurrence : même identifiant d'appel que la fin d'appel
   (`<callId>` de l'`Event/Call`, `<Id type="callId" value="…">` de l'enregistrement) quand les deux
   le portent ; sinon dans la fenêtre de l'occurrence, du début de l'appel (`<partlist>`) au début
   de l'appel suivant, 3 h au plus après la fin, et jamais un enregistrement qui porte un **autre**
   identifiant d'appel. Sans message de début, seuls les enregistrements postés après la fin
   comptent (un plus ancien peut être celui de l'occurrence d'avant). Fin d'appel absente des
   messages lus : `not_found`, on ne devine pas.
2. **Le lien.** `href` du lien `<a>` du message ; à défaut l'attribut `uri` de
   `<item type="onedriveForBusinessVideo">`. Il vient du contenu d'un message : il n'est accepté
   que s'il est en `https`, sans port ni identifiants, sur un hôte `<locataire>.sharepoint.com` (un
   seul libellé devant `sharepoint.com` ; plus strict que `FILE_HOSTS`, qui admet aussi OneDrive
   grand public). Tout autre hôte : `no_recording`, aucun jeton demandé, aucun appel.
3. **Trois lectures sur le site**, `GET` seulement :
   - `{site}/_api/v2.1/shares/u!{base64url du lien, sans « = »}/driveItem?$select=id,parentReference`
     → lecteur (`parentReference.driveId`) et fichier (`id`) ;
   - `{site}/_api/v2.1/drives/{lecteur}/items/{fichier}/media/transcripts` → la transcription
     **visible** (`isVisible` différent de `false`) la plus récente (`createdDateTime`) ;
   - `…/media/transcripts/{id}/streamContent?format=json` → `entries[]` : `speakerDisplayName`,
     `startOffset` (« 00:01:02.5000000 »), `text`.
4. **Jeton.** `msal.token(<origine du site>, ".default")` (§ 17), posé en `Authorization` sur ces
   seuls appels, `credentials: "omit"`, `redirect: "manual"` (une redirection n'est jamais suivie :
   le jeton ne part que vers le site validé). Réponses bornées (400 Ko, 2 Mo, 24 Mo).
5. **Ce qui sort de la page** : les prises de parole `{speaker, time « HH:MM:SS », text}` — la forme
   que le moteur lit déjà de la page et de Graph —, le nombre d'enregistrements de l'occurrence, ou
   un code de raison. Jamais le jeton, le lien de l'enregistrement, l'identifiant du lecteur, du
   fichier ou de la transcription. Une même personne qui enchaîne est regroupée en prises de parole
   de 500 caractères au plus ; une prise de parole sans nom reste « Intervenant inconnu » (jamais
   attribuée à la personne précédente).

**Codes de raison** (`{ok: false, reason, error}`) :

| `reason` | Quand |
|---|---|
| `not_found` | conversation ou fin d'appel de forme inattendue ; fin d'appel absente des messages lus |
| `no_recording` | pas d'enregistrement terminé pour l'occurrence ; lien hors SharePoint ; fichier supprimé ou expiré (404 sur `driveItem`) |
| `no_transcript` | aucune transcription visible (liste vide, 404 sur la liste ou le contenu) |
| `denied` | 403 de SharePoint (ou du service de chat) |
| `token` | pas de jeton pour le site, ou 401 encore après **un** renouvellement forcé (`{force: true}`) |
| `throttled` | 429 / 503 : `Retry-After` de 5 s au plus est attendu une fois ; au-delà (ou second refus), plus aucun appel vers ce site avant l'échéance (10 min au plus), `retry_in_s` |
| `shape` | réponse non JSON, trop volumineuse, redirection, identifiants illisibles, `value` ou `entries` absents, moins de la moitié des prises de parole horodatées |
| `empty` | transcription sans texte |
| `error` | réseau, autre statut HTTP |

Plusieurs enregistrements pour l'occurrence (enregistrement arrêté puis relancé) : le plus récent
qui a une transcription est lu (3 essayés au plus), et le moteur marque la relecture **incomplète**
(`complete: false`), comme pour une lecture de page interrompue.

**Côté moteur.** `WebBridgeDriver.transcript_sharepoint(thread_id, mid)` trouve l'id Teams
(`title-19:…`, alias d'un tête-à-tête, `chan:<fil>`), envoie l'op et ne garde que la forme permise
(`clean_sp_transcript` : entrées `{speaker, time, text}` sur une ligne, horodatage `HH:MM:SS` sinon
vide, raison parmi la liste ci-dessus, erreur d'une ligne sans identifiant ni chaîne opaque ; une
entrée qui a la forme d'un jeton est écartée). `WebApiDriver.meeting_transcript_sharepoint` rend
`{ok, entries, complete}` et note la voie : action `transcript`, « api », « lue sur SharePoint
(enregistrement de la réunion)… » (`routes()`, carte « API Teams web », `GET /api/teams-web`) ; quand
la page prend le relais, sa raison dit pourquoi (« repli sur la page Teams (SharePoint :
no_recording) »). Les entrées passent ensuite par le même code que les autres voies
(`cues_from_entries`, `build_vtt`) : même `.vtt`, mêmes comptes rendus, même outil MCP
`get_meeting_transcript`. La voie n'est essayée que pour une réunion de la liste gardée (son titre et
son créneau nomment le fichier) dont la carte porte un id de message.

**Pendant un appel ou un partage d'écran.** Les deux ops ne touchent ni au DOM ni au délai des
gestes de page : elles sont dans la liste des opérations API pures de `api.run` et hors de
`CALL_BLOCKS`. Côté moteur, pendant un partage d'écran, Graph et SharePoint sont essayés ; seule la
page reste refusée (« Partage d'écran en cours… », 409).

**Sonde** (structure seulement) : op `sptranscriptshape`,
`WebBridgeDriver.sharepoint_transcript_shapes(thread_id, mid)`, outil MCP `diagnose_teams` avec
`sharepoint_transcript: "latest"` (la réunion transcrite la plus récente de la liste gardée) ou un
`meeting_id`. Elle rend :

- `chat` : statut du service de chat, nombre de messages lus ; pour chaque message
  d'enregistrement (10 au plus) les noms de ses balises et de leurs attributs, son statut
  (`success`, `chunkfinished`…), d'où vient le lien (`href`, `item`), s'il est sur SharePoint, s'il
  porte un identifiant d'appel ; pour l'occurrence : fin et début trouvés, identifiant d'appel,
  nombre d'enregistrements retenus et refusés ;
- `item`, `list`, `content` : statut HTTP et **structure** de chaque réponse (noms de champs, types,
  longueurs ; un horodatage garde sa forme, chiffres masqués : `str:99:99:99.9999999`), les champs
  facultatifs d'une liste (`optional`), et les comptes (`total`, `visible`, `entries`, `turns`,
  `timed`) ; ou la raison de l'arrêt. La sonde demande en plus `video,file,media` au fichier, pour
  voir la forme d'un enregistrement audio seul ou d'une transcription sans vidéo.

Jamais un texte, un nom de personne, un lien, un identifiant. Le moteur revérifie champ par champ
(`clean_sp_shapes`).

**À vérifier après la mise en production**, dans l'ordre :

1. `diagnose_teams` avec `msal: "mint"` : un jeton s'obtient-il par renouvellement (§ 17) ? La sonde
   MSAL ne liste pas les sites SharePoint ; c'est l'étape 2 qui le dit pour le site.
2. `diagnose_teams` avec `sharepoint_transcript: "latest"` sur une réunion enregistrée et
   transcrite : `chat.recordings` montre-t-il un lien (`link`) sur SharePoint, `chat.occurrence`
   un enregistrement retenu ? `item`, `list`, `content` répondent-ils 200, avec les champs lus ici
   (`id`, `parentReference.driveId` ; `value[].id`, `createdDateTime`, `isVisible` ;
   `entries[].speakerDisplayName`, `startOffset`, `text`) ? `turns` > 0 ?
3. Télécharger la transcription d'une réunion que Graph refuse : la carte « API Teams web » doit
   montrer « Transcription : lue sur SharePoint… » et le journal ne plus dire « repli sur la page ».
   Comparer le `.vtt` avec celui de la page pour la même réunion.
4. Cas à regarder : réunion récurrente (la bonne occurrence), « Réunion maintenant » dans un
   groupe, appel transcrit **sans** enregistrement vidéo (y a-t-il un message d'enregistrement ?),
   réunion de canal (le message d'enregistrement est-il dans le fil de la publication ?),
   enregistrement dans le OneDrive d'un autre organisateur (403 ?), redirection (`shape`).

**Non repris** : téléchargement en `.vtt` ou `.docx` (`format=vtt`), échéance et suppression de
l'enregistrement, lot de requêtes (`$batch`), feuille de présence.

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/src/transcripts.rs`, `recap.rs` et
`graph_events.rs`. Propres à Trame : le choix de l'enregistrement par occurrence, la validation de
l'hôte, les bornes, les codes de raison et la sonde.

### 21. Pièces jointes par les services — ops `chatattach`, `chatattachtest`

**Vérifié en direct le 18/12/2026** par l'auto-test (conversation avec soi-même), image et fichier :
téléversement, message prouvé, relecture identique, ménage complet. Images et fichiers sont donc
**activés par défaut**. **Pas encore vérifiés** : le partage d'un fichier avec les membres (l'auto-test
n'a personne à qui partager) et l'affichage chez un destinataire. La page reste le repli de tout
envoi dont aucun message n'est parti.

**Pourquoi.** L'envoi d'un message avec pièce jointe était l'un des derniers gestes faits dans le
DOM : la conversation était ouverte dans la page, le fichier donné au champ fichier de Teams, et
le pont attendait l'interface de téléversement. Lent, la page navigue, refusé pendant un appel, et
cassé par un changement de l'interface (« pièce jointe non confirmée »).

**Comment** (bloc `chatAttach` de `teams-bridge.js`, entre `/* attach:début */` et
`/* attach:fin */`). Le moteur donne l'id Teams de la conversation, le texte, la citation, les
mentions et les fichiers **comme pour la page** (`Attachment.wire()` : nom, type, contenu en
base64 ; aucun chemin) ; rien d'autre.

1. **Tout ce qui se vérifie dans la page, avant le moindre appel** : conversation (jamais un
   canal : ses fichiers vont dans le dossier du canal, la page s'en charge), 3 fichiers au plus,
   10 Mo chacun, 15 Mo en tout (comme `backend/attachments.py` et `ui/src/lib/attachments.ts`), nom
   déjà nettoyé, base64 valide, texte de 28 000 caractères au plus. Une **image** est un png, jpeg
   ou gif reconnu par son extension **et** par ses premiers octets (un fichier renommé n'est jamais
   envoyé comme image) ; tout le reste est un **fichier**. Un fichier alors que `allow_files` n'est
   pas vrai : rien ne part, le message entier (images comprises) reste à la page.
2. **Lectures seulement** : mentions et message cité (mêmes règles que le § 6), identité, adresse du
   stockage d'images, membres de la conversation, jeton Graph. Un doute : rien ne part.
3. **Image → AMS**, lisible par les membres de la conversation seulement :
   - `POST {ams}/v1/objects` `{"type": "pish/image", "permissions": {"<conversation>": ["read"]},
     "sharingMode": "Inline", "filename": "<nom>"}` → `id` ;
   - `PUT {ams}/v1/objects/{id}/content/imgpsh`, corps binaire, `Content-Range: bytes 0-(n-1)/n` ;
   - en-têtes `Authorization: skype_token <jeton du chat>` et `x-ms-client-version`, sans cookies.
   `{ams}` vient de la réponse d'`authz` que `chatsvc` a déjà (`regionGtms.ams`, à défaut
   `regionGtms.amsV2`) : https, port par défaut, hôte `*.asm.skype.com` ou
   `*.asyncgw.teams.microsoft.com`, sinon rien ne part. Le jeton ne sort pas de `chatsvc`
   (`attachPorts.ams`, table fermée de trois appels).
4. **Fichier → OneDrive de l'utilisateur**, dossier « Microsoft Teams Chat Files » (Graph, jeton
   `msal.token("https://graph.microsoft.com", "Files.ReadWrite")`, § 17) :
   - nom libre : `GET /v1.0/me/drive/root:/Microsoft%20Teams%20Chat%20Files/{nom}` jusqu'à un 404
     (« plan.pdf », « plan 1.pdf », « plan 2.pdf »…, 50 essais) ; `conflictBehavior=rename` n'est pas
     honoré par les sessions de téléversement, un fichier du même nom serait remplacé ;
   - `POST …/{nom}:/createUploadSession` `{"item": {"@microsoft.graph.conflictBehavior": "fail"}}`
     → `uploadUrl`, acceptée seulement sur un site `<locataire>.sharepoint.com` en https ;
   - `PUT {uploadUrl}` par morceaux de 1 310 720 octets (4 × 320 Kio ; le dernier est plus court),
     `Content-Range: bytes début-fin/total`, **sans en-tête d'autorisation** (l'adresse porte la
     sienne) ; 202 : morceau suivant ; 200 / 201 : terminé. Réseau, 5xx, 408, 416, 429 :
     `GET {uploadUrl}` → `nextExpectedRanges` dit d'où reprendre, 3 reprises au plus ;
   - relecture du fichier (`GET /v1.0/drives/{lecteur}/items/{id}?$select=id,name,size,eTag,webUrl,
     webDavUrl,parentReference`) : même taille, sinon échec ; son adresse (`webDavUrl`, à défaut
     `webUrl`) et l'identifiant de pièce jointe (le GUID de son `eTag`) ;
   - partage aux **autres membres** : `POST …/items/{id}/invite` `{"recipients": [{"objectId": …}],
     "roles": ["read"], "requireSignIn": true, "sendInvitation": false}`. Les membres se lisent dans
     l'id d'un tête-à-tête, sinon dans `GET /v1/threads/{id}` ; un membre hors du locataire, ou plus
     de 150 membres : rien ne part. Conversation avec soi-même : pas de partage.
5. **Le message**, un seul `POST …/conversations/{id}/messages`, écrit comme l'envoi simple du § 6
   (`RichText/Html`, `clientmessageid`, citation, mentions) avec en plus :
   - par image, à la fin du corps : `<p><img itemtype="http://schema.skype.com/AMSImage"
     itemscope="" src="{ams}/v1/objects/{id}/views/imgo" itemid="{id}" alt="image"></p>`, et son `id`
     dans `amsreferences` ;
   - par fichier, dans `properties.files` (JSON en texte) : `{"@type":
     "http://schema.skype.com/File", "version": 2, "id" et "itemid": <GUID>, "baseUrl": <site>,
     "type" et "fileType": <extension>, "title" et "fileName": <nom>, "state": "active",
     "objectUrl": <adresse>, "fileInfo": {"itemId": null, "fileUrl": <adresse>, "siteUrl": <site>,
     "serverRelativeUrl": "", "shareUrl": null, "shareId": null}, "fileChicletState":
     {"serviceName": "p2p", "state": "active"}, "permissionScope": "users"}`.
   Avant d'écrire, la page passe ce message par **le lecteur de Trame** (`chatMessage.convert`) :
   s'il n'y retrouve pas chaque image et chaque fichier, rien ne part.
6. **Preuve** : le message relu sur le service par son `clientmessageid`, converti par le même
   lecteur : chaque image (son adresse) et chaque fichier (nom et adresse) y sont, le texte, la
   citation et les mentions aussi.

**Trois réponses seulement**, comme au § 6 :

- `ok` : prouvé à la relecture (`{ok, id, images, files}`) ;
- `attempted: false` : **aucun message n'est parti**. Ce qui avait été téléversé est supprimé (au
  mieux) et la page envoie comme avant ;
- `uncertain` : le message est peut-être parti, ou parti sans sa pièce jointe. Remonté comme
  `SendUncertain` (« Envoi non confirmé… vérifie dans Teams avant de renvoyer », `maybe_sent`),
  jamais refait, ni par les services ni par la page. Les fichiers téléversés sont **gardés** : un
  message parti ne doit pas pointer sur un fichier supprimé.

Une seule tentative par écriture ; le message part sur une seule adresse du service de chat, jamais
sur l'adresse de secours. Seule exception, propre au protocole de Graph : la **reprise** d'un
téléversement (un morceau redonné là où le serveur dit en être), et une **lecture** Graph refusée en
401, refaite une fois avec un jeton renouvelé.

| Où ça échoue | Ce qui a quitté la page | Réponse | Ménage |
|---|---|---|---|
| vérification locale (conversation, canal, nombre, taille, nom, texte, fichier alors que `files_api` est coupé) | rien | `attempted: false` | — |
| mention, message cité, identité, adresse AMS, membres, jeton Graph | des lectures | `attempted: false` | — |
| création de l'objet AMS refusée | une demande refusée | `attempted: false` | fichiers déjà téléversés supprimés |
| contenu de l'image refusé ou réseau coupé | un objet AMS vide | `attempted: false` | `DELETE {ams}/v1/objects/{id}` (au mieux), fichiers supprimés |
| nom libre ou session de téléversement refusés | une lecture, une demande refusée | `attempted: false` | pièces précédentes supprimées |
| morceau refusé (4xx), ou 4 échecs de suite | une session inachevée | `attempted: false` | `DELETE {uploadUrl}` ; fichier cherché par son nom |
| fin du téléversement sans réponse | un fichier peut-être créé | `attempted: false` | retrouvé par son nom (libre un instant plus tôt), même taille, créé depuis moins de 15 min : supprimé ; sinon compté dans `orphans` |
| fichier relu illisible ou de la mauvaise taille | un fichier | `attempted: false` | supprimé |
| partage refusé (403, `sharingFailed`, réseau) | un fichier | `attempted: false` | supprimé |
| message illisible par le lecteur de Trame ; délai dépassé avant l'envoi | des téléversements | `attempted: false` | supprimés |
| une suppression échoue | des téléversements | `attempted: false`, `orphans` (fichiers) ou `images_left` (objets AMS) | le reste est dit dans la raison de la voie |
| envoi refusé net (4xx) **et** message absent à la relecture | des téléversements, un envoi refusé | `attempted: false` | supprimés |
| envoi sans réponse lisible (réseau, 5xx) ou accepté, mais message absent à la relecture | peut-être le message | `uncertain` | **rien n'est supprimé** |
| message relu sans son image ou son fichier, ou avec un autre texte | le message | `uncertain` (avec son `id`) | **rien n'est supprimé** |
| la page ne répond pas au moteur dans le délai | inconnu | `uncertain` | — |
| panne imprévue dans la page | rien avant le premier téléversement, inconnu après | `attempted: false`, puis `uncertain` | — |

Un objet AMS créé sans réponse lisible (réseau coupé pendant la création) ne peut pas être
supprimé : son id est inconnu. Il reste invisible (aucun message ne le référence) et lisible par
la conversation seule.

**Mémoire.** Le contenu arrive en base64 dans la commande. Il est décodé fichier par fichier, par
tranches, dans un seul tampon de la taille du fichier, et la chaîne base64 est relâchée aussitôt ;
chaque morceau envoyé est une vue sur ce tampon (aucune copie). Une réponse lue ne dépasse pas
400 Ko.

**Ce qui sort de la page** : `{ok, id, images, files, stage}`, ou une raison d'une ligne faite de
statuts HTTP. Jamais un jeton, l'adresse de téléversement (elle porte une autorisation), un
identifiant de lecteur ou de fichier, un lien. Les appels de ce bloc passent par le `fetch` pris
**avant** que le pont ne l'enveloppe (`attachPorts.call`) : la capture réseau (§ 2) n'en retient ni
structure (le chemin d'un appel Graph porte le nom du fichier) ni jeton.

**Interrupteurs** (`config.json`, section `teams_web`, `PUT /api/settings` ; pas encore dans
l'interface) :

- `attachments_api` (défaut : **vrai**) : la voie entière. Faux : tout repasse par la page, comme avant ;
- `files_api` (défaut : **vrai**) : les fichiers par OneDrive. Faux : seuls les messages dont
  toutes les pièces jointes sont des images passent par les services.

Une valeur enregistrée l'emporte sur le défaut et survit à un enregistrement
(`test_switches_survive_a_settings_save_and_keep_unknown_keys`). Un défaut n'est plus écrit sur le
disque ; les versions 0.255.0 à 0.257.2 l'écrivaient à chaque enregistrement des réglages : un `false`
présent dans `config.json` y est gardé tel quel, à remettre à `true` à la main.

**Côté moteur.** `WebBridgeDriver.chat_attach(thread_id, text, files, reply, mentions, allow_files)`
envoie l'op (attente : 60 s plus le temps du téléversement à 128 Kio/s, 300 s au plus ; la page
reçoit le même budget et n'envoie pas le message s'il est épuisé) et ne garde que l'une des trois
formes (`clean_attach_result`) : un « ok » sans id ou qui ne compte pas autant de pièces jointes
qu'il en a été donné, ou toute réponse qui n'est pas un « rien n'est parti » explicite, devient
`uncertain`. `WebApiDriver.type_focused` essaie cette voie pour tout envoi avec pièce jointe
(`_send_attachments`) quand la conversation est reliée avec assez de preuves pour écrire (§ 6) ;
sans fichier autorisé, il ne donne même pas le contenu à la page. La voie est notée sous l'action
`attach` (`routes()`, `diagnose` → `teams_web.attach`, `GET /api/teams-web` → `api.attach` =
`{images, files, page: {sent, not_sent, uncertain, orphans, last}}`), avec la raison du repli
(« repli sur la page : partage du fichier refusé (HTTP 403) »). La pastille de la carte « API Teams
web » viendra avec l'interrupteur dans l'interface. Rien ne change pour l'interface optimiste : la
vignette et « Envoi… » s'affichent comme avant, un refus rend le contenu à la zone de saisie, un
envoi incertain reste signalé « peut-être parti » (`maybe_sent`), jamais renvoyé sans clic.

**Pendant un appel ou un partage d'écran.** Les deux ops ne touchent ni au DOM ni au délai des
gestes de page : elles sont dans la liste des opérations API pures de `api.run` et hors de
`CALL_BLOCKS`. Un message avec image part donc pendant un appel dans « Teams intégré », là où la
page le refusait (« geste remis après l'appel ») ; si les services ne l'envoient pas, la page le
refuse comme avant. Pendant un **partage d'écran**, rien ne change : le garde-fou du moteur
(`auto_pause_on_screen_share`) retient tout envoi, par les services comme par la page.

**Auto-test** (op `chatattachtest`, `WebBridgeDriver.attach_selftest(parts)`,
`Watcher.attachments_selftest`) : outil MCP `diagnose_teams` avec `attachments_selftest: "image" |
"file" | "all"` **et** `attachments_selftest_confirm: true`, ou `POST /api/teams-web/attach-selftest`
`{"parts": …}`. Jamais lancé seul, refusé pendant un partage d'écran. La conversation est écrite
dans la page : **`48:notes`**, la conversation de l'utilisateur avec lui-même, visible de personne
d'autre ; le moteur ne peut pas en donner une autre. Une image de 16 × 16 et un fichier texte de
quelques octets suivent le chemin ci-dessus, puis le message est supprimé (prouvé par sa date de
suppression), le fichier et l'objet AMS aussi. Le rapport ne porte que des statuts et des
structures :

- `result` (`ok`, `not_sent`, `uncertain`) et `stage` (l'étape atteinte) ;
- `upload.image` : statuts de la création et du contenu ; `upload.file` : statuts de la recherche
  du nom, de la session, de la relecture, du partage (0 : sans objet ici), nombre de morceaux et de
  reprises ;
- `message` : statut de l'envoi, `proven` ;
- `written` et `stored` : la structure de ce qui a été écrit et de ce que le service a gardé (noms
  des champs, des propriétés, des champs d'une entrée de `properties.files` et son encodage, noms
  des attributs de l'`<img>`, types) ; `diff` : les chemins `missing`, `added`, `changed` ;
- `reader` : ce que le lecteur de Trame retrouve dans le message gardé (`fileName` ou `title`,
  `objectUrl` ou `fileInfo.shareUrl`, `fileType` ; `<img>` d'`itemtype` AMSImage) face à ce qui a
  été écrit ;
- `cleanup` : message, fichier et image supprimés (`null` : sans objet).

Le moteur revérifie champ par champ (`clean_attach_selftest`). **Le partage n'est pas couvert** : la
conversation avec soi-même n'a personne à qui partager.

**Champs écrits sans preuve dans les deux sources** (ce que Trame lit de vrais messages, et le
client de référence) :

- `amsreferences` : rempli avec l'id de chaque image ; le client de référence envoie `[]` ;
- la vue de l'image : `/views/imgo` (ce que Trame lit dans les vrais messages) sur l'hôte
  `regionGtms.ams` ; le client de référence écrit `/views/imgpsh_fullsize` sur un hôte `asyncgw`
  pour un compte professionnel ;
- l'`<img>` sans `width` ni `height` (les vrais messages en portent ; le client de référence non) ;
- un message fait d'un seul fichier a un corps vide (`content: ""`) ;
- `properties` garde la forme de l'envoi simple de Trame (`importance`, `subject`, `mentions`) plus
  `files` ; le client de référence écrit aussi `links`, `onbehalfof`, `qtdMsgs`, `formatVariant` ;
- dans une entrée de fichier, tout sauf `fileName` / `title`, `objectUrl` et `fileType` (les seuls
  que Trame lit) vient du client de référence : `itemid`, `baseUrl`, `fileInfo.*` (dont
  `itemId: null`), `fileChicletState`, `permissionScope`, `version` ;
- le rôle du partage : lecture seule (`roles: ["read"]`), comme le client de référence ; ce que
  Teams accorde lui-même n'a pas été relevé ;
- la création du dossier « Microsoft Teams Chat Files » s'il n'existe pas encore, et la
  suppression d'un objet AMS (`DELETE {ams}/v1/objects/{id}`) : supposées, jamais observées.

**À vérifier après la mise en production** (2 et 4 faits le 18/12/2026) :

1. `diagnose_teams` avec `msal: "mint"` : un jeton Graph s'obtient-il, avec un droit `Files.ReadWrite`
   (ou `Files.ReadWrite.All`) ?
2. `diagnose_teams` avec `attachments_selftest: "image"`, `attachments_selftest_confirm: true` :
   `upload.image` en 2xx, `message.proven`, `reader.images.same`, `cleanup` tout à vrai ? Regarder
   `diff` : ce que le service ajoute ou retire à l'`<img>` et à `amsreferences`.
3. Envoyer une vraie image à un collègue prévenu : s'affiche-t-elle dans Teams (bureau, web,
   mobile), à une taille normale ? La carte « API Teams web » (ou `GET /api/teams-web` →
   `routes.attach`) doit dire « api ».
4. `attachments_selftest: "file"` : `upload.file` en 2xx / 404 pour le nom, `stored.files_encoding`,
   `diff` vide ou compris, `reader.files.same_name` et `same_url`, fichier supprimé du dossier
   « Microsoft Teams Chat Files ». Il n'existe pas encore de sonde de la structure d'un vrai
   message de fichier envoyé par Teams : à ajouter si `diff` ne suffit pas à trancher.
5. Envoyer un fichier à un collègue prévenu : peut-il l'ouvrir (le partage n'est pas
   couvert par l'auto-test) ? La carte du fichier s'affiche-t-elle dans Teams comme celle d'un
   fichier joint à la main ?
6. Cas à regarder : groupe avec un invité ou un bot, tête-à-tête avec une personne d'un autre
   locataire (attendu : repli sur la page), fichier de 10 Mo (plusieurs morceaux), même nom envoyé
   deux fois, envoi pendant un appel, locataire qui interdit le partage (`sharingFailed`).

**Non repris** : fichiers d'un canal (dossier du canal), lien de partage (`createLink`) pour un
lecteur d'un autre locataire, progression du téléversement, image placée au milieu du texte,
vidéos et messages vocaux (AMS), remplacement d'une image à la modification d'un message.

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/assets/ams_upload.js` et
`personal_cookie_fetch.js` (image AMS, hôte donné par `authz`), `crates/graph/src/files.rs` (nom
libre, session, morceaux, reprise, partage, suppression) et `crates/core/src/chat_send.rs`
(`<img>` AMS, `properties.files`). Propres à Trame : la reconnaissance d'une image par ses octets,
la relecture du fichier téléversé, le passage par le lecteur avant l'envoi, la preuve à la
relecture, les trois réponses, le ménage, l'auto-test.
### 22. Actions sur un message — ops `msgaction` et `msgactionshape`

**Non vérifié en direct** : les requêtes sont portées du projet rusty-teams (MIT,
`crates/chatsvc` : `saved.rs`, `pins/pinbar.rs`, `forward.rs`, `translate.rs`, `drafts.rs`) et
testées ici sur des réponses fabriquées. Aucune de ces cinq actions n'avait de geste de page dans
Trame : il n'y a donc **pas de repli** ; une action qui ne part pas échoue net, en le disant.

Cinq actions, toutes dans le module `msgActions` de `teams-bridge.js` (entre `/* msgactions:début */`
et `/* msgactions:fin */`), sans aucun geste dans la page :

| Action | Requête | Jeton |
|---|---|---|
| enregistrer / retirer | `PUT …/conversations/{id}/rcmetadata/{racine}` `{"s": 1 \| 0, "mid": <nombre>}` ; la racine est le message lui-même dans une conversation, la publication d'origine dans un canal (lue dans `conversationLink` : `;messageid=…`) | session du chat (table `WRITES`, entrée `save`) |
| épingler / désépingler un message | `GET` / `POST` / `DELETE {hôte}/api/csa/{région}/api/v1/chats/{id}/pinbar`, corps `{pinbarId, pinbarItemType: "pinmsg", pinbarItemId, pinbarParentItemId, pinbarOperation: "add" \| "remove", pinnedMessageProperties: {messageId, rootMessageId}}` (`pinbarItemPosition: 0` à l'ajout ; l'id du dossier au retrait d'un message rangé dans un dossier) | MSAL `https://chatsvcagg.teams.microsoft.com` / `user_impersonation` |
| transférer 1 à 5 messages | `POST …/conversations/{source}/messages/forward` `{targetThreadIds: [cible], messageIds: [le plus ancien d'abord], additionalMessage: {clientmessageid, content, messagetype: "RichText/Html", …}, templateId: "basic_forward_message_template"}` ; la réponse donne un statut par cible (`statusCode`, `threadId`, `messageId`) | session du chat (entrée `forward`) |
| traduire (lecture) | `POST {hôte}/api/csa/{région}/api/v1/chats/{id}/messages/languages/{langue}` `[{"id": mid}]`, en-têtes `x-ms-use-acs-translation: true`, `x-ms-on-demand-translation: true`, `x-ms-request-id` ; langues : `GET …/translator/languages?locale=` | MSAL `chatsvcagg` |
| envoi programmé | `POST {hôte}/api/chatsvc/{région}/v1/users/ME/drafts` `{draftDetails: {sendAt: "<ms>"}, draftType: "ScheduledDraft", innerThreadId, message: {content, clientmessageid, …}}` ; annuler : `DELETE …/drafts/{id}` ; lister : `GET …/drafts?view=msnp24Equivalent&pageSize=200&startTime=<il y a 8 jours>` | MSAL `https://ic3.teams.office.com` / `Teams.AccessAsUser.All` |

- **Hôte et région.** `{région}` est celle que la session du chat a reçue d'authsvc (`emea`…),
  vérifiée (`^[a-z]{2,12}$`) ; inconnue : rien ne part. `{hôte}` est l'origine de la page quand
  c'est `teams.cloud.microsoft` ou `teams.microsoft.com` (appel de même origine), sinon
  `https://teams.cloud.microsoft` (l'hôte du relevé, où la région est fixée à `emea`). Table
  fermée d'adresses (`ROUTES`) ; les bearers signent dans la page (`bearers.for`), sans cookies,
  et n'en sortent jamais.
- **Écritures : le modèle des gestes (§ 6), exactement.** Avant : le message visé est relu sur le
  service (même id, même auteur, même début de texte, pas supprimé) ; la conversation de
  destination d'un transfert doit exister ; vérifications locales (1 à 5 messages, mot de 4 000
  caractères au plus, texte de 28 000 au plus, heure entre 2 minutes et 7 jours devant). **Un**
  essai. Après : preuve par relecture. `ok` prouvé ; `attempted: false` rien n'est parti ;
  `uncertain` parti sans preuve, remonté en `MessageActionUncertain` (409, code `uncertain`,
  « vérifie dans Teams avant de recommencer ») et **jamais rejoué**.
- **Preuves.** Enregistré : le message figure (ou ne figure plus) dans la liste des enregistrés.
  Épinglé : il figure dans la barre relue (`pinbar`). Transféré : le message créé se relit dans la
  conversation de destination (par l'id rendu, sinon par son `clientmessageid`). Programmé : le
  brouillon se retrouve dans la liste par son `clientmessageid`, à la même heure (le `POST` ne
  rend pas d'id). Annulé : il a disparu de la liste.
- **Enregistrés : deux listes possibles.** Trame lit `48:starred` (§ 15, `chatStarred`, inchangé) ;
  le relevé de rusty-teams lit `48:saved` (propriété `activity`, `activityType: "savedMessage"`,
  `sourceThreadId`, `sourceMessageId`). La preuve regarde les deux et accepte celle qui répond ;
  si aucune ne se lit, **rien n'est écrit** (on ne pourrait pas prouver). Un message enregistré
  au-delà des 200 derniers passe pour non enregistré.
- **Indisponible sur ce compte.** Un 404 ou un 403 de la barre d'épinglés, de la traduction ou des
  brouillons rend `unavailable` : le moteur le retient 10 minutes et l'action n'est plus offerte.
  L'envoi programmé n'est offert qu'après une lecture réussie (2xx) de la liste des brouillons.
  **Attention** : dans le relevé, un 404 de cette liste vaut « aucun brouillon » ; ici il vaut
  « indisponible » (§ 14 : `/v1/users/ME/drafts` répondait 404 sur l'hôte régional avec le jeton du
  chat). La sonde tranchera ; si un locataire répond 404 à vide et accepte le `POST`, assouplir.
- **Limites voulues.** Épingler, traduire et programmer : conversations seulement (pas un canal ;
  la variante canal de la traduction demande l'équipe et la publication racine, que Trame ne tient
  pas de façon sûre). Programmer : texte seul (ni pièce jointe, ni citation ; un « @Nom » part en
  texte). Pas de modification d'un message programmé (`PUT`) : on annule et on reprogramme.
  L'interface transfère un message à la fois (l'API et l'outil MCP : jusqu'à 5).
- **Hors file, permis pendant un appel.** Les deux ops ne touchent pas à la page : absentes de
  `CALL_BLOCKS`, dans la liste des opérations API pures de `api.run`, dans `_QUIET_OPS` côté moteur.
- **Côté moteur.** `WebBridgeDriver.message_action(kind, thread_id, …)` et `message_action_shape` ;
  `clean_message_action` reprend la réponse champ par champ (une écriture sans issue lisible est
  incertaine, jamais « rien n'est parti »). `WebApiDriver` : `save_message`, `pin_message`,
  `forward_messages` (la destination est un `thread_id` de Trame, résolu en id Teams par le
  moteur, avec la même exigence de lien fort que pour écrire), `translate_message`,
  `schedule_message`, `scheduled_messages`, `cancel_scheduled`, `message_actions` (ce qui est
  offert). Voies dans `routes()` / `GET /api/teams-web` : `save_message`, `pin_message`, `forward`,
  `translate`, `schedule`. Transfert et envoi programmé atteignent d'autres personnes : mêmes
  gardes qu'un envoi (partage d'écran, verrou des gestes, anti-doublon d'un texte resté « non
  confirmé »).
- **Routes.** `GET /api/threads/{id}/message-actions`, `POST …/save`, `POST …/pin`,
  `POST …/forward`, `POST …/translate`, `GET …/scheduled`, `POST …/schedule`,
  `POST …/scheduled/cancel`.
- **Outils MCP.** Sans l'envoi autorisé : `save_message` (personnel), `translate_message`,
  `list_scheduled_messages`, `cancel_scheduled_message`. Derrière « envoi autorisé » comme
  `react_to_message` : `pin_message`. Derrière l'envoi autorisé **et** la confirmation de
  l'utilisateur comme `send_message` : `forward_message`, `schedule_message`.
- **Interface.** Menu « Plus d'actions » du message (enregistrer, épingler, transférer, traduire),
  « Programmer l'envoi » dans la zone de saisie, messages programmés en fin de fil. Optimiste pour
  enregistrer, épingler et programmer (effet au clic, état « en cours », retour arrière au refus) ;
  le transfert attend la preuve dans son dialogue (le message part dans une autre conversation,
  hors de l'écran). Une action non offerte n'a pas de bouton.
- **Sonde** (`msgactionshape`, `GET /api/teams-web/message-actions?what=saved|drafts|pinbar[&thread_id=]`) :
  `saved` dit laquelle des deux listes répond (`lists.starred` / `lists.saved` : statut, nombre
  d'entrées, nombre reliées à un message ; `reader`) ; `drafts` et `pinbar` rendent le statut et la
  STRUCTURE de la réponse (noms de champs, types, longueurs), jamais une valeur. `diagnose` →
  `msgactions` : dernier essai par action (issue et statut).

**À vérifier après la mise en production**, dans cet ordre :

1. `GET /api/teams-web/message-actions?what=saved` : quelle liste répond, et `linked` > 0 (sinon
   la preuve d'un enregistrement échouera en « incertain » : ajuster la lecture) ;
2. `…?what=drafts` : 2xx (l'envoi programmé s'offre) ou 404 / 403 (il se cache) ; comparer la
   structure à celle attendue (`drafts[].draftType`, `draftDetails.sendAt`, `innerThreadId`,
   `clientmessageid`) ;
3. `…?what=pinbar&thread_id=…` sur une conversation avec un message épinglé (`children[].type`) ;
4. enregistrer puis retirer un message, épingler puis désépingler, traduire, transférer vers la
   conversation avec soi-même, programmer puis annuler : chaque geste doit finir « prouvé » ;
   lire `diagnose` → `msgactions` et `GET /api/teams-web` (voies).

### 23. Lecture enrichie — ops `chatfeedread`, `chatreceipts`, `chattyping`, `chatwindow`

**Non vérifié en direct.** Les quatre requêtes ci-dessous, leurs corps et la lecture de leurs
réponses sont portés d'un autre client et testés ici sur des réponses fabriquées d'après ses
relevés. Aucune n'a été essayée sur le locataire de l'utilisateur. Chacune est faite pour échouer
sans dégât : une lecture refusée n'affiche rien de plus qu'avant, une écriture non prouvée n'est
jamais montrée comme faite ni rejouée. La marche à suivre pour vérifier est en fin de section.

Tout se fait **dans la page**, avec la session du service de chat (§ 3), dans le module `readside`
de `teams-bridge.js` (entre `/* readside:début */` et `/* readside:fin */`). Le module ne touche
ni au DOM, ni à `fetch`, ni aux jetons : il passe par `chatsvc.get` et `chatsvc.write`, dont les
tables fermées sont étendues à ces seuls chemins :

| Appel | Rôle |
|---|---|
| `GET /v1/users/ME/conversations/48:notifications` | les deux repères du flux d'activité (chemin déjà permis) |
| `PUT /v1/users/ME/conversations/48:notifications/messages/{id}/properties?name=isread` `{"isread": "true"}` | une notification marquée lue (`markReadStatus` de Teams) |
| `PUT /v1/users/ME/conversations/48:notifications/properties?name=consumptionHorizonBookmark` `{"consumptionHorizonBookmark": "0;{maintenant ms};0"}` | tout marquer comme lu (`setConsumptionHorizonBookmark`) |
| `GET /v1/threads/{id}/consumptionhorizons` | horizons de lecture des membres d'un fil (accusés de lecture) |
| `POST /v1/users/ME/conversations/{id}/messages` `{"content": "", "messagetype": "Control/Typing" \| "Control/ClearTyping", "contenttype": "Application/Message"}` | « en train d'écrire », et sa fin |
| `GET /v1/users/ME/conversations/{id}/messages/epochTimeStamp/{repère}?pageSize=&direction=BIDIRECTIONAL\|BACKWARD\|FORWARD&includeMetadata=true&locationType=Primary` | fenêtre de messages autour d'un repère |

- **Chemins** : `…/threads/{id}/consumptionhorizons` (rien après) et
  `…/messages/epochTimeStamp/{chiffres}` (rien après) ; un id ne peut être ni « . » ni « .. », ni
  porter un « / » ou « \ » encodé. La fenêtre a **ses** paramètres (`pageSize`, `direction`,
  `includeMetadata`, `locationType`) et eux seuls ; les autres chemins ne les acceptent pas, et
  elle n'accepte pas les leurs. Un sens hors des trois valeurs est refusé avant l'appel.
- **Écritures** (table `WRITES`) : `feedread` et `feedreadall` ne peuvent viser **que**
  `48:notifications`, et aucune autre écriture ne peut viser cette conversation ; `typing` n'est
  demandé par le module que pour un tête-à-tête ou un groupe (`19:…@unq.gbl.spaces`,
  `@thread.v2`), jamais un canal ni la conversation avec soi-même. Un seul essai, sur une seule
  adresse du service, jamais rejoué.
- **Pendant un appel ou un partage d'écran** : les quatre ops sont dans la liste des opérations
  API pures de `api.run`, hors de `CALL_BLOCKS`. Côté moteur elles sont dans `_QUIET_OPS` (un
  refus du service ne déclenche pas de contrôle des repères) et hors du verrou de l'interface.

**1. Flux d'activité : lu dans Trame, lu dans Teams** (op `chatfeedread`, `{id}` ou `{all: true}`).

- **Règle de lecture** (appliquée par `chatactivity`, § 12) : `isActivityRead` de Teams. Lue si
  la notification porte `isread`, ou si le repère `consumptionHorizonBookmark` (« arrivée ;
  horodatage ; message » : l'arrivée, ou l'horodatage quand l'arrivée vaut 0, forme écrite par
  Teams) est à sa `version` ou après. Écart assumé avec la référence : un repère ou une version
  **absents** ne prouvent rien ici (le doute reste « non lu ») ; la référence lirait « lu ». Le
  repère de la cloche (`consumptionhorizon`, `getUnreadMetadataInfo`) est lu et porté dans le code
  (`countsForBell`) mais ne sert pas encore : Trame n'affiche pas de compteur de cloche.
- **Une notification** : avant d'écrire, elle est retrouvée par son id dans le flux (même lecture
  que `chatactivity`, 200 messages) et c'est bien une notification d'activité ; déjà lue : rien ne
  part (`already`). Après, le flux est relu : prouvé quand elle porte `isread`.
- **Tout** : le repère passe à maintenant ; prouvé quand le repère relu est à cette heure ou après.
- Réponses, comme au § 6 : `ok` prouvé ; `attempted: false` rien n'est parti ; `refused` (statut
  d'erreur net) ; `uncertain` parti sans preuve, jamais refait. **Pas de repli sur la page** : le
  volet Activité de Teams n'est pas piloté.
- Ces écritures ne touchent que le compte de l'utilisateur : personne d'autre ne les voit.
- Moteur : `WebBridgeDriver.activity_read_api`, `WebApiDriver.mark_activity_read` /
  `mark_all_activity_read`, `Watcher.mark_activity_read`, `POST /api/teams/activity/read`
  (`{"id": …}` ou `{"all": true}` ; 409 rien n'est parti, 502 refusé ou non confirmé, 501 pilote
  sans cette action). `GET /api/teams/activity` rend `id` par entrée et `can_mark_read`.
- Interface (volet « Activité Teams ») : ouvrir une ligne la marque lue, réactions regroupées
  comprises ; « Tout marquer comme lu » (`MailCheck`, en-tête du volet, avant « Relire ») n'est
  montré que si le moteur sait le faire. Affichage immédiat, point estompé tant que Teams n'a pas
  confirmé, retour à « non lu » avec un message sur un refus (`ui/src/lib/teamsActivity.ts`).

**2. Accusés de lecture : « Vu », « Vu par … »** (op `chatreceipts`, `{thread}`).

- Réglage de l'utilisateur d'abord : `readReceiptsEnabled` des propriétés de l'utilisateur
  (§ 14, gardé 5 min). Coupé : aucun horizon n'est demandé (`reason: "own_setting"`).
- `GET …/consumptionhorizons` : **403 ou 404 = accusés coupés** (`reason: "disabled"`), rien
  n'est montré. Canal, conversation avec soi-même : `unsupported`, sans appel.
- Réponse lue : `consumptionhorizons[]` → `{id (membre), consumptionhorizon}` ; l'horizon est
  « lu jusqu'à (ms) ; lu à (ms) ; id du message ». Une entrée illisible est écartée. Un membre a
  vu un message quand son « lu jusqu'à » est à l'heure d'arrivée du message ou après (règle de la
  référence). L'heure d'arrivée vient d'une page des 30 derniers messages du fil, lue en même
  temps (`originalarrivaltime`, celle que Teams met dans l'horizon), pour les 10 derniers
  messages de l'utilisateur.
- Ce qui sort de la page : par message, son id, le nombre de lecteurs et leurs **noms**
  (`fetchShortProfile`, du premier lecteur au dernier ; un inconnu compte sans être nommé).
  Jamais un identifiant de personne. Le moteur ne garde que cette forme (`clean_receipts`).
- **Relu sur un indice, pas à intervalle fixe** : un indice temps réel `read_receipt` (§ 18)
  augmente un compteur par conversation (`receipts_rev`, rendu par `GET
  /api/threads/{id}/activity`, que l'interface interroge déjà). L'interface relit les accusés à
  l'ouverture, quand ce compteur change et quand le dernier message de l'utilisateur change. Sans
  temps réel, les accusés ne se rafraîchissent donc qu'à ces deux derniers moments.
- Moteur : `WebBridgeDriver.receipts_api`, `WebApiDriver.read_receipts` / `receipts_rev`,
  `Watcher.thread_receipts`, `GET /api/threads/{id}/receipts` (jamais une erreur : `enabled:
  false` avec `reason`).
- Interface : la ligne sous le dernier message de l'utilisateur (`ThreadActivity`, là où « Vu »
  s'affichait déjà). Tête-à-tête : « Vu ». Groupe : « Vu par Ana et Marc », « Vu par Ana, Marc et
  2 autres ». Accusés coupés dans Teams : rien, même si la page disait « Vu ». Accusés illisibles
  ou pilote sans accusés : ce que la page montrait, comme avant (`ui/src/lib/receipts.ts`).

**3. « En train d'écrire », sortant** (op `chattyping`, `{thread, active}`).

- **Cadence de Teams** : un signal `Control/Typing` au début de la saisie, répété au plus toutes
  les **20 s** tant que l'utilisateur écrit (la référence : `SEND_INTERVAL` ; un client qui reçoit
  le signal l'éteint après 22 s) ; `Control/ClearTyping` quand la zone se vide ou que
  l'utilisateur quitte la conversation, seulement si un signal de début est parti. Un message
  envoyé n'efface rien : Teams éteint l'indicateur à l'arrivée du message. La cadence est tenue
  deux fois : par l'interface (`ui/src/lib/typingSignal.ts`) et par la page, par conversation.
- **Seulement une vraie frappe** : le signal part du gestionnaire de saisie de la zone de texte de
  la discussion (`onValueChange`), jamais d'un texte posé par Trame (proposition acceptée,
  correction, saisie restaurée). Aucun autre appelant : ni les brouillons du cerveau, ni la file
  d'envoi, ni les outils MCP (`type_in_teams`, `propose_reply`, `send_message`) ; un test le
  vérifie dans le code du moteur.
- **Correspondance forte**, comme pour écrire (§ 6) : sans elle, rien ne part. Jamais dans un
  canal ni dans la conversation avec soi-même.
- **Sans preuve** : la réponse n'est pas attendue (fil démon côté moteur), l'échec est silencieux,
  rien n'est rejoué.
- **Réglage** : `teams_web.typing` dans `config.json`, **activé par défaut** parce que Teams
  montre toujours la saisie et n'offre pas d'interrupteur : Trame se comporte comme le client que
  l'utilisateur remplace. Coupé : aucun signal. Interrupteur « Montrer que j'écris » dans
  *Réglages › Connexions & APIs › Teams* ; une valeur enregistrée survit à une mise à jour.
- Moteur : `WebBridgeDriver.typing_api`, `WebApiDriver.send_typing`, `Watcher.send_typing`,
  `POST /api/threads/{id}/typing` `{"active": true|false}` → `{sent, reason}`.

**4. Ouvrir un fil sur un message** (op `chatwindow`, `{thread, anchor, direction, size}`).

- `anchor` : l'id du message (dans Teams, c'est son heure d'arrivée en ms). `direction` :
  `around` (`BIDIRECTIONAL`), puis `older` (`BACKWARD`) ou `newer` (`FORWARD`) à partir du repère
  rendu par l'appel précédent. `size` : 10 à 100 (40 par défaut).
- Réponse lue : `messages[]`, convertis **comme un fil** (même code que `chatread` : texte,
  réactions et leurs auteurs, fichiers, miniatures, citation), événements du fil écartés ;
  `_metadata.backwardLink` / `forwardLink` → le repère est le nombre qui suit `epochTimeStamp/`.
  Lien absent ou sans nombre : plus rien de ce côté. **Le lien ne sort pas de la page**, seul ce
  nombre sort (`older`, `newer`), avec `anchored` (le message demandé est dans la fenêtre).
- Moteur : `WebBridgeDriver.message_window_api`, `WebApiDriver.message_window`,
  `Watcher.thread_window`, `GET /api/threads/{id}/window?anchor=&direction=&size=`
  (`supported: false` quand le pilote ne sait pas ; 503 quand Teams refuse).
- D'où vient l'id : un résultat de recherche Substrate (§ 19, `message_id` sort maintenant avec
  le résultat), une ligne d'activité (`sourceMessageId`), un message enregistré (§ 15), un message
  épinglé. La recherche dans les fils récents (`chatsearch`) ne rend pas encore l'id : son
  résultat s'ouvre comme avant (retrouvé par son texte dans le fil chargé).
- Interface (`DiscussionView`, logique dans `ui/src/lib/threadWindow.ts`) : quand le message n'est
  pas dans le fil chargé, le fil s'ouvre sur lui, surligné, avec ce qui l'entoure. « Messages plus
  anciens » (en haut, comme avant) et « Messages plus récents » (en bas, aussi en y arrivant en
  défilant) prolongent la fenêtre ; « Revenir aux derniers messages » ramène au fil vivant, comme
  un envoi ou « Relire ». Tant que la fenêtre est ouverte, les relectures du fil vivant ne la
  remplacent pas ; le bouton flottant de retour en bas et la ligne « Vu » sont masqués. Fenêtre
  impossible : le bandeau « plus ancien que ceux affichés » reste, comme avant.

**Voies suivies.** Actions `activity_read`, `receipts`, `typing` et `jump` dans `routes()`
(`GET /api/teams-web`, `diagnose` → `teams_web.routes`) : « api » quand le service a répondu ;
« page » avec la raison quand rien n'est parti ou que le service refuse (aucune de ces actions
n'a de geste de page en repli). La carte « API Teams web » des réglages ne les affiche pas encore
(elle ne montre que les actions qu'elle sait nommer).

**Sonde de structure.** `diagnose` → `page.readside`, `teams_web.readside` et `GET
/api/teams-web` → `api.readside`, revérifiés par le moteur (`clean_readside_diag`) : des comptes,
des statuts HTTP et des **noms de champs**, jamais une valeur ni un identifiant.

- `feed` : `reads`, `writes`, `proven`, `uncertain`, `status`, `keys` (noms des propriétés de la
  conversation du flux), `bookmark` / `seen` (un repère est présent) ;
- `receipts` : `reads`, `status`, `disabled`, `members`, `parsed` (entrées comprises), `keys`,
  `entry_keys` (noms des champs d'une entrée), `own_setting` (`on`, `off`, `unknown`) ;
- `typing` : `sent`, `cleared`, `throttled`, `failed`, `status` ;
- `window` : `reads`, `status`, `messages`, `anchored`, `keys`, `metadata_keys`, `older` /
  `newer` (un repère a été lu dans le lien).

**À vérifier en direct après la mise en production**, avec `diagnose_teams` → `teams_web.readside` :

1. Ouvrir le volet « Activité Teams » : `feed.status` 200, `feed.keys` contient
   `consumptionhorizon` (et `consumptionHorizonBookmark` après un « Tout marquer comme lu »), et
   le nombre de non-lus est celui de Teams. S'il diffère : la `version` des notifications n'a pas
   la forme attendue (chiffres ou date).
2. Ouvrir une ligne non lue : `feed.proven` augmente, la ligne est lue dans Teams (autre
   appareil). `feed.uncertain` qui augmente : l'écriture part mais `isread` ne se relit pas (nom
   de propriété, ou délai) ; un 400 / 404 : le chemin `…/messages/{id}/properties` est à revoir.
3. « Tout marquer comme lu » : `feed.bookmark` vrai, Teams n'affiche plus de non-lus.
4. Ouvrir une conversation où ton dernier message a été lu : `receipts.status` 200, `parsed` =
   `members`, `entry_keys` contient `id` et `consumptionhorizon` ; « Vu » ou « Vu par … »
   apparaît. 403 / 404 partout : accusés coupés, ou chemin `/v1/threads/…/consumptionhorizons`
   refusé à ce jeton. `own_setting` doit refléter le réglage de Teams.
5. Faire lire un message par un collègue, conversation ouverte : `teams_web.realtime.hints`
   compte un `read_receipt` et la ligne « Vu » arrive sans rien toucher. Sinon elle n'arrive
   qu'à la réouverture (§ 18 non vérifié).
6. Écrire dans une conversation, un collègue regardant Teams : il voit « en train d'écrire » ;
   `typing.sent` augmente, `typing.status` 200 ou 201. Vider la zone : l'indicateur s'éteint.
   Couper « Montrer que j'écris » : plus rien ne part.
7. Chercher un vieux message par « Chercher dans tout l'historique de Teams » et l'ouvrir :
   `window.status` 200, `window.anchored` augmente, `metadata_keys` contient `backwardLink` et
   `forwardLink`, `older` / `newer` vrais ; la conversation s'ouvre sur le message et les deux
   boutons prolongent le fil. `anchored` à 0 : l'id du résultat n'est pas un repère valable
   (§ 19, forme de `InternetMessageId`). À regarder aussi : ce que rend `BIDIRECTIONAL` autour
   d'un message d'un fil de canal.

**Non repris de la référence** : le compteur de la cloche, les fenêtres par id de réponse dans un
canal, l'état « envoyé » des conversations de réunion sans horizons, la date de lecture par
personne, le signal de saisie dans une réponse de canal.

**Origine.** Logique portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/src/activity_feed.rs`, `receipts.rs`,
`window.rs`, `messages.rs` (`typing_body`), `crates/core/src/receipts.rs` (qui a vu un message)
et `crates/app-state/src/typing.rs` (cadence). Propres à Trame : la vérification de la cible et
la preuve par relecture, les tables fermées, les codes de raison, le compteur d'indices et la
sonde.

### 24. Équipes et canaux — op `teamslist`

**Non vérifié en direct.** La requête est portée de rusty-teams et testée ici sur une réponse
fabriquée d'après son relevé. Refusée, elle laisse la vue « Équipes » sur les canaux déjà vus par
le service de chat, et l'interface le dit. La marche à suivre pour vérifier est en fin de section.

La vue « Équipes » de Discussions liste les équipes dont l'utilisateur est membre et leurs canaux.
Une seule requête, en lecture, **dans la page** (module `teamsList` de `teams-bridge.js`, entre
`/* teamslist:début */` et `/* teamslist:fin */`, et `chatsvc.teams`) :

`GET {hôte}/api/csa/{région}/api/v1/teams/users/me?isPrefetch=false&enableMembershipSummary=true`

- **Hôte et région** : comme au § 22 (origine de la page si c'est un hôte de Teams, région reçue
  d'authsvc et vérifiée). L'adresse est figée ; seul l'hôte passe en paramètre, dans une liste de deux.
- **En-têtes** : `Authorization` (MSAL `https://chatsvcagg.teams.microsoft.com` /
  `user_impersonation`), `x-skypetoken` (jeton de la session du chat) et `x-csendpoint` (service de
  chat de la région). `credentials: "omit"`. Sur un 401, une seule nouvelle session, un seul rejeu.
- **Ce qui sort de la page** : par équipe `{id, name, archived, hidden, channels}`, par canal
  `{id, name, general, kind}` (`standard`, `private`, `shared`). Le reste de la réponse (messages,
  onglets, membres) n'en sort pas, les jetons non plus. Le moteur revérifie chaque champ
  (`teams_channels_api`) : un id est un fil `19:…@thread.tacv2` ou `@thread.skype`, un nom une ligne.
- **Moteur** (`WebApiDriver.teams_channels`, `GET /api/teams/channels?fresh=`) : réponse gardée 10 min,
  un refus 1 min. L'heure du dernier message vient des lignes du service de chat, relue à chaque
  appel. Équipes dans l'ordre de Teams, les masquées puis les archivées à la fin ; « Général » en
  tête, les autres canaux par ordre alphabétique.
- **Repli** : agrégateur refusé, la liste vient des canaux que le service de chat a rendus
  (`complete: false`), sous « Autres canaux » quand l'équipe n'a pas de nom connu.
- **Parcourir n'est pas suivre.** Un canal ouvert depuis cette vue se lit par son id Teams, sans
  rejoindre la liste, sans être marqué lu dans Teams et sans proposition d'office. Il rejoint
  Discussions quand l'utilisateur y écrit, y programme un envoi, ou le met en favori, en sourdine ou
  en archive. Seul un canal de la dernière liste peut le faire (`open_channel`) : l'id vient de Teams,
  jamais de l'interface.

**Vérifier en direct** : ouvrir Discussions › Équipes, puis `diagnose_teams` →
`diagnose.page.teamslist` : `ok`, `status` 200, nombre d'équipes et de canaux (jamais un nom).
Statut 0 : jeton `chatsvcagg` ou région absents ; 401 / 403 : jeton refusé ; 404 : chemin ou région.
À regarder aussi : les canaux privés et partagés portent leur icône (`channelType`, `isShared`).

**Origine.** Requête portée du projet [rusty-teams](https://github.com/danieldaeschle/rusty-teams)
(licence MIT, © 2026 Daniel Däschle) : `crates/chatsvc/src/pins/teams.rs`. Propres à Trame : le tri
des champs, le repli, la lecture sans suivi.

### Anciennes conversations, à la demande

La liste ne montre que les conversations récentes (celles de la page, complétées par les groupes et
tête-à-tête actifs depuis 30 jours). Le service de chat les connaît toutes : le bouton « Anciennes
conversations » (`GET /api/conversations/older?q=&offset=&limit=`) les parcourt de la plus récente à
la plus ancienne (groupes et réunions nommés, tête-à-tête au nom sans homonyme), filtrées par nom
(casse et accents ignorés), sans rien ouvrir dans la page. En choisir une
(`POST /api/conversations/older/open`) l'ajoute à la liste, non suivie, reliée par son id Teams : elle
se lit et s'écrit ensuite comme les autres. Seule une conversation de la dernière liste peut être
ouverte : l'id Teams vient du service, jamais de l'interface.

## Étapes suivantes (PR séparées)

1. ~~Découverte~~ (`webfetch`, capture fetch/XHR/WebSocket, signature en page).
2. ~~Session chatsvc dans la page~~ (#121).
3. ~~Lectures~~ : lecture d'un fil (#122), liste, non-lus et nouveaux messages (#127).
4. ~~Écritures simples~~ (#128), ~~réponse citée~~ (#138), ~~mentions~~.
5. ~~Présence, mon statut, note, recherche de personnes~~ (#135), ~~changement de statut~~ ;
   ~~nouvelle conversation~~ (#142, #144), ~~recherche dans les fils récents~~ (#146), ~~liste
   complétée par le service~~, ~~masquer dans Teams~~, ~~réunions~~ (#155) ; les transcriptions
   restent sur la page (§ 9).
6. ~~Contrôle des repères limité aux actions restées sur la page~~ (#130).
7. Source de jetons MSAL (§ 17) : à vérifier en direct avec la sonde, puis recherche Substrate,
   `chatsvcagg`, sites SharePoint et Graph par MSAL.
8. Temps réel Trouter (§ 18) : à vérifier en direct avec `diagnose_teams`, puis présence poussée
   (`unifiedPresenceService`), accusés de lecture dans le fil, interrupteur dans les réglages.
9. Recherche dans tout l'historique par Substrate (§ 19) : à vérifier en direct avec la sonde
   `substrateshape` ; ensuite, pastille « Recherche dans l'historique » dans la carte « API Teams
   web », ouverture d'un résultat sur son message, restriction à une conversation ou à un auteur
   dans l'interface.
10. Transcriptions par SharePoint / Stream (§ 20) : à vérifier en direct avec la sonde
   `sptranscriptshape`, puis ajuster la lecture des messages d'enregistrement et des réponses.
11. Pièces jointes par les services (§ 21) : vérifier le partage et l'affichage chez un
   destinataire ; ensuite, interrupteur et pastille
   « Pièces jointes » dans la carte « API Teams web », fichiers d'un canal, progression du
   téléversement.
12. Actions sur un message (§ 22) : à vérifier en direct avec la sonde `msgactionshape`
   (liste des enregistrés, brouillons programmés, barre d'épinglés), puis traduction dans un canal,
   transfert de plusieurs messages depuis l'interface, modification d'un message programmé.
13. Lecture enrichie (§ 23) : à vérifier en direct avec `teams_web.readside` ; ensuite, id de
   message dans les résultats de `chatsearch`, compteur de la cloche, pastilles dans la carte
   « API Teams web », fenêtre dans un fil de canal, outils MCP (lire autour d'un message).
14. Équipes et canaux (§ 24) : à vérifier en direct avec `teamslist` dans `diagnose_teams`.
