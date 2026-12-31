# Ouverture des paiements Stripe (offre Analyse)

Mise à jour : 14/11/2026 (lot A : C2, C3 et T3 de `docs/equipe/2026-11-14-etat-des-lieux.md`). Bloquant C11 de l'état
des lieux du 08/11 (`docs/equipe/2026-11-08-etat-des-lieux.md`) et ligne « Stripe configuré en production » de
`docs/roadmaps/conditions-de-lancement-2026-10-10.md`.

Le code de facturation est en place (checkout, webhook, portail, réconciliation). Ouvrir les paiements, c'est
**configurer** Stripe et Vercel, puis faire la recette en mode test **avant** de passer en production. Ce document
dit quoi faire, dans quel ordre, et comment revenir en arrière.

## 0. Ce que le code exige (ne pas le contourner)

Le checkout ne s'ouvre que si `analysisCheckoutReadiness` (`src/lib/analysis-checkout-readiness.ts`) ne signale
rien de manquant ni de fermé :

- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_ANALYSIS_PRICE_ID` (forme `price_…`) ;
- une clé du mode du déploiement : `sk_live_…` (ou `rk_live_…`) en Production, `sk_test_…` (ou `rk_test_…`) en
  Preview. Une clé de test en Production ferait obtenir Analyse avec la carte de test de Stripe ; une clé réelle
  sur un Preview encaisserait de vrais paiements sur une base de test. Une clé dont le mode ne se lit pas (ni `sk_` ni
  `rk_` suivi de `live_` ou `test_`) ne compte pas non plus. Dans tous ces cas le checkout reste fermé ;
- l'identité légale `NEXT_PUBLIC_LEGAL_*` ;
- le canal de confirmation contractuelle : `RESEND_API_KEY`, l'expéditeur (`TRANSACTIONAL_EMAIL_FROM` ou
  `ALERT_EMAIL_FROM`) et `SITE_URL` ;
- l'interrupteur de vente `STRIPE_ANALYSIS_SALES_OPEN`, fermé par défaut depuis le 16/11/2026 : seule la valeur
  `true` ouvre la vente ; absent ou posé à toute autre valeur, il ferme le checkout (voir le § 5).

Clé restreinte (`rk_…`) : elle doit porter tous les droits des appels du code, sinon l'appel concerné échoue.
Libellés des droits à vérifier dans le tableau de bord (Développeurs → Clés API → clé restreinte).

- **Écriture** (comprend la lecture) : clients (création, recherche, suppression d'un client à l'effacement d'un
  compte), sessions Checkout (création, expiration, liste), sessions du portail client, abonnements (mise à jour,
  suspension et levée des prélèvements, résiliation), factures (retenue et reprise des relances), remboursements
  (rétractation), coupons (déduction d'un achat à l'unité).
- **Lecture** : Prices, moyens de paiement, charges, PaymentIntents, litiges, événements (remboursements
  échoués : sans ce droit, l'écart `stripe_failed_refunds_unread` garde l'alerte ouverte). Le contrôle quotidien
  vérifie la lecture des PaymentIntents, des charges et des litiges : `paymentRead` vaut `read` dans son résumé quand
  la clé a les trois droits, et l'écart `stripe_payment_read_refused` ouvre l'alerte quand il en manque un.

Un droit de lecture des litiges manquant fait échouer chaque relecture du rapprochement : chaque suspension de litige
sort alors en `stripe_dispute_pause_unconfirmed` (« non confirmé »), et le résumé du contrôle compte les échecs
(`disputeReadFailures`). La signature des événements du webhook se vérifie sans appel à Stripe.

Deux autres contrôles du mode, hors de cette garde :

- le build Production est refusé avec une clé qui n'est pas du mode réel, de test ou de forme inconnue
  (`scripts/lib/launch-config.mjs`, `stripeKeyModeProblems`) ;
  `ALLOW_INCOMPLETE_LAUNCH_CONFIG` ne lève pas ce refus ;
- le webhook répond 400 à un événement dont le mode (`livemode`) n'est pas celui de la clé, avant de l'enregistrer
  ou de le traiter : un point de terminaison de test branché sur la clé réelle (ou l'inverse) n'ouvre ni ne retire
  aucun accès. Stripe rejoue alors l'événement pendant 3 jours : corriger le secret du webhook ou la clé.

Au moment du paiement, le Price est relu chez Stripe et refusé s'il n'est pas : **actif, récurrent, EUR,
1 800 centimes, mensuel (intervalle 1), comportement fiscal « inclusive »** (`resolveConfiguredAnalysisPrice`,
`src/lib/billing.ts`).

**TVA : franchise en base** (décision du 09/11/2026). Aucun taux n'est appliqué (ni Stripe Tax ni taux fixe).
Chaque client Stripe créé par le site porte en pied de facture « TVA non applicable, art. 293 B du CGI »
(`VAT_EXEMPTION_INVOICE_MENTION`, `src/lib/billing.ts`). En cas de sortie de la franchise (dépassement du seuil),
il faudra brancher un taux dans `buildAnalysisCheckoutSessionParams`, retirer la mention et revoir les libellés
« TTC ».

## 1. Événements du webhook

Point de terminaison : `<origine>/api/stripe/webhook`. Événements à cocher (et seulement ceux-là) :

| Événement                                                                      | Effet dans le code                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `checkout.session.completed`, `checkout.session.async_payment_succeeded`       | Rattache l'abonnement, confirmation de commande ; achat à l'unité payé (§ 8)     |
| `checkout.session.expired`                                                     | Libère la réservation de checkout ; achat à l'unité expiré (§ 8)                 |
| `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed` | Synchronise l'état et l'accès Analyse, confirmation de résiliation               |
| `customer.subscription.trial_will_end`                                         | Email de fin d'essai Stripe (inutile tant que le checkout est sans essai Stripe) |
| `invoice.payment_failed`                                                       | Email « Votre paiement n'a pas abouti »                                          |
| `invoice.payment_action_required`                                              | Email « Confirmez le paiement » (3-D Secure au renouvellement, C10)              |
| `charge.refunded`                                                              | Coupe l'abonnement si remboursement total de sa dernière facture ; achat (§ 8)   |
| `charge.dispute.created`, `charge.dispute.closed`                              | Suspend accès, prélèvements et relances, puis reprend ou résilie ; achat (§ 8)   |
| `refund.failed`                                                                | Relance le contrôle des écarts, écart `stripe_refund_failed`                     |

Un événement non listé est journalisé « ignored » : sans danger, mais inutile.

Litige sur un paiement de l'abonnement (demande d'information comprise) : le webhook coupe l'accès, suspend les
prélèvements chez Stripe (encaissement suspendu, « annuler les factures », sans date de reprise, métadonnée
`immojudis_dispute_pause`) et retient les relances des factures ouvertes et des brouillons (collecte automatique
désactivée, métadonnée `immojudis_dispute_hold`). Litige gagné : suspension levée, relances des factures ouvertes
reprises (sauf résiliation programmée), accès rouvert. Litige perdu : abonnement résilié. Seul
l'abonnement réglé par le paiement contesté est concerné : un autre abonnement en cours du même client ne change pas.
Les événements `customer.subscription.updated` que ces changements provoquent (supposé, S6) sont déjà cochés : rien à
ajouter.

## 2. Réglages du tableau de bord Stripe (test, puis à refaire en production)

Moyens de paiement : le code n'accepte que la carte (`payment_method_types: ["card"]`), pour l'abonnement comme
pour l'achat à l'unité. Activer un autre moyen dans le tableau de bord ne l'ajoute donc pas au checkout. Un
prélèvement SEPA pourrait rendre un abonnement actif avant d'être rejeté, plusieurs jours après.

1. **Facturation → Factures → Pied de page par défaut** : « TVA non applicable, art. 293 B du CGI ». Le code le
   met déjà sur chaque client qu'il crée ; ce réglage couvre un client créé à la main.
2. **Portail client** (Paramètres → Billing → Portail client) : **enregistrer** une configuration (sans elle,
   « Gérer mon abonnement » échoue : le code utilise la configuration par défaut). Activer : mise à jour du moyen de
   paiement, historique des factures, **résiliation en fin de période**. Désactiver le changement d'offre.
   N'offrir au client **aucune suspension** de son abonnement : seule une contestation suspend les prélèvements.
3. **Relances (Smart Retries)** : garder les relances automatiques, sans autre changement. Le délai de grâce
   affiché aux clients est `PAST_DUE_GRACE_DAYS` (7 jours, § 4 des CGV) ; la fin des relances ne doit pas tomber
   avant. Une facture retenue pendant un litige (collecte automatique désactivée) n'est pas relancée (supposé, S4 ;
   à confirmer par la recette 9e).
4. **Emails envoyés par Stripe** : le site envoie déjà ses propres emails (paiement échoué, confirmation 3-D Secure,
   résiliation). Désactiver les emails Stripe équivalents (« Envoyer un lien pour confirmer les paiements », emails
   d'échec de paiement) pour éviter les doublons. Garder les reçus de paiement Stripe (factures).
5. **Coordonnées publiques** (nom, adresse, email du support) : celles de l'éditeur, identiques à
   `NEXT_PUBLIC_LEGAL_*`.
6. **Paiements contestés** (à vérifier : emplacement et libellé supposés, dans les réglages Billing des
   abonnements) : s'il existe un réglage qui résilie l'abonnement ou marque la facture irrécouvrable quand un
   paiement est contesté, le laisser sur **« aucune action »**. Le code décide lui-même : suspension pendant le
   litige, reprise s'il est gagné, résiliation s'il est perdu. Une résiliation par Stripe rendrait la reprise
   impossible.
7. **Notifications de litige** (Paramètres → notifications par email ; libellé à vérifier) : vérifier que les
   emails de Stripe sur les litiges partent vers le propriétaire. Le code suspend les prélèvements mais ne répond
   pas au litige : sans réponse dans Stripe avant son échéance, il est perdu.

## 3. Recette en mode test sur un déploiement Preview Vercel

Compte Stripe : « environnement de test Immojudis ». Déjà créés le 09/11/2026 :

- produit `prod_Vb9wBbHMcjd77m` « Immojudis — offre Analyse » ;
- Price `price_1UZxcpA15i2ch0eFyrVWw4yk` : 59 €, l'ancien tarif, que le code refuse désormais. Créer sur le même
  produit un Price de 18 €, EUR, mensuel, « inclusive », avant la recette.

### Avant de commencer : quatre points à vérifier

- **Il n'existe plus de base de test permanente.** Le propriétaire la crée pour la recette (Supabase → Branches),
  y fait pointer les variables Supabase du Preview, puis la supprime à la fin : elle est facturée tant qu'elle
  existe.
- **La base du Preview ne doit pas être la base de production.** Les variables Supabase du Preview
  (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`…) doivent viser un projet de test : un abonnement de test écrit
  dans `user_subscriptions` ouvrirait un vrai accès Analyse.
- **Protection Vercel** : les Preview sont protégés (SSO). Stripe n'a pas de session Vercel : générer le secret
  « Protection Bypass for Automation » (Vercel → Projet → Settings → Deployment Protection) et l'ajouter à l'URL
  du webhook : `…/api/stripe/webhook?x-vercel-protection-bypass=<secret>`.
- **Emails** : le Preview n'a ni `SITE_URL`, ni `RESEND_API_KEY`, ni expéditeur. Sans eux le checkout reste fermé
  (règle du § 0). Les ajouter en cible Preview, avec un expéditeur de test, et ne s'inscrire qu'avec ses propres
  adresses.

### Variables Vercel (cible Preview, limitées à la branche de recette)

| Variable                     | Valeur                                                    |
| ---------------------------- | --------------------------------------------------------- |
| `STRIPE_SECRET_KEY`          | `sk_test_…` (Stripe → Développeurs → Clés API, mode test) |
| `STRIPE_ANALYSIS_PRICE_ID`   | `price_1UZxcpA15i2ch0eFyrVWw4yk`                          |
| `STRIPE_WEBHOOK_SECRET`      | `whsec_…` du point de terminaison de test                 |
| `SITE_URL`                   | URL du Preview                                            |
| `STRIPE_ANALYSIS_SALES_OPEN` | `true` (sans elle, la vente est fermée)                   |

Redéployer le Preview après chaque changement de variable.

### Scénarios (cartes de test Stripe)

| #   | Scénario                           | Comment                                                                                              | Attendu                                                                                                                                                                                                                  |
| --- | ---------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Souscription                       | `/offres`, carte `4242 4242 4242 4242`                                                               | Retour `/offres?checkout=success`, accès Analyse ouvert, email de confirmation de commande                                                                                                                               |
| 2   | Facture                            | Stripe → Factures                                                                                    | 18,00 €, aucune TVA, pied « TVA non applicable, art. 293 B du CGI »                                                                                                                                                      |
| 3   | 3-D Secure à la souscription       | carte `4000 0027 6000 3184`                                                                          | Checkout demande la confirmation, puis accès ouvert                                                                                                                                                                      |
| 4   | 3-D Secure au renouvellement (C10) | carte `4000 0027 6000 3184`, puis horloge de test (Stripe → Abonnement → « Run simulation ») +1 mois | Email « Confirmez le paiement de votre abonnement Immojudis », lien vers la page Stripe                                                                                                                                  |
| 5   | Échec de renouvellement            | changer la carte pour `4000 0000 0000 0341`, avancer d'un mois                                       | Email « paiement n'a pas abouti », accès gardé 7 jours puis suspendu                                                                                                                                                     |
| 6   | Résiliation                        | « Mon compte » → « Résilier mon abonnement »                                                         | Résiliation en fin de période, email de confirmation, accès jusqu'à la date                                                                                                                                              |
| 7   | Rétractation (C6, C9)              | demande de rétractation, exécutée deux fois depuis l'administration                                  | Le remboursement vise la charge de la dernière facture : Stripe accepte la lecture `expand: ["latest_invoice.payments"]` (sinon 409, § 7). La seconde exécution est refusée (409, demande close) : un seul remboursement |
| 8   | Remboursement total                | horloge de test +1 mois, puis Stripe → Paiement → Rembourser (total) le mois 1, puis le mois 2       | Mois 1 (facture antérieure) : accès gardé, événement « ignored ». Mois 2 (dernière facture) : accès retiré, abonnement résilié, aucun email « Confirmation de votre résiliation »                                        |
| 9   | Litige                             | carte `4000 0000 0000 0259`, voir « Scénario 9 » ci-dessous                                          | Accès et prélèvements suspendus à l'ouverture du litige, repris s'il est gagné                                                                                                                                           |
| 10  | Alerte quotidienne (C1)            | compte en fin d'essai avec une alerte quotidienne, puis souscription                                 | Alerte passée en hebdomadaire à la fin de l'essai, de nouveau quotidienne après l'abonnement                                                                                                                             |
| 11  | Webhook rejoué                     | Stripe → Webhooks → renvoyer un événement déjà traité                                                | Réponse 200 « duplicate », aucun second email                                                                                                                                                                            |
| 12  | Fermeture de la vente (§ 5)        | `STRIPE_ANALYSIS_SALES_OPEN=false` sur le Preview, redéployer, puis renouvellement (horloge de test) | Souscription fermée ; l'abonné du scénario 1 garde l'accès Analyse après le renouvellement                                                                                                                               |

Compléments du scénario 8 (remboursements, rétractation et litige) :

- **Critère d'arrêt** : si le remboursement total du mois 2 finit « ignored » avec
  `reason: "not_latest_invoice_payment"` dans les journaux Vercel, la supposition du code sur le paiement de facture
  remboursé (statut `paid` ou date de règlement renseignée) est fausse : ne pas ouvrir les abonnements.
- **Paiement de la facture remboursée** : le lire directement chez Stripe (facture du mois 2, ou
  `GET /v1/invoice_payments?invoice=in_…`) et vérifier que, après le remboursement, son statut est toujours `paid`
  ou que sa date de règlement (`status_transitions.paid_at`) est renseignée.
- **Rétractation en remboursement intégral** : refaire le scénario 7 en mode « intégral » et vérifier que
  l'événement `charge.refunded` qui suit finit « processed », pas « failed » (Stripe → Webhooks).
- **Litige perdu** : carte `4000 0000 0000 0259`, puis la preuve de test qui fait perdre le litige
  (`losing_evidence`, à vérifier dans la documentation Stripe) ; vérifier que l'abonnement est résilié avec le
  commentaire de résiliation `immojudis:revocation:dispute_lost` et qu'aucun email « Confirmation de votre
  résiliation » ne part.
- **Résiliation pendant un litige** (supposé, à confirmer en mode test) : le parcours de résiliation du portail
  Stripe accepte un abonnement dont l'accès est suspendu chez nous (chez Stripe, il est encore `active` ou
  `past_due`). Litige ouvert (carte `4000 0000 0000 0259`) : « Mon compte » → « Résilier mon abonnement » doit
  ouvrir la résiliation en fin de période, et l'email « Confirmation de votre résiliation » dire que l'accès Analyse
  reste suspendu tant que la contestation est en cours.
- **Nouvel abonnement pendant un litige** : litige ouvert, `/offres` (si le bouton de souscription est visible) ou
  un appel direct à `/api/billing/checkout` doit être refusé (409) avec le message « Un paiement de votre compte
  est en cours de contestation auprès de votre banque. Un nouvel abonnement sera possible à la fin de la
  contestation. », sans page de paiement Stripe.
- **Résiliation d'un abonnement impayé ou incomplet** (supposé, à confirmer en mode test) : le parcours de
  résiliation du portail Stripe accepte un abonnement `unpaid` (relances épuisées, carte `4000 0000 0000 0341`
  puis horloge de test jusqu'à la fin des relances) ou `incomplete` (premier paiement non confirmé). « Mon
  compte » → « Résilier mon abonnement » doit ouvrir la résiliation en fin de période, et l'email « Confirmation
  de votre résiliation » dire que l'accès Analyse reste suspendu tant que le paiement en attente n'est pas réglé.
  Si Stripe refuse, l'écran affiche un message d'erreur (en général « Résiliation indisponible ») : le signaler
  au développeur.
- **Consigne aux opérateurs** : pour un remboursement ordinaire, ne pas résilier l'abonnement à la main dans Stripe
  avant de rembourser. Le remboursement total de la dernière facture le résilie tout seul, avec le commentaire
  `immojudis:revocation:refund` ; une résiliation manuelle préalable n'a pas ce commentaire et fait partir l'email
  « Confirmation de votre résiliation ». Un remboursement intégral du mois en cours coupe toujours l'abonnement,
  même pour un geste commercial. Pour un geste commercial sans coupure, rembourser une partie du montant ou offrir
  le mois suivant, jamais le mois entier.
- **Abonnement pas encore rattaché au compte** : quand un remboursement total arrive avant que la ligne du compte
  porte l'abonnement payé (webhooks du checkout en retard ou en échec ; ligne vide, ou qui porte encore un ancien
  abonnement), il est cherché chez Stripe parmi ceux du client. Celui dont la dernière facture est remboursée est
  résilié. Les événements du checkout qui arrivent ensuite n'ouvrent pas l'accès et n'envoient pas de confirmation de
  commande. L'accès dû à un autre abonnement ne change pas, et un nouvel abonnement ouvre l'accès normalement. Aucun
  abonnement chez ce client : événement ignoré (`reason: "no_stripe_subscription"`).

### Scénario 9 : litige, suspension des prélèvements

Mode test, sur le Preview, avec une horloge de test Stripe. Attendu commun : chaque événement `charge.dispute.*`
finit « processed » (Stripe → Développeurs → Webhooks). Les étapes se jouent dans l'ordre où elles sont écrites ;
leurs lettres ne sont que des repères.

- **Rapprochement** : il se lance à la main (`docs/runbooks/billing-reconciliation-mismatch.md`, « Fin de
  l'incident »). Son résumé se lit dans la réponse de la commande, ou par la requête de l'étape 4 de ce runbook-là.
  Il compare les dates de l'horloge de test à l'heure réelle : après plusieurs mois d'avance, un abonnement
  `past_due` reste « dans le délai de grâce » pour lui. Un litige ouvert sur un impayé au-delà du délai de grâce ne
  peut donc pas s'observer ici.
- **Isolement** : chaque sous-scénario a son propre client et sa propre horloge. À la fin de chacun, résilier
  l'abonnement de test (ou lever la suspension fictive). Le rapprochement lit tous les abonnements du compte de
  test, et son alerte est unique : vérifier le **type** d'écart dans `kinds` (ou `expectedKinds`) du résumé du
  passage, et le détail du rapport d'administration pour l'abonnement (`/api/admin/billing-reconciliation`, relu par
  le développeur), jamais l'état global de l'alerte. La résolution de l'alerte se joue en tout dernier (9n).
- **Contestation construite** (supposé, à vérifier en mode test : faisabilité du paiement ponctuel dans le tableau
  de bord) : la carte `4000 0000 0000 0259` conteste le paiement au moment où il est fait, et un abonnement contesté
  dès son premier paiement n'a pas de facture ouverte à retenir. Pour obtenir une facture ouverte retenue avec un
  vrai litige :
  1. souscrire avec `4242 4242 4242 4242` ;
  2. remplacer le moyen de paiement par défaut du client par `4000 0000 0000 0341` ;
  3. avancer l'horloge jusqu'à l'échéance : facture ouverte, abonnement `past_due` ;
  4. créer dans le tableau de bord un paiement ponctuel pour ce client avec `4000 0000 0000 0259`. Le litige
     s'ouvre sur ce paiement, que le code traite comme un paiement de l'abonnement (toute charge du client qui n'est
     pas un achat à l'unité) : suspension posée, facture ouverte retenue.

  9e, 9m, 9f, 9g et 9k se jouent chacun sur un abonnement ainsi construit. Le repli à repère fictif (`dp_test`) ne
  sert plus qu'au brouillon (9l) et à la suspension d'un abonnement `unpaid` (9e).

Étapes :

- **9a Ouverture** : souscrire avec `4000 0000 0000 0259`.
  - Chez Stripe : abonnement toujours `active`, encaissement suspendu, comportement « annuler les factures », sans
    date de reprise, métadonnée `immojudis_dispute_pause = dp_…` (S6 : la pose émet
    `customer.subscription.updated`).
  - Mon compte : avertissement « Abonnement suspendu », qui commence par « Votre banque nous a informés de la
    contestation d’un paiement de votre abonnement », bouton « Résilier mon abonnement » présent, pas de
    « prochaine échéance », pas d'avertissement de paiement échoué, pas de texte de fin d'essai.
  - **Si la suspension manque** (le litige a pu être traité avant que la ligne du compte porte l'abonnement) :
    noter l'ordre des événements, renvoyer `charge.dispute.created` (geste de la section
    `stripe_active_payment_disputed` du runbook de rapprochement) et prévenir le développeur. Si le renvoi pose la
    suspension, poursuivre la recette.
- **9j Rapprochement pendant le litige** (même abonnement) : lancer le rapprochement à la main. Résumé du premier
  passage : `alert: "clear"`, `expectedKinds.stripe_collection_paused_dispute_open = 1`, aucun autre écart pour cet
  abonnement. Puis :
  - ajouter une date de reprise à la suspension : le contrôle suivant sort `stripe_dispute_pause_misconfigured`
    dans `kinds`. Retirer la date, et noter si le tableau de bord le permet sans lever la suspension (S16). Si S16
    est faux (la suspension est levée), la reposer aussitôt par la procédure « Poser la suspension à la main », avec
    l'identifiant du litige de 9a ;
  - même essai avec le comportement « garder en brouillon » au lieu de « annuler les factures », puis remettre
    « annuler les factures ». Le contrôle suivant redonne `stripe_collection_paused_dispute_open` attendu.
- **9i Rejeu** (même abonnement) : renvoyer depuis Stripe le `charge.dispute.created` de 9a : « duplicate », aucun
  nouvel appel.
- **9c Échéance pendant la suspension** (même abonnement) : horloge +1 mois.
  - Facture du mois annulée (ou absente), **aucun prélèvement**, accès toujours suspendu.
  - Noter si la facture annulée porte un numéro (S13, question comptable).
- **9d Litige gagné** (même abonnement) : preuve de test gagnante.
  - Suspension levée, métadonnée effacée, accès rouvert le jour même (le code synchronise l'abonnement lui-même),
    **rien prélevé ce jour-là**.
  - Lancer le rapprochement **tout de suite**, avant d'avancer l'horloge : aucun écart pour cet abonnement, et
    `expectedKinds` sans `stripe_collection_paused_dispute_open`.
  - Remplacer le moyen de paiement par `4242 4242 4242 4242` (la carte `…0259` contesterait chaque paiement :
    supposé). Puis horloge jusqu'à la date habituelle : un seul prélèvement, du prix mensuel (18 €), à cette date,
    sans rattrapage du mois suspendu (S1). Résilier l'abonnement.
- **9b Demande d'information** (nouvel abonnement) : carte de test qui ouvre une demande d'information (point
  S14). Même attendu qu'en 9a. Puis clôture sans contestation (`warning_closed`) : suspension levée, accès rouvert.
  Noter si le passage en contestation garde le même litige ou en ouvre un nouveau (S8). Résilier l'abonnement.
- **9e Impayé puis litige** (contestation construite).
  - La facture ouverte passe à « collecte automatique désactivée », métadonnée `immojudis_dispute_hold`. Horloge
    au-delà du calendrier des relances : aucune tentative sur cette facture, aucune résiliation pour impayé,
    l'abonnement reste `past_due` (S2, S3, S4).
  - Puis litige gagné : les relances de cette facture reprennent ; noter le moment de la première tentative (S5).
    Résilier l'abonnement.
  - **Suspension d'un abonnement `unpaid`** (S2, nouvel abonnement) : carte `4000 0000 0000 0341`, horloge au-delà
    du calendrier des relances, sans aucune retenue, jusqu'au passage en `unpaid` (si le réglage des relances le
    prévoit). Puis poser à la main la suspension (procédure « Poser », `dp_test`) : noter si Stripe l'accepte. Lever
    à la main, puis résilier l'abonnement.
- **9l Brouillon retenu** (nouvel abonnement, repli `dp_test`) : avancer l'horloge jusqu'à l'échéance (brouillon
  créé, pas encore finalisé : environ une heure, supposé). Poser alors à la main la suspension et la retenue du
  brouillon (procédure « Poser », `dp_test`). Avancer de deux jours : toujours brouillon, aucun prélèvement (S3).
  Lever à la main (procédure « Lever ») : brouillon intact, toujours retenu. Résilier l'abonnement.
- **9m Facture relancée pendant la suspension** (contestation construite) : réactiver à la main la collecte
  automatique de la facture retenue. Noter si Stripe tente un prélèvement (S3). Le rapprochement sort
  `stripe_invoice_collecting_during_dispute` dans `kinds`, et le rapport d'administration le donne pour cet
  abonnement. Remettre la retenue (procédure « Poser », étape 3) : l'écart disparaît au contrôle suivant. Résilier
  l'abonnement.
- **9f Résiliation pendant la suspension** (contestation construite) : « Résilier mon abonnement ».
  - Résiliation programmée (S7) ; l'email de confirmation dit qu'aucun prélèvement n'aura lieu d'ici là et que
    l'accès reste suspendu pendant la contestation.
  - Puis litige gagné : accès rouvert jusqu'à la date de fin ; facture retenue **toujours retenue** ; aucun
    prélèvement.
  - Puis annuler la résiliation (portail Stripe, ou tableau de bord) : le rapprochement suivant sort
    `stripe_invoice_held_without_suspension` dans `kinds` pour cet abonnement. Résilier l'abonnement
    immédiatement.
- **9g Litige perdu pendant la suspension** (contestation construite) : preuve de test perdante.
  - Abonnement résilié avec le commentaire `immojudis:revocation:dispute_lost`, aucun email de résiliation.
  - Horloge au-delà du calendrier des relances : facture retenue jamais prélevée (S12).
  - Lancer le rapprochement : aucun écart pour ce compte.
- **9k Levée manuelle pendant un litige** (contestation construite) : lever la suspension à la main dans le tableau
  de bord. Le rapprochement sort `stripe_active_payment_disputed` et `stripe_invoice_held_without_suspension` dans
  `kinds` pour cet abonnement. Reposer la suspension (procédure « Poser ») : au contrôle suivant, l'abonnement
  redevient `stripe_collection_paused_dispute_open` dans `expectedKinds`, sans écart non attendu. Résilier
  l'abonnement.
- **9h Suspension manuelle** (nouvel abonnement, sans litige) : dans le tableau de bord, suspendre l'encaissement.
  - Accès suspendu, **pas** d'avertissement de contestation dans Mon compte.
  - Rapprochement : `stripe_collection_paused_manually` dans `kinds`.
  - Levée manuelle : accès rouvert par `customer.subscription.updated` (S6, levée). Résilier l'abonnement.
- **9n Résolution de l'alerte** (en tout dernier) : tous les abonnements de test résiliés, aucune suspension
  fictive restante. Deux passages du rapprochement sans écart non attendu (`discrepancyCount: 0`), à plus de
  2 heures d'intervalle : alerte résolue.

**Critère d'arrêt** : dans ces cas, ne pas ouvrir les paiements.

- En 9c, 9e, 9f, 9g ou 9l : un prélèvement pendant la suspension ou d'une facture retenue, un brouillon retenu
  finalisé, ou une résiliation pour impayé d'une facture retenue.
- En 9d : un prélèvement le jour de la reprise, ou, à l'échéance suivante, un montant autre que le prix mensuel
  (rattrapage).
- En 9a : une suspension qui manque encore après le renvoi de `charge.dispute.created`.
- Au premier passage de 9j : un écart non attendu pour l'abonnement.
- En 9e : Stripe refuse la suspension (événement `failed`), sur l'abonnement `past_due` ou `unpaid`.
- En 9f, 9k ou 9m : un type d'écart annoncé qui ne sort pas ; en 9k, un écart qui ne redevient pas attendu après la
  repose ; en 9h, un accès qui ne revient pas après la levée.
- En 9f : le portail refuse de résilier un abonnement dont l'encaissement est suspendu.
- Un écart restant pour l'abonnement après 9d (avant l'avance de l'horloge) ou après 9g ; en 9n, une alerte qui
  ne se résout pas.

**Comportements de Stripe supposés, à confirmer par ce scénario** (le code repose dessus). Une observation sans
critère d'arrêt se note et va au développeur :

| N°  | Supposition                                                                                                                                                                                                                                           | Où                       | Arrêt si                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------- |
| S1  | Avec « annuler les factures », les échéances de la suspension sont créées puis annulées : aucune dette, cycle inchangé. Après la levée, la facture suivante tombe à la date habituelle                                                                | 9c, 9d                   | prélèvement en 9c ; le jour de la reprise ou rattrapage en 9d   |
| S2  | Stripe accepte une suspension sur un abonnement `past_due` ou `unpaid`                                                                                                                                                                                | 9e                       | suspension refusée                                              |
| S3  | La suspension n'arrête ni les relances d'une facture ouverte déjà émise, ni la finalisation d'un brouillon déjà créé (raison de la retenue)                                                                                                           | 9e, 9l, 9m               | prélèvement d'une facture retenue, brouillon retenu finalisé    |
| S4  | Une facture ouverte à « collecte automatique désactivée » n'est plus relancée et ne fait pas résilier l'abonnement pour impayé                                                                                                                        | 9e                       | tentative ou résiliation pour impayé                            |
| S5  | Réactiver la collecte automatique d'une facture ouverte relance-t-il tout de suite, au prochain créneau, ou déclare-t-il les relances épuisées ?                                                                                                      | 9e                       | aucun (observation)                                             |
| S6  | La pose et la levée de la suspension émettent `customer.subscription.updated`                                                                                                                                                                         | 9a (pose), 9h (levée)    | suspension absente après renvoi (9a) ; accès non rouvert (9h)   |
| S7  | Le portail résilie un abonnement dont l'encaissement est suspendu                                                                                                                                                                                     | 9f                       | résiliation refusée                                             |
| S8  | Une demande d'information émet `charge.dispute.created` ; son passage en contestation garde le même litige ou en ouvre un nouveau                                                                                                                     | 9b                       | aucun (observation)                                             |
| S9  | Un retrait de la contestation par le porteur de la carte clôt le litige en `won`                                                                                                                                                                      | non testable, surveiller | aucun                                                           |
| S10 | Un réglage du tableau de bord résilie l'abonnement ou marque la facture irrécouvrable sur litige (§ 2, point 6)                                                                                                                                       | réglages                 | réglage impossible à laisser sur « aucune action »              |
| S11 | Les filtres `subscription` et `status` de la liste des factures, et `payment_intent` de la liste des litiges, se comportent comme le SDK le décrit                                                                                                    | 9e, 9j, 9m               | écart non attendu au premier passage de 9j ; type absent en 9m  |
| S12 | Une facture retenue d'un abonnement résilié n'est jamais prélevée                                                                                                                                                                                     | 9g                       | prélèvement de la facture retenue                               |
| S13 | Les factures annulées pendant la suspension portent un numéro (point comptable)                                                                                                                                                                       | 9c                       | aucun (observation)                                             |
| S14 | Cartes et preuves de test : `4000 0000 0000 0259` (litige), une carte « demande d'information », les preuves gagnante et perdante                                                                                                                     | documentation Stripe     | aucun                                                           |
| S15 | Un essai Stripe qui se terminerait pendant une suspension verrait sa première facture annulée : l'accès reviendrait à la reprise sans premier paiement. Sans objet : la session de paiement ouverte par le site ne porte aucun réglage d'essai Stripe | non testé                | aucun (sans objet)                                              |
| S16 | Le tableau de bord permet de retirer la seule date de reprise d'une suspension, sans lever la suspension                                                                                                                                              | 9j                       | aucun : sinon reposer par « Poser », et prévenir le développeur |

**Consignes aux opérateurs** (contestation) :

- Ne jamais lever à la main une suspension qui porte `immojudis_dispute_pause` tant qu'un litige de cet
  abonnement est ouvert.
- Litige perdu : ne résilier à la main que l'abonnement réglé par le paiement contesté. Si la suspension est posée sur
  un autre abonnement, la lever sans résilier (`docs/runbooks/billing-reconciliation-mismatch.md`,
  `stripe_dispute_pause_unconfirmed`, étape 3).
- Ne jamais donner de date de reprise à la suspension d'un abonnement en contestation, ni lui retirer le
  comportement « annuler les factures » : Stripe reprendrait les prélèvements à cette date, même pendant le
  litige.
- Ne jamais réactiver à la main la collecte automatique d'une facture qui porte `immojudis_dispute_hold`, hors des
  procédures de `docs/runbooks/billing-reconciliation-mismatch.md` (« Procédures manuelles (contestation) »).
- Ne jamais finaliser à la main un brouillon retenu pour un litige : la reprise le relâcherait comme une facture
  ouverte, et il serait prélevé.
- Ne jamais rouvrir l'accès à la main pendant un litige ouvert (`docs/runbooks/stripe-webhook-unhealthy.md`,
  « Remise en état », geste 3).
- Une suspension posée à la main (sans repère) coupe l'accès du client et n'est jamais levée par le code : la
  lever ou résilier, ne jamais la laisser sans décision.

La page `/admin/compliance`, panneau « Activation commerciale », doit tout afficher prêt sur le Preview.

## 4. Passage en production

1. Société créée et identité légale publiée (`NEXT_PUBLIC_LEGAL_*`, condition P1 du 31/10).
2. Migrations appliquées en production, vérifiées une par une : `20261110140000`, `20261110140100`,
   `20261113100000` (marqueur de fréquence des alertes, C1).
3. Stripe en mode **live** : refaire le § 2, créer le produit et le Price (mêmes caractéristiques), créer le webhook
   vers `https://immojudis.com/api/stripe/webhook` avec les événements du § 1.
4. Vercel, cible **Production** : `STRIPE_SECRET_KEY` (`sk_live_…`, type « sensitive » ; le build refuse toute
   autre clé), `STRIPE_WEBHOOK_SECRET` (celui du point de terminaison en mode **live**),
   `STRIPE_ANALYSIS_PRICE_ID`. Poser `STRIPE_ANALYSIS_SALES_OPEN=true` en dernier : c'est elle qui ouvre la vente.
   Retirer `ALLOW_INCOMPLETE_LAUNCH_CONFIG`
   (il faut pour cela le § 6, `ADMIN_MFA_REQUIRED=true`). Redéployer.
5. Premier paiement réel avec sa propre carte, puis remboursement total depuis Stripe (il vise la dernière facture,
   donc coupe) : vérifier la facture, l'accès retiré, l'abonnement résilié avec le commentaire de résiliation
   `immojudis:revocation:refund`, et l'absence d'email « Confirmation de votre résiliation ». Même critère d'arrêt
   qu'au scénario 8 : si l'événement `charge.refunded` finit « ignored » avec `reason: "not_latest_invoice_payment"`,
   fermer la vente (§ 5).
6. Critère d'arrêt, après le premier paiement réel puis le lendemain : lire les alertes `stripe.webhook.rejected`
   (notifications refusées : secret ou mode mal posé) et `stripe.webhook.unrecovered` (notification restée en
   échec), dans `/admin/operations` ou par la requête :

   ```sql
   select alert_key, severity, first_seen_at, details
   from public.operational_alerts
   where alert_key in ('stripe.webhook.rejected', 'stripe.webhook.unrecovered') and status = 'open';
   ```

   - `stripe.webhook.rejected` : fermer la vente (§ 5) si le détail compte au moins un `mode_mismatch`, ou si
     des livraisons de Stripe sont en 400 sur le point de terminaison du mode réel (tableau de bord de Stripe). Des
     `signature_invalid` seuls, avec des livraisons de Stripe en 200, ne ferment pas la vente : n'importe qui peut envoyer
     deux requêtes mal signées. Même critère que la section `stripe.webhook.rejected` de
     `docs/runbooks/stripe-webhook-unhealthy.md`, à suivre ensuite.
   - `stripe.webhook.unrecovered` : suivre sa section dans `docs/runbooks/stripe-webhook-unhealthy.md`.

### Avant la mise en ligne de l'email de résiliation envoyé dès la demande

À faire une seule fois, juste avant la mise en ligne de la version qui confirme aussi une résiliation portée par
sa seule date de fin (`cancel_at`). Une résiliation demandée avant cette version ne déclenche plus aucun email, pas
même à son échéance.

1. Dans Stripe, en production, relever les abonnements encore actifs dont la fin est programmée.
2. Pour chacun, chercher « Confirmation de votre résiliation » dans les emails envoyés (Resend).
3. Aucun email trouvé : confirmer la résiliation au client par écrit, à la main, avec la date de fin lue dans
   Stripe.
4. Refaire l'étape 1 juste après la mise en ligne, pour les demandes arrivées entre-temps.

Pour programmer soi-même une fin dans Stripe, choisir la fin de la période en cours : l'email de confirmation le dit
ainsi.

## 5. Retour arrière

- **Fermer la vente** sans toucher aux abonnés : dans Vercel, cible Production, passer
  `STRIPE_ANALYSIS_SALES_OPEN` à `false` (ou la retirer), puis redéployer. Le checkout se ferme (`analysisCheckoutReadiness`), les
  textes repassent en « pas encore ouverte », et le panneau « Activation commerciale » de `/admin/compliance`
  affiche « Vente fermée ». Le Price reste reconnu et le rapprochement continue : les abonnés en cours gardent leur
  accès, leurs renouvellements, le portail et la résiliation.
- **Rouvrir la vente** : passer `STRIPE_ANALYSIS_SALES_OPEN` à `true`, puis redéployer. Retirer la variable ne
  rouvre pas la vente : absente, la vente est fermée.
- **Ne jamais retirer `STRIPE_ANALYSIS_PRICE_ID` pour fermer la vente.** Sans lui, le Price des abonnés n'est plus
  reconnu : leur prochain événement d'abonnement les fait passer en Découverte alors qu'ils sont prélevés
  (`isRecognisedAnalysisPrice`, `src/lib/billing.ts`), et le rapprochement quotidien signale chaque
  abonnement en `unknown_price`. Pour changer de Price, ajouter d'abord l'ancien à
  `STRIPE_ANALYSIS_LEGACY_PRICE_IDS`, puis remplacer `STRIPE_ANALYSIS_PRICE_ID`.
- **Ne pas** supprimer le webhook ni la clé secrète tant qu'un abonnement existe : les renouvellements,
  résiliations et remboursements ne seraient plus répercutés sur les accès.
- Secret compromis : `docs/runbooks/fuite-secret-ou-donnees.md`.
- Écart entre Stripe et la base : la réconciliation quotidienne (`/api/cron/billing-reconciliation`) le signale ;
  rejouer les événements manqués depuis Stripe → Webhooks. Un renvoi ne fait traiter qu'un événement jamais reçu
  ou en échec : un événement déjà traité ou ignoré est reconnu comme un doublon et rien n'est refait.
- Alertes de facturation : `docs/runbooks/stripe-webhook-unhealthy.md` (`stripe.webhook.unhealthy`, `.rejected`,
  `.unrecovered`) et `docs/runbooks/billing-reconciliation-mismatch.md`.

## 6. Second facteur de l'administration (actions du propriétaire)

Tant que le second facteur n'est pas exigé alors que le paiement est ouvert, ou que
`INFORMATION_AGENT_OUTBOUND_ENABLED=true`, l'accueil de `/admin` affiche l'avertissement « Second facteur non
exigé ». Un mot de passe volé suffirait pour agir sur les abonnés, écrire à des avocats ou décider au registre des
pièces. L'avertissement ne bloque rien. Il disparaît quand `ADMIN_MFA_REQUIRED=true` est déployé (étape 3).

Faire les quatre étapes dans cet ordre, sans en sauter : chaque interrupteur refuse une session sans second facteur,
et l'enrôlement doit donc précéder les trois autres.

1. **Enrôler le TOTP** : se connecter en administrateur, ouvrir `/admin/securite`, scanner le QR code avec une
   application d'authentification, saisir le code à 6 chiffres. Garder la « clé de saisie manuelle » affichée
   sous le QR code en lieu sûr (ou l'enregistrer dans une seconde application) : sans elle, perdre le téléphone
   ferme l'administration une fois les étapes 2 et 3 faites. Dès cet enrôlement, l'écran « Code de vérification » est demandé à chaque
   ouverture de l'administration.
2. **Interrupteur en base** : dans l'éditeur SQL de Supabase (rôle propriétaire de la base), exécuter
   `select app_private.set_admin_mfa_required(true);`. La fonction refuse tant qu'aucun administrateur n'a de
   facteur vérifié (étape 1). Ensuite, les droits d'administrateur en base exigent une session `aal2`.
3. **Interrupteur de l'application** : dans Vercel, cible Production, poser `ADMIN_MFA_REQUIRED=true`, retirer
   `ALLOW_INCOMPLETE_LAUNCH_CONFIG` si les mentions légales sont complètes, puis redéployer. Les routes
   d'administration refusent alors toute session sans le code (`aal1`), même appelées directement.
4. **Registre des pièces** : dans l'éditeur SQL, exécuter
   `select app_private.set_fact_registry_decisions_second_factor(true);`. Une décision au registre exige alors une
   session `aal2` (voir `docs/runbooks/registre-des-pieces-r2c.md`).

Vérifier : se déconnecter, se reconnecter, le code TOTP est demandé ; l'accueil de `/admin` n'affiche plus
l'avertissement.

Retour arrière (perte du facteur) : `select app_private.set_admin_mfa_required(false);` et
`select app_private.set_fact_registry_decisions_second_factor(false);` dans l'éditeur SQL, puis
`ADMIN_MFA_REQUIRED` retiré dans Vercel et redéploiement. Réenrôler un facteur, puis reprendre à l'étape 2.

## 7. Rétractation refusée (409)

Le bouton « Exécuter la rétractation » (Conformité, demandes RGPD et rétractations) lit tout chez Stripe avant
d'agir, et refuse sans rien changer (409) quand le compte n'a ni abonnement Stripe ni achat à l'unité visé (la
demande reste ouverte : la clôturer avec ses motifs ; voir `docs/runbooks/demandes-de-droits.md`, qui décrit aussi
la rétractation d'un achat à l'unité), et dans cinq cas :

- « Plus de 100 paiements pour ce client » : la recherche d'un remboursement déjà émis ne couvrirait pas tous
  ses paiements ;
- « Paiement de la facture … introuvable parmi ceux du client » : la dernière facture a encaissé, mais sa charge
  n'est pas retrouvée ;
- « Dernière facture de l'abonnement illisible » : Stripe n'a pas rendu la facture avec ses paiements ;
- « Période d'abonnement commencée après l'envoi de la rétractation » : l'abonnement s'est renouvelé depuis, et le
  bouton ne rembourse qu'une facture ; ou le client a souscrit un nouvel abonnement. Si la demande vise un abonnement
  antérieur, déjà terminé, ne pas toucher à celui en cours : sauter l'étape 2, ne rembourser à l'étape 3 que les
  paiements de l'abonnement visé, et vérifier à l'étape 4 que l'abonnement en cours est intact ;
- « Paiement … contesté auprès de la banque » : Stripe ne rembourse pas un paiement contesté. Commencer par l'étape 1 :
  si un remboursement existe déjà, ne pas accepter le litige, y répondre avec la preuve du remboursement. Sinon, litige
  ouvert : dans Stripe, l'accepter (la banque rend la somme au client) ou attendre sa clôture ; résilier sans attendre (étape 2).
  Litige perdu : la banque a déjà rendu la somme, ne rien rembourser de plus (étapes 2, 4 et 5). Litige gagné :
  relancer le bouton, ou rembourser à la main si l'abonnement a changé depuis.

La même marche sert quand le panneau n'arrive pas à lire les faits d'une demande, même après « Réessayer ». Achat à
l'unité : vérifier l'étape 1, rembourser dans Stripe ce qui reste du paiement de l'achat, puis passer à l'étape 5.

Dans ces cas, la rétractation se traite à la main, par le propriétaire, dans cet ordre :

1. **Vérifier qu'aucun remboursement n'est déjà émis** pour cette demande : Stripe → Clients → le client →
   chaque paiement remboursé, onglet des remboursements ; chercher la métadonnée `withdrawal_request_id` égale à
   l'identifiant de la demande. S'il en existe un, ne pas rembourser ce paiement une seconde fois ; s'il ne reste aucun autre paiement dû,
   passer à l'étape 4.
2. **Résilier dans Stripe** : Clients → le client → Abonnement → Annuler l'abonnement → **immédiatement**, sans
   cocher de remboursement dans cette boîte (le remboursement est fait à l'étape suivante, avec sa métadonnée).
3. **Rembourser la charge de la dernière facture**, et elle seule sauf abonnement renouvelé (plus bas) : Abonnement → Factures → dernière facture → son
   paiement (`ch_…`). Montant : tout (mode « intégral ») ou la part non fournie (mode « prorata » : jours restants
   à la date d'envoi de la demande ÷ jours de la période, un jour entamé est dû), moins ce qui a déjà été remboursé sur cette charge.
   Poser la métadonnée, ce que fait la CLI Stripe (mode réel) :

   ```bash
   stripe refunds create --live --charge ch_… --amount <centimes> \
     -d "metadata[reason]=contract_withdrawal" \
     -d "metadata[withdrawal_request_id]=<identifiant de la demande>"
   ```

   Abonnement renouvelé depuis l'envoi : rembourser ainsi la facture de la période où la demande a été envoyée, puis
   en entier chaque facture payée dont la période commence après l'envoi, avec la même métadonnée sur chacune.

   La métadonnée est ce qui empêche une exécution ultérieure depuis l'administration de rembourser une seconde fois.

4. **Vérifier la fin d'accès par le webhook** : Stripe → Développeurs → Webhooks → le point de terminaison réel :
   `customer.subscription.deleted` (et `charge.refunded` pour un remboursement intégral) sont livrés en 200. Puis,
   en lecture seule : `select status, current_period_end from public.user_subscriptions where user_id = '<compte>';`
   donne `cancelled` et une date passée.
5. **Clore la demande** dans Conformité : statut « Traitée », code de résolution `withdrawal_executed_manually`,
   notes : motif du refus 409, identifiant et montant du remboursement, date de la résiliation. Puis informer la
   personne sur un support durable (`docs/compliance-phase-6.md`, « Procédure opérateur », étapes 6 et 7).

## 8. Achat d'une vente à l'unité (9 € TTC, lot 3)

Un compte gratuit qui a utilisé son déblocage gratuit peut acheter le déblocage d'une autre vente : 9 € TTC,
paiement unique. Le déblocage n'est accordé **que par le webhook** (`checkout.session.completed`), jamais au retour
du navigateur. Vente plus débloquable ou déjà débloquée au paiement, ou retirée ensuite : pas de remboursement
automatique, un **crédit** qui débloque une autre vente (`POST /api/sales/[id]/unlock`). Les achats payés depuis
moins de 30 jours sont déduits du **premier** mois d'abonnement Analyse (bon Stripe à usage unique, plafonné à
18 €).

### Ce que le code exige

L'achat ne s'ouvre que si `saleUnlockCheckoutReadiness` (`src/lib/sale-unlock-checkout-readiness.ts`) ne signale
rien : toute la configuration du § 0 **sauf** `STRIPE_ANALYSIS_SALES_OPEN`, plus `STRIPE_SALE_UNLOCK_PRICE_ID` et
`STRIPE_SALE_UNLOCK_SALES_OPEN=true`. Fermé par défaut : sans ces deux variables, l'offre répond
`saleUnlock.open: false` et `POST /api/billing/sale-unlock-checkout` répond 503 sans rien écrire. Le Price est relu
avant chaque session : **actif, paiement unique (`one_time`), EUR, 900 centimes, « inclusive »**
(`resolveConfiguredSaleUnlockPrice`, `src/lib/billing.ts`).

Remboursement et litige sont aiguillés par la métadonnée `purpose` du PaymentIntent (`sale_unlock`, posée par la
session) : un remboursement ou un litige d'achat ne touche **jamais** l'abonnement du compte, et inversement.

### Mise en place, dans l'ordre (test d'abord, puis production)

1. **Migrations** `20261122100000_sale_unlock_purchases.sql` et `20270105001500_sale_unlock_and_analyse_prices.sql`
   (prix) appliquées (par le propriétaire). Sans elles, l'achat
   échouerait à la réservation : ne pas ouvrir l'interrupteur avant.
2. **Stripe** : créer le produit « Immojudis — déblocage d'une vente », puis son Price : 9,00 €, EUR,
   **paiement unique**, comportement fiscal **« inclusive »**. Relever l'identifiant du Price (`price_…`) et celui du
   produit Analyse existant (`prod_…`, en test : `prod_Vb9wBbHMcjd77m`).
3. **Webhook** : rien à ajouter, les événements du § 1 suffisent.
4. **Vercel** (Preview pour la recette, puis Production) : `STRIPE_SALE_UNLOCK_PRICE_ID`, et
   `STRIPE_ANALYSIS_PRODUCT_ID` (facultatif, limite le bon de déduction au produit Analyse). Redéployer : l'achat
   reste fermé.
5. **Ouvrir** : `STRIPE_SALE_UNLOCK_SALES_OPEN=true`, redéployer. Fermer : retirer la variable (ou toute autre
   valeur), redéployer. Fermer n'arrête ni le webhook, ni les remboursements, ni l'usage des crédits. Le rapprochement
   quotidien contrôle les achats avec ou sans le Price.

### Scénarios de recette (mode test, compte gratuit dont le déblocage gratuit est utilisé)

| #   | Scénario                     | Attendu                                                                                                                                         |
| --- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Achat, carte `4242…`         | Retour sur la fiche (`?unlock_checkout=success`), vente débloquée après le webhook, email de confirmation (montant, TVA, renonciation), facture |
| 2   | Abandon puis nouvel achat    | La session ouverte est reproposée ; expirée, une nouvelle est créée                                                                             |
| 3   | Vente retirée avant paiement | Paiement accepté, crédit sur le compte, email expliquant le crédit ; le crédit débloque une autre vente sans payer                              |
| 4   | Remboursement total          | Déblocage retiré ; un abonnement Analyse du même compte n'est pas touché                                                                        |
| 5   | Litige (carte `…0259`)       | Déblocage suspendu ; abonnement non touché                                                                                                      |
| 6   | Souscription Analyse ensuite | Le premier mois porte la remise des achats des 30 derniers jours (au plus 18 €), pas les suivants ; même remise pour un ancien abonné           |
| 6 b | Souscription après 2 achats  | 0 € aujourd'hui, carte demandée, abonnement actif, email de confirmation, « Débité le … : 0,00 € TTC » dans l'email ; 18 € au renouvellement    |
| 7   | Interrupteur retiré          | Bouton d'achat absent, `POST /api/billing/sale-unlock-checkout` en 503                                                                          |

### Avant de rembourser un achat à l'unité

Un achat payé depuis moins de 30 jours a pu être **déduit du premier mois** d'un abonnement Analyse : le
rembourser donnerait au client la remise et le remboursement. Avant tout remboursement d'un achat (Stripe →
Paiement → Rembourser), vérifier en lecture seule :

```sql
select id, state, paid_at, deducted_checkout_session_id
from public.sale_unlock_purchases
where payment_intent_id = '<pi_…>';
```

- `deducted_checkout_session_id` vide : rembourser normalement.
- `deducted_checkout_session_id` posé : l'achat a déjà servi de remise, en entier ou en partie (la remise s'arrête
  à 18 €, soit deux achats à 9 €). Ne pas rembourser
  l'achat seul ; décider (propriétaire) entre ne rien rembourser, ou rembourser l'achat et récupérer la remise (remboursement
  partiel de la première facture d'abonnement réduit d'autant, ou facture complémentaire ; seule possible quand cette facture est à 0 €). Noter la décision
  dans la demande du client.

Un litige ouvert sur un achat déduit est signalé de la même façon par le rapprochement (ci-dessous) : le
traiter avec la même règle.

### Rapprochement

`/api/cron/billing-reconciliation` signale `sale_unlock_paid_without_purchase` (session payée chez Stripe depuis
plus de 2 heures, sans achat payé en base : rejouer l'événement depuis Stripe → Webhooks),
`sale_unlock_paid_after_account_deletion` (achat payé après la suppression du compte : le rembourser dans Stripe,
sans rejouer l'événement) et
`sale_unlock_deducted_then_refunded` (achat déduit d'un premier mois puis remboursé, contesté ou perdu en litige :
décision humaine, voir ci-dessus). Ce dernier écart est signalé pendant 8 jours après le remboursement ou le
litige, puis il disparaît : traiter dans la semaine. Au paiement d'un premier mois, le webhook journalise aussi
`unit_deduction_settlement_mismatch` (journaux Vercel, préfixe `[billing]`) quand la base a réglé moins d'achats
que le bon appliqué (achat remboursé ou contesté entre le checkout et le paiement) : même décision humaine.

## 9. Changer de prix

Le prix est écrit dans le code (`src/lib/analysis-offer.ts`, `scripts/lib/launch-config.mjs`), dans la base
(`app_private.sale_unlock_purchase_amount_cents()` et `app_private.unit_purchase_deduction_cap_cents()`), dans les
conditions générales et chez Stripe. Un paiement dont le montant n'est pas celui de la réservation n'ouvre aucun accès : la
vente doit être fermée pendant que ces endroits changent. Elle se ferme d'elle-même, car le site relit le Price chez Stripe
avant chaque paiement et refuse un montant qui n'est pas celui du code.

Dans l'ordre :

1. **Stripe**, mode réel : créer un Price au nouveau montant sur chacun des deux produits (un Price existant ne change pas de
   montant) : EUR, « inclusive », mensuel pour l'offre Analyse, paiement unique pour la vente à l'unité.
2. **Vercel**, cible Production : ajouter l'ancien Price de l'offre Analyse à `STRIPE_ANALYSIS_LEGACY_PRICE_IDS` (sans quoi
   ses abonnés perdraient leur accès), puis mettre les nouveaux dans `STRIPE_ANALYSIS_PRICE_ID` et
   `STRIPE_SALE_UNLOCK_PRICE_ID`. Supprimer `NEXT_PUBLIC_ANALYSIS_OFFER_LABEL` si elle existe : le build est refusé quand elle
   annonce un autre montant, et sans elle le site affiche le libellé du code.
3. **Redéployer la version en ligne** : elle garde l'ancien prix et refuse les nouveaux Prices, la vente est fermée. Attendre
   31 minutes : les sessions de paiement ouvertes à l'ancien prix sont alors expirées.
4. **Fusionner** le changement de prix, puis lancer « Apply Supabase Migrations ». La mise en ligne suit, et la vente rouvre au
   nouveau prix.
5. **Vérifier** : le prix affiché sur `/offres` et dans les conditions générales, puis un achat réel et son remboursement
   (§ 4, étape 5), et le rapprochement du lendemain sans écart.

Ne pas archiver l'ancien Price dans Stripe avant la fin de l'étape 4.
