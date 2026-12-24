-- Favoris : une vente gardée après sa date n'est pas une annonce retirée, et n'occupe aucune place du compte gratuit.
--
-- Depuis 20270104125000 et 20270104130000, une vente reportée, aux dates en désaccord ou en ligne sans fin connue reste en base
-- 30 à 180 jours après sa date, masquée. Le favori qui la suit survit donc autant. Avant, la purge le remplaçait en quelques
-- minutes par un instantané (user_followed_sale_snapshots), qui garde le nom de la vente et ne compte pas dans la limite.
--
-- LA LIMITE NE CHANGE PAS (app_private.free_favorite_limit()). Ne comptent plus que les favoris dont la vente existe encore, a
-- quitté le catalogue parce que sa date est passée, et n'est ni annulée, ni retirée, ni en quarantaine. Une vente encore
-- visible, ou retirée pour une autre raison, compte comme avant. Une vente gardée qui retrouve une date compte de nouveau :
-- rien n'est retiré au compte, seul l'ajout suivant est refusé.
--
-- Aucune ligne écrite. Aucune donnée réservée à l'offre Analyse n'est rendue : ni prix d'adjudication, ni titre stocké, qui peut
-- redire une adresse. Le site nomme la vente comme sur ses cartes, par son type, sa surface et sa commune.
--
-- RETOUR ARRIÈRE : rejouer enforce_favorite_quota de 20261028120100, puis drop function public.list_kept_favorite_sales(uuid)
-- et app_private.kept_favorite_sale_ids(uuid). Le site traite alors ces ventes comme des annonces retirées.
begin;

set local lock_timeout = '5s';

-- Le critère, unique : la limite et la page des favoris le lisent ici.
create or replace function app_private.kept_favorite_sale_ids(p_user_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select sale.id
    from public.user_favorites followed
    join public.auction_sales sale on sale.id = followed.sale_id
   where followed.user_id = p_user_id
     and coalesce(sale.status, 'unknown') in ('active', 'upcoming', 'unknown', 'past', 'postponed')
     and sale.sale_date <= pg_catalog.now()
     and not coalesce(sale.catalogue_quarantined, false)
     and not app_private.sale_catalogue_projection_is_live(
       sale.catalogue_expiry_materialized, sale.catalogue_expiry_deadline, sale.sale_date,
       sale.catalogue_expiry_fallback, sale.catalogue_state_observed_at, sale.catalogue_state_end_estimate
     );
$$;

revoke all on function app_private.kept_favorite_sale_ids(uuid) from public, anon, authenticated, service_role;

comment on function app_private.kept_favorite_sale_ids(uuid) is
  'Ventes suivies par ce compte, sorties du catalogue parce que leur date est passée et gardées en base.';

-- Même corps que 20261028120100, sans compter les ventes gardées.
create or replace function app_private.enforce_favorite_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and auth.uid() is distinct from new.user_id then
    raise exception using errcode = '42501', message = 'Favorite owner mismatch.';
  end if;
  if new.user_id is null then
    raise exception using errcode = '23514', message = 'Favorite owner is required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_favorites:' || new.user_id::text, 0)
  );
  -- Existing duplicates must reach the unique constraint, allowing idempotent API retries.
  if exists (
    select 1 from public.user_favorites
    where user_id = new.user_id and sale_id = new.sale_id
  ) then return new; end if;
  if not app_private.has_active_analysis_access(new.user_id)
    and (
      select count(*) from public.user_favorites
      where user_id = new.user_id
        and sale_id not in (select app_private.kept_favorite_sale_ids(new.user_id))
    ) >= app_private.free_favorite_limit() then
    raise exception using errcode = 'P0001', message = 'Quota de 10 favoris gratuits atteint. Retirez un favori pour en ajouter un autre.';
  end if;
  return new;
end;
$$;

revoke all on function app_private.enforce_favorite_quota() from public, anon, authenticated;

create or replace function public.list_kept_favorite_sales(p_user_id uuid)
returns table (
  sale_id uuid,
  postponed boolean,
  city text,
  department text,
  property_type text,
  app_surface_m2 numeric,
  tribunal_name text,
  starting_price_eur numeric,
  sale_date timestamptz,
  lawyer_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select sale.id,
         coalesce(sale.status, '') = 'postponed'
           or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)',
         sale.city, sale.department, sale.property_type, sale.app_surface_m2,
         coalesce(nullif(pg_catalog.btrim(tribunal.canonical_name), ''), sale.tribunal),
         sale.starting_price_eur, sale.sale_date, sale.lawyer_name
    from app_private.kept_favorite_sale_ids(p_user_id) kept(sale_id)
    join public.auction_sales sale on sale.id = kept.sale_id
    left join public.tribunals tribunal on tribunal.code = sale.tribunal_code
   order by sale.sale_date desc, sale.id;
$$;

revoke all on function public.list_kept_favorite_sales(uuid) from public, anon, authenticated;
grant execute on function public.list_kept_favorite_sales(uuid) to service_role;

comment on function public.list_kept_favorite_sales(uuid) is
  'Ventes suivies gardées après leur date, avec les seules colonnes publiques de leurs cartes. Appelée par le serveur du site pour le compte connecté.';

notify pgrst, 'reload schema';

commit;
