begin;

set local lock_timeout = '5s';

-- Heure locale des ventes d'outre-mer sur les pages publiques.
--
-- Une vente d'outre-mer porte le fuseau de son lieu (sale_procedure.sale_timezone, écrit par la
-- collecte ; absent en métropole). Les vues des comptes exposent déjà sale_procedure ; les fonctions
-- publiques ont des colonnes fixes et ne rendent pas ce champ. Une seule fonction de lecture le donne
-- pour une liste de ventes, avec la visibilité de get_public_sale_summary : aucune fonction existante ne
-- change de forme. Le site affiche l'heure de Paris tant qu'elle est absente : l'ordre d'application
-- migration / déploiement est libre.

create function app_private.get_public_sale_timezones(p_sale_ids uuid[])
returns table (sale_id uuid, sale_timezone text)
language sql
stable
security definer
set search_path = ''
as $function$
  select s.id, s.sale_procedure->>'sale_timezone'
  from public.auction_sales s
  -- unnest et non p_sale_ids[1:100] : cette tranche rend un tableau à deux dimensions en entier.
  where s.id in (
      select requested.id from pg_catalog.unnest(p_sale_ids) as requested(id) limit 100
    )
    and s.sale_procedure->>'sale_timezone' is not null
    and coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
    and app_private.sale_catalogue_projection_is_live(
      s.catalogue_expiry_materialized,
      s.catalogue_expiry_deadline,
      s.sale_date,
      s.catalogue_expiry_fallback,
      s.catalogue_state_observed_at,
      s.catalogue_state_end_estimate
    )
    and (not s.catalogue_quarantined);
$function$;

revoke all on function app_private.get_public_sale_timezones(uuid[])
  from public, anon, authenticated;
grant execute on function app_private.get_public_sale_timezones(uuid[])
  to anon, authenticated, service_role;

create function public.get_public_sale_timezones(p_sale_ids uuid[])
returns table (sale_id uuid, sale_timezone text)
language sql
stable
set search_path = ''
as $function$
  select * from app_private.get_public_sale_timezones(p_sale_ids);
$function$;

revoke all on function public.get_public_sale_timezones(uuid[]) from public;
grant execute on function public.get_public_sale_timezones(uuid[])
  to anon, authenticated, service_role;

comment on function public.get_public_sale_timezones(uuid[]) is
  'Fuseau (IANA) des ventes d''outre-mer publiquement visibles, cent identifiants au plus par appel ; aucune ligne pour une vente à l''heure de Paris.';

notify pgrst, 'reload schema';

commit;
