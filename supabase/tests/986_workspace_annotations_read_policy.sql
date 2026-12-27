-- Notes d'un dossier de vente (20270104234550) : qui lit et qui écrit, pour deux dossiers de deux propriétaires. Puis, pour
-- toutes les politiques de la base : aucune ne compare une colonne à elle-même.
begin;
-- L'offre de lancement donne l'accès Analyse à tout compte connecté : coupée ici (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(16);

create temporary table pgtap_986_accounts (name text primary key, id uuid not null) on commit drop;
insert into pgtap_986_accounts values
  ('proprietaire-1', 'f9860000-0000-4000-8000-000000000001'),
  ('proprietaire-2', 'f9860000-0000-4000-8000-000000000002'),
  ('collaborateur-1', 'f9860000-0000-4000-8000-000000000003'),
  ('invite-2', 'f9860000-0000-4000-8000-000000000004'),
  ('etranger', 'f9860000-0000-4000-8000-000000000005'),
  ('admin', 'f9860000-0000-4000-8000-000000000006'),
  ('revoque-1', 'f9860000-0000-4000-8000-000000000007');
grant select on pgtap_986_accounts to authenticated;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'pgtap-986-' || name || '@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from pgtap_986_accounts;
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
select id, 'analyse', 'active', now() + interval '30 days' from pgtap_986_accounts;
update public.user_profiles set user_role = 'admin' where user_id = 'f9860000-0000-4000-8000-000000000006';

insert into public.auction_sales (id, source_name, source_url, status, sale_date)
values ('f9860000-0000-4000-8000-0000000000b1', 'pgtap-986', 'https://example.test/pgtap/986', 'upcoming',
  '2099-01-01T10:00:00Z');
insert into public.sale_workspaces (id, user_id, sale_id) values
  ('f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-000000000001', 'f9860000-0000-4000-8000-0000000000b1'),
  ('f9860000-0000-4000-8000-0000000000a2', 'f9860000-0000-4000-8000-000000000002', 'f9860000-0000-4000-8000-0000000000b1');
insert into public.sale_workspace_collaborators
  (workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, role, status)
values
  ('f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-000000000001', 'f9860000-0000-4000-8000-000000000001',
   'pgtap-986-collaborateur-1@example.test', 'f9860000-0000-4000-8000-000000000003', 'commenter', 'accepted'),
  ('f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-000000000001', 'f9860000-0000-4000-8000-000000000001',
   'pgtap-986-revoque-1@example.test', 'f9860000-0000-4000-8000-000000000007', 'commenter', 'revoked'),
  ('f9860000-0000-4000-8000-0000000000a2', 'f9860000-0000-4000-8000-000000000002', 'f9860000-0000-4000-8000-000000000002',
   'pgtap-986-invite-2@example.test', 'f9860000-0000-4000-8000-000000000004', 'commenter', 'invited');
insert into public.sale_workspace_annotations (id, workspace_id, sale_id, author_id, body) values
  ('f9860000-0000-4000-8000-0000000000c1', 'f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-0000000000b1',
   'f9860000-0000-4000-8000-000000000001', 'note du dossier 1'),
  ('f9860000-0000-4000-8000-0000000000c2', 'f9860000-0000-4000-8000-0000000000a2', 'f9860000-0000-4000-8000-0000000000b1',
   'f9860000-0000-4000-8000-000000000002', 'note du dossier 2');

-- Les dossiers dont le compte lit les notes, sous sa session.
create function pg_temp.notes_read_by(p_name text) returns text language plpgsql as $$
declare v_read text;
begin
  perform set_config('request.jwt.claim.sub', (select id::text from pgtap_986_accounts where name = p_name), true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  select coalesce(string_agg(right(body, 1), ',' order by body), 'aucune') into v_read
  from public.sale_workspace_annotations where sale_id = 'f9860000-0000-4000-8000-0000000000b1';
  reset role;
  return v_read;
end;
$$;

select is(pg_temp.notes_read_by('proprietaire-1'), '1', 'le propriétaire du dossier 1 lit les notes de son dossier');
select is(pg_temp.notes_read_by('proprietaire-2'), '2', 'le propriétaire du dossier 2 lit les notes de son dossier');
select is(pg_temp.notes_read_by('collaborateur-1'), '1', 'le collaborateur accepté du dossier 1 lit ce dossier seul');
select is(pg_temp.notes_read_by('invite-2'), 'aucune', 'un invité qui n''a pas accepté ne lit rien');
select is(pg_temp.notes_read_by('revoque-1'), 'aucune', 'un collaborateur révoqué ne lit rien');
select is(pg_temp.notes_read_by('etranger'), 'aucune', 'un autre compte Analyse ne lit rien');
select is(pg_temp.notes_read_by('admin'), '1,2', 'l''administrateur lit les deux dossiers');

-- Un compte qui a son propre dossier et s'y inscrit comme collaborateur ne lit que ce dossier.
select set_config('request.jwt.claim.sub', 'f9860000-0000-4000-8000-000000000005', true);
set local role authenticated;
insert into public.sale_workspaces (id, user_id, sale_id) values
  ('f9860000-0000-4000-8000-0000000000a3', 'f9860000-0000-4000-8000-000000000005', 'f9860000-0000-4000-8000-0000000000b1');
insert into public.sale_workspace_collaborators
  (workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, status)
values ('f9860000-0000-4000-8000-0000000000a3', 'f9860000-0000-4000-8000-000000000005', 'f9860000-0000-4000-8000-000000000005',
  'pgtap-986-etranger@example.test', 'f9860000-0000-4000-8000-000000000005', 'accepted');
reset role;
select is(pg_temp.notes_read_by('etranger'), 'aucune', 'inscrit dans son propre dossier, il ne lit pas les autres');

-- Écritures du collaborateur du dossier 1 sur le dossier 2.
select set_config('request.jwt.claim.sub', 'f9860000-0000-4000-8000-000000000003', true);
set local role authenticated;
select throws_ok(
  $$insert into public.sale_workspace_annotations (workspace_id, sale_id, author_id, body) values
    ('f9860000-0000-4000-8000-0000000000a2', 'f9860000-0000-4000-8000-0000000000b1',
     'f9860000-0000-4000-8000-000000000003', 'ajout')$$,
  '42501', null, 'il n''ajoute pas de note au dossier 2'
);
update public.sale_workspace_annotations set body = 'modifiée' where id = 'f9860000-0000-4000-8000-0000000000c2';
delete from public.sale_workspace_annotations where id = 'f9860000-0000-4000-8000-0000000000c2';
reset role;
select is(
  (select body from public.sale_workspace_annotations where id = 'f9860000-0000-4000-8000-0000000000c2'),
  'note du dossier 2', 'il ne modifie ni ne supprime une note du dossier 2'
);
select set_config('request.jwt.claim.sub', 'f9860000-0000-4000-8000-000000000001', true);
set local role authenticated;
select lives_ok(
  $$insert into public.sale_workspace_annotations (workspace_id, sale_id, author_id, body) values
    ('f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-0000000000b1',
     'f9860000-0000-4000-8000-000000000001', 'autre note du dossier 1') returning body$$,
  'le propriétaire ajoute une note à son dossier et la relit'
);
reset role;
select set_config('request.jwt.claim.sub', 'f9860000-0000-4000-8000-000000000005', true);
set local role authenticated;
select throws_ok(
  $$insert into public.sale_workspace_collaborators (workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, status)
    values ('f9860000-0000-4000-8000-0000000000a1', 'f9860000-0000-4000-8000-000000000005',
      'f9860000-0000-4000-8000-000000000005', 'x@example.test', 'f9860000-0000-4000-8000-000000000005', 'accepted')$$,
  '42501', null, 'un compte ne s''inscrit pas dans le dossier d''un autre'
);
select is(
  (select count(*) from public.sale_workspace_collaborators
   where workspace_id = 'f9860000-0000-4000-8000-0000000000a1'),
  0::bigint, 'il ne lit pas les collaborateurs d''un autre dossier'
);
reset role;

-- Contrôle général : l'expression telle que PostgreSQL l'a comprise, conversions de type retirées. Le détecteur est d'abord
-- essayé sur deux politiques de ce test.
create function pg_temp.self_comparing_policies() returns setof text language sql as $$
  select distinct format('%I.%I %s', schemaname, tablename, policyname)
  from pg_policies,
    lateral regexp_replace(concat_ws(' ; ', qual, with_check), '::("[^"]+"|\w+)(\.\w+)?(\(\d+\))?(\[\])?', '', 'g') as expression
  where expression ~ '(?:^|[^\w.])([a-z_]\w*(?:\.\w+)*) (?:=|<>|IS DISTINCT FROM|IS NOT DISTINCT FROM) \1(?![\w.(])'
    or expression ~ '\(([a-z_]\w*(?:\.\w+)*)\) (?:=|<>|IS DISTINCT FROM|IS NOT DISTINCT FROM) \(\1\)';
$$;
create table public.pgtap_986_probe (id uuid, workspace_id uuid, label varchar(20), other varchar(20));
create policy probe_self on public.pgtap_986_probe for select using (
  exists (select 1 from public.sale_workspace_collaborators collaborator where collaborator.workspace_id = workspace_id)
);
create policy probe_cast on public.pgtap_986_probe for update using (true) with check (label = label);
create policy probe_sound on public.pgtap_986_probe for delete using (
  label = other and exists (
    select 1 from public.sale_workspace_collaborators collaborator
    where collaborator.workspace_id = pgtap_986_probe.workspace_id
  )
);
select set_eq(
  $$select * from pg_temp.self_comparing_policies() where self_comparing_policies like 'public.pgtap_986_probe %'$$,
  array['public.pgtap_986_probe probe_self', 'public.pgtap_986_probe probe_cast'],
  'le contrôle voit une colonne comparée à elle-même, avec ou sans conversion, et elle seule'
);
drop table public.pgtap_986_probe;
select is_empty(
  'select * from pg_temp.self_comparing_policies()',
  'aucune politique de la base ne compare une colonne à elle-même'
);
select ok(
  (select count(*) > 100 from pg_policies),
  'le contrôle général a bien des politiques à lire'
);

select * from finish();
rollback;
