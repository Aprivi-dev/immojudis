begin;

set local lock_timeout = '5s';

-- Gravité de la dernière notification remise d'une alerte d'exploitation.
--
-- RÈGLE. L'application envoie tout de suite l'email d'un avertissement devenu critique, et laisse au résumé du matin
-- le rappel de 24 heures d'une critique déjà annoncée. Les deux arrivent sous le même événement (« updated ») :
-- notified_severity les distingue. Nulle (jamais remise depuis cette migration) : l'application envoie tout de suite.
--
-- La file, ses événements et ce que reçoivent le webhook et le workflow GitHub ne changent pas. Corps de
-- complete_operational_alert_notification recopié de 20260727185139 ; une ligne en plus.
--
-- VERROU : une colonne nullable sans valeur par défaut, sur une table d'une ligne par clé d'alerte. Rejouable.
-- RETOUR ARRIÈRE : remettre d'abord l'ancien code de l'application, puis, dans une transaction avec
-- set local lock_timeout = '5s', reprendre la fonction de 20260727185139 et supprimer la colonne.

-- Garde de départ : la fonction porte le corps de 20260727185139, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure(
     'public.complete_operational_alert_notification(text,bigint,boolean,text,timestamptz)');
  if found_md5 is null or found_md5 not in ('f9361425f26da728540791c34c4e7913', 'acab8dffa8e4978b9df945dd8756d2f9') then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for public.complete_operational_alert_notification (md5 %s).', found_md5);
  end if;
end;
$guard$;

alter table public.operational_alerts
  add column if not exists notified_severity text;

comment on column public.operational_alerts.notified_severity is
  'Severity of the last notification delivered to the primary channel (complete_operational_alert_notification); the email may have failed. Null until one is delivered. Lets the application tell a warning that became critical from the 24-hour reminder of a critical alert, both queued as "updated".';

create or replace function public.complete_operational_alert_notification(
  p_alert_key text,
  p_notification_version bigint,
  p_success boolean,
  p_error_message text default null,
  p_now timestamptz default statement_timestamp()
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.operational_alerts alert
  set
    notification_status = case when p_success then 'delivered' else 'failed' end,
    notified_at = case when p_success then p_now else alert.notified_at end,
    -- Un changement de gravité change la version : ici, la gravité de la ligne est celle qui a été annoncée.
    notified_severity = case when p_success then alert.severity else alert.notified_severity end,
    notification_error = case when p_success then null else left(p_error_message, 1000) end,
    notification_claimed_at = null,
    notification_next_attempt_at = case
      when p_success then p_now
      else p_now + make_interval(
        secs => least(3600, 30 * (2 ^ least(alert.notification_attempt_count, 6)))::integer
      )
    end
  where alert.alert_key = p_alert_key
    and alert.notification_version = p_notification_version
    and alert.notification_status = 'processing';
end;
$$;

revoke all on function public.complete_operational_alert_notification(
  text, bigint, boolean, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.complete_operational_alert_notification(
  text, bigint, boolean, text, timestamptz
) to service_role;

notify pgrst, 'reload schema';

commit;
