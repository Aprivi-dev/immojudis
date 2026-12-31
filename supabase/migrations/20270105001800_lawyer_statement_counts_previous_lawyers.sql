begin;

set local lock_timeout = '5s';

-- 20270105001800 : une demande compte au relevé de chaque avocat à qui elle a été transmise.
--
-- RÈGLE. Une demande réattribuée garde l'envoi à l'avocat précédent dans metadata.previous_lawyer_deliveries : une
-- liste de { status: 'sent', lawyer_id, sent_at }, sans donnée du demandeur. Elle compte pour cet avocat au mois de
-- cet envoi, et pour l'avocat assigné selon la règle de 20270105001600, inchangée. Une demande compte une fois par
-- avocat et par mois, quel que soit le nombre d'envois. Un envoi « pending » (issue inconnue) ne compte pas, ni un
-- envoi dont la date est illisible : metadata est libre, et une seule date invalide arrêterait tout le relevé.
-- Écriture de la liste par le site : src/lib/admin-lawyer-referrals.ts ; sa forme : src/lib/lawyer-referral-delivery.ts.
--
-- Sans la liste, le résultat est celui de 20270105001600 : la migration peut passer avant le code. Aucune donnée
-- modifiée, même signature, mêmes droits.
-- RETOUR ARRIÈRE : reprendre la fonction de 20270105001600.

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
  delivered as (
    select
      request_row.id as request_id,
      request_row.requested_lawyer_id::text as lid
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
    -- One line per request and lawyer: several emails to the same lawyer in the month count once.
    union
    select
      request_row.id,
      previous.delivery ->> 'lawyer_id'
    from public.lawyer_referral_requests request_row
    cross join lateral pg_catalog.jsonb_path_query(
      request_row.metadata,
      '$.previous_lawyer_deliveries[*] ? (@.status == "sent")'
    ) as previous(delivery)
    cross join lateral (
      -- CASE: the cast never runs on an unreadable date, whatever the plan.
      select case
        when pg_catalog.pg_input_is_valid(previous.delivery ->> 'sent_at', 'timestamptz')
          then (previous.delivery ->> 'sent_at')::timestamptz
      end as sent_at
    ) as previous_email
    where previous_email.sent_at >= v_start and previous_email.sent_at < v_end
  ),
  referral as (
    select delivered.lid, pg_catalog.count(*) as sent
    from delivered
    group by delivered.lid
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
  left join referral on referral.lid = lawyer.id::text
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
  'Relevé mensuel par avocat référencé (affichages, clics, demandes dont l''email est parti à l''avocat, même réattribuées depuis) pour le mois civil de p_month, heure de Paris. service_role seul : le serveur contrôle le rôle administrateur. Nombres seulement, aucune donnée d''acquéreur.';

notify pgrst, 'reload schema';

commit;
