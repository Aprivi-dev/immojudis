begin;

set local lock_timeout = '5s';

-- 20270105001600 : le relevé mensuel des avocats ne compte que les demandes dont l'email est parti.
--
-- RÈGLE. sent_at est enregistré avec le statut, avant l'envoi de l'email : il ne prouve pas l'envoi. La trace de
-- l'envoi (metadata.lawyer_email_delivery) le dit. Une demande est transmise si sa trace vaut « sent » pour l'avocat
-- assigné (une trace sans avocat vaut pour lui), ou si elle n'a pas de trace : elle est alors antérieure aux traces.
-- Lecture de la trace par le site : src/lib/lawyer-referral-delivery.ts, à faire évoluer avec cette fonction.
-- Le statut de la demande ne compte pas : une demande clôturée ou remise à traiter sans que l'email soit parti garde
-- sent_at et n'a pas été transmise pour autant.
--
-- CE QUI CHANGE. Le corps est recopié de 20261030130000, sauf la condition sur la trace dans « referral ».
-- Aucune donnée modifiée, même signature, mêmes droits.
-- RETOUR ARRIÈRE : reprendre la fonction de 20261030130000.

create or replace function public.admin_lawyer_monthly_statement(p_month date)
returns table (
  lawyer_id uuid,
  display_name text,
  firm_name text,
  impressions bigint,
  cta_clicks bigint,
  referral_requests_sent bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_first date;
  v_start timestamptz;
  v_end timestamptz;
begin
  if p_month is null then
    raise exception using errcode = '22023', message = 'The statement month is required.';
  end if;

  v_first := pg_catalog.make_date(
    pg_catalog.date_part('year', p_month)::integer,
    pg_catalog.date_part('month', p_month)::integer,
    1
  );
  v_start := v_first::timestamp at time zone 'Europe/Paris';
  v_end := (v_first + interval '1 month')::timestamp at time zone 'Europe/Paris';

  return query
  with placement as (
    select
      event_row.lawyer_id as lid,
      pg_catalog.count(*) filter (where event_row.event_type = 'impression') as shown,
      pg_catalog.count(*) filter (where event_row.event_type = 'cta_click') as clicked
    from public.lawyer_placement_events event_row
    where event_row.created_at >= v_start and event_row.created_at < v_end
    group by event_row.lawyer_id
  ),
  referral as (
    select
      request_row.requested_lawyer_id as lid,
      pg_catalog.count(*) as sent
    from public.lawyer_referral_requests request_row
    where request_row.requested_lawyer_id is not null
      and request_row.sent_at >= v_start and request_row.sent_at < v_end
      -- Without a trace, the request predates the traces and counts as sent.
      and (
        request_row.metadata -> 'lawyer_email_delivery' ->> 'status' is null
        or (
          request_row.metadata -> 'lawyer_email_delivery' ->> 'status' = 'sent'
          and coalesce(
            request_row.metadata -> 'lawyer_email_delivery' ->> 'lawyer_id',
            request_row.requested_lawyer_id::text
          ) = request_row.requested_lawyer_id::text
        )
      )
    group by request_row.requested_lawyer_id
  )
  select
    lawyer.id,
    lawyer.display_name,
    lawyer.firm_name,
    coalesce(placement.shown, 0)::bigint,
    coalesce(placement.clicked, 0)::bigint,
    coalesce(referral.sent, 0)::bigint
  from public.referenced_lawyers lawyer
  left join placement on placement.lid = lawyer.id
  left join referral on referral.lid = lawyer.id
  where lawyer.status = 'active'
    or coalesce(placement.shown, 0) > 0
    or coalesce(placement.clicked, 0) > 0
    or coalesce(referral.sent, 0) > 0
  order by lawyer.display_name, lawyer.id;
end;
$$;

revoke all on function public.admin_lawyer_monthly_statement(date)
  from public, anon, authenticated;
grant execute on function public.admin_lawyer_monthly_statement(date) to service_role;

comment on function public.admin_lawyer_monthly_statement(date) is
  'Relevé mensuel par avocat référencé (affichages, clics, demandes dont l''email est parti à l''avocat) pour le mois civil de p_month, heure de Paris. service_role seul : le serveur contrôle le rôle administrateur. Nombres seulement, aucune donnée d''acquéreur.';

notify pgrst, 'reload schema';

commit;
