# Alerte `billing.reconciliation.mismatch` (critique)

**En une phrase** : le contrôle quotidien a trouvé au moins un client dont l'état chez Stripe ne correspond pas à
son accès sur Immojudis. Le contrôle ne corrige rien : chaque écart demande une décision.

Dans l'administration, l'alerte s'affiche « Écart entre Stripe et les abonnements » (bloc « Alertes ouvertes »),
avec un lien vers Comptes › Clients. **Cet écran n'affiche pas les écarts** : ils se lisent comme indiqué
ci-dessous.

Public : le propriétaire. Le développeur intervient pour tout ce qui touche au code, aux variables Stripe et aux
données.

Lexique : « Price » = le tarif Stripe (identifiant `price_…`) ; « UUID » = l'identifiant d'un compte du site.

## Ce que fait le contrôle

- Tâche `billing-reconciliation` (`/api/cron/billing-reconciliation`), une fois par jour entre 05:00 et 06:00 UTC
  (Vercel Cron ne tient pas la minute). Un passage de rattrapage, entre 07:00 et 08:00 UTC, ne refait le contrôle
  que si le premier a échoué : après un premier passage réussi, il ne lit rien, n'écrit rien et ne compte pas
  comme un contrôle.
- Lecture seule : il lit les abonnements Stripe et les droits en base (`user_subscriptions`), les sessions
  d'achat à l'unité payées il y a 2 heures à 35 jours, et les achats déduits d'un premier mois puis remboursés
  ou contestés depuis moins de 8 jours. Pour un client prélevé sans accès, il lit aussi l'état de ses paiements
  (remboursement, litige). Il lit aussi les factures ouvertes (retenues pour un litige, ou relancées
  automatiquement par Stripe). Il relit chez Stripe (50 relectures au plus par passage) le litige d'un abonnement
  dont les prélèvements sont suspendus et celui des achats à l'unité contestés en base. Il lit enfin les remboursements échoués depuis moins de
  8 jours (événements `refund.failed` de Stripe), et, en base, les emails de confirmation de commande toujours pas
  envoyés avec certitude un jour après la commande (`commercial_confirmation_deliveries`).
- Lecture témoin : il demande à Stripe une ligne de trois listes (PaymentIntents avec leur charge, charges,
  litiges), pour vérifier que la clé a ces trois droits (`paymentRead` du résumé, requête de l'étape 4).
- Le webhook relance ce même contrôle dès qu'il reçoit `refund.failed`, sans attendre le passage du lendemain.
- Un seul écart non attendu suffit à ouvrir l'alerte. Elle part au passage suivant de la santé opérationnelle
  (moins de 30 minutes après).
- Deux écarts sont attendus : `manual_grant_override` et `stripe_collection_paused_dispute_open`. Ils n'ouvrent
  pas l'alerte et n'y figurent pas. Le journal du contrôle les compte par type (`expectedKinds`, requête de
  l'étape 4).
- Sans clé Stripe, le contrôle ne fait rien et n'alerte pas (son journal porte
  `skipped: "stripe_not_configured"`). **Avant l'ouverture des paiements**, c'est le cas attendu tant que Stripe
  n'est pas configuré en production. Avec la clé mais sans Price de l'offre Analyse, il tourne : chaque
  abonnement vivant sort en `unknown_price`.
- Le contrôle lui-même est surveillé par l'alerte des tâches planifiées en retard (`cron.stale`, migration
  `20261229100000`) : sans passage réussi depuis 27 heures (échecs, ou tâche que Vercel ne lance plus), elle
  s'ouvre en critique et nomme `billing-reconciliation`. Lire alors ses derniers passages (requête de l'étape 4).
  Sans clé Stripe, le passage sans effet compte comme un succès : rien ne s'ouvre.

## Gravité et délai de réaction

L'alerte est toujours « critique ». La gravité réelle dépend du type d'écart : voir « Que faire, type par type ».
Si plusieurs types sont présents, traiter d'abord le plus urgent.

Notifications de l'alerte (migration `20261229100100`), au plus une par passage du contrôle. Le webhook ou le workflow
GitHub les reçoit toutes ; par email, l'ouverture et l'aggravation partent tout de suite, le reste est dans le résumé du
matin (`docs/operations/planification.md`, « Emails d'alerte ») :

- ouverture (`opened`) au premier écart non attendu ;
- aggravation (`escalated`) quand un contrôle trouve un écart qui n'a pas encore été notifié depuis l'ouverture ou le
  dernier rappel. Un écart est reconnu à son type et à son objet Stripe (ou à son compte), par une empreinte :
  l'alerte ne garde aucun identifiant en clair dans cette liste. Un écart déjà notifié qui disparaît puis revient
  ne renotifie pas avant le rappel de 24 heures suivant ;
- rappel (`updated`), au plus une fois toutes les 24 heures tant que l'alerte reste ouverte,
  souvent un jour sur deux (le contrôle passe une fois par jour) ;
- fermeture (`resolved`) après deux contrôles sans écart, à au moins 2 heures d'intervalle (« Fin de l'incident »).

Un écart qui dure (`sale_unlock_deducted_then_refunded`, jusqu'à 8 jours) garde l'alerte ouverte, mais un écart
apparu ensuite envoie une aggravation (`escalated`). Tant qu'elle est ouverte, relire `kinds` et `sample` à chaque
notification (requête de l'étape 1). Deux limites :

- au-delà de 500 écarts dans un contrôle, seuls les 500 premiers (rangés dans l'ordre binaire, donc par type
  d'écart) sont suivis : un nouvel écart peut ne pas renotifier, et un ancien peut renotifier quand d'autres
  disparaissent ;
- au-delà de 10 écarts, `sample` ne montre pas forcément le nouvel écart : demander la liste complète au
  développeur (étape 3).

## Lire les écarts (propriétaire, lecture seule)

1. Dans l'éditeur SQL de Supabase :

   ```sql
   select first_seen_at, last_seen_at, details
   from public.operational_alerts
   where alert_key = 'billing.reconciliation.mismatch';
   ```

   Dans `details` :
   - `discrepancy_count` : nombre d'écarts non attendus ;
   - `kinds` : nombre d'écarts non attendus par type ;
   - `sample` : les 10 premiers écarts non attendus, avec leur type (`kind`), l'abonnement Stripe (`subscription`, `sub_…`) ou
     la session d'achat (`session`, `cs_…`) ou le remboursement (`refund`, `re_…`), et l'identifiant du compte (`user`). C'est la clé réservée aux
     identifiants : elle se lit ici **tant que l'alerte est ouverte** et disparaît à sa fermeture (« Incident
     résolu »), avec l'ensemble des écarts notifiés. Elle est aussi effacée 90 jours après le dernier passage
     du contrôle quand celui-ci ne tourne plus, même si l'alerte est encore ouverte. 90 jours après la
     fermeture, tout le détail est vidé ; la ligne de l'alerte reste ;
   - `truncated` : vrai si une liste Stripe dépassait la limite de lecture (plus de 5 000 abonnements, sessions ou
     factures ouvertes), ou si plus de 50 litiges étaient à relire ;
   - `truncated_details` : vrai si le détail était trop gros pour être gardé ; seul le nombre reste.

   Ces identifiants restent dans Supabase et Stripe : ne pas les recopier ailleurs.

2. L'email d'alerte (quand le canal email d'exploitation est configuré) et le webhook d'alerte portent le détail
   **sans `sample`** : nombres et types d'écarts, jamais d'identifiant. L'email le coupe à 4 000 caractères. Les
   écarts eux-mêmes se lisent par la requête de l'étape 1.
3. Plus de 10 écarts, ou `truncated_details` vrai : demander la liste complète au développeur, qui la relit par le
   rapprochement en lecture seule de l'administration (`/api/admin/billing-reconciliation`) ; aucun écran ne
   l'affiche, et le journal de la tâche ne porte aucun identifiant.
4. Derniers passages du contrôle (le résumé ne porte aucun identifiant ; `expectedKinds` compte les écarts
   attendus, `disputeReadFailures` les relectures de litiges en échec chez Stripe, `paymentRead` donne l'issue de la
   lecture témoin, voir `stripe_payment_read_refused`) :

   ```sql
   select status, started_at, error_message, summary
   from public.operational_job_runs
   where job_name = 'billing-reconciliation'
   order by started_at desc
   limit 7;
   ```

Pour comparer un compte avec Stripe, cette requête donne son état en base, sans donnée personnelle :

```sql
select plan_code, status, current_period_end, stripe_customer_id, stripe_subscription_id
from public.user_subscriptions
where user_id = '<identifiant du compte>';
```

Dans Stripe, l'abonnement se retrouve par son identifiant (`sub_…`) : Clients → le client → Abonnement.

## Que faire, type par type

### `stripe_access_database_closed` : Stripe donne l'accès, la base non

À regarder dans la journée : le client paie peut-être sans accès.

1. Ouvrir l'abonnement dans Stripe et lire son statut.
2. **Statut « past_due » (impayé)** : un impayé de plus de 7 jours n'est plus signalé. La base coupe l'accès
   7 jours après le premier échec de paiement (délai de grâce des CGV), alors que Stripe continue ses relances.
   S'il apparaît ici, l'impayé a moins de 7 jours : le client devrait encore avoir accès.
   1. Chercher dans Stripe → Développeurs → Webhooks un événement de cet abonnement en échec. S'il est en échec,
      le renvoyer une fois.
   2. À la main seulement en attendant la correction : la fin de période à saisir est le début de la période
      impayée plus 7 jours, **jamais la fin de période de Stripe** (elle donnerait un mois d'accès sans paiement).
      Prévenir le développeur.
3. **Statut actif ou en essai chez Stripe** : le client paie sans accès.
   1. Chercher dans Stripe → Développeurs → Webhooks un événement de cet abonnement en échec
      (`stripe-webhook-unhealthy.md`). S'il est en échec, le renvoyer une fois.
   2. Avant de rétablir l'accès, vérifier dans Stripe qu'aucun paiement de ce compte n'est remboursé ni perdu en
      litige. S'il y en a un : résilier l'abonnement, ne pas rouvrir l'accès.
   3. Si rien n'est en échec, ou en attendant la correction : rétablir l'accès Analyse à la main, avec la fin de
      période de Stripe (`stripe-webhook-unhealthy.md`, « Remise en état », geste 3), puis prévenir le
      développeur.

   En général, un paiement remboursé, perdu en litige ou contesté n'arrive pas ici : le contrôle le signale à
   part. Devant `stripe_active_after_payment_reversal`, résilier l'abonnement chez Stripe et ne jamais rouvrir
   l'accès. Devant `stripe_active_payment_disputed`, suivre sa section : Stripe prélève pendant un litige.

### `stripe_active_after_payment_reversal` : Stripe facture encore, ou garde l'abonnement suspendu, après un remboursement ou un litige perdu

À regarder dans la journée : le client risque d'être prélevé à nouveau. Un paiement de ce client a été remboursé ou
perdu en litige. La base a coupé l'accès exprès, mais la résiliation de l'abonnement chez Stripe n'est pas passée :
Stripe prélève encore, ou garde l'abonnement suspendu pour le litige perdu (la suspension ne remplace pas la
résiliation : ne pas la lever).

1. Vérifier dans Stripe que le paiement remboursé ou perdu appartient bien à cet abonnement (Clients → le client
   → Paiements). Sinon, passer au développeur avant de résilier.
2. Résilier l'abonnement dans Stripe : Clients → le client → Abonnement → Annuler l'abonnement →
   **immédiatement**. Ne pas cocher de remboursement dans cette boîte : le paiement est déjà remboursé ou repris
   par le litige.
3. **Ne jamais rouvrir l'accès à la main** : le client garderait l'accès et l'argent.
4. Prévenir le développeur : la résiliation automatique a échoué.

### Contestation d'un paiement de l'abonnement : ce qui doit se passer

Quand la banque signale la contestation d'un paiement de l'abonnement (demande d'information comprise), le webhook
coupe l'accès, puis **suspend les prélèvements** chez Stripe : encaissement suspendu (« annuler les factures »,
sans date de reprise), métadonnée `immojudis_dispute_pause` sur l'abonnement. Il **retient les relances** des
factures ouvertes et des brouillons : collecte automatique désactivée, métadonnée `immojudis_dispute_hold` sur la
facture. Pendant la suspension, Stripe ne prélève rien (supposé, S1, S3, S4 ; à confirmer par la recette 9c et 9e
de `ouverture-paiements.md`).

Le litige ne touche que l'abonnement que le paiement contesté a réglé. Si la ligne du compte porte un autre
abonnement, celui-ci garde son accès et ses prélèvements, que le litige soit ouvert, gagné ou perdu ; l'ancien, s'il
vit encore chez Stripe, est suspendu, repris ou résilié à sa place. Abonnement du paiement introuvable chez Stripe :
le litige vaut pour tout le compte, donc pour l'abonnement de la ligne.

- **Litige gagné** (ou demande d'information close sans contestation) : la suspension est levée, les relances des
  factures **ouvertes** retenues reprennent (sauf si le client a résilié entre-temps), puis l'accès revient. Ce qui
  n'a pas été prélevé pendant la suspension n'est pas rattrapé. Si un autre litige de cet abonnement est encore
  ouvert, rien n'est levé.
- **Litige perdu** : l'abonnement est résilié. Les factures retenues restent sans relance (supposé, S12 ; à
  confirmer par la recette 9g) : le mois impayé n'est plus réclamé. Les classer « irrécouvrables » dans Stripe se
  fait à la main, après avis du comptable.
- **Brouillon retenu** : un brouillon de facture retenu à l'ouverture correspond à une période passée en
  suspension. Il reste retenu à la reprise et n'est jamais prélevé (supposé, S3 ; à confirmer par la recette 9l) :
  ce n'est pas une anomalie, il n'y a rien à faire. Ne jamais le finaliser à la main.

Le repère `immojudis_dispute_pause` peut porter un litige déjà clos : quand la suspension est reposée parce qu'un
autre litige de l'abonnement est ouvert, elle garde l'ancien identifiant. Seuls comptent la présence du repère et
l'existence d'un litige ouvert sur cet abonnement.

Pour un compte, l'état de ses paiements en base (sans donnée personnelle) :

```sql
select payment_intent_id, state, last_event_created, stripe_subscription_id
from public.stripe_payment_lifecycle
where user_id = '<identifiant du compte>';
```

`disputed` = litige ouvert en base. `stripe_subscription_id` = abonnement que le paiement a réglé ; vide, l'état vaut
pour tout le compte. Dans Stripe, le litige se retrouve par le paiement (`pi_…`) : Paiements → le
paiement → Litige.

### `stripe_collection_paused_dispute_open` : prélèvements suspendus pendant un litige ouvert (écart attendu)

N'ouvre pas l'alerte : il est seulement compté dans le journal du contrôle (`expectedKinds`, requête de
l'étape 4). C'est l'état voulu pendant une contestation : l'abonnement porte la suspension avec son repère, un
litige du compte est ouvert en base **et confirmé ouvert chez Stripe** (relu à chaque contrôle), la ligne du compte
est en pause.

Côté rapprochement, rien à faire. Côté litige : répondre au litige dans Stripe (Paiements → le paiement → Litige)
avant son échéance, sinon il est perdu. Le litige gagné lève la suspension et rouvre l'accès ; le litige perdu
résilie l'abonnement. Si une de ces conditions manque, l'écart devient `stripe_dispute_pause_unconfirmed` et ouvre
l'alerte.

### `stripe_dispute_pause_unconfirmed` : prélèvements suspendus pour un litige, sans litige ouvert confirmé

Dans la journée : le client est privé d'accès alors que le litige est peut-être clos. Le détail donne la cause :

- **« Aucun litige ouvert en base »** : la clôture a été enregistrée, mais la suspension n'a pas été levée
  (événement de clôture en échec), ou elle a été reposée à la main avec le repère.
- **« Aucun litige ouvert en base, et un litige perdu sur le compte »** : le litige de cette suspension a peut-être
  été perdu. Vérifier son issue dans Stripe (Paiements → le paiement → Litige). **Perdu** : suivre l'étape 3
  ci-dessous. **Gagné** : renvoyer
  l'événement `charge.dispute.closed` (étape 1).
- **« Litige clos chez Stripe, clôture non reçue »** : l'événement `charge.dispute.closed` est en échec ou n'est
  jamais arrivé.
- **« Litige non confirmé chez Stripe »** : la relecture du litige a échoué (`disputeReadFailures` du résumé,
  requête de l'étape 4), le plafond de 50 relectures a été atteint (`truncated` vrai), Stripe a rendu un statut
  inconnu ou une liste incomplète, ou aucun litige pour ce paiement. Vérifier l'état du litige dans Stripe.
- **« La ligne n'est pas en pause »**, ou **« Base : aucune ligne »** : au développeur.

Que faire :

1. Chercher l'événement `charge.dispute.closed` du paiement dans Stripe → Développeurs → Webhooks. S'il est en
   échec ou n'a jamais été livré, le renvoyer une fois : il applique l'issue du litige, levée de la suspension et
   réouverture de l'accès si le litige est gagné, résiliation s'il est perdu. Il n'agit que sur l'abonnement que le
   paiement contesté a réglé.
2. Litige encore ouvert chez Stripe (le contrôle n'a pas pu le relire) : ne rien faire et regarder le contrôle du
   lendemain. **Même cause « non confirmé » deux contrôles de suite** : au développeur, avec l'heure du passage
   (`started_at`, requête de l'étape 4). Il lit dans les journaux Vercel la ligne
   `[billing] reconciliation: Stripe dispute read failed` de ce passage (type et code de l'erreur Stripe ; par
   exemple un droit de lecture des litiges manquant sur la clé, `ouverture-paiements.md`, § 0).
3. Litige clos et **perdu** : l'abonnement à résilier est celui que ce paiement a réglé, pas forcément celui qui est
   suspendu. Renvoyer l'événement de clôture s'il est en échec, puis lire l'abonnement du paiement : dans Stripe,
   Paiements → le paiement → sa facture → son abonnement, ou `stripe_subscription_id` dans la requête ci-dessus.
   - **C'est l'abonnement suspendu**, ou le paiement n'a réglé aucun abonnement : l'abonnement suspendu doit être
     résilié, ne pas lever la suspension. S'il ne l'est pas alors que l'événement est traité, au développeur.
   - **C'est un autre abonnement** : **ne pas résilier** l'abonnement suspendu, que ce litige ne concerne pas. Aucun
     litige ouvert sur lui : procédure « Lever la suspension à la main » ci-dessous. Vérifier que l'autre abonnement
     est bien résilié ; sinon, au développeur.
4. Litige clos et **gagné**, événement déjà traité, aucun autre litige ouvert sur l'abonnement suspendu (requête
   ci-dessus) : procédure « Lever la suspension à la main » ci-dessous.

### `stripe_dispute_pause_misconfigured` : suspension d'un litige modifiée à la main

Dans la journée. La suspension porte le repère d'un litige, mais elle n'est plus telle que le code la pose (comportement
« annuler les factures », sans date de reprise). Le détail dit ce qui a changé, et le geste :

- **date de reprise** (`resumes_at`) : à cette date, Stripe reprendrait les prélèvements, même si la contestation
  est encore en cours. Retirer la date de reprise (Abonnement → suspension de l'encaissement → modifier, « sans
  date de reprise »), sans lever la suspension ;
- **comportement autre que « annuler les factures »** (« garder en brouillon », « marquer irrécouvrable ») : les
  échéances de la suspension ne seraient pas annulées. Remettre le comportement **« annuler les factures »**, sans
  lever la suspension.

Libellés à vérifier dans le tableau de bord. Peut-on retirer la seule date de reprise sans lever la suspension ?
(supposé, S16 ; à confirmer par la recette 9j). Si le tableau de bord ne le permet pas, ne rien lever : au
développeur. Si le litige est clos, suivre plutôt la section précédente.

### `stripe_collection_paused_manually` : prélèvements suspendus à la main

Dans la journée : l'accès du client est coupé tant que la suspension dure. La suspension ne porte pas de repère de
litige : elle a été posée dans le tableau de bord Stripe. Le code ne la lève jamais, même à la clôture d'un litige
gagné, et ne relâche alors aucune facture retenue. Si elle a une date de reprise, le détail la donne.

1. Vérifier qu'aucun litige n'est ouvert sur le compte (requête plus haut, et Stripe → Paiements).
2. **Aucun litige** : décider avec le propriétaire. Lever la suspension (l'accès revient par le webhook ; supposé,
   S6) ou résilier l'abonnement. Ne jamais la laisser sans décision.
3. **Litige ouvert** : la faire entrer dans le circuit du code, par la procédure « Poser la suspension à la main »
   ci-dessous : repère `immojudis_dispute_pause` = identifiant du litige (`dp_…`), comportement « annuler les
   factures », aucune date de reprise, factures ouvertes et brouillons à collecte automatique active retenus. L'écart
   devient alors attendu
   (`stripe_collection_paused_dispute_open`) ; le code lèvera la suspension à la clôture gagnée et résiliera
   l'abonnement à la perte. Vérifier d'abord que le paiement contesté a réglé cet abonnement (étape 3 de la section
   `stripe_dispute_pause_unconfirmed`) : le litige d'un autre abonnement ne le concerne pas, suivre alors le point 2.

### `stripe_invoice_held_without_suspension` : facture retenue pour un litige, abonnement non suspendu

Dans la journée : un mois impayé avant le litige n'est plus relancé. Une facture **ouverte** porte le repère
`immojudis_dispute_hold`, avec la collecte automatique désactivée, alors que son abonnement vit sans suspension et
sans résiliation programmée. Les relances auraient dû reprendre à la clôture du litige gagné, ou la suspension a
été levée à la main pendant le litige. Une facture retenue d'un abonnement suspendu, en résiliation programmée ou
terminé n'est pas signalée : c'est voulu. Un brouillon retenu n'est jamais signalé (voir plus haut).

1. Vérifier qu'aucun litige n'est ouvert sur le compte (requête plus haut). S'il y en a un, l'abonnement devrait
   être suspendu : poser la suspension à la main (procédure ci-dessous) et prévenir le développeur.
2. Aucun litige ouvert : renvoyer l'événement `charge.dispute.closed` s'il est en échec. S'il est déjà traité,
   reprendre les relances à la main (sur la facture, réactiver la collecte automatique et supprimer la métadonnée
   `immojudis_dispute_hold`) **seulement si les trois conditions sont vraies** :
   - le litige du compte est **gagné** : son paiement est `cleared` en base, et aucun paiement du compte n'est
     `dispute_lost` (requête plus haut) ;
   - la facture a été finalisée **avant** l'ouverture du litige (date de finalisation de la facture, date du litige
     dans Stripe) : c'est un mois déjà impayé avant le litige, pas une échéance de la suspension ;
   - l'abonnement n'a **aucune résiliation programmée**.

   Sinon, ne rien relancer : au développeur.

3. Litige perdu, ou `stripe_active_after_payment_reversal` présent pour ce compte : résilier l'abonnement (section
   correspondante), ne rien relancer.
4. Détail « introuvable chez Stripe » : ne rien modifier ; au développeur.

### `stripe_invoice_collecting_during_dispute` : facture relancée pendant une suspension de litige

Dans la journée : le client peut être prélevé pendant la contestation. Une facture **ouverte** a sa collecte
automatique active, alors que son abonnement (non terminé, résiliation programmée comprise) est suspendu pour un
litige. Stripe relance cette facture malgré la suspension (supposé, S3 ; à confirmer par la recette 9m). Causes
probables : la retenue de cette facture a échoué à l'ouverture du litige, ou sa collecte automatique a été remise à
la main.

1. Sur la facture : désactiver la collecte automatique et ajouter la métadonnée `immojudis_dispute_hold` =
   identifiant du litige (`dp_…`, celui du repère `immojudis_dispute_pause` de l'abonnement) : étape 3 de la
   procédure « Poser la suspension à la main ».
2. Vérifier au contrôle suivant que l'écart a disparu.
3. Ne pas annuler la facture, ne pas lever la suspension.

### `stripe_active_payment_disputed` : litige ouvert, mais Stripe prélève encore

Dans la journée : le client peut être prélevé pendant la contestation. Un litige est ouvert en base et la ligne du
compte est en pause, mais l'abonnement n'est pas suspendu chez Stripe : la suspension a échoué, l'abonnement n'était
pas encore rattaché à la ligne à l'ouverture du litige, ou la suspension a été levée à la main.

1. Chercher l'événement `charge.dispute.created` du paiement dans Stripe → Développeurs → Webhooks. S'il est en
   échec, le renvoyer une fois : il pose la suspension et retient les relances.
2. Litige clos chez Stripe : renvoyer l'événement `charge.dispute.closed`.
3. Litige ouvert et événement déjà traité : procédure « Poser la suspension à la main » ci-dessous, puis prévenir
   le développeur.

### Procédures manuelles (contestation)

Seulement quand le renvoi de l'événement ne suffit pas (déjà traité). Les libellés du tableau de bord Stripe sont à
vérifier lors de la recette.

**Poser la suspension à la main** (litige ouvert, abonnement non suspendu) :

1. Abonnement → suspendre l'encaissement → comportement **« annuler les factures »** (void), **sans date de
   reprise**. Une suspension déjà posée à la main est gardée : lui donner ce comportement et retirer sa date de
   reprise.
2. Métadonnée de l'abonnement : `immojudis_dispute_pause` = identifiant du litige (`dp_…`).
3. Sur chaque facture **ouverte ou brouillon** de l'abonnement **dont la collecte automatique est active** :
   désactiver la collecte automatique et ajouter la métadonnée `immojudis_dispute_hold` = identifiant du litige.
   Une facture déjà sans collecte automatique reste telle quelle, sans repère : la reprise la relâcherait sinon,
   alors que personne ne la relançait. Une facture ouverte oubliée sort en `stripe_invoice_collecting_during_dispute`
   au contrôle suivant.

**Lever la suspension à la main** (litige clos et gagné, ou clos sur un paiement qui a réglé un autre abonnement ;
dans les deux cas, aucun autre litige ouvert sur l'abonnement suspendu. Un litige ouvert dont `stripe_subscription_id`
est vide compte pour tous les abonnements du compte) :

1. Lever la suspension de l'encaissement et supprimer la métadonnée `immojudis_dispute_pause`.
2. Sur chaque facture **ouverte** qui porte `immojudis_dispute_hold`, réactiver la collecte automatique et
   supprimer la métadonnée, seulement si les trois conditions de la section
   `stripe_invoice_held_without_suspension` (étape 2) sont vraies : litige gagné, facture finalisée avant
   l'ouverture du litige, aucune résiliation programmée. Litige d'un autre abonnement : la première condition ne
   s'applique pas, les deux autres suffisent. Sinon, laisser la facture retenue : au développeur. Ne pas
   toucher aux brouillons retenus.
3. Le webhook `customer.subscription.updated` rouvre l'accès (supposé, S6 ; à confirmer par la recette 9h).
   Vérifier la ligne du compte le lendemain (contrôle).

### `stripe_access_without_row` : abonnement Stripe actif, aucune ligne en base pour lui

À regarder dans la journée.

1. Relever l'identifiant client Stripe (`cus_…`) sur la page de l'abonnement.
2. Chercher la ligne de ce client :

   ```sql
   select plan_code, status, stripe_subscription_id
   from public.user_subscriptions
   where stripe_customer_id = '<cus_…>';
   ```

3. **Une ligne existe, avec un autre abonnement** : lire dans Stripe le statut de cet autre abonnement.
   - Actif aussi : le client a deux abonnements et paie deux fois. Décider avec le développeur lequel garder et
     comment rembourser l'autre, en suivant la « Consigne aux opérateurs » de `ouverture-paiements.md`.
   - Résilié ou expiré : l'événement du nouvel abonnement n'est pas passé ; traiter comme au point 4.
4. **Aucune ligne** : l'événement du paiement a échoué ou n'est jamais arrivé. Chercher l'événement
   `checkout.session.completed` dans Stripe : s'il est en échec, le renvoyer une fois ; s'il est déjà traité ou
   ignoré, le renvoi ne fera rien : au développeur.
5. **Compte supprimé** (le `user_id` des métadonnées de l'abonnement n'existe plus) : résilier l'abonnement dans
   Stripe et rembourser ce qui a été prélevé depuis la suppression. Un abonnement impayé (`unpaid`) ou en pause
   (`paused`) n'est signalé que dans ce cas.

### `unknown_price` : Price non reconnu

À regarder dans la journée : le client paie sans accès Analyse. Le Price de l'abonnement n'est ni dans
`STRIPE_ANALYSIS_PRICE_ID` ni dans `STRIPE_ANALYSIS_LEGACY_PRICE_IDS`, ou c'est le Price courant avec un autre
montant que 59 €.

1. Lire le Price de l'abonnement dans Stripe.
2. **Ancien Price encore porté par des abonnés** : l'ajouter à `STRIPE_ANALYSIS_LEGACY_PRICE_IDS` (Vercel, cible
   Production), puis redéployer (`ouverture-paiements.md`, § 5). Geste du propriétaire, après accord du
   développeur. L'ajout vaut pour les prochains événements seulement. Pour ce client, rétablir l'accès à la main
   (`stripe-webhook-unhealthy.md`, « Remise en état », geste 3) ou attendre son prochain événement
   d'abonnement ; d'ici là, l'écart devient `stripe_access_database_closed`.
3. **Price inconnu, ou montant différent** : ne rien changer ; au développeur.

### `user_mismatch` : Stripe et la base désignent deux comptes différents

À traiter tout de suite.

Doute sur un accès payant donné au mauvais compte : ne rien modifier, appeler le développeur ; si plusieurs
comptes sont concernés, fermer la vente (« Critères d'arrêt »).

### `database_access_stripe_missing` et `database_access_stripe_closed` : accès ouvert en base, sans abonnement actif chez Stripe

Dans la journée s'il n'y a qu'un compte ; tout de suite s'il y en a plusieurs. Du contenu payant est ouvert sans
paiement.

0. Une attribution manuelle en vigueur, faite après que Stripe a cessé d'ouvrir l'accès, n'arrive pas ici : elle
   sort en `manual_grant_override` (voir plus bas). Vérifier tout de même si l'accès a été attribué à la main :

   ```sql
   select plan_code, status, current_period_end, metadata->'manual_grant' as attribution_manuelle
   from public.user_subscriptions
   where user_id = '<identifiant du compte>';
   ```

   Si `attribution_manuelle` est rempli, soit l'attribution a été remplacée depuis (événement Stripe plus récent,
   ou plan, statut ou fin de période changés), soit Stripe a cessé d'ouvrir l'accès après elle (résiliation,
   impayé de plus de 7 jours). Ne rien couper avant d'avoir prévenu le développeur.

   Détail « (encaissement suspendu) » : les prélèvements de l'abonnement sont suspendus chez Stripe (litige, ou
   suspension à la main), qui n'ouvre donc pas l'accès. Ne pas rouvrir l'accès : vérifier le litige du compte (voir
   la contestation plus haut). Une attribution manuelle ne couvre jamais cet écart.

1. Chercher l'abonnement dans Stripe : résilié, expiré, ou introuvable ?
2. **Résilié ou expiré** : l'événement de fin d'abonnement n'est pas passé. Chercher l'événement
   `customer.subscription.deleted` (ou `.updated`) dans Stripe ; s'il est en échec, le renvoyer une fois.
3. **S'il ne peut pas être traité à nouveau**, et seulement si Stripe confirme que l'abonnement est terminé : le
   propriétaire retire l'accès à la main (bloc « Attribution manuelle des plans », « Plan » : Découverte).
4. **Introuvable chez Stripe** : ne rien modifier ; au développeur.

### `manual_grant_override` : accès attribué depuis l'administration (écart attendu)

N'ouvre pas l'alerte : il est seulement compté dans le journal du contrôle (`expectedKinds`, requête de
l'étape 4). L'accès a été attribué à la main (geste commercial, ou correction faite avec
`stripe-webhook-unhealthy.md`, geste 3) après la dernière synchronisation avec Stripe, et après que Stripe a cessé
d'ouvrir l'accès. La ligne porte encore le plan, le statut et la fin de période attribués.

Ne rien faire. L'écart cesse d'être attendu dès que Stripe arrête l'accès après l'attribution, ou dès qu'un
événement Stripe plus récent réécrit la ligne : il redevient `database_access_stripe_closed` ou
`database_access_stripe_missing` s'il dure. Une nouvelle attribution reste `manual_grant_override`. Un client
prélevé sans accès reste signalé en `stripe_access_database_closed`, même après une attribution.

### `sale_unlock_paid_without_purchase` : achat d'une vente payé, déblocage non accordé

Dans la journée : le client a payé 19 € sans obtenir le déblocage. La session est payée depuis plus de 2 heures.

1. Chercher dans Stripe l'événement `checkout.session.completed` de la session (`cs_…`).
2. S'il est en échec : le renvoyer une fois.
3. Le site relit le paiement chez Stripe avant d'ouvrir l'accès : remboursé en totalité ou contesté entre-temps,
   l'achat est enregistré dans cet état, sans accès ni email, et l'écart disparaît au contrôle suivant. Contestation
   gagnée : l'accès s'ouvre et l'email de confirmation part quand Stripe annonce sa clôture (`charge.dispute.closed`).
4. S'il est déjà traité ou ignoré : le renvoi ne fera rien ; au développeur.

### `sale_unlock_paid_after_account_deletion` : achat payé après la suppression du compte

Dans la journée : la personne a payé 19 € et rien n'a été débloqué, son compte n'existant plus. Ne pas renvoyer
l'événement : le paiement est déjà enregistré.

1. Ouvrir dans Stripe la session (`cs_…`), puis son paiement.
2. Rembourser le paiement en entier depuis Stripe.
3. L'événement `charge.refunded` passe l'achat à `refunded` : l'écart disparaît au contrôle suivant. Il reste
   signalé tant que l'achat est payé.

### `sale_unlock_deducted_then_refunded` : achat déduit d'un premier mois, puis remboursé ou contesté

Dans la semaine : 19 € au plus sont en jeu. Décision du propriétaire, selon la règle de `ouverture-paiements.md`,
§ 8, « Avant de rembourser un achat à l'unité ». Noter la décision.

Cet écart est signalé pendant 8 jours après que la base a enregistré le remboursement ou le litige, puis il
disparaît de lui-même. Traiter dans la semaine. Un litige ouvert qui se termine (perdu, ou remboursé) relance les
8 jours. Un nouvel événement du même litige, ou la suppression de la vente achetée, les relance aussi : un nouveau
signalement d'un achat déjà noté ne veut pas dire une nouvelle inversion. Ne pas modifier l'achat en base pour
faire taire l'alerte.

### `sale_unlock_dispute_closed_unrecorded` : contestation d'un achat close, clôture non reçue

Dans la journée : la contestation est close chez Stripe, mais l'achat est encore contesté en base et son accès
suspendu. Gagnée, l'accès est dû au client. Le contrôle n'ouvre rien lui-même.

1. Ouvrir dans Stripe la session (`cs_…`), puis son paiement et sa contestation.
2. Renvoyer l'événement `charge.dispute.closed`. Le site relit alors le paiement chez Stripe : gagnée, l'accès
   s'ouvre ; perdue, il est retiré.
3. L'écart disparaît au contrôle suivant. Sinon, ou si Stripe ne propose plus de renvoyer l'événement : au
   développeur.

### `stripe_refund_failed` : remboursement échoué, le client n'a pas reçu son argent

À regarder dans la journée. La banque a refusé un remboursement déjà lancé (carte fermée ou remplacée, par
exemple) : Stripe a remis la somme sur le solde du compte Stripe.

1. Dans Stripe, chercher le remboursement par son identifiant (`re_…`, champ `refund` de `sample`) et lire la
   raison de l'échec.
2. Rembourser le client par un autre moyen (virement), après lui avoir demandé ses coordonnées. Ne pas noter
   ces coordonnées dans l'alerte ni dans Supabase.
3. Ne pas toucher à l'accès : l'échec ne le rétablit pas et ne le retire pas.

Le contrôle ne sait pas que le client a été remboursé autrement : l'écart reste signalé 8 jours après l'échec,
puis disparaît. **S'il n'est pas traité dans ce délai, plus rien ne le rappelle.**

### `stripe_failed_refunds_unread` : liste des remboursements échoués illisible

Stripe a refusé ou n'a pas donné la liste : le contrôle ne peut pas dire qu'il n'y a pas de remboursement échoué.
L'alerte reste ouverte tant que la lecture échoue.

1. Clé restreinte : dans Stripe → Développeurs → Clés API, lui donner le droit de lecture des événements.
2. En attendant, chercher les remboursements échoués dans Stripe (Paiements, filtre des remboursements). Un
   remboursement signalé par le webhook n'est dans `sample` que jusqu'au contrôle suivant.
3. La clé a déjà ce droit : panne passagère de Stripe, l'écart disparaît au contrôle suivant.

### `stripe_payment_read_refused` : un droit de lecture manque à la clé Stripe

À chaque contrôle, une lecture témoin demande à Stripe une ligne des PaymentIntents (avec leur charge), des charges et
des litiges. Stripe juge le droit avant de chercher les données : une liste vide suffit à le vérifier. Cet écart dit
que Stripe a refusé au moins une de ces lectures. L'alerte reste ouverte tant qu'un droit manque.

1. Dans Stripe → Développeurs → Clés API → la clé restreinte du site, lui donner le droit de lecture des
   PaymentIntents, des charges **et** des litiges. Le droit manquant est nommé dans le détail de l'écart
   (`/api/admin/billing-reconciliation`, par le développeur) ; l'alerte ne porte que le type de l'écart.
2. Au contrôle suivant, `paymentRead` doit valoir `read` (requête de l'étape 4 de « Lire les écarts »).

L'issue se lit aussi dans les journaux d'exécution Vercel de `/api/cron/billing-reconciliation`, à chaque contrôle :
ligne `[billing] reconciliation: Stripe payment read`, champ `outcome`, mêmes valeurs que `paymentRead`.
Une lecture en erreur y ajoute une ligne `Stripe payment read failed`, dont le champ `right` nomme le droit concerné.

Valeurs de `paymentRead` :

- `read` : les trois listes ont répondu, même vides : la clé a les trois droits ;
- `refused` : au moins un droit refusé, cet écart ;
- `failed` : au moins une lecture a échoué, sans refus de droit (panne passagère de Stripe, réseau) : **les trois
  droits ne sont pas tous vérifiés**, sans écart. Si cela dure plusieurs jours : au développeur.

### `commercial_confirmation_undelivered` : confirmation de commande non envoyée

À traiter dans la journée : le client a payé (abonnement ou achat d'une vente à l'unité) et n'a peut-être pas reçu la
confirmation de son contrat. Son accès, ses prélèvements et un éventuel remboursement ne dépendent pas de cet email.

La relance automatique (tâche `alert-notifications`, une fois par jour, 8 essais au plus) reprend seule les envois
qui ont échoué avec certitude. Elle ne renvoie jamais, passé 23 heures, un email peut-être déjà parti (ligne
`pending`) : au-delà, Resend ne reconnaît plus l'envoi et le client recevrait deux confirmations.

Une commande remboursée en totalité, ou perdue en litige, n'attend plus sa confirmation : la relance s'arrête
(8 essais comptés d'un coup, motif dans `error_message`) et l'écart n'est plus signalé. Pour un abonnement, la
relance relit d'abord le paiement chez Stripe ; illisible, rien ne part et l'essai n'est pas compté.

**Ne jamais passer une ligne à `sent` si l'email n'est pas parti**, même pour fermer l'alerte : ce statut est affiché
dans le dossier de rétractation, comme preuve que la confirmation a été envoyée.

1. Lire l'état de l'envoi, avec la session (`cs_…`, champ `session` de `sample`) :

   ```sql
   select status, attempt_count, error_message, created_at, updated_at
   from public.commercial_confirmation_deliveries
   where checkout_session_id = '<session>';
   ```

2. `failed`, moins de 8 essais : l'email n'est pas parti. Corriger la cause lue dans `error_message` (adresse du
   compte absente, configuration email, refus de Resend) ; la relance suivante l'envoie et l'écart disparaît.
3. `pending` : l'envoi a été tenté et son issue est inconnue. Chercher l'email dans Resend → Emails, à l'adresse du
   compte et à la date de la commande, puis passer au développeur, qui note le résultat (seule écriture directe
   admise pour cet écart). « Envoi refusé par Resend (409) » veut dire que l'email est très probablement déjà chez
   Resend : le chercher avant tout renvoi.
   - trouvé dans Resend :

     ```sql
     update public.commercial_confirmation_deliveries
     set status = 'sent', sent_at = '<date lue dans Resend>'
     where checkout_session_id = '<session>' and status = 'pending';
     ```

   - absent de Resend : le geste 4 le fait repartir.

4. `failed` après 8 essais, cause corrigée, ou `pending` absent de Resend. Qui : le développeur. La relance suivante
   envoie l'email :

   ```sql
   update public.commercial_confirmation_deliveries
   set status = 'failed', attempt_count = 0
   where checkout_session_id = '<session>' and status <> 'sent';
   ```

L'écart reste signalé tant que la ligne n'est pas `sent`. Une commande sans aucune ligne dans cette table n'est ni
relancée ni signalée ici : voir « Email de confirmation d'une commande » dans `stripe-webhook-unhealthy.md`.

### `truncated` vrai

N'ouvre pas l'alerte à lui seul. Prévenir le développeur : une partie des abonnements ou des factures n'a pas été
contrôlée, ou des litiges n'ont pas été relus (leurs suspensions sortent alors en
`stripe_dispute_pause_unconfirmed`).

## Causes probables

- Événement Stripe en échec ou jamais reçu (`stripe-webhook-unhealthy.md`).
- Price changé dans Stripe sans mise à jour des variables Vercel.
- Double abonnement d'un même client.
- Modification faite à la main dans Stripe ou dans l'administration.
- Impayé : après 7 jours, Stripe et la base ont tous deux coupé l'accès et rien n'est signalé. Une base encore
  ouverte au-delà sort en `database_access_stripe_closed`.
- Contestation : événement de clôture perdu ou en échec (suspension jamais levée, relances jamais reprises) ;
  suspension posée, levée, datée ou changée de comportement à la main dans le tableau de bord ; retenue d'une
  facture en échec, ou sa collecte automatique remise à la main ; deux litiges du même compte qui se croisent
  (l'ouverture du second pendant la clôture du premier reprend la suspension, mais un échec entre les deux laisse
  un état à vérifier).

## Qui fait quoi

- **Propriétaire seul** : lire les écarts, renvoyer une fois un événement en échec, attribuer ou retirer un plan à
  la main, fermer la vente.
- **Propriétaire avec le développeur** : changer une variable Stripe dans Vercel, décider du remboursement d'un
  doublon.
- **Développeur** : la liste complète des écarts, les corrections de code et de données.

## Critères d'arrêt

- **Plus d'un compte en `user_mismatch`, `database_access_stripe_missing` ou `database_access_stripe_closed`** :
  fermer la vente sans toucher aux abonnés (`stripe-webhook-unhealthy.md`, « Critères d'arrêt » ;
  `ouverture-paiements.md`, § 5).
- **Écart qu'on ne comprend pas** : ne rien modifier dans Stripe ni dans l'administration, et demander de l'aide.

## Ce qu'il ne faut surtout pas faire

- Retirer `STRIPE_ANALYSIS_PRICE_ID` : les abonnés perdraient l'accès à leur prochain événement d'abonnement, et le
  contrôle signalerait chaque abonnement en `unknown_price` (`ouverture-paiements.md`, § 5).
- Rembourser un achat à l'unité déduit d'un premier mois sans la vérification du § 8 de `ouverture-paiements.md`.
- Corriger un écart en modifiant directement les tables (seule exception : `commercial_confirmation_undelivered`).
- Lever à la main une suspension qui porte `immojudis_dispute_pause` tant qu'un litige du compte est ouvert, lui
  donner une date de reprise ou un autre comportement que « annuler les factures », ou réactiver à la main la
  collecte automatique d'une facture qui porte `immojudis_dispute_hold` hors des procédures ci-dessus : le client
  serait prélevé pendant la contestation.
- Finaliser à la main un brouillon retenu pour un litige : la reprise le relâcherait comme une facture ouverte, et
  il serait prélevé.
- Recopier des identifiants de comptes, de clients ou d'abonnements dans GitHub ou dans ce dépôt, qui est public.

## Fin de l'incident

1. Chaque écart a sa décision, notée dans le compte-rendu interne (hors de ce dépôt).
2. Le dernier passage du contrôle ne trouve plus d'écart : son `summary` porte `"discrepancyCount": 0` (requête
   de l'étape 4).
3. L'alerte se ferme environ un jour après la correction. Il faut deux contrôles sans écart, à au moins 2 heures
   d'intervalle, et le contrôle ne passe qu'une fois par jour : c'est normal. Pour la même raison, le rappel
   de 24 heures (`updated`) peut n'arriver qu'un jour sur deux.

Pour vérifier une correction sans attendre le lendemain, le propriétaire peut lancer le contrôle à la main. Il
reste en lecture seule chez Stripe et sur les abonnements ; il n'écrit que l'alerte et son journal. Il faut le
secret des tâches planifiées (`CRON_SECRET`) : si vous n'avez pas ce secret, demander au développeur.

```bash
read -rs CRON_SECRET   # coller le secret puis Entrée : rien ne s'affiche
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://immojudis.com/api/cron/billing-reconciliation
unset CRON_SECRET
```

Sur un Preview, ajouter `-H "x-vercel-protection-bypass: <secret de contournement>"`. Ne jamais écrire le secret
dans la commande ni dans un ticket.

Deux lancements sans écart, à plus de 2 heures d'intervalle, ferment l'alerte.

## Avant l'ouverture des paiements

- En recette (Preview, mode test), provoquer un écart et vérifier qu'il est signalé : par exemple, un abonnement
  créé à la main dans Stripe, sans passer par le site, avec un nouveau client Stripe de test non relié à un compte
  du site, doit apparaître en `stripe_access_without_row`. Les tâches
  planifiées de Vercel ne tournent qu'en production : sur le Preview, lancer le contrôle à la main (commande
  ci-dessus, avec l'adresse du Preview et son propre `CRON_SECRET`, à poser en cible Preview s'il manque).
- Vérifier que le canal email d'exploitation est configuré en production : il annonce chaque notification avec le
  nombre d'écarts par type, sans identifiant ; les écarts eux-mêmes se lisent dans Supabase (étape 1).
