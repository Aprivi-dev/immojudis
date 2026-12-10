begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261213100100 : rendre un appel compté par le limiteur, quand l'opération n'a rien coûté.
--
-- POURQUOI. Une lecture par IA de la fiche (« Ce que l'annonce ne dit pas », « Interroger le dossier ») est
-- comptée dans les plafonds journaliers avant de partir (public.consume_api_rate_limit pour le compte,
-- public.consume_ip_rate_limit pour l'adresse, la part de l'offre de lancement et le compteur global). Quand le
-- fournisseur refuse l'appel sans rien produire (surcharge, panne, limite de son côté), le site rend ce décompte
-- (src/lib/rate-limit.ts, refundDailyOperation) : une panne du fournisseur ne vide plus le plafond du jour.
-- Jusqu'ici le rendu relisait puis réécrivait le compteur depuis le site, à request_count - 1 : un compteur à 1
-- devenait 0, que la contrainte « check (request_count > 0) » des deux tables refuse. Le premier appel du jour d'un
-- compte ou d'une adresse n'était donc jamais rendu.
--
-- public.refund_rate_limit_unit rend une unité, en une seule fonction atomique, dans l'une des deux tables :
--   * p_user_id renseigné : public.api_rate_limit_buckets ; p_ip_hash renseigné : public.api_ip_rate_limit_buckets
--     (empreinte SHA-256 de l'adresse, ou empreinte fixe du compteur global) ; jamais les deux ;
--   * même verrou consultatif que la fonction d'incrément de la même table, pris sur la fenêtre du décompte : un
--     rendu et un décompte du même seau ne se croisent pas ;
--   * le compteur baisse de 1 ; à 1, la ligne est supprimée (le prochain décompte la recrée à 1) ; sans ligne, rien
--     n'est fait ; il ne descend jamais sous zéro ;
--   * p_window_started_at est le début de la fenêtre du décompte, calculé par le site : une fenêtre qui n'est pas
--     alignée sur p_window_seconds, ou plus récente que celle que la base calcule elle-même (horloges décalées autour
--     de minuit UTC), est refusée (22023). Une fenêtre passée est acceptée : sa ligne est purgée après deux jours ;
--   * rend vrai quand une unité a été rendue, faux quand il n'y avait rien à rendre.
-- Exécutable par service_role seulement. Les tables gardent leurs droits : le site n'y écrit plus directement.
--
-- Tant que cette migration n'est pas appliquée, le site ne trouve pas la fonction : le rendu échoue, l'appel reste
-- compté (comportement d'avant le rendu), une ligne « daily_refund_failure » va au journal, la route répond comme
-- prévu.
--
-- Verrous : création d'une fonction. Aucun verrou de table. Possible pendant un import.
--
-- Retour arrière : drop function public.refund_rate_limit_unit(text, integer, timestamptz, uuid, text).

create or replace function public.refund_rate_limit_unit(
  p_bucket_key text,
  p_window_seconds integer,
  p_window_started_at timestamptz,
  p_user_id uuid default null,
  p_ip_hash text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_start timestamptz;
  bucket_start timestamptz := p_window_started_at;
  current_count integer;
begin
  if (p_user_id is null) = (p_ip_hash is null)
    or (p_ip_hash is not null and p_ip_hash !~ '^[0-9a-f]{64}$')
    or nullif(pg_catalog.btrim(p_bucket_key), '') is null
    or p_window_seconds is null
    or p_window_seconds < 1
    or bucket_start is null
    or pg_catalog.mod(extract(epoch from bucket_start)::numeric, p_window_seconds::numeric) <> 0 then
    raise exception using errcode = '22023', message = 'Invalid rate-limit parameters.';
  end if;

  current_start := pg_catalog.to_timestamp(
    pg_catalog.floor(extract(epoch from statement_timestamp()) / p_window_seconds)
      * p_window_seconds
  );
  if bucket_start > current_start then
    raise exception using errcode = '22023', message = 'Rate-limit window is in the future.';
  end if;

  if p_user_id is not null then
    -- Verrou de public.consume_api_rate_limit.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        p_user_id::text || ':' || p_bucket_key || ':' || bucket_start::text, 0
      )
    );
    select bucket.request_count into current_count
      from public.api_rate_limit_buckets as bucket
     where bucket.user_id = p_user_id
       and bucket.bucket_key = p_bucket_key
       and bucket.window_started_at = bucket_start
       for update;
    if not found then
      return false;
    end if;
    if current_count <= 1 then
      delete from public.api_rate_limit_buckets as bucket
       where bucket.user_id = p_user_id
         and bucket.bucket_key = p_bucket_key
         and bucket.window_started_at = bucket_start;
    else
      update public.api_rate_limit_buckets as bucket
         set request_count = bucket.request_count - 1,
             updated_at = statement_timestamp()
       where bucket.user_id = p_user_id
         and bucket.bucket_key = p_bucket_key
         and bucket.window_started_at = bucket_start;
    end if;
    return true;
  end if;

  -- Verrou de public.consume_ip_rate_limit.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_ip_hash || ':' || p_bucket_key || ':' || bucket_start::text, 0)
  );
  select bucket.request_count into current_count
    from public.api_ip_rate_limit_buckets as bucket
   where bucket.ip_hash = p_ip_hash
     and bucket.bucket_key = p_bucket_key
     and bucket.window_started_at = bucket_start
     for update;
  if not found then
    return false;
  end if;
  if current_count <= 1 then
    delete from public.api_ip_rate_limit_buckets as bucket
     where bucket.ip_hash = p_ip_hash
       and bucket.bucket_key = p_bucket_key
       and bucket.window_started_at = bucket_start;
  else
    update public.api_ip_rate_limit_buckets as bucket
       set request_count = bucket.request_count - 1,
           updated_at = statement_timestamp()
     where bucket.ip_hash = p_ip_hash
       and bucket.bucket_key = p_bucket_key
       and bucket.window_started_at = bucket_start;
  end if;
  return true;
end;
$$;

revoke all on function public.refund_rate_limit_unit(text, integer, timestamptz, uuid, text)
  from public, anon, authenticated;
grant execute on function public.refund_rate_limit_unit(text, integer, timestamptz, uuid, text)
  to service_role;

commit;
