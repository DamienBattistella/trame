# Design system de Trame

Discussions, Mails et Calendrier sont trois écrans d'une même application. Une même fonction s'y trouve **au même endroit**, porte **le même nom**, a **la même icône** et se comporte **de la même façon**. Ces règles s'appliquent à tout nouvel écran et à toute modification d'un écran existant.

## 1. Une action, un seul endroit visible

Une action ne s'affiche qu'à un endroit à la fois. Un deuxième bouton visible pour le même geste, c'est un doublon : on le retire.

Trois niveaux, du plus visible au plus discret :

1. **Toujours là** : ce qui sert à chaque passage (lire, écrire, envoyer, appeler, chercher).
2. **Là quand ça a un sens** : un outil arrive avec ce sur quoi il agit (Corriger, Vérifier et Programmer avec le premier mot écrit) ; un état actif reste visible avec de quoi l'arrêter (mode Auto, Réflexion du modèle).
3. **À un clic** : le reste, dans ⋯ (`MoreMenu`), au même endroit sur chaque en-tête ; les gestes sur la conversation sont aussi dans Ctrl+K.

Rien n'est retiré quand on allège un écran : l'action descend d'un niveau. Ce qui demande l'attention (appel manqué, erreur) remonte tout seul.

| Zone | Ce qu'elle contient | Ce qu'elle ne contient pas |
|---|---|---|
| **En-tête de l'élément ouvert** (fil, conversation, événement) | Titre, puis les actions sur l'élément entier : suivi/favori, lu/non lu, archiver, supprimer, réflexion, résumé, relire, ouvrir dans Teams/Outlook | Rien qui sert à écrire |
| **Zone de saisie** (en bas, façon conversation) | Tout ce qui sert à écrire : répondre / répondre à tous / transférer, destinataires, joindre, emoji, proposer, programmer l'envoi (juste avant Envoyer), envoyer | Les actions sur l'élément |
| **Message** (au survol) | Les actions sur ce message seul : réagir, citer, modifier, supprimer, télécharger ; puis, dans son menu **Plus d'actions** (⋯, dernier avant Supprimer) : enregistrer, épingler, transférer, traduire, dans cet ordre | Les actions sur le fil entier |
| **Ligne de liste** | Au survol : deux actions rapides au plus (archiver, suivi/favori) et le bouton ⋮. Clic droit et ⋮ ouvrent le **même menu** | Les actions déjà visibles dans l'en-tête quand cette ligne est ouverte |
| **État d'un envoi** | Sous le message concerné (« Envoi… », « Non envoyé · Réessayer · Remettre dans la zone de saisie ») ; un envoi programmé, en fin de fil, à la place qu'il prendra (« Programmé pour demain à 09:00 · Annuler l'envoi ») | Une deuxième bannière au-dessus de la zone de saisie |

Le menu contextuel reste l'endroit complet (il est caché tant qu'on ne l'ouvre pas, donc ce n'est pas un doublon). Il suit le même ordre que l'en-tête.

## 2. Ordre des actions

Partout (en-tête, menu, survol), dans cet ordre, en omettant ce qui ne s'applique pas :

1. Action contextuelle principale : **Rejoindre** (réunion en cours ou proche), **Répondre à l'invitation**
2. **Suivi / Favori**
3. **Marquer comme lu / non lu** (mail), **Marquer comme traité** (conversation)
4. **Archiver**, puis **Supprimer** (séparés du reste dans un menu)
5. Outils Trame : **Réflexion du modèle**, **Résumé**, **Discuter de…**
6. **Relire**, puis **Ouvrir dans Teams / Outlook** (toujours en dernier)

## 3. Vocabulaire et icônes

Un verbe, une icône, sur tous les écrans. Le libellé est aussi l'infobulle et l'`aria-label`.

| Action | Libellé | Icône (lucide) |
|---|---|---|
| Favori (conversation Teams) | Ajouter aux favoris / Retirer des favoris | `Star` / `StarOff` |
| Suivi (mail Outlook) | Assurer un suivi / Retirer le suivi | `Flag` / `FlagOff` (jamais l'étoile pour un mail) |
| Lu | Marquer comme lu / Marquer comme non lu | `MailCheck` / `MailOpen` |
| Conversation qui attend quelque chose de toi (non-lu, réponse à relire, relance) | À traiter (`ATTENTION_LABEL`, `lib/pending.ts`) ; jamais une deuxième catégorie « Non lus » pour une conversation. Le point part dès que la conversation est vue (`ReadOnView`, `lib/readOnView.ts`), sauf pour une relance | point `bg-link` |
| Parcourir les équipes Teams et leurs canaux | Équipes (vue de Discussions) | canal : `Hash` ; privé : `Lock` ; partagé : `Share2` |
| Canal lu sans être suivi | Hors de tes discussions (infobulle : comment l'y ajouter) | aucune |
| Traité (conversation) : lue dans Teams, réponse et relance écartées | Marquer comme traité | `CheckCheck` |
| Archiver | Archiver | `Archive` |
| Supprimer | Supprimer | `Trash2` |
| Supprimer dans une série | Cet événement seulement ; Cet événement et les suivants ; Toute la série (`DELETE_SCOPES`, `lib/calendarDelete.ts`) | choix dans la confirmation |
| Relire depuis la source | Relire | `RefreshCw` |
| Ouvrir ailleurs | Ouvrir dans Teams / Ouvrir dans Outlook | `ExternalLink` |
| Rejoindre une réunion | Rejoindre | composant `JoinMeeting` (rejoint dans Trame) |
| Disposition d'un appel | Mettre l'appel à côté ; Agrandir l'appel ; Ouvrir dans une fenêtre ; Ramener dans Trame | `Columns2` ; `Maximize2` ; `PictureInPicture2` ; `PanelRightOpen` |
| Finir un appel | Raccrocher | composant `HangUpButton` |
| Parler à l'agent | Discuter de ce mail / de cette conversation / de cet événement | `MessageCircle` |
| Proposer une réponse | Proposer / Autre proposition | `PenLine` (`ProposeReplyButton`) |
| Joindre | Joindre un fichier | `Paperclip` |
| Fichier reçu dans une discussion | Télécharger (toujours visible) ; puis dans ⋯ : Copier le lien, Ouvrir dans le navigateur, Ouvrir dans Teams. Un clic sur la carte ouvre ce que SharePoint sait montrer (Office, PDF, texte), télécharge le reste (`fileKind`, `lib/attachments.ts`) | `Download` ; `Link2` ; `ExternalLink` |
| Remettre au propre un texte collé (réponse à un mail) | Mettre en forme ; toast avec **Annuler** | `WandSparkles` (`lib/tidyText.ts`) |
| Modifier un brouillon Outlook | Modifier (sur le brouillon ouvert) ; puis **Enregistrer** / **Annuler** dans `MailDraftEditor` | `Pencil` ; `Save` |
| Envoyer un brouillon Outlook | Envoyer… (sur le brouillon ouvert, après Modifier) ; confirmation `MailSendDialog` | `Send` |
| Changer un destinataire de champ (À, Cc, Cci) | glisser sa pastille d'un champ à l'autre, ou Alt+↑/↓ au clavier (`MailRecipientFields`). Cc et Cci vides : boutons **Cc** et **Cci** au bout de la ligne À | — |
| Hauteur de la zone de saisie d'un mail | Agrandir la zone de saisie / Réduire la zone de saisie | `Maximize2` / `Minimize2` |
| Réflexion | Réflexion du modèle | `Brain`, bouton bascule (`aria-pressed`) |
| Autres actions (message, en-tête) | Plus d'actions | `MoreHorizontal` (menu) ; en en-tête, composant `MoreMenu` |
| Autres sections du rail | Plus ; Toujours afficher (épingler une section) | `Ellipsis` ; `Pin` |
| Mode Auto d'une conversation | Activer le mode Auto (menu) ; bouton visible seulement quand il est actif | `Bot` (`AutoToggle`) |
| Enregistrer un message (Teams « Enregistrés ») | Enregistrer ce message / Retirer des enregistrés | `Bookmark` / `BookmarkX` (jamais l'étoile, réservée au favori) |
| Épingler un message dans la conversation | Épingler ce message / Désépingler ce message | `Pin` / `PinOff` |
| Transférer un message | Transférer | `Forward` |
| Aller au message cité ou transféré | clic sur la citation (ou sur l'en-tête du transfert) ; infobulle « Aller au message cité » / « Aller au message d'origine » ; les liens de l'extrait gardent leur clic et leur infobulle | aucune |
| Traduire un message | Traduire / Afficher l'original | `Languages` |
| Programmer un envoi | Programmer l'envoi ; Annuler l'envoi | `CalendarClock` |
| Chercher dans une liste | Rechercher… (jamais « Chercher », « Filtrer ») | `Search` (`ListSearch`) |
| Fiche avant réunion (`MeetingBrief`) | Préparer la fiche ; Préparer à nouveau ; marque « Déduit » sur ce que le modèle déduit | `ListChecks` ; `Sparkles` pour « Déduit » |

Échecs : `toast.error("<Action> impossible", { description: <pourquoi et quoi faire> })`. Pas de « Pas archivé » d'un côté et « Archivage impossible » de l'autre.

## 4. Composants partagés (un seul par usage)

On n'en réécrit pas un en local dans un écran. S'il manque quelque chose, on étend le composant partagé. Les noms marqués *(à créer)* remplaceront des versions locales qui existent encore.

| Usage | Composant |
|---|---|
| Bouton icône (en-tête, survol) | `IconAction` (`components/IconAction.tsx`) : `ghost`, `rounded-full`, `Tooltip` (jamais l'attribut `title`) ; `size="md"` (size-8) en en-tête, `size="sm"` (size-6) au survol ; `pressed` pour une bascule |
| Action secondaire avec texte (carte, popover) | `Chip` (`components/Chip.tsx`) : `outline`, `h-8`, `rounded-full` |
| Fiche avant réunion | `MeetingBrief` (`components/MeetingBrief.tsx`) : la même dans Calendrier (« Préparer ») et Réunions (réunion à venir) ; logique dans `lib/meetingBrief.ts` |
| Image agrandie (message, corps d'un mail, pièce jointe, fichier à envoyer) | `ImageViewer` (`components/ImageViewer.tsx`) : plein écran, zoom, copie ; s'ouvre d'un clic sur l'image, curseur loupe et infobulle « Agrandir l'image » |
| Titre d'une page | `PageHeader` (`components/PageHeader.tsx`) : `h1` en `text-xl`, information courte à côté (`meta`), une phrase dessous, actions à droite. Le titre est au même endroit d'une section à l'autre |
| Titre d'une colonne de liste (Discussions, Mails) | `PaneHeader` (même fichier) : une ligne de `h-12`, le titre à gauche, ses boutons icônes à droite |
| Choix exclusif (filtre, vue, mode) | `Segment` (kit), avec `count` si besoin ; `variant="tabs"`, sans fond de piste, pour filtrer la liste juste en dessous |
| Liste déroulante | `NativeSelect` (`components/ui/select.tsx`) : celle du système, aux couleurs de Trame |
| Zone de saisie | `Composer` *(à créer)* : glisser-déposer, coller, `PendingFiles`, proposition, `Envoyer` |
| Confirmer l'envoi d'un mail (réponse, transfert, brouillon) | `MailSendDialog` (`components/MailSendDialog.tsx`) : destinataires, fichiers, points à vérifier, aperçu |
| En-tête d'un mail à écrire (À, Cc, Cci, Objet) | `MailRecipientFields` et ses lignes `mailFieldRow` : sans cadre, séparées par un filet, dans la même surface que le texte |
| Réponse à une invitation | `Rsvp` (`components/Rsvp.tsx`) : Accepter / Provisoire / Refuser, la réponse donnée enfoncée, prévenir l'organisateur, un mot ; `ANSWER_ICON` pour les menus ; toasts `rsvpDone` / `rsvpFailed` |
| Rejoindre une réunion | `JoinMeeting` (bouton) ou `joinMeeting(url)` (menu) : toujours dans Trame, jamais `openExternal` |
| Appel ou visio en cours | `CallStage` (`components/CallStage.tsx`) : dans la fenêtre de Trame, en grand ou à côté de la section (largeur réglable, par `ResizableListPane`) ; c'est une vue native, au-dessus de l'interface (voir `docs/teams-web-api.md` §16) |
| Recherche dans une liste | `ListSearch` (`components/ListSearch.tsx`) : `rounded-full`, Échap ou la croix efface, toujours visible ; `hotkey` sur la recherche principale d'une section, pour que Ctrl+F y mène partout |
| Chercher ou agir de partout | `QuickSwitcher`, ouvert par Ctrl+K ou le champ au centre de la barre de titre : conversations, commandes, rubriques des Réglages (trouvées par le nom d'un réglage), puis la recherche du texte dans Discussions et Mails |
| Écran vide | `EmptyState` (`components/EmptyState.tsx`) : pastille d'icône `size-10`, titre, phrase, action éventuelle ; `compact` dans une carte ou une liste |
| Chargement / erreur | `LoadState` (`components/LoadState.tsx`) : texte « Lecture de … », erreur avec **Réessayer** (`RefreshCw`) toujours présent. `ListSkeleton` (même fichier) pour une liste dont on connaît déjà la forme |
| Avatar d'une personne | rond partout (`InitialsAvatar` / `PersonAvatar`) ; `size-8` en liste, `size-9` en en-tête de message |
| Dates | un seul module `lib/dates.ts` *(à créer)* (liste : relatif court ; message : date complète) |
| Actions d'un message par les services de Teams | `components/MessageMore.tsx` : `useMessageActions` (état et gestes optimistes), `MessageMoreMenu`, `MessageMarks`, `MessageTranslation`, `ForwardDialog`, `ScheduleButton`, `ScheduledItems` ; libellés dans `lib/messageActions.ts`. Une action que Teams n'offre pas sur ce compte n'a pas de bouton |

## 5. Retours à l'utilisateur

- **Succès** : coche sur l'élément touché (`DoneBadge` / `DoneIcon`), pas de toast de succès.
- **Geste réversible** (archiver, déplacer, marquer lu) : toast avec **Annuler**, sur tous les écrans. Plusieurs mails archivés ou supprimés à la suite partagent un seul toast, qui les compte et propose **Tout annuler** ; Ctrl+Z les reprend un par un (`undoGroup`, `lib/mailUndo.ts`).
- **Où sort un toast** : en bas à gauche, à côté du rail, jamais sur la zone de saisie ni sur « Envoyer ». Seule l'icône porte la couleur ; l'action (**Annuler**, **Réessayer**) est au bout du texte quand elle y tient, sinon sur sa propre ligne. Les messages s'empilent, le dernier devant ; le survol déplie la pile et montre la croix **Fermer**.
- **Confirmation** (supprimer, envoyer un mail, annuler une réunion) : `Dialog`, bouton d'abandon `outline` libellé **Annuler**, bouton d'action à droite (`destructive` s'il détruit).
- **Optimisme** : voir « Interface optimiste » dans `CLAUDE.md`.

## 6. Mise en page

- **Cadre et surface** : la barre de titre et le rail forment un seul fond (`bg-sidebar`), sans filet ; la section est une surface `bg-background` posée dessus. Pas d'autre fond de colonne : un filet suffit.
- **Rail** (`lib/rail.ts`) : Matin, Discussions, Mails, Calendrier ; les autres sections sont dans **Plus**. Une section en sort quand elle est ouverte, épinglée (`ui.rail_pinned`) ou en alerte. Une nouvelle section va dans **Plus**.
- Pas de phrase d'introduction permanente sous un titre qui se comprend seul.
- Une attente (Outlook qui démarre) n'est pas une erreur : fond neutre, jamais de rouge.
- Liste à gauche (`ResizableListPane`, poignée visible au survol et au focus), élément ouvert à droite, zone de saisie collée en bas.
- Écran étroit : la liste et l'élément s'échangent ; le bouton retour porte le nom de la liste (« Boîte de réception », « Archivés », « Discussions »).
- Chaque écran a un titre `h1` (`PageHeader` ou `PaneHeader`) puis le titre de l'élément ouvert en `h2`.
- La hiérarchie se fait par la graisse, pas par la couleur : titres de ligne et de rubrique en `font-semibold` (Segoe UI n'a pas de 500, `font-medium` s'y affiche comme du normal), reste en `text-muted-foreground`.
- Ce qui sert à chaque ligne sans être urgent (archiver, étoile, compte-rendu) ne se montre qu'au survol ou au focus, à la place de l'heure. Seuls restent visibles un état et **Réessayer**.
- Un bouton trop à l'étroit passe dans un menu ⋯ ou à la ligne : jamais coupé par le bord.
- Les Réglages sont rangés par thème (`SETTINGS_GROUPS`, `lib/settingsNav.ts`). Tout nouveau réglage ajoute son nom à `SETTINGS_INDEX`, pour qu'on le trouve depuis la colonne et depuis Ctrl+K.

## 7. Vérifier un écran

Avant de livrer une modification d'interface :

1. Aucune action visible deux fois à l'écran (liste + en-tête + zone de saisie comprises).
2. Libellés et icônes conformes au tableau du §3.
3. Aucun bouton icône sans `Tooltip`.
4. Pas de composant local qui double un composant du §4.
