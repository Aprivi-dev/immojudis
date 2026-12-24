-- Lecture des jetons des lectures par IA (migration 20270103210000) : droits, fenêtre des 30 jours complets de Paris,
-- une ligne par jour, opération et modèle, sans le nombre d'appels.
begin;

select plan(5);

delete from public.dossier_ai_token_usage_daily;

select ok(
  has_function_privilege('service_role', 'public.admin_pilotage_dossier_ai_tokens(timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.admin_pilotage_dossier_ai_tokens(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.admin_pilotage_dossier_ai_tokens(timestamptz)', 'execute'),
  'the reading is for the service role only'
);
select ok(
  (
    select procedure_row.prosecdef and procedure_row.proconfig = array['search_path=""']
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid = 'public.admin_pilotage_dossier_ai_tokens(timestamptz)'::regprocedure
  ),
  'it is security definer with an empty search_path'
);

-- p_now = 31/07/2020 22:30 UTC, déjà le 01/08 à Paris : la fenêtre va du 02/07 au 31/07 compris.
insert into public.dossier_ai_token_usage_daily
  (day, operation, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
values
  ('2020-07-01', 'listing_gaps', 'model-a', 1, 90, 90, 90, 90),
  ('2020-07-02', 'listing_gaps', 'model-a', 1, 1, 2, 3, 4),
  ('2020-07-31', 'listing_gaps', 'model-a', 2, 5, 6, 7, 8),
  ('2020-07-31', 'dossier_question', 'model-b', 3, 3000000000, 10, 11, 12),
  ('2020-07-31', 'dossier_question', 'model-a', 1, 13, 14, 15, 16),
  ('2020-08-01', 'listing_gaps', 'model-a', 1, 90, 90, 90, 90);

set local role service_role;
select is(
  public.admin_pilotage_dossier_ai_tokens('2020-07-31T22:30:00Z'),
  '{"last_30_days": [
     {"day": "2020-07-31", "operation": "dossier_question", "model": "model-a",
      "input_tokens": 13, "output_tokens": 14, "cache_read_tokens": 15, "cache_write_tokens": 16},
     {"day": "2020-07-31", "operation": "dossier_question", "model": "model-b",
      "input_tokens": 3000000000, "output_tokens": 10, "cache_read_tokens": 11, "cache_write_tokens": 12},
     {"day": "2020-07-31", "operation": "listing_gaps", "model": "model-a",
      "input_tokens": 5, "output_tokens": 6, "cache_read_tokens": 7, "cache_write_tokens": 8},
     {"day": "2020-07-02", "operation": "listing_gaps", "model": "model-a",
      "input_tokens": 1, "output_tokens": 2, "cache_read_tokens": 3, "cache_write_tokens": 4}
   ]}'::jsonb,
  'the 30 full Paris days before today, latest first, one row per day, operation and model, without the calls'
);
select is(
  public.admin_pilotage_dossier_ai_tokens('2000-01-01T00:00:00Z'),
  '{"last_30_days": []}'::jsonb,
  'a window without any usage is an empty list'
);
reset role;
select is(
  public.admin_pilotage_dossier_ai_tokens(null),
  '{"last_30_days": []}'::jsonb,
  'a null date reads the window as of now'
);

select * from finish();
rollback;
