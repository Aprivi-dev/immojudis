# Immojudis

[![CI](https://github.com/Aprivi-dev/immojudis/actions/workflows/ci.yml/badge.svg)](https://github.com/Aprivi-dev/immojudis/actions/workflows/ci.yml)

Plateforme d'exploration des **ventes immobilières aux enchères judiciaires** en
France. L'application aide l'investisseur à décider **jusqu'à combien
enchérir** : pour chaque bien, un assistant calcule une mise plafond à partir du
marché local (DVF), des frais, des travaux et d'une marge de sécurité, avec la
localisation Mapbox et les documents officiels.

Le dépôt réunit deux briques :

| Brique                  | Dossier                                                       | Stack                         | Rôle                                                |
| ----------------------- | ------------------------------------------------------------- | ----------------------------- | --------------------------------------------------- |
| **Application web**     | racine (`src/`)                                               | Next.js App Router · React 19 | Front + API serveur consommés par l'investisseur    |
| **Pipeline de données** | [`services/data-pipeline/`](services/data-pipeline/README.md) | Python 3.12                   | Scraping → normalisation → déduplication → Supabase |

---

## Stack technique (web)

- **Framework** : [Next.js App Router](https://nextjs.org/docs/app) (SSR, routes serveur et API routes)
- **UI** : React 19, **Tailwind CSS v4**, composants [shadcn/ui](https://ui.shadcn.com) (Radix UI)
- **Routing / data** : App Router Next.js + adaptateur de compatibilité pour les anciennes routes + TanStack Query
- **Backend** : [Supabase](https://supabase.com) (Postgres, Auth, RLS)
- **Cartographie** : Mapbox GL JS + Mapbox Static Images, avec fallback OSM legacy
- **Formulaires / validation** : formulaires natifs + Zod
- **Langage** : TypeScript strict
- **Hébergement** : Vercel

## Prérequis

- **Node 24** (`>=24.15.0 <25`, voir [`.nvmrc`](.nvmrc) — `nvm use`) et **npm 11** (`>=11.18.0 <12`) :
  `.npmrc` active `engine-strict=true`, donc `npm install` / `npm ci` refusent une autre version de Node.
  Le npm livré avec Node peut être plus ancien : `npm install --global npm@11.18.0` (version épinglée par la CI
  et par `vercel.json`). `npm run check:versions` vérifie que `.nvmrc`, `.node-version`, `engines`, la CI,
  `vercel.json` et l'image Playwright de la CI concordent.
- Un projet **Supabase** (URL + clé publishable) pour l'application, **ou** une base locale jetable
  (voir « Base de données locale ») : elle demande **Docker** (Docker Desktop ou un démon Docker).

## Démarrage rapide

```bash
npm install
cp .env.example .env.local      # puis renseigner les variables (voir ci-dessous)
npm run dev                     # http://localhost:3000
```

`npm run dev:ready` est une alternative qui attend que Next.js **et** les routes SSR
répondent réellement avant d'afficher l'URL. Pour préchauffer une annonce :

```bash
npm run dev:ready -- --warm-path /sales/<uuid>
```

## Variables d'environnement

Le circuit commun de lecture est [`src/lib/env.ts`](src/lib/env.ts) (validé par zod : valeurs nettoyées, une
valeur vide vaut « non définie »), mais plusieurs modules lisent encore `process.env` directement. La liste des
variables facultatives, de leurs valeurs par défaut et des constantes qui n'en sont pas (pépites, inondation,
loyers, essai) est dans [`docs/reference/variables-environnement.md`](docs/reference/variables-environnement.md).

| Variable                               | Requis | Description                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------- | :----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             |   ✅   | **Nom canonique.** URL du projet Supabase (`https://xxx.supabase.co`)                                                                                                                                                                                                                                                                                                |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |   ✅   | **Nom canonique.** Clé `anon` / publishable (publique, côté client). Repli historique : `NEXT_PUBLIC_SUPABASE_ANON_KEY`                                                                                                                                                                                                                                              |
| `SUPABASE_SECRET_KEY`                  |   ✅   | Clé serveur Supabase pour les API routes, ou `SUPABASE_SERVICE_ROLE_KEY` sur les projets legacy                                                                                                                                                                                                                                                                      |
| `SUPABASE_DB_URL`                      |   ✅   | URL Postgres directe pour les migrations. Replis acceptés : `POSTGRES_URL_NON_POOLING`, `POSTGRES_URL`                                                                                                                                                                                                                                                               |
| `CRON_SECRET`                          |   ✅   | Secret des routes Vercel Cron et de `POST /api/pipeline/revalidate-sale` (invalidation du cache d'une fiche par le pipeline)                                                                                                                                                                                                                                         |
| `SITE_URL`                             |   ✅   | **Nom canonique.** Origine canonique publique (`https://immojudis.com`). Replis : `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `APP_URL`. `VERCEL_URL` n'est plus acceptée seule en production (garde-fou de build)                                                                                                                                                |
| `RESEND_API_KEY`                       |   ✅   | Clé serveur Resend pour envoyer les alertes email consenties et les emails aux avocats référencés                                                                                                                                                                                                                                                                    |
| `ALERT_EMAIL_FROM`                     |   ✅   | Expéditeur vérifié Resend, par exemple `Immojudis <alertes@immojudis.com>`                                                                                                                                                                                                                                                                                           |
| `NOREPLY_EMAIL_FROM`                   |   ❌   | Expéditeur « ne pas répondre » des emails automatiques (alertes, récapitulatif, rappels, résultats, fin d'essai, ouverture de l'offre), par exemple `Immojudis <ne-pas-repondre@immojudis.com>` ; ces emails n'ont aucun Reply-To et portent la mention « Message automatique, merci de ne pas y répondre ». Absent : l'expéditeur d'`ALERT_EMAIL_FROM` est conservé |
| `TRANSACTIONAL_EMAIL_FROM`             |   ❌   | Expéditeur des messages qui acceptent une réponse (paiement, résiliation, confirmation de commande, mise en relation avec un avocat), par exemple `Immojudis <contact@immojudis.com>` ; ils gardent le Reply-To `EMAIL_REPLY_TO` ou `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`. Absent : `ALERT_EMAIL_FROM`                                                                   |
| `NEXT_PUBLIC_LEGAL_*`                  |   ✅   | Mentions légales : `ENTITY_NAME`, `ENTITY_FORM`, `ENTITY_ADDRESS`, `REGISTRATION`, `PUBLICATION_DIRECTOR`, `CONTACT_EMAIL`, `CONTACT_PHONE`, `MEDIATOR_NAME`, `MEDIATOR_ADDRESS`, `MEDIATOR_WEBSITE`. Le build de production échoue si l'une manque                                                                                                                  |
| `ADMIN_MFA_REQUIRED`                   |   ✅   | Doit valoir `true` en production (second facteur obligatoire pour l'administration). Le build de production échoue sinon                                                                                                                                                                                                                                             |
| `ALLOW_INCOMPLETE_LAUNCH_CONFIG`       |   ➖   | **Échappatoire temporaire.** `true` transforme en avertissements très visibles les erreurs du build de production sur les mentions légales et `ADMIN_MFA_REQUIRED` (jamais l'absence d'origine canonique, toujours bloquante). Le déploiement n'est alors pas conforme : à retirer dès que les valeurs sont fournies                                                 |
| `EMAIL_UNSUBSCRIBE_SECRET`             |   ➖   | Secret de signature des liens de désinscription. Repli, dans l'ordre : `SUPABASE_SERVICE_ROLE_KEY`, puis `SUPABASE_SECRET_KEY` (ne pas changer la clé retenue : cela invaliderait les liens déjà envoyés)                                                                                                                                                            |
| `SALE_REMINDERS_MODE`                  |   ➖   | Rappels d'audience (J-7, J-1) et avertissements graves par email : `off` (défaut, rien n'est envoyé), `internal` (administrateurs seulement, pour mesurer les fausses alertes) ou `on`. Voir `docs/operations/planification.md`                                                                                                                                      |
| `WEEKLY_DIGEST_MODE`                   |   ➖   | Récapitulatif hebdomadaire « Ma semaine » par email : `off` (défaut), `internal` (administrateurs seulement) ou `on`. À n'ouvrir qu'après mise à jour de la politique de confidentialité et du registre                                                                                                                                                              |
| `SALE_RESULTS_MODE`                    |   ➖   | Alerte de résultat ou de remise en vente d'une vente suivie par email (jamais de prix) : `off` (défaut), `internal` ou `on`. Mêmes conditions d'ouverture que `WEEKLY_DIGEST_MODE`                                                                                                                                                                                   |
| `MARKETING_EMAILS_MODE`                |   ➖   | Consentement aux emails de nouveautés et d'offres (aucun email de ce type n'existe encore) : `off` (défaut, la case n'est proposée nulle part et le serveur refuse le consentement), `internal` (administrateurs seulement) ou `on`. Le retrait reste toujours possible                                                                                              |
| `TRIAL_END_EMAIL_MODE`                 |   ➖   | Email unique de fin d'essai gratuit (J+5, sans pression, lien de désinscription) : `off` (défaut), `internal` (exemple « [Test interne] » aux administrateurs seulement) ou `on`. À n'ouvrir qu'après relecture du texte par `juridique-rgpd`                                                                                                                        |
| `ONBOARDING_EMAIL_MODE`                |   ➖   | Email unique de prise en main, le lendemain de l'inscription (déblocage compris dans le compte gratuit, aucun élément commercial, lien d'opposition) : `off` (défaut), `internal` (exemple « [Test interne] » aux administrateurs seulement) ou `on`. Voir `docs/operations/planification.md`                                                                        |
| `SALE_COMPLETION_EMAIL_MODE`           |   ➖   | Email « vente débloquée complétée » (type d'information arrivé, jamais sa valeur ; un par jour au plus ; lien d'arrêt) et ligne « Complété le… » de la fiche : `off` (défaut), `internal` (exemple « [Test interne] » aux administrateurs seulement) ou `on`. Voir `docs/operations/planification.md`                                                                |
| `REPLIES_REVIEW_DIGEST_MODE`           |   ➖   | Résumé quotidien « N réponses à relire » (réponses de l'agent en relecture, messages sans dossier ouvert) envoyé à `OPERATIONS_ALERT_EMAIL_TO` : `off` (défaut), `preview` (nombres dans le compte rendu du passage, aucun email) ou `on`                                                                                                                            |
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`      |   ➖   | Token public Mapbox utilisé par Mapbox GL JS et les mini-cartes statiques.                                                                                                                                                                                                                                                                                           |
| `NEXT_PUBLIC_MAPBOX_STYLE`             |   ➖   | Style Mapbox, par exemple `mapbox/streets-v12` ou `mapbox://styles/<user>/<style>`.                                                                                                                                                                                                                                                                                  |
| `GITHUB_SCROLL_TOKEN`                  |   ➖   | PAT GitHub fine-grained pour déclencher le workflow `data-pipeline.yml` depuis `/admin`.                                                                                                                                                                                                                                                                             |
| `OPERATIONS_ALERT_WEBHOOK_URL`         |   ➖   | Webhook HTTPS externe prioritaire pour les incidents opérationnels.                                                                                                                                                                                                                                                                                                  |

> Les variables `NEXT_PUBLIC_*` sont **inlinées au moment du build** (et les `VITE_SUPABASE_*`
> encore présentes y sont recopiées par `next.config.ts`). En production (Vercel) elles doivent
> être présentes dans _Project Settings → Environment Variables_ **et** suivies d'un
> redéploiement. Ne retirez les `VITE_*` qu'après ce redéploiement : tant qu'elles sont la seule
> source en production, les supprimer coupe la connexion à la base. Voir
> [`docs/vercel_setup.md`](docs/vercel_setup.md) pour la configuration complète (Auth, secrets CI,
> runner admin).
>
> `npm run env:check:prod` vérifie les groupes de variables nécessaires aux API
> serveur et aux migrations avant un déploiement complet.
> Si Vercel marque des variables comme sensibles, leurs valeurs peuvent rester
> illisibles localement : le check valide alors leur présence déclarée, mais
> `npm run db:migrate` exige toujours une URL Postgres réellement disponible.
>
> ⚠️ Ne jamais exposer `SUPABASE_SECRET_KEY` ou `SUPABASE_SERVICE_ROLE_KEY` côté
> front : elles contournent la RLS.

### Cartographie Mapbox

La page `/sales` utilise Mapbox GL JS pour la carte interactive : source
GeoJSON, clusters natifs, marqueurs de prix, popups enrichies et synchronisation
de la bbox avec la liste de biens. Les mini-cartes affichées ailleurs dans le
site utilisent Mapbox Static Images pour rester rapides et économes en JavaScript.
Le filtre "autour d'une adresse" utilise Mapbox Geocoding v6 en priorité
(`country=fr`, `language=fr`, `types=address,street,postcode,place,locality,neighborhood`),
puis l'API adresse française en secours.

Configurez `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` et, si besoin,
`NEXT_PUBLIC_MAPBOX_STYLE`. Le style par défaut est `mapbox/streets-v12`.
Les vues cartographiques et leurs replis utilisent exclusivement les services
Mapbox configurés pour l'application.

## Scripts

| Script                                   | Effet                                                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                            | Serveur de dev Next.js (HMR)                                                                                    |
| `npm run dev:ready`                      | Dev + attente que le client et le SSR répondent                                                                 |
| `npm run build`                          | Build de production pur (validation des variables puis compilation Next.js)                                     |
| `npm run preview`                        | Smoke-test du build                                                                                             |
| `npm run test`                           | Tests unitaires Vitest                                                                                          |
| `npm run test:security-invariants`       | Invariants de sécurité (schéma, droits, routes sensibles) : à passer avant de livrer                            |
| `npm run test:e2e`                       | Parcours investisseur Playwright (navigateur ; en CI, dans l'image officielle du conteneur)                     |
| `npm run lint`                           | ESLint (flat config)                                                                                            |
| `npm run knip`                           | Code mort et dépendances inutilisées : **non bloquant** (informatif en CI), à relire sans l'imposer             |
| `npm run env:check:prod`                 | Vérifie les variables nécessaires aux API prod + migrations                                                     |
| `npm run db:migrate`                     | **ÉCRIT EN PRODUCTION** si la base visée est distante : passer par le workflow « Apply Supabase Migrations »    |
| `npm run check:migrations`               | Vérifie les migrations sans rien appliquer (versions uniques, historique) ; ajouter `-- --base-ref=origin/main` |
| `npm run check:schema-drift`             | Vérifie que le schéma Supabase correspond exactement aux migrations versionnées                                 |
| `npm run db:types`                       | Régénère `src/integrations/supabase/types.ts` depuis la base **locale** (Docker, migrations rejouées)           |
| `npm run check:versions`                 | Vérifie la cohérence des versions de Node, de npm et de l'image Playwright (CI)                                 |
| `npm run ops:smoke`                      | Test de fumée en lecture seule d'un site déployé (`--origin`, par défaut la production) : pages, sitemap, santé |
| `npm run ops:health-scheduler:configure` | Chiffre dans Vault l'URL et le secret du contrôle de santé toutes les 15 minutes                                |
| `npm run valuation:publish`              | Publie explicitement les modèles de valorisation                                                                |
| `npm run release:prepare`                | **ÉCRIT EN PRODUCTION** : applique les migrations, reconfigure Vault, publie les modèles (confirmation requise) |
| `npm run format`                         | Prettier (écriture)                                                                                             |

## Structure du dépôt

```
immojudis/
├─ src/                       # Application web (Next.js App Router)
│  ├─ app/                    # Routes Next.js (/, /sales, /sales/[id], /publish, /admin…)
│  ├─ routes/                 # Reste : les 3 documents juridiques (empreinte SHA-256 à ré-ancrer, voir P6-01)
│  ├─ components/             # Composants UI + localisation (SaleLocationHero, MapThumbnail…)
│  ├─ lib/                    # Métier : queries Supabase, format, géo, surface, tiles
│  ├─ hooks/                  # Hooks React
│  ├─ integrations/           # Client Supabase et intégrations
│  └─ types/                  # Types partagés
├─ services/data-pipeline/    # Pipeline Python (scraping → Supabase) — voir son README
├─ supabase/migrations/       # Migrations SQL versionnées
├─ docs/                      # Documentation (index : docs/README.md) : déploiement, ops, runbooks, référence
├─ scripts/                   # Outils de dev, de CI et d'exploitation (dev-ready, contrôles de migrations, test de fumée)
└─ .github/workflows/         # CI (ci.yml) et workflows d'exploitation, de collecte et de migrations
```

## Base de données (Supabase)

Le front lit `public.v_auction_sales_app_preview` pour l'aperçu public limité,
puis `public.v_auction_sales_app` pour les comptes connectés. Les détails
d'annonce, documents, risques, cartes et tables `user_favorites` / `user_alerts`
sont protégés par RLS. **La seule source de vérité du schéma est
[`supabase/migrations/`](supabase/migrations/)** (plus de quatre cents migrations, rejouables depuis zéro).
Pour lire les schémas de l'application sans rejouer les migrations : l'artefact `database-schema` d'un run de la CI
sur `main` (structure seule, hors `auth`, `storage` et `cron`, gardé 90 jours). Les règles d'écriture d'une migration sont dans [`supabase/README.md`](supabase/README.md).
Les droits admin reposent sur `auth.users.raw_app_meta_data.role = admin`.

### Base de données locale

Pour développer ou tester contre une base jetable, avec **Docker** démarré :

```bash
npx supabase@2.110.0 start                       # lance Postgres, l'API et Auth en local
npx supabase@2.110.0 db reset --local --no-seed  # rejoue toutes les migrations depuis zéro
npm run check:schema-drift                       # le schéma local correspond aux migrations
npm run db:types                                 # régénère les types TypeScript si le schéma a changé
npx supabase@2.110.0 stop                        # arrête la base locale
```

`--local` est indispensable : `db reset` ne se lance **jamais** sans lui ni avec `--linked`, qui viserait la
production. La version `2.110.0` du CLI est celle de la CI. Les variables d'environnement de l'application
pointent alors vers l'URL et les clés affichées par `npx supabase@2.110.0 status`.

### Migrations en production

Une migration distante ne s'applique **que** par le workflow GitHub **« Apply Supabase Migrations »**
(Actions, depuis `main`, `confirm_target` = `production`), une fois la CI verte. Il applique les fichiers en
attente puis contrôle l'absence de dérive. Ne pas lancer `npm run db:migrate` ni `npm run release:prepare` à
la main depuis un poste de développement : ils écrivent en production. « Release Production », lancé à
chaque `push` sur `main` et une fois par jour, signale les migrations en attente et fait avancer la branche
`production` quand aucune n'attend ; Vercel publie cette branche depuis le 19/12/2026.
Procédure, ordre de publication et diagnostic : [`docs/vercel_setup.md`](docs/vercel_setup.md) ; retour
arrière : [`docs/runbooks/retour-arriere.md`](docs/runbooks/retour-arriere.md).

## Pipeline de données

Le scraper Python collecte les ventes judiciaires publiques (Avoventes en source
prioritaire, sources publiques complémentaires en croisement), normalise,
dédoublonne, géocode, enrichit puis insère dans Supabase. Il tourne via GitHub Actions
(`data-pipeline.yml`) et peut être déclenché depuis `/admin`. Détails et
installation : [`services/data-pipeline/README.md`](services/data-pipeline/README.md).

## Déploiement

Cible : **Vercel** (preset Next.js). Renseigner les variables
d'environnement dans le projet Vercel puis déployer. Procédure complète (Auth
Supabase, secrets CI, runner de scroll admin) : [`docs/vercel_setup.md`](docs/vercel_setup.md).

Les SLO, dashboards et runbooks d'exploitation sont dans
`docs/operations-phase-3.md` (dépôt interne, `docs/operations-phase-3.md`). La corrélation, la télémétrie Vercel et
la sonde de production sont détaillées dans `docs/operations-phase-5.md` (dépôt interne, `docs/operations-phase-5.md`).
La gouvernance Phase 6 est décrite dans
`docs/compliance-phase-6.md` (dépôt interne, `docs/compliance-phase-6.md`), avec le
`registre RGPD` (dépôt interne, `docs/rgpd-processing-register.md`) et la
[`matrice de conservation`](docs/data-retention-matrix.md).

Le build ne modifie plus la base et ne publie plus de modèle. Exécuter
`npm run release:prepare` dans une étape de release explicitement autorisée,
puis `npm run build` dans l'étape de compilation.

> ⚠️ **`npm run release:prepare` écrit en production** : il enchaîne `db:migrate` (migrations Supabase),
> `ops:health-scheduler:configure` (Vault) et `valuation:publish` (modèles de valorisation) sur la base
> désignée par `SUPABASE_DB_URL`, `POSTGRES_URL_NON_POOLING` ou `POSTGRES_URL`. Il n'est pas réversible
> et ne se lance ni pour « essayer » ni depuis un poste de développement. Il affiche la base ciblée et
> demande de taper `production` ; sans terminal interactif, il faut `RELEASE_PREPARE_CONFIRM=production`.
> Une migration et le code qui en dépend partent ensemble : voir [`supabase/README.md`](supabase/README.md).

## Intégration continue

À chaque push / PR sur `main` ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) :

Les travaux tournent en parallèle. Le travail agrégé « Web (typecheck + lint) » échoue si l'un des travaux web
échoue ou est annulé ; « CI gate (all jobs) » dépend de tous les autres travaux et échoue si l'un d'eux n'a pas
réussi (seule « Dependency review » peut être sautée, hors pull request). C'est ce contrôle que la protection
de la branche `main` doit exiger.

- **Collecte unique** : `npm run check:manual-collection` (aucune planification concurrente de la collecte)
- **Web (Node 24)** :
  - typecheck : `tsc --noEmit` ;
  - lint : `npm run lint` (bloquant) + `npm run knip` (informatif, non bloquant) ;
  - tests : `npm run test` + `npm run test:security-invariants` ;
  - audit : `npm audit --omit=dev --audit-level=high` + `npm run check:secrets` ;
  - build : `npm run build` + `npm run build:budgets` (budgets de rendu serveur, de JavaScript et de médias)
- **Pipeline** (Python 3.12, base Postgres de test) : `ruff check` + `pytest` + `pip-audit` des fichiers de
  dépendances ; le travail nommé « Data pipeline (Python 3.11) » n'est plus qu'une porte historique de la
  protection de branche
- **Base de données** (Supabase local) : versions de migrations uniques et, sur une PR, chaque migration ajoutée
  plus récente que la dernière de `main` (`npm run check:migrations -- --base-ref=origin/main` en local, après
  `git fetch origin main`), rejeu depuis zéro, types générés à jour (non bloquant), dérive de schéma, test de
  concurrence des quotas, tests pgTAP (`supabase test db`), catalogue public en HTTP, intégration de l'agent
  d'information
- **Parcours investisseur** : `npm run test:e2e` (Playwright, image officielle du conteneur)
- **Revue des dépendances** (PR seulement) : échec dès une gravité haute

Les vérifications avant de livrer du code sont dans [`CLAUDE.md`](CLAUDE.md).
