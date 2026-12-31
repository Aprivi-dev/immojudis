-- Points détectés d'une vente débloquée (20270105001700) : v_auction_sales_unlocked rend la liste de v_auction_sales_app sans
-- la source de l'annonce ; elle reste vide pour une vente non débloquée et fermée aux autres comptes.
-- Chaque cas « $risks$ entrée $risks$, $served$ sortie $served$ » est relu par le test Vitest
-- src/lib/property-report/risks-without-listing-source.test.ts, qui le passe à la fonction TypeScript jumelle.
begin;
update app_private.launch_offer set active = false where singleton;

select plan(22);

-- Projection -------------------------------------------------------------------------------------
select is(app_private.risks_without_listing_source($risks$[
  {"risk_type": "works", "risk_label": "travaux", "severity": 5, "confidence": 0.82, "score_impact": -5, "detector": "contextual_rules",
   "detector_version": "v1", "updated_at": "2026-12-01", "source_url": "https://annonce.example/42", "inconnu": "https://annonce.example/42",
   "evidence": "gros travaux, voir https://annonce.example/42 et www.annonce.example/42",
   "evidence_json": {"source_kind": "pdf", "document_type": "source_listing", "document_url": "https://annonce.example/42",
     "document_label": "Plateforme privée", "source_name": "Plateforme privée", "source_url": "https://annonce.example/42",
     "page_number": null, "excerpt": "gros travaux \"à prévoir\" https://annonce.example/42\nsuite", "reasoning": "Source analysée : page de l'annonce.",
     "why_it_matters": "Budget.", "next_action": "Chiffrer.", "document_context": "page de l'annonce", "matched_terms": ["gros travaux"],
     "decision_chain": [{"step": "document", "decision": "Plateforme privée"}], "occurrence_count": 1, "document_weight": 3},
   "occurrences": [{"document_type": "source_listing", "document_url": "https://annonce.example/42", "document_label": "Plateforme privée",
     "page_number": null, "excerpt": "gros travaux HTTPS://annonce.example/42", "confidence": 0.82, "detector": "contextual_rules",
     "detector_version": "v1", "matched_terms": ["gros travaux"], "score_impact": -5, "updated_at": "2026-12-01"}]}
]$risks$::jsonb), $served$[
  {"risk_type": "works", "risk_label": "travaux", "severity": 5, "confidence": 0.82,
   "evidence": "gros travaux, voir et ",
   "evidence_json": {"source_kind": "pdf", "document_type": "source_listing", "page_number": null,
     "excerpt": "gros travaux \"à prévoir\" \nsuite", "reasoning": "Source analysée : page de l'annonce.", "why_it_matters": "Budget.",
     "next_action": "Chiffrer.", "document_context": "page de l'annonce", "matched_terms": ["gros travaux"]},
   "occurrences": [{"document_type": "source_listing", "page_number": null, "excerpt": "gros travaux ", "confidence": 0.82,
     "matched_terms": ["gros travaux"], "updated_at": "2026-12-01"}]}
]$served$::jsonb, 'un point lu dans l''annonce garde son constat, sans adresse, libellé, part du score ni clé inconnue');

select is(app_private.risks_without_listing_source($risks$[
  {"risk_type": "hazard", "risk_label": "amiante", "severity": 3, "confidence": 0.9, "evidence": "présence d'amiante, norme www.norme.example",
   "evidence_json": {"source_kind": "pdf", "document_type": "diagnostics_techniques", "document_url": "https://pieces.example/ddt.pdf",
     "document_label": "DDT", "page_number": 4, "excerpt": "présence d'amiante", "source_url": "https://annonce.example/42"},
   "occurrences": [
     {"document_type": "diagnostics_techniques", "document_url": "https://pieces.example/ddt.pdf", "document_label": "DDT", "page_number": 4,
      "excerpt": "présence d'amiante", "confidence": 0.9, "score_impact": -3, "updated_at": "2026-12-01"},
     {"document_type": "source_listing", "document_url": "https://annonce.example/42", "document_label": "Plateforme privée",
      "excerpt": "amiante", "confidence": 0.8}]}
]$risks$::jsonb), $served$[
  {"risk_type": "hazard", "risk_label": "amiante", "severity": 3, "confidence": 0.9, "evidence": "présence d'amiante, norme www.norme.example",
   "evidence_json": {"source_kind": "pdf", "document_type": "diagnostics_techniques", "document_url": "https://pieces.example/ddt.pdf",
     "document_label": "DDT", "page_number": 4, "excerpt": "présence d'amiante"},
   "occurrences": [
     {"document_type": "diagnostics_techniques", "document_url": "https://pieces.example/ddt.pdf", "document_label": "DDT", "page_number": 4,
      "excerpt": "présence d'amiante", "confidence": 0.9, "updated_at": "2026-12-01"},
     {"document_type": "source_listing", "excerpt": "amiante", "confidence": 0.8}]}
]$served$::jsonb, 'une pièce garde son adresse et son libellé, la ligne de l''annonce du même point les perd');

select is(app_private.risks_without_listing_source($risks$[
  {"risk_type": "a", "risk_label": "a", "occurrences": [
    {"document_url": "https://sans-type.example", "document_label": "x"},
    {"document_type": null, "document_url": "https://nul.example"},
    {"document_type": "source_page", "document_url": "https://inconnu.example", "document_label": "x"},
    {"document_type": "PDF", "document_url": "https://majuscules.example"},
    {"document_type": ["pdf"], "document_url": "https://tableau.example"},
    "https://texte.example", null, ["https://liste.example"]]},
  {"risk_type": "b", "risk_label": "b", "evidence": "x https://b.example", "evidence_json": "https://b.example", "occurrences": {"document_url": "https://b.example"}},
  "https://c.example", null, ["https://d.example"], {}
]$risks$::jsonb), $served$[
  {"risk_type": "a", "risk_label": "a", "severity": null, "confidence": null, "evidence": null, "evidence_json": {}, "occurrences": [
    {}, {"document_type": null}, {"document_type": "source_page"}, {"document_type": "PDF"}, {"document_type": ["pdf"]}, {}, {}, {}]},
  {"risk_type": "b", "risk_label": "b", "severity": null, "confidence": null, "evidence": "x ", "evidence_json": {}, "occurrences": []},
  {"risk_type": null, "risk_label": null, "severity": null, "confidence": null, "evidence": null, "evidence_json": {}, "occurrences": []}
]$served$::jsonb, 'un type absent, inconnu ou mal formé n''est pas une pièce (fermé par défaut)');

select is(app_private.risks_without_listing_source($risks$[
  {"risk_type": "a", "risk_label": "a", "evidence": "Avoventes.fr - Vente aux enchères", "evidence_json": {"matched_terms": ["Licitor", 3, {"x": 1}], "fact": {"x": "Licitor"}},
   "occurrences": [
    {"excerpt": "détail sur avoventes.fr/enchere/42, gros travaux"}, {"excerpt": "Source : Licitor. Toiture à refaire"},
    {"excerpt": "(voir https://annonce.example/42) puis <a>www.annonce.example/42</a>"},
    {"excerpt": "voir https://annonce.example/42 ; toiture à refaire"},
    {"excerpt": "Ligne\nlicitor.com/annonce?id=4\tsuite \\ info-encheres et INFO-ENCHÈRES"},
    {"excerpt": "contact@immobilier.notaires.fr, Immobilier.notaires, Vench"},
    {"excerpt": "Adjudication 12.500 € le 12.03.2027, art. L.322-5, M.Dupont, T.3, lot n.4, Vencheres, 3.com"},
    {"excerpt": "Vente aux enchères publiques, Petites Affiches, notaires, Cessions de l'Etat"},
    {"document_type": "pv_huissier", "excerpt": "Relevé sur licitor.com par Licitor"}]}
]$risks$::jsonb), $served$[
  {"risk_type": "a", "risk_label": "a", "severity": null, "confidence": null, "evidence": " - Vente aux enchères", "evidence_json": {"matched_terms": [" ", 3, null], "fact": null},
   "occurrences": [
    {"excerpt": "détail sur , gros travaux"}, {"excerpt": " . Toiture à refaire"},
    {"excerpt": "(voir ) puis <a> </a>"},
    {"excerpt": "voir  ; toiture à refaire"},
    {"excerpt": "Ligne\n \tsuite \\ et "},
    {"excerpt": " , , "},
    {"excerpt": "Adjudication 12.500 € le 12.03.2027, art. L.322-5, M.Dupont, T.3, lot n.4, Vencheres, "},
    {"excerpt": "Vente aux enchères publiques, Petites Affiches, notaires, Cessions de l'Etat"},
    {"document_type": "pv_huissier", "excerpt": "Relevé sur licitor.com par Licitor"}]}
]$served$::jsonb, 'un texte de l''annonce perd adresses et noms de sites, pas ses montants, dates, articles ni mots courants');

select is(app_private.risks_without_listing_source($risks${"risk_type": "https://annonce.example"}$risks$::jsonb),
  $served$[]$served$::jsonb, 'une valeur qui n''est pas une liste devient vide');
select is(app_private.risks_without_listing_source($risks$null$risks$::jsonb),
  $served$[]$served$::jsonb, 'un null JSON devient vide');
select is(app_private.risks_without_listing_source(null), '[]'::jsonb, 'une vente sans point rend une liste vide');

select ok(
  (select bool_and(p.provolatile = 'i' and not p.prosecdef and p.proconfig = array['search_path=""']
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')
      and has_function_privilege('service_role', p.oid, 'EXECUTE')
      and not has_function_privilege('anon', p.oid, 'EXECUTE'))
     from pg_catalog.pg_proc p
    where p.oid in (
      'app_private.risks_without_listing_source(jsonb)'::regprocedure,
      'app_private.text_without_listing_source(text)'::regprocedure,
      'app_private.risk_proof_without_listing_source(jsonb)'::regprocedure)),
  'les trois fonctions sont immuables, security invoker, search_path vide, fermées à anon'
);
select ok(
  (select c.reloptions @> array['security_invoker=false', 'security_barrier=true'] from pg_catalog.pg_class c
    where c.oid = 'public.v_auction_sales_unlocked'::regclass)
  and has_table_privilege('authenticated', 'public.v_auction_sales_unlocked', 'SELECT')
  and not has_table_privilege('anon', 'public.v_auction_sales_unlocked', 'SELECT')
  and obj_description('public.v_auction_sales_unlocked'::regclass, 'pg_class') like 'SECURITY DEFINER by design%',
  'la vue garde ses options, ses droits et son commentaire'
);

-- Ce que lit chaque compte -------------------------------------------------------------------------
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select ('c9993000-0000-4000-8000-00000000000' || i)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'compte' || i || '@risks9993.example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from generate_series(1, 3) i;
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values
  ('c9993000-0000-4000-8000-000000000001', 'decouverte', 'active', null),
  ('c9993000-0000-4000-8000-000000000002', 'decouverte', 'active', null),
  ('c9993000-0000-4000-8000-000000000003', 'analyse', 'active', now() + interval '30 days');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, risk_notes, investment_score)
select ('c9993000-1000-4000-8000-00000000000' || i)::uuid, 'plateforme-privee-9993', 'https://annonce-privee.example/9993/' || i,
  'Vente 9993 ' || i, 'upcoming', '2099-01-01 12:00:00Z', 'NOTE-9993', 78
from generate_series(1, 2) i;
insert into public.auction_risks (source_url, risk_type, risk_label, severity, evidence, evidence_json, confidence, score_impact)
select 'https://annonce-privee.example/9993/' || i, risk.type, risk.label, risk.severity, risk.evidence, risk.proof, 0.8, -risk.severity
from generate_series(1, 2) i
cross join lateral (values
  ('hazard', 'amiante', 3, 'présence d''amiante',
    '{"document_type": "diagnostics_techniques", "document_url": "https://pieces.example/9993/ddt.pdf", "document_label": "DDT"}'::jsonb),
  ('works', 'travaux', 5, 'gros travaux', jsonb_build_object('document_type', 'source_listing', 'source_kind', 'pdf',
    'document_url', 'https://annonce-privee.example/9993/' || i, 'document_label', 'plateforme-privee-9993'))
) as risk(type, label, severity, evidence, proof);
insert into public.auction_risk_occurrences (
  source_url, risk_type, risk_label, document_url, document_label, document_type, page_number, excerpt, confidence, is_negated
)
values
  ('https://annonce-privee.example/9993/1', 'hazard', 'amiante', 'https://pieces.example/9993/ddt.pdf', 'DDT', 'diagnostics_techniques', 4,
   'présence d''amiante', 0.9, false),
  ('https://annonce-privee.example/9993/1', 'hazard', 'amiante', 'https://pieces.example/9993/ddt.pdf', 'DDT', 'diagnostics_techniques', 5,
   'CONSTAT-NIE-9993', 0.9, true),
  ('https://annonce-privee.example/9993/1', 'works', 'travaux', 'https://annonce-privee.example/9993/1', 'plateforme-privee-9993',
   'source_listing', null, 'gros travaux', 0.8, false);

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9993000-0000-4000-8000-000000000001';
select lives_ok($$select public.unlock_sale('c9993000-1000-4000-8000-000000000001')$$, 'le compte gratuit débloque une vente');

select is(
  (select jsonb_path_query_array(risks, '$[*].risk_label') from public.v_auction_sales_unlocked
    where id = 'c9993000-1000-4000-8000-000000000001'),
  '["travaux", "amiante"]'::jsonb,
  'la vente débloquée rend ses points, le plus grave d''abord'
);
select ok(
  (select to_jsonb(v)::text !~ 'annonce-privee\.example|plateforme-privee-9993|NOTE-9993|score_impact|CONSTAT-NIE-9993'
      and v.investment_score is null and v.score_factors = '[]'::jsonb
     from public.v_auction_sales_unlocked v where v.id = 'c9993000-1000-4000-8000-000000000001'),
  'la ligne entière ne porte ni la source de l''annonce, ni le score, ni les notes, ni un relevé écarté'
);
select ok(
  (select risks -> 0 ->> 'evidence' = 'gros travaux'
      and risks -> 0 -> 'occurrences' -> 0 ->> 'excerpt' = 'gros travaux'
      and not (risks -> 0 -> 'occurrences' -> 0 ? 'document_url')
      and risks -> 1 -> 'occurrences' -> 0 ->> 'document_url' = 'https://pieces.example/9993/ddt.pdf'
      and risks -> 1 -> 'evidence_json' ->> 'document_label' = 'DDT'
     from public.v_auction_sales_unlocked where id = 'c9993000-1000-4000-8000-000000000001'),
  'le constat de l''annonce reste sans adresse, la pièce garde la sienne'
);
select is(
  (select count(*) from public.v_auction_sales_unlocked where id = 'c9993000-1000-4000-8000-000000000002'),
  0::bigint, 'une vente non débloquée du même compte n''est pas dans la vue'
);
select ok(
  (select count(*) = 2 and bool_and(risks = '[]'::jsonb) from public.v_auction_sales_discovery where title like 'Vente 9993 %'),
  'la vue gratuite garde une liste vide, vente débloquée comprise'
);
select ok(
  (select count(*) = 2 and bool_and(risks = '[]'::jsonb) from public.v_auction_sales_discovery_search where title like 'Vente 9993 %'),
  'la recherche gratuite aussi'
);

set local "request.jwt.claim.sub" = 'c9993000-0000-4000-8000-000000000002';
select is(
  (select count(*) from public.v_auction_sales_unlocked where title like 'Vente 9993 %'),
  0::bigint, 'un autre compte ne lit pas la vente débloquée'
);

set local "request.jwt.claim.sub" = 'c9993000-0000-4000-8000-000000000003';
select is(
  (select app_private.risks_without_listing_source(risks) from public.v_auction_sales_app where id = 'c9993000-1000-4000-8000-000000000001'),
  (select jsonb_agg(jsonb_build_object('risk_type', risk_type, 'risk_label', risk_label, 'severity', severity, 'evidence', evidence,
      'confidence', confidence, 'evidence_json', evidence_json, 'occurrences', occurrences) order by severity desc)
    from (values
      ('works', 'travaux', 5, 'gros travaux', 0.8, '{"document_type": "source_listing", "source_kind": "pdf"}'::jsonb,
        (select risks -> 0 -> 'occurrences' from public.v_auction_sales_app where id = 'c9993000-1000-4000-8000-000000000001')
          #- '{0,document_url}' #- '{0,document_label}' #- '{0,detector}' #- '{0,detector_version}' #- '{0,score_impact}'),
      ('hazard', 'amiante', 3, 'présence d''amiante', 0.8,
        '{"document_type": "diagnostics_techniques", "document_url": "https://pieces.example/9993/ddt.pdf", "document_label": "DDT"}'::jsonb,
        (select risks -> 1 -> 'occurrences' from public.v_auction_sales_app where id = 'c9993000-1000-4000-8000-000000000001')
          #- '{0,detector}' #- '{0,detector_version}' #- '{0,score_impact}')
    ) as expected(risk_type, risk_label, severity, evidence, confidence, evidence_json, occurrences)),
  'les mêmes points que pour un abonné, sans la source ni la part du score'
);
select ok(
  (select risks::text ~ 'annonce-privee\.example' from public.v_auction_sales_app where id = 'c9993000-1000-4000-8000-000000000001'),
  'la vue de l''offre Analyse ne change pas'
);
reset role;

-- Déblocage de plus de 24 mois, puis rendu -----------------------------------------------------------
create temporary table unlock_9993 on commit drop as
select unlocked_at from public.user_sale_unlocks where user_id = 'c9993000-0000-4000-8000-000000000001';
update public.user_sale_unlocks set unlocked_at = now() - interval '25 months'
where user_id = 'c9993000-0000-4000-8000-000000000001';
set local role authenticated;
set local "request.jwt.claim.sub" = 'c9993000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.v_auction_sales_unlocked where title like 'Vente 9993 %'),
  0::bigint, 'un déblocage de plus de 24 mois ne rend plus la vente'
);
reset role;
update public.user_sale_unlocks set unlocked_at = (select unlocked_at from unlock_9993)
where user_id = 'c9993000-0000-4000-8000-000000000001';
select lives_ok(
  $$select app_private.release_sale_unlock((select id from public.user_sale_unlocks
      where user_id = 'c9993000-0000-4000-8000-000000000001'))$$,
  'le support rend le déblocage'
);
set local role authenticated;
select is(
  (select count(*) from public.v_auction_sales_unlocked where title like 'Vente 9993 %'),
  0::bigint, 'un déblocage rendu ne rend plus la vente'
);
reset role;

select * from finish();
rollback;
