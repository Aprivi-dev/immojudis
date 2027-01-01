import { runMonitoredCron } from "@/lib/cron-jobs";
import { runInformationAgentAutopilot } from "@/lib/information-agent-autopilot";
import { runAutopilotAddressSearches } from "@/lib/information-agent/autopilot-address-search";
import { runInformationAgentThankYous } from "@/lib/information-agent/thank-you";

export const maxDuration = 300;
/** Aucun remerciement n'est commencé après ce délai : il aurait le temps d'être coupé en plein envoi. */
const THANK_YOU_FINISH_BY_MS = 240_000;
/** La recherche d'adresses, en dernier, doit être finie avant la coupure de la route. */
const ADDRESS_SEARCH_FINISH_BY_MS = 280_000;

/**
 * Pilote automatique de l'agent d'information, appelé par pg_cron toutes les 10 minutes (et seulement si le
 * mode n'est pas « off »). Seule exception nommée du verrou `information-agent-no-automatic-send.test.ts`.
 * Le remerciement à l'avocat qui a répondu suit le pilote dans le même appel ; fermé par défaut, il ne lit alors rien.
 * La recherche d'adresses vient en dernier : elle n'envoie rien et ne retarde aucun envoi.
 */
export async function GET(request: Request) {
  const startedAt = Date.now();
  // Jamais de rejeu automatique d'un passage qui peut avoir envoyé : le passage suivant (10 minutes) reprend.
  return runMonitoredCron(
    request,
    "information-agent-autopilot",
    async () => {
      const summary = await runInformationAgentAutopilot();
      const thankYous = await runInformationAgentThankYous({
        finishBy: new Date(startedAt + THANK_YOU_FINISH_BY_MS),
      });
      const addressSearches = await runAutopilotAddressSearches({
        finishBy: new Date(startedAt + ADDRESS_SEARCH_FINISH_BY_MS),
      });
      return {
        ...summary,
        ...(thankYous ? { thankYous } : {}),
        ...(addressSearches ? { addressSearches } : {}),
      };
    },
    { retryDelaysMs: [] },
  );
}
