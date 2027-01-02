# Inventaire des tâches planifiées

Mis à jour le 14 novembre 2026 (surveillance du pilote automatique de l'agent ; auparavant, le 11 novembre :
contrôle quotidien du registre des pièces ; auparavant, le 10 novembre :
analyse des réponses de l'agent déclenchée à la réception ;
auparavant, le 31 octobre : cadences réelles des tâches `pg_cron` et seuils de `cron.stale` alignés dessus,
`sale-results` et `weekly-digest` supervisées ; auparavant : règle de répartition entre les trois planificateurs,
filets quotidiens sans effet quand `pg_cron` a réussi, inventaire des workflows GitHub planifiés). Toute route `src/app/api/cron/*` doit figurer
ici et dans le registre `src/lib/scheduled-jobs.ts` (`CRON_JOBS` : horaires Vercel, rattrapage, `pg_cron` ou lancement
à la main), que `vercel.json` et les migrations `pg_cron` doivent suivre, et tout workflow GitHub qui a un `schedule`
doit figurer dans le tableau des workflows ; le test `src/lib/scheduled-jobs.test.ts` le vérifie.

## Qui déclenche quoi : la règle

Trois systèmes savent lancer une tâche. Chacun a un rôle, et une nouvelle tâche suit cette règle (à vérifier en
revue) :

| Système                     | Rôle                                                                                                                                                                                                                                                                                                    | Pourquoi                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Supabase `pg_cron`          | **Horloge** de tout ce qui tourne plusieurs fois par jour ou dépend d'un ordre précis (tick toutes les 2, 5 ou 15 min, chaque heure à une minute donnée ; depuis le 30/10/2026 le passage réel est plus rare, voir « Cadences réelles »). Il appelle une route `/api/cron/*` avec les secrets de Vault. | Seul planificateur gratuit précis à la minute et sans limite de fréquence.                                                |
| Vercel Cron (`vercel.json`) | Tâches **quotidiennes** (emails, purge) et **filets** quotidiens des tâches de `pg_cron`.                                                                                                                                                                                                               | Le plan Hobby n'autorise qu'un passage par jour et par entrée, à n'importe quel moment de l'heure demandée.               |
| GitHub Actions              | Travail **long** (plus de 5 min : collecte, imports, entraînement) ou que la source refuse depuis Vercel (Géorisques). Lancé **sur demande** (`workflow_dispatch`) par l'application ou la base, jamais sur horaire pour une tâche métier.                                                              | Les horaires GitHub ne sont pas tenus : 44 passages au lieu d'environ 355 du 20 au 27/10/2026 (`supervision-externe.md`). |

Un **filet** est un second déclencheur de la même tâche par un autre chemin. Il ne fait rien quand le chemin
principal a réussi récemment (`catchUpSchedule` de `runMonitoredCron`, qui lit l'en-tête
`x-vercel-cron-schedule` envoyé par Vercel) : il ne sert que si ce chemin est en panne (secret Vault perdu, `pg_cron`
arrêté). Un appel de `pg_cron` n'a pas cet en-tête et s'exécute toujours.

Les workflows GitHub qui gardent un `schedule` sont des **contrôles** (test de fumée, migrations en attente,
CodeQL, horloge décalée du pipeline), à deux exceptions près. L'analyse des réponses de l'agent d'information
est déclenchée par la passe des réponses dès qu'une analyse attend, et son horaire GitHub n'est plus qu'un
filet (voir la fin de ce document). Release Production, lancé à chaque `push` sur `main`, a un passage
quotidien qui contrôle les migrations en attente et les index, et sert aussi de filet : il fait avancer la branche
`production` si elle est en retard (`docs/vercel_setup.md`). La liste est figée dans
`scheduled-jobs.test.ts` : en ajouter un demande de modifier ce test, donc une décision explicite.

La supervision de toute cette chaîne passe elle-même par `pg_cron` → Vercel → GitHub
(`operational-health`) : seule une sonde extérieure à ces trois services voit sa panne. Elle est à poser par le
propriétaire (`supervision-externe.md`, « Poser la sonde ») ; tant qu'elle n'existe pas, une panne de cette chaîne
reste silencieuse.

## Tâches applicatives (routes `/api/cron/*`)

| Tâche                                                                                                               | Système            | Horaire (UTC)                                                                                | Route / script                          | Supervisée                                                                                   | Seuil d'alerte (`cron.stale`) |
| ------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------- |
| Évaluation des alertes                                                                                              | Vercel Cron        | 06:15, rattrapage 08:15                                                                      | `/api/cron/smart-alerts`                | oui                                                                                          | pas de succès depuis 27 h     |
| Envoi des alertes                                                                                                   | Vercel Cron        | 07:30, rattrapage 09:30                                                                      | `/api/cron/alert-notifications`         | oui                                                                                          | 27 h                          |
| Suivi des changements                                                                                               | Vercel Cron        | 06:45, rattrapage 08:45                                                                      | `/api/cron/sale-change-monitor`         | oui                                                                                          | 27 h                          |
| Rappels d'audience et avertissements graves                                                                         | Vercel Cron        | 07:15, rattrapage 09:15                                                                      | `/api/cron/sale-reminders`              | oui                                                                                          | 27 h                          |
| Alertes de résultat ou de remise en vente                                                                           | Vercel Cron        | 10:15                                                                                        | `/api/cron/sale-results`                | oui                                                                                          | 27 h                          |
| Ventes débloquées complétées                                                                                        | Vercel Cron        | 10:30, rattrapage 12:30                                                                      | `/api/cron/sale-completions`            | oui (un passage sans effet, mode `off`, compte comme un succès)                              | 27 h                          |
| Récapitulatif hebdomadaire « Ma semaine »                                                                           | Vercel Cron        | 11:30 (chaque jour ; l'envoi suit le jour choisi)                                            | `/api/cron/weekly-digest`               | oui                                                                                          | 8 jours                       |
| Email de fin d'essai gratuit (J+5)                                                                                  | Vercel Cron        | 12:30, rattrapage 14:30                                                                      | `/api/cron/trial-end-email`             | oui (un passage sans effet, mode `off`, compte comme un succès)                              | 27 h                          |
| Email unique de prise en main (le lendemain de l'inscription)                                                       | Vercel Cron        | 13:30, rattrapage 15:30                                                                      | `/api/cron/onboarding-email`            | oui (un passage sans effet, mode `off`, compte comme un succès)                              | 27 h                          |
| Rétention des données                                                                                               | Vercel Cron        | dimanche 04:15                                                                               | `/api/cron/data-retention`              | oui                                                                                          | 8 jours                       |
| Complétude des annonces (palier de classement de /sales)                                                            | Supabase `pg_cron` | toutes les heures à :20                                                                      | `/api/cron/listing-completeness`        | oui                                                                                          | 3 h                           |
| Complétude des annonces (filet quotidien)                                                                           | Vercel Cron        | 05:50, sans effet si `pg_cron` a réussi dans les 2 h                                         | `/api/cron/listing-completeness`        | oui (même tâche, même seuil)                                                                 | 3 h                           |
| Risque d'inondation des ventes (règle `pepite-v2.2`)                                                                | Supabase `pg_cron` | tick à :25 de chaque heure, passage toutes les 2 h                                           | `/api/cron/sale-flood-risk`             | oui                                                                                          | 5 h                           |
| Risque d'inondation des ventes (filet quotidien)                                                                    | Vercel Cron        | 05:35, sans effet si la passe a réussi dans les 2 h                                          | `/api/cron/sale-flood-risk`             | oui (même tâche, même seuil)                                                                 | 5 h                           |
| Dossier du terrain des ventes à venir (cadastre, urbanisme, risques)                                                | Vercel Cron        | 03:10 et 15:10                                                                               | `/api/cron/sale-land-reports`           | oui (sans dossier prêt, il est calculé à l'ouverture)                                        | 27 h                          |
| Pépites des ventes (règle `pepite-v1.3` ou `pepite-v2.2`)                                                           | Supabase `pg_cron` | toutes les heures à :35                                                                      | `/api/cron/sale-pepites`                | oui                                                                                          | 3 h                           |
| Pépites des ventes (filet quotidien)                                                                                | Vercel Cron        | 05:42, sans effet si `pg_cron` a réussi dans les 2 h                                         | `/api/cron/sale-pepites`                | oui (même tâche, même seuil)                                                                 | 3 h                           |
| Rapprochement Stripe / droits (lecture seule)                                                                       | Vercel Cron        | 05:20, rattrapage 07:20, sans effet si Stripe n'est pas configuré                            | `/api/cron/billing-reconciliation`      | oui, et une seule alerte `billing.reconciliation.mismatch`, renotifiée à chaque nouvel écart | 27 h                          |
| Contrôle du registre des pièces (alertes `fact_registry.*` ; relance planifiée de la projection, fermée par défaut) | Vercel Cron        | 05:28, sans effet tant que la migration `20261117100500` n'est pas appliquée                 | `/api/cron/fact-registry-check`         | oui                                                                                          | 27 h                          |
| Résumé quotidien des réponses à relire                                                                              | Vercel Cron        | 07:05, rattrapage 09:05                                                                      | `/api/cron/replies-review-digest`       | oui (un passage sans effet, mode `off`, compte comme un succès)                              | 27 h                          |
| Santé opérationnelle                                                                                                | Supabase `pg_cron` | tick toutes les 15 min, passage toutes les 30 min                                            | `/api/cron/operational-health`          | oui                                                                                          | 65 min                        |
| Purge des ventes                                                                                                    | Supabase `pg_cron` | tick toutes les 5 min (minutes 1, 6, 11… 56), passage toutes les 15 min                      | `/api/cron/sale-retention`              | oui                                                                                          | 35 min                        |
| Pré-calcul des valorisations                                                                                        | Supabase `pg_cron` | tick toutes les 5 min (minutes 2, 7, 12… 57), passage si dossier dû, sinon 1 h               | `/api/cron/precompute-valuations`       | non (déclenchement géré par la file de valorisation)                                         | —                             |
| Réponses de l'agent (lecture seule, n'envoie aucun e-mail)                                                          | Supabase `pg_cron` | tick toutes les 2 min (minutes paires), passage si message dû, sinon 8 min                   | `/api/cron/information-agent-inbound`   | oui                                                                                          | 25 min                        |
| Pilote automatique de l'agent (désactivé par défaut ; envoi réel bloqué)                                            | Supabase `pg_cron` | toutes les 10 min (minutes 3, 13, 23… 53), appel HTTP seulement si le mode n'est pas « off » | `/api/cron/information-agent-autopilot` | oui : alerte du pilote muet (voir plus bas)                                                  | 40 min de plage sans passage  |

### Répartition des minutes de `pg_cron`

Depuis la migration `20270104235900`, les tâches fréquentes ne partent plus à la même minute. Une minute n'en lance
jamais plus de deux ; avant, cinq partaient ensemble à :00, :20 et :30.

| Tâche                                                     | Horaire `pg_cron`                | Minutes                       |
| --------------------------------------------------------- | -------------------------------- | ----------------------------- |
| `information-agent-inbound`                               | `*/2 * * * *`                    | paires                        |
| `sale-retention`                                          | `1-59/5 * * * *`                 | 1, 6, 11… 56                  |
| `precompute-valuations`                                   | `2-59/5 * * * *`                 | 2, 7, 12… 57                  |
| `information-agent-autopilot`                             | `3-59/10 * * * *`                | 3, 13, 23… 53 (toujours seul) |
| `operational-health`                                      | `*/15 * * * *`                   | 0, 15, 30, 45                 |
| `listing-completeness`, `sale-flood-risk`, `sale-pepites` | `20`, `25` et `35`, chaque heure | 20, 25, 35                    |
| purge de l'historique (`operational-history-retention`)   | `35 3 * * *`                     | 03:35                         |

Une nouvelle tâche prend une minute libre : `supabase/tests/991_stagger_frequent_cron_jobs.sql` refuse plus de deux
départs à la même minute. L'horaire du pilote est aussi dans `AUTOPILOT_RUN_MINUTE`
(`src/lib/information-agent/autopilot-rules.ts`), qui annonce son prochain passage : changer l'un change l'autre.
Vercel Cron part n'importe quand dans l'heure demandée : ses tâches ne se calent pas sur ces minutes.

### Cadences réelles des tâches `pg_cron` et seuils de `cron.stale`

Depuis la migration `20261110100713` (30/10/2026), le tick de `pg_cron` ne change pas, mais la fonction appelée par
chaque tâche (`app_private.cron_dispatch_due`) ne fait l'appel HTTP à Vercel que s'il y a du travail ou si un
passage de contrôle est dû. « Dû » se lit dans `public.operational_job_runs` : un passage **réussi ou en cours**
(`app_private.cron_job_started_since`) compte, un passage **échoué** non (migration `20261110120100`) : après un
échec, la tâche est relancée au premier tick qui suit un délai minimal de 5 minutes après la fin du passage échoué
(`app_private.cron_job_failed_since`), sans attendre la fin de la fenêtre.

| Tâche                       | Tick `pg_cron` | Garde   | Cadence réelle (sans travail en file) | Durée max d'un passage | Seuil `cron.stale` |
| --------------------------- | -------------- | ------- | ------------------------------------- | ---------------------- | ------------------ |
| `operational-health`        | 15 min         | 25 min  | 30 min                                | 5 min                  | 65 min             |
| `sale-retention`            | 5 min          | 14 min  | 15 min (5 min tant qu'il reste)       | 5 min                  | 35 min             |
| `information-agent-inbound` | 2 min          | 6 min   | 8 min (2 min si un message est dû)    | 5 min                  | 25 min             |
| `sale-flood-risk`           | 1 h (à :25)    | 110 min | 2 h                                   | 10 min                 | 5 h                |

**Règle pour un seuil** : seuil ≥ 2 × cadence réelle + durée d'un passage (un passage manqué ne suffit pas à
alerter, deux oui). La cadence réelle est un peu plus longue que la garde quand le tick tombe pile sur la fin
de la fenêtre (le début enregistré d'un passage suit de quelques secondes le tick) : c'est le cas de
`information-agent-inbound` (garde 6 min, tick 2 min, donc 8 min). Les tâches horaires (`listing-completeness`,
`sale-pepites`) gardent 3 h, les tâches quotidiennes de Vercel 27 h, `data-retention` 8 jours. Le seuil de
`operational-health` est aussi dans `src/lib/health-status.ts` (`HEALTH_OPERATIONAL_MAX_AGE_MINUTES`, 65) :
changer l'un change l'autre. Si l'on change une garde (`cron_dispatch_due`), refaire ce calcul.

### Seuils des alertes du pipeline

Même règle, appliquée aux alertes du pipeline de collecte par la migration `20261201100000` (16/11/2026, sept
alertes ouvertes sans incident réel). Procédures : `docs/runbooks/`.

| Alerte                                    | Cadence ou politique en cause                                                                                                                                                                             | Seuil                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pipeline.import.unhealthy` (âge de file) | déclenchement du workflow à chaque passage d'`operational-health` (30 min), une exécution active par voie (collectes, file) ; une collecte attend au plus 25 min le verrou du catalogue avant de démarrer | 5 400 s = 2 x 30 min + 29 min, arrondi (1 800 s avant), inchangé par les deux voies (en file : ~5 + 25 min au plus) ; « un échec et une file » ne compte que les exécutions en file depuis plus de 30 min ; critique au-delà de 7 200 s ; `running` > 3 h inchangé (unité de la file : 105 min, bail 7 200 s) |
| `pipeline.source.<source>.missed`         | inventaire toutes les 12 h                                                                                                                                                                                | 18 h (inchangé, `20261020120019`)                                                                                                                                                                                                                                                                             |
| `pipeline.source.<source>.stale_listings` | relecture des fiches (`freshness.py`) : 72 h, Licitor 24 h, 6 h à moins de 7 jours de l'audience (chaque inventaire)                                                                                      | fenêtre 84 h, Licitor 36 h (relecture + 12 h, un inventaire) ; 24 h pour une audience dans les 7 jours (un inventaire manqué) ; muette si `.missed` ouverte                                                                                                                                                   |
| `pipeline.enrichment.stalled`             | file en continu depuis le 17/11/2026 : unités de 105 min au plus, en dehors des collectes (17 passages de 30 min mesurés avant)                                                                           | bail expiré depuis 24 h ; tâches prenables non servies depuis 72 h sans baisse sur un jour (même périmètre) ; une tâche non servie depuis 7 jours                                                                                                                                                             |
| `pipeline.enrichment.exhausted`           | file de ~1 300 tâches                                                                                                                                                                                     | hausse : greatest(10, 2 % de la file vivante) en 24 h (3 avant) ; reliquat : 50                                                                                                                                                                                                                               |
| `catalogue.quality.licitor_lot_mismatch`  | passage d'`operational-health` (30 min)                                                                                                                                                                   | 1 vente, la même sur deux évaluations consécutives                                                                                                                                                                                                                                                            |

La politique de relecture est écrite une fois côté SQL (`app_private.listing_review_policy()`), jumelle de
`detail_reread_hours` (`services/data-pipeline/src/freshness.py`) : changer l'une, c'est changer l'autre. En
dérivent, sous des noms distincts, la cadence des tâches `source_detail` (une heure avant la fin de la fenêtre :
71 h, 23 h pour Licitor, 5 h près de l'audience ; `enqueue_due_source_details_unlocked` et sa jumelle
`source_detail_reuse.py`) et les deux tolérances de la santé : 12 h ajoutées à la fenêtre de relecture (la relecture
suit l'inventaire de 12 h), 24 h pour une audience proche.

Depuis le 17/11/2026 (migration `20261203100000`), la file d'enrichissement a sa propre voie de planification et
son propre groupe de concurrence ; elle cède toujours la place aux collectes (fonctionnement, retour arrière et
requêtes de mesure : `docs/runbooks/pipeline-enrichment-stalled.md`, « Voie séparée des collectes »).

| Passe de l'unité de la file                                             | Cadence                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Travailleur (fiches, pièces, faits)                                     | en continu, hors collectes, passages de 1 200 s au plus ; 1 processus de fiches + N (1 à 3, 2 par défaut) de pièces et de faits côte à côte depuis le 17/11/2026, ou, avec N = 0, le travailleur mixte unique (« Voie parallèle » du runbook) |
| Lecture des pièces (IA seulement)                                       | après chaque passage du travailleur                                                                                                                                                                                                           |
| Vidage des pièces, positions BAN, photos des pièces, historique Licitor | une fois par unité au plus, 85 min au moins après la précédente (~17 par jour, comme avant)                                                                                                                                                   |

Ce que rétablit chaque réglage, sans commit (variables de dépôt ; détail dans la « Voie parallèle » du runbook) :
`PIPELINE_ENRICHMENT_GENERAL_WORKERS=0` ramène le travailleur mixte unique, en verrous exclusifs et sans tours par
hôte ; `ENRICHMENT_LANE=off` ramène un seul passage par unité ; `PIPELINE_SOURCE_AUTO_SUSPEND=off` ramène
l'espacement progressif des collectes d'une source muette et ne pose plus de suspension. Aucun ne ramène
l'avant à l'identique : la copie commune de robots.txt (et l'attente sans requête après un échec récent),
l'attente des verrous dans la file de PostgreSQL, le report sans essai d'une publication sur `lock_timeout` et le
report des pièces d'un site déjà suspendu restent, quels que soient ces réglages.

La voie générale de la file d'enrichissement réserve une prise sur quatre à l'ancienneté (famille
`enrichment_oldest`, `services/data-pipeline/src/general_lane_claims.py`) : voir
`docs/runbooks/pipeline-enrichment-stalled.md`, « Équité de la file ».

Le pilote automatique de l'agent n'est pas dans `cron.stale` : il ne travaille que dans sa plage d'envoi (lundi au
vendredi hors jours fériés, 9 h 30-11 h 30 et 14 h-16 h 30, heure de Paris), et un passage arrêté par sa garde (hors
plage, en pause, hors production) compte comme un succès dans `operational_job_runs`. Sa surveillance est l'alerte
`information_agent.autopilot.silent` (migration `20261119101100`), évaluée par `operational-health` à chacun de ses
passages (toutes les 30 minutes). Elle s'ouvre quand la garde du pilote le laisse travailler (mode autre que « off »,
ni pause ni arrêt automatique, plage ouverte) et que 40 minutes de plage ouverte se sont cumulées depuis le dernier
passage planifié, nuits, pause de midi et jours fériés exclus. Un passage lancé à la main ne compte pas (même règle
que « Dernier passage planifié »). Plage fermée, rien n'est écrit : l'alerte garde son état, sans se dire résolue
chaque midi et chaque soir. Elle ne se referme qu'après un passage planifié, ou quand le pilote est éteint, arrêté
automatiquement ou en pause, et deux heures plus tard seulement (comme toute alerte d'exploitation). Conduite à
tenir : `docs/runbooks/information-agent.md`, « Si aucun passage n'a lieu ».

La même tâche évalue trois autres alertes de l'agent (migration `20270101100000`) :
`information_agent.autopilot.blocked` (mode réel refusé par le contrôle de préparation depuis plus de 24 heures),
`information_agent.roundtrip.missing` (sonde d'aller-retour non revenue) et `information_agent.review.waiting`
(réponses en attente de relecture). Conduite à tenir : même runbook.

### Emails d'alerte

Ils partent aux adresses d'`OPERATIONS_ALERT_EMAIL_TO`, en plus du webhook ou du workflow GitHub, qui reçoit tout.

- **Tout de suite** (`src/lib/operational-alerts.ts`) : une alerte critique qui s'ouvre ou s'aggrave, un avertissement
  qui devient critique.
- **Résumé du matin** (`src/lib/operational-alert-digest.ts`) : avertissements, fermetures et alertes toujours ouvertes,
  en un email par jour. Rien à dire : pas d'email. Il part au premier passage d'`operational-health` à partir de 7 h à
  Paris, et se journalise sous `operational-alert-digest` dans `operational_job_runs`. Un envoi en échec met en
  échec cette exécution, pas `operational-health` ; il est refait au passage suivant et reprend depuis le dernier résumé
  réussi.

Une alerte critique dont l'email immédiat échoue n'est pas renvoyée si le webhook ou GitHub l'a reçue : elle est dans le
résumé suivant, où les critiques sont en tête de chaque liste.

La colonne `operational_alerts.notified_severity` (migration `20270105000800`) distingue un avertissement devenu critique du
rappel de 24 heures d'une critique. Avant la migration, ce rappel part tout de suite.

Les demandes de droits ne sont pas une tâche à part : `operational-health` évalue aussi, à chacun de ses passages,
les alertes `compliance.privacy_requests.*` (`public.evaluate_privacy_request_health`, migration `20261202100000` :
échéance proche, dépassée, demande reçue à prendre en charge, ouverte aussi dès le dépôt) et reprend les emails de
suivi restés en attente (accusé de réception, prévenance de l'exploitation, clôture). Avant la migration, l'évaluation est sautée sans erreur. Conduite
à tenir : `docs/runbooks/demandes-de-droits.md`.

Les signaux du webhook Stripe non plus : `operational-health` évalue à chacun de ses passages les alertes
`stripe.webhook.rejected` (appels refusés par `/api/stripe/webhook`, comptés par heure et par motif, la signature
absente au plus une fois par minute et par instance ; toujours critique : dès un refus de mode, ou à partir de
2 signatures invalides sur l'heure en cours et la précédente) et `stripe.webhook.unrecovered` (toujours critique :
événement resté en échec plus d'une heure après sa dernière tentative, reçu depuis moins de 7 jours), par
`public.evaluate_stripe_webhook_signals` (migrations `20261230100000` et `20270105000900`), séparée
d'`app_private.evaluate_operational_health`. Conduite à tenir : `docs/runbooks/stripe-webhook-unhealthy.md`.

La complétude des annonces est recalculée par lots de 300 ventes (variable
`LISTING_COMPLETENESS_BATCH_LIMIT`) : 24 passages par jour couvrent 7 200 évaluations pour environ
1 950 ventes en ligne, soit une réévaluation quotidienne de chacune (les ventes jamais évaluées,
modifiées ou évaluées avec une autre version de la règle passent en premier). Le job
`immojudis-listing-completeness` réutilise l'origine et le Bearer déjà dans Supabase Vault
(`npm run ops:health-scheduler:configure`), sans nouveau secret. Tant qu'il n'a jamais réussi,
`cron.stale` signale la tâche : une alerte transitoire est attendue jusqu'au premier succès après
le déploiement.

Si plus de 3 h séparent l'application de la migration `20261024100100` et le déploiement du code
(qui porte la route), `cron.stale` ouvre une alerte critique : le job Supabase appelle une route
qui n'existe pas encore. Il suffit alors d'appeler la route une fois, avec `CRON_SECRET`
(`Authorization: Bearer $CRON_SECRET` sur `/api/cron/listing-completeness`), pour la refermer.

Le calcul des pépites (route `/api/cron/sale-pepites`, règles `pepite-v1.3` et `pepite-v2.2`, migrations
`20261104100000` et `20261104100100`) tourne chaque heure à :35, par lots de 300 ventes (variable
`SALE_PEPITES_BATCH_LIMIT`) : une vente jamais évaluée, modifiée, dont l'estimation a été recalculée, évaluée avec
une autre version de la règle, du moteur de plafond ou d'un régime, ou évaluée il y a plus de 24 h, est
(ré)évaluée. Le mode (`app_private.sale_pepite_settings`) valait `shadow` à l'application de la migration ; il vaut
`on` depuis le 26/10/2026 (migration `20261105100000`, décision du fondateur) : les fonctions publiques rendent les
pépites publiables. `off` arrête le calcul ; `shadow` calcule et stocke sans rien montrer ; l'ouverture se fait par
une migration dédiée. Un administrateur peut repasser de `on` à `shadow` avec le bouton « Suspendre les pépites » de
`/admin/pepites` (fonction `suspend_sale_pepites`, qui ne sait jamais ouvrir ; procédure :
`docs/runbooks/pepites-arret-urgence.md`).
Passage à `pepite-v1.1` (27/10/2026, n° 20 à 26) : la version de règle stockée change, donc chaque pépite publiée est
réévaluée en priorité au premier passage horaire qui suit le déploiement, puis les autres ventes par lots de 300 ;
une pépite qui ne remplit plus les critères corrigés sort à ce passage. La migration `20261108140000` (versions du
modèle de valeur dans la pépite, colonnes d'instantané) s'applique AVANT le déploiement du code : sinon le calcul
retente son écriture sans les deux nouvelles colonnes. Protocole de mesure du label :
`docs/operations/suivi-justesse-pepite.md`.
Avant la migration, la route se termine sans rien faire (`skipped: not_migrated`). Même mécanisme Vault que la
complétude, sans nouveau secret. Ordre de mise en production : code, puis migrations. La migration
`20261104100100` lance elle-même le premier calcul à sa dernière instruction
(`select app_private.invoke_sale_pepites_endpoint();`, appel `pg_net` asynchrone) : plus d'appel manuel de la route
nécessaire quand les secrets Vault sont configurés ; sans secret, l'appel ne fait rien (avertissement) et la
première passe horaire, à :35, prend le relais. `cron.stale` signale la tâche tant qu'elle n'a jamais réussi (voir
« Ajouter une tâche supervisée » ci-dessous). Toute redéfinition de `app_private.evaluate_operational_health` doit
garder `('sale-pepites', interval '3 hours')` **et** `('sale-flood-risk', interval '5 hours')` dans sa liste de tâches
attendues (la seconde, ajoutée par la migration `20261106100300` avec 3 h puis portée à 5 h par `20261110120100`, ne doit pas être perdue par une redéfinition ultérieure). La liste compte vingt tâches depuis `20270106000300` (`sale-land-reports`) : voir « Ajouter une tâche supervisée ».

## Règle `pepite-v1.2` : marché local, coût énergétique, taille et copropriété (validée le 29/10/2026)

La règle `pepite-v1.2` a remplacé `pepite-v1.1` comme règle appliquée interrupteur fermé, avant d'être remplacée par
`pepite-v1.3` (ci-dessous) ; `PEPITE_RULE_V2_ENABLED` ouvrait alors `pepite-v2.1` (= `pepite-v1.2` + le critère d'inondation de `pepite-v2`). `pepite-v1`, `pepite-v1.1` et
`pepite-v2` restent rejouables. Les seuils des tests B et C ne changent pas. Elle lit en plus le DPE
(la base de l'ADEME, puis l'annonce), les pièces lues (`auction_document_readings`) et l'agrégat du marché local
`app_private.commune_market_trends`, recalculé depuis `dvf_transactions`.

**Ordre de mise en production** (aucune étape n'est automatique) :

1. Appliquer les migrations `20261109130000` (enregistre la construction de l'index
   `dvf_transactions_insee_type_sale_date_idx`) et `20261109130100` (table, recalcul et lecture de l'agrégat), puis
   construire l'index : `npm run db:indexes:concurrent` (aussi lancé par le workflow « Apply Supabase Migrations »),
   hors collecte en cours.
2. Premier calcul de l'agrégat : `select app_private.refresh_commune_market_trends();` (précédé de
   `set local statement_timeout = '10min'` dans la même transaction). Ensuite, le workflow manuel « Immojudis DVF
   Import » le recalcule à la fin de son étape d'import (`python -m src.dvf_market_trends`), et le workflow manuel « Refresh commune market trends » le recalcule seul (premier calcul compris), sans nouvelle planification.
3. Déployer le code : la version appliquée devient `pepite-v1.2`, chaque pépite publiée est réévaluée en priorité au
   premier passage horaire et sort si elle ne remplit plus les critères (DPE F ou G, marché peu liquide ou en baisse,
   bien de plus de 250 m² ou de plus de 1 500 000 €, copropriété en difficulté).

Sans agrégat (migration absente, commune sans vente), les critères de marché sont réussis : déployer avant l'étape 2
n'exclut rien. Un import DVF « replace_existing » remplace la table : l'importeur construit l'index sur la table de
chargement avant l'échange (`services/data-pipeline/src/dvf_import.py`, `STAGING_INDEX_SUFFIXES`), il survit donc au
remplacement. Un test vérifie que tout index de `dvf_transactions` construit par le script d'index l'est aussi par
l'importeur.

## Règles `pepite-v1.3` et `pepite-v2.2` : la classe de DPE de la vente d'abord

`pepite-v1.3` est `pepite-v1.2` avec un autre ordre pour la classe de DPE : l'annonce, sinon les pièces de la vente
(classe extraite ou lecture des pièces, si elles concordent), sinon, pour une maison seulement, le diagnostic de l'ADEME
rapproché avec une confiance d'au moins 0,8. Le diagnostic rapproché d'un appartement n'est jamais lu.
`pepite-v2.2` est la même chose à partir de `pepite-v2.1` : c'est la version qu'ouvre `PEPITE_RULE_V2_ENABLED`. Les
versions précédentes restent rejouables à l'identique.

Mise en production : appliquer `20270105002100` et `20270105002101`, puis déployer. Le changement de version lève le gel
des 7 derniers jours : chaque vente en ligne est réévaluée aux passages suivants, pépites publiées d'abord. Renseigner
alors `PEPITE_V1_3_EFFECTIVE_DATE` (`src/app/methode-pepites/method.ts`).

## Règle `pepite-v2.2` : risque d'inondation, mise en production en deux temps

La règle `pepite-v2.2` ajoute à `pepite-v1.3` un critère éliminatoire : un bien dont la position précise est dans la zone
du scénario « forte probabilité » (crue fréquente) d'un TRI n'est pas une pépite (compte-rendu
`docs/equipe/2026-10-26-pepite-v2-inondation-loyers.md`). Elle est livrée **derrière un interrupteur serveur,
fermé par défaut**.

**Étape 1 : alimenter et calibrer (interrupteur fermé).** La règle appliquée reste `pepite-v1.3` : le calcul des pépites
ne lit pas la table d'inondation, aucun résultat ne change, `/admin/pepites` affiche « Règle pepite-v1.3 ». Le traitement
d'inondation, lui, tourne :

- `/api/cron/sale-flood-risk` (pg_cron à :25, filet Vercel quotidien à 05:35, lots de 150 ventes, variable
  `SALE_FLOOD_RISK_BATCH_LIMIT`) observe les ventes à venir et écrit un verdict par vente dans la table privée
  `auction_sale_flood_risk` (migration `20261106100200`) :
  - position précise (adresse, parcelle) : API Géorisques `tri_zonage` au point, puis périmètre d'un PPRi (servitude
    PM1 du Géoportail de l'urbanisme, API Carto, `code_alea` 11). Parcelle multiple : chaque centroïde est testé
    (au plus 5) ; `high` si tous sont dans la zone, `unknown` si les résultats divergent. Une rue : le point et
    quatre points d'un tampon de 100 m, mais **seul `high` est retenu** (le point BAN d'une rue peut être à plus de
    700 m du numéro), tout autre résultat donne `unknown` (règle `flood-v2`, n° 39) ;
  - position imprécise (centre de commune, précision absente, drapeau `unverified_source_coordinates`,
    `implausible_coordinates` ou `geocode_outside_department`, lieu-dit de la BAN, numéro de la BAN dont le score
    est inférieur à 0,8) : **aucun appel de position**, seulement « la commune compte-t-elle un TRI ? » (GASPAR,
    gardé par commune 24 h) ; commune avec TRI : `unknown` (aucune nouvelle pépite) ; sans TRI : `no_signal` ;
  - cadence de 2 à 3 appels par seconde, tous services confondus ; **un 429 arrête la passe** (coupe-circuit) ; une
    passe qui n'obtient aucune observation échoue (donc `cron.stale` après 3 h) ;
  - rafraîchissement : tous les 90 jours et dès que la position ou sa précision change ; une tentative en échec est
    retentée après 6 h ; **un verdict connu n'est jamais écrasé par « inconnu » après une panne** ; la dernière valeur
    valable reste utilisée 180 jours ;
  - **périmètre des PPRi illisible** (PM1 en panne) : le verdict « aucun risque élevé » est écrit avec `ppri_checked`
    faux (nouvel essai après 6 h) ; la fiche affiche alors une ligne neutre (« périmètres de PPRi non contrôlés à ce
    jour ») et **aucune nouvelle pépite n'entre** tant que le périmètre n'est pas lu. Un verdict « exposé » connu (ou un
    « aucun risque élevé » lu en entier) pour la même position **n'est jamais écrasé** par un demi-contrôle : seule la
    tentative est consignée (`last_failure = ppri_unreadable`) ;
  - **une seule passe à la fois** : bail `sale_flood_risk_lease` (migration `20261106100500`, fonctions
    `claim_sale_flood_risk_lease` / `release_sale_flood_risk_lease`). Le bail est pris par un seul `UPDATE` (le verrou de
    ligne sérialise les demandes simultanées), expire seul au bout de 6 minutes si la passe meurt, et une seconde passe
    simultanée (pg_cron à :25 et filet de 05:35, ou rejeu manuel) rend `skipped: "busy"`. Un verrou consultatif de
    session (`pg_try_advisory_lock`) ne convient pas : le traitement parle à la base par appels PostgREST séparés,
    sans session commune ; le modèle est celui de `claim_autonomous_pipeline_run`. Sans la migration, la passe continue
    sans verrou (ordre de déploiement tolérant) ;
  - **temps borné** : `maxDuration` de la route = 300 s ; aucune sonde ne démarre s'il reste moins de 40 s (échéance à
    260 s, contrôlée avant chaque point testé, une rue en compte cinq) ; chaque appel (TRI, GASPAR, PM1) est coupé à 8 s ;
    les verdicts sont écrits par paquets de 25 ventes pendant la passe ; toute redirection est refusée
    (`redirect: "error"`) ;
  - rien n'est journalisé qui contienne une coordonnée, une URL d'appel ou une réponse de la source (seuls des codes :
    `http_503`, `timeout`, `ppri_unreadable`…) ; la table ne copie aucune coordonnée : la position n'y figure que sous
    la forme d'une empreinte tronquée, c'est une pseudonymisation (pas une anonymisation).
- **depuis le 27/10/2026, les appels partent de GitHub Actions** : Géorisques coupe les connexions qui viennent de
  Vercel (`network_econnreset` sur toutes les ventes). La route `/api/cron/sale-flood-risk` (pg*cron à :25, filet
  de 05:35) ne fait plus que **déclencher** le workflow `sale-flood-risk.yml` (`workflow_dispatch`, même jeton
  GitHub que le pipeline), suivi sous le nom `sale-flood-risk-dispatch`. Le workflow exécute
  `src/jobs/sale-flood-risk-runner.ts` (`npm run flood-risk:build`), qui appelle le même `runSaleFloodRiskBatch`
  (bail, cadence, paquets) et se supervise sous le nom `sale-flood-risk`, celui de `cron.stale`. La taille de lot
  est la variable de dépôt GitHub `SALE_FLOOD_RISK_BATCH_LIMIT`. `SALE_FLOOD_RISK_RUNNER=vercel` (Vercel,
  redéploiement) rétablit les appels depuis la route. Diagnostic des pannes (table des codes `network*\_`,
`http\_\_`, `timeout`, `ppri_unreadable`, `write_busy_N`) : `docs/runbooks/georisques-pannes-inondation.md` ;
- le code commune de chaque vente (`auction_sale_communes`, migrations `20261106100000` et `20261106100100`) vient du
  pipeline (`raw_payload.commune`, `services/data-pipeline/src/commune_insee.py`) et est recopié par le même
  traitement ; les arrondissements de Paris, Lyon et Marseille sont ramenés à 75056, 69123 et 13055 pour GASPAR, le
  code de l'arrondissement est gardé à part.
- migrations, dans l'ordre : `20261106100000` (table des communes), `20261106100100` (remplissage initial en SQL pur,
  sans appel externe), `20261106100200` (table d'inondation), `20261106100300` (pg_cron :25 et `cron.stale`),
  `20261106100400` (fonction publique des pépites « exposées »), `20261106100500` (bail du traitement). Ordre de mise en production : code, puis migrations,
  puis un appel de `/api/cron/sale-flood-risk` avec `CRON_SECRET` (voir « Ajouter une tâche supervisée »). La dernière
  instruction de `20261106100300` lance elle-même un premier passage (`pg_net`, asynchrone).

**Dossier du terrain (rapport foncier).** Pour une position « commune » (centre de commune ou coordonnées absentes), la
couche TRI du dossier garde une information **au niveau de la commune** (GASPAR `gaspar/tri`, constat « Commune comprise
dans un territoire à risque important d'inondation », qui ne dit pas si le bien est dans la zone) au lieu de « non
vérifiée ». Écart connu : en mode **v2** de l'API Géorisques (jeton `GEORISQUES_API_TOKEN` présent), aucune opération
`tri_zonage` ni `gaspar/tri` n'est publiée dans l'OpenAPI v2 : la couche TRI y reste « non vérifiée » (le dossier ne
mélange pas les deux versions), quelle que soit la position. Le contrôle des pépites, lui, appelle toujours l'API v1.

**Étape 2 : calibrer.** Mesurer sur le catalogue réel la part des pépites publiées qui ont un verdict
(`auction_sale_flood_risk` joint à `auction_sale_pepites`, lectures bornées et indexées) et relire à la main une
quarantaine de ventes à position précise sur Géorisques et le Géoportail de l'urbanisme (proposition n° 7).

**Étape 3 : bascule** (procédure et prérequis mesurés : `docs/runbooks/pepite-v2-ouverture.md`). Un seul geste : définir **`PEPITE_RULE_V2_ENABLED=true`** dans l'environnement du serveur
(Vercel, Production), puis redéployer. La variable, comme `SALE_FLOOD_RISK_BATCH_LIMIT`, est lue par le circuit de
configuration commun (`src/lib/env.ts`, comme `SALE_REMINDERS_MODE`). Tant que la variable est absente ou autre chose que `true` / `1`, la règle
appliquée est `pepite-v1.3`. À la bascule :

- le calcul des pépites lit le verdict stocké de chaque vente (sans table ou sans communes : `skipped:
not_migrated`, rien n'est écrit) ; toutes les ventes sont réévaluées (la version de règle change), les pépites déjà
  publiées en premier, et une pépite publiée dont le verdict change passe en priorité 0 ;
- un risque **élevé** est un signal bloquant : il fait sortir une pépite publiée immédiatement, même gelée à J-7 ;
- un verdict **inconnu** empêche l'entrée d'une nouvelle pépite mais **ne fait jamais sortir** une pépite publiée
  (elle reste affichée jusqu'à la vente, la fiche l'indique) ;
- le verdict « exposé » (périmètre d'un PPRi) n'exclut pas : il s'affiche, partout où le badge Pépite apparaît (fiche,
  cartes de liste, carte), par la mention « zonage à vérifier » (fonction publique
  `list_public_pepite_flood_exposed_ids`, sans montant) ;
- la page de méthode `/methode-pepites` décrit alors la règle `pepite-v2.2` (sections « Le risque d'inondation »,
  garde-fous, historique des versions, sources) ; renseigner `PEPITE_V2_EFFECTIVE_DATE` dans
  `src/app/methode-pepites/method.ts` à la date de bascule.

**Retour arrière** : retirer `PEPITE_RULE_V2_ENABLED` (ou le mettre à `false`) et redéployer : la règle `pepite-v1.3`
est rejouée telle quelle, les pépites sorties pour risque élevé redeviennent éligibles à l'évaluation suivante. Le traitement d'inondation peut continuer à tourner.

Le registre des traitements (`docs/rgpd-processing-register.md`), la matrice de conservation
(`docs/data-retention-matrix.md`), la politique de confidentialité et les mentions légales décrivent l'envoi des
coordonnées d'une vente à Géorisques (BRGM) et à l'API Carto (IGN) ; ils doivent être à jour avant le premier appel
réel.

Les rappels d'audience (J-7, J-1) et les avertissements graves (date modifiée, vente retirée,
reportée ou adjugée) passent après le suivi des changements, dont ils lisent les événements. Ils sont
pilotés par la variable `SALE_REMINDERS_MODE` : `off` (défaut, rien n'est lu ni envoyé, le passage
réussit quand même), `internal` (seulement aux administrateurs ayant consenti, objet « [Test
interne] », pour mesurer les fausses alertes dans le journal `sale_reminder_dispatches`), `on`
(toutes les personnes ayant consenti). Une valeur inconnue vaut `off`. Le consentement est distinct de
celui des alertes (`/compte`, rubrique Notifications) et la case n'est proposée que dans les modes
qui envoient. Le journal garantit qu'un même rappel ne part jamais deux fois et se purge au-delà de
180 jours. La tâche exige les variables d'envoi des alertes (`RESEND_API_KEY`, `ALERT_EMAIL_FROM`,
`SITE_URL`) : sans elles le passage réussit sans rien envoyer (`skipped: not_configured`). Un J-7 ou
J-1 n'est envoyé que si la vente a été revérifiée à la source depuis moins de 36 h (`skippedStale` ;
le passage échoue au-delà de 20 % de rappels écartés), et seules les adresses email confirmées
reçoivent. Le suivi des changements examine chaque jour tous les comptes ayant consenti, en plus du
lot de `SALE_CHANGE_CRON_USER_LIMIT` comptes. Critère de passage à `on` :
`docs/runbooks/activation-rappels-audience.md`.

Deux emails s'ajoutent aux rappels, chacun avec son consentement distinct (jamais pré-coché, daté et
versionné par la base), son lien de désinscription signé (portée dédiée, valable un an) et son
interrupteur d'envoi, **fermé par défaut** : le propriétaire ne les ouvre qu'après la mise à jour de la
politique de confidentialité et du registre des traitements.

- **Alerte de résultat ou de remise en vente** (`SALE_RESULTS_MODE`, `/api/cron/sale-results`, 10:15) :
  quand une vente suivie a eu lieu (instantané après l'audience : « résultat connu » ou « résultat non
  connu », avec la mention de surenchère indicative) ou change de statut grave (adjugée, retirée ou
  annulée, remise en vente), un email renvoie vers la fiche ou « Mes favoris ». **Jamais de prix** (les
  instantanés sont lus sans leurs colonnes de prix). Pas de type « non adjugée » : aucune source ne le
  prouve. Elle passe après le suivi des changements et les rappels d'audience, et ne répète pas un
  avertissement (adjugée, retirée, annulée) que les rappels ont déjà journalisé. Journal
  `sale_result_dispatches` : un email par compte, vente et type. Valeurs : `off` (défaut), `internal`
  (administrateurs, objet « [Test interne] »), `on`.
- **Récapitulatif hebdomadaire « Ma semaine »** (`WEEKLY_DIGEST_MODE`, `/api/cron/weekly-digest`, 11:30) :
  un email par semaine, au jour choisi dans `/compte` (mardi par défaut) : audiences des 14 prochains
  jours (dates sourcées, revérifiées depuis moins de 36 h), changements des 7 derniers jours sur les
  ventes suivies, nouvelles ventes du département des alertes (sans alerte : bouton « Créer une alerte »).
  Rien à annoncer, pas d'email. **Au plus un email par compte et par jour** : le cron passe après les
  alertes, les rappels et les alertes de résultat ; si l'un d'eux est déjà parti ce jour-là au compte,
  le récapitulatif n'est pas fusionné avec lui, il est reporté au lendemain, puis au surlendemain, et
  la semaine est sautée au-delà. Journal `weekly_digest_dispatches` (unique par compte et semaine ISO).
  L'email « Vente débloquée complétée » ne compte pas dans cette règle.
  Le passage échoue quand un envoi est dû et que Resend n'est pas configuré.

- **Email de fin d'essai gratuit** (`TRIAL_END_EMAIL_MODE`, `/api/cron/trial-end-email`, 12:30) : un seul
  email par compte, à J+5 après la confirmation de l'adresse (l'essai dure 7 jours), sans pression : ce qui
  reste gratuit, ce qui se ferme, rien ne devient payant, lien « Être prévenu de l'ouverture ». Ni email à J+1
  ni rappel. La file est `get_trial_end_notice_queue` (essai qui se termine dans les 2 jours, hors
  administrateurs, abonnés et désinscrits) ; le journal est `launch_offer_end_notices` (clé : compte et jour
  de Paris de la fin d'essai), la désinscription `launch_offer_end_notice_optouts` (lien signé en un clic,
  aussi en `List-Unsubscribe`). Valeurs : `off` (défaut, rien n'est lu ni envoyé), `internal` (un message
  d'exemple « [Test interne] » par administrateur et par jour, aucun compte réel), `on`. À n'ouvrir
  qu'après relecture du texte et du registre des traitements par `juridique-rgpd`. Le passage échoue quand
  un envoi est dû et que Resend n'est pas configuré, ou quand des envois échouent ; le rattrapage de 14:30
  (le même jour, seulement si le passage de 12:30 a échoué) reprend les envois en échec. La file ne
  reprend un envoi que dans les 23 heures de son premier essai (la clé d'idempotence de Resend ne protège
  d'un doublon que 24 heures) : passé ce délai, la ligne reste en `failed` et est comptée dans
  `needsReview` du compte rendu du passage, à reprendre à la main. Le journal porte un type
  (`kind = 'trial_end'`) qui le distingue du préavis global de fin de l'offre (`launch_offer_end`) : les
  deux messages d'un même jour ne se bloquent pas. La désinscription reste commune aux deux.

- **Email unique de prise en main** (`ONBOARDING_EMAIL_MODE`, `/api/cron/onboarding-email`, 13:30) : un seul
  email par compte, le lendemain de l'inscription, message de service (base légale : intérêt légitime, avec
  droit d'opposition). Il ne parle que du déblocage compris dans le compte gratuit (ce qu'il ouvre, qu'il est
  unique, quand il est rendu, où le retrouver), sans aucun élément commercial, et n'a qu'un lien : le
  catalogue (`/sales`), filtré sur le département de la plus ancienne alerte active du compte quand elle en a
  un. La file est `get_onboarding_email_queue` : adresse confirmée, compte créé il y a 24 à 72 heures (passé ce
  délai, plus jamais), sans accès Analyse (abonnement, essai en cours, premium, administrateur), sans aucun
  déblocage ni achat de vente, non désinscrit, jamais prévenu ; la règle est écrite une fois
  (`app_private.onboarding_email_eligible`) et relue par la réservation au moment de l'envoi. Le journal est
  `onboarding_email_notices` (clé : le compte), l'opposition `onboarding_email_optouts` (lien signé en un
  clic, aussi en `List-Unsubscribe`, toujours possible même interrupteur éteint). Valeurs : `off` (défaut,
  rien n'est lu ni envoyé), `internal` (un message d'exemple « [Test interne] » par administrateur et par
  jour, aucun compte réel lu, journal non écrit), `on`. Tant que l'offre de lancement donne l'essai à
  l'inscription, aucun compte n'entre dans la file (essai en cours). Mêmes règles d'échec, de rattrapage
  (15:30, le même jour, seulement si le passage de 13:30 a échoué) et de reprise (23 heures, trois essais,
  puis `needsReview`) que l'email de fin d'essai. Journal purgé à 24 mois par la tâche `data-retention`.

- **Vente débloquée complétée** (`SALE_COMPLETION_EMAIL_MODE`, `/api/cron/sale-completions`, 10:30, rattrapage
  12:30 si le premier passage a échoué) : un email par compte et par jour au plus quand une information qui manquait à
  une vente débloquée arrive (surface, occupation, adresse précise, dates de visite, première pièce, cahier des
  conditions, procès-verbal, diagnostics, lecture des pièces, estimation). L'email nomme le type d'information, jamais
  sa valeur, ni prix ni adresse. La base relève toutes les ventes visibles et à venir (`observe_sale_completions`, état dans
  `app_private.sale_information_states`) : une information y entre une fois et n'en sort pas. Une valeur corrigée, une
  disparition suivie d'un retour, un changement de source, un recalcul ou une réunion de fiches n'annoncent donc rien.
  Le premier relevé d'une vente, ou le premier après plus de 3 jours sans passage, fixe l'existant sans rien annoncer.
  Écartés : administrateurs, comptes avec accès Analyse, adresses non confirmées, opposés, ventes passées ou masquées,
  ventes dont une alerte est partie le même jour (l'annonce attend le lendemain, 7 jours au plus). Passage après les
  alertes. Il ne reporte pas le récapitulatif hebdomadaire : les deux emails peuvent partir le même jour. Il s'arrête à
  la réserve de 85 envois du jour ; le reste, comme un email refusé pour limite, repart au passage suivant, même le
  lendemain. Un envoi en échec n'est repris que le jour même, trois essais au plus, sous la même clé d'idempotence (le
  compte et le jour) ; ensuite il ne repart pas, car il a pu partir, et l'alerte `emails.deferred.sale-completions`
  reste ouverte sept jours. Journal `sale_completion_notices` (180 jours), opposition `sale_completion_email_optouts` (lien en un
  clic, aussi en `List-Unsubscribe`). Valeurs : `off` (défaut, aucune vente relevée, aucun email), `internal` (un
  exemple fictif « [Test interne] » par administrateur et par jour), `on`. La ligne « Complété le… » de la fiche lit le
  même relevé, quel que soit le mode et sans que la fiche l'attende : vide tant que le mode `on` n'a jamais tourné, elle
  garde ses dates après un retour à `off`. À n'ouvrir qu'après l'accord sur le texte et la mise à jour de la
  politique de confidentialité et du registre. Supervisé par `cron.stale`
  (27 h, migration `20270105002301`, appliquée une fois la route en ligne).

- **Résumé quotidien « N réponses à relire »** (`REPLIES_REVIEW_DIGEST_MODE`, `/api/cron/replies-review-digest`,
  07:05, rattrapage 09:05 sans effet si le passage du jour a réussi) : un email d'exploitation aux adresses de `OPERATIONS_ALERT_EMAIL_TO` (trois au plus,
  même canal Resend que les incidents) qui compte les réponses de l'agent en relecture (traitement à l'état
  `review`, non marquées comme traitées, et encore à décider : `information_agent_replies_waiting_review`) et les messages non rattachés à traiter (reçus à l'adresse de réponse
  sans dossier ouvert, table `information_agent_unrouted_messages`). Il liste au plus dix expéditeurs et objets
  par catégorie, jamais le corps d'un message, et renvoie vers `/admin/agent-ia`. Rien à relire, pas d'email.
  Valeurs : `off` (défaut, rien n'est lu ni envoyé), `preview` (les nombres sont lus et rendus dans le compte
  rendu du passage, aucun email), `on`. Ce n'est pas un message de l'agent d'information : il n'écrit jamais à
  l'expéditeur d'un message. Un seul email par jour de Paris (clé d'idempotence de Resend). Le passage échoue
  quand un résumé est dû et que le canal email n'est pas configuré, ou quand un envoi échoue. Supervisé par
  `cron.stale` (27 h, migration `20270103140000`), comme `trial-end-email` et `onboarding-email` : avec un
  interrupteur à `off`, la supervision ne porte que sur le déclenchement.

Les journaux des deux emails sont purgés à 180 jours par `run_data_retention` (cron hebdomadaire),
même quand l'envoi est fermé. Les deux tâches sont dans la liste attendue de `cron.stale`
(`app_private.evaluate_operational_health`) depuis la migration `20261110120200` : `sale-results` à 27 h,
`weekly-digest` à 8 jours (la route passe chaque jour et réussit même sans rien envoyer ; tant que les
interrupteurs sont à `off`, la supervision ne surveille que le déclenchement). Ordre de mise en production et
alerte transitoire à l'ouverture : « Ajouter une tâche supervisée » plus bas.

Les quatre tâches Vercel quotidiennes, le rapprochement Stripe, l'email de fin d'essai, l'email de prise en main et le
résumé des réponses à relire ont un second passage deux heures plus tard : il ne fait rien si la tâche a déjà réussi dans les 20 dernières heures (`catchUpSchedule` de `runMonitoredCron`).
Chaque passage réessaie 3 fois (5 s, 20 s, 60 s) sur une erreur réseau ou 5xx.

## Contrôle quotidien du registre des pièces (lot R2a, 11/11/2026)

`/api/cron/fact-registry-check` (Vercel Cron, 05:28 UTC) appelle `public.sync_fact_registry_alerts()`, sans
paramètre, qui lance le contrôle (lecture seule : la projection n'y est appelée qu'en simulation) page par page,
puis ouvre ou referme une alerte opérationnelle par contrôle. Le rapport ne porte que des comptes et des
identifiants de vente (20 au plus), jamais une valeur. Le résumé gardé dans `operational_job_runs` ne porte que
des comptes et des codes ; une erreur de la base n'y laisse que son étape et son code.

Depuis le lot R2b, la tâche fait d'abord un autre appel, dans sa propre transaction : la **relance planifiée de la
projection** (`public.reproject_fact_registry_drift()`, 30 ventes au plus par passe ; les passes s'enchaînent
tant que la base dit qu'il en reste et que 45 secondes ne sont pas écoulées, chacune dans sa transaction). Le
contrôle tourne ensuite dans tous les cas : si la relance a échoué, la tâche échoue à la fin et son message dit
les deux étapes. Pour une vente du registre
dont la simulation changerait la fiche, elle applique la projection. C'est une écriture de fiche lancée par cette
tâche ;
elle ne fait que réappliquer des décisions humaines déjà acceptées. Elle est **fermée par défaut** et ne s'ouvre
que par une décision du propriétaire (`docs/runbooks/registre-des-pieces-r2b.md`, « Relance planifiée de la
projection »).

| Alerte                                     | Ce qu'elle dit                                                                                                                                                                                                                                                                        | Gravité       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `fact_registry.projection_drift`           | La simulation de projection changerait une vente qui tient ou mémorise un champ, ou dont une pièce est acceptée (rejouée une fois avant d'être signalée)                                                                                                                              | critique      |
| `fact_registry.triggers_not_always`        | Un déclencheur du registre manque, n'est plus en mode `always` ou n'a plus la définition de sa migration, ou une table du registre n'a plus le propriétaire de la projection (remise en état du mode : `supabase/maintenance/20261117100600_restore_fact_registry_trigger_modes.sql`) | critique      |
| `fact_registry.column_mismatch`            | Une colonne tenue diffère de la valeur de son entrée, ou une surface tenue ne porte plus les libellés neutres                                                                                                                                                                         | critique      |
| `fact_registry.registry_label`             | `surface_source = 'fact_registry'` sur une vente dont aucune pièce ne tient la surface                                                                                                                                                                                                | critique      |
| `fact_registry.echo_suspected`             | La valeur d'une pièce, tenue, retirée ou opposée, est ailleurs que dans une colonne tenue : colonne voisine, copie (`properties`, `auction_surfaces`, `judicial_sales`) ou colonne d'un champ libéré                                                                                  | avertissement |
| `fact_registry.internal_column_copied`     | `raw_payload` d'une vente du registre contient la colonne interne                                                                                                                                                                                                                     | avertissement |
| `fact_registry.events_burst`               | Plus de 50 évènements d'écriture directe en 24 heures (annonce qui change, écho écarté) ; les évènements de la projection ne comptent pas                                                                                                                                             | avertissement |
| `fact_registry.echo_suppressed`            | La base a écarté le retour d'une ancienne valeur tenue dans les 48 heures : un chemin de la collecte a échappé à sa garde d'écho. Doit rester à zéro                                                                                                                                  | avertissement |
| `fact_registry.echo_blocked`               | Un champ libéré a retenu une écriture comme un écho il y a moins de 7 jours. Si l'alerte dure, l'annonce dit vraiment cette valeur et la fiche en affiche une ancienne : à relire                                                                                                     | avertissement |
| `fact_registry.stale_listing`              | L'annonce s'est tue sur un champ tenu (valeur d'annonce mémorisée peut-être périmée), ou une surface est encore tenue sur une vente devenue un terrain                                                                                                                                | avertissement |
| `fact_registry.reprojection_enabled`       | La relance planifiée de la projection est ouverte (lot R2b) : la tâche peut écrire des fiches. Reste ouverte tant que le propriétaire ne l'a pas refermée                                                                                                                             | avertissement |
| `fact_registry.final_decisions`            | Au moins une décision définitive (opposition, retrait pour autorisation retirée) sur 48 heures, soit deux passages de la tâche (lot R2c). Pour information : personne ne peut la défaire                                                                                              | avertissement |
| `fact_registry.final_decisions_over_limit` | Sur 48 heures, un auteur a écrit plus de cinq décisions définitives en 24 heures. Depuis le lot R2c les plafonds ne sont plus appliqués (décision du propriétaire) : la fonction de décision ne l'empêche pas, cette alerte est la seule trace d'un usage anormal ou d'un compte volé | critique      |

- **Supervision.** La tâche est dans la liste attendue de `cron.stale` (27 heures, migration `20261117100600`).
  Mise en production sans manipuler de secret : fusionner, laisser Vercel déployer, attendre un passage planifié
  de la tâche (elle répond `skipped: migration_pending`, compté comme un succès), puis appliquer les migrations ;
  le passage du lendemain tombe avant 27 heures. Runbook `docs/runbooks/registre-des-pieces-r2a.md`.
- **Avant la migration.** Le code peut être déployé avant : la fonction est alors absente, la tâche réussit sans
  rien contrôler et le dit (`skipped: migration_pending` dans le journal des exécutions). **Après la migration,
  la réponse doit porter `counts`** : un `skipped` veut alors dire que PostgREST ne voit pas la fonction, et que
  rien n'est contrôlé. Cette tolérance sera retirée au lot R2b.
- **Borne.** 20 000 ventes du registre au plus par passage (40 pages de 500, depuis le lot R2b). Au-delà, le
  rapport est marqué tronqué : la base ne synchronise que les contrôles actifs (aucune alerte n'est refermée par
  un rapport partiel) et la tâche échoue.
- **Tant que rien n'est tenu** (lots R2a et R2b), les contrôles sont à zéro : seuls `triggers_not_always` et
  `registry_label` peuvent se lever, et `reprojection_enabled` si le propriétaire ouvre la relance.

## Plan Vercel Hobby : ordre des tâches et seuil de `cron.stale`

Sur le plan Hobby, un cron tombe à n'importe quel moment de l'heure demandée (jusqu'à 59 minutes de
décalage) : deux tâches de la même heure n'ont aucun ordre garanti. D'où :

- `alert-notifications` passe une heure entière après `smart-alerts` (06:15 puis 07:30 ; rattrapage 08:15
  puis 09:30), car elle envoie ce que `smart-alerts` prépare. Les notifications sont prévues à 07:00 UTC
  (`scheduledForFrequency`) : à 06:30 elles n'étaient pas encore échues et partaient le lendemain, avec
  près de 24 h de retard ; à 07:30 elles sont échues. `sale-reminders` (07:15) passe après
  `sale-change-monitor` (06:45) dont il lit les événements ;
- le seuil de `cron.stale` des quatre tâches quotidiennes est de **27 h** (il était de 30 h). Deux succès
  consécutifs d'une tâche quotidienne sont espacés de 24 h au plus ; si le passage de 06:xx échoue et que
  seul le rattrapage (2 h plus tard) réussit, l'écart monte à 27 h dans le pire cas de décalage Hobby
  (24 h + 3 h). 27 h signale donc un jour manqué 3 h plus tôt qu'avant, et n'est atteint sur un cycle sain
  qu'à la limite du pire cas (dans ce cas l'alerte se referme d'elle-même au succès suivant) ;
- les routes longues déclarent `maxDuration` (300 s : `smart-alerts`, `alert-notifications`,
  `sale-change-monitor`, `data-retention`, `listing-completeness`, `sale-retention`…).

## Ajouter une tâche supervisée : remise à zéro de `cron.stale`

Ajouter une tâche à la liste attendue de `cron.stale` (fonction `app_private.evaluate_operational_health`,
migration) ouvre aussitôt une alerte **critique** : la tâche n'a encore aucun succès enregistré. Le cas de
`sale-reminders` (liste modifiée par `20261028130200`, première exécution le 20/10/2026) a laissé l'alerte
ouverte jusqu'au premier passage de Vercel ; `sale-results` et `weekly-digest` (`20261110120200`) suivent la même
procédure : appeler `/api/cron/sale-results` puis `/api/cron/weekly-digest` avec `CRON_SECRET` juste après la
migration. `billing-reconciliation` (`20261229100000`) passait déjà chaque jour avant d'entrer dans la liste :
l'alerte ne s'ouvre que si son dernier succès a plus de 27 heures ; après un succès (passage de 05:20, rattrapage
de 07:20 ou appel de la route), la détection s'arrête au passage suivant d'`operational-health` et l'alerte se ferme
deux heures plus tard, si aucune autre tâche n'est en retard. Sans clé Stripe, son passage sans effet compte comme
un succès. `trial-end-email`, `onboarding-email` et `replies-review-digest` (`20270103140000`) passaient elles aussi déjà
chaque jour ; à `off`, leur passage sans effet compte de même comme un succès. Une redéfinition de la liste se fait par redéfinition complète gardée par le md5 de `prosrc` (la
migration refuse de s'appliquer si le corps en place n'est pas celui attendu ; voir `20261216100000`), sans jamais
retirer une entrée existante. Procédure :

1. Livrer la route dans une PR antérieure, déjà en ligne, puis la migration. Depuis que Vercel publie la branche
   `production`, un code livré dans la même PR que la migration passe en ligne **après** elle.
2. Juste après la migration, appeler la route une fois avec `Authorization: Bearer $CRON_SECRET` : le succès
   enregistré referme la détection au passage suivant de `operational-health` (30 min).
3. Il n'y a rien à remettre à zéro à la main : l'alerte reste ouverte tant que la détection est active, devient
   inactive (`inactive_since`) quand la tâche a réussi, et se ferme deux heures plus tard
   (`app_private.sync_operational_alert`). Ne pas supprimer la ligne d'`operational_alerts` : l'historique
   (`occurrence_count`, `first_seen_at`) et la notification de fermeture en dépendent. Une tâche qui passe en
   retard alors que l'alerte est déjà ouverte, et qui n'a pas encore été notifiée (`notification_members` :
   toutes les tâches notifiées depuis la réouverture, le dernier rappel de 24 h ou le dernier changement de
   gravité), envoie une aggravation (`escalated`, `20261216100000`). Une tâche déjà notifiée qui revient en
   retard, ou deux tâches qui alternent, ne renotifient pas : au plus 17 aggravations entre deux
   remplacements de cet ensemble (réouverture, rappel de 24 h, changement de gravité).
4. Le test pgTAP 599 vérifie cette fermeture spontanée pour `sale-reminders`.

Pour une tâche réellement arrêtée, voir `docs/operations-phase-3.md` (`cron.stale`).

## Tâches volontairement manuelles

| Tâche                             | Déclenchement                                                             | Raison                                                                                                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Demandes de l'agent d'information | Bouton « Valider et envoyer » de l'admin, fiche par fiche, après l'aperçu | Règle du propriétaire : aucun envoi ni relance automatique (voir `docs/runbooks/information-agent.md`, verrouillé par `information-agent-no-automatic-send.test.ts`).                            |
| Annuaire des avocats (CNB)        | Appel manuel de `/api/cron/cnb-lawyer-directory` avec `CRON_SECRET`       | Décision antérieure : aucune planification concurrente de la collecte (voir `check-manual-data-collection.mjs`) ; le test pgTAP 382 impose qu'elle ne soit pas supervisée comme cron périodique. |

## Tâches de base de données uniquement (`pg_cron`)

| Tâche                                     | Horaire (UTC)        | Rôle                                                                               |
| ----------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| `immojudis-operational-history-retention` | tous les jours 03:35 | Purge de `cron.job_run_details` (30 jours) et de `operational_job_runs` (90 jours) |
| `immojudis-licitor-resume`                | désactivée           | Ancienne reprise de l'ingestion Licitor, remplacée (voir ci-dessous)               |

L'historique des adjudications Licitor est collecté automatiquement depuis le 12/10/2026 (décision
du propriétaire), sans cron supplémentaire : après chaque passage de la file d'enrichissement, le
lanceur planifié (`autonomous_runner`) exécute un « tick » borné du collecteur
(`src.sources.licitor_history_refresh` : au plus 100 requêtes, 2 s entre deux, robots.txt respecté,
rôle `licitor_collector` posé par `set local role` dans chaque transaction, jamais au niveau de la
session : le pooler en mode transaction transmettrait le rôle à d'autres clients, incident du
12/10/2026), puis atteste les nouveaux lots par la porte structurelle des statistiques
(`app_private.attest_licitor_reported_candidates`). La campagne mensuelle (36 mois, 90 derniers jours
relus) est créée au premier tick du mois. Son code de sortie est noté dans `auction_runs.summary`
(`licitor_history_exit_code`).

Les positions des ventes à venir qui ont une adresse mais seulement le centre de leur commune (ou aucun point) sont
corrigées le 28/10/2026 de la même façon, sans planification nouvelle : après chaque passage de la file
d'enrichissement, le lanceur planifié exécute `src.address_positions` (au plus 500 ventes par passage, un envoi CSV au
géocodage en masse de la Géoplateforme par lot de 250 adresses, 6 minutes au plus). Le verrou des écritures du
catalogue n'est PAS tenu pendant les appels à la BAN : il est pris (2 minutes d'attente au plus) seulement pour écrire
chaque lot de 250 qui vient de répondre, une ligne par point de sauvegarde (une ligne en échec n'annule pas les
autres, `failed` dans le compte rendu). Le passage ne tourne pas quand la file d'enrichissement a échoué. Les règles d'acceptation sont celles de `geocode_sale` ; le passage n'écrit que les
coordonnées, les drapeaux de position et les clés `geo_precision`, `geocode` et `commune` de `raw_payload`. Son code
de sortie est noté dans `auction_runs.summary` (`address_positions_exit_code`) ; `ADDRESS_POSITIONS_ENABLED=false`
le suspend.

La recherche du DPE des ventes à venir dans la base publique de l'ADEME (`src.dpe`) suit le même chemin, sans
planification nouvelle. Elle est **allumée par défaut** sur GitHub : la variable de dépôt `DPE_ENRICH_ENABLED=false` l'arrête
sans commit. Un passage lit au plus 10 ventes à l'adresse précise (l'audience la plus proche
d'abord), avec 2 secondes entre deux appels, en une minute environ ; au plus 17 passages par jour, donc 187 appels au plus (170 ventes, et
un contrôle du jeu de données par passage). Une vente est relue quand son adresse, sa surface ou son type change, sinon après 90 jours (diagnostic retenu) ou 14 jours (rien de sûr). Une panne est retentée
après 6 heures ; un 429 suspend tous les appels pendant le délai demandé (entre une heure et un jour, dans
`app_private.dpe_search_pause`) ; un jeu déplacé, modifié, figé depuis plus de 30 jours ou qui ignore le filtre de distance
arrête le passage sans rien écrire. Il ne prend pas le verrou des écritures du
catalogue. Son code de sortie est noté dans `auction_runs.summary` (`dpe_search_exit_code`).

Éteindre la recherche ne masque pas les diagnostics déjà retenus : ils disparaissent seuls après 120 jours sans recherche
aboutie. Pour les masquer tout de suite, sans redéploiement, en une commande à faire exécuter par le propriétaire :
`update public.auction_sale_dpe set rule_version = 'masque', next_check_at = now();`. La vue ne rend plus rien ; chaque
vente retrouve une ligne de la version en cours à sa prochaine recherche.

La référence cadastrale des ventes à venir, lue dans le texte déjà enregistré de leurs pièces
(`src.document_parcels_pass`), suit le même chemin : au plus 200 ventes et sept minutes par passage, dont 150 ventes lues
par Claude Haiku par jour, dans le budget quotidien des appels, sans téléchargement et sans le verrou des écritures du catalogue. Elle est **allumée par défaut** : la variable
de dépôt `DOCUMENT_PARCELS_ENABLED=false` l'arrête sans commit. Une vente est relue quand le texte de ses pièces, sa commune,
ses lots ou la version de lecture changent. Son code de sortie est noté dans `auction_runs.summary`
(`document_parcels_exit_code`). Essai à blanc, ouverture et fermeture : `services/data-pipeline/README.md`, « Référence
cadastrale lue dans les pièces ».

Les constats lus dans les mêmes pièces (`src.document_findings_pass`) viennent juste après, avec les mêmes règles : au plus 200
ventes et onze minutes par passage, dont 150 ventes lues par Claude Haiku par jour, plusieurs appels par vente. Ils sont **éteints par
défaut** : la variable de dépôt `DOCUMENT_FINDINGS_ENABLED=true` les allume sans commit. Code de sortie :
`document_findings_exit_code`. À la fin du passage, les risques et la note des ventes dont les constats ont changé sont réécrits,
sous le verrou des écritures du catalogue, pris vente par vente. Lecture de tout le catalogue à l'ouverture : option
`findings_opening` du workflow, à la main. Mode d'emploi : `services/data-pipeline/README.md`, « Constats lus dans les pièces ».

## Dossiers du terrain préparés à l'avance

`/api/cron/sale-land-reports` déclenche le workflow `sale-land-reports.yml` (Géorisques refuse les appels de Vercel), qui
exécute `src/jobs/sale-land-report-runner.ts` et range un dossier par vente dans `auction_sale_land_reports`.

- **Ordre** : ventes débloquées ou suivies, puis jamais préparées ou modifiées, puis pannes à reprendre, puis dossiers de
  plus de 30 jours ; l'audience la plus proche d'abord.
- **Limites** : 100 dossiers par 24 heures glissantes, ceux ouverts par un compte compris ; 4 appels par seconde, tous
  services confondus ; aucun dossier ne démarre après 25 minutes ; une seule passe à la fois (bail `sale-land-reports`).
- **Un service répond 429** : la passe s'arrête, le dossier en cours n'est pas gardé. Elle n'échoue que si aucun dossier
  n'a été préparé. Si seule la BD TOPO répond 429, le dossier est gardé sans ses bâtiments et la passe n'échoue pas.
- **Géorisques en panne** (point de contrôle muet, ou trois dossiers de suite sans risque lisible) : il n'est plus appelé,
  l'urbanisme continue, les risques restent « non vérifiés » et sont repris seuls aux passes suivantes. La passe réussit.
- **Cadastre ou urbanisme en panne** sur trois dossiers de suite : la passe échoue. Une lecture incomplète est reprise
  après 1, 2, 4, puis 7 jours, et n'efface jamais ce qui avait été lu à la même adresse.
- **Bâtiments** (BD TOPO de l'IGN) : lus avec chaque dossier, puis en fin de passe pour les dossiers gardés sans eux : un
  appel par vente, hors des 100 dossiers, même après le plafond quotidien. Une panne n'efface rien et ne fait pas échouer
  la passe ; trois pannes du service de suite (réseau, 5xx, 429) arrêtent cette seule boucle. Une réponse refusée,
  illisible ou coupée pour une vente est comptée (`failed`) sans arrêter les suivantes ; vingt refus sans
  une seule lecture réussie arrêtent la boucle. `buildings.stoppedBy` dit pourquoi (`outages`, `refusals`).
- **Référence lue dans une pièce** (vue `auction_sale_document_parcel_refs`) : nouvelle ou changée, elle fait comparer la
  vente ; son dossier n'est refait que si l'annonce ne la citait pas déjà. Le texte d'une pièce change : l'ancienne
  référence reste servie jusqu'au prochain passage de `src.document_parcels_pass`, qui la corrige ou la retire.
- **Couper sans livraison** : variable de dépôt GitHub `SALE_LAND_REPORTS_ENABLED=false` ; la passe suivante rend
  `skipped: "off"`. Les dossiers déjà gardés restent affichés.

Le résumé d'une passe (`operational_job_runs.summary`, tâche `sale-land-reports`) ne porte que des codes et des comptes :
`pending`, `prepared`, `complete`, `unchanged`, `left`, `failures`, `buildings`, `documentParcels`, `listedAreaDoubts`, `calls`,
`risksSkipped`, `stoppedBy`. `documentParcels` contrôle la lecture des pièces : parcelles au cadastre (`found`) ou non
(`absent`), ventes dont la contenance écrite concorde (`areaMatches`) ou non (`areaDiffers`). `listedAreaDoubts` compte les résumés
écrits « à confirmer » parce que le terrain annoncé contredit la parcelle d'une pièce.
Supervisé par `cron.stale` (27 h, migration `20270106000300`, appliquée après une première passe réussie).

## Workflows GitHub Actions

| Workflow                                                      | Déclencheur                                                                                                                                                                                                                                                                                | Supervision                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Immojudis Data Pipeline (`data-pipeline.yml`)                 | aucun horaire GitHub : la base fixe les échéances (`claim_autonomous_pipeline_run`) et l'application déclenche le workflow à chaque passage d'`operational-health` (toutes les 30 min), une fois par voie (collectes, file d'enrichissement, chacune son groupe de concurrence) ; + manuel | alertes `pipeline.source.*`, `pipeline.import.unhealthy`                                                                             |
| Recompute des ventes existantes                               | manuel                                                                                                                                                                                                                                                                                     | verrou `immojudis-recompute` + verrou en base                                                                                        |
| DVF import                                                    | **manuel** (`workflow_dispatch`, aucun planning)                                                                                                                                                                                                                                           | alerte `dvf.freshness` (donnée de plus de 220 jours)                                                                                 |
| Information Agent Evidence (`information-agent-evidence.yml`) | déclenché par `/api/cron/information-agent-inbound` (toutes les 2 min) dès qu'une analyse attend, au plus une fois par tranche de 10 min, sur `main` ; horaire GitHub de 30 min gardé en filet + manuel                                                                                    | analyse des pièces jointes privées de l'agent (OCR), lecture seule                                                                   |
| Sale flood risk (`sale-flood-risk.yml`)                       | déclenché par `/api/cron/sale-flood-risk` + manuel                                                                                                                                                                                                                                         | observation du risque d'inondation depuis GitHub Actions ; `cron.stale` (5 h) ; voir `docs/runbooks/georisques-pannes-inondation.md` |
| Sale land reports (`sale-land-reports.yml`)                   | déclenché par `/api/cron/sale-land-reports` + manuel                                                                                                                                                                                                                                       | préparation des dossiers du terrain ; passes sous `sale-land-reports`, déclenchements sous `sale-land-reports-dispatch`              |
| Production smoke (`production-smoke.yml`)                     | planifié `*/30` (en pratique toutes les 2 à 6 h) + manuel                                                                                                                                                                                                                                  | échec du workflow ; voir `docs/operations/supervision-externe.md`                                                                    |
| Immojudis Operational Alert                                   | déclenché par l'application                                                                                                                                                                                                                                                                | échec = incident ouvert ou aggravé ; avertissement = rappel ; vert = résolution                                                      |
| Entraînement du modèle de valorisation                        | manuel                                                                                                                                                                                                                                                                                     | rapport JSON + tableau de synthèse                                                                                                   |
| Apply Supabase Migrations                                     | manuel depuis `main`                                                                                                                                                                                                                                                                       | refuse si le CI du commit n'est pas vert ; contrôle de dérive ; puis avance `production`                                             |
| Release Production (`release-production.yml`)                 | `push` sur `main` + tous les jours 07:10 UTC (passage quotidien : contrôle des migrations en attente et des index, rattrapage de `production`) + manuel                                                                                                                                    | rouge = migration en attente, index manquant ou base illisible : la branche `production` n'avance pas                                |
| Pipeline tests, clock +60 days (`pipeline-clock-offset.yml`)  | lundi 05:17 UTC + manuel                                                                                                                                                                                                                                                                   | échec du workflow (informatif : détecte les dates écrites en dur dans les tests du pipeline, sans base ni secret)                    |
| CodeQL (`codeql.yml`)                                         | pull requests, `push` sur `main` + lundi 03:25 UTC                                                                                                                                                                                                                                         | alertes d'analyse de code de GitHub                                                                                                  |

### Analyse des réponses de l'agent : déclenchement à la réception (10/11/2026)

Les horaires GitHub n'étant pas tenus (4 à 11 heures entre deux passages observés pour
`information-agent-evidence.yml`), la passe des réponses (`/api/cron/information-agent-inbound`, toutes les
2 minutes) déclenche elle-même le workflow par `workflow_dispatch` (module
`src/lib/information-agent-evidence-dispatch.server.ts`) :

- seulement si une analyse est prenable par le worker (mêmes conditions que
  `claim_information_agent_evidence_extractions` : moins de 3 essais, échéance passée, en file ou en échec, ou en
  cours mais abandonnée depuis 45 minutes) ;
- au plus une fois par tranche de 10 minutes alignée sur l'horloge, tenue en base par le limiteur global
  (`consume_ip_rate_limit`, compteur `global.information-agent.evidence-dispatch`). Deux déclenchements de part et
  d'autre d'une limite de tranche peuvent être séparés de 2 minutes seulement ; le plafond reste de 6 par heure ;
- disjoncteur : au plus 24 déclenchements par jour (UTC, compteur
  `global.information-agent.evidence-dispatch.daily`). Le plafond de 3 essais d'une analyse n'augmente qu'à sa
  prise en charge par le worker : un workflow qui échoue avant (installation, secret) la laisserait prenable ;
- quand la plus ancienne analyse prenable attend depuis plus de 2 heures, plus aucun déclenchement : la passe
  rend le statut `stalled` (avec l'attente en minutes) dans son résumé, et seul l'horaire GitHub continue ;
- un jeton absent n'est tracé qu'une fois par tranche de 10 minutes (statut `token_missing`) ;
- toujours sur `main` (le workflow refuse toute autre branche), avec le jeton du pipeline (`GITHUB_SCROLL_TOKEN` ou
  ses équivalents), sans nouveau secret ;
- un échec (jeton absent, refus de GitHub, coupure, base indisponible) ne fait jamais échouer la passe : il est
  rendu dans le résumé de l'exécution (`evidenceDispatch`, ou dans le message d'erreur quand la passe échoue)
  et tracé avec son étape ou son statut HTTP seulement.
  L'horaire GitHub de 30 minutes reste le filet.

Délai visé entre la réception et l'analyse : quelques minutes (passe des réponses, puis démarrage du workflow).
