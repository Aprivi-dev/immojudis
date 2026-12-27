begin;

set local lock_timeout = '2s';

-- Notes d'un dossier de vente : la règle de lecture nomme chaque colonne avec sa table, comme les règles d'écriture depuis
-- 20260714155902. Lisent les notes d'un dossier : son propriétaire, les collaborateurs acceptés de ce dossier, l'administrateur.
-- Aucune ligne ne change.
--
-- ORDRE : aucun ; le code en ligne marche avant et après.
--
-- RETOUR ARRIÈRE : aucun à prévoir ; une nouvelle migration remplace la règle s'il le faut.

alter policy sale_workspace_annotations_select_authorized on public.sale_workspace_annotations
using (
  exists (
    select 1
    from public.sale_workspaces workspace
    where workspace.id = sale_workspace_annotations.workspace_id
      and workspace.user_id = (select auth.uid())
  )
  or exists (
    select 1
    from public.sale_workspace_collaborators collaborator
    where collaborator.workspace_id = sale_workspace_annotations.workspace_id
      and collaborator.collaborator_user_id = (select auth.uid())
      and collaborator.status = 'accepted'
  )
  or (select public.is_admin())
);

commit;
