import { runMonitoredCron } from "@/lib/cron-jobs";
import { syncDeferredEmailAlert } from "@/lib/deferred-email-alert";
import { assertSaleCompletionsComplete, runSaleCompletions } from "@/lib/sale-completions";

// Le passage s'arrête de lui-même après 50 s (`EMAIL_PASS_BUDGET_MS`). Next.js veut un littéral ici.
export const maxDuration = 60;

/**
 * Ventes débloquées complétées. Chaque jour à 10:30 UTC, après les alertes (une vente dont une alerte est partie le jour
 * même attend le lendemain) ; rattrapage à 12:30 si ce passage a échoué. Sans `SALE_COMPLETION_EMAIL_MODE` (défaut
 * `off`), le passage réussit sans relever de vente ni envoyer. L'alerte des emails reportés compte aussi ceux qui ne
 * seront pas repris : personne d'autre ne les signale.
 */
export async function GET(request: Request) {
  return runMonitoredCron(request, "sale-completions", async () => {
    const summary = await runSaleCompletions();
    await syncDeferredEmailAlert(
      "sale-completions",
      summary.deferredAccountCount + summary.needsReview,
    );
    assertSaleCompletionsComplete(summary);
    return { ...summary };
  });
}
