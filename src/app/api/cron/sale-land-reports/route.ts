import { runMonitoredCron } from "@/lib/cron-jobs";
import { dispatchScheduledWorkflow } from "@/lib/github-workflow-dispatch.server";

/**
 * Déclenche la préparation des dossiers du terrain (`src/lib/sale-land-report-batch.ts`), qui tourne dans GitHub Actions.
 * La passe s'y supervise sous le nom `sale-land-reports` ; le déclenchement a son propre suivi.
 */
export function GET(request: Request) {
  return runMonitoredCron(request, "sale-land-reports-dispatch", () =>
    dispatchScheduledWorkflow("sale-land-reports.yml", "des dossiers du terrain"),
  );
}
