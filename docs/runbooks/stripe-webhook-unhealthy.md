# Alerte `stripe.webhook.unhealthy` (critique)

**En une phrase** : Stripe a envoyé au site une notification de paiement (abonnement, achat d'une vente,
remboursement, litige) que le site n'a pas réussi à traiter dans la dernière heure, ou dont le traitement est
bloqué depuis plus de 15 minutes. Tant qu'elle n'est pas traitée, l'accès d'un client peut ne pas correspondre à
ce qu'il a payé.

Dans l'administration, l'alerte s'affiche « Notifications de paiement Stripe en échec » (bloc « Alertes
ouvertes » de `/admin/operations`), avec un lien vers Comptes › Clients.

Public : le propriétaire. Le développeur intervient quand la cause est une erreur de code ou de données.

Deux alertes voisines ont leur section en fin de page : `stripe.webhook.rejected` (notifications refusées par le
site) et `stripe.webhook.unrecovered` (notifications restées en échec).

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
  invalide) n'ouvre pas cette alerte mais `stripe.webhook.rejected` (plus bas) ; un événement qui n'atteint pas le
  site n'ouvre rien : regarder aussi les livraisons dans Stripe (étape 3).
- Un événement resté en `failed` plus d'une heure après sa dernière tentative sort de cette alerte et passe à
  `stripe.webhook.unrecovered` (plus bas).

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
  - dans la journée aussi quand le message d'erreur est l'un des deux de l'email de confirmation (« Causes
    probables »), même pour `checkout.session.completed` : l'accès est déjà ouvert ;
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
- **Appel à Stripe en échec pendant le traitement** (relecture de l'abonnement, de la dernière facture pour un
  remboursement, ou du paiement d'un achat à l'unité avant d'ouvrir l'accès) : l'événement passe en `failed`. Un `charge.dispute.*` appelle aussi Stripe pour suspendre ou
  lever les prélèvements, et pour retenir ou relâcher les relances des factures : un échec de l'un de ces appels le
  fait passer en `failed`. L'accès reste alors coupé. Le rejeu est sans danger : ces écritures fixent un état, et
  ce qui est déjà en place n'est pas refait. Tant qu'un `charge.dispute.created` reste en échec, les prélèvements
  ne sont peut-être pas suspendus : le renvoyer sans attendre (voir aussi `stripe_active_payment_disputed` dans
  `billing-reconciliation-mismatch.md`).
- **Email de confirmation d'une commande**, abonnement ou achat à l'unité (« Suivi de la confirmation de commande
  impossible à ouvrir » ou « issue de l'envoi inconnue ») : l'accès du client est déjà ouvert (abonnement, vente
  débloquée ou crédit), seul l'email est en cause. L'événement reste en échec exprès, pour que Stripe le renvoie :
  l'email part alors, ou Resend reconnaît qu'il est déjà parti. À regarder dans la journée ; ne compte pas dans les
  « Critères d'arrêt ». Ce qui se passe ensuite dépend de la ligne de suivi (`commercial_confirmation_deliveries`) :
  - ligne `pending` (email peut-être parti) : plus aucun renvoi automatique passé 23 heures ; voir
    `commercial_confirmation_undelivered` dans `billing-reconciliation-mismatch.md` ;
  - aucune ligne (« impossible à ouvrir ») : rien n'a été envoyé, la limite de 23 heures ne s'applique pas et l'email
    part dès qu'un renvoi de Stripe réussit. Si tous échouent, seule `stripe.webhook.unrecovered` le signale,
    pendant 7 jours : renvoyer l'événement avant ;
  - achat à l'unité remboursé ou contesté entre-temps : le renvoi de Stripe n'envoie pas l'email et l'événement passe
    en `ignored`, ce qui est attendu. S'il n'y a aucune ligne de suivi, plus rien ne signale l'email manquant.
    Avant d'ouvrir l'accès, le site relit le paiement chez Stripe : remboursé en totalité ou contesté, l'achat est
    enregistré dans cet état, sans accès ni email (événement `processed`). Un `checkout.session.completed` d'achat à
    l'unité peut donc être renvoyé à la main. Contestation gagnée : l'accès s'ouvre et l'email part à la réception de
    `charge.dispute.closed` ;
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
   en attendant, le propriétaire peut rétablir l'accès Analyse à la main. **Jamais si un paiement du compte est en
   litige ouvert** (`disputed`, requête de l'état des paiements dans `billing-reconciliation-mismatch.md`,
   « Contestation d'un paiement de l'abonnement ») : l'accès reste coupé pendant la contestation ; au développeur.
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

Les échecs dont le message est « Suivi de la confirmation de commande impossible à ouvrir » ou « issue de l'envoi
inconnue » ne comptent pas ici : les accès sont déjà ouverts, seul un email manque. Une panne d'email ne ferme pas la
vente. Lire le message de chaque événement (étape 2 des vérifications) avant de compter.

- **Échecs sur des paiements réels qui durent plus de 2 heures, ou qui touchent plusieurs clients** : fermer la
  vente, sans toucher aux abonnés (`ouverture-paiements.md`, § 5). Geste du propriétaire, réversible :
  1. Vercel, cible Production : passer `STRIPE_ANALYSIS_SALES_OPEN` à `false`.
  2. Si l'achat d'une vente à l'unité est ouvert : retirer `STRIPE_SALE_UNLOCK_SALES_OPEN`.
  3. Redéployer.

  Le webhook et le contrôle quotidien du rapprochement continuent ; les abonnés gardent leur accès. Pour rouvrir :
  `ouverture-paiements.md`, § 5.

- **Livraisons en 400 dans Stripe** (« Signature Stripe invalide » ou « Mode de l'événement Stripe différent de
  celui de la clé secrète ») : le secret du point de terminaison (`STRIPE_WEBHOOK_SECRET`) ou la clé secrète ne
  correspond pas. Ces événements ne sont pas enregistrés : ils n'ouvrent pas cette alerte, mais
  `stripe.webhook.rejected` (plus bas). Corriger la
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
dernier échec). Elle peut se rouvrir à la tentative suivante de Stripe. Entre-temps, l'événement est suivi par
`stripe.webhook.unrecovered` (ci-dessous).

## Alerte `stripe.webhook.rejected` (critique)

**En une phrase** : le site a refusé (réponse 400) des notifications qui se présentaient comme venant de Stripe.
Quand c'est Stripe lui-même qui est refusé, aucun paiement, remboursement ou litige n'est plus répercuté sur les
accès, et l'alerte `stripe.webhook.unhealthy` ne peut pas le voir.

Dans l'administration : « Notifications de paiement Stripe refusées par le site », lien vers Comptes › Clients.

### Ce que mesure l'alerte

- Chaque refus est compté par heure et par motif (table `app_private.stripe_webhook_rejections`, migration
  `20261230100000`), sans rien garder de la requête : `signature_missing` (en-tête de signature absent ; compté au
  plus une fois par minute et par instance du site), `signature_invalid` (signature refusée par la vérification de
  Stripe), `mode_mismatch` (événement bien signé, mais d'un autre mode, test ou réel, que la clé secrète). Les
  lignes de plus de 30 jours sont supprimées.
- La santé opérationnelle (toutes les 30 minutes) lit les tranches de l'heure en cours et de l'heure précédente. L'alerte est toujours **critique** (migration `20270105000900`) et s'ouvre :
  - dès un refus `mode_mismatch` : erreur de configuration certaine ;
  - à partir de 2 refus `signature_invalid` : un secret tourné ou mal posé fait refuser chaque
    livraison, et un seul événement relivré à intervalles croissants ne donne pas toujours plus de refus dans la
    fenêtre. Deux requêtes mal signées venues de n'importe qui suffisent aussi : l'alerte seule ne prouve
    pas que Stripe est refusé, les livraisons lues dans Stripe le disent ;
  - `signature_missing` est compté dans le détail mais n'ouvre jamais l'alerte : n'importe quel robot en produit.
- Détail : un nombre par motif (`mode_mismatch`, `signature_invalid`, `signature_missing`) et l'instant du dernier
  refus (`last_rejected_at`, tous motifs confondus).
- L'alerte se ferme deux heures après que plus aucun refus ne remplit la règle. **La fermeture de l'alerte ne
  prouve rien : vérifier que les livraisons sont en 200.** À faible volume, des refus espacés (les relivraisons
  d'un même événement) ferment puis rouvrent l'alerte tant que la configuration reste fausse.

### Délai de réaction

Dans les 2 heures une fois les paiements ouverts ; dans la journée avant.

### Que faire (propriétaire)

1. Lire les refus des dernières 24 heures, dans l'éditeur SQL de Supabase :

   ```sql
   select hour_start, reason, rejection_count, last_rejected_at
   from app_private.stripe_webhook_rejections
   where hour_start > now() - interval '24 hours'
   order by hour_start desc, reason;
   ```

2. Dans Stripe, regarder la liste de **tous** les points de terminaison des webhooks, en mode réel **et** en mode
   test, et lire les livraisons récentes de chacun de ceux qui visent l'adresse de production
   (`https://immojudis.com/api/stripe/webhook`).
3. **Refus de mode (`mode_mismatch`)** : un événement bien signé, mais d'un autre mode que la clé secrète. En
   production, le build refuse toute clé secrète qui n'est pas du mode réel (`scripts/lib/launch-config.mjs`,
   `stripeKeyModeProblems`), et la valeur de `STRIPE_SECRET_KEY` (type « sensitive ») ne se relit pas dans
   Vercel : inutile de la chercher. La cause est le **secret de signature** posé dans `STRIPE_WEBHOOK_SECRET` :
   celui d'un point de terminaison **de test** qui vise l'adresse de production.
   1. Dans Stripe, mode test : supprimer ce point de terminaison, ou changer son adresse pour qu'il ne vise plus
      la production.
   2. Dans Stripe, mode réel : ouvrir le point de terminaison `…/api/stripe/webhook` et copier son secret de
      signature (`whsec_…`).
   3. Vercel, cible Production : remplacer la valeur de `STRIPE_WEBHOOK_SECRET` par ce secret, puis redéployer.
   4. Stripe renvoie de lui-même les événements refusés pendant 3 jours (`ouverture-paiements.md`, § 0) ;
      au-delà, les renvoyer à la main, un par un.
4. **Signature invalide (`signature_invalid`)**, selon les livraisons lues à l'étape 2 :
   - livraisons du point de terminaison du mode réel en 400 « Signature Stripe invalide » : le secret a été tourné
     dans Stripe ou mal recopié, ou un **second point de terminaison réel** vise la même adresse avec un secret qui
     n'est pas dans Vercel. Garder un seul point de terminaison réel, recopier son secret de signature dans
     `STRIPE_WEBHOOK_SECRET` (Vercel, cible Production), puis redéployer ;
   - livraisons en 400 en mode **test**, alors que celles du mode réel sont en 200 : un point de terminaison de
     test vise la production. Le supprimer ou changer son adresse ; aucun paiement réel n'est touché ;
   - **rotation du secret en cours** : dès que l'ancien secret ne vaut plus, les livraisons du mode réel sont
     refusées tant que le nouveau n'est pas recopié dans Vercel et le déploiement en ligne. Finir la rotation,
     puis vérifier que les livraisons repassent en 200 ;
   - toutes les livraisons de Stripe en 200 : les refus viennent d'ailleurs (appels sans signature valable). Rien
     à faire ; l'alerte se ferme d'elle-même deux heures après la fin des refus. Si elle reste ouverte plusieurs
     jours, prévenir le développeur.

Critère d'arrêt (le même que `ouverture-paiements.md`, § 4, étape 6) : fermer la vente comme ci-dessus
(« Critères d'arrêt ») si le détail compte au moins un `mode_mismatch`, ou si des livraisons de Stripe sont en
400 sur le point de terminaison du mode réel. Des `signature_invalid` seuls, avec des livraisons de Stripe en 200, ne
ferment pas la vente : n'importe qui peut envoyer deux requêtes mal signées.

## Alerte `stripe.webhook.unrecovered` (critique)

**En une phrase** : une notification Stripe est restée en échec, sans nouvelle tentative depuis plus d'une heure ;
Stripe peut encore la renvoyer de lui-même, pendant plusieurs jours (la prochaine tentative est indiquée sur
l'événement, dans Stripe). Exemple : un remboursement dont la résiliation a échoué, un litige perdu non enregistré.

Dans l'administration : « Notifications de paiement Stripe restées en échec », lien vers Comptes › Clients.

### Ce que mesure l'alerte

- Les événements de `public.stripe_webhook_events` en `failed` dont la dernière tentative (`updated_at`) a plus
  d'une heure, et reçus (`received_at`) depuis moins de 7 jours. En deçà d'une heure, c'est
  `stripe.webhook.unhealthy` qui les compte.
- L'alerte est toujours **critique** : un type que le site ne traite pas finit `ignored`, jamais en échec.
  L'urgence dépend du type (`failed_by_event_type`, délais plus bas).
- Détail : `failed_events` (nombre), `failed_by_event_type` (nombre par type) et `oldest_received_at` (réception du
  plus ancien). L'alerte ne porte aucun identifiant d'événement ni de compte : la requête de l'étape 1 les liste.
- Un nouvel événement en échec dans une alerte déjà ouverte et notifiée renvoie une notification « Incident
  aggravé ».
- Quand l'événement a été traité par un autre moyen, sa ligne reste en échec (ne pas la modifier, voir « Ce qu'il
  ne faut surtout pas faire ») : l'alerte reste ouverte jusqu'à 7 jours après la réception, avec un rappel
  quotidien ; c'est attendu.
- Au-delà de 7 jours, un événement sort de l'alerte même s'il n'est pas réparé : la fermeture ne prouve rien.
  Seul le rapprochement quotidien reste, pour les abonnements ; un remboursement ou un litige resté en échec n'est
  plus signalé.
- À l'application de la migration `20261230100000`, l'alerte peut s'ouvrir pour un échec de moins de 7 jours déjà
  présent.

### Délai de réaction

- **Avant l'ouverture des paiements** : dans la journée.
- **Après l'ouverture**, selon le type (`failed_by_event_type`), comme pour `stripe.webhook.unhealthy` :
  - dans les 2 heures pour `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
    `customer.subscription.*` (sauf `trial_will_end`), `charge.refunded` et `charge.dispute.*` : un client peut
    payer sans accès, ou garder un accès qu'il ne paie plus ;
  - dans la journée pour `invoice.*`, `checkout.session.expired` et `customer.subscription.trial_will_end`, et pour
    un échec de l'email de confirmation, quel que soit le type (message lu à l'étape 1 ci-dessous).

### Que faire (propriétaire)

1. Lister les événements en cause :

   ```sql
   select event_id, event_type, attempt_count, left(error_message, 200) as erreur, received_at, updated_at
   from public.stripe_webhook_events
   where processing_status = 'failed'
     and updated_at < now() - interval '1 hour'
     and received_at > now() - interval '7 days'
   order by received_at desc;
   ```

2. Lire le message d'erreur (« Causes probables » plus haut). Si la cause n'est pas corrigée, renvoyer
   l'événement refera le même échec : passer au développeur, avec l'identifiant, le type, le message d'erreur et
   l'heure (« Remise en état », geste 4). En attendant, un accès Analyse faux peut être rétabli à la main
   (geste 3).
3. Cause corrigée, ou panne passagère terminée : pour chaque identifiant `evt_…`, Stripe → Développeurs →
   Événements, rechercher l'identifiant, puis, depuis le point de terminaison `…/api/stripe/webhook`, renvoyer
   l'événement **une seule fois**.
4. Relancer la requête : la ligne doit passer en `processed` ou `ignored`.
5. Si elle repasse en `failed`, ou si l'événement est introuvable dans Stripe : passer au développeur (étape 2).

Critère d'arrêt : ceux de `stripe.webhook.unhealthy` (« Critères d'arrêt » plus haut).

Fin de l'incident : la requête de l'étape 1 ne rend plus rien, ou seulement des événements traités par un autre
moyen et notés dans le compte-rendu interne, hors de ce dépôt (l'alerte reste alors ouverte jusqu'à 7 jours après
leur réception, voir plus haut).
