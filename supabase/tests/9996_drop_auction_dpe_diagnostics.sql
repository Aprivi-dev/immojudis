-- Ancien rapprochement DPE supprimé (20270105002400) : ni table, ni fonction ou vue qui la cite encore.
begin;
select plan(3);

select ok(to_regclass('public.auction_dpe_diagnostics') is null, 'l''ancienne table n''existe plus');
select is_empty(
  $$select n.nspname || '.' || p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'app_private') and p.prosrc like '%auction_dpe_diagnostics%'$$,
  'aucune fonction ne la cite'
);
select ok(
  to_regclass('public.auction_sale_dpe') is not null and to_regclass('public.auction_sale_dpe_matches') is not null,
  'la table et la vue qui la remplacent restent'
);

select * from finish();
rollback;
