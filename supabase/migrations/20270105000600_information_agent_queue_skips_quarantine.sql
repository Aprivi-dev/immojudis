begin;

set local lock_timeout = '5s';

-- File de l'agent d'information : pas de vente en quarantaine.
--
-- RÈGLE. Une vente en quarantaine (auction_sales.catalogue_quarantined, tenue à jour par déclencheur) n'est plus proposée,
-- quel que soit son statut ; elle revient dans la file dès que la quarantaine est levée. La colonne suffit : raw_payload
-- n'est pas relu. L'envoi refait ce contrôle (assertInformationAgentSaleCurrent, src/lib/information-agent/draft-checks.ts).
-- public.admin_information_agent_queue(integer, integer, text) : même corps que 20270104235800, sauf cette condition.
--
-- VERROU : aucun sur les tables. RETOUR ARRIÈRE : reprendre la définition de 20270104235800.

-- Garde de départ : la fonction porte le corps de 20270104235800, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('public.admin_information_agent_queue(integer,integer,text)');
  if found_md5 is distinct from '1d915919a4c70d43b44fe98c868e9ba4' and found_md5 is distinct from '7f5b26b821a4d3fa19508d54ab0d9113' then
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
begin
  if p_class is not null and p_class not in ('A', 'B', 'C', 'D') then
    raise exception using errcode = '22023', message = 'Classe de file inconnue.';
  end if;

  with eligible as materialized (
    select
      s.id,
      s.premium_readiness_score as score,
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
      ) as has_court_address
    from public.auction_sales s
    where s.status in ('upcoming', 'unknown', 'postponed')
      and not s.catalogue_quarantined
      and (s.premium_readiness_status is distinct from 'premium_ready' or s.premium_readiness_override = 'hold')
      and (s.sale_date is null or s.sale_date >= pg_catalog.statement_timestamp() - interval '1 day')
      and not exists (
        select 1
        from public.information_agent_cases k
        where k.sale_id = s.id
          and k.status in ('sending', 'sent', 'replied', 'review', 'completed')
          and coalesce(k.metadata -> 'delivery' ->> 'status', '') <> 'bounced'
      )
  ),
  classified as materialized (
    select
      e.id,
      e.score,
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
      c.score,
      c.sale_date
    from classified c
  ),
  selected as (
    select p.*
    from population p
    where case when p_class is null then p.class <> 'D' else p.class = p_class end
  ),
  page as (
    select s.id, s.class, pg_catalog.row_number() over (
      order by s.rank, s.score desc nulls last, s.sale_date asc nulls last, s.id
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
      select coalesce(pg_catalog.jsonb_agg(d.id order by d.rank, d.score desc nulls last, d.sale_date asc nulls last, d.id), '[]'::jsonb)
      from (
        select p.id, p.rank, p.score, p.sale_date
        from population p
        where p.class = 'D'
        order by p.rank, p.score desc nulls last, p.sale_date asc nulls last, p.id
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

commit;
