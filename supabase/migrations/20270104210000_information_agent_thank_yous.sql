-- Agent d'information : remerciement automatique à l'avocat qui a répondu, au plus un par dossier.
--
-- public.information_agent_thank_yous : une ligne par dossier (clé primaire), écrite par le serveur seulement
-- (src/lib/information-agent/thank-you.ts).
--    - `skipped` : pas de remerciement pour l'instant, avec son motif (un code, jamais une adresse ni un texte reçu) ;
--    - `sending` : réservé AVANT l'appel au fournisseur, une seule fois. Une ligne qui y reste a une issue inconnue :
--      l'email est peut-être parti, il n'est jamais renvoyé ;
--    - `sent` / `failed` : issue connue, définitive.
-- Le déclencheur refuse tout autre passage d'un état à l'autre : deux passages simultanés, une relance après coupure
-- ou une correction de code ne peuvent pas réserver deux fois le même dossier.
--
-- Table à part, et non une ligne de public.information_agent_messages : la purge
-- (app_private.information_agent_case_purge_due) lit la date du dernier message du dossier. Un remerciement ne
-- prolonge donc pas la conservation ; il est effacé avec son dossier (cascade). Il ne compte pas non plus dans
-- public.information_agent_autopilot_stats, qui lit les demandes.
--
-- Déploiement : additif, avant ou après le code. L'envoi est fermé par défaut ; sans cette table, l'écran
-- d'administration et l'export d'accès la tiennent pour vide.
-- Verrous : verrou bref sur public.information_agent_cases (clé étrangère). Aucune ligne écrite.
-- Retour arrière : drop table public.information_agent_thank_yous ;
-- drop function app_private.guard_information_agent_thank_you().

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.information_agent_thank_yous (
  case_id uuid primary key references public.information_agent_cases (id) on delete cascade,
  status text not null,
  reason text,
  subject text,
  body_text text,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint information_agent_thank_yous_status_check check (
    status in ('skipped', 'sending', 'sent', 'failed')
  ),
  constraint information_agent_thank_yous_reason_check check (
    (status in ('skipped', 'failed')) = (reason is not null)
    and (reason is null or reason ~ '^[a-z_]{1,60}$')
  ),
  constraint information_agent_thank_yous_text_check check (
    (status = 'skipped' and subject is null and body_text is null)
    or (status <> 'skipped' and subject is not null and body_text is not null)
  ),
  constraint information_agent_thank_yous_sent_check check ((status = 'sent') = (sent_at is not null))
);

create function app_private.guard_information_agent_thank_you()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'INSERT' then
    if new.status not in ('skipped', 'sending') then
      raise exception 'A thank-you starts as skipped or sending' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.case_id <> old.case_id
    or not (
      (old.status = 'skipped' and new.status in ('skipped', 'sending'))
      or (old.status = 'sending' and new.status in ('sent', 'failed'))
    )
  then
    raise exception 'Thank-you transition refused: % to %', old.status, new.status using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function app_private.guard_information_agent_thank_you() from public, anon, authenticated;

create trigger information_agent_thank_yous_guard
before insert or update on public.information_agent_thank_yous
for each row execute function app_private.guard_information_agent_thank_you();

alter table public.information_agent_thank_yous enable row level security;
revoke all on table public.information_agent_thank_yous from public, anon, authenticated, service_role;
grant select, insert, update on table public.information_agent_thank_yous to service_role;

comment on table public.information_agent_thank_yous is
  'Remerciement automatique de l''agent d''information, au plus un par dossier : envoyé, en cours ou d''issue inconnue (jamais renvoyé), refusé avec son motif. Conservation : celle du dossier, sans la prolonger (cascade).';

commit;
