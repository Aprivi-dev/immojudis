# Alerte `alerts.delivery.late` (avertissement)

Une notification d'alerte utilisateur est `queued` dans `user_alert_notifications` alors que sa date prévue
(`scheduled_for`, 07:00 UTC) a plus de **26 heures**. Les envois sont quotidiens : un retard normal reste
sous 24 h. Les utilisateurs ne reçoivent plus leurs alertes (dans l'application ou par e-mail).

Chaîne : `smart-alerts` (06:15, rattrapage 08:15) crée les correspondances et les notifications ;
`alert-notifications` (07:30, rattrapage 09:30, une heure après sur le plan Hobby) les envoie.

## Diagnostic

1. `select details from operational_alerts where alert_key = 'alerts.delivery.late';`
2. `select delivery_channel, count(*), min(scheduled_for) from user_alert_notifications
where delivery_status = 'queued' and scheduled_for < now() - interval '26 hours' group by 1;`
3. `select status, started_at, error_message, summary from operational_job_runs
where job_name in ('smart-alerts', 'alert-notifications') order by started_at desc limit 10;`
4. Depuis le 20/10, `alert-notifications` **échoue** (donc `cron.stale` finit par s'ouvrir) quand au moins un
   e-mail est dû et que l'envoi n'est pas configuré (`RESEND_API_KEY`, `ALERT_EMAIL_FROM`, `SITE_URL` :
   l'erreur les nomme), ou quand 20 % des e-mails dus ont échoué. `smart-alerts` échoue quand 20 % des
   comptes analysés ont échoué.
5. Beaucoup de comptes dus à la fois : chaque passage envoie un seul récapitulatif par compte, avec toute sa file,
   jusqu'à la fin de la file ou pendant quatre minutes (comptes Analyse d'abord, puis alertes les plus anciennes). Ce qui
   reste faute de temps part au rattrapage de 09:30, qui passe alors même si celui de 07:30 a réussi (`catchUpNeeded`
   dans son rapport). Les notifications dans l'application sont publiées par pages de
   `ALERT_NOTIFICATION_CRON_LIMIT` (200 par défaut), 10 pages au plus par passage.
6. Alerte `emails.deferred.alert-notifications` ouverte en même temps : la limite d'envoi est atteinte (section suivante).

## Emails reportés : `emails.deferred.<envoi>` (avertissement)

Un passage a laissé des emails au suivant, parce que Resend a refusé pour limite du jour ou du mois, que la réserve
des emails indispensables est atteinte, ou que le temps a manqué. Les alertes restent en file six jours, et les
autres envois (`sale-reminders`, `sale-results`, `sale-completions`, `weekly-digest`, `trial-end-email`, `onboarding-email`, `privacy-requests`,
`commercial-confirmations`)
ne consomment pas d'essai. Deux emails peuvent pourtant être perdus si la limite dure : un rappel d'audience J-7 ou J-1, qui
ne vaut que son jour, et le bilan de la semaine, sauté au-delà de deux jours après le jour choisi. `details.deferred_count` donne le nombre de comptes, sans dire lesquels ;
pour `commercial-confirmations`, le nombre de commandes ; pour `sale-completions`, aussi les emails en échec des sept
derniers jours, qui ne repartiront pas (ils ont pu partir) : `sale_completion_notices`, lignes `failed` ou `pending`.

- Limite du jour : remise à zéro à minuit UTC, la suite part au passage du lendemain. Un rappel d'audience
  n'a pas de lendemain : c'est pourquoi les emails qui peuvent attendre s'arrêtent à 85 envois par jour
  (`DAILY_SENDS_BEFORE_RESERVE`, `src/lib/resend-limits.ts`), quand Resend donne le compte du jour (offre gratuite).
- Alerte ouverte plusieurs jours de suite, ou limite du mois : le volume dépasse l'offre Resend. Changer d'offre, ou
  étaler les envois (`docs/runbooks/quotas.md`, « Resend »).
- Fermeture automatique, au premier passage du même envoi qui ne laisse plus rien. Celle de `commercial-confirmations`
  attend que toutes les confirmations soient parties : une confirmation à l'issue inconnue après 23 heures n'est plus
  relancée et la garde ouverte jusqu'à sa vérification à la main, comme une confirmation refusée après 8 essais (gestes :
  `docs/runbooks/billing-reconciliation-mismatch.md`, `commercial_confirmation_undelivered`).

## Actions

Configurer l'envoi (variables Vercel) ou corriger l'erreur de la route, puis appeler
`/api/cron/alert-notifications` avec `Authorization: Bearer $CRON_SECRET` : les notifications `queued`
dues partent. Ne pas passer les lignes à `sent` à la main.

## Fermeture

Automatique : plus aucune notification en file au-delà de 26 h, puis deux heures d'hystérésis.
