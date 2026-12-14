-- Décompte des demandes aux lectures par IA (20261223100000) : colonnes exactes (ni horodatage, ni uuid, ni
-- identité, ni séquence, ni valeur par défaut), liste fermée des issues, access_kind nul si et seulement si
-- l'issue est invalid_question ou no_access, incrément par conflit (nul compris), jour de Paris calculé en base
-- par une fonction qui ne prend aucune date, droits (service_role seul, par les fonctions) et RLS sans
-- politique, purge à 90 jours, lecture agrégée sur 30 jours, track_commit_timestamp coupé. Les jours écrits à la
-- main sont en 2020, loin de toute donnée réelle ; l'écriture du jour se lit par écart avant / après.
begin;

select plan(26);

-- Structure -------------------------------------------------------------------------------------------------
select is(
  (select array_agg(
            format('%s %s %s', column_name::text, data_type::text, is_nullable::text) collate "C"
            order by ordinal_position
          )
     from information_schema.columns
    where table_schema = 'public' and table_name = 'dossier_ai_request_outcomes'),
  array['day date NO', 'operation text NO', 'outcome text NO', 'access_kind text YES',
        'count integer NO'] collate "C",
  'exactly five columns: day (a date, no time), operation, outcome, access_kind, count'
);
select is(
  (select count(*)::int
     from information_schema.columns
    where table_schema = 'public' and table_name = 'dossier_ai_request_outcomes'
      and (column_default is not null or is_identity = 'YES' or is_generated <> 'NEVER')),
  0,
  'no default value, identity or generated column (no default now(), no growing number)'
);
select is(
  (select count(*)::int
     from pg_depend d
     join pg_class s on s.oid = d.objid and s.relkind = 'S'
    where d.refobjid = 'public.dossier_ai_request_outcomes'::regclass),
  0,
  'no sequence attached to the table'
);
select is(
  (select pg_get_constraintdef(c.oid)
     from pg_constraint c
    where c.conrelid = 'public.dossier_ai_request_outcomes'::regclass
      and c.conname = 'dossier_ai_request_outcomes_key'),
  'UNIQUE NULLS NOT DISTINCT (day, operation, outcome, access_kind)',
  'one row per day, operation, outcome and access kind, two null access kinds being the same key'
);
select is(
  (select count(*)::int from pg_constraint c
    where c.conrelid = 'public.dossier_ai_request_outcomes'::regclass and c.contype in ('p', 'f')),
  0,
  'no primary key on a nullable column, no foreign key (no link to an account or a sale)'
);
select is(
  (select current_setting('track_commit_timestamp')),
  'off',
  'commit times are not kept: a row does not tell when it was last incremented'
);

-- Contraintes -----------------------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.dossier_ai_request_outcomes (day, operation, outcome, access_kind, count)
    select '2020-01-10'::date, operation, outcome,
           case when outcome in ('invalid_question', 'no_access') then null else 'analyse' end, 1
      from unnest(array['dossier_question', 'listing_gaps']) operation,
           unnest(array['served', 'served_cached', 'withheld', 'pending', 'excluded', 'no_documents',
                        'invalid_question', 'no_access', 'quota_reached', 'not_configured',
                        'failed']) outcome$$,
  'the eleven outcomes are accepted for both operations'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'dossier_question', 'answered', 'analyse', 1)$$,
  '23514', null,
  'an outcome outside the closed list is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'visit_checks', 'served', 'analyse', 1)$$,
  '23514', null,
  'an operation outside the closed list is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'listing_gaps', 'served', 'premium', 1)$$,
  '23514', null,
  'an access kind outside analyse and unlocked_sale is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'listing_gaps', 'served', null, 1)$$,
  '23514', null,
  'an answered request says by which access'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'dossier_question', 'no_access', 'unlocked_sale', 1)$$,
  '23514', null,
  'a request refused before the right is read has no access kind'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'dossier_question', 'failed', 'analyse', 0)$$,
  '23514', null,
  'a row counts at least one request'
);

-- Droits ----------------------------------------------------------------------------------------------------
select ok(
  (select c.relrowsecurity from pg_class c where c.oid = 'public.dossier_ai_request_outcomes'::regclass)
  and not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'dossier_ai_request_outcomes'
  ),
  'row level security is on, with no policy'
);
select ok(
  not exists (
    select 1
      from unnest(array['anon', 'authenticated', 'service_role']) r,
           unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     where has_table_privilege(r, 'public.dossier_ai_request_outcomes', p)
  ),
  'no API role, service role included, has a direct right on the table: everything goes through the functions'
);
select ok(
  not exists (
    select 1
      from unnest(array[
             'public.record_dossier_ai_request_outcome(text, text, text)',
             'public.purge_dossier_ai_request_outcomes(timestamptz)',
             'public.admin_pilotage_dossier_ai_requests(timestamptz)'
           ]) f,
           unnest(array['anon', 'authenticated', 'public']) r
     where has_function_privilege(r, f, 'EXECUTE')
  )
  and has_function_privilege('service_role', 'public.record_dossier_ai_request_outcome(text, text, text)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.purge_dossier_ai_request_outcomes(timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.admin_pilotage_dossier_ai_requests(timestamptz)', 'EXECUTE'),
  'the writing, purge and reading functions are for the service role only'
);
select is(
  (select bool_and(p.prosecdef and p.proconfig = array['search_path=""'])
     from pg_proc p
    where p.oid in (
      'public.record_dossier_ai_request_outcome(text, text, text)'::regprocedure,
      'public.purge_dossier_ai_request_outcomes(timestamptz)'::regprocedure,
      'public.admin_pilotage_dossier_ai_requests(timestamptz)'::regprocedure
    )),
  true,
  'the three functions are security definer with an empty search_path'
);

-- Écriture : le jour de Paris, calculé en base, par incrément -------------------------------------------------
select is(
  (select array_agg(format_type(t, null) order by n)
     from pg_proc p, unnest(p.proargtypes) with ordinality as a(t, n)
    where p.proname = 'record_dossier_ai_request_outcome' and p.pronamespace = 'public'::regnamespace),
  array['text', 'text', 'text'],
  'the writing function takes the operation, the outcome and the access kind, never a date'
);
-- L'écart ci-dessous ne distingue Paris d'UTC qu'entre minuit et 1 h ou 2 h à Paris : le corps le dit à toute heure.
select ok(
  (select p.prosrc ~ 'statement_timestamp\(\) at time zone ''Europe/Paris''\)::date'
     from pg_proc p
    where p.oid = 'public.record_dossier_ai_request_outcome(text, text, text)'::regprocedure),
  'the day written is the Paris civil day of the statement'
);

create temporary table pgtap_944_before on commit drop as
  select operation, outcome, access_kind, count
    from public.dossier_ai_request_outcomes
   where day = (now() at time zone 'Europe/Paris')::date;
grant all on table pgtap_944_before to public;

set local role service_role;
select public.record_dossier_ai_request_outcome('listing_gaps', 'served_cached', 'unlocked_sale');
select public.record_dossier_ai_request_outcome('listing_gaps', 'served_cached', 'unlocked_sale');
select public.record_dossier_ai_request_outcome('listing_gaps', 'served_cached', 'analyse');
select public.record_dossier_ai_request_outcome('dossier_question', 'no_access', null);
select public.record_dossier_ai_request_outcome('dossier_question', 'no_access', null);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-12', 'listing_gaps', 'served', 'analyse', 1)$$,
  '42501', null,
  'the service role cannot write a row, nor choose its day, outside the writing function'
);
select throws_ok(
  $$select public.record_dossier_ai_request_outcome('listing_gaps', 'served', null)$$,
  '23514', null,
  'the writing function keeps the access kind rule'
);
reset role;

select results_eq(
  $$select now_rows.operation, now_rows.outcome, now_rows.access_kind,
           now_rows.count - coalesce(before.count, 0)
      from public.dossier_ai_request_outcomes now_rows
      left join pgtap_944_before before
        on before.operation = now_rows.operation and before.outcome = now_rows.outcome
       and before.access_kind is not distinct from now_rows.access_kind
     where now_rows.day = (now() at time zone 'Europe/Paris')::date
       and now_rows.count <> coalesce(before.count, 0)
     order by 1, 2, 3$$,
  $$values ('dossier_question', 'no_access', null::text, 2),
           ('listing_gaps', 'served_cached', 'analyse', 1),
           ('listing_gaps', 'served_cached', 'unlocked_sale', 2)$$,
  'each call adds one to the row of the Paris day, a null access kind included: one row per key, never one per request'
);

-- Purge -----------------------------------------------------------------------------------------------------
-- p_now = 13/03/2020 12:00 UTC (13 h à Paris) : 90 jours avant, le 14/12/2019, est gardé ; le 13/12/2019 non.
insert into public.dossier_ai_request_outcomes (day, operation, outcome, access_kind, count) values
  ('2019-12-13', 'listing_gaps', 'served', 'analyse', 4),
  ('2019-12-14', 'listing_gaps', 'served', 'analyse', 6);
select is(
  public.purge_dossier_ai_request_outcomes('2020-03-13T12:00:00Z'),
  1,
  'the purge removes the days older than 90 days'
);
select is(
  (select array_agg(day order by day) from public.dossier_ai_request_outcomes
    where day between '2019-12-01' and '2019-12-31'),
  array['2019-12-14'::date],
  'the day exactly 90 days old is kept, the one before is gone'
);

-- Lecture du pilotage ---------------------------------------------------------------------------------------
-- p_now = 31/07/2020 22:30 UTC, déjà le 01/08 à Paris : la fenêtre va du 03/07 au 01/08 compris.
insert into public.dossier_ai_request_outcomes (day, operation, outcome, access_kind, count) values
  ('2020-08-01', 'dossier_question', 'served', 'analyse', 7),
  ('2020-07-03', 'dossier_question', 'served', 'unlocked_sale', 5),
  ('2020-07-20', 'dossier_question', 'no_access', null, 3),
  ('2020-07-20', 'listing_gaps', 'withheld', 'analyse', 2),
  ('2020-07-02', 'listing_gaps', 'withheld', 'analyse', 40),
  ('2020-08-02', 'dossier_question', 'served', 'analyse', 40);
select is(
  public.admin_pilotage_dossier_ai_requests('2020-07-31T22:30:00Z'),
  '{"last_30_days": [
     {"operation": "dossier_question", "outcome": "no_access", "count": 3},
     {"operation": "dossier_question", "outcome": "served", "count": 12},
     {"operation": "listing_gaps", "outcome": "withheld", "count": 2}
   ]}'::jsonb,
  'the last 30 Paris days, today included: sums by operation and outcome, access kinds merged, no day, no access kind, no identifier'
);
select is(
  public.admin_pilotage_dossier_ai_requests('2000-01-01T00:00:00Z'),
  '{"last_30_days": []}'::jsonb,
  'a window without any request is an empty list'
);

select * from finish();
rollback;
