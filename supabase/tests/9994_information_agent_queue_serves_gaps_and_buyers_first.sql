-- 20270105002200 : à classe de contact égale, la file de l'agent d'information sert d'abord les ventes à qui manque la surface,
-- l'occupation ou toute pièce, puis la date la plus proche au-delà du délai minimal. Réglage prioritise_buyer_sales allumé, les
-- ventes débloquées puis suivies passent avant ; éteint (par défaut), aucune donnée de compte ne change l'ordre.
begin;

select plan(20);

insert into auth.users (id, email) values
  ('99940000-0000-4000-8000-000000000001', 'acheteur@client.example'),
  ('99940000-0000-4000-8000-000000000002', 'administrateur@client.example'),
  ('99940000-0000-4000-8000-000000000003', 'essai@interne-9994.example'),
  ('99940000-0000-4000-8000-000000000004', 'oppose@client.example');
insert into public.user_profiles (user_id, email, user_role) values
  ('99940000-0000-4000-8000-000000000001', 'acheteur@client.example', 'user'),
  ('99940000-0000-4000-8000-000000000002', 'administrateur@client.example', 'admin'),
  ('99940000-0000-4000-8000-000000000003', 'Essai@Interne-9994.example', 'user'),
  ('99940000-0000-4000-8000-000000000004', 'oppose@client.example', 'user')
on conflict (user_id) do update set email = excluded.email, user_role = excluded.user_role;
insert into public.information_agent_internal_domains (domain) values ('interne-9994.example');

-- Fiche complète par défaut (surface, occupation, une pièce), classe A, dans 40 jours.
create function pg_temp.sale(
  p_mark text, p_days integer, p_surface numeric default 50, p_occupancy text default 'vacant',
  p_document boolean default true, p_ready boolean default false, p_contact text default 'Me Test a@cabinet.example',
  p_type text default 'apartment'
) returns void
language plpgsql as $function$
declare
  v_url text := 'https://example.test/pgtap-9994/' || p_mark;
begin
  insert into public.auction_sales (
    source_name, source_url, title, status, sale_date, lawyer_contact, app_surface_m2, occupancy_status, property_type,
    premium_readiness_status, premium_readiness_score
  ) values (
    'pgtap', v_url, 'Vente', 'upcoming', now() + p_days * interval '1 day', p_contact, p_surface, p_occupancy, p_type,
    case when p_ready then 'premium_ready' else 'needs_enrichment' end, 50
  );
  if p_document then
    insert into public.auction_documents (source_url, document_url) values (v_url, v_url || '/cahier.pdf');
  end if;
end;
$function$;

select pg_temp.sale('k-debloquee', 60);
select pg_temp.sale('j-favori', 50);
select pg_temp.sale('i-dossier', 55);
select pg_temp.sale('h-sans-surface', 45, p_surface => null);
select pg_temp.sale('g-sans-occupation', 46, p_occupancy => 'unknown');
select pg_temp.sale('f-sans-piece', 47, p_document => false);
select pg_temp.sale('e-complete', 20);
select pg_temp.sale('d-parking', 21, p_surface => null, p_type => 'parking');
select pg_temp.sale('c-trop-proche', 5);
select pg_temp.sale('b-prete', 15, p_ready => true);
select pg_temp.sale('a-prete-sans-occupation', 48, p_occupancy => null, p_ready => true);
select pg_temp.sale('z-sans-contact', 30, p_contact => null);

create function pg_temp.sale_id(p_mark text) returns uuid
language sql as $function$
  select id from public.auction_sales where source_url = 'https://example.test/pgtap-9994/' || p_mark;
$function$;
insert into public.user_sale_unlocks (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('k-debloquee'));
insert into public.user_favorites (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('j-favori'));
insert into public.sale_workspaces (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('i-dossier'));

create function pg_temp.queued(p_class text) returns text[]
language sql as $function$
  select coalesce(array_agg(substring(sale.source_url from '[^/]+$') order by item.ordinality), array[]::text[])
    from jsonb_array_elements(public.admin_information_agent_queue(200, 0, p_class) -> 'items') with ordinality as item(value, ordinality)
    join public.auction_sales sale on sale.id = (item.value ->> 'id')::uuid
   where sale.source_url like 'https://example.test/pgtap-9994/%';
$function$;

-- Réglage éteint ------------------------------------------------------------------------------------------------------------
select is(
  (select prioritise_buyer_sales from public.information_agent_autopilot_settings where singleton), true,
  '20270105003200 : les ventes débloquées ou suivies passent d''abord'
);
update public.information_agent_autopilot_settings set prioritise_buyer_sales = false where singleton;
select is(
  pg_temp.queued('A'),
  array['h-sans-surface', 'g-sans-occupation', 'f-sans-piece', 'a-prete-sans-occupation',
        'e-complete', 'd-parking', 'j-favori', 'i-dossier', 'k-debloquee', 'c-trop-proche'],
  'éteint : lacunes graves, puis date ; ni déblocage, ni favori, ni dossier ne comptent'
);
update public.information_agent_autopilot_settings set prioritise_buyer_sales = true where singleton;

-- Ordre --------------------------------------------------------------------------------------------------------------------
select is(
  pg_temp.queued('A'),
  array['k-debloquee', 'j-favori', 'i-dossier', 'h-sans-surface', 'g-sans-occupation', 'f-sans-piece',
        'a-prete-sans-occupation', 'e-complete', 'd-parking', 'c-trop-proche'],
  'débloquée, suivies, lacunes graves, puis date la plus proche dans le délai'
);
select is(
  (pg_temp.queued(null))[1:4], array['h-sans-surface', 'g-sans-occupation', 'f-sans-piece', 'a-prete-sans-occupation'],
  'l''écran d''administration, qui lit toutes les classes, ne laisse pas deviner les ventes débloquées ou suivies'
);
select ok(not 'b-prete' = any (pg_temp.queued('A')), 'une fiche prête sans lacune de surface ni d''occupation reste hors de la file');

update public.auction_sales set documents = '[{"url": "https://example.test/cahier.pdf"}]' where id = pg_temp.sale_id('f-sans-piece');
select ok(
  array_position(pg_temp.queued('A'), 'f-sans-piece') > array_position(pg_temp.queued('A'), 'e-complete'),
  'une pièce de l''annonce compte comme une pièce'
);
update public.auction_sales set property_type = 'land', land_surface_m2 = 900 where id = pg_temp.sale_id('h-sans-surface');
select ok(
  array_position(pg_temp.queued('A'), 'h-sans-surface') > array_position(pg_temp.queued('A'), 'g-sans-occupation'),
  'la surface d''un terrain est celle du terrain'
);

-- Classe de contact d'abord ----------------------------------------------------------------------------------------------------
insert into public.user_sale_unlocks (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('z-sans-contact'));
select ok(not 'z-sans-contact' = any (pg_temp.queued(null)), 'un déblocage ne change pas la classe de contact');
select is(pg_temp.queued('D'), array['z-sans-contact'], 'la vente sans contact reste en classe D');

-- Comptes qui ne comptent pas -----------------------------------------------------------------------------------------------
select set_config('pgtap.before', array_to_string(pg_temp.queued('A'), ','), true);
insert into public.user_sale_unlocks (user_id, sale_id) values
  ('99940000-0000-4000-8000-000000000002', pg_temp.sale_id('c-trop-proche')),
  ('99940000-0000-4000-8000-000000000003', pg_temp.sale_id('c-trop-proche'));
insert into public.user_favorites (user_id, sale_id) values
  ('99940000-0000-4000-8000-000000000002', pg_temp.sale_id('d-parking')),
  ('99940000-0000-4000-8000-000000000003', pg_temp.sale_id('d-parking'));
insert into public.sale_workspaces (user_id, sale_id) values
  ('99940000-0000-4000-8000-000000000002', pg_temp.sale_id('e-complete')),
  ('99940000-0000-4000-8000-000000000003', pg_temp.sale_id('e-complete'));
select is(array_to_string(pg_temp.queued('A'), ','), current_setting('pgtap.before'), 'un administrateur et un compte d''essai ne comptent pas');
insert into public.data_subject_requests (user_id, requester_email, request_type)
values ('99940000-0000-4000-8000-000000000004', 'oppose@client.example', 'restriction');
insert into public.user_sale_unlocks (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000004', pg_temp.sale_id('c-trop-proche'));
select is(array_to_string(pg_temp.queued('A'), ','), current_setting('pgtap.before'), 'une personne qui demande la limitation ne compte pas');
update public.data_subject_requests set request_type = 'consent_withdrawal' where user_id = '99940000-0000-4000-8000-000000000004';
select is(array_to_string(pg_temp.queued('A'), ','), current_setting('pgtap.before'), 'une personne qui a retiré son accord ne compte pas');
update public.data_subject_requests set request_type = 'objection' where user_id = '99940000-0000-4000-8000-000000000004';
select is(array_to_string(pg_temp.queued('A'), ','), current_setting('pgtap.before'), 'une personne qui s''est opposée ne compte pas');
update public.data_subject_requests set status = 'rejected', completed_at = statement_timestamp(), resolution_code = 'refus'
where user_id = '99940000-0000-4000-8000-000000000004';
select is((pg_temp.queued('A'))[1:2], array['k-debloquee', 'c-trop-proche'], 'une opposition rejetée n''écarte plus son compte');
delete from public.user_sale_unlocks where user_id = '99940000-0000-4000-8000-000000000004';
insert into public.sale_workspaces (user_id, sale_id, tracking_status)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('c-trop-proche'), 'archived');
select is(array_to_string(pg_temp.queued('A'), ','), current_setting('pgtap.before'), 'un dossier archivé n''est plus suivi');
insert into public.user_favorites (user_id, sale_id)
values ('99940000-0000-4000-8000-000000000001', pg_temp.sale_id('c-trop-proche'));
select ok(array_position(pg_temp.queued('A'), 'c-trop-proche') <= 4, 'le même suivi par un client compte');

-- Rien d'un compte ne sort ------------------------------------------------------------------------------------------------------
select is(
  (select array_agg(key order by key) from jsonb_object_keys(public.admin_information_agent_queue(200, 0, 'A')) as key),
  array['counts', 'impossible', 'items', 'total'], 'la réponse garde sa forme'
);
select is(
  (select array_agg(distinct key order by key)
     from jsonb_array_elements(public.admin_information_agent_queue(200, 0, 'A') -> 'items') as item,
          jsonb_object_keys(item) as key),
  array['class', 'id'], 'chaque vente ne porte que son identifiant et sa classe'
);
select ok(
  (select prosecdef and provolatile = 's' and proconfig = array['search_path=""', 'jit=off']
     from pg_proc where oid = 'public.admin_information_agent_queue(integer, integer, text)'::regprocedure),
  'la fonction garde ses réglages'
);
select ok(
  has_function_privilege('service_role', 'public.admin_information_agent_queue(integer, integer, text)', 'execute')
  and not has_function_privilege('anon', 'public.admin_information_agent_queue(integer, integer, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.admin_information_agent_queue(integer, integer, text)', 'execute'),
  'elle reste réservée au serveur'
);

select * from finish();
rollback;
