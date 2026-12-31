begin;

set local lock_timeout = '5s';

-- Mise en relation avec un avocat : tour de rôle.
--
-- RÈGLE. Une demande sans avocat choisi va, parmi les avocats que le site juge éligibles pour la vente
-- (src/lib/lawyer-referrals.ts), à celui dont la dernière demande est la plus ancienne ; un avocat jamais sollicité passe
-- d'abord, et l'identifiant départage. Ni la mise en avant payante, ni la priorité d'affichage n'y entrent.
--
-- POURQUOI UNE TABLE. Les demandes sont supprimées avec leur vente ou leur compte : l'ordre lu sur elles se perdrait. La
-- table ne garde que la date de la dernière demande de chaque avocat, sans rien de la demande ni de l'acheteur. Deux
-- déclencheurs la tiennent à jour, que l'avocat vienne du tour de rôle, du choix de l'acheteur ou de l'administrateur.
--
-- La table commence vide : le premier tour suit l'identifiant.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code en ligne avant elle n'appelle pas la fonction.
-- VERROU : la pose des déclencheurs bloque un instant les écritures de lawyer_referral_requests.
-- RETOUR ARRIÈRE, une fois l'ancien code en ligne : drop function app_private.record_lawyer_referral_turn() cascade
-- (avec ses deux déclencheurs) ;
-- drop function public.next_lawyer_for_referral(uuid[]); drop table app_private.lawyer_referral_turns.

create table if not exists app_private.lawyer_referral_turns (
  lawyer_id uuid primary key references public.referenced_lawyers(id) on delete cascade,
  last_referral_at timestamptz not null
);

alter table app_private.lawyer_referral_turns enable row level security;
revoke all on table app_private.lawyer_referral_turns from public, anon, authenticated;

comment on table app_private.lawyer_referral_turns is
  'Date of the last referral request given to each referenced lawyer: the order of public.next_lawyer_for_referral. Written by the triggers of lawyer_referral_requests; nothing about the request or the buyer.';

create or replace function app_private.record_lawyer_referral_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into app_private.lawyer_referral_turns (lawyer_id, last_referral_at)
  values (new.requested_lawyer_id, pg_catalog.clock_timestamp())
  on conflict (lawyer_id) do update set last_referral_at = excluded.last_referral_at;
  return null;
end;
$$;

revoke all on function app_private.record_lawyer_referral_turn() from public, anon, authenticated;

comment on function app_private.record_lawyer_referral_turn() is
  'Records in app_private.lawyer_referral_turns that a lawyer has just been given a referral request.';

-- Une demande créée, puis une demande donnée à un autre avocat : une modification qui garde l'avocat ne compte pas.
drop trigger if exists lawyer_referral_requests_record_turn on public.lawyer_referral_requests;
drop trigger if exists lawyer_referral_requests_record_reassigned_turn on public.lawyer_referral_requests;
create trigger lawyer_referral_requests_record_turn
after insert on public.lawyer_referral_requests
for each row
when (new.requested_lawyer_id is not null)
execute function app_private.record_lawyer_referral_turn();
create trigger lawyer_referral_requests_record_reassigned_turn
after update of requested_lawyer_id on public.lawyer_referral_requests
for each row
when (new.requested_lawyer_id is not null and new.requested_lawyer_id is distinct from old.requested_lawyer_id)
execute function app_private.record_lawyer_referral_turn();

create or replace function public.next_lawyer_for_referral(p_lawyer_ids uuid[])
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select lawyer.id
  from public.referenced_lawyers lawyer
  left join app_private.lawyer_referral_turns turn on turn.lawyer_id = lawyer.id
  where lawyer.id = any (p_lawyer_ids)
  order by turn.last_referral_at nulls first, lawyer.id
  limit 1;
$$;

revoke all on function public.next_lawyer_for_referral(uuid[]) from public, anon, authenticated;
grant execute on function public.next_lawyer_for_referral(uuid[]) to service_role;

comment on function public.next_lawyer_for_referral(uuid[]) is
  'Round robin of the referral requests: among these lawyers (eligibility is decided by the caller), the one whose last request is the oldest, a lawyer never given a request first, then by id; null when none exists. Paid placement and display priority play no part. Reads only. service_role only.';

notify pgrst, 'reload schema';

commit;
