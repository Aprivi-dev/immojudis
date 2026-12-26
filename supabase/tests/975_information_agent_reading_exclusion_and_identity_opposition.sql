-- 20270104230000 : une vente exclue de la lecture automatique des pièces (public.document_reading_exclusions) ne donne
-- aucun fait de pièce jointe à juger ni à publier, même lu avant l'exclusion ; un professionnel opposé sous une autre
-- adresse, ou par sa structure, ne voit aucune de ses réponses jugée ni publiée automatiquement.
begin;

set local timezone = 'UTC';

select plan(17);

select ok(
  bool_and(
    has_function_privilege('service_role', signature, 'execute')
    and not has_function_privilege('authenticated', signature, 'execute')
    and not has_function_privilege('anon', signature, 'execute')
  ),
  'both reads are open to the server only'
)
from unnest(array[
  'public.sales_excluded_from_document_reading(uuid[])', 'public.information_agent_opposed_cases(uuid[])'
]) as signature;

-- Fixtures : une vente, un dossier d'avocat, sa réponse, un cahier joint lu en entier, un fait du cahier et un du corps
insert into auth.users (id) values ('97500000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('97500000-0000-4000-8000-0000000000a1', 'attachment-publication-admin-975@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur, occupancy_status,
  raw_payload, sale_procedure, sale_venue_type, quality_flags
) values (
  '97500000-1000-4000-8000-000000000001', 'licitor', 'https://example.test/975/sale-1', 'upcoming',
  current_timestamp + interval '20 days', 'Alphaville', 'apartment', null, 'unknown',
  '{}'::jsonb, '{}'::jsonb, 'tribunal', '[]'::jsonb
);

insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
) values (
  '97500000-3000-4000-8000-000000000001', '97500000-1000-4000-8000-000000000001',
  '97500000-0000-4000-8000-0000000000a1', 'review', 'source_lawyer', 'avocat-975@example.test',
  'avocat-975@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['occupancy'], array['occupancy'], now() - interval '3 days', now() - interval '2 days'
);

insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
) values (
  '97500000-2000-4000-8000-000000000001', '97500000-0000-4000-8000-0000000000a1',
  '97500000-1000-4000-8000-000000000001', '97500000-3000-4000-8000-000000000001', 'sent',
  'avocat-975@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['occupancy'], array['occupancy'], '975-pgtap'
);

insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
) values (
  '97500000-4000-4000-8000-000000000001', '97500000-2000-4000-8000-000000000001',
  '97500000-3000-4000-8000-000000000001', '97500000-0000-4000-8000-0000000000a1',
  'inbound', 'reply', 'received', 'Re: Demande d''informations',
  'Veuillez trouver ci-joint le cahier des conditions de vente.',
  now() - interval '2 days', 'attachment-publication-provider-975-1',
  '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "inbound_processing": {"status": "review", "reason": "candidate_or_attachment_review"}}'::jsonb
);

-- Le cahier joint, lu en entier par l'IA (pages 1 à 4), sans consigne.
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256,
  provider_attachment_id
) values (
  '97500000-6000-4000-8000-000000000001', '97500000-3000-4000-8000-000000000001',
  '97500000-4000-4000-8000-000000000001', '97500000-1000-4000-8000-000000000001',
  '97500000-3000-4000-8000-000000000001/97500000-4000-4000-8000-000000000001/att-1/cahier.pdf',
  'cahier.pdf', 'application/pdf', 4096,
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', 'att-975-1'
);
update public.information_agent_evidence_extractions
set status = 'completed', attempts = 1, completed_at = now(), document_kind = 'cahier_conditions_vente',
    extracted_facts = '[{"fact_key": "occupancy_status", "proposed_value": {"value": "vacant"}}, {"fact_key": "starting_price_eur", "proposed_value": {"value": 95000}}]'::jsonb,
    metadata = metadata || '{"reading": {"complete": true, "pages_read": 4, "pages_total": 4, "model_pages": [1, 2, 3, 4], "prompt_injection_seen": false, "first_annex_page": null, "pv_or_lease_pages": [], "named_occupant_pages": []}}'::jsonb
where asset_id = '97500000-6000-4000-8000-000000000001';

insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values
  ('97500000-5000-4000-8000-000000000001', '97500000-3000-4000-8000-000000000001',
   '97500000-4000-4000-8000-000000000001', '97500000-1000-4000-8000-000000000001',
   '97500000-6000-4000-8000-000000000001', 'occupancy_status', '{"value": "vacant"}'::jsonb, 'Libre',
   'Le bien vendu est actuellement libre de toute occupation', 0.9, 'semantic_evidence_v3', 2, 'page:2', 'pending'),
  ('97500000-5000-4000-8000-000000000002', '97500000-3000-4000-8000-000000000001',
   '97500000-4000-4000-8000-000000000001', '97500000-1000-4000-8000-000000000001',
   '97500000-6000-4000-8000-000000000001', 'starting_price_eur', '{"value": 95000}'::jsonb, '95 000 €',
   'La mise à prix est fixée à 95 000 euros', 0.9, 'semantic_evidence_v3', 3, 'page:3', 'pending');

-- L'administrateur passe en automatique, avec son jeton.
select set_config('request.jwt.claims', '{"sub":"97500000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
select public.set_information_agent_auto_publication_mode('auto');
select set_config('request.jwt.claims', '', true);
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
) values (
  '97500000-5000-4000-8000-000000000003', '97500000-3000-4000-8000-000000000001',
  '97500000-4000-4000-8000-000000000001', '97500000-1000-4000-8000-000000000001', 'surface_m2',
  '{"value": 54}'::jsonb, '54 m²', 'La surface est de 54 m²', 0.9, 'pending'
);
update public.auction_sales
set source_urls = '["https://example.test/975/sale-1", "https://example.test/975/absorbed"]'::jsonb
where id = '97500000-1000-4000-8000-000000000001';

create function pg_temp.to_judge_975() returns text[] language sql as $$
  select coalesce(array_agg(fact_key order by fact_key), '{}'::text[])
  from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)
$$;
create function pg_temp.publish_975(p_fact text, p_key text) returns jsonb language sql as $$
  select public.publish_information_agent_fact_auto(
    p_fact::uuid, p_key, 'auto_publication_v2', 'auto_publication_arbiter_v2')
$$;

select is(
  pg_temp.to_judge_975(),
  array['occupancy_status', 'starting_price_eur', 'surface_m2'],
  'without exclusion nor opposition, the facts of the attachment and of the body are judged'
);
select public.record_information_agent_auto_publication_arbitration(
  '97500000-5000-4000-8000-000000000001', null, 'completed', true, 'clear_statement', 0.9,
  'claude-haiku-5-5', 'auto_publication_arbiter_v2', null, 'vacant');

-- Exclusion arrivée entre le verdict et la publication, sous une URL reprise d'un doublon et pour tout motif ----------
set local role service_role;
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/975/absorbed', 'correction');
select is(
  public.sales_excluded_from_document_reading(array['97500000-1000-4000-8000-000000000001']::uuid[]),
  array['97500000-1000-4000-8000-000000000001']::uuid[],
  'an exclusion under an address taken over from a duplicate excludes the sale'
);
select is(
  public.information_agent_opposed_cases(array['97500000-3000-4000-8000-000000000001']::uuid[]),
  '{}'::uuid[],
  'the case is not opposed'
);
reset role;
select is(
  app_private.information_agent_auto_publication_source_blocks('97500000-5000-4000-8000-000000000001'),
  array['attachment_reading_excluded'],
  'the exclusion is the only refusal of the fact of the attachment'
);
select is(
  pg_temp.to_judge_975(),
  array['surface_m2'],
  'the model judges no fact of an attachment of an excluded sale; the text of the message is not concerned'
);
select is(
  pg_temp.publish_975('97500000-5000-4000-8000-000000000001', 'occupancy_status'),
  '{"status": "review", "reasons": ["attachment_reading_excluded"]}'::jsonb,
  'a fact already confirmed by the model is not published once the sale is excluded'
);
select is(
  (select status from public.information_agent_fact_candidates where id = '97500000-5000-4000-8000-000000000001'),
  'pending',
  'the fact stays for a human review'
);
select is(
  (select reasons from public.information_agent_auto_publication_decisions
   where fact_id = '97500000-5000-4000-8000-000000000001' order by decided_at desc, id desc limit 1),
  array['attachment_reading_excluded'],
  'the journal keeps the reason'
);
select is(
  public.sales_excluded_from_document_reading(array['97500000-1000-4000-8000-0000000000ff']::uuid[]),
  array['97500000-1000-4000-8000-0000000000ff']::uuid[],
  'an unknown sale counts as excluded'
);
select is(public.sales_excluded_from_document_reading('{}'), '{}'::uuid[], 'no sale asked, no sale excluded');
delete from public.document_reading_exclusions where source_url = 'https://example.test/975/absorbed';

-- Opposition par identité ou par structure, sans ligne opposée pour cette adresse --------------------------------------
update public.information_agent_missions
set recipient_identity_keys = array['lawyer|alphaville|dupont marie']
where id = '97500000-2000-4000-8000-000000000001';
insert into public.information_agent_identity_oppositions (identity_key) values ('lawyer|alphaville|dupont marie');
select is(
  public.information_agent_opposed_cases(
    array['97500000-3000-4000-8000-000000000001', '97500000-3000-4000-8000-0000000000ff']::uuid[]),
  array['97500000-3000-4000-8000-000000000001', '97500000-3000-4000-8000-0000000000ff']::uuid[],
  'a recipient opposed under another address is opposed; an unknown case counts as opposed'
);
select is(pg_temp.to_judge_975(), '{}'::text[], 'no reply of an opposed professional is judged, attachment nor body');
select is(
  pg_temp.publish_975('97500000-5000-4000-8000-000000000001', 'occupancy_status') -> 'reasons',
  '["contact_opposed"]'::jsonb,
  'an opposition recorded after the verdict stops the publication'
);
delete from public.information_agent_identity_oppositions;
insert into public.information_agent_identity_oppositions (identity_key) values ('structure|domain|cabinet-975.test');
update public.information_agent_cases
set recipient_email = 'avocat@paris.cabinet-975.test', normalized_recipient_email = 'avocat@paris.cabinet-975.test'
where id = '97500000-3000-4000-8000-000000000001';
select is(
  public.information_agent_opposed_cases(array['97500000-3000-4000-8000-000000000001']::uuid[]),
  array['97500000-3000-4000-8000-000000000001']::uuid[],
  'the opposition of a structure covers the addresses of its subdomains'
);
update public.information_agent_cases
set recipient_email = 'avocat@autre-975.test', normalized_recipient_email = 'avocat@autre-975.test'
where id = '97500000-3000-4000-8000-000000000001';
select is(
  public.information_agent_opposed_cases(array['97500000-3000-4000-8000-000000000001']::uuid[]),
  '{}'::uuid[],
  'the opposition of a structure does not cover another domain'
);

-- Sans exclusion ni opposition : la publication reste possible ----------------------------------------------------------
select is(
  pg_temp.publish_975('97500000-5000-4000-8000-000000000001', 'occupancy_status') ->> 'status',
  'published',
  'a fact of an attachment is published when nothing opposes it'
);

select * from finish();

rollback;
