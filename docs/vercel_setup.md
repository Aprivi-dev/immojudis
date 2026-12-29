# Immojudis — Déploiement

## Stack

- Next.js App Router (React 19)
- TypeScript strict
- Tailwind CSS v4 + shadcn/ui
- Supabase JS (auth, queries, RLS)
- Mapbox GL JS et Mapbox Static Images pour toutes les vues cartographiques

## 1. Installation locale

```bash
npm install
cp .env.example .env
# Renseigner les variables NEXT_PUBLIC_* ou VITE_* compatibles
npm run dev        # http://localhost:3000
```

## 2. Variables d'environnement

| Variable                             | Requis   | Description                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`                  | ✅       | URL du projet Supabase (`https://xxx.supabase.co`)                                                                                                                                                                                                                                                                                                                   |
| `VITE_SUPABASE_PUBLISHABLE_KEY`      | ✅       | Clé `anon` / `publishable` (publique, safe côté client)                                                                                                                                                                                                                                                                                                              |
| `SUPABASE_URL`                       | ✅ prod  | URL Supabase côté serveur. Repli possible sur `NEXT_PUBLIC_SUPABASE_URL`, mais il est préférable de la poser explicitement.                                                                                                                                                                                                                                          |
| `SUPABASE_SECRET_KEY`                | ✅ prod  | Clé serveur Supabase nouvelle génération, ou utiliser `SUPABASE_SERVICE_ROLE_KEY` pour les projets legacy.                                                                                                                                                                                                                                                           |
| `SUPABASE_SERVICE_ROLE_KEY`          | ✅ prod  | Clé serveur legacy Supabase, acceptée en repli de `SUPABASE_SECRET_KEY`.                                                                                                                                                                                                                                                                                             |
| `SUPABASE_DB_URL`                    | ✅ ops   | URL Postgres directe pour appliquer les migrations. Repli accepté : `POSTGRES_URL_NON_POOLING` ou `POSTGRES_URL`.                                                                                                                                                                                                                                                    |
| `GITHUB_SCROLL_TOKEN`                | ❌       | Token GitHub finement scopé pour déclencher immédiatement le workflow de scroll depuis `/admin`.                                                                                                                                                                                                                                                                     |
| `GITHUB_SCROLL_REPOSITORY`           | ❌       | Repo cible du workflow. Défaut : `Aprivi-dev/immojudis`.                                                                                                                                                                                                                                                                                                             |
| `GITHUB_SCROLL_WORKFLOW`             | ❌       | Workflow cible. Défaut : `data-pipeline.yml`.                                                                                                                                                                                                                                                                                                                        |
| `GITHUB_SCROLL_REF`                  | ❌       | Branche cible. Défaut : `main`.                                                                                                                                                                                                                                                                                                                                      |
| `CRON_SECRET`                        | ✅ prod  | Secret Vercel Cron envoyé en `Authorization: Bearer <secret>` pour `/api/cron/smart-alerts`.                                                                                                                                                                                                                                                                         |
| `OPERATIONS_ALERT_WEBHOOK_URL`       | ❌       | Webhook HTTPS externe prioritaire pour les incidents opérationnels.                                                                                                                                                                                                                                                                                                  |
| `OPERATIONS_ALERT_WEBHOOK_SECRET`    | ❌       | Bearer token associé au webhook opérationnel.                                                                                                                                                                                                                                                                                                                        |
| `OPERATIONS_ALERT_GITHUB_REPOSITORY` | ❌       | Repo du workflow d'alerte. Défaut : `Aprivi-dev/immojudis`.                                                                                                                                                                                                                                                                                                          |
| `SMART_ALERT_CRON_SALE_LIMIT`        | ❌       | Plafond de ventes chargées par compte à chaque évaluation des alertes. Défaut : `6000`, maximum `20000`. Le lot évalue tous les comptes qui ont une alerte active, sans plafond de comptes.                                                                                                                                                                          |
| `ALERT_NOTIFICATION_CRON_LIMIT`      | ❌       | Nombre max de notifications d'alertes planifiées libérées par exécution. Défaut : `200`.                                                                                                                                                                                                                                                                             |
| `STRIPE_SECRET_KEY`                  | ✅ prod  | Clé serveur Stripe : abonnement récurrent Analyse de 59 € TTC / mois, sans essai Stripe (l'essai de 7 jours de l'inscription, sans carte, est arrêté depuis la migration `20261120100000`). Price récurrent obligatoire (`STRIPE_ANALYSIS_PRICE_ID`).                                                                                                                |
| `STRIPE_WEBHOOK_SECRET`              | ✅ prod  | Secret de signature du webhook Stripe qui met à jour l'accès Analyse.                                                                                                                                                                                                                                                                                                |
| `RESEND_API_KEY`                     | ✅ prod  | Clé serveur Resend pour envoyer les alertes email consenties et les emails aux avocats référencés.                                                                                                                                                                                                                                                                   |
| `ALERT_EMAIL_FROM`                   | ✅ prod  | Expéditeur vérifié Resend, par exemple `Immojudis <alertes@immojudis.com>`.                                                                                                                                                                                                                                                                                          |
| `NOREPLY_EMAIL_FROM`                 | ❌       | Expéditeur « ne pas répondre » des emails automatiques (alertes, récapitulatif, rappels, résultats, fin d'essai, ouverture de l'offre), par exemple `Immojudis <ne-pas-repondre@immojudis.com>` ; ces emails n'ont aucun Reply-To et portent la mention « Message automatique, merci de ne pas y répondre ». Absent : l'expéditeur d'`ALERT_EMAIL_FROM` est conservé |
| `TRANSACTIONAL_EMAIL_FROM`           | ❌       | Expéditeur des messages qui acceptent une réponse (paiement, résiliation, confirmation de commande, mise en relation avec un avocat), par exemple `Immojudis <contact@immojudis.com>` ; ils gardent le Reply-To `EMAIL_REPLY_TO` ou `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`. Absent : `ALERT_EMAIL_FROM`                                                                   |
| `NEXT_PUBLIC_LEGAL_*`                | ✅ vente | Identité publique, contact, directeur de publication et médiateur ; le checkout reste bloqué et le build de production échoue si une valeur requise manque.                                                                                                                                                                                                          |
| `SITE_URL`                           | ✅ prod  | Origine canonique publique (`https://immojudis.com`). Replis : `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `APP_URL`. `VERCEL_URL` ne suffit plus en production.                                                                                                                                                                                                  |
| `SEO_INDEXING_ENABLED`               | ❌       | Interrupteur d'indexation, **fermé par défaut** : seule la valeur `true` ouvre le site aux moteurs de recherche (voir « Indexation et référencement »).                                                                                                                                                                                                              |
| `INDEXNOW_KEY`                       | ❌       | Clé IndexNow (8 à 128 caractères parmi a-z, A-Z, 0-9 et `-`), publique par protocole : absente, rien n'est annoncé à Bing (voir « IndexNow »).                                                                                                                                                                                                                       |
| `ADMIN_MFA_REQUIRED`                 | ✅ prod  | Doit valoir `true` : second facteur obligatoire pour l'administration.                                                                                                                                                                                                                                                                                               |
| `ALLOW_INCOMPLETE_LAUNCH_CONFIG`     | ❌       | Échappatoire temporaire du build de production (voir ci-dessous).                                                                                                                                                                                                                                                                                                    |

Le tableau ci-dessus est celui du déploiement. La liste complète des variables facultatives, de leurs valeurs
par défaut et des constantes qui n'en sont pas se trouve dans
[`reference/variables-environnement.md`](reference/variables-environnement.md).

Avant un déploiement production complet, vérifier les variables serveur :

```bash
npm run env:check:prod
```

Les variables sensibles Vercel peuvent être présentes mais illisibles après
`vercel env pull`. Dans ce cas, le check valide leur déclaration côté Vercel, mais
les migrations locales nécessitent toujours une valeur Postgres lisible
(`SUPABASE_DB_URL`, `POSTGRES_URL_NON_POOLING` ou `POSTGRES_URL`).

⚠️ **Ne JAMAIS** ajouter `SUPABASE_SECRET_KEY` ou `SUPABASE_SERVICE_ROLE_KEY` au front. Ces clés bypassent RLS.

### Runner de scroll admin

La page `/admin` crée une ligne `auction_runs` en statut `queued`.

Le pipeline ne peut ensuite démarrer que par **déclenchement manuel** : si
`GITHUB_SCROLL_TOKEN` est configuré dans Vercel, une action explicite dans
`/admin` déclenche le workflow GitHub Actions `data-pipeline.yml` avec
l'identifiant du run. Il n'existe aucun fallback planifié. Si le dispatch
échoue, la ligne reste `queued` jusqu'à une nouvelle action manuelle.

Secrets à configurer dans GitHub Actions pour que le worker puisse écrire dans Supabase. Ils se créent dans
l'**environnement `Production`** du dépôt (Settings → Environments → Production), restreint à la branche `main`,
jamais au niveau du dépôt : un secret de dépôt serait lisible par un workflow lancé depuis n'importe quelle
branche. Les workflows qui les lisent déclarent `environment: Production`.

| Secret GitHub Actions       | Requis | Description                                                                                                                    |
| --------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `SUPABASE_URL`              | ✅     | URL Supabase projet `immojudis`.                                                                                               |
| `SUPABASE_SECRET_KEY`       | ✅     | Clé serveur Supabase nouvelle génération, utilisée uniquement par le worker CI.                                                |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅     | Clé serveur legacy si `SUPABASE_SECRET_KEY` n'est pas encore utilisée.                                                         |
| `SUPABASE_DB_URL`           | ✅     | URL Postgres utilisée par le workflow de migrations. Replis acceptés côté script : `POSTGRES_URL_NON_POOLING`, `POSTGRES_URL`. |
| `REPLICATE_API_TOKEN`       | ❌     | Token LLM pour l'enrichissement premium, si disponible.                                                                        |
| `ANTHROPIC_API_KEY`         | ✅     | Clé de l'API Anthropic (Claude Haiku 5.5), donnée aux seules étapes qui appellent l'IA (environnement Production).             |
| `CRON_SECRET`               | ✅ ops | Même secret que Vercel, utilisé pour provisionner le callback Supabase Cron sans l'inscrire dans les migrations.               |

Fournisseur d'IA (22/11/2026) : `LLM_PROVIDER` vaut `anthropic` par défaut dans les workflows (variable de dépôt
`LLM_PROVIDER`, `replicate` pour le retour arrière) et sur le site, qui ne s'en sert que pour nommer le prestataire
dans le pied des messages de l'agent. Ne pas poser `LLM_PROVIDER` sur Vercel, ou lui donner la même valeur que la
variable de dépôt.

Lectures par IA du site (04/12/2026) : la fiche d'une vente appelle un modèle d'Anthropic à la demande d'un compte
(« Interroger le dossier », « Ce que l'annonce ne dit pas » ; `src/lib/dossier-ai.server.ts`, seul endroit du site
qui appelle un modèle). Poser `ANTHROPIC_API_KEY` sur Vercel (Production, variable sensible) les met en service ;
sans elle, ces deux blocs ne s'affichent pas et le reste du site ne change pas. Si la clé n'est pas rattachée à un
espace de travail de la console Anthropic, le fournisseur refuse l'appel (400) : poser alors aussi
`ANTHROPIC_WORKSPACE_ID` (identifiant de l'espace, `wrkspc_…`), ou créer une clé rattachée à un espace.
`DOSSIER_AI_MODEL` (facultative)
remplace le modèle par défaut ; la politique de confidentialité nomme le modèle, à tenir d'accord avec elle. Les
plafonds journaliers `dossierQuestion` et `listingGaps` (`src/lib/rate-limit-policies.ts`) bornent la dépense.

Le token `GITHUB_SCROLL_TOKEN` côté Vercel doit être un fine-grained PAT GitHub limité au repo `Aprivi-dev/immojudis` avec accès Actions en écriture.
Il sert aussi de canal externe par défaut pour `operational-alert.yml`; un webhook HTTPS dédié peut
le remplacer avec `OPERATIONS_ALERT_WEBHOOK_URL`.
Pour recevoir aussi les alertes par email (critiques tout de suite, le reste dans un résumé chaque matin :
`docs/operations/planification.md`, « Emails d'alerte »), poser `OPERATIONS_ALERT_EMAIL_TO` (adresse du propriétaire ;
`RESEND_API_KEY` et `ALERT_EMAIL_FROM` doivent être présents) : sans cette variable, aucun email d'incident
n'est envoyé. La même adresse reçoit, par email seulement, un avis à chaque nouvelle demande de mise en
relation avec un avocat (la vente, si un avocat est proposé et le lien vers `/admin/lawyers` ; jamais les
coordonnées de l'acheteur). Cet envoi n'est pas repris en cas d'échec : la demande reste visible sur
l'accueil de l'administration. L'avis de dépôt d'une demande de droits y arrive aussi
(`docs/runbooks/demandes-de-droits.md`).

### Offre payante Stripe

Le checkout `/api/billing/checkout` crée un abonnement récurrent de 59 € TTC / mois pour le plan
`analyse`, **sans essai Stripe** : le checkout n'ajoute plus d'essai (`STRIPE_CHECKOUT_TRIAL_OFFERED = false`
dans `src/lib/analysis-offer.ts`, `trialDays = 0` dans `billing.ts`). L'essai de 7 jours de
l'inscription, sans carte bancaire (`ANALYSIS_TRIAL_DAYS`), est arrêté pour tous depuis la migration
`20261120100000_free_account_single_sale_unlock.sql` (voir `docs/runbooks/offre-de-lancement.md`). Un **Price Stripe
récurrent est obligatoire** (`STRIPE_ANALYSIS_PRICE_ID`) : la route le valide côté serveur et refuse tout autre
Price ; sans lui, la souscription reste fermée (« Tarif prévu, pas encore souscriptible »). Le webhook vérifie
la signature, traite les événements du Checkout et de l'abonnement (création, mise à jour, résiliation,
échec de paiement, remboursement), puis inscrit chaque événement dans un journal idempotent avant de modifier
l'accès. Avant la création de la session, l’interface présente le récapitulatif, recueille les acceptations
contractuelles et la demande d’exécution immédiate. Une preuve versionnée et immuable est liée à la
session dans `commercial_acceptances`. L'abonnement se renouvelle chaque mois jusqu'à sa résiliation.

### Cron alertes intelligentes

`vercel.json` planifie `/api/cron/smart-alerts` tous les jours à `06:15 UTC`.
Sur Vercel Hobby, les crons doivent rester quotidiens : `/api/cron/alert-notifications`
est planifié à `06:30 UTC` et `/api/cron/sale-change-monitor` à `06:45 UTC`.
Sur un plan Vercel Pro, ces deux derniers crons peuvent repasser à `*/15 * * * *`
pour se rapprocher du temps réel. Les routes refusent toute requête sans
`Authorization: Bearer $CRON_SECRET`.

Le cron `/api/cron/smart-alerts` évalue les alertes avancées des utilisateurs ayant un accès
Analyse actif, persiste les lignes dans `user_alert_matches`, puis met à jour
`last_evaluated_at` et `last_match_count` sur chaque alerte.

Le cron `/api/cron/alert-notifications` transforme les digests `queued` échus en
notifications `sent`, afin qu'ils apparaissent dans l'inbox utilisateur sans
dupliquer les envois si plusieurs exécutions se croisent.
Si `RESEND_API_KEY`, `ALERT_EMAIL_FROM` et `NEXT_PUBLIC_APP_URL` sont configurés,
ce même cron expédie aussi les notifications `email` consenties. Chaque email
inclut un lien de désinscription qui révoque le consentement dans
`user_notification_preferences`.

Ces mêmes variables servent aux emails de mise en relation avocat : quand un
admin assigne une demande à un avocat référencé et la passe en statut
`sent_to_lawyer`, ImmoJudis envoie un email au cabinet référencé si sa fiche
contient une adresse email. Les contacts avocat issus des annonces sources ne
sont jamais utilisés pour cet envoi.

### Secret des rappels du pipeline (`PIPELINE_CALLBACK_SECRET`)

Le pipeline (GitHub Actions) appelle `POST /api/pipeline/revalidate-sale` à la fin de chaque collecte et
de chaque balayage des doublons (étape « Invalidate public cache » de `data-pipeline.yml` et de
`dedupe-sweep.yml`), pour retirer du cache public les ventes qui quittent le catalogue.

- Côté site (`src/lib/cron-auth.ts`) : tant que `PIPELINE_CALLBACK_SECRET` est absent de Vercel, la
  route accepte `CRON_SECRET`. **Dès qu'il est posé, elle n'accepte plus que lui.**
- Côté pipeline (`services/data-pipeline/src/cache_invalidation.py`) : il envoie
  `PIPELINE_CALLBACK_SECRET` s'il le reçoit, sinon `CRON_SECRET`.

Un appel refusé ne perd rien : les ventes restent dans `app_private.catalogue_invalidations` et partent
au passage suivant, mais le cache public garde la vente retirée jusque-là. L'étape reste verte, avec
une annotation `::warning::` dans le résumé du workflow : un refus passe donc facilement inaperçu.

**Ordre de bascule**, à suivre dans cet ordre :

1. **Secret GitHub** : générer une valeur neuve (`openssl rand -hex 32`, jamais la valeur de
   `CRON_SECRET`) et la poser comme secret de dépôt `PIPELINE_CALLBACK_SECRET` (environnement
   `Production` s'il porte les autres secrets). Sans effet tant que le code de l'étape 2 n'est pas sur
   `main`.
2. **Déploiement du code** : fusionner le changement qui fait lire `PIPELINE_CALLBACK_SECRET` au
   pipeline et le passe aux deux workflows. À partir de là, le pipeline envoie la nouvelle valeur, que
   le site refuse encore. Enchaîner donc l'étape 3 sans attendre, de préférence entre deux collectes.
3. **Vercel** : poser la même valeur dans `PIPELINE_CALLBACK_SECRET` (Production), puis redéployer la
   production : une variable n'est lue qu'au déploiement suivant.

Vérifier ensuite que l'étape « Invalidate public cache » de la collecte suivante n'a pas d'annotation
et que sa ligne `cache_invalidation` indique `requests_failed` à 0. `CRON_SECRET` reste nécessaire aux crons
Vercel et au repli : ne pas le supprimer.

Ne jamais poser `PIPELINE_CALLBACK_SECRET` sur Vercel avant l'étape 2 : le pipeline enverrait encore
`CRON_SECRET`, refusé, et l'invalidation du cache échouerait à chaque passage.

### Contrôle de santé opérationnelle

Le plan Vercel Hobby ne permettant qu'une exécution quotidienne, le contrôle de santé est lancé
toutes les 15 minutes par Supabase Cron. Le même planificateur traite les réponses de l'agent
toutes les deux minutes par un job distinct. Ces jobs appellent des routes protégées avec l'URL
et le Bearer token chiffrés dans Supabase Vault par :

```bash
npm run ops:health-scheduler:configure
```

Le calcul du palier de complétude des annonces (classement de `/sales`, route
`/api/cron/listing-completeness`) suit le même mécanisme : le job Supabase Cron
`immojudis-listing-completeness` l'appelle toutes les heures (à :20) avec les mêmes secrets Vault,
sans nouvelle configuration. `vercel.json` ne garde qu'un filet quotidien (05:50 UTC), compatible
avec Vercel Hobby. Sur ce plan, un cron tombe n'importe quand dans l'heure demandée : le décalage ne garantit pas
l'absence de chevauchement. Le filet ne fait donc rien si la tâche a réussi dans les deux dernières heures (règle des
filets : `operations/planification.md`). La tâche figure dans la liste de fraîcheur `cron.stale` (3 h).

L'observation du risque d'inondation des ventes (`/api/cron/sale-flood-risk`, règle `pepite-v2`) suit le même
mécanisme : le job `immojudis-sale-flood-risk` l'appelle toutes les heures (à :25, avant le calcul des pépites) avec
les mêmes secrets Vault ; `vercel.json` garde un filet quotidien (05:35 UTC). La tâche figure dans la liste de
fraîcheur `cron.stale` (3 h). La règle `pepite-v2` n'est appliquée que si la variable `PEPITE_RULE_V2_ENABLED` vaut
`true` (fermée par défaut) : voir `operations/planification.md`. Depuis le 27/10/2026, Géorisques refusant les appels
de Vercel, la route ne fait que déclencher le workflow GitHub `sale-flood-risk.yml` (même jeton `GITHUB_SCROLL_TOKEN`
que le pipeline) ; `SALE_FLOOD_RISK_RUNNER=vercel` ramène les appels dans la route. Voir
`runbooks/georisques-pannes-inondation.md`.

Le calcul des pépites (`/api/cron/sale-pepites`) suit le même mécanisme : le job `immojudis-sale-pepites`
l'appelle toutes les heures (à :35) avec les mêmes secrets Vault ; `vercel.json` garde un filet quotidien
(05:42 UTC). La tâche figure dans la liste de fraîcheur `cron.stale` (3 h). Mode `shadow` à l'application de la
migration, `on` depuis le 26/10/2026 (migration `20261105100000`).

Le workflow `Apply Supabase Migrations` exécute automatiquement cette étape, puis vérifie l'absence
de dérive du schéma distant. Voir `operations-phase-3.md` (dépôt interne, `docs/operations-phase-3.md`) pour les SLO,
tableaux de bord et runbooks.

### Workflow `Apply Supabase Migrations` : ordre de publication et diagnostic

**Ordre de publication.** Le code déployé par Vercel suppose que les migrations de la même PR sont
en production. Dès qu'une PR contenant un fichier `supabase/migrations/*.sql` est fusionnée dans
`main`, lancer sans attendre le workflow `Apply Supabase Migrations` (Actions, depuis `main`,
`confirm_target` = `production`). Ne pas attendre le prochain lot : le 14/10/2026, quatre
migrations (`20261021120000` à `20261023110000`) sont restées en retard sur `main` alors que le code
correspondant était en ligne, et la fonction de déblocages de l'offre Découverte était cassée en
production (Vercel publiait alors `main`). Depuis le 19/12/2026, Vercel publie la branche `production`
(section « Mise en ligne par la branche `production` » plus bas) : cet ordre est imposé par le mécanisme.
Une PR avec migration reste hors ligne tant que la migration n'est pas appliquée.

**Garde-fous du workflow.** Le lancement reste manuel (aucune application automatique). Avant
d'appliquer quoi que ce soit, le travail `validate` lit les contrôles du commit par l'API GitHub
(`GITHUB_TOKEN`, droit `checks: read` seul, `scripts/check-commit-ci-green.mjs`) et refuse tant que
l'un des travaux de `ci.yml` n'est pas terminé et vert : attendre la fin du CI (ou le relancer), puis
relancer le workflow. Les secrets de base ne sont donnés qu'aux étapes qui parlent à la base.
Le dernier travail, `release`, fait avancer la branche `production` sur le commit appliqué ; il n'a ni
secret ni environnement. Le workflow `Release Production`, lancé à chaque `push` sur `main` et une fois
par jour, est rouge tant qu'une migration attend ou qu'un index demandé par une migration manque : il prévient dès la fusion. Ce rouge ne bloque pas
l'application, car `scripts/check-commit-ci-green.mjs` ne lit que les travaux de `ci.yml`.

**Pas de CI sur la tête de `main` (fusion automatique de Dependabot).** `Apply Supabase Migrations`
part toujours du dernier commit de `main` (il refuse toute autre branche), et `ci.yml` ne se lance que
sur un `push` sur `main` ou une pull request, jamais à la main. Or une fusion automatique de Dependabot ne
déclenche aucun workflow `push` (constaté sur une fusion automatique passée : aucun travail de `ci.yml`
parmi les contrôles de son commit). Si elle est la tête de `main` quand une migration attend, `validate`
refuse donc : chaque travail de `ci.yml` est « absent (CI not started for this commit) », et relancer n'y
change rien. Sortie : fusionner une autre PR, même minime, dans `main` ; son `push` lance le CI sur le
nouveau commit. Une fois ce CI vert, lancer `Apply Supabase Migrations`.

**Un échec de l'étape « Detect production schema drift » ne dit pas la même chose selon le message
du journal** (les migrations, elles, sont déjà appliquées quand cette étape s'exécute) :

| Message du journal                                       | Signification                                                                                                                            | Que faire                                                                                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `[schema-drift] REAL DRIFT: Production differs from ...` | Dérive réelle : le schéma de production diffère des migrations. Le diff est affiché. Jamais réessayée automatiquement.                   | Enquêter et corriger (migration de réconciliation ou entrée justifiée dans `scripts/lib/schema-drift.mjs`). Relancer ne servirait à rien. |
| `[schema-drift] TOOL UNREACHABLE: ... after 3 attempts`  | Outil injoignable : l'outil de diff (Supabase CLI) n'a pas pu se connecter à la base (timeout, `ECONNRESET`, ...). Aucun schéma comparé. | Ce n'est pas une dérive. Relancer le workflow (les migrations déjà appliquées sont ignorées) ou `npm run check:schema-drift -- --remote`. |
| `[schema-drift] DIFF TOOL FAILED: ... not retried`       | L'outil de diff a échoué pour une autre raison (erreur SQL, authentification, ...). Le schéma n'a pas été comparé.                       | Lire l'erreur affichée au-dessus du message ; ne pas conclure à une dérive.                                                               |

Sur une erreur de connexion transitoire (`timeout exceeded when trying to connect`,
`PGDELTA_SCRIPT_ERROR` lié à la connexion, `ECONNRESET`, `ETIMEDOUT`, etc.), le contrôle réessaie
deux fois, après 20 s puis 40 s (3 tentatives en tout), avant de conclure à « outil injoignable ».
Un diff terminé n'est jamais réessayé : une vraie dérive échoue du premier coup. Cas observé : le run
#80 (14/10/2026), migrations appliquées mais étape de dérive en échec sur un timeout de connexion de
pg-delta, run #81 entièrement vert.

### Mise en ligne par la branche `production`

**État actuel : Vercel publie la branche `production` depuis le 19/12/2026** (il publiait `main`).
Constaté le 19/12/2026 :

- au premier passage, la branche `production` a été créée sur le commit de `main` (journal : « production
  did not exist on the remote: created on … ») ; Vercel n'a fait **aucun** déploiement à la création de la
  branche (un push sans nouveau commit) ;
- au passage suivant, la branche a avancé sur un commit qui modifie un fichier de `.github/workflows/`
  (journal : « production advanced from … to … ») : le jeton du workflow suffit, GitHub ne refuse pas ;
- Vercel a construit un **déploiement d'aperçu de la branche `production`** pour ce commit, déjà déployé
  depuis `main` : un push fait avec le jeton du workflow déclenche bien Vercel ;
- après l'activation, sur une fusion sans migration : `Release Production` vert, `production` avancée sur
  le commit de `main`, et deux déploiements Vercel pour ce commit : un aperçu depuis `main`, et le
  déploiement de production depuis `production`, auquel les domaines du site sont rattachés.

L'ordre de publication ci-dessus est donc imposé par le mécanisme : une PR avec migration reste hors ligne
tant que la migration n'est pas appliquée.

**Principe.**

- Le workflow `Release Production` (`.github/workflows/release-production.yml`) démarre à chaque `push`
  sur `main` et une fois par jour. Son travail `pending` (environnement `Production`) compare les fichiers
  `supabase/migrations/*.sql` du commit avec l'historique de production
  (`supabase_migrations.schema_migrations`), en lecture seule : `node scripts/apply-supabase-migrations.mjs
--dry-run --fail-on-pending`, dont le seul accès à la base est un `SELECT` sur l'historique. Si rien
  n'attend, il contrôle ensuite les index que les migrations demandent et que `Apply Supabase Migrations`
  construit hors transaction : `node scripts/apply-supabase-concurrent-index-operations.mjs --check` lit le
  catalogue, sans rien écrire, et échoue si un index attendu est absent, invalide, encore en construction ou
  d'une autre définition. La liste des index est celle du script qui les construit. Tout est en place : le
  travail `advance` fait avancer `production` sur ce commit.
- Si une migration attend, `pending` est rouge : le journal et l'annotation `Pending Supabase migrations`
  listent les fichiers en attente, et GitHub envoie un e-mail de workflow en échec. `production` reste sur
  le commit précédent. Le propriétaire lance `Apply Supabase Migrations` comme avant ; son dernier travail,
  `release`, fait avancer `production` sur le commit appliqué. Un rouge peut aussi signaler un historique
  incohérent (« Migration history integrity checks failed ») ou une base injoignable après les reprises du
  script : le journal le précise.
- Si un index manque, `pending` est rouge (annotation « Index manquants ou illisibles ») et le journal le nomme.
  C'est le cas quand sa construction a échoué dans `Apply Supabase Migrations` : l'historique des migrations est
  alors complet, et ce contrôle est le seul à le voir. Relancer `Apply Supabase Migrations`, même sans
  migration en attente : il supprime l'index invalide, le reconstruit, puis son travail `release` fait avancer
  `production`. Lancé pendant une construction, il attend la fin de l'exécution en cours. Si le même index échoue
  encore, ou si le journal dit « unexpected definition », « operation row is missing » ou « Allowlist mismatch » :
  au développeur. Le détail (code, contexte) est dans le journal de l'étape « Apply reviewed concurrent index
  operations » ; `last_error` de `app_private.concurrent_index_operations` ne garde que la phrase d'erreur.
- `Apply Supabase Migrations` ne déclenche pas `Release Production` : `release` avance la branche lui-même, après
  la construction des index, et un push sur `production` ne lance aucun des deux workflows. Ils ne peuvent
  donc pas se relancer l'un l'autre.
- **Le passage quotidien**, que GitHub lance souvent avec plusieurs heures de retard sur l'heure prévue,
  part du dernier commit de `main`. Il est rouge tant qu'une migration attend ou qu'un index manque, même sans
  nouveau `push`, et il fait avancer `production` si elle est en retard (fusion automatique de Dependabot, exécution annulée ou
  échouée). Si `production` contient déjà ce commit, `advance` est vert sans rien pousser (« already
  contains … : nothing to do »).
- Comme l'état de la base est lu à chaque commit, un commit sans migration fusionné après une migration
  en attente attend lui aussi. Un commit sans migration part dès la fusion si rien n'attend : il n'attend
  pas la fin de la CI de `main`, comme avant.
- Avance rapide seulement (`scripts/advance-production-branch.mjs`) : jamais de push forcé, jamais de
  retour en arrière. Le commit doit être sur `main` (la tête de `main` ou un de ses ancêtres). Un commit
  qui n'est pas sur `main`, ou qui ne descend pas de `production`, fait échouer le travail sans toucher à
  la branche. Si la branche a bougé entre la lecture et le push, le script la relit et réussit si elle
  contient déjà le commit. Au premier passage, il crée la branche sur le commit et l'écrit dans le journal.
  Vercel ne déploie rien à cette création (aucun nouveau commit), seulement quand la branche avance.
- Les travaux qui écrivent (`advance`, `release`) n'ont ni secret ni environnement : seulement le jeton
  du workflow (`GITHUB_TOKEN`), avec le droit `contents: write`. Aucun secret nouveau, aucun accès de
  Vercel à la base. L'application des migrations reste manuelle.
- `pending` n'est pas un contrôle de CI : `scripts/check-commit-ci-green.mjs` n'exige que les travaux de
  `ci.yml`. Rouge, il n'empêche pas `Apply Supabase Migrations` de partir.

**Relancer à la main** (Actions, `Release Production`, **Run workflow** sur `main` : le workflow relit
la base et publie le dernier commit de `main`), pour ne pas attendre le passage quotidien :

- quand `pending` a échoué parce que l'historique n'a pas pu être lu (base injoignable, après les
  reprises du script) : la branche n'avance pas, on bloque plutôt que de laisser passer ;
- quand `Apply Supabase Migrations` a appliqué les migrations mais que son travail `apply` a échoué
  ensuite (planificateur de santé, dérive de schéma) : `release` ne part pas. Si c'est la construction d'un
  index qui a échoué, relancer plutôt `Apply Supabase Migrations` ;
- quand un commit a été poussé sur `main` pendant l'application : son `pending` a pu lire la migration
  encore en attente.

Deux exécutions rapprochées (deux `push`, ou un `push` et le passage quotidien) : GitHub peut remplacer
une exécution encore en file par la suivante (état « cancelled ») ; la suivante publie le dernier commit de
`main`, qui contient le premier.

**Activation.** Faite le 19/12/2026 :

1. **Vérifier le mécanisme** : fait (« État actuel » en tête de cette section) : branche créée, avance
   sur une modification de `.github/workflows/` acceptée avec le jeton du workflow, déploiement d'aperçu
   de la branche `production` construit par Vercel.
2. **GitHub, protéger la branche** : pas retenu pour l'instant, décision du propriétaire. L'option reste
   ouverte : Settings, Rules, Rulesets, New branch ruleset, cible `production`, cocher « Restrict
   deletions » et « Block force pushes ». Qui peut mettre à jour la branche se décide alors, selon
   l'identité qui pousse.
3. **Vercel, changer la branche de production** de `main` à `production` : fait par l'API de Vercel
   (`PATCH /v9/projects/<projet>/branch`, corps `{"branch":"production"}`). Le même appel avec `main`
   annule (retirer d'abord la clé de `vercel.json`, « Coût des builds » plus bas). Le chemin du menu dans
   le tableau de bord n'a pas été relevé.
4. **Tester** par une petite fusion sans migration : fait (« État actuel ») : `Release Production` vert,
   `production` sur le nouveau commit, et le déploiement de production de Vercel construit depuis
   `production`.

Ne jamais pousser à la main sur `production` (une seule exception, de dépannage :
`runbooks/retour-arriere.md`) : un commit qui n'est pas sur `main` empêcherait toutes les avances suivantes
(elles exigent de descendre de `production`).

**Coût des builds.** Après l'activation, chaque commit était construit deux fois : en aperçu depuis
`main`, puis en production depuis `production`. `vercel.json` coupe donc les déploiements de `main` :
`"main": false` dans `git.deploymentEnabled`, à côté de `claude/**` et `dependabot/**`. Chaque commit
n'est plus construit qu'une fois, depuis `production`. **Pour revenir à `main` dans Vercel, retirer
d'abord cette clé** : sinon Vercel ne construit plus rien depuis sa branche de production, et plus rien
n'est mis en ligne.

**Ce que ce mécanisme ne couvre pas.**

- **Le pipeline de collecte** : les workflows Python (`data-pipeline.yml` et les autres) exécutent `main`
  sans attendre les migrations.
- **La fenêtre « nouveau SQL, ancien code »** : entre la fin de l'application et le déploiement de
  `production`, l'ancien code tourne quelques minutes sur la nouvelle base. La règle 8 de
  `supabase/README.md` (migration compatible avec le code en ligne, changement qui casse l'ancien code en
  deux PR) reste nécessaire.
- **Les retours arrière** : un Instant Rollback ou un Redeploy vers un code plus ancien qu'une migration
  destructive n'est pas protégé (`runbooks/retour-arriere.md`).
- **Une migration en attente qui ne peut pas être appliquée** : le site reste sur le dernier commit
  publié, correctifs fusionnés ensuite compris. Pour publier quand même, annuler sur `main` (revert) la PR
  qui apporte la migration : plus rien n'attend, `Release Production` publie le commit d'annulation et ce
  qui le précède sur `main`. Seulement pour une migration pas encore appliquée (procédure :
  `runbooks/retour-arriere.md`).
- **Les fusions automatiques de Dependabot** : `dependabot-auto-merge.yml` active la fusion automatique
  avec le jeton de GitHub Actions (`gh pr merge --auto`). La fusion qui en résulte ne déclenche aucun
  workflow `push` (constaté sur une fusion automatique passée : ni CI ni CodeQL sur son commit).
  `Release Production` ne part donc pas à la fusion : son passage quotidien rattrape le retard de
  `production`, et le lancement manuel reste possible pour ne pas l'attendre. Sans CI sur ce commit,
  `Apply Supabase Migrations` refuse de partir (« Pas de CI sur la tête de `main` », plus haut).
- **Ce que `pending` ne lit pas** : il compare les fichiers `supabase/migrations/*.sql` avec l'historique, et les
  index de la liste de `scripts/apply-supabase-concurrent-index-operations.mjs` avec le catalogue. Il ne voit ni
  un index créé dans une migration puis abîmé, ni la configuration d'authentification (workflow manuel
  `apply-supabase-auth-config.yml`), ni le planificateur de santé (`npm run ops:health-scheduler:configure`, étape d'`Apply Supabase Migrations`).
- **Relancer le seul travail `advance`** d'une ancienne exécution réutilise son `pending` vert, qui peut
  être devenu faux (après une restauration de la base, par exemple). Relancer l'exécution entière
  (« Re-run all jobs ») ou lancer `Release Production` à la main.
- **Les variables Vercel** : tout changement demande toujours un Redeploy ; ce mécanisme ne déclenche
  rien sur un changement de variable.

## 3. Setup Supabase

Le schéma de la base (vues `public.v_auction_sales_app_preview` et `public.v_auction_sales_app`, tables
`public.user_favorites` et `public.user_alerts`, RLS, droits, index et fonctions) vient **uniquement** de
[`supabase/migrations/`](../supabase/migrations/), rejouées dans l'ordre.

### Base locale (développement et tests)

Prérequis : **Docker** démarré. Depuis la racine du dépôt :

```bash
npx supabase@2.110.0 start
npx supabase@2.110.0 db reset --local --no-seed
```

`start` lance Postgres, l'API et Auth en local ; `db reset --local --no-seed` rejoue toutes les migrations
depuis zéro (même commande que la CI). `npx supabase@2.110.0 status` affiche l'URL de l'API, les clés et
l'URL Postgres à mettre dans `.env.local`. Toujours `--local` : ne jamais lancer `db reset` sans lui ni avec
`--linked`, qui viserait la production. Ensuite : `npm run check:schema-drift`, et `npm run db:types` si le
schéma a changé. `npx supabase@2.110.0 stop` arrête la base.

### Base distante (production)

Un projet Supabase hébergé reçoit son schéma **uniquement** par le workflow GitHub **« Apply Supabase
Migrations »** (Actions, depuis `main`, `confirm_target` = `production`), une fois la CI verte : voir la
section « Workflow `Apply Supabase Migrations` : ordre de publication et diagnostic » plus haut. Ne pas appliquer de migration à la main
(`npm run db:migrate`, `npm run release:prepare`, SQL editor) depuis un poste de développement.

### Configuration Auth (Supabase Dashboard → Authentication → URL configuration)

- **Site URL** : URL prod Vercel (ex: `https://enchères-immo.vercel.app`)
- **Redirect URLs** :
  - `http://localhost:3000/**`
  - `https://<your-domain>.vercel.app/**`
  - (et le cas échéant le domaine custom)

Pour la V1 : auth par **email + mot de passe**. La confirmation par email
peut être désactivée dans Auth → Providers → Email pour accélérer les tests.

### Garde-fous du build de production

Quand `VERCEL_ENV=production`, `npm run build` (script `scripts/verify-required-env.mjs`)
échoue si l'un de ces points manque :

- une variable `NEXT_PUBLIC_LEGAL_*` requise (sinon le site afficherait « À renseigner avant
  commercialisation ») ;
- `ADMIN_MFA_REQUIRED=true` ;
- une origine canonique explicite (`SITE_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` ou
  `APP_URL`) : `VERCEL_URL` change à chaque déploiement et ne compte pas ;
- une clé Stripe du mode réel : le build échoue si `STRIPE_SECRET_KEY` est posée sans être une clé
  `sk_live_…` ou `rk_live_…` (une clé de test ferait obtenir l'offre Analyse avec la carte de test de
  Stripe ; une clé de forme inconnue est refusée aussi) ;
- `CRON_SECRET`, et `SUPABASE_SERVICE_ROLE_KEY` ou `SUPABASE_SECRET_KEY` : sans eux, le site se
  construirait mais refuserait toutes les tâches planifiées, ou n'atteindrait pas la base. Seul le nom de la
  variable absente est affiché. Un build de prévisualisation ou de la CI ne les exige pas.

**Échappatoire.** Tant que les valeurs ne sont pas fournies, `ALLOW_INCOMPLETE_LAUNCH_CONFIG=true`
(variable Vercel, environnement Production) transforme les erreurs sur les mentions légales et
`ADMIN_MFA_REQUIRED` en avertissements encadrés de `!!!` dans le journal de build. Le déploiement
passe, mais il n'est **pas conforme** : mentions légales absentes ou administration sans second
facteur. Retirer la variable dès que les valeurs sont renseignées, puis redéployer. Seule la
valeur exacte `true` est prise en compte. L'origine canonique n'est jamais contournable : sans
elle, les adresses canoniques, `robots.txt` et le sitemap de production pointeraient vers
`localhost`. Une clé Stripe qui n'est pas du mode réel non plus : c'est une valeur fausse, pas une valeur manquante. Un secret du serveur absent non plus.

`npm run env:check:prod` n'accepte plus `VERCEL_URL` comme origine canonique.

### Indexation et référencement

#### Interrupteur `SEO_INDEXING_ENABLED`

Le site est **fermé aux moteurs de recherche par défaut**. Il ne s'ouvre que si la variable
`SEO_INDEXING_ENABLED` vaut exactement `true` (espaces autour ignorés ; `TRUE`, `1`, `yes`,
vide ou absente ferment).

| État                                    | `X-Robots-Tag`                             | `robots.txt`                                                   |
| --------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Fermé (variable absente ou ≠ `true`)    | `noindex, nofollow` (pages, API, sitemaps) | `Allow: /` + zones privées en `Disallow`, **aucun** `Sitemap:` |
| Ouvert (`true`, déploiement production) | aucun                                      | idem + les `Sitemap:` (pages, ressources, fiches)              |
| Aperçu ou développement Vercel          | `noindex, nofollow` (pages, API, sitemaps) | `Disallow: /`, aucun `Sitemap:` (même avec `true`)             |

- **Pourquoi `noindex` en en-tête plutôt que `Disallow: /`.** Un robot qui n'a pas le droit de
  charger une page ne lit jamais son `noindex` : une adresse déjà connue (lien externe, passage
  antérieur) peut rester listée sans extrait. Garder `Allow: /` laisse le robot lire l'en-tête et
  retirer l'adresse. L'aperçu Vercel garde `Disallow: /` (aucune adresse n'y est à retirer).
- **Lecture à l'exécution.** L'en-tête est posé par `src/proxy.ts` et `robots.txt` est généré à
  chaque requête : ni l'un ni l'autre n'est figé dans le build. (L'ancien en-tête de
  `next.config.ts`, calculé au build, aurait suivi un build promu d'un environnement à l'autre.)
  La variable reste celle du **déploiement** : Vercel n'applique un changement de variable qu'à un
  nouveau déploiement (Redeploy), et un déploiement restauré (rollback, promotion) garde les
  variables avec lesquelles il a été créé.
- **Absente en production = fermé.** Un déploiement de production sans `SEO_INDEXING_ENABLED`
  envoie `noindex, nofollow` et un `robots.txt` sans sitemap. Rien ne s'indexe par oubli.
- **Limite.** Le proxy ne passe pas sur les fichiers statiques (`/_next/static`, `/media/`,
  `/brand/`, icônes), sur `robots.txt` ni sur l'optimiseur d'images `/_next/image` : ces réponses
  n'ont **pas** l'en-tête, donc « partout » du tableau ci-dessus s'entend « sur les pages, les
  routes d'API et les sitemaps » (`/sitemap.xml`, `/ressources/sitemap.xml`,
  `/sales/sitemap/N.xml`). `/_next/image` est exclu volontairement : Next.js recommande de ne pas
  y exécuter le proxy, qui tournerait à chaque variante d'image uniquement pour poser cet en-tête.
  Conséquence : tant que l'indexation est fermée, une image de fiche reste techniquement
  indexable par un moteur d'images, même si la page qui l'affiche est en `noindex`. Si cet écart
  devient gênant, il faudra poser l'en-tête sur ces chemins par `headers()` dans `next.config.ts`
  (valeur figée au build, donc à réserver à un déploiement dont l'état d'indexation est connu).
- **Test de fumée.** `scripts/check-production-smoke.mjs` lit la même variable
  `SEO_INDEXING_ENABLED` pour savoir quel état vérifier. La variable de **dépôt GitHub** du même
  nom (Settings → Secrets and variables → Actions → Variables) doit donc suivre celle de Vercel.
  Depuis l'ouverture du 15/10/2026, le workflow « Production smoke » attend un site **ouvert**
  quand cette variable est absente : pour refermer l'indexation, poser `false` côté GitHub en même
  temps que Vercel.
- **Test de fumée du catalogue.** Quel que soit l'état de l'indexation, le script vérifie aussi :
  deux requêtes successives sur `/sales` (la seconde en `x-vercel-cache: HIT`, sans `Set-Cookie` ni
  `Vary`, des liens `/sales/<uuid>` dans le HTML), `/sales/defaut` en `noindex`, au moins 20 liens de
  fiches dans le HTML de `/sales?page=2`, un `cache-control` public sur `/api/catalogue/preview`, et
  (indexation ouverte) aucun sitemap qui liste `/sales/defaut`. Une alerte ici veut dire que le cache de
  `/sales` ne sert plus (cookie, `Vary`, rendu dynamique) ou que la page paginée a perdu ses annonces.
  Voir `docs/runbooks/catalogue-visibility-projection.md`.

#### Les sitemaps

`robots.txt` (quand l'indexation est ouverte) liste tous les sitemaps. Next.js ne génère pas
d'index de sitemaps : ce sont des fichiers séparés, soumis chacun à Search Console.

| Fichier                         | Contenu                                                              | Source                          |
| ------------------------------- | -------------------------------------------------------------------- | ------------------------------- |
| `/sitemap.xml`                  | Pages (accueil, catalogue, offres, guide, tribunaux, pages légales…) | `src/app/sitemap.ts`            |
| `/ressources/sitemap.xml`       | Articles du blog, `lastmod` = `updatedAt`, sinon `publishedAt`       | `src/app/ressources/sitemap.ts` |
| `/tribunaux/sitemap.xml`        | Anciennes adresses de tribunaux, temporaire (retrait le 31/03/2027)  | `src/app/tribunaux/sitemap.ts`  |
| `/sales/sitemap/0.xml`, `1.xml` | Fiches de ventes publiques **et indexables**, 5 000 URL par fichier  | `src/app/sales/sitemap.ts`      |

- **Fiches minces exclues.** La fonction SQL `app_private.is_indexable_public_sale` (migration
  `20261025120000_indexable_public_sale_predicate.sql`) écarte du sitemap les fiches sans ville,
  sans date exploitable, sans type précis (sauf fiche documentée) ou sans surface ni mise à prix.
  La même fonction décide du `noindex, follow` de la page via `get_public_sale_indexability`.
  **Appliquer cette migration avant l'ouverture** : sans elle, le sitemap liste toutes les ventes
  visibles et la page retombe sur la copie TypeScript du prédicat (`isIndexablePublicSale`).
- **`lastmod` des fiches.** C'est `auction_sales.updated_at`, que le pipeline réécrit à **chaque
  passage** (`src/storage/supabase_client.py`, `row["updated_at"] = now`), même quand la vente n'a
  pas changé : la date reflète le dernier passage, pas un changement de contenu. Google ignore un
  `lastmod` qu'il juge inexact. Piste : une colonne `content_changed_at`, mise à jour par le
  pipeline seulement quand la mise à prix, la date, le statut, les photos ou les pièces changent,
  puis lue par `list_public_sale_sitemap_entries`. Non faite (elle touche l'écriture du pipeline
  et la table `auction_sales` et ses triggers). À défaut, retirer `lastModified` de
  `src/app/sales/sitemap.ts` est préférable à une date trompeuse.

#### Jour d'ouverture

À faire dans cet ordre, une fois la décision d'ouvrir prise (société créée, mentions légales
renseignées, données relues).

1. **Migrations.** `20261025120000_indexable_public_sale_predicate.sql` est appliquée en
   production (par le propriétaire, jamais par un agent).
2. **Redirections de domaine.** Vérifier que les variantes renvoient en **301** (ou 308,
   permanent) vers l'origine canonique, sans chaîne : `www.immojudis.com`, `immojudis.fr`,
   `www.immojudis.fr`. Depuis un poste :
   `curl -sI https://www.immojudis.com/sales | grep -iE "^(HTTP|location)"` (idem pour les autres) ;
   `location` doit être `https://immojudis.com/sales`. Réglage : Vercel → Project → Domains →
   la variante → « Redirect to » le domaine canonique, code permanent.
3. **Origine canonique.** `SITE_URL=https://immojudis.com` (Production). Contrôle :
   `npm run env:check:prod`.
4. **Ouvrir l'indexation.**
   - Vercel → Environment Variables → `SEO_INDEXING_ENABLED=true`, environnement **Production**
     uniquement, puis Redeploy.
   - GitHub → Settings → Secrets and variables → Actions → Variables → `SEO_INDEXING_ENABLED=true`
     (facultatif depuis le 15/10/2026 : sans variable, le test de fumée attend déjà un site ouvert).
   - Lancer à la main le workflow « Production smoke » (Actions → Run workflow) : il doit passer
     avec l'état « ouvert ».
   - À la main : `curl -s https://immojudis.com/robots.txt` doit contenir les trois sortes de
     `Sitemap:` et aucun `Disallow: /` ; `curl -sI https://immojudis.com/ | grep -i x-robots-tag`
     ne doit rien afficher.
5. **Google Search Console.** Créer une propriété **Domaine** `immojudis.com` (vérification par un
   enregistrement DNS TXT chez le gestionnaire du domaine : elle couvre `www`, `http` et tous les
   sous-domaines). Puis Sitemaps → ajouter `sitemap.xml`, `ressources/sitemap.xml` et chaque
   `sales/sitemap/N.xml` (le nombre de fichiers est celui de `robots.txt`). Inspecter ensuite
   l'accueil, une fiche et un article (« Tester l'URL en direct », puis « Demander une indexation »
   pour l'accueil).
6. **Bing Webmaster Tools.** Importer la propriété depuis Search Console (ou la vérifier par DNS),
   puis soumettre les mêmes sitemaps. Bing alimente aussi plusieurs moteurs tiers.
7. **Suivi.** Rapport « Pages » de Search Console : « Exclue par la balise noindex » doit
   correspondre aux fiches minces et à `/login` ; surveiller « Explorée, actuellement non
   indexée » sur les fiches. Reprendre le décompte des fiches listées dans les sitemaps (somme
   des URL de `sales/sitemap/N.xml`) après chaque évolution du prédicat.

**Retour arrière.** Poser `SEO_INDEXING_ENABLED=false` (ou supprimer la variable), Redeploy : le
`noindex` repart sur toutes les réponses et `robots.txt` retire les sitemaps. Pour retirer vite
des adresses déjà indexées : Search Console → Suppressions, en plus du `noindex`.

#### IndexNow (`INDEXNOW_KEY`)

IndexNow prévient Bing, et les moteurs qui partagent son flux, qu'une fiche de vente a été ajoutée,
modifiée ou retirée, sans attendre leur passage. ChatGPT et Copilot s'appuient en partie sur l'index de
Bing.

- **Envoi** : à chaque appel de `POST /api/pipeline/revalidate-sale`, après la réponse, les adresses
  `/sales/<id>` annoncées par le pipeline partent en une requête vers `api.indexnow.org`
  (`src/lib/indexnow.ts`). Un refus ou une panne est journalisé (`scope: "indexnow"`) et n'échoue jamais
  l'appel.
- **Clé** : une chaîne de 8 à 128 caractères parmi a-z, A-Z, 0-9 et `-` (par exemple
  `openssl rand -hex 16`), à poser dans `INDEXNOW_KEY` (Production), puis redéployer. Elle n'est pas un
  secret : le site la publie à `/indexnow-key.txt`, ce qui prouve aux moteurs que l'envoi vient du
  propriétaire du site.
- **Fermé par défaut** : sans clé, ou tant que `SEO_INDEXING_ENABLED` ne vaut pas `true`, ou sur un aperçu
  Vercel, rien n'est envoyé et `/indexnow-key.txt` répond 404.
- **Vérifier** : `/indexnow-key.txt` affiche la clé ; après un passage du pipeline, les journaux Vercel
  portent une ligne `{"scope":"indexnow","event":"submitted",…}`. Le suivi côté Bing se lit dans Bing
  Webmaster Tools (rubrique IndexNow), une fois le site déclaré (import depuis Google Search Console
  possible).

### Pages publiques de prix d'adjudication

Drapeaux d'environnement **fermés par défaut**, lus à chaque rendu, qui ne s'ouvrent que si la
valeur est exactement la chaîne `true` (pas d'espaces, `TRUE`, `1` ou `yes`).

| Drapeau                                 | Défaut | Effet quand il vaut `true`                                                                                                                                                                                                                           |
| --------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ADJUDICATION_PRICES_ENABLED`    | éteint | Ouvre `/prix-encheres-immobilieres` (prix final médian rapporté à la mise à prix, part adjugée au-dessus de la mise, ventilation par type de bien, méthode). Éteint : réponse 404, `noindex`, absente de `sitemap.xml`. Aucun lien du site n'y mène. |
| `ADJUDICATION_PRICE_STATISTICS_ENABLED` | éteint | Existant ; **doit aussi valoir `true`** : c'est l'interrupteur d'arrêt des statistiques de prix. Le couper ferme cette page publique en même temps que les statistiques réservées à l'offre Analyse.                                                 |

La page ne sert que des agrégats nationaux déjà publiés par
`published_adjudication_price_statistics` (jamais une vente, une adresse, un nom ni le détail d'un
tribunal) et masque toute cellule de moins de 10 prix. Aucune migration n'est nécessaire.

**Conditions pour allumer `PUBLIC_ADJUDICATION_PRICES_ENABLED`, toutes deux requises** :

1. l'**accord écrit de Licitor** (source des prix d'adjudication) est obtenu : l'accord téléphonique
   décrit dans `docs/model-card-tribunal-statistics.md` ne suffit pas pour une publication en
   accès libre ;
2. la **relecture juridique-rgpd** (droit des bases de données, RGPD) est faite.

Ensuite : poser la variable en **Production**, Redeploy, vérifier que la page répond 200 et
apparaît dans `sitemap.xml`. L'indexation par les moteurs dépend en plus de
`SEO_INDEXING_ENABLED` (voir plus haut). **Retour arrière** : supprimer la variable (ou la passer à
`false`) et redéployer ; la page redevient 404.

Pages de « résultat » des ventes passées (`PUBLIC_PAST_SALE_PAGES_ENABLED`,
`PUBLIC_PAST_SALE_PAGES_INDEXABLE`) : **pas implémentées**. Les données publiables n'existent plus
après la purge du catalogue (analyse du 15/10/2026) ; ces drapeaux n'existent donc pas encore.

## 4. Build

```bash
npm run build      # build production
npm run preview    # smoke test du build
```

## 5. Déploiement Vercel

Le projet cible Vercel. Pour déployer :

1. Importer le repo dans Vercel.
2. Framework preset : **Next.js**.
3. Build command : `npm run build`.
4. Output directory : laisser la valeur auto générée par Next.js/Vercel.
5. Régler la branche de production du projet sur `production`, par l'appel d'API décrit dans « Mise en
   ligne par la branche `production` » plus haut. `vercel.json` coupe les constructions de `main` : un
   projet resté sur `main` ne publierait rien.
6. Renseigner les variables Supabase publiques et `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` dans Project Settings → Environment Variables.
7. Donner le rôle admin via Supabase Auth `app_metadata.role = admin`.
8. Deploy.

> Note : le projet est configuré en Next.js App Router. Les anciennes variables
> `VITE_*` restent lues par compatibilité, puis exposées côté Next via les
> équivalents `NEXT_PUBLIC_*` quand nécessaire.

## 6. Tests d'acceptation

- `/` affiche les stats (depuis Supabase)
- `/sales` liste les annonces, filtres modifient l'URL
- `/sales/:id` affiche le détail + documents
- Les données utilisateur restent isolées par compte via RLS.
