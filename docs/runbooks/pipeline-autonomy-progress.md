# Collecte autonome : exploitation et qualification

## Situation au 13 septembre 2026

La production utilise PR136 (`e997725`). Le pilote Licitor/Vench et le contrôle récurrent des fiches sont actifs. Le worker est borné à 90 tâches, avec cinq créneaux de contrôle source pour un créneau d’enrichissement, pendant 1 200 secondes. Le plafond IA journalier a été porté temporairement à 6 USD ; les réservations de coût inconnu restent conservées. Les passages ci-dessous décrivent aussi les états historiques et les limites initiales.

La reprise automatique de dispatch est prouvée, ainsi que la réception d’un incident et de son rétablissement. La fraîcheur pilote de 95 % et la capacité durable restent à démontrer. Le passage de 10:30 a échoué sur une réponse HTTP 500 de réservation de tâche ; une réservation idempotente avec reprise est en préparation. L’audit OCR et ses mesures locales sont dans `docs/audits/ocr-efficiency-review-20260913.md` ; les correctifs de cache partiel et de continuation ne sont pas encore déployés.

Les sept jours d’observation sont annulés. Les autres critères restent applicables.

## Architecture

Le tick `immojudis-operational-health` de pg_cron, toutes les 15 minutes, est le seul ordonnanceur du catalogue. Il appelle l’endpoint authentifié de santé, qui réclame une unité SQL puis déclenche `data-pipeline.yml`. Le workflow reste déclenchable manuellement mais ne possède pas de cron GitHub. Le cron Vercel quotidien de santé est retiré.

Les migrations laissent le contrôle global et les dix sources désactivés. Le pilote prévu porte sur Licitor et Vench. L’activation est une opération distincte du déploiement.

- Inventaire : échéance de douze heures par source (décision du 11 octobre 2026, `INVENTORY_CADENCE`) ; l'alerte critique « collecte manquée » (`pipeline.source.<source>.missed`) s'ouvre après 18 heures sans inventaire complet ; détails connus relus toutes les 72 heures (24 heures pour Licitor), ou six heures à moins de sept jours de l’audience, lorsque l’adaptateur exploite la fraîcheur (`detail_reread_hours`, `services/data-pipeline/src/freshness.py`) ; les tâches `source_detail` de relecture tombent une heure avant (71 h, 23 h, 5 h : `enqueue_due_source_details_unlocked`, politique `app_private.listing_review_policy()`, migration `20261201100000`).
- Enrichissement : unité toutes les 30 minutes, au maximum 40 tâches et 1 200 secondes de travail ; processus interrompu après 25 minutes. Collecte interrompue après 35 minutes.
- Écrivain : réservation SQL unique et groupe de concurrence GitHub partagé avec les lancements manuels. Les réservations automatiques abandonnées expirent après une heure.
- Publication : lots de 25, journal des décisions dans la transaction. Un enrichissement ne peut pas recréer une ligne supprimée ou remplacer une révision plus récente.
- Reprise : trois reprises HTTP après l’essai initial, respect de Retry-After ; deux refus persistants suspendent les appels répétés. Un détail réussi est réutilisable après panne pendant six heures si sa carte source est identique. Les checkpoints sont purgés après 24 heures.

## Interrupteurs et limites

L’administration permet de suspendre ou réactiver une source. La réactivation conserve la date Retry-After existante. Une suspension empêche les prochains départs ; elle n’interrompt pas brutalement une transaction en cours.

Le contrôle global est `auction_pipeline_control.enabled`. Le mettre à false suspend les nouveaux départs automatiques. `auction_source_state.enabled` commande chaque source. Les opérations SQL sont réservées au service ; les tables ne sont pas accessibles aux utilisateurs publics.

Le budget initial est de 40 requêtes IA par exécution et 5 USD par jour UTC. Chaque requête réserve au maximum cinq minutes de calcul avant son envoi. Un budget atteint diffère la tâche sans consommer une tentative de reprise. Le fournisseur reçoit une durée maximale de cinq minutes.

L’estimation utilise `predict_time × 0.000975 USD/s` pour la version existante épinglée de Qwen sur L40S. Les requêtes sans métriques conservent leur réservation maximale, elles ne sont pas comptées à zéro. Ce suivi ne remplace pas la facture. Références vérifiées le 12 septembre 2026 : [modèle](https://replicate.com/zsxkib/qwen2-7b-instruct), [tarifs](https://replicate.com/pricing), [métriques](https://replicate.com/docs/reference/http).

## Preuves et états

`auction_collection_items` conserve les identités source, lots, URL canonique, décisions et motifs. Les nombres publiés doivent être rapprochés de ce journal ; une fusion ou plusieurs écritures de la même fiche ne constituent pas de nouvelles annonces.

Une absence n’est établie qu’après un inventaire certifié complet. Une panne conserve l’état de présence précédent et signale séparément l’indisponibilité. Aucune suppression n’est déclenchée par cette absence. Report et contradictions de date suspendent l’expiration ; une date passée ne signifie jamais « vendue ».

Les changements de documents invalident la synthèse courante. Les empreintes SHA permettent aussi de détecter un remplacement à URL identique sur un nouveau worker. Les anciennes preuves documentaires sont conservées séparément et les faits source sont utilisés avant la nouvelle extraction.

L’audit manuel des sources (`source-coverage-audit.yml`) publie dans son journal et son artefact des nombres par source et des noms fixes : champ, état, motif, type d’erreur. Le détail d’une annonce s’obtient en local, avec l’option `--details` (voir `services/data-pipeline/README.md`).

Les observations exposent fraîcheur, décisions, latence p95, durée et consommation. Une alerte est émise à l’ouverture d’un incident et à son rétablissement, sans répétition périodique. Les échecs de livraison restent à reprendre. Vérifier les exécutions du workflow opérationnel récepteur, pas seulement la colonne `delivered`.

## Validation avant activation

La première exécution CI de la PR 124 a validé les migrations depuis zéro, pgTAP, les parcours Playwright, Python 3.11 et 3.12 et CodeQL. Elle a signalé deux écarts de formatage web, corrigés. Les intégrations PostgreSQL couvrent notamment publication atomique, expiration des verrous, générations obsolètes, alertes, budget, checkpoints et panne sans disparition. Les contrôles doivent tous passer sur la révision finale.

L’administration a été vérifiée localement avec une session fictive et des données simulées, y compris le bouton de suspension. Cela ne constitue pas une preuve de production. Les artefacts de diagnostic initial sont conservés dans `docs/audits/diagnostic-production-2026-09-12*` du workspace de diagnostic.

## Qualification restante et critères de sortie

- Déployer et vérifier la version réelle et les migrations ; supprimer la planification mensuelle distante du collecteur Licitor secondaire.
- Activer les deux sources pilotes et vérifier déclenchements, réception d’un incident et de son rétablissement, isolation et reprise effective après interruption.
- Valider factuellement les 100 annonces du diagnostic. L’échantillon initial est une sélection, pas une validation.
- Expliquer individuellement les différences d’inventaire. Le diagnostic initial comporte 717 URL non expliquées ; aucun taux de couverture complet n’est revendiqué.
- Qualifier puis étendre aux autres sources, en respectant leurs refus d’accès et leurs capacités. Vérifier la cadence détaillée de chaque adaptateur et la diminution du reliquat.
- Vérifier au moins 95 % des fiches du périmètre pilote dans le délai prévu, aucun doublon de reprise et aucune contradiction critique connue présentée comme certaine. La période de sept jours a été annulée explicitement par l’utilisateur le 13 septembre 2026.

Le chantier ne peut pas être clôturé sur la seule livraison du code : les validations techniques et de production restent nécessaires, sans attente de sept jours.

## État réel au 12 septembre 2026, après la première qualification

La PR 124 est fusionnée (`ad3df6028c0e3b57b2e7fcb3f8f99ce8dd824b80`), les six migrations sont appliquées (workflow 34699762104 réussi), et le déploiement `dpl_7WeqUeGM36aACGz7LFVeRryxn25J` est prêt sur immojudis.com. Les cinq contrôles publics passent. Le cron secondaire du projet immojudis-licitor est désactivé (`disabledAt=1789223361085`).

Le pilote a été activé à 14:50:27 UTC. Le tick de 15:00 a déclenché sans intervention le run Licitor `5af869ed-c1f4-469a-be0e-5ca00dc9f80e`, workflow 34700896879. L’alerte `pipeline.enrichment.stalled` a effectivement été reçue par le workflow 34700897507 : résumé publié et signal incident émis. Le workflow récepteur échoue intentionnellement pour signaler un incident.

**Le pilote est actuellement suspendu et la période de stabilité n’a pas commencé.** Avant toute publication, la qualification a révélé que les collectes ciblées ne réutilisent pas encore systématiquement les URL canoniques déjà fusionnées en base. Le contrôle global a été désactivé, `observation_started_at` remis à null, puis la collecte interrompue avec 157 découvertes/checkpoints et aucune publication dans son journal. Il faut corriger et tester la fusion transactionnelle avec les identités existantes avant réactivation. Les détails sauvegardés doivent être repris automatiquement, avec leur vraie date de vérification.

La durée des checkpoints par annonce doit aussi être corrigée/mesurée : la collecte ne doit pas attendre tous les détails avant de publier les premiers lots admissibles. Ne pas perdre les protections de provenance, d’admission et de version en introduisant cette publication progressive.

Le contrôle de 100 annonces est lancé sur la branche `feat/pipeline-pilot-qualification`, PR 125, workflow 34700628712. Ses artefacts sont dans `/private/tmp/immojudis-quality-20260912`. Le premier audit a une erreur d’en-tête Accept pour les API notariales (406) ; la correction utilise le même Accept JSON que les collecteurs et doit être relancée pour le groupe `notarial`. Les refus 403 d’Enchères Publiques restent respectés. Un résultat de parser reste à examiner ; les documents conservés dans l’artefact ne sont pas présentés comme relus.

Cas confirmé : Rouen, annonce `1dc4178d-f27e-41a9-a7dd-a182b29a0308`. Source : https://avoventes.fr/enchere/appartement-cave-a-rouen . Elle distingue 60,37 m² Carrez, 62,34 m² au sol et une cave de 57,06 m² ; la base portait 62,34 Carrez et 117,43 habitable. Deux réserves sourcées ont été ajoutées en production et la synthèse invalidée. Les corrections locales suppriment les conversions implicites superficie→habitable/Carrez, conservent la surface générique avec réserve et passent 1 200 tests Python (29 ignorés sans base). Il reste à vérifier l’attestation de superficie et à appliquer la correction factuelle justifiée.

Le suivi horaire du présent fil est actif : `fiabilisation-des-annonces-immojudis`. Il doit continuer après qualification, puis être arrêté seulement lorsque tous les critères utilisateur sont prouvés. La copie de travail est toujours `/private/tmp/immojudis-reliability-20260912`, désormais branche `feat/pipeline-pilot-qualification`.

### Corrections supplémentaires pendant la qualification

Le run interrompu est bien finalisé `failed` à 15:10:19 UTC ; ses checkpoints restent disponibles. La publication progressive par lots et la réutilisation d'une connexion pour les checkpoints évitent désormais d'attendre toute la source. La résolution transactionnelle conserve l'identité canonique et refuse les anciennes révisions. Une collision est mise en quarantaine individuellement, sans bloquer les autres annonces du lot.

Le diagnostic d'alias révèle 31 URL partagées par plusieurs lignes, concernant 53 fiches distinctes, pas 31 doublons certifiés. Preuve locale : `/private/tmp/immojudis-collisions.json`. Certaines sont de vrais doublons probables à rapprocher ; d'autres associent des biens manifestement différents. Ne pas supprimer ou fusionner cette liste sans vérification. Neuf fiches issues des fusions incohérentes Enchères Immobilières/Gentilly sont mises en quarantaine en production avec l'état antérieur conservé. Les rapprochements par simple commune/date/prix et entre URL distinctes du même éditeur sont désormais refusés. La normalisation rejette une valeur monétaire comme adresse ; 220 anciennes valeurs ont été retirées en production, coordonnées et synthèses invalidées, preuve et réserve conservées.

L'attestation de Rouen a été inspectée visuellement sur ses trois pages. Pages 1–2 : appartement lot 1, Carrez 60,37 m², sol 62,34 m² ; cave lot 7, sol 57,06 m² et Carrez zéro ; total au sol 119,40 m². Aucune surface habitable n'est certifiée. PDF `https://avoventes.fr/public/uploads/cabinet/428/documents/6a96eb63466c1ttt.pdf`, SHA256 `208d2a668484a239bfd096ba9bff7bad0a485f7969fa2442d883758954a3cb5e`. La production porte maintenant Carrez/app 60,37 et habitable null, avec preuves/pages et anciennes valeurs archivées.

La CI de `2af5694` avait échoué sur `quality_flags.includes` (type unknown), corrigé par une vérification de tableau. Validation locale suivante : 1 208 tests Python réussis, 31 ignorés sans base ; 21 tests d'intégration PostgreSQL réussis ; typecheck réussi. Le premier audit complet a été annulé sans résultat Enchères Immobilières. L'audit écrit maintenant sa progression, y compris les fiches non tentées/interrompues. La nouvelle relance notariale doit aussi utiliser l'identifiant de l'URL, les anciens `external_id` ayant parfois été remplacés par ceux d'un alias. Le pilote reste suspendu jusqu'à validation et réconciliation des identités.

La migration `20260912155824_pipeline_source_specific_freshness.sql` corrige le dénominateur et les horodatages : chaque source compte également ses alias fusionnés, mais seule une vérification de ses propres URL peut établir sa fraîcheur. Une date mal formée ou future ne la certifie pas. La présence/indisponibilité concerne aussi les alias déjà connus lorsque leur source échoue. La nouvelle intégration PostgreSQL couvre un alias Licitor ancien malgré une observation Avoventes récente ; 22 intégrations passent désormais. Cette migration doit être appliquée avant le prochain pilote et ne démarre aucune planification.

Les contrôles de surface suivants corrigent `01 ha 00 a 30 ca` (10 030 m², pas 30), refusent d'attribuer la première parcelle d'une série à tout le terrain et acceptent le libellé « Carrez totale ». La suite complète passe désormais 1 210 tests (32 ignorés sans base). L'audit notarial 34703765903 vérifie 6/6 AGRASC et 12/14 Notaires ; les deux URL notariales restantes répondent 400 même avec leur identifiant canonique correct et restent non vérifiées. Le run 34703766845 conserve enfin l'artefact partiel Enchères Immobilières malgré sa limite de 20 minutes ; ne pas le présenter comme un contrôle complet.

Trois anciennes fiches supplémentaires portant déjà une contradiction critique d'identité/procédure sont mises en quarantaine : `a911a0da-4936-4d02-bbcc-53dd9750a885`, `6225a9bf-b147-4c6f-b265-52c799c49c3a`, `d838f5ac-761d-45d4-ac91-79f7bf2aeaf8`. Les sources Enchères Publiques (403) et Enchères Immobilières (timeouts) sont explicitement désactivées avec leur état et motif ; 298 fiches ont reçu une réserve d'indisponibilité, sans déduire de disparition.

> **Mise à jour du 14/11/2026 (décision du propriétaire, état des lieux D13).** Pour une source désactivée, une
> vente « upcoming » sans date d'audience qu'aucune collecte n'a revue depuis plus de 14 jours passe désormais en
> statut « unknown » : elle n'est plus présentée comme à venir. La source ne tournant pas, aucune condition
> d'inventaire ne s'applique ; le reste vaut comme pour une source active : rien n'est retiré ni supprimé, le statut
> précédent est gardé dans `raw_payload.unseen_undated`, au plus 15 % des ventes visibles de la source d'un coup
> (au moins une), alerte `catalogue.unseen_undated.<source>` au-delà. Fonction
> `app_private.mark_unseen_undated_sales` (migration `20261119101020`), appelée à la fin de chaque passage du runner
> autonome pour toutes les sources désactivées (`src/source_absence.py`). Les ventes datées et les réserves
> d'indisponibilité ne changent pas.

Corrections factuelles sourcées en production : Montoire `28b071ea-91d9-4867-ae9d-c9b578a51cba`, habitation 149,68 m², ancienne surface au sol 170,07 retirée du champ habitable, 155,56 m² du commerce retirés du terrain ; Lyon `447ea205-aec6-402a-b104-418ceb88fedf`, surfaces propres aux bureaux retirées des totaux de l'immeuble ; Romilly `fff6c926-7190-4268-9876-63a3eced8509`, terrain 10 844 m² = 10 282 des huit parcelles principales + 562 du jardin, calcul et composantes conservés ; Vidauban `87d6182e-48be-4c00-8a9d-0330dcec5bce`, deux lots distincts (24 000 / 30 000 EUR, Carrez 51,82 / 42,90), occupation globale inconnue et périmètres incertains documentés. Les analyses précédentes sont invalidées.

Le contrôle Le Cannet `5d988d56-a7f5-4df8-a42b-c00a969e5cab` a obtenu la page de recherche Avoventes au lieu d'une fiche. Le parser rejette désormais ce retour sans emprunter un code postal d'une autre annonce et le collecteur conserve les faits connus sans avancer leur fraîcheur. Les ventes explicitement en plusieurs lots portent une réserve de prix/surfaces/occupation par lot. Validation locale finale de cette étape : 1 212 tests Python, 32 ignorés sans base, typecheck/Ruff/formatage réussis. Les 634 écarts Notaires de l'inventaire initial portent tous une date source antérieure au délai de conservation à l'heure du diagnostic ; cela explique leur inéligibilité actuelle, mais ne prouve ni leur vente ni le motif historique de chaque écriture absente. Les 83 autres écarts demandent encore un examen individuel.

## Reprise après la PR 125 et vérifications complémentaires

La PR 125 est fusionnée en `cffb72db7d308dfe16fa726eeebad0bb19441e81` à 18:24:14 UTC. Tous les contrôles de sa révision `0431a00053df6b4e5c4257872276531e126190d5` passent, y compris Python/PostgreSQL et Playwright. Le déploiement `dpl_9F8E7c3mUfdhgVXqUvSsqUdg4re3` est READY/PROMOTED sur immojudis.com ; les cinq contrôles publics passent à 18:26:02 UTC. La migration de fraîcheur est appliquée par le workflow 34710610492, réussi.

Le pilote a été réactivé à 18:26:27 UTC. Le tick de 18:30 a créé le run Licitor `15fff494-7f63-4022-a3ef-878436f0d54c`, workflow 34711375564, démarré à 18:30:49. La période d'observation reste null : il faut prouver les publications et la reprise des checkpoints avant de la démarrer. La branche de travail suivante est `feat/pipeline-reconciliation-and-capacity` dans la même copie isolée.

**Correction de la conclusion provisoire sur les 634 dates notariales :** l'ancien adaptateur choisissait parfois la date d'ouverture des offres. Une ouverture passée ne suffit donc pas à classer une fiche expirée. La correction conserve ouverture et clôture, affiche la clôture pour VNI et suspend l'expiration si l'intervalle est incomplet. Les 200 fiches VNI historiques sans intervalle sont protégées provisoirement en production par une clôture inconnue explicite et une réserve sourcée. La réserve temporaire n'est levée qu'après récupération d'un intervalle valide de la même source. Ne pas compter les 634 comme réconciliées avant le nouvel inventaire avec fenêtres complètes.

Le rapprochement des 717 URL retrouve 87 archives déliées du catalogue (50 Avoventes, 14 Info Enchères, 23 Notaires), toutes avec une date passée. La preuve est `/private/tmp/immojudis-unresolved-bridges.json` ; elle ne certifie pas à elle seule l'absence de report. Les 19 URL sans date dans l'inventaire ni archive sont gelées dans `config/reconciliation-remaining-20260912.json` ; audit en lecture seule 34711288236 réussi, résultats à examiner. Aucun résultat de vente n'est inféré.

Le calcul des dix sources prend 13 632 ms en production (EXPLAIN ANALYZE). La migration `20260912183031_pipeline_freshness_single_scan.sql` matérialise les métadonnées une seule fois et calcule les sources ensemble ; les observations réutilisent ce résultat. Les tests PostgreSQL passent, mais la migration doit encore être vérifiée/appliquée et son gain mesuré.

## Contrôles de 18:45–19:00 UTC

Le pilote Licitor poursuit la publication pendant la collecte : 347 décisions publiées, 3 quarantaines et 22 découvertes en attente au dernier relevé intermédiaire. Ces nombres sont transitoires, pas une couverture certifiée. 125 checkpoints ont été restaurés auparavant.

L'inventaire notarial 34712219345 est terminé : 827 URL sur 35 pages, sans erreur, découverte certifiée ; 818 fenêtres VNI ont une clôture explicite. Les 634 URL absentes du catalogue initial sont toutes retrouvées et leur clôture (non leur ouverture) est antérieure au délai de conservation de 24 heures. Rapprochement individuel : `/private/tmp/immojudis-notarial-reconciliation-closing.json`, preuve source `/private/tmp/immojudis-notarial-closing-inventory-20260912`. Cela explique leur exclusion actuelle, sans inférer « vendue » ni certifier le motif historique d'une suppression.

L'audit complémentaire 34712218123 finit mais les 14 fiches Cessions de l'État restent non vérifiées : après réutilisation de la chaîne TLS existante, elles répondent 403. La réussite du workflow ne vaut pas réussite des fetches. Le contrôleur de cet audit suspend maintenant les appels après deux refus. Les quatre Avoventes sont des audiences passées avec fenêtre de surenchère encore ouverte ; conserver cette distinction. L'AGRASC Nice nécessite encore une preuve de statut/date dans la page Agorastore.

La PR 126 ajoute la publication sans GPS dans les vues authentifiées, en conservant le filtre de coordonnées côté carte, et aligne l'aperçu public sur les reports/quarantaines. Elle dissocie aussi le skip des fiches fraîches de la présence d'un score IA. Les contrôles de fraîcheur source restent obligatoires. Les surfaces notariales non qualifiées deviennent génériques ; les contradictions entre surfaceHabitable et description restent explicites avec leurs deux valeurs et leur provenance. Ces dernières corrections ne sont pas encore déployées.

## PR 126 en production et suite de la qualification

PR 126 fusionnée à 19:00:04 UTC, commit `05bbdfb977f53d00979c76d1ff3aa4a8b28cbb14`, toutes les validations de `0718f2a` réussies. Déploiement production READY/PROMOTED `dpl_4WFUqjV9kpwE8jsmfqoqfe5HqZsp`. Smoke public 5/5 à 19:01:42 UTC. Migrations `20260912183031` et `20260912184452` appliquées par 34712852703, réussi. Mesure fraîcheur groupée : 5723 ms contre 13632 ms auparavant ; 270 fiches sans GPS visibles, zéro quarantaine visible.

Le vrai transport de production Cessions de l'État (variables du relais existant, absentes du premier audit complémentaire) permet le contrôle des 14 URL : toutes portent explicitement « Expiré ». Preuve 34712578397, `/private/tmp/immojudis-reconciliation-production-transport-20260912`. Ne pas confondre ses résultats avec le refus du chemin direct GitHub. Le périmètre complémentaire passe à 83 URL pour vérifier aussi les 64 anciennes archives Avoventes/Info Enchères. L'AGRASC Nice nécessite le décodage du modèle public React déjà géré par le collecteur ; le HTML textuel ne contient que le titre.

À 19:04:20 UTC, Licitor : inventaire complet certifié 643 URL, 609 requêtes réussies, zéro erreur, 619 publications dans la phase finale encore en cours. Les métriques finales et la reprise automatique restent à vérifier.

Relecture indépendante supplémentaire du gel de 100 : `/private/tmp/immojudis-quality-consolidated-100.json`, état catalogue `/private/tmp/immojudis-sample-current-1858.json`. Corrections production : Mazarine 50de9572 Carrez 17.11 au lieu de 11 (espace après virgule), habitable non attestée ; Roanne fa0a1ac7 retire 42 Carrez du total de l'immeuble (seul dernier appartement) ; Revel bb9403b2 terrain inconnu avec réserve 1742 + tiers indivis de 91 versus champ opérateur 92 ; Seyssuel 6a486c10 quarantainé, description explicite « PAS D’ENCHERES SUR CE BIEN » contre catégorie VNI ; Aix 2c760bba réserve 150 habitables description versus 176.89 API ; Toulon 81e0486f réserve postale 83000/83200. Anciennes valeurs et analyses conservées/invalidées. Saint-Fons 8ab46c5c quarantainé : lot 8 à droite et lot 9 à gauche ne sont pas un seul bien. L'autre Saint-Fons 027a9a3e est déjà quarantainé par la reprise Licitor (1er/2e étage, lots et procédures différents).

Nouveau défaut critique détecté : 13 fiches futures portent un résultat d'adjudication, souvent obtenu par extraction d'un jour calendaire ou concaténation de champs. La branche suivante `feat/pipeline-qualified-source-evidence` supprime le champ générique « adjudication » des montants explicites, exige une monnaie pour le libellé générique, et met en quarantaine un résultat associé à une vente future. Il faut encore vérifier/réparer ces 13 lignes et leurs éventuelles preuves statistiques, puis finir la qualification des 100. L'observation de sept jours n'a toujours pas commencé.

Le pilote Licitor a atteint la limite à 19:05:49 UTC après inventaire complet : **632 publiées + 11 quarantaines = 643 découvertes**, aucun reliquat de publication dans le journal. L'état du run reste failed/interrupted, la prochaine tentative est fixée automatiquement à 19:35:51 UTC ; aucune relance manuelle. La fin du journal prouve des appels BAN en série à cette étape. La correction suivante supprime ces appels de la finalisation automatique, les reporte sur les petites tâches d'enrichissement, et ignore les fiches quarantainées dans le worker. Le dernier inventaire complet est donc acquis mais la dernière publication complète n'est pas encore certifiée par une exécution terminée.

Les 13 résultats associés à des audiences futures sont mis en quarantaine avec le montant candidat et l'état antérieur conservés ; aucun prix d'adjudication n'est laissé certain. Parmi eux, six possèdent un bridge statistique : tous restent `outcome_status=unknown`, `training_eligible=false`. Il faut encore qualifier puis republier les faits admissibles de ces fiches.

L'audit 34713266250 a effectivement récupéré les 83 pages. Le modèle public Agorastore de Nice indique une clôture au 10 septembre 2026 à 16:30:29 +02:00 : son exclusion par expiration est expliquée. Fichiers `/private/tmp/immojudis-reconciliation-83-20260912`. Les 64 pages correspondant aux archives Avoventes/Info demandent encore la réconciliation de leur date/statut précis. Tests après correction de finalisation : suite complète 1222 réussites / 32 ignorés sans base, puis 40 tests main/worker réussis avec contrôle du géocodage différé.

Le tableau durable `docs/audits/source-reconciliation-20260912.json` explique les 717 écarts initiaux URL par URL : 635 clôtures explicitement passées, 67 audiences passées (fenêtres de surenchère Avoventes conservées distinctement), 14 expirations explicites Cessions, **1 erreur d'expiration réparée**. Marsannay-la-Côte annonce « VENTE REPORTÉE » sans nouvelle date ; restauration sous verrou du catalogue, ID `d627e042-b521-4207-beac-c374b75f324d`, status postponed, sale_date et échéance de rétention null, visibilité vérifiée. La date du 16 septembre visible ailleurs dans la page appartient à un autre bien. Le parseur extrait désormais l'événement du seul en-tête propre à la fiche.

Vench a démarré automatiquement à 19:15:01 UTC, run `bbe8f435-917d-4e70-9f6f-a71367fdf269`. La défaillance de Licitor n'a pas bloqué l'autre source. Mesure transitoire : Licitor 610/713 fraîches, Vench 540/660 ; la cible 95 % n'est pas atteinte. Il faut rapprocher aussi les anciennes fiches/alias absents des nouveaux inventaires et ne pas avancer artificiellement leur horodatage de contrôle. La période de sept jours reste non démarrée.

Les réserves anciennes de surface, d'occupation et de tribunal deviennent également visibles sans exiger un objet source_conflicts récent. Aucun enregistrement marqué occupation_conflict n'est présenté vacant dans la base au contrôle. Validation locale finale de cette étape : 1223 tests Python réussis (32 ignorés sans PostgreSQL), typecheck réussi, 3 tests du composant qualité réussis.

## Contrôles de 19:27–19:30 UTC

PR 127 intégrée après tous les contrôles réussis, merge `777cbe142acbdb877a19c6f8584b290e5013ed56` à 19:27:00 UTC. Déploiement de production `dpl_ECbGzuAtLSDpjQS7dxpbNHGzTKvK` READY/PROMOTED sur ce SHA ; cinq routes publiques vérifiées à 19:29:17 UTC. Le géocodage différé sera donc pris en compte au prochain run, sans modifier le run Vench déjà commencé.

Le déficit de fraîcheur Licitor est localisé : 103 des 713 fiches actives sont absentes du dernier inventaire complet, toutes de source primaire Licitor. Leur présence est correctement `absent`, mais cette constatation ne vaut pas contrôle de fiche. Un contrôle direct en lecture seule des 103 URL gelées est lancé depuis GitHub avec les accès production : run `34714281896`, branche `feat/pipeline-absent-detail-verification`, configuration `config/absent-licitor-20260912.json`. Il faut examiner les preuves avant toute expiration ou correction. La vérification périodique des fiches connues absentes de l’inventaire reste à intégrer au mécanisme existant ; ne pas considérer le chantier fraîcheur terminé.

Relecture supplémentaire de l’échantillon : Annecy `0c78e2ee` porte désormais une réserve prix API 190000 EUR / description 199000 EUR, et seule la surface explicitement Carrez est conservée comme qualifiée. Villefranque `4c3010d8` : 162.65 m² est le hangar, retiré du terrain ; occupation globale occupied avec détail du seul local déclaré loué. Muret `70a31b6b` : surfaces des parties retirées du total, terrain 998 m² = 891 + 107 des deux parcelles nommées. Trappes `69bfbe7d` : trois lots de vente explicités (25000 / 25000 / 30000 EUR), 34.86 m² du troisième appartement retirés des champs globaux associés au premier prix. Preuves et anciennes valeurs conservées dans `qualification_scope_review`, analyses précédentes invalidées. Ces corrections ne valent pas validation documentaire de tout l’échantillon.

Le contrôle 34714281896 est réussi : 103/103 pages récupérées, chacune avec une ligne d’audience datée explicite et passée depuis plus de 24 heures, aucun report annoncé, deux mentions « Vente non requise ». Preuves durables : `docs/audits/licitor-absent-detail-evidence-20260912.json` (date, ligne source, empreinte et horodatage par URL). Les 103 fiches avaient une date catalogue nulle et au plus une observation ; aucune fenêtre de vente concurrente. Mise à jour conditionnelle sur identité, date nulle, résultat nul et absence de modification depuis le contrôle : 101 statuts past, 2 withdrawn. Aucune déduction de vente conclue ; aucune suppression directe. La rétention existante conserve son contrôle des preuves statistiques. Vérifier ensuite le bridge et la mesure de fraîcheur ; poursuivre l’intégration du contrôle périodique des fiches absentes.

## Vérification des archives et du reliquat Vench

Après le passage automatique de la rétention, les 103 fiches Licitor ont quitté le catalogue : 103 bridges détachés, 103 résultats unknown, 103 exclus de l’entraînement statistique. Vérification SQL effective, pas simple décompte des suppressions.

Le contrôle des six dernières fiches Vench anciennes (run GitHub 34714668452) réussit : six audiences explicites du 1er au 9 septembre 2026, dates précédemment nulles en base, aucun report dans les données récupérées. Preuve `docs/audits/vench-stale-detail-evidence-20260912.json`. Mise à jour conditionnelle des six statuts past et dates, sans déduire un résultat ; aucune suppression directe. Vérifier leur archivage au prochain tick de rétention.

Le parseur Licitor reconnaît désormais les mentions propres à une ligne « Vente non requise », « Vente reportée » et « Vente annulée ». Trois tests ajoutés prouvent le retrait sans résultat inventé, la protection du report contre expiration et le maintien d’un résultat inconnu ; 19 tests Licitor et 5 tests d’audit réussis, Ruff/diff check réussis. PR 128 ouverte ; finaliser la description sur ce périmètre et attendre la CI de la dernière révision avant intégration. Le run Vench 34713609273 est toujours actif, sur l’ancien code PR126 ; ne pas le relancer sur un simple délai d’observation.

La relecture des 13 anciennes fausses adjudications identifie une concaténation supplémentaire : une description terminée par « prix d’adjudication » pouvait emprunter le montant d’un autre bloc (Houilles 445000 EUR, en réalité mise à prix). Révision `72e31ef` de la PR128 : chaque bloc est analysé séparément, test de régression ajouté. Recomposition en lecture seule des 13 raw_payload : 13 statuts upcoming, 13 résultats nuls. Fichiers locaux `/private/tmp/immojudis-future-results-review.json` et `/private/tmp/immojudis-future-results-recomputed.json`. Les quarantaines de production restent en place tant que les autres réserves de périmètre n’ont pas été examinées et le correctif déployé. Suite complète : 1227 tests Python réussis, 32 ignorés sans PostgreSQL ; CI 72e31ef en cours. Ne pas intégrer une ancienne révision sur la foi de tests précédents.

PR128 intégrée après tous les contrôles réussis : `144a8ec23bbfa21456c26774719c08dff7c7916b`, 19:46:54 UTC. Vérifier le déploiement puis réexaminer les 13 quarantaines. Les six archives Vench sont effectivement détachées avec résultat unknown et entraînement exclu, comme les 103 Licitor.

Branche suivante `feat/pipeline-enrichment-unknown` : la file Python et la fonction SQL de claim excluaient le statut unknown. Correction de l’admissibilité, sans modifier les protections d’expiration/quarantaine. Migration `20260912194309_enrich_unknown_active_listings.sql` restaure uniquement les dernières tâches annulées par l’ancien filtre, en conservant les budgets de tentatives et les autres annulations. Tests PostgreSQL 9/9 et fiabilité 12/12 passent. Aucun job associé à une fiche actuellement unknown en production au contrôle ; cette protection couvre les prochaines publications factuelles incomplètes.

Vench est terminé avec succès en base à 19:46:01 UTC : inventaire certifié 669 URL sur 56 pages, 191 requêtes réussies, aucune erreur, publications complètes horodatées 19:46:05. Le workflow 34713609273 est rouge uniquement à l’étape `pipeline_health`, qui signale le reliquat et la fraîcheur globaux d’autres sources ; journal `/private/tmp/immojudis-vench-pilot-failure.log`. La PR129 ajoute un mode de rapport global avec avertissement explicite au workflow de collecte ; le mode de contrôle de santé par défaut continue de retourner une erreur. Les incidents opérationnels restent suivis séparément. 13 tests de récupération passent.

PR128 déployée : `dpl_DcW6jqi23GvWfRAvkR9n8YVJtUFP`, READY/PROMOTED sur `144a8ec23bbfa21456c26774719c08dff7c7916b`. Smoke 5/5 à 19:49:06 UTC. Licitor attend toujours sa reprise automatique, aucune dernière publication complète certifiée ; ne pas démarrer encore l’observation de sept jours.

## Réexamen des fausses adjudications après déploiement

Dix fiches sur treize rétablies en production : résultat nul, procédure recomposée avec le code déployé PR128, suppression du seul motif de quarantaine `result_conflicts_with_future_sale_date`, version catalogue vérifiée avant écriture. Les dix sont visibles dans `v_auction_sales_app` ; trois autres gardent leur conflit de procédure et restent quarantainées. Anciennes preuves conservées, synthèses précédentes invalidées. Tournefeuille conserve environ 400 m² explicitement décrits (270+130), avec réserve face au champ API272 de périmètre différent.

Les trois conflits résiduels (c200ec4b, e8de7de4, 28b03ba9) sont liés au classement État/notaire en familles exclusives, alors que le corpus désigne une vente domaniale à la Chambre des notaires. Correctif local suivant : distinguer le cadre domanial du lieu notarial, conserver des règles de participation non déterminées faute de preuve particulière. Une contradiction tribunal/notaire reste bloquante. De plus, le délai notarial générique de 45 jours est remplacé par un délai extrait explicitement du cas, ou inconnu ; Tournefeuille indique 40e jour suivant adjudication et a été corrigée avec provenance en production. Douze tests de procédure passent, Ruff/diff check passent. Modifications locales src/sale_procedure.py et tests/test_sale_procedure.py non encore intégrées à une PR suivante ; PR129 attend sa CI.

PR129 fusionnée après tous les contrôles réussis : `56bfe130fbaca93f04780fcdb1ddba76dce0d538` à 19:57:06 UTC. Application de la migration d’admissibilité lancée via 34715645728 ; vérifier son résultat et le déploiement avant de considérer le correctif actif. Branche suivante `feat/pipeline-procedure-source-evidence` pour les trois faux conflits État/notaire et les délais de paiement sourcés. Suite locale complète avec ce correctif : 1230 réussites, 33 ignorés sans base.

## Reprise du 13 septembre, 08:00–08:13 UTC

PR130 intégrée (`969ac51ca287363f968198e029c9e7076f5e3535`). PR131 intégrée après tous les contrôles (`1e02c05e0593fe7cc66f06a9b5b84f3bcb82684e`), production `dpl_HJWD44tDc5YXNxTbfVfMTfD8UQ9y` READY/PROMOTED ; cinq routes publiques réussies à 08:09:28 UTC. L'épuisement de budget traverse désormais les trois chemins d'extraction IA jusqu'au report sans consommation de tentative. 25 tests de récupération/autonomie passent avec PostgreSQL jetable.

Incident constaté : 135 tâches en échec avaient leur dernière tentative imputable à `budget exhausted`. Instantané préalable `/private/tmp/immojudis-budget-failed-snapshot-20260913.json`. Les 135 versions inchangées ont été remises en attente après déploiement, avec restitution d'une seule tentative prouvée et échéance au prochain minuit UTC. Aucun effacement des erreurs antérieures ni remise à zéro générale. Prochain enrichissement temporairement différé à 08:31:08 UTC ; collecte inchangée.

Cause complémentaire prouvée dans le journal du worker 34726830325 : réponses Replicate 202 acceptées, puis erreur PostgreSQL `estimated_usd ... numeric ... text` lorsque le coût est encore nul. Les 17 réservations du 13 septembre n'ont donc aucun identifiant de prédiction persisté, total réservé 4.9725 USD, coût réel inconnu. Ne pas les libérer en les déclarant gratuites. PR132, branche `fix/prediction-reservation-outcomes`, commit `104c59c`, ajoute le cast numérique et teste acceptation sans coût puis finalisation par identifiant. CI en cours ; pas encore intégré.

Reprise automatique Licitor vérifiée : échec du run 248da3ac à 03:20, puis succès du run 8207d4bf à 04:29:40 (GitHub 34736835208). Les 643 checkpoints sont réutilisés avec leurs dates originales antérieures à 04:00. Registre final : 535 publications principales + 93 alias fusionnés + 15 quarantaines `ambiguous_persisted_identity` = 643 URL. Ne pas confondre cette réconciliation avec une preuve indépendante d'absence de tout doublon historique.

Vench a réussi automatiquement à 02:17:53 (GitHub 34731921084). À 08:11 environ : Licitor 607/607 fiches fraîches ; Vench 523/654. La cadence à six heures après la fin du run laisse un creux de fraîcheur des ventes proches : corriger la planification et intégrer les contrôles des fiches connues, puis mesurer. Observation de sept jours toujours non démarrée. Branche locale `feat/pipeline-recurring-source-details` : lecteur partagé, préparation de révision et six tests ; pas encore de tâches récurrentes raccordées.

PR132 intégrée à 08:14:07 UTC, merge `f36d748d08cae2e48c52753c9f6134ea2c5f133d`, production `dpl_Eh1GSonwY4qx6E1HKAP3Z1qY5TEV` READY/PROMOTED, smoke cinq routes réussi à 08:18:51. Plafond journalier porté temporairement de 5 à **6 USD** pour vérifier un prochain traitement automatique sans libérer les 4.9725 USD de réservations dont le coût reste inconnu. Réévaluer ce plafond après observation du coût et du reliquat ; aucune relance manuelle du worker.

Intégration en cours sur `feat/pipeline-recurring-source-details` : migration locale `20260913081411_recurring_source_detail_jobs.sql`, **pas encore appliquée**, activation distincte `auction_pipeline_control.source_details_enabled=false` par défaut. Les URL primaires et alias sont vérifiées séparément, avec marge initiale d'une heure avant leurs échéances de 6/24 heures ; mêmes tâches, ordonnanceur et verrous. Deux tests PostgreSQL couvrent pause, alias, répétition sans doublon et déclenchement par l'ordonnanceur existant. L'écriture d'une révision vérifiée et la terminaison de sa tâche sont atomiques ; six scénarios PostgreSQL couvrent lease expirée/réattribuée, version modifiée, fiche supprimée et rollback. Une source inchangée conserve les qualifications documentaires ultérieures. Attendre raccordement et revue du worker avant déploiement/activation ; ces tests ne certifient pas encore la capacité réelle.

PR129 déployée : `dpl_3pYnwBfHrMAt6E7Wc4M5cPCakeUX`, READY sur le SHA `56bfe130fbaca93f04780fcdb1ddba76dce0d538`. Smoke 5/5 à 19:58:19 UTC. Migration `20260912194309` confirmée dans le registre de production ; workflow 34715645728 encore en contrôle de dérive du schéma. PR130 ouverte, head `5ef071e`, tests/CI à suivre. Aucun run nouveau avant le tick attendu de 20:00 ; la file d’enrichissement est prioritaire si son retard dépasse trente minutes. Ne pas déclencher une relance manuelle pour contourner cet ordre.

Workflow de migration 34715645728 terminé avec succès. Le tick de 20:00 crée automatiquement le run d’enrichissement `7a392590-3aab-4980-bb9e-758f70d4d11b`, workflow 34715773835, code main `56bfe130fbaca93f04780fcdb1ddba76dce0d538`. Il est prioritaire du fait du retard documentaire ; Licitor reste dû après cette unité, sans relance manuelle.

Préparation locale du contrôle récurrent : extraction du lecteur de fiche de l’audit vers `src/source_detail.py`, réutilisant les parseurs, robots/origines et clients existants, avec la chaîne TLS Cessions déjà utilisée en production. `quality_sample_audit.py` l’utilise. Trois nouveaux tests passent (parseur Licitor, robots interdit, origine étrangère rejetée), cinq tests d’audit passent. Ces fichiers sont non encore commités : la sélection récurrente, l’exécution via la file et la persistance sûre des résultats restent à câbler. Ne pas déclarer la vérification récurrente terminée sur ce seul refactoring.

PR130 intégrée après tous les contrôles réussis : `969ac51ca287363f968198e029c9e7076f5e3535` à 20:03:55 UTC. Vérifier le déploiement et réexaminer les trois quarantaine restantes, y compris leur identité commune entre sources avant publication.

Branche courante `feat/pipeline-recurring-source-details`. Le lecteur partagé ajoute `prepare_source_revision` : préservation de l’identité et de la version catalogue, invalidation de l’analyse après modification, conservation des qualifications antérieures, quarantaine sur changement de lot/adresse. Six tests passent (accès, fraîcheur, identité et changement de contenu). Il reste à câbler la sélection récurrente dans la file existante et la persistance sous verrou avec contrôle de version/lease, y compris le cas expiré sans recréation. Aucun déploiement de ce traitement incomplet.

## 13 septembre, intégration des contrôles périodiques à 08:59 UTC

PR133 intégrée au SHA exact testé `bedc77b7195ada090e2e0d3229ffd15ee813350b`. Tous les contrôles de PR passent, suite Python avec PostgreSQL : 1293 réussites, 18 ignorés. Les API de fusion GitHub retournaient 500/502 ; intégration Git par avance rapide sans force ni réécriture, PR reconnue MERGED. Production `dpl_69TbGjeCpZ4FHRdMAq122AG6qnV6` READY/PROMOTED sur ce SHA, cinq routes publiques réussies à 08:59:48 UTC.

Le dispatch du workflow de migration échouait aussi HTTP500. Migration auditée appliquée via le connecteur Supabase. Celui-ci a créé la version horodatée `20260913085913` ; son entrée exacte (nom et empreinte des statements contrôlés) a été alignée sur la version du dépôt `20260913081411`, sans réexécution du DDL. Colonnes et fonction vérifiées, zéro tâche créée tant que le drapeau est désactivé. Aucun run actif au contrôle. `source_details_enabled=true` à 08:59:55.483391 UTC, avec garde empêchant l'activation pendant un ancien worker d'enrichissement. Seules Licitor/Vench restent activées. Attendre les exécutions automatiques et mesurer le débit ; activation ne vaut pas capacité démontrée.

Vench automatique `54fb0078-0a68-499b-b841-8ca9b54e3651` terminé avec succès à 08:47:15 UTC, publication complète à 08:47:17.521060, 669 URL découvertes/certifiées, aucune erreur HTTP ni appel PDF/IA. La période de sept jours reste non démarrée.

Prochaine branche `fix/source-detail-evidence-qualification` : nettoyage des cartes voisines Avoventes et réserve explicite de fiche source non vérifiable. Revue a détecté puis fait corriger la suppression excessive des informations complémentaires après les valeurs foncières ; 97 tests source réussis et contre-revue indépendante de la régression réussie. Audits Agde et huit cas difficiles terminés, corrections production encore à appliquer avec gardes de version et preuves.

## Changement de périmètre utilisateur — 13 septembre 2026

L'utilisateur annule explicitement les **sept jours d'observation**. Ce critère de durée est retiré : aucune attente équivalente n'est requise avant clôture. Toutes les autres exigences restent actives (diagnostic et réconciliation, qualification, autonomie, fraîcheur pilote >=95 %, reprise sans doublon, capacité et alertes effectivement reçues). Le suivi automatique a été ajusté en conséquence. Les mentions historiques ci-dessus de période non démarrée restent des constats datés, et ne constituent plus un blocage.

À 09:09:37.638623 UTC, huit corrections/réserves appliquées atomiquement sous le verrou global, avec id+URL+updated_at et vérification de l'UPDATE effectif. Preuves : `docs/audits/critical-corrections-applied-20260913.json`. Huit contrôles source inchangés, huit lignes surfaces normalisées concordantes, huit prix d'adjudication nuls, aucune ancienne synthèse encore présentée actuelle. Corbeil/Paris9 : vraies clôtures VNI et surfaces qualifiées ; Gaillard : Carrez91.76/sol109.10/habitable inconnu ; Noisy : sol79.56/Carrez50.52 ; Cannet :65 approximatif, Carrez inconnu, occupation toujours inconnue ; Saint-Père/Mâcon/Cannet : réserve source_detail_unverified. Saint-Étienne est past, jamais vendu ; contradiction API12h30/texte12h conservée et protection de rétention maintenue.

Au tick 09:00, 500 tâches source_detail sont créées, mais le dispatch GitHub reçoit une erreur serveur et le run45c00ec0 reste queued. Le retour à la normale de pipeline.import.unhealthy est enregistré, sa notification échoue HTTP500 : elle n'est pas encore reçue. Capacité analysée :1285 URL propres aux sources du pilote,246 proches ;84.3 contrôles/h nécessaires aux délais6h/24h,94.4/h avec marges5h/23h, contre80/h maximum actuel. Une répartition explicite des voies et un plafond accru sous le budget20min sont en préparation ; ne pas déclarer le reliquat absorbé.

Réception du cycle incident/rétablissement prouvée : pipeline.import.unhealthy ouvert via workflow34713613049 le12septembre19:15:12UTC (signal incident émis), puis rétabli via workflow34749191952 le13septembre09:15:14UTC (signal recovery et conclusion success). Après HTTP500 à09:00, la deuxième tentative de notification est livrée automatiquement à09:15, sans répétition inutile d'une notification déjà reçue. Le reliquat pipeline.enrichment.stalled demeure ouvert.

Le dispatch de migration qui avait répondu HTTP500 a néanmoins créé le run34749075509 à09:11 : application et configuration ordonnanceur réussies, contrôle de dérive interrompu par un échec réseau de téléchargement npm dans la base shadow (brace-expansion), pas par une différence de schéma démontrée. La seconde tentative du workflow est réussie, y compris la vérification de dérive. Cette réponse incertaine confirme l'importance de réutiliser un run_id pour les reprises du dispatch.

PR134 intégrée par avance rapide du SHA testé7f8ca3d1d4125d3367b217ec1568f35b92c64036 après tous les contrôles réussis, l'API de fusion restant en erreur serveur. Déploiement production dpl_8bRWsmaxDB22BzD8dts1TyVfj9V1 READY/PROMOTED sur ce SHA ; smoke 5/5 à 09:18:52.610 UTC. Les huit corrections métier sont aussi synchronisées dans properties/judicial_sales :8/8 lignes concordantes au contrôle.

Correctif dispatch/capacité : trois reprises après la tentative initiale sur le même run_id, CAS du résultat et conservation de Retry-After ; partage de la file 5 contrôles source pour 1 enrichissement, 90 tâches maximum sur 20 minutes, client HTTP conservé entre claims. Revue indépendante sans défaut matériel ; 1 308 tests Python réussis avec PostgreSQL, 18 ignorés, 8 tests dispatch TypeScript réussis et typecheck réussi. Ce résultat de test ne démontre pas encore le débit réel ni la diminution du reliquat.

PR135 fusionnée normalement via GitHub à 09:45:22 UTC, commit277556b292b4e97899d504f6b1983f8951df487d, tous contrôles CI réussis. Migrations20260913091558 et20260913091614 appliquées et registre aligné sur les versions du dépôt après contrôle des empreintes. Production dpl_Axnhi8CkBZjjepFFfbq5xmnstWP9 READY/PROMOTED sur ce SHA ; smoke5/5 à09:47:38.339 UTC. À09:47:25, adoption administrative du seul ancien run queued45c00ec0 dans les métadonnées de reprise : tentative initiale historique1, prochaine tentative déjà due, lease jusqu’à10:47:25. Aucun workflow lancé manuellement ; cette transition de migration évite que le prochain tick expire l'ancien run avant de pouvoir le reprendre. La reprise automatique elle-même reste à constater. Audit : docs/audits/dispatch-capacity-deployment-20260913.json.

À10:00:05.896 UTC, le tick automatique reprend bien le même run45c00ec0, tentative2. GitHub accepte HTTP204 à10:00:13.408 et crée le workflow34750715142 sur le SHA277556b. Aucun workflow lancé manuellement. Ceci prouve la reprise du dispatch après migration ; la fin du worker et la capacité restent à mesurer. Le workflow de validation production34750304142 est réussi.

Le passage repris automatiquement se termine à 10:22:17 UTC : 54 tâches traitées, 52 terminées et 2 erreurs documentaires isolées. 45 contrôles source sont publiés; leur file diminue de 648 à 603. Une erreur de surface de 0 m² dans un PDF nécessite un correctif; le PDF Alata conserve 75/120 pages OCR et reprendra le restant. Le run est failed et les erreurs restent visibles, sans annuler les publications réussies. Le débit durable et 95 % de fraîcheur ne sont pas encore prouvés.

PR 136 intégrée à 10:24:03 UTC, merge e997725aeaab53da8c934f15bba57d1bb2e03c90. Tous les contrôles CI réussis ; 1 355 tests Python avec PostgreSQL et 18 ignorés. Migrations 20260913092901/20260913100110 appliquées via workflow 34751612435 sur la branche testée, sans réécriture du registre; dérive production vérifiée avec succès. Production dpl_EGUpymciSaYjzyf4d2WJhF9BQMZ4 READY/PROMOTED sur le merge ; smoke 5/5 à 10:25:53 UTC. Alias revus, déduplication observations, certificats des six sources accessibles et rétention date-only sont déployés. Les relations Agde et activations hors pilote ne sont pas encore appliquées.

## Ordre de déploiement — compteur de tentatives des lectures documentaires (octobre 2026)

La migration `supabase/migrations/20261020120021_document_readings_attempt_count.sql` (colonne `auction_document_readings.attempt_count`) doit être **appliquée avant** le déploiement du code Python correspondant (`services/data-pipeline/src/document_reading.py`, repli 12 h / 24 h / 72 h et abandon à la quatrième tentative). Le code lit et écrit cette colonne ; déployé en premier, chaque requête de lecture documentaire échouerait sur une colonne inexistante.

Ordre à suivre :

1. Appliquer la migration par le workflow de migration habituel (elle est idempotente : `add column if not exists`) et vérifier qu'elle figure au registre.
2. Seulement ensuite, fusionner et déployer le code Python (workers et workflows GitHub).
3. Un worker déjà démarré avec l'ancien code reste compatible avec la colonne ajoutée : elle a une valeur par défaut à 0.

Pour `supabase/migrations/20261119101010_document_readings_failed_rereading.sql` (colonnes `failed_*`, `last_failed_at` et `failed_text_at`, 14/11/2026), l'ordre ci-dessus ne peut pas être suivi : le workflow de migration exige la branche `main`. **Fusionner, puis lancer aussitôt l'application des migrations.** Entre les deux, la requête des candidates de la lecture des pièces échoue avant tout appel au modèle : la lecture des pièces s'arrête (erreur rapportée par la passe optionnelle, statut du run inchangé) jusqu'à l'application, sans autre effet.

## Contacts des fiches notaires : négociateurs déjà en base (D9, 14/11/2026)

Jusqu'au lot D, une fiche notaires dont l'API nommait une personne (souvent un négociateur salarié, « Prénom NOM ») stockait son nom, son téléphone et son adresse dans `lawyer_name`, `lawyer_contact` et `raw_payload.source_property_features.contact`. L'agent d'information lit `contact.email` comme l'adresse du notaire (`src/lib/information-agent/listing-contacts.ts`).

Pour une vente que la source liste encore, le cycle normal suffit, sans commande particulière. Une fiche relue applique directement la règle de l'office (`notaires_extraction.listing_contact`, `display_manager`). Une fiche que la collecte ne relit pas (carte inchangée, lecture en échec) reprend les faits et les blocs de la ligne stockée (`restore_known_detail_blocks`), puis la même règle les décide de nouveau (`known_listing_contact`, `redecide_known_contact`) : `lawyer_name`, `lawyer_contact`, le bloc `contact` des faits et la ligne « Office notarial » du bloc d'affichage. Aucun négociateur stocké n'est donc réécrit à la collecte suivante, et chaque fiche est en plus relue en 72 h au plus (fraîcheur des fiches notaires, dans la limite du temps de collecte).

Une vente que la source ne liste plus n'est plus collectée : ses colonnes et son bloc `contact` restent tels quels. Elle est comptée ici comme « non revue depuis 3 jours » : la collecte notaires passe toutes les 12 h et voit chaque vente listée. La règle « personne » ci-dessous est celle de `office_contact` : un contact retenu porte en tête une marque de `PROFESSIONAL_PREFIX_RE` (`src/sources/professional_contact.py`) ou « service » ; un contact sans nom mais avec des coordonnées est traité comme une personne.

Comptage (lecture seule) :

```sql
with notaires as (
  select id, last_seen_at, lawyer_name, lawyer_contact,
         raw_payload -> 'source_property_features' -> 'contact' as contact,
         raw_payload #>> '{source_blocks,caracteristiques_bien,manager,service}' as display_service
    from public.auction_sales
   where source_name = 'notaires'
), person as (
  select *
    from notaires
   where jsonb_typeof(contact) = 'object'
     and coalesce(contact ->> 'name', contact ->> 'phone', contact ->> 'email') is not null
     and coalesce(btrim(contact ->> 'name'), '') !~* '^(ma[îiÎI]tre|me|scp|selarl|selas|selurl|selafa|aarpi|a\.a\.r\.p\.i\.?|cabinet|[éeÉE]tude|office|sas|sarl|eurl|service)\y'
)
select count(*) filter (where last_seen_at is null or last_seen_at < now() - interval '3 days') as plus_listees,
       count(*) filter (
         where (last_seen_at is null or last_seen_at < now() - interval '3 days')
           and (lawyer_contact is not null or lawyer_name = btrim(contact ->> 'name'))
       ) as plus_listees_avec_colonnes_a_revoir,
       count(*) filter (
         where (last_seen_at is null or last_seen_at < now() - interval '3 days')
           and display_service = btrim(contact ->> 'name')
       ) as plus_listees_avec_nom_affiche,
       count(*) as toutes_y_compris_listees
  from person;
```

**Réparation : à faire valider par le propriétaire, puis exécuter par lui.** Elle n'est ni une migration (règle T17), ni lancée par le pipeline. Elle applique aux ventes comptées `plus_listees` ce que `known_listing_contact` et `redecide_known_contact` décident pour une vente encore listée :

- le bloc `contact` devient vide ;
- `lawyer_contact` devient vide, car l'office ne donne pas de coordonnées ;
- `lawyer_name` devient le notaire nommé dans le texte (`source_blocks.notary_name`), sinon l'office de la page opérateur ;
- la ligne « Office notarial » du bloc d'affichage (`source_blocks.caracteristiques_bien.manager`) disparaît quand elle porte le nom de cette personne : avant le lot D, elle le prenait quand l'office était inconnu.

Les valeurs retirées ne sont pas sauvegardées : ce sont les données personnelles que la réparation retire. La rejouer d'abord sur une copie de la base.

Avant de lancer, remplacer `A_REMPLACER` par la valeur `plus_listees` que le comptage vient de donner. Le bloc `DO` lève une erreur, et rien n'est écrit, si le nombre de lignes modifiées en diffère (ventes revues ou nouvelles depuis le comptage) ou si la valeur n'a pas été reportée. En cas d'erreur, la transaction est annulée : refaire le comptage, puis relancer.

```sql
begin;

set local immojudis.d9_expected = 'A_REMPLACER';

do $repair$
declare
  v_expected integer := pg_catalog.current_setting('immojudis.d9_expected')::integer;
  v_updated integer;
begin
  with person as (
    select id
      from public.auction_sales
     where source_name = 'notaires'
       and (last_seen_at is null or last_seen_at < now() - interval '3 days')
       and jsonb_typeof(raw_payload -> 'source_property_features' -> 'contact') = 'object'
       and coalesce(
             raw_payload #>> '{source_property_features,contact,name}',
             raw_payload #>> '{source_property_features,contact,phone}',
             raw_payload #>> '{source_property_features,contact,email}'
           ) is not null
       and coalesce(btrim(raw_payload #>> '{source_property_features,contact,name}'), '')
           !~* '^(ma[îiÎI]tre|me|scp|selarl|selas|selurl|selafa|aarpi|a\.a\.r\.p\.i\.?|cabinet|[éeÉE]tude|office|sas|sarl|eurl|service)\y'
  )
  update public.auction_sales sale
     set raw_payload = jsonb_set(
           case
             when sale.raw_payload #>> '{source_blocks,caracteristiques_bien,manager,service}'
                  = btrim(sale.raw_payload #>> '{source_property_features,contact,name}')
               then sale.raw_payload #- '{source_blocks,caracteristiques_bien,manager}'
             else sale.raw_payload
           end,
           '{source_property_features,contact}',
           '{"name": null, "phone": null, "email": null}'::jsonb
         ),
         lawyer_contact = null,
         lawyer_name = coalesce(
           nullif(btrim(sale.raw_payload #>> '{source_blocks,notary_name}'), ''),
           nullif(btrim(sale.raw_payload #>> '{source_property_features,office,title}'), ''),
           nullif(btrim(sale.raw_payload #>> '{source_property_features,office,name}'), '')
         )
    from person
   where sale.id = person.id;
  get diagnostics v_updated = row_count;
  if v_updated <> v_expected then
    raise exception 'Réparation D9 : % lignes modifiées, % attendues au comptage. Rien n''est écrit.',
      v_updated, v_expected;
  end if;
  raise notice 'Réparation D9 : % lignes modifiées, comme au comptage.', v_updated;
end;
$repair$;

commit;
```

Avec `psql -v ON_ERROR_STOP=1`, une erreur arrête le script avant `commit;` et la transaction est annulée. Sans cette option, `commit;` sur une transaction en erreur annule aussi.

Hors de cette réparation : le `raw_text` de ces ventes, écrit avant le lot D, contient encore le téléphone et l'adresse du contact. Le traiter demande une décision à part.
