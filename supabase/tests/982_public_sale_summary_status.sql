-- Statut et nouvelle date sur la fiche publique (migration 20270104234700) :
--   * le visiteur lit le statut, et la nouvelle date seulement quand elle est connue ;
--   * les ventes servies restent les mêmes : ni annulée, ni en quarantaine, ni sortie du catalogue ;
--   * les droits des deux fonctions ne changent pas.
-- Les colonnes rendues sont vérifiées par 601.
begin;

select plan(3);

insert into public.auction_sales (
  id, source_name, source_url, title, city, department, property_type, starting_price_eur,
  sale_date, status, sale_venue_type, sale_verification_status, raw_payload
)
select
  ('c9820000-2000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
  'public-summary-status-test', 'https://example.test/c982/' || f.n, 'Vente ' || f.n, 'Statutville', '33',
  'apartment', 60000, date_trunc('day', now()) + f.days * interval '1 day', f.status,
  'tribunal', 'pending', f.payload::jsonb
from (
  values
    (1, 'upcoming', 30, '{"sale_date_role":"new_hearing"}'),
    (2, 'postponed', 30, '{"sale_date_role":"new_hearing"}'),
    (3, 'postponed', 30, '{}'),
    (4, 'cancelled', 30, '{}'),
    (5, 'postponed', 30, '{"publication_quarantine":"operator_hold"}'),
    (6, 'upcoming', -30, '{}')
) as f(n, status, days, payload);

set local role anon;
select is(
  (select array_agg(format('%s %s %s', requested.n, summary.status,
                           summary.postponed_new_date is not distinct from summary.sale_date) order by requested.n)
     from generate_series(1, 6) as requested(n)
     cross join lateral public.get_public_sale_summary(
       ('c9820000-2000-4000-8000-' || lpad(requested.n::text, 12, '0'))::uuid) summary),
  array['1 upcoming f', '2 postponed t', '3 postponed f'],
  'le visiteur lit le statut des ventes du catalogue, et la nouvelle date seulement si elle est connue'
);
select is(
  (select postponed_new_date from public.get_public_sale_summary('c9820000-2000-4000-8000-000000000003')),
  null::timestamptz,
  'sans nouvelle date connue, la colonne est vide'
);
reset role;

select is(
  (select array_agg(format('%s %s %s', p.pronamespace::regnamespace, p.prosecdef, acl.roles) order by p.pronamespace::regnamespace::text)
     from pg_proc p
     cross join lateral (
       select string_agg(coalesce(nullif(a.grantee, 0)::regrole::text, 'public'), ',' order by a.grantee::regrole::text) as roles
         from aclexplode(p.proacl) a
        where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
     ) acl
    where p.proname = 'get_public_sale_summary'),
  array['app_private t anon,authenticated,service_role', 'public f anon,authenticated,service_role'],
  'les droits et le mode d''exécution des deux fonctions restent les mêmes'
);

select * from finish();
rollback;
