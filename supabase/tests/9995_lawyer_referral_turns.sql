-- Tour de rôle des demandes de mise en relation (20270105002401) : l'avocat dont la dernière demande est la plus ancienne,
-- sans tenir compte de la mise en avant payante, même quand les demandes ont été supprimées.
begin;

select plan(9);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values ('c9995000-0000-4000-8000-000000000001', 'buyer-9995@example.test', '{}', '{}', now(), now(), now());
-- 01 : sans mise en avant. 02 : mise en avant payante et priorité d'affichage la plus haute. 03 : en essai.
insert into public.referenced_lawyers (id, status, display_name, paid_placement_status, priority_weight) values
  ('c9995000-1000-4000-8000-000000000001', 'active', 'Me Un', 'not_started', 0),
  ('c9995000-1000-4000-8000-000000000002', 'active', 'Me Deux', 'active', 1000),
  ('c9995000-1000-4000-8000-000000000003', 'active', 'Me Trois', 'trial', 500);

create function pg_temp.next_of(variadic p_ranks integer[]) returns integer language sql as $$
  select right(public.next_lawyer_for_referral(array(
    select ('c9995000-1000-4000-8000-' || lpad(rank::text, 12, '0'))::uuid from unnest(p_ranks) rank
  ))::text, 1)::integer;
$$;
create function pg_temp.request(p_rank integer) returns void language sql as $$
  insert into public.lawyer_referral_requests (requester_id, requested_lawyer_id)
  values ('c9995000-0000-4000-8000-000000000001',
    ('c9995000-1000-4000-8000-' || lpad(p_rank::text, 12, '0'))::uuid);
$$;

select ok(
  has_function_privilege('service_role', 'public.next_lawyer_for_referral(uuid[])', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.next_lawyer_for_referral(uuid[])', 'EXECUTE')
  and not has_function_privilege('anon', 'public.next_lawyer_for_referral(uuid[])', 'EXECUTE')
  and not has_table_privilege('authenticated', 'app_private.lawyer_referral_turns', 'SELECT')
  and not has_table_privilege('anon', 'app_private.lawyer_referral_turns', 'SELECT'),
  'the round robin and its table are closed to the browser roles'
);
select is(pg_temp.next_of(3, 2, 1), 1, 'nobody was asked: the id decides, not the paid placement');
select pg_temp.request(1);
select is(pg_temp.next_of(1, 2, 3), 2, 'a lawyer never asked comes first');
select pg_temp.request(2);
select pg_temp.request(3);
select is(pg_temp.next_of(1, 2, 3), 1, 'then the one whose last request is the oldest');
select is(pg_temp.next_of(2, 3), 2, 'only the lawyers given by the caller count');

update public.lawyer_referral_requests set requested_lawyer_id = requested_lawyer_id, status = 'closed'
where requested_lawyer_id = 'c9995000-1000-4000-8000-000000000001';
select is(pg_temp.next_of(1, 2, 3), 1, 'a change that keeps the lawyer is not a new request');
update public.lawyer_referral_requests set requested_lawyer_id = 'c9995000-1000-4000-8000-000000000001'
where requested_lawyer_id = 'c9995000-1000-4000-8000-000000000003';
select is(pg_temp.next_of(1, 2, 3), 2, 'a request given to another lawyer counts for that lawyer');

delete from public.lawyer_referral_requests where requester_id = 'c9995000-0000-4000-8000-000000000001';
select is(pg_temp.next_of(1, 2, 3), 2, 'the order survives the deletion of the requests');
select is(public.next_lawyer_for_referral(array[]::uuid[]), null, 'without an eligible lawyer, nobody is named');

select * from finish();
rollback;
