import {
  withdrawDisplayedReplyFact,
  withdrawDisplayedReplyFactSchema,
} from "@/lib/admin-information-agent-displayed-facts";
import { adminRoute } from "@/lib/admin-route-deadline";

// Délai maximal des routes admin : 30 s (voir src/lib/admin-route-deadline.ts).
export const maxDuration = 30;

/** « Retirer de la fiche » : une visite ou un DPE reçu par l'agent et accepté par une personne. */
export const DELETE = adminRoute(
  {
    scope: "admin.information-agent.displayed.withdraw",
    fallbackMessage: "Retrait de la fiche impossible",
    guard: "admin",
  },
  async (request, { authToken }) => {
    const { factId } = withdrawDisplayedReplyFactSchema.parse(await request.json());
    return withdrawDisplayedReplyFact({ authToken, factId });
  },
);
