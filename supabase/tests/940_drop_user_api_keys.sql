-- 20261219100000 : retrait de l'API destinée à des tiers, suppression de la table des clés d'API.
--   * la table public.user_api_keys n'existe plus ;
--   * app_private.enforce_finite_resource_quota() ne nomme plus la table et reste attachée aux trois
--     déclencheurs de quota qu'elle sert encore (comparaisons, biens d'une comparaison, collaborateurs).
-- Le comportement du quota, après la redéfinition, est vérifié par 250 (comparaisons d'un compte gratuit) et,
-- pour les collaborateurs, ci-dessous. Les gardes de la migration (refus s'il reste une clé active, refus d'une
-- fonction de quota modifiée à la main) ne se rejouent pas ici, où la table est déjà supprimée : l'étape de CI
-- `npm run test:db-api-keys-drop` (scripts/test-drop-user-api-keys-guard.mjs) les exerce sur la base locale.
begin;

select plan(7);

select hasnt_table('public', 'user_api_keys', 'the API keys table is dropped');

select ok(
  position(
    'user_api_keys' in pg_catalog.pg_get_functiondef(
      'app_private.enforce_finite_resource_quota()'::regprocedure
    )
  ) = 0,
  'the finite resource quota no longer names the dropped table'
);

select is(
  (
    select array_agg(trigger.tgname::text order by trigger.tgname)
    from pg_catalog.pg_trigger trigger
    where trigger.tgfoid = 'app_private.enforce_finite_resource_quota()'::regprocedure
      and not trigger.tgisinternal
  ),
  array[
    'enforce_sale_workspace_collaborators_quota',
    'enforce_user_sale_analysis_items_quota',
    'enforce_user_sale_analysis_sets_quota'
  ],
  'the quota function still guards comparisons, their items and collaborators'
);

select is(
  (
    select p.proconfig
    from pg_catalog.pg_proc p
    where p.oid = 'app_private.enforce_finite_resource_quota()'::regprocedure
      and p.prosecdef
  ),
  array['search_path=""'],
  'the redefined quota function stays security definer with an empty search_path'
);

-- La fonction s'exécute encore pour les collaborateurs : son premier contrôle (propriétaire requis) précède les
-- contraintes de la table. La branche « Analyse access is required. » ne s'atteint pas ici : la fonction en
-- exempte la session `postgres`, celle des tests pgTAP, quel que soit le rôle courant.
select throws_ok(
  $$insert into public.sale_workspace_collaborators (owner_id) values (null)$$,
  '23514',
  'Quota owner is required.',
  'the redefined quota function still runs for workspace collaborators'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'app_private.enforce_finite_resource_quota()',
    'EXECUTE'
  ),
  'the redefined quota function stays out of reach of signed-in browsers'
);

select ok(
  not has_function_privilege('anon', 'app_private.enforce_finite_resource_quota()', 'EXECUTE'),
  'the redefined quota function stays out of reach of anonymous browsers'
);

select * from finish();

rollback;
