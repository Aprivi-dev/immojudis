# Réparations de données (hors migrations de schéma)

Ces fichiers corrigent des **données** déjà en base (chantier F, exactitude des données collectées).
Ils ne sont **pas** des migrations : `.github/workflows/apply-supabase-migrations.yml` applique tout ce
qui est en attente dans `supabase/migrations/`, sans essai préalable. Une réparation qui y serait
placée partirait en production avec la prochaine migration de schéma. Ils vivent donc ici, et rien
ne les exécute automatiquement (ni `npm run db:migrate`, ni la CI, ni le workflow de migrations). Sept
se lancent aussi à la main depuis GitHub Actions (voir « Depuis GitHub Actions »).

Compte-rendu d'origine : `docs/equipe/2026-10-13-premiere-session.md`. Procédure complète, dont le
recalcul des ventes : `docs/runbooks/chantier-f-reparations-donnees.md`.

## Comment exécuter un fichier

Un client `psql` 13 ou plus est nécessaire (les fichiers utilisent `\if :{?apply}`). Depuis la
racine du dépôt :

```bash
# 1. Comptage seulement (mode par défaut) : aucune écriture, la transaction est annulée.
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
  -f supabase/repairs/20261020130001_repair_sale_department_and_coordinates.sql

# 2. Application : même fichier, avec -v apply=1 (une seule transaction, tout ou rien).
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v apply=1 \
  -f supabase/repairs/20261020130001_repair_sale_department_and_coordinates.sql
```

Le mode comptage calcule le même plan que l'application et affiche ce qui serait modifié ; il ne
crée aucune table de sauvegarde. Chaque fichier est idempotent : une seconde application ne trouve
plus rien à réparer. Avant l'application, les valeurs d'origine sont copiées dans une table
`app_private.*_backup_20261020` (ces copies servent au retour arrière ci-dessous).

Essayer d'abord sur une copie de la base (restauration d'une sauvegarde, ou branche Supabase), puis
en production seulement après avoir relu le comptage.

### Depuis GitHub Actions

`.github/workflows/run-data-repair.yml` (« Run a data repair », sur `main`) lance le fichier choisi dans une
liste fermée : `20270103200200_fill_sale_partial_rights.sql`, `20270104125100_close_past_disputed_sales.sql`,
`20270104130100_mark_unknown_openings.sql`, `20270104160100_count_undated_sales_no_longer_shown.sql`,
`20270104235500_reread_city_alerts.sql`, `20270105100000_approve_account_erasure.sql` ou
`20270105100100_open_next_information_agent_step.sql`.
Comptage par défaut, écriture avec `apply` coché et `confirm_target` égal à `production`. Le journal est
public : il ne montre que des nombres et des noms de source (pour une demande d'effacement, « aucune », « une seule » ou « plusieurs » ; pour un déblocage payé ou une alerte, « aucun » ou
« au moins un » ; pour le pilote de l'agent d'information, l'état de chaque étape) et, en cas d'échec, le numéro de ligne et le code SQLSTATE. Pour lire le message complet, lancer le fichier avec `psql`. Un autre fichier n'entre dans la liste
(options de `repair` et `case` de la dernière étape) qu'après avoir vérifié ce qu'il affiche.

## Ordre

| Ordre | Fichier | Point | Effet |
| --- | --- | --- | --- |
| 1 | `20261020130001_repair_sale_department_and_coordinates.sql` | 11 | Département absent (code postal, puis code INSEE d'un géocodage accepté ; jamais le tribunal) et coordonnées d'un géocodage accepté, ventes à venir seulement. |
| 2 | `20261020130002_clear_info_encheres_phantom_point.sql` | 15 | Retire le point fantôme Info-Enchères (44.40655, 6.061187) et les parcelles trouvées sous ce point. |
| 3 | `20261020130003_quarantine_licitor_multi_lot_annonces.sql` | 16 | Met 9 annonces Licitor multi-lots en quarantaine durable. |
| 4 | `20261025100001_repair_doubled_tribunal_names.sql` | 26 | Corrige les noms canoniques de `public.tribunals` au préfixe double (« TJ Tribunal judiciaire du Mans » -> « TJ Le Mans »), avec le texte tribunal des ventes et les preuves de rattachement qui doivent leur rester égaux. |
| 5 | `20261029100200_recompute_past_quarantined_deadlines.sql` | 6 (W1) | Recalcule `retention_deadline` et `catalogue_expiry_deadline` des ventes `past` et `quarantined` avec les fonctions corrigées par la migration `20261029100200_retention_past_quarantined_sales.sql` (à appliquer d'abord). Comptage par défaut ; seuls les déclencheurs en mode ordinaire sont suspendus le temps de l'écriture, jamais ceux du registre des pièces (préfixe `aaab_`, mode `always`) : le fichier se termine par `app_private.assert_fact_registry_triggers()` et exige la migration `20261117100100_fact_registry_guards.sql`. Sauvegarde : `app_private.retention_deadline_repair_backup_20261029`. |
| 6 | `20261030100001_count_workspace_status_not_in_dossier.sql` | 36 (V2a) | **Comptage seulement, sans mode application** : statuts et plafonds saisis dans l'ancien dossier de travail Analyse qui n'ont pas leur pendant dans « Mon dossier » (`user_favorites`). Aucun rattrapage n'est décidé. |
| 7 | `20261101110100_clear_points_outside_their_department.sql` | 65 (W2) | Retire les points situés hors de la boîte de leur département (vente 85bf9c86…, Grasse, point en Angleterre) : coordonnées et précision remises à vide, `implausible_coordinates` et `missing_gps` posés, trace dans `raw_payload.rejected_source_coordinates`. Comptage par défaut, qui liste les ventes visées ; les boîtes sont celles de `services/data-pipeline/src/department_bounds.py`. Sauvegarde : `app_private.points_outside_department_backup_20261101`. |
| 8 | `20261108202100_delete_empty_listings.sql` | Annonces vides | Supprime définitivement les annonces sans voie ni lieu-dit, sans adresse email de contact, sans pièce et sans autre source, jamais celles qui ont une trace utilisateur (clés étrangères lues dans la base). Comptage par défaut. Jamais une vente avec un prix d'adjudication ou une issue connue ; le contrôle des traces est refait par vente, juste avant sa suppression. **Prérequis dans cet ordre : la règle d'entrée du pipeline fusionnée et active ; le balayage de dédoublonnage des annonces sans voie passé (`dedupe_streetless.py` : rapport `candidates`, relu, puis application), sinon les annonces rattachables à une vente jumelle sont supprimées ; puis la migration `20261108202000_listing_minimum_and_empty_listing_cleanup.sql` appliquée.** Pas de retour arrière : sauvegarde avant. |
| 9 | `20270103200200_fill_sale_partial_rights.sql` | Droits partiels | Remplit `catalogue_partial_rights` des ventes déjà en base (nue-propriété, usufruit, quote-part) et complète la définition de `v_auction_sales_app` gardée pour le retour arrière du masquage. À lancer après les migrations `20270103200000` et `20270103200100`. Comptage par défaut, sans sauvegarde : la colonne se recalcule. Se lance aussi depuis GitHub Actions. |
| 10 | `20270104125100_close_past_disputed_sales.sql` | Dates en désaccord | Donne leur échéance de garde aux ventes à venir dont les sources donnent des dates différentes, quand la plus tardive est passée depuis plus de 30 jours. **La collecte les passe ensuite à « past » et la purge planifiée les supprime définitivement** : relire le comptage (total, sources, ancienneté, comptes concernés ; un favori peut valoir un email « résultat inconnu ») avant d'appliquer. Refuse d'écrire au-delà de 60 ventes. À lancer hors collecte, aussitôt après la migration `20270104125000_disputed_sale_dates_retention.sql`. Se lance aussi depuis GitHub Actions. |
| 11 | `20270104130100_mark_unknown_openings.sql` | Ouverture sans fin connue | Marque les ventes en ligne à venir sans créneau pour les garder 30 jours après leur date (masquées comme avant). Ne supprime rien. Refuse d'écrire au-delà de 60 ventes. À lancer aussitôt après la migration `20270104130000_keep_postponed_and_open_ended_sales.sql` et la mise en ligne du collecteur. Comptage par défaut. Se lance aussi depuis GitHub Actions. |
| 12 | `20270104160100_count_undated_sales_no_longer_shown.sql` | Ventes sans date exploitable | Compte, en lecture seule, les ventes masquées sans date exploitable que plus aucune source n'affiche : par source et par statut, avec les traces des comptes, les ponts statistiques en conflit (à régler avant toute suppression) et ce qui retient les autres. Un premier tableau donne, parmi les ventes retenues, celles que la durée maximale de 180 jours après la dernière lecture fait supprimer en plus, la plus ancienne dernière lecture et, au total seulement, les traces des comptes et les ponts en conflit de ces ventes. N'écrit jamais, même avec `apply`. À lire avant d'appliquer la migration `20270104190000_purge_undated_sales_no_longer_shown.sql`, qui les fait supprimer. Demande la migration `20270104170000_tighten_undated_sales_no_longer_shown.sql`. Se lance aussi depuis GitHub Actions. |
| 13 | `20270104235500_reread_city_alerts.sql` | Alertes par ville | Efface la date d'évaluation des alertes actives sur Paris, Lyon, Marseille et les communes en « Saint- », créées avant la règle de commune : l'évaluation suivante les relit en entier. Laisse de côté les comptes à qui une vente déjà annoncée repartirait, et les alertes que la règle de l'offre gratuite refuse. Refuse d'écrire au-delà de 200 alertes. N'affiche que « aucune » ou « au moins une ». Contrôle par défaut. À lancer hors des évaluations (06:15 et 08:15 UTC). Se lance aussi depuis GitHub Actions. |
| 14 | `20270105100000_approve_account_erasure.sql` | Effacement approuvé | N'est pas une réparation : note l'accord du propriétaire sur la seule demande d'effacement de compte prête (identité vérifiée dans Conformité, aucune autre demande ouverte du compte), dans `metadata.erasure_approval`. Ne supprime rien : `operational-health` exécute ensuite l'effacement, **définitif**, avec les mêmes contrôles que le bouton. Refuse d'écrire si plusieurs demandes sont prêtes. N'affiche que « aucune », « une seule » ou « plusieurs », « oui » ou « non ». Contrôle par défaut. Mode d'emploi : `docs/runbooks/demandes-de-droits.md`. Se lance aussi depuis GitHub Actions. |
| 15 | `20270105100100_open_next_information_agent_step.sql` | Pilote de l'agent | N'est pas une réparation : ouvre le prochain réglage du pilote de l'agent d'information, un seul par lancement, dans un ordre fixe, et l'inscrit au journal du pilote. Refuse si le pilote n'est pas en mode réel, est arrêté ou en pause, ou s'il a fermé lui-même un réglage. N'affiche que l'état des étapes, le mode, le motif du refus et la date de la dernière ouverture. Contrôle par défaut. Mode d'emploi : `docs/runbooks/information-agent.md`. Se lance aussi depuis GitHub Actions. |

Les quatre premières sont indépendantes les unes des autres, mais l'ordre 1, 2, 3, 4 est conseillé : le point 15
retire le point fantôme avant que le recalcul ne géocode de nouveau les ventes concernées, et le
point 11 recopie d'abord les géocodages déjà acceptés sans appel réseau. Le recalcul
(`recompute-existing-sales`) vient après les quatre, voir le runbook.

## Requêtes de contrôle (lecture seule)

Point 11, avant et après (périmètre : ventes `active`, `upcoming`, `unknown`) :

```sql
select count(*) filter (where department is null or department = '') as sans_departement,
       count(*) filter (where latitude is null or longitude is null) as sans_coordonnees,
       count(*) filter (where quality_flags ? 'missing_gps' and latitude is not null
                          and longitude is not null) as drapeau_perime
  from public.auction_sales
 where status in ('active', 'upcoming', 'unknown');
-- Constat du 2026-10-13 sur les ventes à venir visibles : 410, 790 et environ 90.
-- Après : sans_departement et sans_coordonnees baissent (le reste n'a ni code postal ni géocodage
-- accepté : il reste absent, c'est voulu) ; drapeau_perime tombe à 0.
```

Point 15, avant (environ 5 lignes) et après (0 ligne) :

```sql
select id, status, latitude, longitude
  from public.auction_sales
 where source_name = 'info_encheres'
   and abs(latitude - 44.40655) < 0.000005 and abs(longitude - 6.061187) < 0.0000005;
```

Point 16, avant (jusqu'à 9 lignes, `en_quarantaine` faux) et après (`en_quarantaine` vrai, statut
`quarantined`) :

```sql
select id, status, city, starting_price_eur,
       quality_flags ? 'property_identity_conflict' as en_quarantaine
  from public.auction_sales
 where source_name = 'licitor'
   and substring(source_url from '/([0-9]+)\.html') in
       ('109863','109968','110081','110098','110145','110156','110160','110164','110177');
```

Point 26, avant (jusqu'à 4 lignes) et après (0 ligne) :

```sql
select code, canonical_name from public.tribunals where canonical_name ~* '^TJ Tribunal judiciaire';
```

## Retour arrière

Chaque fichier se termine par la requête de retour arrière correspondante (en commentaire), à
exécuter à la main avec `psql` à partir de la table de sauvegarde :

| Fichier | Table de sauvegarde |
| --- | --- |
| `…130001_…` | `app_private.location_repair_backup_20261020` |
| `…130002_…` | `app_private.info_encheres_phantom_point_backup_20261020` et `app_private.info_encheres_phantom_parcels_backup_20261020` |
| `…130003_…` | `app_private.licitor_multi_lot_quarantine_backup_20261020` |
| `…20261025100001_…` | `app_private.tribunal_name_repair_backup_20261025` et `app_private.tribunal_name_repair_sales_backup_20261025` |

Les tables de sauvegarde ne sont lisibles ni par `anon` ni par `authenticated`. Les supprimer
(`drop table`) une fois la réparation validée, pas avant.

## Vérification automatique

`services/data-pipeline/tests/test_chantier_f_repairs_sql.py` exécute les quatre fichiers avec `psql`
sur une base jetable (`PIPELINE_TEST_DB_URL`, test ignoré sans base ni client `psql`) : le mode par
défaut ne change rien, `-v apply=1` répare, une seconde application ne change rien.

## Registre des pièces : règle pour tout rattrapage qui écrit `auction_sales`

Les déclencheurs du registre des pièces (trois sur `auction_sales`, préfixe `aaab_`, et huit sur les
journaux et les observations) sont en mode `always`. Un `alter table … disable trigger user` suivi
d'un `enable trigger user` les remettrait en mode ordinaire, sans aucune erreur. Donc, pour tout
fichier de ce dossier écrit depuis le lot R2a (migration `20261117100100_fact_registry_guards.sql`) :

- ne jamais écrire `disable trigger user`, `disable trigger all`, `enable trigger user` ni
  `enable trigger all` sur une table du registre ou sur `auction_sales` ;
- pour taire des déclencheurs le temps d'une écriture, reprendre les deux blocs de
  `20261029100200_recompute_past_quarantined_deadlines.sql` : seuls les déclencheurs en mode
  ordinaire (`tgenabled = 'O'`) dont le nom ne commence pas par `aaab_`, notés dans une table
  temporaire, puis rétablis un à un ;
- terminer par `select app_private.assert_fact_registry_triggers();` juste avant le `commit` : la
  transaction échoue, sans rien écrire, si un déclencheur du registre manque ou n'est plus en mode
  `always`.

L'invariant `hold-trigger-present-early` (`scripts/check-security-invariants-fact-registry.mjs`) le
vérifie. Remise en état d'une base dont un déclencheur est sorti du mode `always` :
`supabase/maintenance/20261117100600_restore_fact_registry_trigger_modes.sql`.

## `document_reading_exclusions` : la suppression et la sortie de statut des ventes en dépendent

Depuis la migration `20261213100000_sale_snapshot_cadastre_before_removal.sql`, la suppression d'une vente et sa
sortie de statut (`update … set status`) lisent `public.document_reading_exclusions` par
`app_private.sale_has_opposition`, sans avaler l'erreur. Pour tout fichier de ce dossier, et pour toute
intervention à la main :

- ne jamais supprimer ni renommer `public.document_reading_exclusions` : la purge de rétention et les
  sorties de statut échoueraient ;
- ne pas la verrouiller longtemps (`lock table`, `alter table`, réécriture) : pour la durée du verrou, la
  purge et les mises à jour de statut des ventes attendent ;
- ne pas couper le déclencheur `document_reading_exclusions_erase_sale_snapshot`. S'il l'a été, la purge
  hebdomadaire (`app_private.purge_market_estimate_snapshots`) rattrape l'effacement des instantanés sous
  opposition, au plus 7 jours après.
