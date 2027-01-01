-- 20270105003430 : pièces d'un tiers sur un dossier, plafond compté par la base.
begin;

select plan(6);

insert into auth.users (id) values ('99990000-0000-4000-8000-000000000003');
insert into public.auction_sales (id, source_name, source_url, status)
values ('99990000-1000-4000-8000-000000000301', 'outsider-cap-pgtap', 'https://example.test/outsider-cap', 'upcoming');
insert into public.information_agent_missions (
  id, user_id, sale_id, recipient_email, subject, body_text, question_keys, missing_information, privacy_version
) values (
  '99990000-2000-4000-8000-000000000301', '99990000-0000-4000-8000-000000000003', '99990000-1000-4000-8000-000000000301',
  'contact@example.test', 'Objet de la demande', 'Merci de transmettre les informations du dossier.',
  array['surface'], array['surface'], '9999-pgtap'
);
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text, question_keys,
  missing_information
)
select ('99990000-3000-4000-8000-00000000030' || n)::uuid, '99990000-1000-4000-8000-000000000301',
  '99990000-0000-4000-8000-000000000003', 'sent', 'contact' || n || '@example.test', 'contact' || n || '@example.test',
  'Objet de la demande', 'Merci de transmettre les informations du dossier.', array['surface'], array['surface']
from generate_series(1, 2) n;
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text
)
select ('99990000-4000-4000-8000-00000000030' || n)::uuid, '99990000-2000-4000-8000-000000000301',
  ('99990000-3000-4000-8000-00000000030' || n)::uuid, '99990000-0000-4000-8000-000000000003', 'inbound', 'reply',
  'received', 'Réponse', 'Voici les informations.'
from generate_series(1, 2) n;

create function pg_temp.piece(n integer, piece text, metadata jsonb) returns void language sql as $$
  insert into public.information_agent_evidence_assets (
    case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256, metadata
  ) values (
    ('99990000-3000-4000-8000-00000000030' || n)::uuid, ('99990000-4000-4000-8000-00000000030' || n)::uuid,
    '99990000-1000-4000-8000-000000000301', 'outsider-cap/' || n || '/' || piece, piece, 'application/pdf', 1234,
    repeat('a', 64), metadata
  )
$$;

select pg_temp.piece(1, 'contact.pdf', '{}');
select lives_ok($$select pg_temp.piece(1, 'tiers-1.pdf', '{"outsider_evidence_cap": 2, "garde": true}')$$,
  'sous le plafond, la pièce d''un tiers est gardée');
select is(
  (select metadata from public.information_agent_evidence_assets where storage_path = 'outsider-cap/1/tiers-1.pdf'),
  '{"garde": true}'::jsonb, 'la consigne ne reste pas sur la pièce');
select throws_ok($$select pg_temp.piece(1, 'tiers-2.pdf', '{"outsider_evidence_cap": 2}')$$, '54000',
  'Information-agent outsider evidence cap reached.', 'au plafond, la pièce d''un tiers est refusée');
select lives_ok($$select pg_temp.piece(1, 'contact-2.pdf', '{}')$$, 'le professionnel contacté n''a pas ce plafond');
select lives_ok($$select pg_temp.piece(2, 'tiers-1.pdf', '{"outsider_evidence_cap": 2}')$$,
  'le plafond se compte par dossier');
select ok(
  not has_function_privilege('service_role', 'app_private.enforce_information_agent_outsider_evidence_cap()', 'execute')
    and not has_function_privilege('authenticated', 'app_private.enforce_information_agent_outsider_evidence_cap()', 'execute'),
  'la règle ne s''appelle pas directement');

select * from finish();
rollback;
