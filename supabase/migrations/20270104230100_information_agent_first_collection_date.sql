begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270104230100 : date de première collecte d'une adresse de professionnel, toutes ventes confondues (article 14 :
-- information dans le mois qui suit la collecte ; pilote automatique de l'agent d'information).
--
-- La date retenue est la PLUS ANCIENNE connue :
--   - registre (information_agent_contacts.created_at, toutes portées) ;
--   - annuaire des avocats référencés (referenced_lawyers.created_at) ;
--   - vente courante et toute autre vente encore en base dont l'annonce cite l'adresse (first_seen_at, created_at).
-- Une source de plus ne peut donc que vieillir la date, jamais la rajeunir. Lecture seule : rien n'est conservé de plus.
--
--   1. app_private.information_agent_sale_addresses : adresses citées par une annonce, et l'index GIN qui les cherche.
--      Sans lui, chaque recherche décompresse le raw_payload de toutes les ventes. L'index est ENREGISTRÉ ici et construit
--      « concurrently », hors transaction, par scripts/apply-supabase-concurrent-index-operations.mjs, à la suite des
--      migrations (même convention que 20261117100450).
--   2. Lectures : information_agent_first_collected_at (examen et envoi) et information_agent_known_first_collections
--      (tri de la file, sans la recherche dans les autres ventes).
--
-- Limites : une adresse dont toutes les traces ont été supprimées, puis revue, est datée de son nouveau relevé ; une
-- adresse retirée d'une annonce encore en base n'est plus citée par elle.
--
-- Ordre : migration, puis index, puis CODE. Sans les lectures 2, ou sans l'index (chaque recherche dépasserait le délai de
-- l'API, qui la couperait), le pilote ne retient aucun candidat : passage en erreur, rien d'envoyé. Reprise : relancer le
-- workflow des migrations (apply-supabase-migrations.yml), qui supprime un index invalide et le reconstruit. Le code
-- précédent fonctionne sur cette base.
-- Toute modification de information_agent_sale_addresses impose, dans la foulée,
-- « reindex index concurrently public.auction_sales_contact_addresses_idx » : « create or replace » ne recalcule pas les
-- entrées déjà écrites, et une adresse manquante à l'index rajeunirait sa date.
-- Verrous : aucun ici. La construction de l'index lit le raw_payload de chaque vente une fois, sans bloquer les
-- écritures : à lancer hors import. Le script retire ensuite les statistiques de l'index (« set statistics 0 ») : sinon
-- chaque analyse de auction_sales relirait tous les raw_payload.
-- Retour arrière : remettre d'abord le code précédent, puis, par une nouvelle migration, supprimer l'index, la ligne
-- d'opération et les fonctions créées ici ; retirer l'entrée de la liste blanche du script dans la même PR.

-- 1. Adresses citées par une annonce --------------------------------------------------------------------------------
-- Textes où l'agent lit une adresse de contact, et mêmes bornes d'adresse que email-in-text.ts (un mot collé après
-- « .fr » n'en fait pas partie). Les chaînes d'un bloc JSON sont lues décodées. Une adresse de plus de 254 caractères
-- n'en est pas une, et ferait refuser l'écriture de la vente par l'index.
create or replace function app_private.information_agent_sale_addresses(
  p_lawyer_contact text, p_description text, p_raw_payload jsonb
)
returns text[]
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(distinct pg_catalog.lower(found.address[1])), '{}'::text[])
  from (
    select p_lawyer_contact as content
    union all
    select p_description
    union all
    select item #>> '{}'
    from pg_catalog.jsonb_path_query(
      pg_catalog.jsonb_build_array(
        p_raw_payload -> 'source_description',
        p_raw_payload -> 'source_blocks',
        p_raw_payload -> 'source_property_features'
      ),
      'strict $.** ? (@.type() == "string")'
    ) as item
  ) listing
  cross join lateral pg_catalog.regexp_matches(
    listing.content,
    '[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+(?:[A-Z]{2,24}(?![[:lower:]])|[A-Za-z][a-z]{1,23}(?![a-z]))',
    'g'
  ) as found(address)
  where pg_catalog.strpos(listing.content, '@') > 0
    and pg_catalog.length(found.address[1]) <= 254;
$$;

-- L'index appelle la fonction à chaque écriture d'une vente, avec le rôle qui écrit.
revoke all on function app_private.information_agent_sale_addresses(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function app_private.information_agent_sale_addresses(text, text, jsonb) to service_role;

comment on function app_private.information_agent_sale_addresses(text, text, jsonb) is
  'Adresses de courriel citées par une annonce, en minuscules. Indexée par auction_sales_contact_addresses_idx : toute modification impose « reindex index concurrently public.auction_sales_contact_addresses_idx », create or replace ne recalcule pas les entrées.';

insert into app_private.concurrent_index_operations (
  operation_key, schema_name, table_name, index_name, create_sql
)
values (
  '20270104230100:auction_sales_contact_addresses_idx',
  'public',
  'auction_sales',
  'auction_sales_contact_addresses_idx',
  'create index concurrently if not exists "auction_sales_contact_addresses_idx" on "public"."auction_sales" using gin ("app_private"."information_agent_sale_addresses"("lawyer_contact", "description", "raw_payload"))'
)
on conflict (operation_key) do nothing;

-- 2. Lectures -------------------------------------------------------------------------------------------------------
create or replace function app_private.information_agent_recorded_first_collection(p_email text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select least(
    (
      select min(contact.created_at)
      from public.information_agent_contacts contact
      where contact.normalized_email = pg_catalog.lower(pg_catalog.btrim(p_email))
    ),
    (
      select min(lawyer.created_at)
      from public.referenced_lawyers lawyer
      where pg_catalog.lower(pg_catalog.btrim(lawyer.email)) = pg_catalog.lower(pg_catalog.btrim(p_email))
    )
  );
$$;

-- Date complète, pour une adresse et la vente courante. Nulle (inconnue) si la vente courante est introuvable, ou si
-- elle ou une autre vente qui cite l'adresse n'a pas de date.
create or replace function public.information_agent_first_collected_at(p_email text, p_sale_id uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when pg_catalog.bool_or(citing.collected_at is null) then null
    else least(min(citing.collected_at), app_private.information_agent_recorded_first_collection(p_email))
  end
  from (
    select least(sale.first_seen_at, sale.created_at) as collected_at
    from (select p_sale_id as id) current_sale
    left join public.auction_sales sale on sale.id = current_sale.id
    union all
    select least(sale.first_seen_at, sale.created_at)
    from public.auction_sales sale
    where app_private.information_agent_sale_addresses(sale.lawyer_contact, sale.description, sale.raw_payload)
      @> array[pg_catalog.lower(pg_catalog.btrim(p_email))]
  ) citing;
$$;

comment on function public.information_agent_first_collected_at(text, uuid) is
  'Première collecte connue d''une adresse de professionnel, toutes ventes confondues (registre, annuaire, ventes en base) ; nulle si elle est inconnue. Rôle de service seul.';

-- Tri de la file : dates connues sans la recherche dans les autres ventes, pour plusieurs adresses, chacune avec sa
-- vente. Objet {adresse: date}, sans les adresses de date inconnue. Jamais plus ancienne que la date complète : un refus
-- prononcé ici le serait aussi à l'examen.
create or replace function public.information_agent_known_first_collections(p_emails text[], p_sale_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_object_agg(known.email, known.collected_at), '{}'::jsonb)
  from (
    select asked.email,
           least(
             min(least(sale.first_seen_at, sale.created_at)),
             app_private.information_agent_recorded_first_collection(asked.email)
           ) as collected_at
    from rows from (pg_catalog.unnest(p_emails), pg_catalog.unnest(p_sale_ids)) as asked(email, sale_id)
    left join public.auction_sales sale on sale.id = asked.sale_id
    where asked.email is not null
    group by asked.email
  ) known
  where known.collected_at is not null;
$$;

comment on function public.information_agent_known_first_collections(text[], uuid[]) is
  'Premières collectes connues de plusieurs adresses (registre, annuaire, vente courante de chacune), pour le tri de la file du pilote. Rôle de service seul.';

revoke all on function app_private.information_agent_recorded_first_collection(text) from public, anon, authenticated;
revoke all on function public.information_agent_first_collected_at(text, uuid) from public, anon, authenticated;
revoke all on function public.information_agent_known_first_collections(text[], uuid[])
  from public, anon, authenticated;
grant execute on function app_private.information_agent_recorded_first_collection(text) to service_role;
grant execute on function public.information_agent_first_collected_at(text, uuid) to service_role;
grant execute on function public.information_agent_known_first_collections(text[], uuid[]) to service_role;

notify pgrst, 'reload schema';

commit;
