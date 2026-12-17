# Développer Trame

Architecture, développement local, instance d'essai et releases. Pour un aperçu de l'application, voir le [README](../README.md).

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

## Lancer en local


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

`TRAME_MOCK_ECHO_SENT=1` (pilote simulé seulement) fait apparaître dans le fil ce que tu envoies depuis Trame, comme Teams le rend : utile pour voir « Vu par … » sous ton dernier message. Coupé par défaut, le fil d'exemple ne change pas.

Interface :

```bash
cd ui
npm install
npm run dev                              # http://localhost:5173
npm run tauri dev                        # application de bureau (Windows, Rust requis)
```

Sans moteur, l'interface (dans un navigateur) fonctionne avec des données d'exemple.

Dans **Discussions**, le bouton **GIF** affiche les tendances de GIPHY à chaque ouverture. La recherche transmet les mots saisis à GIPHY sans filtre de classification ajouté par Trame. Un GIF sélectionné rejoint le brouillon comme pièce jointe animée.

Pour activer le catalogue, définir la clé cliente GIPHY dans `VITE_TRAME_GIPHY_API_KEY` au démarrage de Vite ou à la compilation de l’interface. Pour l’installeur Windows, définir la variable GitHub Actions du même nom. Cette clé cliente est intégrée à l’interface compilée.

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


Le moteur, l'interface et l'application de bureau sont complets, testés (suite pytest du moteur et tests de l'interface, exécutés en CI) et le build Windows produit un installeur. Teams est piloté par sa version web, dans la fenêtre cachée de Trame (« Teams intégré ») : appels de la page d'abord, interface de la page en secours ([`docs/teams-web-api.md`](teams-web-api.md)). Teams change d'une mise à jour à l'autre : toute étape incertaine échoue du côté sûr, Trame refuse d'écrire plutôt que de risquer la mauvaise conversation. L'ancien pilotage de l'appli Teams par l'accessibilité (UIA) reste pour le diagnostic ([`docs/SONDE-UIA.md`](SONDE-UIA.md), historique).
