# Les mails Outlook dans Trame

Statut (2026-12-01) : **voie A livrée**. Les mails sont lus et écrits sur Microsoft Graph, dans
la page Teams, avec le jeton Graph que Teams y pose.

- **Essayé sur le poste le 2026-11-30** : lecture, lu / non lu, archive et brouillons marchent
  **quand Teams a posé un jeton Graph**.
- **Droits vérifiés du jeton** : `Mail.Read` et `Mail.ReadWrite`. **Pas `Mail.Send`** : l'envoi
  reste dans Outlook (le bouton Envoyer est grisé). Le code d'envoi existe et ne sert que si un
  jeton porte un jour `Mail.Send`.
- **Limite** : le jeton n'existe que lorsque Teams appelle Graph lui-même, et il disparaît au
  rechargement de la page. Ouvrir le Calendrier de Trame ne le fait pas apparaître (voir §2).
  Pour des mails toujours disponibles, la piste est la voie B (§8, §9) : lecture, gestes et
  réponse (brouillon, envoi) écrits, pas encore essayés sur le poste pour la réponse.

Ce document décrit ce qui est livré (§2 à §7), puis la voie B (§8). L'exploration d'origine est
résumée en §1.

## 1. D'où ça vient (résumé de l'exploration)

Trame appelait déjà Graph dans la page Teams pour l'agenda, les transcriptions et les fichiers
partagés ; la boîte mail est la même ressource (`/me/messages`). Trois voies ont été comparées :

| | A. Graph, jeton de Teams | B. « Outlook intégré » | C. Application Graph à soi |
|---|---|---|---|
| Principe | ops de mail dans `teams-bridge.js`, signées dans la page | 2ᵉ fenêtre sur Outlook web + `outlook-bridge.js` | inscription Entra, consentement |
| Droits mail | lecture et écriture, pas d'envoi (vérifié) | ceux d'Outlook web | à demander |
| Jeton toujours là ? | non | oui | oui |
| État | **livrée** | lecture, gestes et réponse écrits (§9), à essayer sur le poste | **écartée** : le consentement admin est le blocage qui a fait naître Trame |

Une sonde (`diagnose` : `token_grants`, des noms de droits seulement, et `mail_probe`, un statut
seulement) a tranché : les droits de lecture et d'écriture sont là, donc A.

Ce que l'exploration prévoyait et qui a changé à la livraison :

- un message Graph n'a **pas de champ `sensitivity`** (seul un événement en a un) : la
  sensibilité est lue dans la propriété étendue MAPI `Integer 0x0036` (ne pas mettre
  `sensitivity` dans un `$select` de message, Graph répond 400) ;
- le brouillon se fait par `createReply` / `createReplyAll` **puis** un `PATCH` du corps ;
- l'outil MCP s'appelle `suggest_mail_reply` ; il n'y a pas de pilote `MailDriver` séparé, les
  ops sont dans les pilotes Teams web.

## 2. Le jeton

- Signature **dans la page** : le jeton ne quitte jamais la page, aucun en-tête ne remonte.
- Il n'est utilisable que si Teams a appelé Graph dans la page avec un jeton encore valide.
  Quand Graph n'est pas signable, l'agenda de Trame passe par le middletier de Teams, qui **ne
  pose pas** de jeton Graph : ouvrir le Calendrier n'aide donc pas les mails. Il n'y a pas de
  repli middletier connu pour les mails.
- **Attendre sans bruit** : `GET /api/mail/ready` pose une question à la page (op `mailready` :
  un jeton Graph valide est-il là ? l'envoi est-il permis ?), sans appel à Graph ni ligne de
  journal. C'est un sondage passif : il ne compte pas comme une opération pour le rechargement
  du jeton à l'inactivité et ne déplace aucune échéance partagée. La section Mails, bloquée sur
  `no_graph_token`, la pose toutes les 15 s.
- Un **401** de Graph invalide le jeton Graph gardé par la page pour cet hôte : `mailready`
  repasse à faux et les lectures en échec s'arrêtent.
- Les lectures de boîte faites avec ce jeton apparaissent dans les journaux d'audit Entra sous
  l'application Teams.

## 3. Dans la page (`ui/src-tauri/teams-bridge.js`)

| Op | Graph | Garde-fous |
|---|---|---|
| `maillist` | `GET /me/mailFolders/inbox/messages` (50, tri par date) + `GET /me` | champs bornés, aucun en-tête ; ne marque rien comme lu |
| `mailthread` | `GET /me/messages?$filter=conversationId eq '…'`, `uniqueBody` en texte ou en HTML pour le volet de lecture ; puis `GET /me/messages/{id}/attachments?$select=id,name,contentType,size,isInline` pour les 20 derniers mails qui en ont | id de conversation vérifié ; pages suivies, voir ci-dessous ; pièces jointes : noms et tailles seulement, images intégrées (`isInline`) écartées de la liste des fichiers, une liste refusée laisse le mail sans `files` |
| `mailattachment` | `GET /me/messages/{id}/attachments/{aid}` (taille d'abord, puis `contentBytes`) | mail relu (même conversation) ; fichier seulement (un mail joint ou un lien OneDrive s'ouvre dans Outlook) ; 10 Mo au plus |
| `mailready` | aucun appel | sondage passif |
| `mailgesture` `read` | `PATCH /me/messages/{id}` `isRead` | cible relue (même conversation), puis `isRead` relu |
| `mailgesture` `archive` | `POST /me/messages/{id}/move` `archive` | cible relue |
| `mailgesture` `draft` | `createReply` / `createReplyAll`, puis `PATCH` du corps (texte en tête, échappé, citation gardée), puis les fichiers joints (`files`) | brouillon relu (`isDraft`, début du texte, fichiers par nom) ; lien `webLink` seulement |
| `mailgesture` `send` | le même brouillon, puis `POST …/send` | refusé sans `Mail.Send` ; destinataires vérifiés ; une seule tentative ; voir §4 |

**Un mail rendu par la page** : objet, expéditeur, destinataires (`to`, `cc`), `reply_to`
(l'adresse de réponse demandée par l'expéditeur, bornée comme `to` et `cc`), dates, lu / non lu,
aperçu ou corps borné, noms et tailles des pièces jointes, importance, sensibilité.
Le volet de lecture demande le HTML (`rich=true`) sur les deux voies. Il reconstruit notamment
les tableaux, listes et liens à partir d'éléments autorisés. Les images distantes HTTPS se chargent
sur demande. Les images insérées par `cid:` (logos, captures, signatures) sont lues par la voie B
pendant la lecture riche : pour les 20 derniers mails qui en montrent, PNG, JPEG, GIF ou WebP,
1 Mo par image, 12 par mail, 6 Mo par fil, rendues en data URL (`images`, clé = le `cid` en
minuscules) ; une image hors de ces bornes reste à voir dans Outlook, et une image affichée par
`cid:` n'est pas listée parmi les fichiers joints. Une image du corps s'agrandit au clic dans la
visionneuse de Trame (`ImageViewer`), sauf une icône ou une image posée dans un lien : le clic
ouvre alors le lien (`isZoomableImage`, `ui/src/lib/mailHtml.ts`). Au-delà de
250 000 caractères HTML par message ou 2 000 000 par fil, le pont relit le texte des corps concernés.

**Un fil long** : `mailthread` rend `{ ok, messages, me, truncated }`. Il suit
`@odata.nextLink` (seulement vers `https://graph.microsoft.com/`, même en-tête `Prefer` à chaque
page), **4 pages au plus, soit 200 mails**. Une page en échec fait échouer toute la lecture.
`truncated` est vrai quand il restait une suite après ce plafond. `me` (nom, adresse) est le même
que pour `maillist`.

**Pièces jointes d'une réponse** (`files` de `mailgesture`, 3 fichiers, 10 Mo chacun, 15 Mo au
total, mêmes types que dans Teams, validés par le moteur avant la page) : sous 3 Mo, un
`POST …/attachments` (`fileAttachment` en base64) ; au-delà, `createUploadSession` puis des `PUT`
par morceaux de 3,75 Mo vers l'adresse rendue (Outlook, https), **sans cookie ni jeton** : cette
adresse porte sa propre autorisation et ne sort jamais de la page. Les fichiers sont ensuite
relus sur le brouillon par leur nom ; s'il en manque un, un envoi ne part pas (le brouillon
reste) et un brouillon est dit « non confirmé ».

**Refus**, toujours avec une raison : `no_graph_token`, `expired` (401), `forbidden` (403),
`recipients_changed`, `uncertain`, `error`. Un 401 ou un 403 sur un geste d'écriture nomme le
geste refusé (marquer, archiver, créer le brouillon, envoyer), pas un droit de lecture.

## 4. L'envoi (seulement si le jeton porte `Mail.Send`)

Sur le poste vérifié, le jeton n'a pas ce droit : la page refuse (`forbidden`), le bouton est
grisé et la réponse reste un brouillon à envoyer depuis Outlook. Si le droit est là :

1. **Destinataires confirmés.** L'interface envoie avec le geste la liste `expect` des adresses
   que l'utilisateur a confirmées (en minuscules, 60 au plus). La page crée le brouillon, le
   relit, et compare ses destinataires (`to` + `cc`) à cette liste. S'ils diffèrent, **rien ne
   part** : `recipients_changed` (409), le brouillon reste dans Outlook. La page rend son lien,
   mais le moteur ne relaie que le message : l'interface dit de relire le brouillon dans Outlook.
2. **Photo avant l'envoi.** La page relève les identifiants des éléments envoyés de la
   conversation juste avant `POST …/send`. Si cette lecture échoue, elle n'envoie pas. La preuve
   de l'envoi est un nouvel identifiant par rapport à cette photo, pas une comparaison d'heures.
3. **Une seule tentative.** Un envoi n'est jamais rejoué, ni par la page, ni par le moteur, ni
   par l'interface.

| Ce qui s'est passé | Raison de la page | Moteur | Interface |
|---|---|---|---|
| refusé avant tout envoi, ou 4xx sur `/send` | `error` (`forbidden` pour 403, `expired` pour 401), `draft_left` s'il y a un brouillon | 502 (403 / 503) | « Pas envoyé » |
| destinataires différents de ceux confirmés | `recipients_changed`, `draft_left` | 409 `recipients_changed` | message, pas de nouvel essai à l'aveugle |
| `/send` sans réponse ou en 5xx, ou preuve absente | `uncertain` ; mais si le brouillon, relu une fois, est toujours un brouillon : `error` + `draft_left` | 409 `uncertain` | « peut-être parti » |
| la commande d'envoi est partie vers la page et sa réponse s'est perdue (délai dépassé) | (pas de réponse) | 409 `uncertain`, jamais « pas envoyé » | « peut-être parti » |

Après un `uncertain`, le composeur est désarmé (le texte reste, les boutons d'envoi et de
brouillon sont coupés) et le fil est relu : c'est lui qui dit si le mail est parti.

## 5. Dans le moteur et l'API

- `GET /api/mail`, `GET /api/mail/ready`, `GET /api/mail/thread?id=` (rend aussi `truncated`, et
  `files` par mail quand la page a pu les lister), `POST /api/mail/propose` (rend `text`,
  `message_id`, `reply_all`), `POST /api/mail/gesture` (`attachments` pour un brouillon ou un
  envoi), `GET /api/mail/attachment?message_id=&conversation_id=&attachment_id=` (contenu en
  base64, à la demande de l'utilisateur ; rien n'est écrit sur le disque par le moteur).
- **Pièces jointes reçues et cerveau** : le prompt ne porte que leurs **noms** (« Pièces jointes
  (non lues) : … »), jamais leur contenu, sauf les images d'un fil auquel on répond.
- **Images et proposition de réponse** : un cerveau qui sait les regarder (Claude) reçoit les images
  insérées ou jointes du mail visé, puis des mails les plus récents du fil : 8 au plus, 4 Mo chacune,
  sans doublon ni icône de signature. Avec un autre cerveau, ou si Outlook ne les donne pas, la
  réponse se rédige sur le texte ; la consigne interdit alors de dire qu'une capture manque.
- **Proposer une réponse** (`brain/mail.py`) : SOUL, le fil borné pour tenir dans l'éventuelle limite du
  cerveau, sans les brouillons, avec le mail auquel on répond
  nommé et mes propres mails marqués. Chaque mail est délimité de façon non falsifiable : un
  corps de mail ne peut pas imiter la structure du prompt. Le mail est une **donnée non fiable**,
  jamais une consigne ; le cerveau reste sans outils. Suivi dans le panneau Réflexion.
- Le moteur a besoin de **mon adresse** (rendue par `maillist` et `mailthread`) ; s'il ne la
  connaît pas, il refuse (503 `no_me`) plutôt que de deviner qui parle.
- **Contexte Teams et fiche d'entourage de l'expéditeur** : seulement quand l'expéditeur est de
  confiance (son adresse est celle de la fiche d'entourage, sinon même domaine de messagerie que
  moi). Jamais sur un nom affiché seul.
- **Fil tronqué** : `mail_propose` et les outils MCP de suggestion et de brouillon refusent un
  fil tronqué (409 `truncated`) avant de dériver quoi que ce soit ou d'appeler le cerveau.
- **Cible du geste** : l'interface dépose ou envoie sur le `message_id` rendu par
  `/api/mail/propose`, en relisant le fil s'il diffère de celui qu'elle affichait.
- **Journal** : brouillon déposé (`draft`), réponse envoyée (`sent`), envoi non prouvé (`warn`).
  L'objet seulement, jamais le texte.

## 6. Confidentialité

- Les mails sont **lus** localement. Rien ne part au cerveau sans un clic « Proposer une
  réponse » sur ce fil (ou un appel explicite d'un outil MCP).
- **Sensibilité** : la page rend `normal`, `personal`, `private` ou `confidential` (propriété
  `0x0036`, `normal` quand elle est absente, `unknown` quand sa valeur est inattendue) ; le moteur
  ramène toute autre valeur à `unknown`. Un mail est **secret** quand sa
  sensibilité n'est ni `normal` ni `personal` : `unknown` est donc secret. Un fil qui contient un
  mail secret **ne part jamais au cerveau** (403 `confidential`) ; on peut toujours écrire
  soi-même. La même règle (une seule fonction dans le moteur) vaut pour l'interface et pour les
  outils MCP.
- **Limite : les étiquettes Purview ne sont pas prises en compte.** Une étiquette de
  confidentialité Microsoft Purview (« Confidentiel », « Interne »…) n'est pas la sensibilité
  Outlook : Trame ne la lit pas. Un mail étiqueté dans Purview mais de sensibilité `normal` peut
  donc partir au cerveau si tu cliques « Proposer une réponse ».
- **MCP** : si le serveur MCP local est activé, ses clients lisent tes mails (`list_mails`,
  `read_mail`).

## 7. Interface, MCP, veille

**Interface**

- Section **Mails** du rail (Ctrl+2).
- **Lecture ratée pour un temps** (Outlook saturé, réseau, délai dépassé) : la liste et le fil
  affichés restent en place et Trame relit seule, de 15 s à 5 min d'intervalle. Rien n'est dit
  avant trois échecs de suite (ou si l'utilisateur a cliqué « Relire ») ; ensuite, une ligne
  discrète donne l'heure de la liste affichée si Outlook est saturé, sinon le bandeau d'erreur.
  Un refus net (droit, reconnexion nécessaire) s'affiche toujours tout de suite.
- Onglets Prioritaire / Autres / Tous, enregistrés dans `config.json` (`ui.mail_focus`).
- **Rechercher dans la boîte** : un champ en tête de liste filtre tout de suite les fils déjà lus
  (objet, expéditeur, aperçu ; chaque mot, sans casse ni accents ; Échap efface). À partir de trois
  caractères, et 450 ms après la dernière frappe, Outlook cherche aussi dans toute la boîte
  (`POST /api/mail/search`, op `mailsearch` sans lire de texte, 50 mails au plus) : les fils que la
  liste ne montre pas suivent sous « Dans toute la boîte ». Ils se traitent comme
  les autres : archiver, supprimer, suivre, marquer comme lu, répondre. La recherche n'est pas
  enregistrée (ce n'est pas une préférence) ; ses résultats sont gardés une minute en mémoire.
- Fil en texte ; barre d'actions du fil : « Répondre », « Répondre à tous », « Transférer »,
  « Indicateur », « Marquer comme lu / non lu », « Archiver », « Supprimer » (le fil va dans
  Éléments supprimés, récupérable depuis Outlook), « Ouvrir dans Outlook » (transférer, indicateur
  et supprimer : source Outlook web).
- Ouvrir un fil marque comme lus les mails non lus de la boîte affichés dans le volet, une fois
  le fil chargé. Le compteur se met à jour après confirmation d'Outlook.
- ↑ / ↓ dans la liste : passer au fil voisin et l'ouvrir.
- Avatars : la photo Outlook de l'expéditeur (par son adresse), la mienne sur mes mails, sinon
  la photo Teams de la personne, sinon ses initiales.
- Transférer : champ « À » (virgule, point-virgule, « Nom <adresse> ») ; rien ne part tant
  qu'une saisie n'est pas une adresse. Le mail transféré est le dernier du fil (le mien compris).
- Pièces jointes reçues sous chaque mail (nom, taille) : une image s'ouvre dans la visionneuse
  (copier, zoomer) avec un bouton pour la télécharger, un autre fichier se télécharge ; un mail
  joint ou un lien OneDrive est marqué « dans Outlook ». Le contenu n'est lu qu'au clic.
- Joindre à la réponse : bouton « Joindre », Ctrl+V d'une capture ou glisser-déposer, mêmes
  limites que dans Teams ; les fichiers restent avec le texte si on change de fil.
- Fil tronqué : une note dans le fil, et « Proposer une réponse » est coupé (on peut toujours
  écrire et déposer un brouillon).
- Zone de réponse : **Agrandir la zone de saisie** pour un long texte ; **Mettre en forme** remet au
  propre un texte collé (signes « > », décalages, puces, lignes coupées), sans cerveau ni réseau.
- Réponse : « Proposer une réponse », « Répondre à tous », **Déposer dans Brouillons** (défaut,
  bouton principal, « Ouvrir » dans Outlook) ou **Envoyer…** (seulement si le jeton porte
  `Mail.Send` ; sinon le bouton est grisé). La confirmation liste les destinataires (l'adresse
  de réponse de l'expéditeur quand il en a posé une), signale ceux **hors de ton domaine**, liste
  les fichiers joints, et signale une **pièce jointe annoncée** dans le texte quand aucune n'est jointe.
- **Modifier un brouillon** (Outlook intégré) : **Modifier** sur le brouillon ouvert, puis À, Cc, Cci, objet, texte
  et pièces jointes. La signature et l'échange cité restent. Si le brouillon a changé dans Outlook entre-temps, il
  est relu et la saisie est gardée. Enregistrer n'envoie rien. Chaque destinataire est une pastille qui se glisse
  entre À, Cc et Cci (au clavier : Alt+↑/↓) ; rien ne change dans Outlook avant **Enregistrer**.
- **Envoyer un brouillon** : **Envoyer…** sur le brouillon ouvert, si le jeton porte `Mail.Send`. La confirmation
  montre le brouillon relu dans Outlook (À, Cc, Cci, objet, fichiers, corps). Seule cette version part ; changé
  entre-temps, rien n'est envoyé. Un envoi non prouvé demande de relire le fil avant de recommencer.
- Jamais de mode automatique pour les mails.

**MCP** : `list_mails`, `read_mail` (rend `truncated`, et les noms et tailles des pièces jointes), `suggest_mail_reply` (lecture),
`draft_mail_reply` (brouillon dans Outlook, avec pièces jointes base64 optionnelles), `add_mail_draft_attachment` et `detach_mail_draft_attachment` (ajout/retrait de pièces jointes sur un brouillon existant vérifié `isDraft`). Fil secret ou tronqué : suggestion et brouillon refusés.

Avec Outlook intégré, `list_mail_drafts` donne les identifiants des brouillons récents. Passe le
`draft_id` dans `message_id`, avec le `conversation_id`, à `add_mail_draft_cc` pour ajouter
des adresses en copie ou à `delete_mail_draft` pour déplacer le brouillon vers Éléments supprimés.

- `create_mail_draft` dépose un mail neuf (À, Cc, Cci, objet, texte, fichiers) avec la signature réglée dans Trame.
- `read_mail_draft` rend un brouillon à modifier ; `update_mail_draft` change ses destinataires, son objet ou son
  texte. Seuls les champs donnés changent. La signature reste, l'échange cité aussi sauf `keep_quote: false`.
  Changer l'objet peut changer `conversation_id` : la réponse rend le nouveau.
- `replace_mail_draft_attachment` remplace une pièce jointe, ou la renomme en gardant son contenu. La nouvelle
  version est jointe avant de retirer l'ancienne.

`send_mail_draft` envoie le brouillon existant si l’envoi est autorisé dans Réglages › MCP et si
Outlook dispose du droit `Mail.Send`. Trame demande confirmation si le client MCP le permet et
vérifie l’envoi dans Éléments envoyés. Si le résultat est incertain, vérifie la boîte avant de réessayer.

Depuis l'ADE, `format_mail` transforme le corps Markdown d'un nouveau mail en HTML et fournit
une version texte. Pour déposer une réponse, passe le Markdown à `draft_mail_reply` avec
`format: "dedalus"`. Outlook reçoit les titres, le gras, les listes, les tableaux, les citations
et les liens avec des styles intégrés aux couleurs de Dedalus. La signature et le fil cités
restent sous la réponse. Les appels sans paramètre de format continuent à utiliser le texte brut.

Le rendu reprend l'approche de [Dedalus MCP](https://github.com/Dedalus-ERP-PAS/dedalus-mcp/blob/main/src/markdown.ts)
et la [palette officielle](https://github.com/Dedalus-ERP-PAS/brand/blob/main/design-system/tokens.json).

**Veille** (Réglages › Général › « Me prévenir des nouveaux mails », `ui.mail_watch`, **désactivée par défaut**) : une
question à la page par minute ; dès que la boîte est lisible, une lecture au plus toutes les
3 min. Compteur des fils Prioritaire non lus sur l'entrée Mails du rail ; une seule notification
par arrivée (toast si Trame est au premier plan, notification Windows sinon, jamais pendant un
partage d'écran). Rien n'est marqué lu, rien ne part au cerveau.

## 8. Voie B, étape 1 : le relevé d'Outlook web

Pour choisir les API de la voie B sur des faits, Trame peut ouvrir **Outlook web dans sa propre
fenêtre** (bouton « Se reconnecter à Outlook » si la session l’exige, ou outil MCP `open_outlook_web` ;
application de bureau seulement). Même profil WebView2 que Teams intégré : la session Microsoft
déjà ouverte sert, sinon on se connecte normalement (fenêtre visible).

- **Ce que fait le script injecté** (`ui/src-tauri/outlook-bridge.js`) : il relève la *forme* des
  appels qu'Outlook web fait lui-même. Méthode, hôte, chemin (segments opaques et adresses
  masqués), nom de l'action OWA (`action=` ou `x-owa-actionname`, par exemple `FindItem`), statut,
  type de réponse, **noms** des en-têtes d'authentification, hôte et chemin masqué des WebSockets.
- **Ce qu'il ne fait jamais** : aucun appel, aucune lecture de jeton, cookie, valeur d'en-tête,
  paramètre de requête, adresse, identifiant, corps de requête ou de réponse. Testé
  (`ui/tests/outlookBridge.test.ts`).
- **Le script ne voit que le fil principal.** Il ne voit pas les appels faits par un Worker ou
  par le Service Worker. Il compte les Workers créés (`workers`, un nombre, sans leur URL) et dit
  si un Service Worker contrôle la page (`service_worker`) : `workers` > 0 ou `service_worker` =
  true signifie que des appels faits hors du fil principal manquent dans `endpoints`.
- **Relevé natif (WebView2)** : l'application relève aussi, côté fenêtre, toutes les requêtes
  d'Outlook web, celles des Workers et du Service Worker comprises. Pour chacune : méthode, hôte,
  chemin masqué, action OWA, `source` (`document`, `shared_worker` ou `service_worker`) et nombre
  d'appels ; ni statut, ni type de réponse, ni nom d'en-tête. Il part toutes les 30 s (`kind`
  `net`) et revient dans le champ **`native`** de `GET /api/outlook-web/capture` et de
  `diagnose_outlook`.
- **Page de connexion** : le relevé ne part que d'une page Outlook
  (`outlook.office.com`, `outlook.office365.com`, `outlook.cloud.microsoft`). Sur la page de
  connexion Microsoft, rien n'est envoyé.
- **Où va le relevé** : toutes les 30 s vers le moteur (`POST /api/outlook-web/capture`), qui le
  nettoie encore (`backend/outlook_capture.py` : tout ce qui sort du moule est jeté) et le rend à
  `GET /api/outlook-web/capture` et à l'outil MCP **`diagnose_outlook`**.
- **Demande du MCP** : l'interface applique la demande d'ouverture ou de fermeture dans les 10 s
  et en rend le résultat au moteur (`POST /api/outlook-web/applied` : ouverte ou non, et l'erreur
  s'il y en a une).
- **Fermer** : la croix de la fenêtre ou `close_outlook_web` ; le
  relevé s'arrête avec.

Étape suivante, une fois le relevé fait sur le poste (ouvrir la boîte, un fil, répondre en
brouillon dans la fenêtre) : choisir les appels, puis écrire les ops `maillist` / `mailthread` /
`mailgesture` de la voie B dans ce script, avec les mêmes garde-fous que la voie A. Si le relevé
montre `workers` > 0 ou `service_worker` = true, lire les appels de mail dans `native`.

## 9. Voie B : lecture, gestes et réponse par Outlook web

**Rythme des lectures.** Outlook refuse par un 429 les lectures trop nombreuses en même temps. La
page fait donc ses lectures de fond (listes, compteurs, pièces jointes, photos, agenda) trois à la
fois au plus. Un 429 bref est relu une fois ; sinon les lectures de fond s'arrêtent le temps
demandé (`Retry-After`, 2 min au plus) et rendent `throttled` (HTTP 429 côté moteur). Les lectures
d'un geste (cible, preuve) ne passent ni par cette file ni par cette pause.

Outlook web est la source par défaut. L’outil MCP `set_mail_source` permet de choisir Teams pour un diagnostic. Les ops Outlook passent par la fenêtre Outlook web de Trame (`/api/outlook-web/op-poll` puis
`op-reply`), sur l'API REST d'Outlook (`/api/beta/me`, champs en PascalCase), signées avec le
jeton qu'Outlook pose lui-même ; ce jeton ne quitte jamais la page.

| Op | Appels | Preuve |
|---|---|---|
| `maillist`, `mailthread` | `mailFolders/inbox/messages`, `messages?$filter=ConversationId eq …` | sensibilité lue dans la propriété MAPI 0x36 |
| pièces jointes d'un fil | `messages/{id}/attachments?$select=Id,Name,ContentType,Size,IsInline` pour les 20 derniers mails qui en ont | noms et tailles seulement, images du texte (`IsInline`) écartées |
| `mailattachment` | `messages/{id}` (conversation vérifiée), `…/attachments/{aid}` (taille d'abord, puis `ContentBytes`) | fichier seulement (mail joint, lien partagé : dans Outlook) ; 10 Mo au plus |
| `mailgesture` `read` | `PATCH` `IsRead` | relu |
| `mailgesture` `archive` | `mailFolders/archive` puis `…/move` | nouvel `Id` rendu |
| `mailgesture` `delete` | `mailFolders/deleteditems` puis `…/move` (jamais de `DELETE` : récupérable dans Outlook ; seule exception, `mailempty` sur la Corbeille) | nouvel `Id` rendu |
| `mailempty` (clic droit « Vider », après confirmation) | Indésirables : `mailFolders/junkemail/messages?$select=Id` puis `…/move` vers Éléments supprimés (pas de `DELETE`). Corbeille : `mailFolders/deleteditems/messages?$select=Id` puis `DELETE messages/{id}`, comme « Vider » dans Outlook (éléments récupérables d'Outlook le temps de la rétention). Quatre à la fois, au plus le nombre de mails confirmé à l'écran ; la page rend la main toutes les 100 s, le moteur relance tant que ça avance | `TotalItemCount` du dossier relu ; « vidé » seulement s'il vaut 0 ; jamais optimiste, jamais pour un autre dossier ni par la voie A |
| `mailgesture` `flag` | `PATCH` `Flag.FlagStatus` (`Flagged` / `NotFlagged`) | relu (`$select=Flag`), sinon `uncertain` |
| `mailgesture` `react` | `POST messages/{id}/SetReaction` (`ReactionType`, `IsAdded`), repli `AddReaction` / `RemoveReaction` ; lecture via `GET messages/{id}/Reactions` (ou `$select=ReactionSummary,Reactions`) | les 6 réactions Outlook (`like`, `heart`, `celebrate`, `laugh`, `surprised`, `sad`), cible vérifiée (même conversation), relue après (`reaction_counts`), sinon `uncertain` |
| `mailgesture` `draft` / `send` + `forward` | `createforward`, puis `PATCH` du `Body` et des `ToRecipients` (les seules adresses saisies) | comme une réponse ; en plus, les destinataires du brouillon doivent être exactement ceux saisis, sinon rien ne part |
| invitations (`maillist`, `mailthread`) | `@odata.type` `EventMessage` et `EventMessage/MeetingMessageType` dans le `$select` (relu sans lui sur un 400) ; puis l'événement lié : `messages/{id}?$expand=Microsoft.OutlookServices.EventMessage/Event(...)`, à défaut deux autres syntaxes ; `calendarview` sur le créneau (conflits) et, pour le fil, sur le jour autour (agenda) ; heures demandées en UTC (`Prefer: outlook.timezone="UTC"`) | 15 invitations au plus par lecture, gardées 10 min dans la page ; une lecture ratée laisse le seul genre (invitation, annulation, réponse reçue) |
| `mailgesture` `respond` | l'événement relu, puis `POST events/{id}/accept` / `tentativelyaccept` / `decline` (`Comment`, `SendResponse`) | ma réponse relue sur l'événement (un refus qui retire l'événement : 404 accepté), sinon `uncertain` ; jamais rejoué ; refusé si j'organise ou si la réunion est annulée |
| `mailphotos` | `Users('{adresse}')/photos('64x64')/$value` signé (ma photo : `me/photos('64x64')/$value`), sinon `/owa/service.svc/userphoto` (session de la page) | JPEG ou PNG de 200 Ko au plus, en data URL ; 404 = pas de photo |
| `mailgesture` `draft` | `createreply` / `createreplyall`, `PATCH` du `Body` (texte en tête, échappé, citation gardée), puis `POST …/attachments` (`#Microsoft.OutlookServices.FileAttachment`) | brouillon relu (`IsDraft`, début du texte, fichiers par nom) |
| `mailgesture` `send` | le même brouillon, puis `POST …/send` (sans corps) | comme la voie A (§4) : destinataires comparés à ceux confirmés, relevé de `sentitems` avant, un nouveau mail du fil après, une seule tentative |

- **Droit d'envoyer** : la page lit `scp` dans le jeton d'Outlook et n'en rend qu'un booléen
  (`can_send`). Sans `Mail.Send`, ou avec un jeton illisible, « Envoyer » est grisé et la réponse
  reste un brouillon. L'auto-test (`__trameOutlookSelftest`) rend aussi ce booléen.
- **Pièces jointes à la réponse** : 3 Mo au plus par fichier (un seul `POST` par fichier, pas
  de session d'envoi), 3 fichiers. Refusé avant tout appel, par l'interface
  (`OUTLOOK_WEB_LIMITS`), le moteur (413) et la page.
- **Pièces jointes reçues** : listées et ouvertes comme en voie A (§3), par l'API REST d'Outlook.
- **Délai dépassé** : « non confirmé : Outlook web n'a pas répondu à temps » (409 `uncertain`),
  jamais « non envoyé ».
- **Invitations** : la liste montre sous le mail le créneau, les conflits (ou ma réponse) et un
  bouton RSVP ; le fil montre une carte comme Outlook (créneau, mon agenda du jour autour,
  lieu, organisateur, conflits nommés, « Rejoindre la réunion Teams », Accepter / Provisoire /
  Refuser, « Prévenir l'organisateur » et un mot facultatif). Le pied Teams du corps (numéros,
  code) est replié. Une réponse perdue (délai) est « non confirmée » (409 `uncertain`).
- **Clic droit sur un mail de la liste** : Accepter / Provisoire / Refuser (invitation), Rejoindre
  la réunion Teams, Répondre, Répondre à tous, Transférer, Supprimer, Archiver, Marquer comme lu /
  non lu, Assurer un suivi (indicateur), Ouvrir dans Outlook.
- **Archiver ou supprimer le fil ouvert** ouvre tout de suite le fil suivant de la liste (le
  précédent s'il était le dernier), sans attendre Outlook. Refusé ou annulé, le fil se rouvre, sauf
  si un autre fil a été choisi ou une réponse commencée entre-temps.
- **Annuler un archivage ou une suppression** : le message « Archivé » ou « Supprimé » propose
  **Annuler** (touche `Z` ou `Ctrl+Z`, dix derniers gestes). Chaque mail repart dans le dossier d'où
  il vient : le geste rend `moved_to` et `moved_from`, et `restore` (avec `folder_id`) n'est dit fait
  que si Outlook montre le mail dans ce dossier. La pile est en mémoire : elle s'efface à la
  fermeture et au changement de source.
- **Raccourcis** (hors d'un champ de saisie) : `Alt+A` archiver, `Suppr` supprimer, `Alt+M` lu /
  non lu, `Alt+F` suivi, `R` répondre, `Maj+R` répondre à tous, `Alt+↓` / `Alt+↑` mail non lu
  suivant / précédent, `Alt+Maj+↓` / `Alt+Maj+↑` mail suivant / précédent.
- **Supprimer, annuler, indicateur, réagir (emoji), transférer, répondre à une invitation** : voie B seulement. Avec la source Teams, le moteur les
  refuse avant tout appel (501 `voie_b_only`).
- **Lecture d'avance** (`ui/src/lib/mailPrefetch.ts`) : section Mails ouverte, le fil suivant et les
  4 premiers non lus sont lus un par un et gardés en mémoire pour la session, jamais sur le disque.
  Rien n'est marqué comme lu ; l'ouverture affiche le fil gardé puis le relit. Ces lectures
  (`calm`) passent par la file de fond de la page ; un fil ouvert par l'utilisateur passe d'abord, et
  un refus d'Outlook met la lecture d'avance en pause 5 minutes.
- **Photos** (`POST /api/mail/photos`, 40 adresses au plus) : gardées en mémoire par le moteur
  (une journée ; « pas de photo » six heures ; une lecture ratée est redemandée après dix
  minutes), jamais écrites sur le disque ni journalisées.

