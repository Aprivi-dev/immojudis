begin;

set local lock_timeout = '5s';

-- Bande publique d'écart au marché : pas de bande quand l'annonce mentionne un droit partiel (nue-propriété,
-- usufruit, quote-part). Remplace app_private.get_public_sale_market_gap_band (migration 20261101190000),
-- identique hors de deux branches qui rendent un nouveau mot, 'partial_rights'.
--
-- Pourquoi : la valeur estimée est calculée comme pour une pleine propriété. Comparer la mise à prix d'un
-- droit partiel à cette valeur ferait lire un écart qui n'existe pas.
--   * estimation refusée pour ce motif par le code (last_error_code = 'PARTIAL_RIGHTS') : 'partial_rights',
--     quelle que soit l'occupation ;
--   * estimation encore « ready », calculée avant cette règle : 'partial_rights' à la place de 'under',
--     'near' ou 'above'. La base ne contrôle pas l'empreinte de l'entrée : sans cette branche, l'ancienne
--     estimation donnerait encore une bande jusqu'à son recalcul.
--
-- Seuls les trois codes de raw_payload.property_rights.kinds sont lus (services/data-pipeline/src/
-- property_rights.py, src/lib/partial-rights.ts) ; l'extrait de l'annonce (evidence) ne l'est jamais. Pas de
-- clé : aucune mention lue, la bande ne change pas. raw_payload peut être volumineux : la seconde branche est la
-- dernière, elle ne le lit que pour un bien libre à l'estimation fiable.
--
-- app_private.list_public_sale_ids_under_market_range (20261030110000) appelle cette fonction : le filtre « sous la
-- fourchette » ne rend donc plus ces ventes, sans modification.
--
-- Compatibilité : le code en ligne ignore un mot qu'il ne connaît pas (isPublicMarketGapBand) et n'affiche
-- alors aucune bande. Aucune table n'est touchée ni réécrite.

create or replace function app_private.get_public_sale_market_gap_band(p_sale_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  with candidate as (
    select
      s.starting_price_eur::numeric as starting_price,
      s.occupancy_status,
      e.status,
      e.actionable,
      e.comparable_count,
      e.value_p10_eur,
      e.value_p50_eur,
      e.value_p90_eur,
      e.engine_kind,
      e.model_version_id,
      e.last_error_code,
      coalesce(e.segment, e.estimate ->> 'segment') as segment,
      case
        when jsonb_typeof(e.estimate -> 'effectiveSampleSize') = 'number'
          then (e.estimate ->> 'effectiveSampleSize')::numeric
      end as effective_sample_size,
      case
        when jsonb_typeof(e.estimate -> 'radiusM') = 'number'
          then (e.estimate ->> 'radiusM')::numeric
      end as radius_m,
      case
        when jsonb_typeof(e.estimate -> 'areaKind') = 'string'
          then e.estimate ->> 'areaKind'
      end as area_kind,
      case
        when jsonb_typeof(e.estimate -> 'predictionInterval' -> 'method') = 'string'
          then e.estimate -> 'predictionInterval' ->> 'method'
      end as interval_method
    from public.auction_sales s
    join public.auction_sale_market_estimates e on e.auction_sale_id = s.id
    where s.id = p_sale_id
      and s.sale_venue_type in ('tribunal', 'notary')
      and coalesce(s.starting_price_eur, 0) > 0
      and e.status in ('ready', 'insufficient_data')
      and app_private.auction_sale_is_publicly_visible(s.id)
  ),
  gate as (
    select
      c.*,
      coalesce(
        c.status = 'ready'
        and c.actionable
        and c.comparable_count >= case
          when c.interval_method = 'local_jackknife' then 6
          else 8
        end
        and coalesce(c.effective_sample_size, 0) >= 5
        and coalesce(c.value_p10_eur, 0) > 0
        and coalesce(c.value_p50_eur, 0) > 0
        and c.value_p10_eur <= c.value_p50_eur
        and c.value_p50_eur <= coalesce(c.value_p90_eur, 0)
        and (c.value_p90_eur - c.value_p10_eur) / nullif(c.value_p50_eur, 0) <= 0.60
        and c.radius_m is not null
        and c.radius_m <= app_private.public_market_gap_band_max_radius_m(c.segment, c.area_kind)
        and (
          coalesce(c.engine_kind, 'comparable_ensemble') <> 'hybrid_lightgbm'
          or exists (
            select 1
            from public.valuation_model_versions m
            where m.id = c.model_version_id
              and m.status = 'active'
          )
        ),
        false
      ) as reliable
    from candidate c
  )
  select case
    when not g.reliable then
      case
        when g.status = 'insufficient_data' and g.last_error_code = 'PARTIAL_RIGHTS'
          then 'partial_rights'
        when g.status = 'insufficient_data' and g.last_error_code = 'MISSING_SURFACE'
          then 'insufficient_surface'
        when g.status = 'insufficient_data' and g.last_error_code = 'UNSUPPORTED_SEGMENT'
          then 'insufficient_type'
        else 'insufficient'
      end
    else
      case
        when b.band is null then null
        when app_private.is_occupied_occupancy_status(g.occupancy_status) then 'occupied'
        when not app_private.is_vacant_occupancy_status(g.occupancy_status)
          then 'occupancy_unknown'
        when exists (
          select 1
          from public.auction_sales r
          where r.id = p_sale_id
            and jsonb_typeof(r.raw_payload -> 'property_rights' -> 'kinds') = 'array'
            and (r.raw_payload -> 'property_rights' -> 'kinds')
              ?| array['bare_ownership', 'usufruct', 'undivided_share']
        ) then 'partial_rights'
        else b.band
      end
  end
  from gate g
  cross join lateral (
    select app_private.public_market_gap_band(
      g.starting_price,
      g.value_p10_eur,
      g.value_p50_eur,
      g.value_p90_eur
    ) as band
  ) b;
$function$;

revoke all on function app_private.get_public_sale_market_gap_band(uuid)
  from public, anon, authenticated;
grant execute on function app_private.get_public_sale_market_gap_band(uuid)
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
