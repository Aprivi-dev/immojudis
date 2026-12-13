import { getAdminActivation, unavailableActivation } from "@/lib/admin-activation";
import { getAdminBidCeilings, unavailableBidCeilings } from "@/lib/admin-bid-ceilings";
import { getAdminBillingPilotage, unavailableBillingPilotage } from "@/lib/admin-billing-pilotage";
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

/**
 * Une carte illisible vaut « non mesuré » sans faire tomber le reste du pilotage. C'est aussi l'état d'une
 * carte tant que la migration de sa fonction n'est pas appliquée : le site est déployé avant.
 */
async function orUnmeasured<T>(read: Promise<T>, card: string, unmeasured: () => T): Promise<T> {
  try {
    return await read;
  } catch {
    console.error(`[admin-pilotage] ${card} : non mesuré`);
    return unmeasured();
  }
}

/**
 * Agrégats de la page « Pilotage » : administrateur seulement, jamais mis en cache. Le contrôle du rôle
 * administrateur est celui de `getAdminPilotage`, qui seul n'a pas de repli.
 */
export const GET = adminRoute(
  { scope: "admin.pilotage.read", fallbackMessage: "Pilotage indisponible", guard: "admin" },
  async (_request, { authToken: token }) => {
    const now = new Date();
    const [
      pilotage,
      saleReminders,
      signalFeedback,
      bidCeilings,
      offerOpeningSurvey,
      activation,
      billing,
    ] = await Promise.all([
      getAdminPilotage(token, now),
      orUnmeasured(getAdminSaleReminderAccuracy(token, now), "fausses alertes des rappels", () =>
        unavailableSaleReminderAccuracy(now),
      ),
      orUnmeasured(
        getAdminSaleSignalFeedback(token, now),
        "retours sur les signaux d'une vente",
        unavailableSaleSignalFeedback,
      ),
      orUnmeasured(getAdminBidCeilings(token, now), "estimations servies", unavailableBidCeilings),
      orUnmeasured(
        getAdminOfferOpeningSurvey(token, now),
        "questionnaire de la liste d'attente",
        unavailableOfferOpeningSurvey,
      ),
      orUnmeasured(
        getAdminActivation(token, now),
        "activation et déblocages des comptes Découverte",
        unavailableActivation,
      ),
      orUnmeasured(
        getAdminBillingPilotage(token, now),
        "paiements et accès payants",
        unavailableBillingPilotage,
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
    };
  },
);
