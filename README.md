<p align="center">
  <img src="docs/logo-animated.svg" width="120" alt="Trame" />
</p>

<h1 align="center">Trame</h1>

<p align="center"><strong>La trame de tes conversations.</strong><br/>
Un assistant Windows qui veille sur tes conversations Microsoft Teams et te prépare des réponses, dans ta voix.</p>

<p align="center">
  <a href="https://github.com/DamienBattistella/trame/actions/workflows/ci.yml"><img src="https://github.com/DamienBattistella/trame/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/DamienBattistella/trame/actions/workflows/build.yml"><img src="https://github.com/DamienBattistella/trame/actions/workflows/build.yml/badge.svg" alt="Build Windows" /></a>
</p>

<p align="center">
  <img src="docs/screenshots/brouillons.png" width="820" alt="Trame — file de brouillons à relire" />
</p>

---

## Ce que fait Trame

Trame tourne en tâche de fond, dans la barre des tâches. Quand quelqu'un que tu as choisi t'écrit sur Teams, Trame lit le message, rédige une réponse dans ton style et te la propose. Tu relis, tu ajustes, tu envoies — ou, pour les personnes de confiance, Trame envoie lui-même après un court délai que tu peux annuler.

- **Il a sa propre fenêtre Teams.** Trame ouvre Teams web dans une fenêtre à lui, cachée, où tu te connectes une fois ; ton application Teams n'est jamais touchée. Aucune application Microsoft Graph à enregistrer, aucun jeton stocké, aucune autorisation d'administrateur : Trame agit dans ta session, par les mêmes appels que Teams fait déjà (le jeton ne quitte jamais la page), et retombe sur l'interface de la page Teams quand un appel n'aboutit pas.
- **Il écrit dans ta voix.** Ton style, ton rôle et ce qu'il doit refuser sont décrits dans un fichier `SOUL.md` que tu déposes dans l'application.
- **Tu gardes la main.** Brouillon par défaut, envoi automatique seulement pour les conversations que tu désignes, pause en un clic.

## Interfaces

### Un démarrage en sept écrans

| | |
|:-:|:-:|
| <img src="docs/screenshots/wizard-bienvenue.png" alt="Bienvenue" /> | <img src="docs/screenshots/wizard-cerveau.png" alt="Choix du cerveau" /> |
| **Bienvenue** — Trame détecte Teams | **Qui rédige ?** — Claude ou GitHub Copilot |
| <img src="docs/screenshots/wizard-test.png" alt="Test de lecture" /> | <img src="docs/screenshots/wizard-watchlist.png" alt="Quelles conversations" /> |
| **Connexion à Teams** — Trame ouvre sa propre fenêtre Teams, tu t'y connectes une fois | **Quelles conversations** — recherche et filtres, même avec des centaines de conversations ; le robot de chaque ligne la passe en *Auto* (Trame envoie) ou la laisse en brouillon |
| <img src="docs/screenshots/wizard-persona.png" alt="Ta voix" /> | <img src="docs/screenshots/wizard-activer.png" alt="Tout est prêt" /> |
| **Ta voix** — dépose ton `SOUL.md`, avec une aide et un modèle à copier | **Tout est prêt** — le récapitulatif, après l'écran GitHub (facultatif) |

<p align="center">
  <img src="docs/screenshots/ame-etats.png" width="760" alt="L'âme de Trame : attente, fichier au-dessus, accepté, refusé" /><br/>
  <sub>L'âme de Trame réagit au dépôt du <code>SOUL.md</code> : elle attend, s'approche quand un fichier arrive, l'absorbe avec plaisir — ou secoue la tête si ce n'est pas le bon format.</sub>
</p>

### Au quotidien

| | |
|:-:|:-:|
| <img src="docs/screenshots/brouillons.png" alt="Brouillons" /> | <img src="docs/screenshots/watchlist.png" alt="Conversations" /> |
| **Brouillons** — leur message, ta réponse modifiable, un bouton Envoyer | **Conversations** — lesquelles suivre, et qui envoie |
| <img src="docs/screenshots/journal.png" alt="Journal" /> | <img src="docs/screenshots/reglages.png" alt="Réglages" /> |
| **Journal** — tout ce que Trame a lu, proposé et envoyé | **Réglages** — cerveau, démarrage, GitHub, sécurité |

### Le brief d'une conversation

<p align="center">
  <img src="docs/screenshots/brief.png" width="760" alt="Brief de conversation : résumé, points ouverts, sujets et contexte GitHub" /><br/>
  <sub>Depuis une réponse à relire (menu …) ou une conversation, « Résumé » résume la discussion, liste les points ouverts et retrouve les PR, issues et commits liés sur GitHub.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/logo-animation.png" width="560" alt="Le logo se dessine au démarrage" /><br/>
  <sub>Au démarrage, le fil du logo écrit le T de Trame pendant que le moteur se lance.</sub>
</p>

## Fonctionnalités

- **Veille ciblée** : seulement les conversations que tu coches — messages privés, groupes, canaux. Dans un groupe ou un canal, Trame ne réagit que si l'on te mentionne, ou une personne que tu as nommée.
- **Deux modes par conversation** : *Brouillon* (tu valides) ou *Auto* (envoi après un compte à rebours de 3, 5 ou 10 s, annulable par la pause ; réglé sur 0 s, l'envoi est immédiat et ne peut plus être annulé).
- **Brouillons éditables** : tu modifies le texte avant l'envoi, ou tu l'ouvres directement dans Teams pour le terminer toi-même.
- **Mentions** : « @ » dans la zone de saisie propose les gens de la conversation et de ton entourage ; à l'envoi, Trame choisit la personne dans les suggestions de Teams, qui la notifie comme une vraie mention. Si Teams ne propose pas exactement une personne de ce nom, rien ne part.
- **Pièces jointes** : trombone, glisser-déposer ou **Ctrl+V d'une capture d'écran** dans la zone de réponse (ou n'importe où dans la discussion) ; l'image jointe se voit en vignette avant l'envoi, agrandie au clic, puis s'affiche dans le fil dès qu'elle part. Les images et fichiers reçus s'affichent dans la discussion. Un texte collé (même copié depuis Word avec une image) reste du texte. Un champ qui n'envoie que du texte (mail, relance, modification d'un message) le dit quand on y colle une image. Ce que tu écris dans une conversation (texte, pièces jointes, citation) y reste quand tu vas en voir une autre, jusqu'à l'envoi ou la fermeture de Trame.
- **Favoris** : épingle une conversation en haut de la liste, dans sa catégorie « Favoris » (étoile au survol d'une ligne ou dans l'en-tête de la discussion, clic droit, ou **Alt+F**). Ordre choisi par glisser-déposer, **Ctrl+Maj+↑ / ↓** ou le clic droit ; indépendant de « Suivie » ; Ctrl+K les propose en premier. Gardés dans `config.json` d'une mise à jour à l'autre.
- **Tout au clavier** : **Ctrl+K** pour aller à une conversation (quelques lettres, Entrée), **Alt+↓ / Alt+↑** pour la conversation non lue ou à relire suivante / précédente, **Alt+Maj+↓ / ↑** pour la suivante / précédente dans la liste, **↑ / ↓** pour parcourir la liste, **Échap** pour revenir de la discussion à la liste (le brouillon reste), **Ctrl+/** ou **?** pour l'aide des raccourcis. Hors Ctrl+K, Échap et l'aide, ils se taisent pendant la saisie ; dans la zone de réponse, Entrée, Maj+Entrée, Tab, @ et Échap gardent leur rôle.
- **Rattrapage** : en un clic, les messages non lus deviennent des brouillons — jamais d'envoi automatique en rafale.
- **Brief de conversation** : en un clic, un résumé de la discussion, les points ouverts, les sujets abordés et les PR, issues et commits GitHub liés, chacun avec la raison du lien. Activable et réglable (20, 30 ou 50 derniers messages) dans les réglages.
- **Connexion GitHub intégrée** : « Se connecter à GitHub » dans le wizard ou les Réglages affiche le code à usage unique ; la connexion passe par `gh`, et Trame signale les organisations qui exigent le SSO.
- **Contexte GitHub** (lecture seule) : quand un message parle d'une PR ou d'une issue, Trame consulte tes dépôts pour répondre juste. Il n'y écrit rien pour rédiger une réponse ; la seule écriture possible est la publication d'un compte-rendu de réunion (voir plus bas), coupée tant que tu n'actives pas l'écriture dans *Réglages › GitHub*.
- **Réponses tirées des dépôts** (lecture seule) : quand un collègue pose une question sur un produit, un outil ou une procédure, Trame choisit les dépôts concernés (ceux de ton compte, de tes organisations et ceux partagés avec toi, d'après leur description et leurs topics ; ou seulement la liste « Dépôts lus »), parcourt leur documentation et leur code, lit les pages utiles et rédige une réponse sur le fond. Le cerveau ne fait que choisir dans les listes que Trame lui montre : il n'a aucun outil. Compte une trentaine de secondes de plus par brouillon ; le rattrapage s'en passe. Réglable dans *Réglages › GitHub*, où « Tester la base de connaissance » montre les fichiers que Trame lirait pour une question. Aussi via MCP : `ask_repos`.
- **Mise à jour automatique** : au lancement, Trame vérifie la dernière version publiée sur GitHub, la télécharge, l'installe et redémarre. Pendant qu'il tourne, il regarde aussi toutes les 15 minutes par défaut (fréquence réglable dans *Réglages › Général › Mises à jour*) ; quand une version attend, un voyant le signale et « Installer et redémarrer » l'installe en un clic. Les mises à jour sont signées ; une mise à jour non signée ou corrompue est refusée.
- **Transcriptions de réunion** (onglet *Réunions*, Teams intégré) : Trame liste tes réunions Teams terminées qui ont une transcription et en enregistre le fichier `.vtt` sur ton poste (`Documents\Trame\Transcriptions` par défaut), au format des transcriptions Teams (`<v Orateur>`), prêt pour un compte-rendu. Il relit l'onglet *Transcript* du récapitulatif, y compris quand Teams réserve le téléchargement à l'organisateur ; rien n'est écrit dans Teams ni envoyé ailleurs. Aussi via MCP : `list_meetings`, `get_meeting_transcript`.
- **Compte-rendu de réunion** (onglet *Réunions*, bouton *Compte-rendu*) : Trame applique un skill de compte-rendu (`meeting-report` par défaut, installé dans un dossier de skills) à la transcription `.vtt`, récupérée d'abord si besoin. Un dialogue montre en direct le prompt exact envoyé au cerveau, sa réflexion et ses étapes, les questions du skill (réponse par boutons ou texte, l'échange continue) et le compte-rendu en Markdown, à copier ou enregistrer en `.md` à côté du `.vtt`. Ce que le skill ferait ailleurs (issues, dépôt) reste du texte proposé ; rien n'est publié dans Teams. Aussi via MCP : `get_meeting_report`. **Compte-rendu déjà écrit ?** Chaque réunion de la liste porte une pastille quand un compte-rendu existe déjà dans un dépôt, quel qu'en soit l'auteur (skill dans un terminal, collègue, deck) : *CR* (fusionné), *CR en PR* (pull request ouverte) ou *CR ?* (probable : même jour, nom proche). Trame lit, sans rien écrire, les fichiers datés des dossiers de comptes-rendus (`docs/reports/<domaine>/AAAA-MM-JJ-<sujet>.md`…) des dépôts associés aux réunions puis de tes listes de Réglages › GitHub, et les rapproche par le jour et les mots du titre ; le détail de la réunion montre le lien, ou les comptes-rendus du même jour. **Publication sur GitHub** (Réglages › GitHub, écriture activée) : une pull request brouillon (normale si le dépôt refuse les brouillons) ajoute le `.md` au dépôt de la réunion, retrouvé par un lien, un nom confirmé par le sujet, ou la série de réunions déjà publiée ; le fichier suit le dossier de comptes-rendus du dépôt. Toujours sur une branche neuve : jamais un fichier existant écrasé, jamais de push sur la branche principale. **Compte-rendu automatique** (coupé par défaut) : après chaque réunion transcrite où tu étais invité, Trame récupère la transcription, rédige le compte-rendu sans poser de question, le contrôle (titre, décisions ou actions, longueur) et ouvre la PR brouillon quand le dépôt est sûr ; sinon tout attend ton clic. Une fois par réunion, seulement après l'activation, jamais de fusion.
- **Skills d'agent** (*Réglages › Skills*) : Trame lit les skills au format partagé par Claude Code, Copilot et `npx skills` (un dossier par skill, un `SKILL.md` avec `name` et `description` en en-tête), dans son propre dossier (`%APPDATA%\Trame\skills`, actifs d'office), dans des dossiers partagés (`~/.agents/skills` par défaut) ou dans un dépôt git cloné en https. Quand il rédige (proposition, correction, vérification, relance, résumé), le cerveau voit le nom et la description des skills actifs et ne lit le texte d'un skill que si la tâche le demande ; le panneau Réflexion dit lequel a été chargé. Aussi via MCP : `list_skills`.
- **Mails Outlook** (section *Mails*, Ctrl+2) : la boîte de réception (Prioritaire / Autres) et ses fils, lus sur Graph dans la page Teams avec le jeton que Teams y a posé. « Proposer une réponse » rédige dans ta voix (SOUL, entourage, vos derniers échanges Teams) ; la réponse part en **brouillon dans Outlook** ; l'envoi depuis Trame, après confirmation des destinataires, n'est proposé que si le jeton de Teams porte Mail.Send (absent sur le poste vérifié : on envoie alors depuis Outlook). Lu / non lu, archive. Jamais d'envoi automatique ; un fil qui contient un mail confidentiel ou privé ne part jamais au cerveau (les étiquettes Purview ne sont pas lues). La boîte n'est lisible que lorsque Teams a posé son jeton Graph. Détails : [`docs/outlook-mails.md`](docs/outlook-mails.md).
- **Serveur MCP local** (facultatif) : Claude Code, Copilot ou Jarvis lisent tes discussions et te proposent des réponses via `http://127.0.0.1:8731/mcp` (jeton). Aucun outil n'envoie : une réponse proposée attend ton clic dans « À relire ». Le serveur couvre tout le protocole MCP utile ici : outils (sortie structurée, liens vers les ressources), ressources `trame://` et modèles (`trame://conversation/{thread_id}`, `…/summary`, `trame://person/{name}`, `trame://draft/{draft_id}`), six prompts, complétion des arguments, progression et journal en flux (SSE), sessions et négociation de version. Si tu autorises l'envoi et que ton assistant sait poser une question (elicitation), Trame te demande de confirmer chaque message avant qu'il parte. Par défaut le serveur ne répond qu'à ce poste ; *Réglages › MCP › Disponible sur le réseau local* l'ouvre aux autres appareils du réseau (adresses privées et Tailscale), toujours avec le jeton, pour `/mcp` seulement. La liaison n'y est pas chiffrée : à réserver à un réseau de confiance.
- **Journaux pour le débogage** : traces et journaux OpenTelemetry (OTLP/HTTP ou fichier local), export manuel en un clic (copier ou fichier), texte des messages masqué par défaut.
- **Application de bureau discrète** : icône dans la barre des tâches, démarrage avec Windows, fermer la fenêtre la réduit, instance unique, taille et position mémorisées.

## Sécurité

- **Jamais dans la mauvaise conversation.** Avant de taper quoi que ce soit, Trame ouvre la conversation visée et vérifie qu'elle est bien active ; s'il a le moindre doute, il refuse et garde le brouillon.
- **Pause automatique pendant un partage d'écran**, pour qu'aucune réponse ne s'affiche devant toute une réunion. Avec Teams intégré, Trame le sait par ton statut : quand Teams affiche « En présentation », rien n'est tapé (les messages attendent dans la file d'envoi) et les notifications cachent le texte des messages ; tout reprend à la fin de la présentation.
- **Jamais deux fois, jamais pour lui-même.** Un brouillon ne peut partir qu'une fois, même en double-cliquant ; Trame ne répond ni à tes propres messages ni à ses propres réponses. Avant de taper, il vérifie que la zone de saisie est vide, pour ne rien mélanger à un texte en cours.
- **Pause et partage d'écran revérifiés au dernier moment**, juste avant la saisie : une pause ou un partage commencés pendant la rédaction annulent l'envoi automatique.
- **Moteur local fermé au web.** Le moteur n'écoute que sur ta machine et ne répond qu'à l'interface de Trame : une page web ouverte dans ton navigateur ne peut ni lire tes messages ni déclencher un envoi. Quand tu quittes Trame, le moteur s'arrête avec lui.
- **Un cerveau sans outils.** Claude est lancé sans outils ni serveur MCP, quels que soient tes réglages ; Copilot est lancé en mode non interactif dans un dossier vide, où ses outils (ceux des serveurs MCP de ta configuration Copilot compris) demandent une approbation que personne ne donne. Dans les deux cas le cerveau ne reçoit que le message à rédiger.
- **Un skill reste du texte.** Ses scripts ne sont jamais exécutés (l'écran Skills signale ceux qui en contiennent), seuls les fichiers texte de son dossier sont lisibles, dans une limite de taille, et ses consignes passent après les règles de Trame : il ne donne au cerveau aucun outil et ne change rien aux garde-fous d'envoi. Les skills des dossiers partagés et des dépôts restent désactivés tant que tu ne les actives pas.
- **Mots bloquants** : si un message ou une réponse contient un terme sensible (RH, salaire, confidentiel…), l'envoi automatique repasse en brouillon.
- **Auto-test au démarrage** : si Trame n'arrive pas à repérer les éléments de Teams, tout l'envoi automatique est suspendu.
- **Ce qui sort de ton poste** : le contenu des messages traités, et le fil d'un mail quand tu cliques « Proposer une réponse » (jamais un fil qui contient un mail confidentiel ou privé), est envoyé au cerveau que tu as choisi (Claude ou GitHub Copilot) pour rédiger la réponse. Si tu actives le serveur MCP local, ses clients lisent aussi tes discussions et tes mails. Si tu actives l'écriture GitHub, un compte-rendu de réunion que tu publies (ou le compte-rendu automatique, s'il est activé) part dans une pull request brouillon du dépôt choisi. Rien d'autre ne quitte la machine. La configuration est stockée dans `%APPDATA%\Trame`.
- **GitHub passe par `gh`.** La connexion se fait avec la commande `gh` du poste (code à usage unique dans le navigateur) ; le jeton reste dans le coffre d'identifiants de `gh` et Trame ne le voit jamais. Pour une organisation protégée par SSO (SAML), le jeton doit y être autorisé, sinon Trame la signale comme bloquée.

## Installer

1. Télécharge l'installeur Windows depuis la [dernière version](https://github.com/DamienBattistella/trame/releases/latest) : `Trame_x.y.z_x64-setup.exe`.
2. Vérifie que la commande `claude` (Claude Code) est installée et connectée sur le poste — ou `gh` avec Copilot si tu choisis ce cerveau.
3. Lance Trame et laisse-toi guider : tu te connectes une fois à Teams dans la fenêtre de Trame.

## Comment c'est construit

```mermaid
flowchart LR
  UI["Interface<br/>Tauri · React · shadcn/ui"] -- "WebSocket + REST<br/>127.0.0.1:8731" --> Engine["Moteur Python<br/>veille · règles · sécurité"]
  Engine -- "Teams web intégré<br/>(WebView2)" --> Teams["Microsoft Teams<br/>(ta session)"]
  Engine -- "rédaction" --> Brain["Claude Code<br/>ou GitHub Copilot"]
  Engine -. "lecture ; PR de compte-rendu si activé" .-> GitHub["gh"]
```

| Dossier | Rôle |
|---|---|
| `ui/` | Interface React (Vite, Tailwind v4, shadcn/ui, Motion) |
| `ui/src-tauri/` | Application Windows : fenêtre, barre des tâches, démarrage auto, moteur embarqué |
| `backend/` | Moteur : veille, règles de déclenchement, file de brouillons, API locale |
| `backend/drivers/` | Pilotage de Teams : `web_api` + `web_bridge` (Teams intégré, le pilote normal), `windows_uia` (ancien pilote de l'appli Teams, gardé pour le diagnostic avec `TRAME_DRIVER=uia`) et `mock` (développement) |
| `tools/probe-teams.ps1` | Sonde UIA historique de l'appli Teams (diagnostic) |
| `DESIGN.md` | Spécification et registre des décisions |

## Développer

Moteur (driver simulé, utilisable sur n'importe quel OS) :

```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest -q tests
TRAME_DRIVER=mock python run.py          # API sur 127.0.0.1:8731
TRAME_DRIVER=mock TRAME_BRAIN=mock python run.py   # démo hors ligne, sans appel à claude ni à Copilot
```

`TRAME_BRAIN=mock` remplace le cerveau choisi (Claude ou Copilot, y compris après un changement dans les réglages) par un cerveau simulé et déterministe : brouillons plausibles et résumés de conversation (`POST /api/threads/{id}/brief`) construits à partir des conversations d'exemple, sans consommer d'abonnement. La recherche GitHub du résumé reste réelle (lecture seule, via `gh`) tant qu'elle est activée dans les réglages.

Interface :

```bash
cd ui
npm install
npm run dev                              # http://localhost:5173
npm run tauri dev                        # application de bureau (Windows, Rust requis)
```

Sans moteur, l'interface (dans un navigateur) fonctionne avec des données d'exemple.

### Instance d'essai, à côté du Trame installé

`npm run tauri dev` se bat avec le Trame installé (même port 8731, instance unique). Pour vérifier une modification dans la vraie application sans quitter son Trame, lancer **Trame (essai)** :

```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
cd ..\ui
npm run tauri:essai
```

| | Trame installé | Trame (essai) |
|---|---|---|
| Moteur | sidecar embarqué, `127.0.0.1:8731` | sources de ce dépôt (`backend/.venv`, ou `TRAME_PYTHON`), `127.0.0.1:8732` |
| Interface | `tauri://localhost` | Vite sur `http://localhost:5174` (`ui/.env.essai`) |
| Identifiant, instance unique | `ovh.battistella.trame` | `ovh.battistella.trame.essai` |
| Données (`TRAME_HOME`) | `%APPDATA%\Trame` | `%APPDATA%\ovh.battistella.trame.essai` |
| Profil Teams intégré | `%LOCALAPPDATA%\ovh.battistella.trame\teams-web` | `%LOCALAPPDATA%\ovh.battistella.trame.essai\teams-web` |
| Démarrage auto, mises à jour | oui | non |
| Icône | bleue | ambre, info-bulle « Trame (essai) » |

La configuration vient de `ui/src-tauri/tauri.essai.conf.json`, fusionnée à `tauri.conf.json` seulement par `npm run tauri:essai` : le build de production ne change pas. `cargo` a besoin des icônes générées (`npx tauri icon src-tauri/icons/source.png`) et d'un fichier `src-tauri/binaries/trame-backend-x86_64-pc-windows-msvc.exe`, même vide (non utilisé par l'essai).

**Se connecter à Teams dans l'essai (une seule fois)** : le profil Teams intégré de l'essai est neuf. Au premier lancement, suivre l'accueil (ou cliquer sur « Afficher » à la ligne Teams des Réglages), se connecter dans la fenêtre « Teams · Trame (essai) », puis la masquer. La session est gardée pour les lancements suivants. Le Trame installé garde sa propre session, sans interruption.

Arrêter l'essai : *Quitter* dans le menu de son icône (ambre) ou `Ctrl+C` dans le terminal. Le moteur d'essai s'arrête avec lui.

### Versions et releases

Les releases sont automatiques et suivent le [versionnage sémantique](https://semver.org/lang/fr/). Après chaque CI verte sur `main`, `build.yml` déduit la version suivante des messages de commit ([Conventional Commits](https://www.conventionalcommits.org/fr/)) depuis le dernier tag, construit l'installeur Windows et publie une Release GitHub avec le manifeste de mise à jour automatique :

| Commit | Incrément |
|---|---|
| `feat: …` | mineur (0.**2**.0) |
| `fix: …`, `perf: …`, `refactor: …`, ou tout message libre | correctif (0.1.**2**) |
| `feat!: …` ou `BREAKING CHANGE:` dans le corps | majeur (mineur tant que la version est en 0.x) |
| uniquement `docs:`, `chore:`, `ci:`, `test:`, `style:`, `build:` | pas de release |

Une release peut aussi être forcée depuis l'onglet **Actions** › *Release (Windows)* › *Run workflow*, en choisissant l'incrément.

## État du projet

Le moteur, l'interface et l'application de bureau sont complets, testés (suite pytest du moteur et tests de l'interface, exécutés en CI) et le build Windows produit un installeur. Teams est piloté par sa version web, dans la fenêtre cachée de Trame (« Teams intégré ») : appels de la page d'abord, interface de la page en secours ([`docs/teams-web-api.md`](docs/teams-web-api.md)). Teams change d'une mise à jour à l'autre : toute étape incertaine échoue du côté sûr, Trame refuse d'écrire plutôt que de risquer la mauvaise conversation. L'ancien pilotage de l'appli Teams par l'accessibilité (UIA) reste pour le diagnostic ([`docs/SONDE-UIA.md`](docs/SONDE-UIA.md), historique).
