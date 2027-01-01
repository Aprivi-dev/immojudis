-- 20270104235800 : la file de l'agent d'information donne à chaque vente la même classe de contact que le calcul de référence
-- (pg_temp.queue_before : classes de 20261110220000), page par page et classe par classe. L'ordre est celui de
-- 20270105002200, réduit au délai et à la date : aucune vente du jeu d'essai n'est suivie, et toutes ont une lacune grave
-- (ni surface, ni occupation, ni pièce), fiches « premium_ready » comprises. Test 9994 : l'ordre complet ; test 9998 : les
-- champs de contact ajoutés depuis, absents de ce jeu d'essai.
begin;

select plan(12);

-- Calcul de référence ----------------------------------------------------------------------------------------------------
create or replace function pg_temp.court_before(p_sale public.auction_sales)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select coalesce(
    p_sale.sale_venue_type = 'tribunal'
    and p_sale.sale_verification_status in ('verified', 'cross_checked')
    and pg_catalog.lower(pg_catalog.btrim(coalesce(p_sale.source_name, ''))) not in ('notaires', 'cessions_etat', 'agrasc')
    and pg_catalog.lower(pg_catalog.btrim(coalesce(p_sale.primary_source, ''))) not in ('notaires', 'cessions_etat', 'agrasc')
    and not (coalesce(p_sale.quality_flags, '[]'::jsonb) ? 'tribunal_inconsistent')
    and exists (
      select 1
      from public.court_registry_contacts contact
      where contact.court_code = p_sale.tribunal_code
        and pg_catalog.cardinality(contact.emails) > 0
    ),
    false
  );
$function$;

create or replace function pg_temp.queue_before(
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

  with population as (
    select
      t.id,
      t.class,
      case t.class when 'A' then 0 when 'C' then 1 when 'B' then 2 else 3 end as rank,
      coalesce(t.sale_date < pg_catalog.statement_timestamp() + interval '10 days', true) as too_soon,
      t.sale_date
    from (
      select
        s.id,
        s.sale_date,
        case
          when e.email_fort or e.email_registre then 'A'
          when e.email_faible then 'B'
          when e.greffe then 'C'
          else 'D'
        end as class
      from public.auction_sales s
      cross join lateral (
        select
          (
            app_private.listing_has_contact_email(s.lawyer_contact)
            or exists (
              select 1
              from pg_catalog.jsonb_each_text(
                case when pg_catalog.jsonb_typeof(s.raw_payload -> 'source_blocks') = 'object'
                  then s.raw_payload -> 'source_blocks' else '{}'::jsonb end
              ) as block(key, value)
              where block.key ~* '(contact|mail|notaire|organisat|commissaire)'
                and app_private.listing_has_contact_email(block.value)
            )
          ) as email_fort,
          (
            app_private.listing_has_contact_email(s.description)
            or app_private.listing_has_contact_email(s.raw_payload ->> 'source_description')
            or exists (
              select 1
              from pg_catalog.jsonb_each_text(
                case when pg_catalog.jsonb_typeof(s.raw_payload -> 'source_blocks') = 'object'
                  then s.raw_payload -> 'source_blocks' else '{}'::jsonb end
              ) as block(key, value)
              where app_private.listing_has_contact_email(block.value)
            )
          ) as email_faible,
          exists (
            select 1
            from public.information_agent_contacts c
            where c.scope_sale_id = s.id
              and c.source_kind = 'sale_listing'
              and c.metadata ->> 'observation_channel' = 'licitor_cloudflare_decoded'
              and c.opposition_status <> 'opposed'
              and c.bounce_status <> 'permanent'
          ) as email_registre,
          pg_temp.court_before(s) as greffe
      ) e
      where s.status in ('upcoming', 'unknown', 'postponed')
        and (s.sale_date is null or s.sale_date >= pg_catalog.statement_timestamp() - interval '1 day')
        and not exists (
          select 1
          from public.information_agent_cases k
          where k.sale_id = s.id
            and k.status in ('sending', 'sent', 'replied', 'review', 'completed')
            and coalesce(k.metadata -> 'delivery' ->> 'status', '') <> 'bounced'
        )
    ) t
  ),
  selected as (
    select p.*
    from population p
    where case when p_class is null then p.class <> 'D' else p.class = p_class end
  ),
  page as (
    select s.id, s.class, pg_catalog.row_number() over (
      order by s.rank, s.too_soon, s.sale_date asc nulls last, s.id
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
      select coalesce(pg_catalog.jsonb_agg(d.id order by d.rank, d.too_soon, d.sale_date asc nulls last, d.id), '[]'::jsonb)
      from (
        select p.id, p.rank, p.too_soon, p.sale_date
        from population p
        where p.class = 'D'
        order by p.rank, p.too_soon, p.sale_date asc nulls last, p.id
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

-- Ventes : chaque forme d'adresse, de raw_payload et de tribunal -------------------------------------------------------
insert into public.tribunals (code, canonical_name, department, city) values
  ('PGTAP990-OUI', 'Tribunal de test 990 avec adresse', '99', 'Ville'),
  ('PGTAP990-NON', 'Tribunal de test 990 sans adresse', '99', 'Ville');
insert into public.court_registry_contacts (court_code, name, city, address, source, emails) values
  ('PGTAP990-OUI', 'Tribunal de test', 'Ville', 'Adresse', 'pgtap', array['greffe@example.test']),
  ('PGTAP990-NON', 'Tribunal de test', 'Ville', 'Adresse', 'pgtap', array[]::text[]);

create temporary table payloads_990 (n integer, payload jsonb) on commit drop;
insert into payloads_990 values
  (0, null),
  (1, '{}'),
  (2, '[]'),
  (3, '[{"source_blocks": {"contact": "a@cabinet.example"}}]'),
  (4, '"a@cabinet.example"'),
  (5, '{"source_blocks": null}'),
  (6, '{"source_blocks": ["a@cabinet.example"]}'),
  (7, '{"source_blocks": "a@cabinet.example"}'),
  (8, '{"source_blocks": {}}'),
  (9, '{"source_blocks": {"contact": null, "description": null}}'),
  (10, '{"source_blocks": {"Contact avocat": "Me Test a@cabinet.example"}}'),
  (11, '{"source_blocks": {"description": "écrire à a@cabinet.example"}}'),
  (12, '{"source_blocks": {"description": "a@cabinet.example", "MAIL": "b@cabinet.example"}}'),
  (13, '{"source_blocks": {"contact": {"email": "a@cabinet.example"}}}'),
  (14, '{"source_blocks": {"notaires": ["a@cabinet.example"]}}'),
  (15, '{"source_blocks": {"contact": "greffe@justice.fr"}}'),
  (16, '{"source_blocks": {"contact": "ordre@barreau.example", "description": "a@cabinet.example"}}'),
  (17, '{"source_blocks": {"contact": "prix @ débattre"}}'),
  (18, '{"source_description": "a@cabinet.example"}'),
  (19, '{"source_description": "no-reply@cabinet.example", "source_blocks": {"visite": "sur place"}}'),
  (20, '{"source_description": {"texte": "a@cabinet.example"}}');

insert into public.auction_sales (
  source_name, primary_source, source_url, title, status, sale_date, description, lawyer_contact, raw_payload,
  premium_readiness_status, premium_readiness_override, premium_readiness_override_reason, premium_readiness_score,
  sale_venue_type,
  sale_verification_status, quality_flags, tribunal_code
)
select
  (array['pgtap', 'pgtap', ' Notaires '])[1 + (p.n + v.n) % 3],
  (array[null, 'pgtap', 'pgtap', 'agrasc'])[1 + (p.n + 3 * v.n) % 4],
  'https://example.test/pgtap-990/' || p.n || '/' || v.n,
  'Vente',
  (array['upcoming', 'unknown', 'postponed', 'upcoming', 'cancelled'])[1 + (p.n + v.n) % 5],
  case when v.n % 7 = 0 then null else now() + ((p.n * v.n) % 23 - 2) * interval '1 day' end,
  case when v.n % 6 = 1 then 'Renseignements : a@cabinet.example' when v.n % 2 = 0 then 'Maison' end,
  case v.n % 8 when 1 then 'Me Test a@cabinet.example' when 2 then '01 00 00 00 00' when 3 then 'greffe@justice.fr' end,
  p.payload,
  (array['needs_enrichment', 'premium_ready', 'internal_only', 'needs_enrichment'])[1 + (p.n + v.n) % 4],
  case when v.n % 9 = 0 then 'hold' end,
  case when v.n % 9 = 0 then 'Motif de test pgTAP' end,
  case when v.n % 5 <> 0 then (p.n * 7 + v.n) % 6 end,
  (array['tribunal', 'tribunal', 'notary'])[1 + v.n % 3],
  (array['verified', 'cross_checked', 'pending'])[1 + (p.n + v.n) % 3],
  case when v.n % 10 = 4 then '["tribunal_inconsistent"]'::jsonb else '[]'::jsonb end,
  (array['PGTAP990-OUI', 'PGTAP990-OUI', 'PGTAP990-NON', null])[1 + (p.n * 3 + v.n) % 4]
from payloads_990 p cross join generate_series(0, 39) as v(n);

-- Registre interne et dossiers déjà ouverts, sur une partie des ventes.
insert into auth.users (id) values ('99000000-0000-4000-8000-000000000001');
create temporary table ranked_990 on commit drop as
  select id, row_number() over (order by source_url) as n from public.auction_sales;
insert into public.information_agent_contacts (
  email, observed_at, observed_by, scope_sale_id, sale_id, source_kind, metadata, opposition_status, bounce_status
)
select 'contact' || n || '@cabinet.example', now(), 'agent', id, id, case when n % 4 = 0 then 'admin_entry' else 'sale_listing' end,
       case when n % 3 = 0 then '{}'::jsonb else '{"observation_channel": "licitor_cloudflare_decoded"}'::jsonb end,
       case when n % 5 = 0 then 'opposed' else 'none' end, case when n % 7 = 0 then 'permanent' else 'none' end
  from ranked_990 where n % 13 < 3;
insert into public.information_agent_cases (
  sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text, question_keys, metadata
)
select id, '99000000-0000-4000-8000-000000000001', case when n % 2 = 0 then 'sent' else 'draft' end, 'a@cabinet.example',
       'a@cabinet.example', 'Objet de test', 'Corps de test de plus de vingt caractères.', array['documents'],
       case when n % 3 = 0 then '{"delivery": {"status": "bounced"}}'::jsonb else '{}'::jsonb end
  from ranked_990 where n % 11 < 4;

-- Le jeu d'essai couvre bien tout ----------------------------------------------------------------------------------------
select ok(
  (select bool_and((pg_temp.queue_before(200, 0, null) -> 'counts' ->> class)::integer > 0)
     from unnest(array['A', 'B', 'C', 'D']) as class),
  'chaque classe a des ventes'
);
select cmp_ok(
  (pg_temp.queue_before(200, 0, null) ->> 'total')::integer, '>', 200, 'la file dépasse une page'
);

-- Même résultat ----------------------------------------------------------------------------------------------------------
create function pg_temp.different_pages(p_class text) returns bigint
language sql as $function$
  select count(*)
    from (values (null::integer), (0), (37), (500)) as size(n)
    cross join (values (null::integer), (-5), (37), (200)) as start(n)
   where public.admin_information_agent_queue(size.n, start.n, p_class)
         is distinct from pg_temp.queue_before(size.n, start.n, p_class);
$function$;
select is(pg_temp.different_pages(null), 0::bigint, 'sans classe : mêmes ventes, même ordre, mêmes totaux');
select is(pg_temp.different_pages('A'), 0::bigint, 'classe A : même résultat');
select is(pg_temp.different_pages('B'), 0::bigint, 'classe B : même résultat');
select is(pg_temp.different_pages('C'), 0::bigint, 'classe C : même résultat');
select is(pg_temp.different_pages('D'), 0::bigint, 'classe D : même résultat');
select is(
  (select count(*) from public.auction_sales sale
    where app_private.sale_has_court_registry_email(sale) is distinct from pg_temp.court_before(sale)),
  0::bigint, 'la preuve « adresse du tribunal » est la même pour chaque vente'
);
select throws_ok(
  $$select public.admin_information_agent_queue(10, 0, 'Z')$$, '22023', 'Classe de file inconnue.',
  'une classe inconnue est refusée'
);

-- Droits et réglages -------------------------------------------------------------------------------------------------------
select ok(
  (select prosecdef and provolatile = 's' and proconfig = array['search_path=""', 'jit=off']
     from pg_proc where oid = 'public.admin_information_agent_queue(integer, integer, text)'::regprocedure)
  and (select bool_and(not prosecdef and provolatile = 's' and proconfig = array['search_path=""'])
         from pg_proc where oid in (
           'app_private.sale_has_court_registry_email(public.auction_sales)'::regprocedure,
           'app_private.court_has_registry_email(text, text, text, text, jsonb, text)'::regprocedure)),
  'les fonctions gardent leurs réglages'
);
select ok(
  (select bool_and(
     has_function_privilege('service_role', routine, 'execute')
     and not has_function_privilege('anon', routine, 'execute')
     and not has_function_privilege('authenticated', routine, 'execute'))
   from unnest(array[
     'public.admin_information_agent_queue(integer, integer, text)',
     'app_private.sale_has_court_registry_email(public.auction_sales)',
     'app_private.court_has_registry_email(text, text, text, text, jsonb, text)']) as routine),
  'elles restent réservées au serveur'
);
set local role service_role;
select lives_ok($$select public.admin_information_agent_queue(100, 0, 'A')$$, 'le serveur lit la file');
reset role;

select * from finish();
rollback;
