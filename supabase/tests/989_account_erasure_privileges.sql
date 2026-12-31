-- Effacement d'un compte : ce que service_role doit pouvoir faire sur les tables que le code parcourt. Une table créée après
-- 20260527193000 ne lui donne que les droits accordés par sa migration : un droit oublié arrête l'effacement en cours de route.
-- Mêmes couples que src/lib/privacy-requests.ts, comparés par src/lib/privacy-erasure-tables.test.ts :
--   delete   : ERASURE_TABLES, supprimées une à une ;
--   cascade  : CASCADED_ACCOUNT_TABLES, supprimées avec le compte par leur clé ;
--   blocking : ERASURE_BLOCKING_REFERENCES, comptées avant toute suppression.
begin;

select plan(3);

create temporary table pgtap_989_path (role text, table_name text, column_name text) on commit drop;
insert into pgtap_989_path values
  ('delete', 'user_alerts', 'user_id'),
  ('delete', 'user_alert_matches', 'user_id'),
  ('delete', 'user_alert_notifications', 'user_id'),
  ('delete', 'user_favorites', 'user_id'),
  ('delete', 'user_followed_sale_snapshots', 'user_id'),
  ('delete', 'user_investor_profiles', 'user_id'),
  ('delete', 'account_product_events', 'user_id'),
  ('delete', 'sale_signal_feedback', 'user_id'),
  ('delete', 'sale_reminder_dispatches', 'user_id'),
  ('delete', 'weekly_digest_dispatches', 'user_id'),
  ('delete', 'sale_result_dispatches', 'user_id'),
  ('delete', 'launch_offer_end_notices', 'user_id'),
  ('delete', 'launch_offer_end_notice_optouts', 'user_id'),
  ('delete', 'onboarding_email_notices', 'user_id'),
  ('delete', 'onboarding_email_optouts', 'user_id'),
  ('delete', 'sale_completion_notices', 'user_id'),
  ('delete', 'sale_completion_email_optouts', 'user_id'),
  ('delete', 'user_watched_zones', 'user_id'),
  ('delete', 'user_sale_change_events', 'user_id'),
  ('delete', 'user_sale_watch_snapshots', 'user_id'),
  ('delete', 'user_sale_analysis_items', 'user_id'),
  ('delete', 'user_sale_analysis_sets', 'user_id'),
  ('delete', 'saved_property_reports', 'user_id'),
  ('delete', 'property_report_exports', 'user_id'),
  ('delete', 'sale_data_exports', 'user_id'),
  ('delete', 'sale_workspace_annotations', 'author_id'),
  ('delete', 'sale_workspace_collaborators', 'owner_id'),
  ('delete', 'sale_workspace_collaborators', 'invited_by'),
  ('delete', 'sale_workspace_collaborators', 'collaborator_user_id'),
  ('delete', 'sale_workspaces', 'user_id'),
  ('delete', 'lawyer_referral_requests', 'requester_id'),
  ('delete', 'data_refresh_requests', 'user_id'),
  ('delete', 'feature_usage_events', 'user_id'),
  ('delete', 'user_notification_preferences', 'user_id'),
  ('delete', 'offer_opening_notifications', 'user_id'),
  ('delete', 'email_send_log', 'user_id'),
  ('delete', 'information_agent_messages', 'user_id'),
  ('delete', 'information_agent_missions', 'user_id'),
  ('delete', 'information_agent_case_subscribers', 'user_id'),
  ('delete', 'user_subscriptions', 'user_id'),
  ('cascade', 'user_sale_unlocks', 'user_id'),
  ('cascade', 'listing_publication_requests', 'requester_id'),
  ('cascade', 'user_profiles', 'user_id'),
  ('blocking', 'information_agent_cases', 'created_by'),
  ('blocking', 'outcome_claim_eligibility_decisions', 'reviewer_user_id'),
  ('blocking', 'adjudication_price_statistics_build_reviews', 'reviewer_id');

-- Colonne absente : attnum nul, donc couple rendu par chaque essai.
create temporary view pgtap_989_columns as
select path.*, attribute.attrelid, attribute.attnum
  from pgtap_989_path path
  left join pg_attribute attribute
    on attribute.attrelid = to_regclass('public.' || path.table_name)
   and attribute.attname = path.column_name
   and attribute.attnum > 0
   and not attribute.attisdropped;

select is(
  (
    select coalesce(array_agg(table_name || '.' || column_name order by table_name, column_name), array[]::text[])
      from pgtap_989_columns
     where role = 'delete'
       -- La colonne filtre la suppression : il faut aussi la lire.
       and (has_table_privilege('service_role', attrelid, 'delete')
            and has_column_privilege('service_role', attrelid, attnum, 'select')) is not true
  ),
  array[]::text[],
  'service_role can delete from every table the erasure deletes directly, by an existing column'
);

select is(
  (
    select coalesce(array_agg(table_name || '.' || column_name order by table_name, column_name), array[]::text[])
      from pgtap_989_columns path
     where role = 'blocking'
       -- Le compte se fait sur created_at, filtré par la colonne du couple.
       and (has_column_privilege('service_role', attrelid, attnum, 'select')
            and exists (
              select 1 from pg_attribute counted
               where counted.attrelid = path.attrelid and counted.attname = 'created_at' and not counted.attisdropped
                 and has_column_privilege('service_role', counted.attrelid, counted.attnum, 'select')
            )) is not true
  ),
  array[]::text[],
  'service_role can count the rows that hold the account (created_at), by an existing column'
);

select is(
  (
    select coalesce(array_agg(table_name || '.' || column_name order by table_name, column_name), array[]::text[])
      from pgtap_989_columns path
     where role = 'cascade'
       and not exists (
         select 1 from pg_constraint foreign_key
          where foreign_key.contype = 'f'
            and foreign_key.conrelid = path.attrelid
            and foreign_key.conkey = array[path.attnum]
            and foreign_key.confrelid = 'auth.users'::regclass
            and foreign_key.confdeltype = 'c'
       )
  ),
  array[]::text[],
  'every table left to the cascade is deleted with the account by its key to auth.users'
);

select * from finish();
rollback;
