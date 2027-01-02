# Demandes de droits et rétractations : suivi, emails et alertes

Écran : Administration › Conformité (`/admin/compliance`), panneau « Demandes RGPD et rétractations ».
Code : `src/lib/privacy-requests.ts` (dépôt Mes droits, traitement, effacement),
`src/lib/contract-withdrawal-requests.ts` (page « Renoncer au contrat » : contrats proposés et dépôt d'une
rétractation), `src/lib/withdrawal-period.ts` (délai de rétractation), `src/lib/contract-withdrawal.ts`
(exécution d'une rétractation), `src/lib/privacy-account-export.ts` (export d'un compte),
`src/lib/privacy-request-notifications.ts` (emails et suivi), `src/lib/privacy-request-emails.ts` (textes).
Migration : `supabase/migrations/20261202100000_privacy_requests_follow_up.sql`.

## Ce qui prévient qui

| Moment                                          | Destinataire                                                                                         | Contenu                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dépôt (compte ou lien signé d'un professionnel) | l'exploitation, par l'alerte `compliance.privacy_requests.awaiting_operator`                         | alerte d'exploitation ouverte dès le dépôt (canal commun : « Alertes ouvertes », workflow GitHub), lien vers Conformité                                                                                                                                                                                                                                                                     |
| Dépôt                                           | l'exploitation, par email direct (`OPERATIONS_ALERT_EMAIL_TO`), seulement si la variable est définie | nature, date, échéance, lien vers Conformité. Jamais l'adresse ni le message du demandeur.                                                                                                                                                                                                                                                                                                  |
| Dépôt                                           | le demandeur (`requester_email`)                                                                     | accusé de réception : nature, date, échéance, suivi (Mes droits, ou réponse à l'adresse). Rétractation : contrat concerné, prénom et nom déclarés, date et heure d'envoi (heure de Paris), précisions de la personne s'il y en a ; tels que figés au dépôt dans `metadata.withdrawal_target` et `metadata.withdrawal_declarant` (demande plus ancienne : donnée absente ou illisible omise) |
| Clôture (traitée, refusée)                      | le demandeur (`requester_email`)                                                                     | suites données, « Réponse au demandeur » saisie dans le panneau ; pour un effacement, ce qui est effacé et ce qui est conservé (citations de la politique de confidentialité) ; pour un refus RGPD, la CNIL                                                                                                                                                                                 |

Pour recevoir aussi un email direct au dépôt, définir `OPERATIONS_ALERT_EMAIL_TO` sur Vercel (Production). Sans
elle, l'exploitation n'est prévenue que par l'alerte d'exploitation, ouverte au dépôt et notifiée à la
remise suivante des alertes (passage d'`operational-health`, 30 minutes au plus).

Un échec d'envoi ne fait jamais échouer le dépôt ni la clôture. Il est journalisé (`privacy-request-notifications` :
sorte d'email et code d'erreur, sans identifiant ; la demande concernée se retrouve dans le panneau) et repris à chaque passage d'`operational-health` (30 min), cinq essais au plus. L'état de chaque
envoi est dans `data_subject_requests.metadata.notifications` (`operator`, `acknowledgement`, `closure` : statut,
nombre d'essais, date, identifiant Resend, gabarit ; jamais le corps) et s'affiche dans le panneau.
`acknowledged_at` est la date réelle d'envoi de l'accusé (nul tant qu'il n'est pas parti, après la migration).

Effacement d'un compte : l'email de clôture part APRÈS la suppression, vers `requester_email`, sans compte. La
purge de `email_send_log` est faite avant lui ; la ligne de cet envoi suit la durée commune du journal (90 jours).
La trace durable est `metadata.notifications.closure`, gardée avec la demande (5 ans après clôture).

## Alertes d'exploitation

Évaluées à chaque dépôt et à chaque passage d'`operational-health` (`public.evaluate_privacy_request_health`), notifiées par le
canal commun (« Alertes ouvertes », email, GitHub), refermées deux heures après le retour au calme :

| Clé                                             | Gravité       | Condition                                                                   |
| ----------------------------------------------- | ------------- | --------------------------------------------------------------------------- |
| `compliance.privacy_requests.due_soon`          | avertissement | demande ouverte à 7 jours ou moins de son échéance                          |
| `compliance.privacy_requests.overdue`           | critique      | échéance dépassée                                                           |
| `compliance.privacy_requests.awaiting_operator` | avertissement | au moins une demande au statut « Reçue », sans délai : ouverte dès le dépôt |

Conduite à tenir : ouvrir Conformité, passer la demande à « Vérification identité » ou « En cours » (l'alerte
« à prendre en charge » se referme, deux heures après qu'aucune demande n'est plus « Reçue »), la traiter avant l'échéance. Échéance : un mois (RGPD), 14 jours pour une
rétractation (remboursement dû 14 jours après la notification).

Avant la migration, l'évaluation est sautée sans erreur (`evaluation: "migration_pending"` dans le résultat du
passage) ; les emails partent déjà.

## Effacement d'un compte

Le bouton « Exécuter l'effacement » et l'exécution approuvée (section suivante) appliquent les mêmes contrôles, avec le
même code (`accountErasureObstacles`, `src/lib/privacy-erasure-obstacles.ts`). Le serveur les refait avant toute
suppression (409 sinon). Une demande a un délai légal d'un mois : chaque motif a donc une sortie.

**Refus** : se règle ou se termine. Le bouton est fermé, rien ne permet de passer outre.

| Motif                                                  | Comment en sortir                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compte administrateur                                  | Le propriétaire retire le rôle (`user_profiles.user_role`, éditeur SQL).                                                                                                                                                                                                                                                                    |
| Rôle inconnu, profil absent                            | Le propriétaire vérifie que le compte n'est pas administrateur et recrée sa ligne `user_profiles` (éditeur SQL). Jamais à confirmer : rien d'autre n'établit le rôle.                                                                                                                                                                       |
| Abonnement actif ou non terminé                        | Attendre la fin de la période payée. Une résiliation immédiate dans Stripe fait perdre au titulaire la période déjà payée : décider avec lui du remboursement. À la reprise d'un effacement interrompu : résilier et rembourser. Sans abonnement Stripe derrière la ligne, passer le statut à annulé dans l'administration des abonnements. |
| Paiement d'abonnement ouvert                           | Attendre l'expiration de la page de paiement (moins d'une heure).                                                                                                                                                                                                                                                                           |
| Accès payé d'avance encore ouvert                      | Attendre sa date de fin (accès de 30 jours).                                                                                                                                                                                                                                                                                                |
| Abonnement ou achat dans le délai de rétractation      | Attendre la fin du délai (14 jours, plus les reports et la marge d'outre-mer). Si une rétractation est demandée, la traiter et rembourser d'abord.                                                                                                                                                                                          |
| Achat récent déduit d'un abonnement                    | Attendre la fin du même délai.                                                                                                                                                                                                                                                                                                              |
| Achat à l'unité non terminé                            | Paiement en attente : devient un motif à confirmer 48 heures après la dernière page de paiement ouverte. Si la vente vient d'être supprimée, le délai repart pour 48 heures, puis le refus se lève (motif à confirmer). Litige : ligne suivante.                                                                                            |
| Paiement contesté                                      | Répondre au litige dans Stripe ou l'accepter : sa clôture règle le motif (gagné) ou le rend définitif (perdu). Une banque peut dépasser le mois : accepter le litige le clôt. Achat resté « contesté » après une clôture perdue : renvoyer `charge.dispute.closed` depuis Stripe.                                                           |
| Paiement reçu par Stripe, non enregistré               | Un achat à l'unité est payé chez Stripe, pas dans la base. Renvoyer `checkout.session.completed` depuis Stripe : l'achat est alors enregistré et suit les règles des achats. Si le renvoi échoue, rembourser le paiement en entier dans Stripe.                                                                                             |
| Avoir au solde du client Stripe                        | Le rendre au titulaire (remboursement ou virement), puis remettre le solde du client à zéro dans Stripe.                                                                                                                                                                                                                                    |
| Crédit d'achat non utilisé                             | Rembourser l'achat en entier dans Stripe, ou laisser le titulaire l'utiliser. Ne pas attendre son expiration (24 mois).                                                                                                                                                                                                                     |
| Crédits non vérifiables                                | La fonction `account_sale_unlock_credits` manque en base : le développeur la rétablit.                                                                                                                                                                                                                                                      |
| Remboursement en cours                                 | Attendre l'issue chez Stripe, ou y fournir ce qu'il demande.                                                                                                                                                                                                                                                                                |
| Facture non réglée                                     | Dans Stripe : l'encaisser, l'annuler (« void ») ou la déclarer irrécouvrable (« uncollectible »).                                                                                                                                                                                                                                           |
| Autre demande ouverte du compte                        | La traiter et la clore dans Conformité.                                                                                                                                                                                                                                                                                                     |
| Lignes qui retiennent le compte (`on delete restrict`) | Le message les compte (dossiers de l'agent, relectures statistiques). Les réattribuer ou les supprimer : décision du propriétaire, éditeur SQL.                                                                                                                                                                                             |
| Achat fait depuis le début de l'effacement (reprise)   | Le rembourser en entier dans Stripe, puis relancer.                                                                                                                                                                                                                                                                                         |
| Stripe ou la base ne répond pas                        | Réessayer. Une vérification impossible n'est jamais un motif à confirmer.                                                                                                                                                                                                                                                                   |

**Confirmation** : n'évoluera plus. Le bouton demande une case par motif. Le serveur exige la liste exacte du moment : si
elle a changé, il refuse et la fiche se recharge. Les motifs confirmés sont gardés dans le journal opérateur.
L'exécution approuvée, elle, ne confirme rien et refuse : utiliser le bouton.

| Motif                                                       | Avant de confirmer                                                                                                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Achat à l'unité perdu en litige                             | La banque a tranché : rien à attendre.                                                                                                                                                                                                            |
| Abonnement terminé à date de souscription inconnue          | Chercher la date dans Stripe : la rétractation peut rester possible si elle a moins de 14 jours.                                                                                                                                                  |
| Achat resté sans paiement connu, page de paiement expirée   | Vérifier dans Stripe qu'aucun paiement n'a été reçu ; sinon renvoyer l'événement.                                                                                                                                                                 |
| Remboursement échoué (un motif par paiement, avec la somme) | Refaire le remboursement, dans Stripe ou par virement, tant que l'on peut encore joindre le titulaire. La somme est un maximum : un remboursement partiel échoué puis refait y compte encore. Confirmer seulement s'il a été remboursé autrement. |

**Effacement interrompu**, selon qui le reprend :

- **L'exécution approuvée** refait tous les contrôles du départ. Elle aboutit si rien n'est en jeu. Un crédit, un
  litige, un achat ou un abonnement apparu depuis l'arrête, comme un motif confirmé au départ avec le bouton : terminer
  alors avec le bouton.
- **Le bouton** allège la reprise une fois les suppressions commencées dans la base
  (`metadata.erasure.deletion_checked_at`, heure des contrôles du départ) : il ne redemande plus ce qui était réglé ou
  confirmé à cette heure. Ce qui est né depuis l'arrête : achat, page de paiement, abonnement (même terminé, tant qu'il
  est rétractable), accès payé. Le rôle, Stripe, les autres demandes et les lignes qui retiennent le compte sont
  toujours contrôlés. Un crédit apparu depuis, ou un litige connu de la base sur un paiement antérieur, n'arrête pas le
  bouton : la ligne détachée reçoit la suite du litige. Un litige que la base ne connaît pas l'arrête. Un remboursement
  échoué déjà confirmé peut être redemandé. Interrompu avant ces suppressions, tous les contrôles sont refaits.

Une demande rejetée ou dont l'identité est retirée arrête l'effacement tant que rien n'est supprimé dans la base ; les
clients Stripe peuvent déjà l'être.

L'effacement n'éteint pas le droit de rétractation : il retire seulement la voie en ligne (la page « Renoncer au
contrat » exige un compte). C'est pourquoi l'effacement attend la fin du délai, marge d'outre-mer comprise : on rembourse d'abord, on efface ensuite. Une rétractation ouverte se traite avant l'effacement (l'exécution
lit les paiements du client Stripe, que l'effacement supprime).

Ordre : clients Stripe (celui de l'abonnement et tous ceux que la recherche Stripe `metadata['user_id']` retrouve),
données applicatives (`ERASURE_TABLES`), journal des emails et invitations par adresse, fichiers, compte Auth (avec
lui, par cascade : déblocages, demandes de publication et profil, `CASCADED_ACCOUNT_TABLES`, absents du compte des
lignes supprimées), clôture, email de clôture. Le compte visé est gardé dans `metadata.erasure.account_id` avant toute suppression :
une relance après une clôture manquée (compte déjà supprimé) termine ce qui ne dépend pas du compte et clôt la
demande au lieu d'échouer.

Ce qui reste, détaché du compte (`user_id` vidé par la base à la suppression du compte Auth) : l'acceptation des
conditions (`commercial_acceptances`), les achats, paiements et accès payés (`RETAINED_PROOF_TABLES` :
`sale_unlock_purchases`, `stripe_payment_lifecycle`, `stripe_checkout_access_grants`), 10 ans au plus
(`docs/data-retention-matrix.md`). Ces lignes sont pseudonymisées, pas anonymes : leurs identifiants Stripe
peuvent mener à la personne, et l'acceptation garde l'empreinte SHA-256 de l'adresse et du navigateur
(`requester_email_hash`, `user_agent_hash`) : à partir d'une adresse, on peut vérifier si elle lui correspond. Un
achat jamais payé part à la purge hebdomadaire, 35 jours après sa création. Un remboursement ou un litige reçu
après l'effacement met à jour la ligne détachée s'il en existe une ; sinon la trace reste chez Stripe. Un achat à
l'unité payé après l'effacement n'ouvre rien : il est à rembourser
(`sale_unlock_paid_after_account_deletion`, `docs/runbooks/billing-reconciliation-mismatch.md`).

« Traitée » à la main : refusé pour un effacement non exécuté, sauf issue « Rien à effacer »
(`erasure_not_applicable`) ou « Effacement refusé » (`erasure_refused`). L'« Issue de la demande » dépend de la
nature et du statut choisi ; « Demande traitée » (`request_handled`) et « Demande refusée » (`request_refused`) sont
internes : le demandeur n'en lit rien dans Mes droits.
Un refus (« Rejetée ») exige la réponse au demandeur (motifs).

### Effacement approuvé sans ouvrir l'administration

Quand un administrateur a déjà vérifié l'identité du demandeur dans Conformité, le propriétaire peut approuver
l'effacement par un lancement manuel, sans revenir dans l'écran. Code : `src/lib/privacy-erasure-approval.ts`.
**L'effacement est définitif.**

1. **Contrôle** : GitHub, Actions, « Run a data repair », sur `main`, `20270105100000_approve_account_erasure`, sans
   cocher `apply`. Rien n'est écrit. `demandes_pretes` vaut « aucune », « une seule » ou « plusieurs ».
   **« Plusieurs » : les traiter dans Conformité.** Le journal, public, ne peut pas dire laquelle serait approuvée ;
   l'approbation est donc refusée (P0001), sans rien écrire.
2. **Approbation** : le même lancement avec `apply` coché et `confirm_target` = `production`. `approuvee` vaut « oui ».
3. **Exécution** : au passage suivant d'`operational-health` (toutes les 30 minutes), une demande par passage, avec le
   même code et les mêmes contrôles que le bouton, et les limites ci-dessous. La demande passe à
   « Traitée » et l'email de clôture part. Son journal opérateur porte `"executed_by":"owner_approval"`.

Avec `psql` : `psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270105100000_approve_account_erasure.sql`,
puis la même commande avec `-v apply=1`.

Limites :

- Dans le doute, l'exécution refuse avant toute suppression, pour les motifs de la section précédente.
- Jamais pour une identité non vérifiée ou un professionnel sans compte (à exécuter dans Conformité).
- Stripe en panne : nouvel essai, rien n'est supprimé.
- L'approbation vaut 24 heures. Un effacement commencé depuis l'approbation peut se terminer après ce délai, si aucun
  contrôle ne le refuse.
- Pour annuler : enregistrer la demande dans Conformité, même sans changement, tant qu'aucune suppression n'a
  commencé. L'approbation est retirée ; pour effacer ensuite, approuver de nouveau. Message « La demande vient de
  changer, rechargez la page. » : l'effacement a pu commencer, recharger avant de décider.
- Une fois l'effacement commencé, un enregistrement ne l'annule plus : il reprend au passage suivant. Retirer
  l'identité vérifiée ou clore la demande empêche seulement les passages suivants ; ce qui est supprimé le reste.

Lire l'issue dans le journal opérateur de la demande, dans Conformité :

- « Effacement approuvé refusé le … » : un contrôle a refusé, avec sa raison ; il n'y a pas de nouvel essai. Régler la
  cause, puis approuver de nouveau, ou utiliser le bouton si le motif est à confirmer.
- « Effacement approuvé abandonné le … » : cinq essais en panne (Stripe, base, compte), un par passage. La ligne dit si
  des données ont pu être supprimées : dans ce cas, terminer avec le bouton, ou approuver de nouveau si le compte existe
  encore.

Dans les deux cas la demande reste ouverte et les alertes d'échéance continuent. Le résultat de chaque passage est dans
`approvedErasure` (résumé de la tâche) : un code, jamais une donnée du demandeur.

## Export d'un compte (accès, portabilité)

Bouton « Télécharger les données du compte (JSON) » : les tables de l'effacement (mêmes listes), les achats
et paiements gardés (`RETAINED_PROOF_TABLES`), le compte, ses demandes, le journal des emails et les invitations
reçues à son adresse. Sans secret, jeton, empreinte ni identifiant Stripe ou Resend brut. Le fichier se remet à
l'adresse du demandeur, et à elle seule.

## Opposition à la lecture automatique des pièces d'une vente

Depuis `services/data-pipeline/`, avec `SUPABASE_DB_URL` :

```bash
python -m scripts.exclude_sale_from_document_reading --source-url URL --reason opposition --request-id UUID
```

- Effet immédiat : les pièces de la vente ne sont plus envoyées à aucun modèle (extraction des faits, lecture
  détaillée, lecture des pages, référence cadastrale, constats, questions posées sur le dossier). Une lecture en cours s'arrête avant son envoi
  suivant ; la réponse déjà demandée est jetée, ni gardée en cache ni écrite sur la fiche.
- La commande supprime la lecture détaillée servie aux abonnés, l'instantané d'estimation, la référence cadastrale et les
  constats lus dans les pièces, et retire de la fiche
  les valeurs écrites par la lecture des pages. Les risques tirés des constats et la note qui en dépend sont retirés aussi, même
  si `DOCUMENT_FINDINGS_ENABLED` manque sur le poste ; les risques tirés des mots restent. Les faits issus de l'extraction
  restent sur la fiche : leur effacement se décide au cas par cas.
- L'exclusion est validée avant tout effacement. Code de sortie 1 : elle est inscrite, mais un effacement ou un retrait est
  incomplet ; relancer la même commande. Dans la sortie, `risks` compte les ventes : `rewritten` (risques retirés), `unchanged`
  (déjà fait), `by_words` (risques tirés des mots, laissés), `left` (à reprendre).
- La sortie de la commande, les journaux de la collecte et les rapports d'essai ne disent jamais quelle vente est
  exclue : au plus un total, sans URL ni identifiant.
- Le dossier du terrain et le résumé « La parcelle » de la vente cessent d'être affichés aussitôt ; la copie gardée est
  vidée à la première ouverture, ou à la passe suivante de leur préparation. Exclusion levée : le dossier se refait.
- Demande de retrait d'une vente : inscrire l'exclusion ci-dessus et mettre la vente en quarantaine, même si elle a
  déjà quitté le catalogue. Aucune commande n'existe encore pour la quarantaine sur demande.

Détail par lecture : `services/data-pipeline/README.md`, « Ventes exclues de la lecture automatique ».

## Rétractation

- Dépôt : uniquement par la page « Renoncer au contrat » (`/renoncer-au-contrat`, compte connecté), liée en tête
  de la ligne légale du pied de page, dans le menu mobile, Mon compte et Mes droits. Le formulaire Mes droits ne
  propose plus la rétractation (refus 400 côté serveur) ; une rétractation déposée reste suivie dans Mes droits.
  Sans connexion possible, la personne écrit à l'adresse de contact : cette rétractation arrive par email, pas
  dans ce panneau (voir « Rétractation reçue par email ou par le formulaire Contact »).
- Contrats proposés : l'abonnement Analyse (s'il existe chez Stripe) et les achats à l'unité payés, non déduits
  d'un abonnement, tant que leur **fin d'affichage** n'est pas passée. Un achat dont l'analyse a été ouverte reste
  proposé, avec un rappel de la renonciation. La liste ne décide pas du droit : l'opérateur tranche.
- Délai (`withdrawal-period.ts`, heure de Paris) : jour J0 = jour de la conclusion (paiement de l'achat ; pour
  l'abonnement, le plus tardif des horodatages connus : création chez Stripe, paiement confirmé de la
  souscription) ; dernier jour = J0 + 14, reporté tant qu'il tombe un samedi, un dimanche ou un jour férié de la
  liste élargie (fériés nationaux, Vendredi saint, 26 décembre, fériés d'outre-mer) ; **fin légale prudente** = minuit
  à la fin de ce dernier jour ; **fin d'affichage** (marge d'outre-mer) = le même calcul depuis le jour de la
  conclusion à Wallis-et-Futuna, où le jour commence le plus tôt, puis 24 heures de plus. Elle suit la fin légale
  prudente d'au moins 24 heures, et de plusieurs jours quand la conclusion, à partir de 13 h (14 h en été) à Paris,
  tombe déjà le lendemain à Wallis-et-Futuna. La garde avant effacement attend la fin d'affichage.
- **Date qui compte** : la date d'**envoi** de la demande, à l'heure du territoire du client, pour le délai comme pour
  le montant. L'état « dans la marge d'outre-mer » se lit donc en faveur du client : sauf preuve qu'il n'est pas
  outre-mer, cocher la confirmation et exécuter. Exemple : le dernier jour à 23 h 30 en Martinique, il est déjà 4 h 30
  ou 5 h 30 le lendemain à Paris.
- Panneau : « Délai de rétractation : dernier jour le … (calcul prudent, heure de Paris, indicatif). Rétractation
  envoyée le … à … : » suivi de l'un des trois états, calculés sur la **date d'envoi** de la demande
  (`submitted_at`), jamais sur la date à laquelle on la consulte : « dans le délai » ; « après ce dernier
  jour à Paris, dans la marge d’outre-mer : dans le délai si le client est outre-mer et que son délai n’y était pas
  fini » ; « après ce dernier jour, à vérifier ». Sans
  date de conclusion connue : « date de conclusion inconnue ». Le panneau montre aussi le prénom et le nom
  déclarés (« Prénom et nom déclarés ») ; ils ne vont ni dans les journaux, ni dans les alertes, ni dans l'email
  à l'exploitation.
- Rétractation envoyée après le dernier jour (les deux derniers états) : l'exécution exige la case « Je confirme
  le remboursement d'une rétractation envoyée après le dernier jour du délai. ». La route d'exécution refuse
  sans elle (409, rien n'est modifié, aucun appel à Stripe). Dans le délai, ou sans date de conclusion connue,
  rien de plus n'est demandé.
- Au dépôt sont figés dans la demande : le contrat tel qu'affiché (date de souscription et prix mensuel, ou date,
  prix et ligne de la vente de l'achat), le prénom et le nom confirmés (le profil n'est pas modifié), la source
  `contract_withdrawal_page`. L'accusé part à l'adresse du compte. Une seule rétractation ouverte par contrat : un
  nouvel envoi renvoie l'existante sans nouvel accusé ; après sa clôture, une nouvelle est possible. Le plafond de
  cinq demandes ouvertes de Mes droits ne s'applique pas, et une rétractation ouverte ne compte pas dans ce
  plafond ; la limite de débit des formulaires s'applique au dépôt, celle des lectures du compte à la liste.
- Identifiant de la demande : déterminé par le compte, le contrat (identifiant de l'achat, ou de l'abonnement chez
  Stripe) et le nombre de rétractations closes de ce contrat, pour que deux envois simultanés n'en créent qu'une.
  Si cet identifiant est déjà pris par une ancienne demande close (purge de cinq ans entre-temps), le dépôt
  essaie les rangs suivants (trois essais au plus) avant d'échouer.
- Abonnement : résiliation et remboursement au prorata ou intégral, au choix de l'opérateur. Sans abonnement Stripe
  sur le compte : 409, rien n'est modifié, la demande reste ouverte ; la clôturer avec ses motifs.
  - **Prorata** : le service dû s'arrête à la date d'envoi de la demande (un jour entamé est dû). Un traitement tardif
    ne réduit jamais le remboursement.
  - **Achat à l'unité déduit du premier mois** : le panneau le signale et propose « intégral » par défaut. Le client
    récupère ce qu'il a réellement payé pour l'abonnement, sans la déduction, et la vente achetée reste ouverte. Sans
    achat déduit, le mode par défaut reste le prorata.
  - **Abonnement renouvelé, ou nouvel abonnement souscrit, depuis l'envoi** : 409, rien n'est modifié, même si la
    demande a déjà été remboursée. L'exécution ne touche qu'au contrat visé par la demande. Rembourser à la main ce
    qui reste dû, s'il y en a, puis clore avec le code `withdrawal_executed_manually` :
    `docs/runbooks/ouverture-paiements.md`, partie 7.
  - **Paiement contesté** (litige ouvert ou perdu) : 409, rien n'est modifié ; même partie 7.
  - Le remboursement ne dépasse jamais ce qui reste du paiement. Une demande déjà remboursée ne l'est pas une seconde
    fois : sur le même contrat, un second traitement finit la résiliation et la clôt.
  - Le bouton reste fermé tant que les faits de la demande ne sont pas lus ; si leur lecture échoue,
    « Réessayer ». Si elle échoue toujours, traiter la demande à la main : même partie 7.
- Achat d'une vente à l'unité : le panneau montre la date du paiement, le délai (voir plus haut), si une vente
  a été ouverte avec l'achat, la renonciation cochée avant le paiement et l'envoi de la confirmation de commande.
  La page « Renoncer au contrat » ne rappelle la renonciation que si la vente a été ouverte et que la renonciation
  figure dans la preuve d'acceptation de l'achat (`commercial_acceptances.evidence`).
  Les CGU (art. 2 bis et 6) prévoient la perte du droit de rétractation une fois l'accès fourni : **aucun refus
  n'est automatique**, l'opérateur décide. « Rembourser l'achat » rembourse
  tout le paiement, moins ce qui a déjà été rendu à la main (clé d'idempotence propre à l'achat) ; le webhook `charge.refunded` passe l'achat à `refunded`
  et retire le déblocage, sans toucher l'abonnement.
- La note d'exécution s'ajoute au journal opérateur ; l'identité vérifiée n'est pas modifiée.

## Rétractation reçue par email ou par le formulaire Contact

Le site renvoie vers ce recours quand la personne ne peut pas se connecter ou que son contrat n'apparaît pas sur
la page « Renoncer au contrat » (page elle-même, page de connexion, page Contact, emails de confirmation). Le
formulaire Contact arrive lui aussi par email : à l'adresse définie par `CONTACT_EMAIL_TO`, à défaut à l'adresse
de contact publiée (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`) ; l'adresse saisie par la personne devient l'adresse de
réponse du message (`src/app/contact/actions.ts`).

**Boîtes à relever** : une rétractation peut arriver par chacune de ces voies, à relever toutes.

- La boîte de contact, et celle de `CONTACT_EMAIL_TO` si elle est différente.
- Les réponses aux emails du site qui citent la rétractation :
  - confirmations d'abonnement et d'achat : elles partent avec l'adresse de réponse du site
    (`EMAIL_REPLY_TO`, à défaut l'adresse de contact publiée) ; sans adresse valide, une réponse va à
    l'expéditeur (`TRANSACTIONAL_EMAIL_FROM`, à défaut `ALERT_EMAIL_FROM`) ;
  - email de fin d'essai : aucune adresse de réponse (message « ne pas répondre ») ; une réponse va à
    l'expéditeur (`NOREPLY_EMAIL_FROM`, à défaut `TRANSACTIONAL_EMAIL_FROM`, puis `ALERT_EMAIL_FROM`) ;
  - accusé d'une rétractation déposée sur la page : aucune adresse de réponse non plus ; une réponse va à
    l'expéditeur (`TRANSACTIONAL_EMAIL_FROM`, à défaut `ALERT_EMAIL_FROM`).
- Le formulaire Contact, **sous n'importe quel sujet** : il n'a pas de sujet dédié à la rétractation.

**Le panneau Conformité ne permet pas d'enregistrer une rétractation au nom d'un compte** : il liste les demandes
déposées, les fait avancer et exécute une rétractation déposée depuis la page, mais n'en crée aucune. Une
rétractation reçue par email se traite donc à la main, hors du panneau, et les alertes d'échéance ne la suivent
pas.

1. **Qui, quand** : la personne qui relève la boîte de contact la prend en charge le jour de sa réception.
   **Échéance** : noter dès la réception l'échéance de réponse (date de réception + 14 jours) et la suivre
   jusqu'à la clôture, puisque les alertes du panneau ne suivent pas ces demandes.
2. **Date retenue** : la date d'**envoi** du message (en-tête Date de l'email, ou date de dépôt du formulaire
   Contact), à l'heure de Paris ou à celle du territoire du client si elle lui est plus favorable (outre-mer
   compris) ; à défaut, ou si elle est douteuse, la date de réception. En cas de doute, retenir
   la plus favorable au client. C'est la règle de la page, qui calcule sur la date d'envoi. Le délai de
   rétractation se vérifie à cette date (calcul de « Rétractation » ci-dessus : dernier jour et reports), même si
   une confirmation est demandée ensuite. Le délai de réponse et de remboursement (14 jours) court, lui, à compter
   de la réception.
3. **Titulaire** : comparer l'adresse de l'expéditeur à l'adresse du compte (Administration › Comptes, onglet
   « Inscriptions », recherche par email), puis retrouver le contrat cité (abonnement ou achat, avec sa date). Un
   message du formulaire Contact se traite toujours comme un cas de doute (étape 4) : l'adresse saisie dans le
   formulaire n'est pas vérifiée.
4. **Doute** (message du formulaire Contact, adresse différente de celle du compte, contrat introuvable ou
   ambigu) : demander une confirmation envoyée depuis l'adresse du compte. À défaut de confirmation possible depuis
   cette adresse (la personne n'y a plus accès), rapprocher d'éléments du paiement visibles dans Stripe (date,
   montant, quatre derniers chiffres de la carte). Ne jamais demander de pièce d'identité, de motif, ni le
   formulaire type : toute déclaration sans ambiguïté suffit. Cette vérification ne retarde pas la date retenue.
   **Message ambigu** (« annuler », « résilier » dans le délai) : le traiter comme une rétractation, à la date de ce
   message, sans attendre de précision. L'accusé de réception le dit ; si la personne répond qu'elle voulait
   seulement résilier, suivre sa réponse.
5. **Accusé de réception, toujours, le jour même**, par email : reprendre la déclaration (prénom et nom, contrat concerné, précisions
   éventuelles) avec ses dates et heures d'envoi et de réception (heure de Paris), et dire la suite
   (confirmation demandée s'il y a un doute ; réponse ou remboursement au plus tard 14 jours après la
   réception). Modèle à copier :

   ```text
   Bonjour,

   Nous avons bien reçu votre rétractation du contrat {contrat, date}.
   Votre message a été envoyé le {date} à {heure} et reçu le {date} à {heure} (heure de Paris).
   Votre déclaration : « {reprise du message} ».
   Nous vous répondrons par email au plus tard le {date de réception + 14 jours}.
   ```

   Pour un message ambigu, ajouter à la réponse :

   ```text
   Nous traitons votre message comme une rétractation. Si vous vouliez seulement arrêter le renouvellement de votre abonnement, dites-le-nous en réponse à cet email.
   ```

   En cas de doute sur le titulaire, ajouter à la réponse :

   ```text
   Merci de nous confirmer cette rétractation depuis l’adresse email de votre compte. Cette confirmation ne change pas la date de votre rétractation.
   ```

6. **Exécution**, dans le tableau de bord Stripe, avec les mêmes règles que le bouton du panneau (voir
   « Rétractation ») : abonnement résilié et remboursé au prorata arrêté à la date retenue, ou intégralement (mode à
   retenir par défaut si un achat a été déduit du premier mois) ; achat à l'unité remboursé en
   entier si l'opérateur retient la rétractation (le webhook `charge.refunded` passe l'achat à `refunded` et retire
   le déblocage). Envoyée après le dernier jour du délai : ne rembourser qu'après la décision explicite que la
   case de confirmation du panneau exige dans ce cas.
   **Compte déjà effacé** : l'adresse n'est plus dans l'administration, et le client Stripe est supprimé. Retrouver
   l'achat ou le paiement par la référence de l'email de confirmation (`cs_…`) ou par les éléments du paiement
   (étape 4), dans Stripe, puis dans la preuve gardée (`sale_unlock_purchases.checkout_session_id`,
   `commercial_acceptances.checkout_session_id`). L'empreinte de l'adresse gardée avec l'acceptation
   (`requester_email_hash`) permet de vérifier que l'adresse de la personne est celle de la commande. Rembourser
   depuis Stripe, avec les mêmes règles ; un achat à l'unité détaché passe à `refunded`.
7. **Trace** : garder l'email reçu, la confirmation éventuelle, la réponse envoyée et la référence du
   remboursement Stripe. Le panneau n'en garde aucune.

## Variables d'environnement

Aucune nouvelle. Email direct à l'exploitation (facultatif) :
`OPERATIONS_ALERT_EMAIL_TO`, `RESEND_API_KEY`, `ALERT_EMAIL_FROM`. Demandeur :
`RESEND_API_KEY`, `TRANSACTIONAL_EMAIL_FROM` (à défaut `ALERT_EMAIL_FROM`), `SITE_URL`. Effacement : `STRIPE_SECRET_KEY`
(désormais lue à chaque effacement d'un compte, pour la recherche des clients).

## Mise en production

1. Déployer le site : il fonctionne sans la migration (évaluation sautée, crédits « non vérifiables », échéance
   d'un mois pour une rétractation, `acknowledged_at` posé par la base au dépôt).
2. Appliquer `20261202100000_privacy_requests_follow_up.sql`.
3. Au passage suivant d'`operational-health`, les demandes ouvertes sans accusé ni email à l'exploitation (celles
   d'avant le déploiement) en reçoivent un, une fois.
