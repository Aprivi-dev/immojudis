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

Avant d'exécuter, le panneau affiche la garde calculée par le serveur : abonnement Analyse actif ; abonnement
Analyse souscrit depuis moins de 14 jours (calcul prudent, voir « Rétractation ») ; abonnement Analyse à date de
souscription inconnue (motif à part : sa rétractation peut rester possible, sans délai affirmé) ; achat à
l'unité encore dans le délai de rétractation (calcul prudent) ; achat à l'unité récent déduit du premier mois
d'un abonnement ; rétractation encore ouverte sur le compte ; crédit d'achat non utilisé (crédits « non
vérifiables » avant la migration). Chaque motif lié à un abonnement ou à un achat encore rétractable rappelle
qu'après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email. Dans ces cas, l'exécution exige la case « Je confirme l'effacement malgré ces éléments »
(sinon 409 avec la raison).

L'effacement n'éteint pas le droit de rétractation : il retire seulement la voie en ligne (la page « Renoncer au
contrat » exige un compte). Pendant le délai, vérifier avec le titulaire avant d'effacer ; après l'effacement, il
ne peut plus se rétracter que par email. Une rétractation ouverte se traite avant l'effacement (l'exécution
lit les paiements du client Stripe, que l'effacement supprime).

Refus avant toute suppression (409) quand le compte est l'auteur de lignes qui empêchent sa suppression
(`on delete restrict`) : dossiers de l'agent d'information (`information_agent_cases.created_by`), relectures
statistiques. Le message les compte. Les traiter (réattribuer ou supprimer) avant de relancer : décision du
propriétaire, à faire dans l'éditeur SQL.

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
   même code que le bouton, ses contrôles et ceux des limites ci-dessous. La demande passe à
   « Traitée » et l'email de clôture part. Son journal opérateur porte `"executed_by":"owner_approval"`.

Avec `psql` : `psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270105100000_approve_account_erasure.sql`,
puis la même commande avec `-v apply=1`.

Limites :

- Dans le doute, l'exécution refuse avant toute suppression. Ces demandes se traitent avec le bouton.
- Jamais pour un compte administrateur ou sans profil (rôle inconnu), une identité non vérifiée ou un professionnel
  sans compte.
- Jamais si le compte a une autre demande ouverte (accès, portabilité, rétractation, second effacement…) : la traiter
  d'abord.
- Aucune perte financière n'est confirmée à la place de l'opérateur. Refus dès que la garde ci-dessus donne un motif,
  qu'une ligne retient le compte, qu'un abonnement n'est pas terminé (chez Stripe ou en base, même impayé ou en pause),
  qu'un achat à l'unité est en attente ou en litige, même perdu, qu'un paiement est contesté, qu'un remboursement est
  en cours ou échoué, qu'une facture n'est pas réglée chez Stripe (sauf
  facture abandonnée, « uncollectible »), qu'un accès payé d'avance est encore ouvert ou qu'un paiement d'abonnement
  est en cours. Stripe en panne : nouvel essai, rien n'est supprimé.
- L'approbation vaut 24 heures. Un effacement commencé depuis l'approbation se termine même après ce délai.
- Pour annuler : enregistrer la demande dans Conformité, même sans changement, tant qu'aucune suppression n'a
  commencé. L'approbation est retirée ; pour effacer ensuite, approuver de nouveau. Message « La demande vient de
  changer, rechargez la page. » : l'effacement a pu commencer, recharger avant de décider.
- Une fois l'effacement commencé, un enregistrement ne l'annule plus : il se termine au passage suivant. Retirer
  l'identité vérifiée ou clore la demande empêche seulement les passages suivants ; ce qui est supprimé le reste.

Lire l'issue dans le journal opérateur de la demande, dans Conformité :

- « Effacement approuvé refusé le … » : un contrôle a refusé, avec sa raison ; il n'y a pas de nouvel essai. Régler la
  cause, puis approuver de nouveau ou utiliser le bouton.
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
  détaillée, lecture des pages, questions posées sur le dossier). Une lecture en cours s'arrête avant son envoi
  suivant ; la réponse déjà demandée est jetée, ni gardée en cache ni écrite sur la fiche.
- La commande supprime la lecture détaillée servie aux abonnés et l'instantané d'estimation, et retire de la fiche
  les valeurs écrites par la lecture des pages. Les faits issus de l'extraction restent sur la fiche : leur
  effacement se décide au cas par cas.
- Code de sortie 1 : l'exclusion est inscrite, mais un retrait est incomplet ; relancer la même commande.
- La sortie de la commande, les journaux de la collecte et les rapports d'essai ne disent jamais quelle vente est
  exclue : au plus un total, sans URL ni identifiant.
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
  à la fin de ce dernier jour ; **fin d'affichage** = fin légale prudente + 24 heures. La garde avant effacement
  utilise la fin légale prudente.
- Panneau : « Délai de rétractation : dernier jour le … (calcul prudent, heure de Paris, indicatif). Rétractation
  envoyée le … à … : » suivi de l'un des trois états, calculés sur la **date d'envoi** de la demande
  (`submitted_at`), jamais sur la date à laquelle on la consulte : « dans le délai » ; « dans les 24 heures qui
  suivent ce dernier jour, à vérifier (fuseau horaire du client) » ; « après ce dernier jour, à vérifier ». Sans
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
- Abonnement : inchangé (résiliation et remboursement au prorata ou intégral). Sans abonnement Stripe sur le
  compte : 409, rien n'est modifié, la demande reste ouverte ; la clôturer avec ses motifs.
- Achat d'une vente à l'unité : le panneau montre la date du paiement, le délai (voir plus haut), si une vente
  a été ouverte avec l'achat, la renonciation cochée avant le paiement et l'envoi de la confirmation de commande.
  La page « Renoncer au contrat » ne rappelle la renonciation que si la vente a été ouverte et que la renonciation
  figure dans la preuve d'acceptation de l'achat (`commercial_acceptances.evidence`).
  Les CGU (art. 2 bis et 6) prévoient la perte du droit de rétractation une fois l'accès fourni : **aucun refus
  n'est automatique**, l'opérateur décide. « Rembourser l'achat » rembourse
  tout le paiement (clé d'idempotence propre à l'achat) ; le webhook `charge.refunded` passe l'achat à `refunded`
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
   Contact ; heure de Paris) ; à défaut, ou si elle est douteuse, la date de réception. En cas de doute, retenir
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
   **Message ambigu** (« annuler », « résilier » dans les 14 jours) : demander s'il s'agit d'une résiliation ou
   d'une rétractation ; la date du premier message reste acquise.
5. **Réponse le jour même**, par email : reprendre la déclaration (prénom et nom, contrat concerné, précisions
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

   En cas de doute sur le titulaire, ajouter à la réponse :

   ```text
   Merci de nous confirmer cette rétractation depuis l’adresse email de votre compte. Cette confirmation ne change pas la date de votre rétractation.
   ```

6. **Exécution**, dans le tableau de bord Stripe, avec les mêmes règles que le bouton du panneau (voir
   « Rétractation ») : abonnement résilié et remboursé au prorata ou intégralement ; achat à l'unité remboursé en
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
