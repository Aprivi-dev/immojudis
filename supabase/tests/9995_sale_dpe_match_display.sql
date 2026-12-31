-- Classe énergie des pièces et DPE de l'ADEME sur la fiche (20270105002101) : seulement pour un compte qui reçoit les données complètes de la vente.
begin;
update app_private.launch_offer set active = false where singleton;
select plan(6);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, raw_payload)
values ('c9995000-1000-4000-8000-000000000001', 'source-9995', 'https://annonce.example/9995/1', 'Vente 9995', 'upcoming',
  '2099-01-01 12:00:00Z', '{"pdf_energy_diagnostics": {"dpe_class": "D"}}');
insert into public.auction_sale_dpe (
  sale_id, rule_version, input_key, outcome, next_check_at, diagnostic_number, established_at, valid_until, dpe_class,
  surface_m2, property_type, confidence, dataset_updated_on
)
values ('c9995000-1000-4000-8000-000000000001', 'dpe-2', 'cle', 'matched', now() + interval '90 days', 'DPE-1', '2025-05-10',
  '2099-05-09', 'E', 82.4, 'maison', 0.9, '2026-12-14');
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
values ('c9995000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'compte@dpe9995.example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);

select ok(
  not has_function_privilege('anon', 'public.get_sale_dpe(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.get_sale_dpe(uuid)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.get_sale_dpe(uuid)', 'EXECUTE'),
  'un visiteur ne lit pas le DPE rapproché'
);

select set_config('request.jwt.claims',
  '{"sub": "c9995000-0000-4000-8000-000000000001", "role": "authenticated"}', true);
set local role authenticated;
select is_empty(
  $$select * from public.get_sale_dpe('c9995000-1000-4000-8000-000000000001')$$,
  'un compte gratuit ne le lit pas sur une vente non débloquée'
);
reset role;
insert into public.user_sale_unlocks (user_id, sale_id)
values ('c9995000-0000-4000-8000-000000000001', 'c9995000-1000-4000-8000-000000000001');
set local role authenticated;
select results_eq(
  $$select pieces_dpe_class, dpe_class, established_at, surface_m2, address_number, dataset_updated_on
    from public.get_sale_dpe('c9995000-1000-4000-8000-000000000001')$$,
  $$values ('D'::text, 'E'::text, date '2025-05-10', 82.4::numeric, null::text, date '2026-12-14')$$,
  'il le lit sur une vente débloquée'
);
select throws_ok(
  $$select * from public.auction_sale_dpe_matches$$, '42501', null, 'la vue du serveur lui reste fermée'
);
reset role;

delete from public.auction_sale_dpe where sale_id = 'c9995000-1000-4000-8000-000000000001';
set local role authenticated;
select results_eq(
  $$select pieces_dpe_class, dpe_class from public.get_sale_dpe('c9995000-1000-4000-8000-000000000001')$$,
  $$values ('D'::text, null::text)$$,
  'la classe d''une pièce est rendue sans aucun DPE de l''ADEME'
);
reset role;
update public.auction_sales set raw_payload = '{"pdf_energy_diagnostics": {"dpe_class": "vierge"}}'
where id = 'c9995000-1000-4000-8000-000000000001';
set local role authenticated;
select is_empty(
  $$select * from public.get_sale_dpe('c9995000-1000-4000-8000-000000000001')$$,
  'rien à dire : aucune ligne'
);
reset role;

select * from finish();
rollback;
