begin;

set local lock_timeout = '5s';

-- File de l'agent d'information : la classe A voit toutes les adresses que le résolveur de contacts sait lire.
--
-- RÈGLE. Entrent dans la classe A, en plus de ce que lisait 20270105002200 :
--   1. les blocs de contact structurés de l'annonce (raw_payload.source_property_features : contact, manager, lawyer) ;
--   2. les mêmes blocs, et les blocs cités (source_blocks), des annonces d'autres sources jointes à la vente (observations) ;
--   3. les blocs cités dont le nom parle de visite, de vendeur ou de notaire (« notary ») ;
--   4. l'adresse de l'avocat que l'agent a retrouvée lui-même (autre annonce du même avocat, site de son cabinet).
-- C'est un tri grossier : aucune règle de rôle n'est recopiée ici. Le résolveur (src/lib/information-agent/contact-resolution.ts)
-- garde le dernier mot, et une vente qu'il ne retient pas est écartée (« not_class_a »), sans examen ni envoi.
-- public.admin_information_agent_queue(integer, integer, text) : corps de 20270105002200, sauf ces champs ; mêmes droits,
-- même forme de réponse, même ordre.
--
-- COÛT : raw_payload et observations ne sont ouverts que pour une vente dont l'adresse n'est pas déjà connue. « jit = off » : la
-- lecture des blocs fait surestimer le coût, et compiler la requête prendrait plus de temps que l'exécuter.
-- VERROU : aucun sur les tables (fonction seulement).
-- RETOUR ARRIÈRE : reprendre la définition de 20270105002200.

-- Garde de départ : la fonction porte le corps de 20270105002200, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('public.admin_information_agent_queue(integer,integer,text)');
  if found_md5 is distinct from '36e8be32da0d8242127faaaa93b6b60c' and found_md5 is distinct from '45de0c02bd5aa17ef4401706a966493f' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for public.admin_information_agent_queue(integer,integer,text) (md5 %s).', found_md5);
  end if;
end
$guard$;

create or replace function public.admin_information_agent_queue(
  p_limit integer default 50,
  p_offset integer default 0,
  p_class text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_result jsonb;
  -- Réglage « ventes débloquées ou suivies d'abord », éteint par défaut. Éteint, ou sans classe demandée (écran
  -- d'administration, dont l'ordre laisserait deviner le rang) : aucune donnée de compte n'est lue.
  v_buyers_first boolean := p_class is not null and coalesce(
    (select settings.prioritise_buyer_sales from public.information_agent_autopilot_settings settings where settings.singleton),
    false
  );
  v_ignored uuid[] := array[]::uuid[];
begin
  if p_class is not null and p_class not in ('A', 'B', 'C', 'D') then
    raise exception using errcode = '22023', message = 'Classe de file inconnue.';
  end if;

  -- Comptes dont l'intérêt ne compte pas : administrateurs, adresses d'un domaine interne (essais), et personnes qui se sont
  -- opposées à un usage de leurs données, en ont demandé la limitation ou ont retiré leur accord (« Mes droits »), sauf
  -- demande rejetée.
  if v_buyers_first then
    v_ignored := array(
      select profile.user_id
      from public.user_profiles profile
      where profile.user_role = 'admin'
         or exists (
           select 1 from public.information_agent_internal_domains internal
           where internal.domain = pg_catalog.lower(pg_catalog.split_part(profile.email, '@', 2))
         )
      union
      select request.user_id
      from public.data_subject_requests request
      where request.request_type in ('objection', 'restriction', 'consent_withdrawal')
        and request.status <> 'rejected' and request.user_id is not null
    );
  end if;

  with open_sale as materialized (
    select
      s.id,
      s.source_url,
      s.documents,
      s.sale_date,
      s.description,
      s.raw_payload,
      s.observations,
      (
        app_private.listing_has_contact_email(s.lawyer_contact)
        or exists (
          select 1
          from public.information_agent_contacts c
          where c.scope_sale_id = s.id
            -- RÈGLE LIÉE : lignes que lit loadInformationAgentContactSales (admin-information-agent-sale.ts), dont les
            -- adresses que l'agent a retrouvées lui-même (INFORMATION_AGENT_SEARCHED_SOURCE_KINDS).
            and (
              (
                c.source_kind = 'sale_listing'
                and c.metadata ->> 'observation_channel' in ('licitor_cloudflare_decoded', 'avoventes_script_decoded', 'listing_named_person')
              )
              or c.source_kind in ('other_listing', 'firm_website')
            )
            and c.opposition_status <> 'opposed'
            and c.bounce_status <> 'permanent'
        )
      ) as has_direct_address,
      app_private.court_has_registry_email(
        s.sale_venue_type, s.sale_verification_status, s.source_name, s.primary_source, s.quality_flags, s.tribunal_code
      ) as has_court_address,
      (
        coalesce(s.property_type, '') <> 'parking'
        and not coalesce(
          greatest(
            s.app_surface_m2, s.habitable_surface_m2, s.carrez_surface_m2,
            case when s.property_type = 'land' then s.land_surface_m2 end
          ) > 0,
          false
        )
      ) as lacks_surface,
      pg_catalog.lower(coalesce(nullif(s.occupancy_status, ''), 'unknown')) in ('unknown', 'inconnu') as lacks_occupancy,
      (s.premium_readiness_status = 'premium_ready' and s.premium_readiness_override is distinct from 'hold') as is_complete
    from public.auction_sales s
    where s.status in ('upcoming', 'unknown', 'postponed')
      and not s.catalogue_quarantined
      and (s.sale_date is null or s.sale_date >= pg_catalog.statement_timestamp() - interval '1 day')
      and not exists (
        select 1
        from public.information_agent_cases k
        where k.sale_id = s.id
          and k.status in ('sending', 'sent', 'replied', 'review', 'completed')
          and coalesce(k.metadata -> 'delivery' ->> 'status', '') <> 'bounced'
      )
  ),
  eligible as (
    select
      o.*,
      -- Le rang seul est calculé : ni compte, ni nombre de comptes. Le même pour toutes les ventes, réglage éteint.
      case
        when not v_buyers_first then 0
        when exists (
          select 1 from public.user_sale_unlocks unlock
          where unlock.sale_id = o.id and unlock.user_id <> all (v_ignored)
        ) then 0
        when exists (
          select 1 from public.user_favorites favorite
          where favorite.sale_id = o.id and favorite.user_id <> all (v_ignored)
        ) or exists (
          select 1 from public.sale_workspaces workspace
          where workspace.sale_id = o.id and workspace.tracking_status <> 'archived'
            and workspace.user_id <> all (v_ignored)
        ) then 1
        else 2
      end as interest_rank,
      (
        o.lacks_surface
        or o.lacks_occupancy
        or (
          not exists (select 1 from public.auction_documents document where document.source_url = o.source_url)
          and coalesce(o.documents, 'null'::jsonb) in ('null'::jsonb, '[]'::jsonb, '{}'::jsonb)
        )
      ) as has_serious_gap,
      -- RÈGLE LIÉE : AUTOPILOT_MIN_DAYS_BEFORE_SALE (autopilot-rules.ts) ; une vente sans date n'a pas de délai connu.
      coalesce(o.sale_date < pg_catalog.statement_timestamp() + interval '10 days', true) as is_too_soon
    from open_sale o
    where not o.is_complete or o.lacks_surface or o.lacks_occupancy
  ),
  classified as materialized (
    select
      e.id,
      e.interest_rank,
      e.has_serious_gap,
      e.is_too_soon,
      e.sale_date,
      case
        when e.has_direct_address or blocks.in_contact_block then 'A'
        when blocks.in_any_block
          or app_private.listing_has_contact_email(e.description)
          or app_private.listing_has_contact_email(e.raw_payload ->> 'source_description') then 'B'
        when e.has_court_address then 'C'
        else 'D'
      end as class
    from eligible e
    cross join lateral (
      select
        coalesce(pg_catalog.bool_or(block.names_contact), false) as in_contact_block,
        pg_catalog.count(*) > 0 as in_any_block
      from (
        -- L'annonce, puis celles que le rapprochement lui a jointes ; rien n'est ouvert si l'adresse est déjà connue.
        -- Chaque filtre rend l'objet entier : le contenu compressé n'est ouvert qu'une fois.
        select pg_catalog.jsonb_path_query_first(
          e.raw_payload, 'strict $ ? (exists (@.source_blocks) || exists (@.source_property_features))', '{}', true
        ) as payload
        where not e.has_direct_address
        union all
        select pg_catalog.jsonb_path_query(
          e.observations, 'lax $[*].raw_payload ? (exists (@.source_blocks) || exists (@.source_property_features))', '{}', true
        )
        where not e.has_direct_address
        offset 0
      ) as reading
      cross join lateral (
        select
          entry.value,
          -- RÈGLE LIÉE : champs qu'une adresse peut faire retenir seule (contactScoreForField, FREE_TEXT_FIELD).
          entry.key ~* '(contact|mail|notair|notary|organisat|visite|vendeur|commissaire)' as names_contact
        from pg_catalog.jsonb_each_text(
          case when pg_catalog.jsonb_typeof(reading.payload -> 'source_blocks') = 'object'
            then reading.payload -> 'source_blocks' else '{}'::jsonb end
        ) as entry(key, value)
        union all
        -- RÈGLE LIÉE : blocs de contact que lit readInformationAgentListingContactBlock.
        select (reading.payload -> 'source_property_features' -> field.name)::text, true
        from (values ('contact'), ('manager'), ('lawyer')) as field(name)
      ) as block
      where pg_catalog.strpos(block.value, '@') > 0
        and app_private.listing_has_contact_email(block.value)
    ) as blocks
  ),
  population as (
    select
      c.id,
      c.class,
      case c.class when 'A' then 0 when 'C' then 1 when 'B' then 2 else 3 end as rank,
      pg_catalog.row_number() over (
        order by c.interest_rank, c.has_serious_gap desc, c.is_too_soon, c.sale_date asc nulls last, c.id
      ) as priority
    from classified c
  ),
  selected as (
    select p.*
    from population p
    where case when p_class is null then p.class <> 'D' else p.class = p_class end
  ),
  page as (
    select s.id, s.class, pg_catalog.row_number() over (
      order by s.rank, s.priority
    ) as ord
    from selected s
    order by ord
    limit v_limit offset v_offset
  )
  select pg_catalog.jsonb_build_object(
    'counts', (
      select pg_catalog.jsonb_build_object(
        'A', pg_catalog.count(*) filter (where class = 'A'),
        'B', pg_catalog.count(*) filter (where class = 'B'),
        'C', pg_catalog.count(*) filter (where class = 'C'),
        'D', pg_catalog.count(*) filter (where class = 'D')
      )
      from population
    ),
    'total', (select pg_catalog.count(*) from selected),
    -- Les premières ventes « contact impossible » (bloc replié de l'écran), quelle que soit la page demandée.
    'impossible', (
      select coalesce(pg_catalog.jsonb_agg(d.id order by d.priority), '[]'::jsonb)
      from (
        select p.id, p.priority
        from population p
        where p.class = 'D'
        order by p.priority
        limit 100
      ) d
    ),
    'items', (
      select coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object('id', page.id, 'class', page.class) order by page.ord
        ),
        '[]'::jsonb
      )
      from page
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.admin_information_agent_queue(integer, integer, text)
  from public, anon, authenticated;
grant execute on function public.admin_information_agent_queue(integer, integer, text) to service_role;

notify pgrst, 'reload schema';

commit;
