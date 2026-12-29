-- 20270105000600 : la file de l'agent d'information ne propose pas une vente en quarantaine, quelle que soit sa classe ; elle
-- la propose de nouveau une fois la quarantaine levée, et n'écarte aucune autre vente.
begin;

select plan(6);

-- Une vente par classe et par cas : a (montrée), b (en quarantaine). Contenu : A champ de contact, B texte libre, D rien.
insert into public.auction_sales (source_name, source_url, title, status, sale_date, lawyer_contact, description, raw_payload)
select 'pgtap', 'https://example.test/pgtap-993/' || k.class || '/' || q.mark, 'Vente', k.status, now() + interval '30 days',
       case when k.class = 'A' then 'Me Test a@cabinet.example' end,
       case when k.class = 'B' then 'Renseignements : a@cabinet.example' else 'Maison' end,
       q.payload
  from (values ('A', 'upcoming'), ('B', 'postponed'), ('D', 'unknown')) as k(class, status)
 cross join (values ('a', '{}'::jsonb), ('b', '{"publication_quarantine": "source_identity_conflict"}')) as q(mark, payload);

create function pg_temp.queued(p_class text) returns text[]
language sql as $function$
  select array_agg(right(sale.source_url, 3) order by sale.source_url)
    from pg_catalog.jsonb_array_elements(public.admin_information_agent_queue(200, 0, p_class) -> 'items') as item
    join public.auction_sales sale on sale.id = (item ->> 'id')::uuid
   where sale.source_url like 'https://example.test/pgtap-993/%';
$function$;
create temporary table counts_993 on commit drop as
  select public.admin_information_agent_queue(1, 0, null) -> 'counts' as counts;

select is(
  (select array_agg(catalogue_quarantined order by source_url) from public.auction_sales
    where source_url like 'https://example.test/pgtap-993/%'),
  array[false, true, false, true, false, true], 'une vente sur deux est en quarantaine, avec un statut « à venir »'
);
select is(pg_temp.queued('A'), array['A/a'], 'classe A : seule la vente montrée est proposée');
select is(pg_temp.queued('B'), array['B/a'], 'classe B : seule la vente montrée est proposée');
select is(pg_temp.queued('D'), array['D/a'], 'classe D : seule la vente montrée est proposée');

update public.auction_sales set raw_payload = '{}' where source_url = 'https://example.test/pgtap-993/A/b';
select is(pg_temp.queued('A'), array['A/a', 'A/b'], 'quarantaine levée : la vente revient dans la file');
select is(
  ((public.admin_information_agent_queue(1, 0, null) -> 'counts' ->> 'A')::integer
    - (select (counts ->> 'A')::integer from counts_993)),
  1, 'les totaux suivent'
);

select * from finish();
rollback;
