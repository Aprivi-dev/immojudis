-- Invariant du dépôt : la RLS est active sur toutes les tables du schéma public, celui que l'API expose. Seules les
-- tables d'une extension (spatial_ref_sys de PostGIS) sont laissées de côté : elles ne nous appartiennent pas et ne
-- portent aucune donnée du site. Une table ajoutée sans `enable row level security` fait échouer ce test.
begin;

select plan(2);

select cmp_ok(
  (
    select count(*)::integer from pg_catalog.pg_class relation
    where relation.relnamespace = 'public'::regnamespace and relation.relkind in ('r', 'p')
  ),
  '>', 100,
  'the tables of the public schema are read'
);

select is(
  (
    select array_agg(relation.relname::text order by relation.relname)
    from pg_catalog.pg_class relation
    where relation.relnamespace = 'public'::regnamespace
      and relation.relkind in ('r', 'p')
      and not relation.relrowsecurity
      and not exists (
        select 1 from pg_catalog.pg_depend dependency
        where dependency.classid = 'pg_catalog.pg_class'::regclass
          and dependency.objid = relation.oid
          and dependency.deptype = 'e'
      )
  ),
  null,
  'row level security is on for every table of the public schema'
);

select * from finish();
rollback;
