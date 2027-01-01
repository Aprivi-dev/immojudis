begin;

set local lock_timeout = '2s';

-- Dossier du terrain d'une vente (« La parcelle », « PLU et risques ») : une ligne par vente, le dernier dossier lu dans les
-- sources officielles, allégé, et le résumé affiché sur la fiche. Un dossier demande une centaine d'appels : il est gardé
-- au lieu d'être refait à chaque ouverture.
--
-- Table réservée au serveur : aucune vue ni fonction ne l'expose, et le contrôle des droits reste dans les deux routes qui la
-- lisent (src/app/api/v1/sales/[id]/land-report et land-summary). Ni adresse ni réponse brute : l'adresse, le point et les
-- références cherchés n'y figurent que par une empreinte, et le dossier garde la parcelle, son contour et les constats publics.
--
-- La ligne part avec la vente (on delete cascade). Écritures : src/lib/land-report-store.server.ts seulement.
--
-- Verrous : création d'une table ; sa clé étrangère bloque un instant les écritures sur auction_sales, pas les lectures.
-- Si une transaction longue du pipeline fait dépasser lock_timeout, rien n'est appliqué : relancer.
-- ORDRE : avant le code, qui tolère une table absente (le dossier est alors calculé à chaque ouverture).
-- RETOUR ARRIÈRE : remettre le code précédent, puis drop table if exists public.auction_sale_land_reports;
--   delete from public.cron_lease where name = 'sale-land-reports';

create table if not exists public.auction_sale_land_reports (
  sale_id uuid primary key references public.auction_sales (id) on delete cascade,
  input_key text not null check (input_key ~ '^[0-9a-f]{32}$'),
  report_version text not null,
  report jsonb check (octet_length(report::text) <= 1500000),
  summary_key text check (summary_key ~ '^[0-9a-f]{32}$'),
  summary jsonb check (octet_length(summary::text) <= 300000),
  planning_ok boolean not null default false,
  risks_ok boolean not null default false,
  computed_at timestamptz,
  attempted_at timestamptz not null default now(),
  sale_read_at timestamptz not null default now(),
  next_check_at timestamptz not null,
  failure_count smallint not null default 0 check (failure_count between 0 and 100),
  last_failure text check (last_failure ~ '^[a-z0-9_]{1,40}$'),
  constraint auction_sale_land_reports_complete_report check (
    (report is null and computed_at is null and summary is null and summary_key is null)
    or (report is not null and computed_at is not null and summary is not null and summary_key is not null)
  )
);

comment on table public.auction_sale_land_reports is
  'Dernier dossier du terrain d''une vente (cadastre, urbanisme, risques publics), allégé, et son résumé. Réservé au serveur : les droits sont contrôlés par les routes.';
comment on column public.auction_sale_land_reports.input_key is
  'Empreinte de l''adresse, du point, de sa précision et des références cadastrales cherchés : différente, le dossier gardé n''est plus montré.';
comment on column public.auction_sale_land_reports.summary_key is
  'Empreinte de ce que l''annonce apporte au résumé et de la version de ses textes : différente, le résumé est refait sans appel extérieur.';
comment on column public.auction_sale_land_reports.planning_ok is
  'Cadastre et urbanisme lus sans panne. Faux : la partie manquante est dite « non vérifiée ».';
comment on column public.auction_sale_land_reports.risks_ok is
  'Risques lus sans panne. Faux : ils sont dits « non vérifiés ».';
comment on column public.auction_sale_land_reports.computed_at is
  'Date de la partie la plus ancienne du dossier gardé.';
comment on column public.auction_sale_land_reports.attempted_at is
  'Dernière interrogation des sources, réussie ou non : compte dans le plafond quotidien de la préparation.';
comment on column public.auction_sale_land_reports.sale_read_at is
  'updated_at de la vente quand elle a été comparée à input_key : plus récent dans auction_sales, elle est à relire.';
comment on column public.auction_sale_land_reports.last_failure is
  'Code de ce qui manquait à la dernière lecture (planning_unavailable, rules_unavailable, risks_unavailable, too_large), not_prepared : préparation en échec, reportée, ou withheld : vente exclue, dossier vidé.';

alter table public.auction_sale_land_reports enable row level security;
-- Ni suppression ni vidage pour le serveur : la ligne part avec la vente.
revoke all on table public.auction_sale_land_reports from public, anon, authenticated, service_role;
grant select, insert, update on table public.auction_sale_land_reports to service_role;

drop policy if exists auction_sale_land_reports_service_role on public.auction_sale_land_reports;
create policy auction_sale_land_reports_service_role
  on public.auction_sale_land_reports
  for all to service_role
  using (true)
  with check (true);

-- Bail de la préparation des dossiers (claim_cron_lease) : une seule passe à la fois.
insert into public.cron_lease (name) values ('sale-land-reports') on conflict (name) do nothing;

notify pgrst, 'reload schema';

commit;
