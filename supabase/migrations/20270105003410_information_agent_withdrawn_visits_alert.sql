begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Visite publiée sans relecture puis retirée de la fiche : l'administration est avertie.
--
-- Une telle visite quitte la fiche dès qu'un message est reçu depuis, ou quand les visites de l'annonce changent
-- (app_private.information_agent_visit_outdated, seule règle, inchangée). Un créneau à venir peut donc disparaître alors
-- qu'il tient toujours.
--
--   1. list_information_agent_withdrawn_visits : ces visites, tant que la fiche ne montre pas les mêmes créneaux ou une
--      visite acceptée par une personne. Créneaux reconstruits seulement, jamais le texte reçu.
--   2. evaluate_information_agent_withdrawn_visits : l'alerte information_agent.visit.withdrawn, ouverte tant que la liste
--      n'est pas vide. Un nombre et une date seulement.
--
-- Une visite quitte la liste quand une personne accepte une autre visite de la vente ou classe celle-ci
-- (withdraw_sale_accepted_reply_fact), ou quand ses créneaux sont passés.
--
-- DÉPLOIEMENT : appliquer AVANT le code. Verrous : aucun sur les tables à l'application. Aucune ligne écrite.
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : supprimer les deux fonctions.

-- 1. Liste ------------------------------------------------------------------------------------------------------------
create function public.list_information_agent_withdrawn_visits()
returns table (fact_id uuid, sale_id uuid, value text, published_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with withdrawn as (
    select fact.id, fact.sale_id, fact.proposed_value, publication.published_at,
      coalesce(sale.sale_procedure ->> 'sale_timezone', 'Europe/Paris') as zone
    from public.information_agent_fact_candidates fact
    join public.auction_sales sale on sale.id = fact.sale_id
    cross join lateral (
      select pg_catalog.max(trace.published_at) as published_at
      from public.information_agent_fact_publications trace
      where trace.fact_id = fact.id and trace.actor_kind = 'auto'
    ) publication
    where fact.fact_key = 'visit_information'
      and fact.status = 'accepted'
      and fact.reviewed_by is null
      and publication.published_at is not null
      and app_private.auction_sale_is_publicly_visible(fact.sale_id)
      and app_private.information_agent_visit_outdated(fact.id)
  ), shown as (
    select displayed.sale_id, displayed.reviewed_by, fact.proposed_value
    from app_private.information_agent_reply_facts_display(array(
      select other.id
      from public.information_agent_fact_candidates other
      where other.sale_id in (select withdrawn.sale_id from withdrawn)
        and other.fact_key = 'visit_information'
        and other.status = 'accepted'
    )) displayed
    join public.information_agent_fact_candidates fact on fact.id = displayed.fact_id
    where displayed.value is not null
  )
  select withdrawn.id, withdrawn.sale_id, missing.value, withdrawn.published_at
  from withdrawn
  -- Les créneaux que la fiche ne montre plus ; nul s'ils sont tous passés.
  cross join lateral (
    select app_private.information_agent_visit_slots_text(
      pg_catalog.jsonb_build_object('slots', pg_catalog.jsonb_agg(slot.label)), withdrawn.zone
    ) as value
    from app_private.information_agent_visit_slots(withdrawn.proposed_value) slot
    where not exists (
      select 1 from shown
      where shown.sale_id = withdrawn.sale_id
        and (shown.reviewed_by is not null or shown.proposed_value -> 'slots' ? slot.label)
    )
  ) missing
  where missing.value is not null
  order by withdrawn.published_at desc, withdrawn.id;
$$;

revoke all on function public.list_information_agent_withdrawn_visits() from public, anon, authenticated;
grant execute on function public.list_information_agent_withdrawn_visits() to service_role;

comment on function public.list_information_agent_withdrawn_visits() is
  'Administration : visites publiées sans relecture puis retirées de la fiche par un message plus récent ou un changement de l''annonce, avec leurs créneaux à venir que la fiche ne montre plus. Ni texte reçu, ni nom, ni adresse. Rôle de service seul.';

-- 2. Alerte -----------------------------------------------------------------------------------------------------------
create function public.evaluate_information_agent_withdrawn_visits(p_now timestamptz default statement_timestamp())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_details jsonb;
begin
  select pg_catalog.jsonb_build_object(
    'count', pg_catalog.count(*), 'oldest_published_at', pg_catalog.min(visit.published_at)
  )
  into v_details
  from public.list_information_agent_withdrawn_visits() visit;

  perform app_private.sync_operational_alert(
    'information_agent.visit.withdrawn', 'cron', 'warning', v_details, (v_details ->> 'count')::integer > 0, p_now
  );
  return v_details;
end;
$$;

revoke all on function public.evaluate_information_agent_withdrawn_visits(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_information_agent_withdrawn_visits(timestamptz) to service_role;

comment on function public.evaluate_information_agent_withdrawn_visits(timestamptz) is
  'Alerte information_agent.visit.withdrawn : une visite à venir, publiée sans relecture, n''est plus sur la fiche. Nombre et date seulement. Rôle de service seul.';

notify pgrst, 'reload schema';

commit;
