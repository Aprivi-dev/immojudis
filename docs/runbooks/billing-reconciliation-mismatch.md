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
  (remboursement, litige).
- Un seul écart non attendu suffit à ouvrir l'alerte. Elle part au passage suivant de la santé opérationnelle
  (moins de 30 minutes après).
- Deux écarts sont attendus : `manual_grant_override` et `stripe_active_payment_disputed`. Ils n'ouvrent pas
  l'alerte et n'y figurent pas. Le journal du contrôle les compte par type (`expectedKinds`, requête de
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

Notifications de l'alerte (migration `20261229100100`), au plus une par passage du contrôle :

- « Incident ouvert » au premier écart non attendu ;
- « Incident aggravé » quand un contrôle trouve un écart qui n'a pas encore été notifié depuis l'ouverture ou le
  dernier rappel. Un écart est reconnu à son type et à son objet Stripe (ou à son compte), par une empreinte :
  l'alerte ne garde aucun identifiant en clair dans cette liste. Un écart déjà notifié qui disparaît puis revient
  ne renotifie pas avant le rappel de 24 heures suivant ;
- « Incident toujours ouvert », rappel au plus une fois toutes les 24 heures tant que l'alerte reste ouverte,
  souvent un jour sur deux (le contrôle passe une fois par jour) ;
- « Incident résolu » après deux contrôles sans écart, à au moins 2 heures d'intervalle (« Fin de l'incident »).

Un écart qui dure (`sale_unlock_deducted_then_refunded`, jusqu'à 8 jours) garde l'alerte ouverte, mais un écart
apparu ensuite envoie « Incident aggravé ». Tant qu'elle est ouverte, relire `kinds` et `sample` à chaque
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
     la session d'achat (`session`, `cs_…`), et l'identifiant du compte (`user`). C'est la clé réservée aux
     identifiants : elle se lit ici **tant que l'alerte est ouverte** et disparaît à sa fermeture (« Incident
     résolu »), avec l'ensemble des écarts notifiés. Elle est aussi effacée 90 jours après le dernier passage
     du contrôle quand celui-ci ne tourne plus, même si l'alerte est encore ouverte. 90 jours après la
     fermeture, tout le détail est vidé ; la ligne de l'alerte reste ;
   - `truncated` : vrai si la liste Stripe dépassait la limite de lecture (plus de 5 000 abonnements ou sessions) ;
   - `truncated_details` : vrai si le détail était trop gros pour être gardé ; seul le nombre reste.

   Ces identifiants restent dans Supabase et Stripe : ne pas les recopier ailleurs.

2. L'email d'alerte (quand le canal email d'exploitation est configuré) et le webhook d'alerte portent le détail
   **sans `sample`** : nombres et types d'écarts, jamais d'identifiant. L'email le coupe à 4 000 caractères. Les
   écarts eux-mêmes se lisent par la requête de l'étape 1.
3. Plus de 10 écarts, ou `truncated_details` vrai : demander la liste complète au développeur, qui la relit par le
   rapprochement en lecture seule de l'administration (`/api/admin/billing-reconciliation`) ; aucun écran ne
   l'affiche, et le journal de la tâche ne porte que des nombres.
4. Derniers passages du contrôle (le résumé ne porte que des nombres ; `expectedKinds` compte les écarts
   attendus) :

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
   l'accès. Devant `stripe_active_payment_disputed`, ne rien faire tant que le litige est ouvert.

### `stripe_active_after_payment_reversal` : Stripe facture encore après un remboursement ou un litige perdu

À regarder dans la journée : le client risque d'être prélevé à nouveau. Un paiement de ce client a été remboursé ou
perdu en litige. La base a coupé l'accès exprès, mais la résiliation de l'abonnement chez Stripe n'est pas passée.

1. Vérifier dans Stripe que le paiement remboursé ou perdu appartient bien à cet abonnement (Clients → le client
   → Paiements). Sinon, passer au développeur avant de résilier.
2. Résilier l'abonnement dans Stripe : Clients → le client → Abonnement → Annuler l'abonnement →
   **immédiatement**. Ne pas cocher de remboursement dans cette boîte : le paiement est déjà remboursé ou repris
   par le litige.
3. **Ne jamais rouvrir l'accès à la main** : le client garderait l'accès et l'argent.
4. Prévenir le développeur : la résiliation automatique a échoué.

### `stripe_active_payment_disputed` : litige ouvert sur un paiement (écart attendu)

N'ouvre pas l'alerte : il est seulement compté dans le journal du contrôle (`expectedKinds`, requête de
l'étape 4). Pendant un litige, la base suspend l'accès exprès, alors que l'abonnement reste actif chez Stripe.

Ne rien faire tant que le litige est ouvert. Le litige gagné rouvre l'accès ; le litige perdu le coupe et résilie
l'abonnement.

L'écart n'est attendu que si la ligne du compte est en pause et si le dernier événement du litige a moins de
90 jours. Sinon il redevient `stripe_access_database_closed` et ouvre l'alerte (son détail dit pourquoi). Dans ce
cas, regarder le litige dans Stripe. S'il est clos, renvoyer l'événement de clôture (Développeurs → Webhooks) ou
passer au développeur. S'il est encore ouvert, ne rien faire et noter la date.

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
3. S'il est déjà traité ou ignoré : le renvoi ne fera rien ; au développeur.

### `sale_unlock_deducted_then_refunded` : achat déduit d'un premier mois, puis remboursé ou contesté

Dans la semaine : 19 € au plus sont en jeu. Décision du propriétaire, selon la règle de `ouverture-paiements.md`,
§ 8, « Avant de rembourser un achat à l'unité ». Noter la décision.

Cet écart est signalé pendant 8 jours après que la base a enregistré le remboursement ou le litige, puis il
disparaît de lui-même. Traiter dans la semaine. Un litige ouvert qui se termine (perdu, ou remboursé) relance les
8 jours. Un nouvel événement du même litige, ou la suppression de la vente achetée, les relance aussi : un nouveau
signalement d'un achat déjà noté ne veut pas dire une nouvelle inversion. Ne pas modifier l'achat en base pour
faire taire l'alerte.

### `truncated` vrai

N'ouvre pas l'alerte à lui seul. Prévenir le développeur : une partie des abonnements n'a pas été contrôlée.

## Causes probables

- Événement Stripe en échec ou jamais reçu (`stripe-webhook-unhealthy.md`).
- Price changé dans Stripe sans mise à jour des variables Vercel.
- Double abonnement d'un même client.
- Modification faite à la main dans Stripe ou dans l'administration.
- Impayé : après 7 jours, Stripe et la base ont tous deux coupé l'accès et rien n'est signalé. Une base encore
  ouverte au-delà sort en `database_access_stripe_closed`.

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
- Corriger un écart en modifiant directement les tables.
- Recopier des identifiants de comptes, de clients ou d'abonnements dans GitHub ou dans ce dépôt, qui est public.

## Fin de l'incident

1. Chaque écart a sa décision, notée dans le compte-rendu interne (hors de ce dépôt).
2. Le dernier passage du contrôle ne trouve plus d'écart : son `summary` porte `"discrepancyCount": 0` (requête
   de l'étape 4).
3. L'alerte se ferme environ un jour après la correction. Il faut deux contrôles sans écart, à au moins 2 heures
   d'intervalle, et le contrôle ne passe qu'une fois par jour : c'est normal. Pour la même raison, le rappel
   « Incident toujours ouvert » peut n'arriver qu'un jour sur deux.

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
