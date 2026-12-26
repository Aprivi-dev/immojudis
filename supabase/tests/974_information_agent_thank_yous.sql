-- 20270104210000 : remerciement automatique, au plus un par dossier. Un dossier ne se réserve qu'une fois, une issue
-- inconnue reste acquise, et la ligne ne prolonge ni la conservation du dossier ni les compteurs du pilote.
begin;

select plan(23);

-- Droits -----------------------------------------------------------------------------------------------------------
select ok(
  not has_table_privilege('anon', 'public.information_agent_thank_yous', 'select, insert, update, delete')
  and not has_table_privilege('authenticated', 'public.information_agent_thank_yous', 'select, insert, update, delete'),
  'no visitor nor account reaches the thank-yous'
);
select ok(
  has_table_privilege('service_role', 'public.information_agent_thank_yous', 'select')
  and has_table_privilege('service_role', 'public.information_agent_thank_yous', 'insert')
  and has_table_privilege('service_role', 'public.information_agent_thank_yous', 'update')
  and not has_table_privilege('service_role', 'public.information_agent_thank_yous', 'delete'),
  'the server writes them and deletes them only with their case'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.information_agent_thank_yous'::regclass)
  and not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'information_agent_thank_yous'
  ),
  'row level security is on, without any policy'
);

-- Dossiers ---------------------------------------------------------------------------------------------------------
insert into auth.users (id) values ('97400000-0000-4000-8000-000000000001');
insert into public.auction_sales (id, source_name, source_url, status)
values (
  '97400000-1000-4000-8000-000000000001', 'thank-yous-pgtap', 'https://example.test/thank-yous-pgtap', 'upcoming'
);
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text,
  question_keys, missing_information, sent_at, replied_at, created_at, updated_at
)
select
  ('97400000-3000-4000-8000-00000000000' || n)::uuid, '97400000-1000-4000-8000-000000000001',
  '97400000-0000-4000-8000-000000000001', 'replied', 'case-' || n || '-974@example.test',
  'case-' || n || '-974@example.test', 'Dossier ' || n, 'Merci de transmettre les informations du dossier.',
  array['documents'], array['documents'], now() - interval '25 months', now() - interval '25 months',
  now() - interval '25 months', now() - interval '25 months'
from generate_series(1, 4) n;

create temporary table stats_before on commit drop as
select public.information_agent_autopilot_stats(now()) as stats;

set local role service_role;

select lives_ok(
  $$ insert into public.information_agent_thank_yous (case_id, status, reason)
     values ('97400000-3000-4000-8000-000000000001', 'skipped', 'reply_in_review') $$,
  'a refusal is recorded with its reason'
);
select throws_ok(
  $$ insert into public.information_agent_thank_yous (case_id, status, subject, body_text)
     values ('97400000-3000-4000-8000-000000000001', 'sending', 'Re: x', 'x') $$,
  '23505', null, 'a second row for the same case is refused'
);
select lives_ok(
  $$ update public.information_agent_thank_yous set reason = 'unexpected_wording'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  'the reason may change while nothing is reserved'
);
update public.information_agent_thank_yous set status = 'sending', reason = null, subject = 'Re: x', body_text = 'x'
where case_id = '97400000-3000-4000-8000-000000000001' and status = 'skipped';
select is(
  (select status from public.information_agent_thank_yous where case_id = '97400000-3000-4000-8000-000000000001'),
  'sending', 'the case is reserved'
);
select is_empty(
  $$ update public.information_agent_thank_yous set status = 'sending'
     where case_id = '97400000-3000-4000-8000-000000000001' and status = 'skipped' returning case_id $$,
  'a second reservation finds nothing to take'
);
select throws_ok(
  $$ update public.information_agent_thank_yous set status = 'sending'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  '23514', null, 'an unknown outcome is never reserved again'
);
select throws_ok(
  $$ update public.information_agent_thank_yous
     set status = 'skipped', reason = 'slot_missed', subject = null, body_text = null
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  '23514', null, 'an unknown outcome never goes back to « not sent »'
);
select throws_ok(
  $$ update public.information_agent_thank_yous set status = 'sent'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  '23514', null, 'a sent thank-you has its date'
);
select lives_ok(
  $$ update public.information_agent_thank_yous set status = 'sent', sent_at = now(), provider_message_id = 'email-974'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  'the reserved thank-you is sent'
);
select throws_ok(
  $$ update public.information_agent_thank_yous set status = 'failed', sent_at = null, reason = 'send_rejected'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  '23514', null, 'a sent thank-you is final'
);
select throws_ok(
  $$ update public.information_agent_thank_yous set case_id = '97400000-3000-4000-8000-000000000004'
     where case_id = '97400000-3000-4000-8000-000000000001' $$,
  '23514', null, 'a thank-you never moves to another case'
);
select lives_ok(
  $$ insert into public.information_agent_thank_yous (case_id, status, subject, body_text)
     values ('97400000-3000-4000-8000-000000000002', 'sending', 'Re: x', 'x') $$,
  'a case without a row is reserved directly'
);
select lives_ok(
  $$ update public.information_agent_thank_yous set status = 'failed', reason = 'send_rejected'
     where case_id = '97400000-3000-4000-8000-000000000002' $$,
  'a refusal by the provider is recorded'
);
select throws_ok(
  $$ update public.information_agent_thank_yous set status = 'sending', reason = null
     where case_id = '97400000-3000-4000-8000-000000000002' $$,
  '23514', null, 'a failed thank-you is never retried'
);
select throws_ok(
  $$ insert into public.information_agent_thank_yous (case_id, status, subject, body_text, sent_at)
     values ('97400000-3000-4000-8000-000000000003', 'sent', 'Re: x', 'x', now()) $$,
  '23514', null, 'nothing is recorded as sent without a reservation'
);
select throws_ok(
  $$ insert into public.information_agent_thank_yous (case_id, status, reason)
     values ('97400000-3000-4000-8000-000000000003', 'skipped', 'maitre@example.test') $$,
  '23514', null, 'a reason is a code, never an address'
);
reset role;

-- Ni sollicitation, ni prolongation de la conservation ---------------------------------------------------------------
select is(
  public.information_agent_autopilot_stats(now()), (select stats from stats_before),
  'a thank-you changes no counter of the autopilot'
);
select is(
  (select count(*) from public.information_agent_cases c
   where c.id::text like '97400000-3000-%' and app_private.information_agent_case_purge_due(c, now())),
  4::bigint, 'a thank-you sent today does not postpone the purge of a case last answered 25 months ago'
);
select lives_ok($$ select app_private.purge_information_agent_data(now()) $$, 'the purge runs');
select is(
  (select count(*) from public.information_agent_thank_yous where case_id::text like '97400000-3000-%'),
  0::bigint, 'the thank-yous go with their cases'
);

select * from finish();
rollback;
