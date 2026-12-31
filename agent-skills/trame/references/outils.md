# Outils du serveur MCP de Trame, par usage

Relevés dans `backend/mcp_server.py` (`TOOLS`). Le droit indiqué est le plus faible qui
montre l'outil : *Lire* (lecture seule), *Préparer* (*Lire et préparer* : écrit dans
Trame, dans les brouillons ou dans des réglages, sans rien envoyer à personne),
*Envoyer* (*Aussi envoyer* : agit chez les autres, confirmé par l'utilisateur quand le
client sait poser une question). Un outil absent de ta liste : ta clé n'y a pas droit.

## Teams : trouver et lire

| Outil | Droit | Pour |
| --- | --- | --- |
| `list_conversations` | Lire | partir d'ici : discussions, non-lus (`status=unread`), à relire (`review`), suivies (`followed`) |
| `summarize_conversation` | Lire | le résumé et les points ouverts, avant de lire le fil |
| `read_conversation` | Lire | les derniers messages (`last_n`, 30 par défaut) et leurs `message_id` |
| `search_messages` | Lire | un texte dans les messages ; `teams=true`, puis `deep=true` si rien |
| `list_members`, `list_pinned_messages` | Lire | membres, messages épinglés d'une discussion |
| `list_activity` | Lire | mentions, réponses, réactions et appels |
| `list_saved_messages`, `list_scheduled_messages` | Lire | messages enregistrés, envois programmés |
| `translate_message` | Lire | traduction d'un message par Teams |
| `list_follow_ups` | Lire | questions de l'utilisateur restées sans réponse |
| `lookup_person`, `list_people`, `get_persona` | Lire | l'entourage et la voix de l'utilisateur |
| `get_my_status` | Lire | le statut Teams de l'utilisateur |

## Mails, agenda, réunions, documents

| Outil | Droit | Pour |
| --- | --- | --- |
| `list_mails`, `search_mails` | Lire | partir d'ici : mails reçus, recherche dans toute la boîte |
| `read_mail` | Lire | tout un fil (refusé pour un mail confidentiel ou privé) |
| `list_mail_drafts` | Lire | brouillons Outlook récents |
| `get_calendar` | Lire | l'agenda, jour par jour (42 jours au plus) |
| `list_meetings` | Lire | réunions terminées et transcriptions disponibles |
| `get_meeting_history` | Lire | occurrences précédentes d'une série (transcriptions, comptes-rendus), pour préparer une réunion |
| `get_meeting_report` | Lire | le dernier compte-rendu produit dans Trame |
| `get_meeting` | Lire | le détail d'une réunion (orateurs, .vtt, comptes-rendus), sans la transcription |
| `get_meeting_transcript` | Préparer | la transcription par pages (`offset`, `limit`, `next_offset`) ; `full=true` pour tout le .vtt ; `save=true` l'enregistre sur le poste |
| `get_meeting_brief` | Lire | la fiche avant une réunion à venir : actions ouvertes, décisions, sujets de la série (`source` : `report` ou `inferred`) |
| `sharepoint_search`, `sharepoint_recent`, `sharepoint_list_sites`, `sharepoint_list_drives`, `sharepoint_list_pages`, `sharepoint_list_files`, `sharepoint_read_file`, `sharepoint_open_url` | Lire | SharePoint, en lecture seule |
| `onedrive_list` | Lire | OneDrive personnel |
| `clarity_get_me`, `clarity_list_timesheets`, `clarity_get_timesheet`, `clarity_search_projects`, `clarity_search_tasks`, `clarity_list_approvals` | Lire | Clarity PPM |
| `ask_repos` | Lire | une réponse tirée des dépôts GitHub de l'utilisateur |

## Préparer sans envoyer

| Outil | Droit | Pour |
| --- | --- | --- |
| `propose_reply` | Préparer | **la façon normale de répondre** : dépose ta réponse dans « À relire » |
| `suggest_reply` | Préparer | réponse rédigée par le cerveau de Trame (`save=true` la dépose) |
| `list_drafts`, `edit_draft`, `dismiss_draft` | Lire / Préparer | les réponses en attente |
| `catch_up` | Préparer | réponses à relire pour les non-lus des discussions suivies |
| `type_in_teams` | Préparer | écrit une réponse à relire dans la zone de saisie de Teams, sans l'envoyer |
| `list_mail_drafts`, `read_mail_draft` | Lire | les brouillons Outlook, et l'un d'eux avant de le modifier |
| `suggest_mail_reply`, `format_mail` | Lire | réponse à un mail, mise en forme Dedalus |
| `draft_mail_reply` | Préparer | brouillon de réponse dans Outlook (`format=dedalus` pour le Markdown) |

Ces outils changent quelque chose : à n'utiliser qu'à la demande de l'utilisateur.

| Outil | Droit | Effet |
| --- | --- | --- |
| `follow_conversation`, `set_favorite`, `set_archived`, `set_muted`, `handle_follow_up`, `set_paused` | Préparer | rangement et réglages dans Trame |
| `organize_mail` | Préparer | lu, non lu, indicateur, archive dans Outlook |
| `save_message`, `cancel_scheduled_message` | Préparer | dans Teams, pour l'utilisateur seul |
| `set_my_status` | Préparer | le statut Teams, visible des collègues |
| `create_mail_draft` | Préparer | un nouveau mail dans les Brouillons d'Outlook |
| `update_mail_draft`, `add_mail_draft_cc` | Préparer | destinataires, objet, texte d'un brouillon Outlook |
| `add_mail_draft_attachment`, `replace_mail_draft_attachment`, `detach_mail_draft_attachment` | Préparer | les pièces jointes d'un brouillon Outlook |
| `delete_mail_draft` | Préparer | un brouillon Outlook, mis dans Éléments supprimés |
| `onedrive_upload`, `onedrive_download`, `onedrive_delete` | Préparer | fichiers OneDrive (suppression comprise) |
| `clarity_save_timesheet`, `clarity_batch_fill_timesheets` | Préparer | brouillons de feuilles de temps (`dry_run=true` par défaut, jamais de soumission) |

## Envoyer : seulement à la demande explicite

| Outil | Effet chez les autres |
| --- | --- |
| `send_message` | un message dans une discussion Teams |
| `send_draft` | une réponse de « À relire » |
| `send_mail_draft` | un brouillon Outlook |
| `forward_message` | transfert de 1 à 5 messages |
| `schedule_message` | un message programmé |
| `react_to_message`, `react_to_mail` | une réaction visible |
| `pin_message` | un message épinglé pour tous |
| `respond_to_invitation` | une réponse à une invitation |

Un résultat « non confirmé » ou « uncertain » : c'est peut-être parti. Ne recommence
pas ; l'utilisateur vérifie dans Teams ou Outlook.

Tout outil qui écrit accepte un `request_key` facultatif : le même appel renvoyé avec la
même clé rend le premier résultat, succès, refus ou envoi incertain, sans rien refaire.

## Diagnostic (à la demande)

`get_status`, `get_logs`, `get_telemetry`, `get_settings`, `list_skills`,
`diagnose_teams`, `diagnose_outlook` (Lire) ; `open_outlook_web`, `close_outlook_web`,
`probe_outlook`, `selftest_outlook`, `shape_outlook`, `set_mail_source` (Préparer) ;
Google Agenda : `get_google_calendar_status`, `sync_google_calendar` (Lire),
`configure_google_calendar`, `connect_google_calendar`, `disconnect_google_calendar`
(Préparer, depuis le poste Trame seulement).
