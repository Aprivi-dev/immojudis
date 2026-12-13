begin;

set local lock_timeout = '2s';

-- Retrait de l'API destinée à des tiers (décisions 40 et 48 du propriétaire), étape base : suppression de la
-- table des clés d'API public.user_api_keys (20260706140000) et de ce qui ne servait qu'à elle.
--
-- Le code qui la lisait (src/lib/api-keys.ts, routes /api/api-keys et /api/sales/feed) est retiré par une PR
-- PRÉCÉDENTE, mise en ligne avant celle-ci (règle 8 de supabase/README.md, changement qui casse l'ancien code).
-- La copie des données et l'effacement d'un compte lisent et effacent la table tant qu'elle existe ; leur
-- entrée user_api_keys est retirée dans la même PR que cette migration. Ce code-là doit être en ligne AVANT
-- d'appliquer la migration : sans l'entrée, il fonctionne avec ou sans la table ; avec elle, il échoue dès que
-- la table manque (privacy-requests.ts lève sur l'erreur de chaque table effacée).
--
-- 1. Garde : la migration refuse de s'appliquer (et ne supprime rien) s'il reste une clé active, c'est-à-dire
--    non révoquée et non expirée : revoked_at is null and (expires_at is null or expires_at > now()). Une
--    clé sans date d'expiration (créée avant que le code n'en impose une) compte comme active. La table est
--    verrouillée avant la lecture : aucune clé ne peut être créée entre la garde et la suppression. Révoquer
--    les clés restantes est une modification de données : elle ne se fait pas ici (règle 2), le propriétaire
--    la lance à la main s'il le décide.
-- 2. Garde : app_private.enforce_finite_resource_quota() doit garder les sept messages communs à
--    20260909121643 (dernière définition, complète comme chacune des précédentes : la fonction a toujours été
--    redéfinie entièrement, jamais modifiée sur place) et, si sa branche user_api_keys est encore là, le
--    message de cette branche. Sinon la migration refuse de deviner (règle 5) plutôt que d'écraser une
--    définition qu'elle ne connaît pas.
-- 3. drop table : emporte les deux index, les deux déclencheurs (immojudis_user_api_keys_updated_at,
--    enforce_user_api_keys_quota), la clé étrangère vers auth.users et les droits de service_role. Aucune
--    politique RLS, aucune vue, aucune tâche planifiée ne la nomme.
-- 4. app_private.enforce_finite_resource_quota() est redéfinie sans sa branche user_api_keys (corps de
--    20260909121643, branche retirée, rien d'autre ne change). Elle reste le quota de user_sale_analysis_sets,
--    user_sale_analysis_items et sale_workspace_collaborators. Ses branches user_watched_zones et user_alerts
--    ne servent plus depuis 20260909121656 (app_private.enforce_geographic_alert_quota) ; elles restent, hors
--    de ce retrait. app_private.set_user_profiles_updated_at() sert à d'autres tables : elle reste.
--
-- Valeurs historiques gardées : 'sales_api' dans la contrainte de sale_data_exports.export_kind et
-- 'sales.api_feed_requested' dans celle de feature_usage_events (des lignes existantes les portent).
--
-- Verrous : ACCESS EXCLUSIVE sur public.user_api_keys, et ACCESS EXCLUSIVE bref sur auth.users pour retirer la
-- clé étrangère : pendant ce temps, aucune connexion ni inscription ne lit ni n'écrit auth.users. L'appliquer
-- à un moment calme. lock_timeout (2 s) fait échouer la transaction sans effet si un verrou n'est pas obtenu ;
-- elle se relance. Les lignes de clés révoquées ou expirées sont perdues ; le secret d'une clé n'était jamais
-- stocké (seule son empreinte SHA-256), il n'y a donc rien à récupérer.
--
-- Retour arrière : supabase/maintenance/20261219100000_restore_user_api_keys.sql (recrée la table VIDE).
-- Rejouée après coup, la migration ne change rien.

do $guard$
begin
  if pg_catalog.to_regclass('public.user_api_keys') is null then
    return;
  end if;
  lock table public.user_api_keys in access exclusive mode;
  if exists (
    select 1
    from public.user_api_keys
    where revoked_at is null
      and (expires_at is null or expires_at > now())
  ) then
    raise exception using
      errcode = '55000',
      message = 'public.user_api_keys still holds an active key (not revoked, not expired); revoke it before dropping the table.';
  end if;
end;
$guard$;

do $guard$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'app_private.enforce_finite_resource_quota()'::regprocedure
  );
begin
  -- Branche des clés encore présente (forme de 20260909121643) : son message doit y être. Branche absente
  -- (déjà redéfinie par cette migration) : seuls les sept messages communs se contrôlent.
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
      message = 'app_private.enforce_finite_resource_quota() changed since 20260909121643; review before redefining it.';
  end if;
end;
$guard$;

drop table if exists public.user_api_keys;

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

notify pgrst, 'reload schema';

commit;
