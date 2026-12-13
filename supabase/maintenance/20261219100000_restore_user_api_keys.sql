-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261219100000_drop_user_api_keys.sql : recrée la table public.user_api_keys
-- VIDE, telle que 20260706140000 et 20260714162932 l'avaient laissée (colonnes, contraintes, index, RLS sans
-- politique, droits de service_role seul, déclencheurs de date de mise à jour et de quota), et remet la
-- branche user_api_keys de app_private.enforce_finite_resource_quota() (corps complet de 20260909121643 ;
-- sans elle, toute insertion dans la table recréée échouerait sur « Unsupported quota trigger table. »).
--
-- Ce script ne restaure AUCUNE donnée : les lignes supprimées ne reviennent pas (sauvegarde Supabase
-- seulement). Les clés ne se récupèrent de toute façon pas : seule leur empreinte était stockée ; il faudrait
-- en émettre de nouvelles, et le code qui les émettait (src/lib/api-keys.ts, routes /api/api-keys et
-- /api/sales/feed) est retiré : le restaurer aussi.
--
-- Retour de secours seulement : 20261219100000 reste notée appliquée, et `npm run check:schema-drift`
-- signalera la table recréée comme un écart avec supabase/migrations. Un retour durable passe par une
-- nouvelle migration qui recrée la table (et ce script devient alors inutile).
--
-- Valable tant que 20261219100000 est la dernière définition de app_private.enforce_finite_resource_quota() :
-- la garde ci-dessous refuse de la réécrire si la définition en place n'a pas cette forme (les sept messages
-- communs, et le message de la branche user_api_keys si cette branche est déjà revenue).
--
-- Verrous : brefs, sur auth.users (nouvelle clé étrangère) ; lock_timeout (5 s) fait échouer la transaction
-- sans effet si le verrou n'est pas obtenu.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261219100000_restore_user_api_keys.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '5s';

do $guard$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'app_private.enforce_finite_resource_quota()'::regprocedure
  );
begin
  -- Branche des clés absente : forme posée par 20261219100000. Branche présente (script déjà passé) : son
  -- message doit y être. Dans les deux cas, les sept messages communs.
  if (position('user_api_keys' in definition) > 0
      and position('Quota de 2 clés API actives atteint.' in definition) = 0)
    or position('Quota de 25 zones surveillées atteint.' in definition) = 0
    or position('Quota de 25 alertes actives atteint.' in definition) = 0
    or position('Quota de %s comparaison(s) active(s) atteint.' in definition) = 0
    or position('Quota de %s biens par comparaison atteint.' in definition) = 0
    or position('Quota de 25 collaborateurs par dossier atteint.' in definition) = 0
    or position('Only saved comparisons are available on Discovery.' in definition) = 0
    or position('Unsupported quota trigger table.' in definition) = 0 then
    raise exception using
      errcode = '55000',
      message = 'app_private.enforce_finite_resource_quota() changed since 20261219100000; review before redefining it.';
  end if;
end;
$guard$;

create table if not exists public.user_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  key_prefix text not null unique,
  key_hash text not null unique,
  scopes text[] not null default array['sales.feed:read']::text[],
  last_used_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (char_length(name) between 2 and 80),
  check (char_length(key_prefix) >= 12),
  check (char_length(key_hash) = 64)
);

comment on table public.user_api_keys is
  'User-owned hashed API keys for paid ImmoJudis light API access. Raw keys are never stored.';

comment on column public.user_api_keys.key_hash is
  'SHA-256 hash of the generated API key. Never expose the raw key or hash to browser clients.';

create index if not exists user_api_keys_user_created_idx
  on public.user_api_keys (user_id, created_at desc);

create index if not exists user_api_keys_active_lookup_idx
  on public.user_api_keys (key_prefix, revoked_at, expires_at);

alter table public.user_api_keys enable row level security;

revoke all on table public.user_api_keys from anon, authenticated;
grant select, insert, update, delete on table public.user_api_keys to service_role;

drop trigger if exists immojudis_user_api_keys_updated_at on public.user_api_keys;
create trigger immojudis_user_api_keys_updated_at
before update on public.user_api_keys
for each row
execute function app_private.set_user_profiles_updated_at();

create or replace function app_private.enforce_finite_resource_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_count bigint;
  quota_key text;
  target_user_id uuid;
  has_analysis_access boolean;
  resource_limit integer;
begin
  if tg_table_name = 'sale_workspace_collaborators' then
    target_user_id := new.owner_id;
  else
    target_user_id := new.user_id;
  end if;

  if target_user_id is null then
    raise exception using errcode = '23514', message = 'Quota owner is required.';
  end if;

  has_analysis_access :=
    (session_user in ('postgres', 'supabase_admin') and auth.uid() is null)
    or app_private.has_active_analysis_access(target_user_id)
    or coalesce(public.is_admin(), false);

  if tg_table_name not in ('user_sale_analysis_sets', 'user_sale_analysis_items')
    and session_user not in ('postgres', 'supabase_admin')
    and not has_analysis_access then
    raise exception using errcode = '42501', message = 'Analyse access is required.';
  end if;

  if tg_table_name = 'user_sale_analysis_sets' then
    if not has_analysis_access and new.analysis_kind <> 'comparison' then
      raise exception using errcode = '42501', message = 'Only saved comparisons are available on Discovery.';
    end if;
  end if;

  quota_key := tg_table_name || ':' || target_user_id::text;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(quota_key, 0));

  case tg_table_name
    when 'user_api_keys' then
      if new.revoked_at is not null then return new; end if;
      select count(*) into current_count
      from public.user_api_keys item
      where item.user_id = new.user_id
        and item.revoked_at is null
        and item.id <> new.id;
      if current_count >= 2 then
        raise exception using errcode = 'P0001', message = 'Quota de 2 clés API actives atteint.';
      end if;
    when 'user_watched_zones' then
      if not new.is_active then return new; end if;
      select count(*) into current_count
      from public.user_watched_zones item
      where item.user_id = new.user_id
        and item.is_active
        and item.id <> new.id;
      if current_count >= 25 then
        raise exception using errcode = 'P0001', message = 'Quota de 25 zones surveillées atteint.';
      end if;
    when 'user_alerts' then
      if not new.is_active then return new; end if;
      select count(*) into current_count
      from public.user_alerts item
      where item.user_id = new.user_id
        and item.is_active
        and item.id <> new.id;
      if current_count >= 25 then
        raise exception using errcode = 'P0001', message = 'Quota de 25 alertes actives atteint.';
      end if;
    when 'user_sale_analysis_sets' then
      if new.is_archived then return new; end if;
      resource_limit := case when has_analysis_access then 20 else 1 end;
      select count(*) into current_count
      from public.user_sale_analysis_sets item
      where item.user_id = new.user_id
        and not item.is_archived
        and item.id <> new.id;
      if current_count >= resource_limit then
        raise exception using
          errcode = 'P0001',
          message = format('Quota de %s comparaison(s) active(s) atteint.', resource_limit);
      end if;
    when 'user_sale_analysis_items' then
      resource_limit := case when has_analysis_access then 12 else 3 end;
      quota_key := tg_table_name || ':' || new.analysis_set_id::text;
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(quota_key, 0));
      select count(*) into current_count
      from public.user_sale_analysis_items item
      where item.analysis_set_id = new.analysis_set_id
        and item.id <> new.id;
      if current_count >= resource_limit then
        raise exception using
          errcode = 'P0001',
          message = format('Quota de %s biens par comparaison atteint.', resource_limit);
      end if;
    when 'sale_workspace_collaborators' then
      if new.status = 'revoked' then return new; end if;
      quota_key := tg_table_name || ':' || new.workspace_id::text;
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(quota_key, 0));
      select count(*) into current_count
      from public.sale_workspace_collaborators item
      where item.workspace_id = new.workspace_id
        and item.status <> 'revoked'
        and item.id <> new.id;
      if current_count >= 25 then
        raise exception using errcode = 'P0001', message = 'Quota de 25 collaborateurs par dossier atteint.';
      end if;
    else
      raise exception using errcode = '0A000', message = 'Unsupported quota trigger table.';
  end case;

  return new;
end;
$$;

revoke all on function app_private.enforce_finite_resource_quota()
  from public, anon, authenticated;

drop trigger if exists enforce_user_api_keys_quota on public.user_api_keys;
create trigger enforce_user_api_keys_quota
before insert or update of user_id, revoked_at on public.user_api_keys
for each row execute function app_private.enforce_finite_resource_quota();

notify pgrst, 'reload schema';

commit;
