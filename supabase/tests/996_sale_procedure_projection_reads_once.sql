-- app_private.sale_procedure_without_listing_source (20270105001000) nettoie la procédure une seule fois par vente. Ce
-- qu'elle garde et retire est vérifié par supabase/tests/902 et par le test de parité Vitest.
begin;
select plan(4);

-- Compte les nettoyages : même fonction, rendue sans récursion pour ce test (annulée par le rollback).
create sequence app_private.cleanings_996;
create or replace function app_private.jsonb_without_source_url_keys(p_value jsonb)
returns jsonb
language plpgsql
immutable
parallel safe
security invoker
set search_path = ''
as $$
begin
  perform pg_catalog.nextval('app_private.cleanings_996');
  return p_value;
end;
$$;

create temporary table procedures_996 on commit drop as
select '{"verification": {"case_sources": [
  {"kind": "listing", "url": "https://annonce.example/996"},
  {"kind": "document", "label": "Pièce", "source_name": "source", "url": "https://pieces.example/996"}
]}}'::jsonb as procedure;

select is(
  (select app_private.sale_procedure_without_listing_source(procedure, false) from procedures_996),
  '{"verification": {"case_sources": [{"kind": "document", "label": "Pièce"}]}}'::jsonb,
  'the projection keeps the case document without its source name and address'
);
select is(
  (select case when is_called then last_value else 0 end from app_private.cleanings_996),
  1::bigint,
  'the procedure is cleaned once'
);
select ok(
  (select p.provolatile = 'i' and not p.prosecdef and p.proparallel = 's' and p.proconfig = array['search_path=""']
     from pg_catalog.pg_proc p
    where p.oid = 'app_private.sale_procedure_without_listing_source(jsonb, boolean)'::regprocedure),
  'immutable, parallel safe, security invoker, with an empty search_path'
);
select ok(
  has_function_privilege('authenticated', 'app_private.sale_procedure_without_listing_source(jsonb, boolean)', 'execute')
  and has_function_privilege('service_role', 'app_private.sale_procedure_without_listing_source(jsonb, boolean)', 'execute')
  and not has_function_privilege('anon', 'app_private.sale_procedure_without_listing_source(jsonb, boolean)', 'execute'),
  'open to signed-in accounts and to the service, closed to visitors'
);

select * from finish();
rollback;
