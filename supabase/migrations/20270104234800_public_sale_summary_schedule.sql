begin;

set local lock_timeout = '5s';

-- Fiche publique d'une vente : l'ouverture et la clôture des offres, et celles de la séance.
--
-- Une vente chez le notaire ou de l'État peut rester ouverte aux offres plusieurs jours ; sale_date en est alors l'ouverture.
-- Sans la clôture, le site présentait cette ouverture comme la date de la vente, puis disait la date passée dès le lendemain.
-- La fiche suit maintenant la règle des comptes (saleDueDate) : la clôture, et la vente n'est passée qu'après elle.
--
-- sale_window et sale_session ne portent que opens_at et closes_at, en texte : le reste de sale_procedure (organisateur,
-- contacts, adresses de source, garantie) n'est pas servi. Rien d'autre ne change : le corps reprend celui de 20270104234700,
-- avec les mêmes ventes. content_changed_at reste en dernière colonne.
--
-- Le type de retour change : les deux fonctions sont recréées dans la même transaction, avec les mêmes droits. ORDRE : libre.
-- Le code d'avant ignore les deux colonnes ; le code d'après garde « Date de vente passée » tant qu'elles manquent.
-- RETOUR ARRIÈRE : rejouer les deux fonctions de 20270104234700, droits compris.

drop function if exists public.get_public_sale_summary(uuid);
drop function if exists app_private.get_public_sale_summary(uuid);

create function app_private.get_public_sale_summary(p_sale_id uuid)
returns table (
  id uuid,
  starting_price_eur numeric,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamptz,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  tribunal_name text,
  tribunal_city text,
  tribunal_code text,
  thumbnail_url text,
  status text,
  postponed_new_date timestamptz,
  sale_window jsonb,
  sale_session jsonb,
  content_changed_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    s.id,
    s.starting_price_eur::numeric,
    s.sale_venue_type,
    s.sale_verification_status,
    s.city,
    s.department,
    s.property_type,
    s.sale_date::timestamptz,
    s.app_surface_m2::numeric,
    s.app_surface_kind,
    s.rooms_count::integer,
    s.bedrooms_count::integer,
    s.bathrooms_count::integer,
    case
      when s.sale_venue_type = 'tribunal' then coalesce(t.canonical_name, s.tribunal)
    end as tribunal_name,
    case
      when s.sale_venue_type = 'tribunal' then t.city
    end as tribunal_city,
    case
      when s.sale_venue_type = 'tribunal' then t.code
    end as tribunal_code,
    case
      when s.raw_payload->>'raw_image_url' ~* '^https?://'
        and length(s.raw_payload->>'raw_image_url') <= 2048
        then s.raw_payload->>'raw_image_url'
    end as thumbnail_url,
    s.status,
    app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload),
    case
      when jsonb_typeof(s.sale_procedure->'sale_window') = 'object' then jsonb_build_object(
        'opens_at', s.sale_procedure->'sale_window'->>'opens_at',
        'closes_at', s.sale_procedure->'sale_window'->>'closes_at'
      )
    end,
    case
      when jsonb_typeof(s.sale_procedure->'sale_session') = 'object' then jsonb_build_object(
        'opens_at', s.sale_procedure->'sale_session'->>'opens_at',
        'closes_at', s.sale_procedure->'sale_session'->>'closes_at'
      )
    end,
    s.content_changed_at::timestamptz
  from public.auction_sales s
  left join public.tribunals t on t.code = s.tribunal_code
  where s.id = p_sale_id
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

revoke all on function app_private.get_public_sale_summary(uuid)
  from public, anon, authenticated;
grant execute on function app_private.get_public_sale_summary(uuid)
  to anon, authenticated, service_role;

create function public.get_public_sale_summary(p_sale_id uuid)
returns table (
  id uuid,
  starting_price_eur numeric,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamptz,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  tribunal_name text,
  tribunal_city text,
  tribunal_code text,
  thumbnail_url text,
  status text,
  postponed_new_date timestamptz,
  sale_window jsonb,
  sale_session jsonb,
  content_changed_at timestamptz
)
language sql
stable
set search_path = ''
as $function$
  select * from app_private.get_public_sale_summary(p_sale_id);
$function$;

revoke all on function public.get_public_sale_summary(uuid) from public;
grant execute on function public.get_public_sale_summary(uuid)
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
