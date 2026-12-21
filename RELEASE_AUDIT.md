# Audit avant publication

Les vérifications lourdes ne tournent pas à chaque PR : elles demandent un poste Windows,
le vrai Teams et une vraie mise à jour. Elles sont regroupées ici et faites une fois,
volontairement, avant qu'une version parte chez l'utilisateur. Chaque PR garde un retour
rapide (CI en quelques minutes) ; le « moment de vérité » a lieu ici.

## Comment une version part aujourd'hui

- **À chaque PR** (`.github/workflows/ci.yml`, « CI ») : `npm ci`, `npm test` et
  `npm run build` dans `ui/` ; import du moteur (`TRAME_DRIVER=mock python -c "import run"`)
  et `python -m pytest -q tests` dans `backend/`. Rien n'y est construit pour Windows.
- **Après chaque CI verte sur `main`** (`.github/workflows/build.yml`, « Release
  (Windows) ») : `.github/scripts/next-version.sh` déduit la version des commits depuis
  le dernier tag `vX.Y.Z` (`feat` → mineure, `!` ou `BREAKING CHANGE` → majeure, tout
  autre → correctif ; aucune version si les commits ne sont que `docs`, `chore`, `ci`,
  `test`, `style` ou `build`, ni si `main` a déjà avancé). Puis, sur `windows-latest` :
  1. *Backend sidecar* : moteur Python empaqueté par PyInstaller (`trame-backend.exe`,
     avec `config.json`, `SOUL.md` et `ENTOURAGE.json` du dépôt), puis **essai du
     moteur empaqueté** : il doit répondre sur `127.0.0.1:8731/api/state` et écrire
     `otel.jsonl` (cerveau `mock`, sans Teams) ;
  2. *Tauri build* : changelog (`.github/scripts/changelog.mjs` → `ui/src/changelog.json`,
     les « nouveautés » affichées dans l'appli), version écrite dans
     `ui/src-tauri/tauri.conf.json`, installeur NSIS signé avec
     `TAURI_SIGNING_PRIVATE_KEY`, manifeste `latest.json` (version, notes, signature,
     URL de l'installeur) ;
  3. *Publish GitHub Release* : `vX.Y.Z` marquée « latest », avec l'installeur, sa
     signature `.sig` et `latest.json`.
- **Chez l'utilisateur** (`update_on_launch`, `ui/src-tauri/src/main.rs`) : au
  lancement, l'appli installée lit
  `https://github.com/DamienBattistella/trame/releases/latest/download/latest.json`,
  télécharge la version signée, **arrête le moteur** (`taskkill /T` sur tout l'arbre
  du sidecar), installe en mode `passive` et redémarre. Un échec laisse la version en
  place et relance le moteur.
- **Les réglages ne voyagent pas avec l'installeur** : `config.json`, `SOUL.md`,
  `ENTOURAGE.json`, le journal et le reste vivent dans `%APPDATA%\Trame`
  (`backend/config.py`). Le moteur n'y copie le fichier livré qu'au premier lancement
  (`_seed`) ; `SOUL.md` n'est remplacé que s'il est encore identique, octet pour octet,
  à une version livrée auparavant (`_FORMER_SHIPPED_SOULS`) ; `ENTOURAGE.json` ne
  revient jamais une fois supprimé.

Toute fusion sur `main` qui contient un commit publiable part donc chez l'utilisateur
quelques minutes plus tard, et l'updater ne sait pas revenir en arrière : une mauvaise
version se corrige par une version suivante. D'où cet audit, **avant la fusion** :

- **obligatoire** pour une PR qui touche la zone de publication : `backend/config.py`,
  `backend/settings.py` (forme de `config.json`, migrations), `config.json`, `SOUL.md`,
  `ENTOURAGE.json`, `backend/run.py`, `backend/requirements.txt`, les options
  PyInstaller ou n'importe quelle étape de `.github/workflows/build.yml`,
  `.github/scripts/`, `ui/src-tauri/` (dont `tauri.conf.json`, `Cargo.toml`,
  `main.rs`, les ponts `*-bridge.js`) ;
- **sinon, régulièrement** sur `main`, et au plus tard avant une version majeure ou
  mineure annoncée.

## Liste de vérification

À faire dans l'ordre, sur le candidat (la branche de la PR, ou `main`).

1. **Relire le diff cumulé depuis la dernière version.**
   `git fetch --tags && git diff "$(git tag --list 'v*' --sort=-v:refname | head -n1)"..HEAD`
   (ajouter `-- backend ui/src-tauri .github config.json` pour la zone de publication).
   Partir de zéro : simplifier, supprimer le code mort, réconcilier ce que plusieurs PR
   ont rendu incohérent. Vérifier que chaque changement de réglage a son test de
   survie ou de migration (`REVIEW.md`, § Tests à exiger, point 2).

2. **CI verte sur le candidat** : les deux jobs de « CI » (*UI build*, *Backend smoke*).

3. **Version et nouveautés attendues.** Le type des commits donne la bonne version :
   un `feat` oublié ne fait qu'un correctif ; un `!` fait une majeure. Lancer
   `node .github/scripts/changelog.mjs --next X.Y.Z --out /tmp/changelog.json` et relire
   les nouveautés telles que l'appli les affichera : en français, compréhensibles sans
   le code, sans nom de client ni donnée personnelle.

4. **Essai à blanc de la publication.** *Actions › Release (Windows) › Run workflow*
   sur la branche du candidat, `dry_run` coché (groupe de concurrence à part : il ne
   bloque jamais une vraie publication). Vérifier :
   - *Backend sidecar* vert, y compris l'essai du moteur empaqueté (un module chargé
     dynamiquement qui manque aux options `--collect-*` / `--hidden-import` casse ici,
     pas dans la CI des PR) ;
   - *Tauri build* vert **sans** l'avertissement « TAURI_SIGNING_PRIVATE_KEY absent »
     ni « Pas de signature : latest.json non publié » : sans signature, les postes
     installés ne recevraient pas la mise à jour ;
   - l'artefact `trame-windows` contient l'installeur `*-setup.exe`.

5. **Mise à jour sur un vrai poste Windows** (pas possible en CI) :
   - partir de la **version précédente installée**, avec un `%APPDATA%\Trame` réel
     ou préparé : des réglages changés par rapport aux défauts (dont la section `ui`),
     une clé inconnue ajoutée à la main dans `config.json`, un `SOUL.md` personnalisé,
     un `ENTOURAGE.json` modifié, des assistants MCP avec leurs clés ;
   - garder une copie de `config.json`, installer l'artefact de l'essai à blanc par-dessus
     (même chemin que l'updater : mode `passive`, appli fermée), relancer ;
   - comparer : chaque valeur et chaque clé est toujours là (la clé inconnue aussi) ;
     seule différence admise, une migration prévue par la PR, qui reporte l'ancienne
     valeur ; `SOUL.md` et `ENTOURAGE.json` inchangés ; le journal (`journal.jsonl`),
     l'historique MCP (`mcp-history.jsonl`) et la file d'envoi (`outbox/`) sont conservés ;
   - aucun `trame-backend.exe` orphelin dans le gestionnaire des tâches après la mise
     à jour, un seul moteur après le redémarrage ;
   - les clés MCP des assistants marchent toujours, avec les mêmes droits.

6. **Premier lancement sur un profil vierge** (`%APPDATA%\Trame` absent) : le moteur
   crée le dossier depuis les fichiers livrés (`config.json`, `SOUL.md`,
   `ENTOURAGE.json`) et l'accueil s'affiche.

7. **Parcours réel avec Teams et Outlook** sur le poste mis à jour :
   - l'auto-test Teams passe (`selftest_ok` dans `/api/state`, ou le badge de
     connexion) ;
   - une discussion s'ouvre et se lit, une réponse proposée arrive dans « À relire » ;
   - un message envoyé à soi-même (ou dans une conversation de test) apparaît d'abord
     « Envoi… », puis confirmé seulement quand Teams le montre ; couper le réseau au
     moment d'un envoi donne « Non envoyé » ou une demande de confirmation
     (`maybe_sent`), jamais un renvoi automatique ;
   - la liste des mails Outlook se charge ;
   - un assistant MCP (Claude Code ou Copilot) se connecte avec une clé *Lire* :
     `get_status` et `list_conversations` répondent, `propose_reply` est refusé.

8. **Instance d'essai** (`npm run tauri:essai`, port 8732) : elle tourne à côté de la
   version installée sans toucher à ses réglages ni à son moteur.

9. **Publier** : fusionner la PR (ou relancer « Release (Windows) » sans `dry_run`).
   Puis vérifier sur GitHub que la Release `vX.Y.Z` est « latest » avec l'installeur,
   le `.sig` et `latest.json`, et qu'un poste encore à la version précédente se met à
   jour au lancement suivant (notification, redémarrage, nouveautés affichées).

## Notes

- Ce qui casse en chemin sans relever de la version en cours devient une issue GitHub,
  pas un correctif glissé dans le candidat.
- Les étapes 5 à 8 demandent un vrai poste Windows avec Teams : un agent sous Linux ne
  couvre que les étapes 1 à 4. Il le dit dans la PR plutôt que de les cocher.
- Ne pas modifier la CI pour y faire entrer cet audit : elle reste rapide à dessein.
