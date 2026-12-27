-- Changements et instantanés des ventes suivies (20270104234710) : lus et écrits par le seul rôle de service.
begin;

select plan(9);

select ok(
  not exists (
    select 1
    from unnest(array['anon', 'authenticated']) as client(role_name),
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as privilege(name)
    where has_table_privilege(client.role_name, relation, privilege.name)
  ),
  relation || ' : aucun droit de table pour anon et authenticated'
)
from unnest(array['public.user_sale_watch_snapshots', 'public.user_sale_change_events']) as tables(relation);

select ok(
  not exists (
    select 1
    from unnest(array['anon', 'authenticated']) as client(role_name),
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) as privilege(name)
    where has_any_column_privilege(client.role_name, relation, privilege.name)
  ),
  relation || ' : aucun droit de colonne pour anon et authenticated'
)
from unnest(array['public.user_sale_watch_snapshots', 'public.user_sale_change_events']) as tables(relation);

select ok(
  has_table_privilege('service_role', relation, 'SELECT')
    and has_table_privilege('service_role', relation, 'INSERT')
    and has_table_privilege('service_role', relation, 'UPDATE')
    and has_table_privilege('service_role', relation, 'DELETE'),
  relation || ' : le rôle de service lit et écrit'
)
from unnest(array['public.user_sale_watch_snapshots', 'public.user_sale_change_events']) as tables(relation);

select ok(
  (select bool_and(relrowsecurity) from pg_class
   where oid in ('public.user_sale_watch_snapshots'::regclass, 'public.user_sale_change_events'::regclass)),
  'la sécurité au niveau des lignes reste active'
);

select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public' and tablename in ('user_sale_watch_snapshots', 'user_sale_change_events')
     and roles && array['anon', 'public']::name[]),
  0,
  'aucune politique n''ouvre ces lignes à un visiteur'
);

set local role authenticated;

select throws_ok(
  'select 1 from public.user_sale_change_events',
  '42501',
  null,
  'un compte connecté ne lit pas la table directement'
);

select * from finish();
rollback;
