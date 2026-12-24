-- RATTRAPAGE MANUEL DE DONNÉES, PAS UNE MIGRATION DE SCHÉMA. Mode d'emploi : supabase/repairs/README.md.
--
-- NON APPLIQUÉ : à relire, puis à lancer avec psql (13 ou plus), de préférence hors collecte, APRÈS la migration
-- 20270104100000_disputed_sale_dates_retention.sql :
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/repairs/20270104100100_close_past_disputed_sales.sql
--       -> COMPTAGE SEULEMENT (défaut) : aucune écriture, la transaction est annulée.
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v apply=1 -f supabase/repairs/20270104100100_close_past_disputed_sales.sql
--       -> APPLICATION, dans une seule transaction.
--
-- Ou depuis GitHub Actions, sur main : .github/workflows/run-data-repair.yml (« Run a data repair »). Son journal est public : ce fichier
-- n'affiche que des nombres et des noms de source, jamais un identifiant ni un texte de vente ; pour les déblocages payés,
-- seulement « aucun » ou « au moins un ».
--
-- QUAND : hors collecte, aussitôt après la migration (une vente concernée que la collecte réécrit est close sans comptage).
--
-- Ce qu'il fait : il écrit l'échéance de garde (retention_deadline) des ventes à venir ou de statut inconnu dont les
-- sources donnent des dates différentes, quand la plus tardive est passée depuis plus de 30 jours. Il ne supprime rien et ne
-- change pas leur statut, MAIS LA SUITE EST AUTOMATIQUE ET DÉFINITIVE : la tâche de statut de la collecte
-- (public.mark_elapsed_auction_sales) les passe à « past », puis la purge planifiée (sale-retention, toutes les 5 minutes)
-- les supprime. Ce qui part avec une vente purgée, comme pour toute vente passée : favori (un instantané le remplace, sauf
-- si la vente est en quarantaine), espace de travail, rapport enregistré, élément d'analyse, correspondances d'alerte,
-- demande d'avocat, mission de l'agent d'information. Un déblocage reste, détaché de la vente.
--
-- EMAIL AUX COMPTES : un compte qui a la vente en favori peut recevoir l'email « résultat inconnu » après la purge
-- (src/lib/sale-results.ts, à partir de l'instantané de la vente), pour une vente passée depuis plus d'un mois. Regarder
-- avec_favori avant d'appliquer.
--
-- ALERTE POSSIBLE : entre le passage à « past » et la purge, l'alerte retention.sale.overdue peut s'ouvrir quelques minutes.
-- Elle se referme avec la purge.
--
-- Ne sont pas touchées : une vente sans échéance (une date absente ou illisible, une vente reportée) et une vente dont la
-- plus tardive des dates est à venir ou passée depuis moins de 30 jours. Ces dernières attendent : leur échéance s'écrit
-- quand la collecte réécrit la ligne, ou à un prochain lancement de ce fichier.
--
-- GARDE-FOU : l'application refuse d'écrire au-delà de 60 ventes. Un tel total ne ressemble plus à un reliquat.
--
-- Verrous : l'application prend SHARE ROW EXCLUSIVE sur auction_sales, le temps d'écrire ces quelques lignes. Si elle ne
-- l'obtient pas en 5 s (collecte en cours), le fichier échoue sans rien écrire : le relancer. Les déclencheurs ordinaires
-- sont suspendus et updated_at ne bouge pas : ni journal, ni relecture, ni alerte.
--
-- Idempotent : une seconde application ne trouve plus rien. Pas de sauvegarde : l'échéance d'origine est nulle.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
-- Le comptage lit raw_payload : la limite par défaut de la base peut être trop courte.
set local statement_timeout = '5min';

do $guard$
begin
  if pg_catalog.to_regprocedure('app_private.latest_disputed_date(jsonb)') is null then
    raise exception 'Appliquer d''abord la migration 20270104100000.';
  end if;
end;
$guard$;

create temporary table disputed_sales on commit drop as
select sale.id,
       coalesce(sale.source_name, '?') as source_name,
       -- La plus tardive des dates : la garde court 24 heures après elle et la marge.
       app_private.sale_retention_deadline(
         sale.sale_date, sale.status, sale.sale_procedure, sale.raw_payload
       ) - interval '24 hours' - app_private.unknown_end_margin() as latest_date
  from public.auction_sales sale
 where sale.status in ('active', 'upcoming', 'unknown')
   and sale.retention_deadline is null
   and jsonb_path_exists(sale.raw_payload, '$.source_conflicts[*] ? (@.field == "sale_date")');

create temporary table disputed_sales_to_close on commit drop as
select id, source_name from disputed_sales where latest_date <= now() - app_private.unknown_end_margin();

select (select count(*) from disputed_sales_to_close) as ventes_a_clore,
       count(*) filter (
         where latest_date <= now() and latest_date > now() - app_private.unknown_end_margin()
       ) as echues_de_moins_de_30_jours,
       count(*) filter (where latest_date > now()) as pas_encore_passees,
       count(*) filter (where latest_date is null) as gardees_sans_echeance
  from disputed_sales;

select source_name, count(*) as ventes_a_clore
  from disputed_sales_to_close
 group by source_name
 order by ventes_a_clore desc, source_name;

-- Ancienneté de la date la plus tardive, pour toutes les ventes échues.
select count(*) filter (where latest_date > now() - interval '168 hours') as moins_de_7_jours,
       count(*) filter (
         where latest_date <= now() - interval '168 hours' and latest_date > now() - app_private.unknown_end_margin()
       ) as de_7_a_30_jours,
       count(*) filter (where latest_date <= now() - app_private.unknown_end_margin()) as plus_de_30_jours
  from disputed_sales
 where latest_date <= now();

-- Ventes à clore auxquelles un compte est attaché.
select count(*) filter (where exists (
         select 1 from public.user_favorites favorite where favorite.sale_id = closing.id
       )) as avec_favori,
       count(*) filter (where exists (
         select 1 from public.sale_workspaces workspace
          where workspace.sale_id = closing.id and workspace.tracking_status <> 'archived'
       )) as avec_suivi,
       count(*) filter (where exists (
         select 1 from public.user_alert_matches matched
          where matched.sale_id = closing.id and matched.matched_at > now() - interval '30 days'
       )) as avec_alerte_de_moins_de_30_jours,
       count(*) filter (where exists (
         select 1 from public.saved_property_reports report where report.sale_id = closing.id
       )) as avec_rapport_enregistre,
       count(*) filter (where exists (
         select 1 from public.user_sale_analysis_items item where item.sale_id = closing.id
       )) as avec_element_d_analyse,
       count(*) filter (where exists (
         select 1 from public.lawyer_referral_requests request where request.sale_id = closing.id
       )) as avec_demande_d_avocat,
       count(*) filter (where exists (
         select 1 from public.information_agent_missions mission where mission.sale_id = closing.id
       )) as avec_mission_de_l_agent
  from disputed_sales_to_close closing;

select case when exists (
         select 1
           from disputed_sales_to_close closing
           join public.user_sale_unlocks unlocked on unlocked.sale_id = closing.id
          where unlocked.source <> 'free'
       ) then 'au moins un' else 'aucun' end as deblocage_paye;

\if :apply
  do $close$
  declare
    c_max_sales constant integer := 60;
    v_total integer := (select count(*) from disputed_sales_to_close);
    v_suspended name[];
  begin
    if v_total > c_max_sales then
      raise exception 'Trop de ventes à clore (%, maximum %) : rien n''est écrit.', v_total, c_max_sales;
    end if;
    if v_total > 0 then
      v_suspended := app_private.suspend_ordinary_sale_triggers();
      -- La règle est relue sur la ligne verrouillée : une écriture arrivée depuis le comptage garde le dernier mot.
      update public.auction_sales sale
         set retention_deadline = app_private.sale_retention_deadline(
               sale.sale_date, sale.status, sale.sale_procedure, sale.raw_payload
             ),
             retention_deadline_materialized = true
        from disputed_sales_to_close closing
       where sale.id = closing.id
         and sale.status in ('active', 'upcoming', 'unknown')
         and app_private.sale_retention_deadline(
               sale.sale_date, sale.status, sale.sale_procedure, sale.raw_payload
             ) <= now() + interval '24 hours';
      perform app_private.resume_ordinary_sale_triggers(v_suspended);
    end if;
  end;
  $close$;

  -- Échec fermé : rien n'est validé si un déclencheur du registre des pièces n'est plus en mode « always ».
  select app_private.assert_fact_registry_triggers();
  commit;
  \echo Application terminee : la prochaine collecte passera ces ventes en « past », puis la purge les supprimera.
\else
  rollback;
  \echo Comptage seulement : relancer avec -v apply=1 pour appliquer.
\endif

-- RETOUR ARRIÈRE : seulement tant qu'une vente est encore en base. Rejouer le bloc « close » en remettant retention_deadline
-- à null, avant la prochaine collecte. Une fois la vente « past », la purge suivante la supprime dans les 5 minutes :
-- une vente purgée ne revient pas.
