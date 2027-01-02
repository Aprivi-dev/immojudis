import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const collectionWorkflows = [
  ".github/workflows/data-pipeline.yml",
  ".github/workflows/dvf-court-adjudications.yml",
  ".github/workflows/dvf-import.yml",
  ".github/workflows/outcome-dvf-adjudications.yml",
  ".github/workflows/outcome-judilibre.yml",
  ".github/workflows/recompute-existing-sales.yml",
  ".github/workflows/reference-data-import.yml",
  ".github/workflows/sale-flood-risk.yml",
  ".github/workflows/sale-land-reports.yml",
  ".github/workflows/valuation-model-training.yml",
];
const allowedWorkflowTriggers = new Set(["workflow_dispatch"]);
const allowedVercelCronPaths = new Set([
  "/api/cron/smart-alerts",
  "/api/cron/alert-notifications",
  "/api/cron/sale-change-monitor",
  // Rappels d'audience par email (SALE_REMINDERS_MODE=off par défaut) : ne collecte aucune donnée.
  "/api/cron/sale-reminders",
  // Alerte de résultat et récapitulatif hebdomadaire par email (SALE_RESULTS_MODE et WEEKLY_DIGEST_MODE=off par défaut) : ne collectent aucune donnée.
  "/api/cron/sale-results",
  "/api/cron/weekly-digest",
  // Email unique de fin d'essai (TRIAL_END_EMAIL_MODE=off par défaut) : lit les comptes, ne collecte aucune donnée.
  "/api/cron/trial-end-email",
  // Email unique de prise en main (ONBOARDING_EMAIL_MODE=off par défaut) : lit les comptes, ne collecte aucune donnée.
  "/api/cron/onboarding-email",
  // Ventes débloquées complétées (SALE_COMPLETION_EMAIL_MODE=off par défaut) : lit les ventes en base, ne collecte aucune donnée.
  "/api/cron/sale-completions",
  "/api/cron/data-retention",
  // Calcul dérivé (palier de complétude des annonces déjà en base) : ne collecte aucune donnée.
  "/api/cron/listing-completeness",
  // Calcul dérivé (pépite des ventes déjà en base, mode shadow par défaut) : ne collecte aucune donnée.
  "/api/cron/sale-pepites",
  // Contrôle du risque d'inondation des ventes déjà en base (règle pepite-v2) : n'envoie que les coordonnées d'une
  // vente à Géorisques et à l'API Carto de l'IGN, et ne collecte aucune vente.
  "/api/cron/sale-flood-risk",
  // Dossier du terrain des ventes déjà en base : lit le cadastre, l'urbanisme et les risques publics, ne collecte aucune vente.
  "/api/cron/sale-land-reports",
  "/api/cron/sale-retention",
  "/api/cron/operational-health",
  // Rapprochement Stripe / droits en base, en lecture seule : ne collecte aucune donnée de vente.
  "/api/cron/billing-reconciliation",
  // Résumé quotidien des réponses à relire (REPLIES_REVIEW_DIGEST_MODE=off par défaut) : lit deux compteurs en base, ne collecte aucune donnée.
  "/api/cron/replies-review-digest",
  // Contrôle quotidien du registre des pièces, en lecture seule (alertes fact_registry.*) : ne collecte aucune donnée.
  "/api/cron/fact-registry-check",
]);
const allowedDatabaseCronJobs = new Set([
  "immojudis-operational-health",
  "immojudis-operational-history-retention",
  "immojudis-sale-retention",
  "immojudis-information-agent-inbound",
  // Pilote automatique de l'agent (lot 2) : envoi, pas collecte ; désactivé par défaut, appel HTTP seulement si le mode n'est pas « off ».
  "immojudis-information-agent-autopilot",
  "immojudis-listing-completeness",
  "immojudis-sale-pepites",
  "immojudis-sale-flood-risk",
]);
// Keep immutable migration history, but forbid reintroducing these schedules.
// The terminal migration disables both; pgTAP checks the resulting database state.
const historicalCollectionSchedules = new Map([
  [
    "immojudis-market-valuations",
    "supabase/migrations/20260819164516_harden_market_valuation_pipeline.sql",
  ],
  ["immojudis-licitor-resume", "supabase/migrations/20260828095847_licitor_cloud_collector.sql"],
]);
const failures = [];

for (const relativePath of collectionWorkflows) {
  const source = await readFile(path.join(root, relativePath), "utf8");
  const triggers = topLevelWorkflowTriggers(source);
  if (!triggers.has("workflow_dispatch")) {
    failures.push(`${relativePath}: workflow_dispatch is required`);
  }
  for (const trigger of triggers) {
    if (!allowedWorkflowTriggers.has(trigger)) {
      failures.push(`${relativePath}: trigger '${trigger}' is not manual`);
    }
  }
}

const vercelConfig = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
for (const cron of vercelConfig.crons ?? []) {
  if (!allowedVercelCronPaths.has(cron.path)) {
    failures.push(`vercel.json: cron '${cron.path}' is not in the non-collection allow-list`);
  }
}

const collectorPath = "services/licitor-collector/vercel.json";
const collector = JSON.parse(await readFile(path.join(root, collectorPath), "utf8"));
if (collector.crons?.length) {
  failures.push(`${collectorPath}: collection must use the primary dispatch scheduler`);
}

const migrationDirectory = path.join(root, "supabase/migrations");
for (const entry of await readdir(migrationDirectory, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".sql")) continue;
  const relativePath = `supabase/migrations/${entry.name}`;
  const source = await readFile(path.join(migrationDirectory, entry.name), "utf8");
  const invocations = source.match(/cron\.schedule\s*\(/gi) ?? [];
  const jobNames = [...source.matchAll(/cron\.schedule\s*\(\s*'([^']+)'/gi)].map(
    (match) => match[1],
  );
  if (jobNames.length !== invocations.length) {
    failures.push(
      `${relativePath}: every cron.schedule call must expose a literal audited job name`,
    );
  }
  for (const jobName of jobNames) {
    if (
      !allowedDatabaseCronJobs.has(jobName) &&
      historicalCollectionSchedules.get(jobName) !== relativePath
    ) {
      failures.push(`${relativePath}: database cron '${jobName}' is not operational-only`);
    }
  }
}

if (failures.length) {
  console.error("Competing collection schedules are not allowed:\n- " + failures.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(
    `Single dispatch scheduler verified for ${collectionWorkflows.length} workflows and Vercel crons.`,
  );
}

function topLevelWorkflowTriggers(source) {
  const lines = source.split(/\r?\n/);
  const onIndex = lines.findIndex((line) => line === "on:");
  if (onIndex < 0) return new Set();

  const triggers = new Set();
  for (const line of lines.slice(onIndex + 1)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) break;
    const match = /^  ([A-Za-z0-9_-]+):(?:\s.*)?$/.exec(line);
    if (match) triggers.add(match[1]);
  }
  return triggers;
}
