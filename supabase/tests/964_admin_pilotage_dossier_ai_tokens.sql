-- Lecture des jetons des lectures par IA (migration 20270103210000) : droits, fenêtre des 30 jours complets de Paris,
-- un cumul par opération et modèle, lignes de moins de p_mask_below appels masquées sans aucun jeton.
begin;

select plan(7);

delete from public.dossier_ai_token_usage_daily;

select ok(
  has_function_privilege('service_role', 'public.admin_pilotage_dossier_ai_tokens(integer, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.admin_pilotage_dossier_ai_tokens(integer, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.admin_pilotage_dossier_ai_tokens(integer, timestamptz)', 'execute'),
  'the reading is for the service role only'
);
select ok(
  (
    select procedure_row.prosecdef and procedure_row.proconfig = array['search_path=""']
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid = 'public.admin_pilotage_dossier_ai_tokens(integer, timestamptz)'::regprocedure
  ),
  'it is security definer with an empty search_path'
);

-- p_now = 31/07/2020 22:30 UTC, déjà le 01/08 à Paris : la fenêtre va du 02/07 au 31/07 compris.
-- dossier_question / model-a : 4 appels dans la fenêtre, le 5e est du jour même. listing_gaps / model-a : 5 appels en
-- deux jours, dont aucun n'atteint 5 seul.
insert into public.dossier_ai_token_usage_daily
  (day, operation, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
values
  ('2020-07-01', 'listing_gaps', 'model-a', 9, 90, 90, 90, 90),
  ('2020-07-02', 'listing_gaps', 'model-a', 1, 1, 2, 3, 4),
  ('2020-07-31', 'listing_gaps', 'model-a', 4, 5, 6, 7, 8),
  ('2020-07-31', 'dossier_question', 'model-b', 6, 3000000000, 10, 11, 12),
  ('2020-07-30', 'dossier_question', 'model-a', 1, 13, 14, 15, 16),
  ('2020-07-31', 'dossier_question', 'model-a', 3, 13, 14, 15, 16),
  ('2020-08-01', 'dossier_question', 'model-a', 1, 90, 90, 90, 90),
  ('2020-08-01', 'listing_gaps', 'model-a', 9, 90, 90, 90, 90);

set local role service_role;
select is(
  public.admin_pilotage_dossier_ai_tokens(5, '2020-07-31T22:30:00Z'),
  '{"last_30_days": [
     {"operation": "dossier_question", "model": "model-a", "masked": true},
     {"operation": "dossier_question", "model": "model-b", "masked": false,
      "input_tokens": 3000000000, "output_tokens": 10, "cache_read_tokens": 11, "cache_write_tokens": 12},
     {"operation": "listing_gaps", "model": "model-a", "masked": false,
      "input_tokens": 6, "output_tokens": 8, "cache_read_tokens": 10, "cache_write_tokens": 12}
   ]}'::jsonb,
  'one sum per operation and model over the 30 full Paris days; 4 calls are masked without any token, 5 are not'
);
select is(
  jsonb_path_query_array(
    public.admin_pilotage_dossier_ai_tokens(7, '2020-07-31T22:30:00Z'), '$.last_30_days[*].masked'
  ),
  '[true, true, true]'::jsonb,
  'the threshold is the one received'
);
select is(
  public.admin_pilotage_dossier_ai_tokens(null, '2020-07-31T22:30:00Z'),
  '{"last_30_days": [
     {"operation": "dossier_question", "model": "model-a", "masked": true},
     {"operation": "dossier_question", "model": "model-b", "masked": true},
     {"operation": "listing_gaps", "model": "model-a", "masked": true}
   ]}'::jsonb,
  'a null threshold masks every row'
);
select is(
  public.admin_pilotage_dossier_ai_tokens(5, '2000-01-01T00:00:00Z'),
  '{"last_30_days": []}'::jsonb,
  'a window without any usage is an empty list'
);
reset role;
select is(
  public.admin_pilotage_dossier_ai_tokens(5, null),
  '{"last_30_days": []}'::jsonb,
  'a null date reads the window as of now'
);

select * from finish();
rollback;
