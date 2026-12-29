begin;

set local lock_timeout = '5s';

-- Estimations : le numéro d'essai suit aussi le journal des essais.
--
-- RÈGLE. Les deux fonctions de réservation donnent à l'essai le numéro qui suit le plus grand connu : celui de la ligne
-- d'attente ou celui du journal (public.valuation_estimate_attempts, qui n'accepte un numéro qu'une fois par vente). La
-- ligne d'attente d'une vente est refaite, compteur à zéro, quand la vente redevient active ; le journal, lui, reste.
-- Le numéro sert de jeton de réservation avec last_started_at et de rien d'autre : ni délai de reprise ni plafond n'en
-- dépend, un numéro qui saute est donc sans effet. Tout le reste des deux fonctions est inchangé (20260819164516).
--
-- ORDRE : avant ou après le code, sans importance.
-- VERROU : aucun sur les tables. RETOUR ARRIÈRE : reprendre les deux définitions de 20260819164516.

-- Garde de départ : chaque fonction porte le corps de 20260819164516, ou celui de cette migration (rejeu).
do $guard$
declare
  expected record;
  found_md5 text;
begin
  for expected in
    select * from (values
      ('public.claim_auction_sale_market_estimates(integer,timestamptz,integer)', '579d67698ec9f0cb9834ba57b8127b41', 'ddbbea9ddd5c7be1b87d3e375bc13576'),
      ('public.claim_auction_sale_market_estimate(uuid,timestamptz,integer)', '20ab58a0e6acb1136265cedd91c78d28', 'fb3a9b95d0a94819511c98cb2281d3ab')
    ) as body(signature, before_md5, after_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = to_regprocedure(expected.signature);
    if found_md5 is distinct from expected.before_md5 and found_md5 is distinct from expected.after_md5 then
      raise exception using
        errcode = '55000',
        message = format('Unexpected body for %s (md5 %s).', expected.signature, found_md5);
    end if;
  end loop;
end
$guard$;

create or replace function public.claim_auction_sale_market_estimates(
  p_limit integer default 50,
  p_now timestamptz default statement_timestamp(),
  p_lease_seconds integer default 300
)
returns setof public.auction_sale_market_estimates
language sql
security invoker
set search_path = ''
as $$
  with candidates as (
    select queue.auction_sale_id
    from public.auction_sale_market_estimates queue
    where queue.next_refresh_at <= p_now
    order by queue.priority desc, queue.next_refresh_at, queue.auction_sale_id
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 100))
  )
  update public.auction_sale_market_estimates queue
  set status = 'processing',
      attempt_count = greatest(
        queue.attempt_count,
        coalesce((
          select max(journal.attempt_number)
          from public.valuation_estimate_attempts journal
          where journal.auction_sale_id = queue.auction_sale_id
        ), 0)
      ) + 1,
      last_started_at = p_now,
      next_refresh_at = p_now + make_interval(secs => greatest(60, least(coalesce(p_lease_seconds, 300), 1800))),
      error_message = null,
      last_error_code = null
  from candidates
  where queue.auction_sale_id = candidates.auction_sale_id
  returning queue.*;
$$;

revoke all on function public.claim_auction_sale_market_estimates(integer, timestamptz, integer)
from public, anon, authenticated;
grant execute on function public.claim_auction_sale_market_estimates(integer, timestamptz, integer)
to service_role;

create or replace function public.claim_auction_sale_market_estimate(
  p_auction_sale_id uuid,
  p_now timestamptz default statement_timestamp(),
  p_lease_seconds integer default 90
)
returns setof public.auction_sale_market_estimates
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select queue.auction_sale_id
    from public.auction_sale_market_estimates queue
    where queue.auction_sale_id = p_auction_sale_id
      and queue.next_refresh_at <= p_now
    for update skip locked
  )
  update public.auction_sale_market_estimates queue
  set status = 'processing',
      attempt_count = greatest(
        queue.attempt_count,
        coalesce((
          select max(journal.attempt_number)
          from public.valuation_estimate_attempts journal
          where journal.auction_sale_id = queue.auction_sale_id
        ), 0)
      ) + 1,
      last_started_at = p_now,
      next_refresh_at = p_now + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds, 90), 300))),
      error_message = null,
      last_error_code = null
  from candidate
  where queue.auction_sale_id = candidate.auction_sale_id
  returning queue.*;
$$;

revoke all on function public.claim_auction_sale_market_estimate(uuid, timestamptz, integer)
from public, anon, authenticated;
grant execute on function public.claim_auction_sale_market_estimate(uuid, timestamptz, integer)
to service_role;

commit;
