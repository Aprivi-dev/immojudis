begin;

set local lock_timeout = '5s';

-- Dates de modification des fiches et des pages de liste : celles de ce que le visiteur voit.
--
-- RÈGLE.
--   1. Fiche : content_changed_at suit les champs que la fiche publique affiche (get_public_sale_summary), et eux seuls.
--      S'ajoutent le type de bien, le tribunal, le département, le type de vente et sa vérification, la nature de la
--      surface, le calendrier de la vente et la nouvelle date d'une vente reportée. L'adresse et le code postal, que
--      cette fiche ne montre pas, n'y sont plus : une date publique ne doit rien dire d'un champ réservé.
--   2. Sitemap des fiches : sans changement connu, la date est celle de la première collecte.
--   3. Pages de liste (tribunal, département, audiences à venir, catalogue) : app_private.listing_page_changes garde
--      l'empreinte des ventes que la page montre et la date où cette empreinte a changé. Une vente ajoutée, retirée, dont
--      la date passe, ou dont la commune, le type, la date, le prix, la surface ou le statut change, change l'empreinte.
--      Un recalcul qui trouve les mêmes ventes ne change rien.
--
-- ORDRE : avant le code, dont la tâche sale-retention appelle refresh_listing_page_changes.
-- VERROU : le remplacement du déclencheur prend SHARE ROW EXCLUSIVE sur auction_sales, quelques millisecondes : les
-- lectures continuent, les écritures attendent. lock_timeout (5 s) fait échouer la migration sans effet s'il n'est pas
-- obtenu. Aucune ligne de auction_sales n'est réécrite.
-- RETOUR ARRIÈRE : reprendre le déclencheur de 20261028100200 et list_public_sale_sitemap_entries de sa dernière
-- définition, puis supprimer les quatre fonctions *_listing_page_changes, sale_offers_close_at et la table.

-- Garde de départ : la fonction du sitemap porte le corps connu, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.list_public_sale_sitemap_entries(integer,integer)');
  if found_md5 is distinct from '14f89639cd34410efb7eaf2e3b3fd29b' and found_md5 is distinct from 'a6ba599e3c087e53b904b0acb21e5493' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.list_public_sale_sitemap_entries(integer,integer) (md5 %s).', found_md5);
  end if;
end
$guard$;

-- 1. Fiche ------------------------------------------------------------------------------------------------------------

create or replace trigger zzzzzz_auction_sales_content_changed_at
  before update on public.auction_sales
  for each row
  when (
    old.starting_price_eur is distinct from new.starting_price_eur
    or old.sale_date is distinct from new.sale_date
    or old.status is distinct from new.status
    or old.city is distinct from new.city
    or old.department is distinct from new.department
    or old.property_type is distinct from new.property_type
    or old.app_surface_m2 is distinct from new.app_surface_m2
    or old.app_surface_kind is distinct from new.app_surface_kind
    or old.rooms_count is distinct from new.rooms_count
    or old.bedrooms_count is distinct from new.bedrooms_count
    or old.bathrooms_count is distinct from new.bathrooms_count
    or old.catalogue_thumbnail_url is distinct from new.catalogue_thumbnail_url
    or old.sale_venue_type is distinct from new.sale_venue_type
    or old.sale_verification_status is distinct from new.sale_verification_status
    -- Le tribunal n'est affiché que pour une vente au tribunal ; son texte libre, que faute de code.
    or (new.sale_venue_type = 'tribunal' and old.tribunal_code is distinct from new.tribunal_code)
    or (
      new.sale_venue_type = 'tribunal'
      and new.tribunal_code is null
      and old.tribunal is distinct from new.tribunal
    )
    or (
      old.sale_procedure is distinct from new.sale_procedure
      and (
        old.sale_procedure #>> '{sale_window,opens_at}' is distinct from new.sale_procedure #>> '{sale_window,opens_at}'
        or old.sale_procedure #>> '{sale_window,closes_at}' is distinct from new.sale_procedure #>> '{sale_window,closes_at}'
        or old.sale_procedure #>> '{sale_session,opens_at}' is distinct from new.sale_procedure #>> '{sale_session,opens_at}'
        or old.sale_procedure #>> '{sale_session,closes_at}' is distinct from new.sale_procedure #>> '{sale_session,closes_at}'
      )
    )
    -- Nouvelle date d'une vente reportée (app_private.postponed_new_date) : elle s'affiche selon ce rôle.
    or (
      new.status = 'postponed'
      and old.raw_payload ->> 'sale_date_role' is distinct from new.raw_payload ->> 'sale_date_role'
    )
  )
  execute function app_private.stamp_auction_sale_content_changed_at();

-- 2. Sitemap des fiches -----------------------------------------------------------------------------------------------

create or replace function app_private.list_public_sale_sitemap_entries(
  p_limit integer default 1000,
  p_offset integer default 0
)
returns table(id uuid, content_changed_at timestamptz, total_count bigint)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if coalesce(p_limit, 1000) < 1
    or coalesce(p_limit, 1000) > 5000
    or coalesce(p_offset, 0) < 0
    or coalesce(p_offset, 0) > 200000 then
    raise exception using errcode = '22023', message = 'Invalid sitemap pagination.';
  end if;

  return query
  with visible as (
    select s.id, coalesce(s.content_changed_at, s.first_seen_at) as content_changed_at
    from public.auction_sales s
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      and app_private.sale_catalogue_projection_is_live(
        s.catalogue_expiry_materialized,
        s.catalogue_expiry_deadline,
        s.sale_date,
        s.catalogue_expiry_fallback,
        s.catalogue_state_observed_at,
        s.catalogue_state_end_estimate
      )
      and (not s.catalogue_quarantined)
      and app_private.is_indexable_public_sale(
        s.city,
        s.sale_date::timestamptz,
        s.property_type,
        s.app_surface_m2::numeric,
        s.starting_price_eur::numeric,
        s.quality_flags,
        s.primary_source,
        s.sale_venue_type,
        char_length(s.description),
        case
          when exists (
            select 1 from public.auction_documents ad where ad.source_url = s.source_url
          ) then 1
          else 0
        end
      )
  )
  select visible.id, visible.content_changed_at::timestamptz, count(*) over () as total_count
  from visible
  order by visible.id
  limit coalesce(p_limit, 1000)
  offset coalesce(p_offset, 0);
end;
$function$;

-- 3. Pages de liste ---------------------------------------------------------------------------------------------------

create table if not exists app_private.listing_page_changes (
  kind text not null check (kind in ('tribunal', 'department', 'hearings', 'catalogue')),
  -- Code du tribunal, département tel que les ventes l'écrivent, vide pour les deux pages uniques.
  key text not null,
  -- Vide : la page n'a plus de vente.
  fingerprint text not null,
  -- NULL : page connue, date inconnue.
  changed_at timestamptz,
  primary key (kind, key)
);

comment on table app_private.listing_page_changes is
  'Date du dernier changement visible de chaque page qui liste des ventes. Écrite par refresh_listing_page_changes, lue par list_listing_page_changes.';

alter table app_private.listing_page_changes enable row level security;
revoke all on table app_private.listing_page_changes from public, anon, authenticated;
grant select, insert, update, delete on table app_private.listing_page_changes to service_role;

-- Clôture d'une vente ouverte aux offres plusieurs jours, comme saleClosesAt (src/lib/sale-window.ts) ; nulle pour toutes
-- les autres, qui suivent sale_date. Le calendrier qui s'applique est celui de sale_is_over_at : le premier dont la clôture
-- fait passer la vente à « passée ».
create or replace function app_private.sale_offers_close_at(
  p_sale_date timestamptz, p_venue_type text, p_procedure jsonb
)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_schedule jsonb;
  v_opens timestamptz;
  v_closes timestamptz;
  v_zone text := coalesce(p_procedure->>'sale_timezone', 'Europe/Paris');
begin
  if p_venue_type = 'tribunal' then
    return null;
  end if;
  foreach v_schedule in array array[p_procedure->'sale_window', p_procedure->'sale_session'] loop
    begin
      v_opens := (v_schedule->>'opens_at')::timestamptz;
      v_closes := (v_schedule->>'closes_at')::timestamptz;
      if v_closes > v_opens
        and app_private.sale_is_over_at(null, p_sale_date, p_venue_type, p_procedure, v_closes)
        and not app_private.sale_is_over_at(
          null, p_sale_date, p_venue_type, p_procedure, v_closes - interval '1 microsecond'
        )
      then
        return case
          when (v_opens at time zone v_zone)::date < ((v_closes - interval '1 microsecond') at time zone v_zone)::date
            then v_closes
        end;
      end if;
    exception when data_exception then
      continue;
    end;
  end loop;
  return null;
end;
$function$;
revoke all on function app_private.sale_offers_close_at(timestamptz, text, jsonb) from public, anon, authenticated;

create or replace function app_private.refresh_listing_page_changes()
returns table(kind text, key text)
language plpgsql
security definer
set search_path = ''
as $function$
#variable_conflict use_column
declare
  first_run boolean;
begin
  -- Un seul passage à la fois ; le second n'attend pas, le suivant verra la même chose.
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('immojudis:listing_page_changes:v1', 0)
  ) then
    return;
  end if;

  select not exists (select 1 from app_private.listing_page_changes) into first_run;

  return query
  with visible as materialized (
    select
      s.id,
      s.department,
      case when s.sale_venue_type = 'tribunal' then s.tribunal_code end as tribunal_code,
      greatest(s.first_seen_at, s.content_changed_at) as seen_at,
      -- Audiences à venir : les conditions de get_public_upcoming_hearings qui se lisent sans raw_payload, trop lourd
      -- pour un passage aussi fréquent. 29 : HEARINGS_RPC_DAYS (src/lib/upcoming-hearings.ts), la fenêtre de la page.
      -- Ce que raw_payload seul dit n'est donc pas vu : heure à confirmer, date en conflit ou non vérifiée, statut et
      -- calendrier écrits par la source. Une vente écartée pour l'un de ces motifs compte ici, et son passage de l'un
      -- à l'autre ne date pas la page.
      coalesce(
        s.sale_venue_type = 'tribunal'
        and s.status = 'upcoming'
        and (s.sale_date at time zone 'Europe/Paris')::date - (current_timestamp at time zone 'Europe/Paris')::date
          between 0 and 29
        and coalesce(s.sale_verification_status, '') <> 'conflict'
        and coalesce(s.sale_procedure -> 'sale_window', 'null'::jsonb) = 'null'::jsonb
        and coalesce(s.sale_procedure -> 'sale_session', 'null'::jsonb) = 'null'::jsonb
        and not coalesce(
          s.quality_flags ?| array['date_conflict', 'sale_date_conflict', 'sale_time_conflict', 'sale_date_implausible'],
          false
        ),
        false
      ) as is_hearing,
      pg_catalog.jsonb_build_array(
        s.id,
        s.city,
        s.property_type,
        s.sale_venue_type,
        coalesce(s.status, 'unknown'),
        extract(epoch from coalesce(offers.close_at, s.sale_date)),
        -- Date passée, comme isPastSaleDate (src/lib/department-pages.ts) : un jour seul, enregistré à minuit UTC, ne
        -- l'est que le lendemain, à Paris. Une vente ouverte plusieurs jours est passée à sa clôture.
        case
          when offers.close_at is not null then offers.close_at <= current_timestamp
          when mod(extract(epoch from s.sale_date), 86400) = 0
            then (s.sale_date at time zone 'Europe/Paris')::date < (current_timestamp at time zone 'Europe/Paris')::date
          else s.sale_date < current_timestamp
        end,
        extract(epoch from app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload)),
        pg_catalog.trim_scale(s.starting_price_eur),
        pg_catalog.trim_scale(s.app_surface_m2)
      )::text as line
    from public.auction_sales s
    cross join lateral (
      select case
        when s.status is distinct from 'postponed'
          and (s.sale_procedure ? 'sale_window' or s.sale_procedure ? 'sale_session')
          then app_private.sale_offers_close_at(s.sale_date, s.sale_venue_type, s.sale_procedure)
      end as close_at
    ) offers
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      and app_private.sale_catalogue_projection_is_live(
        s.catalogue_expiry_materialized,
        s.catalogue_expiry_deadline,
        s.sale_date,
        s.catalogue_expiry_fallback,
        s.catalogue_state_observed_at,
        s.catalogue_state_end_estimate
      )
      and not s.catalogue_quarantined
  ),
  listed as (
    select 'catalogue' as kind, '' as key, visible.id, visible.line, visible.seen_at
    from visible
    union all
    select 'department', visible.department, visible.id, visible.line, visible.seen_at
    from visible
    where visible.department is not null
    union all
    select 'tribunal', visible.tribunal_code, visible.id, visible.line, visible.seen_at
    from visible
    where visible.tribunal_code is not null
    union all
    select 'hearings', '', visible.id, visible.line, visible.seen_at
    from visible
    where visible.is_hearing
  ),
  pages as (
    select
      listed.kind,
      listed.key,
      pg_catalog.md5(pg_catalog.string_agg(listed.line, E'\n' order by listed.id)) as fingerprint,
      max(listed.seen_at) as seen_at
    from listed
    group by listed.kind, listed.key
  ),
  written as (
    -- Au tout premier passage, la date vient des ventes présentes ; ensuite, une page nouvelle vient de changer.
    insert into app_private.listing_page_changes as known (kind, key, fingerprint, changed_at)
    select pages.kind, pages.key, pages.fingerprint, case when first_run then pages.seen_at else current_timestamp end
    from pages
    where not exists (
      select 1
      from app_private.listing_page_changes same
      where same.kind = pages.kind and same.key = pages.key and same.fingerprint = pages.fingerprint
    )
    on conflict (kind, key) do update
      set fingerprint = excluded.fingerprint,
          changed_at = excluded.changed_at
    returning known.kind, known.key
  ),
  emptied as (
    update app_private.listing_page_changes known
    set fingerprint = '', changed_at = current_timestamp
    where known.fingerprint <> ''
      and not exists (
        select 1 from pages where pages.kind = known.kind and pages.key = known.key
      )
    returning known.kind, known.key
  )
  -- Au premier passage, rien n'est annoncé : tout est enregistré, mais aucune page n'a changé.
  select written.kind, written.key from written where not first_run
  union all
  select emptied.kind, emptied.key from emptied;
end;
$function$;

create or replace function app_private.list_listing_page_changes()
returns table(kind text, key text, changed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $function$
  select known.kind, known.key, known.changed_at
  from app_private.listing_page_changes known
  where known.changed_at is not null
  order by known.kind, known.key;
$function$;

create or replace function public.refresh_listing_page_changes()
returns table(kind text, key text)
language sql
security invoker
set search_path = ''
as $function$
  select * from app_private.refresh_listing_page_changes();
$function$;

create or replace function public.list_listing_page_changes()
returns table(kind text, key text, changed_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $function$
  select * from app_private.list_listing_page_changes();
$function$;

comment on function public.refresh_listing_page_changes() is
  'Relit les ventes publiques et date les pages de liste qui ont changé ; rend leur type et leur clé, rien au premier passage. Appelée par la tâche sale-retention.';
comment on function public.list_listing_page_changes() is
  'Type, clé et date du dernier changement visible de chaque page de liste, pour le sitemap.';

revoke all on function app_private.refresh_listing_page_changes() from public, anon, authenticated;
revoke all on function public.refresh_listing_page_changes() from public, anon, authenticated;
grant execute on function app_private.refresh_listing_page_changes() to service_role;
grant execute on function public.refresh_listing_page_changes() to service_role;

revoke all on function app_private.list_listing_page_changes() from public;
revoke all on function public.list_listing_page_changes() from public;
grant execute on function app_private.list_listing_page_changes() to anon, authenticated, service_role;
grant execute on function public.list_listing_page_changes() to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
