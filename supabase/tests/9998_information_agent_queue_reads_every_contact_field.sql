-- 20270105002700 : la file de l'agent d'information classe en A une vente dont l'adresse est dans un champ de contact que
-- lit le résolveur : blocs structurés de l'annonce, annonces d'autres sources, blocs de visite, de vendeur ou de notaire.
begin;

select plan(21);

create function pg_temp.sale(p_mark text, p_raw jsonb, p_observations jsonb default '[]', p_contact text default null)
returns void language sql as $$
  insert into public.auction_sales (
    source_name, source_url, title, status, sale_date, lawyer_contact, raw_payload, observations
  ) values (
    'pgtap', 'https://example.test/pgtap-9998/' || p_mark, 'Vente', 'upcoming', now() + interval '40 days', p_contact,
    p_raw, p_observations
  );
$$;
create function pg_temp.class_of(p_mark text) returns text language sql as $$
  select class_name
  from unnest(array['A', 'B', 'C', 'D']) as class_name
  cross join lateral jsonb_array_elements(public.admin_information_agent_queue(200, 0, class_name) -> 'items') as item
  join public.auction_sales sale on sale.id = (item ->> 'id')::uuid
  where sale.source_url = 'https://example.test/pgtap-9998/' || p_mark;
$$;

select pg_temp.sale('contact', '{"source_property_features":{"contact":{"email":"a@etude.example"}}}');
select pg_temp.sale('gestionnaire', '{"source_property_features":{"manager":{"managers":[{"email":"a@service.example"}]}}}');
select pg_temp.sale('notaire', '{"source_property_features":{"lawyer":{"notary":{"email":"a@etude.example"}}}}');
select pg_temp.sale('visite', '{"source_blocks":{"visite":"Commissaire de justice : a@etude.example"}}');
select pg_temp.sale('vendeur', '{"source_blocks":{"vendeur":"a@etude.example"}}');
select pg_temp.sale('autre-annonce-bloc', '{}', '[{"raw_payload":{"source_blocks":{"contact_avocat":"a@cabinet.example"}}}]');
select pg_temp.sale('autre-annonce-structure', '{}',
  '[{"raw_payload":{}},{"raw_payload":{"source_property_features":{"contact":{"email":"a@etude.example"}}}}]');
select pg_temp.sale('texte', '{"source_blocks":{"description":"a@etude.example"}}');
select pg_temp.sale('autre-annonce-texte', '{}', '[{"raw_payload":{"source_blocks":{"description":"a@etude.example"}}}]');
select pg_temp.sale('texte-de-la-source', '{"source_description":"a@etude.example"}');
select pg_temp.sale('caracteristique', '{"source_property_features":{"listing":{"note":"a@etude.example"}}}');
select pg_temp.sale('juridiction', '{"source_property_features":{"contact":{"email":"greffe@justice.fr"}}}');
select pg_temp.sale('forme-inattendue', '[1]', '{"raw_payload":"texte"}');

select is(pg_temp.class_of('contact'), 'A', 'the contact block of the listing');
select is(pg_temp.class_of('gestionnaire'), 'A', 'a manager nested in its block');
select is(pg_temp.class_of('notaire'), 'A', 'the notary of the lawyer block');
select is(pg_temp.class_of('visite'), 'A', 'a visit block');
select is(pg_temp.class_of('vendeur'), 'A', 'a seller block');
select is(pg_temp.class_of('autre-annonce-bloc'), 'A', 'a contact block of another source');
select is(pg_temp.class_of('autre-annonce-structure'), 'A', 'a structured contact of the second observation');
select is(pg_temp.class_of('texte'), 'B', 'a free text block stays uncertain');
select is(pg_temp.class_of('autre-annonce-texte'), 'B', 'so does the free text of another source');
select is(pg_temp.class_of('texte-de-la-source'), 'B', 'so does the description of the source');
select is(pg_temp.class_of('caracteristique'), 'D', 'an address outside the contact fields is not a contact');
select isnt(pg_temp.class_of('juridiction'), 'A', 'a court address is never a contact');
select is(pg_temp.class_of('forme-inattendue'), 'D', 'an unexpected shape is read without error');

-- Registre interne : chaque canal de collecte que lit le résolveur fait entrer la vente dans la file, aucun autre.
select pg_temp.sale('personne-nommee', '{}');
select pg_temp.sale('cabinet-avoventes', '{}');
select pg_temp.sale('autre-canal', '{}');
insert into public.information_agent_contacts (email, observed_at, observed_by, scope_sale_id, sale_id, source_kind, metadata)
select mark || '@etude.example', now(), 'agent', sale.id, sale.id, 'sale_listing', jsonb_build_object('observation_channel', channel)
  from (values ('personne-nommee', 'listing_named_person'), ('cabinet-avoventes', 'avoventes_script_decoded'), ('autre-canal', 'inconnu')) as contact(mark, channel)
  join public.auction_sales sale on sale.source_url = 'https://example.test/pgtap-9998/' || mark;
select is(pg_temp.class_of('personne-nommee'), 'A', 'the person named for the sale, kept in the internal register');
select is(pg_temp.class_of('cabinet-avoventes'), 'A', 'the address of the law firm decoded from its listing');
select is(pg_temp.class_of('autre-canal'), 'D', 'another collection channel is ignored');
-- Adresse de l'avocat que l'agent a retrouvée lui-même ; jamais celle que l'équipe a saisie.
select pg_temp.sale(kind, '{}') from unnest(array['other_listing', 'firm_website', 'admin_entry']) kind;
insert into public.information_agent_contacts (email, observed_at, observed_by, scope_sale_id, sale_id, source_kind, source_url)
select 'trouvee@cabinet.example', now(), 'agent', sale.id, sale.id, kind, 'https://example.test/origine'
  from unnest(array['other_listing', 'firm_website', 'admin_entry']) kind
  join public.auction_sales sale on sale.source_url = 'https://example.test/pgtap-9998/' || kind;
select is(pg_temp.class_of('other_listing'), 'A', 'the address found in another listing of the lawyer');
select is(pg_temp.class_of('firm_website'), 'A', 'the address found on the website of the firm');
select isnt(pg_temp.class_of('admin_entry'), 'A', 'an address typed by the team is not a contact of the queue');

select ok(
  has_function_privilege('service_role', 'public.admin_information_agent_queue(integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.admin_information_agent_queue(integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_information_agent_queue(integer,integer,text)', 'EXECUTE'),
  'only service_role reads the queue'
);
select is(
  (select count(*)::integer from public.auction_sales where source_url like 'https://example.test/pgtap-9998/%'), 19,
  'every sale of the test is stored'
);

select * from finish();
rollback;
