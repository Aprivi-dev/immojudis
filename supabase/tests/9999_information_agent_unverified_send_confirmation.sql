begin;

select plan(26);

select ok(
  has_function_privilege('service_role', 'public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.settle_information_agent_unverified_send(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.settle_information_agent_unverified_send(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.settle_information_agent_unverified_send(uuid)', 'EXECUTE'),
  'les deux fonctions sont réservées au rôle de service'
);

insert into auth.users (id) values ('99990000-0000-4000-8000-000000000002');
insert into public.auction_sales (id, source_name, source_url, status)
select ('99990000-1000-4000-8000-00000000010' || n)::uuid, 'send-confirmation-pgtap', 'https://example.test/send-confirmation/' || n, 'upcoming'
from generate_series(1, 5) n;
-- 1 : à vérifier ; 2 : envoi en cours ; 3 : échec établi ; 4 : à vérifier, puis destinataire opposé ; 5 : à vérifier, puis
-- rebond définitif.
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text, question_keys, metadata
)
select ('99990000-3000-4000-8000-00000000010' || n)::uuid, ('99990000-1000-4000-8000-00000000010' || n)::uuid,
  '99990000-0000-4000-8000-000000000002', case when n = 2 then 'sending' else 'failed' end,
  'Avocat' || n || '@cabinet.example.test', 'avocat' || n || '@cabinet.example.test', 'Objet de la demande',
  'Bonjour, pourriez-vous nous préciser la surface ?', array['surface'], '{"garde": true}'::jsonb
from generate_series(1, 5) n;
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, recipient_kind, recipient_email, recipient_identity_keys, subject, body_text,
  question_keys, missing_information, privacy_version, status, failure_reason, metadata
)
select ('99990000-2000-4000-8000-00000000010' || n)::uuid, '99990000-0000-4000-8000-000000000002',
  ('99990000-1000-4000-8000-00000000010' || n)::uuid, ('99990000-3000-4000-8000-00000000010' || n)::uuid, 'source_lawyer',
  'Avocat' || n || '@cabinet.example.test', array['lawyer|bordeaux|fictif ' || n], 'Objet de la demande',
  'Bonjour, pourriez-vous nous préciser la surface ?', array['surface'], array['surface'], 'test',
  case when n = 2 then 'sending' else 'failed' end, 'motif',
  case when n in (1, 4, 5) then '{"send_outcome": "unverified", "trigger": "autopilot"}'::jsonb else '{"trigger": "manual"}'::jsonb end
from generate_series(1, 5) n;
update public.information_agent_cases
set initiator_mission_id = replace(id::text, '-3000-', '-2000-')::uuid
where id::text like '99990000-3000-4000-8000-%';

create function pg_temp.etat(n integer) returns text language sql as $$
  select mission.status || ' ' || coalesce(mission.provider_message_id, '-') || ' ' || case_row.status || ' ' ||
    coalesce(case_row.provider_message_id, '-')
  from public.information_agent_missions mission
  join public.information_agent_cases case_row on case_row.id = mission.case_id
  where mission.id = ('99990000-2000-4000-8000-00000000010' || n)::uuid
$$;

grant execute on function pg_temp.etat(integer) to service_role;
set local role service_role;

select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000101', 'autre@cabinet.example.test', 'email-1', '2027-01-01T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'un autre destinataire ne confirme rien');
select is(pg_temp.etat(1), 'failed - failed -', 'la demande reste à vérifier');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000999', 'avocat1@cabinet.example.test', 'email-1', '2027-01-01T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'un dossier inconnu ne confirme rien');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000101', ' AVOCAT1@cabinet.example.test', 'email-1', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  true, 'la demande à vérifier est confirmée');
select is(pg_temp.etat(1), 'sent email-1 sent email-1', 'demande et dossier envoyés, avec l''identifiant de Resend');
select is(
  (select sent_at::text || ' ' || coalesce(failure_reason, '-') || ' ' || metadata::text from public.information_agent_missions
   where id = '99990000-2000-4000-8000-000000000101'),
  ('2026-12-31T08:00:00Z'::timestamptz)::text || ' - {"trigger": "autopilot"}',
  'date de Resend, motif effacé, drapeau levé'
);
select is(
  (select metadata from public.information_agent_cases where id = '99990000-3000-4000-8000-000000000101'),
  '{"garde": true}'::jsonb, 'les autres métadonnées du dossier sont gardées'
);
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000101', 'avocat1@cabinet.example.test', 'email-2', '2026-12-31T09:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'un évènement rejoué est sans effet');
select is(pg_temp.etat(1), 'sent email-1 sent email-1', 'le premier identifiant reste');

select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000102', 'avocat2@cabinet.example.test', 'email-3', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'envoi encore en cours : rien ne change tout de suite');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000102', 'avocat2@cabinet.example.test', 'email-3', '2026-12-31T08:00:00Z',
  'email.delivered', '2026-12-31T08:00:02.5Z'),
  false, '« remis » reçu pendant l''envoi : gardé lui aussi');
select is(pg_temp.etat(2), 'sending - sending -', 'l''envoi suit son cours');
update public.information_agent_missions set status = 'failed', metadata = '{"send_outcome": "unverified"}'
where id = '99990000-2000-4000-8000-000000000102';
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000102', 'avocat2@cabinet.example.test', 'email-3', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'demande marquée, dossier pas encore : l''envoi appliquera la confirmation');
update public.information_agent_cases set status = 'failed' where id = '99990000-3000-4000-8000-000000000102';
select is(public.settle_information_agent_unverified_send('99990000-3000-4000-8000-000000000102'), true,
  'confirmation arrivée avant le marquage : appliquée ensuite');
select is(pg_temp.etat(2), 'sent email-3 sent email-3', 'demande et dossier envoyés');
select is(
  (select jsonb_build_array(mission.metadata, case_row.metadata)
   from public.information_agent_missions mission
   join public.information_agent_cases case_row on case_row.id = mission.case_id
   where mission.id = '99990000-2000-4000-8000-000000000102'),
  '[{"delivery": {"status": "delivered", "at": "2026-12-31T08:00:02.500Z"}},
    {"garde": true, "delivery": {"status": "delivered", "at": "2026-12-31T08:00:02.500Z"}}]'::jsonb,
  'remise reportée sur la demande et le dossier, même si « parti » est arrivé après'
);
select is(public.settle_information_agent_unverified_send('99990000-3000-4000-8000-000000000102'), true,
  'demande déjà confirmée entre-temps : rien à vérifier');

select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000103', 'avocat3@cabinet.example.test', 'email-4', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'un échec établi n''est pas « à vérifier »');
select is(public.settle_information_agent_unverified_send('99990000-3000-4000-8000-000000000103'), false,
  'un échec établi n''est jamais dit confirmé');

insert into public.information_agent_identity_oppositions (identity_key) values ('lawyer|bordeaux|fictif 4');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000104', 'avocat4@cabinet.example.test', 'email-5', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'destinataire opposé depuis : aucune erreur, une personne décide');
select is(pg_temp.etat(4), 'failed - failed -', 'la demande reste à vérifier');

-- Resend annonce le rebond définitif avant « parti » et « remis » : le registre le garde, la confirmation ne le remplace pas.
insert into public.information_agent_contacts (email, bounce_status, bounced_at)
values ('avocat5@cabinet.example.test', 'permanent', '2026-12-31T08:00:02Z');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000105', 'avocat5@cabinet.example.test', 'email-6', '2026-12-31T08:00:00Z', 'email.sent', '2026-12-31T08:00:01Z'),
  false, 'rebond définitif reçu avant « parti » : rien n''est confirmé');
select is(public.confirm_information_agent_send(
  '99990000-3000-4000-8000-000000000105', 'avocat5@cabinet.example.test', 'email-6', '2026-12-31T08:00:00Z', 'email.delivered', '2026-12-31T08:00:03Z'),
  false, 'ni avant « remis »');
select is(
  (select pg_temp.etat(5) || ' ' || (mission.metadata ? 'delivery')::text || ' ' || (case_row.metadata ? 'delivery')::text
   from public.information_agent_missions mission
   join public.information_agent_cases case_row on case_row.id = mission.case_id
   where mission.id = '99990000-2000-4000-8000-000000000105'),
  'failed - failed - false false', 'la demande reste à vérifier, jamais dite remise');
select is(
  (select bounce_status || ' ' || bounced_at::text from public.information_agent_contacts
   where normalized_email = 'avocat5@cabinet.example.test' and scope_sale_id is null),
  'permanent ' || ('2026-12-31T08:00:02Z'::timestamptz)::text, 'le rebond définitif reste au registre');

select * from finish();
rollback;
