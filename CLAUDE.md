# Trame — règles pour les agents

## Réglages : une mise à jour ne perd jamais rien

Une mise à jour de Trame ne supprime ni ne modifie aucune option ou aucun paramètre réglé par l'utilisateur. Seule exception : une restructuration des réglages, et elle migre alors la valeur existante.

- **Où vivent les réglages :** `config.json` dans `%APPDATA%\Trame` (`backend/config.py`). Il n'est copié depuis le paquet qu'au premier lancement, jamais écrasé ensuite ; l'installeur et l'updater n'y touchent pas.
- **Valeurs par défaut :** elles ne s'appliquent qu'à un champ absent. Une valeur enregistrée l'emporte toujours.
- **Enregistrement (`backend/settings.py`, `apply`) :** chaque section est fusionnée, jamais remplacée. Une clé inconnue (écrite à la main ou par une autre version) doit survivre à un enregistrement.
- **Restructuration (champ renommé, déplacé ou découpé) :** une migration explicite reporte l'ancienne valeur au nouvel emplacement ; jamais de retour au défaut.
- **Changer un défaut :** ne doit pas réécrire une valeur déjà enregistrée.
- **Préférences d'interface :** tout choix de l'utilisateur (tri, vue, interrupteur) est persisté dans la section `ui` de `config.json`, pas seulement dans un `useState`. Il passe par `UiSettings` / `UiPatch` côté backend et `Settings.ui` dans `ui/src/api.ts`.
- **Seule remise à zéro admise :** `factory_reset`, déclenchée explicitement par l'utilisateur.
- **Tests :** toute évolution des réglages ajoute un test qui vérifie qu'une valeur ou une clé existante survit (voir `test_settings_save_keeps_keys_it_does_not_know` dans `backend/tests/test_api.py`).

## Interface optimiste : l'utilisateur n'attend jamais Teams

Une action de l'utilisateur se voit **tout de suite** dans l'interface ; le moteur et Teams travaillent ensuite, en arrière-plan. Aucun geste ne laisse l'écran figé le temps d'un aller-retour avec le moteur, Teams, Graph ou OneDrive.

- **Immédiat :** l'effet attendu s'affiche au geste (fichier collé ou déposé → vignette, message envoyé → bulle dans le fil, réaction → pastille, favori/archive/lu → ligne à jour). Une vérification qui peut se faire localement (limites, types, tailles) se fait localement, avec des valeurs gardées en mémoire, sans appel réseau.
- **Honnête :** tant que la preuve n'est pas là, l'état affiché dit « en cours » (opacité réduite, « Envoi… »), jamais « fait ». La règle de Trame tient toujours : rien n'est montré comme parti, posé ou supprimé dans Teams sans preuve.
- **Réversible :** un refus ramène l'écran à l'état d'avant, en le disant (toast), sans rien perdre de ce que l'utilisateur a saisi. Un échec d'envoi reste visible dans le fil (« Non envoyé ») avec *Réessayer* et *Remettre dans la zone de saisie* ; un envoi incertain (`maybe_sent`) n'est jamais renvoyé sans clic explicite.
- **Jamais bloquant :** la zone de saisie reste utilisable pendant un envoi (écrire la suite, joindre, changer de conversation). Les envois d'une même conversation partent dans l'ordre, un par un.
- **Exceptions :** pas d'optimisme quand un retour en arrière serait trompeur ou destructeur : modifier ou supprimer un message dans Teams, envoyer un mail, répondre à une invitation. Ceux-là gardent un indicateur sur le bouton et attendent la preuve.
- **Tests :** toute nouvelle action suit ce schéma (affichage immédiat, état « en cours », retour arrière au refus) et le teste dans la logique pure (`ui/src/lib/*.ts`, `npm test`).

## Design system : une fonction, un endroit

Discussions, Mails et Calendrier partagent les mêmes règles : `docs/design-system.md`. Une action n'est visible qu'à un seul endroit ; elle porte partout le même libellé et la même icône, apparaît dans le même ordre et passe par le même composant partagé. Toute modification d'interface passe la liste de vérification de son §7.

## Relecture : quels tests

Quels tests écrire, lesquels refuser en relecture : `REVIEW.md`.

## Tester l'interface

L'interface appelle `127.0.0.1:8731` par défaut (`ENGINE` dans `ui/src/api.ts`, surchargeable par `VITE_TRAME_PORT`) : quand le Trame installé tourne, un aperçu de dev parle au vrai moteur (vraies conversations Teams). Demander avant de le piloter, ou lancer un moteur de dev sur un autre port.

## Pull requests

- Pour chaque modification de l'interface ou de l'expérience utilisateur (UI/UX), inclure dans la description de la PR une capture d'écran **Avant** et une capture d'écran **Après**. Montrer le même écran ou la même étape du parcours dans des conditions comparables.
- Activer la fusion automatique sur chaque PR. GitHub doit la fusionner dès que la CI est verte et que les conditions de fusion du dépôt sont satisfaites.
