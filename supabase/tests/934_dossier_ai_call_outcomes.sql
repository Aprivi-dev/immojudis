-- Pannes des lectures par IA de la fiche (migration 20261213100200) : table public.dossier_ai_call_outcomes
-- (colonnes sans donnée personnelle, RLS, droits du service_role seul), règle d'alerte dossier_ai.calls.failing
-- (public.evaluate_dossier_ai_health : au moins 3 pannes et au moins 50 % des appels sur 60 minutes ; ouverture,
-- non-ouverture sous chaque seuil, fenêtre glissante et ses bornes, résolution après deux heures saines et un appel
-- réussi, alerte laissée en l'état par une fenêtre sans appel), purge à 7 jours et écriture par le service_role.
begin;

select plan(31);

-- 1. Table et droits -----------------------------------------------------------------------------------------------

select is(
  (
    select array_agg(column_row.column_name::text order by column_row.ordinal_position)
    from information_schema.columns column_row
    where column_row.table_schema = 'public' and column_row.table_name = 'dossier_ai_call_outcomes'
  ),
  array[
    'id', 'occurred_at', 'operation', 'outcome', 'provider_status',
    'model', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'
  ],
  'the table keeps the operation, the outcome, the provider status, the model, the tokens and the date: no account, address, sale or text'
);

select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.dossier_ai_call_outcomes'::regclass),
  'row level security is on'
);

select is(
  (select count(*)::integer from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'dossier_ai_call_outcomes'),
  0,
  'no policy opens the table to a browser role'
);

select ok(
  not has_table_privilege('anon', 'public.dossier_ai_call_outcomes', 'select, insert, update, delete')
  and not has_table_privilege('authenticated', 'public.dossier_ai_call_outcomes', 'select, insert, update, delete'),
  'anon and authenticated have no right on the table'
);

select ok(
  has_table_privilege('service_role', 'public.dossier_ai_call_outcomes', 'insert')
  and has_table_privilege('service_role', 'public.dossier_ai_call_outcomes', 'select')
  and has_table_privilege('service_role', 'public.dossier_ai_call_outcomes', 'delete')
  and not has_table_privilege('service_role', 'public.dossier_ai_call_outcomes', 'update'),
  'service_role writes, reads and deletes rows, and never changes one'
);

select ok(
  (
    select bool_and(
      procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    )
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid in (
      'public.evaluate_dossier_ai_health(timestamptz)'::regprocedure,
      'public.purge_dossier_ai_call_outcomes(timestamptz)'::regprocedure
    )
  ),
  'the evaluation and the purge are SECURITY DEFINER with an empty search_path, for the service role only'
);

select throws_ok(
  $$insert into public.dossier_ai_call_outcomes (operation, outcome) values ('listing_gaps', 'withheld')$$,
  '23514',
  null,
  'an answer withheld by our controls is not an outcome of the call'
);

select throws_ok(
  $$insert into public.dossier_ai_call_outcomes (operation, outcome) values ('sale_report', 'succeeded')$$,
  '23514',
  null,
  'only the two dossier readings are recorded'
);

select lives_ok(
  $$insert into public.dossier_ai_call_outcomes (operation, outcome, provider_status)
    values ('listing_gaps', 'succeeded', null), ('dossier_question', 'not_configured', null),
           ('dossier_question', 'timeout', 504), ('listing_gaps', 'rate_limited', 429),
           ('listing_gaps', 'provider_error', 529), ('dossier_question', 'unreadable', null)$$,
  'every failure category of DossierAiFailure is accepted'
);

-- 2. Règle d'alerte ------------------------------------------------------------------------------------------------
-- Base vide pour la fenêtre : la transaction est annulée à la fin.
delete from public.dossier_ai_call_outcomes;
delete from public.operational_alerts where alert_key = 'dossier_ai.calls.failing';

-- Deux pannes, aucune réussite : sous le minimum de trois pannes.
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome, provider_status) values
  ('2026-12-10T11:40:00Z', 'dossier_question', 'provider_error', 529),
  ('2026-12-10T11:50:00Z', 'listing_gaps', 'timeout', null);

select is(
  (public.evaluate_dossier_ai_health('2026-12-10T12:00:00Z'::timestamptz))->>'failing',
  'false',
  'two failures in the hour do not open the alert'
);

select is(
  (select count(*)::integer from public.operational_alerts where alert_key = 'dossier_ai.calls.failing'),
  0,
  'no alert row below the minimum of failures'
);

-- Trois pannes sur huit appels (37,5 %) : sous la part de 50 %.
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome, provider_status) values
  ('2026-12-10T11:52:00Z', 'dossier_question', 'rate_limited', 429),
  ('2026-12-10T11:30:00Z', 'dossier_question', 'succeeded', null),
  ('2026-12-10T11:31:00Z', 'dossier_question', 'succeeded', null),
  ('2026-12-10T11:32:00Z', 'listing_gaps', 'succeeded', null),
  ('2026-12-10T11:33:00Z', 'listing_gaps', 'succeeded', null),
  ('2026-12-10T11:34:00Z', 'listing_gaps', 'succeeded', null);

select is(
  (public.evaluate_dossier_ai_health('2026-12-10T12:00:00Z'::timestamptz))->>'failing',
  'false',
  'three failures among eight calls (37.5 %) do not open the alert'
);

-- Deux réussites de plus, mais avant la fenêtre ; une de moins dans la fenêtre : trois pannes sur six (50 %).
update public.dossier_ai_call_outcomes
set occurred_at = '2026-12-10T10:30:00Z'
where occurred_at in ('2026-12-10T11:33:00Z', '2026-12-10T11:34:00Z');

create temporary table pgtap_934_opening on commit drop as
select public.evaluate_dossier_ai_health('2026-12-10T12:00:00Z'::timestamptz) as result;

select is(
  (select result - 'last_failure_at' from pgtap_934_opening),
  '{"window_minutes": 60, "calls": 6, "failures": 3, "failure_percent": 50.0,
    "failures_by_outcome": {"provider_error": 1, "rate_limited": 1, "timeout": 1},
    "failures_by_provider_status": {"429": 1, "529": 1},
    "minimum_failures": 3, "failure_percent_threshold": 50, "failing": true}'::jsonb,
  'three failures among the six calls of the last hour (50 %) open the alert; older calls are not counted'
);

select is(
  (select (result->>'last_failure_at')::timestamptz from pgtap_934_opening),
  '2026-12-10T11:52:00Z'::timestamptz,
  'the evaluation dates the last failure of the window'
);

select results_eq(
  $$select category, severity, status, notification_event, notification_status
    from public.operational_alerts where alert_key = 'dossier_ai.calls.failing'$$,
  $$values ('cron'::text, 'critical'::text, 'open'::text, 'opened'::text, 'pending'::text)$$,
  'the alert opens, critical, and waits for its notification'
);

select is(
  (select details->'failures_by_outcome' from public.operational_alerts
    where alert_key = 'dossier_ai.calls.failing'),
  '{"provider_error": 1, "rate_limited": 1, "timeout": 1}'::jsonb,
  'the alert carries the failure categories, nothing else about the calls'
);

-- 3. Résolution ----------------------------------------------------------------------------------------------------
-- Une heure plus tard, les pannes sont sorties de la fenêtre ; deux réussites y sont entrées.
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome) values
  ('2026-12-10T12:40:00Z', 'listing_gaps', 'succeeded'),
  ('2026-12-10T12:50:00Z', 'dossier_question', 'succeeded');

select is(
  (public.evaluate_dossier_ai_health('2026-12-10T13:00:00Z'::timestamptz))->>'failing',
  'false',
  'once the failures leave the window, the condition is clear'
);

select results_eq(
  $$select status, inactive_since from public.operational_alerts where alert_key = 'dossier_ai.calls.failing'$$,
  $$values ('open'::text, '2026-12-10T13:00:00Z'::timestamptz)$$,
  'the alert stays open while the window has been healthy for less than two hours'
);

-- Deux heures plus tard, aucun appel dans la fenêtre : rien ne dit que la lecture remarche.
select is(
  (public.evaluate_dossier_ai_health('2026-12-10T15:00:00Z'::timestamptz))->'failing',
  'null'::jsonb,
  'a window without any call says nothing about the reading'
);

select results_eq(
  $$select status, inactive_since from public.operational_alerts where alert_key = 'dossier_ai.calls.failing'$$,
  $$values ('open'::text, '2026-12-10T13:00:00Z'::timestamptz)$$,
  'no call in the window: the open alert stays open, inactive_since unchanged'
);

-- Un appel réussi entre dans la fenêtre.
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome) values
  ('2026-12-10T15:05:00Z', 'dossier_question', 'succeeded');

select is(
  (public.evaluate_dossier_ai_health('2026-12-10T15:10:00Z'::timestamptz))->>'failing',
  'false',
  'more than two hours later a successful call shows the window healthy'
);

select results_eq(
  $$select status, notification_event, notification_status, resolved_at
    from public.operational_alerts where alert_key = 'dossier_ai.calls.failing'$$,
  $$values ('resolved'::text, 'resolved'::text, 'pending'::text, '2026-12-10T15:10:00Z'::timestamptz)$$,
  'the alert resolves after two healthy hours and a successful call, and its resolution is notified'
);

-- Une nouvelle panne franche rouvre l'alerte : trois pannes sur quatre appels de la fenêtre.
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome, provider_status) values
  ('2026-12-10T15:15:00Z', 'dossier_question', 'provider_error', 401),
  ('2026-12-10T15:20:00Z', 'dossier_question', 'provider_error', 401),
  ('2026-12-10T15:30:00Z', 'listing_gaps', 'provider_error', 401);

select is(
  (public.evaluate_dossier_ai_health('2026-12-10T15:30:00Z'::timestamptz))->'failures_by_provider_status',
  '{"401": 3}'::jsonb,
  'the provider statuses of the failures are counted'
);

select results_eq(
  $$select status, notification_event from public.operational_alerts
    where alert_key = 'dossier_ai.calls.failing'$$,
  $$values ('open'::text, 'opened'::text)$$,
  'a new outage reopens the alert'
);

-- 4. Purge ---------------------------------------------------------------------------------------------------------

insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome) values
  ('2026-12-03T14:59:00Z', 'listing_gaps', 'succeeded'),
  ('2026-12-02T10:00:00Z', 'dossier_question', 'timeout');

select is(
  public.purge_dossier_ai_call_outcomes('2026-12-10T15:00:00Z'::timestamptz),
  2,
  'the purge deletes the rows older than 7 days'
);

select is(
  (select count(*)::integer from public.dossier_ai_call_outcomes
    where occurred_at < '2026-12-03T15:00:00Z'),
  0,
  'no row older than 7 days remains'
);

select is(
  (select count(*)::integer from public.dossier_ai_call_outcomes
    where occurred_at >= '2026-12-03T15:00:00Z'),
  14,
  'the rows of the last 7 days are kept'
);

select is(
  public.purge_dossier_ai_call_outcomes('2026-12-10T15:00:00Z'::timestamptz),
  0,
  'a second purge finds nothing left to delete'
);

-- 5. Bornes de la fenêtre ------------------------------------------------------------------------------------------
-- Un appel daté d'exactement 60 minutes avant l'évaluation en sort ; un appel daté de l'évaluation y entre.
delete from public.dossier_ai_call_outcomes;
insert into public.dossier_ai_call_outcomes (occurred_at, operation, outcome) values
  ('2026-12-10T19:00:00Z', 'listing_gaps', 'timeout'),
  ('2026-12-10T19:00:00.000001Z', 'listing_gaps', 'timeout'),
  ('2026-12-10T20:00:00Z', 'dossier_question', 'succeeded'),
  ('2026-12-10T20:00:00.000001Z', 'dossier_question', 'timeout');

select is(
  (
    select jsonb_build_object('calls', evaluation.result->'calls', 'failures', evaluation.result->'failures')
    from (select public.evaluate_dossier_ai_health('2026-12-10T20:00:00Z'::timestamptz) as result) evaluation
  ),
  '{"calls": 2, "failures": 1}'::jsonb,
  'the window is the last 60 minutes: a call exactly 60 minutes old is out, a call at the evaluation time is in'
);

-- 6. Écriture par le site ------------------------------------------------------------------------------------------
-- Le site écrit avec le rôle service_role : identifiant et date par défaut compris, sans autre droit.
set local role service_role;

select lives_ok(
  $$insert into public.dossier_ai_call_outcomes (operation, outcome, provider_status)
    values ('dossier_question', 'rate_limited', 429)$$,
  'the service role records the outcome of a call'
);

reset role;

select results_eq(
  $$select operation, outcome, provider_status, occurred_at from public.dossier_ai_call_outcomes
    where occurred_at = now()$$,
  $$values ('dossier_question'::text, 'rate_limited'::text, 429::smallint, now())$$,
  'the recorded row carries the operation, the outcome, the provider status and the date of the call'
);

select * from finish();
rollback;
