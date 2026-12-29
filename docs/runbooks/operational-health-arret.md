# La tâche `operational-health` ne réussit plus (`/api/health` dégradé, `cron.stale`)

`operational-health` évalue toutes les alertes et répartit la collecte : si elle ne passe plus, plus aucune
alerte ne s'ouvre ni ne se ferme, et aucun email d'alerte ne part (ni immédiat, ni résumé du matin). `/api/health` devient `degraded` au-delà de 65 minutes sans succès (deux passages de 30 minutes plus la
durée d'un passage) ;
le test de fumée et la sonde externe décrite dans le dépôt interne (`docs/operations/supervision-externe.md`)
s'en aperçoivent même si GitHub et Supabase ne disent plus rien.

Chaîne : Supabase `pg_cron` (`immojudis-operational-health`, tick toutes les 15 min ; depuis le 30/10/2026 la
fonction d'appel ne contacte Vercel que si aucun passage n'a commencé depuis 25 min, soit un passage toutes les
30 min ; un passage `failed` ne compte pas : il est relancé au tick suivant, 15 min plus tard) → fonction
`app_private.invoke_*` (Vault : `immojudis_operational_health_url` et `_secret`) → `GET
/api/cron/operational-health` sur Vercel → `evaluate_operational_health`, `evaluate_market_valuation_health`,
`observe_autonomous_pipeline`, puis envoi des alertes ouvertes à GitHub Actions.

## Diagnostic

1. `curl -s https://immojudis.com/api/health` : `operationalHealth.ageMinutes`.
2. Derniers passages : `select status, started_at, finished_at, error_message from operational_job_runs
where job_name = 'operational-health' order by started_at desc limit 10;`
   - `failed` : lire `error_message` (une évaluation en échec, « No external operational alert channel is
     configured », échecs d'envoi à GitHub) et les journaux Vercel (`scope: cron`).
   - aucun passage : le job `pg_cron` ne part plus. `select jobname, active, schedule from cron.job;` puis
     `select status, return_message from cron.job_run_details order by start_time desc limit 10;`
3. 401 de la route : le secret de Vault n'est plus celui de `CRON_SECRET`.
4. Site tombé : état de Vercel et du dernier déploiement.

Un résumé du matin en échec ne met pas `operational-health` en échec. L'administration le dit (« Opérations », onglet des
alertes) ; pour le détail, lire la même requête avec
`job_name = 'operational-alert-digest'`. Il est refait à chaque passage jusqu'à minuit, puis le lendemain à partir de 7 h.

## Actions

- Secret ou origine périmés : `npm run ops:health-scheduler:configure` avec l'origine HTTPS de production et
  le `CRON_SECRET` courant (action du propriétaire).
- Job désactivé : le réactiver dans Supabase Cron (cadence `*/15 * * * *` ; ne pas la changer, les seuils
  de `cron.stale` et de `/api/health` sont calculés sur ce tick et sa garde, voir
  `docs/operations/planification.md`, « Cadences réelles »).
- Canal d'alerte absent ou en échec : variables du workflow `operational-alert.yml` (voir
  `docs/operations-phase-5.md`, « Notification externe en échec »).

## Fermeture

Dès le premier succès, `/api/health` redevient `ok` ; `cron.stale` se ferme deux heures après.
