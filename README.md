<p align="center">
  <img src="docs/logo-animated.svg" width="120" alt="Trame" />
</p>

<h1 align="center">Trame</h1>

<p align="center"><strong>La trame de tes conversations.</strong><br/>
Un assistant Windows qui veille sur Microsoft Teams et te prépare des réponses, dans ta voix.</p>

<p align="center">
  <a href="https://github.com/DamienBattistella/trame/releases/latest"><strong>Télécharger Trame pour Windows</strong></a>
</p>

<p align="center">
  <img src="docs/screenshots/discussions.png" width="880" alt="Trame : une conversation Teams avec la réponse proposée, prête à envoyer" />
</p>

---

## En bref

Quand quelqu'un t'écrit sur Teams, Trame lit le message, rédige une réponse dans ton style et te la propose. **Tu relis, tu ajustes, tu envoies.** Pour les personnes de confiance, il peut envoyer lui-même, après un court délai que tu peux annuler.

- ✍️ **Il écrit comme toi.** Ton style et ton rôle tiennent dans un petit fichier, `SOUL.md`.
- 🙋 **Tu gardes la main.** Brouillon par défaut, envoi automatique seulement là où tu le décides, pause en un clic.
- 🔒 **Ton Teams reste intact.** Trame a sa propre fenêtre Teams, cachée, où tu te connectes une fois.

## Ce que tu trouves dans Trame

### 💬 Discussions

Toutes tes conversations Teams, avec la réponse proposée sous le dernier message. Envoyer, modifier, demander une autre proposition ou ignorer : un clic suffit. Trame retrouve aussi les PR et tickets GitHub dont on te parle.

### ✉️ Mails <sub>alpha</sub>

<p align="center">
  <img src="docs/screenshots/mails.png" width="820" alt="Mails : la boîte de réception et un fil ouvert, avec « Proposer une réponse »" />
</p>

Ta boîte Outlook à côté de Teams. « Proposer une réponse » rédige dans ta voix, et la réponse part en brouillon dans Outlook. Rien n'est jamais envoyé tout seul.

### 🎙️ Réunions

<p align="center">
  <img src="docs/screenshots/reunions.png" width="820" alt="Réunions : la liste des réunions Teams et leurs transcriptions" />
</p>

Tes réunions Teams terminées et leur transcription, enregistrée sur ton poste. Trame en tire un compte-rendu, que tu peux affiner avec lui avant de le publier.

### 📅 Calendrier

<p align="center">
  <img src="docs/screenshots/calendrier.png" width="820" alt="Calendrier : la semaine, avec l'état de la transcription de chaque réunion" />
</p>

Ton agenda Teams de la semaine, avec, pour chaque réunion, l'état de sa transcription.

### Organigram

Ouvre **Organigram** dans la barre latérale avec **Ctrl+5**. Le fichier `ENTOURAGE.json` exporté d’Orbite alimente l’annuaire et la vue Organigramme.

### 📞 Appels

Appelle en audio ou en vidéo sans quitter Trame : depuis l'en-tête d'une conversation, depuis **Appels** (**Ctrl+6** : un nom, puis Audio ou Vidéo) ou en rappelant quelqu'un de l'historique. L'appel se déroule dans la fenêtre de Trame, en grand ou à côté de tes discussions pour écrire en parlant, ou dans sa propre fenêtre si tu préfères ; passer de l'un à l'autre ne le coupe pas. Un appel reçu s'annonce dans Trame avec *Répondre en vidéo*, *Répondre en audio* et *Refuser*. Les réunions se rejoignent aussi dans Trame. La section liste tes appels Teams par jour (manqués, reçus, passés), et le rail compte les manqués depuis ta dernière visite.

### Journaux

Dans **Réglages › Journaux**, retrouve l’activité de Trame, les filtres et les options d’export.

## Bien démarrer

Un assistant te guide en quelques écrans, la première fois.

| | |
|:-:|:-:|
| <img src="docs/screenshots/wizard-cerveau.png" alt="Qui rédige ?" /> | <img src="docs/screenshots/wizard-watchlist.png" alt="Tes conversations" /> |
| **Qui rédige ?** Claude ou GitHub Copilot | **Tes conversations** : celles que Trame suit, et celles où il répond seul |
| <img src="docs/screenshots/wizard-persona.png" alt="Ta voix" /> | <img src="docs/screenshots/wizard-activer.png" alt="Tout est prêt" /> |
| **Ta voix** : dépose ton `SOUL.md` | **Tout est prêt** : un récapitulatif, et c'est parti |

## Installer

1. Télécharge l'installeur depuis la [dernière version](https://github.com/DamienBattistella/trame/releases/latest) : `Trame_x.y.z_x64-setup.exe`.
2. Si tu choisis **Claude**, vérifie que Claude Code (commande `claude`) est installé et connecté. Si tu choisis **Copilot**, Trame propose **Installer Copilot** et **Connecter Copilot** dans le choix du cerveau quand ces étapes sont nécessaires.
3. Lance Trame et laisse-toi guider. Tu te connectes une fois à Teams dans la fenêtre de Trame.

Trame se met à jour tout seul.

## Connecter Google Agenda

**Calendrier** (Ctrl+4) : affiche Outlook, Google Agenda ou les deux sur la même grille. Le choix est mémorisé. Les agendas affichés sont relus à l’ouverture du calendrier, au changement de semaine et toutes les cinq minutes pendant l’affichage. Le bouton d’actualisation permet aussi de les relire à la demande.

1. Dans Google Cloud Console, active l’API Google Calendar et configure l’écran de consentement OAuth. Si l’application OAuth est en mode test, ajoute le compte Google à connecter aux utilisateurs de test.
2. Crée un client OAuth de type **Application de bureau**, puis télécharge le fichier JSON du client.
3. Dans Trame, ouvre **Réglages → Google Agenda**, importe le fichier JSON et clique sur **Connecter Google Agenda**. Choisis ton compte dans le navigateur et autorise l’accès aux événements (lecture, et suppression quand tu la demandes).
4. Dans **Calendrier**, choisis **Google** ou **Les deux** pour afficher les événements de l’agenda principal.

Pour supprimer un événement Outlook ou Google, sélectionne-le puis appuie sur **Suppr**. Pour un événement récurrent, Trame demande s’il faut supprimer cet événement seulement, aussi les suivants, ou toute la série. Une connexion Google faite avant cette possibilité reste en lecture seule : Trame propose d’autoriser la suppression à la première demande.

Sur Windows, Trame conserve les identifiants OAuth dans le Gestionnaire d’identification Windows. Le bouton **Déconnecter Google Agenda** retire l’autorisation enregistrée dans Trame.

Un agent connecté à Trame via **MCP** peut utiliser la même connexion Google Agenda.

1. Depuis le poste Trame, donne à l’agent le chemin absolu du fichier OAuth téléchargé. Il appelle `configure_google_calendar` avec `client_file`. Si le client OAuth a déjà été importé dans Trame, passe à l’étape suivante.
2. L’agent appelle `connect_google_calendar` et te présente le lien Google. Ouvre-le dans le navigateur du poste Trame, choisis ton compte et autorise l’accès. L’agent peut vérifier le résultat avec `get_google_calendar_status`.
3. Demande à l’agent d’actualiser l’agenda avec `sync_google_calendar`. Par exemple, `{"start":"2026-12-07","end":"2026-12-13"}` relit cette semaine et actualise l’affichage Google dans Trame. L’outil lit l’agenda principal du compte connecté et renvoie ses événements.

L’import, la connexion et `disconnect_google_calendar` sont réservés au poste Trame. Si l’accès MCP par réseau local est activé, un agent authentifié sur ce réseau peut consulter l’état et actualiser l’agenda.

## Tes données

- **Rien ne part sans toi**, sauf dans les conversations que tu as mises en *Auto*.
- **Jamais dans la mauvaise conversation** : au moindre doute, Trame garde le brouillon au lieu d'envoyer.
- **Pause automatique** quand tu partages ton écran.
- **Ce qui quitte ton poste** : les messages et mails à traiter, envoyés au cerveau que tu as choisi (Claude ou Copilot) pour rédiger la réponse ; et, seulement si tu l'actives, un compte-rendu de réunion publié sur GitHub. Un mail confidentiel ou privé n'est jamais envoyé au cerveau. Si tu configures Jira, Trame demande le ticket à cette instance quand tu ouvres son infobulle.
- **Infobulles Jira.** Pour afficher le titre, la description et l'état des tickets, définis `JIRA_URL` dans l’environnement du moteur avant de lancer Trame. Indique l’URL HTTPS de l’instance, avec son chemin de base le cas échéant. Pour Jira Cloud, définis aussi `JIRA_EMAIL` et `JIRA_API_TOKEN`. Pour Jira Data Center, définis `JIRA_PERSONAL_TOKEN`. Les détails sont accessibles selon les droits de ce compte.

## Pour aller plus loin

- [Toutes les fonctionnalités](docs/fonctionnalites.md) : raccourcis clavier, pièces jointes, favoris, compte-rendu de réunion, serveur MCP…
- [Sécurité en détail](docs/securite.md)
- [Mails Outlook](docs/outlook-mails.md)
- [Développer Trame](docs/developper.md) : architecture, lancement en local, releases
