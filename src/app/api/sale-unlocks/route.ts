import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";
import type { SaleUnlocksOverview } from "@/lib/sale-unlocks";
import { getSaleUnlockStatus, listUnlockedSales } from "@/lib/sale-unlocks.server";

/**
 * Le déblocage du compte gratuit vu du compte : utilisé ou disponible, et la liste des ventes qu'il
 * a débloquées et qui sont toujours en ligne. Sert la page Mon compte, « Mes ventes débloquées », la
 * pastille « Débloquée » et la ligne d'accès des résultats, et les favoris (ligne d'accès, ventes dont
 * la relecture IA est lue). Lecture seule : rien n'est consommé, et seules les lignes du compte
 * connecté sont lisibles.
 */
export const GET = apiRoute(
  { scope: "sale-unlocks-overview", fallbackMessage: "Vos déblocages sont indisponibles." },
  async (request) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "sale-unlocks-overview",
      ...RATE_LIMIT_POLICIES.compute,
    });
    const [status, sales] = await Promise.all([getSaleUnlockStatus(auth), listUnlockedSales(auth)]);
    const overview: SaleUnlocksOverview = { status, sales };
    return overview;
  },
);
