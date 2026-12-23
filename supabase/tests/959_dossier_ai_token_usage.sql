-- Jetons des lectures par IA de la fiche (migration 20270103150000) : public.record_dossier_ai_call écrit l'appel et
-- son cumul journalier, public.dossier_ai_token_usage_daily survit à la purge des appels (13 mois), aucun droit direct.
begin;

select plan(15);

delete from public.dossier_ai_call_outcomes;
delete from public.dossier_ai_token_usage_daily;

select is(
  (
    select array_agg(column_row.column_name::text order by column_row.ordinal_position)
    from information_schema.columns column_row
    where column_row.table_schema = 'public' and column_row.table_name = 'dossier_ai_token_usage_daily'
  ),
  array[
    'day', 'operation', 'model', 'calls', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'
  ],
  'the tally keeps a day, an operation, a model and numbers: no account, sale, text or time'
);

select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.dossier_ai_token_usage_daily'::regclass)
  and not exists (
    select 1 from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'dossier_ai_token_usage_daily'
  ),
  'row level security is on, without any policy'
);

select ok(
  not exists (
    select 1
    from unnest(array['anon', 'authenticated', 'service_role']) as api_role
    where has_table_privilege(
      api_role, 'public.dossier_ai_token_usage_daily', 'select, insert, update, delete, truncate'
    )
  ),
  'no API role has a direct right on the tally'
);

select ok(
  (
    select count(*) = 2 and bool_and(
      procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    )
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid in (
      'public.record_dossier_ai_call(text, text, integer, text, integer, integer, integer, integer)'::regprocedure,
      'public.purge_dossier_ai_token_usage(timestamptz)'::regprocedure
    )
  ),
  'both functions are SECURITY DEFINER with an empty search_path, for the service role only'
);

-- Écriture par le site : le rôle service_role, sans droit direct sur le cumul.
set local role service_role;
select lives_ok(
  $$select public.record_dossier_ai_call('dossier_question', 'succeeded', null, 'model-a', 10, 20, 0, 4000)$$,
  'the service role records an answered call'
);
select lives_ok(
  $$select public.record_dossier_ai_call('dossier_question', 'unreadable', null, 'model-a', 5, 7, 4000)$$,
  'an unreadable answer is billed: it is recorded with its tokens, a missing count included'
);
select lives_ok(
  $$select public.record_dossier_ai_call('dossier_question', 'timeout')$$,
  'a call without an answer is recorded without model nor tokens'
);
select lives_ok(
  $$select public.record_dossier_ai_call('listing_gaps', 'succeeded', null, 'model-b', 1, 2, 3, 4)$$,
  'another operation and another model are recorded'
);
reset role;

select results_eq(
  $$select operation, outcome, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
    from public.dossier_ai_call_outcomes order by id$$,
  $$values
    ('dossier_question'::text, 'succeeded'::text, 'model-a'::text, 10, 20, 0, 4000),
    ('dossier_question', 'unreadable', 'model-a', 5, 7, 4000, null),
    ('dossier_question', 'timeout', null, null, null, null, null),
    ('listing_gaps', 'succeeded', 'model-b', 1, 2, 3, 4)$$,
  'one row per call, with its model and its tokens'
);

select results_eq(
  $$select day, operation, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
    from public.dossier_ai_token_usage_daily order by operation$$,
  $$values
    ((now() at time zone 'Europe/Paris')::date, 'dossier_question'::text, 'model-a'::text, 2,
      15::bigint, 27::bigint, 4000::bigint, 4000::bigint),
    ((now() at time zone 'Europe/Paris')::date, 'listing_gaps', 'model-b', 1, 1::bigint, 2::bigint, 3::bigint, 4::bigint)$$,
  'the tally adds the tokens up by Paris day, operation and model; a call without an answer is not in it'
);

select throws_ok(
  $$select public.record_dossier_ai_call('dossier_question', 'succeeded', null, 'model-a', -1, 0, 0, 0)$$,
  '23514',
  null,
  'a negative count is refused'
);
select is(
  (select sum(calls)::integer from public.dossier_ai_token_usage_daily),
  3,
  'a refused call leaves the tally unchanged'
);

-- Purges : celle des appels ne touche pas le cumul ; celle du cumul garde 13 mois.
select public.purge_dossier_ai_call_outcomes(now() + interval '8 days');
select is(
  (select array[(select count(*) from public.dossier_ai_call_outcomes),
                (select count(*) from public.dossier_ai_token_usage_daily)]),
  array[0, 2]::bigint[],
  'the tally outlives the purge of the calls'
);

delete from public.dossier_ai_token_usage_daily;
insert into public.dossier_ai_token_usage_daily
  (day, operation, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
values ('2025-12-02', 'listing_gaps', 'model-a', 1, 1, 1, 1, 1),
       ('2025-12-03', 'listing_gaps', 'model-a', 1, 1, 1, 1, 1),
       ('2027-01-02', 'listing_gaps', 'model-a', 1, 1, 1, 1, 1);
select is(
  public.purge_dossier_ai_token_usage('2027-01-02T23:30:00Z'::timestamptz),
  1,
  'the purge deletes the days older than 13 months, counted in Paris days (already 3 January there)'
);
select is(
  (select min(day) from public.dossier_ai_token_usage_daily),
  '2025-12-03'::date,
  'the day 13 months ago is kept'
);

select * from finish();
rollback;
