-- Décompte des demandes aux lectures par IA (20261223100000) : colonnes exactes (ni horodatage, ni uuid, ni
-- identité, ni séquence, ni valeur par défaut, ni type d'accès), liste fermée des opérations et des issues, clé
-- primaire (jour, opération, issue) et incrément par conflit, jour de Paris calculé en base par une fonction
-- qui ne prend aucune date, droits (service_role seul, par les fonctions) et RLS sans politique, purge à 90
-- jours, lecture agrégée sur les 30 jours complets qui précèdent le jour courant. Les jours écrits à la main
-- sont en 2020, loin de toute donnée réelle ; l'écriture du jour se lit par écart avant / après sur la table
-- entière, sans filtre sur le jour courant (un passage de minuit pendant le test ne change pas l'écart).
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
  array['day date NO', 'operation text NO', 'outcome text NO', 'count integer NO'] collate "C",
  'exactly four columns: day (a date, no time), operation, outcome, count'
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
    where c.conrelid = 'public.dossier_ai_request_outcomes'::regclass and c.contype = 'p'),
  'PRIMARY KEY (day, operation, outcome)',
  'one row per day, operation and outcome'
);
select is(
  (select count(*)::int from pg_constraint c
    where c.conrelid = 'public.dossier_ai_request_outcomes'::regclass and c.contype = 'f'),
  0,
  'no foreign key (no link to an account or a sale)'
);
-- Réglage de la base de test seulement : la production n'est pas lue ici. Les colonnes ne portent ni heure
-- ni compte ; le xmin de la dernière écriture reste lisible par le propriétaire de la base (limite connue).
select is(
  (select current_setting('track_commit_timestamp')),
  'off',
  'in the test database, commit times are not kept'
);

-- Contraintes -----------------------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.dossier_ai_request_outcomes (day, operation, outcome, count)
    select '2020-01-10'::date, operation, outcome, 1
      from unnest(array['dossier_question', 'listing_gaps']) operation,
           unnest(array['served', 'served_cached', 'withheld', 'pending', 'excluded', 'no_documents',
                        'invalid_question', 'no_access', 'quota_reached', 'not_configured',
                        'failed']) outcome$$,
  'the eleven outcomes are accepted for both operations'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-10', 'listing_gaps', 'served', 1)$$,
  '23505', null,
  'a second row for the same day, operation and outcome is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'dossier_question', 'answered', 1)$$,
  '23514', null,
  'an outcome outside the closed list is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'visit_checks', 'served', 1)$$,
  '23514', null,
  'an operation outside the closed list is refused'
);
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-11', 'dossier_question', 'failed', 0)$$,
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
             'public.record_dossier_ai_request_outcome(text, text)',
             'public.purge_dossier_ai_request_outcomes(timestamptz)',
             'public.admin_pilotage_dossier_ai_requests(timestamptz)'
           ]) f,
           unnest(array['anon', 'authenticated', 'public']) r
     where has_function_privilege(r, f, 'EXECUTE')
  )
  and has_function_privilege('service_role', 'public.record_dossier_ai_request_outcome(text, text)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.purge_dossier_ai_request_outcomes(timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.admin_pilotage_dossier_ai_requests(timestamptz)', 'EXECUTE'),
  'the writing, purge and reading functions are for the service role only'
);
select is(
  (select bool_and(p.prosecdef and p.proconfig = array['search_path=""'])
     from pg_proc p
    where p.oid in (
      'public.record_dossier_ai_request_outcome(text, text)'::regprocedure,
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
  array['text', 'text'],
  'the writing function takes the operation and the outcome, never a date'
);
-- L'écart ci-dessous ne lit pas le jour : le corps dit, à toute heure, que c'est le jour civil de Paris.
select ok(
  (select p.prosrc ~ 'statement_timestamp\(\) at time zone ''Europe/Paris''\)::date'
     from pg_proc p
    where p.oid = 'public.record_dossier_ai_request_outcome(text, text)'::regprocedure),
  'the day written is the Paris civil day of the statement'
);

create temporary table pgtap_944_before on commit drop as
  select operation, outcome, sum(count)::int as count
    from public.dossier_ai_request_outcomes
   group by operation, outcome;

set local role service_role;
select public.record_dossier_ai_request_outcome('listing_gaps', 'served_cached');
select public.record_dossier_ai_request_outcome('listing_gaps', 'served_cached');
select public.record_dossier_ai_request_outcome('dossier_question', 'no_access');
select throws_ok(
  $$insert into public.dossier_ai_request_outcomes values ('2020-01-12', 'listing_gaps', 'served', 1)$$,
  '42501', null,
  'the service role cannot write a row, nor choose its day, outside the writing function'
);
select throws_ok(
  $$select public.record_dossier_ai_request_outcome('listing_gaps', 'answered')$$,
  '23514', null,
  'the writing function keeps the closed list'
);
reset role;

select results_eq(
  $$select now_rows.operation, now_rows.outcome, now_rows.count - coalesce(before.count, 0)
      from (select operation, outcome, sum(count)::int as count
              from public.dossier_ai_request_outcomes
             group by operation, outcome) now_rows
      left join pgtap_944_before before
        on before.operation = now_rows.operation and before.outcome = now_rows.outcome
     where now_rows.count <> coalesce(before.count, 0)
     order by 1, 2$$,
  $$values ('dossier_question', 'no_access', 1), ('listing_gaps', 'served_cached', 2)$$,
  'each call adds one request to its operation and outcome, nothing else changes'
);

-- Purge -----------------------------------------------------------------------------------------------------
-- p_now = 13/03/2020 12:00 UTC (13 h à Paris) : 90 jours avant, le 14/12/2019, est gardé ; le 13/12/2019 non.
insert into public.dossier_ai_request_outcomes (day, operation, outcome, count) values
  ('2019-12-13', 'listing_gaps', 'served', 4),
  ('2019-12-14', 'listing_gaps', 'served', 6);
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
-- Les deux membres sont lus sur le même instantané : le compte est celui d'avant la purge.
select is(
  public.purge_dossier_ai_request_outcomes(null),
  (select count(*)::int from public.dossier_ai_request_outcomes
    where day < (now() at time zone 'Europe/Paris')::date - 90),
  'a null date purges as of now, like the reading'
);

-- Lecture du pilotage ---------------------------------------------------------------------------------------
-- p_now = 31/07/2020 22:30 UTC, déjà le 01/08 à Paris : la fenêtre va du 02/07 au 31/07 compris, le 01/08
-- (aujourd'hui à Paris) n'est pas lu.
insert into public.dossier_ai_request_outcomes (day, operation, outcome, count) values
  ('2020-08-01', 'dossier_question', 'served', 7),
  ('2020-07-31', 'dossier_question', 'served', 4),
  ('2020-07-02', 'dossier_question', 'served', 5),
  ('2020-07-20', 'dossier_question', 'no_access', 3),
  ('2020-07-20', 'listing_gaps', 'withheld', 2),
  ('2020-07-01', 'listing_gaps', 'withheld', 40),
  ('2020-08-02', 'dossier_question', 'served', 40);
select is(
  public.admin_pilotage_dossier_ai_requests('2020-07-31T22:30:00Z'),
  '{"last_30_days": [
     {"operation": "dossier_question", "outcome": "no_access", "count": 3},
     {"operation": "dossier_question", "outcome": "served", "count": 9},
     {"operation": "listing_gaps", "outcome": "withheld", "count": 2}
   ]}'::jsonb,
  'the 30 full Paris days before today: sums by operation and outcome, no day, no identifier'
);
-- Le 01/08 à 23 h 59 à Paris, la ligne du 01/08 (7) n'est pas lue : 4 + 5. À minuit, le 02/08 commence, la
-- fenêtre va du 03/07 au 01/08 : 7 + 4.
select is(
  (select array_agg(
            (select (e ->> 'count')::int
               from jsonb_array_elements(public.admin_pilotage_dossier_ai_requests(at) -> 'last_30_days') e
              where e ->> 'operation' = 'dossier_question' and e ->> 'outcome' = 'served')
            order by at)
     from unnest(array['2020-08-01T21:59:00Z', '2020-08-01T22:00:00Z']::timestamptz[]) at),
  array[9, 11],
  'a row of the current Paris day is read from the next day only'
);
select is(
  public.admin_pilotage_dossier_ai_requests('2000-01-01T00:00:00Z'),
  '{"last_30_days": []}'::jsonb,
  'a window without any request is an empty list'
);

select * from finish();
rollback;
