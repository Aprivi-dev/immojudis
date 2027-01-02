begin;

set local lock_timeout = '2s';

-- Référence cadastrale lue dans les pièces : lecture par l'IA, contrôlée et comparée à la règle sans IA.
--
-- La vue ne rend plus que la version « document-parcels-ai-1 » (READING_VERSION,
-- services/data-pipeline/src/document_parcels_ai.py) : changer l'une, c'est changer l'autre (test
-- services/data-pipeline/tests/test_document_parcels_pass.py). Colonnes, droits et security_invoker de la vue inchangés.
--
-- Quatre colonnes de suivi évitent de payer deux fois la même lecture. Aucun texte, aucune réponse du modèle.
--
-- Verrous : ajout de colonnes sans réécriture de la table, remplacement de la vue.
-- ORDRE : avant le code, qui écrit ces colonnes. RETOUR ARRIÈRE : remettre le code précédent, puis la vue de
--   20270106000100_sale_document_parcels.sql ; les colonnes peuvent rester.

alter table public.auction_sale_document_parcels
  add column if not exists ai_input_key text,
  add column if not exists ai_attempts integer not null default 0
    constraint auction_sale_document_parcels_ai_attempts_check check (ai_attempts between 0 and 4),
  add column if not exists ai_next_attempt_at timestamptz,
  add column if not exists ai_called_at timestamptz;

comment on column public.auction_sale_document_parcels.ai_input_key is
  'Empreinte SHA-256 de la dernière demande au modèle : la même, l''appel n''est pas refait.';
comment on column public.auction_sale_document_parcels.ai_attempts is
  'Essais échoués de suite pour cette demande, écrits avant l''appel ; quatre au plus.';
comment on column public.auction_sale_document_parcels.ai_next_attempt_at is
  'Date du prochain essai après un échec (outcome ai_failed) ; nulle quand il n''y en a plus.';
comment on column public.auction_sale_document_parcels.ai_called_at is
  'Dernier appel au modèle pour cette vente ; compté dans le plafond du jour.';

create or replace view public.auction_sale_document_parcel_refs
with (security_invoker = true)
as
select
  sale.id as sale_id,
  sale.source_url,
  parcels.parcel_refs,
  parcels.total_area_m2,
  parcels.document_type,
  parcels.document_url,
  parcels.page_number,
  parcels.checked_at
from public.auction_sale_document_parcels parcels
join public.auction_sales sale on sale.id = parcels.sale_id
where parcels.outcome = 'found'
  and parcels.rule_version = 'document-parcels-ai-1'
  and pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[sale.id])) = 0;

revoke all on table public.auction_sale_document_parcel_refs from public, anon, authenticated, service_role;
grant select on table public.auction_sale_document_parcel_refs to service_role;

notify pgrst, 'reload schema';

commit;
