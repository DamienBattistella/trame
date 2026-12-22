# dedalus-teams-agent — DESIGN

Assistant Teams personnel qui pilote le client **Microsoft Teams v2 natif** sur
le poste Windows de l'utilisateur, via **UI Automation**, pour lire les messages
et proposer / envoyer des réponses dans la voix de l'utilisateur (persona).

Ce document est la référence de conception. Il fige les décisions prises en
interview (voir §12). Il n'y a pas de commentaires dans le code : les
explications vivent ici, dans les commits et dans les PR.

> Les sections 1 à 13 décrivent la conception de départ, par UI Automation. Le pilote
> normal est devenu « Teams intégré » (Teams web dans une fenêtre cachée de Trame,
> section du même nom) ; les sections datées qui suivent priment sur elles.

---

## 1. Principe directeur

> **Historique.** Cette section décrit le pilotage de l'appli Teams par UI Automation, le mode de départ. Depuis le 2026-11-26, le pilote normal est « Teams intégré » (voir la section du même nom) ; UIA reste pour le diagnostic (`TRAME_DRIVER=uia`). Le principe tient toujours (aucune application ni jeton propre à Trame), mais les mails Outlook se lisent sur Graph dans la page Teams, avec le jeton que Teams y a posé (`docs/outlook-mails.md`).

On ne touche **jamais** à l'authentification Microsoft. L'utilisateur ouvre
Teams et se connecte normalement via le portail Entra de son entreprise.
L'agent **conduit la fenêtre Teams réelle**, dans la session déjà ouverte,
exactement comme l'utilisateur le ferait à la main.

Conséquences :
- Aucun appel à Microsoft Graph, aucun jeton emprunté, aucun identifiant
  d'application tiers, aucun clone du client natif.
- Le blocage de consentement administrateur sur `Chat.Read` (constaté sur le
  tenant) devient sans objet : on ne demande rien à Graph.
- C'est de l'automatisation d'interface sur sa propre machine, avec son
  consentement — même catégorie que Power Automate Desktop.

## 2. Contraintes et choix assumés

- **Cerveau** : commutable dans les paramètres. **Claude Code par défaut**
  (priorité), **GitHub Copilot** en alternative.
- **Compte Claude** : OAuth Anthropic, **abonnement Ultra personnel** de
  l'utilisateur. Choix explicite et assumé de l'utilisateur, tracé ici et daté :
  le contenu des messages Teams de l'entreprise transite par son compte
  personnel. Ce n'est pas un défaut technique, c'est une décision prise en
  connaissance de cause (interview, 2026-11-25).
- **Surface UIA instable** : le nouveau Teams est une application WebView2
  (Chromium). L'arbre d'accessibilité expose le DOM, pas des contrôles natifs.
  Les sélecteurs cassent au rythme des mises à jour Teams (~mensuel). **Ce
  n'est pas un logiciel « build-once »** : il demande une maintenance continue.
  Voir §9.

## 3. Architecture

```
┌─────────────────────────────┐   localhost (HTTP/WS)   ┌──────────────────────────┐
│  UI de contrôle (Tauri)     │ ◄─────────────────────► │  Watcher (Python)        │
│  React + shadcn/ui        │                         │  « les mains »           │
│  • Wizard de configuration  │                         │  • UIA Teams (lire/écrire)│
│  • Watchlist + modes        │                         │  • détection nouveaux msg │
│  • File de brouillons       │                         │  • pause + partage d'écran│
│  • Pause / Rattraper / logs │                         │  • file brouillons / auto │
│  • Réglages cerveau/GitHub  │                         └────────────┬─────────────┘
│  • Persona SOUL (drop/edit) │                                      │ invoque
└─────────────────────────────┘                         ┌───────────▼──────────────┐
                                                         │  Cerveau (swappable)      │
                                                         │  claude -p (défaut, Ultra)│
                                                         │  / GitHub Copilot         │
                                                         │  SOUL + N msgs + GitHub    │
                                                         └───────────────────────────┘
```

- **Backend** : watcher Python. Détient toute la logique UIA, la boucle
  d'événements, la file de propositions, la pause, le partage d'écran, le
  rattrapage. Expose une **API locale** (HTTP + WebSocket sur `127.0.0.1`).
- **Frontend** : application desktop **Tauri** (petit binaire natif + icône
  barre des tâches) embarquant une UI **React + shadcn/ui**. Parle au backend
  en local. Développable intégralement hors Windows.
- **Cerveau** : invoqué par le backend. `claude -p` en headless par défaut
  (session Claude Code authentifiée via l'Ultra de l'utilisateur), GitHub
  Copilot en alternative, derrière une interface commune.

## 4. Veille

- **Ciblée** : une *watchlist* composée par sélection dans la liste réelle des
  conversations. Clé de stockage = **identifiant de fil stable**
  (`19:…@thread.v2`), avec **repli sur le nom d'affichage**. L'identifiant est à
  vérifier par build (voir §9) ; le wizard le fait de façon guidée.
- **Toutes surfaces** : DM 1:1, chats de groupe, canaux d'équipe — chacun
  activable indépendamment.
- **Détection** : `StructureChanged` sur le fil ouvert comme signal de réveil,
  puis **diff** contre une empreinte (expéditeur + texte + horodatage) pour
  confirmer un vrai nouveau message ; **poll du badge « non lu »** du rail pour
  les conversations non ouvertes.
- **Au démarrage** : **nouveaux messages seulement**. Pas de rattrapage
  automatique. Un bouton **Rattraper** traite les non-lus à la demande.

## 5. Déclencheur de réaction

- **DM 1:1** : réagit à chaque message entrant.
- **Groupe / canal** : réagit **seulement** sur **@mention de l'utilisateur** ou
  mention d'une **personne nommée** dans la configuration.

## 6. Modes de réponse (par entité)

Deux dimensions **indépendantes** par entité de la watchlist :

| Dimension | Valeurs | Rôle |
|---|---|---|
| **Veille** | on / off | est-ce que je surveille cette entité ? |
| **Mode** | `draft` / `auto` | quand je réagis, brouillon ou envoi ? |

- **Brouillon (`draft`, défaut)** : l'agent **notifie** (toast/son), prépare le
  texte, et ne le **saisit dans la zone de composition que lorsque
  l'utilisateur ouvre ce fil** — il ne détourne jamais la vue en basculant de
  conversation tout seul. Validation = l'utilisateur appuie sur Entrée.
- **Auto (`auto`)** : l'agent saisit **et** envoie, précédé d'un **compte à
  rebours annulable (~5 s)**. L'utilisateur regarde faire et garde un arrêt de
  dernière seconde.
- **Garde-fou mécanique** : **auto-test des sélecteurs au démarrage**. S'il
  échoue, toute entité en `auto` retombe en `draft` pour la session.
- **Bouton Rattraper** : génère **uniquement des brouillons**, même pour les
  entités en `auto` (jamais de rafale d'envois sur un backlog).

## 7. Contexte de rédaction

- **N derniers messages** du fil (configurable, défaut 15), avec report de
  l'auteur quand Teams regroupe les messages consécutifs.
- **GitHub** comme source de contexte :
  - **Lecture seule**. L'agent lit code, issues, PR ; il **n'écrit jamais**
    (pas de commentaire, pas d'issue, pas de commit).
  - Liste de repos **configurable**, **tous actifs par défaut**.
  - Consulté **seulement quand le message le justifie** (sujet repo / code /
    issue détecté), jamais sur un message trivial.
  - Accès via `gh` avec les jetons déjà présents sur le poste.

## 8. Sécurité et contrôle

- **Interrupteur global** de pause (suspend toute la veille d'un coup).
- **Auto-pause en partage d'écran** : l'agent ne saisit rien tant qu'un partage
  d'écran Teams est détecté (sinon une réponse serait visible de toute la
  réunion).
- **Filtre de contenu** : liste de termes qui forcent le brouillon même en
  `auto` (RH, confidentiel, salaire…).
- **Journal** : trace de ce qui est lu, proposé, envoyé.

## 9. Réalité UIA et maintenance

> **Historique.** Cette section décrit le pilotage de l'appli Teams par UI Automation, le mode de départ. Depuis le 2026-11-26, le pilote normal est « Teams intégré » (voir la section du même nom) ; UIA reste pour le diagnostic (`TRAME_DRIVER=uia`).

Vérifié (recherche technique, 2026-11-25) :
- **Robuste** : saisir/envoyer dans la zone de composition ; lire le texte brut
  et l'expéditeur d'un message.
- **Fragile et à maintenir** : détection événementielle propre (événements UIA
  bruyants → repli par poll) ; **identité stable des conversations**
  (l'`AutomationId` *devrait* porter le thread-id mais ce n'est pas garanti par
  build).
- **Parade** : couche de **sélecteurs multi-stratégie**
  (`AutomationId` → rôle+Name → clavier/presse-papier), un **canary** qui
  revalide chaque ancre après une mise à jour Teams, **OCR** en dernier recours.
- **Activation paresseuse** : WebView2 ne construit l'arbre d'accessibilité que
  lorsqu'un client UIA se connecte → se connecter tôt et **réessayer jusqu'à ce
  que l'arbre se peuple**.

## 10. Wizard de configuration

Objectif : le plus court chemin vers « ça marche ». Défauts intelligents,
réglages fins repliés sous « Avancé ».

1. **Bienvenue** — détecte si Teams répond.
2. **Qui rédige ?** — « Se connecter à Claude » (OAuth Ultra) / option Copilot.
3. **Connexion à Teams** — Trame ouvre sa propre fenêtre Teams, cachée, et ne
   l'affiche que si Teams demande de se connecter (une fois). Vérifie : fenêtre
   ouverte, compte connecté, conversations trouvées.
4. **Watchlist + mode par conversation** — la liste réelle des conversations
   s'affiche, l'utilisateur coche qui surveiller ; le robot de chaque ligne passe
   la conversation de `draft` (défaut) à `auto`.
5. **Persona** — zone de **glisser-déposer** du `SOUL.md` (ou « plus tard », un
   défaut est actif), édition et sélection entre plusieurs personas.
6. **GitHub (optionnel)** — connecter `gh`, tous les repos par défaut.
7. **Récapitulatif + Activer.**

## 11. Modèle de configuration

`config.json` (persisté par l'UI). Schéma de référence : voir le fichier
`config.json` du dépôt. Clés principales : `brain`, `model`, `watchlist`
(entrées `{thread_id, display_name, watch, mode}`), `triggers`, `context`,
`github`, `safety`, `ui`. Le persona est un fichier `SOUL.md` déposé via l'UI
(placeholder par défaut).

## 12. Registre des décisions (interview)

> **Historique.** Cette section décrit le pilotage de l'appli Teams par UI Automation, le mode de départ. Depuis le 2026-11-26, le pilote normal est « Teams intégré » (voir la section du même nom) ; UIA reste pour le diagnostic (`TRAME_DRIVER=uia`).

| # | Décision |
|---|---|
| Approche | Pilotage UIA du Teams natif ; ni Graph, ni clone, ni vol de jeton |
| Cerveau | Commutable : Claude Code par défaut, Copilot alternative |
| Compte | Claude via OAuth Ultra **perso** — assumé, pas de restriction données |
| Veille | Continue, ciblée par watchlist (ID de fil stable + repli nom) |
| Surfaces | DM, groupe, canal — toutes, configurables |
| Modes | `draft` + `auto` par entité dès le départ ; auto-test sélecteurs |
| Lecture | Hybride UIA + repli capture multimodale |
| Saisie | Directe dans la compo ; draft = Entrée par l'utilisateur, auto = délai annulable |
| Démarrage | Nouveaux messages seulement + bouton Rattraper (brouillons) |
| Déclencheur | 1:1 = tout ; groupe = @mention / personnes nommées |
| Brouillon | Notifie + saisit à l'ouverture, sans détourner la vue |
| Sécurité | Interrupteur global + auto-pause partage d'écran + filtre + journal |
| Contexte | N derniers msgs + GitHub lecture seule, pertinent, repos tous par défaut |
| UI | Tauri + **shadcn/ui** (Radix + Tailwind) ; panneau complet + wizard court style Apple |
| Marque | Nom produit **Trame** (code : dedalus-teams-agent) ; accent **bleu**, logo bulle + méandre |
| Persona | Drop / édition / sélection dans l'UI ; fourni plus tard |

## 13. Plan de construction

| Phase | Contenu | Où | Développable hors Windows |
|---|---|---|---|
| 0 | Sonde UIA (intégrée au wizard, étape 3) | Poste | non |
| 1 | Backend cœur : UIA lire/écrire + API locale + schéma config | Poste | structure oui, UIA non |
| 2 | Watcher : watchlist, détection, modes, délai, pause/partage, Rattraper | Poste | non |
| 3 | Cerveau : `claude -p` + SOUL + contexte N msgs | Poste | partiel |
| 4 | GitHub lecture seule + pertinence | Poste | oui |
| 5 | UI Tauri + shadcn : panneau complet + wizard + drop persona | Poste | **oui, intégralement** |

L'UI shadcn et une large part du backend se développent hors du poste. Seule la
couche UIA se cale sur la machine (phase 0, le vrai go/no-go).

## Design system (revue de conformité, 2026-11-25)

- **Composants** : shadcn/ui partout où il en existe un (Button, Card, Avatar, Label, Switch, Tabs, DropdownMenu, Sheet, Popover, Tooltip, Kbd, Textarea, Input, ScrollArea, Sonner). Le kit (`components/kit.tsx`) n'ajoute que ce que shadcn n'a pas : contrôle segmenté (radiogroup accessible, flèches), liste groupée façon iOS, pastille d'état, compteur animé.
- **Tokens** : aucune couleur en dur hors logo et illustration. `--primary` sert aux fonds (texte blanc ≥ 4,5:1), `--link` au texte d'accent (≥ 4,5:1 sur fond sombre comme clair), `--success|warning|destructive-foreground` au contenu posé sur ces couleurs.
- **Fondations (revue du 2026-11-28)** : `--success`, `--warning` et `--destructive` sont lisibles en texte sur le fond et sur leur propre teinte à 15 % (badges), en clair comme en sombre (≥ 4,5:1 ; l'orange clair est un ambre foncé). Leur `-foreground` ne sert qu'au contenu posé sur la couleur pleine ; sur un fond teinté (`bg-warning/10`), le texte prend la couleur elle-même (`text-warning`). Jamais `text-primary` : le texte d'accent est `text-link`. `--muted-foreground` tient 4,5:1 sur `--muted` comme sur le fond. Tailles sous `text-xs` : `text-2xs` (11 px), `text-3xs` (10 px) et `text-compact` (13 px), jamais de `text-[11px]`. Pas d'ambre ni de couleur Tailwind brute. Le jour courant est la même pastille bleue pleine dans la grille et dans le mini-mois. Audit axe-core WCAG 2 AA sans violation sur Discussions, Réunions, Calendrier, Journal et Réglages, en clair et en sombre.
- **Accessibilité** : audit axe-core WCAG 2 AA sur les 12 écrans, sans violation (hors animations d'apparition). Chaque interrupteur et bouton-icône a un nom accessible.
- **Vocabulaire** : on *suit* une conversation (jamais « surveiller », jamais « watchlist » à l'écran) ; « Résumé » pour le brief ; pas de jargon technique (sélecteurs, wizard) ; pas de flèches ni d'emoji dans les textes ; phrases courtes, deux-points plutôt que tirets.
- **Parcours façon Apple** : une idée par écran, titre court + une phrase, bouton principal unique en bas, « Retour » en haut à gauche, étape facultative encore vide → bouton « Plus tard » en retrait, récapitulatif avant activation.

### Passe anti-slop (skill `antislop-ui` + `antislop-copywriting`, miqdadbadjuber/anti-slop)

Check-list UI appliquée écran par écran ; choix assumés, avec leur raison :

- **Palette** : bleu Trame + neutres zinc + vert/orange/rouge d'état uniquement. Aucun dégradé, verre, lueur ni grille de fond. Le bleu est réservé à l'action principale et au texte d'accent.
- **Rayons** : pilule pour les boutons, onglets et contrôles segmentés (convention macOS/iOS demandée : « style Apple ») ; cartes et listes en `rounded-2xl`. Pas de pilule sur les textes ni les blocs de contenu.
- **Icônes** : Lucide, cohérent avec shadcn ; aucune icône « IA » générique (étincelle, baguette) : Cerveau a un cerveau, « Proposer une réponse » un stylo, « Apprendre » et « Appris » un mortier, Nouveautés un paquet. L'étoile ne sert qu'aux favoris (comme dans Teams), le robot qu'au mode Auto (Trame envoie seul). Les logos Claude, Copilot et GitHub sont les vrais logos (simple-icons). Le fantôme du dépôt de `SOUL.md` est une illustration liée au produit (l'« âme »), demandée explicitement.
- **Police** : Segoe UI, police système de Windows, cible unique de l'application.
- **Mouvement** : aucune boucle infinie au repos. Le point « En direct » émet une seule onde à la connexion ; le fantôme flotte et cligne quelques fois puis s'immobilise, et ne s'anime en continu que pendant un glisser-déposer. Seuls les indicateurs de chargement tournent tant qu'une action est en cours.
- **États vides** : chacun dit pourquoi et quoi faire (« Aucune conversation suivie » → « Choisir des conversations » ; recherche sans résultat → « Tout afficher »).
- **Connexion** : l'en-tête ne dit rien quand le moteur répond (pas de « En direct ») ; il ne parle que d'un problème : moteur perdu, une pastille rouge « Hors ligne » (icône + mot, reconnexion en infobulle) ; en démo navigateur, « Données d'exemple » en clair (icône fiole), pas seulement dans une infobulle. Sous 1024 px, faute de place, la pastille garde son icône et sa couleur, le mot passe en infobulle et pour les lecteurs d'écran ; « Hors ligne » garde en plus son bandeau dans le panneau. L'état détaillé reste dans Réglages › Santé, Teams déconnecté ou modifié dans son bandeau du panneau.
- **Mise à jour** : rien tant que Trame est à jour ; une version publiée fait paraître, en bas du rail au-dessus du thème (dans l'en-tête pendant le wizard), une icône de téléchargement (bouton fantôme comme le thème) avec une pastille LED d'accent en coin, qui pulse doucement (fixe si le mouvement est réduit) et ne pulse plus pendant l'installation. Infobulle et nom accessible : « Mise à jour 0.x.y disponible : installer ». En démo navigateur, `?update` (ou `?update=0.x.y`) l'affiche.
- **Zone de saisie** : une seule carte (texte, pièces jointes, actions), le focus se lit sur la carte entière. À gauche les outils de rédaction en boutons-icônes avec infobulle (Joindre, Corriger, Vérifier) ; à droite la décision : Ignorer et Proposer en retrait, Envoyer seul en plein. Rien de permanent qui ne sert qu'à l'occasion : les limites des pièces jointes vivent dans l'infobulle du trombone, le filtre du sélecteur et le message de refus ; le rappel clavier n'apparaît que pendant la saisie et s'efface s'il manque de place. Une image jointe se montre en vignette sous le texte (agrandie au clic, croix pour la retirer), un autre fichier en puce à son nom ; à l'envoi, l'image paraît dans le fil telle qu'elle est partie, sans attendre la relecture de Teams. La saisie en cours est gardée par conversation (en mémoire) : en changer ne la perd pas.
- **Listes d'éléments datés (Réunions)** : la plus récente d'abord, regroupée par période (Aujourd'hui, Hier, Cette semaine, La semaine dernière, Plus tôt ce mois-ci, puis le mois) ; dates courtes (« mar. 24 nov. · 11:00–11:45 · 45 min »), la date omise sous Aujourd'hui et Hier. L'état de chaque ligne se lit dans une pastille d'icône à gauche (disponible, en attente, lecture, enregistrée, incomplète, refusée) avec son libellé en infobulle ; l'action de ligne est un bouton discret qui paraît au survol ou au focus, et le seul bouton visible au repos est « Réessayer » d'une erreur. Une action groupée (« Récupérer les N nouvelles ») plutôt qu'un bouton plein par ligne. Une réunion récurrente porte un repère (icône + nombre) qui filtre ses occurrences. Un chemin long s'affiche abrégé (« Documents › Trame › Transcriptions »), le chemin complet dans une bulle qui permet de l'ouvrir, le copier ou le changer.
- **Textes** : pas de tiret cadratin, d'emoji, de flèche, de majuscules d'emphase ni de synonymes en alternance (« résumé » partout, jamais « brief » à l'écran).

### Passe d'ensemble (2026-12-22)

Tous les écrans revus d'un coup, pour qu'ils se lisent comme une seule application. Références : la refonte 2026 de Linear (la structure se sent sans se voir, rien ne réclame une attention qu'il n'a pas gagnée), Slack (la recherche au centre), Fluent 2 (les toasts ne couvrent pas le contenu), Primer (écrans vides et chargements), les recommandations de Microsoft pour les réglages (rubriques nommées, une seule colonne).

- **Barre de titre** : au centre, un champ « Rechercher ou lancer une commande » (Ctrl+K) ouvre la palette sur place, dans toutes les sections. « Discuter avec l'agent » est un bouton à contour : le bleu plein reste à l'action principale de l'écran.
- **Un seul bleu plein par écran** : Envoyer, Nouvelle réunion, Importer. Un compteur, un filtre actif ou une carte n'en ont pas.
- **Favoris** : l'étoile a sa couleur (`--favorite`, or), distincte de l'orange d'avertissement.
- **Boutons** : pilule par défaut dans `ui/button.tsx`, plus à la main à chaque usage.
- **Retour où l'on était** : changer de section puis revenir rouvre la conversation ou le mail qui était ouvert.
- **Réglages** : 18 rubriques en six thèmes, colonne qui défile, recherche par nom de réglage.
- **Réunions** : une réunion à venir a son groupe « À venir », elle n'est plus rangée sous « Aujourd'hui ».

## Personnes : photos et statuts (2026-11-28)

- **Photos** : chaque avatar de personne (liste, en-tête, fil, auteurs d'un groupe, mentions, réunions, annuaire) montre sa photo Teams quand Trame l'a lue, ses initiales teintées sinon. Le pont (`photos`) lit l'avatar de chaque ligne de tête-à-tête de la liste de Teams, comme ta propre photo (`myphoto`), redessiné en 64 px ; une conversation de groupe n'a pas de visage. Le moteur relit les lignes nouvelles toutes les 3 min et toutes les photos chaque heure, garde une photo déjà lue même si sa ligne n'est plus dessinée, et ne la met pas dans `/api/state` : `photos_rev` change, l'interface relit `/api/photos` (nom -> photo). Un nom se retrouve quelle que soit son écriture (« MARTIN, Ana » = « Ana Martin », sans accents ni « (Externe) », `lib/photos.ts`).
- **Statuts** : cinq tons en jetons (`--presence-available`, `-busy`, `-away`, `-ooo`, `-offline`, clair et sombre, `index.css`), jamais la couleur seule : un pictogramme dans la pastille, comme dans Teams (coche : disponible ; tiret : ne pas déranger ; horloge : absent, de retour bientôt ; flèche : absent du bureau ; combiné : en appel ; écran : en présentation ; croix dans un cercle : hors ligne ; occupé et en réunion : rond plein). Pastille de 14 px sur un avatar de 32 px et plus, 12 px en dessous, cerclée du fond. L'en-tête d'une conversation dit le statut en toutes lettres précédé de son point coloré. Composants : `PresenceBadge`, `PresenceLabel`, `InitialsAvatar` (`components/kit.tsx`).

## Largeurs et points de rupture (2026-11-26)

Trame tourne aussi bien en panneau étroit à côté de Teams qu'en fenêtre plein écran sur un poste de bureau. Règle : pas de colonne étroite artificielle, mais une largeur de lecture pour le texte long.

- **Points de rupture** : étroit sous 1280 px (une colonne), moyen à partir de 1280 px (`xl`), large à partir de 1600 px (`3xl`, défini dans `index.css`). Sous 1024 px (`lg`), le rail passe en icônes seules (libellés en infobulle et pour les lecteurs d'écran) et la pastille de connexion de l'en-tête perd son mot. Rien ne déborde ni ne défile en largeur, jusqu'à la largeur minimale de la fenêtre (720 px).
- **Coquille** : Réunions, Organigram et Réglages prennent toute la largeur jusqu'à 1600 px (`max-w-[100rem]`), centrés au-delà, avec une marge de 16 à 32 px selon la largeur. Discussions occupe toute la fenêtre à droite du rail (liste à gauche, 256 px sous 1024 px, 288 px au-delà, 320 px en large).
- **Texte long** : paragraphes plafonnés autour de 70 à 80 caractères (`max-w-xl` pour une introduction, `max-w-3xl` pour le fil d'une conversation et les volets de réglages faits de textes et d'options). Un mail va plus loin : sa carte prend toute la largeur du volet (jusqu'à `max-w-[100rem]`), tableaux compris, et son texte s'arrête à `--mail-measure` (105ch, `index.css`).
- **Listes et tableaux** : toute la largeur disponible (Journaux, Conversations suivies, Organigram, Santé).
- **Réunions en fenêtre moyenne ou large** : liste à gauche, détail de la réunion choisie à droite (384 px, 448 px en large), collé en haut pendant le défilement. Le détail montre le titre entier, la date longue, l'horaire, la durée, l'organisation, la série, et pour la transcription le fichier, les prises de parole, les intervenants et les actions à découvert : Compte-rendu en action principale, Ouvrir, puis en retrait Afficher dans le dossier, Copier le chemin, Récupérer à nouveau. Sans choix, la réunion la plus récente de la liste affichée. En fenêtre étroite, pas de détail : la ligne garde ses actions au survol.
- **Réglages › Journaux** : la recherche, les niveaux et la période se placent sur une ligne quand la largeur du volet le permet. La liste défile dans son cadre, au-dessus des paramètres d’export. À partir de 1280 px, le niveau s'écrit aussi en clair dans une colonne (Info, Alerte, Envoi, Brouillon). Une ligne longue passe à la ligne, alignée en haut sur l'heure. Pas de panneau de détail : une ligne ne porte que l'heure, le niveau et le texte, déjà affichés en entier.
- **Rien de tronqué qui tiendrait** : le compteur de la barre de Réunions passe à la ligne plutôt que d'être coupé par des points de suspension.

## Teams intégré (pilote normal, 2026-11-26)

Pilote par défaut sur Windows, toujours actif (aucune option pour le couper). Le pilotage de l'appli Teams par l'accessibilité (UIA) reste pour le diagnostic (`TRAME_DRIVER=uia`).

- **Pourquoi** : l'arbre d'accessibilité de Teams v2 n'expose ni sélection ni identifiant stable, et lire une conversation oblige à basculer la vue de l'utilisateur. Une copie de Teams web, pilotée par son DOM, lit et écrit sans jamais toucher sa fenêtre.
- **Pas un navigateur sans interface** : l'accès conditionnel classe généralement ces navigateurs comme plateforme non prise en charge, et Microsoft les détecte. On utilise une vraie fenêtre WebView2 de Trame, connectée une fois de façon interactive, puis masquée.
- **Pont** : script injecté (`ui/src-tauri/teams-bridge.js`) → la page ne peut appeler qu'une commande Tauri, `teams_bridge_reply` (capacité `teams-web` limitée à teams.microsoft.com). Le moteur envoie ses ordres par `/api/teams-web/poll`, relayés par l'interface (`teams_web_eval`), réponses par `/api/teams-web/reply`. Confirmation de la conversation par `document.title`, saisie refusée si la zone n'est pas vide ou si une autre conversation est ouverte.
- **Contreparties assumées et affichées** : deuxième session (nouvel appareil dans les connexions), accusés de lecture possibles, refus possible par l'accès conditionnel. Jamais d'envoi sans clic ou mode Auto.
- **Nouveaux messages** : détectés dans les deux pilotes par le changement d'aperçu dans la liste des conversations (`drivers/preview_watch.py`).

## Vue conversation (2026-11-26)

Inspirée de l'écran de conversation de T3 Code, transposée à une conversation Teams entre personnes.

- **Qui parle** : tes messages à droite, en bulle neutre compacte (`bg-muted`, pas de bleu : le bleu reste à l'action principale et au texte d'accent), heure sous le dernier message d'une série. Les autres à gauche, sans bulle, en pleine largeur de lecture : avatar à initiales, nom et heure sur le premier message d'une série seulement. Une série : même auteur, même jour, moins de 5 minutes entre deux messages ; l'heure des suivants apparaît dans la marge au survol. Corps à 15 px, interligne aéré, largeur de lecture `max-w-3xl`.
- **Jours** : un séparateur fin (« 24/11 », « Hier », « Aujourd'hui ») quand le jour change, déduit de l'heure telle que Teams l'affiche. Un fil qui ne nomme aucun jour n'en a pas.
- **Liens par application** : une adresse reconnue devient une pastille discrète (icône de l'application, libellé court, adresse complète au survol) : GitHub `dépôt#123`, `dépôt@abc1234`, `org/dépôt` ; GitLab `projet!12`, `projet#7` ; Jira `ALL-103` (avec le résumé à côté pour un lien nommé) ; Confluence (titre de la page) ; Teams (réunion, message, conversation, canal) ; SharePoint et OneDrive (nom du fichier) ; Figma. Une clé Jira seule (« ALL-94 ») n'est reconnue que si son projet a déjà été lié dans le fil : jamais « UTF-8 » ni « ISO-8601 ». Une adresse quelconque reste un lien souligné. Pastille en teinte du texte (`foreground/6 %`), jamais en couleur pleine ; seuls les logos gardent leur couleur.
- **Tableaux** : un tableau reçu dans Teams est transcrit en Markdown par le pont (`| a | b |`, ligne de séparation), le Markdown tapé aussi ; l'interface le rend en vrai tableau (en-tête discret, lignes fines, défilement horizontal s'il est large), cellules avec pastilles et `code`. Jamais de HTML injecté : tout est rendu par éléments React.
- **Chronologie** : sur le bord gauche du fil, un trait par message (plus long en tête de série, plus court pour les tiens), le message au milieu de la vue mis en avant. Survol : aperçu (auteur, heure, début du texte) ; clic ou Entrée : saut immédiat, avec un bref halo sur le message (sans halo si les animations sont réduites). Un seul arrêt de tabulation, flèches, Début et Fin. Fil très long : un trait par tranche de messages. Composant maison (`ScrollTimeline`) : shadcn/ui n'en a pas (son `MessageScroller` ne sait que sauter à un message et remplacerait `use-stick-to-bottom`).

## Navigation (2026-11-26)

Un rail vertical persistant, à gauche, sur tous les écrans du panneau : la convention des applications de bureau que Trame côtoie (Teams, Slack, Linear). Il remplace les onglets en pilule de l'en-tête et le groupe d'état en haut à droite.

- **En haut, les sections** : Discussions, Mails, Réunions, Calendrier, Organigram. Icône et libellé court dessous dès 1024 px (rail de 76 px), icône seule en dessous (56 px), libellé en infobulle. Section active : fond `secondary` qui glisse d'une section à l'autre, icône en `--link` au trait plus épais, `aria-current="page"`. Pas de rôle d'onglet : c'est une navigation d'application (`nav` « Navigation principale »), pas un jeu d'onglets dans une page. Le nombre de conversations à traiter est une pastille pleine au coin de l'icône Discussions, redit dans le nom accessible.
- **En bas, ce qui règle l'application**, comme la zone de profil de Teams ou Slack, de haut en bas : mise à jour (seulement si une version attend), thème, pause, Réglages, puis, sous un filet, ton statut Teams. Boutons-icônes de 40 px, infobulle à droite avec le raccourci en touches ; Réglages porte `aria-current` quand il est ouvert.
- **Pause** : un interrupteur (`role="switch"`, « Trame actif ») : lecture verte quand Trame lit Teams, pause orange sur fond orange pâle sinon, et dès 1024 px son état écrit dessous (« Actif », « En pause ») pour ne pas passer pour un bouton de lecture. Le bandeau du panneau redit la pause.
- **Statut Teams** : un rond de profil avec la pastille de présence au coin ; le menu (statut, durée, message) s'ouvre à droite du rail, aligné en bas.
- **En-tête** : la marque (logo centré au-dessus du rail), la recherche au centre (Ctrl+K), un problème de connexion s'il y en a un, l'agent, les boutons de la fenêtre. Rien d'autre. Pendant le wizard, sans rail, mise à jour et thème y restent.
- **Raccourcis** : Ctrl+1 à Ctrl+5 pour Discussions, Mails, Réunions, Calendrier, Organigram ; Ctrl+, pour Réglages (convention des applications de bureau). Lus par le code de la touche pour marcher en AZERTY, partout sauf quand une fenêtre ou un menu est ouvert ; listés dans l'aide (Ctrl+/).
- **Repères d'une ligne de discussion**, dans un ordre fixe, à droite de l'aperçu : d'abord le mode Auto, puis au plus un état. Une couleur par sens : neutre pour un réglage (la pastille « Auto » avec son chronomètre, en toutes lettres pour ne rien avoir à décoder), bleu pour « À traiter » (un point, le même pour un message non lu, une réponse à relire ou une relance proposée : l'infobulle dit pourquoi), point gris pour un non-lu en sourdine ou archivé, qui n'est pas à traiter. « Auto » reste sur chaque conversation en Auto, même nombreuses : c'est un fait de sécurité propre à la ligne (Trame peut y envoyer seul), et son absence dit aussi quelque chose ; il est donc discret, jamais coloré. Une seule infobulle par ligne (composant Tooltip, à droite) donne le sens et l'action de chaque repère ; elle s'ouvre au survol des repères et quand la ligne prend le focus au clavier, et le même texte est la description accessible de la ligne (`aria-describedby`).
- **Réglages** gardent leur propre colonne de rubriques (192 px sous 1024 px, 224 px au-delà), rangées par thème sous un champ de recherche à droite du rail.

## Glisser-déposer entre sections (2026-11-26)

Ranger une conversation en la déplaçant dans la liste, comme on le ferait dans Teams ou Slack, avec les mêmes actions que l'étoile et l'interrupteur « Suivie ».

- **Cibles** : Favoris (ajoute aux favoris, à la place choisie ; à l'intérieur, change l'ordre), Suivies (retire des favoris et suit), Autres (retire des favoris et ne suit plus), Archivées (archive). « À relire », « À relancer » et « Non lus » ne sont pas des cibles : leur contenu suit un état calculé par Trame. Une conversation déplacée qui a encore une réponse à relire, une relance ou un message non lu reste affichée dans cette section, et le toast le dit.
- **Retour visuel** : pendant le glisser, les cibles se teintent légèrement, Favoris, Suivies et Autres paraissent même vides (« Déposer ici »), la cible survolée prend un fond et un filet bleus, une section refusée s'estompe. Dans Favoris, une ligne bleue montre la place d'insertion. Sous le pointeur, un aperçu de la ligne dit ce que le dépôt va faire (« Favoris », « Suivre », « Ne plus suivre ») ou pourquoi il est refusé (« Pas ici : … »). La ligne d'origine reste en place, estompée.
- **Annuler** : chaque dépôt finit par un toast (« Chiara Rossi ajoutée aux favoris », bouton Annuler) qui défait exactement ce qui a été fait. Le réordonnancement des favoris n'en a pas : c'est une manipulation directe, visible.
- **Clavier et lecteurs d'écran** : le menu contextuel de la ligne (clic droit, touche Menu, Maj+F10 ou le bouton « … » au survol) propose les mêmes rangements (favoris, Suivre ou Ne plus suivre, Déplacer vers Suivies ou Autres pour un favori, Archiver) ; Ctrl+Maj+↑/↓ reste le raccourci pour monter ou descendre un favori (Alt+↑/↓ sert déjà à passer d'une conversation non lue à l'autre). Les toasts sont annoncés, et dnd-kit annonce la saisie, la cible survolée et l'annulation.
- **Bibliothèque** : `@dnd-kit/core` (léger, maintenu, aperçu par `DragOverlay`, annonces accessibles) plutôt que le glisser-déposer HTML5, faible au clavier et au toucher, ou `Reorder` de motion, qui ne sait réordonner qu'à l'intérieur d'une seule liste. Le glisser démarre au-delà de 6 px, pour qu'un clic reste un clic. La cible est lue sous le pointeur réel (`pointermove` sur la fenêtre, puis `elementsFromPoint` et les attributs `data-drop`) et non dans les mesures et coordonnées de dnd-kit : les sections vides qui paraissent en s'animant décalent les autres, et ses coordonnées ajoutent le défilement de la liste. La cible survolée est relue à chaque changement (`onDragOver`), pas seulement au mouvement. Les sections sont jointives (marge intérieure, pas d'espace entre elles) pour qu'aucun dépôt ne tombe dans un trou.

## Archivage (2026-11-26)

Ranger hors de la vue une conversation qui ne sert plus, sans rien perdre, comme « Masquer » dans Teams.

- **Ce que veut dire archivée** : la conversation quitte les sections de Discussions pour « Archivées », repliée en bas de la liste, avec « Désarchiver ». Rien n'est supprimé, ni dans Trame (suivi, mode, favori gardés) ni dans Teams. Elle revient d'elle-même au prochain message reçu, ou quand la liste Teams montre une activité nouvelle (non lu, autre heure qu'à l'archivage).
- **À la main** : clic droit, touche Menu, Maj+F10 ou bouton « … » au survol, puis « Archiver » ; ou glisser-déposer sur « Archivées ». Un toast « Chiara Rossi archivée · Annuler », avec la règle du retour en clair.
- **Automatique** : Réglages › Conversations, « Archiver les conversations sans activité depuis » Jamais, 7, 14, 30 ou 90 jours. **Jamais par défaut** : une conversation qui disparaît seule surprendrait, et Teams lui-même ne masque rien tout seul ; c'est un choix à faire en connaissance de cause. Jamais un favori, une réponse à relire, une relance en cours ni une conversation en mode Auto (le mode Auto n'est jamais coupé en silence), et jamais sur un âge inconnu : l'âge vient de l'heure de la liste Teams (« 09:31 », « Hier », « mar. », « 25/11 ») et des messages que Trame a vus passer.
- **Masquer aussi dans Teams** : option désactivée par défaut, par le service de chat de Teams (API Teams web) ; la conversation revient dans Teams en désarchivant ou au prochain message. Sans ce service, l'option reste grisée et le dit : l'archivage reste dans Trame.
- **Menu de la ligne** : « Marquer comme traité » (Alt+M) sort la conversation de « À traiter » sans l'ouvrir : lue dans Teams, réponse préparée et relance écartées. Annulable 8 s pour la réponse et la relance (le moteur ne les écarte qu'ensuite) ; le message, lui, reste lu dans Teams.
- **À traiter (2026-12-22)** : une seule catégorie remplace « Non lus » et « À traiter ». Une conversation y est tant qu'elle a un message non lu (hors sourdine et archives), une réponse à relire ou une relance proposée. Une seule définition (`ui/src/lib/pending.ts`, `trame.attention`) sert au filtre, au point de la ligne, à la pastille du rail, à celle de la zone de notification, à Alt+↓/↑ et à Ctrl+K : partout le même nombre. Le filtre porte sur toute la liste, favoris compris, sinon son compte différerait de la pastille ; une recherche l'ignore.
- **Moteur** : état persistant dans `config.json` (`archived`), vidé par la réinitialisation ; `POST /api/archive/{id}`, `GET /api/archive` ; `list_conversations` du MCP dit `archived` (lecture seule).

## Persona vivant (2026-11-27)

- **Réglages › Persona** : le `SOUL.md` tel que Trame le lit, section par section (consignes, exemples), avec sa qualité ; **Éditer** (enregistrer garde la version précédente, exemple de réponse à la demande) ; **Historique** (chaque version datée et étiquetée Départ / Édité / Appris / Restauré, différences avec l'actuelle resserrées autour des changements, **Restaurer** en un clic : la version remplacée reste dans l'historique). 50 versions au plus, dans `soul_history/` du dossier de Trame.
- **Apprendre des conversations** (activé par défaut, désactivable) : Trame note ce que tu fais de ses réponses, depuis l'interface seulement (jamais les envois par MCP, les relances ni le mode Auto) : brouillon ou proposition **corrigé** avant envoi, **validé tel quel**, **écarté**, ou message **écrit** de ta main. Tous les 8 échanges qui disent quelque chose (corrigé, écarté, écrit), ou à la demande (le rythme vient de `persona.learning.every` dans `config.json`, borné de 3 à 50, sans réglage dans l'interface), le cerveau réécrit la seule section `## Appris des conversations` : 12 règles d'écriture générales au plus, appuyées sur au moins deux échanges, jamais un fait, un nom ou un engagement.
- **Garde-fous** : les autres sections, écrites par la personne, ne sont jamais réécrites et priment ; une règle qui toucherait l'envoi automatique ou la relecture est écartée à la lecture ; chaque leçon est une version restaurable. Les échanges observés (200 au plus, 600 caractères par texte) restent sur le poste (`soul_signals.jsonl`) et s'oublient d'un clic ; la réinitialisation efface versions et échanges.

## Calendrier (2026-11-27)

Les réunions Teams que Trame a lues, placées dans une semaine (ou un jour) en grille horaire, comme l'agenda de Teams ou d'Outlook. Même liste que Réunions, partagée en mémoire : rien n'est relu dans Teams sans clic sur « Chercher mes réunions » ou « Relire ».

- **Grille** : lundi à dimanche, colonne des heures à gauche avec le fuseau, jour en cours en pastille pleine, week-end estompé, ligne rouge de l'heure actuelle avec son heure dans la marge. Plage de 8 h à 19 h, élargie pour montrer chaque réunion et l'heure actuelle. Des réunions qui se chevauchent se partagent la largeur. Une réunion sans horaire lisible passe en tête du jour (« Sans heure »). À l'ouverture, la vue défile jusqu'à l'heure actuelle, sinon jusqu'à la première réunion.
- **Couleur = état de la transcription**, pas une couleur par réunion : vert enregistrée sur le poste, violet Teams à récupérer, neutre sans transcription. Fond teinté et filet de la même teinte, jamais de couleur pleine ; légende sous le mini-mois, limitée à ce qui est à l'écran.
- **Volet de la réunion** (Popover ancré au bloc, à droite ou à gauche selon la place, plafonné à la hauteur disponible) : état et moment relatif (« Hier », « Dans 40 min ») en pastilles, titre, jour et horaire, organisation, Compte-rendu en action principale ; onglets Transcription (état, fichier, intervenants, dossier, puis Ouvrir, Afficher dans le dossier, Copier le chemin ou Récupérer la transcription) et Détails (date, horaire, série, conversation). Pas de dégradé ni de grille décorative dans l'en-tête, contrairement à la maquette de départ : la passe anti-slop les exclut.
- **Barre** : à gauche ce qui dit où l'on est (Aujourd'hui, précédent, suivant, période en clair, numéro de semaine ISO), à droite ce qui agit (Relire, Jour ou Semaine, Nouvelle réunion). La vue choisie est enregistrée (`ui.calendar_view`, « week » par défaut).
- **Grand écran** : le calendrier prend toute la largeur de la fenêtre, sans le plafond de 1600 px des autres sections (une grille n'est pas du texte long). La hauteur d'une heure suit la hauteur de la vue pour que 11 h tiennent sans défiler (64 px au moins, 120 px au plus), et l'heure en haut de la vue reste la même au redimensionnement. Le contenu suit la place réelle (requêtes de conteneur) : nom du jour en entier dès que la colonne fait 144 px, titre d'un bloc en 13 px dès 192 px et à la ligne tant que l'heure garde la sienne, heure de fin dès 88 px, lieu ou organisation en troisième ligne dès 128 px de large et 60 px de haut. Heures et fuseau en 12 px à partir de 1600 px, mini-mois en 288 px.
- **Fenêtre moyenne ou large** (≥ 1280 px) : mini-mois à gauche (semaine affichée surlignée, point sous les jours qui ont des réunions, clic sur un jour pour y aller) les agendas affichés et la légende. En dessous, la grille seule : les mêmes choix passent derrière « Affichage ».
- **Vide** : sans liste lue, une invitation à chercher ses réunions ; sur une période sans réunion, un bouton vers la dernière.

## MCP complet (2026-11-27)

Le serveur MCP (`backend/mcp_server.py`, Streamable HTTP sur `/mcp`, protocole 2025-06-18, 2025-03-26 et 2024-11-05 acceptés) ne se limite plus aux outils et prompts.

- **Ressources** en lecture seule : `trame://status`, `persona` (Markdown), `conversations`, `drafts`, `settings` (sans jeton), `skills`, `logs`, `report/latest`, plus une ressource par discussion suivie ou favorite. Modèles : `trame://conversation/{thread_id}` (identifiant encodé), `…/{thread_id}/summary`, `trame://person/{name}`, `trame://draft/{draft_id}`. Pas d'abonnement : rien n'est poussé hors requête (`GET /mcp` reste 405).
- **Outils** : `structuredContent` quand le résultat est un objet (le texte JSON reste pour les anciens clients), et un `resource_link` vers la discussion quand le résultat en nomme une.
- **Prompts** : trier, répondre (persona jointe en ressource embarquée), résumer, rattraper, compte-rendu de réunion, diagnostiquer.
- **Complétion** des noms de discussion, des `thread_id`, des personnes de l'entourage et des `draft_id`.
- **Flux SSE** pour un `tools/call` seulement quand il sert : jeton de progression, journal demandé (`logging/setLevel`) ou envoi à confirmer. Sinon la réponse reste du JSON simple.
- **Confirmation d'envoi** (elicitation) : avec l'envoi autorisé, si le client déclare `elicitation`, `send_draft` et `send_message` demandent « Envoyer ce message à … ? » ; refus, annulation ou silence de 2 min : rien ne part. Un client sans elicitation garde le comportement d'avant.
- **Sessions** : `Mcp-Session-Id` à l'initialisation (50 au plus, en mémoire), `DELETE /mcp` la ferme. Une session inconnue (Trame redémarré) est servie sans état plutôt que refusée.
- **Hors champ** : sampling et roots (Trame a son propre cerveau et ne lit pas de fichiers du client).

### MCP sur le réseau local (2026-11-30)

Réglage `mcp.lan`, désactivé par défaut (*Réglages › MCP › Disponible sur le réseau local*).

- **Écoute** : `backend/run.py` choisit l'interface au démarrage du moteur, `0.0.0.0` si `mcp.enabled` et `mcp.lan`, `127.0.0.1` sinon. Activer le réglage demande donc de redémarrer le moteur (bouton *Redémarrer* du volet) ; `GET /api/mcp/network` dit ce que le moteur écoute vraiment et les adresses privées du poste.
- **Filtre** (`LocalOnly`, `backend/lan.py`) : c'est l'adresse de l'appelant (pair TCP, jamais un en-tête) qui décide. Depuis ce poste, rien ne change. Depuis une autre machine : `/mcp` seulement, adresse privée (RFC 1918, lien local, plage CGNAT de Tailscale, ULA IPv6), sans en-tête `Origin` (une page web en envoie toujours un sur un POST), et le jeton reste exigé. L'API de l'interface et le WebSocket répondent 403.
- **Coupure immédiate** : le filtre lit le réglage à chaque requête ; le désactiver refuse le réseau tout de suite, le port ne se ferme qu'au redémarrage.
- **Limite assumée** : HTTP sans TLS. Le jeton et le texte des messages circulent en clair sur le réseau local ; le volet le dit.
