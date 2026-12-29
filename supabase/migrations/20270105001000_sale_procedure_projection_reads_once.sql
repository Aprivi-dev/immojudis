begin;

set local lock_timeout = '5s';

-- Procédure de la vente sans la source de l'annonce : même résultat, un seul nettoyage par vente.
--
-- RÈGLE. app_private.sale_procedure_without_listing_source(jsonb, boolean) garde sa signature, ses droits et son résultat
-- (20261123100000). Le retrait des clés « source_url », récursif, est calculé une fois : PostgreSQL recopiait ce calcul à
-- chacun de ses usages dans la fonction. Les vues Découverte et vente débloquée, qui l'appellent, ne changent pas.
--
-- ORDRE : avant ou après le code, sans importance.
-- VERROU : aucun sur les tables. RETOUR ARRIÈRE : reprendre la définition de 20261123100000.

-- Garde de départ : la fonction porte le corps de 20261123100000, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.sale_procedure_without_listing_source(jsonb,boolean)');
  if found_md5 is distinct from '9a87205d880a431f62196510c542dbc6' and found_md5 is distinct from 'bdfdff1765ec06b750b7a1f5a567b43e' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.sale_procedure_without_listing_source(jsonb,boolean) (md5 %s).', found_md5);
  end if;
end
$guard$;

create or replace function app_private.sale_procedure_without_listing_source(
  p_procedure jsonb,
  p_keep_document_urls boolean
)
returns jsonb
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select case
    when pg_catalog.jsonb_typeof(stripped.procedure) = 'object'
      and pg_catalog.jsonb_typeof(stripped.procedure -> 'verification') = 'object'
      and stripped.procedure -> 'verification' ? 'case_sources'
      then pg_catalog.jsonb_set(
        stripped.procedure,
        '{verification,case_sources}',
        coalesce(
          (
            select pg_catalog.jsonb_agg(
              case
                when source.value ->> 'kind' = 'document' then source.value - (
                  case
                    when p_keep_document_urls is true then array['source_name']
                    else array['source_name', 'url']
                  end
                )
                else source.value
              end
              order by source.ordinality
            )
            -- case_sources qui n'est pas un tableau ne garde rien (fermé par défaut).
            from pg_catalog.jsonb_array_elements(
              case
                when pg_catalog.jsonb_typeof(stripped.procedure -> 'verification' -> 'case_sources') = 'array'
                  then stripped.procedure -> 'verification' -> 'case_sources'
                else '[]'::jsonb
              end
            ) with ordinality as source(value, ordinality)
            where source.value ->> 'kind' in ('document', 'official_reference')
          ),
          '[]'::jsonb
        )
      )
    else stripped.procedure
  end
  from (
    -- offset 0 : sans lui, le nettoyage serait recopié, donc refait, à chaque usage de stripped.procedure.
    select app_private.jsonb_without_source_url_keys(p_procedure) as procedure
    offset 0
  ) as stripped;
$$;

revoke all on function app_private.sale_procedure_without_listing_source(jsonb, boolean) from public, anon;
grant execute on function app_private.sale_procedure_without_listing_source(jsonb, boolean)
  to authenticated, service_role;

commit;
