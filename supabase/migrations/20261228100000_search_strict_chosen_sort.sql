begin;

set local lock_timeout = '5s';

-- Recherche publique (visiteurs) : un tri choisi range les ventes selon ce seul critère.
--
-- app_private.search_auction_sales_preview_v3 et _v4 (appelées par les fonctions publiques du même nom,
-- inchangées) plaçaient toujours les ventes localisées avant les autres (counted.coordinates_rank), quel que
-- soit le tri. Désormais :
--   * tri par défaut (completeness_desc, score_desc, tout tri inconnu, p_sort nul) : inchangé, ventes
--     localisées d'abord, palier de complétude décroissant, date de vente croissante, identifiant ;
--   * date_asc / date_desc, price_asc / price_desc, surface_desc : le critère seul, valeurs absentes en
--     dernier, puis l'identifiant (ordre total : pagination par décalage sans saut ni répétition).
-- Un p_sort nul donnait jusqu'ici « rang de position, identifiant » (les case du tri par défaut devenaient
-- nuls) : il donne maintenant l'ordre par défaut complet. Les comptes connectés suivent la même règle
-- (applySearchOrder, src/lib/queries.ts), et src/app/classement-des-annonces/page.tsx la décrit.
--
-- Les deux corps sont écrits en entier (une migration n'exécute pas de SQL assemblé). Chacun est la dernière
-- définition statique (20261024100000) avec la réécriture faite depuis sur place par 20261027100200 : repli
-- de visibilité par app_private.sale_catalogue_projection_is_live et commentaire qui le décrit. Seul l'order
-- by change. Signature, type de retour, SECURITY DEFINER, search_path vide et droits sont identiques ; les
-- fonctions publiques v3 et v4, v1, v2 et les vues ne sont pas touchées.
--
-- Garde, avant toute écriture : empreinte md5 du corps en place (pg_proc.prosrc) de chaque fonction. Deux
-- empreintes seulement sont acceptées : celle du point de départ (20261024100000 puis la réécriture de
-- 20261027100200, vérifiée en rejouant ces textes sur une base jetable) et celle du corps écrit ici (migration
-- rejouée). Tout autre corps fait échouer la migration, sans rien installer, au lieu d'écraser une
-- modification faite hors migration.
--
-- Verrous : seulement ceux des deux fonctions, le temps du remplacement ; aucune table ni aucune ligne n'est
-- touchée. Compatible avec le code en ligne avant elle (mêmes colonnes, mêmes paramètres ; seul l'ordre des
-- tris choisis change pour les visiteurs).
--
-- Retour arrière : une nouvelle migration qui remet counted.coordinates_rank en tête de l'order by.

do $guard$
declare
  found_md5 text;
  expected record;
begin
  for expected in
    select * from (values
      -- (signature, point de départ, cette migration déjà appliquée)
      ('app_private.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)',
        'f9f7690ad4d2e58bc310447c8e33c583', 'a688a47d4594f83d153d0953fe78477e'),
      ('app_private.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date)',
        'e4e8ee187e144f91d760edeca6186f4d', '9b649572cb77e0ca3aec58f0e55e446b')
    ) as t(signature, start_md5, applied_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = pg_catalog.to_regprocedure(expected.signature);
    if found_md5 is distinct from expected.start_md5 and found_md5 is distinct from expected.applied_md5 then
      raise exception using
        errcode = '55000',
        message = format(
          'Unexpected body for %s (md5 %s); the strict chosen sort was not installed.', expected.signature, found_md5
        );
    end if;
  end loop;
end;
$guard$;

create or replace function app_private.search_auction_sales_preview_v3(
  p_departments text[] default null::text[],
  p_city text default null::text,
  p_postal_code text default null::text,
  p_tribunal text default null::text,
  p_keywords text[] default null::text[],
  p_property_types text[] default null::text[],
  p_min_price numeric default null::numeric,
  p_max_price numeric default null::numeric,
  p_min_surface numeric default null::numeric,
  p_max_surface numeric default null::numeric,
  p_min_bedrooms integer default null::integer,
  p_min_bathrooms integer default null::integer,
  p_occupancy_status text default null::text,
  p_min_score numeric default null::numeric,
  p_statuses text[] default null::text[],
  p_north double precision default null::double precision,
  p_south double precision default null::double precision,
  p_east double precision default null::double precision,
  p_west double precision default null::double precision,
  p_sort text default 'score_desc'::text,
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null::text
)
returns table(
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamp with time zone,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if coalesce(cardinality(p_departments), 0) > 220
    or coalesce(cardinality(p_keywords), 0) > 5
    or coalesce(cardinality(p_property_types), 0) > 8
    or coalesce(cardinality(p_statuses), 0) > 4
    or coalesce((select max(length(item.value)) from unnest(p_departments) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_keywords) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_property_types) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_statuses) as item(value)), 0) > 40
    or length(coalesce(p_city, '')) > 120
    or length(coalesce(p_postal_code, '')) > 16
    or length(coalesce(p_tribunal, '')) > 160
    or length(coalesce(p_sort, '')) > 32
    or coalesce(p_limit, 24) < 1
    or coalesce(p_limit, 24) > 100
    or coalesce(p_offset, 0) < 0
    or coalesce(p_offset, 0) > 10000 then
    raise exception using errcode = '22023', message = 'Invalid or oversized preview search parameters.';
  end if;

  if (
    p_occupancy_status is not null
    or p_min_score is not null
    or p_north is not null
    or p_south is not null
    or p_east is not null
    or p_west is not null
  ) then
    raise exception using errcode = '42501', message = 'Protected filters are not available in the public preview.';
  end if;

  if p_sale_venue_type is not null and p_sale_venue_type not in ('tribunal', 'notary', 'state', 'unknown') then
    raise exception using errcode = '22023', message = 'Invalid sale type.';
  end if;

  return query
  with filtered as (
    select
      case
        when s.latitude is null or s.longitude is null then 1
        else 0
      end as coordinates_rank,
      s.id,
      s.starting_price_eur,
      s.sale_date,
      s.app_surface_m2,
      s.sale_venue_type,
      s.sale_verification_status,
      s.city,
      s.department,
      s.property_type,
      s.app_surface_kind,
      s.rooms_count,
      s.bedrooms_count,
      s.bathrooms_count,
      round(s.latitude::numeric, 2)::double precision as latitude,
      round(s.longitude::numeric, 2)::double precision as longitude,
      s.catalogue_thumbnail_url as thumbnail_url,
      -- Pas encore évaluée = palier bas.  Seul le palier est lu, jamais le score.
      coalesce(completeness.tier, 0)::smallint as completeness_tier
    from public.auction_sales s
    left join public.tribunals t on t.code = s.tribunal_code
    left join public.auction_sale_listing_completeness completeness on completeness.sale_id = s.id
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      -- Même règle que app_private.sale_catalogue_projection_is_live, en colonnes seules : ni raw_payload ni détoastage.
      and (
        case
          when s.catalogue_expiry_materialized and s.catalogue_expiry_deadline is not null
            then s.catalogue_expiry_deadline > current_timestamp
          else app_private.sale_catalogue_projection_is_live(s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date, s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate)
        end
      )
      and not s.catalogue_quarantined
      and (
        p_sale_venue_type is null
        or s.sale_venue_type = p_sale_venue_type
        or (p_sale_venue_type = 'unknown' and s.sale_venue_type = 'online')
      )
      and (
        p_departments is null
        or extensions.unaccent(lower(coalesce(s.department, ''))) = any (
          select extensions.unaccent(lower(department.value))
          from unnest(p_departments) as department(value)
        )
      )
      and (
        p_city is null
        or extensions.unaccent(lower(coalesce(s.city, '')))
          like '%' || extensions.unaccent(lower(p_city)) || '%'
      )
      and (p_postal_code is null or s.postal_code = p_postal_code)
      and (
        p_tribunal is null
        or extensions.unaccent(lower(concat_ws(
          ' ',
          s.tribunal,
          s.tribunal_code,
          t.canonical_name,
          t.city
        ))) like '%' || extensions.unaccent(lower(p_tribunal)) || '%'
      )
      and (
        p_keywords is null
        or not exists (
          select 1
          from unnest(p_keywords) as keyword(value)
          where position(
            extensions.unaccent(lower(keyword.value))
            in extensions.unaccent(lower(concat_ws(
              ' ',
              s.city,
              s.department,
              s.postal_code,
              s.tribunal,
              s.tribunal_code,
              t.canonical_name,
              t.city
            )))
          ) = 0
        )
      )
      and (p_property_types is null or s.property_type = any (p_property_types))
      and (p_min_price is null or s.starting_price_eur >= p_min_price)
      and (p_max_price is null or s.starting_price_eur <= p_max_price)
      and (p_min_surface is null or s.app_surface_m2 >= p_min_surface)
      and (p_max_surface is null or s.app_surface_m2 <= p_max_surface)
      and (p_min_bedrooms is null or s.bedrooms_count >= p_min_bedrooms)
      and (p_min_bathrooms is null or s.bathrooms_count >= p_min_bathrooms)
      and (p_occupancy_status is null or s.occupancy_status = p_occupancy_status)
      and (p_min_score is null or s.investment_score >= p_min_score)
      and (p_statuses is null or s.status = any (p_statuses))
      and (p_north is null or s.latitude <= p_north)
      and (p_south is null or s.latitude >= p_south)
      and (p_east is null or s.longitude <= p_east)
      and (p_west is null or s.longitude >= p_west)
  ),
  counted as (
    select
      filtered.*,
      count(*) over () as total_count
    from filtered
  )
  select
    counted.id,
    counted.starting_price_eur,
    counted.total_count,
    counted.sale_venue_type,
    counted.sale_verification_status,
    counted.city,
    counted.department,
    counted.property_type,
    counted.sale_date::timestamptz,
    counted.app_surface_m2::numeric,
    counted.app_surface_kind,
    counted.rooms_count,
    counted.bedrooms_count,
    counted.bathrooms_count,
    counted.latitude,
    counted.longitude,
    counted.thumbnail_url,
    counted.completeness_tier
  from counted
  order by
    -- Tri par défaut (tout p_sort inconnu ou nul, dont 'completeness_desc' et 'score_desc') : ventes
    -- localisées d'abord, palier de complétude décroissant, date de vente croissante (ci-dessous),
    -- identifiant. Un tri choisi (date, prix, surface) range selon ce seul critère, valeurs absentes
    -- en dernier, puis par identifiant : la position sur la carte n'y compte pas.
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.coordinates_rank end,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.completeness_tier end desc nulls last,
    case when p_sort = 'date_asc' then counted.sale_date end asc nulls last,
    case when p_sort = 'date_desc' then counted.sale_date end desc nulls last,
    case when p_sort = 'price_asc' then counted.starting_price_eur end asc nulls last,
    case when p_sort = 'price_desc' then counted.starting_price_eur end desc nulls last,
    case when p_sort = 'surface_desc' then counted.app_surface_m2 end desc nulls last,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.sale_date end asc nulls last,
    counted.id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

create or replace function app_private.search_auction_sales_preview_v4(
  p_departments text[] default null::text[],
  p_city text default null::text,
  p_postal_code text default null::text,
  p_tribunal text default null::text,
  p_keywords text[] default null::text[],
  p_property_types text[] default null::text[],
  p_min_price numeric default null::numeric,
  p_max_price numeric default null::numeric,
  p_min_surface numeric default null::numeric,
  p_max_surface numeric default null::numeric,
  p_min_bedrooms integer default null::integer,
  p_min_bathrooms integer default null::integer,
  p_occupancy_status text default null::text,
  p_min_score numeric default null::numeric,
  p_statuses text[] default null::text[],
  p_north double precision default null::double precision,
  p_south double precision default null::double precision,
  p_east double precision default null::double precision,
  p_west double precision default null::double precision,
  p_sort text default 'score_desc'::text,
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null::text,
  p_min_sale_date date default null::date,
  p_max_sale_date date default null::date
)
returns table(
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamp with time zone,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if coalesce(cardinality(p_departments), 0) > 220
    or coalesce(cardinality(p_keywords), 0) > 5
    or coalesce(cardinality(p_property_types), 0) > 8
    or coalesce(cardinality(p_statuses), 0) > 4
    or coalesce((select max(length(item.value)) from unnest(p_departments) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_keywords) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_property_types) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_statuses) as item(value)), 0) > 40
    or length(coalesce(p_city, '')) > 120
    or length(coalesce(p_postal_code, '')) > 16
    or length(coalesce(p_tribunal, '')) > 160
    or length(coalesce(p_sort, '')) > 32
    or coalesce(p_limit, 24) < 1
    or coalesce(p_limit, 24) > 100
    or coalesce(p_offset, 0) < 0
    or coalesce(p_offset, 0) > 10000 then
    raise exception using errcode = '22023', message = 'Invalid or oversized preview search parameters.';
  end if;

  if (
    p_occupancy_status is not null
    or p_min_score is not null
    or p_north is not null
    or p_south is not null
    or p_east is not null
    or p_west is not null
  ) then
    raise exception using errcode = '42501', message = 'Protected filters are not available in the public preview.';
  end if;

  if p_sale_venue_type is not null and p_sale_venue_type not in ('tribunal', 'notary', 'state', 'unknown') then
    raise exception using errcode = '22023', message = 'Invalid sale type.';
  end if;

  if p_min_sale_date > p_max_sale_date then
    raise exception using errcode = '22023', message = 'Invalid sale date range.';
  end if;

  return query
  with filtered as (
    select
      case
        when s.latitude is null or s.longitude is null then 1
        else 0
      end as coordinates_rank,
      s.id,
      s.starting_price_eur,
      s.sale_date,
      s.app_surface_m2,
      s.sale_venue_type,
      s.sale_verification_status,
      s.city,
      s.department,
      s.property_type,
      s.app_surface_kind,
      s.rooms_count,
      s.bedrooms_count,
      s.bathrooms_count,
      round(s.latitude::numeric, 2)::double precision as latitude,
      round(s.longitude::numeric, 2)::double precision as longitude,
      s.catalogue_thumbnail_url as thumbnail_url,
      -- Pas encore évaluée = palier bas.  Seul le palier est lu, jamais le score.
      coalesce(completeness.tier, 0)::smallint as completeness_tier
    from public.auction_sales s
    left join public.tribunals t on t.code = s.tribunal_code
    left join public.auction_sale_listing_completeness completeness on completeness.sale_id = s.id
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      -- Même règle que app_private.sale_catalogue_projection_is_live, en colonnes seules : ni raw_payload ni détoastage.
      and (
        case
          when s.catalogue_expiry_materialized and s.catalogue_expiry_deadline is not null
            then s.catalogue_expiry_deadline > current_timestamp
          else app_private.sale_catalogue_projection_is_live(s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date, s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate)
        end
      )
      and not s.catalogue_quarantined
      and (
        p_sale_venue_type is null
        or s.sale_venue_type = p_sale_venue_type
        or (p_sale_venue_type = 'unknown' and s.sale_venue_type = 'online')
      )
      and (
        p_departments is null
        or extensions.unaccent(lower(coalesce(s.department, ''))) = any (
          select extensions.unaccent(lower(department.value))
          from unnest(p_departments) as department(value)
        )
      )
      and (
        p_city is null
        or extensions.unaccent(lower(coalesce(s.city, '')))
          like '%' || extensions.unaccent(lower(p_city)) || '%'
      )
      and (p_postal_code is null or s.postal_code = p_postal_code)
      and (
        p_tribunal is null
        or extensions.unaccent(lower(concat_ws(
          ' ',
          s.tribunal,
          s.tribunal_code,
          t.canonical_name,
          t.city
        ))) like '%' || extensions.unaccent(lower(p_tribunal)) || '%'
      )
      and (
        p_keywords is null
        or not exists (
          select 1
          from unnest(p_keywords) as keyword(value)
          where position(
            extensions.unaccent(lower(keyword.value))
            in extensions.unaccent(lower(concat_ws(
              ' ',
              s.city,
              s.department,
              s.postal_code,
              s.tribunal,
              s.tribunal_code,
              t.canonical_name,
              t.city
            )))
          ) = 0
        )
      )
      and (p_property_types is null or s.property_type = any (p_property_types))
      and (p_min_sale_date is null or s.sale_date >= (p_min_sale_date::timestamp at time zone 'Europe/Paris'))
      and (p_max_sale_date is null or s.sale_date < ((p_max_sale_date + 1)::timestamp at time zone 'Europe/Paris'))
      and (p_min_price is null or s.starting_price_eur >= p_min_price)
      and (p_max_price is null or s.starting_price_eur <= p_max_price)
      and (p_min_surface is null or s.app_surface_m2 >= p_min_surface)
      and (p_max_surface is null or s.app_surface_m2 <= p_max_surface)
      and (p_min_bedrooms is null or s.bedrooms_count >= p_min_bedrooms)
      and (p_min_bathrooms is null or s.bathrooms_count >= p_min_bathrooms)
      and (p_occupancy_status is null or s.occupancy_status = p_occupancy_status)
      and (p_min_score is null or s.investment_score >= p_min_score)
      and (p_statuses is null or s.status = any (p_statuses))
      and (p_north is null or s.latitude <= p_north)
      and (p_south is null or s.latitude >= p_south)
      and (p_east is null or s.longitude <= p_east)
      and (p_west is null or s.longitude >= p_west)
  ),
  counted as (
    select
      filtered.*,
      count(*) over () as total_count
    from filtered
  )
  select
    counted.id,
    counted.starting_price_eur,
    counted.total_count,
    counted.sale_venue_type,
    counted.sale_verification_status,
    counted.city,
    counted.department,
    counted.property_type,
    counted.sale_date::timestamptz,
    counted.app_surface_m2::numeric,
    counted.app_surface_kind,
    counted.rooms_count,
    counted.bedrooms_count,
    counted.bathrooms_count,
    counted.latitude,
    counted.longitude,
    counted.thumbnail_url,
    counted.completeness_tier
  from counted
  order by
    -- Tri par défaut (tout p_sort inconnu ou nul, dont 'completeness_desc' et 'score_desc') : ventes
    -- localisées d'abord, palier de complétude décroissant, date de vente croissante (ci-dessous),
    -- identifiant. Un tri choisi (date, prix, surface) range selon ce seul critère, valeurs absentes
    -- en dernier, puis par identifiant : la position sur la carte n'y compte pas.
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.coordinates_rank end,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.completeness_tier end desc nulls last,
    case when p_sort = 'date_asc' then counted.sale_date end asc nulls last,
    case when p_sort = 'date_desc' then counted.sale_date end desc nulls last,
    case when p_sort = 'price_asc' then counted.starting_price_eur end asc nulls last,
    case when p_sort = 'price_desc' then counted.starting_price_eur end desc nulls last,
    case when p_sort = 'surface_desc' then counted.app_surface_m2 end desc nulls last,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.sale_date end asc nulls last,
    counted.id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

-- Droits : ceux de 20261024100000, redonnés à l'identique (create or replace les garde déjà).
revoke all on function app_private.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) from public, anon, authenticated;
revoke all on function app_private.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date
) from public, anon, authenticated;
grant execute on function app_private.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) to anon, authenticated, service_role;
grant execute on function app_private.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date
) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
