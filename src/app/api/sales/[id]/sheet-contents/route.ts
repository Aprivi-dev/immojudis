import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";
import { getSaleSheetContents } from "@/lib/sale-sheet-contents.server";

const saleIdSchema = z.string().guid();

/**
 * Ce que contient la fiche d'une vente que le compte peut ouvrir : des états et des nombres, jamais une
 * valeur réservée. Lu à part de l'état du déblocage : la fiche s'affiche sans l'attendre.
 */
export const GET = apiRoute<{ id: string }>(
  { scope: "sale-sheet-contents", fallbackMessage: "Contenu de la fiche indisponible." },
  async (request, { params }) => {
    const saleId = saleIdSchema.parse(params.id);
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "sale-sheet-contents",
      ...RATE_LIMIT_POLICIES.compute,
    });
    return { contents: await getSaleSheetContents(auth, saleId) };
  },
);
