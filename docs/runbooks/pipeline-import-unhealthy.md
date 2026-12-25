# Alerte `pipeline.import.unhealthy` (avertissement ou critique)

Les exécutions de collecte (`public.auction_runs`) ne passent plus. Évaluée par `operational-health` à chaque
passage (toutes les 30 minutes, `app_private.evaluate_operational_health`). Elle s'ouvre dans l'un de ces cas :

| Condition                                                                        | Sévérité      | Détail                                       |
| -------------------------------------------------------------------------------- | ------------- | -------------------------------------------- |
| au moins 3 exécutions `failed` dans l'heure                                      | avertissement | `failed_last_hour`                           |
| au moins 1 échec dans l'heure **et** une exécution en file depuis plus de 30 min | avertissement | `failed_last_hour`, `queued_over_30_minutes` |
| une exécution `running` démarrée il y a plus de 3 h                              | critique      | `stuck_running`                              |
| l'exécution en file la plus ancienne attend depuis plus de **5 400 s**           | avertissement | `oldest_queued_age_seconds`                  |
| ... depuis plus de 7 200 s                                                       | critique      | `oldest_queued_age_seconds`                  |

Seuil d'âge de file (`maximum_queued_age_seconds`, migration `20261201100000`) : 2 x la cadence de 30 minutes
(c'est `operational-health` qui déclenche le workflow `data-pipeline.yml`) + la durée d'un passage d'environ
29 minutes, soit 89 minutes arrondies à 90 (règle « Règle pour un seuil » de `docs/operations/planification.md`).
Jusqu'au 16/11/2026 le seuil était de 1 800 s, égal à la cadence : une file de 1 802 s ouvrait l'alerte sans
incident. Un passage manqué ne suffit plus à alerter, deux oui.

**Deux voies depuis le 17/11/2026** (migration `20261203100000`) : les collectes et la file d'enrichissement ont
chacune au plus une exécution active. Une exécution `running` de chaque voie en même temps est l'état normal, pas un
blocage. Une unité de la file reste `running` jusqu'à 105 minutes (bail de 7 200 s, `running_lease_seconds` dans son
résumé ; les collectes gardent 3 600 s) : bien sous le seuil `stuck_running` de 3 h, qui n'a pas changé. Une collecte
peut rester `queued` jusqu'à 25 minutes de plus qu'avant : avant de démarrer, elle attend que le travailleur de la
file finisse le lot qu'il tient (`summary->'catalogue_prewait'`) ; une exécution en file dure donc au plus
démarrage (~5 min) + 25 min, sous le seuil de 5 400 s, qui n'a pas changé non plus. Pour la même raison, la
condition « un échec dans l'heure et une file » ne compte que les exécutions en file depuis plus de 30 minutes
(`queued_over_30_minutes`, migration `20261203100000`) : une collecte en pré-attente à côté d'un échec n'ouvre plus
l'alerte.

## Diagnostic

1. Lire l'alerte :
   `select severity, details, first_seen_at from operational_alerts where alert_key = 'pipeline.import.unhealthy';`
2. Exécutions en file, en cours et en échec récent :

```sql
select id, source, status, created_at, started_at, finished_at,
       extract(epoch from now() - created_at)::integer as age_seconds,
       summary->>'completion_status' as completion, left(errors::text, 200) as errors
  from public.auction_runs
 where status in ('queued', 'running')
    or (status = 'failed' and coalesce(finished_at, updated_at, created_at) >= now() - interval '6 hours')
 order by created_at desc;
```

3. Le lanceur tourne-t-il ? Dernier passage d'`operational-health` :
   `select job_name, status, started_at, finished_at from operational_job_runs where job_name = 'operational-health'
order by started_at desc limit 5;` (une alerte `cron.stale` ouverte pour cette tâche explique tout le reste).
4. Pilote coupé : `select enabled, updated_at from auction_pipeline_control where id;` (alerte
   `pipeline.scheduler.disabled`).
5. Dans GitHub Actions, le run `data-pipeline.yml` correspondant à l'exécution (identifiant dans le nom du run).

## Décision

- **File qui attend** (`oldest_queued_age_seconds`) : le workflow n'est plus déclenché ou ne démarre pas. Une
  collecte `queued` dont le run GitHub tourne et affiche « Catalogue is being written by another job » attend le
  verrou du catalogue (25 min au plus) : un travail manuel qui écrit le catalogue (recalcul, vidage des pièces) le
  tient, ou le travailleur de la file n'a pas cédé (voir `pipeline-enrichment-stalled.md`, « Voie séparée »).
  `operational-health` en retard : voir [`operational-health-arret`](operational-health-arret.md). Workflow
  déclenché mais en attente de runner, ou refusé : vérifier GitHub Actions (quota, panne). Ne pas créer de
  seconde exécution à la main tant que la première est en file.
- **Exécution bloquée** (`stuck_running`) : contrôler le run GitHub associé. S'il tourne encore, attendre ; s'il
  est terminé ou annulé sans avoir clos l'exécution, la marquer explicitement abandonnée (statut `failed`, avec
  la raison) puis laisser l'ordonnanceur relancer la source. Ne jamais démarrer un second run tant qu'un run sain
  est actif.
- **Base sans réponse** (annotation « Base de données sans réponse », code de sortie 124) : le lanceur a fermé une
  connexion restée sans réponse 150 s (les 2 minutes de `statement_timeout`, plus 30 s ;
  `services/data-pipeline/src/storage/answer_deadline.py`) et nomme l'étape bloquée. Les attentes voulues (verrou du
  catalogue, tour des sources) gardent leur durée. La limite vaut pour chaque réponse, pas pour le travail entier.
  - **Durée** : le lanceur s'arrête 3 à 5 minutes après le début du silence. Si la base reste muette, les étapes
    suivantes du workflow attendent à leur tour : compter environ un quart d'heure en tout. Si le silence commence
    pendant le travail d'un processus fils, qui réessaie, s'y ajoute au pire ce qui reste de son budget : 35 minutes
    pour une collecte (`src.main`), 50 pour Licitor, la fin de l'unité pour les travailleurs de la file. La limite de
    3 h du workflow ne devrait plus être atteinte.
  - **Autres processus** : `src.main`, `src.run_finalizer`, `src.pipeline_health` et `src.source_traffic` sortent en
    code 1 avec la trace `DatabaseCallTimeout` dans le journal, sans cette annotation. `src.photo_mirror` sort en
    code 1 avec son annotation « Copie des photos » ; si le silence commence pendant la copie, il peut finir en code 0
    avec `database_error` dans son résumé. `src.cache_invalidation` garde le code 0 et une annotation d'avertissement.
    Un collecteur isolé (`src.scrape_worker`) rend l'erreur à `src.main`, ou continue sans la base si la lecture était
    facultative.
  - **Clôture de l'exécution** : une transaction ouverte est annulée par la base ; un `COMMIT` dont la réponse s'est
    perdue a pu être appliqué. L'étape `src.run_finalizer` clôt l'exécution seulement si le lanceur a reçu la réponse à
    sa réclamation, et si la base répond de nouveau. Sinon, seule l'expiration du bail la libère, au passage suivant de
    l'ordonnanceur : silence pendant la réclamation (étape `claim_run`) et `COMMIT` appliqué, l'exécution reste
    `running` jusqu'à 1 h après son démarrage (2 h pour une unité de la file) ; silence avant (étapes
    `collection_wait_budget`, `catalogue_lock`) ou `COMMIT` non appliqué, elle reste `queued` jusqu'à la fin du bail de
    son déclenchement (1 h).
  - Rien n'est à rejouer à la main : le passage suivant refait ce qui manque, sans compter deux fois une absence.
- **Échecs répétés** : lire `errors` et `summary->'startup_failure'`. `failed_before_start` : voir « Échec avant
  démarrage » dans [`pipeline-source-missed`](pipeline-source-missed.md). Échec d'une seule source : traiter
  l'alerte `pipeline.source.<source>.*` correspondante.

## Quand acquitter

Il n'y a pas d'acquittement : `operational_alerts` n'a que les statuts `open` et `resolved`, et l'alerte se
referme d'elle-même deux heures après le retour à la normale (plus d'échec dans l'heure, plus d'exécution en file
ancienne ni bloquée). Ne pas passer la ligne en `resolved` à la main : si la condition est encore vraie, le
passage suivant la rouvre et renvoie une notification.
