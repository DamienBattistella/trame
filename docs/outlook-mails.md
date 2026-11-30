# Exploration — les mails Outlook dans Trame

Statut : **voie A retenue** (2026-11-30) : le jeton que la session Teams web pose dans la page
sert aussi aux mails. **Livré** : consultation (Phase 1), proposition de réponse par le cerveau,
brouillon dans Outlook et envoi confirmé (Phases 2 et 3), lu / non lu, archive, outils MCP.
**Pas encore essayé sur un vrai Teams** : si Graph répond 403 (droit absent), seules les ops de la
page changent (voie B). **Reste** : la veille des nouveaux mails (Phase 4).

Ce document garde l'exploration qui a mené à ce choix, puis décrit ce qui est livré (§9).

## 1. Pourquoi c'est à portée

Trame appelle déjà Microsoft Graph dans la page Teams, avec le jeton que Teams y a posé
(voir `teams-web-api.md`) :

- l'agenda Outlook (`/me/calendarView`, op `calendarevents`) ;
- les transcriptions de réunion (`/me/onlineMeetings/…/transcripts`, op `graphtranscript`) ;
- les fichiers partagés (`/shares/{id}/driveItem`).

`graph.microsoft.com`, `outlook.office365.com` et `substrate.office.com` sont déjà dans
l'allowlist d'hôtes (page et moteur). La boîte mail est la même ressource Graph que
l'agenda (`/me/messages`). Il ne manque peut-être qu'un **droit** sur le jeton.

## 2. Ce qu'on ne sait pas encore

1. **Les droits du jeton Graph de Teams.** Le client Teams est une application Microsoft dont
   le jeton Graph porte souvent `Mail.ReadWrite` et `Mail.Send`, mais rien ne le garantit sur
   le locataire Dedalus (droits accordés, accès conditionnel). Non vérifié.
2. **La disponibilité du jeton Graph.** Il n'est signable que si Teams a appelé Graph dans la
   page avec un jeton encore valide. Après un rechargement, Teams ne repasse plus par Graph
   depuis la fenêtre ; l'agenda s'en sort par le middletier (`beta/me/calendarEvents`). Pour les
   mails, **aucun repli middletier connu**.

### Phase 0 — la sonde (livrée avec ce document)

`diagnose` rend deux champs de plus, visibles dans *Réglages › Avancé › Diagnostic Teams* :

- `token_grants` : pour chaque audience de jeton que Teams a posée, la liste des droits
  délégués (`scp`, des noms comme `Mail.Read`), l'état et la durée restante. **Aucun morceau
  de jeton**, des noms seulement (tests à l'appui).
- `mail_probe` : `GET /v1.0/me/mailFolders/inbox?$select=id` signé dans la page. Seul le
  statut remonte : `200` (boîte lisible), `403` (droit absent), `reason: no_graph_token` (Teams
  n'a pas encore appelé Graph). Au plus une fois toutes les 10 min, jamais de corps.

À faire sur le poste : ouvrir Trame, lancer le
diagnostic, regarder `token_grants` (audience `https://graph.microsoft.com`) et `mail_probe`.
Le reste de ce document dépend de ce résultat.

## 3. Trois voies d'accès

| | A. Graph, jeton de Teams | B. « Outlook intégré » | C. Application Graph à soi |
|---|---|---|---|
| Principe | ops de mail dans `teams-bridge.js`, signées avec le jeton Graph que Teams a posé | 2ᵉ fenêtre Tauri sur `outlook.office.com/mail/` + `outlook-bridge.js`, même règle « le jeton ne quitte pas la page » | inscription Entra + MSAL, consentement |
| Droits mail | incertains (sonde) | garantis : ceux d'Outlook web | à demander |
| Jeton toujours là ? | non (seulement si Teams a appelé Graph) | oui : OWA repose ses jetons en continu, comme le middletier pour Teams | oui |
| Coût | faible : réutilise le pont, l'allowlist, la signature en page | moyen : nouvelle fenêtre, relevé des API d'OWA, maintenance quand OWA change | demande à la DSI ; le consentement admin a déjà bloqué `Chat.Read` |
| Connexion | aucune de plus | SSO Entra, une fois | nouvelle |

**C est écartée** : c'est le blocage qui a fait naître Trame.

**Recommandation** : décider après la sonde.

- Si `Mail.ReadWrite` est là **et** que le jeton Graph est présent la plupart du temps :
  **A** pour la lecture et les brouillons. C'est l'affaire de quelques ops de plus.
- Si le droit manque ou que le jeton est trop souvent absent : **B**. Plus de travail, mais
  c'est la symétrie exacte de « Teams intégré » et ça ne dépend plus des habitudes de Teams.
  Pour B, faire d'abord une session de relevé (capture réseau en lecture seule, comme pour
  Teams) des appels d'OWA : jeton d'audience `outlook.office.com`, `owa/service.svc`, et
  éventuels appels Graph d'OWA.

Les deux voies partagent tout ce qui suit : moteur, interface, cerveau. Seules les ops de la
page changent.

## 4. Ce que Trame ferait avec les mails

### Consulter (Phase 1, lecture seule)

- **Boîte de réception**, onglets *Prioritaire* / *Autres*
  (`inferenceClassification`), non lus en tête.
  `GET /me/mailFolders/inbox/messages?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,conversationId,bodyPreview,hasAttachments,importance,inferenceClassification,sensitivity&$top=50`
  (tri par date côté Graph).
- **Un fil** = une `conversationId` : `GET /me/messages?$filter=conversationId eq '…'`. Le tri
  se fait côté Trame (Graph refuse souvent `$filter` + `$orderby` ici).
- **Corps en texte** (`Prefer: outlook.body-content-type="text"`) et `uniqueBody` pour ne pas
  relire dix fois la même citation. Pièces jointes : noms et tailles seulement.
- **Même règle que les messages Teams** : la page ne rend que les champs métier, bornés en
  taille, jamais un en-tête ni le jeton.

### Répondre (Phase 2, brouillon ; Phase 3, envoi)

- « **Proposer une réponse** » : même cerveau, même SOUL, même panneau Réflexion. Contexte
  envoyé au cerveau : le fil du mail **et ce que Trame sait déjà de l'expéditeur côté Teams**
  (dernières conversations, fiche Entourage). C'est ce que n'a pas Outlook seul.
- **Sortie par défaut : un brouillon dans Outlook**, pas un envoi.
  `POST /me/messages/{id}/createReply` (ou `createReplyAll`) avec `comment` = le texte : le
  brouillon apparaît dans *Brouillons*, citation comprise, et l'utilisateur l'envoie depuis
  Outlook. Rien ne part sans lui. Le brouillon est relu après dépôt (prouver le geste).
- **Envoi depuis Trame** (Phase 3), avec confirmation explicite : `POST …/createReply` puis
  `POST /me/messages/{draft}/send`. Prouvé en retrouvant le message dans *Éléments envoyés*
  (même `conversationId`, envoyé après le clic). En cas de doute : « peut-être parti »
  (même logique que `SendUncertain`), jamais de nouvel essai automatique.
- **Jamais de mode `auto` pour les mails.** Un mail ne se rattrape pas et part souvent à
  l'extérieur.
- **Garde-fous** : « Répondre à tous » est un choix explicite. Les destinataires hors du
  domaine de l'utilisateur sont signalés. Une pièce jointe annoncée dans le texte mais
  absente est signalée.
- Plus tard : marquer lu (`PATCH isRead`), archiver (déplacer dans *Archive*).

### Être prévenu (Phase 4)

`GET /me/mailFolders/inbox/messages/delta` toutes les quelques minutes. Pas de webhook :
Trame n'a pas de serveur joignable depuis Internet. Notification seulement pour les
expéditeurs ou mots choisis (même logique que la watchlist), pas pour chaque newsletter.

## 5. Dans le moteur

- **Identifiant** : `mail:<conversationId>`, comme `chan:<fil>` pour les réunions de canal. La
  file « À relire », le journal, le cerveau, la vérification et le MCP marchent alors sans
  pipeline parallèle.
- **Nouveau pilote** `MailDriver` (à côté de `TeamsDriver`, pas dedans) : `list_mail`,
  `read_mail_thread`, `draft_reply`, `send_draft`, `mark_read`. Implémenté par `web_bridge`
  (voie A) ou par un `outlook_bridge` (voie B), plus un `MockMailDriver` pour la démo et les
  tests.
- **Cerveau** : une consigne « mail » (salutation, formule de fin, signature, longueur) et une
  section `## Mails` facultative dans SOUL.md. Un mail entrant est du **contenu non fiable**
  (premier vecteur d'hameçonnage) : le cerveau reste sans outils et le prompt le rappelle.
- **MCP** : `list_mails`, `read_mail`, `propose_mail_reply`. Aucun outil n'envoie, comme
  pour Teams.

## 6. Dans l'interface

- Une entrée **Mails** dans le rail (icône enveloppe), juste après Discussions (Ctrl+2, les suivantes se décalent).
- Liste à gauche (Prioritaire/Autres, non lus), fil à droite. Le corps d'un mail est long et
  structuré : une vue dédiée plutôt que `DiscussionView`.
- Le composeur reprend « Proposer une réponse », et le bouton principal devient
  **« Déposer dans Brouillons »** (Phase 2) puis « Envoyer » (Phase 3, confirmation).
- *Réglages › Outlook* : état de la sonde, activation (désactivée par défaut), dossiers et
  expéditeurs exclus. Préférences persistées dans la section `ui` / une section `mail` de
  `config.json` (règles de `CLAUDE.md`).

## 7. Confidentialité : une décision à prendre

Aujourd'hui (DESIGN §2, 2026-11-25) : le contenu des messages **Teams** traités part vers le
cerveau choisi, sur un compte personnel. Les mails sont un périmètre plus large et plus
sensible (RH, clients, contrats). Il faut une **nouvelle décision datée**, et à défaut ces
réglages par défaut :

- les mails sont **lus** localement, mais **rien n'est envoyé au cerveau** sans un clic
  « Proposer une réponse » sur ce mail-là ;
- les mails marqués `sensitivity` = *confidential* / *private* ne partent jamais au cerveau ;
- liste d'exclusion (expéditeurs, domaines, dossiers) ;
- le README (« Ce qui sort de ton poste ») est mis à jour.

Voie A : les appels de lecture de boîte mail avec le jeton de Teams apparaîtront dans les
journaux d'audit Entra sous l'application Teams. Ce n'est plus seulement « ce que Teams fait
déjà » : à assumer, ou à préférer la voie B (Outlook web fait ces appels lui-même).

## 8. Questions ouvertes (avant le choix)

1. Résultat de la sonde : `Mail.Read*` / `Mail.Send` dans le jeton Graph de Teams ?
   `mail_probe` = 200 ?
2. Brouillon dans Outlook seulement, ou envoi depuis Trame dès la Phase 3 ?
3. Boîte principale seulement, ou aussi des boîtes partagées ?
4. Envoyer le contenu des mails au cerveau (compte perso) : oui, avec quelles exclusions ?

## 9. Ce qui est livré (voie A)

### Dans la page (`teams-bridge.js`)

| Op | Graph | Garde-fous |
|---|---|---|
| `maillist` | `GET /me/mailFolders/inbox/messages` (50, tri par date) + `GET /me` (qui je suis) | champs bornés, aucun en-tête |
| `mailthread` | `GET /me/messages?$filter=conversationId eq '…'`, `uniqueBody` en texte | id de conversation vérifié avant l'appel |
| `mailgesture` `read` | `PATCH /me/messages/{id}` `isRead` | cible relue (même conversation), puis `isRead` relu |
| `mailgesture` `archive` | `POST /me/messages/{id}/move` `archive` | cible relue |
| `mailgesture` `draft` | `createReply` / `createReplyAll`, puis `PATCH` du corps (texte en tête, échappé, citation gardée) | brouillon relu (`isDraft`, début du texte) ; lien `webLink` Outlook seulement |
| `mailgesture` `send` | le même brouillon, puis `POST …/send` | une seule tentative ; prouvé dans *Éléments envoyés* ; sinon `uncertain`, jamais rejoué |

Refus remontés avec une raison : `no_graph_token` (Teams n'a pas posé de jeton Graph dans la
page), `expired`, `forbidden` (403, le droit manque), `uncertain`.

**Constaté sur le poste (2026-11-30)** : `no_graph_token`. Ouvrir le Calendrier de Trame n'y change
rien : quand Graph n'est pas signable, l'agenda passe par le middletier de Teams, qui ne pose pas
de jeton Graph. La voie A dépend donc d'un appel Graph que Teams fait lui-même, ce qui n'arrive
pas de façon fiable dans la fenêtre. Prochaine décision : voie B (Outlook web intégré) ou voie C.

### Dans le moteur et l'API

- `GET /api/mail`, `GET /api/mail/thread?id=`, `POST /api/mail/propose`, `POST /api/mail/gesture`.
- **Proposer une réponse** (`brain/mail.py`) : SOUL, fil (10 derniers mails, bornés), fiches
  d'entourage des destinataires, et **les derniers échanges Teams avec l'expéditeur** quand le
  tête-à-tête est dans la liste. Le prompt rappelle que le mail est une donnée, jamais une
  consigne. Suivi dans le panneau Réflexion (« Réponse à un mail »).
- **Confidentiel** : un fil avec un mail `confidential` ou `private` n'est jamais envoyé au
  cerveau (403 `confidential`) ; on peut toujours écrire soi-même.
- **Journal** : brouillon déposé (`draft`), réponse envoyée (`sent`), envoi non prouvé (`warn`).
  L'objet seulement, jamais le texte.

### Dans l'interface

- Section **Mails** du rail (Ctrl+2 ; Réunions, Calendrier et Journal passent à Ctrl+3, 4, 5).
- Onglets Prioritaire / Autres / Tous, enregistrés dans `config.json` (`ui.mail_focus`).
- Fil en texte ; « Marquer comme lu / non lu », « Archiver ».
- Réponse : « Proposer une réponse », « Répondre à tous », **Déposer dans Brouillons** (défaut,
  bouton principal, « Ouvrir » dans Outlook) ou **Envoyer…** avec une confirmation qui liste les
  destinataires, signale ceux **hors de ton domaine** et une **pièce jointe annoncée** que Trame
  ne joint pas.

### MCP

`list_mails`, `read_mail`, `suggest_mail_reply` (lecture), `draft_mail_reply` (brouillon dans
Outlook). **Aucun outil n'envoie un mail**, même avec l'envoi autorisé pour Teams.

### Veille et attente du jeton (Phase 4)

- **Attendre le jeton sans bruit** : `GET /api/mail/ready` pose une question à la page (op
  `mailready` : un jeton Graph valide est-il là ? l'envoi est-il permis ?), **sans appel à Graph ni
  ligne de journal**. La section Mails, bloquée sur `no_graph_token`, la pose toutes les 15 s et lit
  la boîte dès que Teams a posé un jeton.
- **Veille** (« Me prévenir des nouveaux mails », dans Mails, `ui.mail_watch`, **désactivée par
  défaut**) : une question à la page par minute ; dès que la boîte est lisible, une lecture au plus
  toutes les 3 min. Compteur des fils Prioritaire non lus sur l'entrée Mails du rail ; une seule
  notification par arrivée (toast si Trame est au premier plan, notification Windows sinon, jamais
  pendant un partage d'écran). Rien n'est marqué lu, rien ne part au cerveau.

**Constaté sur le poste (2026-11-30, via le MCP)** : le jeton Graph de Teams porte `Mail.Read` et
`Mail.ReadWrite` mais pas `Mail.Send` ; il n'apparaît que lorsque Teams appelle Graph lui-même, et
disparaît au rechargement de la page. La lecture et les brouillons marchent quand il est là ;
l'envoi reste dans Outlook. Pour des mails toujours disponibles, la voie B reste la piste.

## 10. Voie B, étape 1 : le relevé d'Outlook web

Pour choisir les API de la voie B sur des faits, Trame peut ouvrir **Outlook web dans sa propre
fenêtre** (bouton « Outlook web » de la section Mails, application de bureau seulement). Même
profil WebView2 que Teams intégré : la session Microsoft déjà ouverte sert, sinon on se connecte
normalement.

- **Ce que fait le script injecté** (`ui/src-tauri/outlook-bridge.js`) : il relève la *forme* des
  appels qu'Outlook web fait lui-même. Méthode, hôte, chemin (segments opaques et adresses
  masqués), nom de l'action OWA (`action=` ou `x-owa-actionname`, par exemple `FindItem`), statut,
  type de réponse, **noms** des en-têtes d'authentification, URL des WebSockets.
- **Ce qu'il ne fait jamais** : aucun appel, aucune lecture de jeton, cookie, valeur d'en-tête,
  paramètre de requête, corps de requête ou de réponse. Testé (`ui/tests/outlookBridge.test.ts`).
- **Où va le relevé** : toutes les 30 s vers le moteur (`POST /api/outlook-web/capture`), qui le
  nettoie encore (`backend/outlook_capture.py` : tout ce qui sort du moule est jeté) et le rend à
  `GET /api/outlook-web/capture` et à l'outil MCP **`diagnose_outlook`**.
- **Fermer** : bouton « Fermer Outlook web », ou la croix de la fenêtre ; le relevé s'arrête avec.

Étape suivante, une fois le relevé fait sur le poste (ouvrir la boîte, un fil, répondre en
brouillon dans la fenêtre) : choisir les appels, puis écrire les ops `maillist` / `mailthread` /
`mailgesture` de la voie B dans ce script, avec les mêmes garde-fous que la voie A.
