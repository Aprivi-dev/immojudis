import { getAdminActivation, unavailableActivation } from "@/lib/admin-activation";
import { getAdminBidCeilings, unavailableBidCeilings } from "@/lib/admin-bid-ceilings";
import { getAdminBillingPilotage, unavailableBillingPilotage } from "@/lib/admin-billing-pilotage";
import {
  getAdminDossierAiPilotage,
  unavailableDossierAiPilotage,
} from "@/lib/admin-dossier-ai-pilotage";
import type { ApiRequestContext } from "@/lib/api-observability";
import {
  getAdminOfferOpeningSurvey,
  unavailableOfferOpeningSurvey,
} from "@/lib/admin-offer-opening-survey";
import { adminRoute } from "@/lib/admin-route-deadline";
import {
  getAdminPilotage,
  getAdminSaleReminderAccuracy,
  unavailableSaleReminderAccuracy,
} from "@/lib/admin-pilotage";
import {
  getAdminSaleSignalFeedback,
  unavailableSaleSignalFeedback,
} from "@/lib/admin-sale-signal-feedback";

// Délai maximal des routes admin : 30 s (voir src/lib/admin-route-deadline.ts).
export const maxDuration = 30;

/** Le code d'une erreur (SQLSTATE, PostgREST) ou, à défaut, son nom : jamais son message. */
function errorCode(error: unknown): string {
  const code = error !== null && typeof error === "object" && "code" in error ? error.code : null;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}

/**
 * Une carte illisible vaut « non mesuré » sans faire tomber le reste du pilotage. C'est aussi l'état d'une
 * carte tant que la migration de sa fonction n'est pas appliquée : le site est déployé avant. L'échec est
 * journalisé comme les autres lignes des routes admin (JSON, `scope`, `requestId`), avec le code de
 * l'erreur seulement.
 */
async function orUnmeasured<T>(
  api: ApiRequestContext,
  read: Promise<T>,
  card: string,
  unmeasured: () => T,
): Promise<T> {
  try {
    return await read;
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: api.scope,
        requestId: api.requestId,
        card,
        result: "unmeasured",
        code: errorCode(error),
      }),
    );
    return unmeasured();
  }
}

/**
 * Agrégats de la page « Pilotage » : administrateur seulement, jamais mis en cache. Le rôle administrateur
 * est exigé par la garde de `adminRoute({ guard: "admin" })` avant le gestionnaire ; `getAdminPilotage`,
 * qui le vérifie aussi, est la seule lecture sans repli.
 */
export const GET = adminRoute(
  { scope: "admin.pilotage.read", fallbackMessage: "Pilotage indisponible", guard: "admin" },
  async (_request, { api, authToken: token }) => {
    const now = new Date();
    const [
      pilotage,
      saleReminders,
      signalFeedback,
      bidCeilings,
      offerOpeningSurvey,
      activation,
      billing,
      dossierAi,
    ] = await Promise.all([
      getAdminPilotage(token, now),
      orUnmeasured(api, getAdminSaleReminderAccuracy(token, now), "sale_reminders", () =>
        unavailableSaleReminderAccuracy(now),
      ),
      orUnmeasured(
        api,
        getAdminSaleSignalFeedback(token, now),
        "signal_feedback",
        unavailableSaleSignalFeedback,
      ),
      orUnmeasured(api, getAdminBidCeilings(token, now), "bid_ceilings", unavailableBidCeilings),
      orUnmeasured(
        api,
        getAdminOfferOpeningSurvey(token, now),
        "offer_opening_survey",
        unavailableOfferOpeningSurvey,
      ),
      orUnmeasured(api, getAdminActivation(token, now), "activation", unavailableActivation),
      orUnmeasured(api, getAdminBillingPilotage(token, now), "billing", unavailableBillingPilotage),
      orUnmeasured(
        api,
        getAdminDossierAiPilotage(token, now),
        "dossier_ai",
        unavailableDossierAiPilotage,
      ),
    ]);
    return {
      ...pilotage,
      saleReminders,
      signalFeedback,
      bidCeilings,
      offerOpeningSurvey,
      activation,
      billing,
      dossierAi,
    };
  },
);
