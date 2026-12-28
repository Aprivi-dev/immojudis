begin;

set local lock_timeout = '2s';

-- Dossier de vente partagé : un collaborateur accepte lui-même son invitation.
--
-- RÈGLE. Le propriétaire du dossier crée une invitation (« invited »), sans compte rattaché, à une autre adresse que la
-- sienne ; il en change le rôle, la révoque, la supprime, ou en crée une nouvelle. L'invité accepte depuis le site : la route
-- vérifie son adresse confirmée, puis rattache son compte avec le rôle service_role
-- (src/lib/sale-workspace-collaboration.ts, acceptSaleWorkspaceInvitation). La session d'un compte, administrateur compris, ne
-- fait donc jamais passer une invitation à « accepted ».
--
-- Le passage de « invited » à « accepted » se juge sur l'ancienne ligne et la nouvelle : un déclencheur, pas une politique. Il ne
-- regarde que ce passage : changer le rôle d'un collaborateur accepté ou le révoquer reste possible, et une ligne révoquée le
-- reste (enforce_terminal_collaboration_revocation). service_role, les fonctions de la base et les clés étrangères ne sont pas
-- concernés. Aucune ligne ne change.
--
-- ORDRE : aucun ; le code en ligne marche avant et après.
--
-- RETOUR ARRIÈRE : aucun à prévoir ; une nouvelle migration remplace la règle s'il le faut.

alter policy sale_workspace_collaborators_insert_owner on public.sale_workspace_collaborators
with check (
  owner_id = (select auth.uid())
  and invited_by = (select auth.uid())
  and status = 'invited'
  and collaborator_user_id is null
  and accepted_at is null
  and lower(trim(invited_email)) is distinct from lower(trim((select auth.jwt()) ->> 'email'))
  and exists (
    select 1
    from public.sale_workspaces workspace
    where workspace.id = sale_workspace_collaborators.workspace_id
      and workspace.user_id = (select auth.uid())
  )
);

create function app_private.enforce_invitee_acceptance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
    and old.status = 'invited'
    and new.status = 'accepted'
  then
    raise exception using errcode = '42501', message = 'Only the invitee can accept an invitation.';
  end if;
  return new;
end;
$$;

revoke all on function app_private.enforce_invitee_acceptance() from public, anon, authenticated, service_role;

create trigger enforce_invitee_acceptance
before update of status on public.sale_workspace_collaborators
for each row execute function app_private.enforce_invitee_acceptance();

commit;
