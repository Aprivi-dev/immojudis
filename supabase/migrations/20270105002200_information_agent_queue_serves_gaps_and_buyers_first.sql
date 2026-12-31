begin;

set local lock_timeout = '5s';

-- File de l'agent d'information : les ventes qui comptent le plus pour les acheteurs passent d'abord.
--
-- RÈGLE. À classe de contact égale (A, puis C, puis B), l'ordre est :
--   1. seulement si le réglage information_agent_autopilot_settings.prioritise_buyer_sales est vrai, et seulement pour une
--      classe demandée (lecture du pilote) : vente débloquée ou achetée par au moins un compte, puis vente suivie (favori
--      ou dossier non archivé), puis les autres ;
--   2. lacune grave : surface, occupation, ou aucune pièce ;
--   3. délai minimal du pilote respecté (10 jours), puis date de vente la plus proche.
-- Une fiche « premium_ready » entre dans la file quand sa surface ou son occupation manque.
--
-- LE RÉGLAGE EST ÉTEINT PAR DÉFAUT. Éteint, la fonction ne lit aucune donnée de compte. À n'allumer qu'une fois cet usage
-- décrit par la politique de confidentialité publiée, sans migration (éditeur SQL) :
--   update public.information_agent_autopilot_settings set prioritise_buyer_sales = true where singleton;
-- Un administrateur, une adresse d'un domaine interne et une personne qui s'est opposée à un usage de ses données, en a
-- demandé la limitation ou a retiré son accord ne comptent pas. Les consultations de fiches ne sont pas lues.
-- CE QUI SORT : la réponse a la même forme (counts, total, impossible, items) et ne porte ni compte, ni nombre de comptes, ni
-- rang. L'ORDRE, lui, suit le rang : qui lit la file du pilote (service_role), ou voit dans quel ordre il écrit, peut deviner
-- qu'une vente placée avant une autre plus urgente est débloquée ou suivie, jamais par qui ni par combien. L'écran
-- d'administration lit toutes les classes à la fois (p_class nul) : son ordre ne tient jamais compte du rang.
-- public.admin_information_agent_queue(integer, integer, text) : corps de 20270105000600, sauf ces règles ; mêmes droits.
--
-- COÛT : au plus une lecture de chaque table ajoutée, ou une sonde par vente ouverte dans ses index existants
-- (user_sale_unlocks_sale_idx, idx_user_favorites_sale, sale_workspaces_sale_idx, idx_auction_documents_source_url).
-- VERROU : information_agent_autopilot_settings, une ligne, le temps d'ajouter la colonne.
-- RETOUR ARRIÈRE : reprendre la définition de 20270105000600, puis retirer la colonne.

alter table public.information_agent_autopilot_settings
  add column if not exists prioritise_buyer_sales boolean not null default false;
comment on column public.information_agent_autopilot_settings.prioritise_buyer_sales is
  'File de l''agent d''information : ventes débloquées, puis suivies, d''abord. Faux par défaut ; à n''allumer qu''une fois cet usage décrit par la politique de confidentialité publiée. Faux : la file ne lit aucune donnée de compte.';

-- Garde de départ : la fonction porte le corps de 20270105000600, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('public.admin_information_agent_queue(integer,integer,text)');
  if found_md5 is distinct from '7f5b26b821a4d3fa19508d54ab0d9113' and found_md5 is distinct from '36e8be32da0d8242127faaaa93b6b60c' then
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
      (
        app_private.listing_has_contact_email(s.lawyer_contact)
        or exists (
          select 1
          from public.information_agent_contacts c
          where c.scope_sale_id = s.id
            and c.source_kind = 'sale_listing'
            and c.metadata ->> 'observation_channel' = 'licitor_cloudflare_decoded'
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
        coalesce(pg_catalog.bool_or(block.key ~* '(contact|mail|notaire|organisat|commissaire)'), false) as in_contact_block,
        pg_catalog.count(*) > 0 as in_any_block
      from (
        -- « offset 0 » : raw_payload n'est ouvert qu'une fois, et pas du tout si l'adresse est déjà connue.
        select e.raw_payload -> 'source_blocks' as content
        where not e.has_direct_address
        offset 0
      ) as source
      cross join lateral pg_catalog.jsonb_each_text(
        case when pg_catalog.jsonb_typeof(source.content) = 'object' then source.content else '{}'::jsonb end
      ) as block(key, value)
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
