-- Lecture directe des ventes par un compte connecté (20270104234630) : les statuts du catalogue ; properties et judicial_sales
-- lues par le seul rôle de service.
begin;
-- L'offre de lancement donne l'accès Analyse à tout compte connecté : coupée ici (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(14);

insert into public.auction_sales (id, source_name, source_url, status, sale_date, sale_procedure, raw_payload)
select ('f9830000-0000-4000-8000-00000000000' || position)::uuid, 'pgtap-983',
  'https://example.test/pgtap/983/' || status, status, '2099-01-01T10:00:00Z', '{}'::jsonb, '{}'::jsonb
from unnest(array[
  'upcoming', 'unknown', 'postponed', 'cancelled', 'withdrawn', 'past', 'adjudicated', 'quarantined'
]) with ordinality as listed(status, position);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'pgtap-983-' || name || '@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from (values
  ('f9830000-0000-4000-8000-000000000010', 'analyse'),
  ('f9830000-0000-4000-8000-000000000011', 'gratuit'),
  ('f9830000-0000-4000-8000-000000000012', 'admin')
) as account(id, name);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('f9830000-0000-4000-8000-000000000010', 'analyse', 'active', now() + interval '30 days');
update public.user_profiles set user_role = 'admin' where user_id = 'f9830000-0000-4000-8000-000000000012';

select ok(
  not exists (
    select 1
    from unnest(array['anon', 'authenticated']) as client(role_name),
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as privilege(name)
    where has_table_privilege(client.role_name, relation, privilege.name)
  )
  and not has_any_column_privilege('anon', relation, 'SELECT')
  and not has_any_column_privilege('authenticated', relation, 'SELECT'),
  relation || ' : aucun droit pour anon et authenticated'
)
from unnest(array['public.properties', 'public.judicial_sales']) as tables(relation);
select ok(
  has_table_privilege('service_role', relation, 'SELECT')
    and has_table_privilege('service_role', relation, 'INSERT')
    and has_table_privilege('service_role', relation, 'UPDATE'),
  relation || ' : le rôle de service lit et écrit'
)
from unnest(array['public.properties', 'public.judicial_sales']) as tables(relation);

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'f9830000-0000-4000-8000-000000000010';

select is(
  (select array_agg(status order by status) from public.auction_sales where source_name = 'pgtap-983'),
  array['postponed', 'unknown', 'upcoming'],
  'un compte Analyse lit les seuls statuts du catalogue'
);
select is(
  (select count(*) from public.auction_sales where id = ('f9830000-0000-4000-8000-00000000000' || position)::uuid),
  0::bigint,
  status || ' : aucune ligne, comme une vente introuvable'
)
from unnest(array['cancelled', 'withdrawn', 'past', 'adjudicated', 'quarantined', 'introuvable'])
  with ordinality as closed(status, rank),
  lateral (select rank + 3 as position) as sale;
select is(
  (select count(*) from public.v_auction_sales_app where source_name = 'pgtap-983'),
  3::bigint,
  'le catalogue Analyse liste les mêmes ventes'
);

set local "request.jwt.claim.sub" = 'f9830000-0000-4000-8000-000000000011';
select is(
  (select count(*) from public.auction_sales where source_name = 'pgtap-983'),
  0::bigint,
  'un compte gratuit ne lit aucune ligne'
);

set local "request.jwt.claim.sub" = 'f9830000-0000-4000-8000-000000000012';
select is(
  (select count(*) from public.auction_sales where source_name = 'pgtap-983'),
  8::bigint,
  'l''administrateur lit toutes les lignes'
);

select * from finish();
rollback;
