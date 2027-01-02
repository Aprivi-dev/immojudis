import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  checkFactRegistryInvariants,
  factRegistryInvariantNames,
  functionDefinitions,
} from "./check-security-invariants-fact-registry.mjs";
import { maskSqlStrings, stripSqlComments } from "./check-security-invariants-sql.mjs";
import { viewOpeningFailures } from "./check-security-invariants-views.mjs";

// Lectures partagées des arborescences de code (src/, pipeline) : chacune n'est parcourue qu'une fois et ses
// fichiers de code sont lus en parallèle (par lots) au premier parcours, puis servis depuis le cache. Plusieurs
// invariants lisent tout src/ ; les lire un par un, trois fois de suite, rendait le script lent. Le contenu
// rendu est exactement celui de readFile, et une lecture en échec échoue au même endroit qu'avant.
const SOURCE_FILE_PATTERN = /\.(?:ts|tsx|mjs|cjs|js|py)$/;
const PREFETCH_BATCH = 64;
const sourceTextCache = new Map();
const sourceTreeCache = new Map();
function readSourceText(url) {
  const key = String(url);
  if (!sourceTextCache.has(key)) sourceTextCache.set(key, readFile(url, "utf8"));
  return sourceTextCache.get(key);
}
function readSourceTree(url) {
  const key = String(url);
  if (!sourceTreeCache.has(key)) {
    sourceTreeCache.set(
      key,
      (async () => {
        const entries = await readdir(url, { recursive: true });
        const files = entries.map(String).filter((name) => SOURCE_FILE_PATTERN.test(name));
        for (let index = 0; index < files.length; index += PREFETCH_BATCH) {
          // Une erreur de lecture reste dans le cache et ressort quand l'invariant lit ce fichier.
          await Promise.all(
            files
              .slice(index, index + PREFETCH_BATCH)
              .map((name) => readSourceText(new URL(name, url)).catch(() => undefined)),
          );
        }
        return entries;
      })(),
    );
  }
  return sourceTreeCache.get(key);
}

// Code TypeScript ou JavaScript sans ses commentaires `/* … */` ni `// …`, fins de ligne comprises (le `//`
// d'une URL, précédé de « : », est gardé).
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

// Fichiers de code de src/ hors tests (.ts, .tsx, .js, .jsx, .mjs, .cjs) : chemin (`src/…`) et code sans
// commentaires. Lu une fois, pour chaque invariant qui tient une liste de fichiers admis.
let srcCodeFilesRead;
function srcCodeFiles() {
  srcCodeFilesRead ??= (async () => {
    const files = [];
    for (const entry of await readSourceTree(new URL("../src/", import.meta.url))) {
      const name = String(entry);
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(name) || /\.test\.[cm]?[jt]sx?$/.test(name))
        continue;
      const path = `src/${name}`;
      files.push({
        path,
        code: stripComments(await readSourceText(new URL(`../${path}`, import.meta.url))),
      });
    }
    return files;
  })();
  return srcCodeFilesRead;
}

const pipelineSchemaUrl = new URL("../services/data-pipeline/sql/schema.sql", import.meta.url);
const schema = await readFile(pipelineSchemaUrl, "utf8");
const outcomeMigrationUrl = new URL(
  "../supabase/migrations/20260730105842_outcome_graph_foundation.sql",
  import.meta.url,
);
const outcomeRouteUrl = new URL(
  "../src/app/api/v1/sales/[id]/outcome-graph/route.ts",
  import.meta.url,
);
const outcomeRepositoryUrl = new URL("../src/lib/outcome-graph-repository.ts", import.meta.url);
const outcomeIngestionMigrationUrl = new URL(
  "../supabase/migrations/20260730141957_outcome_source_ingestion.sql",
  import.meta.url,
);
const outcomeEvaluationMigrationUrl = new URL(
  "../supabase/migrations/20260801133817_outcome_evaluation_gate.sql",
  import.meta.url,
);
const competentCourtMigrationUrl = new URL(
  "../supabase/migrations/20260817103041_competent_court_reconciliation.sql",
  import.meta.url,
);
const [
  outcomeMigration,
  outcomeRoute,
  outcomeRepository,
  outcomeIngestionMigration,
  outcomeEvaluationMigration,
  competentCourtMigration,
] = await Promise.all([
  readFile(outcomeMigrationUrl, "utf8"),
  readFile(outcomeRouteUrl, "utf8"),
  readFile(outcomeRepositoryUrl, "utf8"),
  readFile(outcomeIngestionMigrationUrl, "utf8"),
  readFile(outcomeEvaluationMigrationUrl, "utf8"),
  readFile(competentCourtMigrationUrl, "utf8"),
]);

const failures = [];
for (const relation of [
  "auction_sales",
  "properties",
  "judicial_sales",
  "auction_features",
  "auction_surfaces",
  "auction_risks",
  "auction_documents",
  "auction_risk_occurrences",
  "auction_score_factors",
  "auction_scoring_versions",
  "auction_sales_app_read",
]) {
  const permissivePolicy = new RegExp(
    `create\\s+policy\\s+${relation}_authenticated_read[\\s\\S]{0,240}?using\\s*\\(true\\)`,
    "i",
  );
  if (permissivePolicy.test(schema)) {
    failures.push(`pipeline bootstrap contains a permissive policy for ${relation}`);
  }
}

for (const relation of [
  "outcome_addresses",
  "outcome_courts",
  "data_sources",
  "raw_artifacts",
  "auction_cases",
  "auction_lots",
  "auction_rounds",
  "auction_events",
  "auction_outcomes",
  "auction_outcome_evidence",
  "evidence_reviews",
  "auction_feature_snapshots",
  "cohort_definitions",
  "cohort_statistics",
  "model_versions",
  "auction_predictions",
]) {
  const enablesRls = new RegExp(
    `alter\\s+table\\s+public\\.${relation}\\s+enable\\s+row\\s+level\\s+security`,
    "i",
  );
  if (!enablesRls.test(outcomeMigration)) {
    failures.push(`Outcome Graph does not enable RLS on ${relation}`);
  }
}

const outcomeRelations = [
  "outcome_addresses",
  "outcome_courts",
  "data_sources",
  "raw_artifacts",
  "auction_cases",
  "auction_lots",
  "auction_rounds",
  "auction_events",
  "auction_outcomes",
  "auction_outcome_evidence",
  "evidence_reviews",
  "auction_feature_snapshots",
  "cohort_definitions",
  "cohort_statistics",
  "model_versions",
  "auction_predictions",
];
const outcomeStatements = outcomeMigration
  .split(";")
  .map((statement) => statement.trim())
  .filter(Boolean);
for (const relation of outcomeRelations) {
  const directClientGrant = outcomeStatements.some(
    (statement) =>
      /^grant\s/i.test(statement) &&
      new RegExp(`\\bpublic\\.${relation}\\b`, "i").test(statement) &&
      /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
  );
  if (directClientGrant) {
    failures.push(`Outcome Graph exposes internal registry table ${relation} directly`);
  }
}

if (
  !/new\.prediction_status\s*=\s*'ready'[\s\S]{0,800}?linked_round\.scheduled_at\s+is\s+null/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph ready predictions do not require a scheduled hearing");
}
if (
  !/new\.status\s*<>\s*'draft'[\s\S]{0,200}?inserted\s+as\s+unapproved\s+drafts/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph models can bypass the draft-first promotion workflow");
}
if (
  !/approved_at\s+is\s+distinct\s+from\s+old\.approved_at[\s\S]{0,240}?approval\s+metadata\s+is\s+immutable/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph model approval provenance can be rewritten");
}
if (
  !/new\.prediction_kind\s*=\s*'outcome_graph'[\s\S]{0,160}?linked_model\.status\s*<>\s*'active'/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph customer predictions do not require an active model");
}
if (
  !/guard_outcome_round_forecast_inputs[\s\S]{0,900}?new\.scheduled_at\s+is\s+distinct\s+from\s+old\.scheduled_at/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph hearing chronology can be rewritten after snapshot creation");
}
if (
  (outcomeMigration.match(/where\s+round_row\.id\s*=\s*new\.round_id\s+for\s+share/gi) ?? [])
    .length < 2
) {
  failures.push("Outcome Graph snapshot and prediction validation do not lock hearing chronology");
}
if (!/Ready prediction requires an active pre-hearing round/i.test(outcomeMigration)) {
  failures.push("Outcome Graph can publish ready predictions for inactive or completed rounds");
}
if (!/create\s+unique\s+index\s+auction_predictions_one_successor_idx/i.test(outcomeMigration)) {
  failures.push("Outcome Graph prediction supersession chains can branch");
}
if (
  !/constraint\s+auction_outcomes_training_review_gate_check\s+check\s*\(\s*not\s+training_eligible\s*\)/i.test(
    outcomeMigration,
  )
) {
  failures.push(
    "Outcome Graph canonical outcomes can enter training before evidence review exists",
  );
}
if (/\.is\(\s*["']superseded_by["']/i.test(outcomeRepository)) {
  failures.push("Outcome Graph latest prediction selection relies on an immutable back-reference");
}

if (
  !/auction_sale_id\s+uuid\s+unique\s+references\s+public\.auction_sales\(id\)\s+on\s+delete\s+set\s+null/i.test(
    outcomeMigration,
  )
) {
  failures.push("Outcome Graph catalogue bridge is not deletion-safe");
}

const entitlementIndex = outcomeRoute.indexOf("assertFeatureEntitlement(");
const readIndex = outcomeRoute.indexOf("getOutcomeGraphForecastForSale(");
if (entitlementIndex < 0 || readIndex < 0 || entitlementIndex > readIndex) {
  failures.push("Outcome Graph API reads the registry before enforcing Analyse entitlement");
}
if (!outcomeRoute.includes('"property.outcomeGraph"')) {
  failures.push("Outcome Graph API is not bound to the dedicated entitlement key");
}

const outcomeIngestionRelations = [
  "ingestion_jobs",
  "source_fetches",
  "artifact_extractions",
  "source_sync_checkpoints",
  "judicial_source_records",
  "source_record_matches",
  "source_purge_events",
];
for (const relation of outcomeIngestionRelations) {
  const enablesRls = new RegExp(
    `alter\\s+table\\s+public\\.${relation}\\s+enable\\s+row\\s+level\\s+security`,
    "i",
  );
  if (!enablesRls.test(outcomeIngestionMigration)) {
    failures.push(`Outcome source ingestion does not enable RLS on ${relation}`);
  }
}

const outcomeIngestionStatements = outcomeIngestionMigration
  .split(";")
  .map((statement) => statement.trim())
  .filter(Boolean);
for (const relation of outcomeIngestionRelations) {
  const directClientGrant = outcomeIngestionStatements.some(
    (statement) =>
      /^grant\s/i.test(statement) &&
      new RegExp(`\\bpublic\\.${relation}\\b`, "i").test(statement) &&
      /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
  );
  if (directClientGrant) {
    failures.push(`Outcome source ingestion exposes ${relation} directly to a browser role`);
  }
}

if (
  !/constraint\s+judicial_source_records_candidates_only_check\s+check\s*\(\s*not\s+training_eligible\s*\)/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome source candidates can become training-eligible before review");
}
if (
  !/constraint\s+source_fetches_local_import_check[\s\S]{0,300}?capture_transport\s*=\s*'local_file'[\s\S]{0,120}?http_status\s+is\s+null/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome local-file imports can claim false HTTP response metadata");
}
if (
  !/values\s*\(\s*'outcome-raw-artifacts',\s*'outcome-raw-artifacts',\s*false,/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome raw artifacts bucket is not explicitly private");
}
if (
  /create\s+policy[\s\S]{0,500}?on\s+storage\.objects[\s\S]{0,500}?outcome-raw-artifacts/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome raw artifacts bucket has a browser-facing Storage policy");
}
if (
  !/upsert_outcome_source_checkpoint[\s\S]{0,6000}?checkpoint\.revision\s*=\s*p_expected_revision/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome source checkpoints are not advanced with compare-and-swap semantics");
}
if (
  !/new\.job_kind\s*<>\s*'source\.purge'[\s\S]{0,260}?not\s+source_policy\.active/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Outcome source purge jobs cannot survive source deactivation");
}
if (
  !/'judilibre'[\s\S]{0,500}?'pending',\s*'disabled',[\s\S]{0,120}?false/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("Judilibre is not seeded fail-closed pending legal activation");
}
if (
  !/'dvf_dgfip'[\s\S]{0,500}?'approved',\s*'allowed_automated',\s*true,\s*true/i.test(
    outcomeIngestionMigration,
  )
) {
  failures.push("DVF is not registered as a source that can contain personal data");
}

if (
  !/alter\s+table\s+public\.outcome_model_evaluations\s+enable\s+row\s+level\s+security/i.test(
    outcomeEvaluationMigration,
  )
) {
  failures.push("Outcome model evaluations do not enable RLS");
}
const outcomeEvaluationStatements = outcomeEvaluationMigration
  .split(";")
  .map((statement) => statement.trim())
  .filter(Boolean);
if (
  outcomeEvaluationStatements.some(
    (statement) =>
      /^grant\s/i.test(statement) &&
      /\bpublic\.outcome_model_evaluations\b/i.test(statement) &&
      /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
  )
) {
  failures.push("Outcome model evaluations expose a browser-facing table grant");
}
const evaluationServiceGrants = outcomeEvaluationStatements.filter(
  (statement) =>
    /^grant\s/i.test(statement) &&
    /\bpublic\.outcome_model_evaluations\b/i.test(statement) &&
    /\bto\s+service_role\b/i.test(statement),
);
if (
  evaluationServiceGrants.length !== 1 ||
  !/^grant\s+select\s*,\s*insert\s+on\s+table\s+public\.outcome_model_evaluations\s+to\s+service_role$/i.test(
    evaluationServiceGrants[0] ?? "",
  )
) {
  failures.push("Outcome model evaluations do not grant service_role append/read only");
}
if (
  !/old\.status\s*=\s*'validated'\s+and\s+new\.status\s*=\s*'active'[\s\S]{0,180}?cannot\s+bypass\s+shadow\s+mode/i.test(
    outcomeEvaluationMigration,
  )
) {
  failures.push("Outcome models can bypass shadow mode during activation");
}
if (
  (
    outcomeEvaluationMigration.match(
      /order\s+by\s+evaluation_row\.created_at\s+desc\s*,\s*evaluation_row\.id\s+desc/gi,
    ) ?? []
  ).length < 2
) {
  failures.push(
    "Outcome promotion gates do not select latest evaluations by server ingestion order",
  );
}
if (
  !/evaluation_mode\s*=\s*'prospective_shadow'[\s\S]{0,240}?known_outcome_count\s*>=\s*300[\s\S]{0,120}?scored_observation_count\s*>=\s*300/i.test(
    outcomeEvaluationMigration,
  ) ||
  !/new\.shadow_started_at\s*:=\s*pg_catalog\.clock_timestamp\(\)/i.test(
    outcomeEvaluationMigration,
  ) ||
  !/new\.feature_cutoff_at\s*<\s*linked_model\.shadow_started_at/i.test(
    outcomeEvaluationMigration,
  ) ||
  !/outcome_model_evaluation_is_fresh[\s\S]{0,1200}?interval\s+'30 days'/i.test(
    outcomeEvaluationMigration,
  )
) {
  failures.push(
    "Outcome prospective promotion lacks the 300-result, shadow-start, or freshness gate",
  );
}

const competentCourtRelations = [
  "auction_sale_competent_court_assignments",
  "catalogue_court_reconciliation_events",
];
const competentCourtStatements = competentCourtMigration
  .split(";")
  .map((statement) => statement.trim())
  .filter(Boolean);
for (const relation of competentCourtRelations) {
  if (
    !new RegExp(
      `alter\\s+table\\s+public\\.${relation}\\s+enable\\s+row\\s+level\\s+security`,
      "i",
    ).test(competentCourtMigration)
  ) {
    failures.push(`Competent-court reconciliation does not enable RLS on ${relation}`);
  }
  if (
    competentCourtStatements.some(
      (statement) =>
        /^grant\s/i.test(statement) &&
        new RegExp(`\\bpublic\\.${relation}\\b`, "i").test(statement) &&
        /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
    )
  ) {
    failures.push(`Competent-court reconciliation exposes ${relation} to a browser role`);
  }
}
if (
  competentCourtRelations.some(
    (relation) =>
      !new RegExp(
        `grant\\s+select\\s*,\\s*insert\\s+on\\s+table\\s+public\\.${relation}\\s+to\\s+service_role`,
        "i",
      ).test(competentCourtMigration),
  )
) {
  failures.push("Competent-court audit tables do not grant service_role append/read only");
}
if (
  !/revoke\s+all\s+on\s+function\s+public\.reconcile_catalogue_competent_courts\(\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated/i.test(
    competentCourtMigration,
  ) ||
  !/grant\s+execute\s+on\s+function\s+public\.reconcile_catalogue_competent_courts\(\)\s+to\s+service_role/i.test(
    competentCourtMigration,
  )
) {
  failures.push("Competent-court reconciliation RPC is not restricted to service_role");
}
if (
  !/mapping_method'\s*,\s*'justice_competence_insee_exact'[\s\S]{0,500}?'reference_sha256'/i.test(
    competentCourtMigration,
  ) ||
  !/new\.court_mapping_input\s*=\s*expected_input/i.test(competentCourtMigration)
) {
  failures.push("Competent-court bridge reconciliation does not require exact evidence");
}

for (const relation of [
  "public_auction_sales",
  "auction_sales_quality_issues",
  "auction_sales_investment_candidates",
  "auction_source_coverage",
  "v_auction_map_pins",
]) {
  const grant = new RegExp(`grant\\s+select\\s+on\\s+${relation}\\s+to\\s+authenticated`, "i");
  if (grant.test(schema)) failures.push(`pipeline bootstrap re-grants obsolete view ${relation}`);
}

// P4-01 / P4-07: Data API exposure of auction_sales and default function privileges.
const columnGrantMigration = await readFile(
  new URL(
    "../supabase/migrations/20261010003000_restrict_auction_sales_columns.sql",
    import.meta.url,
  ),
  "utf8",
);
if (
  !/revoke\s+select\s+on\s+table\s+public\.auction_sales\s+from\s+authenticated/i.test(
    columnGrantMigration,
  )
) {
  failures.push("auction_sales keeps a table-wide SELECT grant for authenticated");
}
// Every `grant select (columns) on public.auction_sales to ... authenticated` of every migration is
// checked against the internal columns, not only the first one: a later migration that adds a column
// to the grant (the catalogue visibility columns, 20261027100200) must not open an internal one.
// The columns granted for the catalogue visibility (catalogue_quarantined, catalogue_expiry_fallback,
// catalogue_state_observed_at, catalogue_state_end_estimate) are dates and a boolean: allowed.
// Grants made by dynamic SQL (execute format(...)) are out of reach of this static scan.
const migrationsUrl = new URL("../supabase/migrations/", import.meta.url);
const migrationSources = new Map(
  await Promise.all(
    (await readdir(migrationsUrl))
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map(async (file) => [file, await readFile(new URL(file, migrationsUrl), "utf8")]),
  ),
);
failures.push(...viewOpeningFailures(migrationSources));
const internalAuctionSalesColumns = [
  /^raw_text$/,
  /^content_hash$/,
  /^last_run_id$/,
  /^external_id$/,
  /^location$/,
  /^premium_readiness_\w+$/,
  /^retention_\w+$/,
  // Registre des pièces (20261116100300) : provenance des champs tenus, écrite par la seule projection.
  /^held_fields$/,
];
let authenticatedColumnGrants = 0;
for (const [name, source] of migrationSources) {
  const sql = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  for (const grant of sql.matchAll(
    /grant\s+select\s*\(([^)]*)\)\s+on\s+(?:table\s+)?(?:public\.)?auction_sales\s+to\s+([^;]+);/gi,
  )) {
    if (!/\b(?:authenticated|public)\b/i.test(grant[2] ?? "")) continue;
    authenticatedColumnGrants += 1;
    for (const column of (grant[1] ?? "")
      .split(",")
      .map((entry) => entry.trim().replace(/"/g, "").toLowerCase())) {
      if (internalAuctionSalesColumns.some((internal) => internal.test(column))) {
        failures.push(`${name}: auction_sales column grant exposes internal column ${column}`);
      }
    }
  }
}
if (authenticatedColumnGrants === 0) {
  failures.push("auction_sales has no column-level grant for authenticated");
}
const defaultPrivilegeMigration = await readFile(
  new URL("../supabase/migrations/20261010004000_default_function_privileges.sql", import.meta.url),
  "utf8",
);
if (
  !/alter\s+default\s+privileges\s+revoke\s+execute\s+on\s+functions\s+from\s+public\s*;/i.test(
    defaultPrivilegeMigration,
  ) ||
  !/alter\s+default\s+privileges\s+in\s+schema\s+public\s+grant\s+execute\s+on\s+functions\s+to\s+service_role/i.test(
    defaultPrivilegeMigration,
  )
) {
  failures.push("function default privileges still grant EXECUTE to PUBLIC");
}

// The role `lovable_readonly` (read access for a tool that is no longer used) is dropped by the migration
// below. Five earlier migrations grant it EXECUTE "if the role exists"; they are applied history and stay
// as they are. No later migration may name the role, comments included: a grant written "if the role
// exists" would silently give access the day a role of that name is created again. The same holds for
// what is run by hand or deployed beside the migrations (repairs, maintenance files, Edge functions),
// whatever their date: none names the role today.
const lovableRoleDropMigration = "20261117110000_drop_lovable_readonly_role.sql";
if (
  !/drop\s+role\b/i.test(
    (migrationSources.get(lovableRoleDropMigration) ?? "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/--[^\n]*/g, ""),
  )
) {
  failures.push(
    `${lovableRoleDropMigration} must exist and drop the role lovable_readonly (outside comments)`,
  );
}
for (const [name, source] of migrationSources) {
  if (name > lovableRoleDropMigration && /lovable_readonly/i.test(source)) {
    failures.push(
      `${name} names the role lovable_readonly, dropped by ${lovableRoleDropMigration}`,
    );
  }
}
for (const directory of ["supabase/repairs/", "supabase/maintenance/", "supabase/functions/"]) {
  const directoryUrl = new URL(`../${directory}`, import.meta.url);
  // A directory that does not exist holds nothing to check.
  const entries = await readdir(directoryUrl, { recursive: true, withFileTypes: true }).catch(
    (error) => (error.code === "ENOENT" ? [] : Promise.reject(error)),
  );
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = `${entry.parentPath.replace(/\/$/, "")}/${entry.name}`;
    if (/lovable_readonly/i.test(await readFile(path, "utf8"))) {
      failures.push(
        `${directory}${path.slice(path.indexOf(directory) + directory.length)} names the role lovable_readonly, dropped by ${lovableRoleDropMigration}`,
      );
    }
  }
}

// P4-11: approved evidence is served through signed URLs from a private bucket.
const privateBucketMigration = await readFile(
  new URL(
    "../supabase/migrations/20261010005000_private_approved_evidence_bucket.sql",
    import.meta.url,
  ),
  "utf8",
);
if (
  !/update\s+storage\.buckets\s+set\s+public\s*=\s*false\s+where\s+id\s*=\s*'information-agent-approved'/i.test(
    privateBucketMigration,
  )
) {
  failures.push("information-agent-approved is not made private");
}

// Chantier G: no personal name in the stored texts a signed-in account can read.
// raw_payload / observations / lawyer_contact feed v_auction_sales_app (security_invoker) and the
// fiche displays the lawyer line: revoking them from `authenticated` without turning that view into
// a definer view (stage 2 of 20261010003000) breaks the whole catalogue for connected users.
// Stage 2 was applied by 20261110120000 (compte-rendu du 31/10/2026, n° 1): the three columns are no
// longer readable by `authenticated` and v_auction_sales_app is a guarded definer view. Three rules keep it
// that way:
//   1. a migration that revokes them also makes the view a definer view with a security barrier, guarded by
//      the predicate of the read policy (is_admin / has_analysis_access / readiness / quarantine) and by the
//      rows-for-everything clause of the roles that bypass row security (service_role reads this view server-side);
//   2. the stage is actually executed: a migration other than the one that created the function calls
//      `set_catalogue_raw_columns_hidden(true)`;
//   3. no later migration gives the columns back or turns the view back into an invoker view (the revert
//      branch of the function itself, inside the migrations up to the applying one, is the only way back).
const rawColumnHidingMigration = "20261110120000_hide_catalogue_raw_columns.sql";
const rawColumnRevoke =
  /revoke\s+select\s*\([^)]*\b(?:raw_payload|observations|lawyer_contact)\b[^)]*\)\s+on\s+(?:table\s+)?(?:public\.)?auction_sales\s+from\s+[^;]*\bauthenticated\b/i;
const rawColumnRegrant =
  /grant\s+select\s*\([^)]*\b(?:raw_payload|observations|lawyer_contact)\b[^)]*\)\s+on\s+(?:table\s+)?(?:public\.)?auction_sales\s+to\s+[^;]*\bauthenticated\b/i;
const appViewAsInvoker =
  /create\s+(?:or\s+replace\s+)?view\s+public\.v_auction_sales_app\b[^;]*security_invoker\s*=\s*true/i;
for (const [name, migration] of migrationSources) {
  const sql = migration.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  if (rawColumnRevoke.test(sql)) {
    // The dormant function of 20261010003000 read the quarantine in raw_payload; the guard text of the
    // applying migration reads the materialized column.
    const guardedByReadPolicy =
      /security_barrier\s*=\s*true/i.test(sql) &&
      /is_admin\(\)/i.test(sql) &&
      /has_analysis_access\(\)/i.test(sql) &&
      /catalogue_readiness_allows_premium\(/i.test(sql) &&
      (name < rawColumnHidingMigration ||
        (/catalogue_quarantined/i.test(sql) && /rolbypassrls/i.test(sql)));
    if (!/security_invoker\s*=\s*false/i.test(sql) || !guardedByReadPolicy) {
      failures.push(
        `${name} revokes raw_payload/observations/lawyer_contact from authenticated without making v_auction_sales_app a definer view guarded by the read policy predicate`,
      );
    }
  }
  if (name > rawColumnHidingMigration) {
    if (rawColumnRegrant.test(sql)) {
      failures.push(
        `${name} grants raw_payload/observations/lawyer_contact back to authenticated after ${rawColumnHidingMigration}`,
      );
    }
    if (appViewAsInvoker.test(sql)) {
      failures.push(
        `${name} redefines v_auction_sales_app as an invoker view after ${rawColumnHidingMigration} (the raw columns are no longer readable by authenticated)`,
      );
    }
  }
}
{
  const hidingSource = (migrationSources.get(rawColumnHidingMigration) ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "");
  if (
    !/select\s+app_private\.set_catalogue_raw_columns_hidden\(\s*true\s*\)\s*;/i.test(hidingSource)
  ) {
    failures.push(
      `${rawColumnHidingMigration} must execute app_private.set_catalogue_raw_columns_hidden(true) (raw columns still readable by authenticated)`,
    );
  }
}

// The collection writes the texts it stores through the personal-data filter, and the shared
// reports go through its TypeScript mirror (services/data-pipeline/src/personal_data.py).
const [supabaseClientSource, saleRowBuilders, reportSerialization, personalDataFilter] =
  await Promise.all([
    readFile(
      new URL("../services/data-pipeline/src/storage/supabase_client.py", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("../services/data-pipeline/src/storage/sale_row_builders.py", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../src/lib/property-report/serialization.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/personal-data-filter.ts", import.meta.url), "utf8"),
  ]);
if (
  (
    supabaseClientSource.match(
      /redact_storage_row\(\{column: data\.get\(column\) for column in UPSERT_COLUMNS\}\)/g,
    ) ?? []
  ).length !== 2
) {
  failures.push("auction_sales rows are written without the personal-data filter");
}
if (
  (saleRowBuilders.match(/rows\.append\(redact_storage_row\(row\)\)/g) ?? []).length !== 2 ||
  !/redact_personal_text\(occurrence\["excerpt"\]\)/.test(saleRowBuilders)
) {
  failures.push(
    "properties, judicial_sales or risk excerpts are written without the personal-data filter",
  );
}
if (!/return redactSaleTexts\(/.test(reportSerialization)) {
  failures.push("sale texts reach saved and shared reports without the personal-data filter");
}
if (!/export function redactSaleTexts/.test(personalDataFilter)) {
  failures.push("the TypeScript personal-data filter is missing");
}

// « 3 déblocages par mois » (Découverte): an account unlocks one online sale at a time, the quota is
// enforced in the database, and the unlock opens that sale's rows only.
const [saleUnlockMigration, documentReadingServer, documentReadingRedaction] = await Promise.all([
  readFile(
    new URL("../supabase/migrations/20261023100000_discovery_sale_unlocks.sql", import.meta.url),
    "utf8",
  ),
  readFile(new URL("../src/lib/document-reading.server.ts", import.meta.url), "utf8"),
  readFile(new URL("../src/lib/document-reading-redaction.ts", import.meta.url), "utf8"),
]);
if (
  !/alter\s+table\s+public\.user_sale_unlocks\s+enable\s+row\s+level\s+security/i.test(
    saleUnlockMigration,
  )
) {
  failures.push("Sale unlocks do not enable RLS");
}
const saleUnlockStatements = saleUnlockMigration
  .split(";")
  .map((statement) => statement.trim())
  .filter(Boolean);
if (
  saleUnlockStatements.some(
    (statement) =>
      /^grant\s/i.test(statement) &&
      /\bpublic\.user_sale_unlocks\b/i.test(statement) &&
      /\bto\s+(?:public|anon|authenticated)\b/i.test(statement) &&
      /\b(?:insert|update|delete|all)\b/i.test(statement.split(/\bon\b/i)[0] ?? ""),
  )
) {
  failures.push("Sale unlocks can be written directly by a browser role");
}
for (const unlockFunction of ["unlock_sale_at", "unlock_sale"]) {
  const definition = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+(?:public|app_private)\\.${unlockFunction}\\([^)]*\\)\\s*returns\\s+\\w+\\s+language\\s+\\w+\\s+security\\s+definer\\s+set\\s+search_path\\s*=\\s*''\\s*as`,
    "i",
  );
  if (!definition.test(saleUnlockMigration)) {
    failures.push(`${unlockFunction} is not SECURITY DEFINER with a fixed search_path`);
  }
}
// The unlock opens five things only. auction_sales is never widened (row level security cannot limit
// columns): the sale is served by a redacted definer view that lists the caller's own unlocks.
if (
  /(?:alter|create)\s+(?:or\s+replace\s+)?policy\s+auction_sales_authenticated_read/i.test(
    saleUnlockMigration,
  )
) {
  failures.push("The sale unlock migration widens auction_sales_authenticated_read");
}
if (/set_catalogue_raw_columns_hidden/i.test(saleUnlockMigration)) {
  failures.push("The sale unlock migration redefines set_catalogue_raw_columns_hidden");
}
for (const table of [
  "auction_documents",
  "auction_risks",
  "auction_risk_occurrences",
  "auction_score_factors",
  "auction_features",
  "auction_surfaces",
]) {
  if (new RegExp(`on\\s+public\\.${table}\\b`, "i").test(saleUnlockMigration)) {
    failures.push(`The sale unlock migration opens ${table} to an unlock`);
  }
}
// The view is checked in its LAST textual definition among all migrations, not only in the migration
// that created it: a later migration that rewrites it must keep the same redactions. Whole-line
// comments are dropped (a comment may quote the statement); the view body itself has none that ends a
// statement. The dynamic rewrite of 20261103110000 (sale_conditions appended) is checked further
// down with the sale conditions.
const unlockedViewDefinitions = [...migrationSources].flatMap(([name, source]) =>
  [
    ...source
      .replace(/^[ \t]*--[^\n]*$/gm, "")
      .matchAll(
        /create\s+(?:or\s+replace\s+)?view\s+public\.v_auction_sales_unlocked\b[\s\S]*?;/gi,
      ),
  ].map((match) => ({ name, sql: match[0] })),
);
const lastUnlockedViewDefinition = unlockedViewDefinitions.at(-1);
const unlockedView =
  lastUnlockedViewDefinition &&
  /^create\s+or\s+replace\s+view\s+public\.v_auction_sales_unlocked\s+with\s*\(\s*security_invoker\s*=\s*false\s*,\s*security_barrier\s*=\s*true\s*\)/i.test(
    lastUnlockedViewDefinition.sql,
  )
    ? lastUnlockedViewDefinition.sql
    : undefined;
for (const [name, source] of migrationSources) {
  const sql = source.replace(/^[ \t]*--[^\n]*$/gm, "");
  if (
    /alter\s+view\s+(?:if\s+exists\s+)?public\.v_auction_sales_unlocked\s+(?:re)?set\b/i.test(sql)
  ) {
    failures.push(`${name} changes the options of v_auction_sales_unlocked outside its definition`);
  }
  if (
    /grant\s+[^;]*\bon\s+(?:table\s+)?public\.v_auction_sales_unlocked\s+to\s+[^;]*\b(?:anon|public)\b/i.test(
      sql,
    )
  ) {
    failures.push(`${name} opens v_auction_sales_unlocked to anon`);
  }
}
if (
  !unlockedView ||
  !/from\s+public\.user_sale_unlocks[\s\S]*?where\s+unlock_row\.user_id\s*=\s*\(select\s+auth\.uid\(\)\)[\s\S]*?app_private\.current_user_unlocked_sale\(s\.id\)/i.test(
    unlockedView,
  )
) {
  failures.push("v_auction_sales_unlocked is not limited to the sales the caller unlocked");
} else if (
  /null::double precision as investment_score/i.test(unlockedView) === false ||
  /app_private\.risks_without_listing_source\(r\.risks\) as risks,/i.test(unlockedView) === false ||
  /null::text as source_url/i.test(unlockedView) === false ||
  /\braw_payload\s*,|\bs\.raw_payload\s+as\b|\bs\.observations\s+as\b/i.test(unlockedView)
) {
  failures.push(
    "v_auction_sales_unlocked leaks the score, the listing source of the risks, the source url or the raw payload",
  );
}
// The source blocks carry the page text, the listing urls (completeness evidence) and, as keys, the
// names of the source platforms: the unlocked view may only serve their ceiling projection.
if (
  unlockedView &&
  (/raw_payload\s*->\s*'source_blocks'\s+as\b/i.test(unlockedView) ||
    /\bobservations\s+as\b/i.test(unlockedView) ||
    !/app_private\.unlocked_ceiling_blocks\(\s*s\.raw_payload\s*->\s*'source_blocks'\s*\)\s+as\s+source_blocks\b/i.test(
      unlockedView,
    ) ||
    !/app_private\.unlocked_ceiling_blocks_by_source\(/i.test(unlockedView))
) {
  failures.push("v_auction_sales_unlocked serves raw source blocks instead of their projection");
}
// A definer view runs the functions it calls as the caller: sale_is_unlockable is granted to
// service_role only, so the view must go through the granted definer helper.
if (unlockedView && /sale_is_unlockable\(/i.test(unlockedView)) {
  failures.push(
    "v_auction_sales_unlocked calls a function authenticated cannot execute (sale_is_unlockable)",
  );
}
if (
  !/revoke\s+all\s+on\s+table\s+public\.v_auction_sales_unlocked\s+from\s+public,\s*anon/i.test(
    migrationSources.get(lastUnlockedViewDefinition?.name ?? "") ?? "",
  )
) {
  failures.push("v_auction_sales_unlocked is not closed to anon");
}
// The address of the original listing (20261123100000): the views of a reader without the Analyse
// offer (discovery, its search view by inheritance, unlocked) serve sale_procedure (and, for
// discovery, source_blocks.sale_procedure), source_conflicts and source_presence through their
// projection functions only; discovery with the strict variant (no url on the case documents), unlocked
// keeping them. The LAST definition of each view, among all migrations, must be that migration or a
// later one, call the projections, and serve none of these columns raw (no dynamic rewrite can follow
// it: since the lot R2b an EXECUTE takes a literal only).
const listingSourceName = "20261123100000_sale_procedure_without_listing_source.sql";
// sale_procedure_without_listing_source was last redefined by 20270105001000 (same result).
const procedureProjectionName = "20270105001000_sale_procedure_projection_reads_once.sql";
const withoutSqlComments = (name) =>
  (migrationSources.get(name) ?? "").replace(/^[ \t]*--[^\n]*$/gm, "");
const listingSourceSql = withoutSqlComments(listingSourceName);
const listingSourceFunction = (signature, sql = listingSourceSql) =>
  new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+app_private\\.${signature}[\\s\\S]*?\\$\\$;`,
    "i",
  ).exec(sql)?.[0] ?? "";
if (!listingSourceSql) {
  failures.push("The listing source migration (20261123100000) is missing");
} else {
  const projection = listingSourceFunction(
    "sale_procedure_without_listing_source\\(\\s*p_procedure\\s+jsonb\\s*,\\s*p_keep_document_urls\\s+boolean\\s*\\)",
    withoutSqlComments(procedureProjectionName),
  );
  const keyFilter = listingSourceFunction("jsonb_without_source_url_keys\\(p_value\\s+jsonb\\)");
  const conflicts = listingSourceFunction(
    "source_conflicts_without_listing_source\\(p_conflicts\\s+jsonb\\)",
  );
  const presence = listingSourceFunction(
    "source_presence_without_listing_source\\(p_presence\\s+jsonb\\)",
  );
  const keptKinds = /\bin\s*\(([^)]*)\)/i
    .exec(projection)?.[1]
    ?.match(/'(\w+)'/g)
    ?.join(",");
  if (
    !projection ||
    !keyFilter ||
    keptKinds !== "'document','official_reference'" ||
    !/when\s+source\.value\s*->>\s*'kind'\s*=\s*'document'\s+then\s+source\.value\s*-\s*\(\s*case\s+when\s+p_keep_document_urls\s+is\s+true\s+then\s+array\['source_name'\]\s+else\s+array\['source_name',\s*'url'\]\s+end\s*\)/i.test(
      projection,
    ) ||
    !/app_private\.jsonb_without_source_url_keys\(p_procedure\)/i.test(projection) ||
    !/where\s+entry\.key\s*!~\s*'source_url\$'/i.test(keyFilter)
  ) {
    failures.push(
      "sale_procedure_without_listing_source does not keep only the documents (without source name, without url unless kept) and the official reference, without any *source_url key",
    );
  }
  // source_conflicts: each conflict keeps `field` only; source_presence: re-keyed, availability and
  // state only. Any other key built or kept fails.
  if (
    !conflicts ||
    (conflicts.match(/jsonb_build_object\(\s*'(\w+)'/gi) ?? []).join(",") !==
      "jsonb_build_object('field'" ||
    /->>?\s*'(?!field')\w+'/i.test(conflicts)
  ) {
    failures.push(
      "source_conflicts_without_listing_source keeps more than the field of a conflict",
    );
  }
  if (
    !presence ||
    !/where\s+kept\.key\s+in\s*\(\s*'availability'\s*,\s*'state'\s*\)/i.test(presence) ||
    !/jsonb_object_agg\(\s*'source_'\s*\|\|\s*ranked\.rank\s*,/i.test(presence) ||
    /jsonb_object_agg\(\s*presence\.key\b/i.test(presence)
  ) {
    failures.push(
      "source_presence_without_listing_source keeps the source names or more than availability and state",
    );
  }
  for (const definition of [projection, keyFilter, conflicts, presence]) {
    if (
      definition &&
      (!/\bimmutable\b/i.test(definition) ||
        !/security\s+invoker/i.test(definition) ||
        !/set\s+search_path\s*=\s*''/i.test(definition))
    ) {
      failures.push(
        "The listing source projection functions are not IMMUTABLE SECURITY INVOKER with an empty search_path",
      );
    }
  }
  for (const fn of [
    "app_private.sale_procedure_without_listing_source(jsonb, boolean)",
    "app_private.jsonb_without_source_url_keys(jsonb)",
    "app_private.source_conflicts_without_listing_source(jsonb)",
    "app_private.source_presence_without_listing_source(jsonb)",
  ]) {
    const escaped = fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(", ", ",\\s*");
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${escaped}\\s+from\\s+public,\\s*anon`,
        "i",
      ).test(listingSourceSql) ||
      !new RegExp(
        `grant\\s+execute\\s+on\\s+function\\s+${escaped}\\s+to\\s+authenticated,\\s*service_role\\s*;`,
        "i",
      ).test(listingSourceSql) ||
      new RegExp(
        `grant\\s+execute\\s+on\\s+function\\s+${escaped}\\s+to\\s+[^;]*\\banon\\b`,
        "i",
      ).test(listingSourceSql)
    ) {
      failures.push(`${fn} is not closed to anon and open to authenticated and service_role`);
    }
  }
}
// source_checks (20261124100000): the checks are keyed by the listing urls and each one carries the name
// of the source platform (source_name), fingerprints and the state of the capture. The projection re-keys
// them and keeps the four keys the application reads; both views serve the column through it only.
const sourceChecksName = "20261124100000_source_checks_without_listing_source.sql";
const sourceChecksSql = (migrationSources.get(sourceChecksName) ?? "").replace(
  /^[ \t]*--[^\n]*$/gm,
  "",
);
const sourceChecksFunction =
  /create\s+or\s+replace\s+function\s+app_private\.source_checks_without_listing_source\(p_checks\s+jsonb\)[\s\S]*?\$\$;/i.exec(
    sourceChecksSql,
  )?.[0] ?? "";
if (!sourceChecksFunction) {
  failures.push("The source checks migration (20261124100000) is missing");
} else {
  if (
    !/where\s+kept\.key\s+in\s*\(\s*'checked_at'\s*,\s*'extractor_version'\s*,\s*'field'\s*,\s*'fields'\s*\)/i.test(
      sourceChecksFunction,
    ) ||
    !/jsonb_object_agg\(\s*'source_'\s*\|\|\s*ranked\.rank\s*,/i.test(sourceChecksFunction) ||
    /jsonb_object_agg\(\s*checks\.key\b/i.test(sourceChecksFunction)
  ) {
    failures.push(
      "source_checks_without_listing_source keeps the listing urls or more than checked_at, extractor_version, field and fields",
    );
  }
  if (
    !/\bimmutable\b/i.test(sourceChecksFunction) ||
    !/security\s+invoker/i.test(sourceChecksFunction) ||
    !/set\s+search_path\s*=\s*''/i.test(sourceChecksFunction)
  ) {
    failures.push(
      "source_checks_without_listing_source is not IMMUTABLE SECURITY INVOKER with an empty search_path",
    );
  }
  if (
    !/revoke\s+all\s+on\s+function\s+app_private\.source_checks_without_listing_source\(jsonb\)\s+from\s+public,\s*anon/i.test(
      sourceChecksSql,
    ) ||
    !/grant\s+execute\s+on\s+function\s+app_private\.source_checks_without_listing_source\(jsonb\)\s+to\s+authenticated,\s*service_role\s*;/i.test(
      sourceChecksSql,
    ) ||
    /grant\s+execute\s+on\s+function\s+app_private\.source_checks_without_listing_source\(jsonb\)\s+to\s+[^;]*\banon\b/i.test(
      sourceChecksSql,
    )
  ) {
    failures.push(
      "app_private.source_checks_without_listing_source(jsonb) is not closed to anon and open to authenticated and service_role",
    );
  }
}
// risks (20270105001700): an unlock opens the detected risks, never the listing they were read in. The three
// functions are read in their LAST definition among all migrations, as the view is.
const riskFunctionDefinitions = new Map(
  [
    "text_without_listing_source",
    "risk_proof_without_listing_source",
    "risks_without_listing_source",
  ].map((name) => [
    name,
    [...migrationSources.keys()]
      .flatMap((file) => [
        ...withoutSqlComments(file).matchAll(
          new RegExp(
            `create\\s+(?:or\\s+replace\\s+)?function\\s+"?app_private"?\\."?${name}"?\\s*\\([\\s\\S]*?(\\$\\w*\\$)[\\s\\S]*?\\1[^;]*;`,
            "gi",
          ),
        ),
      ])
      .at(-1)?.[0]
      .replace(/\s+/g, " ") ?? "",
  ]),
);
const riskProofSql = riskFunctionDefinitions.get("risk_proof_without_listing_source");
const quotedWords = (list) => (list?.match(/'[^']*'/g) ?? []).join(" ").replaceAll("'", "");
if (
  quotedWords(/->> 'document_type' in \(([^)]*)\)/.exec(riskProofSql)?.[1]) !==
    "annonce_vente bail cadastre cahier_conditions cahier_conditions_vente conditions_vente copropriete diagnostics diagnostics_techniques document other pdf procedure_saisie proces_verbal pv_descriptif pv_huissier pv_notaire titre_propriete urbanisme" ||
  quotedWords(/entry\.key in \(([^)]*)\)/.exec(riskProofSql)?.[1]) !==
    "confidence confidence_note decision document_context document_label document_type document_url excerpt fact matched_terms next_action page_number question reasoning risk_status source_kind source_status status updated_at verification_priority why_it_matters"
) {
  failures.push(
    "risk_proof_without_listing_source: the piece types or the kept keys are not the closed lists",
  );
}
if (riskProofSql.split("app_private.text_without_listing_source(").length !== 3) {
  failures.push("risk_proof_without_listing_source does not clean the texts read in the listing");
}
if (
  riskFunctionDefinitions
    .get("risks_without_listing_source")
    .split("app_private.risk_proof_without_listing_source(").length !== 4
) {
  failures.push(
    "risks_without_listing_source does not pass evidence, evidence_json and each occurrence through risk_proof_without_listing_source",
  );
}
// Whatever the checks above do not name: the text of the functions itself. A wanted change of the rule
// changes this digest, with `risksWithoutListingSource` and the cases of supabase/tests/9993.
if (
  createHash("sha256")
    .update([...riskFunctionDefinitions.values()].join("\n"))
    .digest("hex") !== "f77a6ceb22554e765d3b1bab0083dba56f30b9c1183c306940485078a0a273c0"
) {
  failures.push(
    "The functions that remove the listing source from the risks are not the reviewed ones",
  );
}
for (const file of migrationSources.keys()) {
  const sql = withoutSqlComments(file);
  if (
    /grant\s[^;]*\bfunctions?\s[^;]*(?:(?:text|risk_proof|risks)_without_listing_source|all\s+functions\s+in\s+schema\s+[^;]*app_private)[^;]*\sto\s(?:(?!\sto\s)[^;])*\b(?:anon|public)\b/i.test(
      sql,
    )
  ) {
    failures.push(`${file} opens the functions of the unlocked risks to anon`);
  }
  if (
    /(?:alter|drop)\s+(?:function|routine)\s[^;]*(?:text|risk_proof|risks)_without_listing_source/i.test(
      sql,
    )
  ) {
    failures.push(`${file} alters or drops a function of the unlocked risks`);
  }
}
for (const signature of [
  "text_without_listing_source(text)",
  "risk_proof_without_listing_source(jsonb)",
  "risks_without_listing_source(jsonb)",
]) {
  const sql = withoutSqlComments("20270105001700_unlocked_sale_risks.sql");
  const target = `on function app_private.${signature}`;
  if (
    !sql.includes(`revoke all ${target} from public, anon;`) ||
    !sql.includes(`grant execute ${target} to authenticated, service_role;`)
  ) {
    failures.push(
      `app_private.${signature} is not closed to anon and open to authenticated and service_role`,
    );
  }
}
// The view reads the risks once, for the projected column only.
if (
  unlockedView &&
  ((unlockedView.match(/\br\b/g) ?? []).length !== 2 ||
    (unlockedView.match(/\bauction_risks\b/gi) ?? []).length !== 1 ||
    (unlockedView.match(/\bauction_risk_occurrences\b/gi) ?? []).length !== 1)
) {
  failures.push("v_auction_sales_unlocked reads the risks outside risks_without_listing_source");
}
const CHECKS_CALL =
  "app_private.source_checks_without_listing_source(s.raw_payload -> 'source_checks') as source_checks,";
const CONFLICTS_CALL =
  "app_private.source_conflicts_without_listing_source(s.raw_payload -> 'source_conflicts') as source_conflicts,";
const PRESENCE_CALL =
  "app_private.source_presence_without_listing_source(app_private.auction_sale_source_presence_json(s.id))";
for (const [view, keepDocumentUrls] of [
  ["v_auction_sales_discovery", "false"],
  ["v_auction_sales_unlocked", "true"],
]) {
  const procedureCall = `app_private.sale_procedure_without_listing_source(s.sale_procedure, ${keepDocumentUrls})`;
  const definitions = [...migrationSources].flatMap(([name, source]) =>
    [
      ...source
        .replace(/^[ \t]*--[^\n]*$/gm, "")
        .matchAll(
          new RegExp(
            `create\\s+(?:or\\s+replace\\s+)?view\\s+public\\.${view}\\b[\\s\\S]*?;`,
            "gi",
          ),
        ),
    ].map((match) => ({ name, sql: match[0] })),
  );
  const last = definitions.at(-1);
  const sql = last?.sql ?? "";
  const body = sql
    .replaceAll(procedureCall, "")
    .replaceAll(CHECKS_CALL, "")
    .replaceAll(CONFLICTS_CALL, "")
    .replaceAll(PRESENCE_CALL, "");
  if (
    !last ||
    last.name < listingSourceName ||
    !sql.includes(`${procedureCall} as sale_procedure,`) ||
    (view === "v_auction_sales_discovery" &&
      !sql.includes(`jsonb_build_object('sale_procedure', ${procedureCall}) as source_blocks,`)) ||
    !sql.includes(CHECKS_CALL) ||
    !sql.includes(CONFLICTS_CALL) ||
    !sql.includes(`${PRESENCE_CALL}\n    as source_presence,`) ||
    /sale_procedure_without_listing_source\(/i.test(body) ||
    /(?:^|,)\s*(?:\w+\.)?sale_procedure\s*(?:,|\bfrom\b)/i.test(body) ||
    /jsonb_build_object\(\s*'sale_procedure'\s*,\s*(?:\w+\.)?sale_procedure\s*\)/i.test(body) ||
    /'source_conflicts'/i.test(body) ||
    /source_checks/i.test(body) ||
    /auction_sale_source_presence_json\(/i.test(body)
  ) {
    failures.push(
      `${view} does not serve sale_procedure, source_checks, source_conflicts and source_presence through their listing source projections`,
    );
  }
}
if (/using\s*\(\s*true\s*\)/i.test(saleUnlockMigration)) {
  failures.push("The sale unlock migration contains a permissive policy");
}
// Saved reports (20261121100000): an unlock opens the account's own saved report of the unlocked
// sale, built through the unlock door, nothing wider. The last definition of the restrictive policy must be exactly « Analyse access
// or unlocked sale », never dropped afterwards, and every other policy of the table must stay limited
// to the owner (the restrictive policy is ANDed with them). The first definition (20260710083858) is
// dynamic SQL, out of reach of this scan: it is replaced by the static one.
const normalizePolicy = (sql) =>
  sql.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim().toLowerCase();
// The unlock branch also requires a snapshot built through the unlock door: an older row of the same
// sale (saved during a trial, with the Analyse access) carries the investment score and the sources.
const savedReportsUnlockCondition =
  "((select public.has_analysis_access()) or (app_private.current_user_unlocked_sale(sale_id) and (report_snapshot ->> 'door') = 'unlock'))";
const expectedSavedReportsPolicy = normalizePolicy(
  `create policy analysis_access_required on public.saved_property_reports as restrictive for all to authenticated using ${savedReportsUnlockCondition} with check ${savedReportsUnlockCondition};`,
);
const savedReportsPolicyStatements = [...migrationSources].flatMap(([name, source]) =>
  [
    ...source
      .replace(/--[^\n]*/g, "")
      .matchAll(
        /(create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?(\w+)\s+on\s+(?:table\s+)?public\.saved_property_reports\b[\s\S]*?;/gi,
      ),
  ].map((match) => ({
    name,
    verb: (match[1] ?? "").toLowerCase(),
    policy: (match[2] ?? "").toLowerCase(),
    sql: normalizePolicy(match[0]),
  })),
);
const lastSavedReportsPolicy = new Map();
for (const statement of savedReportsPolicyStatements) {
  lastSavedReportsPolicy.set(statement.policy, statement);
}
const savedReportsRestriction = lastSavedReportsPolicy.get("analysis_access_required");
if (!savedReportsRestriction || savedReportsRestriction.sql !== expectedSavedReportsPolicy) {
  failures.push(
    "saved_property_reports: the last analysis_access_required is not « Analyse access, or unlocked sale with an unlock-door snapshot », restrictive, for authenticated",
  );
}
for (const [policy, statement] of lastSavedReportsPolicy) {
  if (policy === "analysis_access_required" || statement.verb === "drop") continue;
  if (
    !statement.sql.includes("user_id = (select auth.uid())") ||
    /current_user_unlocked_sale|using \(true\)/.test(statement.sql)
  ) {
    failures.push(
      `${statement.name}: saved_property_reports policy ${policy} is not limited to the owner`,
    );
  }
}
// Lecture automatique des pièces (lot V3b-2): the public mention of a value read in a piece comes from the
// traces of raw_payload.pdf_fact_provenance through one SECURITY DEFINER function that projects four columns
// (column, type of the piece, page, digest of its address). It only reads the traces of the reading itself
// (reader = document_vision) and only the trace keys the mention needs: never the quote (`evidence`), the
// address of the piece in clear, the models, the prompt version nor the reading date. The digest only goes to
// a caller the views already serve the pieces to (Analyse offer, unlocked sale). The LAST definition of the
// function, all migrations considered, is the one checked; every grant on it, in any migration, is checked.
{
  const readerPattern =
    /create\s+or\s+replace\s+function\s+app_private\.get_public_sale_document_fact_sources\s*\(\s*p_sale_id\s+uuid\s*\)[\s\S]*?\$function\$[\s\S]*?\$function\$\s*;/gi;
  let reader = "";
  const allDocumentFactSourcesSql = [];
  for (const [, source] of migrationSources) {
    const sql = source.replace(/--[^\n]*/g, "");
    if (/get_public_sale_document_fact_sources/i.test(sql)) allDocumentFactSourcesSql.push(sql);
    for (const match of sql.matchAll(readerPattern)) reader = match[0];
  }
  const documentFactSourcesSql = allDocumentFactSourcesSql.join("\n");
  if (!reader) {
    failures.push("app_private.get_public_sale_document_fact_sources is not defined");
  } else {
    if (
      !/returns\s+table\s*\(\s*fact_key\s+text\s*,\s*document_type\s+text\s*,\s*page_number\s+integer\s*,\s*document_key\s+text\s*\)/i.test(
        reader,
      )
    ) {
      failures.push(
        "get_public_sale_document_fact_sources returns more than the four mention columns",
      );
    }
    if (!/\bsecurity\s+definer\b/i.test(reader) || !/set\s+search_path\s*=\s*''/i.test(reader)) {
      failures.push(
        "get_public_sale_document_fact_sources is not SECURITY DEFINER with an empty search_path",
      );
    }
    if (!/trace\.value\s*->>\s*'reader'\s*=\s*'document_vision'/i.test(reader)) {
      failures.push("get_public_sale_document_fact_sources reads traces of other readers");
    }
    if (!/app_private\.auction_sale_is_publicly_visible\(s\.id\)/i.test(reader)) {
      failures.push(
        "get_public_sale_document_fact_sources answers for a sale outside the public catalogue",
      );
    }
    // Every use of the trace is `trace.value ->> '<allowed key>'` (or its type test): no cast of the whole trace
    // (`trace.value::text`), no subscript (`trace.value['evidence']`), no other key.
    const allowedTraceKeys = ["document_type", "document_url", "page_number", "reader", "value"];
    const traceUses = [...reader.matchAll(/\btrace\.value\b/gi)].map((match) => {
      const before = reader.slice(Math.max(0, match.index - 40), match.index);
      const after = reader.slice(match.index + match[0].length);
      if (/jsonb_typeof\(\s*$/i.test(before) && /^\s*\)/.test(after)) return null;
      const key = /^\s*->>\s*'([^']+)'/.exec(after)?.[1];
      return key && allowedTraceKeys.includes(key) ? null : (key ?? after.slice(0, 20).trim());
    });
    const unexpectedTraceUses = [...new Set(traceUses.filter((use) => use !== null))];
    if (unexpectedTraceUses.length > 0) {
      failures.push(
        `get_public_sale_document_fact_sources reads ${unexpectedTraceUses.join(",")} from a trace, outside the allow-list`,
      );
    }
    // The address of the piece only leaves the function as a digest, and only to a caller that already receives
    // the pieces, through the functions of the views (not a copy of their rule).
    if (
      !/when\s+trace\.value\s*->>\s*'document_url'[^;]*?and\s*\(\s*\(\s*select\s+public\.has_analysis_access\(\)\s*\)\s*or\s+app_private\.current_user_unlocked_sale\(s\.id\)\s*\)\s*then\s+pg_catalog\.encode\(\s*pg_catalog\.sha256\(pg_catalog\.convert_to\(trace\.value\s*->>\s*'document_url'/i.test(
        reader,
      )
    ) {
      failures.push(
        "get_public_sale_document_fact_sources must only return a digest of the piece address, to a caller that receives the pieces",
      );
    }
    if (/\braw_payload\b(?!\s*->\s*'pdf_fact_provenance')/i.test(reader)) {
      failures.push(
        "get_public_sale_document_fact_sources reads raw_payload outside pdf_fact_provenance",
      );
    }
  }
  if (
    !/revoke\s+all\s+on\s+function\s+app_private\.get_public_sale_document_fact_sources\(uuid\)\s+from\s+public,\s*anon,\s*authenticated/i.test(
      documentFactSourcesSql,
    ) ||
    !/revoke\s+all\s+on\s+function\s+public\.get_public_sale_document_fact_sources\(uuid\)\s+from\s+public/i.test(
      documentFactSourcesSql,
    )
  ) {
    failures.push(
      "get_public_sale_document_fact_sources is not closed to public before its grants",
    );
  }
  for (const grant of documentFactSourcesSql.match(
    /grant\s[^;]*\bon\s+function\s+(?:app_private|public)\.get_public_sale_document_fact_sources\b[^;]*;/gi,
  ) ?? []) {
    if (
      /\bto\s+[^;]*\bpublic\b/i.test(grant.replace(/\bon\s+function\s+public\./i, "on function "))
    ) {
      failures.push("get_public_sale_document_fact_sources is granted to public");
    }
  }
}

// Pièces transmises par l'avocat poursuivant (20261212100000) : mentionnées sans fichier sur la fiche des abonnés,
// par deux fonctions SECURITY DEFINER à search_path vide. Elles rendent, la première le type de la pièce, le jour de
// réception et le nombre de pages, la seconde la colonne affichée, le type de la pièce et sa page ; rien d'autre.
// Leur texte ne nomme aucune colonne qui porte un nom, une adresse, un chemin ou un contenu (nom du fichier, chemin
// de stockage, texte extrait, corps et objet du message, adresse du destinataire, extrait, valeur) ; elles ne
// répondent qu'à un appelant qui reçoit déjà les pièces de la vente (mêmes fonctions que les vues, pas une copie de
// leur règle), pour une vente du catalogue public. La première ne mentionne qu'une pièce d'un expéditeur
// authentifié (adresse contactée, DKIM, DMARC), d'un dossier adressé à l'avocat poursuivant, analysée, ni
// procès-verbal descriptif ni bail ; la seconde lit la règle de la mention publique de l'avocat telle quelle, et
// de raw_payload la seule trace du noyau de publication (evidence_asset_id, source_page). La DERNIÈRE définition
// de chaque fonction, toutes migrations confondues, est contrôlée ; aucun droit, dans aucune migration, ne va à
// anon ni à public.
{
  const forbiddenColumns = [
    "original_filename",
    "storage_path",
    "storage_bucket",
    "extracted_text",
    "extracted_facts",
    "summary",
    "pages",
    "body_text",
    "subject",
    "recipient_email",
    "recipient_name",
    "display_value",
    "evidence_excerpt",
    "proposed_value",
    "email",
  ];
  const accessGate =
    /\(\s*\(\s*select\s+public\.has_analysis_access\(\)\s*\)\s+or\s+app_private\.current_user_unlocked_sale\([a-z_.]+\)\s*\)/i;
  // Opposition d'une personne connue sous une autre adresse : ses clés d'identité, portées par la demande.
  const identityOppositionGate =
    /and\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_missions\s+mission\s+where\s+mission\.case_id\s*=\s*case_row\.id\s+and\s+app_private\.information_agent_identity_is_blocked\(mission\.recipient_identity_keys\)\s*\)/i;
  // Règle commune avec la publication automatique : adresse, identité et structure.
  const opposedCaseGate =
    /and\s+pg_catalog\.cardinality\(public\.information_agent_opposed_cases\(array\[case_row\.id\]\)\)\s*=\s*0/i;
  // Condition posée dans la sélection des informations passées à la règle d'affichage, donc avant toute lecture de texte.
  const inDisplaySelection = (condition) =>
    new RegExp(
      String.raw`from\s+app_private\.information_agent_reply_facts_display\(array\(\s*select\s+fact\.id\s+from\s+public\.information_agent_fact_candidates\s+fact\s+where\s+fact\.sale_id\s*=\s*p_sale_id\b(?:(?!\)\)\s*shown\b)[\s\S])*?\band\s+${condition}`,
      "i",
    );
  const lawyerPieceFunctions = [
    {
      name: "get_sale_lawyer_pieces",
      returns:
        /returns\s+table\s*\(\s*document_type\s+text\s*,\s*received_on\s+date\s*,\s*page_count\s+integer\s*\)/i,
      columns: "type, reception day and page count",
      required: [
        [
          /app_private\.auction_sale_is_publicly_visible\(asset\.sale_id\)/i,
          "the public catalogue",
        ],
        [
          /\(message\.metadata\s*->>\s*'sender_matches_recipient'\)\s*=\s*'true'/i,
          "the contacted address",
        ],
        [/\(message\.metadata\s*#>>\s*'\{sender_authentication,dkim\}'\)\s*=\s*'pass'/i, "DKIM"],
        [/\(message\.metadata\s*#>>\s*'\{sender_authentication,dmarc\}'\)\s*=\s*'pass'/i, "DMARC"],
        [/case_row\.recipient_kind\s*=\s*'source_lawyer'/i, "the prosecuting lawyer"],
        [/extraction\.status\s*=\s*'completed'/i, "a completed analysis"],
        [
          /coalesce\(extraction\.document_kind,\s*''\)\s+not\s+in\s+\(\s*'pv_huissier',\s*'bail'\s*\)/i,
          "neither a descriptive report nor a lease",
        ],
        [
          /and\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_fact_candidates\s+fact\s+where\s+fact\.evidence_asset_id\s*=\s*asset\.id\s+and\s+fact\.fact_key\s*=\s*'document'\s*\)/i,
          "a document fact (never a photo)",
        ],
        [/and\s+asset\.review_status\s*<>\s*'rejected'/i, "a piece no administrator rejected"],
        [
          /and\s+coalesce\(case_row\.metadata\s*->>\s*'last_inbound_contact_opposed',\s*'false'\)\s*=\s*'false'/i,
          "no opposition on the case",
        ],
        [
          /and\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_contacts\s+contact\s+where\s+contact\.normalized_email\s*=\s*case_row\.normalized_recipient_email\s+and\s+contact\.opposition_status\s*=\s*'opposed'\s*\)/i,
          "no opposed contact",
        ],
        [
          /and\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_messages\s+other\s+where\s+other\.case_id\s*=\s*case_row\.id\s+and\s+coalesce\(other\.metadata\s*->>\s*'admin_handled_action',\s*''\)\s+in\s+\(\s*'record_opposition',\s*'wrong_recipient'\s*\)\s*\)/i,
          "no message of the case handled as an opposition or a wrong recipient",
        ],
        [identityOppositionGate, "no opposition by identity"],
        [opposedCaseGate, "the common rule of the opposed recipients"],
        [
          /and\s+\(\s*select\s+pg_catalog\.cardinality\(public\.sales_excluded_from_document_reading\(array\[p_sale_id\]\)\)\s*\)\s*=\s*0/i,
          "a sale open to the reading of its pieces",
        ],
      ],
    },
    {
      name: "get_sale_lawyer_fact_pages",
      returns:
        /returns\s+table\s*\(\s*fact_key\s+text\s*,\s*document_type\s+text\s*,\s*page_number\s+integer\s*\)/i,
      columns: "column, type and page",
      required: [
        [
          /from\s+app_private\.get_public_sale_lawyer_fact_sources\(p_sale_id\)/i,
          "the rule of the public lawyer mention",
        ],
      ],
    },
    // Visite et DPE acceptés par une personne, ou visite publiée sans relecture (20270105002900) : mêmes accès ; le
    // texte, ses masques et les oppositions viennent de la fonction interne contrôlée plus bas.
    {
      name: "get_sale_accepted_reply_facts",
      returns:
        /returns\s+table\s*\(\s*fact_key\s+text\s*,\s*value\s+text\s*,\s*received_on\s+date\s*,\s*from_lawyer\s+boolean\s*,\s*document_type\s+text\s*,\s*page_number\s+integer\s*,\s*sender_type\s+text\s*\)/i,
      columns: "field, value, reception day, author kind, type and page",
      required: [
        [
          inDisplaySelection(String.raw`fact\.status\s*=\s*'accepted'`),
          "an accepted value read through the display rule",
        ],
        [
          inDisplaySelection(
            String.raw`app_private\.auction_sale_is_publicly_visible\(p_sale_id\)`,
          ),
          "the public catalogue",
        ],
        [inDisplaySelection(accessGate.source), "the access of the caller before any text is read"],
        [
          inDisplaySelection(
            String.raw`\(\s*fact\.reviewed_by\s+is\s+not\s+null\s+or\s+fact\.fact_key\s*=\s*'visit_information'\s*\)`,
          ),
          "a review by a person, except for a visit",
        ],
        [
          /where\s+shown\.value\s+is\s+not\s+null\s+and\s+\(\s*shown\.automatic\s+or\s+shown\.reviewed_by\s+is\s+not\s+null\s*\)/i,
          "a review by a person or an automatic publication",
        ],
      ],
    },
  ];
  const migrationsSql = [...migrationSources].map(([, source]) => source.replace(/--[^\n]*/g, ""));
  for (const { name, returns, columns, required } of lawyerPieceFunctions) {
    const readerPattern = new RegExp(
      `create\\s+or\\s+replace\\s+function\\s+app_private\\.${name}\\s*\\(\\s*p_sale_id\\s+uuid\\s*\\)[\\s\\S]*?\\$function\\$[\\s\\S]*?\\$function\\$\\s*;`,
      "gi",
    );
    let reader = "";
    for (const sql of migrationsSql) {
      for (const match of sql.matchAll(readerPattern)) reader = match[0];
    }
    if (!reader) {
      failures.push(`app_private.${name} is not defined`);
      continue;
    }
    if (!returns.test(reader)) failures.push(`${name} returns more than the ${columns}`);
    if (!/\bsecurity\s+definer\b/i.test(reader) || !/set\s+search_path\s*=\s*''/i.test(reader)) {
      failures.push(`${name} is not SECURITY DEFINER with an empty search_path`);
    }
    if (!accessGate.test(reader)) {
      failures.push(`${name} answers a caller that does not receive the pieces of the sale`);
    }
    for (const [pattern, label] of required) {
      if (!pattern.test(reader)) failures.push(`${name} does not require ${label}`);
    }
    const named = forbiddenColumns.filter((column) =>
      new RegExp(`\\b${column}\\b`, "i").test(reader),
    );
    if (named.length > 0) failures.push(`${name} reads ${named.join(",")}`);
    // raw_payload : la seule trace du noyau de publication, et de cette trace deux clés.
    if (/\braw_payload\b(?!\s*->\s*'information_agent_verified_facts')/i.test(reader)) {
      failures.push(`${name} reads raw_payload outside information_agent_verified_facts`);
    }
    const entryKeys = [...reader.matchAll(/\bentry\.value\b(?!\s*\))(?:\s*->>?\s*'([^']+)')?/gi)]
      .map((match) => match[1] ?? "(entry)")
      .filter((key) => key !== "evidence_asset_id" && key !== "source_page");
    if (entryKeys.length > 0) {
      failures.push(
        `${name} reads ${[...new Set(entryKeys)].join(",")} from the publication trace`,
      );
    }
    const sql = migrationsSql.filter((text) => text.includes(name)).join("\n");
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+app_private\\.${name}\\(uuid\\)\\s+from\\s+public,\\s*anon`,
        "i",
      ).test(sql) ||
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+public\\.${name}\\(uuid\\)\\s+from\\s+public,\\s*anon`,
        "i",
      ).test(sql)
    ) {
      failures.push(`${name} is not closed to public and anon before its grants`);
    }
    for (const grant of sql.match(
      new RegExp(
        `grant\\s[^;]*\\bon\\s+function\\s+(?:app_private|public)\\.${name}\\b[^;]*;`,
        "gi",
      ),
    ) ?? []) {
      const roles = grant.replace(/^[\s\S]*?\bto\b/i, "");
      if (/\b(?:public|anon)\b/i.test(roles)) failures.push(`${name} is granted to public or anon`);
    }
  }

  // La règle d'affichage d'une visite ou d'un DPE : oppositions et masques. Ni elle, ni les fonctions
  // d'administration qui la lisent ne sont ouvertes à un compte.
  const displayPattern =
    /create\s+or\s+replace\s+function\s+app_private\.information_agent_reply_facts_display\s*\([\s\S]*?\$function\$[\s\S]*?\$function\$\s*;/gi;
  const display = migrationsSql.flatMap((sql) => sql.match(displayPattern) ?? []).at(-1) ?? "";
  for (const [pattern, label] of [
    [
      /information_agent_reply_facts_display\s*\(\s*p_fact_ids\s+uuid\[\]\s*\)[\s\S]*\bwhere\s+fact\.id\s*=\s*any\s*\(\s*p_fact_ids\s*\)\s+and\b/i,
      "the identifiers chosen by its caller",
    ],
    [identityOppositionGate, "no opposition by identity"],
    [opposedCaseGate, "the common rule of the opposed recipients"],
    [/contact\.opposition_status\s*=\s*'opposed'/i, "no opposed contact"],
    [/'last_inbound_contact_opposed',\s*'false'\)\s*=\s*'false'/i, "no opposition on the case"],
    [
      /in\s+\(\s*'record_opposition',\s*'wrong_recipient'\s*\)/i,
      "no message handled as an opposition",
    ],
    [
      /app_private\.information_agent_visit_display_text\(fact\.display_value\)/i,
      "the masked text of a visit",
    ],
    [
      /when\s+published\.automatic\s+then\s+app_private\.information_agent_visit_slots_text\(/i,
      "the rewritten slots of a visit published without review",
    ],
    [
      /select\s+fact\.fact_key\s*=\s*'visit_information'\s+and\s+fact\.status\s*=\s*'accepted'\s+and\s+fact\.reviewed_by\s+is\s+null\s+and\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_fact_publications\s+publication\s+where\s+publication\.fact_id\s*=\s*fact\.id\s+and\s+publication\.actor_kind\s*=\s*'auto'\s*\)\s+as\s+automatic/i,
      "the trace of an automatic publication",
    ],
    [
      /and\s+not\s+\(\s*published\.automatic\s+and\s+app_private\.information_agent_visit_outdated\(fact\.id\)\s*\)/i,
      "the withdrawal of an outdated visit",
    ],
  ]) {
    if (!pattern.test(display)) {
      failures.push(`information_agent_reply_facts_display does not require ${label}`);
    }
  }
  for (const name of [
    "app_private.information_agent_reply_facts_display",
    "app_private.information_agent_visit_display_text",
    "public.preview_information_agent_reply_facts",
    "public.list_sale_accepted_reply_facts",
    "public.withdraw_sale_accepted_reply_fact",
  ]) {
    const target = name.replace(".", "\\.");
    const statements = (verb) =>
      migrationsSql.flatMap(
        (sql) =>
          sql.match(
            new RegExp(`${verb}\\s[^;]*\\bon\\s+function\\s+${target}\\s*\\([^;]*;`, "gi"),
          ) ?? [],
      );
    const rolesOf = (statement) => statement.slice(statement.lastIndexOf(")"));
    const closed = statements("revoke").some((statement) =>
      ["public", "anon", "authenticated"].every((role) =>
        new RegExp(`\\b${role}\\b`, "i").test(rolesOf(statement)),
      ),
    );
    const opened = statements("grant").some((statement) =>
      /\b(?:public|anon|authenticated)\b/i.test(rolesOf(statement)),
    );
    if (!closed || opened) failures.push(`${name} is open to an account or a visitor`);
  }
}

// Pièce transmise jamais diffusée (politique 2026-11-29.1, 20261212100100) : une pièce acceptée par l'agent
// d'information n'est jamais écrite dans public.auction_documents, que servent v_auction_sales_app,
// v_auction_sales_unlocked, les comptages de pièces et les RPC de la fiche. La DERNIÈRE définition du noyau de
// publication et celle de la RPC de relecture (qui écrivait la pièce avant 20261114100000), toutes migrations
// confondues et commentaires retirés, n'insèrent ni ne modifient aucune ligne de auction_documents.
{
  const writers = [
    "app_private.apply_information_agent_fact",
    "public.review_information_agent_fact_candidate",
  ];
  for (const writer of writers) {
    const pattern = new RegExp(
      `create\\s+or\\s+replace\\s+function\\s+${writer.replace(".", "\\.")}\\s*\\([\\s\\S]*?\\bas\\s+(\\$[a-z_]*\\$)[\\s\\S]*?\\1\\s*;`,
      "gi",
    );
    let definition = "";
    for (const [, source] of migrationSources) {
      for (const match of source.replace(/--[^\n]*/g, "").matchAll(pattern)) definition = match[0];
    }
    if (!definition) {
      failures.push(`${writer} is not defined`);
    } else if (
      /\b(?:insert\s+into|update|delete\s+from)\s+public\.auction_documents\b/i.test(definition)
    ) {
      failures.push(
        `${writer} writes public.auction_documents: a piece transmitted to the information agent is never served`,
      );
    }
  }
}

// Plafond des ventes notariales: the conditions of a notarial sale reach the browser of an Analyse
// account (v_auction_sales_app) and of an account that unlocked the sale (v_auction_sales_unlocked)
// through one allow-list function, never through raw_payload, and never to the discovery view (an
// account that did not unlock the sale). The reserved conditions (adjudication price, floor price,
// price reduction, last possible offer, deposit terms, session date, negotiation fee amount) are
// never copied.
const saleConditionsName = "20261103110000_sale_conditions_public_projection.sql";
const saleConditionsSql = (migrationSources.get(saleConditionsName) ?? "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/--[^\n]*/g, "");
if (!saleConditionsSql) {
  failures.push("The sale conditions migration is missing");
} else {
  const projection =
    /create\s+or\s+replace\s+function\s+app_private\.public_sale_conditions\([^)]*\)[\s\S]*?\$\$;/i.exec(
      saleConditionsSql,
    )?.[0] ?? "";
  const allowedConditionKeys = [
    "adjudication_type",
    "advertising_fees_eur",
    "deposit_eur",
    "first_offer_eur",
    "negotiation_fee_payer",
    "negotiation_fee_rate",
    "origin",
    "overbid_allowed",
    "price_nature",
    "procedure",
  ];
  const projectedKeys = [...projection.matchAll(/'(\w+)',\s*case\b/gi)]
    .map((match) => match[1])
    .sort();
  if (!projection) {
    failures.push("public_sale_conditions is not defined by the sale conditions migration");
  } else {
    if (projectedKeys.join(",") !== allowedConditionKeys.join(",")) {
      failures.push(
        `public_sale_conditions projects ${projectedKeys.join(",")} instead of the allow-list ${allowedConditionKeys.join(",")}`,
      );
    }
    if (
      !/security\s+invoker/i.test(projection) ||
      !/set\s+search_path\s*=\s*''/i.test(projection)
    ) {
      failures.push("public_sale_conditions is not SECURITY INVOKER with an empty search_path");
    }
    // The function reads raw_payload, which changes: it is STABLE, never IMMUTABLE.
    if (/\bimmutable\b/i.test(projection)) {
      failures.push("public_sale_conditions must be STABLE, not IMMUTABLE");
    }
    // Every key read from the source conditions (`conditions -> 'x'`, `->> 'x'`, `#> '{x}'`) must be
    // an allowed key: a key that is read but not projected today could be projected by a later edit
    // without the allow-list above noticing, and a reserved key must never be read at all.
    const readConditionKeys = [
      ...projection.matchAll(/\bconditions\s*(?:->>?|#>>?)\s*'([^']+)'/gi),
    ].map((match) => match[1]);
    const unexpectedReads = [...new Set(readConditionKeys)].filter(
      (key) => !allowedConditionKeys.includes(key),
    );
    if (unexpectedReads.length > 0) {
      failures.push(
        `public_sale_conditions reads ${unexpectedReads.join(",")} from the conditions, outside the allow-list`,
      );
    }
    // raw_payload itself is read in two places only: the conditions object and the price nature.
    const rawPayloadReads = [
      ...projection.matchAll(/\bp_raw_payload\s*(?:->>?|#>>?)\s*'([^']+)'/gi),
    ].map((match) => match[1]);
    const allowedPayloadReads = [
      "{source_property_features,sale_conditions}",
      "starting_price_nature",
    ];
    const unexpectedPayloadReads = [...new Set(rawPayloadReads)].filter(
      (key) => !allowedPayloadReads.includes(key),
    );
    if (unexpectedPayloadReads.length > 0) {
      failures.push(
        `public_sale_conditions reads ${unexpectedPayloadReads.join(",")} from raw_payload, outside the allow-list`,
      );
    }
    if (!/in\s*\(\s*'ADJUDICATION'\s*,\s*'LICITATION'\s*,\s*'SAISIE'\s*\)/.test(projection)) {
      failures.push("public_sale_conditions must limit origin to the values the pipeline writes");
    }
    // Only a source whose raw_payload is small and known (notaires) is read by the views.
    if (
      !/CASE\s+WHEN\s+s\.source_name\s*=\s*''notaires''\s+THEN\s+app_private\.public_sale_conditions\(s\.raw_payload\)/i.test(
        saleConditionsSql,
      )
    ) {
      failures.push("The views must call public_sale_conditions only for source_name = notaires");
    }
    for (const reserved of [
      "adjudication_price_eur",
      "floor_price_eur",
      "last_offer_eur",
      "price_reduction",
      "deposit_transfer_terms",
      "deposit_deadline_time",
      "session_at",
      "negotiation_fee_eur",
      "negotiation_fee_amount",
    ]) {
      if (projection.includes(reserved)) {
        failures.push(`public_sale_conditions copies the reserved condition ${reserved}`);
      }
    }
  }
  if (
    !/revoke\s+all\s+on\s+function\s+app_private\.public_sale_conditions\(pg_catalog\.jsonb\)\s+from\s+public,\s*anon,\s*authenticated/i.test(
      saleConditionsSql,
    ) ||
    !/grant\s+execute\s+on\s+function\s+app_private\.public_sale_conditions\(pg_catalog\.jsonb\)\s+to\s+authenticated,\s*service_role/i.test(
      saleConditionsSql,
    ) ||
    /grant\s+execute\s+on\s+function\s+app_private\.public_sale_conditions\([^)]*\)\s+to\s+[^;]*\banon\b/i.test(
      saleConditionsSql,
    )
  ) {
    failures.push("public_sale_conditions is not closed to anon and open to authenticated only");
  }
  const rewrittenViews =
    /relname\s+in\s*\(([^)]*)\)/i
      .exec(saleConditionsSql)?.[1]
      ?.match(/'(\w+)'/g)
      ?.map((name) => name.replaceAll("'", ""))
      .sort() ?? [];
  if (rewrittenViews.join(",") !== "v_auction_sales_app,v_auction_sales_unlocked") {
    failures.push(
      "The sale conditions migration must add sale_conditions to v_auction_sales_app and v_auction_sales_unlocked only",
    );
  }
}
for (const [name, source] of migrationSources) {
  const sql = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const discoveryView =
    /create\s+or\s+replace\s+view\s+public\.v_auction_sales_discovery\b[\s\S]*?;/i.exec(sql)?.[0] ??
    "";
  if (/sale_conditions/i.test(discoveryView)) {
    failures.push(
      `${name} gives sale_conditions to the discovery view (accounts that did not unlock)`,
    );
  }
}
if (
  !/redactReadingTexts\(\s*mapDocumentReading\(/.test(documentReadingServer) ||
  !/import\s*\{\s*redactPersonalText\s*\}\s*from\s*"@\/lib\/personal-data-filter"/.test(
    documentReadingRedaction,
  ) ||
  (documentReadingRedaction.match(/redactPersonalText\(point\./g) ?? []).length !== 3
) {
  failures.push("document reading quotes reach the page without the personal-data filter");
}

// Classement de /sales par complétude: the numeric score of a listing stays in the database. Browser
// roles read the tier only (via the search views and the public RPC), the table is written by
// service_role alone.
const completenessMigration = await readFile(
  new URL(
    "../supabase/migrations/20261024100000_listing_completeness_ranking.sql",
    import.meta.url,
  ),
  "utf8",
);
if (
  !/alter\s+table\s+public\.auction_sale_listing_completeness\s+enable\s+row\s+level\s+security/i.test(
    completenessMigration,
  )
) {
  failures.push("The listing completeness table does not enable RLS");
}
if (
  !/revoke\s+all\s+on\s+table\s+public\.auction_sale_listing_completeness\s+from\s+public,\s*anon,\s*authenticated/i.test(
    completenessMigration,
  )
) {
  failures.push("The listing completeness table is not closed to anon and authenticated");
}
if (
  completenessMigration
    .split(";")
    .some(
      (statement) =>
        /^\s*(?:--[^\n]*\n\s*)*grant\s/i.test(statement) &&
        /\bpublic\.auction_sale_listing_completeness\b/i.test(statement) &&
        /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
    )
) {
  failures.push("The listing completeness table is granted to a browser role");
}
if (
  /create\s+policy[^;]*auction_sale_listing_completeness[^;]*\bto\s+(?:public|anon|authenticated)\b/i.test(
    completenessMigration,
  )
) {
  failures.push("The listing completeness table has a policy for a browser role");
}
// Every column the search views and the public RPC publish is the tier: the score, its inputs and
// the policy version never appear in a select list or a RETURNS TABLE.
const publishesMoreThanTier = (sql) =>
  /returns\s+table\s*\([^)]*\b(?:score|input_fingerprint|policy_version|evaluated_at)\b/i.test(
    sql,
  ) || /\bcompleteness\.(?:score|input_fingerprint|policy_version|evaluated_at)\b/i.test(sql);
if (publishesMoreThanTier(completenessMigration)) {
  failures.push("The listing completeness migration publishes more than the tier");
}
// The public RPC runs the bodies of the last migration that defines its internal functions: every
// later definition of app_private.search_auction_sales_preview_v3 / _v4 passes the same check.
for (const [file, sql] of migrationSources) {
  if (
    file.slice(0, 14) > "20261024100000" &&
    /create\s+(?:or\s+replace\s+)?function\s+app_private\.search_auction_sales_preview_v[34]\s*\(/i.test(
      sql,
    ) &&
    publishesMoreThanTier(sql)
  ) {
    failures.push(
      `${file} redefines the public search and publishes more than the completeness tier`,
    );
  }
}
if (
  !/create\s+or\s+replace\s+function\s+app_private\.sale_completeness_tier\(p_sale_id\s+uuid\)\s*returns\s+smallint\s+language\s+sql\s+stable\s+security\s+definer\s+set\s+search_path\s*=\s*''/i.test(
    completenessMigration,
  )
) {
  failures.push("sale_completeness_tier is not SECURITY DEFINER with a fixed search_path");
}
if (
  !/create\s+or\s+replace\s+view\s+public\.v_auction_sales_discovery_search\s+with\s*\(\s*security_invoker\s*=\s*false\s*,\s*security_barrier\s*=\s*true\s*\)/i.test(
    completenessMigration,
  )
) {
  failures.push("v_auction_sales_discovery_search lost its security barrier");
}

// Pépites (règle pepite-v1, 26/10/2026) : le calcul ne dépend jamais de la publicité ni du score interne.
// `investment_score`, les données d'avocat et de sponsoring, et le profil de l'utilisateur n'entrent pas
// dans la règle. Le contrôle d'indépendance de l'administration (src/lib/admin-pepites.ts) lit les encarts
// pour MESURER la part des pépites sponsorisées : il est volontairement hors de cette liste, et aucun module
// de la règle ne l'importe.
// Pour chaque module de la règle : (1) aucun module atteignable par ses imports `@/…` ou relatifs n'a un
// chemin (depuis src/) qui évoque les avocats, le sponsoring, les encarts ou le contrôle d'indépendance de
// l'administration (`admin-pepites`) ; (2) le texte, commentaires retirés, de chaque module atteint qui
// appartient au calcul (`src/lib/pepite*`, `src/lib/sale-pepites-batch.ts`, et le module d'entrée) ne lit ni
// `investment_score` ni une colonne d'avocat ou de sponsoring (les fichiers de types générés, qui
// décrivent toutes les colonnes, n'en font pas partie) ; (3) un import `@/…` qui ne se résout pas fait
// échouer le contrôle : sinon un module renommé sortirait silencieusement du parcours.
{
  const pepiteRuleModules = [
    "src/lib/pepite-policy.ts",
    "src/lib/pepite-input.ts",
    "src/lib/pepite-reasons.ts",
    // Règle pepite-v1.2 (29/10/2026) : DPE, marché local, pièces lues (copropriété), badges et leurs lectures.
    // Chacun est un point d'entrée du contrôle (son propre texte et tout ce qu'il importe) : aucun ne lit d'avocat,
    // de sponsoring ni `investment_score`.
    "src/lib/pepite-energy.ts",
    "src/lib/pepite-market.ts",
    "src/lib/pepite-copro.ts",
    "src/lib/pepite-badges.ts",
    "src/lib/pepite-context.server.ts",
    "src/lib/flood-risk.ts",
    "src/lib/sale-pepites-batch.ts",
    "src/app/api/cron/sale-pepites/route.ts",
  ];
  const forbiddenModule = /lawyer|sponsor|featured|placement|admin-pepites/i;
  const computationModule = /^src\/lib\/(?:pepite[^/]*|sale-pepites-batch)\.tsx?$/;
  const forbiddenRead =
    /\b(?:investment_score|investment_summary|score_factors|score_confidence|lawyer_name|lawyer_contact|referenced_lawyers|paid_placement\w*|lawyer_placement\w*|sponsor\w*)\b|\blawyer-placement-label\b/i;
  const sourceRoot = new URL("../src/", import.meta.url);
  const relativeToSrc = (path) => path.slice(path.indexOf("/src/") + 1);
  const resolveModule = async (specifier, fromPath) => {
    let base;
    if (specifier.startsWith("@/")) base = new URL(specifier.slice(2), sourceRoot).pathname;
    else if (specifier.startsWith(".")) base = new URL(specifier, `file://${fromPath}`).pathname;
    else return null;
    for (const candidate of [
      `${base}.ts`,
      `${base}.tsx`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
      base,
    ]) {
      try {
        await readFile(candidate);
        // Un fichier qui n'est pas du TypeScript (JSON, style) existe, mais n'a pas d'imports à suivre.
        return /\.tsx?$/.test(candidate) ? candidate : "";
      } catch {
        // essai suivant
      }
    }
    return undefined;
  };
  for (const relativePath of pepiteRuleModules) {
    const entry = new URL(`../${relativePath}`, import.meta.url).pathname;
    const seen = new Set();
    const pending = [entry];
    while (pending.length) {
      const path = pending.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      const reached = relativeToSrc(path);
      if (forbiddenModule.test(reached)) {
        failures.push(
          `${relativePath} reaches ${reached}: the pepite rule must not depend on lawyer, sponsoring or pepite administration modules`,
        );
        continue;
      }
      const text = await readFile(path, "utf8");
      const code = stripComments(text);
      if ((path === entry || computationModule.test(reached)) && forbiddenRead.test(code)) {
        failures.push(
          `${relativePath} reaches ${reached}, which reads investment_score, lawyer or sponsoring data: they never enter the pepite rule`,
        );
      }
      for (const match of code.matchAll(
        /(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g,
      )) {
        const specifier = match[1] ?? match[2] ?? match[3];
        const resolved = await resolveModule(specifier, path);
        if (resolved === undefined) {
          if (specifier.startsWith("@/") || specifier.startsWith(".")) {
            failures.push(
              `${relativePath}: ${reached} imports ${specifier}, which cannot be resolved: the independence check cannot follow it`,
            );
          }
        } else if (resolved) pending.push(resolved);
      }
    }
  }
}

// Pépites, affichage (lot B2, 26/10/2026) : aucun montant ne part sans le droit au plafond. Le détail
// (plafond de référence, prix probable, fourchette, ratio) est dans une table privée ; seule la route
// `GET /api/sales/[id]/pepite` le lit, et seulement après avoir vérifié le droit pour CETTE vente. Le niveau
// « criteria » (ouvert aux visiteurs) ne reçoit que les noms des critères. Contrôles :
// (1) le premier bloc `if (detailRequested) { … }` de la route exige une session (`requireSupabaseAuthContext`)
//     puis, avec `await`, `assertFeatureEntitlementVia(auth, "property.bidCeiling", …, { saleId })` : la clé du
//     droit, l'`await` et la vente font partie du contrôle, et le contrôle est DANS ce bloc ;
// (2) ce bloc précède la lecture de la ligne privée (`readStoredPepite(`) ;
// (3) `pepiteDetailView(` n'est appelé que dans un bloc `if (detailRequested)`, où toute réponse porte
//     `PRIVATE_HEADERS` et jamais `PUBLIC_HEADERS` ; `PRIVATE_HEADERS` contient `private, no-store` ;
// (4) aucun fichier de `src/` hors liste blanche ne nomme la table privée `auction_sale_pepites` (commentaires
//     retirés) : les tests, les types générés, le traitement horaire, l'administration et la lecture de la route ;
// (5) la route publique de la liste et le module de lecture de la liste ne lisent ni la table privée ni son détail ;
// (6) les modules du navigateur n'importent ni la règle ni un client de service (la règle reste hors du
//     JavaScript du site, et un montant ne peut pas être recalculé côté navigateur).
{
  const read = async (relativePath) =>
    stripComments(await readSourceText(new URL(`../${relativePath}`, import.meta.url)));
  const compact = (text) => text.replace(/\s+/g, "");
  // Le contenu du bloc `{ … }` dont l'accolade ouvrante est à `open` (accolades des chaînes ignorées).
  const balancedBlock = (text, open) => {
    let depth = 0;
    let quote = null;
    for (let index = open; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        if (char === "\\") index += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return { start: open, end: index, body: text.slice(open + 1, index) };
      }
    }
    return null;
  };
  const detailBlocks = (text) =>
    [...text.matchAll(/if\s*\(\s*detailRequested\s*\)\s*\{/g)]
      .map((match) => balancedBlock(text, match.index + match[0].length - 1))
      .filter(Boolean);

  const routePath = "src/app/api/sales/[id]/pepite/route.ts";
  const route = await read(routePath);
  const blocks = detailBlocks(route);
  const guard = blocks[0];
  const guardText = guard ? compact(guard.body) : "";
  if (
    !guard ||
    !guardText.includes("requireSupabaseAuthContext(") ||
    !guardText.includes('awaitassertFeatureEntitlementVia(auth,"property.bidCeiling"') ||
    !guardText.includes("{saleId}")
  ) {
    failures.push(
      `${routePath} must, inside its first detailRequested block, require a session then await assertFeatureEntitlementVia(auth, "property.bidCeiling", …, { saleId })`,
    );
  }
  const storedRead = route.indexOf("readStoredPepite(");
  if (!guard || storedRead < 0 || guard.end > storedRead) {
    failures.push(`${routePath} reads the stored pepite before the right is checked`);
  }
  const privateHeaders = /const\s+PRIVATE_HEADERS\s*=\s*\{[^}]*\}/.exec(route)?.[0] ?? "";
  if (!privateHeaders.includes("private, no-store")) {
    failures.push(`${routePath}: PRIVATE_HEADERS must carry cache-control "private, no-store"`);
  }
  for (const call of route.matchAll(/pepiteDetailView\(/g)) {
    const inside = blocks.find((block) => call.index > block.start && call.index < block.end);
    if (!inside) {
      failures.push(`${routePath} builds the pepite detail outside a detailRequested block`);
    } else if (!inside.body.includes("PRIVATE_HEADERS") || inside.body.includes("PUBLIC_HEADERS")) {
      failures.push(
        `${routePath}: the detail block must answer with PRIVATE_HEADERS only, never PUBLIC_HEADERS`,
      );
    }
  }
  if (!route.includes("pepiteDetailView(")) {
    failures.push(`${routePath} no longer builds the detail through pepiteDetailView`);
  }

  // (4) Liste blanche de la table privée.
  const privateTableAllowed = new Set([
    "src/lib/sale-pepite.server.ts",
    "src/lib/sale-pepites-batch.ts",
    "src/lib/admin-pepites.ts",
    "src/integrations/supabase/types.ts",
  ]);
  const sourceFiles = await srcCodeFiles();
  for (const { path: relativePath, code } of sourceFiles) {
    if (privateTableAllowed.has(relativePath)) continue;
    if (code.includes("auction_sale_pepites")) {
      failures.push(
        `${relativePath} names the private table auction_sale_pepites: only the pepite server read, the hourly batch and the administration may`,
      );
    }
  }

  // (4 bis) Liste blanche de la table privée du risque d'inondation (règle pepite-v2) : seuls le magasin du
  // traitement planifié (lectures et écritures, rôle de service) et les types générés la nomment. Le calcul des
  // pépites, la route publique, l'administration et le navigateur ne la lisent jamais : le calcul lit le verdict par
  // le magasin, et le seul fait public (« exposé ») sort de la fonction `list_public_pepite_flood_exposed_ids`.
  const floodTableAllowed = new Set([
    "src/lib/flood-risk-store.server.ts",
    "src/integrations/supabase/types.ts",
  ]);
  for (const { path: relativePath, code } of sourceFiles) {
    if (floodTableAllowed.has(relativePath)) continue;
    if (code.includes("auction_sale_flood_risk")) {
      failures.push(
        `${relativePath} names the private table auction_sale_flood_risk: only the flood risk store may (the pepite rule reads the verdict through it, never the table)`,
      );
    }
  }

  // (4 bis bis) Marché local de la règle pepite-v1.2 : l'agrégat `commune_market_trends` (table privée de
  // `app_private`, lue par `get_commune_market_trends`) n'est nommé que par le module de lecture de la règle
  // (`pepite-context.server.ts`) et les types générés. Ni le navigateur, ni une route publique, ni l'administration
  // ne le lisent.
  const marketTableAllowed = new Set([
    "src/lib/pepite-context.server.ts",
    "src/integrations/supabase/types.ts",
  ]);
  for (const { path: relativePath, code } of sourceFiles) {
    if (marketTableAllowed.has(relativePath)) continue;
    if (code.includes("commune_market_trends")) {
      failures.push(
        `${relativePath} names the private commune_market_trends aggregate: only the pepite context reader may`,
      );
    }
  }

  // (4 ter) Liste blanche des modules qui importent le magasin de la table d'inondation : le traitement planifié,
  // la recopie des communes et le calcul des pépites (lecture des verdicts) ; rien d'autre, ni le navigateur, ni
  // une route publique, ni l'administration.
  const floodStoreImporters = new Set([
    "src/lib/sale-pepites-batch.ts",
    "src/lib/sale-flood-risk-batch.ts",
    "src/lib/sale-communes-sync.server.ts",
  ]);
  for (const { path: relativePath, code } of sourceFiles) {
    if (relativePath === "src/lib/flood-risk-store.server.ts") continue;
    if (floodStoreImporters.has(relativePath)) continue;
    if (/flood-risk-store\.server/.test(code)) {
      failures.push(
        `${relativePath} imports the flood risk store: only the flood batch, the commune sync and the pepite batch may`,
      );
    }
  }

  // (4 ter bis) Dossier du terrain gardé par vente : la parcelle d'un bien est un droit de l'offre ou du déblocage. Le
  // magasin est le seul à nommer la table, et seuls le service et la préparation planifiée l'importent ; le service, qui
  // ne contrôle aucun droit, n'est importé que par la préparation et par les trois routes, après leurs droits et la
  // visibilité de la vente. Aucune vue ni fonction de la base ne nomme la table.
  {
    const batch = "src/lib/sale-land-report-batch.ts";
    const service = "src/lib/sale-land-report.server.ts";
    const routes = ["land-report", "land-summary", "land-photo"].map(
      (name) => `src/app/api/v1/sales/[id]/${name}/route.ts`,
    );
    for (const [pattern, allowed, what] of [
      [
        "auction_sale_land_reports",
        ["src/lib/land-report-store.server.ts", "src/integrations/supabase/types.ts"],
        "names the private table auction_sale_land_reports: only the land report store may",
      ],
      [
        "land-report-store.server",
        [service, batch],
        "imports the land report store: only the land report service and its batch may",
      ],
      [
        "sale-land-report.server",
        [...routes, batch],
        "imports the land report service, which checks no right: only its three routes and its batch may",
      ],
    ]) {
      for (const { path: relativePath, code } of sourceFiles) {
        if (code.includes(pattern) && !allowed.includes(relativePath)) {
          failures.push(`${relativePath} ${what}`);
        }
      }
    }
    for (const route of routes) {
      const code = sourceFiles.find((file) => file.path === route)?.code ?? "";
      const body = code.slice(code.indexOf("export const GET"));
      const steps = [
        /\bawait requireSupabaseAuthContext\(/,
        // Seul, ou en tête d'un groupe attendu ; `void` ou un appel non attendu laisserait passer un refus.
        /\bawait (?:Promise\.all\(\[\s*)?assertLandReportAccess\(/,
        /\bawait getSaleForDoor\(/,
        route.includes("land-report") ? /\bopenLandReport\(/ : /\breadLandSummary\(/,
      ].map((call) => body.search(call));
      if (steps.some((at, index) => at < 0 || (index > 0 && at < steps[index - 1]))) {
        failures.push(
          `${route} must check the session, the rights, then the visibility of the sale before it reads the land report`,
        );
      }
    }
    for (const [name, source] of migrationSources) {
      const sql = stripSqlComments(source);
      if (!sql.includes("auction_sale_land_reports")) continue;
      const { definitions, unreadable } = functionDefinitions(sql);
      const readByView = sql
        .split(/(?=\bcreate\b)/i)
        .some(
          (statement) =>
            /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary|materialized|recursive)\s+)*view\b/i.test(
              statement,
            ) && statement.includes("auction_sale_land_reports"),
        );
      // Une fonction illisible dans un fichier qui nomme la table est refusée : rien ne prouve qu'elle ne la lit pas.
      if (
        readByView ||
        unreadable.length ||
        definitions.some(({ body }) => body.includes("auction_sale_land_reports"))
      ) {
        failures.push(
          `${name} reads public.auction_sale_land_reports in a view or a function: the land report is served by its two routes only`,
        );
      }
    }
  }

  // (4 quater) Contrôle SQL des migrations de l'inondation : RLS activée, aucun droit pour anon ni authenticated,
  // et les enveloppes publiques ne sont jamais SECURITY DEFINER (une fonction définer de public exécutable par
  // anon est refusée par supabase/tests/441_function_privileges.sql).
  {
    const sql = async (file) => {
      try {
        return (
          await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8")
        ).replace(/--[^\n]*/g, "");
      } catch {
        return null;
      }
    };
    for (const [file, table] of [
      ["20261106100200_sale_flood_risk.sql", "auction_sale_flood_risk"],
      ["20261106100500_sale_flood_risk_lease.sql", "sale_flood_risk_lease"],
    ]) {
      const text = await sql(file);
      if (text == null) {
        failures.push(`${file} is missing: the flood risk migrations must exist`);
        continue;
      }
      if (
        !new RegExp(
          `alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`,
          "i",
        ).test(text)
      ) {
        failures.push(`${file} does not enable row level security on public.${table}`);
      }
      if (/\bgrant\b[^;]*\bto\b[^;]*\b(?:anon|authenticated|public)\b/i.test(text)) {
        failures.push(
          `${file} grants a right on the flood risk objects to anon, authenticated or public`,
        );
      }
    }
    const exposed = await sql("20261106100400_pepite_flood_exposed_ids.sql");
    if (exposed == null) {
      failures.push("20261106100400_pepite_flood_exposed_ids.sql is missing");
    } else {
      const wrapper =
        /create\s+or\s+replace\s+function\s+public\.list_public_pepite_flood_exposed_ids\s*\(\s*\)([\s\S]*?)\$function\$\s*;/i.exec(
          exposed,
        );
      if (!wrapper) {
        failures.push(
          "public.list_public_pepite_flood_exposed_ids is not defined in its migration",
        );
      } else if (/security\s+definer/i.test(wrapper[1].split("$function$")[0])) {
        failures.push(
          "public.list_public_pepite_flood_exposed_ids must not be SECURITY DEFINER (use the app_private definer)",
        );
      }
    }
    const lease = await sql("20261106100500_sale_flood_risk_lease.sql");
    if (lease != null && /security\s+definer/i.test(lease)) {
      failures.push(
        "20261106100500_sale_flood_risk_lease.sql must not define SECURITY DEFINER functions",
      );
    }

    // Marché local (règle pepite-v1.2) : l'agrégat est privé (RLS, aucun droit pour anon, authenticated ni public),
    // son recalcul est un SECURITY DEFINER à chemin de recherche vide, et la lecture publique ne l'est jamais.
    const trendsFile = "20261109130100_commune_market_trends.sql";
    const trends = await sql(trendsFile);
    if (trends == null) {
      failures.push(`${trendsFile} is missing: the commune market trends migration must exist`);
    } else {
      if (
        !/alter\s+table\s+app_private\.commune_market_trends\s+enable\s+row\s+level\s+security/i.test(
          trends,
        )
      ) {
        failures.push(`${trendsFile} does not enable row level security on the aggregate`);
      }
      if (/\bgrant\b[^;]*\bto\b[^;]*\b(?:anon|authenticated|public)\b/i.test(trends)) {
        failures.push(
          `${trendsFile} grants a right on the commune market trends objects to anon, authenticated or public`,
        );
      }
      const refresh =
        /create\s+or\s+replace\s+function\s+app_private\.refresh_commune_market_trends\s*\([^)]*\)([\s\S]*?)\$function\$/i.exec(
          trends,
        );
      if (
        !refresh ||
        !/security\s+definer/i.test(refresh[1]) ||
        !/set\s+search_path\s*=\s*''/i.test(refresh[1])
      ) {
        failures.push(
          "app_private.refresh_commune_market_trends must be SECURITY DEFINER with an empty search_path",
        );
      }
      const wrapper =
        /create\s+or\s+replace\s+function\s+public\.get_commune_market_trends\s*\([^)]*\)([\s\S]*?)\$function\$/i.exec(
          trends,
        );
      if (!wrapper) {
        failures.push("public.get_commune_market_trends is not defined in its migration");
      } else if (/security\s+definer/i.test(wrapper[1])) {
        failures.push("public.get_commune_market_trends must not be SECURITY DEFINER");
      }
    }
  }

  for (const relativePath of [
    "src/app/api/catalogue/pepites/route.ts",
    "src/lib/pepite-sale-ids.ts",
    "src/lib/search/pepite-filter.ts",
  ]) {
    if (
      /auction_sale_pepites|supabaseAdmin|\.details\b|referenceCeiling|probablePrice/.test(
        await read(relativePath),
      )
    ) {
      failures.push(
        `${relativePath} reads the private pepite table or its details: the public list carries identifiers only`,
      );
    }
  }
  for (const relativePath of [
    "src/components/PepiteBadge.tsx",
    "src/components/sale-detail/PepiteBlock.tsx",
    "src/components/sale-detail/PepiteBlockLazy.tsx",
    "src/hooks/use-sale-pepite.ts",
    "src/lib/client-api/sale-pepite.ts",
    "src/lib/search/pepite-filter.ts",
    "src/lib/pepite-copy.ts",
    "src/lib/pepite-flood-copy.ts",
  ]) {
    if (
      /@\/lib\/pepite-policy|@\/lib\/pepite-reasons|@\/lib\/pepite-input|client\.server|sale-pepite\.server/.test(
        await read(relativePath),
      )
    ) {
      failures.push(
        `${relativePath} imports the pepite rule or a server module: the browser never computes or reads an amount`,
      );
    }
  }
}

// Photos principales hébergées (test du 16/10/2026): the bucket serves only re-encoded WebP files by
// public URL, the table is closed to the browser roles, the site reads copies through one definer
// function keyed by a source URL it already knows, and the files leave with the sale through the
// retention queue.
const [salePhotosMigration, saleRetentionSource] = await Promise.all([
  readFile(
    new URL("../supabase/migrations/20261026100000_sale_photo_mirrors.sql", import.meta.url),
    "utf8",
  ),
  readFile(new URL("../src/lib/sale-retention.ts", import.meta.url), "utf8"),
]);
if (
  !/insert\s+into\s+storage\.buckets[\s\S]*?'sale-photos'[\s\S]*?\btrue\b[\s\S]*?2097152[\s\S]*?array\['image\/webp'\]/i.test(
    salePhotosMigration,
  )
) {
  failures.push("The sale-photos bucket is not limited to 2 MB of image/webp");
}
if (
  /create\s+policy[\s\S]{0,500}?on\s+storage\.objects[\s\S]{0,500}?sale-photos/i.test(
    salePhotosMigration,
  )
) {
  failures.push("The sale-photos bucket has a browser-facing Storage policy");
}
if (
  !/alter\s+table\s+public\.sale_photos\s+enable\s+row\s+level\s+security/i.test(
    salePhotosMigration,
  )
) {
  failures.push("sale_photos does not enable RLS");
}
if (
  !/revoke\s+all\s+on\s+table\s+public\.sale_photos\s+from\s+public,\s*anon,\s*authenticated/i.test(
    salePhotosMigration,
  )
) {
  failures.push("sale_photos is not closed to anon and authenticated");
}
if (
  salePhotosMigration
    .split(";")
    .some(
      (statement) =>
        /^\s*(?:--[^\n]*\n\s*)*grant\s/i.test(statement) &&
        /\bpublic\.sale_photos\b/i.test(statement) &&
        /\bto\s+(?:public|anon|authenticated)\b/i.test(statement),
    ) ||
  /create\s+policy[^;]*\bsale_photos\b/i.test(salePhotosMigration)
) {
  failures.push("sale_photos is granted or exposed by a policy to a browser role");
}
const salePhotoReader =
  /create\s+or\s+replace\s+function\s+app_private\.sale_photo_mirrors\([^)]*\)[\s\S]*?\$function\$;/i.exec(
    salePhotosMigration,
  )?.[0];
if (
  !salePhotoReader ||
  !/security\s+definer\s+set\s+search_path\s*=\s*''/i.test(salePhotoReader) ||
  !/photo\.status\s*=\s*'stored'/i.test(salePhotoReader) ||
  !/p_source_urls\[1:100\]/i.test(salePhotoReader)
) {
  failures.push(
    "sale_photo_mirrors is not a bounded SECURITY DEFINER reader of the stored copies only",
  );
}
if (
  /function\s+public\.sale_photo_mirrors\([^)]*\)\s*returns\s+table\s*\([^)]*\)[^$]*?security\s+definer/i.test(
    salePhotosMigration,
  )
) {
  failures.push("public.sale_photo_mirrors is SECURITY DEFINER (use the app_private wrapper)");
}
if (
  !/after\s+delete\s+on\s+public\.sale_photos[\s\S]*?enqueue_sale_photo_files_for_deletion/i.test(
    salePhotosMigration,
  ) ||
  !/check\s*\(bucket\s+in\s*\([^)]*'sale-photos'[^)]*\)\)/i.test(salePhotosMigration)
) {
  failures.push("Deleting a sale photo does not queue its files for removal");
}
if (!/"sale-photos"/.test(saleRetentionSource)) {
  failures.push("The retention worker does not accept the sale-photos bucket");
}

// Offre de lancement (19/10/2026): a single read-only switch in the database decides whether a free
// account has the Analyse access. The table is closed to the browser roles, the reader is a definer
// function with an empty search_path that anon never executes, the two access functions consult it,
// the switch is limited to administrators, and nothing is ever written to the accounts.
const launchOfferName = "20261028120000_launch_offer.sql";
const launchOfferMigration = migrationSources.get(launchOfferName) ?? "";
const launchOfferSql = launchOfferMigration
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/--[^\n]*/g, "");
if (!launchOfferSql) {
  failures.push("The launch offer migration is missing");
} else {
  if (
    !/alter\s+table\s+app_private\.launch_offer\s+enable\s+row\s+level\s+security/i.test(
      launchOfferSql,
    ) ||
    !/revoke\s+all\s+on\s+table\s+app_private\.launch_offer\s+from\s+public,\s*anon,\s*authenticated/i.test(
      launchOfferSql,
    )
  ) {
    failures.push("app_private.launch_offer is not closed to the browser roles");
  }
  const launchOfferReader =
    /create\s+or\s+replace\s+function\s+app_private\.launch_offer_active\(\)[\s\S]*?\$function\$;/i.exec(
      launchOfferSql,
    )?.[0];
  if (
    !launchOfferReader ||
    !/\bstable\b/i.test(launchOfferReader) ||
    !/security\s+definer\s+set\s+search_path\s+to\s+''/i.test(launchOfferReader)
  ) {
    failures.push("launch_offer_active is not a STABLE SECURITY DEFINER with an empty search_path");
  }
  for (const statement of launchOfferSql.split(";")) {
    if (
      /^\s*grant\s/i.test(statement) &&
      /launch_offer|get_launch_offer_status/i.test(statement) &&
      /\bto\s+[^;]*\b(?:public|anon)\b/i.test(statement) &&
      !/\bset_launch_offer\b/i.test(statement)
    ) {
      failures.push("The launch offer state is granted to anon or public");
    }
  }
  if (
    !/function\s+public\.set_launch_offer\(p_active\s+boolean\)[\s\S]*?if\s+not\s+public\.is_admin\(\)\s+then\s+raise\s+exception/i.test(
      launchOfferSql,
    ) ||
    !/revoke\s+all\s+on\s+function\s+public\.set_launch_offer\(boolean\)\s+from\s+public,\s*anon/i.test(
      launchOfferSql,
    )
  ) {
    failures.push("set_launch_offer is not limited to administrators");
  }
  if (
    /\b(?:update|insert\s+into|delete\s+from)\s+public\.(?:user_profiles|user_subscriptions)\b/i.test(
      launchOfferSql,
    ) ||
    /\bset\s+account_tier\b/i.test(launchOfferSql)
  ) {
    failures.push("The launch offer writes into user_profiles or user_subscriptions");
  }
}
// Every later definition of the two access functions keeps consulting the switch, and, from the
// migration that requires a confirmed email (20261028170000), the single eligibility function.
const launchOfferEligibilityName = "20261028170000_launch_offer_requires_confirmed_email.sql";
for (const [name, source] of migrationSources) {
  if (name <= launchOfferName) continue;
  const sql = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  for (const accessFunction of ["current_user_has_premium_access", "has_active_analysis_access"]) {
    const definition = new RegExp(
      `create\\s+or\\s+replace\\s+function\\s+app_private\\.${accessFunction}\\([^)]*\\)[\\s\\S]*?\\$(\\w*)\\$;`,
      "i",
    ).exec(sql)?.[0];
    if (definition && !/launch_offer_active\(\)/.test(definition)) {
      failures.push(`${name} redefines ${accessFunction} without the launch offer switch`);
    }
    if (
      definition &&
      name >= launchOfferEligibilityName &&
      !/launch_offer_account_eligible\(/.test(definition)
    ) {
      failures.push(
        `${name} redefines ${accessFunction} without launch_offer_account_eligible (confirmed email)`,
      );
    }
  }
}

// A function that is not SECURITY DEFINER runs the functions it calls with the caller's rights.
// Since 20261010004000 an app_private function gets no EXECUTE by default: when service_role can
// call such a function, every app_private function it calls (and created since) must be granted
// to service_role too, or each call fails with « permission denied » (court_auction_scenarios
// calling starting_price_band broke the « Scénarios d'enchères » that way).
//
// Functions are keyed by SIGNATURE (schema.name(argument types), normalised), not by name: a
// function and its overload are two functions with their own grants, and a grant on one does not
// cover the other. A call in a body carries no types, so a callee is checked on every one of its
// overloads created since 20261010004000.
const POSTGRES_TYPE_WORDS = new Set([
  "smallint",
  "integer",
  "int",
  "int2",
  "int4",
  "int8",
  "bigint",
  "numeric",
  "decimal",
  "real",
  "double",
  "float",
  "float4",
  "float8",
  "text",
  "varchar",
  "character",
  "char",
  "bpchar",
  "boolean",
  "bool",
  "uuid",
  "date",
  "time",
  "timetz",
  "timestamp",
  "timestamptz",
  "interval",
  "json",
  "jsonb",
  "bytea",
  "inet",
  "cidr",
  "citext",
  "record",
  "void",
  "trigger",
  "anyelement",
  "anyarray",
  "oid",
  "regclass",
  "name",
  "money",
  "bit",
  "point",
  "tsvector",
  "tsquery",
  "geometry",
  "geography",
  "vector",
]);
const POSTGRES_TYPE_ALIASES = new Map([
  ["int", "integer"],
  ["int4", "integer"],
  ["int2", "smallint"],
  ["int8", "bigint"],
  ["bool", "boolean"],
  ["float8", "double precision"],
  ["float4", "real"],
  ["float", "double precision"],
  ["decimal", "numeric"],
  ["varchar", "character varying"],
  ["char", "character"],
  ["bpchar", "character"],
  ["timestamptz", "timestamp with time zone"],
  ["timestamp", "timestamp without time zone"],
  ["timetz", "time with time zone"],
  ["time", "time without time zone"],
]);

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function normalizeTypeName(text) {
  let type = text
    .replace(/\(\s*[\d\s,]*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*\[\s*\]/g, "[]")
    .replace(/^(?:public|pg_catalog)\./, "")
    .trim();
  let arrays = "";
  while (type.endsWith("[]")) {
    arrays += "[]";
    type = type.slice(0, -2).trim();
  }
  return `${POSTGRES_TYPE_ALIASES.get(type) ?? type}${arrays}`;
}

/** Normalised argument types of one parameter, or null for an OUT parameter (not in the identity). */
function parameterType(parameter) {
  let text = parameter
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s+default\s.*$/s, "")
    .replace(/\s*:?=\s.*$/s, "");
  const mode = /^(inout|in|out|variadic)\s+/.exec(text)?.[1];
  if (mode === "out") return null;
  if (mode) text = text.slice(mode.length).trim();
  const words = text.split(" ");
  const isType = (word) =>
    POSTGRES_TYPE_WORDS.has(word.replace(/[([].*$/, "")) || /[."]/.test(word);
  // « p_amount numeric » → numeric ; « numeric » → numeric ; « name text » → text.
  if (words.length > 1 && (!isType(words[0]) || isType(words[1]))) words.shift();
  return normalizeTypeName(words.join(" "));
}

/** `schema.name(type, type…)` from the text that follows the opening parenthesis of the arguments. */
function functionSignature(schema, name, argumentText) {
  let depth = 1;
  let end = argumentText.length;
  for (let index = 0; index < argumentText.length; index += 1) {
    if (argumentText[index] === "(") depth += 1;
    if (argumentText[index] === ")") depth -= 1;
    if (depth === 0) {
      end = index;
      break;
    }
  }
  const types = splitTopLevel(argumentText.slice(0, end))
    .map(parameterType)
    .filter((type) => type !== null);
  return `${schema}.${name}(${types.join(",")})`.toLowerCase();
}

{
  const firstCreated = new Map();
  const latestDefinition = new Map();
  const serviceRoleGranted = new Map();
  const signaturesByName = new Map();
  const statements =
    /create\s+(?:or\s+replace\s+)?function\s+(public|app_private)\.(\w+)\s*\(([\s\S]*?)\bas\s+\$(\w*)\$([\s\S]*?)\$\4\$|grant\s+(?:execute|all)\s+on\s+function\s+(public|app_private)\.(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)\s+to\s+([^;]+);|revoke\s+(?:execute|all)\s+on\s+function\s+(public|app_private)\.(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)\s+from\s+([^;]+);/gi;
  for (const [name, source] of migrationSources) {
    const sql = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
    for (const match of sql.matchAll(statements)) {
      if (match[1]) {
        const key = functionSignature(match[1], match[2], match[3]);
        if (!firstCreated.has(key)) firstCreated.set(key, name);
        latestDefinition.set(key, {
          definer: /security\s+definer/i.test(match[3]),
          body: match[5],
        });
        const byName = `${match[1]}.${match[2]}`.toLowerCase();
        if (!signaturesByName.has(byName)) signaturesByName.set(byName, new Set());
        signaturesByName.get(byName).add(key);
      } else if (match[6] && /\bservice_role\b/i.test(match[9])) {
        serviceRoleGranted.set(functionSignature(match[6], match[7], `${match[8]})`), true);
      } else if (match[10] && /\bservice_role\b/i.test(match[13])) {
        serviceRoleGranted.set(functionSignature(match[10], match[11], `${match[12]})`), false);
      }
    }
  }
  const defaultPrivilegeName = "20261010004000_default_function_privileges.sql";
  const missing = new Set();
  for (const [caller, definition] of latestDefinition) {
    if (definition.definer) continue;
    const callableByServiceRole =
      serviceRoleGranted.get(caller) === true ||
      (caller.startsWith("public.") &&
        serviceRoleGranted.get(caller) !== false &&
        firstCreated.get(caller) >= defaultPrivilegeName);
    if (!callableByServiceRole) continue;
    for (const call of definition.body.matchAll(/\bapp_private\.(\w+)\s*\(/gi)) {
      const overloads = signaturesByName.get(`app_private.${call[1]}`.toLowerCase()) ?? [];
      for (const callee of overloads) {
        if (firstCreated.get(callee) < defaultPrivilegeName) continue;
        if (serviceRoleGranted.get(callee) !== true) missing.add(`${caller} -> ${callee}`);
      }
    }
  }
  for (const call of missing) {
    failures.push(`${call}: the callee is not granted to service_role (permission denied)`);
  }
}

// Cartes de référence privées (loyers de l'ANIL, zonage tendu) : seul le module serveur de lecture
// (`rent-reference.server.ts`) nomme les tables, avec les types générés ; les tests ne comptent pas.
// Les adresses des greffes (`court_registry_contacts`) ne sont lues que par `information-agent/court-registry.ts`.
{
  const referenceTables = /\b(?:anil_rents|commune_housing_tension|court_registry_contacts)\b/;
  const allowed = new Set([
    "src/lib/rent-reference.server.ts",
    "src/lib/information-agent/court-registry.ts",
    "src/integrations/supabase/types.ts",
  ]);
  for (const { path: relativePath, code } of await srcCodeFiles()) {
    if (allowed.has(relativePath)) continue;
    if (referenceTables.test(code)) {
      failures.push(
        `${relativePath} names a private reference table (anil_rents, commune_housing_tension, court_registry_contacts): only rent-reference.server.ts and information-agent/court-registry.ts may`,
      );
    }
  }
}

// Ce qu'un passage lit dans les pièces d'une vente : référence cadastrale (20270106000100, table et vue) et constats
// (20270108000100, table et vue). Tables et vues sont réservées au rôle de service. Seuls le passage qui écrit une table et les
// types générés la nomment ; ceux qui lisent passent par la vue, qui écarte les ventes exclues et les lectures périmées.
{
  const pipelineRoot = "services/data-pipeline/src/";
  const readings = [
    {
      subject: "document parcels",
      names: /\bauction_sale_document_parcel(?:s|_refs)\b/,
      writer: "document_parcels_pass.py",
      refusal:
        "names the private document parcels table or view: only document_parcels_pass.py and the generated types may, and the land report store for the view",
      table: /\bauction_sale_document_parcels\b/,
      viewReaders: ["src/lib/land-report-store.server.ts"],
    },
    {
      subject: "document findings",
      names: /\bauction_sale_(?:current_)?document_findings\b/,
      writer: "document_findings_pass.py",
      refusal:
        "names the private document findings table or view: only document_findings_pass.py and the generated types may, and document-findings.server.ts and sale_risk_readings.py for the view",
      table: /\bauction_sale_document_findings\b/,
      viewReaders: ["src/lib/document-findings.server.ts", `${pipelineRoot}sale_risk_readings.py`],
    },
  ];
  const pipelineFiles = (await readSourceTree(new URL(`../${pipelineRoot}`, import.meta.url)))
    .map((entry) => `${pipelineRoot}${entry}`)
    .filter((path) => path.endsWith(".py"));
  const files = [
    ...(await srcCodeFiles()),
    ...(await Promise.all(
      pipelineFiles.map(async (path) => ({
        path,
        code: await readSourceText(new URL(`../${path}`, import.meta.url)),
      })),
    )),
  ];
  for (const { subject, names, writer, refusal, table, viewReaders } of readings) {
    const allowed = new Set(["src/integrations/supabase/types.ts", `${pipelineRoot}${writer}`]);
    for (const { path: relativePath, code } of files) {
      if (allowed.has(relativePath) || !names.test(code)) continue;
      if (viewReaders.includes(relativePath) && !table.test(code)) continue;
      failures.push(`${relativePath} ${refusal}`);
    }
    for (const [name, source] of migrationSources) {
      for (const statement of stripSqlComments(source).split(";")) {
        const grant = /^\s*grant\s[\s\S]*?\son\s([\s\S]*)\sto\s([\s\S]*)$/.exec(statement);
        if (!grant || !names.test(grant[1])) continue;
        if (/\b(?:anon|authenticated|public)\b/.test(grant[2])) {
          failures.push(
            `${name} grants a right on the ${subject} to anon, authenticated or public`,
          );
        }
      }
    }
  }
}

// Pas de changement de données dans une migration (règle 2 de `supabase/README.md`, audit du 07/12/2026,
// T-D20) : une réparation s'écrit dans `supabase/repairs/`. Une migration ne fait donc, à son premier
// niveau, ni `insert`, ni `update`, ni `delete`, ni `merge`, ni `truncate`, ni `copy … from`, ni `call`, y
// compris derrière un `with` ou un `explain analyze` ; ni bloc `do` qui écrit ; ni appel (`select`,
// `perform`, bloc `do`) d'une fonction créée dans le même fichier dont le corps écrit. Un corps de fonction
// qui écrit sans être appelé, ou un bloc `do` qui ne fait que vérifier (`raise`), reste permis.
// Seule exception de conception : l'insertion dans `app_private.concurrent_index_operations`, le canal par
// lequel une migration demande un index `concurrently` (`scripts/apply-supabase-concurrent-index-operations.mjs`).
// La lecture du SQL (commentaires, chaînes `E'…'`, corps entre dollars, corps de fonctions) est celle du
// registre des pièces. Hors de portée : le SQL dynamique (`execute '…'`), une fonction d'un autre fichier
// appelée par un `select`, une fonction qui écrit en appelant une autre ; la relecture les couvre.
// Les migrations déjà écrites qui changent des données sont listées une par une (état du 09/12/2026) : la
// liste ne s'allonge qu'après relecture, avec sa raison en commentaire, et son test fige son contenu.
{
  const DATA_CHANGE_MIGRATIONS_ALLOWED = new Set([
    "20260527160000_scoring_evidence.sql",
    "20260612100158_user_profiles_b2c_b2b.sql",
    "20260612103301_publication_requests.sql",
    "20260706155000_normalized_properties_judicial_sales.sql",
    "20260710083858_discovery_analysis_offer_access.sql",
    "20260710141413_user_access_tier_and_role.sql",
    "20260713144540_precomputed_sale_market_estimates.sql",
    "20260714182305_phase_4_5_safety_net_and_operations.sql",
    "20260727185139_phase_3_data_operations.sql",
    "20260730141957_outcome_source_ingestion.sql",
    "20260819105011_add_structured_surface_reasoning_queue.sql",
    "20260819164516_harden_market_valuation_pipeline.sql",
    "20260820091401_sale_procedure_verification.sql",
    "20260820144541_use_qwen2_7b_scan_descriptions.sql",
    "20260820153650_activate_judilibre_source_policy.sql",
    "20260824160007_justice_jurisdiction_activity.sql",
    "20260824163134_catalogue_court_label_and_judicial_regions.sql",
    "20260825103748_centralize_information_agent_cases.sql",
    "20260825131944_analyze_information_agent_evidence.sql",
    "20260825131959_information_agent_email_templates.sql",
    "20260909192720_verified_licitor_court_references.sql",
    "20260910160206_enforce_manual_collection_and_enrichment.sql",
    "20260912110654_pipeline_autonomy_evidence.sql",
    "20260912112441_pipeline_scheduler_control.sql",
    "20260912194309_enrich_unknown_active_listings.sql",
    "20260916135700_compact_auction_sale_history.sql",
    "20260919123000_premium_catalogue_readiness.sql",
    "20260928230000_optimize_pipeline_health_and_retention.sql",
    "20260929124000_source_detail_exclusion_guard.sql",
    "20260929200000_information_agent_portal_upload_quota.sql",
    "20260929201000_information_agent_inbound_lease_fencing.sql",
    "20260929210000_materialize_sale_retention_deadline.sql",
    "20260929235000_materialize_source_checks.sql",
    "20261001070853_scheduler_claimable_queue_metrics.sql",
    "20261003130000_catalogue_expiry_retention_tombstones.sql",
    "20261008102328_health_source_check_links.sql",
    "20261008102630_materialize_source_presence.sql",
    "20261009180000_catalogue_search_materialized_projection.sql",
    "20261009182000_repair_stale_upcoming_sales.sql",
    "20261009183000_alert_reevaluate_on_change.sql",
    "20261010001000_property_report_share_token_hash.sql",
    "20261010002000_admin_mfa_switch.sql",
    "20261010005000_private_approved_evidence_bucket.sql",
    "20261014100000_tribunal_history_outcome_graph.sql",
    "20261016110000_remove_state_point_parcels.sql",
    "20261016120000_clear_petites_affiches_news_surface.sql",
    "20261017110000_discovery_weekly_alert_email.sql",
    "20261018100000_sale_passages_timeline.sql",
    "20261019110000_licitor_history_automatic.sql",
    "20261020120021_document_readings_attempt_count.sql",
    "20261023120000_information_agent_legal_safeguards.sql",
    "20261026100000_sale_photo_mirrors.sql",
    "20261027100100_catalogue_visibility_projection.sql",
    "20261028110100_withdraw_sales_missing_from_source.sql",
    "20261028110200_catalogue_quarantine_payload_keys.sql",
    "20261028120000_launch_offer.sql",
    "20261028180000_account_product_events.sql",
    "20261031100800_auction_scenario_observation_snapshot.sql",
    "20261104100000_sale_pepites.sql",
    "20261105100000_sale_pepites_open.sql",
    "20261106100100_auction_sale_communes_backfill.sql",
    "20261106100500_sale_flood_risk_lease.sql",
    "20261107100200_register_rent_and_tension_sources.sql",
    "20261108110000_cron_lease.sql",
    "20261108120100_auction_sale_communes_backfill_lookup_name.sql",
    "20261108130100_launch_offer_close_keeps_running_trials.sql",
    "20261108190000_subscription_grant_notes_out_of_row.sql",
    "20261108204100_rejected_listings_reset_after_lieu_dit_fix.sql",
    "20261109100000_dedupe_merged_sources.sql",
    "20261109140000_light_history_trigger_and_projection_payloads.sql",
    "20261110120000_hide_catalogue_raw_columns.sql",
    "20261110190000_court_registry_contacts.sql",
    "20261110190200_rejected_listings_reset_for_court_sales.sql",
    "20261110220000_information_agent_work_queue.sql",
    "20261110230000_information_agent_autopilot.sql",
    "20261111013457_clear_unlocated_pdf_room_counts.sql",
    "20261111020814_restore_lost_pdf_sale_dates.sql",
    "20261111030117_sale_document_photos_gallery.sql",
    "20261111040000_keep_drupal_default_folder_photos.sql",
    "20261111080000_requeue_pdf_reads_quality_audit.sql",
    "20261111090000_requeue_pdf_reads_page_reading.sql",
    "20261111110000_withdraw_absent_cessions_sales.sql",
    "20261115100000_information_agent_auto_publication_simulation.sql",
    "20261116100000_fact_registry_tables.sql",
    "20261118100100_fact_claim_decision_rpcs.sql",
    "20261118100300_fact_registry_check_pages_and_reprojection.sql",
    "20261119100100_fact_decision_limits_switch_and_author_lock.sql",
    "20261120100000_free_account_single_sale_unlock.sql",
    "20261201100000_operational_alerts_recalibration.sql",
    "20261206100000_requeue_evidence_refused_for_page_limit.sql",
    "20261209100900_information_agent_autopilot_live_allowed.sql",
    "20261209101000_information_agent_autopilot_restore_simulation.sql",
    "20261211100000_information_agent_auto_publication_live.sql",
    "20261212100500_requeue_cahiers_for_page_filter.sql",
    "20261212100600_requeue_evidence_for_unrecorded_footer.sql",
    // Une ligne vide par tâche planifiée : `claim_cron_lease` refuse un nom inconnu. Aucune donnée existante ne change.
    "20270106000200_sale_land_reports.sql",
  ]);
  const IDENTIFIER = String.raw`(?:"[^"]*"|[a-z_][a-z0-9_$]*)`;
  const TABLE = String.raw`${IDENTIFIER}(?:\s*\.\s*${IDENTIFIER})?`;
  const DATA_CHANGE = new RegExp(
    String.raw`(?:^|[^a-z0-9_$])(?:insert\s+into(?!\s+app_private\s*\.\s*concurrent_index_operations\b)|update\s*(?:only\s+)?${TABLE}(?:\s+(?:as\s+)?[a-z_][a-z0-9_$]*)?\s+set\b|delete\s+from|merge\s+into|truncate\b)`,
  );
  const writes = (code) => DATA_CHANGE.test(code);
  // Instructions de premier niveau : le texte est déjà sans commentaires, chaînes vidées et corps de
  // fonctions effacés ; un corps entre dollars (bloc `do`) est gardé dans son instruction.
  const topLevelStatements = (code) => {
    const statements = [];
    const token = /\$(?:[a-z_][a-z0-9_]*)?\$|;/g;
    let start = 0;
    for (let match = token.exec(code); match; match = token.exec(code)) {
      if (match[0] === ";") {
        statements.push(code.slice(start, match.index).trim());
        start = match.index + 1;
      } else if (!/[a-z0-9_$]/.test(code[match.index - 1] ?? "")) {
        const close = code.indexOf(match[0], match.index + match[0].length);
        token.lastIndex = close < 0 ? code.length : close + match[0].length;
      }
    }
    statements.push(code.slice(start).trim());
    return statements.filter(Boolean);
  };
  const changesData = (statement, writers) => {
    if (/^(?:update|delete|truncate|merge|call)\b/.test(statement)) return true;
    if (/^insert\b/.test(statement) || /^with\b/.test(statement)) return writes(statement);
    if (/^copy\b/.test(statement)) return /\bfrom\b/.test(statement);
    if (/^explain\b/.test(statement)) return /\banaly[sz]e\b/.test(statement) && writes(statement);
    if (/^do\b/.test(statement) && writes(statement)) return true;
    // Un `grant`, `revoke`, `comment` ou `create trigger` nomme une fonction sans l'exécuter.
    if (!/^(?:select|perform|do|with|values)\b/.test(statement)) return false;
    // `function x(…)` nomme x sans l'appeler, même dans un bloc `do` (`create trigger … execute function
    // x()`, `drop function x(…)`, `grant … on function x(…)`).
    const calls = statement.replace(
      /\b(?:function|procedure)\s+(?:if\s+exists\s+)?[^\s(;]+\s*\(/g,
      " (",
    );
    return writers.some((writer) => writer.test(calls));
  };
  for (const [name, source] of migrationSources) {
    if (DATA_CHANGE_MIGRATIONS_ALLOWED.has(name)) continue;
    const code = stripSqlComments(source);
    const { definitions } = functionDefinitions(code);
    // Une fonction de ce fichier dont le corps écrit : l'appeler ici, c'est changer des données.
    const writers = definitions
      .filter((definition) => writes(maskSqlStrings(definition.body)))
      .map((definition) => {
        const routine = definition.name.split(".").at(-1);
        return new RegExp(
          String.raw`(?:^|[^a-z0-9_$])(?:${IDENTIFIER}\s*\.\s*)?"?${routine}"?\s*\(`,
        );
      });
    let masked = maskSqlStrings(code);
    for (const definition of definitions) {
      masked =
        masked.slice(0, definition.start) +
        " ".repeat(definition.end - definition.start) +
        masked.slice(definition.end);
    }
    const statement = topLevelStatements(masked).find((entry) => changesData(entry, writers));
    if (statement) {
      failures.push(
        `${name} changes rows at its top level (${statement.slice(0, 60).replace(/\s+/g, " ")}…): a data repair goes to supabase/repairs/, not into a migration`,
      );
    }
  }
}

// Invariants génériques sur les surfaces ajoutées après le 03/11/2026 (revue de sécurité du 27/10) :
// 1. toute table `public.*` créée par une migration 20261104 ou postérieure active la RLS et ne reçoit
//    aucun droit pour anon, authenticated ni public (accès par le rôle de service seulement) ;
// 2. toute route `src/app/api/cron/*/route.ts` s'authentifie (`runMonitoredCron(` ou
//    `cronRequestAuthorized(`) ;
// 2 bis. toute méthode d'une route `src/app/api/admin/**/route.ts`, et de
//    `src/app/api/information-agent/evidence/route.ts`, est un `adminRoute` qui déclare `guard: "admin"` :
//    jeton et rôle vérifiés avant toute lecture ;
// 3. `admin-signups.ts` appelle `assertAdminAuth` avant toute lecture ;
// 4. `app_private.signup_trial_ends_at` ne lit jamais `user_metadata` (modifiable par la personne).
{
  const stripSql = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const recent = [...migrationSources]
    .filter(([name]) => name >= "20261104")
    .map(([name, source]) => [name, stripSql(source)]);
  const created = [];
  for (const [name, sql] of recent) {
    for (const match of sql.matchAll(
      /create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z0-9_]+)/gi,
    )) {
      created.push({ name, table: match[1].toLowerCase() });
    }
  }
  for (const { name, table } of created) {
    const enablesRls = recent.some(([, sql]) =>
      new RegExp(
        `alter\\s+table\\s+(?:only\\s+)?public\\.${table}\\s+enable\\s+row\\s+level\\s+security`,
        "i",
      ).test(sql),
    );
    if (!enablesRls) {
      failures.push(`${name} creates public.${table} without enabling row level security`);
    }
    for (const [grantFile, sql] of recent) {
      for (const statement of sql.split(";")) {
        if (!/^\s*grant\s/i.test(statement)) continue;
        if (!new RegExp(`\\bpublic\\.${table}\\b`, "i").test(statement)) continue;
        // Le rôle vient après `to` ; le schéma `public.` du nom de table n'est pas le rôle `public`.
        const roles = statement
          .replace(/^[\s\S]*?\bto\b/i, "")
          .replace(/\bpublic\.[a-z0-9_]+/gi, "");
        if (/\b(?:anon|authenticated|public)\b/i.test(roles)) {
          failures.push(
            `${grantFile} grants a right on public.${table} to anon, authenticated or public (table created by ${name})`,
          );
        }
      }
    }
  }

  const cronDirectory = new URL("../src/app/api/cron/", import.meta.url);
  for (const entry of (await readdir(cronDirectory, { withFileTypes: true })).filter((item) =>
    item.isDirectory(),
  )) {
    let source;
    try {
      source = await readFile(new URL(`${entry.name}/route.ts`, cronDirectory), "utf8");
    } catch {
      continue;
    }
    if (!/\b(?:runMonitoredCron|cronRequestAuthorized)\(/.test(source)) {
      failures.push(
        `src/app/api/cron/${entry.name}/route.ts does not authenticate: call runMonitoredCron( or cronRequestAuthorized(`,
      );
    }
  }

  // 2 bis. une seule règle pour `src/app/api/admin/**/route.ts` (audit du 14/11/2026, D1 et D8, puis
  //    relecture de sécurité de la PR #502) : chaque méthode HTTP est exportée sous la forme
  //    `export const <MÉTHODE> = adminRoute(<options>, …)`, `adminRoute` importé de
  //    `@/lib/admin-route-deadline`, et ses options déclarent `guard: "admin"` à leur premier niveau.
  //    Aucune autre forme d'export d'une méthode (fonction, `let`, ré-export, `export *`). Les
  //    commentaires sont retirés avant la lecture. L'aide lit le jeton puis exige le rôle avant
  //    d'appeler le gestionnaire (ordre contrôlé ci-dessous) : rien du gestionnaire, ni lecture du
  //    corps, des paramètres ou de la base, ne passe avant la garde. `token-before-body.test.ts`
  //    l'exécute sur chaque méthode de chaque route trouvée.
  {
    const METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
    // Retire les commentaires `//` et `/* */` hors des chaînes (guillemets simples, doubles, gabarits).
    const stripComments = (text) => {
      let out = "";
      let quote = null;
      for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quote) {
          out += char;
          if (char === "\\") {
            out += text[i + 1] ?? "";
            i += 1;
          } else if (char === quote) {
            quote = null;
          }
        } else if (text.startsWith("//", i)) {
          const end = text.indexOf("\n", i);
          i = (end < 0 ? text.length : end) - 1;
        } else if (text.startsWith("/*", i)) {
          const end = text.indexOf("*/", i + 2);
          i = (end < 0 ? text.length : end + 2) - 1;
          out += " ";
        } else {
          if (char === '"' || char === "'" || char === "`") quote = char;
          out += char;
        }
      }
      return out;
    };
    // Texte du premier niveau de l'objet qui commence à `text[open]` (« { »), sans ses objets,
    // tableaux et appels imbriqués ; `null` s'il ne se ferme pas.
    const topLevelOf = (text, open) => {
      let depth = 0;
      let quote = null;
      let top = "";
      for (let i = open; i < text.length; i += 1) {
        const char = text[i];
        if (quote) {
          if (depth === 1) top += char;
          if (char === "\\") {
            if (depth === 1) top += text[i + 1] ?? "";
            i += 1;
          } else if (char === quote) {
            quote = null;
          }
          continue;
        }
        if (char === '"' || char === "'" || char === "`") {
          quote = char;
          if (depth === 1) top += char;
        } else if ("{[(".includes(char)) {
          depth += 1;
          if (depth === 2) top += " ";
        } else if ("}])".includes(char)) {
          depth -= 1;
          if (depth === 0) return top;
        } else if (depth === 1) {
          top += char;
        }
      }
      return null;
    };

    const helperPath = "src/lib/admin-route-deadline.ts";
    const helper = stripComments(
      await readFile(new URL(`../${helperPath}`, import.meta.url), "utf8"),
    );
    // Corps de `adminRoute` : le gestionnaire n'y apparaît que deux fois (paramètre, puis appel après
    // la garde) ; aucun autre chemin ne peut l'appeler sans elle.
    const helperStart = helper.search(/\bexport\s+function\s+adminRoute\b/);
    const helperBody = helperStart < 0 ? "" : helper.slice(helperStart);
    const tokenAt = helperBody.search(/\bconst authToken = bearerTokenFromRequest\(request\);/);
    const roleAt = helperBody.search(/\bconst auth = await assertAdminAuth\(authToken\);/);
    const handlerAt = helperBody.search(/\bhandler\(request,\s*\{\s*\.\.\.route,\s*auth\b/);
    const handlerMentions = helperBody.match(/\bhandler\b/g)?.length ?? 0;
    if (
      (helper.match(/\bexport\s+function\s+adminRoute\b/g)?.length ?? 0) !== 1 ||
      !(tokenAt >= 0 && roleAt > tokenAt && handlerAt > roleAt) ||
      handlerMentions !== 2
    ) {
      failures.push(
        `${helperPath}: adminRoute must read the token, then await assertAdminAuth(authToken), before calling the handler, and call it nowhere else`,
      );
    }

    const adminRoutes = [];
    const walkAdmin = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const entryUrl = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
        if (entry.isDirectory()) await walkAdmin(entryUrl);
        else if (/^route\.[cm]?[jt]sx?$/.test(entry.name)) adminRoutes.push(entryUrl);
      }
    };
    await walkAdmin(new URL("../src/app/api/admin/", import.meta.url));
    if (adminRoutes.length === 0) failures.push("src/app/api/admin has no route to check");
    // Routes réservées aux administrateurs hors de src/app/api/admin (elles n'y sont pas déplacées) : même règle.
    // Copie préparée d'une pièce de l'agent d'information, jamais servie aux abonnés (politique 2026-11-29.1).
    adminRoutes.push(
      new URL("../src/app/api/information-agent/evidence/route.ts", import.meta.url),
    );
    for (const routeUrl of adminRoutes) {
      const routePath = routeUrl.pathname.slice(routeUrl.pathname.indexOf("/src/app/api/") + 1);
      const source = stripComments(await readFile(routeUrl, "utf8"));
      const fail = (reason) => failures.push(`${routePath}: ${reason}`);
      if (
        !/import\s*\{[^}]*\badminRoute\b[^}]*\}\s*from\s*"@\/lib\/admin-route-deadline"/.test(
          source,
        )
      ) {
        fail('import adminRoute from "@/lib/admin-route-deadline"');
      }
      if (/\b(?:const|let|var|function|class)\s+adminRoute\b/.test(source)) {
        fail("adminRoute must not be redefined in the route");
      }
      if (/\bexport\s*\*/.test(source)) fail("no export * in an admin route");
      for (const match of source.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
        if (new RegExp(`\\b(?:${METHODS})\\b`).test(match[1])) {
          fail("an HTTP method must not be exported through export { … }");
        }
      }
      for (const match of source.matchAll(
        new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s*\\*?\\s*(${METHODS})\\b`, "g"),
      )) {
        fail(`${match[1]} is exported as a function: use export const ${match[1]} = adminRoute(…)`);
      }
      for (const match of source.matchAll(
        new RegExp(`\\bexport\\s+(?:let|var)\\s+(${METHODS})\\b`, "g"),
      )) {
        fail(`${match[1]} is exported with let/var: use export const ${match[1]} = adminRoute(…)`);
      }
      const methods = [
        ...source.matchAll(new RegExp(`\\bexport\\s+const\\s+(${METHODS})\\b`, "g")),
      ];
      if (methods.length === 0) fail("exports no HTTP method");
      for (const match of methods) {
        const rest = source.slice(match.index + match[0].length);
        const call = /^\s*=\s*adminRoute\s*(?:<[^>]*>)?\s*\(\s*\{/.exec(rest);
        if (!call) {
          fail(
            `${match[1]} must be export const ${match[1]} = adminRoute({ …, guard: "admin" }, …)`,
          );
          continue;
        }
        const top = topLevelOf(rest, call[0].length - 1)?.trim() ?? "";
        const guard = /(?:^|[\s,])guard\s*:\s*"admin"\s*(?:,|$)/.exec(top);
        // Une décomposition (`...options`) placée après la garde pourrait la remplacer.
        if (!guard || top.lastIndexOf("...") > guard.index) {
          fail(
            `${match[1]} must declare guard: "admin" in its adminRoute options, after any spread`,
          );
        }
      }
    }
  }

  const adminSignups = await readFile(
    new URL("../src/lib/admin-signups.ts", import.meta.url),
    "utf8",
  );
  for (const fn of ["listAdminSignups", "extendAdminSignupTrials"]) {
    const start = adminSignups.search(new RegExp(`export\\s+async\\s+function\\s+${fn}\\b`));
    if (start < 0) {
      failures.push(`src/lib/admin-signups.ts no longer exports ${fn}`);
      continue;
    }
    const rest = adminSignups.slice(start + 10);
    const next = rest.search(/\nexport\s/);
    const body = next < 0 ? rest : rest.slice(0, next);
    const auth = body.search(/\bassertAdminAuth\(/);
    if (auth < 0) {
      failures.push(`src/lib/admin-signups.ts: ${fn} does not call assertAdminAuth`);
      continue;
    }
    // Avant l'appel, ni lecture de données ni attente (hors la signature de la fonction).
    const before = body
      .slice(0, auth)
      .replace(/^[\s\S]*?\)\s*:\s*Promise<[^{]*\{/, "")
      .replace(/(?:const\s+\w+\s*=\s*)?await\s*$/, "");
    if (/\bawait\b|supabaseAdmin|\.from\(|\.rpc\(/.test(before)) {
      failures.push(`src/lib/admin-signups.ts: ${fn} reads data before assertAdminAuth`);
    }
  }

  for (const [name, source] of migrationSources) {
    for (const definition of stripSql(source).matchAll(
      /create\s+(?:or\s+replace\s+)?function\s+app_private\.signup_trial_ends_at\b[\s\S]*?(\$[a-z_]*\$)[\s\S]*?\1/gi,
    )) {
      if (/user_metadata|raw_user_meta_data|raw_app_meta_data/i.test(definition[0])) {
        failures.push(
          `${name}: signup_trial_ends_at reads user metadata (editable by the account holder)`,
        );
      }
    }
  }
}

// Agent d'information, publication des faits (20261114100000) : le journal des publications
// (`public.information_agent_fact_publications`) est réservé au serveur en lecture seule (RLS activée,
// aucune politique, tout retiré à public, anon, authenticated et service_role, puis seulement SELECT pour
// service_role : aucune écriture, modification ni suppression par l'API) ; le noyau de publication
// (`app_private.apply_information_agent_fact`) est SECURITY DEFINER à search_path vide et n'est exécutable par
// aucun rôle de l'API (seule la RPC administrateur l'appelle). Toute migration qui ouvrirait l'un des deux
// échoue ici.
{
  const stripSql = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const all = [...migrationSources].map(([name, source]) => [name, stripSql(source)]);
  const allSql = all.map(([, sql]) => sql).join("\n");
  const table = "public\\.information_agent_fact_publications";
  if (new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${table}\\b`, "i").test(allSql)) {
    if (
      !new RegExp(`alter\\s+table\\s+${table}\\s+enable\\s+row\\s+level\\s+security`, "i").test(
        allSql,
      )
    ) {
      failures.push(
        "public.information_agent_fact_publications does not enable row level security",
      );
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+table\\s+${table}\\s+from\\s+public,\\s*anon,\\s*authenticated,\\s*service_role`,
        "i",
      ).test(allSql)
    ) {
      failures.push(
        "public.information_agent_fact_publications is not closed to public, anon, authenticated and service_role",
      );
    }
    for (const [name, sql] of all) {
      if (new RegExp(`create\\s+policy[^;]*\\b${table}\\b`, "i").test(sql)) {
        failures.push(`${name} opens public.information_agent_fact_publications with a policy`);
      }
      for (const statement of sql.split(";")) {
        if (!/^\s*grant\s/i.test(statement) || !new RegExp(`\\b${table}\\b`, "i").test(statement)) {
          continue;
        }
        const privileges = statement.replace(/\bon\b[\s\S]*$/i, "");
        const roles = statement
          .replace(/^[\s\S]*?\bto\b/i, "")
          .replace(/\bpublic\.[a-z0-9_]+/gi, "");
        if (
          !/^\s*grant\s+select\s*$/i.test(privileges) ||
          /\b(?:anon|authenticated|public)\b/i.test(roles)
        ) {
          failures.push(
            `${name} grants more than SELECT to service_role on public.information_agent_fact_publications`,
          );
        }
      }
    }
  }
  const coreName = "app_private.apply_information_agent_fact";
  const core = coreName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const definitions = [
    ...allSql.matchAll(
      new RegExp(
        `create\\s+or\\s+replace\\s+function\\s+${core}\\s*\\(([\\s\\S]*?)\\bas\\s+\\$`,
        "gi",
      ),
    ),
  ];
  if (definitions.length) {
    const header = definitions.at(-1)[1];
    if (!/security\s+definer/i.test(header) || !/set\s+search_path\s*=\s*''/i.test(header)) {
      failures.push(`${coreName} is not a SECURITY DEFINER function with an empty search_path`);
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${core}\\s*\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated,\\s*service_role`,
        "i",
      ).test(allSql)
    ) {
      failures.push(
        "app_private.apply_information_agent_fact is executable by public, anon, authenticated or service_role",
      );
    }
    for (const [name, sql] of all) {
      if (new RegExp(`grant\\s+(?:execute|all)\\s+on\\s+function\\s+${core}\\b`, "i").test(sql)) {
        failures.push(`${name} grants app_private.apply_information_agent_fact to an API role`);
      }
    }
  }
}

// Agent d'information, étape 6 (20261211100000, décision du propriétaire du 27/11/2026) : UN SEUL chemin publie
// automatiquement, `public.publish_information_agent_fact_auto`, appelé par le seul module serveur
// `src/lib/information-agent/auto-publication-store.ts`. Remplace l'invariant de l'étape 3
// (information-agent-no-automatic-publication-path), avec l'accord du propriétaire.
// Les identifiants entre guillemets (`app_private."apply_information_agent_fact"`) sont ramenés à leur forme
// simple avant tout contrôle.
// 1. Tout appel du noyau `app_private.apply_information_agent_fact` dans une migration passe le littéral 'admin'
//    comme type d'auteur, sauf UN appel, dans la dernière définition de `public.publish_information_agent_fact_auto`,
//    qui passe exactement ('auto', null, p_policy_version) (ni une variable, ni une expression, ni une personne).
//    Aucune instruction `execute` (SQL dynamique) ne contient le nom du noyau, même partiel.
// 2. La RPC de publication automatique : SECURITY DEFINER à search_path vide, retirée à public, anon et
//    authenticated, donnée à service_role seul, jamais donnée à un rôle du navigateur ; elle ne lit ni le jeton ni
//    l'identité d'un compte (aucun auth.uid, auth.jwt, request.jwt) ; elle relit le mode sous verrou partagé et
//    exige « auto » AVANT l'appel du noyau ; aucune autre fonction ne la nomme.
// 3. Aucun code de l'application ni du pipeline ne nomme le noyau ni la décision automatique du registre ; seul
//    `src/lib/admin-information-agent.ts` appelle `review_information_agent_fact_candidate` ; seul
//    `src/lib/information-agent/auto-publication-store.ts` nomme `publish_information_agent_fact_auto` (types
//    générés exceptés). Ni les scripts (`scripts/`, hors ce contrôle et ses tests), ni les fonctions Edge
//    (`supabase/functions/`), ni les workflows (`.github/workflows/`) ne nomment le noyau, la décision automatique
//    du registre ni la RPC de publication. Un dossier de code illisible est une erreur, pas un dossier sauté.
// 4. Les verrous de l'étape 3 ne sont retirés que par la migration de l'étape 6 ; les contraintes de forme qui les
//    remplacent existent avec leur définition exacte et ne sont ni retirées, ni renommées, ni emportées par la
//    suppression ou le renommage de leur table. Les autres verrous du registre restent.
// 5. Le réglage n'est écrit par une migration que dans les corps de `public.set_information_agent_auto_publication_
//    mode` et `public.stop_information_agent_auto_publication` (ni UPDATE, INSERT, MERGE, COPY, défaut de colonne,
//    ni SQL dynamique qui le nomme, quelle que soit la valeur, même composée), hors la création de la ligne unique
//    de 20261115100000 : seul un administrateur, avec son jeton, pose le mode (set_information_agent_auto_publication_
//    mode exige is_admin et auth.uid, et n'est donné ni à anon ni à public).
// 6. Une insertion dans le journal des décisions du registre ne nomme publication_mode que pour y écrire 'manual',
//    sauf dans la décision automatique du registre (`app_private.accept_information_agent_claim_automatically`,
//    seule autorisée à écrire 'auto') ; le défaut de la colonne ne change pas.
// 7. Les tables du réglage, de la trace des modes, du journal des décisions et des verdicts de Haiku sont réservées
//    au serveur en lecture seule : RLS, aucune politique, tout retiré aux rôles de l'API, SELECT seul pour
//    service_role. Les RPC de service du moteur (journal des décisions, verdicts, faits à juger) ne sont jamais
//    données à un rôle du navigateur.
// 8. Le journal des publications de l'agent (`information_agent_fact_publications`) n'est écrit, dans une
//    migration, que par le noyau `app_private.apply_information_agent_fact` (aucune autre instruction INSERT, ni SQL
//    dynamique qui le nomme) : aucune seconde source de lignes 'auto'.
// 9. Une ligne de ce journal ne change que de vente et ne part qu'avec elle (déclencheur
//    `information_agent_fact_publications_guard`, gardé, jamais retiré ni désactivé) ; aucune migration n'y
//    réécrit une autre colonne que sale_id.
// 10. Source d'un fait (pièces jointes, décision du propriétaire du 29/11/2026, 20261212100200) : la dernière
//    définition de la RPC de publication lit les conditions de la source
//    (`app_private.information_agent_auto_publication_source_blocks`) avant le noyau, la liste des faits à juger les
//    exige vides, et leur dernière définition garde, pour une pièce jointe, la lecture complète par l'IA
//    (`reading.complete`, page source dans `reading.model_pages`), un fait de l'IA (`semantic…`) avec citation,
//    un type de pièce de la liste fermée (cahier, conditions de vente : nul ou autre refusé, motif
//    attachment_kind_excluded), une page source hors d'une annexe procès-verbal ou bail
//    (`app_private.information_agent_auto_publication_outside_annexes` : avant le premier titre d'annexes, aucune page
//    de procès-verbal ou de bail à ou avant elle, aucun occupant nommé sur elle, refus si une lecture manque ou si la
//    page source est inconnue ; motif source_page_in_pv_or_lease, fonction donnée à aucun rôle de l'API),
//    l'absence de consigne adressée à un modèle, l'absence de motif de relecture du fait (`metadata.review_reasons`),
//    le refus de la lecture du corps par l'IA seule, d'un dépôt du portail, d'une pièce d'une vente exclue de la lecture
//    des pièces, de tout fait d'un destinataire opposé (adresse, identité, structure) ou sans type établi, les
//    conditions propres à une visite, et l'absence d'une autre valeur dans la
//    pièce (valeurs des règles gardées hors des faits comprises) ; elle n'est donnée à aucun rôle de l'API, pas plus
//    que la valeur jugée d'un fait (`app_private.information_agent_auto_publication_judged_value`) ni les listes
//    fermées (`app_private.information_agent_auto_publication_closed_lists`, dont les types de pièce publiables sont
//    exactement cahier_conditions_vente et conditions_vente).
{
  const PUBLISH_RPC = "public.publish_information_agent_fact_auto";
  const AUTO_ACCEPT = "app_private.accept_information_agent_claim_automatically";
  const STEP6_MIGRATION = "20261211100000_information_agent_auto_publication_live.sql";
  const ESTABLISHED_RECIPIENTS_MIGRATION =
    "20270105002900_information_agent_reply_publication_recipients.sql";
  const stripSql = (text) =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/--[^\n]*/g, "")
      .replace(/"([A-Za-z_][A-Za-z0-9_$]*)"/g, "$1");
  const all = [...migrationSources].map(([name, source]) => [name, stripSql(source)]);
  const allSql = all.map(([, sql]) => sql).join("\n");

  // Arguments de premier niveau d'un appel (parenthèses et chaînes respectées).
  const topLevelArgs = (text) => {
    const args = [];
    let depth = 0;
    let quoted = false;
    let current = "";
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        current += char;
        if (char === "'") {
          if (text[index + 1] === "'") {
            current += "'";
            index += 1;
          } else {
            quoted = false;
          }
        }
        continue;
      }
      if (char === "'") quoted = true;
      if (char === "(") depth += 1;
      if (char === ")") {
        if (depth === 0) return { args: [...args, current.trim()], end: index };
        depth -= 1;
      }
      if (char === "," && depth === 0) {
        args.push(current.trim());
        current = "";
        continue;
      }
      current += char;
    }
    return { args: [...args, current.trim()], end: text.length };
  };

  // Fonction qui contient une position d'un fichier : la dernière en-tête « create function » avant elle, si la
  // position est avant la fin de son corps entre dollars.
  const enclosingFunction = (sql, index) => {
    let found = null;
    for (const header of sql.matchAll(
      /create\s+(?:or\s+replace\s+)?function\s+([a-z_][a-z0-9_]*(?:\s*\.\s*[a-z_][a-z0-9_]*)?)\s*\(/gi,
    )) {
      if (header.index > index) break;
      const opening = /\bas\s+(\$[a-z_]*\$)/i.exec(sql.slice(header.index));
      if (!opening) continue;
      const bodyStart = header.index + opening.index + opening[0].length;
      const bodyEnd = sql.indexOf(opening[1], bodyStart);
      if (index >= bodyStart && (bodyEnd < 0 || index < bodyEnd)) {
        found = { name: header[1].replace(/\s+/g, "").toLowerCase(), bodyStart, bodyEnd };
      }
    }
    return found;
  };
  const lastDefinition = (fn) => {
    const pattern = new RegExp(
      `create(?:\\s+or\\s+replace)?\\s+function\\s+${fn.replace(".", "\\.")}\\s*\\(([\\s\\S]*?)(\\$[a-z_]*\\$)([\\s\\S]*?)\\2;`,
      "gi",
    );
    let last = null;
    for (const [name, sql] of all) {
      for (const match of sql.matchAll(pattern))
        last = { migration: name, head: match[1], body: match[3] };
    }
    return last;
  };

  // 1. Appels du noyau.
  const core =
    /(?:(?<![\w.])[a-z_][a-z0-9_]*\s*\.\s*|(?<![\w.]))apply_information_agent_fact\s*\(/gi;
  // Nom du noyau, même partiel ; seule la fonction d'opposition par identité, sans rapport, partage le préfixe.
  const corePrefix = /apply_information_agent_(?!identity_opposition\b)/i;
  const publishDefinition = lastDefinition(PUBLISH_RPC);
  const autoCalls = [];
  for (const [name, sql] of all) {
    for (const match of sql.matchAll(core)) {
      const before = sql.slice(Math.max(0, match.index - 40), match.index);
      if (/\bfunction\s+$/i.test(before)) continue;
      const { args } = topLevelArgs(sql.slice(match.index + match[0].length));
      // Signature seule (revoke, comment, regprocedure) : uniquement des types.
      if (args.join(",").replace(/\s+/g, "").toLowerCase() === "uuid,text,uuid,text") continue;
      const actor = args[1];
      if (actor === "'admin'") continue;
      const owner = enclosingFunction(sql, match.index);
      if (
        actor === "'auto'" &&
        owner?.name === PUBLISH_RPC &&
        args[2]?.toLowerCase() === "null" &&
        args[3]?.toLowerCase() === "p_policy_version"
      ) {
        autoCalls.push({ name, owner });
        continue;
      }
      failures.push(
        `${name} calls app_private.apply_information_agent_fact with actor ${actor ?? "(none)"}: only the literal 'admin' is allowed, and 'auto' only in ${PUBLISH_RPC} as ('auto', null, p_policy_version)`,
      );
    }
    // SQL dynamique : tout `execute` d'une chaîne (pas `execute function` d'un déclencheur, pas un droit).
    for (const statement of sql.matchAll(
      /(?<!grant\s|revoke\s)\bexecute\b(?!\s+(?:function|procedure|on)\b)[^;]*/gi,
    )) {
      if (corePrefix.test(statement[0])) {
        failures.push(
          `${name} names app_private.apply_information_agent_fact in dynamic SQL (execute): the publication core is called directly or not at all`,
        );
      }
    }
  }
  if (!publishDefinition) {
    failures.push(`${PUBLISH_RPC} is not created by a migration`);
  } else {
    // La vente est verrouillée avant les contrôles : une opposition ou une exclusion enregistrée pendant l'attente du
    // verrou est lue.
    const saleLock = publishDefinition.body.search(
      /perform\s+1\s+from\s+public\.auction_sales\s+sale\s+where\s+sale\.id\s*=\s*v_fact\.sale_id\s+for\s+update\s*;/i,
    );
    const checks = publishDefinition.body.search(
      /information_agent_auto_publication_source_blocks\s*\(/i,
    );
    if (saleLock < 0 || saleLock > checks) {
      failures.push(
        `${PUBLISH_RPC} must lock the sale before it reads the conditions of the source`,
      );
    }
    if (
      autoCalls.filter((call) => call.name === publishDefinition.migration).length !== 1 ||
      (publishDefinition.body.match(/apply_information_agent_fact\s*\(/gi) ?? []).length !== 1
    ) {
      failures.push(
        `${PUBLISH_RPC} must call app_private.apply_information_agent_fact exactly once, with ('auto', null, p_policy_version)`,
      );
    }

    // 2. Forme de la RPC de publication automatique.
    const body = publishDefinition.body;
    const modeRead = body.search(
      /select\s+settings\.mode\s+into\s+v_mode\s+from\s+public\.information_agent_auto_publication_settings\s+settings\s+where\s+settings\.singleton\s+for\s+share\s*;/i,
    );
    const modeGuard = body.search(/if\s+v_mode\s+is\s+distinct\s+from\s+'auto'\s+then\s+return\b/i);
    const coreCall = body.search(/apply_information_agent_fact\s*\(/i);
    const firstWrite = body.search(/\b(?:insert\s+into|update\s+public\.|delete\s+from)\b/i);
    if (
      !/security\s+definer/i.test(publishDefinition.head) ||
      !/set\s+search_path\s*=\s*''/i.test(publishDefinition.head) ||
      modeRead < 0 ||
      modeGuard < modeRead ||
      coreCall < modeGuard ||
      (firstWrite >= 0 && firstWrite < modeGuard) ||
      /\bauth\s*\.\s*(?:uid|jwt|role|email)\s*\(|request\.jwt|\bis_admin\s*\(/i.test(body)
    ) {
      failures.push(
        `${publishDefinition.migration}: ${PUBLISH_RPC} must be SECURITY DEFINER with an empty search_path, read the mode under a shared lock and require 'auto' before any write and before the core, and never read the token of a client`,
      );
    }
    if (
      !/revoke\s+all\s+on\s+function\s+public\.publish_information_agent_fact_auto\s*\(\s*uuid\s*,\s*text\s*,\s*text\s*,\s*text\s*\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*;/i.test(
        allSql,
      ) ||
      !/grant\s+execute\s+on\s+function\s+public\.publish_information_agent_fact_auto\s*\(\s*uuid\s*,\s*text\s*,\s*text\s*,\s*text\s*\)\s+to\s+service_role\s*;/i.test(
        allSql,
      )
    ) {
      failures.push(
        `${PUBLISH_RPC} is not revoked from the browser roles and granted to service_role`,
      );
    }
  }
  // RPC de service du moteur : jamais données à un rôle du navigateur.
  for (const [name, sql] of all) {
    for (const statement of sql.split(";")) {
      if (!/^\s*grant\s/i.test(statement)) continue;
      const rpc =
        /(publish_information_agent_fact_auto|record_information_agent_auto_publication_decision|record_information_agent_auto_publication_arbitration|list_information_agent_facts_to_arbitrate)\b/i.exec(
          statement,
        );
      if (
        rpc &&
        /\bto\b[^;]*\b(?:anon|authenticated|public)\b/i.test(
          statement.replace(/^[\s\S]*?\bto\b/i, " to "),
        )
      ) {
        failures.push(
          `${name} grants public.${rpc[1].toLowerCase()} to a browser role (service_role only)`,
        );
      }
    }
  }
  // Aucune autre fonction ne nomme la RPC de publication ni la décision automatique du registre (sauf la RPC).
  for (const [name, sql] of all) {
    for (const match of sql.matchAll(
      /publish_information_agent_fact_auto|accept_information_agent_claim_automatically/gi,
    )) {
      const owner = enclosingFunction(sql, match.index);
      if (!owner) continue;
      const allowed =
        owner.name === PUBLISH_RPC &&
        /accept_information_agent_claim_automatically/i.test(match[0]);
      if (!allowed) {
        failures.push(
          `${name}: ${owner.name} names ${match[0]}: only ${PUBLISH_RPC} calls the automatic registry decision, and no function calls ${PUBLISH_RPC}`,
        );
      }
    }
  }

  // 3. Code de l'application et du pipeline.
  const codeRoots = [
    { url: "../src/", path: "src/" },
    { url: "../services/data-pipeline/src/", path: "services/data-pipeline/src/" },
  ];
  const PUBLISH_CALLERS = [
    "src/lib/information-agent/auto-publication-store.ts",
    "src/integrations/supabase/types.ts",
  ];
  for (const root of codeRoots) {
    let entries;
    try {
      entries = await readSourceTree(new URL(root.url, import.meta.url));
    } catch (error) {
      failures.push(
        `${root.path} cannot be read to check the publication core (${error.code ?? "error"})`,
      );
      continue;
    }
    for (const entry of entries) {
      const name = String(entry);
      if (!/\.(?:ts|tsx|mjs|cjs|js|py)$/.test(name)) continue;
      if (/\.test\.[cm]?[jt]sx?$/.test(name) || /(?:^|\/)test_[^/]*\.py$/.test(name)) continue;
      const relative = `${root.path}${name}`;
      const source = (await readSourceText(new URL(`${root.url}${name}`, import.meta.url))).replace(
        /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*/g,
        "",
      );
      if (corePrefix.test(source)) {
        failures.push(
          `${relative} names app_private.apply_information_agent_fact: only the database RPCs may call the publication core`,
        );
      }
      if (/accept_information_agent_claim_automatically/.test(source)) {
        failures.push(
          `${relative} names ${AUTO_ACCEPT}: only ${PUBLISH_RPC} calls the automatic registry decision`,
        );
      }
      if (
        /review_information_agent_fact_candidate/.test(source) &&
        !["src/lib/admin-information-agent.ts", "src/integrations/supabase/types.ts"].includes(
          relative,
        )
      ) {
        failures.push(
          `${relative} calls review_information_agent_fact_candidate: only src/lib/admin-information-agent.ts may (administrator review)`,
        );
      }
      if (
        /publish_information_agent_fact_auto/.test(source) &&
        !PUBLISH_CALLERS.includes(relative)
      ) {
        failures.push(
          `${relative} names ${PUBLISH_RPC}: only src/lib/information-agent/auto-publication-store.ts may (single automatic publication path)`,
        );
      }
    }
  }

  // Scripts, fonctions Edge et workflows : aucun ne nomme le noyau, la décision automatique ni la RPC de publication.
  const otherRoots = [
    { url: "../scripts/", path: "scripts/", pattern: /\.(?:ts|tsx|mjs|cjs|js|py|sh)$/ },
    {
      url: "../supabase/functions/",
      path: "supabase/functions/",
      pattern: /\.(?:ts|tsx|mjs|cjs|js)$/,
    },
    { url: "../.github/workflows/", path: ".github/workflows/", pattern: /\.ya?ml$/ },
  ];
  // Ce contrôle et le module qu'il importe nomment ces fonctions pour les surveiller.
  // Le test d'appels simultanés appelle la RPC sur la base locale jetable de la CI (jamais la production).
  const INVARIANT_SCRIPTS = [
    "scripts/check-security-invariants.mjs",
    "scripts/check-security-invariants-fact-registry.mjs",
    "scripts/test-information-agent-auto-publication-concurrency.mjs",
  ];
  for (const root of otherRoots) {
    let entries;
    try {
      entries = (await readdir(new URL(root.url, import.meta.url), { recursive: true })).map(
        String,
      );
    } catch (error) {
      failures.push(
        `${root.path} cannot be read to check the automatic publication path (${error.code ?? "error"})`,
      );
      continue;
    }
    for (const name of entries) {
      if (!root.pattern.test(name) || /\.test\.[cm]?[jt]sx?$/.test(name)) continue;
      const relative = `${root.path}${name}`;
      if (INVARIANT_SCRIPTS.includes(relative)) continue;
      const source = (
        await readFile(new URL(`${root.url}${name}`, import.meta.url), "utf8")
      ).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:^|\s)#[^\n]*/g, "");
      const named =
        /apply_information_agent_(?!identity_opposition\b)|accept_information_agent_claim_automatically|publish_information_agent_fact_auto/i.exec(
          source,
        );
      if (named) {
        failures.push(
          `${relative} names ${named[0]}: only the database RPCs and src/lib/information-agent/auto-publication-store.ts reach the automatic publication path`,
        );
      }
    }
  }

  // 4. Verrous levés par la seule migration de l'étape 6, contraintes de forme gardées.
  const liftedLocks = [
    "information_agent_auto_publication_settings_auto_locked",
    "information_agent_fact_publications_auto_locked",
    "auction_fact_claim_decisions_auto_locked",
    "auction_fact_claim_decisions_accepted_by_admin",
  ];
  for (const [name, sql] of all) {
    if (name === STEP6_MIGRATION || name < "20261115100000") continue;
    for (const lock of liftedLocks) {
      if (
        new RegExp(`(?:drop|rename)\\s+constraint\\s+(?:if\\s+exists\\s+)?${lock}\\b`, "i").test(
          sql,
        )
      ) {
        failures.push(
          `${name} drops or renames ${lock}: the locks of step 3 are lifted by ${STEP6_MIGRATION} only`,
        );
      }
    }
  }
  // Formes élargies par 20270105002900 aux autres professionnels que l'avocat (type établi contrôlé par source_blocks) :
  // « former » est celle de l'étape 6, admise dans sa seule migration.
  const LAWYER_ONLY = "recipient_kind\\s*=\\s*'source_lawyer'";
  const LISTING_RECIPIENT =
    "recipient_kind\\s+in\\s*\\(\\s*'source_lawyer'\\s*,\\s*'source_contact'\\s*\\)";
  const widened = (shape) => ({ definition: shape(LISTING_RECIPIENT), former: shape(LAWYER_ONLY) });
  const locks = [
    {
      name: "information_agent_fact_publications_auto_shape",
      table: "information_agent_fact_publications",
      ...widened(
        (recipient) =>
          `check\\s*\\(\\s*actor_kind\\s*<>\\s*'auto'\\s+or\\s+\\(\\s*actor_id\\s+is\\s+null\\s+and\\s+policy_version\\s*~\\s*'\\^auto_publication_v\\[0-9\\]\\{1,4\\}\\$'\\s+and\\s+${recipient}\\s*\\)\\s*\\)`,
      ),
    },
    {
      name: "auction_fact_claim_decisions_policy_check",
      table: "auction_fact_claim_decisions",
      definition:
        "check\\s*\\(\\s*\\(\\s*publication_mode\\s*=\\s*'auto'\\s*\\)\\s*=\\s*\\(\\s*policy_version\\s+is\\s+not\\s+null\\s*\\)\\s+and\\s+\\(\\s*policy_version\\s+is\\s+null\\s+or\\s+policy_version\\s*~\\s*'\\^auto_publication_v\\[0-9\\]\\{1,4\\}\\$'\\s*\\)\\s*\\)",
    },
    // Une décision automatique n'a qu'une forme : acceptation par le système, sans personne, d'un fait de l'agent,
    // première décision, vente à un seul lot, destinataire trouvé dans l'annonce.
    {
      name: "auction_fact_claim_decisions_auto_shape",
      table: "auction_fact_claim_decisions",
      ...widened(
        (recipient) =>
          `check\\s*\\(\\s*publication_mode\\s*<>\\s*'auto'\\s+or\\s+\\(\\s*decision\\s*=\\s*'accepted'\\s+and\\s+actor_kind\\s*=\\s*'system'\\s+and\\s+actor_id\\s+is\\s+null\\s+and\\s+information_agent_fact_id\\s+is\\s+not\\s+null\\s+and\\s+supersedes_decision_id\\s+is\\s+null\\s+and\\s+lot_attachment\\s*=\\s*'single_lot'\\s+and\\s+${recipient}\\s*\\)\\s*\\)`,
      ),
    },
    // Une acceptation vient d'un administrateur nommé, ou de la publication automatique, et de rien d'autre.
    {
      name: "auction_fact_claim_decisions_accepted_by_admin_or_auto",
      table: "auction_fact_claim_decisions",
      definition:
        "check\\s*\\(\\s*decision\\s*<>\\s*'accepted'\\s+or\\s+\\(\\s*actor_kind\\s*=\\s*'admin'\\s+and\\s+actor_id\\s+is\\s+not\\s+null\\s*\\)\\s+or\\s+\\(\\s*actor_kind\\s*=\\s*'system'\\s+and\\s+actor_id\\s+is\\s+null\\s+and\\s+publication_mode\\s*=\\s*'auto'\\s*\\)\\s*\\)",
    },
    {
      name: "auction_fact_claim_decisions_admin_actor",
      table: "auction_fact_claim_decisions",
      definition:
        "check\\s*\\(\\s*actor_kind\\s*<>\\s*'admin'\\s+or\\s+actor_id\\s+is\\s+not\\s+null\\s*\\)",
    },
    {
      name: "auction_fact_source_precedence_listing_never_holds",
      table: "auction_fact_source_precedence",
      definition: "check\\s*\\(\\s*not\\s+can_hold\\s+or\\s+source_kind\\s*<>\\s*'listing'\\s*\\)",
    },
    // Les dates de visite ne sont pas tenables (texte libre dans une file non effaçable) : verrou à lever par
    // une migration relue, jamais retiré en passant.
    {
      name: "auction_fact_fields_visit_dates_locked",
      table: "auction_fact_fields",
      definition:
        "check\\s*\\(\\s*field_key\\s*<>\\s*'sale\\.visit_dates'\\s+or\\s+not\\s+hold_enabled\\s*\\)",
    },
  ];
  for (const lock of locks) {
    if (!new RegExp(`constraint\\s+${lock.name}\\s+${lock.definition}`, "i").test(allSql)) {
      failures.push(`the automatic publication lock ${lock.name} is missing`);
    }
    for (const [name, sql] of all) {
      // La migration de l'étape 6, et celle des types établis pour ses deux formes, retire puis recrée aussitôt ses
      // contraintes de forme (aucun reste d'une version antérieure) : un retrait suivi, dans la même migration, de la
      // recréation exacte est admis.
      for (const drop of sql.matchAll(
        new RegExp(`drop\\s+constraint\\s+(?:if\\s+exists\\s+)?${lock.name}\\b`, "gi"),
      )) {
        const shape =
          name === STEP6_MIGRATION
            ? (lock.former ?? lock.definition)
            : name === ESTABLISHED_RECIPIENTS_MIGRATION && lock.former
              ? lock.definition
              : null;
        const recreated =
          shape &&
          new RegExp(
            `^\\s*;\\s*alter\\s+table\\s+public\\.${lock.table}\\s+add\\s+constraint\\s+${lock.name}\\s+${shape}`,
            "i",
          ).test(sql.slice(drop.index + drop[0].length));
        if (!recreated) failures.push(`${name} drops the automatic publication lock ${lock.name}`);
      }
      if (new RegExp(`rename\\s+constraint\\s+${lock.name}\\b`, "i").test(sql)) {
        failures.push(`${name} renames the automatic publication lock ${lock.name}`);
      }
      if (
        new RegExp(
          `drop\\s+table\\s+(?:if\\s+exists\\s+)?(?:[a-z0-9_.,\\s]*,\\s*)?(?:public\\.)?${lock.table}\\b`,
          "i",
        ).test(sql) ||
        new RegExp(
          `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?${lock.table}\\s+rename\\s+to\\b`,
          "i",
        ).test(sql)
      ) {
        failures.push(
          `${name} drops or renames public.${lock.table}, which carries the lock ${lock.name}`,
        );
      }
    }
  }

  // 5. Le réglage n'est écrit que par les deux RPC d'administration (le mode « auto » n'est posé que par un
  //    administrateur, avec son jeton), hors la création de sa ligne unique.
  const SETTINGS_WRITERS = [
    "public.set_information_agent_auto_publication_mode",
    "public.stop_information_agent_auto_publication",
  ];
  const settingsSeed =
    /^insert\s+into\s+public\.information_agent_auto_publication_settings\s*\(\s*singleton\s*\)\s+values\s*\(\s*true\s*\)\s+on\s+conflict\s*\(\s*singleton\s*\)\s+do\s+nothing$/i;
  const settingsWrite =
    /\b(?:update\s+(?:only\s+)?|insert\s+into\s+|merge\s+into\s+|copy\s+)(?:"?public"?\s*\.\s*)?"?information_agent_auto_publication_settings"?\b|\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?public"?\s*\.\s*)?"?information_agent_auto_publication_settings"?[^;]*\balter\s+(?:column\s+)?"?mode"?\b|\bexecute\b(?!\s+(?:function|procedure)\b)[^;]*auto_publication_settings/gi;
  for (const [name, sql] of all) {
    for (const match of sql.matchAll(settingsWrite)) {
      const owner = enclosingFunction(sql, match.index);
      if (owner && SETTINGS_WRITERS.includes(owner.name) && !/^execute\b/i.test(match[0])) continue;
      const statement = sql
        .slice(match.index, sql.indexOf(";", match.index))
        .replace(/\s+/g, " ")
        .trim();
      if (
        !owner &&
        name === "20261115100000_information_agent_auto_publication_simulation.sql" &&
        settingsSeed.test(statement)
      ) {
        continue;
      }
      failures.push(
        `${name} writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode and stop_information_agent_auto_publication: only an administrator sets the mode`,
      );
    }
  }
  const setMode = lastDefinition("public.set_information_agent_auto_publication_mode");
  if (
    !setMode ||
    !/v_actor\s+uuid\s*:=\s*\(\s*select\s+auth\.uid\s*\(\s*\)\s*\)\s*;/i.test(setMode.body) ||
    !/if\s+not\s+public\.is_admin\s*\(\s*\)\s+or\s+v_actor\s+is\s+null\s+then\s+raise\s+exception\s+using\s+errcode\s*=\s*'42501'/i.test(
      setMode.body,
    ) ||
    /grant\s+execute\s+on\s+function\s+public\.set_information_agent_auto_publication_mode\s*\([^)]*\)\s+to\s+[^;]*\b(?:anon|public)\b/i.test(
      allSql,
    )
  ) {
    failures.push(
      "public.set_information_agent_auto_publication_mode must take the author from (select auth.uid()), require public.is_admin() first, and never be granted to anon or public",
    );
  }

  // 6. Journal des décisions du registre : 'manual' partout, sauf la décision automatique du registre.
  for (const [name, sql] of all) {
    if (!sql.includes("auction_fact_claim_decisions")) continue;
    for (const match of sql.matchAll(
      /insert\s+into\s+(?:public\.)?auction_fact_claim_decisions\s*(?:as\s+[a-z_]+\s*)?\(/gi,
    )) {
      const columns = topLevelArgs(sql.slice(match.index + match[0].length));
      const position = columns.args.findIndex((column) => /^publication_mode$/i.test(column));
      if (position < 0) continue;
      const rest = sql.slice(match.index + match[0].length + columns.end + 1);
      const statement = rest.slice(0, rest.search(/;|$/));
      const values = /^\s*values\s*\(/i.exec(statement);
      const expected =
        enclosingFunction(sql, match.index)?.name === AUTO_ACCEPT ? "'auto'" : "'manual'";
      let literalOnly = Boolean(values);
      let cursor = values ? values[0].length : 0;
      while (literalOnly) {
        const row = topLevelArgs(statement.slice(cursor));
        if (row.args[position] !== expected) literalOnly = false;
        const next = /^\s*,\s*\(/.exec(statement.slice(cursor + row.end + 1));
        if (!next) break;
        cursor += row.end + 1 + next[0].length;
      }
      if (!literalOnly) {
        failures.push(
          `${name} inserts into public.auction_fact_claim_decisions with a publication_mode that is not the literal ${expected} (only ${AUTO_ACCEPT} writes 'auto')`,
        );
      }
    }
    if (
      /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?auction_fact_claim_decisions\s+[^;]*\balter\s+(?:column\s+)?publication_mode\s+(?:set|drop)\s+default/i.test(
        sql,
      )
    ) {
      failures.push(
        `${name} changes the default publication_mode of public.auction_fact_claim_decisions (it must stay 'manual')`,
      );
    }
  }

  // 8. Journal des publications de l'agent : écrit par le seul noyau (aucune seconde source de lignes 'auto').
  for (const [name, sql] of all) {
    for (const match of sql.matchAll(
      /\binsert\s+into\s+(?:"?public"?\s*\.\s*)?"?information_agent_fact_publications"?\b|\b(?:copy|merge\s+into)\s+(?:"?public"?\s*\.\s*)?"?information_agent_fact_publications"?\b|\bexecute\b(?!\s+(?:function|procedure)\b)[^;]*information_agent_fact_publications/gi,
    )) {
      const owner = enclosingFunction(sql, match.index);
      if (owner?.name === "app_private.apply_information_agent_fact" && /^insert\b/i.test(match[0]))
        continue;
      failures.push(
        `${name} writes public.information_agent_fact_publications outside app_private.apply_information_agent_fact (${owner?.name ?? "migration body"}): only the publication core writes the publication journal`,
      );
    }
  }

  // 9. Journal des publications de l'agent : une ligne ne change que de vente (fusion de fiches) et ne part qu'avec
  //    sa vente (déclencheur information_agent_fact_publications_guard, 20261211100000) ; aucune migration ne le
  //    retire, ne le désactive, ni ne réécrit une autre colonne que sale_id.
  {
    const guard = lastDefinition("app_private.information_agent_fact_publications_guard");
    if (
      !guard ||
      !/if\s+tg_op\s*=\s*'DELETE'\s+then\s+if\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.auction_sales\s+sale\s+where\s+sale\.id\s*=\s*old\.sale_id\s*\)\s+then\s+return\s+old\s*;\s*end\s+if\s*;\s*raise\s+exception/i.test(
        guard.body,
      ) ||
      !/\(\s*pg_catalog\.to_jsonb\s*\(\s*new\s*\)\s*-\s*'sale_id'\s*-\s*'actor_id'\s*\)\s+is\s+distinct\s+from\s+\(\s*pg_catalog\.to_jsonb\s*\(\s*old\s*\)\s*-\s*'sale_id'\s*-\s*'actor_id'\s*\)/i.test(
        guard.body,
      ) ||
      !/create\s+trigger\s+information_agent_fact_publications_guard\s+before\s+update\s+or\s+delete\s+on\s+public\.information_agent_fact_publications\s+for\s+each\s+row\s+execute\s+function\s+app_private\.information_agent_fact_publications_guard\s*\(\s*\)/i.test(
        allSql,
      ) ||
      !/create\s+trigger\s+information_agent_fact_publications_no_truncate\s+before\s+truncate\s+on\s+public\.information_agent_fact_publications\b/i.test(
        allSql,
      )
    ) {
      failures.push(
        "public.information_agent_fact_publications must keep its guard: a row only changes sale (record merge), only leaves with its sale, and the journal is never truncated",
      );
    }
    for (const [name, sql] of all) {
      for (const match of sql.matchAll(
        /\b(?:drop\s+trigger\s+(?:if\s+exists\s+)?|alter\s+trigger\s+)(information_agent_fact_publications_(?:guard|no_truncate))\b|\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?information_agent_fact_publications\s+disable\s+trigger\b|\bdrop\s+function\s+(?:if\s+exists\s+)?app_private\.information_agent_fact_publications_guard\b/gi,
      )) {
        // L'étape 6 retire puis recrée ses déclencheurs (aucun reste d'une version antérieure).
        if (
          name === STEP6_MIGRATION &&
          match[1] &&
          new RegExp(
            `^\\s+on\\s+public\\.information_agent_fact_publications\\s*;\\s*create\\s+trigger\\s+${match[1]}\\b`,
            "i",
          ).test(sql.slice(match.index + match[0].length))
        ) {
          continue;
        }
        failures.push(
          `${name} removes or disables the guard of public.information_agent_fact_publications`,
        );
      }
      for (const match of sql.matchAll(
        /\bupdate\s+(?:only\s+)?(?:public\.)?information_agent_fact_publications\b(?:\s+(?!set\b)[a-z_][a-z0-9_]*)?\s+set\s+([\s\S]*?)(?:\bwhere\b|;|$)/gi,
      )) {
        const columns = [
          ...match[1].matchAll(/(?:^|,)\s*(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)\s*=/gi),
        ].map((column) => column[1].toLowerCase());
        if (!columns.length || columns.some((column) => column !== "sale_id")) {
          failures.push(
            `${name} rewrites public.information_agent_fact_publications beyond sale_id: a publication never changes its fact, author, author kind or policy version`,
          );
        }
      }
    }
  }

  // 10. Source d'un fait : conditions d'une pièce jointe gardées, lues avant le noyau et avant tout appel de Haiku.
  {
    // Qui est le destinataire, qui écrit pour lui, quelle visite est admise : corps épinglés (commentaires exclus).
    const REVIEWED_RULE_BODIES = [
      [
        "app_private.information_agent_contacted_sender",
        "9af1945b27c71f8529b9b03caed80e6bdddf8d84d1bcd28b8a5365d269ef501f",
      ],
      [
        "app_private.information_agent_auto_publication_visit_blocks",
        "1195be4157765677a629da35f4e56413e823142830de31a38120d8c0fd031234",
      ],
      [
        "app_private.information_agent_visit_outdated",
        "f564d26329f4e9edc5c9baaefd3980723a0e6753e91ca3c5fbb56e85b686180b",
      ],
      [
        "public.information_agent_case_recipients",
        "53a9c4e493c00ae5997fd6f189d1ec13d297ce47cd01dff5b015c83d42f1ae03",
      ],
    ];
    const SOURCE_BLOCKS = "app_private.information_agent_auto_publication_source_blocks";
    const source = lastDefinition(SOURCE_BLOCKS);
    const selection = lastDefinition("public.list_information_agent_facts_to_arbitrate");
    const publishBody = publishDefinition?.body ?? "";
    const sourceCall = publishBody.search(
      /app_private\.information_agent_auto_publication_source_blocks\s*\(\s*v_fact\.id\s*\)/i,
    );
    const required = [
      /coalesce\s*\(\s*v_asset\.metadata\s*->>\s*'evidence_kind'\s*,\s*''\s*\)\s*=\s*'email_body'/i,
      /like\s+'portal:%'/i,
      /v_extraction\.status\s+is\s+distinct\s+from\s+'completed'/i,
      /'\{reading,complete\}'/i,
      /'\{reading,model_pages\}'[\s\S]*@>\s*pg_catalog\.jsonb_build_array\s*\(\s*v_fact\.source_page\s*\)/i,
      /not\s+like\s+'semantic%'/i,
      /v_extraction\.document_kind\s+is\s+null\s+or\s+not\s+\(\s*app_private\.information_agent_auto_publication_closed_lists\s*\(\s*\)\s*->\s*'document_kinds'\s*\)\s*\?\s*v_extraction\.document_kind\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'attachment_kind_excluded'/i,
      /if\s+not\s+app_private\.information_agent_auto_publication_outside_annexes\s*\(\s*v_extraction\.metadata\s*->\s*'reading'\s*,\s*v_fact\.source_page\s*,\s*v_fact\.evidence_excerpt\s*\)\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'source_page_in_pv_or_lease'/i,
      /'\{reading,prompt_injection_seen\}'\s*\)\s+is\s+distinct\s+from\s+'false'::jsonb/i,
      /coalesce\s*\(\s*v_fact\.metadata\s*->\s*'review_reasons'\s*,\s*'\[\]'::jsonb\s*\)\s*<>\s*'\[\]'::jsonb\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'statement_review_reason'/i,
      /jsonb_array_elements\s*\(\s*v_extraction\.extracted_facts\s*\|\|\s*coalesce\s*\(\s*v_extraction\.metadata\s*->\s*'rule_signals'/i,
    ];
    const closedLists = lastDefinition(
      "app_private.information_agent_auto_publication_closed_lists",
    );
    const judged = lastDefinition("app_private.information_agent_auto_publication_judged_value");
    const annexes = lastDefinition(
      "app_private.information_agent_auto_publication_outside_annexes",
    );
    const revokedFromApi = (signature) =>
      new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${signature}\\s+from\\s+public\\s*,\\s*anon\\s*,\\s*authenticated\\s*,\\s*service_role\\s*;`,
        "i",
      ).test(allSql);
    const grantedTo = (name) =>
      new RegExp(`grant\\s+[^;]*\\bon\\s+function\\s+${name}\\b`, "i").test(allSql);
    if (
      !closedLists ||
      /security\s+definer/i.test(closedLists.head) ||
      !/'document_kinds'\s*,\s*pg_catalog\.jsonb_build_array\s*\(\s*'cahier_conditions_vente'\s*,\s*'conditions_vente'\s*\)/i.test(
        closedLists.body,
      ) ||
      !revokedFromApi(
        "app_private\\.information_agent_auto_publication_closed_lists\\s*\\(\\s*\\)",
      ) ||
      grantedTo("app_private\\.information_agent_auto_publication_closed_lists") ||
      !judged ||
      /security\s+definer/i.test(judged.head) ||
      !revokedFromApi(
        "app_private\\.information_agent_auto_publication_judged_value\\s*\\(\\s*text\\s*,\\s*jsonb\\s*\\)",
      ) ||
      grantedTo("app_private\\.information_agent_auto_publication_judged_value") ||
      !annexes ||
      /security\s+definer/i.test(annexes.head) ||
      [
        /p_reading\s*\?\s*'first_annex_page'/i,
        /when\s+'number'\s+then\s+\(\s*p_reading\s*->\s*'first_annex_page'\s*\)::numeric\s*>\s*p_source_page/i,
        /then\s+\(\s*annex\s*\)::numeric\s*<=\s*p_source_page\s+else\s+true\s+end/i,
        /then\s+\(\s*named\s*\)::numeric\s*=\s*p_source_page\s+else\s+true\s+end/i,
        /preneur\|bailleur/i,
      ].some((pattern) => !pattern.test(annexes.body)) ||
      !revokedFromApi(
        "app_private\\.information_agent_auto_publication_outside_annexes\\s*\\(\\s*jsonb\\s*,\\s*integer\\s*,\\s*text\\s*\\)",
      ) ||
      grantedTo("app_private\\.information_agent_auto_publication_outside_annexes")
    ) {
      failures.push(
        `${closedLists?.migration ?? judged?.migration ?? "migrations"}: the closed lists (publishable kinds of document: cahier_conditions_vente and conditions_vente only), the judged value of a fact and the annex check (first annex heading, report or lease pages, named occupants) must be kept and revoked from every API role`,
      );
    }
    // Page exclue d'une pièce (20261212100300, revue de sécurité du 30/11/2026) : une autre valeur n'est écartée que
    // pour un champ numérique, lue sur une page listée de procès-verbal, de bail ou d'occupant nommé, lecture des annexes
    // présente ; jamais pour l'occupation. Seuls les deux contrôles « autre valeur » de source_blocks l'appellent, avec
    // le champ du fait. La fonction n'est donnée à aucun rôle de l'API. Une page de l'échantillon de contrôle du filtre
    // des pages n'est jamais publiée.
    const EXCLUDED_PAGE = "app_private.information_agent_auto_publication_excluded_page";
    const excludedPage = lastDefinition(EXCLUDED_PAGE);
    if (excludedPage) {
      const calls = [
        ...(source?.body ?? "").matchAll(
          /app_private\.information_agent_auto_publication_excluded_page\s*\(/gi,
        ),
      ].map(
        (match) => topLevelArgs((source?.body ?? "").slice(match.index + match[0].length)).args,
      );
      // Tout appel (hors définition, revoke, grant ou comment, qui nomment la fonction après « function ») doit être
      // dans une définition de source_blocks.
      const callersElsewhere = all.some(([, sql]) =>
        [...sql.matchAll(/information_agent_auto_publication_excluded_page\s*\(/gi)].some(
          (match) => {
            const before = sql.slice(0, match.index);
            if (/\bfunction\s+app_private\.\s*$/i.test(before)) return false;
            const owner = [
              ...before.matchAll(/create\s+or\s+replace\s+function\s+([a-z0-9_.]+)\s*\(/gi),
            ].at(-1);
            return (
              owner?.[1].toLowerCase() !==
              "app_private.information_agent_auto_publication_source_blocks"
            );
          },
        ),
      );
      if (
        /security\s+definer/i.test(excludedPage.head) ||
        !/p_fact_key\s+in\s*\(\s*'surface_m2'\s*,\s*'land_surface_m2'\s*,\s*'rooms_count'\s*,\s*'starting_price_eur'\s*\)/i.test(
          excludedPage.body,
        ) ||
        /occupancy/i.test(excludedPage.body) ||
        !/p_reading\s*\?\s*'first_annex_page'/i.test(excludedPage.body) ||
        !/p_reading\s*->\s*'pv_or_lease_pages'\s*\)\s*@>/i.test(excludedPage.body) ||
        calls.length !== 2 ||
        calls.some((args) => args.length !== 3 || args[2] !== "v_fact.fact_key") ||
        callersElsewhere ||
        !revokedFromApi(
          "app_private\\.information_agent_auto_publication_excluded_page\\s*\\(\\s*jsonb\\s*,\\s*jsonb\\s*,\\s*text\\s*\\)",
        ) ||
        grantedTo("app_private\\.information_agent_auto_publication_excluded_page")
      ) {
        failures.push(
          `${excludedPage.migration}: app_private.information_agent_auto_publication_excluded_page must only exclude a numeric field read on a listed report, lease or named occupant page, never an occupancy, be called only by the two other-value checks of source_blocks, and be granted to no API role`,
        );
      }
      if (
        !/'source_page_in_control_sample'/.test(source?.body ?? "") ||
        !/'\{page_filter,sample\}'/.test(source?.body ?? "")
      ) {
        failures.push(
          `${source?.migration ?? "migrations"}: ${SOURCE_BLOCKS} must refuse a source page of the control sample of the page filter`,
        );
      }
    }
    if (
      !source ||
      /security\s+definer/i.test(source.head) ||
      required.some((pattern) => !pattern.test(source.body)) ||
      !/revoke\s+all\s+on\s+function\s+app_private\.information_agent_auto_publication_source_blocks\s*\(\s*uuid\s*\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role\s*;/i.test(
        allSql,
      ) ||
      /grant\s+[^;]*\bon\s+function\s+app_private\.information_agent_auto_publication_source_blocks\b/i.test(
        allSql,
      )
    ) {
      failures.push(
        `${source?.migration ?? "migrations"}: ${SOURCE_BLOCKS} must keep the conditions of a fact of an attachment (read in full by the model, page read by the model, fact of the model with its citation, a kind of the closed list, a source page outside a report or lease annex, no instruction to a model, no review reason, no other value, rule values included) and be granted to no API role`,
      );
    }
    if (
      !/cardinality\s*\(\s*public\.sales_excluded_from_document_reading\s*\(\s*array\[v_fact\.sale_id\]\s*\)\s*\)\s*>\s*0\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'attachment_reading_excluded'/i.test(
        source?.body ?? "",
      ) ||
      !/cardinality\s*\(\s*public\.information_agent_opposed_cases\s*\(\s*array\[v_fact\.case_id\]\s*\)\s*\)\s*>\s*0\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'contact_opposed'/i.test(
        source?.body ?? "",
      )
    ) {
      failures.push(
        `${source?.migration ?? "migrations"}: ${SOURCE_BLOCKS} must refuse a fact of an attachment of a sale excluded from document reading, and every fact of an opposed recipient (address, identity or structure)`,
      );
    }
    if (
      !/if\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.information_agent_case_recipients\s*\(\s*array\[v_fact\.case_id\]\s*\)\s+recipient\s+where\s+recipient\.recipient_type\s+is\s+not\s+null\s*\)\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*'recipient_not_established'/i.test(
        source?.body ?? "",
      ) ||
      !/if\s+v_fact\.fact_key\s*=\s*'visit_information'\s+then\s+v_reasons\s*:=\s*v_reasons\s*\|\|\s*app_private\.information_agent_auto_publication_visit_blocks\s*\(\s*v_fact\.id\s*\)/i.test(
        source?.body ?? "",
      )
    ) {
      failures.push(
        `${source?.migration ?? "migrations"}: ${SOURCE_BLOCKS} must refuse a recipient without an established type, and read the conditions of a visit`,
      );
    }
    for (const [name, reviewed] of REVIEWED_RULE_BODIES) {
      const rule = lastDefinition(name);
      const fingerprint = rule && createHash("sha256").update(rule.body).digest("hex");
      if (fingerprint !== reviewed) {
        failures.push(
          `${rule?.migration ?? "migrations"}: the body of ${name} is not the reviewed one (fingerprint ${fingerprint}): review who may be published without a person, then update REVIEWED_RULE_BODIES in the same commit`,
        );
      }
    }
    if (sourceCall < 0 || sourceCall > publishBody.search(/apply_information_agent_fact\s*\(/i)) {
      failures.push(
        `${publishDefinition?.migration ?? "migrations"}: ${PUBLISH_RPC} must read ${SOURCE_BLOCKS} before the publication core`,
      );
    }
    if (
      !selection ||
      !/cardinality\s*\(\s*app_private\.information_agent_auto_publication_source_blocks\s*\(\s*fact\.id\s*\)\s*\)\s*=\s*0/i.test(
        selection.body,
      )
    ) {
      failures.push(
        `${selection?.migration ?? "migrations"}: public.list_information_agent_facts_to_arbitrate must require ${SOURCE_BLOCKS} to be empty before Haiku is called`,
      );
    }
  }

  // 7. Tables réservées au serveur, en lecture seule.
  for (const table of [
    "information_agent_auto_publication_settings",
    "information_agent_auto_publication_mode_changes",
    "information_agent_auto_publication_decisions",
    "information_agent_auto_publication_arbitrations",
  ]) {
    const qualified = `public\\.${table}`;
    if (
      !new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${qualified}\\b`, "i").test(
        allSql,
      )
    ) {
      failures.push(`public.${table} is not created by a migration`);
      continue;
    }
    if (
      !new RegExp(`alter\\s+table\\s+${qualified}\\s+enable\\s+row\\s+level\\s+security`, "i").test(
        allSql,
      ) ||
      !new RegExp(
        `revoke\\s+all\\s+on\\s+table\\s+${qualified}\\s+from\\s+public,\\s*anon,\\s*authenticated,\\s*service_role`,
        "i",
      ).test(allSql)
    ) {
      failures.push(`public.${table} is not closed to the API roles (RLS and revoke all)`);
    }
    for (const [name, sql] of all) {
      if (new RegExp(`create\\s+policy[^;]*\\b${qualified}\\b`, "i").test(sql)) {
        failures.push(`${name} opens public.${table} with a policy`);
      }
      // Ni supprimée, ni renommée : le réglage porte le mode, les journaux la trace.
      if (
        new RegExp(
          `drop\\s+table\\s+(?:if\\s+exists\\s+)?(?:[a-z0-9_.,\\s]*,\\s*)?(?:public\\.)?${table}\\b`,
          "i",
        ).test(sql) ||
        new RegExp(
          `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?${table}\\s+rename\\s+to\\b`,
          "i",
        ).test(sql)
      ) {
        failures.push(`${name} drops or renames public.${table}`);
      }
      for (const statement of sql.split(";")) {
        if (!/^\s*grant\s/i.test(statement) || !new RegExp(`\\b${table}\\b`, "i").test(statement)) {
          continue;
        }
        if (
          !new RegExp(
            `^\\s*grant\\s+select\\s+on\\s+(?:table\\s+)?${qualified}\\s+to\\s+service_role\\s*$`,
            "i",
          ).test(statement)
        ) {
          failures.push(
            `${name} grants more than SELECT to service_role on public.${table} (written only by its RPC)`,
          );
        }
      }
    }
  }
}

// Journal central des emails (module « Emails », lots 3 et 4, 01/11/2026) : deux tables réservées à
// service_role (RLS activée, aucune politique, aucun droit pour public, anon ni authenticated), des fonctions
// SECURITY DEFINER à search_path vide jamais exécutables par les rôles du navigateur, et un journal qui ne
// porte aucun corps de message. Le contrôle générique ci-dessus couvre déjà toute table créée après le
// 03/11/2026 ; celui-ci nomme ces deux tables et leurs fonctions pour qu'un changement de migration ne les
// ouvre pas en silence.
{
  const stripSql = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const emailMigrations = [...migrationSources]
    .filter(([name]) => name >= "20261110210000")
    .map(([name, source]) => [name, stripSql(source)]);
  const emailSql = emailMigrations.map(([, sql]) => sql).join("\n");
  for (const table of ["email_send_log", "admin_email_access_log"]) {
    if (
      !new RegExp(
        `alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`,
        "i",
      ).test(emailSql)
    ) {
      failures.push(`public.${table} does not enable row level security`);
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+table\\s+public\\.${table}\\s+from\\s+public,\\s*anon,\\s*authenticated`,
        "i",
      ).test(emailSql)
    ) {
      failures.push(`public.${table} is not closed to public, anon and authenticated`);
    }
    if (new RegExp(`create\\s+policy[^;]*\\b${table}\\b`, "i").test(emailSql)) {
      failures.push(`public.${table} is opened by a policy (service_role only)`);
    }
  }
  for (const fn of [
    "public.record_email_send",
    "public.record_email_delivery_event",
    "public.admin_email_received_list",
  ]) {
    const definition = new RegExp(
      `create\\s+or\\s+replace\\s+function\\s+${fn.replace(".", "\\.")}\\([\\s\\S]*?\\$\\$;`,
      "i",
    ).exec(emailSql)?.[0];
    if (
      !definition ||
      !/security\s+definer/i.test(definition) ||
      !/set\s+search_path\s*=\s*''/i.test(definition)
    ) {
      failures.push(`${fn} is not a SECURITY DEFINER function with an empty search_path`);
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${fn.replace(".", "\\.")}\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`,
        "i",
      ).test(emailSql)
    ) {
      failures.push(`${fn} is executable by public, anon or authenticated`);
    }
    if (
      new RegExp(
        `grant\\s+execute\\s+on\\s+function\\s+${fn.replace(".", "\\.")}\\([^)]*\\)\\s+to\\s+[^;]*\\b(?:public|anon|authenticated)\\b`,
        "i",
      ).test(emailSql)
    ) {
      failures.push(`${fn} is granted to a browser role`);
    }
  }
  // Aucun corps de message au journal des envois.
  const logTable =
    /create\s+table\s+if\s+not\s+exists\s+public\.email_send_log\s*\(([\s\S]*?)\n\);/i.exec(
      emailSql,
    )?.[1];
  if (!logTable) {
    failures.push("public.email_send_log is not created by a migration");
  } else if (
    /\b(?:body|html|text_body|body_text|content|message)\b\s+(?:text|jsonb|varchar)/i.test(logTable)
  ) {
    failures.push("public.email_send_log stores a message body (the log keeps metadata only)");
  }
  // run_data_retention appelle les deux purges du lot, dans sa dernière définition.
  const lastRetention = [...migrationSources]
    .filter(([, source]) =>
      /create\s+or\s+replace\s+function\s+public\.run_data_retention\(/i.test(source),
    )
    .map(([name]) => name)
    .sort()
    .at(-1);
  const retentionSource = stripSql(migrationSources.get(lastRetention) ?? "");
  for (const purge of ["purge_email_send_log", "purge_admin_email_access_log"]) {
    if (!retentionSource.includes(purge)) {
      failures.push(`${lastRetention} (latest run_data_retention) does not call ${purge}`);
    }
  }
}

// Achat d'une vente à l'unité (lot 3, 20261122100000) : public.sale_unlock_purchases a la RLS activée et ne
// reçoit aucun droit pour public, anon ni authenticated (dans aucune migration) ; le déblocage acheté n'est
// accordé que par le rôle de service (grant_purchased_sale_unlock), comme la réservation, les états de
// paiement et la déduction : chacune, dans sa dernière définition, est SECURITY DEFINER à search_path vide,
// retirée à public, anon et authenticated, jamais accordée à un rôle du navigateur. Seul
// redeem_sale_unlock_credit (le compte utilise son crédit, identifié par auth.uid()) s'ouvre à authenticated,
// jamais à anon.
{
  const stripSql = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const migrations = [...migrationSources].map(([name, source]) => [name, stripSql(source)]);
  const allSql = migrations.map(([, sql]) => sql).join("\n");
  if (
    !/alter\s+table\s+(?:only\s+)?public\.sale_unlock_purchases\s+enable\s+row\s+level\s+security/i.test(
      allSql,
    )
  ) {
    failures.push("public.sale_unlock_purchases does not enable row level security");
  }
  if (
    !/revoke\s+all\s+on\s+table\s+public\.sale_unlock_purchases\s+from\s+public,\s*anon,\s*authenticated/i.test(
      allSql,
    )
  ) {
    failures.push("public.sale_unlock_purchases is not closed to public, anon and authenticated");
  }
  for (const [name, sql] of migrations) {
    for (const statement of sql.split(";")) {
      if (!/^\s*grant\s/i.test(statement)) continue;
      if (!/\bpublic\.sale_unlock_purchases\b/i.test(statement)) continue;
      const roles = statement.replace(/^[\s\S]*?\bto\b/i, "").replace(/\bpublic\.[a-z0-9_]+/gi, "");
      if (/\b(?:anon|authenticated|public)\b/i.test(roles)) {
        failures.push(`${name} grants a right on public.sale_unlock_purchases to a browser role`);
      }
    }
  }
  const lastDefinition = (fn) =>
    migrations
      .flatMap(([, sql]) => [
        ...sql.matchAll(
          new RegExp(
            `create\\s+or\\s+replace\\s+function\\s+${fn.replace(".", "\\.")}\\([\\s\\S]*?\\$\\$;`,
            "gi",
          ),
        ),
      ])
      .at(-1)?.[0];
  const definerWithEmptyPath = (definition) =>
    Boolean(definition) &&
    /security\s+definer/i.test(definition) &&
    /set\s+search_path\s*=\s*''/i.test(definition);
  const grantsTo = (fn, roles) =>
    new RegExp(
      `grant\\s+(?:execute|all)[^;]*\\bon\\s+function\\s+${fn.replace(".", "\\.")}\\s*\\([^)]*\\)\\s+to\\s+[^;]*\\b(?:${roles})\\b`,
      "i",
    ).test(allSql);
  for (const fn of [
    "public.grant_purchased_sale_unlock",
    "public.reserve_sale_unlock_purchase",
    "public.attach_sale_unlock_checkout",
    "public.expire_sale_unlock_purchase",
    "public.record_reversed_sale_unlock_purchase",
    "public.record_sale_unlock_payment_state",
    "public.reserve_unit_purchase_deduction",
    "public.preview_unit_purchase_deduction",
    "public.settle_unit_purchase_deduction",
    "public.release_unit_purchase_deduction",
  ]) {
    if (!definerWithEmptyPath(lastDefinition(fn))) {
      failures.push(`${fn} is not a SECURITY DEFINER function with an empty search_path`);
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${fn.replace(".", "\\.")}\\s*\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`,
        "i",
      ).test(allSql)
    ) {
      failures.push(`${fn} is not revoked from public, anon and authenticated`);
    }
    if (grantsTo(fn, "public|anon|authenticated")) {
      failures.push(`${fn} is granted to a browser role (service_role only)`);
    }
  }
  if (!definerWithEmptyPath(lastDefinition("public.redeem_sale_unlock_credit"))) {
    failures.push(
      "public.redeem_sale_unlock_credit is not a SECURITY DEFINER function with an empty search_path",
    );
  }
  if (grantsTo("public.redeem_sale_unlock_credit", "public|anon")) {
    failures.push("public.redeem_sale_unlock_credit is granted to public or anon");
  }
}

// Demandes de droits (conformité, 20261202100000) : public.data_subject_requests reste réservée au rôle de
// service (RLS activée, fermée à public, anon et authenticated, aucune politique, aucun droit accordé à un
// rôle du navigateur dans aucune migration) ; les fonctions du suivi (alertes d'échéance, crédits lus par la
// garde avant effacement) sont, dans leur dernière définition, SECURITY DEFINER à search_path vide, retirées
// à public, anon et authenticated et jamais accordées à un rôle du navigateur. La route cron qui les appelle
// est operational-health, déjà couverte par « cron-routes-authenticated ».
{
  const stripSql = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  const migrations = [...migrationSources].map(([name, source]) => [name, stripSql(source)]);
  const allSql = migrations.map(([, sql]) => sql).join("\n");
  if (
    !/alter\s+table\s+(?:only\s+)?public\.data_subject_requests\s+enable\s+row\s+level\s+security/i.test(
      allSql,
    )
  ) {
    failures.push("public.data_subject_requests does not enable row level security");
  }
  if (
    !/revoke\s+all\s+on\s+table\s+public\.data_subject_requests\s+from\s+public,\s*anon,\s*authenticated/i.test(
      allSql,
    )
  ) {
    failures.push("public.data_subject_requests is not closed to public, anon and authenticated");
  }
  if (/create\s+policy[^;]*\bon\s+public\.data_subject_requests\b/i.test(allSql)) {
    failures.push("public.data_subject_requests is opened by a policy (service_role only)");
  }
  for (const [name, sql] of migrations) {
    for (const statement of sql.split(";")) {
      if (!/^\s*grant\s/i.test(statement)) continue;
      if (!/\bpublic\.data_subject_requests\b/i.test(statement)) continue;
      const roles = statement.replace(/^[\s\S]*?\bto\b/i, "").replace(/\bpublic\.[a-z0-9_]+/gi, "");
      if (/\b(?:anon|authenticated|public)\b/i.test(roles)) {
        failures.push(`${name} grants a right on public.data_subject_requests to a browser role`);
      }
    }
  }
  for (const fn of [
    "public.evaluate_privacy_request_health",
    "public.account_sale_unlock_credits",
  ]) {
    const pattern = fn.replace(".", "\\.");
    const definition = migrations
      .flatMap(([, sql]) => [
        ...sql.matchAll(
          new RegExp(`create\\s+or\\s+replace\\s+function\\s+${pattern}\\([\\s\\S]*?\\$\\$;`, "gi"),
        ),
      ])
      .at(-1)?.[0];
    if (!definition) {
      failures.push(`${fn} is not created by a migration`);
      continue;
    }
    if (
      !/security\s+definer/i.test(definition) ||
      !/set\s+search_path\s*=\s*''/i.test(definition)
    ) {
      failures.push(`${fn} is not a SECURITY DEFINER function with an empty search_path`);
    }
    if (
      !new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+${pattern}\\s*\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`,
        "i",
      ).test(allSql)
    ) {
      failures.push(`${fn} is executable by public, anon or authenticated`);
    }
    if (
      new RegExp(
        `grant\\s+(?:execute|all)[^;]*\\bon\\s+function\\s+${pattern}\\s*\\([^)]*\\)\\s+to\\s+[^;]*\\b(?:public|anon|authenticated)\\b`,
        "i",
      ).test(allSql)
    ) {
      failures.push(`${fn} is granted to a browser role`);
    }
  }
}

// « Mon dossier » vidé 6 mois après l'audience (20261215100000) : public.purge_followed_sale_dossiers, dans sa
// dernière définition, est SECURITY DEFINER à search_path vide, retirée à public, anon et authenticated et jamais
// accordée à un rôle du navigateur ; chaque colonne de public.user_favorites qu'un compte peut modifier (grant
// update (...) to authenticated, toutes migrations) est vidée par la purge ; la tâche data-retention l'appelle.
// Une colonne ajoutée au dossier sans être ajoutée à la purge survivrait à l'audience.
{
  const migrations = [...migrationSources].map(([name, source]) => [
    name,
    stripSqlComments(source),
  ]);
  const allSql = migrations.map(([, sql]) => sql).join("\n");
  const fn = "public.purge_followed_sale_dossiers";
  const pattern = fn.replace(".", "\\.");
  const definition = migrations
    .filter(([, sql]) => sql.includes(fn))
    .flatMap(([, sql]) => functionDefinitions(sql).definitions)
    .filter((entry) => entry.name === fn)
    .at(-1);
  if (!definition) {
    failures.push(`${fn} is not created by a migration`);
  } else {
    if (
      !/security\s+definer/i.test(definition.head) ||
      !/set\s+search_path\s*=\s*''/i.test(definition.head)
    ) {
      failures.push(`${fn} is not a SECURITY DEFINER function with an empty search_path`);
    }
    const clearedSql = [
      ...definition.body.matchAll(
        /\bupdate\s+(?:only\s+)?public\.user_favorites\b[\s\S]*?\bset\b([\s\S]*?)(?:\bfrom\b|\bwhere\b|;)/gi,
      ),
    ]
      .map((match) => match[1])
      .join(",");
    const editable = new Set();
    for (const [, sql] of migrations) {
      for (const statement of sql.split(";")) {
        const grant =
          /^\s*grant\s+([\s\S]*?)\s+on\s+(?:table\s+)?public\.user_favorites\s+to\s+([\s\S]*)$/i.exec(
            statement,
          );
        if (!grant || !/\bauthenticated\b/i.test(grant[2])) continue;
        for (const update of grant[1].matchAll(/\bupdate\s*\(([^)]*)\)/gi)) {
          for (const column of update[1].split(",")) editable.add(column.trim());
        }
      }
    }
    if (!editable.size) {
      failures.push("No migration grants a column of public.user_favorites to authenticated");
    }
    for (const column of editable) {
      if (!new RegExp(`(?:^|[\\s,])${column}\\s*=`, "i").test(clearedSql)) {
        failures.push(
          `${fn} does not clear public.user_favorites.${column}, which an account can update`,
        );
      }
    }
  }
  if (
    !new RegExp(
      `revoke\\s+all\\s+on\\s+function\\s+${pattern}\\s*\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`,
      "i",
    ).test(allSql)
  ) {
    failures.push(`${fn} is not revoked from public, anon and authenticated`);
  }
  if (
    new RegExp(
      `grant\\s+(?:execute|all)[^;]*\\bon\\s+function\\s+${pattern}\\s*\\([^)]*\\)\\s+to\\s+[^;]*\\b(?:public|anon|authenticated)\\b`,
      "i",
    ).test(allSql)
  ) {
    failures.push(`${fn} is granted to a browser role (service_role only)`);
  }
  const retentionJob = stripComments(
    await readSourceText(new URL("../src/lib/data-retention-job.ts", import.meta.url)),
  );
  // Un appel : par l'assistant `purge(` de la tâche ou directement par `.rpc(`. Le nom seul, dans une chaîne
  // quelconque ou un commentaire, ne suffit pas.
  if (!/(?:\bpurge|\.rpc)\(\s*"purge_followed_sale_dossiers"\s*[,)]/.test(retentionJob)) {
    failures.push("src/lib/data-retention-job.ts does not call purge_followed_sale_dossiers");
  }
}

// Lecture de lignes entières d'une table, pour les invariants qui l'interdisent hors de lecteurs nommés.
// `.from(` de la table (texte littéral ou constante) suivi, dans la même instruction (jusqu'au « ; »), d'un `.select`
// dont les colonnes comptent `*`, d'un `.select()` sans argument, d'un `.select` dont l'argument ne se résout pas en
// texte littéral, ou d'un `.select` après `.delete(` dont l'argument n'est pas lui-même un texte littéral (les
// colonnes rendues par une suppression se lisent à l'appel). Un fichier qui nomme ERASURE_TABLES (où figurent ces tables)
// et lit une table de nom variable (`.from(table)`) est tenu pour lecteur : c'est ainsi que l'export
// (privacy-account-export.ts) lit chaque table. Une instruction coupée par un « ; » intérieur (corps de fonction
// fléchée en argument) n'est lue que jusqu'à lui.
let srcCodeByPathRead;
function srcCodeByPath() {
  srcCodeByPathRead ??= srcCodeFiles().then(
    (files) => new Map(files.map(({ path, code }) => [path, code])),
  );
  return srcCodeByPathRead;
}

// Argument d'un `.from(` ou d'un `.select(` : un texte littéral, ou une constante qui en vaut un, déclarée dans le
// fichier (`const COLUMNS = "…"`) ou importée par son nom d'un module de src/ qui l'exporte ainsi
// (`import { COLUMNS } from "@/…"` ou chemin relatif) ; null pour tout autre argument, qui ne se vérifie pas.
function literalText(text) {
  const literal = /^(["'`])([^"'`]*)\1/.exec(text);
  if (!literal || (literal[1] === "`" && literal[2].includes("${"))) return null;
  return literal[2];
}
function constantValue(code, name, exported) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const prefix = exported ? "\\bexport\\s+" : "\\b";
  const value = new RegExp(`${prefix}const\\s+${escaped}\\s*=\\s*`).exec(code);
  return value ? literalText(code.slice(value.index + value[0].length)) : null;
}
// Le chemin, depuis la racine du dépôt, d'un import `@/…` ou relatif écrit dans `fromPath` (sans l'extension que
// l'import omet) ; null pour un paquet.
function importedBase(specifier, fromPath) {
  if (specifier.startsWith("@/")) return `src/${specifier.slice(2)}`;
  if (specifier.startsWith(".")) return new URL(specifier, `file:///${fromPath}`).pathname.slice(1);
  return null;
}
function importedConstant(file, name, codeByPath) {
  for (const match of file.code.matchAll(/\bimport\s+\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)) {
    const imported = match[1]
      .split(",")
      .map((entry) => entry.trim().split(/\s+as\s+/))
      .find((parts) => (parts[1] ?? parts[0]) === name)?.[0];
    if (!imported || imported.startsWith("type ")) continue;
    const base = importedBase(match[2], file.path);
    if (base === null) return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
      const code = codeByPath.get(candidate);
      if (code !== undefined) return constantValue(code, imported, true);
    }
    return null;
  }
  return null;
}
function constantOrLiteral(file, argument, codeByPath) {
  const constant = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(argument)?.[1];
  if (!constant) return literalText(argument);
  return constantValue(file.code, constant, false) ?? importedConstant(file, constant, codeByPath);
}
function readsWholeRows(file, statement, codeByPath) {
  const deleteIndex = statement.search(/\.delete\(/);
  for (const select of statement.matchAll(/\.select\(/g)) {
    const afterDelete = deleteIndex !== -1 && deleteIndex < select.index;
    const argument = statement.slice(select.index + ".select(".length).trimStart();
    const columns = argument.startsWith(")")
      ? ""
      : afterDelete
        ? literalText(argument)
        : constantOrLiteral(file, argument, codeByPath);
    if (columns === null || columns.trim() === "") return true;
    let topLevel = columns;
    while (/\([^()]*\)/.test(topLevel)) topLevel = topLevel.replace(/\([^()]*\)/g, "");
    if (topLevel.split(",").some((column) => column.trim() === "*")) return true;
  }
  return false;
}
/** Une instruction de `file` ({ path, code } sans commentaires) lit-elle des lignes entières de `table` ? */
function readsWholeRowsOf(table, file, codeByPath) {
  const readsErasureTables = /\bERASURE_TABLES\b/.test(file.code);
  for (const from of file.code.matchAll(/\.from\(\s*/g)) {
    // La table : un texte littéral ou une constante ; null pour un nom variable.
    const name = constantOrLiteral(file, file.code.slice(from.index + from[0].length), codeByPath);
    if (name !== table && !(name === null && readsErasureTables)) continue;
    const end = file.code.indexOf(";", from.index);
    const statement = file.code.slice(from.index, end === -1 ? undefined : end);
    if (readsWholeRows(file, statement, codeByPath)) return true;
  }
  return false;
}

// Choix personnels d'un compte qui ne vont que vers lui : sa page, et la copie de ses données. Pour chacun, ce
// contrôle vérifie cinq règles, et rien d'autre (ni les imports indirects, ni ce que devient une donnée une fois
// lue) :
//   1. dans src/ (.ts, .tsx, .js, .jsx, .mjs, .cjs, hors tests et commentaires), seuls les fichiers de `named`
//      nomment la colonne (`column`) ou le champ (`field`). Les littéraux exacts de `allowedLiterals` ne comptent
//      pas ;
//   2. dans src/, hors `wholeRowReaders`, aucune instruction ne lit les lignes de `table` en entier (règle de
//      `readsWholeRowsOf`) ; l'export (privacy-account-export.ts) les lit ainsi, d'où sa place dans chaque liste ;
//   3. aucun module d'envoi de PERSONAL_CHOICE_SENDING_MODULES (emails, IA, journaux, événements produit
//      nominatifs, instantanés, rapports, alertes) n'importe un module que `modules` reconnaît, sauf, du module
//      `shared`, les seuls noms de `sharedVocabulary`. Chaque chemin de la liste doit exister ;
//   4. hors des migrations de `migrations`, ni supabase/migrations, ni supabase/functions, ni services/ (hors
//      tests) ne nomment `column` en dehors d'un commentaire ;
//   5. les fichiers de `silent` n'importent aucun module de PERSONAL_CHOICE_SENDING_MODULES (import `@/…` ou
//      relatif, résolu depuis le fichier), n'appellent pas `fetch(` et n'écrivent rien par `console.`. Ils ne
//      touchent pas au stockage du navigateur (`sessionStorage`, `localStorage`), ni eux-mêmes ni par un module de
//      src/ qu'ils importent directement et qui y touche, lui ou un module qu'il ré-exporte (`export … from`, de
//      proche en proche), sauf `storage.keeper` ; un `import type` n'en charge aucun. `storage.keeper` n'importe
//      aucun module que `storage.forbidden` reconnaît.
// Un nouveau lecteur s'ajoute à l'une des listes, après relecture.
// Un chemin finissant par « / » désigne un dossier entier.
const PERSONAL_CHOICE_SENDING_MODULES = [
  // Emails : modèles, envois, tâches d'envoi.
  "src/lib/email-templates/",
  "src/lib/admin-emails/",
  "src/lib/email-alerts.ts",
  "src/lib/send-tracked-email.ts",
  "src/lib/email-campaign-pass.ts",
  "src/lib/email-layout.ts",
  "src/lib/email-delivery-log.ts",
  "src/lib/auth-email-templates.ts",
  "src/lib/onboarding-email.ts",
  "src/lib/onboarding-email-notices.ts",
  "src/lib/trial-end-email.ts",
  "src/lib/privacy-request-emails.ts",
  "src/lib/privacy-request-notifications.ts",
  "src/lib/sale-reminder-emails.ts",
  "src/lib/sale-reminders.ts",
  "src/lib/sale-reminders-store.ts",
  "src/lib/sale-result-emails.ts",
  "src/lib/sale-results.ts",
  "src/lib/sale-results-store.ts",
  "src/lib/sale-completion-emails.ts",
  "src/lib/sale-completions.ts",
  "src/lib/weekly-digest-emails.ts",
  "src/lib/weekly-digest.ts",
  "src/lib/weekly-digest-store.ts",
  "src/lib/surenchere-reminder.ts",
  "src/lib/replies-review-digest.ts",
  "src/lib/offer-opening-notification.ts",
  "src/lib/admin-offer-opening-notifier.ts",
  "src/app/api/cron/",
  // IA, et le décompte sans identifiant de ses demandes (audit n° 68, P3).
  "src/lib/dossier-ai.server.ts",
  "src/lib/dossier-ai-request-outcomes.server.ts",
  "src/lib/information-agent-ai-provider.ts",
  "src/lib/information-agent/",
  // Journaux.
  "src/lib/api-observability.ts",
  "src/lib/error-reporting.ts",
  "src/lib/error-detail-for-log.ts",
  "src/lib/api-error-detail.ts",
  "src/lib/information-agent-route-log.ts",
  "src/instrumentation.ts",
  // Événements produit (nominatifs en base, ou envoyés à la mesure d'audience).
  "src/lib/account-product-events.server.ts",
  "src/lib/usage.ts",
  "src/lib/lawyer-placement-events.ts",
  "src/lib/product-events.ts",
  // Instantanés des ventes passées suivies.
  "src/lib/followed-sale-snapshots.ts",
  "src/lib/followed-sale-snapshots-shared.ts",
  "src/lib/snapshot-balance.ts",
  // Rapports et alertes.
  "src/lib/property-report/",
  "src/lib/property-reports.ts",
  "src/lib/alerts.ts",
  "src/lib/alert-matches.ts",
  "src/lib/alert-notifications.ts",
  "src/lib/discovery-alerts.ts",
  "src/lib/operational-alerts.ts",
];

{
  const entries = (await readSourceTree(new URL("../src/", import.meta.url))).map(String);
  const sourcePaths = new Set(entries.map((entry) => `src/${entry}`));
  for (const path of PERSONAL_CHOICE_SENDING_MODULES) {
    if (!sourcePaths.has(path.replace(/\/$/, ""))) {
      failures.push(
        `${path} is listed as a sending module for the personal choices of an account but does not exist`,
      );
    }
  }
}

const BROWSER_STORAGE = /\b(?:sessionStorage|localStorage)\b/;
/** Le fichier de src/ qu'un import résolu (`importedBase`) désigne, ou `undefined` hors de src/. */
function sourceFileOf(base, codeByPath) {
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base].find(
    (candidate) => codeByPath.has(candidate),
  );
}

async function checkPersonalChoiceStaysWithAccount({
  label,
  owner,
  column,
  field,
  allowedLiterals = [],
  named,
  table,
  wholeRowReaders,
  modules,
  shared = null,
  migrations,
  silent = new Set(),
  storage = null,
}) {
  const codeByPath = await srcCodeByPath();
  // Le corps d'un import ne traverse pas un autre `import` / `export` : sans `;`, un `export type X = …`
  // suivi d'un import se lisait comme un seul import de type, et l'import n'était plus contrôlé.
  const importsOf = (code) => [
    ...[
      ...code.matchAll(
        /\b(import|export)\s+(type\s+)?((?:(?!\b(?:import|export)\b)[^;])*?)\s+from\s+["']([^"']+)["']/g,
      ),
    ].map((match) => ({
      clause: match[3],
      module: match[4],
      typeOnly: Boolean(match[2]),
      reExport: match[1] === "export",
    })),
    ...[...code.matchAll(/\bimport\s+["']([^"']+)["']/g)].map((match) => ({
      clause: "",
      module: match[1],
    })),
    ...[...code.matchAll(/\b(?:import|require)\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((match) => ({
      clause: null,
      module: match[1],
    })),
  ];
  const onlySharedVocabulary = (clause) => {
    const names = /^\{([^}]*)\}$/.exec(clause?.trim() ?? "")?.[1];
    if (names === undefined) return false;
    return names
      .split(",")
      .map(
        (name) =>
          name
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)[0],
      )
      .filter(Boolean)
      .every((name) => shared.vocabulary.has(name));
  };
  /**
   * Les fichiers de src/ que l'import de `module` depuis `fromPath` charge jusqu'au stockage du navigateur :
   * le module importé, puis ceux qu'il ré-exporte (`export … from`), de proche en proche, le dernier y
   * touchant ; `undefined` si aucun n'y touche. `storage.keeper` ne compte pas.
   */
  const storageChainOf = (module, fromPath, seen = new Set()) => {
    const base = importedBase(module, fromPath);
    const target = base === null ? undefined : sourceFileOf(base, codeByPath);
    if (target === undefined || target === storage?.keeper || seen.has(target)) return undefined;
    seen.add(target);
    const code = codeByPath.get(target);
    if (BROWSER_STORAGE.test(code)) return [target];
    for (const reExported of importsOf(code)) {
      if (!reExported.reExport || reExported.typeOnly) continue;
      const chain = storageChainOf(reExported.module, target, seen);
      if (chain !== undefined) return [target, ...chain];
    }
    return undefined;
  };
  const naming = new RegExp(`\\b(?:${column}|${field})\\b`);
  const isSendingModule = (path) =>
    PERSONAL_CHOICE_SENDING_MODULES.some((sending) =>
      sending.endsWith("/")
        ? path.startsWith(sending)
        : path.replace(/\.[cm]?[jt]sx?$/, "") === sending.replace(/\.[cm]?[jt]sx?$/, ""),
    );

  for (const { path: relativePath, code } of await srcCodeFiles()) {
    if (!named.has(relativePath)) {
      const checked = allowedLiterals.reduce((text, literal) => text.replaceAll(literal, ""), code);
      if (naming.test(checked)) {
        failures.push(
          `${relativePath} names the ${label} (${column}): only ${owner} may (no email, log, report, statistic, alert, snapshot or AI call)`,
        );
      }
    }

    if (
      !wholeRowReaders.has(relativePath) &&
      readsWholeRowsOf(table, { path: relativePath, code }, codeByPath)
    ) {
      failures.push(
        `${relativePath} reads whole rows of ${table} (${label} included): select the columns it needs`,
      );
    }

    if (silent.has(relativePath)) {
      for (const { module } of importsOf(code)) {
        const path = importedBase(module, relativePath);
        if (path === null || !(isSendingModule(path) || isSendingModule(`${path}/`))) continue;
        failures.push(
          `${relativePath} handles the ${label} and imports the sending module ${module}: the ${label} never leave ${owner}`,
        );
      }
      for (const call of code.match(/\bfetch\s*\(|\bconsole\s*\./g) ?? []) {
        failures.push(
          `${relativePath} handles the ${label} and calls ${call.replace(/\s+/g, "")}: the ${label} never leave ${owner}`,
        );
      }
      for (const used of new Set(code.match(new RegExp(BROWSER_STORAGE, "g")) ?? [])) {
        failures.push(
          `${relativePath} handles the ${label} and uses ${used}: the ${label} never leave ${owner}, not even in the browser storage`,
        );
      }
      for (const { module, typeOnly } of importsOf(code)) {
        const chain = typeOnly ? undefined : storageChainOf(module, relativePath);
        if (chain === undefined) continue;
        const through = chain.length === 1 ? "" : ` (re-exported from ${chain.at(-1)})`;
        failures.push(
          `${relativePath} handles the ${label} and imports ${module}, which uses the browser storage${through}: the ${label} never leave ${owner}, not even in the browser storage`,
        );
      }
    }

    if (relativePath === storage?.keeper) {
      for (const { module } of importsOf(code)) {
        if (!storage.forbidden.test(module.replace(/\.[cm]?[jt]sx?$/, ""))) continue;
        failures.push(
          `${relativePath} keeps a browser state next to the ${label} and imports ${module}: it never holds the ${label}`,
        );
      }
    }

    if (isSendingModule(relativePath)) {
      for (const { clause, module } of importsOf(code)) {
        if (!modules.test(module.replace(/\.[cm]?[jt]sx?$/, ""))) continue;
        if (shared?.module.test(module) && onlySharedVocabulary(clause)) continue;
        failures.push(
          `${relativePath} is a sending module and imports ${module}: the ${label} never leave ${owner}`,
        );
      }
    }
  }

  const otherRoots = [
    { path: "supabase/migrations/", skip: (name) => migrations.has(name) },
    { path: "supabase/functions/", skip: () => false },
    {
      path: "services/",
      skip: (name) =>
        /(?:^|\/)(?:tests?|__pycache__|node_modules|\.venv|venv|\.pytest_cache)\//.test(name) ||
        /(?:^|\/)test_[^/]*\.py$|\.test\.[cm]?[jt]sx?$/.test(name),
    },
  ];
  const columnNamed = new RegExp(`\\b${column}\\b`, "i");
  for (const root of otherRoots) {
    const rootUrl = new URL(`../${root.path}`, import.meta.url);
    const names = await readdir(rootUrl, { recursive: true }).catch((error) =>
      error.code === "ENOENT" ? [] : Promise.reject(error),
    );
    for (const name of names.map(String)) {
      if (!/\.(?:sql|py|ts|tsx|js|jsx|mjs|cjs)$/.test(name) || root.skip(name)) continue;
      const source = await readSourceText(new URL(name, rootUrl));
      const code = name.endsWith(".sql")
        ? stripSqlComments(source)
        : name.endsWith(".py")
          ? source.replace(/#[^\n]*/g, "")
          : stripComments(source);
      if (columnNamed.test(code)) {
        failures.push(
          `${root.path}${name} names ${column}: only the migrations of the ${label} may (no email, log, report, statistic, alert, snapshot or AI call)`,
        );
      }
    }
  }
}

const EXPORT_READS_WHOLE_ROWS =
  'copie des données remise à la personne : chaque table de ERASURE_TABLES lue en select("*")';

// Réponses « Vu » / « Pas pu voir » de « Ma liste pour la visite » (20261217100000 ; droit d'écrire tenu aussi par
// la base, 20261218100000). Elles ne vont que vers la personne : sa fiche, et la copie de ses données. Le nom du
// droit, écrit en littéral exact "workspace.visitChecks", ne compte pas. De favorite-dossier-shared, un module
// d'envoi peut importer les statuts et le format d'un montant : aucune réponse.
await checkPersonalChoiceStaysWithAccount({
  label: "visit checklist answers",
  owner: "the dossier of the account",
  column: "visit_checks",
  field: "visitChecks",
  allowedLiterals: ['"workspace.visitChecks"'],
  named: new Set([
    "src/integrations/supabase/types.ts",
    "src/lib/favorite-dossier.ts",
    "src/lib/favorite-dossier-input.ts",
    "src/lib/favorite-dossier-shared.ts",
    "src/lib/favorites.ts",
    "src/components/favorite-removal.tsx",
    // Interface de la fiche : la liste de visite du compte, et « Mon dossier » qui les enregistre.
    // `VisitChecklist.tsx` n'y est pas : il affiche les réponses reçues en props, sous le nom `checks`.
    "src/components/sale-detail/VisitChecklistForAccount.tsx",
    "src/components/sale-detail/use-sale-dossier.ts",
  ]),
  table: "user_favorites",
  wholeRowReaders: new Map([
    [
      "src/lib/favorites.ts",
      "favoris du compte ; le retrait rend le dossier effacé, pour « Annuler »",
    ],
    ["src/lib/privacy-account-export.ts", EXPORT_READS_WHOLE_ROWS],
  ]),
  modules: /(?:^|\/)favorite-dossier(?:-[\w.-]+)?$/,
  shared: {
    module: /(?:^|\/)favorite-dossier-shared$/,
    vocabulary: new Set([
      "FAVORITE_DOSSIER_STATUSES",
      "FavoriteDossierStatus",
      "normalizeFavoriteDossierStatus",
      "formatBidCeilingInput",
    ]),
  },
  migrations: new Set([
    "20261217100000_favorite_visit_checks.sql",
    "20261218100000_favorite_visit_checks_access.sql",
  ]),
});

// « Mes points à écarter » (20261227100000) : points cochés par le compte avec l'offre Analyse, sur la ligne de son
// profil d'investisseur. Ils ne vont que vers la personne : son compte, et la copie de ses données. Aucun module du
// profil (`investor-profile*`, `use-investor-profile`), ni le bilan de la fiche (`ExcludedPointsReview`, et son
// chargeur `ExcludedPointsReviewLazy`), ni le filtre de la recherche (`ExcludedPointsSearch`, et son chargeur
// `ExcludedPointsSearchLazy`) n'entrent dans un module d'envoi : la ligne porte aussi les hypothèses financières du
// profil. Les fichiers qui nomment les points, le bilan et le filtre n'envoient rien eux-mêmes et n'écrivent rien
// dans le stockage du navigateur : l'état de l'interrupteur de la recherche, sans les points, n'est gardé que par
// `src/lib/search/excluded-points-filter-state.ts`.
{
  const excludedPointsNamed = new Set([
    "src/integrations/supabase/types.ts",
    "src/lib/investor-profile.ts",
    "src/lib/investor-profile-input.ts",
    "src/lib/investor-profile-store.ts",
    // Interface de /compte : le réglage qui les enregistre.
    "src/components/ExcludedPointsForm.tsx",
    // Fiche d'une vente : lit les points du profil et les passe au bilan, calculé à l'affichage.
    // `ExcludedPointsReview.tsx` n'y est pas : il reçoit les points en props, sous le nom `points`.
    "src/components/sale-detail/ExcludedPointsReviewLazy.tsx",
    // Recherche /sales : le chargeur lit les points du profil, le contenu (filtre de la liste, ligne des
    // cartes) les reçoit et les applique dans le navigateur.
    "src/components/search/ExcludedPointsSearchLazy.tsx",
    "src/components/search/ExcludedPointsSearch.tsx",
  ]);
  await checkPersonalChoiceStaysWithAccount({
    label: "excluded points",
    owner: "the profile of the account",
    column: "excluded_points",
    field: "excludedPoints",
    named: excludedPointsNamed,
    table: "user_investor_profiles",
    wholeRowReaders: new Map([["src/lib/privacy-account-export.ts", EXPORT_READS_WHOLE_ROWS]]),
    modules:
      /(?:^|\/)(?:(?:use-)?investor-profile(?:-[\w.-]+)?|sale-detail\/ExcludedPointsReview(?:Lazy)?|search\/ExcludedPointsSearch(?:Lazy)?)$/,
    migrations: new Set(["20261227100000_user_investor_profiles_excluded_points.sql"]),
    silent: new Set([
      ...excludedPointsNamed,
      "src/components/sale-detail/ExcludedPointsReview.tsx",
    ]),
    // L'état de l'interrupteur de la recherche (deux cases, sans les points) : seul module de stockage que
    // le filtre importe ; il ne connaît ni les points ni le profil.
    storage: {
      keeper: "src/lib/search/excluded-points-filter-state.ts",
      forbidden: /(?:^|\/)(?:excluded-points(?:-list)?|(?:use-)?investor-profile(?:-[\w.-]+)?)$/,
    },
  });
}

// Rapports enregistrés (saved_property_reports) : leurs lignes portent des colonnes que le code ne lit pas
// (UnreadColumn, src/lib/property-report/saved-report.ts). Dans src/ (hors tests et commentaires), hors des lecteurs
// nommés, aucune instruction ne lit des lignes entières de la table (règle de `readsWholeRowsOf`) : chaque lecture
// nomme ses colonnes, SAVED_REPORT_COLUMNS (src/lib/property-report/saved-report.ts) pour la ligne rendue au
// propriétaire. Un nouveau lecteur des lignes entières s'ajoute à la liste, après relecture.
{
  const wholeRowReaders = new Map([["src/lib/privacy-account-export.ts", EXPORT_READS_WHOLE_ROWS]]);
  const codeByPath = await srcCodeByPath();
  for (const file of await srcCodeFiles()) {
    if (wholeRowReaders.has(file.path)) continue;
    if (readsWholeRowsOf("saved_property_reports", file, codeByPath)) {
      failures.push(
        `${file.path} reads whole rows of saved_property_reports (UnreadColumn of src/lib/property-report/saved-report.ts included): select SAVED_REPORT_COLUMNS or the columns it needs`,
      );
    }
  }
}

// Registre des pièces (lot R1, 20261116100000 à 20261116100500) : tables fermées, journaux en ajout seul,
// held_fields écrite par la seule projection, déclencheur de retenue en tête, projection hors de portée de
// l'API, observations jamais rattachées à une autre vente, aucune clé étrangère vers auction_sales. Les
// contrôles sont dans scripts/check-security-invariants-fact-registry.mjs, avec les lectures partagées d'ici.
await checkFactRegistryInvariants({
  migrationSources,
  readSourceTree,
  readSourceText,
  failures,
  baseUrl: import.meta.url,
});

if (failures.length) {
  console.error(JSON.stringify({ ok: false, failures }, null, 2));
  process.exit(1);
}

console.log(
  JSON.stringify({
    ok: true,
    checked: [
      "pipeline-premium-rls",
      "obsolete-views",
      "outcome-graph-rls",
      "outcome-graph-no-direct-client-grants",
      "outcome-graph-promotion-and-chronology",
      "outcome-graph-lifecycle-and-supersession",
      "outcome-graph-training-review-gate",
      "outcome-graph-entitlement-order",
      "outcome-graph-history-bridge",
      "outcome-source-ingestion-rls",
      "outcome-source-ingestion-no-direct-client-grants",
      "outcome-source-private-artifacts",
      "outcome-source-candidates-only",
      "outcome-source-local-capture-provenance",
      "outcome-source-checkpoint-cas",
      "outcome-source-purge-after-disable",
      "outcome-source-fail-closed-policies",
      "outcome-model-evaluation-promotion-gate",
      "competent-court-reconciliation-rls",
      "competent-court-reconciliation-exact-evidence",
      "auction-sales-column-grants",
      "function-default-privileges",
      "lovable-readonly-role-stays-dropped",
      "approved-evidence-private-bucket",
      "raw-columns-not-revoked-without-definer-view",
      "personal-data-filter-write-boundary",
      "sale-unlock-rls-and-definer-boundary",
      "sale-unlock-purchases-service-role-only",
      "document-reading-personal-data-filter",
      "document-fact-sources-trace-allow-list",
      "sale-lawyer-pieces-subscribers-only",
      "information-agent-pieces-never-served",
      "listing-completeness-score-stays-private",
      "pepite-rule-independent-of-lawyers-sponsoring-and-score",
      "pepite-detail-never-without-entitlement",
      "sale-photos-bucket-table-and-purge",
      "launch-offer-switch-and-access-functions",
      "invoker-functions-callees-granted-to-service-role",
      "private-reference-tables-only-in-server-module",
      "document-parcels-service-role-only",
      "document-findings-service-role-only",
      "new-public-tables-rls-and-no-client-grants",
      "new-public-views-security-options-and-browser-grants",
      "migrations-no-top-level-data-changes",
      "cron-routes-authenticated",
      "admin-routes-guarded-before-any-read",
      "admin-signups-asserts-admin-first",
      "signup-trial-end-ignores-user-metadata",
      "email-send-log-service-role-only-and-no-body",
      "privacy-requests-service-role-only",
      "followed-sale-dossier-purge-wired",
      "visit-checks-only-in-account-dossier",
      "excluded-points-only-in-account-profile",
      "saved-reports-never-read-whole",
      "information-agent-publication-journal-and-core-service-only",
      "information-agent-single-automatic-publication-path",
      ...factRegistryInvariantNames,
    ],
  }),
);
