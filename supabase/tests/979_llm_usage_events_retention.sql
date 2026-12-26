-- Journal technique des appels aux modèles (20270104234000) : effacé 6 mois après l'appel, par lots bornés, sans
-- jamais rouvrir un appel dont l'issue est encore ouverte ou incertaine.
begin;

select plan(8);

delete from public.llm_usage_events;

select ok(
  not has_function_privilege('anon', 'public.purge_llm_usage_events(timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.purge_llm_usage_events(timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.purge_llm_usage_events(timestamptz)', 'EXECUTE'),
  'only the service role runs the purge'
);

insert into public.llm_usage_events (model, request_kind, request_status, request_key, created_at)
values
  ('old-done', 'test', 'succeeded', null, now() - interval '6 months 1 second'),
  ('old-open', 'test', 'reserved', 'key-old', now() - interval '6 months 1 day'),
  ('old-uncertain', 'test', 'ambiguous', 'key-old', now() - interval '7 months'),
  ('kept-done', 'test', 'succeeded', null, now() - interval '6 months' + interval '1 minute'),
  ('kept-open', 'test', 'reserved', 'key-open', now() - interval '29 minutes'),
  ('kept-uncertain', 'test', 'ambiguous', 'key-uncertain', now() - interval '29 minutes');

select is(public.purge_llm_usage_events(now()), 3, 'the calls older than 6 months are deleted and counted');
select results_eq(
  'select model from public.llm_usage_events order by model',
  $$values ('kept-done'), ('kept-open'), ('kept-uncertain')$$,
  'the later calls are kept'
);
select is(
  public.purge_llm_usage_events(now() + interval '1 year'), 0,
  'a date in the future does not shorten the retention period'
);
select throws_ok(
  $$select public.reserve_llm_request('replicate', 'm', 'test', p_request_key => 'key-open')$$,
  'P0001', null, 'a call still open blocks the same request after the purge'
);
select throws_ok(
  $$select public.reserve_llm_request('replicate', 'm', 'test', p_request_key => 'key-uncertain')$$,
  'P0001', null, 'a call of uncertain outcome blocks the same request after the purge'
);

-- Un passage est borné : le reste, le plus récent, part au passage suivant.
insert into public.llm_usage_events (model, request_kind, created_at)
select 'batch', 'test', now() - interval '7 months' - make_interval(secs => n)
from generate_series(1, 50001) n;
select is(public.purge_llm_usage_events(), 50000, 'one run deletes a bounded batch');
select results_eq(
  $$select created_at from public.llm_usage_events where model = 'batch'$$,
  $$select now() - interval '7 months' - interval '1 second'$$,
  'the oldest rows go first'
);

select * from finish();
rollback;
