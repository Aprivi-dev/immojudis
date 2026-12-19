# Alerte `stripe.webhook.unhealthy` (critique)

**En une phrase** : Stripe a envoyé au site une notification de paiement (abonnement, achat d'une vente,
remboursement, litige) que le site n'a pas réussi à traiter dans la dernière heure, ou dont le traitement est
bloqué depuis plus de 15 minutes. Tant qu'elle n'est pas traitée, l'accès d'un client peut ne pas correspondre à
ce qu'il a payé.

Dans l'administration, l'alerte s'affiche « Notifications de paiement Stripe en échec » (bloc « Alertes
ouvertes » de `/admin/operations`), avec un lien vers Comptes › Clients.

Public : le propriétaire. Le développeur intervient quand la cause est une erreur de code ou de données.

Lexique : « point de terminaison » = l'adresse du site que Stripe appelle ; « Price » = le tarif Stripe
(identifiant `price_…`) ; « UUID » = l'identifiant d'un compte du site.

## Ce que mesure l'alerte

- La base garde une ligne par événement Stripe reçu (table `public.stripe_webhook_events`), avec un statut :
  `processing` (en cours), `processed` (traité), `ignored` (reçu, sans effet) ou `failed` (en échec).
- La santé opérationnelle (une passe toutes les 30 minutes environ) ouvre l'alerte dès qu'au moins un événement
  est en `failed` et a été mis à jour il y a moins d'une heure, ou qu'au moins un événement est en `processing`
  depuis plus de 15 minutes.
- Le détail de l'alerte porte deux nombres : `failed_last_hour` (événements en échec dans l'heure) et
  `stuck_processing` (événements bloqués).
- Quand le traitement échoue, le site répond une erreur à Stripe, qui renvoie l'événement de lui-même plus tard.
  Un événement en `failed`, ou bloqué en `processing` depuis plus de 15 minutes, est alors traité à nouveau.
- L'alerte ne voit que les événements enregistrés. Un événement refusé d'emblée (réponse 400 : signature ou mode
  invalide) ou qui n'atteint pas le site n'ouvre rien : regarder aussi les livraisons dans Stripe (étape 3).

## Gravité et délai de réaction

- L'alerte est toujours « critique ».
- **Avant l'ouverture des paiements** : elle ne s'ouvre en production que si un point de terminaison Stripe y
  est déjà branché. Pendant une recette sur une base de test, elle ne peut s'ouvrir que dans cette base, et
  seulement si la santé opérationnelle y est déclenchée. À regarder dans la journée.
- **Après l'ouverture** :
  - à regarder dans les 2 heures quand l'événement en cause est `checkout.session.completed`,
    `checkout.session.async_payment_succeeded`, `customer.subscription.*`, `charge.refunded` ou
    `charge.dispute.*` : un client peut payer sans accès, ou garder un accès qu'il ne paie plus ;
  - dans la journée pour les autres (`invoice.*`, `checkout.session.expired`) ;
  - tout de suite s'il y a un doute sur un accès payant donné au mauvais compte : voir « Critères d'arrêt ».

## Vérifications, dans l'ordre (propriétaire, lecture seule)

1. Dans l'éditeur SQL de Supabase, lire l'alerte :

   ```sql
   select severity, first_seen_at, last_seen_at, details
   from public.operational_alerts
   where alert_key = 'stripe.webhook.unhealthy';
   ```

2. Lister les événements en cause :

   ```sql
   select event_id, event_type, processing_status, attempt_count,
          left(error_message, 200) as erreur, received_at, updated_at
   from public.stripe_webhook_events
   where processing_status in ('failed', 'processing')
   order by updated_at desc
   limit 20;
   ```

   Noter pour chaque ligne l'identifiant (`evt_…`), le type, le nombre d'essais et le message d'erreur.

3. Ouvrir Stripe → Développeurs → Webhooks → le point de terminaison `…/api/stripe/webhook`. Lire les
   livraisons récentes et leur code de réponse :
   - **500** : panne de notre côté ; Stripe réessaiera ;
   - **503** « Événement en cours de traitement » : normal quand une seconde livraison arrive pendant le
     traitement de la première ;
   - **400** : voir « Critères d'arrêt ».
4. Lire les journaux Vercel de la route `/api/stripe/webhook` à l'heure des échecs.
5. Noter l'heure du dernier déploiement Vercel et de la dernière migration appliquée. Un échec qui commence juste
   après l'un des deux vient probablement d'une erreur de code.

## Causes probables

- **Base de données momentanément injoignable ou en erreur** : le site répond 500 et Stripe renvoie l'événement
  plus tard.
- **Appel à Stripe en échec pendant le traitement** (relecture de l'abonnement, ou de la dernière facture pour un
  remboursement) : l'événement passe en `failed`.
- **Erreur de code** sur un type d'événement, en général juste après un déploiement.
- **Traitement coupé en route** (délai de la fonction Vercel dépassé, redéploiement) : l'événement reste en
  `processing`. Il sera traité à nouveau à la prochaine livraison de Stripe, au-delà de 15 minutes.

## Remise en état

1. **Panne passagère** (base ou Stripe en incident, puis rétablis). Qui : personne, puis le propriétaire vérifie.
   Ne rien faire : Stripe renvoie l'événement de lui-même. Relancer la requête de l'étape 2 un peu plus tard : la
   ligne doit passer en `processed` ou `ignored`.
2. **Cause corrigée** (par exemple après un correctif déployé). Qui : le propriétaire.
   1. Dans Stripe → Développeurs → Webhooks, ouvrir l'événement en échec et le renvoyer, **une seule fois**.
   2. Relancer la requête de l'étape 2.

   Un renvoi ne fait traiter à nouveau qu'un événement en `failed`, ou en `processing` depuis plus de
   15 minutes. Un événement déjà `processed` ou `ignored` est reconnu comme un doublon : le site répond 200
   « duplicate » et ne refait rien. Dans ce cas, passer au geste 3.

3. **Accès d'un client resté faux** (événement jamais reçu, ou déjà enregistré). Qui : le développeur corrige ;
   en attendant, le propriétaire peut rétablir l'accès Analyse à la main :
   1. Administration → Comptes → onglet « Clients & abonnements » → bloc « Attribution manuelle des plans ».
   2. « Email ou UUID utilisateur » : l'identifiant du compte (UUID).
   3. « Plan » : Analyse. « Statut » : Actif.
   4. « Fin de période » : celle de l'abonnement dans Stripe. Sans fin de période, aucun accès n'est ouvert.
   5. « Attribuer le plan ».

   Les identifiants Stripe déjà portés par la ligne sont conservés ; s'il n'y avait pas de ligne, la nouvelle n'en
   porte aucun. Le prochain événement de cet abonnement envoyé par Stripe devrait réécrire la ligne. D'ici là, le
   contrôle quotidien continue de signaler `stripe_access_without_row` : c'est attendu, ne pas retirer cet accès.
   Si la ligne porte un ancien abonnement terminé avant l'attribution, l'écart est seulement compté
   (`manual_grant_override`, dans `expectedKinds`) et n'ouvre plus l'alerte : relire cette ligne chaque semaine
   (requête de `billing-reconciliation-mismatch.md`), tant qu'un événement Stripe n'a pas remplacé
   l'attribution.

4. **Erreur de code**. Qui : le développeur. Lui transmettre l'identifiant de l'événement (`evt_…`), son type, le
   message d'erreur et l'heure. Jamais l'adresse email du client, et rien de tout cela dans un ticket GitHub
   public.

## Critères d'arrêt

- **Échecs sur des paiements réels qui durent plus de 2 heures, ou qui touchent plusieurs clients** : fermer la
  vente, sans toucher aux abonnés (`ouverture-paiements.md`, § 5). Geste du propriétaire, réversible :
  1. Vercel, cible Production : passer `STRIPE_ANALYSIS_SALES_OPEN` à `false`.
  2. Si l'achat d'une vente à l'unité est ouvert : retirer `STRIPE_SALE_UNLOCK_SALES_OPEN`.
  3. Redéployer.

  Le webhook et le contrôle quotidien du rapprochement continuent ; les abonnés gardent leur accès. Pour rouvrir :
  `ouverture-paiements.md`, § 5.

- **Livraisons en 400 dans Stripe** (« Signature Stripe invalide » ou « Mode de l'événement Stripe différent de
  celui de la clé secrète ») : le secret du point de terminaison (`STRIPE_WEBHOOK_SECRET`) ou la clé secrète ne
  correspond pas. Ces événements ne sont pas enregistrés, ils n'ouvrent donc pas cette alerte. Corriger la
  variable dans Vercel (cible Production), puis redéployer. Stripe ne renvoie les événements refusés que pendant
  3 jours (`ouverture-paiements.md`, § 0) : au-delà, il faut les renvoyer à la main, un par un.
- **Doute sur un accès payant donné au mauvais compte** : ne rien modifier, appeler le développeur ; si plusieurs
  comptes sont concernés, fermer la vente (ci-dessus).

## Ce qu'il ne faut surtout pas faire

- Modifier ou supprimer à la main des lignes de `stripe_webhook_events`.
- Renvoyer un même événement en boucle.
- Supprimer le point de terminaison du webhook ou la clé secrète tant qu'un abonnement existe.
- Retirer `STRIPE_ANALYSIS_PRICE_ID` pour « fermer » : les abonnés passeraient en Découverte tout en étant
  prélevés (`ouverture-paiements.md`, § 5).
- Résilier un abonnement à la main dans Stripe avant de le rembourser (`ouverture-paiements.md`, « Consigne aux
  opérateurs »).
- Recopier le détail d'un événement ou les identifiants d'un client dans un ticket GitHub ou dans un document de
  ce dépôt, qui est public.

## Fin de l'incident

1. La requête suivante rend 0, ou seulement des événements traités par un autre moyen et notés :

   ```sql
   select count(*)
   from public.stripe_webhook_events
   where processing_status = 'failed'
      or (processing_status = 'processing' and updated_at < now() - interval '15 minutes');
   ```

2. Les livraisons récentes, dans Stripe, sont en 200.
3. L'incident est noté (heure, types d'événements, nombre de clients touchés, gestes faits) dans le compte-rendu
   interne, hors de ce dépôt.

La fermeture automatique de l'alerte ne prouve pas la réparation. Un événement resté en `failed` sort du calcul
une heure après sa dernière tentative, et l'alerte se ferme deux heures plus tard (environ 3 heures après le
dernier échec). Elle peut se rouvrir à la tentative suivante de Stripe.
