# Outcome Graph — dictionnaire de données

_Version initiale du contrat au 30 juillet 2026._

## Portée et lecture

Ce dictionnaire couvre les tables d’Outcome Graph et, en tête, quelques tables du catalogue et du compte hors registre. Il décrit la cible fonctionnelle; la migration SQL versionnée reste la source de vérité pour les objets effectivement présents. L’avancement physique est indiqué dans `IMPLEMENTATION_STATUS.md` (dépôt interne, `docs/archive/IMPLEMENTATION_STATUS.md`).

Les tables historiques `auction_sales`, `properties` et `judicial_sales` restent des modèles de catalogue et de lecture pendant la migration. Elles ne remplacent aucune entité du registre. `user_profiles`, `user_subscriptions` et `public.has_analysis_access()` sont réutilisés comme intégration d’identité et d’entitlement, mais ne font pas partie du registre judiciaire lui-même.

Table du catalogue, hors registre : `sale_photos` conserve la copie hébergée de la photo principale d’une vente (une ligne par `(sale_id, source_url)` ; `status` parmi `stored`, `failed`, `gone`, `blocked`, `withdrawn` ; empreinte `sha256` de l’original ; chemins `path_640` et `path_1600` dans le bucket public `sale-photos`). Elle est fermée aux rôles navigateur (lecture par `public.sale_photo_mirrors(text[])`, qui ne renvoie que les copies `stored`), écrite par le pipeline avec la clé service, et ses fichiers sont supprimés via `sale_retention_storage_queue`, avec la vente ou dès que sa date passée la sort du catalogue (`public.retire_photos_of_past_sales`).

Tables du catalogue, hors registre : `sale_document_photos` conserve les photos du bien extraites des pièces jointes d’une vente (cahier des conditions de vente, procès-verbal descriptif) par `services/data-pipeline/src/pdf_photos.py` (une ligne par `(sale_id, image_sha256)` ; `document_url`, `page_number`, `position` dans le document ; chemins `path_640` et `path_1600` sous `documents/{sale_id}/` dans le bucket `sale-photos` et `public_url` du fichier 1600 px ; `status` `stored` ou `withdrawn`, retrait manuel). `sale_document_photo_scans` garde une ligne par pièce jointe examinée (`done`, `failed`, `blocked`, `gone`, `withdrawn`, `skipped`), pour ne pas relire un document sans photo. Les deux tables sont fermées aux rôles navigateur ; la galerie (`media` de `v_auction_sales_app`, `v_auction_sales_discovery`, `v_auction_sales_unlocked`) les lit par `app_private.sale_document_photo_media(jsonb, uuid)`, après les photos des sources. Les fichiers partent selon la même règle que ceux de `sale_photos`.

Tables du compte, hors registre : `user_sale_unlocks` liste les ventes débloquées par un compte gratuit, avec `source` (`free` : le déblocage gratuit, seul compté par `app_private.sale_unlocks_used` ; `purchase` : vente achetée ; `credit` : vente ouverte par un crédit) et `purchase_id`. `sale_unlock_purchases` (migration `20261122100000`) garde une ligne par achat d’un déblocage à l’unité : `state` parmi `pending`, `expired`, `paid`, `disputed`, `dispute_lost`, `refunded` ; `outcome` `unlocked` ou `credit` ; `amount_cents` et `currency` fixés à la réservation par `app_private.sale_unlock_purchase_amount_cents()` et `app_private.sale_unlock_purchase_currency()` ; identifiants Stripe (`checkout_session_id`, `payment_intent_id`), `paid_at`, dernier événement appliqué (`last_event_id`, `last_event_created`) ; déduction d’un abonnement Analyse (`deduction_reserved_token`, `deduction_reserved_at`, `deducted_checkout_session_id`). Un crédit n’est pas une table : c’est un achat `paid`, non déduit, payé depuis moins de 24 mois, qu’aucun déblocage vivant n’utilise (`app_private.sale_unlock_credit_purchases`). La table est fermée aux rôles navigateur et écrite par les fonctions de la migration. À la suppression du compte, la ligne reste, détachée (`user_id` nul, migration `20270103100000`). `paid_after_detachment` est vrai quand le paiement a été confirmé après cette suppression : rien n’a été débloqué, l’achat est à rembourser.

Table du compte, hors registre : `user_favorites` garde une ligne par vente suivie par un compte (clé primaire `id` ; clé unique `(user_id, sale_id)` ; `user_id` → `auth.users` et `sale_id` → `auction_sales`, tous deux `on delete cascade` ; `created_at`). Elle porte aussi « Mon dossier » de la vente, chaque champ étant facultatif et écrit par le seul propriétaire de la ligne : `personal_status` (`watching`, `reviewing`, `bidding`, `won`, `lost`, `archived`, ou nul) et `personal_status_updated_at` ; `bid_ceiling_eur` (enchère plafond en euros) et `bid_ceiling_saved_at` (les deux dates sont posées par le déclencheur `app_private.touch_favorite_dossier`, jamais par le client) ; `user_surface_m2` (surface lue dans les pièces et saisie par le compte, plus de 0 et 10 000 m² au plus, jamais recopiée au catalogue) ; `preparation_steps` (jsonb, `{}` par défaut : étapes de « Préparer mon audience », clés `visite`, `pieces`, `avocat`, `garantie`, valeurs booléennes) ; `visit_checks` (jsonb, `{}` par défaut : réponses à « Ma liste pour la visite », clés `surfaces`, `humidite`, `fissures`, `electricite`, `plomberie`, `chauffage`, `fenetres_portes`, `toiture_facade`, `cuisine_sdb`, `sols_murs`, `parties_communes`, `bruit_acces`, valeurs `vu` ou `pas_pu_voir` ; l’écriture d’une réponse demande l’offre Analyse ou la vente débloquée, contrôlée par le serveur et par le déclencheur `app_private.enforce_favorite_visit_checks_access` ; l’effacement (`{}`) est permis à tous). Aucun texte libre. Sécurité par ligne « propriétaire seul » ; mise à jour accordée colonne par colonne aux cinq champs du dossier. À l’insertion, le déclencheur `app_private.enforce_favorite_quota` vérifie que la ligne est celle du compte connecté et limite le nombre de favoris d’un compte sans accès Analyse (limite lue dans `app_private.free_favorite_limit()`). Le dossier est vidé, le favori restant, par `public.purge_followed_sale_dossiers`, appelée chaque semaine par la tâche `data-retention`. Le seuil est la date du passage moins 6 mois, plus 15 jours de marge. Une vente est visée quand sa `sale_date` et sa `catalogue_expiry_deadline` sont toutes deux avant ce seuil. Si `catalogue_expiry_deadline` est nulle, `sale_date` seule compte, et la vente doit être terminée (`past`, `adjudicated`, `cancelled`, `withdrawn` ou `quarantined`). Une vente sans `sale_date` n’est pas vidée. À la fusion de doublons, deux déclencheurs agissent avant la suppression de la fiche fusionnée. Si le compte ne suivait pas déjà la fiche conservée, sa ligne entière (favori et dossier, même `id`) passe sur elle par `app_private.carry_sale_user_data_to_merged_sale` ; c’est une mise à jour de `sale_id`, le quota ne joue donc pas. Sinon, `app_private.carry_favorite_dossier_to_merged_sale` reporte le dossier champ par champ sur la ligne conservée, chacun seulement s’il y est vide : `personal_status`, `bid_ceiling_eur` et `user_surface_m2` s’ils sont nuls, `preparation_steps` si aucune étape n’y vaut `true`, `visit_checks` s’il vaut `{}`. La ligne en double part ensuite avec la fiche supprimée. Principales migrations : `20260520202829` (table), `20260527193000` (droits), `20260614162839` (sécurité par ligne), `20260729084500` (index sur `sale_id`), `20260909121649`, `20261003114434` et `20261028120100` (quota), `20261028110000` et `20261118100200` (fusion, définition courante dans la seconde), `20261028190000`, `20261112100000`, `20261214100000`, `20261217100000` et `20261218100000` (dossier), `20261215100000` et `20261217100000` (purge).

## Tables du catalogue hors registre : pépites, inondation, communes, loyers et zonage

Ajout du 28/10/2026 (versions de la règle des pépites relues le 31/10/2026 ; référentiel des tribunaux ajouté le 01/11/2026). Ces six tables ne font pas partie d’Outcome Graph : elles servent le catalogue (repère « Pépite », rendement). Toutes sont **privées** : RLS active, aucun droit pour `anon` ni `authenticated`, lecture et écriture par le serveur (`service_role`). Le public ne lit que des fonctions qui rendent un booléen ou des identifiants, jamais ces tables. La migration SQL reste la source de vérité.

| Table                              | Clé                                                    | Contenu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Alimentée par                                                                                                                 | Migration                                                                                             |
| ---------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `public.auction_sale_pepites`      | `sale_id` (→ `auction_sales`, supprimée avec la vente) | Résultat de la règle pépite pour une vente en ligne : `rule_version` (`pepite-v1`, `pepite-v1.1`, `pepite-v2`, `pepite-v1.2`, `pepite-v2.1`, `pepite-v1.3` ou `pepite-v2.2`, la version courante ; la liste et ce que chacune ajoute sont dans `src/lib/pepite-policy.ts`), `engine_version`, `regime_version`, `status` (`pepite`, `not_pepite`, `not_applicable`, `insufficient`), `is_pepite` (résultat publiable, après stabilité), `favorable_streak`, `frozen_at`, `last_favorable_at`, `data_missing_since`, `reason_codes`, `details` (JSON privé : plafond, prix probable, fourchette, jamais publié), `input_starting_price_eur`, `input_estimate_computed_at`, `evaluated_at`, `first_pepite_at`. Le mode (`off`, `shadow`, `on`) est dans `app_private.sale_pepite_settings` (une ligne) | `/api/cron/sale-pepites` (toutes les heures)                                                                                  | `20261104100000`, `20261104100100`, `20261105100000`                                                  |
| `public.auction_sale_flood_risk`   | `sale_id`                                              | Verdict d’inondation d’une vente : `verdict` (`high`, `exposed`, `none_found`, `no_signal`, `unknown`), `derive_version`, `position_key` (empreinte tronquée de la position, jamais la coordonnée) et `position_kind` (`point`, `street`, `approximate`), `commune_insee`, `commune_has_tri`, `tri_scenarios`, `ppri_perimeter`, `ppri_checked`, `map_date`, `observed_at`, `attempted_at`, `failure_count`, `last_failure` (code, voir `docs/runbooks/georisques-pannes-inondation.md`), `verdict_changed_at`. Un verdict connu n’est jamais écrasé par « inconnu » après une panne                                                                                                                                                                                                                 | `/api/cron/sale-flood-risk` (toutes les heures ; appels depuis GitHub Actions depuis le 27/10/2026)                           | `20261106100200`, `20261106100300`, `20261106100400`, `20261106100500` (bail `sale_flood_risk_lease`) |
| `public.auction_sale_land_reports` | `sale_id`                                              | Dossier du terrain d’une vente : `report` (cadastre, urbanisme, risques, extraits du règlement, bâtiments de la BD TOPO, sans les projets recalculés à la lecture), `summary` (résumé affiché sur la fiche), leurs empreintes `input_key` (adresse, point, références cherchés) et `summary_key` (ce que l’annonce apporte au résumé), `planning_ok` et `risks_ok` (lus sans panne), dates et code du dernier échec. Réservé au serveur, lu par `GET /api/v1/sales/[id]/land-report`, `land-summary` et `land-photo` après contrôle des droits.                                                                                                                                                                                                                                                      |
| `public.auction_sale_communes`     | `sale_id`                                              | Code INSEE de la commune de chaque vente (`commune_insee`, au sens de GASPAR : Paris, Lyon et Marseille ramenées à 75056, 69123, 13055), `arrondissement_insee` (751xx, 132xx, 6938x) gardé à part, `source` (`geocode` ou `reference_communes`), `resolved_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Pipeline (`raw_payload.commune`), puis recopie par le traitement d’inondation                                                 | `20261106100000`, `20261106100100` (remplissage initial)                                              |
| `public.anil_rents`                | (`commune_code`, `segment`)                            | Carte des loyers de l’ANIL : loyer d’annonce en €/m² par mois, **charges comprises**, non meublé ; `segment` (`apt_all`, `apt_1_2`, `apt_3p`, `house`), bornes de l’intervalle à 95 %, `prediction_type` (`commune`, `maille`, `epci`), observations, `r2_adj`, `vintage`, `source_updated_on`, `source_url`, `imported_at`. Un seul millésime à la fois. Licence Ouverte 2.0                                                                                                                                                                                                                                                                                                                                                                                                                        | Workflow « Reference data import », `dataset = rents` (chaque décembre)                                                       | `20261107100000`                                                                                      |
| `public.commune_housing_tension`   | `commune_code`                                         | Zonage tendu (TLV) par commune : `zoning_2013`, `zoning_2023`, `zoning_post_decree` (`tendue`, `touristique_tendue`, `non_tendue`), `decree_reference`, `decree_date`, `source_updated_on`, `source_url`. Aucun écran ne l’affiche encore                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Workflow « Reference data import », `dataset = tension` (après un décret)                                                     | `20261107100100`                                                                                      |
| `public.court_registry_contacts`   | `court_code`                                           | Référentiel des 168 tribunaux judiciaires et de leurs adresses email (greffe ou accueil) : `court_code` (le code de `auction_sales.tribunal_code`), `name`, `city`, `emails` (`text[]`, vide si aucune adresse connue : 6 tribunaux), `address`, `source`, `imported_at`. Contact de **secours** d’une vente au tribunal sans email d’avocat : preuve `court_email` du minimum d’une annonce et destinataire de l’agent d’information, dans ce seul cas. Aucune clé étrangère vers `tribunals`                                                                                                                                                                                                                                                                                                       | Fichier du propriétaire du 01/11/2026 (`docs/reference/tribunaux-judiciaires-emails-2026-11-01.csv`), chargé par la migration | `20261110190000`                                                                                      |

Les deux sources de référence sont déclarées dans `data_sources` (`anil_rent_map`, `tlv_zoning`) par `20261107100200`. Détails des imports, des gardes et de la lecture par l’application : `docs/operations/donnees-de-reference-loyers-et-zonage.md`.

## Conventions globales

| Sujet                | Contrat                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Identifiants         | UUID générés par PostgreSQL, jamais choisis par le client                                                                        |
| Dates métier         | `timestamptz` en UTC; `local_timezone` conserve le fuseau de l’audience                                                          |
| Montants SQL         | `numeric(14,2)`, positifs ou nuls selon le champ                                                                                 |
| Montants API         | centimes entiers sûrs, suffixe `Cents`, jamais nombre JSON flottant représentant des euros                                       |
| Scores               | `numeric(5,4)` pour `[0,1]`; `numeric(5,2)` pour `[0,100]`                                                                       |
| JSON                 | structure versionnée et validée à l’écriture; pas de fourre-tout non documenté                                                   |
| Texte inconnu        | valeur canonique `unknown` quand l’état doit être explicite; `NULL` lorsque l’attribut n’a pas été observé                       |
| Immutabilité         | événements, preuves, revues, snapshots, prédictions, audits et contenu des versions de résultat ne sont ni modifiés ni supprimés |
| Corrections          | nouvelle version ou événement compensatoire avec lien `supersedes_*` et motif                                                    |
| Provenance           | chaque claim publié reste relié à une source, un artefact et des horodatages                                                     |
| Données personnelles | exclues de l’analytique sauf nécessité documentée et accès restreint                                                             |

Une contrainte de confiance ou de probabilité accepte `0` et `1`. Une valeur absente ne reçoit pas automatiquement `0`.

## Vocabulaires contrôlés

### Politique d’ingestion

| Valeur              | Sens                                         | Collecte automatique               |
| ------------------- | -------------------------------------------- | ---------------------------------- |
| `allowed_automated` | Revue juridique favorable à l’automatisation | Oui, dans les limites enregistrées |
| `allowed_manual`    | Consultation ou dépôt manuel seulement       | Non                                |
| `partner_only`      | Flux contractuel ou portail partenaire       | Uniquement via le canal partenaire |
| `disabled`          | Connecteur arrêté opérationnellement         | Non                                |
| `prohibited`        | Collecte interdite                           | Non                                |

Toute valeur absente ou inconnue vaut refus.

### Type d’audience (`round_kind`)

| Valeur        | Sens                                               |
| ------------- | -------------------------------------------------- |
| `initial`     | Première tentative de vente du lot                 |
| `postponed`   | Nouvelle audience créée à la suite d’un report     |
| `surenchere`  | Audience ouverte après dépôt d’une surenchère      |
| `reiteration` | Audience après défaillance de paiement/réitération |

### État courant d’audience

```text
draft
scheduled
confirmed
postponed
cancelled
not_requested
held_no_bid
held_adjudicated_initial
surenchere_window_open
surenchere_filed
surenchere_round_scheduled
held_adjudicated_after_surenchere
surenchere_deadline_expired
procedurally_definitive
settlement_pending
payment_confirmed
payment_default_detected
reiteration_requested
reiteration_round_scheduled
reiterated
unknown_outcome
closed
```

`current_status` est une projection. L’historique opposable est la séquence de `auction_events`.

### Résultat (`outcome_status`)

| Valeur             | Sens                                               |
| ------------------ | -------------------------------------------------- |
| `unknown`          | Résultat non établi                                |
| `cancelled`        | Annulation explicitement prouvée                   |
| `not_requested`    | Vente explicitement non requise                    |
| `postponed`        | Audience reportée; un nouveau round doit être créé |
| `held_no_bid`      | Audience tenue et enchères désertes prouvées       |
| `held_adjudicated` | Adjudication avec prix compatible et preuve        |

Ces valeurs sont mutuellement distinctes. `unknown` n’est jamais transformé par défaut en l’une des cinq autres.

### Surenchère, finalité et paiement

| Champ                                     | Valeurs initiales                                                   |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `surenchere_status`                       | `unknown`, `window_open`, `filed`, `not_filed`, `deadline_expired`  |
| `finality_status`                         | `unknown`, `provisional`, `procedurally_definitive`                 |
| `payment_status`                          | `unknown`, `pending`, `confirmed`, `default_detected`               |
| `reiteration_status` (projection dérivée) | `unknown`, `not_applicable`, `requested`, `scheduled`, `reiterated` |

`not_filed` ne peut être affirmé qu’après contrôle de l’échéance; l’absence de signal avant l’échéance reste `unknown` ou `window_open`.

La réitération est dérivée de la chaîne de rounds et de `auction_events`; le DDL cœur de `auction_outcomes` ne la persiste pas comme vérité indépendante.

### Preuve et revue

| Champ            | Valeurs                                                           |
| ---------------- | ----------------------------------------------------------------- |
| `evidence_grade` | `A`, `B`, `C`, `rejected`                                         |
| `review_status`  | `pending`, `in_review`, `approved`, `rejected`, `conflicted`      |
| `decision`       | `approved`, `rejected`, `needs_correction`, `needs_second_review` |

Un signalement contributeur commence au grade C. Une ligne d’entraînement exige une preuve A ou B, un lot et une audience confirmés, un snapshot valide, aucun problème bloquant et toutes les revues requises.

### Nombre d’enchérisseurs

```text
0
1
2-3
4-6
7-10
11+
unknown
```

Le contrat interdit de convertir en enchérisseurs le nombre d’avocats, de mandats, de mouvements d’enchère ou de personnes présentes.

### Horizons

Valeurs de snapshot : `T-30`, `T-14`, `T-7`, `T-1`, `T-2h`.

Une prédiction conserve aussi un `horizon` explicite, même lorsqu’il correspond au `prediction_horizon` du snapshot.

### Qualité

Catégories initiales de `data_quality_issues.issue_type` :

```text
wrong_case
wrong_lot
wrong_round
wrong_price
wrong_status
wrong_finality
wrong_surenchere_status
wrong_date
duplicate
personal_data_issue
```

## Catalogue des tables

### Identité, organisations et référentiels

#### `organizations`

Représente une organisation habilitée : plateforme, cabinet, partenaire ou équipe d’analyse.

| Champ clé           | Type        | Contrat                                        |
| ------------------- | ----------- | ---------------------------------------------- |
| `id`                | uuid        | Clé primaire                                   |
| `name`              | text        | Nom d’affichage                                |
| `organization_type` | text        | `platform`, `law_firm`, `partner`, `analytics` |
| `status`            | text        | `active`, `suspended`, `closed`                |
| `created_at`        | timestamptz | Date de création                               |

Mutabilité : métadonnées courantes modifiables; actions sensibles dans `audit_log`.

#### `organization_members`

Associe un utilisateur à une organisation et définit son rôle dans cette portée.

| Champ clé                  | Type        | Contrat                                                              |
| -------------------------- | ----------- | -------------------------------------------------------------------- |
| `id`                       | uuid        | Clé primaire                                                         |
| `organization_id`          | uuid        | FK `organizations`                                                   |
| `user_id`                  | uuid        | FK `auth.users`                                                      |
| `role`                     | text        | `admin`, `operator`, `reviewer`, `partner`, `contributor`, `analyst` |
| `status`                   | text        | `invited`, `active`, `revoked`                                       |
| `created_at`, `revoked_at` | timestamptz | Cycle de vie de l’appartenance                                       |

Contrainte : une appartenance révoquée n’est pas réactivée; une nouvelle invitation crée une nouvelle ligne.

#### `user_profiles`

Table d’application existante. Outcome Graph réutilise `user_id`, `account_tier` et `user_role`; les rôles métier fins viennent de `organization_members`.

Contrainte d’intégration : l’accès client Analyse est résolu par le mécanisme canonique existant et ne se résume pas à `account_tier`.

#### `courts`

Référentiel des juridictions utilisé pour les audiences et les agrégations.

Champs minimaux : `id`, `code`, `name`, `court_type`, `address_id`, `judicial_region`, `active`, `created_at`, `updated_at`.

Contrainte : aucune identité de magistrat ou de greffe.

#### `law_firms`

Référentiel des cabinets poursuivants et partenaires.

Champs minimaux : `id`, `organization_id`, `name`, `address_id`, `external_references`, `active`, `created_at`, `updated_at`.

Les statistiques cabinet doivent respecter les seuils d’échantillon et ne constituent pas un classement individuel.

#### `addresses`

Adresse normalisée réutilisée par lots, juridictions et cabinets.

Champs minimaux : `id`, `label`, `street`, `postal_code`, `city`, `insee_code`, `latitude`, `longitude`, `geocoding_source`, `geocoding_score`, `created_at`, `updated_at`.

Une adresse occultée conserve une granularité compatible avec le droit d’accès et la finalité analytique.

#### `parcels`

Parcelle cadastrale : `id`, références territoriales, `parcel_number`, géométrie PostGIS, source/version et horodatages.

#### `buildings`

Bâtiment RNB/BDNB : `id`, identifiant externe, `address_id`, usage, période, géométrie, source/version et horodatages.

### Sources, artefacts et ingestion

#### `data_sources`

Registre obligatoire avant toute collecte.

| Champ                        | Type    | Contrat                                                  |
| ---------------------------- | ------- | -------------------------------------------------------- |
| `id`                         | uuid    | Clé primaire                                             |
| `name`, `publisher`          | text    | Identité de la source                                    |
| `official`                   | boolean | Source officielle ou non                                 |
| `base_url`                   | text    | Origine canonique                                        |
| `license`                    | text    | Licence connue                                           |
| `terms_url`, `terms_version` | text    | Conditions revues                                        |
| `legal_review_status`        | text    | État de la revue juridique                               |
| `ingestion_policy`           | text    | Vocabulaire de politique contrôlé                        |
| `rate_limit`                 | jsonb   | Quota et fenêtre documentés                              |
| `personal_data_possible`     | boolean | Déclenche les contrôles de minimisation                  |
| `active`                     | boolean | Interrupteur opérationnel, jamais substitut de politique |

Mutabilité : configuration courante modifiable et auditée. Une collecte web automatisée n’est possible que si `active = true` et `ingestion_policy = allowed_automated`; une ingestion `partner_only` emprunte exclusivement le canal partenaire authentifié et prévu par le contrat.

#### `source_fetches`

Une tentative de collecte HTTP, partenaire ou d'import d'un fichier local préalablement validé.

Champs minimaux : `id`, `source_id`, `capture_transport`, `request_url`, `external_record_id`, `requested_at`, `completed_at`, `http_status`, `etag`, `last_modified`, `connector_version`, `content_hash`, `status`, `error_code`, `created_at`. Un import `local_file` ne porte ni méthode ni statut HTTP.

Mutabilité : état technique jusqu’à terminaison, puis conservation historique.

#### `raw_artifacts`

Contenu brut capturé.

| Champ clé                        | Contrat                                            |
| -------------------------------- | -------------------------------------------------- |
| `source_id`, `source_fetch_id`   | Provenance                                         |
| `external_record_id`             | Identité source si disponible                      |
| `published_at`, `captured_at`    | Temps de publication et de disponibilité ImmoJudis |
| `mime_type`, `content_length`    | Métadonnées vérifiées                              |
| `content_hash`                   | SHA-256 du contenu                                 |
| `storage_bucket`, `storage_path` | Objet privé                                        |
| `parser_status`                  | `pending`, `parsed`, `failed`, `dead_letter`       |

Immutabilité : le contenu et son hash ne changent pas. Un contenu distinct produit une nouvelle ligne. Une recapture strictement identique peut réutiliser l’artefact adressé par hash seulement si une nouvelle ligne `source_fetches` conserve la tentative et ses horodatages; aucune observation de collecte ne disparaît.

#### `artifact_extractions`

Extraction structurée d’un artefact par une version de parser ou modèle.

Champs minimaux : `id`, `raw_artifact_id`, `extractor_name`, `extractor_version`, `schema_version`, `input_hash`, `result`, `confidence`, `status`, `created_at`.

Un rerun avec une autre version crée une nouvelle extraction. Le JSON résultat n’est pas une vérité canonique avant rapprochement et revue.

#### `ingestion_jobs`

File durable du worker.

| Champ                                    | Contrat                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `job_type`                               | Étape ou commande                                                     |
| `payload`                                | Entrée versionnée et bornée                                           |
| `status`                                 | `queued`, `running`, `retry`, `completed`, `dead_letter`, `cancelled` |
| `priority`, `run_after`                  | Ordonnancement                                                        |
| `attempt_count`, `max_attempts`          | Budget de retry                                                       |
| `locked_at`, `locked_by`, `heartbeat_at` | Lease du worker                                                       |
| `idempotency_key`                        | Clé unique                                                            |
| `last_error`                             | Code/message expurgé                                                  |

Consommation : transaction `FOR UPDATE SKIP LOCKED`. Un 429 respecte `Retry-After`; 5xx utilise un backoff exponentiel; erreur de licence désactive le connecteur.

### Registre judiciaire

#### `auction_cases`

Une procédure judiciaire identifiable, pouvant contenir plusieurs lots.

| Champ                                    | Type             | Contrat                               |
| ---------------------------------------- | ---------------- | ------------------------------------- |
| `id`                                     | uuid             | Clé primaire                          |
| `court_id`                               | uuid             | FK `courts`, obligatoire              |
| `procedure_type`                         | text             | Type de procédure, obligatoire        |
| `court_case_number`                      | text             | Référence locale si connue            |
| `portalis_number`                        | text             | Référence Portalis si connue          |
| `pursuing_firm_id`                       | uuid             | FK `law_firms`                        |
| `current_status`                         | text             | Projection de cycle de vie du dossier |
| `first_observed_at`, `last_observed_at`  | timestamptz      | Fenêtre d’observation                 |
| `created_by`, `created_at`, `updated_at` | uuid/timestamptz | Audit courant                         |

Index : tribunal, `(court_id, court_case_number)` et Portalis partiel. Une collision de référence crée une tâche de rapprochement, pas une fusion silencieuse.

#### `auction_lots`

Bien ou ensemble de biens réellement offert à la vente.

| Champ                                              | Type                | Contrat                                                                   |
| -------------------------------------------------- | ------------------- | ------------------------------------------------------------------------- |
| `id`, `auction_case_id`                            | uuid                | PK et FK dossier                                                          |
| `lot_number`, `lot_label`                          | text                | Identité dans le dossier                                                  |
| `property_type`, `address_id`                      | text/uuid           | Description normalisée                                                    |
| `occupation_status`                                | text                | `unknown` par défaut                                                      |
| `occupation_confidence`                            | numeric(5,4)        | `[0,1]`                                                                   |
| `living_area_m2`, `carrez_area_m2`, `land_area_m2` | numeric             | Positif ou nul                                                            |
| `room_count`, `bedroom_count`, `parking_count`     | integer             | Positif ou nul                                                            |
| `initial_starting_price_eur`                       | numeric(14,2)       | Positif ou nul                                                            |
| `price_reduction_rules`                            | jsonb               | Règles structurées/versionnées                                            |
| `document_completeness_score`                      | numeric(5,2)        | `[0,100]`                                                                 |
| `active`, `created_at`, `updated_at`               | boolean/timestamptz | Projection courante; un lot inactif ne peut porter une prédiction `ready` |

Intégration transitoire : un pont nullable et non destructif relie le lot à `auction_sales.id`. La suppression d’une annonce ne supprime jamais le lot.

#### `auction_lot_parcels`

Association plusieurs-à-plusieurs `lot_id`, `parcel_id`, avec rôle (`primary`, `included`, `access`) et confiance. Clé unique sur le couple.

#### `auction_lot_buildings`

Association plusieurs-à-plusieurs `lot_id`, `building_id`, avec rôle et confiance. Clé unique sur le couple.

#### `auction_rounds`

Une tentative de vente à une date donnée.

| Champ                                                        | Type            | Contrat                         |
| ------------------------------------------------------------ | --------------- | ------------------------------- |
| `id`, `lot_id`                                               | uuid            | PK et FK lot                    |
| `round_kind`                                                 | text            | Vocabulaire contrôlé            |
| `sequence_number`                                            | integer         | `>= 1`, unique par lot          |
| `scheduled_at`                                               | timestamptz     | Peut être inconnu au brouillon  |
| `local_timezone`                                             | text            | `Europe/Paris` par défaut       |
| `actual_started_at`, `actual_ended_at`                       | timestamptz     | Observations factuelles         |
| `court_id`                                                   | uuid            | FK tribunal, obligatoire        |
| `hearing_room`                                               | text            | Sans identité personnelle       |
| `initial_starting_price_eur`, `effective_starting_price_eur` | numeric(14,2)   | Positif ou nul                  |
| `price_steps_eur`                                            | numeric(14,2)[] | Paliers ordonnés                |
| `first_bid_level_eur`                                        | numeric(14,2)   | Premier niveau constaté         |
| `current_status`                                             | text            | Projection de la machine d’état |
| `previous_round_id`                                          | uuid            | Round précédent du même lot     |
| `publication_first_seen_at`, `result_first_seen_at`          | timestamptz     | Délais séparés                  |
| `status_confidence`                                          | numeric(5,4)    | `[0,1]`                         |

Contrainte : un report conserve le round original et crée une nouvelle ligne liée.

Une prédiction `ready` n’est admise que pour les états prévisionnels `scheduled`, `confirmed`, `surenchere_round_scheduled` et `reiteration_round_scheduled`.

#### `auction_events`

Journal append-only de toute transition, correction ou observation métier.

| Champ                                      | Contrat                                                 |
| ------------------------------------------ | ------------------------------------------------------- |
| `case_id`, `lot_id`, `round_id`            | Au moins l’entité pertinente; cohérence vérifiée        |
| `event_type`                               | Transition ou événement contrôlé                        |
| `event_at`                                 | Moment métier, nullable s’il est inconnu                |
| `observed_at`                              | Moment de connaissance, obligatoire                     |
| `source_id`, `raw_artifact_id`             | Provenance                                              |
| `actor_user_id`, `actor_organization_id`   | Auteur humain/organisation                              |
| `payload`                                  | Détails versionnés, sans modifier les colonnes communes |
| `confidence_score`                         | `[0,1]`                                                 |
| `supersedes_event_id`, `correction_reason` | Correction explicite                                    |
| `created_at`                               | Insertion                                               |

Accès : insert via commandes autorisées; aucun update/delete applicatif.

#### `auction_outcomes`

Versions canoniques du résultat d’un round.

| Champ                                                               | Type             | Contrat                                                                 |
| ------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| `id`, `round_id`                                                    | uuid             | PK et FK round                                                          |
| `version`                                                           | integer          | Commence à 1; unique par round                                          |
| `outcome_status`                                                    | text             | Vocabulaire contrôlé                                                    |
| `initial_hammer_price_eur`, `final_hammer_price_eur`                | numeric(14,2)    | Positif ou nul                                                          |
| `taxed_costs_eur`                                                   | numeric(14,2)    | Positif ou nul                                                          |
| `bidder_count_bucket`                                               | text             | Bucket contrôlé                                                         |
| `surenchere_status`, `surenchere_filed_at`, `surenchere_amount_eur` | mixte            | État, date et montant distincts                                         |
| `finality_status`, `payment_status`                                 | text             | Vocabulaires contrôlés                                                  |
| `result_observed_at`                                                | timestamptz      | Date de connaissance du résultat                                        |
| `canonical_confidence`                                              | numeric(5,4)     | `[0,1]`                                                                 |
| `training_eligible`                                                 | boolean          | Fait d’éligibilité au moment de cette version, faux par défaut          |
| `valid_from`, `valid_to`                                            | timestamptz      | Fenêtre logique; la fin est dérivée sans mutation de l’ancienne version |
| `supersedes_outcome_id`                                             | uuid             | Version précédente du même round                                        |
| `created_by`, `created_at`                                          | uuid/timestamptz | Auteur et insertion                                                     |

Une correction crée une nouvelle version. Les valeurs métier d’une version existante ne changent pas; la version courante est celle qui n’est pas supersédée ou qui possède le numéro maximal valide. Dans le chemin append-only, `valid_to` de l’ancienne ligne n’est pas renseigné par update : la fin de validité est calculée à partir de la version suivante ou d’une projection de lecture.

`training_eligible` n’est pas basculé sur une version existante après une revue. L’éligibilité courante est dérivée des preuves, revues et problèmes qualité append-only; si elle doit être matérialisée dans `auction_outcomes`, une nouvelle version est insérée.

Dans la tranche actuelle, une contrainte conservatrice force encore toutes les versions
`auction_outcomes` à `training_eligible = false`. Une future migration ne pourra ouvrir cette
promotion qu'avec le workflow preuve A/B, match confirmé, revue et tests associé.

#### `auction_outcome_evidence`

Preuve append-only soutenant une version de résultat.

| Champ                                                  | Contrat                                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| `outcome_id`                                           | FK résultat                                                                |
| `raw_artifact_id`, `source_id`                         | Document et source                                                         |
| `evidence_type`, `evidence_grade`                      | Nature et grade A/B/C/rejected                                             |
| `claim_types`                                          | Claims soutenus : date, statut, prix, finalité, surenchère, participation… |
| `lot_matching_confidence`, `round_matching_confidence` | `[0,1]`                                                                    |
| `price_extraction_confidence`, `finality_confidence`   | `[0,1]`                                                                    |
| `review_status`                                        | État connu à l’insertion de la preuve, pas un workflow mutable             |
| `created_at`                                           | Insertion                                                                  |

Le grade n’efface pas les confiances par champ. Une preuve rejetée est conservée.

Le statut de revue courant se déduit de la suite append-only de `evidence_reviews`. Une preuve créée `pending` n’est pas mise à jour vers `approved` ou `rejected`.

#### `evidence_reviews`

Décision humaine append-only sur une preuve.

Champs : `id`, `evidence_id`, `reviewer_user_id`, `review_type`, `decision`, `field_decisions`, `notes`, `independent_review`, `reviewed_at`.

Contrainte : un utilisateur ne peut pas être les deux reviewers indépendants d’une même preuve. Les 500 premiers résultats exigent une revue à 100 % et une double revue indépendante à 20 %.

#### `auction_participation_observations`

Observation non canonique du niveau de participation.

Champs minimaux : `id`, `round_id`, `outcome_id`, `bidder_count_bucket`, `observer_type`, `observation_method`, `confidence_score`, `source_id`, `raw_artifact_id`, `observed_at`, `created_at`.

Plusieurs observations contradictoires sont conservées et créent, si nécessaire, un problème qualité.

### Features, cohortes et prédictions

#### `feature_definitions`

Catalogue versionné des features autorisées.

Champs minimaux : `id`, `feature_name`, `feature_schema_version`, `data_type`, `description`, `source_kind`, `leakage_policy`, `contains_personal_data`, `active`, `created_at`.

Contrainte : aucun champ de magistrat, greffe, plafond individuel ou résultat post-audience.

#### `auction_feature_snapshots`

Copie immuable des données disponibles à un cutoff.

| Champ                                                        | Contrat                                                               |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `lot_id`, `round_id`                                         | Entités scorées                                                       |
| `prediction_horizon`, `feature_cutoff_at`                    | Horizon et cutoff                                                     |
| `built_at`                                                   | Date de construction                                                  |
| `feature_schema_version`, `feature_builder_version`          | Reproductibilité                                                      |
| `features`                                                   | Valeurs validées                                                      |
| `source_manifest`, `source_manifest_hash`                    | Sources, dates et versions                                            |
| `snapshot_hash`                                              | Hash canonique du snapshot                                            |
| `market_estimate_version`                                    | Version de valorisation                                               |
| `dvf_release`, `bdnb_release`, `rnic_release`, `dpe_release` | Releases ouvertes                                                     |
| `data_completeness_score`, `data_freshness_score`            | `[0,100]`                                                             |
| `leakage_check_status`                                       | Résultat au moment de l’insertion : `pending`, `passed`, `failed`     |
| `retrospective`, `training_eligible`                         | Faits figés de cette construction; faux par défaut pour l’éligibilité |
| `created_at`                                                 | Insertion                                                             |

Un snapshot reconstruit après audience est `retrospective = true` et non éligible tant que l’existence antérieure de chaque donnée n’est pas prouvée.

Le builder doit idéalement terminer les contrôles anti-fuite avant l’insertion et écrire directement `passed` ou `failed`. Une ligne restée `pending` demeure inéligible et n’est pas mutée. Si une preuve historique justifie ultérieurement une reconstruction, un nouveau snapshot avec un nouveau hash et un lien de provenance vers la reconstruction précédente est inséré.

#### `cohort_definitions`

Définit les dimensions et le fallback d’une cohorte.

Champs minimaux : `id`, `name`, `version`, `dimensions`, `filters`, `parent_cohort_id`, `minimum_sample_size`, `active`, `created_at`.

Dimensions autorisées : national, région judiciaire, tribunal, procédure, type de bien, occupation, tranche de décote. Aucune identité individuelle judiciaire.

#### `cohort_statistics`

Agrégat versionné pour une définition et une période.

Champs minimaux : `id`, `cohort_definition_id`, `period_start`, `period_end`, `computed_at`, `sample_size`, `eligible_sample_size`, `statistics`, `source_snapshot_hash`, `status`, `created_at`.

Contrat : `n < 10` interdit une statistique autonome. Les quantiles de prix utilisent prioritairement `log(prix_final / mise_effective)` et restent monotones.

#### `model_versions`

Registre des modèles d’issue judiciaire, distinct du registre de valorisation immobilière existant.

Champs minimaux : `id`, `model_key`, `segment`, `version`, `model_kind`, `training_window`, `feature_schema_version`, `artifact_uri`, `artifact_hash`, `metrics`, `calibration`, `status`, `approved_by`, `approved_at`, `created_at`.

Statuts initiaux : `draft`, `validated`, `shadow`, `active`, `retired`, `rejected`. Une seule version active par `model_key` et segment.

#### `auction_predictions`

Sortie immuable d’un modèle ou d’une baseline pour un snapshot.

| Champ                                                                 | Contrat                                                                             |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `round_id`, `snapshot_id`, `model_version_id`, `cohort_statistics_id` | Traçabilité obligatoire pour une sortie `ready`                                     |
| `prediction_kind`                                                     | `outcome_graph` pour la restitution publiée, `shadow` pour l’évaluation silencieuse |
| `prediction_status`                                                   | `ready` ou `insufficient_data`; ce dernier exige un motif                           |
| `generated_at`, `created_at`, `horizon`                               | Temps de calcul, insertion et portée; `created_at >= generated_at`                  |
| `conditional_on`                                                      | Conditions visibles, par exemple audience tenue                                     |
| `probabilities`                                                       | Valeurs `[0,1]` et somme cohérente quand catégories exclusives                      |
| `quantiles`                                                           | `P05…P95`, montants en centimes entiers et ordre monotone                           |
| `expected_value_eur`                                                  | `numeric(14,2)` si pertinent                                                        |
| `confidence_level`, `confidence_label`                                | Score et libellé explicites                                                         |
| `sample_size`                                                         | Échantillon éligible réellement utilisé                                             |
| `explanation_factors`                                                 | Facteurs agrégés, sans donnée personnelle                                           |
| `prediction_hash`                                                     | Hash du contrat canonique                                                           |
| `supersedes_prediction_id`                                            | Lien append-only vers la prédiction précédente du même round, type et horizon       |
| `superseded_by`                                                       | Pointeur avant réservé à la compatibilité; toujours `NULL` dans le chemin strict    |

La chaîne `supersedes_prediction_id` progresse strictement en `generated_at`. Un index unique interdit plusieurs successeurs de la même prédiction et le validateur rejette les branches ou les liens incohérents. `superseded_by` n’autorise aucune mutation de l’ancienne sortie et reste nul. Le repository ne le filtre pas : il lit la prédiction `outcome_graph` la plus récente par `generated_at`, puis `created_at`, décroissants.

Une sortie `ready` exige un lot actif, un round dans l’un des quatre états prévisionnels admis, une date d’audience et une provenance complète/admissible. Un snapshot refusé ne contribue pas sa valeur de marché au DTO de refus. Si le refus ne possède aucune provenance, `generatedAt`, `horizon` et `modelVersion` valent `null` plutôt qu’une valeur inventée.

### Qualité et audit

#### `data_quality_issues`

Problème de donnée relié à une ou plusieurs entités.

Champs minimaux : `id`, `issue_type`, `severity`, `status`, `case_id`, `lot_id`, `round_id`, `outcome_id`, `evidence_id`, `details`, `blocking_training`, `detected_at`, `resolved_at`, `resolved_by`, `resolution_notes`.

La résolution n’efface ni le problème ni la valeur originale.

#### `audit_log`

Journal append-only des actions sensibles.

Champs minimaux : `id`, `occurred_at`, `actor_user_id`, `actor_organization_id`, `action`, `entity_type`, `entity_id`, `request_id`, `ip_hash`, `metadata`, `success`, `error_code`.

Le journal ne contient pas de secret, contenu intégral de preuve, plafond privé ou donnée personnelle inutile.

## Contrats de restitution

### Projection de prévision premium

La réponse de lecture d’une audience expose logiquement :

```json
{
  "saleId": "legacy-sale-uuid",
  "roundId": "uuid",
  "snapshotId": "uuid",
  "predictionId": "uuid",
  "modelVersion": "outcome-baseline-v1",
  "status": "ready",
  "generatedAt": "2026-07-30T10:00:00Z",
  "horizon": "T-7",
  "startingPriceCents": 9000000,
  "effectiveStartingPriceCents": 9000000,
  "marketEstimate": {
    "p50Cents": 17200000,
    "version": "market-model-version"
  },
  "course": {
    "hearingHeld": 0.88,
    "postponed": 0.08,
    "cancelledOrNotRequested": 0.04,
    "adjudicatedGivenHeld": 0.91,
    "noBidGivenHeld": 0.09
  },
  "initialPrice": {
    "p05Cents": 11500000,
    "p10Cents": 12300000,
    "p20Cents": 13000000,
    "p30Cents": 13600000,
    "p40Cents": 14100000,
    "p50Cents": 14600000,
    "p60Cents": 15100000,
    "p70Cents": 15800000,
    "p80Cents": 16700000,
    "p90Cents": 17900000,
    "p95Cents": 19000000
  },
  "finalPrice": {
    "p05Cents": 11800000,
    "p10Cents": 12600000,
    "p20Cents": 13400000,
    "p30Cents": 14100000,
    "p40Cents": 14600000,
    "p50Cents": 15100000,
    "p60Cents": 15800000,
    "p70Cents": 16600000,
    "p80Cents": 17600000,
    "p90Cents": 18800000,
    "p95Cents": 20100000
  },
  "pressure": {
    "score": 76,
    "label": "élevée",
    "version": "pressure-v1",
    "components": [
      { "key": "discount", "score": 88, "weight": 0.3 },
      { "key": "adjudication", "score": 91, "weight": 0.2 },
      { "key": "qualified_demand", "score": 72, "weight": 0.2 },
      { "key": "history", "score": 64, "weight": 0.15 },
      { "key": "liquidity", "score": 75, "weight": 0.15 }
    ]
  },
  "confidence": {
    "label": "moyen",
    "sampleSize": 47,
    "knownCourtResults": 19
  },
  "delays": {
    "heldWithin30DaysProbability": 0.71,
    "heldWithin60DaysProbability": 0.9,
    "resultKnownWithin48HoursProbability": 0.78,
    "finalityKnownWithin15DaysProbability": 0.83,
    "newRoundWithin4MonthsAfterSurenchereProbability": 0.66
  },
  "explanationFactors": [
    { "label": "Cohorte de référence", "direction": "neutral" },
    { "label": "Décote de départ", "direction": "up" }
  ],
  "limitations": ["Prévision statistique, pas une garantie de déroulement ni de prix."],
  "refusalReason": null
}
```

Ce JSON illustre les types et distinctions, pas un droit de retourner des valeurs inventées. La réponse ne porte ni plafond ni probabilité de surenchère (cette dernière reste exigée de la prédiction pour la valider, mais n’est pas servie); l’UI ne calcule aucune probabilité pour un plafond et situe seulement un montant privé par rapport aux repères P10, P50 et P90 du prix définitif estimé. Si une composante est indisponible, la réponse porte un objet de refus avec code, message, échantillon et prochaine condition d’éligibilité.

### Scénario de plafond privé

Entrée : montant saisi dans le navigateur, jamais envoyé à la route Outcome Graph.

Sortie : une position seulement, sans probabilité : sous la fourchette estimée, entre le bas de la fourchette et le prix médian estimé, au niveau du prix médian estimé, entre le prix médian estimé et le haut de la fourchette, au-dessus de la fourchette estimée. Une saisie négative ou invalide n’est pas située.

Le plafond n’est écrit ni dans `auction_feature_snapshots`, ni dans `cohort_statistics`, ni dans les données d’un autre utilisateur. La formulation « probabilité de gagner » est interdite.

### Refus

Codes initiaux :

| Code                            | Cas                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `OUTCOME_GRAPH_NOT_ENTITLED`    | Ni administrateur, ni premium manuel, ni abonnement Analyse actif/non expiré |
| `OUTCOME_GRAPH_NOT_LINKED`      | Annonce non reliée à un lot/round                                            |
| `OUTCOME_GRAPH_NO_SNAPSHOT`     | Aucun snapshot admissible                                                    |
| `OUTCOME_GRAPH_LOW_SAMPLE`      | Échantillon autonome inférieur à 10                                          |
| `OUTCOME_GRAPH_LOW_QUALITY`     | Preuve, complétude ou fraîcheur insuffisante                                 |
| `OUTCOME_GRAPH_CONFLICT`        | Conflit bloquant non résolu                                                  |
| `OUTCOME_GRAPH_NO_ACTIVE_MODEL` | Aucune baseline/version approuvée disponible                                 |

Un refus est une sortie normale et observable; il ne doit pas être remplacé par une probabilité par défaut. Un snapshot rejeté ne fournit pas de valeur de marché, et une provenance absente reste représentée par des champs nuls.

## Règles de compatibilité

- L’identifiant UI historique `auction_sales.id` peut sélectionner un lot/round via un pont, mais n’est pas l’identité métier du lot.
- `auction_sales.adjudication_price_eur` ne suffit pas à déterminer prix initial, prix définitif, finalité ou surenchère.
- `valuation_model_versions` estime la valeur de marché; `model_versions` estime les issues judiciaires.
- `auction_sale_history` audite un catalogue mutable; `auction_events` exprime le cycle judiciaire.
- `auction_documents` peut devenir la provenance d’un `raw_artifact`, mais ne devient une preuve A/B qu’après rattachement et revue.
- Les nouvelles données append-only ne sont jamais supprimées lors du nettoyage des annonces expirées.
