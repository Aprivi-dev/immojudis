-- 20270104230100 : la première collecte d'une adresse est la plus ancienne connue (registre, annuaire, ventes en base) ;
-- une date inconnue le reste. L'index des adresses citées par les annonces sert la recherche et ne retient aucune écriture.
begin;

set local timezone = 'UTC';

select plan(21);

select ok(
  bool_and(
    has_function_privilege('service_role', signature, 'execute')
    and not has_function_privilege('authenticated', signature, 'execute')
    and not has_function_privilege('anon', signature, 'execute')
  ),
  'the reads and the function of the index are open to the server only'
)
from unnest(array[
  'public.information_agent_first_collected_at(text, uuid)',
  'public.information_agent_known_first_collections(text[], uuid[])',
  'app_private.information_agent_sale_addresses(text, text, jsonb)'
]) as signature;

-- Adresses citées par une annonce ------------------------------------------------------------------------------------
select is(
  app_private.information_agent_sale_addresses(
    'Me Dupont dupont@cabinet-976.frTél : 01', 'A@CABINET-976.FRTél, x@y',
    '{"source_blocks": {"a": ["ligne\nb@cabinet-976.fr"], "n": 3}, "source_description": "c@cabinet-976.fr",
      "source_property_features": [{"email": "d@cabinet-976.fr"}], "autre": "e@cabinet-976.fr"}'
  ),
  array['a@cabinet-976.fr', 'b@cabinet-976.fr', 'c@cabinet-976.fr', 'd@cabinet-976.fr', 'dupont@cabinet-976.fr'],
  'the addresses of the contact, the description and the read blocks, without the word that follows'
);
select is(app_private.information_agent_sale_addresses(null, null, null), '{}'::text[], 'an empty listing cites none');
select is(
  app_private.information_agent_sale_addresses(repeat('a', 5000) || '@cabinet-976.fr', null, '[]'), '{}'::text[],
  'a text too long to be an address is not one'
);

-- L'index est construit ici par l'instruction enregistrée, sans « concurrently » (interdit dans une transaction).
do $$
declare
  v_sql text;
begin
  select create_sql into strict v_sql from app_private.concurrent_index_operations
  where operation_key = '20270104230100:auction_sales_contact_addresses_idx';
  if position(' concurrently ' in v_sql) = 0 then
    raise exception 'unexpected statement: %', v_sql;
  end if;
  execute replace(v_sql, ' concurrently ', ' ');
end;
$$;
select is(
  (select pg_get_indexdef(indexrelid) from pg_index
    where indexrelid = 'public.auction_sales_contact_addresses_idx'::regclass and indisvalid),
  'CREATE INDEX auction_sales_contact_addresses_idx ON public.auction_sales USING gin (app_private.information_agent_sale_addresses(lawyer_contact, description, raw_payload))',
  'the registered index is the reviewed one'
);

create function pg_temp.plan_976() returns setof text language plpgsql as $$
begin
  return query execute $q$explain select 1 from public.auction_sales sale
    where app_private.information_agent_sale_addresses(sale.lawyer_contact, sale.description, sale.raw_payload)
      @> array['dupont@cabinet-976.test']$q$;
end;
$$;
-- Le pont exigé avant la suppression d'une vente est vérifié par ses propres tests.
alter table public.auction_sales disable trigger require_outcome_bridge_before_auction_sale_delete;

create function pg_temp.id_976(p_n integer) returns uuid language sql as $$
  select ('97600000-1000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid
$$;
create function pg_temp.sale_976(p_n integer, p_days integer, p_contact text, p_payload jsonb default '{}')
returns uuid language sql as $$
  insert into public.auction_sales (
    id, source_name, source_url, title, status, first_seen_at, created_at, lawyer_contact, raw_payload
  ) values (
    pg_temp.id_976(p_n), 'test', 'https://example.test/976/' || p_n,
    'Vente ' || p_n, 'upcoming', now() - make_interval(days => p_days), now() - make_interval(days => p_days),
    p_contact, p_payload
  ) returning id;
$$;
create function pg_temp.days_976(p_email text, p_n integer) returns integer language sql as $$
  select extract(day from now() - public.information_agent_first_collected_at(p_email, pg_temp.id_976(p_n)))::integer
$$;
create function pg_temp.known_days_976(p_email text, p_n integer) returns integer language sql as $$
  select extract(day from now() - (public.information_agent_known_first_collections(
    array[p_email], array[pg_temp.id_976(p_n)]
  ) ->> p_email)::timestamptz)::integer
$$;
grant execute on function pg_temp.id_976(integer), pg_temp.days_976(text, integer),
  pg_temp.known_days_976(text, integer) to service_role;

select pg_temp.sale_976(1, 5, 'Me Dupont, dupont@cabinet-976.test');
insert into public.information_agent_contacts (
  sale_id, scope_sale_id, email, source_kind, observed_at, observed_by, created_at
) values (pg_temp.id_976(1), pg_temp.id_976(1), 'Dupont@cabinet-976.test', 'sale_listing', now(), 'agent', now());

set local role service_role;
select is(pg_temp.days_976('dupont@cabinet-976.test', 1), 5,
  'an address recorded today was collected with its sale, not today');
select is(pg_temp.known_days_976('dupont@cabinet-976.test', 1), 5, 'the queue reads the same date');
select lives_ok(
  $$update public.auction_sales
    set lawyer_contact = 'Me Dupont, DUPONT@cabinet-976.test', description = repeat('b', 5000) || '@cabinet-976.test'
    where id = pg_temp.id_976(1)$$,
  'the server still writes a sale once the index exists, whatever the text'
);
reset role;

select pg_temp.sale_976(2, 60, null, '{"source_blocks": {"lawyer": "Contact : DUPONT@cabinet-976.test"}}');
select is(pg_temp.days_976('dupont@cabinet-976.test', 1), 60,
  'another sale that cites the address, never examined, dates it');
select is(pg_temp.days_976(' DUPONT@cabinet-976.test ', 1), 60, 'whatever the case and the spaces of the asked address');
select is(pg_temp.known_days_976('dupont@cabinet-976.test', 1), 5,
  'the queue does not search the other sales: never older than the full date');
select is(pg_temp.days_976('autre@cabinet-976.test', 1), 5, 'another address of the firm keeps its own date');

-- Même date par l'index et par la lecture de toute la table ----------------------------------------------------------
set local enable_seqscan = off;
select is(pg_temp.days_976('dupont@cabinet-976.test', 1), 60, 'the index finds the other sale');
select matches(
  (select string_agg(line, ' ') from (
    select pg_temp.plan_976() as line
  ) plan_lines),
  'auction_sales_contact_addresses_idx',
  'the condition of the read is the expression of the index'
);
reset enable_seqscan;

-- Registre et annuaire -------------------------------------------------------------------------------------------------
select pg_temp.sale_976(5, 2, null);
insert into public.information_agent_contacts (
  sale_id, scope_sale_id, email, source_kind, observed_at, observed_by, created_at
) values (pg_temp.id_976(5), pg_temp.id_976(5), 'dupont@cabinet-976.test', 'admin_entry', now() - interval '80 days',
  'agent', now() - interval '80 days');
select is(pg_temp.days_976('dupont@cabinet-976.test', 1), 80, 'the registry dates the address, every sale included');
select is(pg_temp.known_days_976('dupont@cabinet-976.test', 1), 80, 'the queue reads the registry too');
insert into public.referenced_lawyers (display_name, email, created_at)
values ('Avocat 976', 'Referencee@cabinet-976.test', now() - interval '40 days');
select is(pg_temp.days_976('referencee@cabinet-976.test', 1), 40, 'the directory of referenced lawyers dates its address');

-- Date inconnue ------------------------------------------------------------------------------------------------------
select is(pg_temp.days_976('dupont@cabinet-976.test', 99), null, 'an unknown sale gives no date');
select pg_temp.sale_976(3, 3, 'martin@cabinet-976.test');
select pg_temp.sale_976(4, 3, 'martin@cabinet-976.test');
update public.auction_sales set first_seen_at = null, created_at = null where id = pg_temp.id_976(4);
select is(pg_temp.days_976('martin@cabinet-976.test', 3), null,
  'a sale without a date that cites the address leaves the date unknown');
select is(
  public.information_agent_known_first_collections(array['martin@cabinet-976.test'], array[pg_temp.id_976(4)]),
  '{}'::jsonb,
  'the queue leaves an unknown date out'
);

-- Limite écrite dans la migration --------------------------------------------------------------------------------------
delete from public.auction_sales where id = pg_temp.id_976(4);
select is(pg_temp.days_976('martin@cabinet-976.test', 3), 3, 'only the sales still in the database date an address');

select * from finish();

rollback;
