begin;

select plan(4);

-- Avocat connu par un seul mot : sa demande porte la clé du domaine au nom du cabinet (src/lib/information-agent/firm-domain.ts),
-- même à une adresse nominative. Son opposition vaut pour toute autre adresse de ce domaine.
insert into public.auction_sales (id, source_name, source_url, status)
values ('99990000-1000-4000-8000-000000000001', 'firm-domain-pgtap', 'https://example.test/firm-domain/sale', 'upcoming');
insert into auth.users (id) values ('99990000-0000-4000-8000-000000000001');
insert into public.information_agent_missions (
  id, user_id, sale_id, recipient_kind, recipient_email, recipient_identity_keys, subject, body_text,
  question_keys, missing_information, privacy_version, status
)
select mission.id::uuid, '99990000-0000-4000-8000-000000000001', '99990000-1000-4000-8000-000000000001', 'source_lawyer',
  mission.email, array['structure|domain|cabinet-fictif.example.test'], 'Objet de la demande',
  'Bonjour, pourriez-vous nous préciser la surface ?', array['surface'], array['surface'], 'test', 'draft'
from (values
  ('99990000-2000-4000-8000-000000000001', 'marie@cabinet-fictif.example.test'),
  ('99990000-2000-4000-8000-000000000002', 'contact@cabinet-fictif.example.test')
) as mission (id, email);

select is(
  app_private.information_agent_identity_is_blocked(array['structure|domain|cabinet-fictif.example.test']),
  false,
  'sans opposition, le domaine n''est pas opposé'
);

insert into public.information_agent_contacts (email, opposition_status)
values ('Marie@cabinet-fictif.example.test', 'opposed');

select is(
  app_private.information_agent_identity_is_blocked(array['structure|domain|cabinet-fictif.example.test']),
  true,
  'l''opposition d''une adresse nominative verse la clé du domaine que portait sa demande'
);
select throws_ok(
  $$update public.information_agent_missions set status = 'sending'
    where id = '99990000-2000-4000-8000-000000000002'$$,
  '23514',
  null,
  'la demande à une autre adresse du domaine ne peut plus partir'
);

insert into public.information_agent_contacts (
  sale_id, scope_sale_id, email, role, source_kind, source_url, observed_at, observed_by, identity_keys
)
values (
  '99990000-1000-4000-8000-000000000001', '99990000-1000-4000-8000-000000000001', 'paul@cabinet-fictif.example.test', 'lawyer',
  'sale_listing', 'https://example.test/firm-domain/sale', now(), 'agent', array['structure|domain|cabinet-fictif.example.test']
);
select is(
  (select opposition_status from public.information_agent_contacts where email = 'paul@cabinet-fictif.example.test'),
  'opposed',
  'une nouvelle adresse du domaine naît opposée'
);

select * from finish();
rollback;
