-- Ventes masquées sans date exploitable (20270104170000) : la liste, sur les vraies tables et avec le rôle de la purge. Les cas
-- de chaque contrôle sont dans services/data-pipeline/tests/test_undated_sales_purge_postgres.py.
begin;

select plan(6);

select ok(
  not has_function_privilege('anon', signature, 'execute')
  and not has_function_privilege('authenticated', signature, 'execute')
  and has_function_privilege('service_role', signature, 'execute'),
  'only the service role calls ' || signature
) from unnest(array[
  'app_private.undated_sales_without_deadline(timestamptz)',
  'app_private.text_states_day_from(text, timestamptz)',
  'app_private.postponed_margin()'
]) as signature;

create function pg_temp.sale(p_n integer) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8970-' || lpad(p_n::text, 12, '0'))::uuid $$;

-- Toutes sans date de vente. 4 : au catalogue (fiche de l'État revue aujourd'hui). 9 : rien n'est enregistré de ses sources.
create temporary table expected (n integer, status text, raw jsonb, observations jsonb, verdict text);
insert into expected values
  (1, 'withdrawn', '{}', '[]', 'due'),
  (2, 'withdrawn', '{}', '[]', 'shown_recently'),
  (3, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (4, 'upcoming', jsonb_build_object('source_name', 'cessions_etat', 'state_listing', jsonb_build_object(
     'active', true, 'observed_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))), '[]', 'not listed'),
  (5, 'quarantined', '{}', '[]', 'not_inventoried_since'),
  (6, 'withdrawn', '{}', '[{"title": "?"}]', 'source_unknown'),
  (7, 'unknown', '{}', '[]', 'date_to_come'),
  (8, 'postponed', '{}', '[]', 'date_to_come'),
  (9, 'postponed', null, null, 'due');
insert into public.auction_sales (
  id, source_name, source_url, source_urls, title, status, sale_date, raw_payload, observations, last_seen_at
)
select pg_temp.sale(n), 'retention-970', 'https://example.test/r970/' || n,
       case when n <> 9 then jsonb_build_array('https://www.example.test/r970/' || n) end, 'Sale ' || n, status, null,
       coalesce(raw, 'null'), coalesce(observations, 'null'), now() - interval '60 days'
  from expected;
insert into app_private.auction_sale_source_presence (
  sale_id, source_name, availability, state, absent_inventories, absent_since, checked_at
)
select pg_temp.sale(n), 'retention-970', 'available', case when n = 3 then 'present' else 'absent' end,
       case when n = 3 then 0 else 2 end,
       case n when 3 then null when 2 then now() - interval '29 days' else now() - interval '31 days' end,
       case when n = 5 then now() - interval '20 days' else now() end
  from expected
on conflict (sale_id, source_name) do update
  set state = excluded.state, absent_inventories = excluded.absent_inventories, absent_since = excluded.absent_since,
      checked_at = excluded.checked_at;

-- 7 : date publiée par l'agent d'information. 8 : date reçue, en attente de relecture (sans son dossier ni son message).
insert into public.information_agent_fact_publications (fact_id, sale_id, fact_key, new_values, actor_kind, policy_version, recipient_kind)
values (gen_random_uuid(), pg_temp.sale(7), 'sale_date',
        jsonb_build_object('sale_date', to_char(now() + interval '20 days', 'YYYY-MM-DD')), 'admin', null, 'source_contact');
set local session_replication_role = replica;
insert into public.information_agent_fact_candidates (case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence)
values (gen_random_uuid(), gen_random_uuid(), pg_temp.sale(8), 'sale_date',
        jsonb_build_object('value', to_char(now() + interval '20 days', 'YYYY-MM-DD')), 'date', 0.9);
set local session_replication_role = origin;

set local role service_role;
create temporary table found on commit drop as
select sale_id, case when due then 'due' else kept_by end as verdict from app_private.undated_sales_without_deadline(now());
create temporary table queued on commit drop as select due.id from app_private.sales_due_for_purge(now()) as due(id);
reset role;
select results_eq(
  $$ select n, coalesce(found.verdict, 'not listed') from expected left join found on found.sale_id = pg_temp.sale(n) order by n $$,
  $$ select n, verdict from expected order by n $$,
  'every control keeps its sale, and only the sales without any doubt are due'
);
select is(
  (select array_agg(id order by id) from queued where id in (select pg_temp.sale(n) from expected)),
  array[pg_temp.sale(1), pg_temp.sale(9)], 'the purge reads the due sales of the list, and only them'
);

select is(
  array[app_private.text_states_day_from('2027-01-03T23:00:00+00:00', '2027-01-03 12:00+00'),
        app_private.text_states_day_from('2027-01-02', '2027-01-03 12:00+00'),
        app_private.text_states_day_from('jeudi 14 janvier 2027', '2027-12-31 12:00+00'),
        app_private.text_states_day_from('04/01/2027', '2028-01-01 12:00+00'),
        app_private.text_states_day_from(null, now())],
  array[true, false, true, false, false],
  'a day is compared, a text keeps the sale until the end of its year'
);

select * from finish();
rollback;
