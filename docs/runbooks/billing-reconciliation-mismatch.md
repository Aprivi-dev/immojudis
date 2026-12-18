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
  (Vercel Cron ne tient pas la minute). Il n'y a pas de passage de rattrapage.
- Lecture seule : il lit les abonnements Stripe et les droits en base (`user_subscriptions`) et, quand le Price
  de l'achat à l'unité est posé, les sessions d'achat payées il y a 2 heures à 35 jours, et tous les achats
  déduits d'un premier mois puis remboursés ou contestés.
- Un seul écart suffit à ouvrir l'alerte. Elle part au passage suivant de la santé opérationnelle (moins de
  30 minutes après).
- Sans clé Stripe ou sans Price de l'offre Analyse, le contrôle ne fait rien et n'alerte pas (son journal porte
  `skipped: "stripe_not_configured"`). **Avant l'ouverture des paiements**, c'est le cas attendu tant que Stripe
  n'est pas configuré en production.
- Le contrôle lui-même n'est pas surveillé : s'il échoue ou ne passe plus, aucune alerte ne s'ouvre. Après
  l'ouverture des paiements, relire la requête de l'étape 4 une fois par semaine.

## Gravité et délai de réaction

L'alerte est toujours « critique ». La gravité réelle dépend du type d'écart : voir « Que faire, type par type ».
Si plusieurs types sont présents, traiter d'abord le plus urgent.

**Tant que l'alerte est ouverte, un nouvel écart ne déclenche aucune nouvelle notification** : la gravité reste
« critique » et seul le rappel « Incident toujours ouvert » repart, souvent un jour sur deux. Un écart attendu
qui dure (impayé de plus de 7 jours, `sale_unlock_deducted_then_refunded`) garde l'alerte ouverte et peut cacher
un écart grave apparu ensuite. Tant qu'elle est ouverte, relire chaque jour `kinds` et `sample` (requête de
l'étape 1).

## Lire les écarts (propriétaire, lecture seule)

1. Dans l'éditeur SQL de Supabase :

   ```sql
   select first_seen_at, last_seen_at, details
   from public.operational_alerts
   where alert_key = 'billing.reconciliation.mismatch';
   ```

   Dans `details` :
   - `discrepancy_count` : nombre total d'écarts ;
   - `kinds` : nombre d'écarts par type ;
   - `sample` : les 10 premiers écarts, avec leur type (`kind`), l'abonnement Stripe (`subscription`, `sub_…`) ou
     la session d'achat (`session`, `cs_…`), et l'identifiant du compte (`user`) ;
   - `truncated` : vrai si la liste Stripe dépassait la limite de lecture (plus de 5 000 abonnements ou sessions) ;
   - `truncated_details` : vrai si le détail était trop gros pour être gardé ; seul le nombre reste.

   Ces identifiants restent dans Supabase et Stripe : ne pas les recopier ailleurs.

2. Le même détail figure dans l'email d'alerte, quand le canal email d'exploitation est configuré. Il y est coupé
   à 4 000 caractères : en cas de doute, relire la requête de l'étape 1.
3. Plus de 10 écarts, ou `truncated_details` vrai : demander la liste complète au développeur (aucun écran ne
   l'affiche).
4. Derniers passages du contrôle (le résumé ne porte que des nombres) :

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
2. **Statut « past_due » (impayé)** : lire `current_period_end` avec la requête ci-dessus. Si cette date a plus de
   7 jours, l'écart est **attendu** : la base coupe l'accès 7 jours après la fin d'une période impayée (délai de
   grâce des CGV), alors que Stripe continue ses relances. Ne rien faire. L'écart disparaît quand Stripe encaisse
   ou résilie ; d'ici là, il revient à chaque contrôle et l'alerte reste ouverte.
3. **Statut actif ou en essai chez Stripe** : le client paie sans accès.
   1. Chercher dans Stripe → Développeurs → Webhooks un événement de cet abonnement en échec
      (`stripe-webhook-unhealthy.md`). S'il est en échec, le renvoyer une fois.
   2. Si rien n'est en échec, ou en attendant la correction : rétablir l'accès Analyse à la main, avec la fin de
      période de Stripe (`stripe-webhook-unhealthy.md`, « Remise en état », geste 3), puis prévenir le
      développeur.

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

0. Vérifier d'abord si l'accès a été attribué à la main :

   ```sql
   select plan_code, status, current_period_end, metadata->'manual_grant' as attribution_manuelle
   from public.user_subscriptions
   where user_id = '<identifiant du compte>';
   ```

   Si `attribution_manuelle` est rempli (geste commercial, ou correction faite avec `stripe-webhook-unhealthy.md`,
   geste 3), l'écart est attendu : ne rien couper, le noter, prévenir le développeur.

1. Chercher l'abonnement dans Stripe : résilié, expiré, ou introuvable ?
2. **Résilié ou expiré** : l'événement de fin d'abonnement n'est pas passé. Chercher l'événement
   `customer.subscription.deleted` (ou `.updated`) dans Stripe ; s'il est en échec, le renvoyer une fois.
3. **S'il ne peut pas être traité à nouveau**, et seulement si Stripe confirme que l'abonnement est terminé : le
   propriétaire retire l'accès à la main (bloc « Attribution manuelle des plans », « Plan » : Découverte).
4. **Introuvable chez Stripe** : ne rien modifier ; au développeur.

### `sale_unlock_paid_without_purchase` : achat d'une vente payé, déblocage non accordé

Dans la journée : le client a payé 19 € sans obtenir le déblocage. La session est payée depuis plus de 2 heures.

1. Chercher dans Stripe l'événement `checkout.session.completed` de la session (`cs_…`).
2. S'il est en échec : le renvoyer une fois.
3. S'il est déjà traité ou ignoré : le renvoi ne fera rien ; au développeur.

### `sale_unlock_deducted_then_refunded` : achat déduit d'un premier mois, puis remboursé ou contesté

Dans la semaine : 19 € au plus sont en jeu. Décision du propriétaire, selon la règle de `ouverture-paiements.md`,
§ 8, « Avant de rembourser un achat à l'unité ». Noter la décision.

Cet écart revient à chaque contrôle tant que l'achat garde cet état : l'alerte ne se fermera pas d'elle-même.
L'écart reviendra chaque jour même après votre décision : un achat remboursé ou perdu en litige ne change plus
d'état, et le contrôle relit ces achats sans limite de date. Seule une modification du contrôle (code) le fera
disparaître ; ne pas modifier l'achat en base pour faire taire l'alerte. Prévenir le développeur, et d'ici là
relire `kinds` chaque jour.

### `truncated` vrai

N'ouvre pas l'alerte à lui seul. Prévenir le développeur : une partie des abonnements n'a pas été contrôlée.

## Causes probables

- Événement Stripe en échec ou jamais reçu (`stripe-webhook-unhealthy.md`).
- Price changé dans Stripe sans mise à jour des variables Vercel.
- Double abonnement d'un même client.
- Modification faite à la main dans Stripe ou dans l'administration.
- Impayé de plus de 7 jours : écart attendu (voir `stripe_access_database_closed`).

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

- Retirer `STRIPE_ANALYSIS_PRICE_ID` ou `STRIPE_SALE_UNLOCK_PRICE_ID` : le contrôle cesserait de vérifier les
  abonnements, ou les achats à l'unité, sans prévenir (`ouverture-paiements.md`, § 5 et § 8).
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
- Vérifier que le canal email d'exploitation est configuré en production : c'est le moyen le plus simple de lire
  les écarts sans ouvrir Supabase.
