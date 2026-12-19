begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261229100100 : un nouvel écart dans une alerte billing.reconciliation.mismatch déjà ouverte renotifie
-- (« Incident aggravé »).
--
-- POURQUOI. public.sync_billing_reconciliation_alert (20261110140100) n'envoie aucun ensemble de membres à
-- app_private.sync_operational_alert : si un second écart apparaît alors que l'alerte est déjà ouverte et notifiée,
-- seul details change, et rien ne part avant le rappel de 24 heures. Un écart qui dure (achat déduit puis remboursé,
-- signalé 8 jours) peut ainsi cacher un écart grave apparu ensuite.
--
-- CE QUI CHANGE.
-- 1. La fonction devient public.sync_billing_reconciliation_alert(p_active boolean, p_details jsonb default '{}',
--    p_members text[] default null) et passe p_members en 7e argument à app_private.sync_operational_alert
--    (20261216100000) : un membre absent de l'ensemble notifié, la dernière notification étant remise, met en file
--    une notification 'escalated'. Un membre déjà notifié qui revient ne renotifie pas ; l'ensemble est remplacé à
--    la réouverture, au rappel de 24 heures et au changement de gravité (règles de 20261216100000, inchangées).
--    Une alerte ouverte avant cette migration reçoit son ensemble au premier passage qui en porte un, sans notifier.
-- 2. Les membres sont écrits par l'application (src/lib/billing-reconciliation.ts) : un par écart non attendu, de
--    la forme <type d'écart>:<12 premiers caractères hexadécimaux du SHA-256 de l'identifiant de l'écart>. Aucun
--    identifiant en clair : operational_alerts n'est jamais purgée. Sans p_members (NULL), rien ne change :
--    l'ensemble notifié reste tel quel.
-- 3. Borne côté base, par appel (elle protège tout appelant) : les doublons sont retirés et seuls les 500 premiers
--    membres dans l'ordre binaire (collation "C", le même sur toute base) sont passés. Un NULL, trié en dernier, ne
--    prend la place d'aucun membre, et app_private.sync_operational_alert le retire. Un appel porte donc au plus
--    500 membres, et la même liste donne toujours le même ensemble. La borne ne vaut que pour un appel : l'ensemble
--    notifié (notification_members) est l'union de ce qui a été notifié depuis son dernier remplacement, et peut
--    dépasser 500 sur une alerte ouverte longtemps qui voit de nouveaux écarts chaque jour. Au-delà de 500 écarts
--    dans un passage, seuls les 500 premiers (donc rangés par type d'écart) sont suivis : un nouvel écart hors de
--    ces 500 ne renotifie pas, et un ancien peut renotifier quand d'autres disparaissent.
-- 4. L'ancienne signature à deux arguments est supprimée dans la même transaction : gardée à côté, un appel à
--    deux arguments nommés serait ambigu. Un tel appel (p_active, p_details), la forme qu'emploie le code actuel
--    par PostgREST, atteint la nouvelle fonction grâce à la valeur par défaut de p_members.
-- Mêmes droits (service_role seul), même search_path vide, même troncature du détail au-delà de 16 Ko.
--
-- Garde, avant toute écriture : une seule fonction public.sync_billing_reconciliation_alert, celle à deux arguments
-- de 20261110140100 ou celle à trois arguments de cette migration (seconde application), reconnues au md5 de
-- pg_proc.prosrc vérifié en rejouant ces migrations sur une base jetable. Sinon la migration refuse au lieu
-- d'écraser une modification faite hors migration.
--
-- ORDRE DE MISE EN PRODUCTION. Vercel publie la branche production, qui n'avance que lorsqu'aucune migration
-- n'attend : le code de la même PR, qui passe p_members, n'est en ligne qu'après cette migration. Entre les deux,
-- l'ancien code appelle la fonction avec ses deux arguments nommés : il fonctionne avec la nouvelle base. Le nouveau
-- code n'a pas à fonctionner avec l'ancienne base.
--
-- Verrous : remplacement d'une fonction, aucune table verrouillée.
--
-- Retour arrière : remettre d'abord le code précédent (sinon chaque passage de la tâche échoue : « Could not find
-- the function », visible dans operational_job_runs), puis, dans une nouvelle migration, recréer la fonction à deux
-- arguments de 20261110140100 et supprimer celle à trois arguments. notification_members de la ligne d'alerte peut
-- rester : sans p_members, il n'est plus lu ni modifié.

do $guard$
declare
  function_count integer;
  function_expected integer;
begin
  select
    count(*)::integer,
    count(*) filter (
      where (
        procedure_row.oid = to_regprocedure('public.sync_billing_reconciliation_alert(boolean,jsonb)')
        and md5(procedure_row.prosrc) = 'f00c5bcebc6ffe13dda5cb4c914a4e2c'
      ) or (
        procedure_row.oid = to_regprocedure('public.sync_billing_reconciliation_alert(boolean,jsonb,text[])')
        and md5(procedure_row.prosrc) = '60dda9c134fd0bbfe0148b64821b8226'
      )
    )::integer
    into function_count, function_expected
    from pg_catalog.pg_proc procedure_row
    join pg_catalog.pg_namespace schema_row on schema_row.oid = procedure_row.pronamespace
   where schema_row.nspname = 'public'
     and procedure_row.proname = 'sync_billing_reconciliation_alert';
  if function_count <> 1 or function_expected <> 1 then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected public.sync_billing_reconciliation_alert definitions (%s found, %s expected); migration refused.',
        function_count,
        function_expected
      );
  end if;
end;
$guard$;

drop function if exists public.sync_billing_reconciliation_alert(boolean, jsonb);

create or replace function public.sync_billing_reconciliation_alert(
  p_active boolean,
  p_details jsonb default '{}'::jsonb,
  p_members text[] default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  bounded_members text[];
begin
  if p_active is null then
    raise exception using errcode = '22023', message = 'The reconciliation alert state is required.';
  end if;
  -- Par appel, les 500 premiers membres dans l'ordre binaire (le même sur toute base) : la même liste donne toujours
  -- le même ensemble. Un NULL, trié en dernier, ne prend la place d'aucun membre ; sync_operational_alert le retire.
  if p_members is not null then
    select coalesce(array_agg(first_members.member order by first_members.member), '{}'::text[])
      into bounded_members
      from (
        select distinct member collate "C" as member
          from unnest(p_members) as member
         order by 1
         limit 500
      ) first_members;
  end if;
  -- operational_alerts.details est limité à 32 Ko : le détail est tronqué plutôt que de faire échouer
  -- l'alerte (le rapport complet reste dans le journal de la tâche).
  perform app_private.sync_operational_alert(
    'billing.reconciliation.mismatch',
    'webhook',
    'critical',
    case
      when pg_catalog.pg_column_size(coalesce(p_details, '{}'::jsonb)) <= 16384
        then coalesce(p_details, '{}'::jsonb)
      else pg_catalog.jsonb_build_object(
        'truncated_details', true,
        'discrepancy_count', p_details -> 'discrepancy_count'
      )
    end,
    p_active,
    p_members => bounded_members
  );
end;
$function$;

revoke all on function public.sync_billing_reconciliation_alert(boolean, jsonb, text[])
  from public, anon, authenticated;
grant execute on function public.sync_billing_reconciliation_alert(boolean, jsonb, text[])
  to service_role;

comment on function public.sync_billing_reconciliation_alert(boolean, jsonb, text[]) is
  'Ouvre ou referme l''alerte opérationnelle billing.reconciliation.mismatch (écart entre Stripe et les droits en base). p_members : un membre par écart non attendu, empreinte sans identifiant en clair, 500 au plus par appel ; un nouveau membre sur une alerte ouverte et notifiée envoie « Incident aggravé ». Serveur seul (service_role).';

notify pgrst, 'reload schema';

commit;
