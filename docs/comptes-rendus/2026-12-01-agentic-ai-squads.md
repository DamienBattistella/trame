# Compte-rendu — Point programme Agentic AI Squads

**Date :** 01/12/2026
**Organisateur :** Silvia Bertagna De Marchi (animatrice de la session)

## Participants

Silvia Bertagna De Marchi, Willber Barrios, Damien Battistella, Naoufal Mahfoudi, Benoit Grangé, Bastian Schlich, Daniel Amodeo, Joerg Kirsten, Felipe Jaramillo Gomez, Bruno Hickel

---

## 1. Escouade maintenance : agents de détection et de correction de la dette technique

La session a commencé par une démonstration approfondie des travaux de l'escouade maintenance, présentée par Willber Barrios. L'escouade développe **deux agents IA** complémentaires. Le premier détecte la dette technique et alimente un backlog. Le second la corrige.

Le flux part d'un **scan**. À ce stade, ce scan ne mesure que les **libyears**, c'est-à-dire le nombre d'années de retard des dépendances du produit. Ce retard correspond à l'écart entre la version de la dernière release d'une dépendance et la version installée dans le produit. Pour chaque dépendance du scan, l'**agent backlog** crée un « problème », terme retenu pour désigner un élément de dette technique. Il l'analyse, l'estime, le priorise et propose une solution.

Un membre de l'équipe intervient ensuite pour approuver le problème. Seule cette approbation permet à l'**agent correcteur** de le prendre en charge. Celui-ci produit une analyse et ouvre une **pull request**. La pull request suit le processus habituel de l'équipe : relecture humaine, exécution des tests dans l'environnement de test et approbation dans les pipelines d'intégration continue. Une modification produite par un agent passe donc par le même circuit de validation qu'une modification humaine.

```mermaid
flowchart LR
    A[Scan libyears] --> B[Agent backlog : création, estimation, priorisation du problème]
    B --> C{Approbation par un membre de l'équipe}
    C -->|Approuvé| D[Agent correcteur : analyse + pull request]
    D --> E[Relecture et pipelines CI de l'équipe]
    E --> F[Merge dans le produit]
```

L'approbation se fait aujourd'hui dans une **interface utilisateur dédiée**, construite par l'escouade. Sur le dépôt actuellement traité (Pax and Webapp), elle recense déjà **25 problèmes** issus des scans. Elle affiche le détail des scans par dépendance et centralise les statistiques : tokens consommés, durée ou nombre d'itérations nécessaires à l'agent, et suivi complet d'un élément de dette, de sa détection jusqu'à son merge.

Bastian Schlich a demandé si l'agent se limite à monter la version d'une dépendance ou s'il adapte aussi le code en cas de changement d'API. Pour l'instant, l'agent ne traite que les **changements mineurs**, c'est-à-dire de simples mises à jour de dépendances sans modification du code. Les pull requests montrées en démonstration sont de ce type.

### Décisions

- **Approbation via des tickets** : l'escouade souhaite remplacer l'approbation dans l'interface par des tickets ouverts automatiquement par l'agent backlog. Un membre de l'équipe y commenterait « approuvé » ou « prêt à être traité », et l'agent correcteur ne démarrerait l'implémentation qu'en présence de ce commentaire.
- **Changements majeurs** : le prochain sprint, qui se termine le **14 décembre**, doit ajouter la prise en charge des changements nécessitant une modification du code. Cela couvre par exemple une évolution d'API imposée par une dépendance.
- **Second type de dette** : en plus des libyears, l'escouade prévoit d'introduire les **scans SonarCloud** pour que l'agent correcteur traite aussi les problèmes de qualité de code et de sécurité.

### Point d'attention

Le support de tickets n'est pas nommé de façon univoque dans la présentation : GitHub Issues et Jira sont tous deux cités.

---

## 2. Coût des agents de maintenance et intégration de SonarCloud / SonarQube

Willber Barrios a ensuite présenté les coûts. Les agents ont créé **24 pull requests**, dont **12 ont été mergées** dans le produit. Toutes concernent des montées de version mineures, pour un coût d'environ **0,80 dollar par pull request**. Ce montant reste faible, mais il s'agit d'un coût supplémentaire pour un résultat que **Dependabot** fournit gratuitement.

Benoit Grangé a demandé si l'on savait quelles entités utilisent SonarCloud dans l'organisation. Selon Willber Barrios, l'ensemble des produits de la DI IT l'utilisent, à l'exception de quelques équipes encore en cours d'intégration. Le second cas d'usage de l'escouade, l'application **O4C** en Italie, utilise SonarQube. Le contrat SonarQube interdit d'exploiter les résultats de ses scans dans une IA. L'escouade s'appuie donc sur des **analyseurs open source** qui produisent des résultats équivalents. L'équipe O4C collecte actuellement ces scans et les convertit au format SonarCloud, pour que les agents puissent lire les deux sources.

Daniel Amodeo a précisé que seule la DI utiliserait SonarCloud. Le reste de l'organisation fonctionne avec SonarQube, sur des instances locales de versions différentes selon les entités, ce qui forme une matrice complexe. Il a confirmé la piste des outils open source pour exporter les données et vérifier qu'elles permettent le même usage.

### Décisions

- **Pas de recommandation en l'état** : dans leur périmètre actuel, limité aux changements mineurs, les deux agents ne sont pas recommandés, car leur coût n'apporte rien de plus que Dependabot. Ce coût deviendrait justifiable une fois SonarCloud intégré et le périmètre étendu aux changements majeurs.
- **Alternative sans SonarCloud** : pour les équipes qui n'utilisent pas SonarCloud, des analyseurs open source dont les résultats sont convertis au format SonarCloud servent de solution de contournement.

### Point d'attention

Le nombre exact d'équipes utilisant SonarCloud dans l'organisation n'est pas connu. Le parc SonarQube est hétérogène (instances locales, versions multiples). Il reste à confirmer que l'export par outils open source couvre bien les mêmes besoins.

---

## 3. Escouade migration : extraction des règles métier du code legacy Hexagone 9

Silvia Bertagna De Marchi a introduit les travaux de l'escouade migration. L'équipe livre un premier **MVP** et en évalue les premiers résultats. Damien Battistella en a ensuite détaillé le fonctionnement.

Le projet constitue la première étape de la « software factory ». Son objectif est d'**extraire les règles métier du code legacy d'Hexagone 9** et de les faire vérifier, afin de disposer d'une spécification déjà rédigée avant les ateliers avec les équipes. En entrée, typiquement, un product owner demande une spécification sur un sujet précis avant un atelier. L'agent analyse alors le code legacy et peut consulter la base Oracle, ce qui reste optionnel. Il s'appuie sur une **skill dédiée au langage Uniface**, le langage propriétaire d'Hexagone 9. Un mécanisme optionnel de retour humain permet l'auto-amélioration de l'agent pendant cette phase. Les règles métier sont produites sous forme de **fichiers Markdown**.

Côté impact, plusieurs exécutions ont permis de **revoir 33 « claims »**, c'est-à-dire des règles métier vérifiées et certifiées, par exemple avec le product owner. Le coût communiqué est d'environ **2 dollars pour 30 exécutions**, avec une durée d'environ **six minutes par exécution**. L'escouade travaille avec les modèles Sonnet et Opus pour la vérification des règles.

Benoit Grangé a reformulé l'objectif pour s'assurer de l'avoir compris. Il ne s'agit pas encore de migrer, mais de récupérer le savoir-faire contenu dans l'ancien produit afin de lancer le processus de migration. Damien Battistella a confirmé et précisé que l'étape suivante sera une consolidation avec les nouvelles règles réglementaires.

Bastian Schlich a demandé si les agents sont liés à un langage. Ils ne le sont pas : seule la skill est spécifique à Uniface, et elle peut être remplacée ou retirée pour traiter d'autres langages. Uniface a été décrit comme un mélange proche de Java et de C, hérité de plusieurs décennies de développement. Selon Naoufal Mahfoudi, il s'agit de la version 9.7, qui n'est plus supportée et que très peu de personnes maîtrisent, y compris dans les équipes qui la pratiquent depuis vingt ans.

La skill est utilisée en production depuis environ un an. Des développeurs legacy s'en servent quotidiennement dans un environnement agentique local. Naoufal Mahfoudi a rappelé l'historique : les premiers essais d'interprétation, il y a plus d'un an, avaient donné de mauvais résultats. La situation s'est nettement améliorée avec l'introduction des skills et de la documentation, puis avec Opus 4.6 en décembre de l'année dernière.

### Décisions

- **Prochaine étape** : le mois prochain, l'escouade se concentrera sur l'intégration à l'architecture **AgentCore** et sur l'amélioration de la qualité des résultats.

### Point d'attention

L'équipe de Bastian Schlich mène un exercice comparable sur des sujets complexes, avec génération de diagrammes. Bastian Schlich a jugé utile d'essayer la skill et de mettre les équipes en relation, sans qu'une action précise ait été fixée.

### Problèmes identifiés

- **Disponibilité des experts** : il manque des experts pour relire les résultats, faute de temps, ou parce que ces experts n'existent plus.

---

## 4. Suivi des coûts par escouade sur novembre

Silvia Bertagna De Marchi a présenté une synthèse des coûts des différents comptes pour le mois de novembre. Il s'agit d'une prévision mise à jour la semaine précédente. Les escouades **migration** et **foundation** présentent les coûts les plus élevés. Ces montants ne sont toutefois pas comparables d'une escouade à l'autre, car les cas d'usage et la taille des équipes diffèrent.

Joerg Kirsten a relevé un écart entre ces montants élevés et les coûts, bien plus faibles, présentés par chaque escouade. La synthèse couvre l'ensemble de la consommation du mois, y compris le développement et les essais, alors que les escouades présentaient le coût d'une exécution sur leur cas d'usage.

Benoit Grangé a demandé comment rapporter ces coûts aux résultats obtenus. Silvia Bertagna De Marchi a indiqué que la consommation sera suivie par projet et que l'évaluation se fera **agent par agent**, en mettant en regard l'impact produit et le coût, comme pour l'escouade maintenance.

### Décisions

- **Suivi continu** : le suivi des coûts se poursuit sur la durée du programme, afin d'estimer la dépense globale lors du passage à l'échelle dans l'organisation.
- **Critère d'évaluation** : chaque agent est évalué selon le rapport entre son impact et son coût.
