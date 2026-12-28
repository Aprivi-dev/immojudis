-- Dossier de vente partagé (20270104235600) : un collaborateur accepte lui-même son invitation. Ce que chaque compte peut
-- faire sur les invitations, le dossier et ses notes, puis ce qui ne dépend pas de la règle : acceptation par le site,
-- fusion de ventes, suppression de compte.
begin;
-- L'offre de lancement donne l'accès Analyse à tout compte connecté : coupée ici (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(44);

create temporary table pgtap_987_accounts (name text primary key, id uuid not null) on commit drop;
insert into pgtap_987_accounts values
  ('proprietaire', 'f9870000-0000-4000-8000-000000000001'),
  ('invite', 'f9870000-0000-4000-8000-000000000002'),
  ('accepte', 'f9870000-0000-4000-8000-000000000003'),
  ('revoque', 'f9870000-0000-4000-8000-000000000004'),
  ('tiers', 'f9870000-0000-4000-8000-000000000005'),
  ('admin', 'f9870000-0000-4000-8000-000000000006');

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'pgtap-987-' || name || '@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from pgtap_987_accounts;
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
select id, 'analyse', 'active', now() + interval '30 days' from pgtap_987_accounts;
update public.user_profiles set user_role = 'admin' where user_id = 'f9870000-0000-4000-8000-000000000006';

insert into public.auction_sales (id, source_name, source_url, status, sale_date, source_urls) values
  ('f9870000-0000-4000-8000-0000000000b1', 'pgtap-987', 'https://example.test/pgtap/987/gardee', 'upcoming',
   '2099-01-01T10:00:00Z', '["https://example.test/pgtap/987/gardee", "https://example.test/pgtap/987/fusionnee"]'),
  ('f9870000-0000-4000-8000-0000000000b2', 'pgtap-987', 'https://example.test/pgtap/987/fusionnee', 'upcoming',
   '2099-01-01T10:00:00Z', '["https://example.test/pgtap/987/fusionnee"]');
insert into public.sale_workspaces (id, user_id, sale_id) values
  ('f9870000-0000-4000-8000-0000000000a1', 'f9870000-0000-4000-8000-000000000001', 'f9870000-0000-4000-8000-0000000000b2');
insert into public.sale_workspace_annotations (id, workspace_id, sale_id, author_id, body) values
  ('f9870000-0000-4000-8000-0000000000c1', 'f9870000-0000-4000-8000-0000000000a1', 'f9870000-0000-4000-8000-0000000000b2',
   'f9870000-0000-4000-8000-000000000001', 'note du dossier');
insert into public.sale_workspace_collaborators
  (id, workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, role, status, accepted_at)
select row.id::uuid, 'f9870000-0000-4000-8000-0000000000a1', 'f9870000-0000-4000-8000-000000000001',
  'f9870000-0000-4000-8000-000000000001', 'pgtap-987-' || row.name || '@example.test', row.account::uuid, 'commenter',
  row.status, row.accepted_at
from (values
  ('f9870000-0000-4000-8000-0000000000d1', 'invite', null, 'invited', null::timestamptz),
  ('f9870000-0000-4000-8000-0000000000d2', 'accepte', 'f9870000-0000-4000-8000-000000000003', 'accepted', now()),
  ('f9870000-0000-4000-8000-0000000000d3', 'revoque', 'f9870000-0000-4000-8000-000000000004', 'revoked', now())
) as row(id, name, account, status, accepted_at);

-- Exécute une requête sous la session d'un compte (« anonyme » : visiteur). Rend le nombre de lignes touchées ou lues, ou le
-- code d'erreur. Les écritures sont annulées, sauf si p_keep.
create function pg_temp.attempt(p_name text, p_sql text, p_keep boolean default false) returns text
language plpgsql as $$
declare
  v_id text := (select id::text from pgtap_987_accounts where name = p_name);
  v_role text := case when p_name = 'anonyme' then 'anon' else 'authenticated' end;
  v_rows bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(v_id, ''), true);
  perform set_config('request.jwt.claim.role', v_role, true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', v_id, 'role', v_role, 'email', case when v_id is not null then 'pgtap-987-' || p_name || '@example.test' end
  ))::text, true);
  begin
    perform set_config('role', v_role, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    if not p_keep then
      raise exception using errcode = 'P9870';
    end if;
  exception
    when sqlstate 'P9870' then null;
    when others then
      reset role;
      return sqlstate;
  end;
  reset role;
  return v_rows::text;
end;
$$;

-- Une invitation créée par le compte p_name dans le dossier, avec les valeurs données.
create function pg_temp.invite(
  p_name text, p_status text default 'invited', p_account text default null,
  p_email text default 'pgtap-987-nouveau@example.test', p_accepted_at timestamptz default null
) returns text language sql as $$
  select pg_temp.attempt(p_name, format(
    'insert into public.sale_workspace_collaborators
       (workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, role, status, accepted_at)
     values (%L, %L, %2$L, %L, %L, %L, %L, %L) returning *',
    'f9870000-0000-4000-8000-0000000000a1',
    (select id from pgtap_987_accounts where name = p_name),
    p_email, (select id from pgtap_987_accounts where name = p_account), 'commenter', p_status, p_accepted_at
  ));
$$;

-- Le résultat de la même requête pour chacun : propriétaire, invité, accepté, révoqué, tiers, anonyme.
create function pg_temp.everyone(p_sql text) returns text language sql as $$
  select string_agg(pg_temp.attempt(name, p_sql), ' ' order by position)
  from unnest(array['proprietaire', 'invite', 'accepte', 'revoque', 'tiers', 'anonyme']) with ordinality as who(name, position);
$$;

-- Créer une invitation ----------------------------------------------------------------------------
select is(pg_temp.invite('proprietaire'), '1', 'le propriétaire invite une adresse');
select is(pg_temp.invite('proprietaire', 'accepted'), '42501', 'une invitation ne naît pas acceptée');
select is(pg_temp.invite('proprietaire', 'accepted', 'tiers'), '42501', 'ni acceptée au nom d''un autre compte');
select is(pg_temp.invite('proprietaire', 'accepted', 'proprietaire'), '42501', 'ni acceptée au nom du propriétaire');
select is(pg_temp.invite('proprietaire', 'invited', 'tiers'), '42501', 'une invitation naît sans compte rattaché');
select is(pg_temp.invite('proprietaire', 'invited', null, 'pgtap-987-nouveau@example.test', now()), '42501',
  'une invitation naît sans date d''acceptation');
select is(pg_temp.invite('proprietaire', 'revoked'), '42501', 'une invitation ne naît pas révoquée');
select is(pg_temp.invite('proprietaire', 'invited', null, ' PGTAP-987-proprietaire@example.test '), '42501',
  'le propriétaire ne s''invite pas dans son propre dossier');
select is(pg_temp.invite('proprietaire', 'invited', null, 'pgtap-987-revoque@example.test'), '1',
  'il réinvite une adresse révoquée par une nouvelle invitation');
select is(pg_temp.invite('proprietaire', 'invited', null, 'pgtap-987-invite@example.test'), '23505',
  'une adresse garde une seule invitation en cours');
select is(
  concat_ws(' ', pg_temp.invite('invite'), pg_temp.invite('accepte'), pg_temp.invite('revoque'), pg_temp.invite('tiers'),
    pg_temp.invite('admin')),
  '42501 42501 42501 42501 42501', 'personne d''autre n''invite dans ce dossier'
);

-- Modifier une invitation, dans l'ordre : propriétaire, invité, accepté, révoqué, tiers, anonyme ---------
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$),
  '42501 0 0 0 0 42501', 'aucune session ne passe une invitation à « accepted »'
);
select is(
  pg_temp.attempt('admin', $$update public.sale_workspace_collaborators set status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$),
  '42501', 'l''administrateur non plus'
);
select is(
  pg_temp.attempt('proprietaire', $$update public.sale_workspace_collaborators set role = 'editor', status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$),
  '42501', 'ni en changeant le rôle en même temps'
);
-- La ligne proposée est une invitation permise : seul le changement de statut est jugé.
select is(
  pg_temp.attempt('proprietaire', $$insert into public.sale_workspace_collaborators
      (id, workspace_id, owner_id, invited_by, invited_email, status)
    values ('f9870000-0000-4000-8000-0000000000d1', 'f9870000-0000-4000-8000-0000000000a1',
      'f9870000-0000-4000-8000-000000000001', 'f9870000-0000-4000-8000-000000000001', 'pgtap-987-invite@example.test', 'invited')
    on conflict (id) do update set status = 'accepted'$$),
  '42501', 'ni par une insertion qui met à jour l''invitation existante'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d3'$$),
  '23514 0 0 0 0 42501', 'une invitation révoquée reste révoquée'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set status = 'revoked', revoked_at = now()
    where id = 'f9870000-0000-4000-8000-0000000000d1' returning *$$),
  '1 0 0 0 0 42501', 'le propriétaire seul révoque une invitation'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set status = 'revoked', revoked_at = now()
    where id = 'f9870000-0000-4000-8000-0000000000d2' returning *$$),
  '1 0 0 0 0 42501', 'le propriétaire seul révoque un collaborateur accepté'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set role = 'editor'
    where id = 'f9870000-0000-4000-8000-0000000000d2'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul change le rôle d''un collaborateur accepté'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_collaborators set role = 'editor', status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d2'$$),
  '1 0 0 0 0 42501', 'une ligne déjà acceptée réécrite à l''identique passe'
);
select is(
  (select string_agg(pg_temp.everyone(format('update public.sale_workspace_collaborators set %I = %1$I', field)), ' ')
   from unnest(array['workspace_id', 'owner_id', 'invited_by', 'invited_email', 'collaborator_user_id', 'accepted_at']) as field),
  repeat('42501 ', 35) || '42501', 'personne ne change le dossier, le propriétaire, l''adresse ni le compte d''une invitation'
);
select is(
  pg_temp.everyone($$delete from public.sale_workspace_collaborators
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul supprime une invitation'
);

-- Lire et écrire le dossier, dans le même ordre -----------------------------------------------------
select is(
  pg_temp.everyone($$select 1 from public.sale_workspace_collaborators
    where workspace_id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '3 0 1 1 0 42501', 'le propriétaire lit les invitations de son dossier, un compte rattaché lit la sienne'
);
select is(
  pg_temp.everyone($$select 1 from public.sale_workspaces where id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul lit le dossier'
);
select is(
  pg_temp.everyone($$update public.sale_workspaces set next_action = 'visite'
    where id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul modifie le dossier'
);
select is(
  pg_temp.everyone($$delete from public.sale_workspaces where id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul supprime le dossier'
);
select is(
  pg_temp.everyone($$insert into public.sale_workspaces (user_id, sale_id)
    values ('f9870000-0000-4000-8000-000000000001', 'f9870000-0000-4000-8000-0000000000b1')$$),
  '1 42501 42501 42501 42501 42501', 'un compte ne crée un dossier que pour lui'
);
select is(
  pg_temp.everyone($$select 1 from public.sale_workspace_annotations
    where workspace_id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '1 0 1 0 0 42501', 'le propriétaire et le collaborateur accepté lisent les notes'
);
select is(
  pg_temp.everyone($$update public.sale_workspace_annotations set body = 'modifiée'
    where id = 'f9870000-0000-4000-8000-0000000000c1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul modifie sa note'
);
select is(
  pg_temp.everyone($$delete from public.sale_workspace_annotations
    where id = 'f9870000-0000-4000-8000-0000000000c1'$$),
  '1 0 0 0 0 42501', 'le propriétaire seul supprime sa note'
);
select is(
  pg_temp.everyone($$insert into public.sale_workspace_annotations (workspace_id, sale_id, author_id, body)
    values ('f9870000-0000-4000-8000-0000000000a1', 'f9870000-0000-4000-8000-0000000000b2',
      'f9870000-0000-4000-8000-000000000001', 'ajout')$$),
  '1 42501 42501 42501 42501 42501', 'personne n''ajoute une note au nom du propriétaire'
);

-- L'acceptation, telle que le site l'écrit (service_role) ---------------------------------------------
set local role service_role;
select lives_ok(
  $$update public.sale_workspace_collaborators
    set collaborator_user_id = 'f9870000-0000-4000-8000-000000000002', status = 'accepted', accepted_at = now(), revoked_at = null
    where id = 'f9870000-0000-4000-8000-0000000000d1' and status = 'invited' and collaborator_user_id is null$$,
  'le site enregistre l''acceptation de l''invité'
);
reset role;
select is(
  pg_temp.everyone($$select 1 from public.sale_workspace_annotations
    where workspace_id = 'f9870000-0000-4000-8000-0000000000a1'$$),
  '1 1 1 0 0 42501', 'l''invité qui a accepté lit les notes'
);
select is(
  pg_temp.attempt('proprietaire', $$update public.sale_workspace_collaborators set status = 'invited'
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$, true),
  '1', 'le propriétaire remet une ligne acceptée à « invited »'
);
select is(
  pg_temp.attempt('proprietaire', $$update public.sale_workspace_collaborators set status = 'accepted'
    where id = 'f9870000-0000-4000-8000-0000000000d1'$$),
  '42501', 'il ne la repasse pas à « accepted »'
);

-- Une ligne déjà acceptée, écrite hors de la session d'un compte : le propriétaire la gère comme les autres.
insert into public.sale_workspace_collaborators
  (id, workspace_id, owner_id, invited_by, invited_email, collaborator_user_id, status)
values ('f9870000-0000-4000-8000-0000000000d4', 'f9870000-0000-4000-8000-0000000000a1', 'f9870000-0000-4000-8000-000000000001',
  'f9870000-0000-4000-8000-000000000001', 'pgtap-987-proprietaire@example.test', 'f9870000-0000-4000-8000-000000000001',
  'accepted');
select is(
  pg_temp.attempt('proprietaire', $$update public.sale_workspace_collaborators set status = 'revoked', revoked_at = now()
    where id = 'f9870000-0000-4000-8000-0000000000d4'$$),
  '1', 'le propriétaire révoque une ligne acceptée qui porte son propre compte'
);
delete from public.sale_workspace_collaborators where id = 'f9870000-0000-4000-8000-0000000000d4';

-- Fusion de ventes : le dossier change de vente avec ses lignes, sans changement de statut --------------------
create temporary table pgtap_987_before on commit drop as
select id, workspace_id, status, role, collaborator_user_id, accepted_at from public.sale_workspace_collaborators;
select count(*) from public.bridge_auction_sales_to_outcome_graph();
select lives_ok(
  $$delete from public.auction_sales where id = 'f9870000-0000-4000-8000-0000000000b2'$$, 'la vente fusionnée est supprimée'
);
select is(
  (select sale_id from public.sale_workspaces where id = 'f9870000-0000-4000-8000-0000000000a1'),
  'f9870000-0000-4000-8000-0000000000b1'::uuid, 'le dossier suit la vente gardée'
);
select set_eq(
  'select id, workspace_id, status, role, collaborator_user_id, accepted_at from public.sale_workspace_collaborators',
  'select * from pgtap_987_before', 'ses collaborateurs restent les mêmes'
);

-- Suppression de compte -----------------------------------------------------------------------------
select lives_ok(
  $$delete from auth.users where id = 'f9870000-0000-4000-8000-000000000003'$$, 'le compte d''un collaborateur accepté se supprime'
);
select is(
  (select status || ' ' || coalesce(collaborator_user_id::text, 'sans compte') from public.sale_workspace_collaborators
   where id = 'f9870000-0000-4000-8000-0000000000d2'),
  'accepted sans compte', 'sa ligne reste, sans compte'
);
select lives_ok(
  $$delete from auth.users where id = 'f9870000-0000-4000-8000-000000000001'$$, 'le compte du propriétaire se supprime'
);
select is(
  (select count(*) from public.sale_workspace_collaborators where workspace_id = 'f9870000-0000-4000-8000-0000000000a1'),
  0::bigint, 'ses invitations partent avec lui'
);

select ok(
  not has_function_privilege('authenticated', 'app_private.enforce_invitee_acceptance()', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.enforce_invitee_acceptance()', 'EXECUTE'),
  'la fonction du déclencheur ne s''appelle pas depuis une session'
);

select * from finish();
rollback;
