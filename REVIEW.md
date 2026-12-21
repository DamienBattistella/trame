# Relecture des PR : quels tests demander

Plus de tests ne fait pas de meilleurs tests. Un test vaut par le comportement qu'il
protège : un réglage qui survit à une mise à jour, un message qui ne part pas deux fois,
un droit MCP retiré qui l'est vraiment. Ce document dit à quel test s'attendre dans une
PR et lequel refuser. Il complète les règles de `CLAUDE.md`, qui s'imposent.

Où vivent les tests :

- **Moteur** : `backend/tests/test_*.py` (pytest, `python -m pytest -q tests` depuis
  `backend/`). Les fixtures `make_client` et `fresh_home` (`backend/tests/conftest.py`)
  donnent un moteur complet sur un `%APPDATA%\Trame` jetable, avec le pilote `mock` et
  le cerveau `FakeBrain`.
- **Interface** : la logique pure dans `ui/src/lib/*.ts`, testée par
  `ui/tests/*.test.ts` (`npm test` depuis `ui/`, `node --test`). Pas de test de
  composant React : ce qui mérite un test sort du composant vers `ui/src/lib`.

## Tests à ne pas écrire

Signaler un nouveau test qui ne vérifie que :

- **le CSS ou le style** : une classe, une couleur, un espacement (`mailCss.ts` teste
  l'assainissement du CSS d'un mail, pas l'apparence de Trame) ;
- **la forme du DOM** : l'ordre des balises, le nombre d'éléments rendus, un sélecteur ;
- **un libellé** : le texte exact d'un bouton, d'un toast ou d'une ligne du journal,
  sauf quand ce texte est le contrat (un message d'erreur MCP qui dit « Rien n'a été
  envoyé », une ligne qui ne doit pas contenir le texte d'un message) ;
- **le nombre d'appels d'un mock** quand seul compte le résultat : on vérifie l'état du
  fil, de la file d'envoi ou de `config.json`, pas combien de fois `FakeBrain` a été
  appelé (sauf si l'appel en trop *est* le bug : un double envoi, un double appel facturé) ;
- **un état privé** : un attribut `_x` du `Watcher`, un champ interne d'un objet, au lieu
  de ce que l'API (`/api/...`), l'outil MCP ou la fonction pure rendent ;
- **une constante** : qu'un plafond vaut 500 ou qu'une liste contient tel élément ;
- **le comportement du framework** : que FastAPI valide un schéma Pydantic, que
  `node --test` lance une fonction, que Tauri lit sa configuration ;
- **la disposition des fichiers** ou les imports entre modules.

Signaler aussi une **nouvelle variante qui passe par la même branche** qu'un cas déjà
testé (une deuxième chaîne de caractères pour le même filtre, un deuxième nom pour la
même recherche). Une table de cas (`pytest.mark.parametrize`, boucle sur des cas) est
bienvenue quand chaque ligne vise une branche différente.

Ne pas signaler comme **couverture perdue** un test supprimé quand le comportement est
couvert ailleurs, quand le code testé a disparu, ou quand le test tombait dans la liste
ci-dessus.

## Tests à exiger

Signaler un test **manquant ou supprimé** sur ces sujets quand rien d'autre ne les
couvre. Nommer le trou qui reste, pas seulement le fichier supprimé.

1. **Un bug corrigé.** Un correctif arrive avec un test qui échoue sans lui, au plus
   près de la cause (la fonction pure, l'outil MCP, la route `/api`), pas seulement un
   test d'interface.
2. **Les réglages : une mise à jour ne perd jamais rien.** Toute évolution de
   `backend/settings.py` (`Settings`, `SettingsPatch`, `apply`), de `backend/config.py`
   ou de `Settings.ui` dans `ui/src/api.ts` vient avec un test qui vérifie qu'une valeur
   ou une clé déjà enregistrée survit à un enregistrement. Modèle :
   `test_settings_save_keeps_keys_it_does_not_know` (`backend/tests/test_api.py`).
   Un champ renommé, déplacé ou découpé a un test de migration qui part de l'ancien
   `config.json` et retrouve la valeur au nouvel endroit, une seule fois (modèle :
   `test_update_notification_sound_migrates_legacy_off_once`). Un nouveau défaut ne
   réécrit pas une valeur enregistrée. Une préférence d'interface passe par
   `UiSettings` / `UiPatch` et son test vérifie qu'elle revient après relecture.
3. **Les envois Teams et `maybe_sent`.** Un geste qui envoie (`send_message`,
   `send_draft`, transfert, réaction, programmation) n'est annoncé fait qu'avec la
   preuve relue dans Teams. Un envoi incertain (`maybe_sent`) n'est **jamais renvoyé**
   sans clic explicite (réponse `code="maybe_sent"` de `backend/watcher.py`, option
   `force` côté `ui/src/api.ts`) : tout changement de la file d'envoi
   (`backend/outbox_store.py`, `ui/src/lib/pending.ts`, `ui/src/lib/sentMessages.ts`)
   garde un test qui le vérifie (voir `test_send_duplicates.py`, `test_outbox.py`,
   `ui/tests/optimisticSend.test.ts`).
4. **L'ordre des envois.** Les envois d'une même conversation partent un par un, dans
   l'ordre du geste ; un échec n'en double pas un autre.
5. **L'interface optimiste.** Toute nouvelle action a, dans la logique pure, les trois
   temps de `CLAUDE.md` : affichage immédiat, état « en cours », retour à l'état d'avant
   au refus sans perdre la saisie (modèle : `ui/tests/optimisticActions.test.ts`).
6. **Annulation et concurrence.** Une annulation (cerveau arrêté par
   `reflection.on_cancel`, envoi annulé, programmation annulée), un changement de
   conversation pendant un envoi, deux appels simultanés sur le même fil : le test
   montre l'état final cohérent (voir `test_races.py`).
7. **Les droits MCP.** Une clé *Lire* ne voit ni n'appelle aucun outil qui écrit ; une
   clé *Lire et préparer* n'envoie pas ; un droit retiré vaut dès l'appel suivant, même
   pour un appel qui attend une confirmation ; une session inconnue n'envoie rien
   (voir `test_mcp_agents.py`, `test_mcp.py`). Un nouvel outil qui envoie porte
   `send=True` et un test qui vérifie le refus sans le droit *Aussi envoyer*.
8. **Le contrat entre le moteur et l'interface.** Un champ ajouté, renommé ou retiré
   dans une réponse `/api` garde `test_api_contract.py` à jour.
9. **Le texte des messages reste une donnée et reste privé.** Une nouvelle ligne de
   journal ou de télémétrie qui cite un message passe par `« … »` pour être masquée
   (`telemetry.redact`), et un test vérifie qu'elle ne fuit pas (modèle :
   `test_telemetry.py`).

## Hors du périmètre d'une PR

Les vérifications lourdes (installeur Windows, mise à jour Tauri sur un vrai poste,
vrai Teams) ne sont pas demandées à chaque PR : elles sont regroupées dans
[`RELEASE_AUDIT.md`](RELEASE_AUDIT.md).
