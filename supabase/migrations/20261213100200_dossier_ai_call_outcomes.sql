begin;

set local lock_timeout = '5s';

-- 20261213100200 : être alerté quand les lectures par IA de la fiche tombent en panne.
--
-- POURQUOI. « Ce que l'annonce ne dit pas » et « Interroger le dossier » appellent un modèle (src/lib/dossier-ai.server.ts,
-- askDossierAi, seul appel à un modèle du site). Une panne n'allait qu'au journal du serveur : personne n'était prévenu.
--
-- 1. public.dossier_ai_call_outcomes : une ligne par appel au modèle, écrite par le site (service_role) après la
--    réponse au compte. Opération, issue (réussi ou catégorie de panne), statut HTTP du fournisseur s'il y en a un,
--    date. AUCUNE donnée personnelle : ni compte, ni adresse, ni vente, ni question, ni réponse. Une ligne par appel
--    plutôt qu'un compteur par fenêtre : un simple insert depuis le site (pas de fonction d'incrément, pas de
--    conflit à gérer), la fenêtre de l'alerte se lit par une requête, et le trafic est faible (borné par les
--    plafonds journaliers dossierQuestion et listingGaps).
-- 2. public.evaluate_dossier_ai_health : la règle d'alerte dossier_ai.calls.failing, appelée à chaque passage de la
--    tâche operational-health (src/lib/operational-health-job.ts), comme evaluate_information_agent_health.
--    Ouverture, rappel et résolution par app_private.sync_operational_alert (résolution après deux heures saines),
--    remise par le canal des alertes d'exploitation. app_private.evaluate_operational_health n'est pas redéfinie.
-- 3. public.purge_dossier_ai_call_outcomes : lignes de plus de 7 jours, appelée par la tâche data-retention
--    (src/lib/data-retention-job.ts, hebdomadaire) : une ligne vit donc 7 à 14 jours.
--
-- Une réponse lue mais refusée par nos contrôles (« withheld ») n'est pas une panne : le modèle a répondu, l'appel
-- est écrit « succeeded ». Sans clé (ANTHROPIC_API_KEY), les routes n'appellent pas le modèle et n'écrivent rien :
-- c'est l'état « fonction coupée » voulu (docs/vercel_setup.md), pas une panne.
--
-- ORDRE DE DÉPLOIEMENT : code d'abord ; l'évaluation rend `migration_pending` tant que la migration n'est pas
-- appliquée (la tâche operational-health ne tombe pas en échec). Dans l'intervalle, l'écriture des issues échoue
-- (ligne « call_outcome_write_failed » au journal, la réponse au compte ne change pas) et la purge de la tâche
-- data-retention échoue si elle passe, comme les autres purges.
--
-- Une fenêtre sans aucun appel ne dit rien de l'état de la lecture : l'alerte garde alors son état (ni ouverture,
-- ni compte à rebours de résolution). Seul un appel réussi peut la refermer.
--
-- Verrous : création d'une table vide, de son index et de fonctions. Aucune table existante n'est touchée.
--
-- Retour arrière : drop function public.evaluate_dossier_ai_health(timestamptz);
--   drop function public.purge_dossier_ai_call_outcomes(timestamptz); drop table public.dossier_ai_call_outcomes;
--   delete from public.operational_alerts where alert_key = 'dossier_ai.calls.failing';

-- 1. Issues des appels ----------------------------------------------------------------------------------------------
create table if not exists public.dossier_ai_call_outcomes (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  operation text not null check (operation in ('listing_gaps', 'dossier_question')),
  -- 'succeeded', ou une catégorie de DossierAiFailure (src/lib/dossier-ai.server.ts) : les deux listes vont ensemble.
  outcome text not null check (
    outcome in ('succeeded', 'not_configured', 'timeout', 'rate_limited', 'provider_error', 'unreadable')
  ),
  provider_status smallint check (provider_status is null or provider_status between 100 and 599)
);

comment on table public.dossier_ai_call_outcomes is
  'Issue de chaque appel au modèle des lectures par IA de la fiche (askDossierAi) : opération, issue, statut HTTP du fournisseur, date. Aucune donnée personnelle (ni compte, ni adresse, ni vente, ni texte). Écrite par le site (service_role) ; lue par public.evaluate_dossier_ai_health ; purgée après 7 jours par public.purge_dossier_ai_call_outcomes.';
comment on column public.dossier_ai_call_outcomes.outcome is
  'succeeded (le modèle a répondu, réponse retenue par nos contrôles comprise) ou catégorie de panne : not_configured, timeout, rate_limited, provider_error, unreadable (type DossierAiFailure).';
comment on column public.dossier_ai_call_outcomes.provider_status is
  'Statut HTTP de la réponse d''erreur du fournisseur ; vide quand il n''y en a pas (réussite, délai dépassé de notre côté, coupure, réponse illisible).';

create index if not exists dossier_ai_call_outcomes_occurred_at_idx
  on public.dossier_ai_call_outcomes (occurred_at);

alter table public.dossier_ai_call_outcomes enable row level security;

-- Aucun accès depuis le navigateur, aucune politique. Les lignes ne sont jamais modifiées.
revoke all on table public.dossier_ai_call_outcomes from public, anon, authenticated, service_role;
grant select, insert, delete on table public.dossier_ai_call_outcomes to service_role;

-- 2. Règle d'alerte -------------------------------------------------------------------------------------------------
create or replace function public.evaluate_dossier_ai_health(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Fenêtre lue à chaque passage d'operational-health (toutes les 30 minutes) : deux passages voient chaque appel.
  window_minutes constant integer := 60;
  -- Pannes dans la fenêtre à partir desquelles l'alerte s'ouvre : une ou deux pannes isolées du fournisseur
  -- (surcharge passagère) ne préviennent personne ; trois en une heure, sur un trafic de quelques appels, oui.
  minimum_failures constant integer := 3;
  -- Part des appels de la fenêtre en panne, en pour cent, à partir de laquelle l'alerte s'ouvre : quelques pannes
  -- au milieu de nombreuses réussites ne disent pas que la lecture est hors service.
  failure_percent_threshold constant integer := 50;
  call_count integer;
  failure_count integer;
  last_failure_at timestamptz;
  failures_by_outcome jsonb;
  failures_by_provider_status jsonb;
  failing boolean;
  details jsonb;
begin
  select
    count(*)::integer,
    count(*) filter (where outcome_row.outcome <> 'succeeded')::integer,
    max(outcome_row.occurred_at) filter (where outcome_row.outcome <> 'succeeded')
  into call_count, failure_count, last_failure_at
  from public.dossier_ai_call_outcomes outcome_row
  where outcome_row.occurred_at > p_now - pg_catalog.make_interval(mins => window_minutes)
    and outcome_row.occurred_at <= p_now;

  select
    pg_catalog.jsonb_object_agg(by_outcome.outcome, by_outcome.calls order by by_outcome.outcome)
  into failures_by_outcome
  from (
    select outcome_row.outcome, count(*)::integer as calls
    from public.dossier_ai_call_outcomes outcome_row
    where outcome_row.occurred_at > p_now - pg_catalog.make_interval(mins => window_minutes)
      and outcome_row.occurred_at <= p_now
      and outcome_row.outcome <> 'succeeded'
    group by outcome_row.outcome
  ) by_outcome;

  select
    pg_catalog.jsonb_object_agg(by_status.provider_status::text, by_status.calls order by by_status.provider_status)
  into failures_by_provider_status
  from (
    select outcome_row.provider_status, count(*)::integer as calls
    from public.dossier_ai_call_outcomes outcome_row
    where outcome_row.occurred_at > p_now - pg_catalog.make_interval(mins => window_minutes)
      and outcome_row.occurred_at <= p_now
      and outcome_row.outcome <> 'succeeded'
      and outcome_row.provider_status is not null
    group by outcome_row.provider_status
  ) by_status;

  failing := failure_count >= minimum_failures
    and failure_count * 100 >= failure_percent_threshold * call_count;

  details := jsonb_build_object(
    'window_minutes', window_minutes,
    'calls', call_count,
    'failures', failure_count,
    'failure_percent',
      case when call_count = 0 then null else round(failure_count * 100.0 / call_count, 1) end,
    'failures_by_outcome', coalesce(failures_by_outcome, '{}'::jsonb),
    'failures_by_provider_status', coalesce(failures_by_provider_status, '{}'::jsonb),
    'last_failure_at', last_failure_at,
    'minimum_failures', minimum_failures,
    'failure_percent_threshold', failure_percent_threshold
  );

  -- Aucun appel dans la fenêtre : rien ne dit si la lecture marche. L'alerte garde son état (ni ouverture,
  -- ni compte à rebours de résolution) : seul un appel réussi peut la refermer.
  if call_count = 0 then
    return details || jsonb_build_object('failing', null);
  end if;

  -- Catégorie « cron » : déjà permise par operational_alerts_category_check, comme les alertes de l'agent
  -- d'information ; la contrainte n'est pas touchée.
  perform app_private.sync_operational_alert(
    'dossier_ai.calls.failing',
    'cron',
    'critical',
    details,
    failing,
    p_now
  );

  return details || jsonb_build_object('failing', failing);
end;
$function$;

revoke all on function public.evaluate_dossier_ai_health(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_dossier_ai_health(timestamptz) to service_role;

comment on function public.evaluate_dossier_ai_health(timestamptz) is
  'Alerte dossier_ai.calls.failing : sur les 60 dernières minutes, au moins 3 appels au modèle en panne et au moins 50 % des appels ; une fenêtre sans appel laisse l''alerte en l''état. Appelée par la tâche operational-health ; séparée d''evaluate_operational_health. Réservée au service_role.';

-- 3. Purge ----------------------------------------------------------------------------------------------------------
create or replace function public.purge_dossier_ai_call_outcomes(
  p_now timestamptz default statement_timestamp()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Conservation : une semaine de recul pour lire une panne passée, bien au-delà de la fenêtre de l'alerte.
  retention constant interval := interval '7 days';
  deleted_count integer;
begin
  delete from public.dossier_ai_call_outcomes outcome_row
  where outcome_row.occurred_at < p_now - retention;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$function$;

revoke all on function public.purge_dossier_ai_call_outcomes(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_dossier_ai_call_outcomes(timestamptz) to service_role;

comment on function public.purge_dossier_ai_call_outcomes(timestamptz) is
  'Supprime les issues des appels au modèle de plus de 7 jours. Appelée par la tâche data-retention ; réservée au service_role.';

notify pgrst, 'reload schema';

commit;
