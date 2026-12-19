# Documentation d'Immojudis

Point d'entrée de `docs/`. Les pages sont classées en quatre rubriques selon ce que vous cherchez à faire.
Mise à jour : 2026-10-28. Le [README racine](../README.md) donne le démarrage rapide et [`CLAUDE.md`](../CLAUDE.md)
les vérifications avant de livrer du code.

## Documentation interne : dépôt privé

Depuis le 16/11/2026, la documentation interne (feuilles de route, recherche utilisateurs, audits, notes de
phase, registre RGPD, sécurité) n'est plus dans ce dépôt, qui est public. Elle est dans le dépôt privé
`Aprivi-dev/immojudis-interne`, aux mêmes chemins : un fichier cité ici comme `docs/roadmaps/…`,
`docs/recherche/…`, `docs/audits/…`, `docs/security/…`, `docs/archive/…`, `docs/operations-phase-*.md`,
`docs/compliance-phase-6.md`, `docs/rgpd-*.md`, `docs/operations/…` (sauf `planification.md`) ou
`docs/equipe/…` (sauf son `README.md`) et absent de ce dépôt se lit là-bas. Tout nouveau document de ce type s'écrit dans le dépôt privé, pas ici.

## 1. Apprendre : comprendre le produit et la plateforme

- [Installation locale et déploiement Vercel](vercel_setup.md) : variables, Supabase, build, indexation, crons.
- [Variables d'environnement : référence du lot](reference/variables-environnement.md) : défauts, constantes qui
  n'en sont pas, où chaque variable est lue.
- [Dictionnaire de données](data-dictionary.md) : tables d'Outcome Graph, puis tables des pépites, de
  l'inondation, des communes, des loyers et du zonage.
- [Architecture actuelle](architecture/current-state.md) et [cible](architecture/target-state.md).
- [Rangement du code](architecture/rangement-du-code.md) : le critère permanent pour écrire et relire du code.
- [README du pipeline de données](../services/data-pipeline/README.md) : collecte, enrichissement, imports de
  référence.
- [README des migrations Supabase](../supabase/README.md).

## 2. Faire : exploiter la production (procédures)

Les procédures pas à pas sont dans [`runbooks/`](runbooks/). Les plus utiles :

| Situation                                                             | Runbook                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Retirer les pépites du public tout de suite                           | [Arrêt d'urgence des pépites](runbooks/pepites-arret-urgence.md)                                                                                                                                                                                                                                                                                                         |
| Le traitement d'inondation échoue ou produit des « inconnus »         | [Pannes Géorisques](runbooks/georisques-pannes-inondation.md)                                                                                                                                                                                                                                                                                                            |
| Ouvrir la règle `pepite-v2`                                           | [Ouverture de `pepite-v2`](runbooks/pepite-v2-ouverture.md)                                                                                                                                                                                                                                                                                                              |
| Charger la carte des loyers de décembre                               | [Import annuel ANIL](runbooks/import-annuel-anil.md)                                                                                                                                                                                                                                                                                                                     |
| Prolonger l'essai de comptes                                          | [Prolongation d'essai](runbooks/prolongation-essai.md)                                                                                                                                                                                                                                                                                                                   |
| Couper ou rétablir l'essai de 7 jours                                 | [Essai gratuit à l'inscription](runbooks/offre-de-lancement.md)                                                                                                                                                                                                                                                                                                          |
| Alerte `cron.stale`, santé opérationnelle                             | Phase 3 : SLO et runbooks (dépôt interne, `docs/operations-phase-3.md`), [arrêt de la santé opérationnelle](runbooks/operational-health-arret.md)                                                                                                                                                                                                                        |
| Collecte arrêtée ou en retard                                         | [`pipeline-scheduler-disabled`](runbooks/pipeline-scheduler-disabled.md), [`pipeline-source-stale-listings`](runbooks/pipeline-source-stale-listings.md), [`pipeline-source-missed`](runbooks/pipeline-source-missed.md), [`pipeline-import-unhealthy`](runbooks/pipeline-import-unhealthy.md), [`pipeline-enrichment-stalled`](runbooks/pipeline-enrichment-stalled.md) |
| Une fiche Licitor porte la mise à prix d'un autre lot                 | [`catalogue-quality-licitor-lot-mismatch`](runbooks/catalogue-quality-licitor-lot-mismatch.md)                                                                                                                                                                                                                                                                           |
| Un secret ou des données ont fuité                                    | [Fuite de secret ou de données](runbooks/fuite-secret-ou-donnees.md)                                                                                                                                                                                                                                                                                                     |
| Un déploiement ou une migration pose problème                         | [Retour arrière](runbooks/retour-arriere.md)                                                                                                                                                                                                                                                                                                                             |
| Un plafond de fournisseur approche (Mapbox, Resend, Supabase, Vercel) | [Quotas](runbooks/quotas.md)                                                                                                                                                                                                                                                                                                                                             |
| Alertes email en retard                                               | [`alerts-delivery-late`](runbooks/alerts-delivery-late.md)                                                                                                                                                                                                                                                                                                               |
| Notifications de paiement Stripe en échec, refusées ou non rattrapées | [`stripe-webhook-unhealthy`](runbooks/stripe-webhook-unhealthy.md)                                                                                                                                                                                                                                                                                                       |
| Écart entre Stripe et les abonnements                                 | [`billing-reconciliation-mismatch`](runbooks/billing-reconciliation-mismatch.md)                                                                                                                                                                                                                                                                                         |
| Données de ventes de référence (DVF) à actualiser                     | [`dvf-freshness`](runbooks/dvf-freshness.md)                                                                                                                                                                                                                                                                                                                             |
| Agent d'information                                                   | [`information-agent`](runbooks/information-agent.md)                                                                                                                                                                                                                                                                                                                     |
| Sécurité Supabase                                                     | [`supabase-security-advisors`](runbooks/supabase-security-advisors.md)                                                                                                                                                                                                                                                                                                   |

Planification et supervision :

- [Inventaire des tâches planifiées](operations/planification.md) (crons Vercel, `pg_cron`, workflows).
- Supervision externe (dépôt interne, `docs/operations/supervision-externe.md`) et phase 5 : télémétrie et test de fumée (dépôt interne, `docs/operations-phase-5.md`).
- Données de référence : loyers et zonage (dépôt interne, `docs/operations/donnees-de-reference-loyers-et-zonage.md`),
  environnement (dépôt interne, `docs/operations/donnees-de-reference-environnement.md`).

## 3. Consulter : conformité, fiches de modèle, références

- Conformité : phase 6 (dépôt interne, `docs/compliance-phase-6.md`), registre des traitements (dépôt interne, `docs/rgpd-processing-register.md`),
  [matrice de conservation](data-retention-matrix.md), [archives des textes juridiques](legal-archives/README.md).
- Fiches de modèle : [résultats d'enchères](model-card-outcome-evaluation.md),
  [Outcome Graph](model-card-outcome-graph.md), [statistiques de tribunal](model-card-tribunal-statistics.md),
  [valorisation LightGBM](model-card-valorisation-lightgbm.md).
- [Fiabilité du pipeline](pipeline-reliability.md), sécurité d'Outcome Graph (dépôt interne, `docs/security/outcome-graph.md`).
- [Conception](design/fondations.md) et feuilles de route (dépôt interne, `docs/roadmaps`).

## 4. Comprendre : pourquoi et comment on en est là

- [Comptes-rendus de l'équipe d'agents](equipe/README.md) : un fichier par mission, décisions du propriétaire
  incluses.
- [Audits](audits/) (sources, extraction, performance) et archives (dépôt interne, `docs/archive`).
- Recherche utilisateurs (dépôt interne, `docs/recherche/README.md`) : guides d'entretien (marchands de biens, avocats), protocole du
  test d'utilisabilité de l'enchère plafond, projet de consentement (à valider par `juridique-rgpd`).
- Audits récents : DVF et valorisation (dépôt interne, `docs/dvf-valuation-audit-2026-07-12.md`),
  préparation des statistiques (dépôt interne, `docs/statistics-pilot-readiness-2026-08-24.md`),
  feuille de route d'enrichissement (dépôt interne, `docs/statistics-data-enrichment-roadmap.md`).
