/**
 * Préparation des dossiers du terrain, lancée depuis GitHub Actions (`.github/workflows/sale-land-reports.yml`) et
 * supervisée dans `operational_job_runs` sous le nom `sale-land-reports`. Construite par esbuild
 * (`npm run land-reports:build`), puis exécutée par Node avec `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`. La sortie ne
 * porte que le résumé de la passe : aucune adresse, parcelle, URL ni réponse.
 */
import { runMonitoredJob } from "@/lib/monitored-job.server";
import { runSaleLandReportBatch } from "@/lib/sale-land-report-batch";

// Aucune reprise différée : la passe suivante reprend ce qui reste.
const outcome = await runMonitoredJob("sale-land-reports", () => runSaleLandReportBatch(), {
  retryDelaysMs: [],
});
process.exitCode = outcome.ok ? 0 : 1;
