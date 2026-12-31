-- Ventes débloquées complétées (20270105002300) :
--   * chaque information qui manquait et arrive après le déblocage est annoncée une fois, et une seule ;
--   * restent muets : l'état au début du suivi, ce que la fiche montrait au déblocage, un changement de valeur, une
--     disparition suivie d'un retour, une pièce dont le type est reconnu plus tard, une interruption du suivi, une réunion ;
--   * un email par compte et par jour de Paris, réservé avant l'envoi, repris le jour même ;
--   * audience, oppositions, ventes masquées ou passées, suppression du compte, purge ;
--   * la fiche ne dit rien à un compte qui n'ouvre pas la vente.
begin;
update app_private.launch_offer set active = false, closed_at = null where singleton;

select plan(56);

-- Structure et droits ----------------------------------------------------------------------------------------------
select ok(
  (select bool_and(relrowsecurity) from pg_class where oid in (
    'public.sale_completion_notices'::regclass, 'public.sale_completion_email_optouts'::regclass,
    'app_private.sale_information_states'::regclass)),
  'RLS active sur les trois tables'
);
select ok(
  not exists (
    select 1
    from unnest(array['public.sale_completion_notices', 'public.sale_completion_email_optouts',
                      'app_private.sale_information_states']) as t(name),
         unnest(array['anon', 'authenticated']) as r(name),
         unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as p(name)
    where has_table_privilege(r.name, t.name, p.name)
  ),
  'aucune table n''est ouverte au navigateur'
);
select ok(
  not exists (
    select 1
    from unnest(array[
      'public.observe_sale_completions(timestamptz)', 'public.get_sale_completion_queue(timestamptz)',
      'public.claim_sale_completion_email(uuid, timestamptz)', 'public.purge_sale_completion_notices(interval)']) as f(name),
         unnest(array['anon', 'authenticated']) as r(name)
    where has_function_privilege(r.name, f.name, 'EXECUTE')
       or not has_function_privilege('service_role', f.name, 'EXECUTE')
  )
  and has_function_privilege('authenticated', 'public.get_sale_completion(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.get_sale_completion(uuid)', 'EXECUTE'),
  'la tâche est réservée au serveur, la lecture de la fiche aux comptes connectés'
);
select is(
  (select count(*)::integer from pg_proc p
    where p.proname in ('sale_present_information', 'observe_sale_information', 'observe_sale_completions',
        'observe_unlocked_sale', 'announceable_sale_completions', 'sale_completion_email_allowed',
        'get_sale_completion_queue', 'claim_sale_completion_email', 'purge_sale_completion_notices', 'current_user_sale_completion', 'get_sale_completion')
      and p.proconfig @> array['search_path=""']),
  11,
  'les onze fonctions ont un search_path vide'
);

-- Données ------------------------------------------------------------------------------------------------------------
-- t(n) : 10 h à Paris, n jours après le début du suivi, il y a cinq jours.
create function pg_temp.t(p_day numeric) returns timestamptz language sql stable as $$
  select (((now() at time zone 'Europe/Paris')::date - 5 + time '10:00') at time zone 'Europe/Paris')
    + p_day * interval '1 day';
$$;
create function pg_temp.sale(n integer) returns uuid language sql immutable as $$
  select ('c9994000-1000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.account(n integer) returns uuid language sql immutable as $$
  select ('c9994000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.kinds(p_claim jsonb) returns text[] language sql immutable as $$
  select array(select item ->> 'kind' from jsonb_array_elements(p_claim) item order by 1);
$$;
create function pg_temp.queued(p_account integer, p_now timestamptz) returns boolean language sql as $$
  select public.get_sale_completion_queue(p_now) -> 'recipients' ? pg_temp.account(p_account)::text;
$$;

--  1 acheteur gratuit ; 2 autre compte, qui débloque plus tard ; 3 administrateur ; 4 abonné Analyse ;
--  5 adresse non confirmée ; 6 sans déblocage ; 7 achat payé puis remboursé.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select pg_temp.account(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'compte' || n || '@completions.example.test', '', case when n <> 5 then now() end, now(), now(), '{}'::jsonb, '{}'::jsonb
from generate_series(1, 7) n;
update public.user_profiles set user_role = 'admin' where user_id = pg_temp.account(3);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values (pg_temp.account(4), 'analyse', 'active', now() + interval '30 days');

-- 1 : tout manque ; 2 : tout manque ; 3 et 4 : fiches réunies plus bas ; 5 : surface déjà connue.
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, city, property_type, app_surface_m2)
select pg_temp.sale(n), 'completions-test', 'https://example.test/completions/' || n, 'Vente ' || n, 'upcoming',
  '2099-01-01 12:00:00Z', 'Ville ' || n, 'house', case when n = 5 then 80 end
from generate_series(1, 5) n;

-- Tant que la tâche n'a jamais tourné ---------------------------------------------------------------------------------
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
values (pg_temp.account(1), pg_temp.sale(1), pg_temp.t(-1), 'free');
select is((select count(*)::integer from app_private.sale_information_states), 0,
  'interrupteur éteint : un déblocage ne crée aucun suivi');

select is(public.observe_sale_completions(pg_temp.t(0)), 5, 'le premier passage suit les ventes visibles et à venir');
select ok(not pg_temp.queued(1, pg_temp.t(0)), 'le premier passage n''annonce rien');
select is(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(0)), '[]'::jsonb, 'et ne réserve rien');

-- Chaque déclencheur ---------------------------------------------------------------------------------------------------
create function pg_temp.arrivals(p_sale integer, p_since timestamptz) returns text[] language sql as $$
  select array(
    select entry.key from app_private.sale_information_states state, jsonb_each_text(state.known) entry
    where state.sale_id = pg_temp.sale(p_sale) and entry.value::timestamptz > p_since order by 1);
$$;
savepoint triggers;
update public.auction_sales set app_surface_m2 = 62 where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['surface'], 'déclencheur : surface');
rollback to triggers;
update public.auction_sales set occupancy_status = 'unknown' where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'une occupation « inconnue » n''est pas une information');
update public.auction_sales set occupancy_status = 'vacant' where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['occupation'], 'déclencheur : occupation');
rollback to triggers;
update public.auction_sales set visit_dates = '[]'::jsonb where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'une liste de visites vide n''est pas une information');
update public.auction_sales set visit_dates = '["2098-12-20"]'::jsonb where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['visites'], 'déclencheur : dates de visite');
rollback to triggers;
update public.auction_sales set address = '1 rue Fictive', raw_payload = '{"geo_precision": "municipality"}'::jsonb
 where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'une adresse placée à la commune n''est pas précise');
update public.auction_sales set raw_payload = '{"geo_precision": "address"}'::jsonb where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['adresse'], 'déclencheur : adresse précise');
rollback to triggers;
insert into public.auction_documents (source_url, document_url, label, document_type, created_at)
values ('https://example.test/completions/2', 'https://example.test/completions/2', 'Annonce', 'source_listing', pg_temp.t(0.5));
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'la page de l''annonce n''est pas une pièce');
insert into public.auction_documents (source_url, document_url, label, document_type, created_at)
values ('https://example.test/completions/2', 'https://example.test/2/a.pdf', 'Pièce', 'bail', pg_temp.t(1.5));
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['piece'], 'déclencheur : première pièce');
insert into public.auction_documents (source_url, document_url, label, document_type, created_at)
values ('https://example.test/completions/2', 'https://example.test/2/b.pdf', 'Pièce', 'cahier_conditions_vente', pg_temp.t(2.5)),
       ('https://example.test/completions/2', 'https://example.test/2/c.pdf', 'Pièce', 'pv_huissier', pg_temp.t(2.5)),
       ('https://example.test/completions/2', 'https://example.test/2/d.pdf', 'Pièce', 'diagnostics', pg_temp.t(2.5));
select public.observe_sale_completions(pg_temp.t(3)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(2)), array['cahier_conditions', 'diagnostics', 'proces_verbal'],
  'déclencheurs : pièce d''un type qui manquait');
insert into public.auction_documents (source_url, document_url, label, document_type, created_at)
values ('https://example.test/completions/2', 'https://example.test/2/e.pdf', 'Pièce', 'proces_verbal', pg_temp.t(3.5));
select public.observe_sale_completions(pg_temp.t(4)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(3)), '{}'::text[], 'un second procès-verbal n''est pas un complément');
rollback to triggers;
insert into public.auction_documents (source_url, document_url, label, document_type, created_at)
values ('https://example.test/completions/2', 'https://example.test/2/a.pdf', 'Pièce', 'document', pg_temp.t(0.5));
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
update public.auction_documents set document_type = 'pv_huissier' where document_url = 'https://example.test/2/a.pdf';
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['piece'], 'le type reconnu plus tard d''une pièce déjà là reste muet');
rollback to triggers;
insert into public.auction_document_readings (sale_id, source_url, input_fingerprint, prompt_version, status, points)
values (pg_temp.sale(2), 'https://example.test/completions/2', 'f', 'v', 'completed', '[{"title": "x"}]'::jsonb);
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/completions/2', 'opposition');
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'une lecture exclue par opposition reste muette');
delete from public.document_reading_exclusions where source_url = 'https://example.test/completions/2';
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['lecture'], 'déclencheur : lecture des pièces');
rollback to triggers;
insert into public.auction_sale_market_estimates (
  auction_sale_id, status, input_fingerprint, estimate, actionable, comparable_count, value_p50_eur)
values (pg_temp.sale(2), 'ready', 'f', '{}'::jsonb, false, 1, 100000)
on conflict (auction_sale_id) do update
  set status = 'ready', estimate = '{}'::jsonb, actionable = false, value_p50_eur = 100000;
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'une estimation inexploitable reste muette');
update public.auction_sale_market_estimates set actionable = true where auction_sale_id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), array['estimation'], 'déclencheur : estimation devenue possible');
rollback to triggers;
update public.auction_sales set app_surface_m2 = 62 where id = pg_temp.sale(2);
select public.observe_sale_completions(pg_temp.t(4)) \g /dev/null
select is(pg_temp.arrivals(2, pg_temp.t(0)), '{}'::text[], 'après trois jours sans suivi, ce qui apparaît reste muet');
rollback to triggers;

-- Un email par jour, une annonce par information ------------------------------------------------------------------------
-- Jour 1 : deux informations sur la vente 1, une sur la vente 2, débloquées par le compte 1 (la vente 2 à crédit payé).
insert into public.sale_unlock_purchases (id, user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at)
values ('c9994000-2000-4000-8000-000000000001', pg_temp.account(1), pg_temp.sale(2), 'pi_9994_1', 900, 'eur', 'paid', 'unlocked', pg_temp.t(0)),
       ('c9994000-2000-4000-8000-000000000007', pg_temp.account(7), pg_temp.sale(1), 'pi_9994_7', 900, 'eur', 'refunded', 'unlocked', pg_temp.t(0));
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id) values
  (pg_temp.account(1), pg_temp.sale(2), pg_temp.t(0.1), 'purchase', 'c9994000-2000-4000-8000-000000000001'),
  (pg_temp.account(7), pg_temp.sale(1), pg_temp.t(0.1), 'purchase', 'c9994000-2000-4000-8000-000000000007');
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
select pg_temp.account(n), pg_temp.sale(1), pg_temp.t(0.1), 'free' from generate_series(3, 5) n;
update public.auction_sales set app_surface_m2 = 62, occupancy_status = 'vacant' where id = pg_temp.sale(1);
update public.auction_sales set app_surface_m2 = 45 where id = pg_temp.sale(2);
-- Le compte 2 débloque la vente 1 après l'arrivée des informations, avant le passage : il les a vues.
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
values (pg_temp.account(2), pg_temp.sale(1), pg_temp.t(0.8), 'free');
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null

select is(
  public.get_sale_completion_queue(pg_temp.t(1)) -> 'recipients',
  jsonb_build_array(pg_temp.account(1)),
  'à prévenir : ni celui qui a débloqué ensuite, ni l''administrateur, ni l''abonné Analyse, ni l''adresse non confirmée, ni l''achat remboursé'
);
savepoint alert_day;
insert into public.user_alerts (id, user_id, name, alert_frequency)
values ('c9994000-3000-4000-8000-000000000001', pg_temp.account(1), 'Alerte', 'weekly');
insert into public.user_alert_matches (id, user_id, alert_id, sale_id)
values ('c9994000-3000-4000-8000-000000000002', pg_temp.account(1), 'c9994000-3000-4000-8000-000000000001', pg_temp.sale(1));
insert into public.user_alert_notifications (user_id, alert_id, match_id, sale_id, delivery_channel, delivery_status, scheduled_for, sent_at)
values (pg_temp.account(1), 'c9994000-3000-4000-8000-000000000001', 'c9994000-3000-4000-8000-000000000002', pg_temp.sale(1),
  'email', 'sent', pg_temp.t(1), pg_temp.t(1));
select is(
  (select array_agg(distinct item ->> 'sale_id') from jsonb_array_elements(
    public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1.1))) item),
  array[pg_temp.sale(2)::text],
  'une vente dont une alerte est partie le jour même attend le lendemain'
);
rollback to alert_day;

-- Un déblocage aboutit toujours -----------------------------------------------------------------------------------------
savepoint unlock_day;
create or replace function app_private.observe_sale_information(p_sale_ids uuid[], p_now timestamptz, p_start boolean)
returns integer language plpgsql as $$ begin raise exception using errcode = '57014'; end; $$;
select lives_ok(
  $$insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
    values (pg_temp.account(6), pg_temp.sale(1), pg_temp.t(1), 'free')$$,
  'un relevé qui dépasse le délai de la requête ne fait pas échouer le déblocage'
);
select ok(
  exists (select 1 from public.user_sale_unlocks where user_id = pg_temp.account(6) and sale_id = pg_temp.sale(1)),
  'et le déblocage est enregistré'
);
rollback to unlock_day;
select ok(
  (select proconfig @> array['lock_timeout=200ms'] from pg_proc where oid = 'app_private.observe_unlocked_sale()'::regprocedure),
  'ni attendre une vente verrouillée plus de 200 ms'
);

savepoint claim_day;
create temporary table claimed (day text primary key, body jsonb) on commit drop;
insert into claimed select 'jour1', public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1));
select is(pg_temp.kinds((select body from claimed where day = 'jour1')), array['occupation', 'surface', 'surface'],
  'les deux ventes partent dans le même email');
select is(
  (select array_agg(distinct key order by key) from claimed, jsonb_array_elements(body) item, jsonb_object_keys(item) key),
  array['city', 'id', 'kind', 'property_type', 'sale_id', 'tribunal_city', 'tribunal_name'],
  'ni adresse, ni prix, ni valeur ne sort'
);
select is(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)), '[]'::jsonb, 'deux passages de suite : un seul email');
update public.sale_completion_notices set status = 'failed', error = 'send_failed';
update public.auction_sales set visit_dates = '["2098-12-20"]'::jsonb where id = pg_temp.sale(1);
select public.observe_sale_completions(pg_temp.t(1.05)) \g /dev/null
select is(
  (select array_agg(item ->> 'id' order by item ->> 'id') from jsonb_array_elements(
    public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1.1))) item),
  (select array_agg(item ->> 'id' order by item ->> 'id') from claimed, jsonb_array_elements(body) item),
  'un échec est repris le jour même, avec les mêmes lignes et rien de plus'
);
savepoint retry_day;
update public.sale_completion_notices set status = 'failed', error = 'send_failed';
select ok(
  not (public.get_sale_completion_queue(pg_temp.t(2)) -> 'recipients' ? pg_temp.account(1)::text
    and pg_temp.kinds(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(2))) @> array['surface'])
  and (public.get_sale_completion_queue(pg_temp.t(2)) ->> 'needs_review')::integer = 1,
  'un échec sans reprise ne repart pas le lendemain, et il est compté'
);
rollback to retry_day;
delete from public.sale_completion_notices where status = 'pending';
select is(pg_temp.kinds(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(2))),
  array['occupation', 'surface', 'surface', 'visites'],
  'refusé pour limite pendant une reprise (réservation effacée) : tout repart le lendemain');
rollback to retry_day;
update public.sale_completion_notices set status = 'sent', error = null, sent_at = pg_temp.t(1.1);
select ok(not pg_temp.queued(1, pg_temp.t(1.2)), 'pas de second email le même jour, même pour une information nouvelle');
select ok(pg_temp.queued(1, pg_temp.t(2)), 'elle part le lendemain');
select is(pg_temp.kinds(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(2))), array['visites'], 'seule');
update public.sale_completion_notices set status = 'sent', sent_at = pg_temp.t(2);

-- Changement de valeur, disparition puis retour.
update public.auction_sales set app_surface_m2 = null, occupancy_status = 'occupied' where id = pg_temp.sale(1);
select public.observe_sale_completions(pg_temp.t(3)) \g /dev/null
update public.auction_sales set app_surface_m2 = 70 where id = pg_temp.sale(1);
select public.observe_sale_completions(pg_temp.t(4)) \g /dev/null
select ok(not pg_temp.queued(1, pg_temp.t(4)), 'ni valeur changée, ni information disparue puis revenue');
rollback to claim_day;

-- Ventes et comptes écartés -------------------------------------------------------------------------------------------
update public.auction_sales set raw_payload = coalesce(raw_payload, '{}'::jsonb) || '{"publication_quarantine": "x"}'::jsonb
 where id = pg_temp.sale(1);
select is(pg_temp.kinds(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1))), array['surface'], 'une vente masquée est tue');
rollback to claim_day;
update public.auction_sales set status = 'withdrawn' where id = pg_temp.sale(1);
update public.auction_sales set sale_date = now() - interval '2 days' where id = pg_temp.sale(2);
select is(public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)), '[]'::jsonb, 'une vente retirée ou passée aussi');
rollback to claim_day;
insert into public.sale_completion_email_optouts (user_id) values (pg_temp.account(1));
select ok(
  not pg_temp.queued(1, pg_temp.t(1)) and public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)) = '[]'::jsonb,
  'un compte opposé n''est ni en file ni réservé'
);
rollback to claim_day;
select public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)) \g /dev/null
delete from auth.users where id = pg_temp.account(1);
select ok(
  not exists (select 1 from public.sale_completion_notices)
  and public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)) = '[]'::jsonb,
  'compte supprimé : son journal part avec lui, rien n''est envoyé'
);
rollback to claim_day;

-- Purge -----------------------------------------------------------------------------------------------------------------
insert into public.sale_completion_notices (user_id, sale_id, kind, sent_on, status, created_at) values
  (pg_temp.account(1), pg_temp.sale(5), 'surface', current_date - 181, 'sent', now() - interval '181 days'),
  (pg_temp.account(1), pg_temp.sale(5), 'visites', current_date - 179, 'sent', now() - interval '179 days');
select is(public.purge_sale_completion_notices(), 1, 'le journal est purgé à 180 jours');
select throws_ok($$select public.purge_sale_completion_notices(interval '7 days')$$, 'P0001', null, 'jamais sous 30 jours');
rollback to claim_day;

-- Réunion de deux fiches ----------------------------------------------------------------------------------------------
-- Le compte 1 a débloqué la fiche 4, dont la surface lui a été annoncée ; elle est réunie à la fiche 3, qui ne l'avait pas.
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id)
values (pg_temp.account(1), pg_temp.sale(4), pg_temp.t(0.1), 'credit', 'c9994000-2000-4000-8000-000000000001');
update public.auction_sales set app_surface_m2 = 50 where id = pg_temp.sale(4);
select public.observe_sale_completions(pg_temp.t(1)) \g /dev/null
select public.claim_sale_completion_email(pg_temp.account(1), pg_temp.t(1)) \g /dev/null
update public.sale_completion_notices set status = 'sent';
update public.auction_sales
   set app_surface_m2 = 50, source_urls = '["https://example.test/completions/3", "https://example.test/completions/4"]'::jsonb
 where id = pg_temp.sale(3);
select public.bridge_auction_sales_to_outcome_graph() \g /dev/null
delete from public.auction_sales where id = pg_temp.sale(4);
select public.observe_sale_completions(pg_temp.t(2)) \g /dev/null
select ok(
  exists (select 1 from public.user_sale_unlocks where user_id = pg_temp.account(1) and sale_id = pg_temp.sale(3))
  and not pg_temp.queued(1, pg_temp.t(2)),
  'le déblocage suit la fiche conservée, l''information n''est pas annoncée deux fois'
);
select is(pg_temp.arrivals(3, pg_temp.t(1)), '{}'::text[], 'la fiche conservée garde la date la plus ancienne : rien de neuf');
rollback to claim_day;

-- Fiche 4 suivie depuis plus tard que la fiche 3, avec sa surface dès le début de ce suivi.
update app_private.sale_information_states
   set baseline_at = pg_temp.t(1), observed_at = pg_temp.t(1), known = jsonb_build_object('surface', pg_temp.t(1))
 where sale_id = pg_temp.sale(4);
update public.auction_sales
   set app_surface_m2 = 50, source_urls = '["https://example.test/completions/3", "https://example.test/completions/4"]'::jsonb
 where id = pg_temp.sale(3);
select public.bridge_auction_sales_to_outcome_graph() \g /dev/null
delete from public.auction_sales where id = pg_temp.sale(4);
select is(
  (select array[known ? 'surface', (known ->> 'surface')::timestamptz <= baseline_at]
     from app_private.sale_information_states where sale_id = pg_temp.sale(3)),
  array[true, true],
  'présente au début du suivi de la fiche réunie : jamais un complément de la fiche conservée'
);
rollback to claim_day;

-- Sur la fiche ----------------------------------------------------------------------------------------------------------
create function pg_temp.shown(p_account integer, p_sale integer) returns jsonb language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.account(p_account), 'role', 'authenticated')::text, true);
  return public.get_sale_completion(pg_temp.sale(p_sale));
end;
$$;
select is(
  jsonb_build_object('kinds', pg_temp.shown(1, 1) -> 'kinds', 'at', (pg_temp.shown(1, 1) ->> 'completed_at')::timestamptz),
  jsonb_build_object('kinds', '["occupation", "surface"]'::jsonb, 'at', pg_temp.t(0.8)),
  'la vente débloquée dit quand et quoi (relevée au déblocage d''un autre compte)'
);
set local role authenticated;
select is(public.get_sale_completion('c9994000-1000-4000-8000-000000000001') -> 'kinds', '["occupation", "surface"]'::jsonb, 'lisible avec le rôle du navigateur');
reset role;
select is(pg_temp.shown(4, 2) -> 'kinds', '["surface"]'::jsonb, 'un accès Analyse le lit sans déblocage');
select is(pg_temp.shown(4, 5), null, 'rien sans complément');
select is(pg_temp.shown(2, 1), null, 'rien quand tout était là au déblocage');
select is(coalesce(pg_temp.shown(6, 1), pg_temp.shown(7, 1)), null, 'rien pour un compte qui n''ouvre pas la vente');
select results_eq(
  $$select n, app_private.current_user_unlocked_sale(pg_temp.sale(1)) from generate_series(1, 7) n,
      lateral (select set_config('request.jwt.claims',
        jsonb_build_object('sub', pg_temp.account(n), 'role', 'authenticated')::text, true)) as claims(value)
     where claims.value is not null$$,
  $$select n, exists (
      select 1 from app_private.sale_information_states state
      cross join lateral app_private.announceable_sale_completions(pg_temp.account(n), pg_temp.t(1)) completion
      where state.sale_id = pg_temp.sale(1) and completion.sale_id = state.sale_id) or n = 2
    from generate_series(1, 7) n$$,
  'même règle de déblocage que la fiche (le compte 2 a débloqué après coup : rien à lui annoncer)'
);

select * from finish();
rollback;
